"use client";

import { useEffect, useRef, useState } from "react";
import MusicSearch from "@/app/components/MusicSearch";
import TrackPlayer from "@/app/components/TrackPlayer";
import TrackList from "@/app/components/TrackList";
import { useMusic } from "@/app/context/MusicContext";
import { createFallbackTracks, Track } from "@/app/types";
import { pickRandomNextTrack } from "@/app/lib/shuffle";
import { readLikedSongs } from "@/app/lib/likedSongs";
import { readFocusActivity } from "@/app/utils/focusActivity";
import {
  createTrackFeedRequestController,
  fetchYoutubeSearchPage,
  isAbortError,
  mergeUniqueTracks,
  type StartLoadMoreOptions,
  type TrackFeedRequestController,
  type TrackRequestHandle,
} from "@/app/lib/trackRequests";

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
  const [lastSearchQuery, setLastSearchQuery] = useState<string | null>(null);
  const [userPreferences, setUserPreferences] = useState<UserPreferences | null>(null);
  const loadMoreSentinelRef = useRef<HTMLElement>(null);
  const loadMoreHandlerRef = useRef<(options?: StartLoadMoreOptions) => Promise<void>>(async () => { });
  const tracksRef = useRef(tracks);
  const currentTrackRef = useRef(currentTrack);
  const requestControllerRef = useRef<TrackFeedRequestController | null>(null);

  useEffect(() => {
    tracksRef.current = tracks;
  }, [tracks]);

  useEffect(() => {
    currentTrackRef.current = currentTrack;
  }, [currentTrack]);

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

      let recommendedTracks: Track[] | null = null;
      try {
        const classifyRes = await fetch("/api/ai/classify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tracks: videos,
            mood: `${workType} focus music`,
            workType,
          }),
          signal: request.signal,
        });
        if (!request.isCurrent()) return;
        if (!classifyRes.ok) {
          throw new Error(`Classify API failed (HTTP ${classifyRes.status})`);
        }

        const classifyData = await classifyRes.json();
        if (!request.isCurrent()) return;
        if (!classifyData.result) {
          throw new Error("Classify API returned no result");
        }

        const classified = JSON.parse(classifyData.result) as Track[];
        if (!Array.isArray(classified) || classified.length === 0) {
          throw new Error("Classify API returned no tracks");
        }
        const timestamp = getTimestamp();

        const durationMap: Record<string, string> = {};
        videos.forEach((video) => {
          if (video.duration) {
            durationMap[video.videoId] = video.duration;
          }
        });

        recommendedTracks = classified
          .map((track) => ({
            ...track,
            timestamp,
            duration: durationMap[track.videoId] || track.duration,
          }))
          .sort((a, b) => (b.focusScore || 0) - (a.focusScore || 0));
      } catch (classifyError) {
        if (!request.isCurrent() || isAbortError(classifyError)) {
          return;
        }
        console.warn("Classify API error, using fallback:", classifyError);
      }

      if (!request.isCurrent()) return;

      const tracksToDisplay =
        recommendedTracks ??
        createFallbackTracks(videos, {
          reason: "From default recommendations",
          timestamp: getTimestamp(),
        });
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

      // Try to classify with AI
      try {
        const aiRes = await fetch("/api/ai/classify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mood: query, tracks: videos }),
          signal: request.signal,
        });
        if (!request.isCurrent()) return;

        if (!aiRes.ok) {
          throw new Error(`Classify API returned ${aiRes.status}`);
        }

        const aiData = await aiRes.json();
        if (!request.isCurrent()) return;

        if (aiData.result) {
          const classifiedTracks = JSON.parse(aiData.result) as Track[];
          const timestamp = getTimestamp();

          const durationMap: Record<string, string> = {};
          videos.forEach((video) => {
            if (video.duration) {
              durationMap[video.videoId] = video.duration;
            }
          });

          const sorted = classifiedTracks
            .map((track) => ({
              ...track,
              timestamp,
              duration: durationMap[track.videoId] || track.duration,
            }))
            .sort((a, b) => (b.focusScore || 0) - (a.focusScore || 0));
          if (sorted.length > 0) {
            setTracks(sorted);
            const latestCurrentTrack = currentTrackRef.current;
            if (!latestCurrentTrack || latestCurrentTrack.videoId !== sorted[0].videoId) {
              setCurrentTrack(sorted[0]);
              if (autoPlay) {
                setIsPlaying(true);
              }
            }
            return;
          }
        }
        throw new Error("Classify API returned no tracks");
      } catch (classifyError) {
        if (!request.isCurrent() || isAbortError(classifyError)) {
          return;
        }
        console.warn("Classify API error, using fallback:", classifyError);
      }

      if (!request.isCurrent()) return;

      // Fallback: Use raw videos with default focus scores
      const timestamp = getTimestamp();
      const fallbackTracks = createFallbackTracks(videos, {
        reason: "From search results",
        timestamp,
      });

      setTracks(fallbackTracks);
      if (fallbackTracks.length > 0) {
        // Only set currentTrack if not already set to first result
        const latestCurrentTrack = currentTrackRef.current;
        if (!latestCurrentTrack || latestCurrentTrack.videoId !== fallbackTracks[0]?.videoId) {
          setCurrentTrack(fallbackTracks[0]);
          if (autoPlay) {
            setIsPlaying(true);
          }
        }
      }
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
    if (!lastSearchQuery || !nextPageToken || isSearching) return;

    const request = getRequestController().startLoadMore(options);
    if (!request) return;

    const queryToFetch = lastSearchQuery;
    const pageTokenToFetch = nextPageToken;
    let failed = false;
    setIsLoadingMore(true);
    setLoadMoreError(null);

    try {
      const { videos, nextPageToken: newNextPageToken } = await fetchYoutubeSearchPage(
        queryToFetch,
        {
          pageToken: pageTokenToFetch,
          signal: request.signal,
        }
      );
      if (!request.isCurrent()) return;

      setNextPageToken(newNextPageToken);

      if (videos.length === 0) {
        return;
      }

      const timestamp = getTimestamp();
      const durationMap: Record<string, string> = {};
      videos.forEach((video) => {
        if (video.duration) {
          durationMap[video.videoId] = video.duration;
        }
      });

      let moreTracks: Track[] = createFallbackTracks(videos, {
        reason: "From additional search results",
        timestamp,
      });

      try {
        const aiRes = await fetch("/api/ai/classify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mood: queryToFetch, tracks: videos }),
          signal: request.signal,
        });
        if (!request.isCurrent()) return;

        if (!aiRes.ok) {
          throw new Error(`Classify API returned ${aiRes.status}`);
        }

        const aiData = await aiRes.json();
        if (!request.isCurrent()) return;

        if (aiData.result) {
          const classifiedTracks = JSON.parse(aiData.result) as Track[];
          if (Array.isArray(classifiedTracks) && classifiedTracks.length > 0) {
            moreTracks = classifiedTracks
              .map((track) => ({
                ...track,
                timestamp,
                duration: durationMap[track.videoId] || track.duration,
              }))
              .sort((a, b) => (b.focusScore || 0) - (a.focusScore || 0));
          }
        }
      } catch (classifyError) {
        if (!request.isCurrent() || isAbortError(classifyError)) {
          return;
        }
        console.warn("Classify API error, using fallback:", classifyError);
      }

      if (!request.isCurrent()) return;

      setTracks((previousTracks) => mergeUniqueTracks(previousTracks, moreTracks));
    } catch (error) {
      if (!request.isCurrent() || isAbortError(error)) {
        return;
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


  useEffect(() => {
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel || !nextPageToken || isSearching || loadMoreError) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting && !isLoadingMore) {
          void loadMoreHandlerRef.current();
        }
      },
      {
        root: null,
        rootMargin: "0px 0px 50% 0px",
        threshold: 0,
      }
    );

    observer.observe(sentinel);

    return () => observer.disconnect();
  }, [nextPageToken, isLoadingMore, isSearching, loadMoreError, tracks.length]);


  function handleSearchStart() {
    getRequestController().resetFeed();
    setIsLoadingRecommendations(false);
    setIsLoadingMore(false);
    setLoadMoreError(null);
    setIsSearching(true);
  }

  function handleSearchEnd() {
    setIsSearching(false);
  }

  function handleSearch(classifiedTracks: Track[], metadata?: { query: string; nextPageToken: string | null }) {
    getRequestController().resetFeed();
    setIsLoadingRecommendations(false);
    setIsLoadingMore(false);
    setLoadMoreError(null);
    setHasPerformedSearch(true);
    setLastSearchQuery(metadata?.query || null);
    setNextPageToken(metadata?.nextPageToken || null);
    setTracks(classifiedTracks);
    if (classifiedTracks.length > 0) {
      // Only set currentTrack if not already set to first result
      const latestCurrentTrack = currentTrackRef.current;
      if (!latestCurrentTrack || latestCurrentTrack.videoId !== classifiedTracks[0]?.videoId) {
        setCurrentTrack(classifiedTracks[0]);
      }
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
          loading={isLoadingRecommendations}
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

      {nextPageToken && tracks.length > 0 && (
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
