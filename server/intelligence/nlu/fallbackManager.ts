/**
 * LUMA Fallback Manager & Telemetry
 *
 * Coordinates when to trigger LLM fallback vs preserving local deterministic routing,
 * and maintains telemetry on local successes, fallback usage, latency, and tokens.
 */

export type TelemetryEventType =
  | "local_interpretation_success"
  | "local_interpretation_failed"
  | "groq_fallback_invoked"
  | "groq_response_received"
  | "structured_validation_success"
  | "structured_validation_rejected"
  | "clarification_required"
  | "tool_execution_started"
  | "tool_execution_completed"
  | "tool_execution_failed";

export interface TelemetryEvent {
  timestamp: string;
  eventType?: TelemetryEventType;
  command: string;
  provider?: string;
  localIntent?: string;
  resolvedIntent?: string;
  mode?: "LOCAL" | "FALLBACK";
  status?: "success" | "clarification" | "failed";
  durationMs: number;
  tokensUsed?: number;
  model?: string;
  reason?: string;
  tool?: string;
  details?: string;
}

export interface TelemetryStats {
  totalCommands: number;
  localSuccessCount: number;
  localSuccessRate: string;
  fallbackInvokedCount: number;
  fallbackSuccessCount: number;
  fallbackClarificationCount: number;
  fallbackFailureCount: number;
  totalTokensUsed: number;
  averageFallbackDurationMs: number;
  recentEvents: TelemetryEvent[];
}

export class FallbackManager {
  private static localSuccessCount = 0;
  private static localFailureCount = 0;
  private static fallbackInvokedCount = 0;
  private static fallbackSuccessCount = 0;
  private static fallbackClarificationCount = 0;
  private static fallbackFailureCount = 0;
  private static totalTokensUsed = 0;
  private static totalFallbackDurationMs = 0;
  private static recentEvents: TelemetryEvent[] = [];
  private static MAX_EVENTS = 50;

  /**
   * Determines whether LLM NLU fallback should be invoked for a command.
   */
  static shouldTriggerFallback(
    routed: { intent: string; validationError?: string; matchedRule?: string },
    rawCommand: string
  ): { shouldTrigger: boolean; reason: string } {
    const text = (rawCommand || "").trim();

    // 1. Empty command
    if (!text) {
      return { shouldTrigger: false, reason: "Empty command." };
    }

    // 2. Confirmation, Cancellation, and Disambiguation responses are strictly local state gates
    if (
      routed.intent === "CONFIRM_ACTION" ||
      routed.intent === "CANCEL_ACTION" ||
      routed.intent === "CALENDAR_DISAMBIGUATION_SELECT"
    ) {
      return { shouldTrigger: false, reason: "Stateful confirmation or disambiguation action." };
    }

    // 3. Local deterministic intent matched confidently without validation error
    if (routed.intent !== "UNKNOWN" && !routed.validationError) {
      return {
        shouldTrigger: false,
        reason: `Local deterministic intent '${routed.intent}' matched with rule '${routed.matchedRule}'.`,
      };
    }

    // 4. Local router returned UNKNOWN
    if (routed.intent === "UNKNOWN") {
      return {
        shouldTrigger: true,
        reason: "Local deterministic router returned UNKNOWN intent.",
      };
    }

    // 5. Validation error on recognized intent where LLM might help extract missing/complex parameters
    if (routed.validationError) {
      return {
        shouldTrigger: true,
        reason: `Local validation error: ${routed.validationError}`,
      };
    }

    return { shouldTrigger: false, reason: "Default to local handling." };
  }

  /**
   * 1. Records a local deterministic routing success. Zero LLM API calls generated.
   */
  static recordLocalSuccess(command: string, intent: string, durationMs: number = 0): void {
    this.localSuccessCount++;
    this.pushEvent({
      timestamp: new Date().toISOString(),
      eventType: "local_interpretation_success",
      command,
      localIntent: intent,
      resolvedIntent: intent,
      mode: "LOCAL",
      status: "success",
      durationMs,
    });
  }

  static recordLocalInterpretationSuccess(command: string, intent: string, durationMs: number = 0): void {
    this.recordLocalSuccess(command, intent, durationMs);
  }

  /**
   * 2. Records a local deterministic routing failure.
   */
  static recordLocalFailure(command: string, reason: string): void {
    this.localFailureCount++;
    this.pushEvent({
      timestamp: new Date().toISOString(),
      eventType: "local_interpretation_failed",
      command,
      reason,
      mode: "LOCAL",
      status: "failed",
      durationMs: 0,
    });
  }

  static recordLocalInterpretationFailed(command: string, reason: string): void {
    this.recordLocalFailure(command, reason);
  }

  /**
   * 3. Records fallback invocation.
   */
  static recordFallbackInvoked(command: string, provider: string, model: string): void {
    this.fallbackInvokedCount++;
    this.pushEvent({
      timestamp: new Date().toISOString(),
      eventType: "groq_fallback_invoked",
      command,
      provider,
      model,
      mode: "FALLBACK",
      durationMs: 0,
    });
  }

