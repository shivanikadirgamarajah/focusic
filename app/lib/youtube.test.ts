import { describe, expect, it } from "vitest";
import {
  decodeHtmlEntities,
  extractYoutubeVideoId,
  formatYoutubeDuration,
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
  it("extracts video IDs from standard, mobile, music, short, embed, shorts, and scheme-less YouTube URLs", () => {
    expect(extractYoutubeVideoId("https://www.youtube.com/watch?v=jfKfPfyJRdk")).toBe("jfKfPfyJRdk");
    expect(extractYoutubeVideoId("https://m.youtube.com/watch?v=jfKfPfyJRdk&t=42s")).toBe("jfKfPfyJRdk");
    expect(extractYoutubeVideoId("https://music.youtube.com/watch?v=jfKfPfyJRdk")).toBe("jfKfPfyJRdk");
    expect(extractYoutubeVideoId("https://youtu.be/jfKfPfyJRdk?si=abc")).toBe("jfKfPfyJRdk");
    expect(extractYoutubeVideoId("https://www.youtube.com/embed/jfKfPfyJRdk")).toBe("jfKfPfyJRdk");
    expect(extractYoutubeVideoId("https://www.youtube.com/shorts/jfKfPfyJRdk")).toBe("jfKfPfyJRdk");
    expect(extractYoutubeVideoId("https://www.youtube.com/live/jfKfPfyJRdk")).toBe("jfKfPfyJRdk");
    expect(extractYoutubeVideoId("youtube.com/watch?v=jfKfPfyJRdk")).toBe("jfKfPfyJRdk");
    expect(extractYoutubeVideoId("youtu.be/jfKfPfyJRdk")).toBe("jfKfPfyJRdk");
  });

  it("returns null for plain queries, non-YouTube URLs, and invalid video IDs", () => {
    expect(extractYoutubeVideoId("lofi ambient coding")).toBeNull();
    expect(extractYoutubeVideoId("https://example.com/watch?v=jfKfPfyJRdk")).toBeNull();
    expect(extractYoutubeVideoId("https://www.youtube.com/watch?v=too-short")).toBeNull();
    expect(extractYoutubeVideoId("https://www.youtube.com/results?search_query=lofi")).toBeNull();
  });
});
