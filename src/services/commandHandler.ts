import type { UserCommand, ActivityEvent, RouterDebugInfo } from "../types/command.js";
import { routeCommand } from "../router/commandRouter.js";
import { WorkflowEngine } from "../workflows/workflowEngine.js";
import type { WorkflowContext, WorkflowStatus } from "../workflows/types.js";
import { TaskPlanner } from "../agent/taskPlanner.js";
import { AgentExecutionLoop } from "../agent/agentExecutionLoop.js";
import { ComputerStateManager } from "../state/computerState.js";
import { AgentStateManager } from "../agent/agentStateManager.js";

/**
 * ============================================================================
 * LUMA Command Handler (General Desktop Agent)
 * ============================================================================
 *
 * Architecture Flow:
 *   User Command
 *        ↓
 *   Autonomous Agent Goal Check (Multi-step Browser / Complex Goal)
 *        ↓ [If Agent Goal]
 *   Task Planner (Decomposes into ordered TaskSteps)
 *        ↓
 *   Agent Execution Loop (Plan -> Act -> Observe -> Verify -> Next Step)
 *        ↓ [Otherwise]
 *   Normalizer & Compound Goal Router
 *        ↓
 *   Workflow Selection (Browser Search, Website, App, File, Media, System)
 *        ↓
 *   Existing Tool Executor & Bridge
 *        ↓
 *   Action Verifier & Single Safe Retry
 *        ↓
 *   Report Clean Result & Telemetry
 *
 * Zero external LLM calls for deterministic computer control.
 */

/**
 * Executes a memory tool via the canonical /api/computer/execute endpoint.
 */
async function executeMemoryTool(tool: string, args: Record<string, any> = {}): Promise<any> {
  try {
    const res = await fetch("/api/computer/execute", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tool, arguments: args }),
    });
    if (!res.ok) return null;
    const d = await res.json();
    return d.result !== undefined ? d.result : d;
  } catch {
    return null;
  }
}

/**
 * Invokes LLM NLU fallback via /api/intelligence/nlu endpoint or tool execution.
 */
async function requestNLUInterpretation(
  command: string,
  context?: Record<string, any>
): Promise<any> {
  const postBody = JSON.stringify({ command, context });
  try {
    const res = await fetch("/api/intelligence/nlu", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: postBody,
    });
    if (res.ok) {
      return await res.json();
    }
  } catch {
    // Non-fatal, fallback to tool below
  }

  // Fallback via /api/computer/execute tool 'nlu_interpret_command'
  try {
    const toolRes = await executeMemoryTool("nlu_interpret_command", { command, context });
    return toolRes;
  } catch {
    return null;
  }
}

