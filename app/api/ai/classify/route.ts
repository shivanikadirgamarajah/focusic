import Groq from "groq-sdk";
import { NextResponse } from "next/server";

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

    const groq = new Groq({ apiKey });

    const prompt = `
You are an AI music recommender for a focus timer app.

User mood/task: ${mood}

Classify these tracks:
${JSON.stringify(tracks, null, 2)}

Return a JSON object with a "tracks" array. Do not include markdown or extra text.
PRESERVE each track's videoId, title, thumbnail, and channel exactly.
Keep each reason concise (one short sentence) so the response is not unnecessarily long.

Format:
{
  "tracks": [
    {
      "videoId": "string",
      "title": "string",
      "thumbnail": "string",
      "channel": "string",
      "genre": "ambient | lofi | piano | synthwave | nature | drone | jazz | other",
      "focusScore": 8,
      "reason": "Good for focus because...",
      "bestFor": "coding | studying | reading | deep work | break"
    }
  ]
}
`;

    const completion = await groq.chat.completions.create({
      model: "openai/gpt-oss-20b",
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

      const inputByVideoId = new Map<string, Record<string, unknown>>();
      for (const item of tracks) {
        if (item && typeof item === "object" && !Array.isArray(item)) {
          const candidate = item as Record<string, unknown>;
          if (typeof candidate.videoId === "string" && candidate.videoId.trim()) {
            inputByVideoId.set(candidate.videoId, candidate);
          }
        }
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

          const normalized: Record<string, unknown> = {
            videoId,
            title,
            ...(thumbnail !== undefined ? { thumbnail } : {}),
            ...(channel !== undefined ? { channel } : {}),
            genre:
              typeof item.genre === "string" && item.genre.trim()
                ? item.genre.trim()
                : "ambient",
            focusScore: Math.max(0, Math.min(10, rawScore)),
            ...(typeof item.reason === "string" && item.reason.trim()
              ? { reason: item.reason.trim() }
              : {}),
            bestFor:
              typeof item.bestFor === "string" && item.bestFor.trim()
                ? item.bestFor.trim()
                : "focus",
          };

          return normalized;
        })
        .filter((item): item is Record<string, unknown> => item !== null);

      if (validatedTracks.length === 0) {
        throw new Error('AI JSON did not contain any valid classified tracks');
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
