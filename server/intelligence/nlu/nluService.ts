/**
 * LUMA Natural Language Understanding (NLU) Service
 *
 * Central service for LLM-backed command interpretation.
 * Coordinates LLM calls, output validation, entity normalization,
 * and translation into LUMA RoutedCommand structures for workflow execution.
 */

import { LLMProviderManager } from "./llmProvider.js";
import { IntentInterpreter } from "./intentInterpreter.js";
import { StructuredOutputValidator, type NLUInterpretationResult } from "./structuredOutputValidator.js";
import { EntityExtractor } from "./entityExtractor.js";
import { ContextResolver, type NLUContext } from "./contextResolver.js";
import { FallbackManager } from "./fallbackManager.js";

export interface NLUServiceResult {
  success: boolean;
  routed?: {
    rawCommand: string;
    normalizedCommand: string;
    intent: string;
    matchedRule: string;
    arguments: Record<string, any>;
    toolToExecute?: string;
    subCommands?: string[];
    validationError?: string;
  };
  requiresClarification?: boolean;
  clarificationQuestion?: string;
  rawInterpretation?: NLUInterpretationResult;
  fallbackAvailable?: boolean;
  telemetry?: {
    provider: string;
    model: string;
    durationMs: number;
    tokensUsed: number;
  };
  error?: string;
}

export class NLUService {
  /**
   * Interprets a user command using the configured LLM provider and returns
   * a validated RoutedCommand ready for WorkflowEngine execution.
   */
  static async interpretCommand(rawCommand: string, context?: NLUContext): Promise<NLUServiceResult> {
    const startTime = Date.now();
    const command = (rawCommand || "").trim();

    if (!command) {
      return {
        success: false,
        clarificationQuestion: "Please provide a command.",
      };
    }

    // 1. Resolve obvious pronoun/anaphora if context provides it
    const { resolvedCommand, anaphoraResolved } = ContextResolver.resolveAnaphora(command, context);
    const effectiveCommand = anaphoraResolved ? resolvedCommand : command;

    // 2. Check Provider Availability
    const provider = LLMProviderManager.getProvider();
    if (!provider.isAvailable()) {
      FallbackManager.recordLocalFailure(command, "LLM provider is not configured or unavailable.");
      return {
        success: false,
        fallbackAvailable: false,
        clarificationQuestion:
          "LUMA doesn't know this command yet. Try asking to open an app, search a website, or control media.",
      };
    }

    FallbackManager.recordGroqFallbackInvoked(command, provider.name);

    // 3. Build Prompt Messages
    const messages = IntentInterpreter.buildMessages(effectiveCommand, context);

    try {
      // 4. Invoke LLM Provider
      const llmResponse = await provider.generateText(messages, {
        temperature: 0.1,
        maxTokens: 1024,
        timeoutMs: 8000,
        responseFormat: "json",
      });

      const durationMs = Date.now() - startTime;
      const tokensUsed = llmResponse.tokenUsage?.totalTokens || 0;
      FallbackManager.recordGroqResponseReceived(command, durationMs, tokensUsed, llmResponse.model);

      // 5. Validate Structured Output
      const validationResult = StructuredOutputValidator.validate(llmResponse.content, effectiveCommand);

      if (validationResult.intent !== "UNKNOWN" && !validationResult.requiresClarification) {
        FallbackManager.recordStructuredValidationSuccess(command, validationResult.intent);
      } else {
        FallbackManager.recordStructuredValidationRejected(command, validationResult.clarificationQuestion || "Validation failed");
      }

      // 6. Normalize Entities
      const baseDate = context?.baseDate || new Date();
      validationResult.entities = EntityExtractor.processEntities(validationResult.entities, baseDate);

      // 7. Check if clarification is required
      if (validationResult.requiresClarification || validationResult.intent === "UNKNOWN") {
        FallbackManager.recordClarificationRequired(command, validationResult.clarificationQuestion || "Clarification required");
        FallbackManager.recordFallbackResult(
          command,
          validationResult.intent,
          "clarification",
          durationMs,
          tokensUsed,
          llmResponse.model,
          validationResult.clarificationQuestion
        );

        return {
          success: false,
          requiresClarification: true,
          clarificationQuestion:
            validationResult.clarificationQuestion ||
            "Could you please clarify what you'd like me to do?",
          rawInterpretation: validationResult,
          telemetry: {
            provider: provider.name,
            model: llmResponse.model,
            durationMs,
            tokensUsed,
          },
        };
      }

      // 8. Convert into validated RoutedCommand
      const routed = this.buildRoutedCommand(command, validationResult, context);

      FallbackManager.recordFallbackResult(
        command,
        validationResult.intent,
        "success",
        durationMs,
        tokensUsed,
        llmResponse.model
      );

      return {
        success: true,
        routed,
        rawInterpretation: validationResult,
        telemetry: {
          provider: provider.name,
          model: llmResponse.model,
          durationMs,
          tokensUsed,
        },
      };
    } catch (err: any) {
      const durationMs = Date.now() - startTime;
      FallbackManager.recordFallbackResult(
        command,
        "UNKNOWN",
        "failed",
        durationMs,
        0,
        provider.name,
        err?.message || "Execution error"
      );

      return {
        success: false,
        error: err?.message || "Failed to interpret command via intelligent assistant.",
        clarificationQuestion:
          "LUMA doesn't know this command yet. Try asking to open an app, search a website, or control media.",
      };
    }
  }

