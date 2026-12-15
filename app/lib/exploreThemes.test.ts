import { describe, expect, it } from "vitest";
import {
  DEFAULT_THEME_BG_GRADIENT,
  DEFAULT_THEME_HEADING_GRADIENT,
  EXPLORE_THEMES,
  decodeThemeParam,
  getExploreThemeHref,
  resolveExploreTheme,
} from "./exploreThemes";

describe("decodeThemeParam", () => {
  it("decodes valid ASCII and percent-encoded UTF-8 route params", () => {
    expect(decodeThemeParam("rain")).toBe("rain");
    expect(decodeThemeParam("%C3%B8neheart")).toBe("øneheart");
    expect(decodeThemeParam("%C3%98neheart")).toBe("Øneheart");
    expect(decodeThemeParam("deep%20focus")).toBe("deep focus");
  });

  it("does not throw on malformed percent-encoded URLs and returns raw input", () => {
    expect(decodeThemeParam("%E0%A4%A")).toBe("%E0%A4%A");
    expect(decodeThemeParam("%ZZ")).toBe("%ZZ");
    expect(decodeThemeParam("100%")).toBe("100%");
    expect(decodeThemeParam("%")).toBe("%");
  });

  it("handles missing or array route params cleanly", () => {
    expect(decodeThemeParam(undefined)).toBe("");
    expect(decodeThemeParam(null)).toBe("");
    expect(decodeThemeParam([])).toBe("");
    expect(decodeThemeParam(["%C3%B8neheart", "ignored"])).toBe("øneheart");
    expect(decodeThemeParam(["%E0%A4%A"])).toBe("%E0%A4%A");
  });
});

describe("resolveExploreTheme", () => {
  it("resolves every Explore category link back to its own curated query and colors", () => {
    for (const theme of EXPLORE_THEMES) {
      const href = getExploreThemeHref(theme);
      expect(href.startsWith("/explore/")).toBe(true);

      const segment = href.slice("/explore/".length);
      const decoded = decodeThemeParam(segment);
      const resolved = resolveExploreTheme(decoded);

      expect(resolved).toEqual({
        key: theme.slug,
        title: theme.title,
        query: theme.description,
        bgGradient: theme.bgGradient,
        headingGradient: theme.headingGradient,
        isCurated: true,
      });

      // Also verify legacy / direct lookup by encoded or raw title in any case
      const fromLegacyHref = resolveExploreTheme(
        decodeThemeParam(encodeURIComponent(theme.title.toLowerCase()))
      );
      expect(fromLegacyHref).toEqual(resolved);
      expect(resolveExploreTheme(theme.title.toUpperCase())).toEqual(resolved);
    }
  });

  it("resolves Øneheart across ASCII, slashed-O, percent-encoded, and mixed-case variants", () => {
    const oneheart = EXPLORE_THEMES.find((theme) => theme.slug === "oneheart");
    expect(oneheart).toBeDefined();
    expect(getExploreThemeHref(oneheart!)).toBe("/explore/oneheart");

    const variants = [
      "oneheart",
      "Oneheart",
      "ONEHEART",
      "øneheart",
      "Øneheart",
      "ØNEHEART",
      decodeThemeParam("%C3%B8neheart"),
      decodeThemeParam("%C3%98neheart"),
    ];

    for (const variant of variants) {
      expect(resolveExploreTheme(variant)).toEqual({
        key: "oneheart",
        title: "Øneheart",
        query: "Oneheart",
        bgGradient: "from-indigo-900 to-indigo-800",
        headingGradient: "from-yellow-400 to-orange-400",
        isCurated: true,
      });
    }
  });

  it("resolves descriptions and colors case-insensitively", () => {
    expect(resolveExploreTheme("Rain")).toEqual({
      key: "rain",
      title: "Rain",
      query: "relaxing rain sounds and rainfall ambience",
      bgGradient: "from-slate-900 to-slate-800",
      headingGradient: "from-amber-400 to-orange-400",
      isCurated: true,
    });

    expect(resolveExploreTheme("  LOFI  ")).toEqual({
      key: "lofi",
      title: "Lofi",
      query: "lofi hip hop beats and chillhop music",
      bgGradient: "from-pink-900 to-pink-800",
      headingGradient: DEFAULT_THEME_HEADING_GRADIENT,
      isCurated: true,
    });
  });

  it("falls back safely for custom, malformed, and Object.prototype theme names", () => {
    for (const raw of [
      "jazz",
      "%E0%A4%A",
      "constructor",
      "toString",
      "valueOf",
      "hasOwnProperty",
      "__proto__",
    ]) {
      const decoded = decodeThemeParam(raw);
      expect(resolveExploreTheme(decoded)).toEqual({
        key: raw,
        title: raw,
        query: raw,
        bgGradient: DEFAULT_THEME_BG_GRADIENT,
        headingGradient: DEFAULT_THEME_HEADING_GRADIENT,
        isCurated: false,
      });
    }
  });
});
