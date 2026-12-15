import { USER_PREFERENCES_UPDATED_EVENT } from "./timer";

export const USER_PREFERENCES_STORAGE_KEY = "userPreferences";

export interface UserPreferences {
  name: string;
  workType: string;
  focusLength: number;
  breakLength: number;
  totalFocusTime: number;
  completed: boolean;
}

export const ONBOARDING_STEPS = [1, 2, 3, 4] as const;
export const TOTAL_ONBOARDING_STEPS = ONBOARDING_STEPS.length;

export function isFinalOnboardingStep(step: number): boolean {
  return step >= TOTAL_ONBOARDING_STEPS;
}

export function getOnboardingActionLabel(step: number): string {
  return isFinalOnboardingStep(step) ? "Get Started 🚀" : "Next →";
}

export function canAdvanceOnboardingStep(
  step: number,
  name: string,
  workType: string
): boolean {
  if (step === 1) {
    return name.trim().length > 0;
  }

  if (step === 2) {
    return workType.trim().length > 0;
  }

  if (step === 3) {
    return true;
  }

  if (step === TOTAL_ONBOARDING_STEPS) {
    return name.trim().length > 0 && workType.trim().length > 0;
  }

  return false;
}

export interface OnboardingPreferencesInput {
  name: string;
  workType: string;
  focusLength: number;
  breakLength: number;
}

export function buildOnboardingPreferences({
  name,
  workType,
  focusLength,
  breakLength,
}: OnboardingPreferencesInput): UserPreferences | null {
  const trimmedName = name.trim();
  const trimmedWorkType = workType.trim();

  if (!trimmedName || !trimmedWorkType) {
    return null;
  }

  return {
    name: trimmedName,
    workType: trimmedWorkType,
    focusLength,
    breakLength,
    totalFocusTime: 0,
    completed: true,
  };
}

export function isUserPreferences(value: unknown): value is UserPreferences {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  const preferences = value as Partial<UserPreferences>;
  return (
    preferences.completed === true &&
    typeof preferences.name === "string" &&
    preferences.name.trim().length > 0 &&
    typeof preferences.workType === "string" &&
    preferences.workType.trim().length > 0
  );
}

export function parseStoredUserPreferences(
  raw: string | null
): UserPreferences | null {
  if (!raw) {
    return null;
  }

  try {
    const parsed = JSON.parse(raw);
    if (isUserPreferences(parsed)) {
      return {
        ...parsed,
        name: parsed.name.trim(),
        workType: parsed.workType.trim(),
        focusLength:
          typeof parsed.focusLength === "number" &&
          Number.isFinite(parsed.focusLength)
            ? parsed.focusLength
            : 25,
        breakLength:
          typeof parsed.breakLength === "number" &&
          Number.isFinite(parsed.breakLength)
            ? parsed.breakLength
            : 5,
        totalFocusTime:
          typeof parsed.totalFocusTime === "number" &&
          Number.isFinite(parsed.totalFocusTime)
            ? parsed.totalFocusTime
            : 0,
      };
    }
  } catch {
    // Fall through so callers can clear unreadable stored values.
  }

  return null;
}

let cachedPreferencesJson: string | null = null;
let cachedPreferences: UserPreferences | null = null;

export function readStoredPreferences(): UserPreferences | null {
  if (typeof window === "undefined") {
    return null;
  }

  let saved: string | null;
  try {
    saved = window.localStorage.getItem(USER_PREFERENCES_STORAGE_KEY);
  } catch {
    cachedPreferencesJson = null;
    cachedPreferences = null;
    return null;
  }

  if (!saved) {
    cachedPreferencesJson = null;
    cachedPreferences = null;
    return null;
  }

  if (saved === cachedPreferencesJson) {
    return cachedPreferences;
  }

  cachedPreferencesJson = saved;
  cachedPreferences = parseStoredUserPreferences(saved);
  return cachedPreferences;
}

export function getServerStoredPreferencesSnapshot(): null {
  return null;
}

export function notifyPreferencesUpdated(): void {
  if (typeof window === "undefined") {
    return;
  }

  window.dispatchEvent(new Event(USER_PREFERENCES_UPDATED_EVENT));
}

export function subscribeToStoredPreferences(
  onStoreChange: () => void
): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  const handleStorage = (event: Event) => {
    const key = "key" in event ? (event as StorageEvent).key : null;
    if (key == null || key === USER_PREFERENCES_STORAGE_KEY) {
      onStoreChange();
    }
  };

  window.addEventListener("storage", handleStorage);
  window.addEventListener(USER_PREFERENCES_UPDATED_EVENT, onStoreChange);

  return () => {
    window.removeEventListener("storage", handleStorage);
    window.removeEventListener(USER_PREFERENCES_UPDATED_EVENT, onStoreChange);
  };
}

export function clearInvalidStoredPreferences(): boolean {
  if (typeof window === "undefined") {
    return false;
  }

  try {
    const saved = window.localStorage.getItem(USER_PREFERENCES_STORAGE_KEY);
    if (!saved || parseStoredUserPreferences(saved) !== null) {
      return false;
    }

    window.localStorage.removeItem(USER_PREFERENCES_STORAGE_KEY);
    cachedPreferencesJson = null;
    cachedPreferences = null;
    notifyPreferencesUpdated();
    return true;
  } catch {
    return false;
  }
}
