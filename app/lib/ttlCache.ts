export interface TtlCache<T> {
  get: (key: string) => T | undefined;
  set: (key: string, value: T) => void;
  delete: (key: string) => void;
  clear: () => void;
  readonly size: number;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export function createTtlCache<T>(options: {
  ttlMs: number;
  maxEntries: number;
}): TtlCache<T> {
  const { ttlMs, maxEntries } = options;
  const store = new Map<string, CacheEntry<T>>();

  function get(key: string): T | undefined {
    const entry = store.get(key);
    if (!entry) {
      return undefined;
    }

    if (Date.now() >= entry.expiresAt) {
      store.delete(key);
      return undefined;
    }

    // Refresh insertion order for LRU eviction.
    store.delete(key);
    store.set(key, entry);
    return entry.value;
  }

  function set(key: string, value: T): void {
    if (ttlMs <= 0 || maxEntries <= 0) {
      return;
    }

    const now = Date.now();
    if (store.has(key)) {
      store.delete(key);
    }

    // Evict expired entries first, then oldest entries if still at capacity.
    if (store.size >= maxEntries) {
      for (const [entryKey, entry] of store) {
        if (now >= entry.expiresAt) {
          store.delete(entryKey);
        }
      }

      while (store.size >= maxEntries) {
        const oldestKey = store.keys().next().value;
        if (oldestKey === undefined) break;
        store.delete(oldestKey);
      }
    }

    store.set(key, { value, expiresAt: now + ttlMs });
  }

  return {
    get,
    set,
    delete: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    get size() {
      return store.size;
    },
  };
}
