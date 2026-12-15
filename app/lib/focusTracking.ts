import { USER_PREFERENCES_UPDATED_EVENT, type TimerSessionType } from "./timer";
import { addFocusActivityMinutes } from "../utils/focusActivity";

export const SECONDS_PER_FOCUS_MINUTE = 60;

export interface TimerFocusState {
  isRunning: boolean;
  sessionType: TimerSessionType;
}

/**
 * Music playback only logs focus minutes when no Pomodoro timer session is running.
 * - During a running work session, TimerContext records the completed work session once
 *   via recordFocusMinutes so focus time is not double-counted.
 * - During a running break session, neither the timer nor music logs focus time.
 * - When the timer is idle/stopped, ambient music listening logs focus time normally.
 */
export function shouldRecordMusicFocus(
  timerState?: TimerFocusState | null
): boolean {
  return !timerState?.isRunning;
}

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
  shouldTrackFocus?: () => boolean;
  intervalMs?: number;
}

export interface MusicFocusTracker {
  start: () => void;
  stop: () => void;
  getSeconds: () => number;
  getFocusSeconds: () => number;
  isRunning: () => boolean;
}

export function createMusicFocusTracker({
  onSecondsChange,
  onFocusMinute,
  shouldTrackFocus = () => true,
  intervalMs = 1000,
}: MusicFocusTrackerOptions): MusicFocusTracker {
  let totalSeconds = 0;
  let focusSeconds = 0;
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

      if (shouldTrackFocus()) {
        focusSeconds += 1;

        if (focusSeconds % SECONDS_PER_FOCUS_MINUTE === 0) {
          onFocusMinute(1);
        }
      }
    }, intervalMs);
  };

  return {
    start,
    stop,
    getSeconds: () => totalSeconds,
    getFocusSeconds: () => focusSeconds,
    isRunning: () => intervalId !== null,
  };
}
