import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  createPlayerInitController,
  EMBED_BLOCKED_ALL_TRACKS_NOTICE,
  EMBED_BLOCKED_SINGLE_TRACK_NOTICE,
  EMBED_BLOCKED_SKIPPING_NOTICE,
  findNextUnblockedTrack,
  isEmbedBlockedError,
  PlaybackProgressPlayer,
  PlaybackProgressSnapshot,
  readPlaybackProgress,
  resolveBlockedTrackAction,
  startProgressPolling,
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
});