export async function processUserCommand(
  text: string,
  onUpdate?: (updatedCommand: UserCommand) => void
): Promise<UserCommand> {
  // Reset task-specific context to ensure zero context leakage between commands
  ComputerStateManager.update({
    current_url: undefined,
    current_task: undefined,
    current_workflow: undefined,
    last_action: undefined,
    last_action_status: undefined,
  });
  AgentStateManager.reset();

  const commandId = `cmd_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const now = new Date();
  const timeString = now.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  const activities: ActivityEvent[] = [
    {
      id: `act_${Date.now()}_start`,
      timestamp: timeString,
      message: "Command received",
      status: "completed",
    },
  ];

  let currentCommand: UserCommand = {
    id: commandId,
    text,
    timestamp: timeString,
    status: "processing",
    response: "Understanding command...",
    activities: [...activities],
  };

  if (onUpdate) {
    onUpdate({ ...currentCommand });
  }

  // Retrieve compact context via memory_get_context tool
  const routedPre = routeCommand(text);
  let compactContext: any = null;
  try {
    compactContext = await executeMemoryTool("memory_get_context", {
      command: text,
      intent: routedPre.intent,
    });
  } catch {
    // Non-fatal
  }

  // 1. Check if user command is a multi-step autonomous agent goal
  if (TaskPlanner.isAgentGoal(text)) {
    let plan;
    try {
      plan = TaskPlanner.planTask(text, compactContext);
      const validation = TaskPlanner.validatePlan(plan);
      if (!validation.valid) {
        throw new Error(`Task plan validation failed: ${validation.error}`);
      }
    } catch (planErr: any) {
      currentCommand = {
        ...currentCommand,
        status: "failed",
        response: planErr?.message || "Could not generate a valid task plan.",
        error: planErr?.message,
      };
      if (onUpdate) onUpdate({ ...currentCommand });
      return currentCommand;
    }

    currentCommand = {
      ...currentCommand,
      response: `Executing autonomous plan: ${plan.goal}`,
      taskPlan: plan,
    };
    if (onUpdate) onUpdate({ ...currentCommand });

    // Save active task context
    try {
      await executeMemoryTool("memory_save_task_context", {
        taskId: plan.id,
        goal: plan.goal,
        currentStep: 1,
      });
    } catch {}

    // Real-time synchronization of step updates to UI
    const unsubscribe = AgentStateManager.subscribe((_state, updatedPlan) => {
      if (updatedPlan) {
        currentCommand = {
          ...currentCommand,
          response: updatedPlan.currentAction || currentCommand.response,
          taskPlan: { ...updatedPlan },
        };
        if (onUpdate) onUpdate({ ...currentCommand });
      }
    });

    try {
      const loopResult = await AgentExecutionLoop.run(plan);
      unsubscribe();

      // Archive task upon completion
      try {
        await executeMemoryTool("memory_archive_task_context", {
          taskId: plan.id,
        });
      } catch {}

      const finalPlan = loopResult.plan || AgentStateManager.getPlan() || plan;
      currentCommand = {
        ...currentCommand,
        status: loopResult.success ? "completed" : "failed",
        response: loopResult.message,
        taskPlan: finalPlan,
        error: loopResult.error,
      };
      if (onUpdate) onUpdate({ ...currentCommand });
      return currentCommand;
    } catch (loopErr: any) {
      unsubscribe();
      try {
        await executeMemoryTool("memory_archive_task_context", {
          taskId: plan.id,
        });
      } catch {}
      currentCommand = {
        ...currentCommand,
        status: "failed",
        response: loopErr?.message || "Autonomous execution encountered an error",
        error: loopErr?.message,
      };
      if (onUpdate) onUpdate({ ...currentCommand });
      return currentCommand;
    }
  }

  // 2. Otherwise route the command locally (Normalizer -> Intent Detection)
  let routed = routeCommand(text);

  // 2B. Stage 2 Intelligent NLU Fallback
  // Invoked ONLY when local deterministic understanding genuinely fails (UNKNOWN intent)
  // Recognized local intents with missing fields ask the user directly with 0 Groq calls.
  const isStateGate =
    routed.intent === "CONFIRM_ACTION" ||
    routed.intent === "CANCEL_ACTION" ||
    routed.intent === "CALENDAR_DISAMBIGUATION_SELECT";

  if (!isStateGate && routed.intent === "UNKNOWN") {
    try {
      fetch("/api/intelligence/telemetry/record", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventType: "local_interpretation_failed", command: text, reason: "UNKNOWN intent" }),
      }).catch(() => {});
    } catch {}

    activities.push({
      id: `act_${Date.now()}_nlu_start`,
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
      message: "Analyzing command with intelligent assistant...",
      status: "in-progress",
    });
    if (onUpdate) onUpdate({ ...currentCommand, activities: [...activities] });

    try {
      const nluResult = await requestNLUInterpretation(text, {
        activeApp: ComputerStateManager.getState().active_app,
        activeWindow: ComputerStateManager.getState().active_window,
        localRouted: routed,
      });

      if (nluResult && nluResult.success && nluResult.routed) {
        // Local understanding failed, but LLM NLU successfully interpreted and structured the command!
        routed = nluResult.routed;
        // Mark NLU activity completed
        const nluActIdx = activities.findIndex((a) => a.id.includes("nlu_start"));
        if (nluActIdx !== -1) {
          activities[nluActIdx] = {
            ...activities[nluActIdx],
            status: "completed",
            message: `Command interpreted via assistant (${routed.intent.toLowerCase().replace(/_/g, " ")})`,
          };
        }
      } else if (nluResult && nluResult.requiresClarification) {
        // NLU asks for user clarification (e.g. missing essential fields or ambiguous target)
        const clarTime = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
        activities.push({
          id: `act_${Date.now()}_clarify`,
          timestamp: clarTime,
          message: nluResult.clarificationQuestion || "Clarification required.",
          status: "completed",
        });

        currentCommand = {
          ...currentCommand,
          status: "completed",
          response: nluResult.clarificationQuestion || "Could you please clarify what you'd like me to do?",
          activities: [...activities],
          debugInfo: {
            rawCommand: text,
            normalizedCommand: text,
            matchedRule: "RULE_NLU_CLARIFICATION",
            matchedIntent: "UNKNOWN",
            arguments: {},
            result: "validation_failed",
          },
        };
        if (onUpdate) onUpdate({ ...currentCommand });
        return currentCommand;
      }
    } catch {
      // Graceful degradation: continue with local routed command
    }
  }

  // 2C. Telemetry: Record local deterministic success (0 LLM calls generated)
  if (!isStateGate && routed.intent !== "UNKNOWN" && !routed.validationError) {
    try {
      fetch("/api/intelligence/telemetry/record", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventType: "local_interpretation_success", command: text, intent: routed.intent }),
      }).catch(() => {
        executeMemoryTool("telemetry_record_local", { command: text, intent: routed.intent }).catch(() => {});
      });
    } catch {
      executeMemoryTool("telemetry_record_local", { command: text, intent: routed.intent }).catch(() => {});
    }
  }

  // 2. Check for Validation Error
  if (routed.validationError) {
    const valTime = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });

    activities.push({
      id: `act_${Date.now()}_val_err`,
      timestamp: valTime,
      message: routed.validationError,
      status: "failed",
    });

    const debugInfo: RouterDebugInfo = {
      rawCommand: text,
      normalizedCommand: routed.normalizedCommand,
      matchedRule: routed.matchedRule,
      matchedIntent: routed.intent,
      arguments: routed.arguments,
      tool: routed.toolToExecute || "none",
      result: "validation_failed",
    };

    currentCommand = {
      ...currentCommand,
      status: "failed",
      response: routed.validationError,
      activities: [...activities],
      debugInfo,
      error: routed.validationError,
    };

    if (onUpdate) onUpdate({ ...currentCommand });
    return currentCommand;
  }

  // 3. Set up Workflow Context with real-time activity updates
  const workflowContext: WorkflowContext = {
    commandId,
    rawCommand: text,
    compactContext,
    onProgress: (stepMessage: string, stepStatus: WorkflowStatus) => {
      const stepTime = new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });

      // Update existing in-progress activity or append new one
      const existingInProgressIdx = activities.findIndex((a) => a.status === "in-progress");
      if (existingInProgressIdx !== -1 && stepStatus !== "in-progress") {
        activities[existingInProgressIdx] = {
          ...activities[existingInProgressIdx],
          status: stepStatus,
          message: stepMessage,
          timestamp: stepTime,
        };
      } else {
        // Mark any previous in-progress as completed
        for (let i = 0; i < activities.length; i++) {
          if (activities[i].status === "in-progress") {
            activities[i].status = "completed";
          }
        }

        activities.push({
          id: `act_${Date.now()}_${activities.length}`,
          timestamp: stepTime,
          message: stepMessage,
          status: stepStatus,
        });
      }

      currentCommand = {
        ...currentCommand,
        response: stepMessage,
        activities: [...activities],
      };

      if (onUpdate) onUpdate({ ...currentCommand });
    },
  };

  // 4. Dispatch through WorkflowEngine
  try {
    const result = await WorkflowEngine.execute(routed, workflowContext);

    // Finalize activities (ensure no dangling in-progress)
    const finalActivities = activities.map((a) =>
      a.status === "in-progress"
        ? { ...a, status: (result.success ? "completed" : "failed") as "completed" | "failed" }
        : a
    );

    const debugInfo: RouterDebugInfo = {
      rawCommand: text,
      normalizedCommand: routed.normalizedCommand,
      matchedRule: routed.matchedRule,
      matchedIntent: routed.intent,
      arguments: routed.arguments,
      tool: routed.toolToExecute || "workflow",
      result: result.success ? "success" : "failure",
    };

    currentCommand = {
      ...currentCommand,
      status: result.success ? "completed" : "failed",
      response: result.message,
      activities: finalActivities,
      debugInfo,
      error: result.error,
      data: result.data,
    };

    if (onUpdate) onUpdate({ ...currentCommand });
    return currentCommand;
  } catch (err: any) {
    const errorTime = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });

    activities.push({
      id: `act_${Date.now()}_fatal_err`,
      timestamp: errorTime,
      message: err?.message || "Unexpected execution error",
      status: "failed",
    });

    currentCommand = {
      ...currentCommand,
      status: "failed",
      response: "An error occurred while processing your request.",
      activities: [...activities],
      error: err?.message || "Unknown error",
      debugInfo: {
        rawCommand: text,
        normalizedCommand: routed.normalizedCommand,
        matchedRule: routed.matchedRule,
        matchedIntent: routed.intent,
        arguments: routed.arguments,
        result: "failure",
      },
    };

    if (onUpdate) onUpdate({ ...currentCommand });
    return currentCommand;
  }
}
