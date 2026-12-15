import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearInvalidStoredPreferences,
  getServerStoredPreferencesSnapshot,
  notifyPreferencesUpdated,
  readStoredPreferences,
  subscribeToStoredPreferences,
  USER_PREFERENCES_STORAGE_KEY,
  type UserPreferences,
} from "./onboarding";
import { USER_PREFERENCES_UPDATED_EVENT } from "./timer";

function createFakeWindow() {
  const store = new Map<string, string>();
  const eventTarget = new EventTarget();

  const localStorage = {
    getItem: vi.fn((key: string) => (store.has(key) ? store.get(key)! : null)),
    setItem: vi.fn((key: string, value: string) => {
      store.set(key, String(value));
    }),
    removeItem: vi.fn((key: string) => {
      store.delete(key);
    }),
    clear: vi.fn(() => {
      store.clear();
    }),
  };

  const fakeWindow = {
    localStorage,
    addEventListener: eventTarget.addEventListener.bind(eventTarget),
    removeEventListener: eventTarget.removeEventListener.bind(eventTarget),
    dispatchEvent: eventTarget.dispatchEvent.bind(eventTarget),
  };

  return { fakeWindow, localStorage, store };
}

describe("stored user preferences snapshot helpers", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns null on the server snapshot", () => {
    expect(getServerStoredPreferencesSnapshot()).toBeNull();
    expect(readStoredPreferences()).toBeNull();
  });

  it("reads and caches valid preferences without mutating localStorage", () => {
    const { fakeWindow, localStorage } = createFakeWindow();
    vi.stubGlobal("window", fakeWindow);

    const prefs: UserPreferences = {
      name: "Alex",
      workType: "Coding",
      focusLength: 45,
      breakLength: 10,
      totalFocusTime: 120,
      completed: true,
    };

    localStorage.setItem(USER_PREFERENCES_STORAGE_KEY, JSON.stringify(prefs));

    const first = readStoredPreferences();
    const second = readStoredPreferences();

    expect(first).toEqual(prefs);
    expect(second).toBe(first);
    expect(localStorage.removeItem).not.toHaveBeenCalled();
  });

  it("does not mutate localStorage during readStoredPreferences when data is malformed or incomplete", () => {
    const { fakeWindow, localStorage, store } = createFakeWindow();
    vi.stubGlobal("window", fakeWindow);

    store.set(USER_PREFERENCES_STORAGE_KEY, "{broken-json");
    expect(readStoredPreferences()).toBeNull();
    expect(readStoredPreferences()).toBeNull();
    expect(localStorage.removeItem).not.toHaveBeenCalled();
    expect(store.get(USER_PREFERENCES_STORAGE_KEY)).toBe("{broken-json");

    store.set(
      USER_PREFERENCES_STORAGE_KEY,
      JSON.stringify({ name: "Alex", completed: false })
    );
    expect(readStoredPreferences()).toBeNull();
    expect(localStorage.removeItem).not.toHaveBeenCalled();
    expect(store.has(USER_PREFERENCES_STORAGE_KEY)).toBe(true);
  });

  it("handles localStorage.getItem throwing gracefully", () => {
    const { fakeWindow, localStorage } = createFakeWindow();
    localStorage.getItem.mockImplementation(() => {
      throw new Error("Storage unavailable");
    });
    vi.stubGlobal("window", fakeWindow);

    expect(readStoredPreferences()).toBeNull();
    expect(localStorage.removeItem).not.toHaveBeenCalled();
  });

  it("clears invalid stored preferences and notifies listeners only when called explicitly", () => {
    const { fakeWindow, localStorage, store } = createFakeWindow();
    vi.stubGlobal("window", fakeWindow);

    const onChange = vi.fn();
    const unsubscribe = subscribeToStoredPreferences(onChange);

    store.set(USER_PREFERENCES_STORAGE_KEY, "{broken-json");
    expect(clearInvalidStoredPreferences()).toBe(true);
    expect(localStorage.removeItem).toHaveBeenCalledWith(
      USER_PREFERENCES_STORAGE_KEY
    );
    expect(store.has(USER_PREFERENCES_STORAGE_KEY)).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);

    // Calling again when empty is a no-op
    expect(clearInvalidStoredPreferences()).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);

    // Valid preferences are preserved
    store.set(
      USER_PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        name: "Alex",
        workType: "Coding",
        focusLength: 25,
        breakLength: 5,
        totalFocusTime: 0,
        completed: true,
      })
    );
    expect(clearInvalidStoredPreferences()).toBe(false);
    expect(store.has(USER_PREFERENCES_STORAGE_KEY)).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(1);

    unsubscribe();
  });

  it("notifies subscribers on userPreferences storage and custom update events", () => {
    const { fakeWindow } = createFakeWindow();
    vi.stubGlobal("window", fakeWindow);

    const onChange = vi.fn();
    const unsubscribe = subscribeToStoredPreferences(onChange);

    notifyPreferencesUpdated();
    expect(onChange).toHaveBeenCalledTimes(1);

    fakeWindow.dispatchEvent(new Event("storage"));
    expect(onChange).toHaveBeenCalledTimes(2);

    const matchingStorageEvent = Object.assign(new Event("storage"), {
      key: USER_PREFERENCES_STORAGE_KEY,
    });
    fakeWindow.dispatchEvent(matchingStorageEvent);
    expect(onChange).toHaveBeenCalledTimes(3);

    const unrelatedStorageEvent = Object.assign(new Event("storage"), {
      key: "otherKey",
    });
    fakeWindow.dispatchEvent(unrelatedStorageEvent);
    expect(onChange).toHaveBeenCalledTimes(3);

    unsubscribe();
    fakeWindow.dispatchEvent(new Event(USER_PREFERENCES_UPDATED_EVENT));
    expect(onChange).toHaveBeenCalledTimes(3);
  });
});
