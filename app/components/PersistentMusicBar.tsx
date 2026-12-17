"use client";

import Image from "next/image";
import { useMusic } from "@/app/context/MusicContext";
import { useState, useEffect, useLayoutEffect, useRef, useCallback, useSyncExternalStore } from "react";
import {
  getLikedSongIdsSnapshot,
  getServerLikedSongIdsSnapshot,
  subscribeToLikedSongs,
  toggleLikedSong,
} from "@/app/lib/likedSongs";
import {
  calculateScrubPosition,
  canStartScrubbing,
  createPlaybackStateSyncController,
  createPlayerInitController,
  createScrubDragController,
  findNextTrack,
  formatPlaybackTime,
  getReadyPlayer,
  isEmbedBlockedError,
  PlaybackStateSyncController,
  PlayerInitAttemptResult,
  PlayerInitController,
  readPlaybackProgress,
  resolveBlockedTrackAction,
  resolveEndedTrackAction,
  ScrubDragController,
  startProgressPolling,
  syncPlayStateToPlayer,
  syncTrackToPlayer,
} from "@/app/lib/playback";

type YouTubePlayer = {
  getIframe?: () => HTMLIFrameElement;
  loadVideoById: (videoId: string) => void;
  cueVideoById?: (videoId: string) => void;
  pauseVideo?: () => void;
  playVideo?: () => void;
  stopVideo?: () => void;
  destroy?: () => void;
  getCurrentTime?: () => number;
  getDuration?: () => number;
  getPlayerState?: () => number;
  seekTo?: (seconds: number) => void;

};

type YouTubeEvent = {
  data: number;
};

declare global {
  interface Window {
    YT?: {
      Player?: new (
        elementId: string,
        options: {
          height: string;
          width: string;
          videoId: string;
          playerVars?: {
            controls?: number;
            fs?: number;
            disablekb?: number;
            iv_load_policy?: number;
            playsinline?: number;
          };
          events: {
            onReady: () => void;
            onStateChange: (event: YouTubeEvent) => void;
            onError: (event: YouTubeEvent) => void;
          };
        }
      ) => YouTubePlayer;
      PlayerState: {
        UNSTARTED: number;
        ENDED: number;
        PLAYING: number;
        PAUSED: number;
        BUFFERING: number;
        CUED: number;
      };
    };
    onYouTubeIframeAPIReady: () => void;
  }
}

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

