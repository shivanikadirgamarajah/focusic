import {
  filterVisibleFocusTracks,
  type FallbackVideo,
  type Track,
} from "../types";
import { isBlockedYoutubeVideo } from "./youtube";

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
  startEnrichment: () => TrackRequestHandle;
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

export function applyClassifiedTracks(
  existingTracks: readonly Track[],
  classifiedTracks: readonly Track[],
  batchVideoIds: ReadonlySet<string>
): Track[] {
  if (
    existingTracks.length === 0 ||
    classifiedTracks.length === 0 ||
    batchVideoIds.size === 0
  ) {
    return [...existingTracks];
  }

  const firstBatchIndex = existingTracks.findIndex((track) =>
    batchVideoIds.has(track.videoId)
  );
  if (firstBatchIndex === -1) {
    return [...existingTracks];
  }

  const existingById = new Map<string, Track>();
  for (const track of existingTracks) {
    existingById.set(track.videoId, track);
  }

  const seenClassifiedIds = new Set<string>();
  const normalizedBatch: Track[] = [];
  for (const track of classifiedTracks) {
    if (!batchVideoIds.has(track.videoId) || seenClassifiedIds.has(track.videoId)) {
      continue;
    }
    const existing = existingById.get(track.videoId);
    if (!existing) {
      continue;
    }
    seenClassifiedIds.add(track.videoId);
    normalizedBatch.push({
      ...track,
      duration: track.duration || existing.duration,
      timestamp: track.timestamp ?? existing.timestamp,
    });
  }

  if (filterVisibleFocusTracks(normalizedBatch).length === 0) {
    return [...existingTracks];
  }

  normalizedBatch.sort((a, b) => (b.focusScore || 0) - (a.focusScore || 0));

  const before: Track[] = [];
  const after: Track[] = [];
  for (let i = 0; i < existingTracks.length; i++) {
    const track = existingTracks[i];
    if (batchVideoIds.has(track.videoId)) {
      continue;
    }
    if (i < firstBatchIndex) {
      before.push(track);
    } else {
      after.push(track);
    }
  }

  return [...before, ...normalizedBatch, ...after];
}

export async function classifyTracks(
  videos: readonly FallbackVideo[],
  mood: string,
  options?: {
    workType?: string;
    timestamp?: number;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  }
): Promise<Track[]> {
  const fetchFn = options?.fetchImpl ?? fetch;
  const payload: Record<string, unknown> = {
    mood,
    tracks: videos,
  };
  if (options?.workType) {
    payload.workType = options.workType;
  }

  const aiRes = await fetchFn("/api/ai/classify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: options?.signal,
  });

  if (!aiRes.ok) {
    throw new Error(`Classify API returned ${aiRes.status}`);
  }

  const aiData = (await aiRes.json()) as { result?: unknown };
  if (typeof aiData.result !== "string" || !aiData.result) {
    throw new Error("Classify API returned no result");
  }

  const classifiedTracks = JSON.parse(aiData.result) as Track[];
  if (!Array.isArray(classifiedTracks) || classifiedTracks.length === 0) {
    throw new Error("Classify API returned no tracks");
  }

  const durationMap: Record<string, string> = {};
  videos.forEach((video) => {
    if (video.duration) {
      durationMap[video.videoId] = video.duration;
    }
  });

  const timestamp = options?.timestamp;
  return classifiedTracks
    .map((track) => ({
      ...track,
      ...(timestamp !== undefined ? { timestamp } : {}),
      duration: durationMap[track.videoId] || track.duration,
    }))
    .sort((a, b) => (b.focusScore || 0) - (a.focusScore || 0));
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

  const videos = (Array.isArray(data.videos) ? data.videos : []).filter(
    (video) =>
      !isBlockedYoutubeVideo({
        title: video.title,
        displayDuration: video.duration,
      }).blocked
  );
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
  const activeEnrichments = new Set<ActiveRequestEntry>();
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
    const previousEnrichments = Array.from(activeEnrichments);
    activePrimary = null;
    activeLoadMore = null;
    activeEnrichments.clear();
    autoLoadMorePaused = false;

    abortEntry(previousPrimary);
    abortEntry(previousLoadMore);
    previousEnrichments.forEach(abortEntry);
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

  const startEnrichment = (): TrackRequestHandle => {
    const id = ++nextRequestId;
    const generation = feedGeneration;
    const abortController = new AbortController();
    const entry: ActiveRequestEntry = { id, generation, abortController };
    activeEnrichments.add(entry);

    const isCurrent = () =>
      !abortController.signal.aborted &&
      activeEnrichments.has(entry) &&
      feedGeneration === generation;

    const cancel = () => {
      activeEnrichments.delete(entry);
      abortEntry(entry);
    };

    const finish = () => {
      if (!activeEnrichments.has(entry)) {
        return false;
      }
      activeEnrichments.delete(entry);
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

  return {
    startPrimary,
    startLoadMore,
    startEnrichment,
    resetFeed,
    cancelAll: resetFeed,
    isPrimaryInFlight: () => activePrimary !== null,
    isLoadMoreInFlight: () => activeLoadMore !== null,
    isAutoLoadMorePaused: () => autoLoadMorePaused,
    getGeneration: () => feedGeneration,
  };
}
