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
import { filterVisibleFocusTracks, isVisibleFocusTrack, Track } from "@/app/types";
import {
  createMusicFocusTracker,
  recordFocusMinutes,
  shouldRecordMusicFocus,
  type MusicFocusTracker,
} from "@/app/lib/focusTracking";
import { useTimerFocusStateGetter } from "@/app/context/TimerContext";
import type { PlaybackSource } from "@/app/lib/likedSongs";
import { findNextTrack } from "@/app/lib/playback";

type TracksUpdater = Track[] | ((previousTracks: Track[]) => Track[]);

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
  const [currentTrack, setCurrentTrackState] = useState<Track | null>(null);
  const [tracks, setTracksState] = useState<Track[]>([]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSource, setPlaybackSource] = useState<PlaybackSource>("default");
  const [musicListeningSeconds, setMusicListeningSeconds] = useState(0);
  const currentTrackRef = useRef<Track | null>(null);
  const tracksRef = useRef<Track[]>([]);
  const focusTrackerRef = useRef<MusicFocusTracker | null>(null);
  const getTimerFocusState = useTimerFocusStateGetter();
  const getTimerFocusStateRef = useRef(getTimerFocusState);

  useEffect(() => {
    currentTrackRef.current = currentTrack;
  }, [currentTrack]);

  useEffect(() => {
    getTimerFocusStateRef.current = getTimerFocusState;
  }, [getTimerFocusState]);

  const setTracks = useCallback(
    (nextTracksOrUpdater: TracksUpdater, source: PlaybackSource = "default") => {
      const nextTracks =
        typeof nextTracksOrUpdater === "function"
          ? nextTracksOrUpdater(tracksRef.current)
          : nextTracksOrUpdater;
      const visibleTracks = filterVisibleFocusTracks(nextTracks);
      tracksRef.current = visibleTracks;
      setTracksState(visibleTracks);
      setPlaybackSource(visibleTracks.length > 0 ? source : "default");

      if (visibleTracks.length === 0) {
        currentTrackRef.current = null;
        setCurrentTrackState(null);
        setIsPlaying(false);
        return;
      }

      setCurrentTrackState((previousTrack) => {
        if (!previousTrack) return previousTrack;
        const currentTrackIsVisible = visibleTracks.some(
          (track) => track.videoId === previousTrack.videoId
        );
        return currentTrackIsVisible ? previousTrack : visibleTracks[0] || null;
      });
    },
    []
  );

  const setCurrentTrack = useCallback((track: Track | null) => {
    if (!track) {
      currentTrackRef.current = null;
      setCurrentTrackState(null);
      setIsPlaying(false);
      setPlaybackSource("default");
      return;
    }

    const visibleTrack = isVisibleFocusTrack(track) ? track : tracksRef.current[0] || null;

    currentTrackRef.current = visibleTrack;
    setCurrentTrackState(visibleTrack);
    if (!visibleTrack) {
      setIsPlaying(false);
      setPlaybackSource("default");
      return;
    }

    // Track listen in history when a track is played
    try {
      const parsed = JSON.parse(localStorage.getItem("listenHistory") || "[]");
      const listenHistory = Array.isArray(parsed) ? parsed : [];
      listenHistory.push(visibleTrack.title);
      localStorage.setItem("listenHistory", JSON.stringify(listenHistory.slice(-20))); // Keep last 20
    } catch (error) {
      console.error("Error updating listen history:", error);
    }
  }, []);

  const playNext = useCallback((): boolean => {
    const activeTrack = currentTrackRef.current;
    const activeTracks = tracksRef.current;
    const nextTrack = findNextTrack(activeTracks, activeTrack?.videoId);
    if (!nextTrack) {
      return false;
    }

    setCurrentTrack(nextTrack);
    return true;
  }, [setCurrentTrack]);

  // Track music listening time and record focus time & daily activity every minute
  useEffect(() => {
    if (!isPlaying) return;

    if (!focusTrackerRef.current) {
      focusTrackerRef.current = createMusicFocusTracker({
        onSecondsChange: setMusicListeningSeconds,
        onFocusMinute: (minutes) => {
          recordFocusMinutes(minutes);
        },
        shouldTrackFocus: () =>
          shouldRecordMusicFocus(getTimerFocusStateRef.current?.()),
      });
    }

    const tracker = focusTrackerRef.current;
    tracker.start();

    return () => {
      tracker.stop();
    };
  }, [isPlaying]);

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