  static recordGroqFallbackInvoked(command: string, model: string): void {
    this.recordFallbackInvoked(command, "groq", model);
  }

  /**
   * 4. Records Groq response received.
   */
  static recordGroqResponseReceived(command: string, durationMs: number, tokensUsed: number = 0, model: string = "groq"): void {
    this.pushEvent({
      timestamp: new Date().toISOString(),
      eventType: "groq_response_received",
      command,
      durationMs,
      tokensUsed,
      model,
      mode: "FALLBACK",
    });
  }

  /**
   * 5. Records structured response validation success.
   */
  static recordStructuredValidationSuccess(command: string, intent: string): void {
    this.pushEvent({
      timestamp: new Date().toISOString(),
      eventType: "structured_validation_success",
      command,
      resolvedIntent: intent,
      mode: "FALLBACK",
      status: "success",
      durationMs: 0,
    });
  }

  /**
   * 6. Records structured response rejected.
   */
  static recordStructuredValidationRejected(command: string, reason: string): void {
    this.pushEvent({
      timestamp: new Date().toISOString(),
      eventType: "structured_validation_rejected",
      command,
      reason,
      mode: "FALLBACK",
      status: "failed",
      durationMs: 0,
    });
  }

  /**
   * 7. Records clarification required.
   */
  static recordClarificationRequired(command: string, question: string): void {
    this.pushEvent({
      timestamp: new Date().toISOString(),
      eventType: "clarification_required",
      command,
      details: question,
      mode: "FALLBACK",
      status: "clarification",
      durationMs: 0,
    });
  }

  /**
   * 8. Records tool execution started.
   */
  static recordToolExecutionStarted(tool: string, commandId?: string): void {
    this.pushEvent({
      timestamp: new Date().toISOString(),
      eventType: "tool_execution_started",
      command: commandId || "tool_call",
      tool,
      durationMs: 0,
    });
  }

  /**
   * 9. Records tool execution completed.
   */
  static recordToolExecutionCompleted(tool: string, durationMs: number = 0, commandId?: string): void {
    this.pushEvent({
      timestamp: new Date().toISOString(),
      eventType: "tool_execution_completed",
      command: commandId || "tool_call",
      tool,
      durationMs,
    });
  }

  /**
   * 10. Records tool execution failed.
   */
  static recordToolExecutionFailed(tool: string, error: string, commandId?: string): void {
    this.pushEvent({
      timestamp: new Date().toISOString(),
      eventType: "tool_execution_failed",
      command: commandId || "tool_call",
      tool,
      details: error,
      durationMs: 0,
    });
  }

  /**
   * Records completed fallback interpretation result.
   */
  static recordFallbackResult(
    command: string,
    resolvedIntent: string,
    status: "success" | "clarification" | "failed",
    durationMs: number,
    tokensUsed: number = 0,
    model: string = "unknown",
    reason?: string
  ): void {
    if (status === "success") this.fallbackSuccessCount++;
    else if (status === "clarification") this.fallbackClarificationCount++;
    else this.fallbackFailureCount++;

    this.totalTokensUsed += tokensUsed;
    this.totalFallbackDurationMs += durationMs;

    this.pushEvent({
      timestamp: new Date().toISOString(),
      command,
      localIntent: "UNKNOWN",
      resolvedIntent,
      mode: "FALLBACK",
      status,
      durationMs,
      tokensUsed,
      model,
      reason,
    });
  }

  private static pushEvent(event: TelemetryEvent): void {
    this.recentEvents.unshift(event);
    if (this.recentEvents.length > this.MAX_EVENTS) {
      this.recentEvents.pop();
    }
  }

  /**
   * Retrieves overall telemetry statistics.
   */
  static getStats(): TelemetryStats {
    const totalCommands = this.localSuccessCount + this.fallbackInvokedCount;
    const localRate = totalCommands > 0 ? `${((this.localSuccessCount / totalCommands) * 100).toFixed(1)}%` : "100.0%";
    const avgDuration =
      this.fallbackInvokedCount > 0
        ? Math.round(this.totalFallbackDurationMs / this.fallbackInvokedCount)
        : 0;

    return {
      totalCommands,
      localSuccessCount: this.localSuccessCount,
      localSuccessRate: localRate,
      fallbackInvokedCount: this.fallbackInvokedCount,
      fallbackSuccessCount: this.fallbackSuccessCount,
      fallbackClarificationCount: this.fallbackClarificationCount,
      fallbackFailureCount: this.fallbackFailureCount,
      totalTokensUsed: this.totalTokensUsed,
      averageFallbackDurationMs: avgDuration,
      recentEvents: [...this.recentEvents],
    };
  }

  /**
   * Resets all telemetry counters.
   */
  static reset(): void {
    this.localSuccessCount = 0;
    this.localFailureCount = 0;
    this.fallbackInvokedCount = 0;
    this.fallbackSuccessCount = 0;
    this.fallbackClarificationCount = 0;
    this.fallbackFailureCount = 0;
    this.totalTokensUsed = 0;
    this.totalFallbackDurationMs = 0;
    this.recentEvents = [];
  }
}
