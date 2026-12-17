import { describe, expect, it, vi } from "vitest";
import type { Track } from "@/app/types";
import {
  applyClassifiedTracks,
  classifyTracks,
  createTrackFeedRequestController,
  fetchYoutubeSearchPage,
  isAbortError,
  mergeUniqueTracks,
  resolveNextPageToken,
} from "./trackRequests";

function makeTrack(videoId: string, title = `Track ${videoId}`): Track {
  return {
    videoId,
    title,
    genre: "ambient",
    focusScore: 8,
    bestFor: "focus",
  };
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("trackRequests helpers", () => {
  describe("isAbortError", () => {
    it("identifies DOMException, Error, and plain AbortError objects", () => {
      expect(isAbortError(new DOMException("Aborted", "AbortError"))).toBe(true);

      const namedError = new Error("Request aborted");
      namedError.name = "AbortError";
      expect(isAbortError(namedError)).toBe(true);

      expect(isAbortError({ name: "AbortError" })).toBe(true);
    });

    it("returns false for non-abort errors and primitives", () => {
      expect(isAbortError(new Error("Network error"))).toBe(false);
      expect(isAbortError(new DOMException("Other", "NotAllowedError"))).toBe(false);
      expect(isAbortError("AbortError")).toBe(false);
      expect(isAbortError(null)).toBe(false);
      expect(isAbortError(undefined)).toBe(false);
    });
  });

  describe("mergeUniqueTracks", () => {
    it("appends only tracks not already present and deduplicates within newTracks", () => {
      const existing = [makeTrack("a"), makeTrack("b")];
      const incoming = [makeTrack("b"), makeTrack("c"), makeTrack("c"), makeTrack("d")];

      const merged = mergeUniqueTracks(existing, incoming);

      expect(merged.map((t) => t.videoId)).toEqual(["a", "b", "c", "d"]);
      expect(existing.map((t) => t.videoId)).toEqual(["a", "b"]);
      expect(incoming.map((t) => t.videoId)).toEqual(["b", "c", "c", "d"]);
    });

    it("handles empty existing or incoming arrays", () => {
      const tracks = [makeTrack("a")];
      expect(mergeUniqueTracks([], tracks).map((t) => t.videoId)).toEqual(["a"]);
      expect(mergeUniqueTracks(tracks, []).map((t) => t.videoId)).toEqual(["a"]);
    });
  });

  describe("createTrackFeedRequestController", () => {
    it("prevents an unmounted /explore/[theme] request from overwriting tracks or hijacking playback after await", async () => {
      const controller = createTrackFeedRequestController();
      const setTracks = vi.fn();
      const setCurrentTrack = vi.fn();
      const setIsPlaying = vi.fn();
      const setNextPageToken = vi.fn();
      const setIsLoading = vi.fn();

      const searchDeferred = createDeferred<{ tracks: Track[]; nextPageToken: string }>();
      const classifyDeferred = createDeferred<Track[]>();

      const runThemeSearch = async () => {
        const request = controller.startPrimary();
        setIsLoading(true);
        try {
          const searchResult = await searchDeferred.promise;
          if (!request.isCurrent()) return;
          setNextPageToken(searchResult.nextPageToken);

          const classified = await classifyDeferred.promise;
          if (!request.isCurrent()) return;
          setTracks(classified);
          setCurrentTrack(classified[0]);
          setIsPlaying(true);
        } finally {
          if (request.finish()) {
            setIsLoading(false);
          }
        }
      };

      const pendingSearch = runThemeSearch();

      // Search succeeds, classify is now in flight
      searchDeferred.resolve({
        tracks: [makeTrack("rain-1")],
        nextPageToken: "rain-page-2",
      });
      await Promise.resolve();
      await Promise.resolve();

      expect(setNextPageToken).toHaveBeenCalledWith("rain-page-2");
      expect(setTracks).not.toHaveBeenCalled();

      // User navigates away from /explore/rain before classify completes
      controller.cancelAll();

      // Stale classify finishes after navigation
      classifyDeferred.resolve([makeTrack("rain-1"), makeTrack("rain-2")]);
      await pendingSearch;

      expect(setTracks).not.toHaveBeenCalled();
      expect(setCurrentTrack).not.toHaveBeenCalled();
      expect(setIsPlaying).not.toHaveBeenCalled();
      expect(setIsLoading).toHaveBeenCalledTimes(1); // Only initial true, no stale false
    });

    it("aborts and ignores the old theme when switching themes rapidly and resolving out of order", async () => {
      const controller = createTrackFeedRequestController();
      const state: {
        tracks: Track[];
        currentTrack: Track | null;
        isPlaying: boolean;
        isLoading: boolean;
      } = {
        tracks: [],
        currentTrack: null,
        isPlaying: false,
        isLoading: false,
      };

      const rainDeferred = createDeferred<Track[]>();
      const lofiDeferred = createDeferred<Track[]>();
      const signals: AbortSignal[] = [];

      const loadTheme = async (deferred: ReturnType<typeof createDeferred<Track[]>>) => {
        const request = controller.startPrimary();
        signals.push(request.signal);
        state.isLoading = true;
        try {
          const result = await deferred.promise;
          if (!request.isCurrent()) return;
          state.tracks = result;
          state.currentTrack = result[0] ?? null;
          if (state.currentTrack) {
            state.isPlaying = true;
          }
        } finally {
          if (request.finish()) {
            state.isLoading = false;
          }
        }
      };

      const rainPromise = loadTheme(rainDeferred);
      const lofiPromise = loadTheme(lofiDeferred);

      // Starting Lofi must abort Rain immediately
      expect(signals[0].aborted).toBe(true);
      expect(signals[1].aborted).toBe(false);

      // Lofi resolves first
      lofiDeferred.resolve([makeTrack("lofi-1"), makeTrack("lofi-2")]);
      await lofiPromise;

      expect(state.tracks.map((t) => t.videoId)).toEqual(["lofi-1", "lofi-2"]);
      expect(state.currentTrack?.videoId).toBe("lofi-1");
      expect(state.isPlaying).toBe(true);
      expect(state.isLoading).toBe(false);

      // Rain resolves late and must NOT overwrite Lofi
      rainDeferred.resolve([makeTrack("rain-1"), makeTrack("rain-2")]);
      await rainPromise;

      expect(state.tracks.map((t) => t.videoId)).toEqual(["lofi-1", "lofi-2"]);
      expect(state.currentTrack?.videoId).toBe("lofi-1");
    });

    it("does not clear a newer theme's loading state when an older cancelled theme settles", async () => {
      const controller = createTrackFeedRequestController();
      let isLoading = false;
      const oldDeferred = createDeferred<Track[]>();
      const newDeferred = createDeferred<Track[]>();

      const runLoad = async (deferred: ReturnType<typeof createDeferred<Track[]>>) => {
        const request = controller.startPrimary();
        isLoading = true;
        try {
          await deferred.promise;
        } finally {
          if (request.finish()) {
            isLoading = false;
          }
        }
      };

      const oldPromise = runLoad(oldDeferred);
      const newPromise = runLoad(newDeferred);

      // Old request settles first while new request is still loading
      oldDeferred.resolve([]);
      await oldPromise;
      expect(isLoading).toBe(true);
      expect(controller.isPrimaryInFlight()).toBe(true);

      // New request settles
      newDeferred.resolve([makeTrack("new-1")]);
      await newPromise;
      expect(isLoading).toBe(false);
      expect(controller.isPrimaryInFlight()).toBe(false);
    });

    it("aborts in-flight handleLoadMore when a new search or theme switch occurs and never overwrites newer results", async () => {
      const controller = createTrackFeedRequestController();
      let tracks: Track[] = [makeTrack("old-1"), makeTrack("old-2")];
      let nextPageToken: string | null = "old-page-2";
      let isLoadingMore = false;

      const setTracks = (updater: Track[] | ((prev: Track[]) => Track[])) => {
        tracks = typeof updater === "function" ? updater(tracks) : updater;
      };

      const oldLoadMoreDeferred = createDeferred<{ tracks: Track[]; nextPageToken: string | null }>();
      const loadMoreSignals: AbortSignal[] = [];

      const runLoadMore = async (
        deferred: ReturnType<typeof createDeferred<{ tracks: Track[]; nextPageToken: string | null }>>
      ) => {
        const request = controller.startLoadMore();
        if (!request) return;
        loadMoreSignals.push(request.signal);
        isLoadingMore = true;
        try {
          const result = await deferred.promise;
          if (!request.isCurrent()) return;
          nextPageToken = result.nextPageToken;
          setTracks((previousTracks) => mergeUniqueTracks(previousTracks, result.tracks));
        } finally {
          if (request.finish()) {
            isLoadingMore = false;
          }
        }
      };

      // Infinite scroll begins for old query
      const oldLoadMorePromise = runLoadMore(oldLoadMoreDeferred);
      expect(controller.isLoadMoreInFlight()).toBe(true);
      expect(isLoadingMore).toBe(true);

      // User performs a new search while old handleLoadMore is in flight
      controller.resetFeed();
      isLoadingMore = false;
      setTracks([makeTrack("new-1"), makeTrack("new-2")]);
      nextPageToken = "new-page-2";

      expect(loadMoreSignals[0]?.aborted).toBe(true);
      expect(controller.isLoadMoreInFlight()).toBe(false);

      // User even starts paginating on the NEW search before the old request finishes settling
      const newLoadMoreDeferred = createDeferred<{ tracks: Track[]; nextPageToken: string | null }>();
      const newLoadMoreRequest = controller.startLoadMore();
      expect(newLoadMoreRequest).not.toBeNull();
      isLoadingMore = true;

      // Old handleLoadMore resolves late; must NOT overwrite new tracks, new token, or clear new loading state
      oldLoadMoreDeferred.resolve({
        tracks: [makeTrack("old-3"), makeTrack("old-4")],
        nextPageToken: "old-page-3",
      });
      await oldLoadMorePromise;

      expect(tracks.map((t) => t.videoId)).toEqual(["new-1", "new-2"]);
      expect(nextPageToken).toBe("new-page-2");
      expect(controller.isLoadMoreInFlight()).toBe(true);
      expect(isLoadingMore).toBe(true);

      // New handleLoadMore resolves cleanly against latest tracks
      newLoadMoreDeferred.resolve({
        tracks: [makeTrack("new-2"), makeTrack("new-3")],
        nextPageToken: "new-page-3",
      });
      const newResult = await newLoadMoreDeferred.promise;
      if (newLoadMoreRequest!.isCurrent()) {
        nextPageToken = newResult.nextPageToken;
        setTracks((previousTracks) => mergeUniqueTracks(previousTracks, newResult.tracks));
      }
      if (newLoadMoreRequest!.finish()) {
        isLoadingMore = false;
      }

      expect(tracks.map((t) => t.videoId)).toEqual(["new-1", "new-2", "new-3"]);
      expect(nextPageToken).toBe("new-page-3");
      expect(isLoadingMore).toBe(false);
    });

    it("merges paginated results against the latest queue state rather than a stale closure", async () => {
      const controller = createTrackFeedRequestController();
      let queue: Track[] = [makeTrack("t1"), makeTrack("t2")];
      const setTracks = (updater: Track[] | ((prev: Track[]) => Track[])) => {
        queue = typeof updater === "function" ? updater(queue) : updater;
      };

      const deferred = createDeferred<Track[]>();
      const request = controller.startLoadMore();
      expect(request).not.toBeNull();

      // Queue updates before pagination resolves (without resetting the feed)
      setTracks([...queue, makeTrack("t3")]);

      deferred.resolve([makeTrack("t2"), makeTrack("t4")]);
      const moreTracks = await deferred.promise;

      if (request!.isCurrent()) {
        setTracks((previousTracks) => mergeUniqueTracks(previousTracks, moreTracks));
      }
      request!.finish();

      // Keeps t3 instead of losing it to a stale [t1, t2] closure
      expect(queue.map((t) => t.videoId)).toEqual(["t1", "t2", "t3", "t4"]);
    });

    it("prevents concurrent loadMore calls and blocks loadMore while a primary request is active", () => {
      const controller = createTrackFeedRequestController();

      const primary = controller.startPrimary();
      expect(controller.startLoadMore()).toBeNull();

      expect(primary.finish()).toBe(true);

      const loadMore1 = controller.startLoadMore();
      expect(loadMore1).not.toBeNull();
      expect(controller.startLoadMore()).toBeNull();

      expect(loadMore1!.finish()).toBe(true);

      const loadMore2 = controller.startLoadMore();
      expect(loadMore2).not.toBeNull();
      loadMore2!.cancel();
      expect(loadMore2!.isCurrent()).toBe(false);
      expect(loadMore2!.finish()).toBe(false);
      expect(controller.isLoadMoreInFlight()).toBe(false);
    });

    it("supports React Strict Mode mount -> cleanup -> remount cycles cleanly", () => {
      const controller = createTrackFeedRequestController();

      const first = controller.startPrimary();
      expect(first.isCurrent()).toBe(true);

      // Strict Mode cleanup
      controller.cancelAll();
      expect(first.signal.aborted).toBe(true);
      expect(first.isCurrent()).toBe(false);
      expect(first.finish()).toBe(false);

      // Strict Mode remount
      const second = controller.startPrimary();
      expect(second.signal.aborted).toBe(false);
      expect(second.isCurrent()).toBe(true);
      expect(second.finish()).toBe(true);
    });

    it("pauses automatic loadMore retries after a failed request and resumes after a successful manual retry", async () => {
      const controller = createTrackFeedRequestController();
      let nextPageToken: string | null = "page-2";
      let isLoadingMore = false;
      const fetchCalls: string[] = [];

      const runLoadMore = async (
        options: { manual?: boolean } | undefined,
        behavior: "fail" | "succeed"
      ) => {
        if (!nextPageToken) return;
        const request = controller.startLoadMore(options);
        if (!request) return;

        let failed = false;
        isLoadingMore = true;
        fetchCalls.push(options?.manual ? "manual" : "auto");

        try {
          if (behavior === "fail") {
            throw new Error("Search API failed: 500 - quota exceeded");
          }
          nextPageToken = "page-3";
        } catch (error) {
          if (!request.isCurrent() || isAbortError(error)) {
            return;
          }
          failed = true;
        } finally {
          if (request.finish({ failed })) {
            isLoadingMore = false;
          }
        }
      };

      // Initial automatic infinite scroll fails
      await runLoadMore(undefined, "fail");
      expect(isLoadingMore).toBe(false);
      expect(nextPageToken).toBe("page-2");
      expect(controller.isAutoLoadMorePaused()).toBe(true);
      expect(fetchCalls).toEqual(["auto"]);

      // Re-triggering IntersectionObserver while sentinel remains in view must NOT loop
      await runLoadMore(undefined, "fail");
      await runLoadMore(undefined, "fail");
      expect(fetchCalls).toEqual(["auto"]);

      // A failing manual retry still keeps automatic retries paused
      await runLoadMore({ manual: true }, "fail");
      expect(controller.isAutoLoadMorePaused()).toBe(true);
      expect(fetchCalls).toEqual(["auto", "manual"]);

      await runLoadMore(undefined, "fail");
      expect(fetchCalls).toEqual(["auto", "manual"]);

      // A successful manual retry unpauses automatic infinite scroll
      await runLoadMore({ manual: true }, "succeed");
      expect(controller.isAutoLoadMorePaused()).toBe(false);
      expect(nextPageToken).toBe("page-3");
      expect(fetchCalls).toEqual(["auto", "manual", "manual"]);

      // Subsequent automatic scroll works again
      await runLoadMore(undefined, "succeed");
      expect(fetchCalls).toEqual(["auto", "manual", "manual", "auto"]);
    });

    it("resets autoLoadMorePaused when resetting the feed or starting a new primary request", () => {
      const controller = createTrackFeedRequestController();

      const failedRequest = controller.startLoadMore();
      expect(failedRequest).not.toBeNull();
      expect(failedRequest!.finish({ failed: true })).toBe(true);
      expect(controller.isAutoLoadMorePaused()).toBe(true);
      expect(controller.startLoadMore()).toBeNull();

      controller.resetFeed();
      expect(controller.isAutoLoadMorePaused()).toBe(false);

      const secondFailed = controller.startLoadMore();
      expect(secondFailed).not.toBeNull();
      expect(secondFailed!.finish({ failed: true })).toBe(true);
      expect(controller.isAutoLoadMorePaused()).toBe(true);

      const primary = controller.startPrimary();
      expect(controller.isAutoLoadMorePaused()).toBe(false);
      expect(primary.finish()).toBe(true);
      expect(controller.startLoadMore()).not.toBeNull();
    });

    it("tracks concurrent background enrichments without blocking loadMore and aborts them on resetFeed", () => {
      const controller = createTrackFeedRequestController();

      const enrich1 = controller.startEnrichment();
      const enrich2 = controller.startEnrichment();
      expect(enrich1.isCurrent()).toBe(true);
      expect(enrich2.isCurrent()).toBe(true);

      // Enrichments must not block loadMore pagination
      const loadMore = controller.startLoadMore();
      expect(loadMore).not.toBeNull();
      expect(loadMore!.finish()).toBe(true);

      // Completing one enrichment does not cancel sibling enrichments
      expect(enrich1.finish()).toBe(true);
      expect(enrich2.isCurrent()).toBe(true);

      // Starting a new search or resetting the feed aborts remaining enrichments
      controller.resetFeed();
      expect(enrich2.signal.aborted).toBe(true);
      expect(enrich2.isCurrent()).toBe(false);
      expect(enrich2.finish()).toBe(false);
    });
  });

  describe("applyClassifiedTracks", () => {
    it("replaces and re-ranks only the classified batch while preserving later paginated tracks", () => {
      const existing: Track[] = [
        { ...makeTrack("p1-a"), duration: "10:00", timestamp: 100 },
        { ...makeTrack("p1-b"), duration: "20:00", timestamp: 100 },
        { ...makeTrack("p2-a"), duration: "30:00", timestamp: 200 },
      ];
      const classified: Track[] = [
        { ...makeTrack("p1-b"), genre: "lofi", focusScore: 9.5, bestFor: "coding" },
        { ...makeTrack("p1-a"), genre: "piano", focusScore: 7.5, bestFor: "studying" },
      ];

      const updated = applyClassifiedTracks(
        existing,
        classified,
        new Set(["p1-a", "p1-b"])
      );

      expect(updated.map((t) => t.videoId)).toEqual(["p1-b", "p1-a", "p2-a"]);
      expect(updated[0]).toMatchObject({
        videoId: "p1-b",
        genre: "lofi",
        focusScore: 9.5,
        duration: "20:00",
        timestamp: 100,
      });
      expect(updated[2].videoId).toBe("p2-a");
    });

    it("keeps existing tracks unchanged if classification produces no visible focus tracks or batch is stale", () => {
      const existing = [makeTrack("a"), makeTrack("b")];

      const lowScored = applyClassifiedTracks(
        existing,
        [{ ...makeTrack("a"), focusScore: 4 }, { ...makeTrack("b"), focusScore: 5 }],
        new Set(["a", "b"])
      );
      expect(lowScored).toEqual(existing);

      const staleBatch = applyClassifiedTracks(
        existing,
        [{ ...makeTrack("old-1"), focusScore: 9 }],
        new Set(["old-1"])
      );
      expect(staleBatch).toEqual(existing);
    });
  });

  describe("classifyTracks", () => {
    it("preserves video durations, attaches timestamp, and sorts descending by focusScore", async () => {
      const fetchImpl = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            result: JSON.stringify([
              { videoId: "v1", title: "One", genre: "ambient", focusScore: 7, bestFor: "reading" },
              { videoId: "v2", title: "Two", genre: "lofi", focusScore: 9.5, bestFor: "coding" },
            ]),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );

      const result = await classifyTracks(
        [
          { videoId: "v1", title: "One", duration: "15:00" },
          { videoId: "v2", title: "Two", duration: "45:00" },
        ],
        "coding",
        { timestamp: 12345, fetchImpl }
      );

      expect(result.map((t) => t.videoId)).toEqual(["v2", "v1"]);
      expect(result[0].duration).toBe("45:00");
      expect(result[0].timestamp).toBe(12345);
      expect(result[1].duration).toBe("15:00");
    });
  });

  describe("resolveNextPageToken", () => {
    it("returns null when results are empty, token is missing, or token did not advance", () => {
      expect(resolveNextPageToken(null, "page-2", 0)).toBeNull();
      expect(resolveNextPageToken("page-1", null, 5)).toBeNull();
      expect(resolveNextPageToken("page-1", undefined, 5)).toBeNull();
      expect(resolveNextPageToken("page-1", "page-1", 5)).toBeNull();
      expect(resolveNextPageToken("page-1", "page-2", 5)).toBe("page-2");
    });
  });

  describe("fetchYoutubeSearchPage", () => {
    it("throws on non-OK responses with parsed error details", async () => {
      const fetchImpl = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ error: "Failed to fetch", details: "Quota exceeded" }),
          { status: 500, statusText: "Internal Server Error" }
        )
      );

      await expect(
        fetchYoutubeSearchPage("lofi focus", { pageToken: "page-2", fetchImpl })
      ).rejects.toThrow("Search API failed: 500 - Quota exceeded");
    });

    it("returns videos and resolves repeated or empty page tokens to null", async () => {
      const fetchImpl = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            videos: [{ videoId: "v1", title: "Track 1", channel: "Ch" }],
            nextPageToken: "page-2",
          }),
          { status: 200 }
        )
      );

      const sameTokenPage = await fetchYoutubeSearchPage("lofi focus", {
        pageToken: "page-2",
        fetchImpl,
      });
      expect(sameTokenPage.videos).toHaveLength(1);
      expect(sameTokenPage.nextPageToken).toBeNull();

      const nextTokenPage = await fetchYoutubeSearchPage("lofi focus", {
        pageToken: "page-1",
        fetchImpl: vi.fn().mockResolvedValue(
          new Response(
            JSON.stringify({
              videos: [{ videoId: "v2", title: "Track 2", channel: "Ch" }],
              nextPageToken: "page-2",
            }),
            { status: 200 }
          )
        ),
      });
      expect(nextTokenPage.videos).toHaveLength(1);
      expect(nextTokenPage.nextPageToken).toBe("page-2");
    });

    it("filters out reels/shorts and videos under 30 seconds returned in search responses", async () => {
      const fetchImpl = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            videos: [
              { videoId: "v-short", title: "Calm Beat #shorts", channel: "Ch", duration: "0:45" },
              { videoId: "v-reel", title: "Vibe #reels", channel: "Ch", duration: "1:00" },
              { videoId: "v-under30", title: "Quick Loop", channel: "Ch", duration: "0:29" },
              { videoId: "v-30s", title: "Exact 30s Loop", channel: "Ch", duration: "0:30" },
              { videoId: "v-live", title: "24/7 Study Radio", channel: "Ch", duration: "LIVE" },
            ],
            nextPageToken: "page-2",
          }),
          { status: 200 }
        )
      );

      const page = await fetchYoutubeSearchPage("lofi focus", { fetchImpl });
      expect(page.videos.map((v) => v.videoId)).toEqual(["v-30s", "v-live"]);
      expect(page.nextPageToken).toBe("page-2");
    });
  });
});
