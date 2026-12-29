import {
  getSharedGroqClient,
  getNLUModel,
  isGroqConfigured,
} from "../../ai/groqProvider.js";

/**
 * LUMA LLM Provider Interface & Implementations
 *
 * Provides a provider-independent contract for natural language understanding (NLU),
 * token/cost tracking, timeout handling, retries with limits, and privacy filtering.
 */

export interface LLMMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LLMRequestOptions {
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  responseFormat?: "json" | "text";
}

export interface LLMResponse {
  content: string;
  tokenUsage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
  durationMs: number;
  provider: string;
  model: string;
}

export interface ILLMProvider {
  name: string;
  isAvailable(): boolean;
  generateText(messages: LLMMessage[], options?: LLMRequestOptions): Promise<LLMResponse>;
}

/**
 * Filters sensitive data (credit cards, passwords, access keys) from text before sending to LLM.
 */
export function sanitizePromptForPrivacy(text: string): string {
  if (!text) return "";
  return text
    // Redact 13-19 digit credit card numbers
    .replace(/\b(?:\d[ -]*?){13,19}\b/g, "[REDACTED_CARD]")
    // Redact potential passwords/secrets in commands (e.g. password is X, pwd=X)
    .replace(/(?:password|passwd|pwd|secret|api_key|token)\s*[:=]\s*\S+/gi, "$1=[REDACTED]");
}

/**
 * Concrete Groq LLM Provider implementation.
 */
export class GroqLLMProvider implements ILLMProvider {
  name = "groq";

  isAvailable(): boolean {
    return isGroqConfigured();
  }

  async generateText(messages: LLMMessage[], options?: LLMRequestOptions): Promise<LLMResponse> {
    if (!this.isAvailable()) {
      throw new Error("GROQ_API_KEY is not configured or is using placeholder value in .env.");
    }

    const groq = getSharedGroqClient();
    const model = getNLUModel();
    const timeoutMs = options?.timeoutMs || 8000;
    const maxRetries = 1;

    // Sanitize user content for privacy
    const sanitizedMessages = messages.map((m) => ({
      role: m.role,
      content: m.role === "user" ? sanitizePromptForPrivacy(m.content) : m.content,
    }));

    let lastError: any = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const startTime = Date.now();
      try {
        const controller = new AbortController();
        const timeoutTimer = setTimeout(() => controller.abort(), timeoutMs);

        const requestPayload: any = {
          messages: sanitizedMessages,
          model,
          temperature: options?.temperature ?? 0.1,
          max_completion_tokens: options?.maxTokens ?? 1024,
        };

        if (options?.responseFormat === "json") {
          requestPayload.response_format = { type: "json_object" };
        }

        const completion = await groq.chat.completions.create(requestPayload, {
          signal: controller.signal,
        });

        clearTimeout(timeoutTimer);
        const durationMs = Date.now() - startTime;
        const content = completion.choices[0]?.message?.content || "";

        if (!content) {
          throw new Error("Received empty response from Groq API.");
        }

        return {
          content,
          tokenUsage: completion.usage
            ? {
                promptTokens: completion.usage.prompt_tokens || 0,
                completionTokens: completion.usage.completion_tokens || 0,
                totalTokens: completion.usage.total_tokens || 0,
              }
            : undefined,
          durationMs,
          provider: this.name,
          model,
        };
      } catch (err: any) {
        lastError = err;
        // Do not retry client auth/format errors
        if (err?.status === 401 || err?.status === 400) {
          break;
        }
        if (attempt < maxRetries) {
          // Brief backoff before 1 retry on network timeout/503
          await new Promise((r) => setTimeout(r, 400));
        }
      }
    }

    throw lastError || new Error("Failed to generate response from Groq API.");
  }
}

/**
 * Mock LLM Provider for self-contained, deterministic unit and regression testing.
 */
export class MockLLMProvider implements ILLMProvider {
  name = "mock";
  private customHandlers: Array<{
    matcher: (messages: LLMMessage[]) => boolean;
    response: string | ((messages: LLMMessage[]) => string);
  }> = [];

  isAvailable(): boolean {
    return true;
  }

  setMockResponse(
    pattern: string | RegExp,
    response: string | Record<string, any> | ((messages: LLMMessage[]) => string)
  ): void {
    const respStr = typeof response === "object" ? JSON.stringify(response) : response;
    this.customHandlers.unshift({
      matcher: (msgs) => {
        const userMsg = msgs.find((m) => m.role === "user")?.content || "";
        if (typeof pattern === "string") {
          return userMsg.toLowerCase().includes(pattern.toLowerCase());
        }
        return pattern.test(userMsg);
      },
      response: respStr,
    });
  }

  clearMocks(): void {
    this.customHandlers = [];
  }

  async generateText(messages: LLMMessage[], _options?: LLMRequestOptions): Promise<LLMResponse> {
    const startTime = Date.now();
    for (const h of this.customHandlers) {
      if (h.matcher(messages)) {
        const content = typeof h.response === "function" ? h.response(messages) : h.response;
        return {
          content,
          durationMs: Date.now() - startTime,
          provider: this.name,
          model: "mock-model",
          tokenUsage: { promptTokens: 30, completionTokens: 25, totalTokens: 55 },
        };
      }
    }

    // Default mock response when no specific matcher matches
    return {
      content: JSON.stringify({
        intent: "UNKNOWN",
        category: "unknown",
        entities: {},
        missingFields: [],
        requiresClarification: true,
        clarificationQuestion: "Could you please rephrase what you'd like me to do?",
        confidence: 0.2,
      }),
      durationMs: Date.now() - startTime,
      provider: this.name,
      model: "mock-model",
      tokenUsage: { promptTokens: 20, completionTokens: 20, totalTokens: 40 },
    };
  }
}

/**
 * Provider Manager: Manages active provider and testing overrides.
 */
export class LLMProviderManager {
  private static activeMock: ILLMProvider | null = null;
  private static defaultProvider: ILLMProvider = new GroqLLMProvider();

  static getProvider(): ILLMProvider {
    if (this.activeMock) return this.activeMock;
    return this.defaultProvider;
  }

  static setMockProvider(provider: ILLMProvider | null): void {
    this.activeMock = provider;
  }

  static isAvailable(): boolean {
    return this.getProvider().isAvailable();
  }
}
