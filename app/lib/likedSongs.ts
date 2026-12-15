import { filterVisibleFocusTracks, Track } from "../types";

export const LIKED_SONGS_STORAGE_KEY = "likedSongs";
export const LIKED_SONGS_UPDATED_EVENT = "focusic:likedSongsUpdated";
export const LEGACY_LIKED_SONGS_CHANGED_EVENT = "likedSongsChanged";

export type PlaybackSource = "default" | "liked-songs";

const EMPTY_LIKED_SONGS: Track[] = [];
const EMPTY_LIKED_IDS: ReadonlySet<string> = new Set<string>();

let cachedRaw: string | null | undefined = undefined;
let cachedSongs: Track[] = EMPTY_LIKED_SONGS;
let cachedLikedIds: ReadonlySet<string> = EMPTY_LIKED_IDS;

function isStoredTrack(value: unknown): value is Track {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  const candidate = value as Partial<Track>;
  return typeof candidate.videoId === "string" && candidate.videoId.trim().length > 0;
}

export function parseLikedSongs(raw: string | null): Track[] {
  if (!raw) {
    return EMPTY_LIKED_SONGS;
  }

  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return EMPTY_LIKED_SONGS;
    }

    const seenIds = new Set<string>();
    const songs: Track[] = [];
    for (const item of parsed) {
      if (isStoredTrack(item) && !seenIds.has(item.videoId)) {
        seenIds.add(item.videoId);
        songs.push(item);
      }
    }

    return songs.length > 0 ? songs : EMPTY_LIKED_SONGS;
  } catch {
    return EMPTY_LIKED_SONGS;
  }
}

function syncCache(): void {
  if (typeof window === "undefined") {
    return;
  }

  let raw: string | null;
  try {
    raw = window.localStorage.getItem(LIKED_SONGS_STORAGE_KEY);
  } catch {
    cachedRaw = undefined;
    cachedSongs = EMPTY_LIKED_SONGS;
    cachedLikedIds = EMPTY_LIKED_IDS;
    return;
  }

  if (raw === cachedRaw) {
    return;
  }

  const songs = parseLikedSongs(raw);
  cachedRaw = raw;
  cachedSongs = songs;
  cachedLikedIds =
    songs.length > 0
      ? new Set(songs.map((song) => song.videoId))
      : EMPTY_LIKED_IDS;
}

export function getLikedSongsSnapshot(): Track[] {
  if (typeof window === "undefined") {
    return EMPTY_LIKED_SONGS;
  }

  syncCache();
  return cachedSongs;
}

export function getServerLikedSongsSnapshot(): Track[] {
  return EMPTY_LIKED_SONGS;
}

export function getLikedSongIdsSnapshot(): ReadonlySet<string> {
  if (typeof window === "undefined") {
    return EMPTY_LIKED_IDS;
  }

  syncCache();
  return cachedLikedIds;
}

export function getServerLikedSongIdsSnapshot(): ReadonlySet<string> {
  return EMPTY_LIKED_IDS;
}

export function readLikedSongs(): Track[] {
  return [...getLikedSongsSnapshot()];
}

export function isTrackLiked(videoId?: string | null): boolean {
  if (!videoId) {
    return false;
  }

  return getLikedSongIdsSnapshot().has(videoId);
}

export function notifyLikedSongsUpdated(): void {
  if (typeof window === "undefined") {
    return;
  }

  window.dispatchEvent(new Event(LIKED_SONGS_UPDATED_EVENT));
}

