import { filterVisibleFocusTracks, isVisibleFocusTrack, Track } from "@/app/types";
import type { PlaybackSource } from "@/app/lib/likedSongs";

export type TracksUpdater = Track[] | ((previousTracks: Track[]) => Track[]);

export interface MusicPlaybackState {
  tracks: Track[];
  currentTrack: Track | null;
  isPlaying: boolean;
  playbackSource: PlaybackSource;
}

export const INITIAL_MUSIC_PLAYBACK_STATE: MusicPlaybackState = {
  tracks: [],
  currentTrack: null,
  isPlaying: false,
  playbackSource: "default",
};

export function canPlayTrack(track: Track | null | undefined): track is Track {
  return Boolean(track && isVisibleFocusTrack(track));
}

export function resolveNextIsPlaying(
  requestedPlaying: boolean,
  currentTrack: Track | null | undefined
): boolean {
  return requestedPlaying && canPlayTrack(currentTrack);
}

export function shouldRunMusicFocusTracker(
  isPlaying: boolean,
  currentTrack: Track | null | undefined
): boolean {
  return isPlaying && canPlayTrack(currentTrack);
}

export function resolveTracksUpdate(
  state: MusicPlaybackState,
  nextTracksOrUpdater: TracksUpdater,
  source: PlaybackSource = "default"
): MusicPlaybackState {
  const nextTracks =
    typeof nextTracksOrUpdater === "function"
      ? nextTracksOrUpdater(state.tracks)
      : nextTracksOrUpdater;
  const visibleTracks = filterVisibleFocusTracks(nextTracks);

  if (visibleTracks.length === 0) {
    if (
      state.tracks.length === 0 &&
      state.currentTrack === null &&
      !state.isPlaying &&
      state.playbackSource === "default"
    ) {
      return state;
    }

    return {
      tracks: [],
      currentTrack: null,
      isPlaying: false,
      playbackSource: "default",
    };
  }

  let nextCurrentTrack: Track | null = null;
  if (state.currentTrack) {
    const matchingVisibleTrack = visibleTracks.find(
      (track) => track.videoId === state.currentTrack?.videoId
    );
    if (matchingVisibleTrack) {
      nextCurrentTrack = isVisibleFocusTrack(state.currentTrack)
        ? state.currentTrack
        : matchingVisibleTrack;
    } else {
      nextCurrentTrack = visibleTracks[0] ?? null;
    }
  }

  return {
    tracks: visibleTracks,
    currentTrack: nextCurrentTrack,
    isPlaying: resolveNextIsPlaying(state.isPlaying, nextCurrentTrack),
    playbackSource: source,
  };
}

export function resolveCurrentTrackUpdate(
  state: MusicPlaybackState,
  track: Track | null
): MusicPlaybackState {
  if (!track) {
    if (
      state.currentTrack === null &&
      !state.isPlaying &&
      state.playbackSource === "default"
    ) {
      return state;
    }

    return {
      ...state,
      currentTrack: null,
      isPlaying: false,
      playbackSource: "default",
    };
  }

  const visibleTrack = isVisibleFocusTrack(track)
    ? track
    : state.tracks.find(isVisibleFocusTrack) ?? null;

  if (!visibleTrack) {
    if (
      state.currentTrack === null &&
      !state.isPlaying &&
      state.playbackSource === "default"
    ) {
      return state;
    }

    return {
      ...state,
      currentTrack: null,
      isPlaying: false,
      playbackSource: "default",
    };
  }

  return {
    ...state,
    currentTrack: visibleTrack,
    isPlaying: resolveNextIsPlaying(state.isPlaying, visibleTrack),
  };
}

export function resolveIsPlayingUpdate(
  state: MusicPlaybackState,
  playing: boolean
): MusicPlaybackState {
  const nextIsPlaying = resolveNextIsPlaying(playing, state.currentTrack);
  if (nextIsPlaying === state.isPlaying) {
    return state;
  }

  return {
    ...state,
    isPlaying: nextIsPlaying,
  };
}
