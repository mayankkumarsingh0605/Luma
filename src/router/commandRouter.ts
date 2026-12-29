import { normalizeCommand, splitCompoundCommand, basicNormalize } from "./normalizer.js";
import { RuleEngine } from "./ruleEngine.js";
import type { UserIntentType } from "./intents/types.js";
import { matchAppIntent } from "./intents/appIntent.js";
import { matchWebsiteIntent } from "./intents/websiteIntent.js";
import { matchSearchIntent } from "./intents/searchIntent.js";
import { matchFileIntent } from "./intents/fileIntent.js";
import { matchMediaIntent } from "./intents/mediaIntent.js";
import { matchSystemIntent } from "./intents/systemIntent.js";
import { matchYouTubeIntent } from "./intents/youtubeIntent.js";
import { matchCalendarIntent } from "./intents/calendarIntent.js";
import { ComputerStateManager } from "../state/computerState.js";

/**
 * LUMA Command Router (General Desktop Agent)
 *
 * Coordinates normalization, compound multi-step goal detection,
 * confirmation responses, and modular intent evaluation.
 * Strictly local and deterministic — zero LLM calls.
 */

export interface RoutedCommand {
  rawCommand: string;
  normalizedCommand: string;
  intent: UserIntentType;
  matchedRule: string;
  arguments: Record<string, any>;
  toolToExecute?: string;
  validationError?: string;
  subCommands?: string[];
}

/**
 * Parses user input for candidate selection during multi-event disambiguation.
 * Supports digits ("1", "2", "option 2", "#2"), English ordinals/words ("first", "second",
 * "the second meeting", "select the second one"), and Hinglish ordinals ("pehla wala",
 * "dusra wala", "doosra", "number do", "do number").
 */
