const YOUTUBE_VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtu.be",
]);
const REEL_PLATFORM_HOSTS = new Set([
  "instagram.com",
  "www.instagram.com",
  "m.instagram.com",
  "facebook.com",
  "www.facebook.com",
  "m.facebook.com",
  "web.facebook.com",
]);

export const MIN_TRACK_DURATION_SECONDS = 30;
// YouTube Shorts can be up to 3 minutes; include +1s buffer for ISO 8601 duration ceiling rounding.
export const MAX_YOUTUBE_SHORT_DURATION_SECONDS = 181;

export type YoutubeVideoBlockReason = "short_duration" | "reel_or_short";

export type YoutubeThumbnailDimensions = {
  url?: string;
  width?: number;
  height?: number;
};

export type YoutubeThumbnailsMap = Record<
  string,
  YoutubeThumbnailDimensions | undefined
>;

export interface YoutubeVideoFilterInput {
  title?: string | null;
  description?: string | null;
  tags?: readonly string[] | null;
  isoDuration?: string | null;
  displayDuration?: string | null;
  liveBroadcastContent?: string | null;
  thumbnails?: YoutubeThumbnailsMap | null;
}

function parseCandidateUrl(input: string): URL | null {
  const trimmed = input.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    return null;
  }

  const candidateUrl = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : /^(?:(?:www|m|music|web)\.)?(?:youtube\.com|youtu\.be|instagram\.com|facebook\.com)\//i.test(
          trimmed
        )
      ? `https://${trimmed}`
      : null;

  if (!candidateUrl) {
    return null;
  }

  try {
    return new URL(candidateUrl);
  } catch {
    return null;
  }
}

export function isYoutubeShortsUrl(input: string): boolean {
  const parsed = parseCandidateUrl(input);
  if (!parsed) {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host) || host === "youtu.be" || host === "www.youtu.be") {
    return false;
  }

  const segments = parsed.pathname.split("/").filter(Boolean);
  return segments.length >= 1 && segments[0].toLowerCase() === "shorts";
}