  /**
   * Converts validated NLU interpretation result into LUMA's canonical RoutedCommand schema.
   */
  private static buildRoutedCommand(
    rawCommand: string,
    result: NLUInterpretationResult,
    _context?: NLUContext
  ): NLUServiceResult["routed"] {
    const { intent, entities } = result;

    // A. Calendar Operations
    if (intent === "CALENDAR_DELETE_EVENT") {
      const targetQuery = entities.targetQuery || entities.eventTitle || "meeting";
      const summary = entities.eventTitle || targetQuery;
      return {
        rawCommand,
        normalizedCommand: `delete ${targetQuery}`,
        intent,
        matchedRule: "RULE_LLM_NLU_FALLBACK",
        arguments: {
          summary,
          targetQuery,
          date: entities.date,
          parsed: {
            action: "delete",
            summary,
            targetQuery,
            targetDate: entities.date,
            date: entities.date,
            time: entities.time,
            rawText: rawCommand,
          },
          llmInterpretation: result,
        },
        toolToExecute: "calendar_delete_event",
      };
    }

    if (intent === "CALENDAR_CREATE_EVENT") {
      const summary = entities.eventTitle || "Meeting";
      return {
        rawCommand,
        normalizedCommand: `create meeting ${summary}`,
        intent,
        matchedRule: "RULE_LLM_NLU_FALLBACK",
        arguments: {
          summary,
          date: entities.date,
          time: entities.time,
          parsed: {
            action: "create",
            summary,
            date: entities.date,
            time: entities.time,
            durationMinutes: entities.durationMinutes || 60,
            attendees: entities.attendees,
            location: entities.location,
            isAllDay: entities.isAllDay || false,
            missingFields: result.missingFields.length > 0 ? result.missingFields : undefined,
            rawText: rawCommand,
          },
          llmInterpretation: result,
        },
        toolToExecute: "calendar_create_event",
      };
    }

    if (intent === "CALENDAR_UPDATE_EVENT") {
      const targetQuery = entities.targetQuery || entities.eventTitle || "meeting";
      return {
        rawCommand,
        normalizedCommand: `update ${targetQuery}`,
        intent,
        matchedRule: "RULE_LLM_NLU_FALLBACK",
        arguments: {
          parsed: {
            action: "update",
            summary: entities.eventTitle || targetQuery,
            targetQuery,
            targetDate: entities.date,
            date: entities.date,
            time: entities.time,
            durationMinutes: entities.durationMinutes,
            location: entities.location,
            attendees: entities.attendees,
            rawText: rawCommand,
          },
          llmInterpretation: result,
        },
        toolToExecute: "calendar_update_event",
      };
    }

    if (intent === "CALENDAR_DUPLICATE_EVENT") {
      const targetQuery = entities.targetQuery || entities.eventTitle || "meeting";
      return {
        rawCommand,
        normalizedCommand: `duplicate ${targetQuery}`,
        intent,
        matchedRule: "RULE_LLM_NLU_FALLBACK",
        arguments: {
          parsed: {
            action: "duplicate",
            summary: targetQuery,
            targetQuery,
            date: entities.date,
            rawText: rawCommand,
          },
          llmInterpretation: result,
        },
        toolToExecute: "calendar_duplicate_event",
      };
    }

    if (intent === "CALENDAR_SEARCH_EVENTS") {
      const targetQuery = entities.targetQuery || entities.eventTitle || entities.searchQuery || "meeting";
      return {
        rawCommand,
        normalizedCommand: `search calendar for ${targetQuery}`,
        intent,
        matchedRule: "RULE_LLM_NLU_FALLBACK",
        arguments: {
          parsed: {
            action: "search",
            summary: targetQuery,
            targetQuery,
            date: entities.date,
            rawText: rawCommand,
          },
          llmInterpretation: result,
        },
        toolToExecute: "calendar_find_events",
      };
    }

    if (intent === "CALENDAR_CHECK_AVAILABILITY") {
      return {
        rawCommand,
        normalizedCommand: "check availability",
        intent,
        matchedRule: "RULE_LLM_NLU_FALLBACK",
        arguments: {
          parsed: {
            action: "availability",
            date: entities.date,
            time: entities.time,
            durationMinutes: entities.durationMinutes,
            rawText: rawCommand,
          },
          llmInterpretation: result,
        },
        toolToExecute: "calendar_check_conflicts",
      };
    }

    if (
      [
        "CALENDAR_LIST_UPCOMING",
        "CALENDAR_NEXT_MEETING",
        "CALENDAR_LIST_TODAY",
        "CALENDAR_LIST_TOMORROW",
        "CALENDAR_LIST_WEEK",
        "CALENDAR_TIMEZONE",
        "CALENDAR_AUTH_STATUS",
        "CALENDAR_AUTH_LOGOUT",
        "CALENDAR_AUTH_LOGIN",
      ].includes(intent)
    ) {
      return {
        rawCommand,
        normalizedCommand: rawCommand.toLowerCase(),
        intent,
        matchedRule: "RULE_LLM_NLU_FALLBACK",
        arguments: { llmInterpretation: result },
      };
    }

    // B. Application Operations
    if (intent === "OPEN_APP" || intent === "CLOSE_APP" || intent === "FOCUS_APP") {
      const appName = entities.appName || "app";
      return {
        rawCommand,
        normalizedCommand: `${intent.toLowerCase().replace("_app", "")} ${appName}`,
        intent,
        matchedRule: "RULE_LLM_NLU_FALLBACK",
        arguments: { appName },
        toolToExecute: intent === "OPEN_APP" ? "open_app" : intent === "CLOSE_APP" ? "close_app" : "focus_app",
      };
    }

    // C. Search Operations
    if (intent === "SEARCH_WEB" || intent === "SEARCH_PRODUCT" || intent === "SEARCH") {
      const query = entities.searchQuery || entities.targetQuery || "";
      const platform = entities.platform || (intent === "SEARCH_PRODUCT" ? "amazon" : "google");
      return {
        rawCommand,
        normalizedCommand: `search ${platform} for ${query}`,
        intent,
        matchedRule: "RULE_LLM_NLU_FALLBACK",
        arguments: { query, platform, site: platform },
        toolToExecute: "browser_search",
      };
    }

    // D. Website Navigation
    if (intent === "OPEN_WEBSITE") {
      const site = entities.url || entities.platform || "google";
      return {
        rawCommand,
        normalizedCommand: `open ${site}`,
        intent,
        matchedRule: "RULE_LLM_NLU_FALLBACK",
        arguments: { site, target: site, url: entities.url },
        toolToExecute: "browser_navigate",
      };
    }

    // E. Media Controls
    if (intent.endsWith("_MEDIA")) {
      const action = entities.mediaAction || intent.toLowerCase().replace("_media", "");
      return {
        rawCommand,
        normalizedCommand: action,
        intent,
        matchedRule: "RULE_LLM_NLU_FALLBACK",
        arguments: { action },
      };
    }

    // F. Compound Multi-Step Goals
    if (intent === "COMPOUND_GOAL" && entities.subCommands && entities.subCommands.length >= 2) {
      return {
        rawCommand,
        normalizedCommand: rawCommand,
        intent: "COMPOUND_GOAL",
        matchedRule: "RULE_LLM_NLU_FALLBACK",
        arguments: { subCommands: entities.subCommands },
        subCommands: entities.subCommands,
      };
    }

    // G. File Operations
    if (["OPEN_FOLDER", "CREATE_FOLDER", "OPEN_FILE", "DELETE"].includes(intent)) {
      return {
        rawCommand,
        normalizedCommand: rawCommand.toLowerCase(),
        intent,
        matchedRule: "RULE_LLM_NLU_FALLBACK",
        arguments: {
          path: entities.filePath || entities.folderPath,
          target: entities.filePath || entities.folderPath,
        },
        toolToExecute: intent === "DELETE" ? "delete_file" : undefined,
      };
    }

    // Default Fallback
    return {
      rawCommand,
      normalizedCommand: rawCommand.toLowerCase(),
      intent: "UNKNOWN",
      matchedRule: "RULE_LLM_NLU_FALLBACK",
      arguments: { llmInterpretation: result },
    };
  }
}
