import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "../types";
import {
  getLikedSongIdsSnapshot,
  getLikedSongsSnapshot,
  getNextLikedTrack,
  getServerLikedSongIdsSnapshot,
  getServerLikedSongsSnapshot,
  isTrackLiked,
  LEGACY_LIKED_SONGS_CHANGED_EVENT,
  LIKED_SONGS_STORAGE_KEY,
  LIKED_SONGS_UPDATED_EVENT,
  parseLikedSongs,
  readLikedSongs,
  resolveLikedSongsPlaybackUpdate,
  subscribeToLikedSongs,
  toggleLikedSong,
} from "./likedSongs";

interface FakeBrowserEnv {
  store: Map<string, string>;
  dispatchedEvents: string[];
  eventTarget: EventTarget;
  localStorage: {
    getItem: (key: string) => string | null;
    setItem: (key: string, value: string) => void;
    removeItem: (key: string) => void;
    clear: () => void;
  };
}

function createFakeBrowserEnv(): FakeBrowserEnv {
  const store = new Map<string, string>();
  const dispatchedEvents: string[] = [];
  const eventTarget = new EventTarget();

  const localStorage = {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };

  vi.stubGlobal("window", {
    localStorage,
    addEventListener: eventTarget.addEventListener.bind(eventTarget),
    removeEventListener: eventTarget.removeEventListener.bind(eventTarget),
    dispatchEvent: (event: Event) => {
      dispatchedEvents.push(event.type);
      return eventTarget.dispatchEvent(event);
    },
  });

  return { store, dispatchedEvents, eventTarget, localStorage };
}

function makeTrack(videoId: string, overrides: Partial<Track> = {}): Track {
  return {
    videoId,
    title: `Track ${videoId}`,
    channel: "Focus Channel",
    genre: "ambient",
    focusScore: 8,
    bestFor: "deep work",
    ...overrides,
  };
}

function createStorageEvent(key: string | null): Event {
  const event = new Event("storage");
  Object.defineProperty(event, "key", { value: key });
  return event;
}

