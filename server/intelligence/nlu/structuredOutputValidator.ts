/**
 * LUMA Structured Output Validator
 *
 * Enforces strict JSON schema validation, intent boundary checks,
 * required field verification, and confidence thresholding on LLM responses.
 */

export interface NLUEntities {
  eventTitle?: string;
  targetQuery?: string;
  date?: string; // YYYY-MM-DD
  time?: string; // HH:mm
  durationMinutes?: number;
  location?: string;
  attendees?: string[];
  isAllDay?: boolean;
  appName?: string;
  url?: string;
  searchQuery?: string;
  platform?: string;
  mediaAction?: string;
  filePath?: string;
  folderPath?: string;
  subCommands?: string[];
  [key: string]: any;
}

export interface NLUInterpretationResult {
  intent: string;
  action: string;
  targetModule:
    | "calendar"
    | "app"
    | "website"
    | "search"
    | "media"
    | "youtube"
    | "system"
    | "file"
    | "compound"
    | "unknown";
  category:
    | "calendar"
    | "app"
    | "website"
    | "search"
    | "media"
    | "youtube"
    | "system"
    | "file"
    | "compound"
    | "unknown";
  entities: NLUEntities;
  parameters: Record<string, any>;
  missingFields: string[];
  isAmbiguous?: boolean;
  ambiguityInfo?: string | null;
  requiresClarification: boolean;
  clarificationQuestion?: string;
  confidence: number;
  rawJson?: any;
}

export const SUPPORTED_INTENTS: Set<string> = new Set([
  // Calendar
  "CALENDAR_CREATE_EVENT",
  "CALENDAR_UPDATE_EVENT",
  "CALENDAR_DELETE_EVENT",
  "CALENDAR_DUPLICATE_EVENT",
  "CALENDAR_SEARCH_EVENTS",
  "CALENDAR_LIST_UPCOMING",
  "CALENDAR_NEXT_MEETING",
  "CALENDAR_LIST_TODAY",
  "CALENDAR_LIST_TOMORROW",
  "CALENDAR_LIST_WEEK",
  "CALENDAR_CHECK_AVAILABILITY",
  "CALENDAR_TIMEZONE",
  "CALENDAR_AUTH_STATUS",
  "CALENDAR_AUTH_LOGOUT",
  "CALENDAR_AUTH_LOGIN",
  // App
  "OPEN_APP",
  "CLOSE_APP",
  "FOCUS_APP",
  "MINIMIZE_APP",
  "RESTORE_APP",
  // Website
  "OPEN_WEBSITE",
  "OPEN_OR_SEARCH_WEBSITE",
  "NEW_TAB",
  "CLOSE_TAB",
  "SWITCH_TAB",
  // Search
  "SEARCH_WEB",
  "SEARCH_PRODUCT",
  "SEARCH",
  // Media
  "PLAY_MEDIA",
  "PAUSE_MEDIA",
  "RESUME_MEDIA",
  "STOP_MEDIA",
  "NEXT_MEDIA",
  "PREV_MEDIA",
  "VOLUME_UP",
  "VOLUME_DOWN",
  "MUTE_MEDIA",
  // YouTube
  "YOUTUBE_PLAY_PLAYLIST",
  "YOUTUBE_CREATE_PLAYLIST",
  "YOUTUBE_ADD_TO_PLAYLIST",
  "YOUTUBE_OPEN_PLAYLIST",
  "PLAY_FIRST_RESULT",
  "YOUTUBE_SEEK",
  "YOUTUBE_STOP",
  "YOUTUBE_SKIP_AD",
  // File & System
  "OPEN_FOLDER",
  "CREATE_FOLDER",
  "OPEN_FILE",
  "DELETE",
  "INSPECT_COMPUTER",
  "TAKE_SCREENSHOT",
  "CHECK_SYSTEM",
  "GET_ACTIVE_WINDOW",
  "GET_VISIBLE_WINDOWS",
  // Compound
  "COMPOUND_GOAL",
  "UNKNOWN",
]);

