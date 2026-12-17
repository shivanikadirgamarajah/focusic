import { describe, expect, it } from "vitest";
import {
  decodeHtmlEntities,
  extractYoutubeVideoId,
  formatYoutubeDuration,
  hasPortraitThumbnail,
  hasReelOrShortHashtag,
  hasReelOrShortTags,
  hasReelOrShortTitleMarker,
  isBlockedYoutubeVideo,
  isDisplayDurationTooShort,
  isReelOrShortUrl,
  isYoutubeDurationTooShort,
  isYoutubeShortsUrl,
  parseDisplayDurationSeconds,
  parseYoutubeDurationSeconds,
  shouldProbeYoutubeShort,
} from "./youtube";

describe("decodeHtmlEntities", () => {
  it("decodes standard named HTML entities case-insensitively", () => {
    expect(
      decodeHtmlEntities("Lo-Fi &amp; Chill &lt;3&gt; &quot;Study&quot; &apos;Mix&apos; &AMP;")
    ).toBe("Lo-Fi & Chill <3> \"Study\" 'Mix' &");
  });

  it("decodes valid decimal and hexadecimal numeric entities", () => {
    expect(decodeHtmlEntities("It&#39;s &#x27;Focus&#x27; Time &#x1F3B5; &#127925;")).toBe(
      "It's 'Focus' Time 🎵 🎵"
    );
    expect(decodeHtmlEntities("Max valid: &#x10FFFF;")).toBe(
      `Max valid: ${String.fromCodePoint(0x10ffff)}`
    );
  });

  it("preserves out-of-range numeric entities instead of throwing RangeError", () => {
    const hugeDigits = "9".repeat(400);
    expect(decodeHtmlEntities("Bad decimal &#1114112; and &#99999999;")).toBe(
      "Bad decimal &#1114112; and &#99999999;"
    );
    expect(decodeHtmlEntities("Bad hex &#x110000; and &#xFFFFFFFF;")).toBe(
      "Bad hex &#x110000; and &#xFFFFFFFF;"
    );
    expect(decodeHtmlEntities(`Overflow &#${hugeDigits};`)).toBe(
      `Overflow &#${hugeDigits};`
    );
  });

  it("preserves zero and UTF-16 surrogate code point entities", () => {
    expect(decodeHtmlEntities("Null &#0; &#x0; Surrogates &#55296; &#xD800; &#xDFFF;")).toBe(
      "Null &#0; &#x0; Surrogates &#55296; &#xD800; &#xDFFF;"
    );
  });

  it("preserves unknown named entities and Object.prototype keys", () => {
    expect(
      decodeHtmlEntities("&unknown; &constructor; &toString; &valueOf; &hasOwnProperty;")
    ).toBe("&unknown; &constructor; &toString; &valueOf; &hasOwnProperty;");
  });
});

describe("formatYoutubeDuration", () => {
  it("formats standard ISO 8601 durations under 24 hours", () => {
    expect(formatYoutubeDuration("PT45S")).toBe("0:45");
    expect(formatYoutubeDuration("PT3M5S")).toBe("3:05");
    expect(formatYoutubeDuration("PT15M33S")).toBe("15:33");
    expect(formatYoutubeDuration("PT90S")).toBe("1:30");
    expect(formatYoutubeDuration("PT1H2M3S")).toBe("1:02:03");
    expect(formatYoutubeDuration("PT10H")).toBe("10:00:00");
    expect(formatYoutubeDuration("PT1H5S")).toBe("1:00:05");
  });

  it("formats 24h+ ISO 8601 durations with days and weeks", () => {
    expect(formatYoutubeDuration("P1D")).toBe("24:00:00");
    expect(formatYoutubeDuration("P1DT2H")).toBe("26:00:00");
    expect(formatYoutubeDuration("P1DT2H3M4S")).toBe("26:03:04");
    expect(formatYoutubeDuration("P2DT30M")).toBe("48:30:00");
    expect(formatYoutubeDuration("P1W")).toBe("168:00:00");
    expect(formatYoutubeDuration("P1W2DT3H4M5S")).toBe("219:04:05");
  });

  it("returns LIVE for P0D and live broadcasts", () => {
    expect(formatYoutubeDuration("P0D")).toBe("LIVE");
    expect(formatYoutubeDuration("P0D", "live")).toBe("LIVE");
    expect(formatYoutubeDuration(undefined, "live")).toBe("LIVE");
    expect(formatYoutubeDuration("PT0S", "live")).toBe("LIVE");
    expect(formatYoutubeDuration("P0D", "none")).toBe("LIVE");
  });

  it("handles upcoming broadcasts cleanly", () => {
    expect(formatYoutubeDuration("P0D", "upcoming")).toBe("Upcoming");
    expect(formatYoutubeDuration(undefined, "upcoming")).toBe("Upcoming");
    expect(formatYoutubeDuration("PT0S", "upcoming")).toBe("Upcoming");
    expect(formatYoutubeDuration("PT12M30S", "upcoming")).toBe("12:30");
  });

  it("falls back to 0:00 for empty, zero non-live, or malformed durations", () => {
    expect(formatYoutubeDuration(undefined)).toBe("0:00");
    expect(formatYoutubeDuration("")).toBe("0:00");
    expect(formatYoutubeDuration("PT0S")).toBe("0:00");
    expect(formatYoutubeDuration("P")).toBe("0:00");
    expect(formatYoutubeDuration("PT")).toBe("0:00");
    expect(formatYoutubeDuration("P1DT")).toBe("0:00");
    expect(formatYoutubeDuration("invalid")).toBe("0:00");
  });
});

