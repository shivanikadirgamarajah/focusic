"use client";

import { useMusic } from "@/app/context/MusicContext";
import TrackList from "@/app/components/TrackList";
import TrackPlayer from "@/app/components/TrackPlayer";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { filterVisibleFocusTracks, type Track } from "@/app/types";
import {
  getLikedSongsSnapshot,
  getNextLikedTrack,
  getServerLikedSongsSnapshot,
  resolveLikedSongsPlaybackUpdate,
  subscribeToLikedSongs,
} from "@/app/lib/likedSongs";

export default function LikedSongsPage() {
  const {
    currentTrack,
    tracks,
    playbackSource,
    setCurrentTrack,
    setIsPlaying,
    setTracks,
    playNext,
  } = useMusic();
  const likedSongs = useSyncExternalStore(
    subscribeToLikedSongs,
    getLikedSongsSnapshot,
    getServerLikedSongsSnapshot
  );
  const previousLikedIdsRef = useRef<Set<string> | null>(null);

  const handleSelectTrack = (track: Track) => {
    setTracks(likedSongs, "liked-songs");
    setCurrentTrack(track);
    setIsPlaying(true);
  };

  const handlePlayNext = () => {
    if (playbackSource !== "liked-songs") {
      playNext();
      return;
    }

    const nextTrack = getNextLikedTrack(likedSongs, currentTrack);
    if (!nextTrack) {
      setCurrentTrack(null);
      return;
    }

    setTracks(likedSongs, "liked-songs");
    setCurrentTrack(nextTrack);
    setIsPlaying(true);
  };

  // Keep Liked Songs playback queue in sync and clear currentTrack only if
  // the active Liked Songs track was unliked (including the last liked song).
  useEffect(() => {
    const action = resolveLikedSongsPlaybackUpdate({
      playbackSource,
      currentTrack,
      currentQueue: tracks,
      previousLikedIds: previousLikedIdsRef.current,
      likedSongs,
    });

    previousLikedIdsRef.current = new Set(
      likedSongs.map((track) => track.videoId)
    );

    if (action.type === "clear-current-track") {
      setTracks(action.nextQueue, "liked-songs");
      setCurrentTrack(null);
      return;
    }

    if (action.type === "sync-queue") {
      setTracks(action.nextQueue, "liked-songs");
    }
  }, [likedSongs, currentTrack, tracks, playbackSource, setTracks, setCurrentTrack]);

  const visibleLikedSongs = filterVisibleFocusTracks(likedSongs);
  const isCurrentTrackInLikedSongs = Boolean(
    currentTrack && visibleLikedSongs.some((track) => track.videoId === currentTrack.videoId)
  );

  return (
    <main className="min-h-screen bg-black text-white pb-32">
      <div className="max-w-7xl mx-auto px-4 py-8">
        <h1 className="text-3xl font-bold mb-2">Liked Songs</h1>
        <p className="text-gray-400 mb-8">
          {visibleLikedSongs.length} {visibleLikedSongs.length === 1 ? "song" : "songs"}
        </p>

        {visibleLikedSongs.length === 0 ? (
          <div className="text-center py-16">
            <p className="text-gray-400 text-lg">No liked songs yet</p>
            <p className="text-gray-500 text-sm mt-2">Songs you like will appear here</p>
          </div>
        ) : (
          <TrackList
            tracks={visibleLikedSongs}
            currentTrack={currentTrack}
            onSelectTrack={handleSelectTrack}
          />
        )}
      </div>

      {playbackSource === "liked-songs" && isCurrentTrackInLikedSongs && currentTrack && (
        <TrackPlayer track={currentTrack} onNext={handlePlayNext} nextLabel="Next" />
      )}
    </main>
  );
}
