import { describe, it, expect } from "vitest";
import {
  EMBED_BLOCKED_ALL_TRACKS_NOTICE,
  EMBED_BLOCKED_SINGLE_TRACK_NOTICE,
  EMBED_BLOCKED_SKIPPING_NOTICE,
  findNextUnblockedTrack,
  isEmbedBlockedError,
  resolveBlockedTrackAction,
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
});
