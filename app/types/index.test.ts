import { describe, expect, it } from "vitest";
import {
  createFallbackTracks,
  FALLBACK_MIN_FOCUS_SCORE,
  filterVisibleFocusTracks,
  getFallbackFocusScore,
  isVisibleFocusTrack,
  MIN_VISIBLE_FOCUS_SCORE,
  type FallbackVideo,
} from "./index";

function makeVideos(count: number): FallbackVideo[] {
  return Array.from({ length: count }, (_, index) => ({
    videoId: `video-${index}`,
    title: `Focus Track ${index + 1}`,
    channel: `Channel ${index + 1}`,
    thumbnail: `https://example.com/thumb-${index}.jpg`,
    duration: index % 2 === 0 ? "10:00" : undefined,
  }));
}

describe("focus track visibility and fallback scoring", () => {
  describe("isVisibleFocusTrack", () => {
    it("requires focusScore strictly greater than MIN_VISIBLE_FOCUS_SCORE", () => {
      expect(isVisibleFocusTrack({ focusScore: MIN_VISIBLE_FOCUS_SCORE })).toBe(false);
      expect(isVisibleFocusTrack({ focusScore: MIN_VISIBLE_FOCUS_SCORE - 0.5 })).toBe(false);
      expect(isVisibleFocusTrack({ focusScore: Number.NaN })).toBe(false);
      expect(isVisibleFocusTrack({ focusScore: MIN_VISIBLE_FOCUS_SCORE + 0.1 })).toBe(true);
      expect(isVisibleFocusTrack({ focusScore: FALLBACK_MIN_FOCUS_SCORE })).toBe(true);
    });

    it("hides reels/shorts and tracks shorter than 30 seconds while keeping 30s+ and LIVE tracks", () => {
      expect(
        isVisibleFocusTrack({
          focusScore: 9,
          title: "Tiny Clip",
          duration: "0:29",
        })
      ).toBe(false);
      expect(
        isVisibleFocusTrack({
          focusScore: 9,
          title: "Micro Sound",
          duration: "0:01",
        })
      ).toBe(false);
      expect(
        isVisibleFocusTrack({
          focusScore: 9,
          title: "Chill Beat #shorts",
          duration: "0:45",
        })
      ).toBe(false);
      expect(
        isVisibleFocusTrack({
          focusScore: 9,
          title: "Study Aesthetic #reels",
          duration: "1:00",
        })
      ).toBe(false);
      expect(
        isVisibleFocusTrack({
          focusScore: 9,
          title: "Thirty Second Loop",
          duration: "0:30",
        })
      ).toBe(true);
      expect(
        isVisibleFocusTrack({
          focusScore: 9,
          title: "Reel-to-Reel Analog Lofi",
          duration: "45:00",
        })
      ).toBe(true);
      expect(
        isVisibleFocusTrack({
          focusScore: 9,
          title: "24/7 Lofi Radio",
          duration: "LIVE",
        })
      ).toBe(true);
    });
  });

  describe("getFallbackFocusScore", () => {
    it("returns cleanly rounded descending scores floored above MIN_VISIBLE_FOCUS_SCORE", () => {
      const scores = Array.from({ length: 10 }, (_, index) => getFallbackFocusScore(index));

      expect(scores).toEqual([8, 7.8, 7.6, 7.4, 7.2, 7, 7, 7, 7, 7]);
      expect(scores.every((score) => score > MIN_VISIBLE_FOCUS_SCORE)).toBe(true);
    });

    it("stays above MIN_VISIBLE_FOCUS_SCORE for large and edge-case indices", () => {
      for (const index of [-5, -1, 0, 10, 50, 1000, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        const score = getFallbackFocusScore(index);
        expect(Number.isFinite(score)).toBe(true);
        expect(score).toBeGreaterThanOrEqual(FALLBACK_MIN_FOCUS_SCORE);
        expect(score).toBeLessThanOrEqual(10);
        expect(isVisibleFocusTrack({ focusScore: score })).toBe(true);
      }
    });
  });

  describe("createFallbackTracks", () => {
    it("keeps all 10 YouTube fallback results visible through filterVisibleFocusTracks", () => {
      const videos = makeVideos(10);
      const timestamp = 1_700_000_000_000;

      const fallbackTracks = createFallbackTracks(videos, {
        reason: "From search results",
        timestamp,
      });

      const visibleTracks = filterVisibleFocusTracks(fallbackTracks);

      expect(fallbackTracks).toHaveLength(10);
      expect(visibleTracks).toHaveLength(10);
      expect(visibleTracks.map((track) => track.videoId)).toEqual(
        videos.map((video) => video.videoId)
      );
    });

    it("populates default track metadata and preserves provided fields", () => {
      const videos = makeVideos(2);
      const timestamp = 1_700_000_000_123;

      const fallbackTracks = createFallbackTracks(videos, {
        reason: "From theme search results",
        timestamp,
      });

      expect(fallbackTracks[0]).toEqual({
        videoId: "video-0",
        title: "Focus Track 1",
        channel: "Channel 1",
        thumbnail: "https://example.com/thumb-0.jpg",
        duration: "10:00",
        focusScore: 8,
        genre: "ambient",
        reason: "From theme search results",
        bestFor: "focus",
        timestamp,
      });

      expect(fallbackTracks[1]).toEqual({
        videoId: "video-1",
        title: "Focus Track 2",
        channel: "Channel 2",
        thumbnail: "https://example.com/thumb-1.jpg",
        duration: "0:00",
        focusScore: 7.8,
        genre: "ambient",
        reason: "From theme search results",
        bestFor: "focus",
        timestamp,
      });
    });

    it("keeps all fallback tracks visible for larger batches too", () => {
      const fallbackTracks = createFallbackTracks(makeVideos(25), {
        reason: "From additional search results",
        timestamp: 1_700_000_000_456,
      });

      expect(filterVisibleFocusTracks(fallbackTracks)).toHaveLength(25);
    });
  });
});