export function parseDisambiguationSelection(rawCommand: string): number | null {
  const clean = rawCommand
    .toLowerCase()
    .trim()
    .replace(/[!?,;:"'`~*^.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  // 1. Direct digits (e.g. "1", "2", "number 2", "option 2", "#2", "choice 1", "select 2")
  const digitMatch = clean.match(
    /^(?:(?:select|choose|pick)\s+)?(?:#|option|number|no|choice)?\s*(\d+)(?:\s+(?:one|meeting|event|call|wala))?$/i
  );
  if (digitMatch && digitMatch[1]) {
    const n = parseInt(digitMatch[1], 10);
    if (!isNaN(n) && n > 0) return n;
  }

  // 2. English ordinals and words: "first", "second", "third", "the second one", "the second meeting", "select the second one", "number two"
  const englishWordMap: Record<string, number> = {
    first: 1,
    "1st": 1,
    one: 1,
    second: 2,
    "2nd": 2,
    two: 2,
    third: 3,
    "3rd": 3,
    three: 3,
    fourth: 4,
    "4th": 4,
    four: 4,
    fifth: 5,
    "5th": 5,
    five: 5,
  };

  const engOrdinalMatch =
    clean.match(
      /^(?:(?:select|choose|pick)\s+)?(?:the\s+)?(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th)(?:\s+(?:one|meeting|event|call|option))?$/i
    ) ||
    clean.match(/^(?:(?:select|choose|pick)\s+)?(?:number|option)\s+(one|two|three|four|five)$/i);
  if (engOrdinalMatch && engOrdinalMatch[1]) {
    const val = englishWordMap[engOrdinalMatch[1].toLowerCase()];
    if (val) return val;
  }

  // 3. Hinglish ordinals: "pehla wala", "dusra wala", "doosra wala", "pehla", "dusra", "doosra", "number do", "do number"
  const hinglishWordMap: Record<string, number> = {
    pehla: 1,
    pahla: 1,
    pehli: 1,
    pahli: 1,
    ek: 1,
    dusra: 2,
    doosra: 2,
    dusri: 2,
    doosri: 2,
    do: 2,
    teesra: 3,
    tisra: 3,
    teesri: 3,
    tisri: 3,
    teen: 3,
    chautha: 4,
    chauthi: 4,
    char: 4,
    chaar: 4,
    paanchwa: 5,
    panchwa: 5,
    paanch: 5,
  };

  const hinOrdinalMatch =
    clean.match(
      /^(?:(?:select|choose|pick|karo)\s+)?(pehla|pahla|dusra|doosra|teesra|tisra|chautha|paanchwa|panchwa)(?:\s+wala)?(?:\s+(?:one|meeting|event))?$/i
    ) ||
    clean.match(/^(?:number\s+)(ek|do|teen|char|chaar|paanch)$/i) ||
    clean.match(/^(ek|do|teen|char|chaar|paanch)\s+number$/i);
  if (hinOrdinalMatch && hinOrdinalMatch[1]) {
    const val = hinglishWordMap[hinOrdinalMatch[1].toLowerCase()];
    if (val) return val;
  }

  return null;
}

export function routeCommand(rawCommand: string, contextualTarget?: string): RoutedCommand {
  const normalizedCommand = normalizeCommand(rawCommand);
  const basicClean = basicNormalize(rawCommand);
  const hasPending = ComputerStateManager.getPendingConfirmation() !== null;
  const pendingDisambig = ComputerStateManager.getPendingDisambiguation();
  const hasPendingDisambig = pendingDisambig !== null;

  // 1. Check for Confirmation / Cancellation Responses
  // (e.g. user replying to "You're asking me to delete report.pdf. Should I continue?")
  if (
    /^(?:yes|confirm|proceed|ha|haan|sure|kardo|kar\s*do|delete\s*it)$/i.test(basicClean) ||
    (hasPending && /^(?:y|ok|okay)$/i.test(basicClean))
  ) {
    return {
      rawCommand,
      normalizedCommand,
      intent: "CONFIRM_ACTION",
      matchedRule: "RULE_CONFIRM_ACTION",
      arguments: { confirmed: true },
    };
  }

  if (
    /^(?:cancel|mat\s*karo|mat\s*kar|nahin|nahi|abort)$/i.test(basicClean) ||
    /^(?:no)$/i.test(basicClean) ||
    ((hasPending || hasPendingDisambig) && /^(?:n|stop|dont|don't)$/i.test(basicClean))
  ) {
    return {
      rawCommand,
      normalizedCommand,
      intent: "CANCEL_ACTION",
      matchedRule: "RULE_CANCEL_ACTION",
      arguments: { confirmed: false },
    };
  }

  // 1B. Disambiguation Selection (ONLY if pending disambiguation is active)
  if (hasPendingDisambig) {
    const selectedNum = parseDisambiguationSelection(rawCommand);
    if (selectedNum !== null) {
      return {
        rawCommand,
        normalizedCommand,
        intent: "CALENDAR_DISAMBIGUATION_SELECT",
        matchedRule: "RULE_CALENDAR_DISAMBIGUATION_SELECT",
        arguments: {
          selectedIndex: selectedNum - 1,
          selectedNumber: selectedNum,
          rawSelection: rawCommand,
        },
      };
    }
  }

  // 2. Compound Multi-Step User Goals
  // e.g. "Open Chrome and search Amazon for keyboards" -> splits into ["open chrome", "search amazon for keyboards"]
  const subCommands = splitCompoundCommand(rawCommand);
  if (subCommands.length > 1) {
    return {
      rawCommand,
      normalizedCommand,
      intent: "COMPOUND_GOAL",
      matchedRule: "RULE_COMPOUND_GOAL",
      arguments: { subCommands },
      subCommands,
    };
  }

  // 3. Modular Intent Evaluation (in prioritized order)
  const toRouted = (match: any): RoutedCommand => ({
    rawCommand,
    normalizedCommand,
    intent: match.intent,
    matchedRule: match.ruleName || match.matchedRule || "RULE_MATCH",
    arguments: match.arguments,
    toolToExecute: match.toolToExecute,
    validationError: match.validationError,
    subCommands: match.subCommands,
  });

  const effectiveTarget = contextualTarget || ComputerStateManager.getCurrentTarget();

  // YouTube Specialized Intents (video playback, playlists, selection)
  const ytMatch = matchYouTubeIntent(normalizedCommand, rawCommand, effectiveTarget);
  if (ytMatch) return toRouted(ytMatch);

  // Calendar Specialized Intents (auth, status, logout, upcoming events)
  const calendarMatch = matchCalendarIntent(normalizedCommand, rawCommand);
  if (calendarMatch) return toRouted(calendarMatch);

  // A. System & GUI Control (e.g. "what window is active", "find Chrome in installed apps", "find chrome.exe in processes", "take a screenshot")
  const systemMatch = matchSystemIntent(normalizedCommand, rawCommand);
  if (systemMatch) return toRouted(systemMatch);

  // B. Application Control (e.g. "open Chrome", "close Chrome", "switch to Notepad", "minimize Chrome", "restore Chrome")
  const appMatch = matchAppIntent(normalizedCommand, rawCommand);
  if (appMatch) return toRouted(appMatch);

  // C. Search Intent (e.g. "search Amazon for keyboards", "Amazon pe keyboard search karo", "search Google for ...")
  const searchMatch = matchSearchIntent(normalizedCommand, rawCommand, effectiveTarget);
  if (searchMatch) return toRouted(searchMatch);

  // D. File & Folder Operations (e.g. "open downloads", "create folder called Luma", "delete report.pdf")
  const fileMatch = matchFileIntent(normalizedCommand, rawCommand);
  if (fileMatch) return toRouted(fileMatch);

  // E. Media Controls (e.g. "play", "pause", "next", "volume up", "mute")
  const mediaMatch = matchMediaIntent(normalizedCommand, rawCommand);
  if (mediaMatch) return toRouted(mediaMatch);

  // F. Website Navigation (e.g. "open YouTube", "open Amazon", "go to Google", "YT kholo")
  const websiteMatch = matchWebsiteIntent(normalizedCommand, rawCommand);
  if (websiteMatch) return toRouted(websiteMatch);

  // G. Low-level Keyboard / Typing Fallback (from RuleEngine)
  const legacyMatch = RuleEngine.evaluate(normalizedCommand);
  if (legacyMatch.matched && legacyMatch.intent !== "UNKNOWN") {
    return {
      rawCommand,
      normalizedCommand,
      intent: legacyMatch.intent as UserIntentType,
      matchedRule: legacyMatch.ruleName,
      arguments: legacyMatch.arguments,
      toolToExecute: legacyMatch.toolToExecute,
      validationError: legacyMatch.validationError,
    };
  }

  // H. Unknown Intent (Graceful Fallback - No LLM in this phase)
  return {
    rawCommand,
    normalizedCommand,
    intent: "UNKNOWN",
    matchedRule: "NONE",
    arguments: {},
  };
}