describe("likedSongs store & playback helpers", () => {
  let env: FakeBrowserEnv;

  beforeEach(() => {
    env = createFakeBrowserEnv();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe("parseLikedSongs", () => {
    it("returns an empty array for missing, invalid, or non-array payloads", () => {
      expect(parseLikedSongs(null)).toEqual([]);
      expect(parseLikedSongs("")).toEqual([]);
      expect(parseLikedSongs("{not-json")).toEqual([]);
      expect(parseLikedSongs(JSON.stringify({ videoId: "a" }))).toEqual([]);
      expect(parseLikedSongs(JSON.stringify("hello"))).toEqual([]);
    });

    it("filters invalid entries and deduplicates by videoId", () => {
      const trackA = makeTrack("a");
      const trackB = makeTrack("b");
      const raw = JSON.stringify([
        trackA,
        null,
        { title: "Missing ID" },
        { videoId: "   " },
        trackA,
        trackB,
      ]);

      expect(parseLikedSongs(raw)).toEqual([trackA, trackB]);
    });
  });

  describe("snapshots and caching", () => {
    it("returns referentially stable snapshots until storage changes", () => {
      const trackA = makeTrack("a");
      env.localStorage.setItem(LIKED_SONGS_STORAGE_KEY, JSON.stringify([trackA]));

      const firstSongs = getLikedSongsSnapshot();
      const secondSongs = getLikedSongsSnapshot();
      const firstIds = getLikedSongIdsSnapshot();
      const secondIds = getLikedSongIdsSnapshot();

      expect(firstSongs).toBe(secondSongs);
      expect(firstIds).toBe(secondIds);
      expect(firstIds.has("a")).toBe(true);
      expect(isTrackLiked("a")).toBe(true);
      expect(isTrackLiked("b")).toBe(false);
    });

    it("clears snapshots when likedSongs is removed or cleared from storage", () => {
      const trackA = makeTrack("a");
      toggleLikedSong(trackA);
      expect(getLikedSongsSnapshot()).toEqual([trackA]);

      env.localStorage.removeItem(LIKED_SONGS_STORAGE_KEY);
      expect(getLikedSongsSnapshot()).toEqual([]);
      expect(getLikedSongIdsSnapshot().size).toBe(0);
    });

    it("falls back to empty snapshots when window is unavailable or localStorage throws", () => {
      expect(getServerLikedSongsSnapshot()).toEqual([]);
      expect(getServerLikedSongIdsSnapshot().size).toBe(0);

      vi.stubGlobal("window", {
        localStorage: {
          getItem: () => {
            throw new Error("SecurityError");
          },
        },
      });
      expect(getLikedSongsSnapshot()).toEqual([]);
      expect(getLikedSongIdsSnapshot().size).toBe(0);

      vi.unstubAllGlobals();
      expect(getLikedSongsSnapshot()).toEqual([]);
      expect(readLikedSongs()).toEqual([]);
      expect(isTrackLiked("a")).toBe(false);
    });
  });

  describe("cross-component event synchronization", () => {
    it("keeps TrackList, PersistentMusicBar, TrackPlayer, and LikedSongsPage in sync on like/unlike", () => {
      const trackListListener = vi.fn();
      const musicBarListener = vi.fn();
      const trackPlayerListener = vi.fn();
      const likedPageListener = vi.fn();

      const unsubList = subscribeToLikedSongs(trackListListener);
      const unsubBar = subscribeToLikedSongs(musicBarListener);
      const unsubPlayer = subscribeToLikedSongs(trackPlayerListener);
      const unsubPage = subscribeToLikedSongs(likedPageListener);

      const trackA = makeTrack("track-a");
      const likeResult = toggleLikedSong(trackA);

      expect(likeResult).toEqual({ likedSongs: [trackA], isLiked: true });
      expect(env.dispatchedEvents).toEqual([LIKED_SONGS_UPDATED_EVENT]);
      expect(trackListListener).toHaveBeenCalledTimes(1);
      expect(musicBarListener).toHaveBeenCalledTimes(1);
      expect(trackPlayerListener).toHaveBeenCalledTimes(1);
      expect(likedPageListener).toHaveBeenCalledTimes(1);
      expect(isTrackLiked("track-a")).toBe(true);
      expect(getLikedSongsSnapshot()).toEqual([trackA]);

      const unlikeResult = toggleLikedSong(trackA);

      expect(unlikeResult).toEqual({ likedSongs: [], isLiked: false });
      expect(env.dispatchedEvents).toEqual([
        LIKED_SONGS_UPDATED_EVENT,
        LIKED_SONGS_UPDATED_EVENT,
      ]);
      expect(trackListListener).toHaveBeenCalledTimes(2);
      expect(musicBarListener).toHaveBeenCalledTimes(2);
      expect(trackPlayerListener).toHaveBeenCalledTimes(2);
      expect(likedPageListener).toHaveBeenCalledTimes(2);
      expect(isTrackLiked("track-a")).toBe(false);
      expect(getLikedSongsSnapshot()).toEqual([]);

      unsubList();
      unsubBar();
      unsubPlayer();
      unsubPage();

      toggleLikedSong(trackA);
      expect(trackListListener).toHaveBeenCalledTimes(2);
      expect(musicBarListener).toHaveBeenCalledTimes(2);
    });

    it("reacts to storage events for likedSongs and clear, ignores unrelated keys, and supports legacy event", () => {
      const onStoreChange = vi.fn();
      const unsubscribe = subscribeToLikedSongs(onStoreChange);

      window.dispatchEvent(createStorageEvent("timerState"));
      expect(onStoreChange).not.toHaveBeenCalled();

      const trackA = makeTrack("track-a");
      env.localStorage.setItem(LIKED_SONGS_STORAGE_KEY, JSON.stringify([trackA]));
      window.dispatchEvent(createStorageEvent(LIKED_SONGS_STORAGE_KEY));
      expect(onStoreChange).toHaveBeenCalledTimes(1);
      expect(getLikedSongsSnapshot()).toEqual([trackA]);

      env.localStorage.clear();
      window.dispatchEvent(createStorageEvent(null));
      expect(onStoreChange).toHaveBeenCalledTimes(2);
      expect(getLikedSongsSnapshot()).toEqual([]);

      window.dispatchEvent(new CustomEvent(LEGACY_LIKED_SONGS_CHANGED_EVENT));
      expect(onStoreChange).toHaveBeenCalledTimes(3);

      unsubscribe();
    });

    it("does not corrupt cache or dispatch update when localStorage.setItem throws", () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const listener = vi.fn();
      const unsubscribe = subscribeToLikedSongs(listener);

      env.localStorage.setItem = () => {
        throw new Error("QuotaExceededError");
      };

      const trackA = makeTrack("track-a");
      const result = toggleLikedSong(trackA);

      expect(result).toEqual({ likedSongs: [], isLiked: false });
      expect(listener).not.toHaveBeenCalled();
      expect(isTrackLiked("track-a")).toBe(false);
      expect(errorSpy).toHaveBeenCalled();

      unsubscribe();
    });
  });

  describe("resolveLikedSongsPlaybackUpdate", () => {
    const homeTrack = makeTrack("home-1");
    const likedA = makeTrack("liked-a");
    const likedB = makeTrack("liked-b");

    it("preserves active music when visiting /liked-songs while playing from Home/Explore", () => {
      expect(
        resolveLikedSongsPlaybackUpdate({
          playbackSource: "default",
          currentTrack: homeTrack,
          currentQueue: [homeTrack],
          previousLikedIds: null,
          likedSongs: [likedA, likedB],
        })
      ).toEqual({ type: "noop" });

      expect(
        resolveLikedSongsPlaybackUpdate({
          playbackSource: "default",
          currentTrack: homeTrack,
          currentQueue: [homeTrack],
          previousLikedIds: new Set(["liked-a"]),
          likedSongs: [],
        })
      ).toEqual({ type: "noop" });
    });

    it("preserves Home/Explore playback even if the user likes and unlikes the playing track", () => {
      expect(
        resolveLikedSongsPlaybackUpdate({
          playbackSource: "default",
          currentTrack: homeTrack,
          currentQueue: [homeTrack],
          previousLikedIds: new Set(["home-1", "liked-a"]),
          likedSongs: [likedA],
        })
      ).toEqual({ type: "noop" });
    });

    it("clears currentTrack when unliking the currently playing Liked Songs track with other songs remaining", () => {
      expect(
        resolveLikedSongsPlaybackUpdate({
          playbackSource: "liked-songs",
          currentTrack: likedA,
          currentQueue: [likedA, likedB],
          previousLikedIds: new Set(["liked-a", "liked-b"]),
          likedSongs: [likedB],
        })
      ).toEqual({
        type: "clear-current-track",
        nextQueue: [likedB],
      });
    });

    it("clears currentTrack when unliking the LAST liked song (likedSongs becomes empty)", () => {
      expect(
        resolveLikedSongsPlaybackUpdate({
          playbackSource: "liked-songs",
          currentTrack: likedA,
          currentQueue: [likedA],
          previousLikedIds: new Set(["liked-a"]),
          likedSongs: [],
        })
      ).toEqual({
        type: "clear-current-track",
        nextQueue: [],
      });
    });

    it("keeps playback and syncs queue when unliking or adding a different liked song", () => {
      expect(
        resolveLikedSongsPlaybackUpdate({
          playbackSource: "liked-songs",
          currentTrack: likedA,
          currentQueue: [likedA, likedB],
          previousLikedIds: new Set(["liked-a", "liked-b"]),
          likedSongs: [likedA],
        })
      ).toEqual({
        type: "sync-queue",
        nextQueue: [likedA],
      });

      const likedC = makeTrack("liked-c");
      expect(
        resolveLikedSongsPlaybackUpdate({
          playbackSource: "liked-songs",
          currentTrack: likedA,
          currentQueue: [likedA],
          previousLikedIds: new Set(["liked-a"]),
          likedSongs: [likedA, likedC],
        })
      ).toEqual({
        type: "sync-queue",
        nextQueue: [likedA, likedC],
      });
    });

    it("does not clear playback on mount if the track was already absent before visiting /liked-songs", () => {
      expect(
        resolveLikedSongsPlaybackUpdate({
          playbackSource: "liked-songs",
          currentTrack: likedA,
          currentQueue: [likedA, likedB],
          previousLikedIds: null,
          likedSongs: [likedB],
        })
      ).toEqual({ type: "noop" });
    });

    it("returns noop when currentTrack is null or queue already matches", () => {
      expect(
        resolveLikedSongsPlaybackUpdate({
          playbackSource: "liked-songs",
          currentTrack: null,
          currentQueue: [likedA],
          previousLikedIds: new Set(["liked-a"]),
          likedSongs: [],
        })
      ).toEqual({ type: "noop" });

      expect(
        resolveLikedSongsPlaybackUpdate({
          playbackSource: "liked-songs",
          currentTrack: likedA,
          currentQueue: [likedA, likedB],
          previousLikedIds: new Set(["liked-a", "liked-b"]),
          likedSongs: [likedA, likedB],
        })
      ).toEqual({ type: "noop" });
    });
  });

  describe("getNextLikedTrack", () => {
    const likedA = makeTrack("liked-a");
    const likedB = makeTrack("liked-b");
    const hiddenTrack = makeTrack("hidden", { focusScore: 5 });

    it("advances and wraps across visible liked tracks", () => {
      expect(getNextLikedTrack([likedA, hiddenTrack, likedB], likedA)).toEqual(likedB);
      expect(getNextLikedTrack([likedA, hiddenTrack, likedB], likedB)).toEqual(likedA);
    });

    it("returns null when currentTrack is absent or list is empty", () => {
      expect(getNextLikedTrack([], likedA)).toBeNull();
      expect(getNextLikedTrack([likedA], null)).toBeNull();
      expect(getNextLikedTrack([likedB], likedA)).toBeNull();
    });
  });
});