describe("extractYoutubeVideoId", () => {
  it("extracts video IDs from standard, mobile, music, short, embed, live, and scheme-less YouTube URLs", () => {
    expect(extractYoutubeVideoId("https://www.youtube.com/watch?v=jfKfPfyJRdk")).toBe("jfKfPfyJRdk");
    expect(extractYoutubeVideoId("https://m.youtube.com/watch?v=jfKfPfyJRdk&t=42s")).toBe("jfKfPfyJRdk");
    expect(extractYoutubeVideoId("https://music.youtube.com/watch?v=jfKfPfyJRdk")).toBe("jfKfPfyJRdk");
    expect(extractYoutubeVideoId("https://youtu.be/jfKfPfyJRdk?si=abc")).toBe("jfKfPfyJRdk");
    expect(extractYoutubeVideoId("https://www.youtube.com/embed/jfKfPfyJRdk")).toBe("jfKfPfyJRdk");
    expect(extractYoutubeVideoId("https://www.youtube.com/live/jfKfPfyJRdk")).toBe("jfKfPfyJRdk");
    expect(extractYoutubeVideoId("youtube.com/watch?v=jfKfPfyJRdk")).toBe("jfKfPfyJRdk");
    expect(extractYoutubeVideoId("youtu.be/jfKfPfyJRdk")).toBe("jfKfPfyJRdk");
  });

  it("returns null for YouTube Shorts URLs, plain queries, non-YouTube URLs, and invalid video IDs", () => {
    expect(extractYoutubeVideoId("https://www.youtube.com/shorts/jfKfPfyJRdk")).toBeNull();
    expect(extractYoutubeVideoId("youtube.com/shorts/jfKfPfyJRdk")).toBeNull();
    expect(extractYoutubeVideoId("lofi ambient coding")).toBeNull();
    expect(extractYoutubeVideoId("https://example.com/watch?v=jfKfPfyJRdk")).toBeNull();
    expect(extractYoutubeVideoId("https://www.youtube.com/watch?v=too-short")).toBeNull();
    expect(extractYoutubeVideoId("https://www.youtube.com/results?search_query=lofi")).toBeNull();
  });
});