export function toggleLikedSong(track: Track): { likedSongs: Track[]; isLiked: boolean } {
  const currentSongs = getLikedSongsSnapshot();
  const alreadyLiked = currentSongs.some((song) => song.videoId === track.videoId);
  const nextSongs = alreadyLiked
    ? currentSongs.filter((song) => song.videoId !== track.videoId)
    : [...currentSongs, track];

  if (typeof window !== "undefined") {
    try {
      const serialized = JSON.stringify(nextSongs);
      window.localStorage.setItem(LIKED_SONGS_STORAGE_KEY, serialized);
      cachedRaw = serialized;
      cachedSongs = nextSongs.length > 0 ? nextSongs : EMPTY_LIKED_SONGS;
      cachedLikedIds =
        nextSongs.length > 0
          ? new Set(nextSongs.map((song) => song.videoId))
          : EMPTY_LIKED_IDS;
      notifyLikedSongsUpdated();
    } catch (error) {
      console.error("Error toggling like:", error);
      return {
        likedSongs: [...currentSongs],
        isLiked: alreadyLiked,
      };
    }
  }

  return {
    likedSongs: nextSongs,
    isLiked: !alreadyLiked,
  };
}

export function subscribeToLikedSongs(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  const handleStorage = (event: Event) => {
    const storageKey = (event as StorageEvent).key;
    if (
      storageKey !== undefined &&
      storageKey !== null &&
      storageKey !== LIKED_SONGS_STORAGE_KEY
    ) {
      return;
    }

    onStoreChange();
  };

  window.addEventListener("storage", handleStorage);
  window.addEventListener(LIKED_SONGS_UPDATED_EVENT, onStoreChange);
  window.addEventListener(LEGACY_LIKED_SONGS_CHANGED_EVENT, onStoreChange);

  return () => {
    window.removeEventListener("storage", handleStorage);
    window.removeEventListener(LIKED_SONGS_UPDATED_EVENT, onStoreChange);
    window.removeEventListener(LEGACY_LIKED_SONGS_CHANGED_EVENT, onStoreChange);
  };
}

export type LikedSongsPlaybackAction =
  | { type: "noop" }
  | { type: "clear-current-track"; nextQueue: Track[] }
  | { type: "sync-queue"; nextQueue: Track[] };

export function resolveLikedSongsPlaybackUpdate(params: {
  playbackSource: PlaybackSource;
  currentTrack: Track | null;
  currentQueue: readonly Track[];
  previousLikedIds: ReadonlySet<string> | null;
  likedSongs: readonly Track[];
}): LikedSongsPlaybackAction {
  const {
    playbackSource,
    currentTrack,
    currentQueue,
    previousLikedIds,
    likedSongs,
  } = params;

  if (playbackSource !== "liked-songs" || !currentTrack) {
    return { type: "noop" };
  }

  const visibleLikedSongs = filterVisibleFocusTracks([...likedSongs]);
  const currentTrackIsStillLiked = likedSongs.some(
    (track) => track.videoId === currentTrack.videoId
  );

  if (!currentTrackIsStillLiked) {
    const wasRemovedAfterMount =
      previousLikedIds !== null && previousLikedIds.has(currentTrack.videoId);

    if (wasRemovedAfterMount) {
      return {
        type: "clear-current-track",
        nextQueue: visibleLikedSongs,
      };
    }

    return { type: "noop" };
  }

  const queueMatches =
    currentQueue.length === visibleLikedSongs.length &&
    currentQueue.every(
      (track, index) => track.videoId === visibleLikedSongs[index]?.videoId
    );

  if (!queueMatches) {
    return {
      type: "sync-queue",
      nextQueue: visibleLikedSongs,
    };
  }

  return { type: "noop" };
}

export function getNextLikedTrack(
  likedSongs: readonly Track[],
  currentTrack: Track | null
): Track | null {
  const visibleLikedSongs = filterVisibleFocusTracks([...likedSongs]);
  if (!currentTrack || visibleLikedSongs.length === 0) {
    return null;
  }

  const currentIndex = visibleLikedSongs.findIndex(
    (track) => track.videoId === currentTrack.videoId
  );

  if (currentIndex === -1) {
    return null;
  }

  const nextIndex = (currentIndex + 1) % visibleLikedSongs.length;
  return visibleLikedSongs[nextIndex] ?? null;
}
