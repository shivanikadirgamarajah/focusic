export const focusActivityUpdatedEvent = "focusActivityUpdated";

export type ActivityData = Record<string, number>;

const EMPTY_ACTIVITY_DATA: ActivityData = {};
let cachedActivityRaw: string | null | undefined = undefined;
let cachedActivityData: ActivityData = EMPTY_ACTIVITY_DATA;

export function formatLocalDateKey(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
}

export function parseLocalDateKey(dateKey: string): Date {
  const [year, month, day] = dateKey.split("-").map(Number);
  return new Date(year, month - 1, day);
}

export function getRecentDateKeys(days: number, todayKey: string | null): string[] {
  if (!todayKey || days <= 0) {
    return [];
  }

  const dates: string[] = [];
  const today = parseLocalDateKey(todayKey);

  for (let index = days - 1; index >= 0; index--) {
    const date = new Date(today);
    date.setDate(today.getDate() - index);
    dates.push(formatLocalDateKey(date));
  }

  return dates;
}

export function getLocalDateKeySnapshot(): string | null {
  if (typeof window === "undefined") {
    return null;
  }

  return formatLocalDateKey(new Date());
}

export function getServerLocalDateKeySnapshot(): null {
  return null;
}

export function subscribeToLocalDateKey(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  window.addEventListener("focus", onStoreChange);
  const intervalId = window.setInterval(onStoreChange, 60000);

  return () => {
    window.removeEventListener("focus", onStoreChange);
    window.clearInterval(intervalId);
  };
}

export function readFocusActivity(): ActivityData {
  if (typeof window === "undefined") return {};

  try {
    const saved = window.localStorage.getItem("focusActivity");
    if (!saved) return {};

    const parsed = JSON.parse(saved);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }

    const sanitized: ActivityData = {};
    for (const [dateKey, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
        sanitized[dateKey] = value;
      }
    }

    return sanitized;
  } catch {
    return {};
  }
}

export function getFocusActivitySnapshot(): ActivityData {
  if (typeof window === "undefined") {
    return EMPTY_ACTIVITY_DATA;
  }

  let raw: string | null;
  try {
    raw = window.localStorage.getItem("focusActivity");
  } catch {
    cachedActivityRaw = undefined;
    cachedActivityData = EMPTY_ACTIVITY_DATA;
    return EMPTY_ACTIVITY_DATA;
  }

  if (raw === cachedActivityRaw) {
    return cachedActivityData;
  }

  cachedActivityRaw = raw;
  cachedActivityData = raw ? readFocusActivity() : EMPTY_ACTIVITY_DATA;
  return cachedActivityData;
}

export function getServerFocusActivitySnapshot(): ActivityData {
  return EMPTY_ACTIVITY_DATA;
}

export function subscribeToFocusActivity(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  window.addEventListener("storage", onStoreChange);
  window.addEventListener(focusActivityUpdatedEvent, onStoreChange);
  window.addEventListener("focus", onStoreChange);

  return () => {
    window.removeEventListener("storage", onStoreChange);
    window.removeEventListener(focusActivityUpdatedEvent, onStoreChange);
    window.removeEventListener("focus", onStoreChange);
  };
}

export function addFocusActivityMinutes(minutes: number, date = new Date()) {
  if (typeof window === "undefined" || !Number.isFinite(minutes) || minutes <= 0) {
    return;
  }

  const today = formatLocalDateKey(date);
  const activityData = readFocusActivity();
  const currentMinutes =
    typeof activityData[today] === "number" && Number.isFinite(activityData[today])
      ? activityData[today]
      : 0;

  activityData[today] = currentMinutes + minutes;
  window.localStorage.setItem("focusActivity", JSON.stringify(activityData));
  window.dispatchEvent(new Event(focusActivityUpdatedEvent));
}
