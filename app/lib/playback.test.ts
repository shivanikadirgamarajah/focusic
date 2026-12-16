import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createMusicFocusTracker } from "./focusTracking";
import {
  calculateScrubPosition,
  canStartScrubbing,
  createPlaybackStateSyncController,
  createPlayerInitController,
  createScrubDragController,
  EMBED_BLOCKED_ALL_TRACKS_NOTICE,
  EMBED_BLOCKED_SINGLE_TRACK_NOTICE,
  EMBED_BLOCKED_SKIPPING_NOTICE,
  findNextTrack,
  findNextUnblockedTrack,
  formatPlaybackTime,
  getReadyPlayer,
  isEmbedBlockedError,
  isLiveTrackDuration,
  PlaybackProgressPlayer,
  PlaybackProgressSnapshot,
  readPlaybackProgress,
  readPlayerState,
  resolveBlockedTrackAction,
  resolveEndedTrackAction,
  ScrubDragEventTarget,
  startProgressPolling,
  syncPlayStateToPlayer,
  syncTrackToPlayer,
  YouTubePlaybackControllerPlayer,
  YouTubePlayerStates,
} from "./playback";

const playlist = [
  { videoId: "track-1", title: "Track 1" },
  { videoId: "track-2", title: "Track 2" },
  { videoId: "track-3", title: "Track 3" },
];

