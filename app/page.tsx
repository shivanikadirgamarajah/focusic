"use client";

import { useEffect, useRef, useState } from "react";
import MusicSearch from "@/app/components/MusicSearch";
import TrackPlayer from "@/app/components/TrackPlayer";
import TrackList from "@/app/components/TrackList";
import { useMusic } from "@/app/context/MusicContext";
import {
  createFallbackTracks,
  filterVisibleFocusTracks,
  type FallbackVideo,
  type Track,
} from "@/app/types";
import { pickRandomNextTrack } from "@/app/lib/shuffle";
import { readLikedSongs } from "@/app/lib/likedSongs";
import { readFocusActivity } from "@/app/utils/focusActivity";
import {
  applyClassifiedTracks,
  classifyTracks,
  createTrackFeedRequestController,
  fetchYoutubeSearchPage,
  isAbortError,
  mergeUniqueTracks,
  type StartLoadMoreOptions,
  type TrackFeedRequestController,
  type TrackRequestHandle,
} from "@/app/lib/trackRequests";
import {
  MAX_LOAD_MORE_FETCHES_PER_ROW,
  appendUniqueVisibleTracksToBuffer,
  applyClassifiedTracksToBuffer,
  getCurrentTrackGridColumnCount,
  getTracksToLoadForNextRow,
  splitInitialTracksForGrid,
  takeNextRowFromBuffer,
} from "@/app/lib/trackRows";

type UserPreferences = {
  workType?: string;
  focusLength?: number;
  breakLength?: number;
  totalFocusTime?: number;
};

function readUserPreferences(): UserPreferences {
  try {
    const saved = localStorage.getItem("userPreferences");
    if (!saved) return {};
    const parsed: unknown = JSON.parse(saved);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }

    const record = parsed as Record<string, unknown>;
    const result: UserPreferences = {};

    if (typeof record.workType === "string" && record.workType.trim()) {
      result.workType = record.workType.trim();
    }
    if (typeof record.focusLength === "number" && Number.isFinite(record.focusLength)) {
      result.focusLength = record.focusLength;
    }
    if (typeof record.breakLength === "number" && Number.isFinite(record.breakLength)) {
      result.breakLength = record.breakLength;
    }
    if (typeof record.totalFocusTime === "number" && Number.isFinite(record.totalFocusTime)) {
      result.totalFocusTime = record.totalFocusTime;
    }

    return result;
  } catch {
    return {};
  }
}

function readStringArrayFromStorage(key: string): string[] {
  try {
    const saved = localStorage.getItem(key);
    if (!saved) return [];
    const parsed: unknown = JSON.parse(saved);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  } catch {
    return [];
  }
}

