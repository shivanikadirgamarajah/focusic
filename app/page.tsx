"use client";

import { useEffect, useRef, useState } from "react";
import MusicSearch from "@/app/components/MusicSearch";
import TrackPlayer from "@/app/components/TrackPlayer";
import TrackList from "@/app/components/TrackList";
import { useMusic } from "@/app/context/MusicContext";
import { createFallbackTracks, FallbackVideo, Track } from "@/app/types";
import { pickRandomNextTrack } from "@/app/lib/shuffle";
import { readLikedSongs } from "@/app/lib/likedSongs";
import {
  createTrackFeedRequestController,
  isAbortError,
  mergeUniqueTracks,
  type TrackFeedRequestController,
  type TrackRequestHandle,
} from "@/app/lib/trackRequests";

type UserPreferences = {
  workType?: string;
  focusLength?: number;
  breakLength?: number;
  totalFocusTime?: number;
};

type VideoResult = FallbackVideo;

export default function Home() {
  const { tracks, currentTrack, setTracks, setCurrentTrack, setIsPlaying } = useMusic();
  const [isLoadingRecommendations, setIsLoadingRecommendations] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [hasPerformedSearch, setHasPerformedSearch] = useState(false);
  const [nextPageToken, setNextPageToken] = useState<string | null>(null);
  const [lastSearchQuery, setLastSearchQuery] = useState<string | null>(null);
  const [userPreferences, setUserPreferences] = useState<UserPreferences | null>(null);
  const loadMoreSentinelRef = useRef<HTMLElement>(null);
  const loadMoreHandlerRef = useRef<() => Promise<void>>(async () => { });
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
    const saved = localStorage.getItem("userPreferences");
    if (!saved) return;

    const timer = window.setTimeout(() => {
      try {
        setUserPreferences(JSON.parse(saved) as UserPreferences);
      } catch (error) {
        console.error("Error loading user preferences:", error);
      }
    }, 0);

    return () => window.clearTimeout(timer);
  }, []);

  async function loadRecommendations(request: TrackRequestHandle) {
    if (!request.isCurrent()) return;

    try {
      setIsLoadingRecommendations(true);
      const searchHistory = JSON.parse(localStorage.getItem("searchHistory") || "[]");
      const listenHistory = JSON.parse(localStorage.getItem("listenHistory") || "[]");
      const userPreferences = JSON.parse(localStorage.getItem("userPreferences") || "{}");
      const likedSongs = readLikedSongs();
      const focusActivity = JSON.parse(localStorage.getItem("focusActivity") || "{}");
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
      const userPreferences = JSON.parse(localStorage.getItem("userPreferences") || "{}");
      const workType = userPreferences.workType || "focus";

      // Create a more personalized search query based on work type
      const searchQueries: Record<string, string> = {
        "programming": "ambient coding music lofi beats focus",
        "writing": "creative writing ambient music lo-fi",
        "studying": "study focus music ambient beats",
        "design": "creative focus music lo-fi beats",
        "default": "ambient focus music lofi beats",
      };

      const searchQuery = searchQueries[workType.toLowerCase()] || searchQueries["default"];

      const res = await fetch(
        `/api/youtube/search?q=${encodeURIComponent(searchQuery)}`,
        { signal: request.signal }
      );
      if (!request.isCurrent()) return;

      const { videos, nextPageToken: fetchedNextPageToken } = (await res.json()) as {
        videos: VideoResult[];
        nextPageToken?: string;
      };
      if (!request.isCurrent()) return;

      setLastSearchQuery(searchQuery);
      setNextPageToken(fetchedNextPageToken || null);

      if (!videos || videos.length === 0) return;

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

      const classifyData = await classifyRes.json();
      if (!request.isCurrent()) return;

      if (classifyData.result) {
        const classified = JSON.parse(classifyData.result);
        const timestamp = getTimestamp();

        // Create a map of video IDs to durations from original videos
        const durationMap: Record<string, string> = {};
        videos.forEach((video) => {
          if (video.duration) {
            durationMap[video.videoId] = video.duration;
          }
        });

        const withTimestamp = classified.map((track: Track) => ({
          ...track,
          timestamp,
          duration: durationMap[track.videoId] || track.duration,
        }));
        const sorted = withTimestamp.sort((a: Track, b: Track) => (b.focusScore || 0) - (a.focusScore || 0));
        // Only update if tracks actually changed
        const latestTracks = tracksRef.current;
        const latestCurrentTrack = currentTrackRef.current;
        const isSame =
          latestTracks.length === sorted.length &&
          latestTracks.every((t, i) => t.videoId === sorted[i].videoId);
        if (!isSame) {
          setTracks(sorted);
        }
        // Only set currentTrack if not already set to first result
        if (!latestCurrentTrack || latestCurrentTrack.videoId !== sorted[0]?.videoId) {
          setCurrentTrack(sorted[0]);
        }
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
      const ytRes = await fetch(
        `/api/youtube/search?q=${encodeURIComponent(query + " ambient focus music")}`,
        { signal: request.signal }
      );
      if (!request.isCurrent()) return;

      const { videos, nextPageToken: fetchedNextPageToken } = (await ytRes.json()) as {
        videos: VideoResult[];
        nextPageToken?: string;
      };
      if (!request.isCurrent()) return;

      setLastSearchQuery(`${query} ambient focus music`);
      setNextPageToken(fetchedNextPageToken || null);

      if (!Array.isArray(videos) || videos.length === 0) {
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

        if (aiRes.ok) {
          const aiData = await aiRes.json();
          if (!request.isCurrent()) return;

          if (aiData.result) {
            const classifiedTracks = JSON.parse(aiData.result);
            const timestamp = getTimestamp();

            // Create a map of video IDs to durations from original videos
            const durationMap: Record<string, string> = {};
            videos.forEach((video) => {
              if (video.duration) {
                durationMap[video.videoId] = video.duration;
              }
            });

            const withTimestamp = classifiedTracks.map((track: Track) => ({
              ...track,
              timestamp,
              duration: durationMap[track.videoId] || track.duration,
            }));
            const sorted = withTimestamp.sort((a: Track, b: Track) => (b.focusScore || 0) - (a.focusScore || 0));
            setTracks(sorted);
            if (sorted.length > 0) {
              // Only set currentTrack if not already set to first result
              const latestCurrentTrack = currentTrackRef.current;
              if (!latestCurrentTrack || latestCurrentTrack.videoId !== sorted[0]?.videoId) {
                setCurrentTrack(sorted[0]);
                if (autoPlay) {
                  setIsPlaying(true);
                }
              }
            }
            return;
          }
        } else {
          console.warn(`Classify API returned ${aiRes.status}`);
        }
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

  async function handleLoadMore() {
    if (!lastSearchQuery || !nextPageToken || isSearching) return;

    const request = getRequestController().startLoadMore();
    if (!request) return;

    const queryToFetch = lastSearchQuery;
    const pageTokenToFetch = nextPageToken;
    setIsLoadingMore(true);

    try {
      const params = new URLSearchParams({
        q: queryToFetch,
        pageToken: pageTokenToFetch,
      });
      const ytRes = await fetch(`/api/youtube/search?${params.toString()}`, {
        signal: request.signal,
      });
      if (!request.isCurrent()) return;

      const { videos, nextPageToken: newNextPageToken } = (await ytRes.json()) as {
        videos?: VideoResult[];
        nextPageToken?: string | null;
      };
      if (!request.isCurrent()) return;

      setNextPageToken(newNextPageToken || null);

      if (!Array.isArray(videos) || videos.length === 0) {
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

        if (aiRes.ok) {
          const aiData = await aiRes.json();
          if (!request.isCurrent()) return;

          if (aiData.result) {
            const classifiedTracks = JSON.parse(aiData.result);
            moreTracks = classifiedTracks.map((track: Track) => ({
              ...track,
              timestamp,
              duration: durationMap[track.videoId] || track.duration,
            }));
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
      console.error("Error loading more tracks:", error);
    } finally {
      if (request.finish()) {
        setIsLoadingMore(false);
      }
    }
  }

  useEffect(() => {
    loadMoreHandlerRef.current = handleLoadMore;
  });


  useEffect(() => {
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel || !nextPageToken || isSearching) return;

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
  }, [nextPageToken, isLoadingMore, isSearching, tracks.length]);


  function handleSearchStart() {
    getRequestController().resetFeed();
    setIsLoadingRecommendations(false);
    setIsLoadingMore(false);
    setIsSearching(true);
  }

  function handleSearchEnd() {
    setIsSearching(false);
  }

  function handleSearch(classifiedTracks: Track[], metadata?: { query: string; nextPageToken: string | null }) {
    getRequestController().resetFeed();
    setIsLoadingRecommendations(false);
    setIsLoadingMore(false);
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
          <div className="mx-auto flex max-w-3xl justify-center">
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
          </div>
        </section>
      )}
    </main>
  );
}
