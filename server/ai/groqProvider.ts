import Groq from "groq-sdk";
import dotenv from "dotenv";

let cachedGroqClient: Groq | null = null;
let cachedApiKey: string | null = null;

/**
 * Returns the sanitized Groq API key from environment variables.
 * Never logs or exposes the key value.
 */
export function getGroqApiKey(): string | undefined {
  dotenv.config({ override: true });
  let key = process.env.GROQ_API_KEY;
  if (key) {
    key = key.trim().replace(/^["']|["']$/g, "");
  }
  return key;
}

/**
 * Checks if a valid, non-placeholder Groq API key is present.
 */
export function isGroqConfigured(): boolean {
  const key = getGroqApiKey();
  return Boolean(key && key !== "your_groq_api_key_here" && key.length > 0);
}

/**
 * Returns the configured chatbot model (defaults to openai/gpt-oss-120b).
 */
export function getChatbotModel(): string {
  return process.env.GROQ_MODEL?.trim() || "openai/gpt-oss-120b";
}

/**
 * Returns the configured NLU model (defaults to GROQ_NLU_MODEL or GROQ_MODEL or openai/gpt-oss-120b).
 */
export function getNLUModel(): string {
  return (
    process.env.GROQ_NLU_MODEL?.trim() ||
    process.env.GROQ_MODEL?.trim() ||
    "openai/gpt-oss-120b"
  );
}

/**
 * Returns the shared singleton Groq client instance.
 * Reuses the existing client across chatbot and NLU fallback without duplicate initialization.
 */
export function getSharedGroqClient(): Groq {
  const apiKey = getGroqApiKey();
  if (!apiKey || apiKey === "your_groq_api_key_here") {
    throw new Error("GROQ_API_KEY is not set or is using placeholder value in .env.");
  }

  if (!cachedGroqClient || cachedApiKey !== apiKey) {
    cachedApiKey = apiKey;
    cachedGroqClient = new Groq({ apiKey });
  }

  return cachedGroqClient;
}

export class GroqProvider {
  /**
   * Generates a text response for the given user message using the shared Groq client.
   */
  async generateText(message: string): Promise<string> {
    const groq = getSharedGroqClient();
    const modelName = getChatbotModel();

    try {
      const completion = await groq.chat.completions.create({
        messages: [
          {
            role: "system",
            content: "You are Luma, a helpful, friendly, and concise personal AI assistant.",
          },
          {
            role: "user",
            content: message,
          },
        ],
        model: modelName,
      });

      const responseText = completion.choices[0]?.message?.content;

      if (!responseText) {
        throw new Error("Received empty response from Groq API.");
      }

      return responseText;
    } catch (error: unknown) {
      console.error("[GroqProvider Error]:", error);
      throw error;
    }
  }
}
