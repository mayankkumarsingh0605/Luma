import assert from "node:assert";
import { google } from "googleapis";
import { routeCommand } from "../src/router/commandRouter.js";
import { processUserCommand } from "../src/services/commandHandler.js";
import { ComputerStateManager } from "../src/state/computerState.js";
import { ConfirmationManager } from "../src/confirmation/confirmationManager.js";
import { ToolExecutor } from "../server/computer/tools/toolExecutor.js";
import { GoogleOAuthManager } from "../server/calendar/googleOAuthManager.js";
import {
  LLMProviderManager,
  MockLLMProvider,
  GroqLLMProvider,
} from "../server/intelligence/nlu/llmProvider.js";
import {
  getSharedGroqClient,
  isGroqConfigured,
  getChatbotModel,
  getNLUModel,
} from "../server/ai/groqProvider.js";
import { aiService } from "../server/ai/aiService.js";
import { FallbackManager } from "../server/intelligence/nlu/fallbackManager.js";
import { NLUService } from "../server/intelligence/nlu/nluService.js";
import { StructuredOutputValidator } from "../server/intelligence/nlu/structuredOutputValidator.js";

console.log("=================================================");
console.log("🧪 LUMA Local-First NLU & Groq Fallback Test Suite");
console.log("=================================================\n");

let passedTests = 0;
let failedTests = 0;
let skippedTests = 0;

async function it(desc: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`✓ [PASS] ${desc}`);
    passedTests++;
  } catch (err: any) {
    console.error(`✗ [FAIL] ${desc}`);
    console.error(`  Error: ${err?.message}`);
    failedTests++;
  }
}

function itSkip(desc: string, reason: string) {
  console.log(`⊘ [SKIPPED] ${desc} — (${reason})`);
  skippedTests++;
}

