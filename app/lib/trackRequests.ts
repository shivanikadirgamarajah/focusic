import type { FallbackVideo, Track } from "@/app/types";

export interface StartLoadMoreOptions {
  manual?: boolean;
}

export interface FinishRequestOptions {
  failed?: boolean;
}

export interface YoutubeSearchPage {
  videos: FallbackVideo[];
  nextPageToken: string | null;
}

export interface TrackRequestHandle {
  readonly id: number;
  readonly generation: number;
  readonly signal: AbortSignal;
  isCurrent: () => boolean;
  cancel: () => void;
  finish: (options?: FinishRequestOptions) => boolean;
}

export interface TrackFeedRequestController {
  startPrimary: () => TrackRequestHandle;
  startLoadMore: (options?: StartLoadMoreOptions) => TrackRequestHandle | null;
  resetFeed: () => void;
  cancelAll: () => void;
  isPrimaryInFlight: () => boolean;
  isLoadMoreInFlight: () => boolean;
  isAutoLoadMorePaused: () => boolean;
  getGeneration: () => number;
}

interface ActiveRequestEntry {
  id: number;
  generation: number;
  abortController: AbortController;
}

export function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "AbortError") {
    return true;
  }

  if (error instanceof Error && error.name === "AbortError") {
    return true;
  }

  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

export function mergeUniqueTracks<T extends Pick<Track, "videoId">>(
  existingTracks: readonly T[],
  newTracks: readonly T[]
): T[] {
  const seenVideoIds = new Set(existingTracks.map((track) => track.videoId));
  const uniqueTracks = newTracks.filter((track) => {
    if (seenVideoIds.has(track.videoId)) {
      return false;
    }

    seenVideoIds.add(track.videoId);
    return true;
  });

  return [...existingTracks, ...uniqueTracks];
}

export function resolveNextPageToken(
  currentPageToken: string | null,
  incomingNextPageToken: string | null | undefined,
  resultCount: number
): string | null {
  if (resultCount <= 0 || !incomingNextPageToken) {
    return null;
  }

  if (incomingNextPageToken === currentPageToken) {
    return null;
  }

  return incomingNextPageToken;
}

export async function fetchYoutubeSearchPage(
  query: string,
  options?: {
    pageToken?: string | null;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  }
): Promise<YoutubeSearchPage> {
  const params = new URLSearchParams({ q: query });
  if (options?.pageToken) {
    params.set("pageToken", options.pageToken);
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  const searchRes = await fetchFn(`/api/youtube/search?${params.toString()}`, {
    signal: options?.signal,
  });

  if (!searchRes.ok) {
    const rawBody = await searchRes.text().catch(() => "");
    let errorDetails = rawBody;
    if (rawBody) {
      try {
        const errorData = JSON.parse(rawBody) as {
          error?: string;
          details?: string;
        };
        errorDetails = errorData.details || errorData.error || rawBody;
      } catch {
        errorDetails = rawBody;
      }
    }

    throw new Error(
      `Search API failed: ${searchRes.status} - ${errorDetails || searchRes.statusText}`
    );
  }

  const data = (await searchRes.json()) as {
    videos?: FallbackVideo[];
    nextPageToken?: string | null;
  };

  const videos = Array.isArray(data.videos) ? data.videos : [];
  const nextPageToken = resolveNextPageToken(
    options?.pageToken ?? null,
    data.nextPageToken,
    videos.length
  );

  return {
    videos,
    nextPageToken,
  };
}

export function createTrackFeedRequestController(): TrackFeedRequestController {
  let feedGeneration = 0;
  let nextRequestId = 0;
  let activePrimary: ActiveRequestEntry | null = null;
  let activeLoadMore: ActiveRequestEntry | null = null;
  let autoLoadMorePaused = false;

  const abortEntry = (entry: ActiveRequestEntry | null) => {
    if (entry && !entry.abortController.signal.aborted) {
      entry.abortController.abort();
    }
  };

  const resetFeed = () => {
    feedGeneration += 1;

    const previousPrimary = activePrimary;
    const previousLoadMore = activeLoadMore;
    activePrimary = null;
    activeLoadMore = null;
    autoLoadMorePaused = false;

    abortEntry(previousPrimary);
    abortEntry(previousLoadMore);
  };

  const startPrimary = (): TrackRequestHandle => {
    resetFeed();

    const id = ++nextRequestId;
    const generation = feedGeneration;
    const abortController = new AbortController();
    const entry: ActiveRequestEntry = { id, generation, abortController };
    activePrimary = entry;

    const isCurrent = () =>
      !abortController.signal.aborted &&
      activePrimary?.id === id &&
      feedGeneration === generation;

    const cancel = () => {
      if (activePrimary?.id === id) {
        activePrimary = null;
      }
      abortEntry(entry);
    };

    const finish = () => {
      if (activePrimary?.id !== id) {
        return false;
      }
      activePrimary = null;
      return !abortController.signal.aborted && feedGeneration === generation;
    };

    return {
      id,
      generation,
      signal: abortController.signal,
      isCurrent,
      cancel,
      finish,
    };
  };

  const startLoadMore = (options?: StartLoadMoreOptions): TrackRequestHandle | null => {
    const isManual = options?.manual === true;
    if (activePrimary !== null || activeLoadMore !== null) {
      return null;
    }
    if (!isManual && autoLoadMorePaused) {
      return null;
    }

    const id = ++nextRequestId;
    const generation = feedGeneration;
    const abortController = new AbortController();
    const entry: ActiveRequestEntry = { id, generation, abortController };
    activeLoadMore = entry;

    const isCurrent = () =>
      !abortController.signal.aborted &&
      activeLoadMore?.id === id &&
      feedGeneration === generation;

    const cancel = () => {
      if (activeLoadMore?.id === id) {
        activeLoadMore = null;
      }
      abortEntry(entry);
    };

    const finish = (finishOptions?: FinishRequestOptions) => {
      if (activeLoadMore?.id !== id) {
        return false;
      }
      activeLoadMore = null;
      const isValidFinish = !abortController.signal.aborted && feedGeneration === generation;
      if (isValidFinish) {
        autoLoadMorePaused = finishOptions?.failed === true;
      }
      return isValidFinish;
    };

    return {
      id,
      generation,
      signal: abortController.signal,
      isCurrent,
      cancel,
      finish,
    };
  };

  return {
    startPrimary,
    startLoadMore,
    resetFeed,
    cancelAll: resetFeed,
    isPrimaryInFlight: () => activePrimary !== null,
    isLoadMoreInFlight: () => activeLoadMore !== null,
    isAutoLoadMorePaused: () => autoLoadMorePaused,
    getGeneration: () => feedGeneration,
  };
}