export default function Home() {
  const { tracks, currentTrack, setTracks, setCurrentTrack, setIsPlaying } = useMusic();
  const [isLoadingRecommendations, setIsLoadingRecommendations] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [hasPerformedSearch, setHasPerformedSearch] = useState(false);
  const [nextPageToken, setNextPageToken] = useState<string | null>(null);
  const [bufferedTracks, setBufferedTracks] = useState<Track[]>([]);
  const [lastSearchQuery, setLastSearchQuery] = useState<string | null>(null);
  const [userPreferences, setUserPreferences] = useState<UserPreferences | null>(null);
  const loadMoreSentinelRef = useRef<HTMLElement>(null);
  const loadMoreHandlerRef = useRef<(options?: StartLoadMoreOptions) => Promise<void>>(async () => { });
  const tracksRef = useRef(tracks);
  const bufferedTracksRef = useRef<Track[]>([]);
  const currentTrackRef = useRef(currentTrack);
  const requestControllerRef = useRef<TrackFeedRequestController | null>(null);

  useEffect(() => {
    tracksRef.current = tracks;
  }, [tracks]);

  useEffect(() => {
    currentTrackRef.current = currentTrack;
  }, [currentTrack]);

  function updateBufferedTracks(
    nextOrUpdater: Track[] | ((previous: Track[]) => Track[])
  ) {
    const next =
      typeof nextOrUpdater === "function"
        ? nextOrUpdater(bufferedTracksRef.current)
        : nextOrUpdater;
    bufferedTracksRef.current = next;
    setBufferedTracks(next);
  }

  function getRequestController(): TrackFeedRequestController {
    if (!requestControllerRef.current) {
      requestControllerRef.current = createTrackFeedRequestController();
    }
    return requestControllerRef.current;
  }

  useEffect(() => {
    const controller = getRequestController();
    return () => {
      controller.cancelAll();
    };
  }, []);

  const getTimestamp = () => {
    return Date.now();
  };

  function enrichTracksInBackground(
    videos: readonly FallbackVideo[],
    mood: string,
    options?: { workType?: string; timestamp?: number }
  ) {
    if (videos.length === 0) return;

    const enrichRequest = getRequestController().startEnrichment();
    const batchVideoIds = new Set(videos.map((video) => video.videoId));

    void (async () => {
      try {
        const classifiedTracks = await classifyTracks(videos, mood, {
          workType: options?.workType,
          timestamp: options?.timestamp,
          signal: enrichRequest.signal,
        });
        if (!enrichRequest.isCurrent()) return;

        setTracks((previousTracks) =>
          applyClassifiedTracks(previousTracks, classifiedTracks, batchVideoIds)
        );
        updateBufferedTracks((previousBuffer) =>
          applyClassifiedTracksToBuffer(previousBuffer, classifiedTracks, batchVideoIds)
        );
      } catch (classifyError) {
        if (!enrichRequest.isCurrent() || isAbortError(classifyError)) {
          return;
        }
        console.warn("Classify API error, keeping fallback tracks:", classifyError);
      } finally {
        enrichRequest.finish();
      }
    })();
  }

  // Load user preferences on mount
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const prefs = readUserPreferences();
      if (Object.keys(prefs).length > 0) {
        setUserPreferences(prefs);
      }
    }, 0);

    return () => window.clearTimeout(timer);
  }, []);

  async function loadRecommendations(request: TrackRequestHandle) {
    if (!request.isCurrent()) return;

    try {
      setIsLoadingRecommendations(true);
      setLoadMoreError(null);
      const searchHistory = readStringArrayFromStorage("searchHistory");
      const listenHistory = readStringArrayFromStorage("listenHistory");
      const userPreferences = readUserPreferences();
      const likedSongs = readLikedSongs();
      const focusActivity = readFocusActivity();
      // Number of distinct days with recorded focus activity
      const focusActiveDays = Object.keys(focusActivity).length;

      // Accumulated tracked focus time, in minutes
      const totalFocusMinutes =
        typeof userPreferences.totalFocusTime === "number"
          ? userPreferences.totalFocusTime
          : 0;

      const hasPreferences =
        Boolean(userPreferences.workType) ||
        typeof userPreferences.focusLength === "number" ||
        typeof userPreferences.breakLength === "number";
      if (
        searchHistory.length === 0 &&
        listenHistory.length === 0 &&
        likedSongs.length === 0 &&
        !hasPreferences &&
        focusActiveDays === 0 &&
        totalFocusMinutes === 0
      ) {
        // No history, load default recommendations
        await loadDefaultRecommendations(request);
        return;
      }

      // Get AI recommendations based on comprehensive user data
      const res = await fetch("/api/ai/recommend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          searchHistory,
          listenHistory,
          userPreferences: {
            workType: userPreferences.workType,
            focusLength: userPreferences.focusLength,
            breakLength: userPreferences.breakLength,
          },
          likedSongsPreview: likedSongs
            .slice(0, 10)
            .map((s: { title: string }) => s.title),
          focusActiveDays,
          totalFocusMinutes,
        }),
        signal: request.signal,
      });
      if (!request.isCurrent()) return;

      const responseText = await res.text();
      if (!request.isCurrent()) return;

      let responseData: { recommendations?: unknown };
      try {
        responseData = JSON.parse(responseText) as { recommendations?: unknown };
      } catch {
        console.error("Recommendation API returned non-JSON response:", {
          status: res.status,
          contentType: res.headers.get("content-type"),
          body: responseText.slice(0, 300),
        });
        throw new Error(`Recommendation API returned invalid JSON (HTTP ${res.status})`);
      }

      if (!res.ok || typeof responseData.recommendations !== "string" || !responseData.recommendations.trim()) {
        console.error("Recommendation API returned an invalid response:", {
          status: res.status,
          response: responseData,
        });
        throw new Error(`Recommendation API failed (HTTP ${res.status})`);
      }

      // Search for music based on first recommendation
      const firstRecommendation = responseData.recommendations.split(",")[0].trim();
      await performSearch(firstRecommendation, false, request);
    } catch (error) {
      if (!request.isCurrent() || isAbortError(error)) {
        return;
      }
      console.error("Error loading recommendations:", error);
      await loadDefaultRecommendations(request);
    } finally {
      if (request.finish()) {
        setIsLoadingRecommendations(false);
      }
    }
  }

  useEffect(() => {
    if (!hasPerformedSearch && tracks.length === 0) {
      const controller = getRequestController();
      const request = controller.startPrimary();
      const timer = window.setTimeout(() => {
        if (request.isCurrent()) {
          void loadRecommendations(request);
        }
      }, 0);
      return () => {
        window.clearTimeout(timer);
        request.cancel();
      };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasPerformedSearch, tracks.length]);

  async function loadDefaultRecommendations(request: TrackRequestHandle) {
    if (!request.isCurrent()) return;

    try {
      const userPreferences = readUserPreferences();
      const workType = userPreferences.workType || "focus";

      // Create a more personalized search query based on work type
      const searchQueries: Record<string, string> = {
        "coding": "ambient coding music lofi beats focus",
        "programming": "ambient coding music lofi beats focus",
        "writing": "creative writing ambient music lo-fi",
        "studying": "study focus music ambient beats",
        "design": "creative focus music lo-fi beats",
        "default": "ambient focus music lofi beats",
      };

      const searchQuery = searchQueries[workType.toLowerCase()] || searchQueries["default"];

      const { videos, nextPageToken: fetchedNextPageToken } = await fetchYoutubeSearchPage(
        searchQuery,
        { signal: request.signal }
      );
      if (!request.isCurrent()) return;

      setLastSearchQuery(searchQuery);
      setNextPageToken(fetchedNextPageToken);

      if (videos.length === 0) return;

      const timestamp = getTimestamp();
      const fallbackTracks = createFallbackTracks(videos, {
        reason: "From default recommendations",
        timestamp,
      });
      const { visibleTracks: tracksToDisplay, bufferedTracks: nextBufferedTracks } =
        splitInitialTracksForGrid(
          fallbackTracks,
          getCurrentTrackGridColumnCount(),
          Boolean(fetchedNextPageToken)
        );
      updateBufferedTracks(nextBufferedTracks);
      const latestTracks = tracksRef.current;
      const latestCurrentTrack = currentTrackRef.current;
      const isSame =
        latestTracks.length === tracksToDisplay.length &&
        latestTracks.every((track, index) => track.videoId === tracksToDisplay[index].videoId);
      if (!isSame) {
        setTracks(tracksToDisplay);
      }
      if (
        !latestCurrentTrack ||
        latestCurrentTrack.videoId !== tracksToDisplay[0]?.videoId
      ) {
        setCurrentTrack(tracksToDisplay[0]);
      }

      enrichTracksInBackground(videos, `${workType} focus music`, {
        workType,
        timestamp,
      });
    } catch (error) {
      if (!request.isCurrent() || isAbortError(error)) {
        return;
      }
      console.error("Error loading default recommendations:", error);
    }
  }

  async function performSearch(
    query: string,
    autoPlay: boolean = false,
    request: TrackRequestHandle
  ) {
    if (!request.isCurrent()) return;

    try {
      const { videos, nextPageToken: fetchedNextPageToken } = await fetchYoutubeSearchPage(
        `${query} ambient focus music`,
        { signal: request.signal }
      );
      if (!request.isCurrent()) return;

      setLastSearchQuery(`${query} ambient focus music`);
      setNextPageToken(fetchedNextPageToken);

      if (videos.length === 0) {
        await loadDefaultRecommendations(request);
        return;
      }

      const timestamp = getTimestamp();
      const fallbackTracks = createFallbackTracks(videos, {
        reason: "From search results",
        timestamp,
      });
      const { visibleTracks: initialTracks, bufferedTracks: nextBufferedTracks } =
        splitInitialTracksForGrid(
          fallbackTracks,
          getCurrentTrackGridColumnCount(),
          Boolean(fetchedNextPageToken)
        );

      updateBufferedTracks(nextBufferedTracks);
      setTracks(initialTracks);
      if (initialTracks.length > 0) {
        // Only set currentTrack if not already set to first result
        const latestCurrentTrack = currentTrackRef.current;
        if (!latestCurrentTrack || latestCurrentTrack.videoId !== initialTracks[0]?.videoId) {
          setCurrentTrack(initialTracks[0]);
          if (autoPlay) {
            setIsPlaying(true);
          }
        }
      }

      enrichTracksInBackground(videos, query, { timestamp });
    } catch (error) {
      if (!request.isCurrent() || isAbortError(error)) {
        return;
      }
      console.error("Error performing search:", error);
      await loadDefaultRecommendations(request);
    }
  }

  function handleShuffle() {
  
      const nextTrack = pickRandomNextTrack(tracks, currentTrack);

      if (!nextTrack) return;

      setCurrentTrack(nextTrack);
      setIsPlaying(true);
    
  }

  async function handleLoadMore(options?: StartLoadMoreOptions) {
    if (isSearching) return;

    const controller = getRequestController();
    const isManual = options?.manual === true;
    const columns = getCurrentTrackGridColumnCount();
    const currentVisibleCount = filterVisibleFocusTracks(tracksRef.current).length;
    const tracksNeeded = getTracksToLoadForNextRow(currentVisibleCount, columns);

    const bufferedResult = takeNextRowFromBuffer(
      tracksRef.current,
      bufferedTracksRef.current,
      tracksNeeded
    );
    const canRevealFromBufferOnly =
      bufferedResult.taken.length >= tracksNeeded ||
      (bufferedResult.taken.length > 0 && (!nextPageToken || !lastSearchQuery));

    if (canRevealFromBufferOnly) {
      if (
        controller.isPrimaryInFlight() ||
        controller.isLoadMoreInFlight() ||
        (!isManual && controller.isAutoLoadMorePaused())
      ) {
        return;
      }

      setLoadMoreError(null);
      updateBufferedTracks(bufferedResult.remaining);
      setTracks((previousTracks) => mergeUniqueTracks(previousTracks, bufferedResult.taken));
      return;
    }

    if (!lastSearchQuery || !nextPageToken) return;

    const request = controller.startLoadMore(options);
    if (!request) return;

    const queryToFetch = lastSearchQuery;
    let pageTokenToFetch: string | null = nextPageToken;
    let workingBuffer = appendUniqueVisibleTracksToBuffer(
      tracksRef.current,
      bufferedTracksRef.current,
      []
    );
    const fetchedBatches: Array<{ videos: FallbackVideo[]; timestamp: number }> = [];
    let failed = false;
    setIsLoadingMore(true);
    setLoadMoreError(null);

    try {
      let fetchAttempts = 0;
      while (
        workingBuffer.length < tracksNeeded &&
        pageTokenToFetch &&
        fetchAttempts < MAX_LOAD_MORE_FETCHES_PER_ROW
      ) {
        fetchAttempts += 1;
        const { videos, nextPageToken: newNextPageToken } = await fetchYoutubeSearchPage(
          queryToFetch,
          {
            pageToken: pageTokenToFetch,
            signal: request.signal,
          }
        );
        if (!request.isCurrent()) return;

        pageTokenToFetch = newNextPageToken;
        setNextPageToken(newNextPageToken);

        if (videos.length === 0) {
          break;
        }

        const timestamp = getTimestamp();
        const moreTracks = createFallbackTracks(videos, {
          reason: "From additional search results",
          timestamp,
        });
        workingBuffer = appendUniqueVisibleTracksToBuffer(
          tracksRef.current,
          workingBuffer,
          moreTracks
        );
        fetchedBatches.push({ videos, timestamp });
      }

      if (!request.isCurrent()) return;

      const { taken, remaining } = takeNextRowFromBuffer(
        tracksRef.current,
        workingBuffer,
        tracksNeeded
      );
      updateBufferedTracks(remaining);

      if (taken.length > 0) {
        setTracks((previousTracks) => mergeUniqueTracks(previousTracks, taken));
      }

      for (const batch of fetchedBatches) {
        enrichTracksInBackground(batch.videos, queryToFetch, {
          timestamp: batch.timestamp,
        });
      }
    } catch (error) {
      if (!request.isCurrent() || isAbortError(error)) {
        return;
      }
      if (fetchedBatches.length > 0) {
        updateBufferedTracks(workingBuffer);
      }
      failed = true;
      console.error("Error loading more tracks:", error);
      setLoadMoreError("Unable to load more tracks. Please try again.");
    } finally {
      if (request.finish({ failed })) {
        setIsLoadingMore(false);
      }
    }
  }

  useEffect(() => {
    loadMoreHandlerRef.current = handleLoadMore;
  });

  const hasTracks = tracks.length > 0;
  const hasMoreTracks = bufferedTracks.length > 0 || Boolean(nextPageToken);
  const canObserveLoadMore =
    hasTracks && hasMoreTracks && !isSearching && !loadMoreError;

  useEffect(() => {
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel || !canObserveLoadMore) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          void loadMoreHandlerRef.current();
        }
      },
      {
        root: null,
        rootMargin: "0px",
        threshold: 0,
      }
    );

    observer.observe(sentinel);

    return () => observer.disconnect();
  }, [canObserveLoadMore]);


  function handleSearchStart() {
    getRequestController().resetFeed();
    updateBufferedTracks([]);
    setIsLoadingRecommendations(false);
    setIsLoadingMore(false);
    setLoadMoreError(null);
    setIsSearching(true);
  }

  function handleSearchEnd() {
    setIsSearching(false);
  }

  function handleSearch(
    initialTracks: Track[],
    metadata?: {
      query: string;
      nextPageToken: string | null;
      mood?: string;
      videos?: FallbackVideo[];
    }
  ) {
    getRequestController().resetFeed();
    const { visibleTracks: initialVisibleTracks, bufferedTracks: nextBufferedTracks } =
      splitInitialTracksForGrid(
        initialTracks,
        getCurrentTrackGridColumnCount(),
        Boolean(metadata?.nextPageToken)
      );
    setIsLoadingRecommendations(false);
    setIsLoadingMore(false);
    setLoadMoreError(null);
    setHasPerformedSearch(true);
    setLastSearchQuery(metadata?.query || null);
    setNextPageToken(metadata?.nextPageToken || null);
    updateBufferedTracks(nextBufferedTracks);
    setTracks(initialVisibleTracks);
    if (initialVisibleTracks.length > 0) {
      // Only set currentTrack if not already set to first result
      const latestCurrentTrack = currentTrackRef.current;
      if (!latestCurrentTrack || latestCurrentTrack.videoId !== initialVisibleTracks[0]?.videoId) {
        setCurrentTrack(initialVisibleTracks[0]);
      }
    }
    if (metadata?.videos && metadata.videos.length > 0 && metadata.mood) {
      enrichTracksInBackground(metadata.videos, metadata.mood, {
        timestamp: initialTracks[0]?.timestamp ?? getTimestamp(),
      });
    }
  }

  function handleSelectTrack(track: Track) {
    setCurrentTrack(track);
    setIsPlaying(true);
  }

  return (
    <main className="min-h-screen bg-black text-white flex-1 flex flex-col">
      <div className="mx-auto max-w-3xl space-y-8 px-8 py-12 flex-1">
        <section>
          <h2 className="text-3xl font-bold">
            Discover Focus Music {userPreferences?.workType ? `for ${userPreferences.workType}` : "Based on Your Taste"}
          </h2>
          <p className="mt-2 text-gray-400">
            {isLoadingRecommendations ? "Loading personalized recommendations..." : userPreferences?.workType ? `Curated music for productive ${userPreferences.workType.toLowerCase()}` : "Personalized to your listening history"}
          </p>
        </section>

        <MusicSearch
          onSearch={handleSearch}
          onSearchStart={handleSearchStart}
          onSearchEnd={handleSearchEnd}
        />

        {hasPerformedSearch && (
          <p className="-mt-5 text-xs text-gray-500">
            Looking for a specific song? Try pasting the link of the youtube video
          </p>
        )}

        {hasPerformedSearch && currentTrack && (
          <TrackPlayer track={currentTrack} onNext={handleShuffle} />
        )}
      </div>

      <TrackList
        tracks={tracks}
        currentTrack={currentTrack}
        onSelectTrack={handleSelectTrack}
      />

      {hasMoreTracks && hasTracks && (
        <section ref={loadMoreSentinelRef} className="w-full bg-black px-8 pb-12">
          <div className="mx-auto flex max-w-3xl flex-col items-center gap-3">
            {isLoadingMore && (
              <button
                type="button"
                disabled
                aria-live="polite"
                className="rounded-lg bg-white px-6 py-3 font-semibold text-black opacity-70"
              >
                Loading more...
              </button>
            )}
            {!isLoadingMore && loadMoreError && (
              <>
                <p role="alert" className="text-sm text-amber-200">
                  {loadMoreError}
                </p>
                <button
                  type="button"
                  onClick={() => void handleLoadMore({ manual: true })}
                  className="rounded-lg bg-white px-6 py-3 font-semibold text-black hover:bg-gray-200 transition"
                >
                  Retry loading more
                </button>
              </>
            )}
          </div>
        </section>
      )}
    </main>
  );
}
