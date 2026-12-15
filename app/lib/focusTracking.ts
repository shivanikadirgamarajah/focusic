import { USER_PREFERENCES_UPDATED_EVENT } from "./timer";
import { addFocusActivityMinutes } from "../utils/focusActivity";

export const SECONDS_PER_FOCUS_MINUTE = 60;

export function recordFocusMinutes(minutes: number, date = new Date()): void {
  if (typeof window === "undefined" || !Number.isFinite(minutes) || minutes <= 0) {
    return;
  }

  let preferencesUpdated = false;

  try {
    const saved = window.localStorage.getItem("userPreferences");
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const currentTotal =
          typeof parsed.totalFocusTime === "number" &&
          Number.isFinite(parsed.totalFocusTime)
            ? parsed.totalFocusTime
            : 0;
        const updatedPreferences = {
          ...parsed,
          totalFocusTime: currentTotal + minutes,
        };
        window.localStorage.setItem(
          "userPreferences",
          JSON.stringify(updatedPreferences)
        );
        preferencesUpdated = true;
      }
    }
  } catch (error) {
    console.error("Error updating total focus time:", error);
  }

  try {
    addFocusActivityMinutes(minutes, date);
  } catch (error) {
    console.error("Error updating focus activity:", error);
  }

  if (preferencesUpdated) {
    try {
      window.dispatchEvent(new Event(USER_PREFERENCES_UPDATED_EVENT));
    } catch (error) {
      console.error("Error dispatching user preferences update:", error);
    }
  }
}

export interface MusicFocusTrackerOptions {
  onSecondsChange: (seconds: number) => void;
  onFocusMinute: (minutes: number) => void;
  intervalMs?: number;
}

export interface MusicFocusTracker {
  start: () => void;
  stop: () => void;
  getSeconds: () => number;
  isRunning: () => boolean;
}

export function createMusicFocusTracker({
  onSecondsChange,
  onFocusMinute,
  intervalMs = 1000,
}: MusicFocusTrackerOptions): MusicFocusTracker {
  let totalSeconds = 0;
  let intervalId: ReturnType<typeof setInterval> | null = null;

  const stop = () => {
    if (intervalId !== null) {
      clearInterval(intervalId);
      intervalId = null;
    }
  };

  const start = () => {
    if (intervalId !== null) {
      return;
    }

    intervalId = setInterval(() => {
      totalSeconds += 1;
      onSecondsChange(totalSeconds);

      if (totalSeconds % SECONDS_PER_FOCUS_MINUTE === 0) {
        onFocusMinute(1);
      }
    }, intervalMs);
  };

  return {
    start,
    stop,
    getSeconds: () => totalSeconds,
    isRunning: () => intervalId !== null,
  };
}
