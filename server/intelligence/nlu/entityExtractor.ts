/**
 * LUMA Entity Extractor & Normalizer
 *
 * Post-processes, validates, and normalizes entities extracted from NLU:
 * - Relative date resolution ("tomorrow", "day after tomorrow", "next Monday") to YYYY-MM-DD
 * - 24-hour time normalization (e.g. "3 PM", "3 baje", "15:00" -> "15:00")
 * - Duration parsing ("1 hour" -> 60 minutes)
 * - Title and query sanitization
 */

import { CalendarParser } from "../../calendar/calendarParser.js";
import type { NLUEntities } from "./structuredOutputValidator.js";

export class EntityExtractor {
  /**
   * Resolves a raw date string (relative or formatted) against a base reference date.
   */
  static resolveDate(rawDate?: string, baseDate: Date = new Date()): string | undefined {
    if (!rawDate) return undefined;
    const clean = rawDate.trim().toLowerCase();

    // Already YYYY-MM-DD
    if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
      return clean;
    }

    const y = baseDate.getFullYear();
    const m = baseDate.getMonth();
    const d = baseDate.getDate();

    if (clean === "today" || clean === "aaj") {
      return CalendarParser.toYmd(new Date(y, m, d));
    }
    if (clean === "tomorrow" || clean === "kal" || clean === "next day") {
      return CalendarParser.toYmd(new Date(y, m, d + 1));
    }
    if (clean === "day after tomorrow" || clean === "parson" || clean === "tarson") {
      return CalendarParser.toYmd(new Date(y, m, d + 2));
    }

    // Try parsing using CalendarParser natural language logic
    const parsed = CalendarParser.parseCommand(`on ${rawDate}`, baseDate);
    if (parsed.date) {
      return parsed.date;
    }

    // Direct JS Date parse fallback
    const directDate = new Date(rawDate);
    if (!isNaN(directDate.getTime())) {
      return CalendarParser.toYmd(directDate);
    }

    return undefined;
  }

  /**
   * Normalizes a time string to 24-hour HH:mm format.
   */
  static resolveTime(rawTime?: string): string | undefined {
    if (!rawTime) return undefined;
    const clean = rawTime.trim().toLowerCase();

    // Already HH:mm (24h)
    if (/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(clean)) {
      return clean;
    }

    // 12-hour format: "3 pm", "3:30 pm", "11 am"
    const match12 = clean.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i);
    if (match12) {
      let hours = parseInt(match12[1], 10);
      const minutes = match12[2] ? match12[2] : "00";
      const mer = match12[3].toLowerCase();
      if (mer === "pm" && hours < 12) hours += 12;
      if (mer === "am" && hours === 12) hours = 0;
      return `${String(hours).padStart(2, "0")}:${minutes}`;
    }

    // Hinglish "3 baje", "dopehar 2 baje", "shaam 5 baje", "raat 8 baje"
    const matchHinglish = clean.match(/(?:(?:dophar|dopehar|shaam|sham|raat)\s+)?(\d{1,2})(?::(\d{2}))?\s*baje/i);
    if (matchHinglish) {
      let hours = parseInt(matchHinglish[1], 10);
      const minutes = matchHinglish[2] ? matchHinglish[2] : "00";
      const isEvening = /shaam|sham|raat|dopehar|dophar/i.test(clean);
      if (isEvening && hours < 12 && hours !== 12) hours += 12;
      return `${String(hours).padStart(2, "0")}:${minutes}`;
    }

    return undefined;
  }

  /**
   * Normalizes a title or query string (capitalizes properly, removes extra spaces).
   */
  static cleanTitle(title?: string): string | undefined {
    if (!title) return undefined;
    const cleaned = title
      .replace(/[!?,;:"'`~*^]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    if (!cleaned) return undefined;
    return cleaned
      .split(" ")
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ");
  }

  /**
   * Enriches and standardizes raw entities from the validator.
   */
  static processEntities(entities: NLUEntities, baseDate: Date = new Date()): NLUEntities {
    const resolved: NLUEntities = { ...entities };

    if (entities.date) {
      const d = this.resolveDate(entities.date, baseDate);
      if (d) resolved.date = d;
    }

    if (entities.time) {
      const t = this.resolveTime(entities.time);
      if (t) resolved.time = t;
    }

    if (entities.eventTitle) {
      resolved.eventTitle = this.cleanTitle(entities.eventTitle);
      if (!resolved.targetQuery) {
        resolved.targetQuery = resolved.eventTitle;
      }
    } else if (entities.targetQuery) {
      resolved.targetQuery = this.cleanTitle(entities.targetQuery);
      if (!resolved.eventTitle) {
        resolved.eventTitle = resolved.targetQuery;
      }
    }

    return resolved;
  }
}
