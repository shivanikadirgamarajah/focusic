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
