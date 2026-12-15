export type ExploreThemeDefinition = {
  slug: string;
  title: string;
  cardColor: string;
  description: string;
  bgGradient: string;
  headingGradient: string;
  aliases?: readonly string[];
};

export type ResolvedExploreTheme = {
  key: string;
  title: string;
  query: string;
  bgGradient: string;
  headingGradient: string;
  isCurated: boolean;
};

export const DEFAULT_THEME_BG_GRADIENT = "from-gray-900 to-gray-800";
export const DEFAULT_THEME_HEADING_GRADIENT = "from-blue-400 to-purple-400";

export const EXPLORE_THEMES: readonly ExploreThemeDefinition[] = [
  {
    slug: "rain",
    title: "Rain",
    cardColor: "bg-slate-700",
    description: "relaxing rain sounds and rainfall ambience",
    bgGradient: "from-slate-900 to-slate-800",
    headingGradient: "from-amber-400 to-orange-400",
  },
  {
    slug: "minecraft",
    title: "Minecraft",
    cardColor: "bg-green-700",
    description: "minecraft soundtrack and peaceful gaming music",
    bgGradient: "from-green-900 to-green-800",
    headingGradient: "from-pink-400 to-rose-400",
  },
  {
    slug: "airplane",
    title: "Airplane",
    cardColor: "bg-sky-600",
    description: "airplane cabin and flight sounds",
    bgGradient: "from-sky-900 to-sky-800",
    headingGradient: "from-orange-400 to-amber-400",
  },
  {
    slug: "nature",
    title: "Nature",
    cardColor: "bg-emerald-700",
    description: "nature sounds forest birds and outdoor ambience",
    bgGradient: "from-emerald-900 to-emerald-800",
    headingGradient: "from-pink-400 to-fuchsia-400",
  },
  {
    slug: "liminal",
    title: "Liminal",
    cardColor: "bg-gray-700",
    description: "liminal spaces and eerie ambient music",
    bgGradient: "from-gray-900 to-gray-800",
    headingGradient: DEFAULT_THEME_HEADING_GRADIENT,
  },
  {
    slug: "lofi",
    title: "Lofi",
    cardColor: "bg-pink-700",
    description: "lofi hip hop beats and chillhop music",
    bgGradient: "from-pink-900 to-pink-800",
    headingGradient: DEFAULT_THEME_HEADING_GRADIENT,
  },
  {
    slug: "fantasy",
    title: "Fantasy",
    cardColor: "bg-purple-700",
    description: "fantasy adventure magical music",
    bgGradient: "from-purple-900 to-purple-800",
    headingGradient: "from-yellow-300 to-lime-400",
  },
  {
    slug: "paris",
    title: "Paris",
    cardColor: "bg-rose-600",
    description: "parisian cafe and french music",
    bgGradient: "from-rose-900 to-rose-800",
    headingGradient: "from-teal-400 to-cyan-400",
  },
  {
    slug: "medieval",
    title: "Medieval",
    cardColor: "bg-amber-700",
    description: "medieval tavern and fantasy realm music",
    bgGradient: "from-amber-900 to-amber-800",
    headingGradient: "from-blue-400 to-indigo-400",
  },
  {
    slug: "oneheart",
    title: "Øneheart",
    cardColor: "bg-indigo-800",
    description: "Oneheart",
    bgGradient: "from-indigo-900 to-indigo-800",
    headingGradient: "from-yellow-400 to-orange-400",
    aliases: ["øneheart"],
  },
  {
    slug: "dramatic",
    title: "Dramatic",
    cardColor: "bg-red-700",
    description: "intense dramatic orchestral and cinematic music",
    bgGradient: "from-red-900 to-red-800",
    headingGradient: "from-cyan-400 to-teal-400",
  },
  {
    slug: "mario",
    title: "Mario",
    cardColor: "bg-red-600",
    description: "super mario and retro game music",
    bgGradient: "from-red-900 to-red-800",
    headingGradient: "from-cyan-400 to-blue-400",
  },
];

export function decodeThemeParam(
  rawParam: string | string[] | null | undefined
): string {
  const raw = Array.isArray(rawParam) ? (rawParam[0] ?? "") : (rawParam ?? "");
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function normalizeThemeKey(theme: string): string {
  return theme
    .trim()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[øØ]/g, "o")
    .toLowerCase();
}

const EXPLORE_THEME_BY_KEY = new Map<string, ExploreThemeDefinition>();

for (const theme of EXPLORE_THEMES) {
  EXPLORE_THEME_BY_KEY.set(normalizeThemeKey(theme.slug), theme);
  EXPLORE_THEME_BY_KEY.set(normalizeThemeKey(theme.title), theme);
  for (const alias of theme.aliases ?? []) {
    EXPLORE_THEME_BY_KEY.set(normalizeThemeKey(alias), theme);
  }
}

export function getExploreThemeHref(theme: Pick<ExploreThemeDefinition, "slug">): string {
  return `/explore/${encodeURIComponent(theme.slug)}`;
}

export function resolveExploreTheme(themeParam: string): ResolvedExploreTheme {
  const normalizedKey = normalizeThemeKey(themeParam);
  const matched = EXPLORE_THEME_BY_KEY.get(normalizedKey);

  if (matched) {
    return {
      key: matched.slug,
      title: matched.title,
      query: matched.description,
      bgGradient: matched.bgGradient,
      headingGradient: matched.headingGradient,
      isCurated: true,
    };
  }

  const fallback = themeParam.trim();

  return {
    key: fallback,
    title: fallback,
    query: fallback,
    bgGradient: DEFAULT_THEME_BG_GRADIENT,
    headingGradient: DEFAULT_THEME_HEADING_GRADIENT,
    isCurated: false,
  };
}
