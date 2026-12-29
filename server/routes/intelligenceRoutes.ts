import { Router, type Request, type Response } from "express";
import { NLUService } from "../intelligence/nlu/nluService.js";
import { FallbackManager } from "../intelligence/nlu/fallbackManager.js";

export const intelligenceRouter = Router();

/**
 * POST /api/intelligence/nlu
 * Interprets a natural language command using the LLM NLU service.
 */
intelligenceRouter.post("/nlu", async (req: Request, res: Response): Promise<void> => {
  try {
    const { command, context } = req.body;

    if (!command || typeof command !== "string" || !command.trim()) {
      res.status(400).json({ success: false, error: "Missing or invalid 'command' in request body." });
      return;
    }

    const result = await NLUService.interpretCommand(command, context);
    res.json(result);
  } catch (error: any) {
    console.error("[Intelligence NLU Error]:", error);
    res.status(500).json({
      success: false,
      error: error?.message || "Internal server error during NLU interpretation.",
    });
  }
});

/**
 * GET /api/intelligence/telemetry
 * Returns usage statistics: local routing success vs LLM fallback count, latency, tokens.
 */
intelligenceRouter.get("/telemetry", (_req: Request, res: Response): void => {
  try {
    const stats = FallbackManager.getStats();
    res.json({ success: true, stats });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error?.message || "Failed to retrieve telemetry stats." });
  }
});

/**
 * POST /api/intelligence/telemetry/record
 * Records a local deterministic routing success or telemetry event. Zero LLM calls generated on local success.
 */
intelligenceRouter.post("/telemetry/record", (req: Request, res: Response): void => {
  try {
    const { eventType, command, intent, durationMs, reason, tool, details } = req.body;
    if (eventType === "local_interpretation_success") {
      FallbackManager.recordLocalInterpretationSuccess(command || "", intent || "LOCAL", durationMs || 0);
    } else if (eventType === "local_interpretation_failed") {
      FallbackManager.recordLocalInterpretationFailed(command || "", reason || "UNKNOWN");
    } else if (eventType === "tool_execution_started") {
      FallbackManager.recordToolExecutionStarted(tool || "unknown_tool", command);
    } else if (eventType === "tool_execution_completed") {
      FallbackManager.recordToolExecutionCompleted(tool || "unknown_tool", durationMs || 0, command);
    } else if (eventType === "tool_execution_failed") {
      FallbackManager.recordToolExecutionFailed(tool || "unknown_tool", details || reason || "Failed", command);
    } else {
      FallbackManager.recordLocalSuccess(command || "", intent || "LOCAL", durationMs || 0);
    }
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error?.message || "Failed to record telemetry." });
  }
});

/**
 * POST /api/intelligence/telemetry/clear
 * Clears telemetry records.
 */
intelligenceRouter.post("/telemetry/clear", (_req: Request, res: Response): void => {
  try {
    FallbackManager.reset();
    res.json({ success: true, message: "Telemetry reset successfully." });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error?.message || "Failed to reset telemetry." });
  }
});
