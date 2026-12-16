import { describe, expect, it } from "vitest";
import type { Track } from "@/app/types";
import {
  DEFAULT_TRACK_GRID_COLUMNS,
  LOAD_MORE_ROOT_MARGIN,
  PRELOAD_VIEWPORTS_AHEAD,
  appendUniqueVisibleTracksToBuffer,
  applyClassifiedTracksToBuffer,
  getTrackGridColumnCount,
  getTracksToLoadForNextRow,
  hasSentinelLayoutStalled,
  isSentinelWithinPreloadDistance,
  splitInitialTracksForGrid,
  takeNextRowFromBuffer,
} from "./trackRows";

function makeTrack(videoId: string, focusScore = 8): Track {
  return {
    videoId,
    title: `Track ${videoId}`,
    genre: "ambient",
    focusScore,
    bestFor: "focus",
    duration: "10:00",
  };
}

describe("trackRows helpers", () => {
  describe("getTrackGridColumnCount", () => {
    it("matches TrackList responsive grid breakpoints", () => {
      expect(getTrackGridColumnCount(320)).toBe(2);
      expect(getTrackGridColumnCount(639)).toBe(2);
      expect(getTrackGridColumnCount(640)).toBe(3);
      expect(getTrackGridColumnCount(767)).toBe(3);
      expect(getTrackGridColumnCount(768)).toBe(4);
      expect(getTrackGridColumnCount(1440)).toBe(4);
    });

    it("falls back to default columns when viewport width is missing or invalid", () => {
      expect(getTrackGridColumnCount(undefined)).toBe(DEFAULT_TRACK_GRID_COLUMNS);
      expect(getTrackGridColumnCount(0)).toBe(DEFAULT_TRACK_GRID_COLUMNS);
      expect(getTrackGridColumnCount(-100)).toBe(DEFAULT_TRACK_GRID_COLUMNS);
      expect(getTrackGridColumnCount(Number.NaN)).toBe(DEFAULT_TRACK_GRID_COLUMNS);
    });
  });

  describe("getTracksToLoadForNextRow", () => {
    it("loads one exact row when the grid currently ends on a full row", () => {
      expect(getTracksToLoadForNextRow(0, 4)).toBe(4);
      expect(getTracksToLoadForNextRow(4, 4)).toBe(4);
      expect(getTracksToLoadForNextRow(8, 4)).toBe(4);
      expect(getTracksToLoadForNextRow(12, 4)).toBe(4);
      expect(getTracksToLoadForNextRow(9, 3)).toBe(3);
      expect(getTracksToLoadForNextRow(6, 2)).toBe(2);
    });

    it("completes a partial trailing row plus one new row so rendered height grows by one row", () => {
      expect(getTracksToLoadForNextRow(11, 4)).toBe(5);
      expect(getTracksToLoadForNextRow(10, 4)).toBe(6);
      expect(getTracksToLoadForNextRow(7, 3)).toBe(5);
      expect(getTracksToLoadForNextRow(5, 2)).toBe(3);
    });
  });

  describe("splitInitialTracksForGrid", () => {
    it("keeps full rows visible and buffers trailing overflow when more pages exist", () => {
      const tracks = Array.from({ length: 10 }, (_, i) => makeTrack(`v${i + 1}`));

      const desktop = splitInitialTracksForGrid(tracks, 4, true);
      expect(desktop.visibleTracks.map((t) => t.videoId)).toEqual([
        "v1", "v2", "v3", "v4", "v5", "v6", "v7", "v8",
      ]);
      expect(desktop.bufferedTracks.map((t) => t.videoId)).toEqual(["v9", "v10"]);

      const tablet = splitInitialTracksForGrid(tracks, 3, true);
      expect(tablet.visibleTracks).toHaveLength(9);
      expect(tablet.bufferedTracks.map((t) => t.videoId)).toEqual(["v10"]);

      const mobile = splitInitialTracksForGrid(tracks, 2, true);
      expect(mobile.visibleTracks).toHaveLength(10);
      expect(mobile.bufferedTracks).toEqual([]);
    });

    it("shows all tracks when there are no more pages or fewer than one full row", () => {
      const tenTracks = Array.from({ length: 10 }, (_, i) => makeTrack(`v${i + 1}`));
      const noMorePages = splitInitialTracksForGrid(tenTracks, 4, false);
      expect(noMorePages.visibleTracks).toHaveLength(10);
      expect(noMorePages.bufferedTracks).toEqual([]);

      const threeTracks = [makeTrack("v1"), makeTrack("v2"), makeTrack("v3")];
      const smallResult = splitInitialTracksForGrid(threeTracks, 4, true);
      expect(smallResult.visibleTracks.map((t) => t.videoId)).toEqual(["v1", "v2", "v3"]);
      expect(smallResult.bufferedTracks).toEqual([]);
    });

    it("shows all 12 tracks cleanly across 2, 3, and 4 column grids", () => {
      const twelveTracks = Array.from({ length: 12 }, (_, i) => makeTrack(`v${i + 1}`));

      for (const columns of [2, 3, 4]) {
        const result = splitInitialTracksForGrid(twelveTracks, columns, true);
        expect(result.visibleTracks).toHaveLength(12);
        expect(result.bufferedTracks).toEqual([]);
      }
    });
  });

  describe("appendUniqueVisibleTracksToBuffer & takeNextRowFromBuffer", () => {
    it("deduplicates against existing tracks and buffer, drops invisible tracks, and reveals one row at a time", () => {
      const existing = [makeTrack("v1"), makeTrack("v2"), makeTrack("v3"), makeTrack("v4")];
      const currentBuffer = [makeTrack("v5"), makeTrack("v2"), makeTrack("low-1", 4)];
      const incoming = [
        makeTrack("v4"),
        makeTrack("v5"),
        makeTrack("v6"),
        makeTrack("v7"),
        makeTrack("v8"),
        makeTrack("v9"),
        makeTrack("low-2", 6),
        makeTrack("v10"),
      ];

      const mergedBuffer = appendUniqueVisibleTracksToBuffer(
        existing,
        currentBuffer,
        incoming
      );
      expect(mergedBuffer.map((t) => t.videoId)).toEqual([
        "v5", "v6", "v7", "v8", "v9", "v10",
      ]);

      const firstRow = takeNextRowFromBuffer(existing, mergedBuffer, 4);
      expect(firstRow.taken.map((t) => t.videoId)).toEqual(["v5", "v6", "v7", "v8"]);
      expect(firstRow.remaining.map((t) => t.videoId)).toEqual(["v9", "v10"]);

      const nextExisting = [...existing, ...firstRow.taken];
      const secondRow = takeNextRowFromBuffer(nextExisting, firstRow.remaining, 4);
      expect(secondRow.taken.map((t) => t.videoId)).toEqual(["v9", "v10"]);
      expect(secondRow.remaining).toEqual([]);
    });
  });

  describe("applyClassifiedTracksToBuffer", () => {
    it("updates buffered batch metadata, sorts descending by focusScore, and drops tracks below visibility threshold", () => {
      const buffered: Track[] = [
        { ...makeTrack("b1"), duration: "12:00", timestamp: 100 },
        { ...makeTrack("b2"), duration: "25:00", timestamp: 100 },
        { ...makeTrack("b3"), duration: "30:00", timestamp: 100 },
        { ...makeTrack("later-1"), duration: "40:00", timestamp: 200 },
      ];
      const classified: Track[] = [
        { ...makeTrack("b1", 7.2), genre: "piano", bestFor: "reading", duration: "" },
        { ...makeTrack("b2", 5.5), genre: "other", bestFor: "break", duration: "" },
        { ...makeTrack("b3", 9.6), genre: "lofi", bestFor: "coding", duration: "" },
        { ...makeTrack("already-shown", 9.9), genre: "ambient", bestFor: "coding" },
      ];

      const updated = applyClassifiedTracksToBuffer(
        buffered,
        classified,
        new Set(["already-shown", "b1", "b2", "b3"])
      );

      expect(updated.map((t) => t.videoId)).toEqual(["b3", "b1", "later-1"]);
      expect(updated[0]).toMatchObject({
        videoId: "b3",
        genre: "lofi",
        focusScore: 9.6,
        duration: "30:00",
        timestamp: 100,
      });
      expect(updated[1]).toMatchObject({
        videoId: "b1",
        genre: "piano",
        focusScore: 7.2,
        duration: "12:00",
        timestamp: 100,
      });
      expect(updated[2].videoId).toBe("later-1");
    });

    it("drops all buffered tracks in a batch if none pass the focus threshold", () => {
      const buffered = [makeTrack("b1"), makeTrack("b2"), makeTrack("other")];
      const classified = [makeTrack("b1", 4), makeTrack("b2", 6)];

      const updated = applyClassifiedTracksToBuffer(
        buffered,
        classified,
        new Set(["b1", "b2"])
      );

      expect(updated.map((t) => t.videoId)).toEqual(["other"]);
    });
  });

  describe("preload viewport helpers", () => {
    it("defaults to preloading at least two viewport pages ahead", () => {
      expect(PRELOAD_VIEWPORTS_AHEAD).toBe(2);
      expect(LOAD_MORE_ROOT_MARGIN).toBe("0px 0px 200% 0px");
    });

    it("keeps loading while sentinel is less than two viewport pages below the viewport", () => {
      const viewportHeight = 900;

      // Inside current viewport
      expect(
        isSentinelWithinPreloadDistance({
          sentinelTop: 600,
          sentinelWidth: 1200,
          sentinelHeight: 48,
          viewportHeight,
        })
      ).toBe(true);

      // One page below the viewport bottom (900 + 900 = 1800)
      expect(
        isSentinelWithinPreloadDistance({
          sentinelTop: 1800,
          sentinelWidth: 1200,
          sentinelHeight: 48,
          viewportHeight,
        })
      ).toBe(true);

      // Just under two pages below the viewport bottom (900 + 1800 - 1 = 2699)
      expect(
        isSentinelWithinPreloadDistance({
          sentinelTop: 2699,
          sentinelWidth: 1200,
          sentinelHeight: 48,
          viewportHeight,
        })
      ).toBe(true);

      // Exactly two pages below the viewport bottom (900 + 1800 = 2700) -> stop
      expect(
        isSentinelWithinPreloadDistance({
          sentinelTop: 2700,
          sentinelWidth: 1200,
          sentinelHeight: 48,
          viewportHeight,
        })
      ).toBe(false);

      // Further than two pages below -> stop
      expect(
        isSentinelWithinPreloadDistance({
          sentinelTop: 3100,
          sentinelWidth: 1200,
          sentinelHeight: 48,
          viewportHeight,
        })
      ).toBe(false);
    });

    it("returns false for unmounted/hidden sentinels or invalid viewport measurements", () => {
      expect(
        isSentinelWithinPreloadDistance({
          sentinelTop: 0,
          sentinelWidth: 0,
          sentinelHeight: 0,
          viewportHeight: 900,
        })
      ).toBe(false);

      expect(
        isSentinelWithinPreloadDistance({
          sentinelTop: 500,
          sentinelWidth: 1200,
          sentinelHeight: 48,
          viewportHeight: 0,
        })
      ).toBe(false);

      expect(
        isSentinelWithinPreloadDistance({
          sentinelTop: Number.NaN,
          sentinelWidth: 1200,
          sentinelHeight: 48,
          viewportHeight: 900,
        })
      ).toBe(false);
    });

    it("detects stalled layouts when row count increases without pushing the sentinel down", () => {
      const previous = {
        visibleTrackCount: 12,
        columns: 4,
        sentinelDocumentTop: 1360,
        viewportWidth: 1440,
        scrollY: 0,
      };

      // Normal row growth pushes sentinel downward -> not stalled
      expect(
        hasSentinelLayoutStalled(previous, {
          ...previous,
          visibleTrackCount: 16,
          sentinelDocumentTop: 1668,
        })
      ).toBe(false);

      // Collapsed container: rows increased from 3 to 4, but sentinel did not move -> stalled
      expect(
        hasSentinelLayoutStalled(previous, {
          ...previous,
          visibleTrackCount: 16,
          sentinelDocumentTop: 1360,
        })
      ).toBe(true);

      // User scrolled -> not treated as stationary stall
      expect(
        hasSentinelLayoutStalled(previous, {
          ...previous,
          visibleTrackCount: 16,
          sentinelDocumentTop: 1360,
          scrollY: 200,
        })
      ).toBe(false);

      // Window resized / columns changed -> not stalled
      expect(
        hasSentinelLayoutStalled(previous, {
          ...previous,
          visibleTrackCount: 16,
          columns: 3,
          viewportWidth: 700,
          sentinelDocumentTop: 1360,
        })
      ).toBe(false);

      // Visible track count shrank after classification -> not stalled
      expect(
        hasSentinelLayoutStalled(previous, {
          ...previous,
          visibleTrackCount: 10,
          sentinelDocumentTop: 1200,
        })
      ).toBe(false);
    });
  });
});
