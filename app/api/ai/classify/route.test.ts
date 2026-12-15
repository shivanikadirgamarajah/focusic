import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("POST /api/ai/classify", () => {
  const originalGroqApiKey = process.env.GROQ_API_KEY;

  beforeEach(() => {
    delete process.env.GROQ_API_KEY;
    vi.resetModules();
  });

  afterEach(() => {
    vi.doUnmock("groq-sdk");
    vi.restoreAllMocks();
    if (originalGroqApiKey === undefined) {
      delete process.env.GROQ_API_KEY;
    } else {
      process.env.GROQ_API_KEY = originalGroqApiKey;
    }
  });

  it("imports cleanly when GROQ_API_KEY is unset and validates tracks input", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { POST } = await import("./route");

    const response = await POST(
      new Request("http://localhost/api/ai/classify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tracks: [], mood: "coding" }),
      })
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Invalid tracks input",
    });
    expect(consoleErrorSpy).toHaveBeenCalled();
  });

  it("returns 500 with auth_error when GROQ_API_KEY is missing or blank", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { POST } = await import("./route");

    const samplePayload = {
      mood: "deep work",
      tracks: [
        {
          videoId: "abc123",
          title: "Ambient Study Mix",
          thumbnail: "https://example.com/thumb.jpg",
          channel: "Focus Channel",
        },
      ],
    };

    const missingResponse = await POST(
      new Request("http://localhost/api/ai/classify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(samplePayload),
      })
    );

    expect(missingResponse.status).toBe(500);
    await expect(missingResponse.json()).resolves.toEqual({
      error: "Groq API key is not configured",
      details: "GROQ_API_KEY environment variable is missing",
      type: "auth_error",
    });

    process.env.GROQ_API_KEY = "   ";
    const blankResponse = await POST(
      new Request("http://localhost/api/ai/classify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(samplePayload),
      })
    );

    expect(blankResponse.status).toBe(500);
    await expect(blankResponse.json()).resolves.toEqual({
      error: "Groq API key is not configured",
      details: "GROQ_API_KEY environment variable is missing",
      type: "auth_error",
    });
    expect(consoleErrorSpy).toHaveBeenCalledWith("GROQ_API_KEY is not set");
  });

  it("lazily instantiates Groq inside POST when GROQ_API_KEY is configured", async () => {
    const createMock = vi.fn().mockResolvedValue({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              tracks: [
                {
                  videoId: "abc123",
                  title: "Ambient Study Mix",
                  thumbnail: "https://example.com/thumb.jpg",
                  channel: "Focus Channel",
                  genre: "ambient",
                  focusScore: 9,
                  reason: "Steady instrumental ambience for deep work.",
                  bestFor: "deep work",
                },
              ],
            }),
          },
        },
      ],
    });
    const ctorMock = vi.fn();

    vi.doMock("groq-sdk", () => ({
      default: class MockGroq {
        chat = { completions: { create: createMock } };
        constructor(options: { apiKey: string }) {
          ctorMock(options);
        }
      },
    }));

    const { POST } = await import("./route");
    expect(ctorMock).not.toHaveBeenCalled();

    process.env.GROQ_API_KEY = "  test-groq-key  ";

    const response = await POST(
      new Request("http://localhost/api/ai/classify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mood: "deep work",
          tracks: [
            {
              videoId: "abc123",
              title: "Ambient Study Mix",
              thumbnail: "https://example.com/thumb.jpg",
              channel: "Focus Channel",
            },
          ],
        }),
      })
    );

    expect(ctorMock).toHaveBeenCalledTimes(1);
    expect(ctorMock).toHaveBeenCalledWith({ apiKey: "test-groq-key" });
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(200);

    const body = (await response.json()) as { result: string };
    expect(JSON.parse(body.result)).toEqual([
      {
        videoId: "abc123",
        title: "Ambient Study Mix",
        thumbnail: "https://example.com/thumb.jpg",
        channel: "Focus Channel",
        genre: "ambient",
        focusScore: 9,
        reason: "Steady instrumental ambience for deep work.",
        bestFor: "deep work",
      },
    ]);
  });

  it("normalizes string focusScore, preserves input metadata, and drops hallucinated videoIds", async () => {
    const createMock = vi.fn().mockResolvedValue({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              tracks: [
                {
                  videoId: "abc123",
                  title: "Mutated Title",
                  thumbnail: "https://evil.example/thumb.jpg",
                  channel: "Mutated Channel",
                  genre: "lofi",
                  focusScore: "8.5",
                  reason: "Calm instrumental beats.",
                  bestFor: "coding",
                },
                {
                  videoId: "hallucinated-id",
                  title: "Fake Track",
                  focusScore: 9,
                },
              ],
            }),
          },
        },
      ],
    });

    vi.doMock("groq-sdk", () => ({
      default: class MockGroq {
        chat = { completions: { create: createMock } };
      },
    }));

    const { POST } = await import("./route");
    process.env.GROQ_API_KEY = "test-groq-key";

    const response = await POST(
      new Request("http://localhost/api/ai/classify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mood: "coding",
          tracks: [
            {
              videoId: "abc123",
              title: "Original Title",
              thumbnail: "https://example.com/original.jpg",
              channel: "Original Channel",
            },
          ],
        }),
      })
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as { result: string };
    expect(JSON.parse(body.result)).toEqual([
      {
        videoId: "abc123",
        title: "Original Title",
        thumbnail: "https://example.com/original.jpg",
        channel: "Original Channel",
        genre: "lofi",
        focusScore: 8.5,
        reason: "Calm instrumental beats.",
        bestFor: "coding",
      },
    ]);
  });
});
