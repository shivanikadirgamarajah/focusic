"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import TrackPlayer from "@/app/components/TrackPlayer";
import TrackList from "@/app/components/TrackList";
import LoadingSpinner from "@/app/components/LoadingSpinner";
import { useMusic } from "@/app/context/MusicContext";
import {
  createFallbackTracks,
  filterVisibleFocusTracks,
  FallbackVideo,
  Track,
} from "@/app/types";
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
  const [bufferedState, setBufferedState] = useState<{
    theme: string | null;
    tracks: Track[];
  }>({ theme: null, tracks: [] });
  const [error, setError] = useState<string | null>(null);
  const [loadedThemeKey, setLoadedThemeKey] = useState<string | null>(null);
  const loadMoreSentinelRef = useRef<HTMLElement>(null);
  const loadMoreHandlerRef = useRef<(options?: StartLoadMoreOptions) => Promise<void>>(async () => {});
  const tracksRef = useRef(tracks);
  const bufferedStateRef = useRef(bufferedState);
  const currentTrackRef = useRef(currentTrack);
  const requestControllerRef = useRef<TrackFeedRequestController | null>(null);

  const nextPageToken =
    pagination.theme === resolvedTheme.key ? pagination.nextPageToken : null;
  const bufferedTracks =
    bufferedState.theme === resolvedTheme.key ? bufferedState.tracks : [];
  const hasLoadedThemeTracks = loadedThemeKey === resolvedTheme.key;

  useEffect(() => {
    tracksRef.current = tracks;
  }, [tracks]);

  useEffect(() => {
    currentTrackRef.current = currentTrack;
  }, [currentTrack]);

  function updateBufferedTracks(
    themeKey: string,
    nextOrUpdater: Track[] | ((previous: Track[]) => Track[])
  ) {
    const previousTracks =
      bufferedStateRef.current.theme === themeKey
        ? bufferedStateRef.current.tracks
        : [];
    const nextTracks =
      typeof nextOrUpdater === "function"
        ? nextOrUpdater(previousTracks)
        : nextOrUpdater;
    const nextState = { theme: themeKey, tracks: nextTracks };
    bufferedStateRef.current = nextState;
    setBufferedState(nextState);
  }

  function getRequestController(): TrackFeedRequestController {
    if (!requestControllerRef.current) {
      requestControllerRef.current = createTrackFeedRequestController();
    }
    return requestControllerRef.current;
  }

  const getTimestamp = () => {
    return Date.now();
  };

  function enrichTracksInBackground(
    themeKey: string,
    videos: readonly YoutubeVideo[],
    mood: string,
    timestamp: number
  ) {
    if (videos.length === 0) return;

    const enrichRequest = getRequestController().startEnrichment();
    const batchVideoIds = new Set(videos.map((video) => video.videoId));

    void (async () => {
      try {
        const classified = await classifyTracks(videos, mood, {
          timestamp,
          signal: enrichRequest.signal,
        });
        if (!enrichRequest.isCurrent()) return;

        setTracks((previousTracks) =>
          applyClassifiedTracks(previousTracks, classified, batchVideoIds)
        );
        updateBufferedTracks(themeKey, (previousBuffer) =>
          applyClassifiedTracksToBuffer(previousBuffer, classified, batchVideoIds)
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
    updateBufferedTracks(requestedTheme, []);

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

      const timestamp = getTimestamp();
      const fallbackThemeTracks = createFallbackTracks(videos, {
        reason: "From theme search results",
        timestamp,
      });
      const { visibleTracks: themeTracks, bufferedTracks: nextBufferedTracks } =
        splitInitialTracksForGrid(
          fallbackThemeTracks,
          getCurrentTrackGridColumnCount(),
          Boolean(newNextPageToken)
        );
      updateBufferedTracks(requestedTheme, nextBufferedTracks);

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
      enrichTracksInBackground(requestedTheme, videos, mood, timestamp);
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
    const activeThemeKey = resolvedTheme.key;
    const activeThemeQuery = resolvedTheme.query;
    const activeThemeMood = resolvedTheme.title;
    const controller = getRequestController();
    const isManual = options?.manual === true;
    const columns = getCurrentTrackGridColumnCount();
    const currentVisibleCount = filterVisibleFocusTracks(tracksRef.current).length;
    const tracksNeeded = getTracksToLoadForNextRow(currentVisibleCount, columns);
    const currentThemeBuffer =
      bufferedStateRef.current.theme === activeThemeKey
        ? bufferedStateRef.current.tracks
        : [];

    const bufferedResult = takeNextRowFromBuffer(
      tracksRef.current,
      currentThemeBuffer,
      tracksNeeded
    );
    const canRevealFromBufferOnly =
      bufferedResult.taken.length >= tracksNeeded ||
      (bufferedResult.taken.length > 0 && !nextPageToken);

    if (canRevealFromBufferOnly) {
      if (
        controller.isPrimaryInFlight() ||
        controller.isLoadMoreInFlight() ||
        (!isManual && controller.isAutoLoadMorePaused())
      ) {
        return;
      }

      setLoadMoreError(null);
      setError(null);
      updateBufferedTracks(activeThemeKey, bufferedResult.remaining);
      setTracks((previousTracks) => mergeUniqueTracks(previousTracks, bufferedResult.taken));
      return;
    }

    if (!nextPageToken) return;

    const request = controller.startLoadMore(options);
    if (!request) return;

    let pageToken: string | null = nextPageToken;
    let workingBuffer = appendUniqueVisibleTracksToBuffer(
      tracksRef.current,
      currentThemeBuffer,
      []
    );
    const fetchedBatches: Array<{ videos: YoutubeVideo[]; timestamp: number }> = [];
    let failed = false;
    setIsLoadingMore(true);
    setLoadMoreError(null);
    setError(null);

    try {
      let fetchAttempts = 0;
      while (
        workingBuffer.length < tracksNeeded &&
        pageToken &&
        fetchAttempts < MAX_LOAD_MORE_FETCHES_PER_ROW
      ) {
        fetchAttempts += 1;
        const { videos, nextPageToken: newNextPageToken } = await fetchYoutubeSearchPage(
          activeThemeQuery,
          {
            pageToken,
            signal: request.signal,
          }
        );
        if (!request.isCurrent()) return;

        pageToken = newNextPageToken;
        setPagination({ theme: activeThemeKey, nextPageToken: newNextPageToken });

        if (videos.length === 0) {
          break;
        }

        const timestamp = getTimestamp();
        const moreTracks = createFallbackTracks(videos, {
          reason: "From additional theme search results",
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
      updateBufferedTracks(activeThemeKey, remaining);

      if (taken.length > 0) {
        setTracks((previousTracks) => mergeUniqueTracks(previousTracks, taken));
      }

      for (const batch of fetchedBatches) {
        enrichTracksInBackground(
          activeThemeKey,
          batch.videos,
          activeThemeMood,
          batch.timestamp
        );
      }
    } catch (error) {
      if (!request.isCurrent() || isAbortError(error)) {
        return;
      }
      if (fetchedBatches.length > 0) {
        updateBufferedTracks(activeThemeKey, workingBuffer);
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

  const hasTracks = tracks.length > 0;
  const hasMoreTracks = bufferedTracks.length > 0 || Boolean(nextPageToken);
  const canObserveLoadMore =
    !isLoading && hasLoadedThemeTracks && hasTracks && hasMoreTracks && !loadMoreError;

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
              {hasMoreTracks && (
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