describe("Playback embed-blocked helpers", () => {
  describe("isEmbedBlockedError", () => {
    it("identifies YouTube embed restriction error codes 101 and 150", () => {
      expect(isEmbedBlockedError(101)).toBe(true);
      expect(isEmbedBlockedError(150)).toBe(true);
      expect(isEmbedBlockedError(2)).toBe(false);
      expect(isEmbedBlockedError(5)).toBe(false);
      expect(isEmbedBlockedError(100)).toBe(false);
    });
  });

  describe("findNextUnblockedTrack", () => {
    it("returns null for an empty playlist", () => {
      expect(findNextUnblockedTrack([], "track-1", new Set(["track-1"]))).toBeNull();
    });

    it("returns null for a single-track playlist when that track is blocked", () => {
      expect(
        findNextUnblockedTrack([playlist[0]], "track-1", new Set(["track-1"]))
      ).toBeNull();
    });

    it("returns null when every track in the playlist is blocked", () => {
      const blocked = new Set(["track-1", "track-2", "track-3"]);

      expect(findNextUnblockedTrack(playlist, "track-1", blocked)).toBeNull();
      expect(findNextUnblockedTrack(playlist, "track-2", blocked)).toBeNull();
      expect(findNextUnblockedTrack(playlist, "track-3", blocked)).toBeNull();
    });

    it("skips consecutive blocked tracks and finds the next playable track", () => {
      const blocked = new Set(["track-1", "track-2"]);

      expect(findNextUnblockedTrack(playlist, "track-1", blocked)).toEqual(
        playlist[2]
      );
    });

    it("wraps around to the start of the playlist to find an unblocked track", () => {
      const blocked = new Set(["track-3"]);

      expect(findNextUnblockedTrack(playlist, "track-3", blocked)).toEqual(
        playlist[0]
      );
    });

    it("handles duplicate videoIds without looping or getting stuck", () => {
      const duplicatesWithPlayable = [
        playlist[0],
        playlist[1],
        playlist[0],
        playlist[2],
      ];
      const blocked = new Set(["track-1", "track-2"]);

      expect(
        findNextUnblockedTrack(duplicatesWithPlayable, "track-1", blocked)
      ).toEqual(playlist[2]);

      const onlyDuplicates = [playlist[0], playlist[0]];
      expect(
        findNextUnblockedTrack(onlyDuplicates, "track-1", new Set(["track-1"]))
      ).toBeNull();
    });

    it("handles a current track outside the active playlist", () => {
      expect(
        findNextUnblockedTrack(playlist, "external-track", new Set(["external-track", "track-1"]))
      ).toEqual(playlist[1]);

      expect(
        findNextUnblockedTrack(
          playlist,
          "external-track",
          new Set(["external-track", "track-1", "track-2", "track-3"])
        )
      ).toBeNull();
    });
  });

  describe("resolveBlockedTrackAction", () => {
    it("skips when an unblocked track remains", () => {
      expect(
        resolveBlockedTrackAction(playlist, "track-1", new Set(["track-1"]))
      ).toEqual({
        action: "skip",
        nextTrack: playlist[1],
        notice: EMBED_BLOCKED_SKIPPING_NOTICE,
      });
    });

    it("stops with an all-blocked notice when every track in a multi-track playlist is blocked", () => {
      expect(
        resolveBlockedTrackAction(
          playlist,
          "track-3",
          new Set(["track-1", "track-2", "track-3"])
        )
      ).toEqual({
        action: "stop",
        nextTrack: null,
        notice: EMBED_BLOCKED_ALL_TRACKS_NOTICE,
      });
    });

    it("stops with a single-track notice when only one unique track exists", () => {
      expect(
        resolveBlockedTrackAction([playlist[0]], "track-1", new Set(["track-1"]))
      ).toEqual({
        action: "stop",
        nextTrack: null,
        notice: EMBED_BLOCKED_SINGLE_TRACK_NOTICE,
      });

      expect(
        resolveBlockedTrackAction(
          [playlist[0], playlist[0]],
          "track-1",
          new Set(["track-1"])
        )
      ).toEqual({
        action: "stop",
        nextTrack: null,
        notice: EMBED_BLOCKED_SINGLE_TRACK_NOTICE,
      });
    });

    it("terminates without looping when every track in a playlist fails with 101/150", () => {
      const blocked = new Set<string>();
      const visited: string[] = [];
      let current = playlist[0];

      // Guard against infinite loops in the test itself
      for (let step = 0; step < 10; step += 1) {
        visited.push(current.videoId);
        blocked.add(current.videoId);

        const resolution = resolveBlockedTrackAction(
          playlist,
          current.videoId,
          blocked
        );

        if (resolution.action === "stop") {
          expect(resolution.notice).toBe(EMBED_BLOCKED_ALL_TRACKS_NOTICE);
          break;
        }

        current = resolution.nextTrack;
      }

      expect(visited).toEqual(["track-1", "track-2", "track-3"]);
      expect(blocked.size).toBe(playlist.length);

      // Re-selecting any track once all are blocked stops immediately
      expect(
        resolveBlockedTrackAction(playlist, "track-1", blocked)
      ).toEqual({
        action: "stop",
        nextTrack: null,
        notice: EMBED_BLOCKED_ALL_TRACKS_NOTICE,
      });
    });
  });

  describe("createPlayerInitController", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("deduplicates concurrent polling loops and creates only one player instance when called multiple times before YT API loads", () => {
      const controller = createPlayerInitController(100);
      let apiReady = false;
      let playerInstance: { id: number } | null = null;
      let playerConstructorCalls = 0;
      let attemptCalls = 0;

      const initializePlayer = () => {
        if (playerInstance) return;

        controller.start(() => {
          attemptCalls += 1;
          if (playerInstance) return "initialized";
          if (!apiReady) return "retry";

          playerConstructorCalls += 1;
          playerInstance = { id: playerConstructorCalls };
          return "initialized";
        });
      };

      // Trigger initialization multiple times while YT API is still loading
      initializePlayer();
      initializePlayer();
      initializePlayer();

      expect(attemptCalls).toBe(1);
      expect(vi.getTimerCount()).toBe(1);
      expect(controller.isPending()).toBe(true);

      // Advance one polling interval; still only one polling loop should tick
      vi.advanceTimersByTime(100);
      expect(attemptCalls).toBe(2);
      expect(vi.getTimerCount()).toBe(1);

      // Another call mid-poll must not spawn a second polling loop
      initializePlayer();
      expect(attemptCalls).toBe(2);
      expect(vi.getTimerCount()).toBe(1);

      // YT API finishes loading before the next tick
      apiReady = true;
      vi.advanceTimersByTime(100);

      expect(attemptCalls).toBe(3);
      expect(playerConstructorCalls).toBe(1);
      expect(playerInstance).toEqual({ id: 1 });
      expect(controller.isPending()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);

      // Further timer ticks and calls do not create duplicate players
      vi.advanceTimersByTime(500);
      initializePlayer();
      expect(playerConstructorCalls).toBe(1);
      expect(attemptCalls).toBe(3);
    });

    it("stops polling without creating a duplicate player if a player already exists before the next tick", () => {
      const controller = createPlayerInitController(100);
      let apiReady = false;
      let playerInstance: { id: number } | null = null;
      let playerConstructorCalls = 0;

      controller.start(() => {
        if (playerInstance) return "initialized";
        if (!apiReady) return "retry";

        playerConstructorCalls += 1;
        playerInstance = { id: playerConstructorCalls };
        return "initialized";
      });

      expect(controller.isPending()).toBe(true);
      expect(vi.getTimerCount()).toBe(1);

      // Both API and player become available before the scheduled retry fires
      apiReady = true;
      playerInstance = { id: 99 };
      vi.advanceTimersByTime(100);

      expect(playerConstructorCalls).toBe(0);
      expect(playerInstance).toEqual({ id: 99 });
      expect(controller.isPending()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("uses the latest attempt callback when start is called again while polling", () => {
      const controller = createPlayerInitController(100);
      let apiReady = false;
      const calls: string[] = [];

      controller.start(() => {
        calls.push("first");
        return apiReady ? "initialized" : "retry";
      });

      controller.start(() => {
        calls.push("second");
        return apiReady ? "initialized" : "retry";
      });

      expect(calls).toEqual(["first"]);
      expect(vi.getTimerCount()).toBe(1);

      apiReady = true;
      vi.advanceTimersByTime(100);

      expect(calls).toEqual(["first", "second"]);
      expect(controller.isPending()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("cancels pending retry timers on cleanup and supports re-initialization after remount", () => {
      const controller = createPlayerInitController(100);
      let attempts = 0;

      controller.start(() => {
        attempts += 1;
        return "retry";
      });

      expect(attempts).toBe(1);
      expect(controller.isPending()).toBe(true);
      expect(vi.getTimerCount()).toBe(1);

      controller.cancel();
      expect(controller.isPending()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);

      vi.advanceTimersByTime(500);
      expect(attempts).toBe(1);

      // Remount / subsequent start works cleanly
      controller.start(() => {
        attempts += 1;
        return "initialized";
      });
      expect(attempts).toBe(2);
      expect(controller.isPending()).toBe(false);
    });

    it("resets pending state on abort or error so a subsequent start can retry", () => {
      const controller = createPlayerInitController(100);
      let attempts = 0;

      controller.start(() => {
        attempts += 1;
        return "abort";
      });

      expect(attempts).toBe(1);
      expect(controller.isPending()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);

      expect(() =>
        controller.start(() => {
          attempts += 1;
          throw new Error("boom");
        })
      ).toThrow("boom");

      expect(attempts).toBe(2);
      expect(controller.isPending()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);

      controller.start(() => {
        attempts += 1;
        return "initialized";
      });

      expect(attempts).toBe(3);
      expect(controller.isPending()).toBe(false);
    });

    it("ignores re-entrant start calls and honors synchronous cancel during an attempt", () => {
      const controller = createPlayerInitController(100);
      let attempts = 0;

      controller.start(() => {
        attempts += 1;
        controller.start(() => {
          attempts += 10;
          return "initialized";
        });
        controller.cancel();
        return "retry";
      });

      expect(attempts).toBe(1);
      expect(controller.isPending()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("Scrubber drag helpers", () => {
    function createMockEventTarget() {
      const listeners = new Map<string, Set<(event: Event) => void>>();

      const target: ScrubDragEventTarget = {
        addEventListener(type, listener) {
          let set = listeners.get(type);
          if (!set) {
            set = new Set();
            listeners.set(type, set);
          }
          set.add(listener);
        },
        removeEventListener(type, listener) {
          listeners.get(type)?.delete(listener);
        },
      };

      const dispatch = (
        type: "mousemove" | "mouseup" | "blur",
        event: Partial<MouseEvent> = {}
      ) => {
        const registered = Array.from(listeners.get(type) ?? []);
        for (const listener of registered) {
          listener(event as Event);
        }
      };

      const listenerCount = (type?: "mousemove" | "mouseup" | "blur") => {
        if (type) {
          return listeners.get(type)?.size ?? 0;
        }
        let total = 0;
        for (const set of listeners.values()) {
          total += set.size;
        }
        return total;
      };

      return { target, dispatch, listenerCount };
    }

    describe("canStartScrubbing", () => {
      it("allows primary-button scrubbing only when player is ready and duration is positive", () => {
        expect(canStartScrubbing(true, 180)).toBe(true);
        expect(canStartScrubbing(true, 180, 0)).toBe(true);
        expect(canStartScrubbing(true, 0, 0)).toBe(false);
        expect(canStartScrubbing(true, -10, 0)).toBe(false);
        expect(canStartScrubbing(true, Number.NaN, 0)).toBe(false);
        expect(canStartScrubbing(true, Number.POSITIVE_INFINITY, 0)).toBe(false);
        expect(canStartScrubbing(false, 180, 0)).toBe(false);
        expect(canStartScrubbing(true, 180, 1)).toBe(false);
        expect(canStartScrubbing(true, 180, 2)).toBe(false);
      });
    });

    describe("calculateScrubPosition", () => {
      it("calculates percentage, seekTime, and floored elapsedTime", () => {
        expect(calculateScrubPosition(150, 100, 200, 120)).toEqual({
          percentage: 25,
          seekTime: 30,
          elapsedTime: 30,
        });

        expect(calculateScrubPosition(133, 100, 100, 10)).toEqual({
          percentage: 33,
          seekTime: 3.3000000000000003,
          elapsedTime: 3,
        });
      });

      it("clamps clientX outside the progress bar bounds", () => {
        expect(calculateScrubPosition(50, 100, 200, 120)).toEqual({
          percentage: 0,
          seekTime: 0,
          elapsedTime: 0,
        });

        expect(calculateScrubPosition(500, 100, 200, 120)).toEqual({
          percentage: 100,
          seekTime: 120,
          elapsedTime: 120,
        });
      });

      it("returns null when bar width or duration is non-positive or non-finite", () => {
        expect(calculateScrubPosition(150, 100, 0, 120)).toBeNull();
        expect(calculateScrubPosition(150, 100, -50, 120)).toBeNull();
        expect(calculateScrubPosition(150, 100, 200, 0)).toBeNull();
        expect(calculateScrubPosition(150, 100, 200, -10)).toBeNull();
        expect(calculateScrubPosition(Number.NaN, 100, 200, 120)).toBeNull();
      });
    });

    describe("createScrubDragController", () => {
      it("does not enter dragging state or attach listeners when duration is 0", () => {
        const controller = createScrubDragController();
        const { target, listenerCount } = createMockEventTarget();
        const draggingStates: boolean[] = [];
        const onMove = vi.fn();

        const started = controller.start({
          hasPlayer: true,
          duration: 0,
          mouseButton: 0,
          target,
          onMove,
          onDraggingChange: (dragging) => draggingStates.push(dragging),
        });

        expect(started).toBe(false);
        expect(controller.isDragging()).toBe(false);
        expect(draggingStates).toEqual([]);
        expect(listenerCount()).toBe(0);
      });

      it("does not enter dragging state when player is unavailable or non-primary button is pressed", () => {
        const controller = createScrubDragController();
        const { target, listenerCount } = createMockEventTarget();
        const draggingStates: boolean[] = [];

        expect(
          controller.start({
            hasPlayer: false,
            duration: 200,
            mouseButton: 0,
            target,
            onMove: vi.fn(),
            onDraggingChange: (dragging) => draggingStates.push(dragging),
          })
        ).toBe(false);

        expect(
          controller.start({
            hasPlayer: true,
            duration: 200,
            mouseButton: 2,
            target,
            onMove: vi.fn(),
            onDraggingChange: (dragging) => draggingStates.push(dragging),
          })
        ).toBe(false);

        expect(controller.isDragging()).toBe(false);
        expect(draggingStates).toEqual([]);
        expect(listenerCount()).toBe(0);
      });

      it("handles move and mouseup lifecycle and detaches listeners on release", () => {
        const controller = createScrubDragController();
        const { target, dispatch, listenerCount } = createMockEventTarget();
        const draggingStates: boolean[] = [];
        const movedXs: number[] = [];

        const started = controller.start({
          hasPlayer: true,
          duration: 240,
          mouseButton: 0,
          target,
          onMove: (x) => movedXs.push(x),
          onDraggingChange: (dragging) => draggingStates.push(dragging),
        });

        expect(started).toBe(true);
        expect(controller.isDragging()).toBe(true);
        expect(draggingStates).toEqual([true]);
        expect(listenerCount("mousemove")).toBe(1);
        expect(listenerCount("mouseup")).toBe(1);
        expect(listenerCount("blur")).toBe(1);

        dispatch("mousemove", { clientX: 120 });
        dispatch("mousemove", { clientX: 180 });
        expect(movedXs).toEqual([120, 180]);

        dispatch("mouseup");
        expect(controller.isDragging()).toBe(false);
        expect(draggingStates).toEqual([true, false]);
        expect(listenerCount()).toBe(0);

        // Further mousemove events after release are ignored
        dispatch("mousemove", { clientX: 220 });
        expect(movedXs).toEqual([120, 180]);
      });

      it("releases dragging state when window loses focus (blur)", () => {
        const controller = createScrubDragController();
        const { target, dispatch, listenerCount } = createMockEventTarget();
        const draggingStates: boolean[] = [];

        controller.start({
          hasPlayer: true,
          duration: 180,
          target,
          onMove: vi.fn(),
          onDraggingChange: (dragging) => draggingStates.push(dragging),
        });

        expect(controller.isDragging()).toBe(true);

        dispatch("blur");
        expect(controller.isDragging()).toBe(false);
        expect(draggingStates).toEqual([true, false]);
        expect(listenerCount()).toBe(0);
      });

      it("handles immediate mouseup right after start without getting stuck dragging", () => {
        const controller = createScrubDragController();
        const { target, dispatch, listenerCount } = createMockEventTarget();
        const draggingStates: boolean[] = [];

        const started = controller.start({
          hasPlayer: true,
          duration: 180,
          target,
          onMove: vi.fn(),
          onDraggingChange: (dragging) => draggingStates.push(dragging),
        });
        dispatch("mouseup");

        expect(started).toBe(true);
        expect(controller.isDragging()).toBe(false);
        expect(draggingStates).toEqual([true, false]);
        expect(listenerCount()).toBe(0);
      });

      it("still releases on mouseup even if duration resets to 0 mid-drag", () => {
        const controller = createScrubDragController();
        const { target, dispatch, listenerCount } = createMockEventTarget();
        const draggingStates: boolean[] = [];
        let currentDuration = 200;
        const seekTimes: number[] = [];

        controller.start({
          hasPlayer: true,
          duration: currentDuration,
          target,
          onMove: (clientX) => {
            const pos = calculateScrubPosition(clientX, 0, 100, currentDuration);
            if (pos) seekTimes.push(pos.seekTime);
          },
          onDraggingChange: (dragging) => draggingStates.push(dragging),
        });

        dispatch("mousemove", { clientX: 50 });
        expect(seekTimes).toEqual([100]);

        // Duration drops to 0 mid-drag
        currentDuration = 0;
        dispatch("mousemove", { clientX: 75 });
        expect(seekTimes).toEqual([100]);

        dispatch("mouseup");
        expect(controller.isDragging()).toBe(false);
        expect(draggingStates).toEqual([true, false]);
        expect(listenerCount()).toBe(0);
      });

      it("cleans up active listeners on cancel and avoids listener leaks on repeated start", () => {
        const controller = createScrubDragController();
        const { target, dispatch, listenerCount } = createMockEventTarget();
        const draggingStates: boolean[] = [];

        controller.start({
          hasPlayer: true,
          duration: 200,
          target,
          onMove: vi.fn(),
          onDraggingChange: (dragging) => draggingStates.push(dragging),
        });

        // Ignoring invalid secondary click while dragging does not cancel active drag
        expect(
          controller.start({
            hasPlayer: true,
            duration: 200,
            mouseButton: 2,
            target,
            onMove: vi.fn(),
            onDraggingChange: (dragging) => draggingStates.push(dragging),
          })
        ).toBe(false);
        expect(controller.isDragging()).toBe(true);
        expect(listenerCount()).toBe(3);

        // Starting again replaces existing listeners without leaking
        expect(
          controller.start({
            hasPlayer: true,
            duration: 200,
            target,
            onMove: vi.fn(),
            onDraggingChange: (dragging) => draggingStates.push(dragging),
          })
        ).toBe(true);
        expect(listenerCount()).toBe(3);

        controller.cancel();
        expect(controller.isDragging()).toBe(false);
        expect(listenerCount()).toBe(0);

        // Repeated cancel and post-cancel events are safe no-ops
        controller.cancel();
        dispatch("mouseup");
        expect(draggingStates).toEqual([true, true, false]);
      });
    });
  });

  describe("readPlaybackProgress", () => {
    it("returns null when player is missing or methods are unavailable", () => {
      expect(readPlaybackProgress(null)).toBeNull();
      expect(readPlaybackProgress(undefined)).toBeNull();
      expect(readPlaybackProgress({})).toBeNull();
      expect(readPlaybackProgress({ getCurrentTime: () => 10 })).toBeNull();
      expect(readPlaybackProgress({ getDuration: () => 120 })).toBeNull();
    });

    it("returns null when duration is non-positive or non-finite", () => {
      expect(
        readPlaybackProgress({ getCurrentTime: () => 5, getDuration: () => 0 })
      ).toBeNull();
      expect(
        readPlaybackProgress({ getCurrentTime: () => 5, getDuration: () => -10 })
      ).toBeNull();
      expect(
        readPlaybackProgress({ getCurrentTime: () => 5, getDuration: () => Number.NaN })
      ).toBeNull();
    });

    it("returns null when player methods throw", () => {
      expect(
        readPlaybackProgress({
          getCurrentTime: () => {
            throw new Error("not ready");
          },
          getDuration: () => 100,
        })
      ).toBeNull();
    });

    it("computes floored elapsed time, percentage progress, and floored duration", () => {
      expect(
        readPlaybackProgress({
          getCurrentTime: () => 45.8,
          getDuration: () => 180.9,
        })
      ).toEqual({
        elapsedTime: 45,
        progress: (45.8 / 180.9) * 100,
        duration: 180,
      });
    });

    it("clamps negative or overflowing currentTime into [0, duration]", () => {
      expect(
        readPlaybackProgress({
          getCurrentTime: () => -5,
          getDuration: () => 200,
        })
      ).toEqual({
        elapsedTime: 0,
        progress: 0,
        duration: 200,
      });

      expect(
        readPlaybackProgress({
          getCurrentTime: () => 205.4,
          getDuration: () => 200,
        })
      ).toEqual({
        elapsedTime: 200,
        progress: 100,
        duration: 200,
      });
    });
  });

  describe("startProgressPolling", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("emits progress updates once a late-initialized player becomes available", () => {
      let player: PlaybackProgressPlayer | null = null;
      let currentTime = 0;
      const updates: PlaybackProgressSnapshot[] = [];

      const stopPolling = startProgressPolling(
        () => player,
        (snapshot) => {
          updates.push(snapshot);
        },
        100
      );

      // Player is not initialized yet; polling ticks should no-op safely
      vi.advanceTimersByTime(300);
      expect(updates).toEqual([]);

      // Player initializes and starts advancing without needing pause/resume
      player = {
        getCurrentTime: () => currentTime,
        getDuration: () => 200,
      };

      currentTime = 12.4;
      vi.advanceTimersByTime(100);
      currentTime = 25.5;
      vi.advanceTimersByTime(100);

      expect(updates).toEqual([
        { elapsedTime: 12, progress: 6.2, duration: 200 },
        { elapsedTime: 25, progress: 12.75, duration: 200 },
      ]);

      stopPolling();
      currentTime = 50;
      vi.advanceTimersByTime(500);
      expect(updates).toHaveLength(2);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("skips updates while player methods throw or duration is 0, then resumes cleanly", () => {
      let ready = false;
      let duration = 0;
      let currentTime = 0;
      const updates: PlaybackProgressSnapshot[] = [];

      const stopPolling = startProgressPolling(
        () => ({
          getCurrentTime: () => {
            if (!ready) throw new Error("iframe initializing");
            return currentTime;
          },
          getDuration: () => duration,
        }),
        (snapshot) => {
          updates.push(snapshot);
        },
        100
      );

      vi.advanceTimersByTime(200);
      expect(updates).toEqual([]);

      // Player methods stop throwing, but duration is not loaded yet
      ready = true;
      vi.advanceTimersByTime(200);
      expect(updates).toEqual([]);

      // Metadata loads and playback progresses
      duration = 100;
      currentTime = 15.2;
      vi.advanceTimersByTime(100);

      expect(updates).toEqual([
        { elapsedTime: 15, progress: 15.2, duration: 100 },
      ]);

      stopPolling();
    });
  });

  describe("readPlayerState", () => {
    it("returns null when player or getPlayerState is missing or throws", () => {
      expect(readPlayerState(null)).toBeNull();
      expect(readPlayerState(undefined)).toBeNull();
      expect(readPlayerState({})).toBeNull();
      expect(
        readPlayerState({
          getPlayerState: () => {
            throw new Error("not ready");
          },
        })
      ).toBeNull();
      expect(
        readPlayerState({
          getPlayerState: () => Number.NaN,
        })
      ).toBeNull();
    });

    it("returns the numeric YouTube player state when available", () => {
      expect(readPlayerState({ getPlayerState: () => 1 })).toBe(1);
      expect(readPlayerState({ getPlayerState: () => 2 })).toBe(2);
      expect(readPlayerState({ getPlayerState: () => -1 })).toBe(-1);
    });
  });

  describe("createPlaybackStateSyncController", () => {
    const playerStates: YouTubePlayerStates = {
      UNSTARTED: -1,
      ENDED: 0,
      PLAYING: 1,
      PAUSED: 2,
      BUFFERING: 3,
      CUED: 5,
    };

    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("immediately syncs isPlaying to false on external PAUSED during steady-state playback", () => {
      let isPlaying = true;
      let liveState = playerStates.PLAYING;
      const onPlaying = vi.fn(() => {
        isPlaying = true;
      });
      const onPaused = vi.fn(() => {
        isPlaying = false;
      });
      const onEnded = vi.fn();

      const controller = createPlaybackStateSyncController({
        isPlaying: () => isPlaying,
        getPlayer: () => ({ getPlayerState: () => liveState }),
        onPlaying,
        onPaused,
        onEnded,
      });

      // Confirm active playback
      controller.handleStateChange(playerStates.PLAYING, playerStates);
      expect(onPlaying).toHaveBeenCalledTimes(1);

      // YouTube/browser pauses playback externally
      liveState = playerStates.PAUSED;
      controller.handleStateChange(playerStates.PAUSED, playerStates);

      expect(onPaused).toHaveBeenCalledTimes(1);
      expect(isPlaying).toBe(false);
      expect(vi.getTimerCount()).toBe(0);

      // External resume sets playing back to true
      liveState = playerStates.PLAYING;
      controller.handleStateChange(playerStates.PLAYING, playerStates);

      expect(onPlaying).toHaveBeenCalledTimes(2);
      expect(isPlaying).toBe(true);
    });

    it("ignores PAUSED when playback is already paused", () => {
      const onPaused = vi.fn();
      const controller = createPlaybackStateSyncController({
        isPlaying: () => false,
        onPlaying: vi.fn(),
        onPaused,
        onEnded: vi.fn(),
      });

      controller.handleStateChange(playerStates.PAUSED, playerStates);

      expect(onPaused).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("does not break autoplay when loadVideoById emits a transient PAUSED before loading the next track", () => {
      let isPlaying = true;
      let liveState = playerStates.PLAYING;
      const onPlaying = vi.fn(() => {
        isPlaying = true;
      });
      const onPaused = vi.fn(() => {
        isPlaying = false;
      });

      const controller = createPlaybackStateSyncController({
        isPlaying: () => isPlaying,
        getPlayer: () => ({ getPlayerState: () => liveState }),
        onPlaying,
        onPaused,
        onEnded: vi.fn(),
        pauseConfirmDelayMs: 400,
        transitionWindowMs: 1000,
      });

      // Switch track while playing
      controller.markPlaybackTransition();

      // Outgoing track emits transient PAUSED
      liveState = playerStates.PAUSED;
      controller.handleStateChange(playerStates.PAUSED, playerStates);
      expect(onPaused).not.toHaveBeenCalled();
      expect(isPlaying).toBe(true);

      // New track moves into UNSTARTED -> BUFFERING -> PLAYING
      vi.advanceTimersByTime(50);
      liveState = playerStates.UNSTARTED;
      controller.handleStateChange(playerStates.UNSTARTED, playerStates);

      vi.advanceTimersByTime(100);
      liveState = playerStates.BUFFERING;
      controller.handleStateChange(playerStates.BUFFERING, playerStates);

      // Slow buffering past transition window should never falsely pause
      vi.advanceTimersByTime(2000);
      expect(onPaused).not.toHaveBeenCalled();
      expect(isPlaying).toBe(true);

      liveState = playerStates.PLAYING;
      controller.handleStateChange(playerStates.PLAYING, playerStates);

      expect(onPaused).not.toHaveBeenCalled();
      expect(onPlaying).toHaveBeenCalledTimes(1);
      expect(isPlaying).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("syncs isPlaying to false if browser blocks autoplay and player remains PAUSED after loadVideoById", () => {
      let isPlaying = true;
      let liveState = playerStates.PAUSED;
      const onPaused = vi.fn(() => {
        isPlaying = false;
      });

      const controller = createPlaybackStateSyncController({
        isPlaying: () => isPlaying,
        getPlayer: () => ({ getPlayerState: () => liveState }),
        onPlaying: vi.fn(),
        onPaused,
        onEnded: vi.fn(),
        pauseConfirmDelayMs: 400,
        transitionWindowMs: 1000,
      });

      controller.markPlaybackTransition();

      // Browser blocks autoplay after buffering and leaves player PAUSED
      liveState = playerStates.BUFFERING;
      controller.handleStateChange(playerStates.BUFFERING, playerStates);

      vi.advanceTimersByTime(100);
      liveState = playerStates.PAUSED;
      controller.handleStateChange(playerStates.PAUSED, playerStates);

      // Repeated PAUSED events should not push confirmation out indefinitely
      vi.advanceTimersByTime(200);
      controller.handleStateChange(playerStates.PAUSED, playerStates);
      expect(onPaused).not.toHaveBeenCalled();

      vi.advanceTimersByTime(200);
      expect(onPaused).toHaveBeenCalledTimes(1);
      expect(isPlaying).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("handles transient PAUSED during seekTo and restores immediate external pause once transition window expires", () => {
      let isPlaying = true;
      let liveState = playerStates.PLAYING;
      const onPaused = vi.fn(() => {
        isPlaying = false;
      });

      const controller = createPlaybackStateSyncController({
        isPlaying: () => isPlaying,
        getPlayer: () => ({ getPlayerState: () => liveState }),
        onPlaying: vi.fn(),
        onPaused,
        onEnded: vi.fn(),
        pauseConfirmDelayMs: 400,
        transitionWindowMs: 1000,
      });

      // Seek within buffered region emits no state changes
      controller.markPlaybackTransition();
      vi.advanceTimersByTime(1000);

      // Later external pause triggers immediately with zero delay
      liveState = playerStates.PAUSED;
      controller.handleStateChange(playerStates.PAUSED, playerStates);
      expect(onPaused).toHaveBeenCalledTimes(1);
      expect(isPlaying).toBe(false);
    });

    it("does not call onPaused when confirm timer checks live player state and sees playback recovered", () => {
      let isPlaying = true;
      let liveState = playerStates.PAUSED;
      const onPaused = vi.fn(() => {
        isPlaying = false;
      });

      const controller = createPlaybackStateSyncController({
        isPlaying: () => isPlaying,
        getPlayer: () => ({ getPlayerState: () => liveState }),
        onPlaying: vi.fn(),
        onPaused,
        onEnded: vi.fn(),
        pauseConfirmDelayMs: 400,
      });

      controller.markPlaybackTransition();
      controller.handleStateChange(playerStates.PAUSED, playerStates);

      // Live player already resumed before the confirmation timer fires
      liveState = playerStates.PLAYING;
      vi.advanceTimersByTime(400);

      expect(onPaused).not.toHaveBeenCalled();
      expect(isPlaying).toBe(true);
    });

    it("ignores PAUSED while an embed-blocked track skip is pending", () => {
      let isPlaying = true;
      let skipPending = true;
      const onPaused = vi.fn(() => {
        isPlaying = false;
      });

      const controller = createPlaybackStateSyncController({
        isPlaying: () => isPlaying,
        isSkipPending: () => skipPending,
        getPlayer: () => ({ getPlayerState: () => playerStates.PAUSED }),
        onPlaying: vi.fn(),
        onPaused,
        onEnded: vi.fn(),
      });

      // Blocked track emits PAUSED while 300ms skip timeout is pending
      controller.handleStateChange(playerStates.PAUSED, playerStates);
      vi.advanceTimersByTime(1000);
      expect(onPaused).not.toHaveBeenCalled();
      expect(isPlaying).toBe(true);

      // Once skip finishes and next track is playing, external pauses work immediately
      skipPending = false;
      controller.handleStateChange(playerStates.PLAYING, playerStates);
      controller.handleStateChange(playerStates.PAUSED, playerStates);
      expect(onPaused).toHaveBeenCalledTimes(1);
      expect(isPlaying).toBe(false);
    });

    it("advances on ENDED and cleans up pending timers on markPlaybackStopped and cancel", () => {
      const onPaused = vi.fn();
      const onEnded = vi.fn();

      const controller = createPlaybackStateSyncController({
        isPlaying: () => true,
        getPlayer: () => ({ getPlayerState: () => playerStates.PAUSED }),
        onPlaying: vi.fn(),
        onPaused,
        onEnded,
        pauseConfirmDelayMs: 400,
      });

      controller.markPlaybackTransition();
      controller.handleStateChange(playerStates.PAUSED, playerStates);
      expect(vi.getTimerCount()).toBe(2);

      controller.handleStateChange(playerStates.ENDED, playerStates);
      expect(onEnded).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);

      controller.markPlaybackTransition();
      controller.handleStateChange(playerStates.PAUSED, playerStates);
      controller.markPlaybackStopped();
      vi.advanceTimersByTime(1000);
      expect(onPaused).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);

      controller.markPlaybackTransition();
      controller.handleStateChange(playerStates.PAUSED, playerStates);
      controller.cancel();
      vi.advanceTimersByTime(1000);
      expect(onPaused).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("findNextTrack and resolveEndedTrackAction", () => {
    describe("findNextTrack", () => {
      it("returns null for an empty playlist or missing active videoId", () => {
        expect(findNextTrack([], "track-1")).toBeNull();
        expect(findNextTrack(playlist, null)).toBeNull();
        expect(findNextTrack(playlist, undefined)).toBeNull();
        expect(findNextTrack(playlist, "")).toBeNull();
      });

      it("returns null for a single-track playlist or duplicate-only playlist", () => {
        expect(findNextTrack([playlist[0]], "track-1")).toBeNull();
        expect(findNextTrack([playlist[0], playlist[0]], "track-1")).toBeNull();
      });

      it("advances to the next distinct track and wraps around in multi-track playlists", () => {
        expect(findNextTrack(playlist, "track-1")).toEqual(playlist[1]);
        expect(findNextTrack(playlist, "track-2")).toEqual(playlist[2]);
        expect(findNextTrack(playlist, "track-3")).toEqual(playlist[0]);
      });

      it("skips duplicate entries of the active track to find the next distinct track", () => {
        const withDuplicates = [playlist[0], playlist[0], playlist[1]];
        expect(findNextTrack(withDuplicates, "track-1")).toEqual(playlist[1]);
      });

      it("advances into the playlist when the active track is external", () => {
        expect(findNextTrack([playlist[0]], "external-track")).toEqual(playlist[0]);
      });

      it("skips blocked tracks and returns null when no other unblocked track remains", () => {
        expect(
          findNextTrack(playlist, "track-1", new Set(["track-2"]))
        ).toEqual(playlist[2]);
        expect(
          findNextTrack(playlist, "track-1", new Set(["track-2", "track-3"]))
        ).toBeNull();
      });
    });

    describe("resolveEndedTrackAction", () => {
      it("stops playback when a single-track playlist ends", () => {
        expect(resolveEndedTrackAction([playlist[0]], "track-1")).toEqual({
          action: "stop",
          nextTrack: null,
        });
      });

      it("stops playback when tracks is empty on track end", () => {
        expect(resolveEndedTrackAction([], "track-1")).toEqual({
          action: "stop",
          nextTrack: null,
        });
      });

      it("stops playback when playlist contains only duplicates of the ended track", () => {
        expect(
          resolveEndedTrackAction([playlist[0], playlist[0]], "track-1")
        ).toEqual({
          action: "stop",
          nextTrack: null,
        });
      });

      it("stops playback when all other tracks in the playlist are embed-blocked", () => {
        expect(
          resolveEndedTrackAction(
            [playlist[0], playlist[1]],
            "track-1",
            new Set(["track-2"])
          )
        ).toEqual({
          action: "stop",
          nextTrack: null,
        });
      });

      it("advances to the next playable track in a multi-track playlist", () => {
        expect(resolveEndedTrackAction(playlist, "track-1")).toEqual({
          action: "play-next",
          nextTrack: playlist[1],
        });
        expect(resolveEndedTrackAction(playlist, "track-3")).toEqual({
          action: "play-next",
          nextTrack: playlist[0],
        });
        expect(
          resolveEndedTrackAction(playlist, "track-1", new Set(["track-2"]))
        ).toEqual({
          action: "play-next",
          nextTrack: playlist[2],
        });
      });
    });

    describe("end-of-track playback and focus tracking lifecycle", () => {
      const playerStates: YouTubePlayerStates = {
        UNSTARTED: -1,
        ENDED: 0,
        PLAYING: 1,
        PAUSED: 2,
        BUFFERING: 3,
        CUED: 5,
      };

      beforeEach(() => {
        vi.useFakeTimers();
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      it("stops isPlaying, progress polling, and focus minute logging when a single-track playlist ends", () => {
        let currentTrack = playlist[0];
        const tracks = [playlist[0]];
        let isPlaying = true;
        let focusMinutes = 0;
        let currentTime = 0;
        const progressUpdates: PlaybackProgressSnapshot[] = [];
        let stopPolling: (() => void) | null = null;

        const focusTracker = createMusicFocusTracker({
          onSecondsChange: () => {},
          onFocusMinute: (minutes) => {
            focusMinutes += minutes;
          },
        });

        const setPlaying = (nextPlaying: boolean) => {
          isPlaying = nextPlaying;
          if (nextPlaying) {
            focusTracker.start();
            if (!stopPolling) {
              stopPolling = startProgressPolling(
                () => ({
                  getCurrentTime: () => currentTime,
                  getDuration: () => 90,
                }),
                (snapshot) => {
                  progressUpdates.push(snapshot);
                },
                1000
              );
            }
          } else {
            focusTracker.stop();
            stopPolling?.();
            stopPolling = null;
          }
        };

        const controller = createPlaybackStateSyncController({
          isPlaying: () => isPlaying,
          onPlaying: () => setPlaying(true),
          onPaused: () => setPlaying(false),
          onEnded: () => {
            const resolution = resolveEndedTrackAction(
              tracks,
              currentTrack.videoId
            );
            if (resolution.action === "stop") {
              controller.markPlaybackStopped();
              setPlaying(false);
              return;
            }
            currentTrack = resolution.nextTrack;
          },
        });

        // Start playback and listen for 1 minute (60s -> 1 focus minute logged)
        controller.handleStateChange(playerStates.PLAYING, playerStates);
        currentTime = 60;
        vi.advanceTimersByTime(60_000);
        expect(isPlaying).toBe(true);
        expect(focusMinutes).toBe(1);
        const updatesBeforeEnd = progressUpdates.length;
        expect(updatesBeforeEnd).toBeGreaterThan(0);

        // Single track finishes at 90s
        currentTime = 90;
        vi.advanceTimersByTime(30_000);
        controller.handleStateChange(playerStates.ENDED, playerStates);

        expect(isPlaying).toBe(false);
        expect(currentTrack).toEqual(playlist[0]);
        expect(focusTracker.isRunning()).toBe(false);
        expect(vi.getTimerCount()).toBe(0);

        // Sitting idle after the track ended must not poll or inflate focus time
        const updatesAtEnd = progressUpdates.length;
        vi.advanceTimersByTime(300_000);
        expect(focusMinutes).toBe(1);
        expect(progressUpdates.length).toBe(updatesAtEnd);

        // User replays the track manually; playback and focus tracking resume cleanly
        currentTime = 0;
        controller.handleStateChange(playerStates.PLAYING, playerStates);
        expect(isPlaying).toBe(true);
        expect(focusTracker.isRunning()).toBe(true);

        vi.advanceTimersByTime(30_000);
        expect(focusMinutes).toBe(2);

        setPlaying(false);
      });

      it("stops isPlaying and focus tracking when tracks is empty on ENDED", () => {
        const tracks: typeof playlist = [];
        let isPlaying = true;
        let focusMinutes = 0;

        const focusTracker = createMusicFocusTracker({
          onSecondsChange: () => {},
          onFocusMinute: (minutes) => {
            focusMinutes += minutes;
          },
        });
        focusTracker.start();

        const controller = createPlaybackStateSyncController({
          isPlaying: () => isPlaying,
          onPlaying: () => {
            isPlaying = true;
            focusTracker.start();
          },
          onPaused: () => {
            isPlaying = false;
            focusTracker.stop();
          },
          onEnded: () => {
            const resolution = resolveEndedTrackAction(
              tracks,
              playlist[0].videoId
            );
            if (resolution.action === "stop") {
              controller.markPlaybackStopped();
              isPlaying = false;
              focusTracker.stop();
            }
          },
        });

        controller.handleStateChange(playerStates.ENDED, playerStates);
        expect(isPlaying).toBe(false);
        expect(focusTracker.isRunning()).toBe(false);

        vi.advanceTimersByTime(180_000);
        expect(focusMinutes).toBe(0);
      });

      it("advances to a distinct next track and continues playing in a multi-track playlist", () => {
        let currentTrack = playlist[0];
        let isPlaying = true;
        const loadedVideoIds: string[] = [];

        const controller = createPlaybackStateSyncController({
          isPlaying: () => isPlaying,
          onPlaying: () => {
            isPlaying = true;
          },
          onPaused: () => {
            isPlaying = false;
          },
          onEnded: () => {
            const resolution = resolveEndedTrackAction(
              playlist,
              currentTrack.videoId
            );
            if (resolution.action === "stop") {
              controller.markPlaybackStopped();
              isPlaying = false;
              return;
            }
            controller.markPlaybackTransition();
            currentTrack = resolution.nextTrack;
            loadedVideoIds.push(currentTrack.videoId);
          },
        });

        controller.handleStateChange(playerStates.ENDED, playerStates);
        expect(isPlaying).toBe(true);
        expect(currentTrack).toEqual(playlist[1]);
        expect(loadedVideoIds).toEqual(["track-2"]);

        controller.handleStateChange(playerStates.PLAYING, playerStates);
        controller.handleStateChange(playerStates.ENDED, playerStates);
        expect(currentTrack).toEqual(playlist[2]);

        controller.handleStateChange(playerStates.PLAYING, playerStates);
        controller.handleStateChange(playerStates.ENDED, playerStates);
        expect(currentTrack).toEqual(playlist[0]);
        expect(loadedVideoIds).toEqual(["track-2", "track-3", "track-1"]);

        controller.cancel();
      });
    });

    describe("YouTube player readiness gating", () => {
      const playerStates: YouTubePlayerStates = {
        UNSTARTED: -1,
        ENDED: 0,
        PLAYING: 1,
        PAUSED: 2,
        BUFFERING: 3,
        CUED: 5,
      };

      const createMockPlayer = (initialState = playerStates.UNSTARTED) => {
        let state = initialState;
        const player = {
          loadVideoById: vi.fn<(videoId: string) => void>(),
          cueVideoById: vi.fn<(videoId: string) => void>(),
          playVideo: vi.fn<() => void>(),
          pauseVideo: vi.fn<() => void>(),
          stopVideo: vi.fn<() => void>(),
          getPlayerState: vi.fn<() => number>(() => state),
          setState: (nextState: number) => {
            state = nextState;
          },
        } satisfies YouTubePlaybackControllerPlayer & {
          setState: (nextState: number) => void;
        };
        return player;
      };

      it("returns null from getReadyPlayer until the player exists and is ready", () => {
        const player = createMockPlayer();

        expect(getReadyPlayer(null, false)).toBeNull();
        expect(getReadyPlayer(null, true)).toBeNull();
        expect(getReadyPlayer(player, false)).toBeNull();
        expect(getReadyPlayer(player, true)).toBe(player);
      });

      it("does not invoke player methods or markPlaybackTransition on track change before onReady", () => {
        const player = createMockPlayer();
        const playbackSync = {
          markPlaybackTransition: vi.fn(),
          markPlaybackStopped: vi.fn(),
        };
        const onBlockedTrack = vi.fn();

        const playResult = syncTrackToPlayer({
          player,
          isPlayerReady: false,
          videoId: "track-2",
          isPlaying: true,
          blockedVideoIds: new Set(),
          playbackSync,
          onBlockedTrack,
        });

        const pauseResult = syncTrackToPlayer({
          player,
          isPlayerReady: false,
          videoId: "track-3",
          isPlaying: false,
          blockedVideoIds: new Set(),
          playbackSync,
          onBlockedTrack,
        });

        const emptyResult = syncTrackToPlayer({
          player,
          isPlayerReady: false,
          videoId: null,
          isPlaying: false,
          blockedVideoIds: new Set(),
          playbackSync,
          onBlockedTrack,
        });

        expect(playResult).toBe("not-ready");
        expect(pauseResult).toBe("not-ready");
        expect(emptyResult).toBe("not-ready");
        expect(player.loadVideoById).not.toHaveBeenCalled();
        expect(player.cueVideoById).not.toHaveBeenCalled();
        expect(player.stopVideo).not.toHaveBeenCalled();
        expect(playbackSync.markPlaybackTransition).not.toHaveBeenCalled();
        expect(playbackSync.markPlaybackStopped).not.toHaveBeenCalled();
        expect(onBlockedTrack).not.toHaveBeenCalled();
      });

      it("does not invoke player methods or markPlaybackTransition on play/pause before onReady", () => {
        const player = createMockPlayer();
        const playbackSync = {
          markPlaybackTransition: vi.fn(),
          markPlaybackStopped: vi.fn(),
        };
        const onBlockedTrack = vi.fn();

        const playResult = syncPlayStateToPlayer({
          player,
          isPlayerReady: false,
          activeVideoId: "track-1",
          isPlaying: true,
          blockedVideoIds: new Set(),
          youtubeStates: playerStates,
          playbackSync,
          onBlockedTrack,
        });

        const pauseResult = syncPlayStateToPlayer({
          player,
          isPlayerReady: false,
          activeVideoId: "track-1",
          isPlaying: false,
          blockedVideoIds: new Set(),
          youtubeStates: playerStates,
          playbackSync,
          onBlockedTrack,
        });

        expect(playResult).toBe("not-ready");
        expect(pauseResult).toBe("not-ready");
        expect(player.getPlayerState).not.toHaveBeenCalled();
        expect(player.playVideo).not.toHaveBeenCalled();
        expect(player.pauseVideo).not.toHaveBeenCalled();
        expect(playbackSync.markPlaybackTransition).not.toHaveBeenCalled();
        expect(playbackSync.markPlaybackStopped).not.toHaveBeenCalled();
        expect(onBlockedTrack).not.toHaveBeenCalled();
      });

      it("loads the latest track and play state only once onReady fires, then allows normal track and playback control", () => {
        const player = createMockPlayer(playerStates.CUED);
        const playbackSync = {
          markPlaybackTransition: vi.fn(),
          markPlaybackStopped: vi.fn(),
        };
        const onBlockedTrack = vi.fn();

        let isPlayerReady = false;
        let currentVideoId: string | null = "track-1";
        let isPlaying = false;

        // Player instance exists immediately after new YT.Player(...), before onReady.
        // Changing track and toggling play state while initializing must be no-ops.
        currentVideoId = "track-2";
        expect(
          syncTrackToPlayer({
            player,
            isPlayerReady,
            videoId: currentVideoId,
            isPlaying,
            blockedVideoIds: new Set(),
            playbackSync,
            onBlockedTrack,
          })
        ).toBe("not-ready");

        isPlaying = true;
        expect(
          syncPlayStateToPlayer({
            player,
            isPlayerReady,
            activeVideoId: currentVideoId,
            isPlaying,
            blockedVideoIds: new Set(),
            youtubeStates: playerStates,
            playbackSync,
            onBlockedTrack,
          })
        ).toBe("not-ready");

        expect(player.loadVideoById).not.toHaveBeenCalled();
        expect(player.playVideo).not.toHaveBeenCalled();
        expect(playbackSync.markPlaybackTransition).not.toHaveBeenCalled();

        // onReady fires and loads the latest selected track with the latest play state
        isPlayerReady = true;
        expect(
          syncTrackToPlayer({
            player,
            isPlayerReady,
            videoId: currentVideoId,
            isPlaying,
            blockedVideoIds: new Set(),
            playbackSync,
            onBlockedTrack,
          })
        ).toBe("loaded");

        expect(playbackSync.markPlaybackTransition).toHaveBeenCalledTimes(1);
        expect(player.loadVideoById).toHaveBeenCalledTimes(1);
        expect(player.loadVideoById).toHaveBeenCalledWith("track-2");

        // Subsequent play/pause and track changes work normally once ready
        player.setState(playerStates.PLAYING);
        expect(
          syncPlayStateToPlayer({
            player,
            isPlayerReady,
            activeVideoId: currentVideoId,
            isPlaying: true,
            blockedVideoIds: new Set(),
            youtubeStates: playerStates,
            playbackSync,
            onBlockedTrack,
          })
        ).toBe("already-playing");
        expect(player.playVideo).not.toHaveBeenCalled();

        isPlaying = false;
        expect(
          syncPlayStateToPlayer({
            player,
            isPlayerReady,
            activeVideoId: currentVideoId,
            isPlaying,
            blockedVideoIds: new Set(),
            youtubeStates: playerStates,
            playbackSync,
            onBlockedTrack,
          })
        ).toBe("paused");
        expect(playbackSync.markPlaybackStopped).toHaveBeenCalledTimes(1);
        expect(player.pauseVideo).toHaveBeenCalledTimes(1);

        player.setState(playerStates.PAUSED);
        isPlaying = true;
        expect(
          syncPlayStateToPlayer({
            player,
            isPlayerReady,
            activeVideoId: currentVideoId,
            isPlaying,
            blockedVideoIds: new Set(),
            youtubeStates: playerStates,
            playbackSync,
            onBlockedTrack,
          })
        ).toBe("played");
        expect(playbackSync.markPlaybackTransition).toHaveBeenCalledTimes(2);
        expect(player.playVideo).toHaveBeenCalledTimes(1);
      });

      it("handles empty, cued, blocked, and already-paused states cleanly when ready", () => {
        const player = createMockPlayer(playerStates.PAUSED);
        const playbackSync = {
          markPlaybackTransition: vi.fn(),
          markPlaybackStopped: vi.fn(),
        };
        const onBlockedTrack = vi.fn();

        expect(
          syncTrackToPlayer({
            player,
            isPlayerReady: true,
            videoId: null,
            isPlaying: false,
            blockedVideoIds: new Set(),
            playbackSync,
            onBlockedTrack,
            stopWhenEmpty: false,
          })
        ).toBe("stopped");
        expect(player.stopVideo).not.toHaveBeenCalled();

        expect(
          syncTrackToPlayer({
            player,
            isPlayerReady: true,
            videoId: null,
            isPlaying: false,
            blockedVideoIds: new Set(),
            playbackSync,
            onBlockedTrack,
            stopWhenEmpty: true,
          })
        ).toBe("stopped");
        expect(player.stopVideo).toHaveBeenCalledTimes(1);

        expect(
          syncTrackToPlayer({
            player,
            isPlayerReady: true,
            videoId: "track-1",
            isPlaying: false,
            blockedVideoIds: new Set(),
            playbackSync,
            onBlockedTrack,
          })
        ).toBe("cued");
        expect(player.cueVideoById).toHaveBeenCalledWith("track-1");

        expect(
          syncTrackToPlayer({
            player,
            isPlayerReady: true,
            videoId: "blocked-1",
            isPlaying: true,
            blockedVideoIds: new Set(["blocked-1"]),
            playbackSync,
            onBlockedTrack,
          })
        ).toBe("blocked");
        expect(onBlockedTrack).toHaveBeenCalledWith("blocked-1");
        expect(player.loadVideoById).not.toHaveBeenCalled();

        expect(
          syncPlayStateToPlayer({
            player,
            isPlayerReady: true,
            activeVideoId: "track-1",
            isPlaying: false,
            blockedVideoIds: new Set(),
            youtubeStates: playerStates,
            playbackSync,
            onBlockedTrack,
          })
        ).toBe("already-paused");
        expect(player.pauseVideo).not.toHaveBeenCalled();

        expect(
          syncPlayStateToPlayer({
            player,
            isPlayerReady: true,
            activeVideoId: "blocked-1",
            isPlaying: true,
            blockedVideoIds: new Set(["blocked-1"]),
            canSkipBlocked: false,
            youtubeStates: playerStates,
            playbackSync,
            onBlockedTrack,
          })
        ).toBe("blocked");
        expect(onBlockedTrack).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("formatPlaybackTime", () => {
    it("formats durations under 1 hour as M:SS", () => {
      expect(formatPlaybackTime(0)).toBe("0:00");
      expect(formatPlaybackTime(5)).toBe("0:05");
      expect(formatPlaybackTime(59)).toBe("0:59");
      expect(formatPlaybackTime(60)).toBe("1:00");
      expect(formatPlaybackTime(65.8)).toBe("1:05");
      expect(formatPlaybackTime(3599)).toBe("59:59");
    });

    it("formats durations of 1 hour or more as H:MM:SS", () => {
      expect(formatPlaybackTime(3600)).toBe("1:00:00");
      expect(formatPlaybackTime(3605)).toBe("1:00:05");
      expect(formatPlaybackTime(3665)).toBe("1:01:05");
      expect(formatPlaybackTime(36000)).toBe("10:00:00");
      expect(formatPlaybackTime(93784)).toBe("26:03:04");
    });

    it("falls back to 0:00 for non-positive or non-finite values", () => {
      expect(formatPlaybackTime(-10)).toBe("0:00");
      expect(formatPlaybackTime(Number.NaN)).toBe("0:00");
      expect(formatPlaybackTime(Number.POSITIVE_INFINITY)).toBe("0:00");
    });

    it("returns LIVE for livestream tracks regardless of elapsed time", () => {
      expect(isLiveTrackDuration("LIVE")).toBe(true);
      expect(isLiveTrackDuration(" live ")).toBe(true);
      expect(isLiveTrackDuration("10:00:00")).toBe(false);
      expect(isLiveTrackDuration(undefined)).toBe(false);

      expect(formatPlaybackTime(0, "LIVE")).toBe("LIVE");
      expect(formatPlaybackTime(45832190, "LIVE")).toBe("LIVE");
      expect(formatPlaybackTime(125, "live")).toBe("LIVE");
      expect(formatPlaybackTime(3665, "2:00:00")).toBe("1:01:05");
    });
  });
});
