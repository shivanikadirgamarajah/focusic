import Groq from "groq-sdk";
import { NextResponse } from "next/server";
import { createTtlCache } from "../../../lib/ttlCache";

type CachedClassification = {
  videoId: string;
  genre: string;
  focusScore: number;
  reason?: string;
  bestFor: string;
};

const CLASSIFY_CACHE_TTL_MS = 15 * 60 * 1000;
const CLASSIFY_CACHE_MAX_ENTRIES = 200;

const classifyCache = createTtlCache<CachedClassification[]>({
  ttlMs: CLASSIFY_CACHE_TTL_MS,
  maxEntries: CLASSIFY_CACHE_MAX_ENTRIES,
});

type HydratedTrack = {
  videoId: string;
  title: string;
  thumbnail?: string;
  channel?: string;
  genre: string;
  focusScore: number;
  reason?: string;
  bestFor: string;
};

function hydrateTracks(
  classifications: readonly CachedClassification[],
  inputByVideoId: Map<string, Record<string, unknown>>
): HydratedTrack[] {
  const hydrated: HydratedTrack[] = [];

  for (const item of classifications) {
    const original = inputByVideoId.get(item.videoId);
    const title = typeof original?.title === "string" ? original.title : "";
    if (!title) continue;

    const thumbnail =
      typeof original?.thumbnail === "string" ? original.thumbnail : undefined;
    const channel =
      typeof original?.channel === "string" ? original.channel : undefined;

    hydrated.push({
      videoId: item.videoId,
      title,
      ...(thumbnail !== undefined ? { thumbnail } : {}),
      ...(channel !== undefined ? { channel } : {}),
      genre: item.genre,
      focusScore: item.focusScore,
      ...(item.reason ? { reason: item.reason } : {}),
      bestFor: item.bestFor,
    });
  }

  return hydrated;
}

