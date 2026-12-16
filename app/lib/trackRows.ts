import {
  filterVisibleFocusTracks,
  isVisibleFocusTrack,
  type Track,
} from "../types";

export const TRACK_GRID_SM_BREAKPOINT_PX = 640;
export const TRACK_GRID_MD_BREAKPOINT_PX = 768;
export const DEFAULT_TRACK_GRID_COLUMNS = 4;
export const MAX_LOAD_MORE_FETCHES_PER_ROW = 3;
export const PRELOAD_VIEWPORTS_AHEAD = 2;
export const LOAD_MORE_ROOT_MARGIN = `0px 0px ${PRELOAD_VIEWPORTS_AHEAD * 100}% 0px`;

export interface SentinelPreloadCheckInput {
  sentinelTop: number;
  sentinelWidth: number;
  sentinelHeight: number;
  viewportHeight: number;
  viewportsAhead?: number;
}

export interface SentinelLayoutSnapshot {
  visibleTrackCount: number;
  columns: number;
  sentinelDocumentTop: number;
  viewportWidth: number;
  scrollY: number;
}

export function isSentinelWithinPreloadDistance({
  sentinelTop,
  sentinelWidth,
  sentinelHeight,
  viewportHeight,
  viewportsAhead = PRELOAD_VIEWPORTS_AHEAD,
}: SentinelPreloadCheckInput): boolean {
  if (
    !Number.isFinite(sentinelTop) ||
    !Number.isFinite(sentinelWidth) ||
    !Number.isFinite(sentinelHeight) ||
    !Number.isFinite(viewportHeight) ||
    viewportHeight <= 0
  ) {
    return false;
  }

  if (sentinelWidth <= 0 && sentinelHeight <= 0) {
    return false;
  }

  const safeViewportsAhead = Math.max(0, viewportsAhead);
  const maxSentinelTop = viewportHeight * (1 + safeViewportsAhead);
  return sentinelTop < maxSentinelTop;
}

export function hasSentinelLayoutStalled(
  previous: SentinelLayoutSnapshot | null,
  current: SentinelLayoutSnapshot
): boolean {
  if (!previous) {
    return false;
  }

  if (
    previous.columns !== current.columns ||
    previous.viewportWidth !== current.viewportWidth ||
    Math.abs(previous.scrollY - current.scrollY) >= 1
  ) {
    return false;
  }

  const previousRows = Math.ceil(
    Math.max(0, previous.visibleTrackCount) / Math.max(1, previous.columns)
  );
  const currentRows = Math.ceil(
    Math.max(0, current.visibleTrackCount) / Math.max(1, current.columns)
  );

  if (currentRows <= previousRows) {
    return false;
  }

  return current.sentinelDocumentTop <= previous.sentinelDocumentTop;
}

export function getTrackGridColumnCount(viewportWidth?: number): number {
  if (
    typeof viewportWidth !== "number" ||
    !Number.isFinite(viewportWidth) ||
    viewportWidth <= 0
  ) {
    return DEFAULT_TRACK_GRID_COLUMNS;
  }

  if (viewportWidth < TRACK_GRID_SM_BREAKPOINT_PX) {
    return 2;
  }

  if (viewportWidth < TRACK_GRID_MD_BREAKPOINT_PX) {
    return 3;
  }

  return 4;
}

export function getCurrentTrackGridColumnCount(): number {
  if (typeof window === "undefined") {
    return DEFAULT_TRACK_GRID_COLUMNS;
  }

  return getTrackGridColumnCount(window.innerWidth);
}

export function getTracksToLoadForNextRow(
  visibleTrackCount: number,
  columns: number
): number {
  const safeColumns = Math.max(1, Math.floor(columns));
  const safeVisibleCount = Math.max(0, Math.floor(visibleTrackCount));
  const currentRows = Math.ceil(safeVisibleCount / safeColumns);
  const targetVisibleCount = (currentRows + 1) * safeColumns;

  return targetVisibleCount - safeVisibleCount;
}

export function splitInitialTracksForGrid(
  tracks: readonly Track[],
  columns: number,
  hasMorePages: boolean
): { visibleTracks: Track[]; bufferedTracks: Track[] } {
  const safeColumns = Math.max(1, Math.floor(columns));
  const eligibleVisibleCount = filterVisibleFocusTracks([...tracks]).length;

  if (!hasMorePages || eligibleVisibleCount <= safeColumns) {
    return {
      visibleTracks: [...tracks],
      bufferedTracks: [],
    };
  }

  const targetVisibleCount =
    Math.floor(eligibleVisibleCount / safeColumns) * safeColumns;

  const visibleTracks: Track[] = [];
  const bufferedTracks: Track[] = [];
  let includedVisible = 0;

  for (const track of tracks) {
    if (includedVisible < targetVisibleCount) {
      visibleTracks.push(track);
      if (isVisibleFocusTrack(track)) {
        includedVisible += 1;
      }
    } else if (isVisibleFocusTrack(track)) {
      bufferedTracks.push(track);
    }
  }

  return {
    visibleTracks,
    bufferedTracks,
  };
}

export function appendUniqueVisibleTracksToBuffer(
  existingTracks: readonly Track[],
  currentBuffer: readonly Track[],
  incomingTracks: readonly Track[]
): Track[] {
  const seenVideoIds = new Set(existingTracks.map((track) => track.videoId));
  const nextBuffer: Track[] = [];

  for (const track of currentBuffer) {
    if (seenVideoIds.has(track.videoId) || !isVisibleFocusTrack(track)) {
      continue;
    }
    seenVideoIds.add(track.videoId);
    nextBuffer.push(track);
  }

  for (const track of incomingTracks) {
    if (seenVideoIds.has(track.videoId) || !isVisibleFocusTrack(track)) {
      continue;
    }
    seenVideoIds.add(track.videoId);
    nextBuffer.push(track);
  }

  return nextBuffer;
}

export function takeNextRowFromBuffer(
  existingTracks: readonly Track[],
  currentBuffer: readonly Track[],
  count: number
): { taken: Track[]; remaining: Track[] } {
  const eligible = appendUniqueVisibleTracksToBuffer(
    existingTracks,
    currentBuffer,
    []
  );
  const safeCount = Math.max(0, Math.floor(count));

  return {
    taken: eligible.slice(0, safeCount),
    remaining: eligible.slice(safeCount),
  };
}

export function applyClassifiedTracksToBuffer(
  bufferedTracks: readonly Track[],
  classifiedTracks: readonly Track[],
  batchVideoIds: ReadonlySet<string>
): Track[] {
  if (
    bufferedTracks.length === 0 ||
    classifiedTracks.length === 0 ||
    batchVideoIds.size === 0
  ) {
    return [...bufferedTracks];
  }

  const firstBatchIndex = bufferedTracks.findIndex((track) =>
    batchVideoIds.has(track.videoId)
  );
  if (firstBatchIndex === -1) {
    return [...bufferedTracks];
  }

  const existingById = new Map<string, Track>();
  for (const track of bufferedTracks) {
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
    const mergedTrack: Track = {
      ...track,
      duration: track.duration || existing.duration,
      timestamp: track.timestamp ?? existing.timestamp,
    };
    if (isVisibleFocusTrack(mergedTrack)) {
      normalizedBatch.push(mergedTrack);
    }
  }

  normalizedBatch.sort((a, b) => (b.focusScore || 0) - (a.focusScore || 0));

  const before: Track[] = [];
  const after: Track[] = [];
  for (let i = 0; i < bufferedTracks.length; i++) {
    const track = bufferedTracks[i];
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
