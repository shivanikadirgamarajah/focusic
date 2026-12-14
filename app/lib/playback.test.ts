import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  calculateScrubPosition,
  canStartScrubbing,
  createPlayerInitController,
  createScrubDragController,
  EMBED_BLOCKED_ALL_TRACKS_NOTICE,
  EMBED_BLOCKED_SINGLE_TRACK_NOTICE,
  EMBED_BLOCKED_SKIPPING_NOTICE,
  findNextUnblockedTrack,
  isEmbedBlockedError,
  resolveBlockedTrackAction,
  ScrubDragEventTarget,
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
});