export class StructuredOutputValidator {
  /**
   * Safely parses JSON from raw LLM output, peeling away markdown code blocks if present.
   */
  static extractJson(rawOutput: string): any {
    if (!rawOutput || typeof rawOutput !== "string") {
      throw new Error("Empty or non-string LLM output.");
    }

    let cleaned = rawOutput.trim();

    // Strip markdown code fences (```json ... ``` or ``` ... ```)
    if (cleaned.startsWith("```")) {
      cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
    }

    // Find the first '{' and last '}'
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
      cleaned = cleaned.substring(firstBrace, lastBrace + 1);
    }

    return JSON.parse(cleaned);
  }

  /**
   * Validates and normalizes structured LLM interpretation against strict schema.
   */
  static validate(rawOutput: string, _rawCommand?: string): NLUInterpretationResult {
    let parsed: any;
    try {
      parsed = this.extractJson(rawOutput);
    } catch {
      return {
        intent: "UNKNOWN",
        action: "unknown",
        targetModule: "system",
        parameters: {},
        category: "unknown",
        entities: {},
        missingFields: [],
        isAmbiguous: true,
        ambiguityInfo: "Failed to parse structured JSON from model output",
        requiresClarification: true,
        clarificationQuestion: "I couldn't quite understand that. Could you please rephrase your request?",
        confidence: 0,
      };
    }

    // 1. Intent Validation
    let intent = typeof parsed.intent === "string" ? parsed.intent.trim().toUpperCase() : "UNKNOWN";
    if (!SUPPORTED_INTENTS.has(intent)) {
      intent = "UNKNOWN";
    }

    // 2. Entities & Schema Extraction
    const rawEntities = typeof parsed.entities === "object" && parsed.entities !== null ? parsed.entities : {};
    const entities: NLUEntities = {};

    if (rawEntities.eventTitle) entities.eventTitle = String(rawEntities.eventTitle).trim();
    if (rawEntities.targetQuery) entities.targetQuery = String(rawEntities.targetQuery).trim();
    if (rawEntities.date) entities.date = String(rawEntities.date).trim();
    if (rawEntities.time) entities.time = String(rawEntities.time).trim();
    if (typeof rawEntities.durationMinutes === "number") entities.durationMinutes = rawEntities.durationMinutes;
    if (rawEntities.location) entities.location = String(rawEntities.location).trim();
    if (Array.isArray(rawEntities.attendees)) {
      entities.attendees = rawEntities.attendees.map((a: any) => String(a).trim()).filter(Boolean);
    }
    if (typeof rawEntities.isAllDay === "boolean") entities.isAllDay = rawEntities.isAllDay;
    if (rawEntities.appName) entities.appName = String(rawEntities.appName).trim();
    if (rawEntities.url) entities.url = String(rawEntities.url).trim();
    if (rawEntities.searchQuery) entities.searchQuery = String(rawEntities.searchQuery).trim();
    if (rawEntities.platform) entities.platform = String(rawEntities.platform).trim().toLowerCase();
    if (rawEntities.mediaAction) entities.mediaAction = String(rawEntities.mediaAction).trim().toLowerCase();
    if (rawEntities.filePath) entities.filePath = String(rawEntities.filePath).trim();
    if (rawEntities.folderPath) entities.folderPath = String(rawEntities.folderPath).trim();
    if (Array.isArray(rawEntities.subCommands)) {
      entities.subCommands = rawEntities.subCommands.map((s: any) => String(s).trim()).filter(Boolean);
    }

    // 3. Category Inference
    let category: NLUInterpretationResult["category"] = "unknown";
    if (intent.startsWith("CALENDAR_")) category = "calendar";
    else if (intent.includes("_APP")) category = "app";
    else if (intent.includes("WEBSITE") || intent.includes("_TAB")) category = "website";
    else if (intent.startsWith("SEARCH")) category = "search";
    else if (intent.startsWith("YOUTUBE_")) category = "youtube";
    else if (intent.includes("_MEDIA")) category = "media";
    else if (intent === "COMPOUND_GOAL") category = "compound";
    else if (["OPEN_FOLDER", "CREATE_FOLDER", "OPEN_FILE", "DELETE"].includes(intent)) category = "file";
    else if (["INSPECT_COMPUTER", "TAKE_SCREENSHOT", "CHECK_SYSTEM", "GET_ACTIVE_WINDOW"].includes(intent)) {
      category = "system";
    }

    // 4. Missing Required Fields Checking
    const missingFields: string[] = Array.isArray(parsed.missingFields)
      ? parsed.missingFields.map((f: any) => String(f).trim().toLowerCase())
      : [];

    let requiresClarification = Boolean(parsed.requiresClarification);
    let clarificationQuestion = parsed.clarificationQuestion ? String(parsed.clarificationQuestion).trim() : undefined;

    // Domain-specific required field validations
    if (intent === "CALENDAR_DELETE_EVENT") {
      if (!entities.eventTitle && !entities.targetQuery) {
        missingFields.push("eventTitle");
        requiresClarification = true;
        clarificationQuestion = clarificationQuestion || "Which event or meeting would you like to cancel?";
      }
    } else if (intent === "CALENDAR_CREATE_EVENT") {
      if (!entities.eventTitle) {
        entities.eventTitle = "Meeting";
      }
      if (!entities.date) {
        if (!missingFields.includes("date")) missingFields.push("date");
        requiresClarification = true;
        clarificationQuestion = clarificationQuestion || "On what date would you like to schedule this event?";
      }
      if (!entities.isAllDay && !entities.time) {
        if (!missingFields.includes("time")) missingFields.push("time");
        requiresClarification = true;
        clarificationQuestion = clarificationQuestion || "At what time would you like to schedule this event?";
      }
    } else if (intent === "OPEN_APP") {
      if (!entities.appName) {
        missingFields.push("appName");
        requiresClarification = true;
        clarificationQuestion = clarificationQuestion || "Which application would you like to open?";
      }
    } else if (intent === "SEARCH_WEB" || intent === "SEARCH_PRODUCT") {
      if (!entities.searchQuery) {
        missingFields.push("searchQuery");
        requiresClarification = true;
        clarificationQuestion = clarificationQuestion || "What would you like me to search for?";
      }
    } else if (intent === "COMPOUND_GOAL") {
      if (!entities.subCommands || entities.subCommands.length < 2) {
        // Degrade back to UNKNOWN if compound decomposition failed
        intent = "UNKNOWN";
        category = "unknown";
        requiresClarification = true;
        clarificationQuestion = clarificationQuestion || "Could you please specify each action one step at a time?";
      }
    }

    // 5. Confidence Score
    let confidence = typeof parsed.confidence === "number" ? parsed.confidence : 0.7;
    if (confidence < 0 || confidence > 1) {
      confidence = Math.max(0, Math.min(1, confidence));
    }

    // If confidence is low, force clarification
    if (confidence < 0.5 && intent !== "UNKNOWN") {
      requiresClarification = true;
      clarificationQuestion = clarificationQuestion || `Did you mean you want to ${intent.toLowerCase().replace(/_/g, " ")}?`;
    }

    // Derive action from intent or parsed action
    let action = typeof parsed.action === "string" ? parsed.action.toLowerCase() : "";
    if (!action) {
      if (intent.includes("CREATE")) action = "create";
      else if (intent.includes("DELETE")) action = "delete";
      else if (intent.includes("UPDATE")) action = "update";
      else if (intent.includes("SEARCH")) action = "search";
      else if (intent.includes("LIST")) action = "list";
      else if (intent.includes("OPEN")) action = "open";
      else if (intent.includes("CLOSE")) action = "close";
      else if (intent.includes("PLAY")) action = "play";
      else if (intent.includes("PAUSE")) action = "pause";
      else action = intent.toLowerCase().replace(/_/g, " ");
    }

    const isAmbiguous = Boolean(parsed.isAmbiguous || (confidence < 0.6 && confidence >= 0.5));
    const ambiguityInfo = typeof parsed.ambiguityInfo === "string" ? parsed.ambiguityInfo : null;

    return {
      intent,
      action,
      targetModule: category,
      category,
      entities,
      parameters: { ...entities },
      missingFields: Array.from(new Set(missingFields)),
      isAmbiguous,
      ambiguityInfo,
      requiresClarification,
      clarificationQuestion,
      confidence,
      rawJson: parsed,
    };
  }
}
