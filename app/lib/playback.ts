export const EMBED_BLOCKED_ERROR_CODES = new Set([101, 150]);

export const EMBED_BLOCKED_SKIPPING_NOTICE =
  "This track cannot play here. Skipping to the next one.";

export const EMBED_BLOCKED_SINGLE_TRACK_NOTICE =
  "This track cannot play here.";

export const EMBED_BLOCKED_ALL_TRACKS_NOTICE =
  "None of the tracks in this playlist can play here.";

export function isEmbedBlockedError(errorCode: number): boolean {
  return EMBED_BLOCKED_ERROR_CODES.has(errorCode);
}

export function findNextUnblockedTrack<T extends { videoId: string }>(
  tracks: readonly T[],
  currentVideoId: string | null | undefined,
  blockedVideoIds: ReadonlySet<string>
): T | null {
  if (tracks.length === 0) return null;

  const currentIndex = currentVideoId
    ? tracks.findIndex((track) => track.videoId === currentVideoId)
    : -1;

  for (let offset = 1; offset <= tracks.length; offset += 1) {
    const candidate = tracks[(currentIndex + offset) % tracks.length];
    if (
      candidate &&
      candidate.videoId !== currentVideoId &&
      !blockedVideoIds.has(candidate.videoId)
    ) {
      return candidate;
    }
  }

  return null;
}

export type BlockedTrackResolution<T extends { videoId: string }> =
  | {
      action: "skip";
      nextTrack: T;
      notice: string;
    }
  | {
      action: "stop";
      nextTrack: null;
      notice: string;
    };

export function resolveBlockedTrackAction<T extends { videoId: string }>(
  tracks: readonly T[],
  currentVideoId: string | null | undefined,
  blockedVideoIds: ReadonlySet<string>
): BlockedTrackResolution<T> {
  const nextTrack = findNextUnblockedTrack(
    tracks,
    currentVideoId,
    blockedVideoIds
  );

  if (nextTrack) {
    return {
      action: "skip",
      nextTrack,
      notice: EMBED_BLOCKED_SKIPPING_NOTICE,
    };
  }

  const distinctVideoIds = new Set(tracks.map((track) => track.videoId));
  const notice =
    distinctVideoIds.size > 1
      ? EMBED_BLOCKED_ALL_TRACKS_NOTICE
      : EMBED_BLOCKED_SINGLE_TRACK_NOTICE;

  return {
    action: "stop",
    nextTrack: null,
    notice,
  };
}

export type PlayerInitAttemptResult = "initialized" | "retry" | "abort";

export interface PlayerInitController {
  start: (attemptInit: () => PlayerInitAttemptResult) => void;
  cancel: () => void;
  isPending: () => boolean;
}

export function createPlayerInitController(
  retryDelayMs: number = 100
): PlayerInitController {
  let retryTimeoutId: ReturnType<typeof setTimeout> | null = null;
  let isRunning = false;
  let latestAttempt: (() => PlayerInitAttemptResult) | null = null;

  const clearRetryTimeout = () => {
    if (retryTimeoutId !== null) {
      clearTimeout(retryTimeoutId);
      retryTimeoutId = null;
    }
  };

  const cancel = () => {
    clearRetryTimeout();
    isRunning = false;
    latestAttempt = null;
  };

  const runAttempt = () => {
    retryTimeoutId = null;

    if (!isRunning || !latestAttempt) {
      return;
    }

    let status: PlayerInitAttemptResult;
    try {
      status = latestAttempt();
    } catch (error) {
      isRunning = false;
      latestAttempt = null;
      throw error;
    }

    if (status === "retry" && isRunning) {
      retryTimeoutId = setTimeout(runAttempt, retryDelayMs);
      return;
    }

    isRunning = false;
    latestAttempt = null;
  };

  const start = (attemptInit: () => PlayerInitAttemptResult) => {
    latestAttempt = attemptInit;

    if (isRunning || retryTimeoutId !== null) {
      return;
    }

    isRunning = true;
    runAttempt();
  };

  return {
    start,
    cancel,
    isPending: () => isRunning || retryTimeoutId !== null,
  };
}

export interface PlaybackProgressPlayer {
  getCurrentTime?: () => number;
  getDuration?: () => number;
}

export interface PlaybackProgressSnapshot {
  elapsedTime: number;
  progress: number;
  duration: number;
}

export function readPlaybackProgress(
  player: PlaybackProgressPlayer | null | undefined
): PlaybackProgressSnapshot | null {
  if (!player?.getCurrentTime || !player.getDuration) {
    return null;
  }

  try {
    const currentTime = player.getCurrentTime();
    const videoDuration = player.getDuration();

    if (!Number.isFinite(videoDuration) || videoDuration <= 0) {
      return null;
    }

    const safeCurrentTime =
      Number.isFinite(currentTime) && currentTime > 0
        ? Math.min(currentTime, videoDuration)
        : 0;

    return {
      elapsedTime: Math.floor(safeCurrentTime),
      progress: (safeCurrentTime / videoDuration) * 100,
      duration: Math.floor(videoDuration),
    };
  } catch {
    return null;
  }
}

export function startProgressPolling(
  getPlayer: () => PlaybackProgressPlayer | null | undefined,
  onProgress: (snapshot: PlaybackProgressSnapshot) => void,
  intervalMs: number = 100
): () => void {
  const intervalId = setInterval(() => {
    const snapshot = readPlaybackProgress(getPlayer());
    if (snapshot) {
      onProgress(snapshot);
    }
  }, intervalMs);

  return () => {
    clearInterval(intervalId);
  };
}
