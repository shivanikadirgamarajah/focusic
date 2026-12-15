import type { Track } from "@/app/types";

export interface TrackRequestHandle {
  readonly id: number;
  readonly generation: number;
  readonly signal: AbortSignal;
  isCurrent: () => boolean;
  cancel: () => void;
  finish: () => boolean;
}

export interface TrackFeedRequestController {
  startPrimary: () => TrackRequestHandle;
  startLoadMore: () => TrackRequestHandle | null;
  resetFeed: () => void;
  cancelAll: () => void;
  isPrimaryInFlight: () => boolean;
  isLoadMoreInFlight: () => boolean;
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

export function createTrackFeedRequestController(): TrackFeedRequestController {
  let feedGeneration = 0;
  let nextRequestId = 0;
  let activePrimary: ActiveRequestEntry | null = null;
  let activeLoadMore: ActiveRequestEntry | null = null;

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

  const startLoadMore = (): TrackRequestHandle | null => {
    if (activePrimary !== null || activeLoadMore !== null) {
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

    const finish = () => {
      if (activeLoadMore?.id !== id) {
        return false;
      }
      activeLoadMore = null;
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
    resetFeed,
    cancelAll: resetFeed,
    isPrimaryInFlight: () => activePrimary !== null,
    isLoadMoreInFlight: () => activeLoadMore !== null,
    getGeneration: () => feedGeneration,
  };
}