export default function PersistentMusicBar() {
  const { currentTrack, tracks, isPlaying, setCurrentTrack, setIsPlaying, playNext } = useMusic();
  const [playbackProgress, setPlaybackProgress] = useState<{
    videoId: string | null;
    progress: number;
    elapsedTime: number;
    duration: number;
  }>({
    videoId: null,
    progress: 0,
    elapsedTime: 0,
    duration: 0,
  });
  const [isDragging, setIsDragging] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [isIdle, setIsIdle] = useState(false);
  const [isPlayerReady, setIsPlayerReady] = useState(false);
  const activeVideoId = currentTrack?.videoId ?? null;
  const isCurrentTrackProgress = playbackProgress.videoId === activeVideoId;
  const progress = isCurrentTrackProgress ? playbackProgress.progress : 0;
  const elapsedTime = isCurrentTrackProgress ? playbackProgress.elapsedTime : 0;
  const duration = isCurrentTrackProgress ? playbackProgress.duration : 0;
  const effectiveExpanded = Boolean(isExpanded && currentTrack);
  const likedSongIds = useSyncExternalStore(
    subscribeToLikedSongs,
    getLikedSongIdsSnapshot,
    getServerLikedSongIdsSnapshot
  );
  const isLiked = Boolean(currentTrack?.videoId && likedSongIds.has(currentTrack.videoId));
  const [playbackNotice, setPlaybackNotice] = useState<{ videoId: string; message: string } | null>(null);
  const progressBarRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<YouTubePlayer | null>(null);
  const isPlayerReadyRef = useRef(false);
  const setCurrentTrackRef = useRef(setCurrentTrack);
  const playNextRef = useRef(playNext);
  const isPlayingRef = useRef(isPlaying);
  const isNavigatingRef = useRef(false);
  const currentTrackRef = useRef(currentTrack);
  const tracksRef = useRef(tracks);
  const blockedVideoIdsRef = useRef(new Set<string>());
  const skipTimeoutRef = useRef<number | null>(null);
  const queuedSkipVideoIdRef = useRef<string | null>(null);
  const playerInitControllerRef = useRef<PlayerInitController | null>(null);
  const scrubControllerRef = useRef<ScrubDragController | null>(null);
  const durationRef = useRef(duration);
  const playbackSyncControllerRef = useRef<PlaybackStateSyncController | null>(null);
  const positionPlayerRef = useRef<(() => void) | null>(null);

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
      }
    } catch (error) {
      console.error("Fullscreen failed:", error);
    }
  };

  useEffect(() => {
    document.documentElement.classList.toggle("focusic-expanded", effectiveExpanded);

    if (!currentTrack && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }

    return () => {
      document.documentElement.classList.remove("focusic-expanded");
    };
  }, [effectiveExpanded, currentTrack]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsExpanded(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsExpanded(Boolean(document.fullscreenElement));
    };

    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
    };
  }, []);

  useEffect(() => {
    if (!effectiveExpanded) return;

    let idleTimeout: number;
    const resetIdleTimeout = () => {
      setIsIdle(false);
      window.clearTimeout(idleTimeout);
      idleTimeout = window.setTimeout(() => setIsIdle(true), 7_000);
    };

    resetIdleTimeout();
    window.addEventListener("mousemove", resetIdleTimeout);

    return () => {
      window.clearTimeout(idleTimeout);
      window.removeEventListener("mousemove", resetIdleTimeout);
    };
  }, [effectiveExpanded]);

  // Keep refs in sync with context callbacks
  useEffect(() => {
    setCurrentTrackRef.current = setCurrentTrack;
  }, [setCurrentTrack]);

  useEffect(() => {
    playNextRef.current = playNext;
  }, [playNext]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  const requestPlayback = useCallback((playing: boolean) => {
    isPlayingRef.current = playing;
    setIsPlaying(playing);
  }, [setIsPlaying]);

  const requestPlaybackRef = useRef(requestPlayback);

  useEffect(() => {
    requestPlaybackRef.current = requestPlayback;
  }, [requestPlayback]);

  const updatePlayerReady = useCallback((ready: boolean) => {
    isPlayerReadyRef.current = ready;
    setIsPlayerReady(ready);
  }, []);

  const getPlaybackSyncController = useCallback(() => {
    if (!playbackSyncControllerRef.current) {
      playbackSyncControllerRef.current = createPlaybackStateSyncController({
        isPlaying: () => isPlayingRef.current,
        isSkipPending: () =>
          skipTimeoutRef.current !== null || queuedSkipVideoIdRef.current !== null,
        getPlayer: () => getReadyPlayer(playerRef.current, isPlayerReadyRef.current),
        onPlaying: () => {
          updatePlayerReady(true);
          requestPlaybackRef.current(true);
        },
        onPaused: () => {
          requestPlaybackRef.current(false);
        },
        onEnded: () => {
          if (!playerRef.current) return;

          const stopEndedPlayback = () => {
            const snapshot = readPlaybackProgress(playerRef.current);
            if (snapshot) {
              setPlaybackProgress({
                videoId: currentTrackRef.current?.videoId ?? null,
                elapsedTime: snapshot.elapsedTime,
                progress: snapshot.progress,
                duration: snapshot.duration,
              });
            }
            playbackSyncControllerRef.current?.markPlaybackStopped();
            requestPlaybackRef.current(false);
          };

          try {
            if (blockedVideoIdsRef.current.size > 0) {
              const resolution = resolveEndedTrackAction(
                tracksRef.current,
                currentTrackRef.current?.videoId,
                blockedVideoIdsRef.current
              );

              if (resolution.action === "stop") {
                stopEndedPlayback();
                return;
              }

              if (isPlayingRef.current) {
                playbackSyncControllerRef.current?.markPlaybackTransition();
              }
              setCurrentTrackRef.current(resolution.nextTrack);
              return;
            }

            if (playNextRef.current()) {
              if (isPlayingRef.current) {
                playbackSyncControllerRef.current?.markPlaybackTransition();
              }
              return;
            }

            stopEndedPlayback();
          } catch (e) {
            console.warn("State change error:", e);
            stopEndedPlayback();
          }
        },
      });
    }

    return playbackSyncControllerRef.current;
  }, [updatePlayerReady]);

  useIsomorphicLayoutEffect(() => {
    currentTrackRef.current = currentTrack;
    positionPlayerRef.current?.();
  }, [currentTrack]);

  useEffect(() => {
    tracksRef.current = tracks;
  }, [tracks]);

  useEffect(() => {
    durationRef.current = duration;
  }, [duration]);

  // Detect navigation and safely cleanup player
  useEffect(() => {
    const handleRouteChange = () => {
      isNavigatingRef.current = true;
      playbackSyncControllerRef.current?.cancel();

      // Safely pause player before navigation
      const readyPlayer = getReadyPlayer(playerRef.current, isPlayerReadyRef.current);
      if (readyPlayer) {
        try {
          readyPlayer.pauseVideo?.();
        } catch {
          // Ignore errors during navigation cleanup
        }
      }
    };

    // A beforeunload prompt can be cancelled, leaving this document active.
    // pageshow also runs when a page is restored from the back/forward cache.
    const handlePageShow = () => {
      isNavigatingRef.current = false;
    };

    // Listen for route changes
    window.addEventListener("beforeunload", handleRouteChange);
    window.addEventListener("pageshow", handlePageShow);

    return () => {
      window.removeEventListener("beforeunload", handleRouteChange);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, []);

  const toggleLike = () => {
    if (!currentTrack) return;
    toggleLikedSong(currentTrack);
  };

  const togglePlayback = () => {
    initializePlayer();
    requestPlayback(!isPlaying);
  };

  const clearPendingSkipTimeout = useCallback(() => {
    if (skipTimeoutRef.current !== null) {
      window.clearTimeout(skipTimeoutRef.current);
      skipTimeoutRef.current = null;
    }
  }, []);

  const skipOrStopBlockedTrack = useCallback((blockedVideoId: string, delayMs: number = 0) => {
    clearPendingSkipTimeout();

    const resolution = resolveBlockedTrackAction(
      tracksRef.current,
      blockedVideoId,
      blockedVideoIdsRef.current
    );

    setPlaybackNotice({
      videoId: blockedVideoId,
      message: resolution.notice,
    });

    if (resolution.action === "stop") {
      queuedSkipVideoIdRef.current = null;
      getPlaybackSyncController().markPlaybackStopped();
      requestPlayback(false);
      return;
    }

    getPlaybackSyncController().markPlaybackTransition();

    if (delayMs > 0) {
      skipTimeoutRef.current = window.setTimeout(() => {
        skipTimeoutRef.current = null;
        if (
          isNavigatingRef.current ||
          currentTrackRef.current?.videoId !== blockedVideoId
        ) {
          return;
        }

        const latestResolution = resolveBlockedTrackAction(
          tracksRef.current,
          blockedVideoId,
          blockedVideoIdsRef.current
        );

        if (latestResolution.action === "skip") {
          getPlaybackSyncController().markPlaybackTransition();
          queuedSkipVideoIdRef.current = latestResolution.nextTrack.videoId;
          setCurrentTrackRef.current(latestResolution.nextTrack);
        } else {
          queuedSkipVideoIdRef.current = null;
          setPlaybackNotice({
            videoId: blockedVideoId,
            message: latestResolution.notice,
          });
          getPlaybackSyncController().markPlaybackStopped();
          requestPlayback(false);
        }
      }, delayMs);
      return;
    }

    queuedSkipVideoIdRef.current = resolution.nextTrack.videoId;
    setCurrentTrackRef.current(resolution.nextTrack);
  }, [clearPendingSkipTimeout, getPlaybackSyncController, requestPlayback]);

  const handlePlayerError = useCallback((errorCode: number) => {
    if (isNavigatingRef.current) return;

    clearPendingSkipTimeout();

    const failedTrack = currentTrackRef.current;

    if (isEmbedBlockedError(errorCode) && failedTrack) {
      blockedVideoIdsRef.current.add(failedTrack.videoId);
      skipOrStopBlockedTrack(failedTrack.videoId, 300);
      return;
    }

    console.warn("YouTube player error:", errorCode);
    setPlaybackNotice({
      videoId: failedTrack?.videoId ?? "",
      message: "This track could not be played.",
    });
    getPlaybackSyncController().markPlaybackStopped();
    requestPlayback(false);
  }, [clearPendingSkipTimeout, getPlaybackSyncController, requestPlayback, skipOrStopBlockedTrack]);

  const cancelPendingPlayerInit = useCallback(() => {
    playerInitControllerRef.current?.cancel();
  }, []);

  const cancelActiveScrub = useCallback(() => {
    scrubControllerRef.current?.cancel();
  }, []);

  // Initialize player on demand
  const initializePlayer = useCallback(() => {
    if (playerRef.current) return; // Already initialized

    const controller =
      playerInitControllerRef.current ??
      (playerInitControllerRef.current = createPlayerInitController(100));

    // Wait for YouTube API to be available
    const checkAndInit = (): PlayerInitAttemptResult => {
      if (playerRef.current) {
        return "initialized";
      }

      const youtube = window.YT;
      if (!youtube?.Player) {
        return "retry";
      }

      const container = document.getElementById('youtube-player-container');
      if (!container) {
        return "abort";
      }

      try {
        const initialVideoId = currentTrackRef.current?.videoId ?? "";
        isPlayerReadyRef.current = false;
        let createdPlayer: YouTubePlayer | null = null;
        createdPlayer = new youtube.Player('youtube-player-container', {
          height: '270',
          width: '480',
          videoId: initialVideoId,
          playerVars: {
            controls: 0,
            fs: 0,
            disablekb: 1,
            iv_load_policy: 3,
            playsinline: 1,
          },
          events: {

            onReady: () => {
              if (playerRef.current !== createdPlayer) return;
              updatePlayerReady(true);
              window.dispatchEvent(new Event("focusic:youtube-ready"));
              if (isNavigatingRef.current) return;

              const selectedTrack = currentTrackRef.current;
              try {
                syncTrackToPlayer({
                  player: createdPlayer,
                  isPlayerReady: isPlayerReadyRef.current,
                  videoId: selectedTrack?.videoId,
                  isPlaying: isPlayingRef.current,
                  blockedVideoIds: blockedVideoIdsRef.current,
                  playbackSync: getPlaybackSyncController(),
                  onBlockedTrack: (videoId) => {
                    if (skipTimeoutRef.current === null) {
                      skipOrStopBlockedTrack(videoId);
                    }
                  },
                  stopWhenEmpty: Boolean(initialVideoId),
                });
              } catch (e) {
                console.warn("Load on ready error:", e);
              }
            },
            onStateChange: (e) => {
              if (isNavigatingRef.current || playerRef.current !== createdPlayer) return;
              getPlaybackSyncController().handleStateChange(e.data, youtube.PlayerState);
            },
            onError: (e) => {
              if (playerRef.current !== createdPlayer) return;
              handlePlayerError(e.data);
            }
          }
        });
        playerRef.current = createdPlayer;
        console.log("✅ Player initialized on demand");
        return "initialized";
      } catch (error) {
        console.error("Player init error:", error);
        playerRef.current = null;
        updatePlayerReady(false);
        return "abort";
      }
    };

    controller.start(checkAndInit);
  }, [getPlaybackSyncController, handlePlayerError, skipOrStopBlockedTrack, updatePlayerReady]);

  // Load YouTube script and create player container outside React tree
  useEffect(() => {
    // Create container outside React tree to avoid reconciliation conflicts
    let container = document.getElementById('youtube-player-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'youtube-player-container';
      container.style.cssText = 'position: absolute; width: 1px; height: 1px; left: -9999px; visibility: hidden;';
      document.body.appendChild(container);
    }

    // Load YouTube script
    if (!document.querySelector('script[src*="youtube.com/iframe_api"]')) {
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      document.head.appendChild(script);
    }

    // Try initialization after a short delay to let script load
    const timer = setTimeout(() => {
      initializePlayer();
    }, 1000);

    return () => {
      clearTimeout(timer);
    };
  }, [initializePlayer]);
  useEffect(() => {
    let frame = 0;
    let observedSlot: HTMLElement | null = null;

    const resizeObserver = new ResizeObserver(scheduleUpdate);

    function positionPlayer() {
      const iframe = playerRef.current?.getIframe?.();
      if (!iframe) return;

      const slot = document.getElementById("focusic-video-slot");

      if (slot !== observedSlot) {
        if (observedSlot) resizeObserver.unobserve(observedSlot);
        if (slot) resizeObserver.observe(slot);
        observedSlot = slot;
      }

      if (!currentTrackRef.current) {
        iframe.style.visibility = "hidden";
        return;
      }

      const rect = slot?.getBoundingClientRect();

      const showInPreview = Boolean(
        rect &&
        rect.width >= 200 &&
        rect.height >= 200 &&
        rect.bottom > 0 &&
        rect.top < window.innerHeight
      );

      if (showInPreview && rect) {
        Object.assign(iframe.style, {
          position: "fixed",
          left: `${rect.left}px`,
          top: `${rect.top}px`,
          right: "auto",
          bottom: "auto",
          width: `${rect.width}px`,
          height: `${rect.height}px`,
          zIndex: "90",
          visibility: "visible",
          pointerEvents: "none",
          border: "0",
          borderRadius: "8px",
        });
      } else {
        Object.assign(iframe.style, {
          position: "fixed",
          left: "-9999px",
          top: "0px",
          right: "auto",
          bottom: "auto",
          width: "360px",
          height: "203px",
          visibility: "hidden",
          pointerEvents: "none",
        });
      }
    }

    function scheduleUpdate() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(positionPlayer);
    }

    positionPlayerRef.current = positionPlayer;

    const observer = new MutationObserver(scheduleUpdate);

    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });

    window.addEventListener("scroll", scheduleUpdate, true);
    window.addEventListener("resize", scheduleUpdate);
    window.addEventListener("focusic:youtube-ready", scheduleUpdate);

    positionPlayer();

    return () => {
      positionPlayerRef.current = null;
      cancelAnimationFrame(frame);
      observer.disconnect();
      resizeObserver.disconnect();
      window.removeEventListener("scroll", scheduleUpdate, true);
      window.removeEventListener("resize", scheduleUpdate);
      window.removeEventListener("focusic:youtube-ready", scheduleUpdate);
    };
  }, []);
  // Load video when track changes
  useEffect(() => {
    clearPendingSkipTimeout();
    queuedSkipVideoIdRef.current = null;

    if (!playerRef.current || !isPlayerReadyRef.current) return;

    try {
      if (
        currentTrack?.videoId &&
        !blockedVideoIdsRef.current.has(currentTrack.videoId)
      ) {
        console.log("Loading:", currentTrack.videoId);
      }
      syncTrackToPlayer({
        player: playerRef.current,
        isPlayerReady: isPlayerReadyRef.current,
        videoId: currentTrack?.videoId,
        isPlaying: isPlayingRef.current,
        blockedVideoIds: blockedVideoIdsRef.current,
        playbackSync: getPlaybackSyncController(),
        onBlockedTrack: skipOrStopBlockedTrack,
      });
    } catch (e) {
      console.warn(currentTrack?.videoId ? "Load error:" : "Stop error:", e);
    }
  }, [clearPendingSkipTimeout, currentTrack?.videoId, getPlaybackSyncController, skipOrStopBlockedTrack]);

  // Control playback
  useEffect(() => {
    if (!playerRef.current || !isPlayerReadyRef.current) return;

    try {
      syncPlayStateToPlayer({
        player: playerRef.current,
        isPlayerReady: isPlayerReadyRef.current,
        activeVideoId: currentTrackRef.current?.videoId,
        isPlaying,
        blockedVideoIds: blockedVideoIdsRef.current,
        canSkipBlocked:
          isPlayingRef.current && queuedSkipVideoIdRef.current === null,
        youtubeStates: window.YT?.PlayerState,
        playbackSync: getPlaybackSyncController(),
        onBlockedTrack: skipOrStopBlockedTrack,
      });
    } catch (e) {
      console.warn("Play/pause error:", e);
    }
  }, [getPlaybackSyncController, isPlaying, skipOrStopBlockedTrack]);

  // Update progress and duration
  useEffect(() => {
    if (!isPlaying || isDragging || !isPlayerReady) return;

    return startProgressPolling(
      () => getReadyPlayer(playerRef.current, isPlayerReadyRef.current),
      ({ elapsedTime: nextElapsedTime, progress: nextProgress, duration: nextDuration }) => {
        setPlaybackProgress({
          videoId: currentTrackRef.current?.videoId ?? null,
          elapsedTime: nextElapsedTime,
          progress: nextProgress,
          duration: nextDuration,
        });
      },
      100
    );
  }, [isPlaying, isDragging, isPlayerReady]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      cancelActiveScrub();
      cancelPendingPlayerInit();
      clearPendingSkipTimeout();
      playbackSyncControllerRef.current?.cancel();
      const player = playerRef.current;
      const wasReady = isPlayerReadyRef.current;
      playerRef.current = null;
      updatePlayerReady(false);
      if (player) {
        if (wasReady) {
          try {
            player.stopVideo?.();
          } catch {
            // Ignore errors during cleanup
          }
        }
        try {
          player.destroy?.();
        } catch {
          // Ignore errors during cleanup
        }
      }
    };
  }, [cancelActiveScrub, cancelPendingPlayerInit, clearPendingSkipTimeout, updatePlayerReady]);

  const currentPlaybackNotice =
    playbackNotice?.videoId === currentTrack?.videoId ? playbackNotice?.message ?? "" : "";

  const handleProgressClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const readyPlayer = getReadyPlayer(playerRef.current, isPlayerReadyRef.current);
    if (!canStartScrubbing(Boolean(readyPlayer), duration)) return;

    try {
      const progressBar = e.currentTarget;
      const rect = progressBar.getBoundingClientRect();
      const position = calculateScrubPosition(
        e.clientX,
        rect.left,
        rect.width,
        duration
      );
      if (!position) return;

      if (isPlayingRef.current) {
        getPlaybackSyncController().markPlaybackTransition();
      }
      readyPlayer?.seekTo?.(position.seekTime);

      setPlaybackProgress((prev) => ({
        videoId: activeVideoId,
        elapsedTime: position.elapsedTime,
        progress: position.percentage,
        duration: prev.videoId === activeVideoId ? prev.duration : duration,
      }));
    } catch (error) {
      console.warn("Click seek error:", error);
    }
  };

  const handleBubbleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    durationRef.current = duration;

    const controller =
      scrubControllerRef.current ??
      (scrubControllerRef.current = createScrubDragController());

    const started = controller.start({
      hasPlayer: Boolean(getReadyPlayer(playerRef.current, isPlayerReadyRef.current)),
      duration,
      mouseButton: e.button,
      target: window,
      onMove: (clientX) => {
        const readyPlayer = getReadyPlayer(playerRef.current, isPlayerReadyRef.current);
        if (!progressBarRef.current || !readyPlayer) return;

        const rect = progressBarRef.current.getBoundingClientRect();
        const position = calculateScrubPosition(
          clientX,
          rect.left,
          rect.width,
          durationRef.current
        );
        if (!position) return;

        try {
          if (isPlayingRef.current) {
            getPlaybackSyncController().markPlaybackTransition();
          }
          readyPlayer.seekTo?.(position.seekTime);
        } catch (error) {
          console.warn("Seek during drag error:", error);
        }

        setPlaybackProgress((prev) => ({
          videoId: currentTrackRef.current?.videoId ?? null,
          elapsedTime: position.elapsedTime,
          progress: position.percentage,
          duration: durationRef.current || prev.duration,
        }));
      },
      onDraggingChange: setIsDragging,
    });

    if (started) {
      e.preventDefault();
    }
  };

  if (!currentTrack) return null;

  const canSkipToNextTrack = findNextTrack(tracks, currentTrack.videoId) !== null;

  return (
    <>
      {effectiveExpanded && (
        <button
          type="button"
          onClick={togglePlayback}
          aria-label={isPlaying ? "Pause playback" : "Play playback"}
          className="fixed inset-0 z-[95] cursor-pointer border-0 bg-transparent p-0 focus:outline-none"
        />
      )}
      <div
        className={`fixed bottom-0 left-0 right-0 z-[100] transition-opacity duration-300 ${effectiveExpanded && isIdle
          ? "invisible opacity-0 pointer-events-none"
          : "visible opacity-100"
          } ${effectiveExpanded
          ? "bg-gray-950/10 backdrop-blur-sm"
          : "bg-gray-900"
          }`}
      >
      <div
        ref={progressBarRef}
        onClick={handleProgressClick}
        className={`w-full h-1 relative z-50 cursor-pointer group ${effectiveExpanded ? "bg-gray-800/20" : "bg-gray-800"
          }`}
      >
        <div
          className={`h-full bg-gradient-to-r from-blue-500 to-purple-500 relative ${!isDragging ? "transition-all duration-300" : ""
            }`}
          style={{ width: `${progress}%` }}
        >
          <div
            onMouseDown={handleBubbleMouseDown}
            className="absolute top-1/2 right-0 transform translate-x-1/2 -translate-y-1/2 w-3 h-3 bg-gradient-to-r from-blue-400 to-purple-400 rounded-full shadow-lg shadow-purple-500/50 cursor-grab active:cursor-grabbing hover:scale-125 transition-transform"
          />
        </div>
      </div>

      <div className="p-4">
        <div className="max-w-7xl mx-auto flex items-center gap-4">
          <div
            className={`relative w-16 h-16 rounded-lg overflow-hidden flex-shrink-0 ${effectiveExpanded ? "hidden" : ""
              }`}
          >
            {currentTrack.thumbnail ? (
              <Image
                src={currentTrack.thumbnail}
                alt={currentTrack.title}
                fill
                sizes="64px"
                unoptimized
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full bg-gradient-to-br from-gray-700 to-gray-900 flex items-center justify-center">
                <span className="text-2xl">🎵</span>
              </div>
            )}
          </div>

          <div className="flex-1 min-w-0">
            <p className="font-semibold text-white truncate">{currentTrack.title}</p>
            <p className="text-sm text-gray-400">{currentTrack.channel}</p>
            <p className="text-xs text-gray-500 mt-1">
              {currentPlaybackNotice || formatPlaybackTime(elapsedTime, currentTrack.duration)}
            </p>
          </div>

          <div className="flex gap-2 flex-shrink-0">
            <button
              type="button"
              onClick={toggleFullscreen}
              className="px-4 py-2 rounded-lg bg-gray-700 text-white transition hover:bg-gray-600"
              title={effectiveExpanded ? "Collapse player" : "Expand player"}
              aria-label={effectiveExpanded ? "Collapse player" : "Expand player"}
              aria-expanded={effectiveExpanded}
            >
              <span aria-hidden="true">{effectiveExpanded ? "⤡" : "⛶"}</span>
            </button>
            <button
              onClick={toggleLike}
              className={`px-4 py-2 rounded-lg font-semibold transition ${isLiked
                ? "bg-red-600 hover:bg-red-700"
                : "bg-gray-700 hover:bg-gray-600"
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

            <button
              onClick={togglePlayback}
              className="px-4 py-2 bg-green-600 hover:bg-green-700 rounded-lg font-semibold transition"
            >

              <span className="hidden sm:inline">{isPlaying ? "⏸" : "▶"}</span>
              <span className="sm:hidden">{isPlaying ? "⏸" : "▶"}</span>
            </button>
            {canSkipToNextTrack && (
              <button
                onClick={playNext}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-700 rounded-lg font-semibold transition"
                title="Skip to next track"
                aria-label="Skip to next track"
              >
                <svg
                  aria-hidden="true"
                  className="h-5 w-5"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                >
                  <path d="M5 5.5v13l10-6.5-10-6.5Zm11 0v13h3v-13h-3Z" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </div>
      </div>
    </>
  );
}