export function isReelOrShortUrl(input: string): boolean {
  if (isYoutubeShortsUrl(input)) {
    return true;
  }

  const parsed = parseCandidateUrl(input);
  if (!parsed) {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  if (!REEL_PLATFORM_HOSTS.has(host)) {
    return false;
  }

  const segments = parsed.pathname.split("/").filter(Boolean);
  const firstSegment = segments[0]?.toLowerCase();
  return firstSegment === "reel" || firstSegment === "reels";
}

export function extractYoutubeVideoId(input: string): string | null {
  const parsed = parseCandidateUrl(input);
  if (!parsed) {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) {
    return null;
  }

  let rawId: string | null = null;
  if (host === "youtu.be" || host === "www.youtu.be") {
    rawId = parsed.pathname.split("/").filter(Boolean)[0] ?? null;
  } else if (parsed.pathname.toLowerCase() === "/watch") {
    rawId = parsed.searchParams.get("v");
  } else {
    const segments = parsed.pathname.split("/").filter(Boolean);
    const firstSegment = segments[0]?.toLowerCase();
    if (
      segments.length >= 2 &&
      (firstSegment === "embed" || firstSegment === "live")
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
const DISPLAY_DURATION_REGEX = /^(\d+):(\d{2})(?::(\d{2}))?$/;

const URL_STRIP_REGEX = /https?:\/\/\S+/gi;
const REEL_OR_SHORT_HASHTAG_REGEX =
  /#(?:yt|youtube|insta|instagram|fb|facebook|viral|trending|music|lofi|ambient|study|focus)?(?:shorts?|reels?)(?:video|videos|feed|viral|music|youtube|instagram)?\b/i;
const EXPLICIT_PLATFORM_REEL_OR_SHORT_REGEX =
  /(?:^|[\s|([{–—-])(?:youtube\s+shorts?|yt\s+shorts?|instagram\s+reels?|ig\s+reels?|fb\s+reels?|facebook\s+reels?)\b/i;
const BRACKETED_OR_SUFFIX_REEL_OR_SHORT_REGEX =
  /(?:[([|]\s*(?:shorts?|reels?)\s*[)\]|]|(?:\|\s*|\s+[-–—]\s+)(?:shorts?|reels?)\s*$)/i;

const REEL_OR_SHORT_TAGS = new Set([
  "short",
  "shorts",
  "youtube short",
  "youtube shorts",
  "youtubeshort",
  "youtubeshorts",
  "yt short",
  "yt shorts",
  "ytshort",
  "ytshorts",
  "short video",
  "shorts video",
  "shorts feed",
  "shortsviral",
  "shortsfeed",
  "shortsvideo",
  "shortsyoutube",
  "viralshorts",
  "trendingshorts",
  "shortsmusic",
  "musicshorts",
  "reel",
  "reels",
  "instagram reel",
  "instagram reels",
  "instareel",
  "instareels",
  "ig reel",
  "ig reels",
  "fb reel",
  "fb reels",
  "facebook reel",
  "facebook reels",
  "viral reel",
  "viral reels",
  "viralreels",
  "trending reel",
  "trending reels",
  "trendingreels",
  "reelsvideo",
  "reelsinstagram",
  "musicreels",
]);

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

export function parseYoutubeDurationSeconds(
  isoDuration?: string | null
): number | null {
  const trimmed = isoDuration?.trim();
  if (!trimmed || trimmed === "P0D") {
    return null;
  }

  const match = ISO_8601_DURATION_REGEX.exec(trimmed);
  if (!match) {
    return null;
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
    return null;
  }

  return totalSeconds;
}

export function parseDisplayDurationSeconds(
  duration?: string | null
): number | null {
  const trimmed = duration?.trim();
  if (!trimmed) {
    return null;
  }

  const match = DISPLAY_DURATION_REGEX.exec(trimmed);
  if (!match) {
    return null;
  }

  if (match[3] !== undefined) {
    const hours = Number.parseInt(match[1], 10);
    const minutes = Number.parseInt(match[2], 10);
    const seconds = Number.parseInt(match[3], 10);
    if (minutes >= 60 || seconds >= 60) {
      return null;
    }
    const totalSeconds = hours * 3600 + minutes * 60 + seconds;
    return Number.isSafeInteger(totalSeconds) ? totalSeconds : null;
  }

  const minutes = Number.parseInt(match[1], 10);
  const seconds = Number.parseInt(match[2], 10);
  if (seconds >= 60) {
    return null;
  }
  const totalSeconds = minutes * 60 + seconds;
  return Number.isSafeInteger(totalSeconds) ? totalSeconds : null;
}

export function isLiveYoutubeVideo(
  isoDuration?: string | null,
  liveBroadcastContent?: string | null
): boolean {
  const normalizedBroadcast = liveBroadcastContent?.toLowerCase();
  if (normalizedBroadcast === "live") {
    return true;
  }

  return isoDuration?.trim() === "P0D" && normalizedBroadcast !== "upcoming";
}

export function isYoutubeDurationTooShort(
  isoDuration?: string | null,
  liveBroadcastContent?: string | null,
  minSeconds: number = MIN_TRACK_DURATION_SECONDS
): boolean {
  if (isLiveYoutubeVideo(isoDuration, liveBroadcastContent)) {
    return false;
  }

  const seconds = parseYoutubeDurationSeconds(isoDuration);
  if (seconds === null) {
    return false;
  }

  const normalizedBroadcast = liveBroadcastContent?.toLowerCase();
  if (seconds === 0 && normalizedBroadcast === "upcoming") {
    return false;
  }

  return seconds < minSeconds;
}

export function isDisplayDurationTooShort(
  duration?: string | null,
  minSeconds: number = MIN_TRACK_DURATION_SECONDS
): boolean {
  const seconds = parseDisplayDurationSeconds(duration);
  if (seconds === null || seconds === 0) {
    return false;
  }

  return seconds < minSeconds;
}

export function hasReelOrShortHashtag(text?: string | null): boolean {
  if (!text) {
    return false;
  }

  const withoutUrls = text.replace(URL_STRIP_REGEX, " ");
  return REEL_OR_SHORT_HASHTAG_REGEX.test(withoutUrls);
}

export function hasReelOrShortTitleMarker(title?: string | null): boolean {
  if (!title) {
    return false;
  }

  return (
    hasReelOrShortHashtag(title) ||
    EXPLICIT_PLATFORM_REEL_OR_SHORT_REGEX.test(title) ||
    BRACKETED_OR_SUFFIX_REEL_OR_SHORT_REGEX.test(title)
  );
}

export function hasReelOrShortTags(tags?: readonly string[] | null): boolean {
  if (!tags || tags.length === 0) {
    return false;
  }

  return tags.some((tag) => {
    if (typeof tag !== "string") {
      return false;
    }

    const normalized = tag
      .trim()
      .replace(/^#+/, "")
      .replace(/\s+/g, " ")
      .toLowerCase();
    return REEL_OR_SHORT_TAGS.has(normalized);
  });
}

export function hasPortraitThumbnail(
  thumbnails?: YoutubeThumbnailsMap | null
): boolean {
  if (!thumbnails) {
    return false;
  }

  for (const thumb of Object.values(thumbnails)) {
    if (
      thumb &&
      typeof thumb.width === "number" &&
      typeof thumb.height === "number" &&
      Number.isFinite(thumb.width) &&
      Number.isFinite(thumb.height) &&
      thumb.width > 0 &&
      thumb.height > thumb.width
    ) {
      return true;
    }
  }

  return false;
}

export function isBlockedYoutubeVideo(input: YoutubeVideoFilterInput): {
  blocked: boolean;
  reason?: YoutubeVideoBlockReason;
} {
  const isLive =
    isLiveYoutubeVideo(input.isoDuration, input.liveBroadcastContent) ||
    input.displayDuration?.trim().toUpperCase() === "LIVE";

  if (input.isoDuration !== undefined) {
    if (
      isYoutubeDurationTooShort(input.isoDuration, input.liveBroadcastContent)
    ) {
      return { blocked: true, reason: "short_duration" };
    }
  } else if (
    input.displayDuration !== undefined &&
    isDisplayDurationTooShort(input.displayDuration)
  ) {
    return { blocked: true, reason: "short_duration" };
  }

  if (hasReelOrShortTitleMarker(input.title)) {
    return { blocked: true, reason: "reel_or_short" };
  }

  const durationSeconds =
    input.isoDuration !== undefined
      ? parseYoutubeDurationSeconds(input.isoDuration)
      : input.displayDuration !== undefined
        ? parseDisplayDurationSeconds(input.displayDuration)
        : null;

  const canBeShortByLength =
    !isLive &&
    (durationSeconds === null ||
      durationSeconds <= MAX_YOUTUBE_SHORT_DURATION_SECONDS);

  if (canBeShortByLength) {
    if (
      hasReelOrShortHashtag(input.description) ||
      hasReelOrShortTags(input.tags) ||
      hasPortraitThumbnail(input.thumbnails)
    ) {
      return { blocked: true, reason: "reel_or_short" };
    }
  }

  return { blocked: false };
}

export function shouldProbeYoutubeShort(
  isoDuration?: string | null,
  liveBroadcastContent?: string | null
): boolean {
  if (isLiveYoutubeVideo(isoDuration, liveBroadcastContent)) {
    return false;
  }

  const durationSeconds = parseYoutubeDurationSeconds(isoDuration);
  if (durationSeconds === null) {
    return false;
  }

  return (
    durationSeconds >= MIN_TRACK_DURATION_SECONDS &&
    durationSeconds <= MAX_YOUTUBE_SHORT_DURATION_SECONDS
  );
}

export function formatYoutubeDuration(
  isoDuration?: string,
  liveBroadcastContent?: string
): string {
  const normalizedBroadcast = liveBroadcastContent?.toLowerCase();
  if (isLiveYoutubeVideo(isoDuration, liveBroadcastContent)) {
    return "LIVE";
  }

  const totalSeconds = parseYoutubeDurationSeconds(isoDuration);
  if (totalSeconds === null) {
    return normalizedBroadcast === "upcoming" ? "Upcoming" : "0:00";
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