export async function POST(req: Request) {
  try {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON request body" }, { status: 400 });
    }

    const { tracks, mood } = typeof body === "object" && body !== null
      ? body as { tracks?: unknown; mood?: unknown }
      : {};

    if (!tracks || !Array.isArray(tracks) || tracks.length === 0) {
      console.error("Invalid tracks input:", tracks);
      return NextResponse.json(
        { error: "Invalid tracks input" },
        { status: 400 }
      );
    }

    const apiKey = process.env.GROQ_API_KEY?.trim();
    if (!apiKey) {
      console.error("GROQ_API_KEY is not set");
      return NextResponse.json(
        {
          error: "Groq API key is not configured",
          details: "GROQ_API_KEY environment variable is missing",
          type: "auth_error",
        },
        { status: 500 }
      );
    }

    const inputByVideoId = new Map<string, Record<string, unknown>>();
    const compactTracks: Array<{ videoId: string; title: string; channel?: string }> = [];
    for (const item of tracks) {
      if (item && typeof item === "object" && !Array.isArray(item)) {
        const candidate = item as Record<string, unknown>;
        if (typeof candidate.videoId === "string" && candidate.videoId.trim()) {
          const videoId = candidate.videoId.trim();
          inputByVideoId.set(videoId, candidate);
          if (typeof candidate.title === "string" && candidate.title.trim()) {
            compactTracks.push({
              videoId,
              title: candidate.title.trim(),
              ...(typeof candidate.channel === "string" && candidate.channel.trim()
                ? { channel: candidate.channel.trim() }
                : {}),
            });
          }
        }
      }
    }

    const normalizedMood =
      typeof mood === "string" && mood.trim()
        ? mood.trim().slice(0, 120)
        : "focus";
    const cacheKey =
      compactTracks.length > 0
        ? `${normalizedMood.toLowerCase()}::${compactTracks
            .map((track) => `${track.videoId}:${track.title}`)
            .sort()
            .join("|")}`
        : null;

    if (cacheKey) {
      const cachedClassifications = classifyCache.get(cacheKey);
      if (cachedClassifications) {
        const hydrated = hydrateTracks(cachedClassifications, inputByVideoId);
        if (hydrated.length > 0) {
          return NextResponse.json({
            result: JSON.stringify(hydrated),
          });
        }
      }
    }

    const groq = new Groq({ apiKey });

    const prompt = `Classify these tracks for a focus timer app.
Mood/task: ${normalizedMood}
Tracks: ${JSON.stringify(compactTracks.length > 0 ? compactTracks : tracks)}

Return ONLY valid JSON with a "tracks" array (no markdown or extra text).
Include each valid track's exact videoId. Do not repeat title, thumbnail, or channel.
Keep each reason concise (under 10 words).

Format:
{"tracks":[{"videoId":"string","genre":"ambient|lofi|piano|synthwave|nature|drone|jazz|other","focusScore":8,"reason":"short reason","bestFor":"coding|studying|reading|deep work|break"}]}`;

    const completion = await groq.chat.completions.create({
      model: "openai/gpt-oss-20b",
      reasoning_effort: "low",
      response_format: { type: "json_object" },
      messages: [
        {
          role: "user",
          content: prompt,
        },
      ],
      temperature: 0.3,
    });

    if (!completion.choices?.[0]?.message?.content) {
      console.error("Groq API returned empty response:", completion);
      return NextResponse.json(
        { error: "AI returned empty response", details: "Groq API did not return any content" },
        { status: 500 }
      );
    }

    const text = completion.choices[0].message.content;

    // Strip markdown code blocks if present
    let cleanedText = text.trim();
    if (cleanedText.startsWith("```json")) {
      cleanedText = cleanedText.slice(7); // Remove ```json
    } else if (cleanedText.startsWith("```")) {
      cleanedText = cleanedText.slice(3); // Remove ```
    }
    if (cleanedText.endsWith("```")) {
      cleanedText = cleanedText.slice(0, -3); // Remove trailing ```
    }
    cleanedText = cleanedText.trim();

    // Parse and validate the structured response before returning the array
    // string expected by existing client callers.
    try {
      const parsed: unknown = JSON.parse(cleanedText);
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        !Array.isArray((parsed as { tracks?: unknown }).tracks) ||
        (parsed as { tracks: unknown[] }).tracks.length === 0
      ) {
        throw new Error('AI JSON did not contain a non-empty "tracks" array');
      }

      const validatedTracks = (parsed as { tracks: unknown[] }).tracks
        .filter(
          (item): item is Record<string, unknown> =>
            typeof item === "object" && item !== null && !Array.isArray(item)
        )
        .map((item) => {
          const videoId =
            typeof item.videoId === "string" ? item.videoId.trim() : "";
          if (!videoId) return null;
          if (inputByVideoId.size > 0 && !inputByVideoId.has(videoId)) {
            return null;
          }

          const original = inputByVideoId.get(videoId);
          const rawScore =
            typeof item.focusScore === "number"
              ? item.focusScore
              : typeof item.focusScore === "string"
                ? Number(item.focusScore)
                : NaN;
          if (!Number.isFinite(rawScore)) {
            return null;
          }

          const title =
            typeof original?.title === "string"
              ? original.title
              : typeof item.title === "string"
                ? item.title
                : "";
          if (!title) return null;

          const thumbnail =
            typeof original?.thumbnail === "string"
              ? original.thumbnail
              : typeof item.thumbnail === "string"
                ? item.thumbnail
                : undefined;
          const channel =
            typeof original?.channel === "string"
              ? original.channel
              : typeof item.channel === "string"
                ? item.channel
                : undefined;

          const genre =
            typeof item.genre === "string" && item.genre.trim()
              ? item.genre.trim()
              : "ambient";
          const focusScore = Math.max(0, Math.min(10, rawScore));
          const reason =
            typeof item.reason === "string" && item.reason.trim()
              ? item.reason.trim()
              : undefined;
          const bestFor =
            typeof item.bestFor === "string" && item.bestFor.trim()
              ? item.bestFor.trim()
              : "focus";

          const normalized: Record<string, unknown> = {
            videoId,
            title,
            ...(thumbnail !== undefined ? { thumbnail } : {}),
            ...(channel !== undefined ? { channel } : {}),
            genre,
            focusScore,
            ...(reason ? { reason } : {}),
            bestFor,
          };

          return normalized;
        })
        .filter((item): item is Record<string, unknown> => item !== null);

      if (validatedTracks.length === 0) {
        throw new Error('AI JSON did not contain any valid classified tracks');
      }

      if (cacheKey) {
        const classificationsToCache: CachedClassification[] = validatedTracks.map(
          (track) => ({
            videoId: track.videoId as string,
            genre: track.genre as string,
            focusScore: track.focusScore as number,
            ...(typeof track.reason === "string" ? { reason: track.reason } : {}),
            bestFor: track.bestFor as string,
          })
        );
        classifyCache.set(cacheKey, classificationsToCache);
      }

      return NextResponse.json({
        result: JSON.stringify(validatedTracks),
      });
    } catch (parseError) {
      console.error("Invalid JSON from AI:", parseError, {
        finishReason: completion.choices[0]?.finish_reason,
        responsePreview: cleanedText.slice(0, 200),
      });
      return NextResponse.json(
        {
          error: "Invalid JSON from AI",
          details: parseError instanceof Error ? parseError.message : "Could not parse AI response",
        },
        { status: 500 }
      );
    }
  } catch (error) {
    console.error("Classify API error:", error);
    
    let errorMessage = "Unknown error";
    let errorDetails = "";
    
    if (error instanceof Error) {
      errorMessage = error.message;
      errorDetails = error.stack || "";
    } else if (typeof error === "object" && error !== null) {
      errorMessage = JSON.stringify(error);
    }

    console.error("Full error details:", {
      message: errorMessage,
      details: errorDetails,
      type: typeof error,
    });

    return NextResponse.json(
      { 
        error: "Failed to classify tracks", 
        details: errorMessage,
        type: errorMessage.includes("401") ? "auth_error" : errorMessage.includes("429") ? "rate_limit" : "unknown",
      },
      { status: 500 }
    );
  }
}
