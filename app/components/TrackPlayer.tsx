"use client";

import Image from "next/image";
import { useEffect, useState, useSyncExternalStore, type MouseEvent } from "react";
import { Track } from "@/app/types";
import { useMusic } from "@/app/context/MusicContext";
import {
  getLikedSongIdsSnapshot,
  getServerLikedSongIdsSnapshot,
  subscribeToLikedSongs,
  toggleLikedSong,
} from "@/app/lib/likedSongs";

function subscribeToFullscreen(callback: () => void) {
  document.addEventListener("fullscreenchange", callback);
  return () => {
    document.removeEventListener("fullscreenchange", callback);
  };
}

function getFullscreenSnapshot() {
  return Boolean(document.fullscreenElement);
}

function getServerFullscreenSnapshot() {
  return false;
}

interface TrackPlayerProps {
  track: Track;
  onNext: () => void;
  nextLabel?: string;
}

export default function TrackPlayer({
  track,
  onNext,
  nextLabel = "Shuffle",
}: TrackPlayerProps) {

  const [showInsights, setShowInsights] = useState(false);
  const { setIsPlaying, setCurrentTrack, isPlaying, currentTrack } = useMusic();
  const isCurrentTrack = currentTrack?.videoId === track.videoId;
  const shouldPlayPreview = isCurrentTrack && isPlaying;
  const glowVideoId = currentTrack?.videoId ?? track.videoId;
  const [loadedGlowVideoId, setLoadedGlowVideoId] = useState(glowVideoId);

  useEffect(() => {
    if (!glowVideoId || glowVideoId === loadedGlowVideoId) return;

    let cancelled = false;
    const preloader = new window.Image();

    const commit = () => {
      if (!cancelled) {
        setLoadedGlowVideoId(glowVideoId);
      }
    };

    const handleReady = () => {
      if (cancelled) return;
      if (typeof preloader.decode === "function") {
        void preloader.decode().then(commit, commit);
      } else {
        commit();
      }
    };

    preloader.onload = handleReady;
    preloader.src = `https://i.ytimg.com/vi/${glowVideoId}/mqdefault.jpg`;

    if (preloader.complete && preloader.naturalWidth > 0) {
      void Promise.resolve().then(handleReady);
    }

    return () => {
      cancelled = true;
      preloader.onload = null;
    };
  }, [glowVideoId, loadedGlowVideoId]);

  const likedSongIds = useSyncExternalStore(
    subscribeToLikedSongs,
    getLikedSongIdsSnapshot,
    getServerLikedSongIdsSnapshot
  );
  const isLiked = likedSongIds.has(track.videoId);
  const isFullscreen = useSyncExternalStore(
    subscribeToFullscreen,
    getFullscreenSnapshot,
    getServerFullscreenSnapshot
  );

  function handlePlayPause() {
    if (isCurrentTrack) {
      setIsPlaying(!isPlaying);
    } else {
      setCurrentTrack(track);
      setIsPlaying(true);
    }
  }

  function handleToggleLike() {
    toggleLikedSong(track);
  }

  async function handleToggleFullscreen(e: MouseEvent<HTMLButtonElement>) {
    e.stopPropagation();

    if (!isCurrentTrack) {
      setCurrentTrack(track);
    }

    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
      }
    } catch (error) {
      console.error("Fullscreen failed:", error);
    }
  }

  return (
    <section className="space-y-4">
      <h2 className="relative z-10 text-2xl font-bold">{track.title}</h2>

      <div className="relative">
        {!isFullscreen && loadedGlowVideoId && (
          <div aria-hidden="true" className="video-ambient-glow">
            <Image
              src={`https://i.ytimg.com/vi/${loadedGlowVideoId}/mqdefault.jpg`}
              alt=""
              fill
              sizes="(max-width: 768px) 100vw, 800px"
              loading="eager"
              decoding="sync"
              unoptimized
              className="object-cover"
            />
          </div>
        )}

        <div
          id="focusic-video-slot"
          className="relative aspect-video min-h-[200px] w-full bg-black rounded-lg overflow-hidden cursor-pointer"
          onClick={handlePlayPause}
        >
          {!isFullscreen && (
            <button
              type="button"
              onClick={handleToggleFullscreen}
              className="absolute bottom-3 right-3 z-[91] cursor-pointer rounded-lg bg-black/60 px-3 py-1.5 text-white backdrop-blur-sm transition hover:bg-black/80"
              title="Expand player"
              aria-label="Expand player"
              aria-expanded={isFullscreen}
            >
              <span aria-hidden="true">⛶</span>
            </button>
          )}
        </div>
      </div>

      <div className="relative z-10 flex gap-3">
        <button
          onClick={handlePlayPause}
          className="rounded-lg bg-green-600 px-4 py-2 font-semibold text-white hover:bg-green-700 transition"
        >
          {shouldPlayPreview ? "⏸" : "▶"}
        </button>
        <button
          onClick={() => setShowInsights(!showInsights)}
          className={`rounded-lg px-4 py-2 font-serif text-lg font-bold italic transition ${showInsights
              ? "bg-purple-600 text-white hover:bg-purple-700"
              : "bg-gray-700 text-purple-200 hover:bg-gray-600"
            }`}
          title="Insights"
          aria-label="Insights"
        >
          i
        </button>
        <button
          onClick={onNext}
          className="rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white hover:bg-blue-700 transition"
        >
          {nextLabel}
        </button>
        <button
          onClick={handleToggleLike}
          className={`rounded-lg px-4 py-2 font-semibold transition ${isLiked ? "bg-red-600 hover:bg-red-700" : "bg-gray-700 hover:bg-gray-600"
            }`}
          title={isLiked ? "Unlike" : "Like"}
          aria-label={isLiked ? "Unlike" : "Like"}
        >
          <svg
            className={`h-5 w-5 transition ${isLiked ? "fill-white text-white" : "text-white"}`}
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth="2"
            fill={isLiked ? "currentColor" : "none"}
          >
            <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
          </svg>
        </button>
      </div>

      {showInsights && (
        <div className="relative z-10 space-y-2 text-sm bg-gray-900 rounded-lg p-4 border border-gray-700">
          {track.genre && (
            <p>
              <strong>Genre:</strong> {track.genre}
            </p>
          )}
          {track.bestFor && (
            <p>
              <strong>Best for:</strong> {track.bestFor}
            </p>
          )}
          {track.reason && (
            <p>
              <strong>Why:</strong> {track.reason}
            </p>
          )}
        </div>
      )}
    </section>
  );

}