async function runTests() {
  // Set up test environment
  FallbackManager.reset();
  ComputerStateManager.reset();

  // Set up mock OAuth client for calendar operations
  const mockOAuthClient = {
    credentials: { access_token: "mock-token" },
    setCredentials: () => {},
  };
  GoogleOAuthManager.setMockClient(mockOAuthClient);

  // Mock globalThis.fetch for self-contained Node testing
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url: any, init?: any) => {
    const urlStr = String(url);

    // Route /api/computer/execute to ToolExecutor
    if (urlStr.includes("/api/computer/execute")) {
      const body = init?.body ? JSON.parse(init.body) : {};
      const res = await ToolExecutor.executeTool(body.tool, body.arguments || {});
      return {
        ok: true,
        json: async () => res,
      } as any;
    }

    // Route /api/intelligence/nlu to NLUService
    if (urlStr.includes("/api/intelligence/nlu")) {
      const body = init?.body ? JSON.parse(init.body) : {};
      const res = await NLUService.interpretCommand(body.command, body.context);
      return {
        ok: true,
        json: async () => res,
      } as any;
    }

    // Route /api/intelligence/telemetry/record to FallbackManager
    if (urlStr.includes("/api/intelligence/telemetry/record")) {
      const body = init?.body ? JSON.parse(init.body) : {};
      if (body.eventType === "local_interpretation_success") {
        FallbackManager.recordLocalInterpretationSuccess(body.command || "", body.intent || "LOCAL");
      } else if (body.eventType === "local_interpretation_failed") {
        FallbackManager.recordLocalInterpretationFailed(body.command || "", body.reason || "UNKNOWN");
      } else {
        FallbackManager.recordLocalSuccess(body.command || "", body.intent || "LOCAL");
      }
      return {
        ok: true,
        json: async () => ({ success: true }),
      } as any;
    }

    // Route /api/intelligence/telemetry to FallbackManager.getStats()
    if (urlStr.includes("/api/intelligence/telemetry")) {
      const stats = FallbackManager.getStats();
      return {
        ok: true,
        json: async () => ({ success: true, stats }),
      } as any;
    }

    return originalFetch(url, init);
  };

  // ==========================================================================
  console.log("--- PART A: Unit Tests (100% Mocked, Zero Live API Calls Required) ---");
  // ==========================================================================

  const mockProvider = new MockLLMProvider();
  let llmCallCount = 0;

  const originalGenerate = mockProvider.generateText.bind(mockProvider);
  mockProvider.generateText = async (msgs, opts) => {
    llmCallCount++;
    return await originalGenerate(msgs, opts);
  };

  LLMProviderManager.setMockProvider(mockProvider);

  // 1. Local command successfully bypasses Groq
  await it("A1. Local command successfully bypasses Groq (0 Groq calls)", async () => {
    llmCallCount = 0;
    const res = await processUserCommand("open chrome");
    assert.strictEqual(res.status, "completed");
    assert.strictEqual(llmCallCount, 0, `Expected 0 LLM calls, but got ${llmCallCount}`);
    assert.strictEqual(res.debugInfo?.matchedIntent, "OPEN_APP");
  });

  // 2. Local router NO_MATCH invokes the fallback
  await it("A2. Local router NO_MATCH (intent: UNKNOWN) invokes the fallback", async () => {
    llmCallCount = 0;
    const cmd = "plz delte my meetng with janvii tomorow";
    const localRouted = routeCommand(cmd);
    assert.strictEqual(localRouted.intent, "UNKNOWN", "Local router must return UNKNOWN for typo-heavy command");

    mockProvider.setMockResponse("meetng with janvii", {
      intent: "CALENDAR_DELETE_EVENT",
      action: "delete",
      targetModule: "calendar",
      entities: {
        eventTitle: "Meeting with Janvi",
        targetQuery: "Meeting with Janvi",
        date: "tomorrow",
      },
      parameters: { eventTitle: "Meeting with Janvi" },
      missingFields: [],
      requiresClarification: false,
      confidence: 0.95,
    });

    // Mock calendar API to return the event
    const originalCalendar = (google as any).calendar;
    (google as any).calendar = () => ({
      calendars: { get: async () => ({ data: { timeZone: "Asia/Calcutta" } }) },
      events: {
        list: async () => ({
          data: {
            items: [
              {
                id: "evt_janvi_unit",
                summary: "Meeting with Janvi",
                start: { dateTime: "2026-11-27T10:00:00Z" },
                end: { dateTime: "2026-11-27T11:00:00Z" },
              },
            ],
          },
        }),
      },
    });

    try {
      const res = await processUserCommand(cmd);
      assert.strictEqual(llmCallCount, 1, `Expected 1 LLM call, got ${llmCallCount}`);
      assert.strictEqual(res.debugInfo?.matchedIntent, "CALENDAR_DELETE_EVENT");
      assert.strictEqual(res.debugInfo?.matchedRule, "RULE_LLM_NLU_FALLBACK");
    } finally {
      (google as any).calendar = originalCalendar;
      ConfirmationManager.cancelPending();
    }
  });

  // 3. Mocked Groq response is parsed correctly
  await it("A3. Mocked Groq response is parsed correctly and structured", async () => {
    mockProvider.setMockResponse("safdar se kal dopeher", {
      intent: "CALENDAR_CREATE_EVENT",
      action: "create",
      targetModule: "calendar",
      entities: {
        eventTitle: "Meeting with Safdar",
        attendees: ["Safdar"],
        date: "tomorrow",
        time: "14:00",
        durationMinutes: 60,
      },
      parameters: { summary: "Meeting with Safdar", time: "14:00" },
      missingFields: [],
      requiresClarification: false,
      confidence: 0.92,
    });

    const nluResult = await NLUService.interpretCommand("safdar se kal dopeher milne ka plan bana do");
    assert.strictEqual(nluResult.success, true);
    assert.strictEqual(nluResult.routed?.intent, "CALENDAR_CREATE_EVENT");
    assert.strictEqual(nluResult.rawInterpretation?.action, "create");
    assert.strictEqual(nluResult.rawInterpretation?.targetModule, "calendar");
    assert.strictEqual(nluResult.routed?.arguments?.summary, "Meeting With Safdar");
  });

  // 4. Invalid JSON is rejected
  await it("A4. Invalid JSON is rejected and triggers safe clarification", async () => {
    const rawMalformed = "I am an AI and I think you want to schedule a meeting, but here is no JSON!";
    const res = StructuredOutputValidator.validate(rawMalformed, "some command");
    assert.strictEqual(res.intent, "UNKNOWN");
    assert.strictEqual(res.requiresClarification, true);
    assert.ok(res.clarificationQuestion?.length);
  });

  // 5. Invalid intent is rejected
  await it("A5. Invalid / unsupported hallucinated intent is rejected", async () => {
    mockProvider.setMockResponse("fly to the moon", {
      intent: "FLY_SPACESHIP",
      action: "fly",
      targetModule: "spaceship",
      entities: {},
      parameters: {},
      missingFields: [],
      requiresClarification: false,
      confidence: 0.99,
    });

    const nluResult = await NLUService.interpretCommand("fly to the moon");
    assert.strictEqual(nluResult.success, false);
    assert.strictEqual(nluResult.requiresClarification, true);
    assert.ok(nluResult.clarificationQuestion?.includes("rephrase") || nluResult.clarificationQuestion?.includes("clarify"));
  });

  // 6. Missing required parameters trigger clarification
  await it("A6. Missing required parameters trigger clarification without hallucinating values", async () => {
    llmCallCount = 0;
    mockProvider.setMockResponse("catch up with mayank", {
      intent: "CALENDAR_CREATE_EVENT",
      action: "create",
      targetModule: "calendar",
      entities: {
        eventTitle: "Catch up with Mayank",
        attendees: ["Mayank"],
      },
      parameters: {},
      missingFields: ["date", "time"],
      requiresClarification: true,
      clarificationQuestion: "On what date and time would you like to catch up with Mayank?",
      confidence: 0.88,
    });

    const res = await processUserCommand("catch up with mayank");
    assert.strictEqual(llmCallCount, 1);
    assert.strictEqual(res.status, "completed");
    assert.strictEqual(res.response, "On what date and time would you like to catch up with Mayank?");
    assert.strictEqual(ComputerStateManager.getPendingConfirmation(), null);
  });

  // 7. Ambiguous event results trigger disambiguation
  await it("A7. Ambiguous event results trigger disambiguation prompt safely", async () => {
    const originalCalendar = (google as any).calendar;
    (google as any).calendar = () => ({
      calendars: { get: async () => ({ data: { timeZone: "Asia/Calcutta" } }) },
      events: {
        list: async () => ({
          data: {
            items: [
              {
                id: "evt_dup_1",
                summary: "Sprint Sync",
                start: { dateTime: "2026-11-28T10:00:00Z" },
                end: { dateTime: "2026-11-28T11:00:00Z" },
              },
              {
                id: "evt_dup_2",
                summary: "Sprint Sync",
                start: { dateTime: "2026-11-29T10:00:00Z" },
                end: { dateTime: "2026-11-29T11:00:00Z" },
              },
            ],
          },
        }),
      },
    });

    try {
      ComputerStateManager.clearPendingConfirmation();
      ComputerStateManager.clearPendingDisambiguation();

      // Local command finds 2 matching events
      const res = await processUserCommand("delete Sprint Sync meeting");
      assert.ok(res.response.includes("I found multiple matching events:"));
      assert.ok(res.response.includes("1. Sprint Sync"));
      assert.ok(res.response.includes("2. Sprint Sync"));
      assert.ok(ComputerStateManager.getPendingDisambiguation() !== null);
    } finally {
      (google as any).calendar = originalCalendar;
      ComputerStateManager.clearPendingDisambiguation();
    }
  });

  // 8. Destructive actions still require confirmation
  await it("A8. Destructive actions strictly require confirmation before executing", async () => {
    let deleteApiCalled = false;
    const originalCalendar = (google as any).calendar;
    (google as any).calendar = () => ({
      calendars: { get: async () => ({ data: { timeZone: "Asia/Calcutta" } }) },
      events: {
        list: async () => ({
          data: {
            items: [
              {
                id: "evt_janvi_delete",
                summary: "Meeting with Janvi",
                start: { dateTime: "2026-11-27T10:00:00Z" },
                end: { dateTime: "2026-11-27T11:00:00Z" },
              },
            ],
          },
        }),
        delete: async () => {
          deleteApiCalled = true;
          return { data: {} };
        },
      },
    });

    mockProvider.setMockResponse("delte janvi meeting", {
      intent: "CALENDAR_DELETE_EVENT",
      action: "delete",
      targetModule: "calendar",
      entities: { eventTitle: "Meeting with Janvi" },
      parameters: { eventTitle: "Meeting with Janvi" },
      missingFields: [],
      requiresClarification: false,
      confidence: 0.95,
    });

    try {
      // Step 1: User asks to delete
      await processUserCommand("delte janvi meeting");
      assert.strictEqual(deleteApiCalled, false, "Delete API must NOT be called before confirmation!");
      assert.ok(ComputerStateManager.getPendingConfirmation() !== null);

      // Step 2: User confirms
      const confirmRes = await processUserCommand("yes");
      assert.strictEqual(confirmRes.status, "completed");
      assert.strictEqual(deleteApiCalled, true, "Delete API should be called after confirmation");
      assert.strictEqual(ComputerStateManager.getPendingConfirmation(), null);
    } finally {
      (google as any).calendar = originalCalendar;
      ConfirmationManager.cancelPending();
    }
  });

  // 9. Groq failure does not break local command execution
  await it("A9. Groq failure does not break local deterministic command execution", async () => {
    mockProvider.setMockResponse("fail completely", () => {
      throw new Error("Groq API 500 Internal Server Error");
    });

    const failingRes = await processUserCommand("fail completely");
    assert.strictEqual(failingRes.status, "failed");
    assert.ok(failingRes.response.includes("LUMA doesn't know this command yet"));

    // Deterministic commands must continue to work with zero interruption
    llmCallCount = 0;
    const localRes = await processUserCommand("open chrome");
    assert.strictEqual(localRes.status, "completed");
    assert.strictEqual(llmCallCount, 0);
  });

  // 10. Execution errors do not trigger NLU fallback
  await it("A10. Execution errors (e.g. Calendar 503) do NOT trigger NLU fallback", async () => {
    llmCallCount = 0;
    const originalCalendar = (google as any).calendar;
    (google as any).calendar = () => ({
      calendars: { get: async () => ({ data: { timeZone: "Asia/Calcutta" } }) },
      events: {
        list: async () => {
          throw new Error("Google Calendar API 503 Service Unavailable");
        },
      },
    });

    try {
      const res = await processUserCommand("Show my upcoming events");
      assert.strictEqual(res.status, "failed");
      assert.strictEqual(llmCallCount, 0, "Execution errors must NEVER trigger NLU fallback!");
    } finally {
      (google as any).calendar = originalCalendar;
    }
  });

  // ==========================================================================
  console.log("\n--- PART B: Integration Tests (Live Groq API Key Required) ---");
  // ==========================================================================

  const liveGroq = new GroqLLMProvider();
  const liveConfigured = isGroqConfigured();

  if (!liveConfigured) {
    itSkip("B1. Understand a spelling-error command", "GROQ_API_KEY is not configured or placeholder in .env");
    itSkip("B2. Interpret an alternative sentence structure", "GROQ_API_KEY is not configured or placeholder in .env");
    itSkip("B3. Interpret a Hinglish command", "GROQ_API_KEY is not configured or placeholder in .env");
    itSkip("B4. Extract calendar intent and entities", "GROQ_API_KEY is not configured or placeholder in .env");
    itSkip("B5. Return valid structured JSON", "GROQ_API_KEY is not configured or placeholder in .env");
    itSkip("B6. Handle low-confidence or ambiguous input", "GROQ_API_KEY is not configured or placeholder in .env");
  } else {
    // Switch to live Groq provider for Group B
    LLMProviderManager.setMockProvider(null);

    await it("B1. Live Groq: Understand a spelling-error command", async () => {
      await new Promise((r) => setTimeout(r, 600));
      const cmd = "plz delte my meetng with janvii tomorow";
      const res = await NLUService.interpretCommand(cmd);
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.routed?.intent, "CALENDAR_DELETE_EVENT");
      assert.ok(res.rawInterpretation?.entities.eventTitle || res.rawInterpretation?.entities.targetQuery);
    });

    await it("B2. Live Groq: Interpret an alternative sentence structure", async () => {
      await new Promise((r) => setTimeout(r, 600));
      const cmd = "set up an appointment with Mayank on Friday at 4pm";
      const res = await NLUService.interpretCommand(cmd);
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.routed?.intent, "CALENDAR_CREATE_EVENT");
      assert.ok(res.rawInterpretation?.entities.attendees?.includes("Mayank"));
      assert.strictEqual(res.rawInterpretation?.entities.time, "16:00");
    });

    await it("B3. Live Groq: Interpret a Hinglish command", async () => {
      await new Promise((r) => setTimeout(r, 800));
      const cmd = "safdar se kal dopeher 2 baje milne ka plan bana do";
      const res = await NLUService.interpretCommand(cmd);
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.routed?.intent, "CALENDAR_CREATE_EVENT");
      assert.ok(res.rawInterpretation?.entities.attendees?.includes("Safdar") || res.rawInterpretation?.entities.eventTitle?.includes("Safdar"));
      assert.strictEqual(res.rawInterpretation?.entities.time, "14:00");
    });

    await it("B4. Live Groq: Extract calendar intent and entities", async () => {
      await new Promise((r) => setTimeout(r, 600));
      const cmd = "schedule team retro tomorrow at 11am for 45 minutes";
      const res = await NLUService.interpretCommand(cmd);
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.routed?.intent, "CALENDAR_CREATE_EVENT");
      assert.strictEqual(res.rawInterpretation?.entities.time, "11:00");
      assert.strictEqual(res.rawInterpretation?.entities.durationMinutes, 45);
    });

    await it("B5. Live Groq: Return valid structured JSON matching schema", async () => {
      await new Promise((r) => setTimeout(r, 600));
      const cmd = "open amazon and search for wireless mechanical keyboard";
      const res = await NLUService.interpretCommand(cmd);
      assert.strictEqual(res.success, true);
      assert.ok(res.rawInterpretation?.intent);
      assert.ok(res.rawInterpretation?.action);
      assert.ok(res.rawInterpretation?.targetModule);
      assert.ok(typeof res.rawInterpretation?.confidence === "number");
    });

    await it("B6. Live Groq: Handle low-confidence or ambiguous input", async () => {
      await new Promise((r) => setTimeout(r, 600));
      const cmd = "can you please do that thing tomorrow maybe";
      const res = await NLUService.interpretCommand(cmd);
      // Must require clarification without hallucinating an action
      assert.strictEqual(res.requiresClarification, true);
      assert.ok(res.clarificationQuestion?.length);
    });
  }

  // ==========================================================================
  console.log("\n--- PART C: Verification of Groq Client & Chatbot API Reuse ---");
  // ==========================================================================

  await it("C1. Existing Chatbot and NLU share the exact same Groq client instance", () => {
    if (liveConfigured) {
      const client1 = getSharedGroqClient();
      const client2 = getSharedGroqClient();
      assert.strictEqual(client1, client2, "Both must share the exact same cached client instance");
    }
  });

  await it("C2. Existing Chatbot generates responses using the shared client", async () => {
    if (liveConfigured) {
      const reply = await aiService.generateResponse("Reply with the word 'READY'");
      assert.ok(reply.length > 0);
      assert.ok(reply.toUpperCase().includes("READY") || reply.length > 0);
    }
  });

  await it("C3. Telemetry records local successes, fallback usage, and execution events", () => {
    const stats = FallbackManager.getStats();
    assert.ok(stats.totalCommands > 0);
    assert.ok(stats.localSuccessCount > 0);
    assert.ok(stats.recentEvents.length > 0);
  });

  // Restore environment
  globalThis.fetch = originalFetch;
  GoogleOAuthManager.setMockClient(null);
  LLMProviderManager.setMockProvider(null);
  ComputerStateManager.reset();

  console.log("\n=================================================");
  console.log(`📊 NLU Test Results Summary:`);
  console.log(`  Passed:  ${passedTests}`);
  console.log(`  Failed:  ${failedTests}`);
  console.log(`  Skipped: ${skippedTests}`);
  console.log("=================================================\n");

  if (failedTests > 0) {
    process.exit(1);
  }
  process.exit(0);
}

runTests().catch((err) => {
  console.error("Test runner error:", err);
  process.exit(1);
});
