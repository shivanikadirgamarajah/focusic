const YOUTUBE_VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtu.be",
]);

export function extractYoutubeVideoId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    return null;
  }

  const candidateUrl = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : /^(?:(?:www|m|music)\.)?(?:youtube\.com|youtu\.be)\//i.test(trimmed)
      ? `https://${trimmed}`
      : null;

  if (!candidateUrl) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidateUrl);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) {
    return null;
  }

  let rawId: string | null = null;
  if (host === "youtu.be" || host === "www.youtu.be") {
    rawId = parsed.pathname.split("/").filter(Boolean)[0] ?? null;
  } else if (parsed.pathname === "/watch") {
    rawId = parsed.searchParams.get("v");
  } else {
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (
      segments.length >= 2 &&
      (segments[0] === "embed" || segments[0] === "shorts" || segments[0] === "live")
    ) {
      rawId = segments[1] ?? null;
    }
  }

  return rawId && YOUTUBE_VIDEO_ID_REGEX.test(rawId) ? rawId : null;
}

const NAMED_HTML_ENTITIES = new Map<string, string>([
  ["amp", "&"],
  ["apos", "'"],
  ["gt", ">"],
  ["lt", "<"],
  ["quot", "\""],
]);

const MAX_UNICODE_CODE_POINT = 0x10ffff;
const SURROGATE_START = 0xd800;
const SURROGATE_END = 0xdfff;

const ISO_8601_DURATION_REGEX =
  /^P(?=\d|T\d)(?:(\d+)W)?(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;

export function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code[0] === "#") {
      const isHex = code[1]?.toLowerCase() === "x";
      const parsed = Number.parseInt(code.slice(isHex ? 2 : 1), isHex ? 16 : 10);

      if (
        !Number.isInteger(parsed) ||
        parsed <= 0 ||
        parsed > MAX_UNICODE_CODE_POINT ||
        (parsed >= SURROGATE_START && parsed <= SURROGATE_END)
      ) {
        return entity;
      }

      return String.fromCodePoint(parsed);
    }

    return NAMED_HTML_ENTITIES.get(code.toLowerCase()) ?? entity;
  });
}

export function formatYoutubeDuration(
  isoDuration?: string,
  liveBroadcastContent?: string
): string {
  const normalizedBroadcast = liveBroadcastContent?.toLowerCase();
  if (normalizedBroadcast === "live") {
    return "LIVE";
  }

  const trimmed = isoDuration?.trim();
  if (!trimmed) {
    return normalizedBroadcast === "upcoming" ? "Upcoming" : "0:00";
  }

  if (trimmed === "P0D") {
    return normalizedBroadcast === "upcoming" ? "Upcoming" : "LIVE";
  }

  const match = ISO_8601_DURATION_REGEX.exec(trimmed);
  if (!match) {
    return normalizedBroadcast === "upcoming" ? "Upcoming" : "0:00";
  }

  const weeks = Number.parseInt(match[1] || "0", 10);
  const days = Number.parseInt(match[2] || "0", 10);
  const hours = Number.parseInt(match[3] || "0", 10);
  const minutes = Number.parseInt(match[4] || "0", 10);
  const seconds = Number.parseInt(match[5] || "0", 10);

  const totalSeconds =
    weeks * 7 * 86400 +
    days * 86400 +
    hours * 3600 +
    minutes * 60 +
    seconds;

  if (!Number.isSafeInteger(totalSeconds) || totalSeconds < 0) {
    return "0:00";
  }

  if (totalSeconds === 0 && normalizedBroadcast === "upcoming") {
    return "Upcoming";
  }

  const displayHours = Math.floor(totalSeconds / 3600);
  const displayMinutes = Math.floor((totalSeconds % 3600) / 60);
  const displaySeconds = totalSeconds % 60;

  if (displayHours > 0) {
    return `${displayHours}:${displayMinutes.toString().padStart(2, "0")}:${displaySeconds.toString().padStart(2, "0")}`;
  }

  return `${displayMinutes}:${displaySeconds.toString().padStart(2, "0")}`;
}
