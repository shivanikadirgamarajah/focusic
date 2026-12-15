"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import TrackPlayer from "@/app/components/TrackPlayer";
import TrackList from "@/app/components/TrackList";
import LoadingSpinner from "@/app/components/LoadingSpinner";
import { useMusic } from "@/app/context/MusicContext";
import { createFallbackTracks, FallbackVideo, Track } from "@/app/types";
import {
  createTrackFeedRequestController,
  fetchYoutubeSearchPage,
  isAbortError,
  mergeUniqueTracks,
  type StartLoadMoreOptions,
  type TrackFeedRequestController,
  type TrackRequestHandle,
} from "@/app/lib/trackRequests";
import { decodeThemeParam, resolveExploreTheme } from "@/app/lib/exploreThemes";

type YoutubeVideo = FallbackVideo;

export default function ThemePage() {
  const params = useParams();
  const theme = decodeThemeParam(params?.theme);
  const resolvedTheme = resolveExploreTheme(theme);
  const { tracks, currentTrack, setTracks, setCurrentTrack, setIsPlaying } = useMusic();
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [pagination, setPagination] = useState<{
    theme: string | null;
    nextPageToken: string | null;
  }>({ theme: null, nextPageToken: null });
  const [error, setError] = useState<string | null>(null);
  const [loadedThemeKey, setLoadedThemeKey] = useState<string | null>(null);
  const loadMoreSentinelRef = useRef<HTMLElement>(null);
  const loadMoreHandlerRef = useRef<(options?: StartLoadMoreOptions) => Promise<void>>(async () => {});
  const tracksRef = useRef(tracks);
  const currentTrackRef = useRef(currentTrack);
  const requestControllerRef = useRef<TrackFeedRequestController | null>(null);

  const nextPageToken =
    pagination.theme === resolvedTheme.key ? pagination.nextPageToken : null;
  const hasLoadedThemeTracks = loadedThemeKey === resolvedTheme.key;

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

  const getTimestamp = () => {
    return Date.now();
  };

  async function classifyOrFallback(
    videos: YoutubeVideo[],
    mood: string,
    fallbackReason: string,
    signal?: AbortSignal
  ) {
    try {
      const classifyRes = await fetch("/api/ai/classify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tracks: videos, mood }),
        signal,
      });

      if (!classifyRes.ok) {
        const errorText = await classifyRes.text().catch(() => "");
        console.warn(`Classify API returned ${classifyRes.status}: ${errorText}`);
        throw new Error("Classify API unavailable");
      }

      const classifyData = await classifyRes.json();

      if (!classifyData.result) {
        throw new Error("No classification result");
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

      const withTimestamp = classified.map((track) => ({
        ...track,
        timestamp,
        duration: durationMap[track.videoId] || track.duration,
      }));

      return {
        tracks: withTimestamp.sort((a, b) => (b.focusScore || 0) - (a.focusScore || 0)),
        usedFallback: false,
      };
    } catch (classifyError) {
      if (signal?.aborted || isAbortError(classifyError)) {
        throw classifyError;
      }

      console.warn("Classify API error, using fallback:", classifyError);
      const timestamp = getTimestamp();
      const fallbackTracks = createFallbackTracks(videos, {
        reason: fallbackReason,
        timestamp,
      });

      return {
        tracks: fallbackTracks,
        usedFallback: true,
      };
    }
  }

  async function handleSearch(
    requestedTheme: string,
    query: string,
    mood: string,
    request: TrackRequestHandle
  ) {
    if (!request.isCurrent()) return;

    setIsLoading(true);
    setIsLoadingMore(false);
    setLoadMoreError(null);
    setError(null);
    setPagination({ theme: requestedTheme, nextPageToken: null });

    try {
      const { videos, nextPageToken: newNextPageToken } = await fetchYoutubeSearchPage(
        query,
        {
          pageToken: null,
          signal: request.signal,
        }
      );
      if (!request.isCurrent()) return;

      setPagination({ theme: requestedTheme, nextPageToken: newNextPageToken });

      if (!Array.isArray(videos) || videos.length === 0) {
        setError("No tracks found for this theme");
        return;
      }

      const { tracks: themeTracks, usedFallback } = await classifyOrFallback(
        videos,
        mood,
        "From theme search results",
        request.signal
      );
      if (!request.isCurrent()) return;

      const latestTracks = tracksRef.current;
      const latestCurrentTrack = currentTrackRef.current;
      const isSame =
        latestTracks.length === themeTracks.length &&
        latestTracks.every((t, i) => t.videoId === themeTracks[i].videoId);
      if (!isSame) {
        setTracks(themeTracks);
      }

      const nextTrack = themeTracks[0] || null;
      if (!latestCurrentTrack || latestCurrentTrack.videoId !== nextTrack?.videoId) {
        setCurrentTrack(nextTrack);
        if (nextTrack) {
          setIsPlaying(true);
        }
      }

      setLoadedThemeKey(requestedTheme);

      if (usedFallback) {
        setError("AI classification unavailable, showing search results");
      }
    } catch (error) {
      if (!request.isCurrent() || isAbortError(error)) {
        return;
      }
      console.error("Error:", error);
      setError(error instanceof Error ? error.message : "Unknown error occurred");
    } finally {
      if (request.finish()) {
        setIsLoading(false);
      }
    }
  }

  useEffect(() => {
    const controller = getRequestController();
    const request = controller.startPrimary();

    void Promise.resolve().then(() => {
      if (request.isCurrent()) {
        void handleSearch(
          resolvedTheme.key,
          resolvedTheme.query,
          resolvedTheme.title,
          request
        );
      }
    });

    return () => {
      controller.cancelAll();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolvedTheme.key, resolvedTheme.query, resolvedTheme.title]);

  async function handleLoadMore(options?: StartLoadMoreOptions) {
    if (!nextPageToken) return;

    const request = getRequestController().startLoadMore(options);
    if (!request) return;

    const activeThemeKey = resolvedTheme.key;
    const activeThemeQuery = resolvedTheme.query;
    const activeThemeMood = resolvedTheme.title;
    const pageToken = nextPageToken;
    let failed = false;
    setIsLoadingMore(true);
    setLoadMoreError(null);
    setError(null);

    try {
      const { videos, nextPageToken: newNextPageToken } = await fetchYoutubeSearchPage(
        activeThemeQuery,
        {
          pageToken,
          signal: request.signal,
        }
      );
      if (!request.isCurrent()) return;

      setPagination({ theme: activeThemeKey, nextPageToken: newNextPageToken });

      if (videos.length === 0) {
        return;
      }

      const { tracks: moreTracks, usedFallback } = await classifyOrFallback(
        videos,
        activeThemeMood,
        "From additional theme search results",
        request.signal
      );
      if (!request.isCurrent()) return;

      setTracks((previousTracks) => mergeUniqueTracks(previousTracks, moreTracks));

      if (usedFallback) {
        setError("AI classification unavailable for the new songs, showing search results");
      }
    } catch (error) {
      if (!request.isCurrent() || isAbortError(error)) {
        return;
      }
      failed = true;
      console.error("Error loading more tracks:", error);
      const message = error instanceof Error ? error.message : "Unable to load more tracks";
      setLoadMoreError(message);
      setError(message);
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
    if (!sentinel || !nextPageToken || loadMoreError) return;

    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting && !isLoadingMore) {
        void loadMoreHandlerRef.current();
      }
    });

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [nextPageToken, isLoadingMore, loadMoreError, tracks.length]);

  function handlePlayNext() {
    if (!currentTrack || tracks.length === 0) return;

    const currentIndex = tracks.findIndex(
      (track) => track.videoId === currentTrack.videoId
    );

    const nextIndex = (currentIndex + 1) % tracks.length;
    setCurrentTrack(tracks[nextIndex]);
    setIsPlaying(true);
  }

  function handleSelectTrack(track: Track) {
    setCurrentTrack(track);
    setIsPlaying(true);
  }

  return (
    <main className={`min-h-screen text-white flex-1 flex flex-col bg-gradient-to-b ${resolvedTheme.bgGradient}`}>
      {isLoading ? (
        <LoadingSpinner />
      ) : (
        <>
          <div className="mx-auto max-w-3xl space-y-8 px-8 py-12 flex-1 w-full">
            <div className="flex items-center justify-between">
              <div>
                <h2 className={`text-5xl font-black bg-clip-text text-transparent bg-gradient-to-r ${resolvedTheme.headingGradient} capitalize`}>{resolvedTheme.title} Ambience</h2>
                <p className="text-gray-400 mt-2">Curated tracks to enhance your focus</p>
              </div>
              <Link
                href="/explore"
                className="rounded-lg bg-gray-700 px-5 py-3 font-semibold hover:bg-gray-600 transition"
              >
                ← Back
              </Link>
            </div>

            {hasLoadedThemeTracks && currentTrack && (
              <TrackPlayer track={currentTrack} onNext={handlePlayNext} nextLabel="Next" />
            )}

            {error && (
              <div className="bg-amber-900/30 border border-amber-700 rounded-lg p-4 text-amber-200">
                <p className="text-sm">{error}</p>
              </div>
            )}

            {!isLoading && (!hasLoadedThemeTracks || tracks.length === 0) && !error && (
              <div className="text-center py-12">
                <p className="text-gray-400">No tracks found for this theme</p>
              </div>
            )}
          </div>

          {hasLoadedThemeTracks && tracks.length > 0 && (
            <>
              <TrackList
                tracks={tracks}
                currentTrack={currentTrack}
                onSelectTrack={handleSelectTrack}
              />
              {nextPageToken && (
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
            </>
          )}
        </>
      )}
    </main>
  );
}