describe("reels, shorts, and minimum duration filtering", () => {
  it("detects YouTube Shorts and social Reel URLs", () => {
    expect(isYoutubeShortsUrl("https://www.youtube.com/shorts/jfKfPfyJRdk")).toBe(true);
    expect(isYoutubeShortsUrl("https://m.youtube.com/shorts/jfKfPfyJRdk?feature=share")).toBe(true);
    expect(isYoutubeShortsUrl("youtube.com/shorts/jfKfPfyJRdk")).toBe(true);
    expect(isYoutubeShortsUrl("https://www.youtube.com/shorts/")).toBe(true);
    expect(isYoutubeShortsUrl("https://www.youtube.com/watch?v=jfKfPfyJRdk")).toBe(false);
    expect(isYoutubeShortsUrl("https://youtu.be/jfKfPfyJRdk")).toBe(false);

    expect(isReelOrShortUrl("https://www.youtube.com/shorts/jfKfPfyJRdk")).toBe(true);
    expect(isReelOrShortUrl("https://www.instagram.com/reel/Cxyz12345/")).toBe(true);
    expect(isReelOrShortUrl("instagram.com/reels/Cxyz12345")).toBe(true);
    expect(isReelOrShortUrl("https://www.facebook.com/reel/123456789")).toBe(true);
    expect(isReelOrShortUrl("https://www.youtube.com/watch?v=jfKfPfyJRdk")).toBe(false);
    expect(isReelOrShortUrl("lofi ambient music")).toBe(false);
  });

  it("parses ISO 8601 and display durations accurately", () => {
    expect(parseYoutubeDurationSeconds("PT0S")).toBe(0);
    expect(parseYoutubeDurationSeconds("PT29S")).toBe(29);
    expect(parseYoutubeDurationSeconds("PT30S")).toBe(30);
    expect(parseYoutubeDurationSeconds("PT3M5S")).toBe(185);
    expect(parseYoutubeDurationSeconds("P1DT2H")).toBe(93600);
    expect(parseYoutubeDurationSeconds("P0D")).toBeNull();
    expect(parseYoutubeDurationSeconds("invalid")).toBeNull();

    expect(parseDisplayDurationSeconds("0:00")).toBe(0);
    expect(parseDisplayDurationSeconds("0:29")).toBe(29);
    expect(parseDisplayDurationSeconds("0:30")).toBe(30);
    expect(parseDisplayDurationSeconds("12:05")).toBe(725);
    expect(parseDisplayDurationSeconds("1:02:03")).toBe(3723);
    expect(parseDisplayDurationSeconds("LIVE")).toBeNull();
    expect(parseDisplayDurationSeconds("Upcoming")).toBeNull();
    expect(parseDisplayDurationSeconds("0:75")).toBeNull();
  });

  it("blocks durations strictly less than 30 seconds while preserving 30s+, LIVE, and Upcoming streams", () => {
    expect(isYoutubeDurationTooShort("PT0S", "none")).toBe(true);
    expect(isYoutubeDurationTooShort("PT1S", "none")).toBe(true);
    expect(isYoutubeDurationTooShort("PT29S", "none")).toBe(true);
    expect(isYoutubeDurationTooShort("PT30S", "none")).toBe(false);
    expect(isYoutubeDurationTooShort("PT31S", "none")).toBe(false);
    expect(isYoutubeDurationTooShort("PT10M", "none")).toBe(false);
    expect(isYoutubeDurationTooShort("P0D", "none")).toBe(false);
    expect(isYoutubeDurationTooShort("PT0S", "live")).toBe(false);
    expect(isYoutubeDurationTooShort(undefined, "live")).toBe(false);
    expect(isYoutubeDurationTooShort("PT0S", "upcoming")).toBe(false);
    expect(isYoutubeDurationTooShort("PT20S", "upcoming")).toBe(true);
    expect(isYoutubeDurationTooShort(undefined, "none")).toBe(false);

    expect(isDisplayDurationTooShort("0:01")).toBe(true);
    expect(isDisplayDurationTooShort("0:15")).toBe(true);
    expect(isDisplayDurationTooShort("0:29")).toBe(true);
    expect(isDisplayDurationTooShort("0:30")).toBe(false);
    expect(isDisplayDurationTooShort("1:00")).toBe(false);
    expect(isDisplayDurationTooShort("0:00")).toBe(false);
    expect(isDisplayDurationTooShort("LIVE")).toBe(false);
    expect(isDisplayDurationTooShort("Upcoming")).toBe(false);
    expect(isDisplayDurationTooShort(undefined)).toBe(false);
  });

  it("detects reel and shorts markers without false positives on legitimate music titles", () => {
    expect(hasReelOrShortHashtag("Chill beat #shorts")).toBe(true);
    expect(hasReelOrShortHashtag("Rain vibes #reels")).toBe(true);
    expect(hasReelOrShortHashtag("Focus #short")).toBe(true);
    expect(hasReelOrShortHashtag("Vibe #reel")).toBe(true);
    expect(hasReelOrShortHashtag("Ambient#youtubeshorts")).toBe(true);
    expect(hasReelOrShortHashtag("#lofi#ytshorts")).toBe(true);
    expect(hasReelOrShortHashtag("Music #instareels")).toBe(true);
    expect(hasReelOrShortHashtag("See https://example.com/page#short")).toBe(false);

    expect(hasReelOrShortTitleMarker("Calm Piano (Shorts)")).toBe(true);
    expect(hasReelOrShortTitleMarker("Calm Piano [Reel]")).toBe(true);
    expect(hasReelOrShortTitleMarker("Ambient Loop | Shorts")).toBe(true);
    expect(hasReelOrShortTitleMarker("Cozy Rain - Reel")).toBe(true);
    expect(hasReelOrShortTitleMarker("YouTube Shorts Lofi Beat")).toBe(true);
    expect(hasReelOrShortTitleMarker("Instagram Reel Aesthetic Music")).toBe(true);

    // Legitimate music titles must NOT be falsely blocked
    expect(hasReelOrShortTitleMarker("Reel-to-Reel Analog Lofi Beats")).toBe(false);
    expect(hasReelOrShortTitleMarker("Analog Lofi Tape Reel-to-Reel")).toBe(false);
    expect(hasReelOrShortTitleMarker("Short 15-Minute Study Break Music")).toBe(false);
    expect(hasReelOrShortTitleMarker("Traditional Irish Reels & Jigs")).toBe(false);
    expect(hasReelOrShortTitleMarker("1 Hour Deep Focus Ambient")).toBe(false);

    expect(hasReelOrShortTags(["lofi", "shorts"])).toBe(true);
    expect(hasReelOrShortTags(["ambient", "#Reels"])).toBe(true);
    expect(hasReelOrShortTags(["study", "YouTube Shorts"])).toBe(true);
    expect(hasReelOrShortTags(["lofi", "reel to reel", "short break"])).toBe(false);

    expect(hasPortraitThumbnail({ medium: { width: 180, height: 320 } })).toBe(true);
    expect(hasPortraitThumbnail({ medium: { width: 320, height: 180 } })).toBe(false);
  });

  it("evaluates combined video blocking rules and probe eligibility accurately", () => {
    expect(
      isBlockedYoutubeVideo({ title: "Quick Clip", isoDuration: "PT29S" })
    ).toEqual({ blocked: true, reason: "short_duration" });

    expect(
      isBlockedYoutubeVideo({ title: "Cozy Vibe #shorts", isoDuration: "PT45S" })
    ).toEqual({ blocked: true, reason: "reel_or_short" });

    expect(
      isBlockedYoutubeVideo({
        title: "Cozy Rain",
        description: "Enjoy this clip #reels",
        isoDuration: "PT50S",
      })
    ).toEqual({ blocked: true, reason: "reel_or_short" });

    // 1-hour focus mix with SEO spam tag/description is NOT a Short/Reel
    expect(
      isBlockedYoutubeVideo({
        title: "1 Hour Ambient Study Mix",
        description: "Subscribe! #shorts",
        tags: ["shorts", "ambient"],
        isoDuration: "PT1H",
      })
    ).toEqual({ blocked: false });

    // Live stream is allowed
    expect(
      isBlockedYoutubeVideo({
        title: "24/7 Lofi Girl Radio",
        isoDuration: "P0D",
        liveBroadcastContent: "live",
      })
    ).toEqual({ blocked: false });

    expect(shouldProbeYoutubeShort("PT29S", "none")).toBe(false);
    expect(shouldProbeYoutubeShort("PT30S", "none")).toBe(true);
    expect(shouldProbeYoutubeShort("PT2M30S", "none")).toBe(true);
    expect(shouldProbeYoutubeShort("PT3M1S", "none")).toBe(true);
    expect(shouldProbeYoutubeShort("PT3M2S", "none")).toBe(false);
    expect(shouldProbeYoutubeShort("PT10M", "none")).toBe(false);
    expect(shouldProbeYoutubeShort("P0D", "live")).toBe(false);
    expect(shouldProbeYoutubeShort(undefined, "none")).toBe(false);
  });
});
