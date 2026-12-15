import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DEFAULT_RECOMMENDATIONS =
  "ambient focus music, lofi beats, study music, background music";

describe("POST /api/ai/recommend", () => {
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

  it("imports cleanly and returns default recommendations when no personalization data exists and GROQ_API_KEY is unset", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { POST } = await import("./route");

    const response = await POST(
      new Request("http://localhost/api/ai/recommend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      })
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      recommendations: DEFAULT_RECOMMENDATIONS,
    });
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it("falls back to default recommendations when personalization data exists but GROQ_API_KEY is missing or blank", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { POST } = await import("./route");

    const personalizedPayload = {
      searchHistory: ["lofi coding beats"],
      userPreferences: { workType: "Coding", focusLength: 50, breakLength: 10 },
    };

    const missingResponse = await POST(
      new Request("http://localhost/api/ai/recommend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(personalizedPayload),
      })
    );

    expect(missingResponse.status).toBe(200);
    await expect(missingResponse.json()).resolves.toEqual({
      recommendations: DEFAULT_RECOMMENDATIONS,
    });

    process.env.GROQ_API_KEY = "   ";
    const blankResponse = await POST(
      new Request("http://localhost/api/ai/recommend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(personalizedPayload),
      })
    );

    expect(blankResponse.status).toBe(200);
    await expect(blankResponse.json()).resolves.toEqual({
      recommendations: DEFAULT_RECOMMENDATIONS,
    });
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "GROQ_API_KEY is not set; using default recommendations"
    );
  });

  it("lazily instantiates Groq inside POST when GROQ_API_KEY is configured", async () => {
    const createMock = vi.fn().mockResolvedValue({
      choices: [
        {
          message: {
            content: JSON.stringify({
              recommendations:
                "ambient piano for coding, instrumental lofi study beats, minimal synth focus",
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
      new Request("http://localhost/api/ai/recommend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          searchHistory: ["lofi coding beats"],
          userPreferences: { workType: "Coding", focusLength: 50 },
        }),
      })
    );

    expect(ctorMock).toHaveBeenCalledTimes(1);
    expect(ctorMock).toHaveBeenCalledWith({ apiKey: "test-groq-key" });
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(createMock.mock.calls[0]?.[0]).toMatchObject({
      reasoning_effort: "low",
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      recommendations:
        "ambient piano for coding, instrumental lofi study beats, minimal synth focus",
    });

    // Repeat request with identical personalization data should hit cache
    const cachedResponse = await POST(
      new Request("http://localhost/api/ai/recommend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          searchHistory: ["lofi coding beats"],
          userPreferences: { workType: "Coding", focusLength: 50 },
        }),
      })
    );
    expect(cachedResponse.status).toBe(200);
    expect(createMock).toHaveBeenCalledTimes(1);
  });
});
