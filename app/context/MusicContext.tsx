"use client";

import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  ReactNode,
  useEffect,
} from "react";
import type { Track } from "@/app/types";
import {
  createMusicFocusTracker,
  recordFocusMinutes,
  shouldRecordMusicFocus,
  type MusicFocusTracker,
} from "@/app/lib/focusTracking";
import { useTimerFocusStateGetter } from "@/app/context/TimerContext";
import type { PlaybackSource } from "@/app/lib/likedSongs";
import { findNextTrack } from "@/app/lib/playback";
import {
  INITIAL_MUSIC_PLAYBACK_STATE,
  resolveCurrentTrackUpdate,
  resolveIsPlayingUpdate,
  resolveTracksUpdate,
  shouldRunMusicFocusTracker,
  type MusicPlaybackState,
  type TracksUpdater,
} from "@/app/lib/musicState";

interface MusicContextType {
  currentTrack: Track | null;
  tracks: Track[];
  isPlaying: boolean;
  playbackSource: PlaybackSource;
  setCurrentTrack: (track: Track | null) => void;
  setTracks: (tracks: TracksUpdater, source?: PlaybackSource) => void;
  setIsPlaying: (playing: boolean) => void;
  playNext: () => boolean;
  musicListeningSeconds: number;
}

const MusicContext = createContext<MusicContextType | undefined>(undefined);

export function MusicProvider({ children }: { children: ReactNode }) {
  const [playbackState, setPlaybackState] = useState<MusicPlaybackState>(
    INITIAL_MUSIC_PLAYBACK_STATE
  );
  const [musicListeningSeconds, setMusicListeningSeconds] = useState(0);
  const playbackStateRef = useRef<MusicPlaybackState>(INITIAL_MUSIC_PLAYBACK_STATE);
  const focusTrackerRef = useRef<MusicFocusTracker | null>(null);
  const getTimerFocusState = useTimerFocusStateGetter();
  const getTimerFocusStateRef = useRef(getTimerFocusState);

  const { currentTrack, tracks, isPlaying, playbackSource } = playbackState;

  useEffect(() => {
    getTimerFocusStateRef.current = getTimerFocusState;
  }, [getTimerFocusState]);

  const commitPlaybackState = useCallback((nextState: MusicPlaybackState) => {
    playbackStateRef.current = nextState;
    setPlaybackState(nextState);
  }, []);

  const setTracks = useCallback(
    (nextTracksOrUpdater: TracksUpdater, source: PlaybackSource = "default") => {
      const nextState = resolveTracksUpdate(
        playbackStateRef.current,
        nextTracksOrUpdater,
        source
      );
      commitPlaybackState(nextState);
    },
    [commitPlaybackState]
  );

  const setCurrentTrack = useCallback(
    (track: Track | null) => {
      const nextState = resolveCurrentTrackUpdate(playbackStateRef.current, track);
      commitPlaybackState(nextState);

      if (!track || !nextState.currentTrack) {
        return;
      }

      // Track listen in history when a track is played
      try {
        const parsed = JSON.parse(localStorage.getItem("listenHistory") || "[]");
        const listenHistory = Array.isArray(parsed) ? parsed : [];
        listenHistory.push(nextState.currentTrack.title);
        localStorage.setItem("listenHistory", JSON.stringify(listenHistory.slice(-20))); // Keep last 20
      } catch (error) {
        console.error("Error updating listen history:", error);
      }
    },
    [commitPlaybackState]
  );

  const setIsPlaying = useCallback(
    (playing: boolean) => {
      const nextState = resolveIsPlayingUpdate(playbackStateRef.current, playing);
      commitPlaybackState(nextState);
    },
    [commitPlaybackState]
  );

  const playNext = useCallback((): boolean => {
    const { currentTrack: activeTrack, tracks: activeTracks } = playbackStateRef.current;
    const nextTrack = findNextTrack(activeTracks, activeTrack?.videoId);
    if (!nextTrack) {
      return false;
    }

    setCurrentTrack(nextTrack);
    return true;
  }, [setCurrentTrack]);

  const shouldTrackMusic = shouldRunMusicFocusTracker(isPlaying, currentTrack);

  // Track music listening time and record focus time & daily activity every minute
  useEffect(() => {
    if (!shouldTrackMusic) return;

    if (!focusTrackerRef.current) {
      focusTrackerRef.current = createMusicFocusTracker({
        onSecondsChange: setMusicListeningSeconds,
        onFocusMinute: (minutes) => {
          recordFocusMinutes(minutes);
        },
        shouldTrackFocus: () =>
          shouldRunMusicFocusTracker(
            playbackStateRef.current.isPlaying,
            playbackStateRef.current.currentTrack
          ) && shouldRecordMusicFocus(getTimerFocusStateRef.current?.()),
      });
    }

    const tracker = focusTrackerRef.current;
    tracker.start();

    return () => {
      tracker.stop();
    };
  }, [shouldTrackMusic]);

  return (
    <MusicContext.Provider value={{ currentTrack, tracks, isPlaying, playbackSource, setCurrentTrack, setTracks, setIsPlaying, playNext, musicListeningSeconds }}>
      {children}
    </MusicContext.Provider>
  );
}

export function useMusic() {
  const context = useContext(MusicContext);
  if (!context) {
    throw new Error("useMusic must be used within MusicProvider");
  }
  return context;
}
