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

const EMPTY_BLOCKED_VIDEO_IDS: ReadonlySet<string> = new Set();

export function findNextTrack<T extends { videoId: string }>(
  tracks: readonly T[],
  currentVideoId: string | null | undefined,
  blockedVideoIds: ReadonlySet<string> = EMPTY_BLOCKED_VIDEO_IDS
): T | null {
  if (!currentVideoId) return null;

  return findNextUnblockedTrack(tracks, currentVideoId, blockedVideoIds);
}

export type EndedTrackResolution<T extends { videoId: string }> =
  | {
      action: "play-next";
      nextTrack: T;
    }
  | {
      action: "stop";
      nextTrack: null;
    };

export function resolveEndedTrackAction<T extends { videoId: string }>(
  tracks: readonly T[],
  currentVideoId: string | null | undefined,
  blockedVideoIds: ReadonlySet<string> = EMPTY_BLOCKED_VIDEO_IDS
): EndedTrackResolution<T> {
  const nextTrack = findNextTrack(tracks, currentVideoId, blockedVideoIds);

  if (nextTrack) {
    return {
      action: "play-next",
      nextTrack,
    };
  }

  return {
    action: "stop",
    nextTrack: null,
  };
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

export function canStartScrubbing(
  hasPlayer: boolean,
  duration: number,
  mouseButton: number = 0
): boolean {
  return (
    mouseButton === 0 &&
    hasPlayer &&
    Number.isFinite(duration) &&
    duration > 0
  );
}

export interface ScrubPosition {
  percentage: number;
  seekTime: number;
  elapsedTime: number;
}

export function calculateScrubPosition(
  clientX: number,
  barLeft: number,
  barWidth: number,
  duration: number
): ScrubPosition | null {
  if (
    !Number.isFinite(clientX) ||
    !Number.isFinite(barLeft) ||
    !Number.isFinite(barWidth) ||
    barWidth <= 0 ||
    !Number.isFinite(duration) ||
    duration <= 0
  ) {
    return null;
  }

  const percentage = Math.max(
    0,
    Math.min(100, ((clientX - barLeft) / barWidth) * 100)
  );
  const seekTime = (percentage / 100) * duration;

  return {
    percentage,
    seekTime,
    elapsedTime: Math.floor(seekTime),
  };
}

export interface ScrubDragEventTarget {
  addEventListener: (
    type: "mousemove" | "mouseup" | "blur",
    listener: (event: Event) => void
  ) => void;
  removeEventListener: (
    type: "mousemove" | "mouseup" | "blur",
    listener: (event: Event) => void
  ) => void;
}

export interface ScrubDragStartOptions {
  hasPlayer: boolean;
  duration: number;
  mouseButton?: number;
  target: ScrubDragEventTarget;
  onMove: (clientX: number) => void;
  onDraggingChange: (isDragging: boolean) => void;
}

export interface ScrubDragController {
  start: (options: ScrubDragStartOptions) => boolean;
  cancel: () => void;
  isDragging: () => boolean;
}

export function createScrubDragController(): ScrubDragController {
  let activeCleanup: (() => void) | null = null;
  let activeOnDraggingChange: ((isDragging: boolean) => void) | null = null;
  let dragging = false;

  const cleanupListeners = () => {
    if (activeCleanup) {
      const cleanup = activeCleanup;
      activeCleanup = null;
      cleanup();
    }
  };

  const endDrag = () => {
    cleanupListeners();

    if (!dragging) {
      activeOnDraggingChange = null;
      return;
    }

    dragging = false;
    const notify = activeOnDraggingChange;
    activeOnDraggingChange = null;
    notify?.(false);
  };

  const start = ({
    hasPlayer,
    duration,
    mouseButton = 0,
    target,
    onMove,
    onDraggingChange,
  }: ScrubDragStartOptions): boolean => {
    if (!canStartScrubbing(hasPlayer, duration, mouseButton)) {
      return false;
    }

    cleanupListeners();

    const handleMouseMove = (event: Event) => {
      const clientX = (event as { clientX?: unknown }).clientX;
      if (typeof clientX !== "number") return;
      onMove(clientX);
    };

    const handleEnd = () => {
      endDrag();
    };

    target.addEventListener("mousemove", handleMouseMove);
    target.addEventListener("mouseup", handleEnd);
    target.addEventListener("blur", handleEnd);

    activeCleanup = () => {
      target.removeEventListener("mousemove", handleMouseMove);
      target.removeEventListener("mouseup", handleEnd);
      target.removeEventListener("blur", handleEnd);
    };
    activeOnDraggingChange = onDraggingChange;
    dragging = true;
    onDraggingChange(true);

    return true;
  };

  return {
    start,
    cancel: endDrag,
    isDragging: () => dragging,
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

export function isLiveTrackDuration(
  duration: string | null | undefined
): boolean {
  return duration?.trim().toUpperCase() === "LIVE";
}

export function formatPlaybackTime(
  seconds: number,
  trackDuration?: string | null
): string {
  if (isLiveTrackDuration(trackDuration)) {
    return "LIVE";
  }

  if (!Number.isFinite(seconds) || seconds <= 0) {
    return "0:00";
  }

  const totalSeconds = Math.floor(seconds);
  const hours = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}:${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  }

  return `${mins}:${secs.toString().padStart(2, "0")}`;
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

export interface YouTubePlayerStates {
  UNSTARTED: number;
  ENDED: number;
  PLAYING: number;
  PAUSED: number;
  BUFFERING: number;
  CUED: number;
}

export interface PlayerStateReader {
  getPlayerState?: () => number;
}

export interface YouTubePlaybackControllerPlayer extends PlayerStateReader {
  loadVideoById: (videoId: string) => void;
  cueVideoById?: (videoId: string) => void;
  playVideo?: () => void;
  pauseVideo?: () => void;
  stopVideo?: () => void;
}

export function getReadyPlayer<T>(
  player: T | null | undefined,
  isPlayerReady: boolean
): T | null {
  if (!isPlayerReady || !player) {
    return null;
  }

  return player;
}

export function readPlayerState(
  player: PlayerStateReader | null | undefined
): number | null {
  if (!player?.getPlayerState) {
    return null;
  }

  try {
    const state = player.getPlayerState();
    return typeof state === "number" && Number.isFinite(state) ? state : null;
  } catch {
    return null;
  }
}

export type TrackSyncResult =
  | "not-ready"
  | "stopped"
  | "blocked"
  | "loaded"
  | "cued";

export interface SyncTrackOptions {
  player: YouTubePlaybackControllerPlayer | null | undefined;
  isPlayerReady: boolean;
  videoId: string | null | undefined;
  isPlaying: boolean;
  blockedVideoIds: ReadonlySet<string>;
  playbackSync: Pick<
    PlaybackStateSyncController,
    "markPlaybackTransition" | "markPlaybackStopped"
  >;
  onBlockedTrack: (videoId: string) => void;
  stopWhenEmpty?: boolean;
}

export function syncTrackToPlayer({
  player,
  isPlayerReady,
  videoId,
  isPlaying,
  blockedVideoIds,
  playbackSync,
  onBlockedTrack,
  stopWhenEmpty = true,
}: SyncTrackOptions): TrackSyncResult {
  const readyPlayer = getReadyPlayer(player, isPlayerReady);
  if (!readyPlayer) {
    return "not-ready";
  }

  if (!videoId) {
    playbackSync.markPlaybackStopped();
    if (stopWhenEmpty) {
      readyPlayer.stopVideo?.();
    }
    return "stopped";
  }

  if (blockedVideoIds.has(videoId)) {
    onBlockedTrack(videoId);
    return "blocked";
  }

  if (isPlaying) {
    playbackSync.markPlaybackTransition();
    readyPlayer.loadVideoById(videoId);
    return "loaded";
  }

  playbackSync.markPlaybackStopped();
  readyPlayer.cueVideoById?.(videoId);
  return "cued";
}

export type PlaybackSyncResult =
  | "not-ready"
  | "no-track"
  | "blocked"
  | "already-playing"
  | "played"
  | "already-paused"
  | "paused";

export interface SyncPlayStateOptions {
  player: YouTubePlaybackControllerPlayer | null | undefined;
  isPlayerReady: boolean;
  activeVideoId: string | null | undefined;
  isPlaying: boolean;
  blockedVideoIds: ReadonlySet<string>;
  canSkipBlocked?: boolean;
  youtubeStates?: YouTubePlayerStates;
  playbackSync: Pick<
    PlaybackStateSyncController,
    "markPlaybackTransition" | "markPlaybackStopped"
  >;
  onBlockedTrack: (videoId: string) => void;
}

export function syncPlayStateToPlayer({
  player,
  isPlayerReady,
  activeVideoId,
  isPlaying,
  blockedVideoIds,
  canSkipBlocked = true,
  youtubeStates,
  playbackSync,
  onBlockedTrack,
}: SyncPlayStateOptions): PlaybackSyncResult {
  const readyPlayer = getReadyPlayer(player, isPlayerReady);
  if (!readyPlayer) {
    return "not-ready";
  }

  if (!activeVideoId) {
    playbackSync.markPlaybackStopped();
    return "no-track";
  }

  if (isPlaying && blockedVideoIds.has(activeVideoId)) {
    if (canSkipBlocked) {
      onBlockedTrack(activeVideoId);
    }
    return "blocked";
  }

  const playerState = readPlayerState(readyPlayer);

  if (isPlaying) {
    if (youtubeStates && playerState === youtubeStates.PLAYING) {
      return "already-playing";
    }
    playbackSync.markPlaybackTransition();
    readyPlayer.playVideo?.();
    return "played";
  }

  playbackSync.markPlaybackStopped();
  if (
    youtubeStates &&
    (playerState === youtubeStates.PAUSED ||
      playerState === youtubeStates.ENDED)
  ) {
    return "already-paused";
  }
  readyPlayer.pauseVideo?.();
  return "paused";
}

export interface PlaybackStateSyncOptions {
  isPlaying: () => boolean;
  isSkipPending?: () => boolean;
  getPlayer?: () => PlayerStateReader | null | undefined;
  onPlaying: () => void;
  onPaused: () => void;
  onEnded: () => void;
  pauseConfirmDelayMs?: number;
  transitionWindowMs?: number;
}

export interface PlaybackStateSyncController {
  markPlaybackTransition: () => void;
  markPlaybackStopped: () => void;
  handleStateChange: (state: number, playerStates: YouTubePlayerStates) => void;
  cancel: () => void;
}

export function createPlaybackStateSyncController({
  isPlaying,
  isSkipPending = () => false,
  getPlayer,
  onPlaying,
  onPaused,
  onEnded,
  pauseConfirmDelayMs = 400,
  transitionWindowMs = 1000,
}: PlaybackStateSyncOptions): PlaybackStateSyncController {
  let transitionTimeoutId: ReturnType<typeof setTimeout> | null = null;
  let pauseConfirmTimeoutId: ReturnType<typeof setTimeout> | null = null;
  let transitionPending = false;

  const clearTransitionWindow = () => {
    if (transitionTimeoutId !== null) {
      clearTimeout(transitionTimeoutId);
      transitionTimeoutId = null;
    }
    transitionPending = false;
  };

  const clearPauseConfirm = () => {
    if (pauseConfirmTimeoutId !== null) {
      clearTimeout(pauseConfirmTimeoutId);
      pauseConfirmTimeoutId = null;
    }
  };

  const cancel = () => {
    clearTransitionWindow();
    clearPauseConfirm();
  };

  const markPlaybackTransition = () => {
    clearPauseConfirm();
    clearTransitionWindow();
    transitionPending = true;
    transitionTimeoutId = setTimeout(() => {
      transitionTimeoutId = null;
      transitionPending = false;
    }, transitionWindowMs);
  };

  const markPlaybackStopped = () => {
    cancel();
  };

  const handleStateChange = (
    state: number,
    playerStates: YouTubePlayerStates
  ) => {
    if (state === playerStates.PLAYING) {
      cancel();
      onPlaying();
      return;
    }

    if (
      state === playerStates.UNSTARTED ||
      state === playerStates.BUFFERING
    ) {
      clearPauseConfirm();
      return;
    }

    if (state === playerStates.CUED) {
      return;
    }

    if (state === playerStates.PAUSED) {
      if (!isPlaying()) {
        cancel();
        return;
      }

      if (isSkipPending()) {
        clearPauseConfirm();
        return;
      }

      if (!transitionPending) {
        clearPauseConfirm();
        onPaused();
        return;
      }

      if (pauseConfirmTimeoutId !== null) {
        return;
      }

      pauseConfirmTimeoutId = setTimeout(() => {
        pauseConfirmTimeoutId = null;

        if (!isPlaying() || isSkipPending()) {
          return;
        }

        const liveState = readPlayerState(getPlayer?.());
        if (
          liveState === playerStates.PLAYING ||
          liveState === playerStates.BUFFERING ||
          liveState === playerStates.UNSTARTED ||
          liveState === playerStates.ENDED
        ) {
          if (liveState === playerStates.PLAYING) {
            clearTransitionWindow();
          }
          return;
        }

        clearTransitionWindow();
        onPaused();
      }, pauseConfirmDelayMs);
      return;
    }

    if (state === playerStates.ENDED) {
      cancel();
      onEnded();
    }
  };

  return {
    markPlaybackTransition,
    markPlaybackStopped,
    handleStateChange,
    cancel,
  };
}
