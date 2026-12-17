import { isBlockedYoutubeVideo } from "../lib/youtube";

export type Track = {
  videoId: string;
  title: string;
  channel?: string;
  genre: string;
  focusScore: number;
  reason?: string;
  bestFor: string;
  thumbnail?: string;
  duration?: string;
  timestamp?: number;
};

export type FallbackVideo = Pick<
  Track,
  "videoId" | "title" | "channel" | "thumbnail" | "duration"
>;

export const MIN_VISIBLE_FOCUS_SCORE = 6;
export const FALLBACK_MIN_FOCUS_SCORE = MIN_VISIBLE_FOCUS_SCORE + 1;
export const FALLBACK_BASE_FOCUS_SCORE = Math.min(10, FALLBACK_MIN_FOCUS_SCORE + 1);
export const FALLBACK_FOCUS_SCORE_STEP = 0.2;

export type VisibleFocusTrackCandidate = Pick<Track, "focusScore"> &
  Partial<Pick<Track, "title" | "duration">>;

export function isVisibleFocusTrack(track: VisibleFocusTrackCandidate) {
  if (
    typeof track.focusScore !== "number" ||
    !(track.focusScore > MIN_VISIBLE_FOCUS_SCORE)
  ) {
    return false;
  }

  if (
    isBlockedYoutubeVideo({
      title: track.title,
      displayDuration: track.duration,
    }).blocked
  ) {
    return false;
  }

  return true;
}

export function filterVisibleFocusTracks<T extends VisibleFocusTrackCandidate>(tracks: T[]) {
  return tracks.filter(isVisibleFocusTrack);
}

export function getFallbackFocusScore(index: number): number {
  const safeIndex = Number.isNaN(index) ? 0 : Math.max(0, index);
  const score = Math.max(
    FALLBACK_MIN_FOCUS_SCORE,
    FALLBACK_BASE_FOCUS_SCORE - safeIndex * FALLBACK_FOCUS_SCORE_STEP
  );
  return Math.round(score * 10) / 10;
}

export function createFallbackTracks(
  videos: readonly FallbackVideo[],
  options: {
    reason: string;
    timestamp: number;
    genre?: string;
    bestFor?: string;
  }
): Track[] {
  const { reason, timestamp, genre = "ambient", bestFor = "focus" } = options;

  return videos.map((video, index) => ({
    ...video,
    focusScore: getFallbackFocusScore(index),
    genre,
    reason,
    bestFor,
    duration: video.duration || "0:00",
    timestamp,
  }));
}
