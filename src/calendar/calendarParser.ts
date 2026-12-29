/**
 * LUMA Calendar Natural Language Parser
 *
 * Deterministic parser for natural language calendar operations across English and Hinglish.
 * Converts user commands into structured, validated event objects before execution.
 * Extracts intents, titles, dates, times, durations, attendees, locations,
 * recurrence rules (RRULE), reminders, and Google Meet parameters.
 */

export interface ParsedCalendarCommand {
  action:
    | "create"
    | "update"
    | "delete"
    | "duplicate"
    | "search"
    | "availability"
    | "reminder_preference"
    | "unknown";
  summary?: string;
  targetQuery?: string;
  targetDate?: string;
  date?: string; // YYYY-MM-DD
  time?: string; // HH:mm (24h)
  durationMinutes?: number;
  isAllDay?: boolean;
  location?: string;
  attendees?: string[];
  recurrence?: string[];
  recurrenceLabel?: string;
  reminderMinutes?: number;
  reminderMethod?: "popup" | "email";
  recurringScope?: "this_occurrence" | "this_and_following" | "all";
  missingFields?: string[];
  createMeet?: boolean;
  rawText: string;
}

export class CalendarParser {
  private static MONTHS: Record<string, number> = {
    // English full
    january: 1,
    february: 2,
    march: 3,
    april: 4,
    may: 5,
    june: 6,
    july: 7,
    august: 8,
    september: 9,
    october: 10,
    november: 11,
    december: 12,
    // English short
    jan: 1,
    feb: 2,
    mar: 3,
    apr: 4,
    jun: 6,
    jul: 7,
    aug: 8,
    sep: 9,
    sept: 9,
    oct: 10,
    nov: 11,
    dec: 12,
    // Hinglish / Hindi transliterations
    janwari: 1,
    janwary: 1,
    farwari: 2,
    farwary: 2,
    fabrwari: 2,
    mai: 5,
    joon: 6,
    julai: 7,
    julaai: 7,
    agast: 8,
    sitambar: 9,
    sitamber: 9,
    aktoobar: 10,
    navambar: 11,
    navamber: 11,
    novambar: 11,
    disambar: 12,
    disamber: 12,
  };

  private static WEEKDAYS: Record<string, number> = {
    sunday: 0,
    raviwar: 0,
    itwar: 0,
    monday: 1,
    somwar: 1,
    somvaar: 1,
    tuesday: 2,
    mangalwar: 2,
    mangalvaar: 2,
    wednesday: 3,
    budhwar: 3,
    budhvaar: 3,
    thursday: 4,
    guruwar: 4,
    guruvaar: 4,
    brihaspatiwar: 4,
    friday: 5,
    shukrawar: 5,
    shukravaar: 5,
    jumma: 5,
    saturday: 6,
    shaniwar: 6,
    shanivaar: 6,
  };

  private static RRULE_DAYS: Record<string, string> = {
    monday: "MO",
    somwar: "MO",
    somvaar: "MO",
    tuesday: "TU",
    mangalwar: "TU",
    mangalvaar: "TU",
    wednesday: "WE",
    budhwar: "WE",
    budhvaar: "WE",
    thursday: "TH",
    guruwar: "TH",
    guruvaar: "TH",
    friday: "FR",
    shukrawar: "FR",
    shukravaar: "FR",
    saturday: "SA",
    shaniwar: "SA",
    shanivaar: "SA",
    sunday: "SU",
    raviwar: "SU",
  };

  /**
   * Resolves a day, month, and optional year against a base date.
   * If year is omitted:
   * - Uses baseDate's year if candidate date is on or after baseDate's start of day.
   * - Rolls over to the next year if candidate date has already passed in the current year.
   */
  static resolveDate(
    day: number,
    month: number,
    explicitYear?: number,
    baseDate: Date = new Date()
  ): string | undefined {
    if (month < 1 || month > 12) return undefined;
    if (day < 1 || day > 31) return undefined;

    let year = explicitYear;
    if (year !== undefined) {
      if (year < 100) {
        year += 2000;
      }
    } else {
      year = baseDate.getFullYear();
      const candidateMidnight = new Date(year, month - 1, day).getTime();
      const baseMidnight = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate()).getTime();
      if (candidateMidnight < baseMidnight) {
        year += 1;
      }
    }

    const d = new Date(year, month - 1, day);
    if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) {
      return undefined;
    }

    return this.toYmd(d);
  }

  /**
   * Formats a Date object to YYYY-MM-DD
   */
  static toYmd(d: Date): string {
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  /**
   * Parses a natural language calendar instruction into a structured event object.
   */
  static parseCommand(text: string, baseDate: Date = new Date()): ParsedCalendarCommand {
    const raw = text.trim();
    const clean = raw.toLowerCase().replace(/[!?,;:"'`~*^]+/g, " ").replace(/\s+/g, " ").trim();

    // 1. Identify Primary Action
    let action: ParsedCalendarCommand["action"] = "unknown";

    // Exclude read queries (e.g. "show my schedule", "show upcoming events")
    const isReadQuery =
      /^(?:show|list|get|what\s+is|what\s+are|tell\s+me)\s+(?:(?:my|mere|meri|mera)\s+)?(?:schedule|calendar|upcoming\s+(?:events|meetings)|events|meetings)$/i.test(clean) ||
      /^(?:schedule\s+dikhao|schedule\s+batao|upcoming\s+meetings\s+dikhao|show\s+my\s+schedule)$/i.test(clean);

    if (isReadQuery) {
      return {
        action: "unknown",
        summary: clean,
        rawText: raw,
      };
    }

    const isFileOrSystem = /\b(?:folder|file|directory|window|tab|app|application|shortcut)\b/i.test(clean);

    if (
      /\b(?:check\s+whether\s+i\s+am\s+free|check\s+if\s+i\s+am\s+free|am\s+i\s+free|check\s+availability|is\s+my\s+schedule\s+open)\b/i.test(clean) ||
      /\b(?:kya\s+main.*free\s+hoon|free\s+hoon\s+kya|free\s+hai\s+kya|check.*free\s+hoon)\b/i.test(clean)
    ) {
      action = "availability";
    } else if (
      /\b(?:duplicate|copy\s+(?:the\s+)?meeting|repeat\s+(?:this\s+)?meeting)\b/i.test(clean) ||
      /\b(?:duplicate\s*karo|copy\s*karo)\b/i.test(clean)
    ) {
      action = "duplicate";
    } else if (
      /\b(?:remind\s+me\s+\d+\s+min(?:utes)?\s+before\s+every\s+meeting|set\s+default\s+reminder)\b/i.test(clean) ||
      /\b(?:har\s+meeting\s+se\s+\d+\s+min(?:utes)?\s+pehle\s+reminder)\b/i.test(clean)
    ) {
      action = "reminder_preference";
    } else if (
      !isFileOrSystem &&
      /\b(?:find|search\s+for|look\s+for|where\s+is)\b/i.test(clean) &&
      /\b(?:meeting|call|event|appointment)\b/i.test(clean) &&
      !/\b(?:schedule|create|cancel|delete|move)\b/i.test(clean)
    ) {
      action = "search";
    } else if (
      !isFileOrSystem &&
      /\b(?:cancel|delete|remove|drop)\b/i.test(clean) &&
      /\b(?:meeting|event|reminder|appointment|schedule)\b/i.test(clean)
    ) {
      action = "delete";
    } else if (
      !isFileOrSystem &&
      /\b(?:move|reschedule|postpone|shift|change\s+the\s+time|change\s+the\s+location|update)\b/i.test(clean) &&
      /\b(?:meeting|event|appointment|call|schedule|location|time)\b/i.test(clean)
    ) {
      action = "update";
    } else if (
      !isFileOrSystem &&
      !/^(?:show|list|get|what\s+are|what\s+is|tell\s+me)\b/i.test(clean) &&
      (
        /\b(?:schedule|reschedule)\b/i.test(clean) ||
        (/\b(?:create|book|add|set\s+up|plan)\b/i.test(clean) &&
          /\b(?:meeting|call|event|reminder|appointment|sync|session|discussion|catchup|interview|webinar|calendar)\b/i.test(clean)) ||
        /\b(?:meeting\s+schedule|meeting\s+rakho|meeting\s+lagao|meeting\s+fix\s+karo)\b/i.test(clean) ||
        /\b(?:create\s+(?:a\s+)?reminder|set\s+(?:a\s+)?reminder)\b/i.test(clean) ||
        /\b(?:calendar\s+(?:mein|me)\s+(?:add|daalo|rakho))\b/i.test(clean)
      )
    ) {
      action = "create";
    }

    // 2. Parse Recurrence (RRULE)
    let recurrence: string[] | undefined = undefined;
    let recurrenceLabel: string | undefined = undefined;

    const everyDayMatch = clean.match(/\b(?:every\s+day|daily|rozana|har\s+din|har\s+roz)\b/i);
    const everyWeekdayMatch = clean.match(/\b(?:every\s+weekday|har\s+working\s+day)\b/i);
    const everyMonthMatch = clean.match(/\b(?:every\s+month|monthly|har\s+mahine)\b/i);
    const everyDayOfWeekMatch = clean.match(/\b(?:every|har)\s+(monday|somwar|somvaar|tuesday|mangalwar|mangalvaar|wednesday|budhwar|budhvaar|thursday|guruwar|guruvaar|friday|shukrawar|shukravaar|saturday|shaniwar|shanivaar|sunday|raviwar)\b/i);

    if (everyWeekdayMatch) {
      recurrence = ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"];
      recurrenceLabel = "Every weekday (Monday to Friday)";
    } else if (everyDayOfWeekMatch && everyDayOfWeekMatch[1]) {
      const dayName = everyDayOfWeekMatch[1].toLowerCase();
      const code = this.RRULE_DAYS[dayName] || "MO";
      const capDay = dayName.charAt(0).toUpperCase() + dayName.slice(1);
      recurrence = [`RRULE:FREQ=WEEKLY;BYDAY=${code}`];
      recurrenceLabel = `Every ${capDay}`;
    } else if (everyDayMatch) {
      recurrence = ["RRULE:FREQ=DAILY"];
      recurrenceLabel = "Every day";
    } else if (everyMonthMatch) {
      recurrence = ["RRULE:FREQ=MONTHLY"];
      recurrenceLabel = "Monthly";
    }

    // 3. Parse Date
    let parsedDate: string | undefined = undefined;
    let targetDate: string | undefined = undefined;

    const todayMatch = clean.match(/\b(?:today|aaj)\b/i);
    const tomorrowMatch = clean.match(/\b(?:tomorrow|kal)\b/i);
    const dayAfterMatch = clean.match(/\b(?:day\s+after\s+tomorrow|parso|parson)\b/i);

    // Month patterns
    const monthPattern = Object.keys(CalendarParser.MONTHS).join("|");
    const dayMonthRegex = new RegExp(
      `\\b(?:on\\s+|for\\s+)?(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+of|\\s+tarikh\\s+ko|\\s+tareekh\\s+ko|\\s+ko)?\\s+(${monthPattern})(?:[,\\s]+(\\d{2,4}))?\\b`,
      "i"
    );
    const monthDayRegex = new RegExp(
      `\\b(?:on\\s+|for\\s+)?(${monthPattern})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:[,\\s]+(\\d{2,4}))?\\b`,
      "i"
    );
    const numericDateRegex = /\b(?:on\s+|for\s+)?(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?\b/;

    // Weekday references e.g. "on Friday", "this Friday", "next Monday", "next Friday"
    const nextWeekdayMatch = clean.match(/\b(?:next|agle)\s+(monday|somwar|somvaar|tuesday|mangalwar|mangalvaar|wednesday|budhwar|budhvaar|thursday|guruwar|guruvaar|friday|shukrawar|shukravaar|saturday|shaniwar|shanivaar|sunday|raviwar)\b/i);
    const thisWeekdayMatch = clean.match(/\b(?:on|this|coming|ko)?\s*(monday|somwar|somvaar|tuesday|mangalwar|mangalvaar|wednesday|budhwar|budhvaar|thursday|guruwar|guruvaar|friday|shukrawar|shukravaar|saturday|shaniwar|shanivaar|sunday|raviwar)\b/i);

    if (dayAfterMatch) {
      const d = new Date(baseDate);
      d.setDate(d.getDate() + 2);
      parsedDate = this.toYmd(d);
    } else if (tomorrowMatch) {
      const d = new Date(baseDate);
      d.setDate(d.getDate() + 1);
      parsedDate = this.toYmd(d);
    } else if (todayMatch) {
      parsedDate = this.toYmd(baseDate);
    }

    // Day-Month match e.g. "28 November 2026", "29 November", "29th November", "29th of nov", "on 29 november on 2 pm"
    if (!parsedDate) {
      const dm = clean.match(dayMonthRegex);
      if (dm) {
        const day = parseInt(dm[1], 10);
        const mStr = dm[2].toLowerCase();
        const month = CalendarParser.MONTHS[mStr];
        const explicitYear = dm[3] ? parseInt(dm[3], 10) : undefined;
        if (month) {
          parsedDate = CalendarParser.resolveDate(day, month, explicitYear, baseDate);
        }
      }
    }

    // Month-Day match e.g. "November 28, 2026", "November 29", "November 29th", "on Nov 29 at 2 PM"
    if (!parsedDate) {
      const md = clean.match(monthDayRegex);
      if (md) {
        const mStr = md[1].toLowerCase();
        const day = parseInt(md[2], 10);
        const month = CalendarParser.MONTHS[mStr];
        const explicitYear = md[3] ? parseInt(md[3], 10) : undefined;
        if (month) {
          parsedDate = CalendarParser.resolveDate(day, month, explicitYear, baseDate);
        }
      }
    }

    // Numeric date match e.g. "28/11/2026", "28-11-2026", "29/11", "29-11"
    if (!parsedDate) {
      const num = clean.match(numericDateRegex);
      if (num) {
        const p1 = parseInt(num[1], 10);
        const p2 = parseInt(num[2], 10);
        const explicitYear = num[3] ? parseInt(num[3], 10) : undefined;
        let day = p1;
        let month = p2;
        if (p1 <= 12 && p2 > 12) {
          day = p2;
          month = p1;
        }
        parsedDate = CalendarParser.resolveDate(day, month, explicitYear, baseDate);
      }
    }

    if (!parsedDate) {
      if (nextWeekdayMatch && nextWeekdayMatch[1]) {
        const targetDay = this.WEEKDAYS[nextWeekdayMatch[1].toLowerCase()] ?? 1;
        const d = new Date(baseDate);
        const currentDay = d.getDay();
        let daysUntil = (targetDay - currentDay + 7) % 7;
        if (daysUntil === 0) daysUntil = 7;
        d.setDate(d.getDate() + daysUntil);
        parsedDate = this.toYmd(d);
      } else if (thisWeekdayMatch && thisWeekdayMatch[1] && !everyDayOfWeekMatch) {
        const targetDay = this.WEEKDAYS[thisWeekdayMatch[1].toLowerCase()] ?? 1;
        const d = new Date(baseDate);
        const currentDay = d.getDay();
        let daysUntil = (targetDay - currentDay + 7) % 7;
        if (daysUntil === 0) daysUntil = 7;
        d.setDate(d.getDate() + daysUntil);
        parsedDate = this.toYmd(d);
      }
    }

    // For duplicate: "Duplicate today's meeting for next Friday"
    if (action === "duplicate") {
      if (todayMatch) targetDate = this.toYmd(baseDate);
      else if (tomorrowMatch) {
        const d = new Date(baseDate);
        d.setDate(d.getDate() + 1);
        targetDate = this.toYmd(d);
      }
      if (nextWeekdayMatch && nextWeekdayMatch[1]) {
        const targetDay = this.WEEKDAYS[nextWeekdayMatch[1].toLowerCase()] ?? 5;
        const d = new Date(baseDate);
        const currentDay = d.getDay();
        let daysUntil = (targetDay - currentDay + 7) % 7;
        if (daysUntil === 0) daysUntil = 7;
        d.setDate(d.getDate() + daysUntil);
        parsedDate = this.toYmd(d);
      }
    }

    // Fallback date: default to today or tomorrow if not specified for recurring
    if (!parsedDate && action === "create" && recurrence) {
      parsedDate = this.toYmd(baseDate);
    }

    // 4. Parse Time
    let parsedTime: string | undefined = undefined;

    // 12-hour e.g. "5 PM", "5:30 PM", "10 AM", "6 pm", "on 2 pm", "at 2 PM"
    const time12Match = clean.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
    // Period of day e.g. "2 in the afternoon", "2 in afternoon", "7 in the evening", "10 in the morning", "at 2 in the afternoon"
    const periodOfDayMatch = clean.match(
      /\b(?:at\s+|on\s+)?(\d{1,2})(?::(\d{2}))?\s*(?:o'?clock)?\s*(?:in\s+the\s+|in\s+)?(morning|afternoon|evening|night)\b/i
    );
    const periodOfDayPrefixMatch = clean.match(
      /\b(?:in\s+the\s+|in\s+)?(morning|afternoon|evening|night)\s+(?:at\s+|on\s+)?(\d{1,2})(?::(\d{2}))?\s*(?:o'?clock)?\b/i
    );
    // 24-hour e.g. "17:00", "14:30"
    const time24Match = clean.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
    // Hinglish e.g. "5 baje", "10 baje", "sham 5 baje", "subah 10 baje"
    const bajeMatch = clean.match(/\b(?:(subah|sham|shaam|dopahar|raat)\s+)?(\d{1,2})(?::(\d{2}))?\s*baje\b/i);

    if (time12Match) {
      let hour = parseInt(time12Match[1], 10);
      const minute = time12Match[2] ? parseInt(time12Match[2], 10) : 0;
      const meridiem = time12Match[3].toLowerCase();
      if (meridiem === "pm" && hour < 12) hour += 12;
      if (meridiem === "am" && hour === 12) hour = 0;
      parsedTime = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    } else if (periodOfDayMatch) {
      let hour = parseInt(periodOfDayMatch[1], 10);
      const minute = periodOfDayMatch[2] ? parseInt(periodOfDayMatch[2], 10) : 0;
      const period = periodOfDayMatch[3].toLowerCase();
      if ((period === "afternoon" || period === "evening" || period === "night") && hour < 12) {
        hour += 12;
      } else if (period === "morning" && hour === 12) {
        hour = 0;
      }
      parsedTime = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    } else if (periodOfDayPrefixMatch) {
      const period = periodOfDayPrefixMatch[1].toLowerCase();
      let hour = parseInt(periodOfDayPrefixMatch[2], 10);
      const minute = periodOfDayPrefixMatch[3] ? parseInt(periodOfDayPrefixMatch[3], 10) : 0;
      if ((period === "afternoon" || period === "evening" || period === "night") && hour < 12) {
        hour += 12;
      } else if (period === "morning" && hour === 12) {
        hour = 0;
      }
      parsedTime = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    } else if (bajeMatch) {
      const modifier = bajeMatch[1]?.toLowerCase();
      let hour = parseInt(bajeMatch[2], 10);
      const minute = bajeMatch[3] ? parseInt(bajeMatch[3], 10) : 0;
      if (modifier === "sham" || modifier === "shaam" || modifier === "raat") {
        if (hour < 12) hour += 12;
      } else if (modifier === "subah") {
        if (hour === 12) hour = 0;
      } else {
        // In natural Hinglish: 1-7 is afternoon/evening PM, 8-11 is morning AM
        if (hour >= 1 && hour <= 7) hour += 12;
      }
      parsedTime = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    } else if (time24Match) {
      parsedTime = `${String(time24Match[1]).padStart(2, "0")}:${String(time24Match[2]).padStart(2, "0")}`;
    }

    // 5. Parse Duration
    let durationMinutes = 60; // default 1 hour
    const hourDuration = clean.match(/\bfor\s+(one|1|two|2|three|3)\s+hours?\b/i) || clean.match(/\b(one|1|two|2)\s+ghante?\b/i);
    const minuteDuration = clean.match(/\bfor\s+(\d+)\s+min(?:ute)?s?\b/i) || clean.match(/\b(\d+)\s+min(?:ute)?s?\s*(?:ke\s+liye)?\b/i);
    const halfHour = clean.match(/\b(?:for\s+half\s+an\s+hour|aadha\s+ghanta|aadhe\s+ghante)\b/i);

    if (minuteDuration && minuteDuration[1]) {
      durationMinutes = parseInt(minuteDuration[1], 10);
    } else if (halfHour) {
      durationMinutes = 30;
    } else if (hourDuration && hourDuration[1]) {
      const word = hourDuration[1].toLowerCase();
      if (word === "two" || word === "2") durationMinutes = 120;
      else if (word === "three" || word === "3") durationMinutes = 180;
      else durationMinutes = 60;
    }

    // 6. Parse Location
    let location: string | undefined = undefined;
    const locationMatch =
      clean.match(/\blocation\s+(?:to|at|is)\s+(?:the\s+)?([^,.]+)/i) ||
      clean.match(/\bto\s+the\s+(office|home|conference\s+room|boardroom|studio)\b/i) ||
      clean.match(/\bat\s+(?:the\s+)?(office|home|conference\s+room|boardroom|studio|my\s+office)\b/i) ||
      clean.match(/\bat\s+([a-zA-Z0-9\s]+?)(?:\s+(?:tomorrow|today|yesterday|on\s+\d+|on\s+[a-z]+|with\s+|for\s+\d+|and\s+generate|$))/i) ||
      clean.match(/\b(office|home)\s+mein\b/i);

    if (locationMatch && locationMatch[1]) {
      location = locationMatch[1].trim();
      location = location.charAt(0).toUpperCase() + location.slice(1);
    }

    // 7. Parse Attendees
    const attendees: string[] = [];
    const stopWords = new Set([
      "tomorrow",
      "today",
      "yesterday",
      "at",
      "on",
      "for",
      "every",
      "next",
      "this",
      "kal",
      "aaj",
      "baje",
      "sham",
      "shaam",
      "subah",
      "dopahar",
      "raat",
      "mein",
      "me",
      "ke",
      "saath",
      "one",
      "two",
      "three",
      "hour",
      "hours",
      "minute",
      "minutes",
      "am",
      "pm",
      "in",
      "the",
      "morning",
      "afternoon",
      "evening",
      "night",
      "oclock",
      "o'clock",
      "from",
      "to",
      "till",
      "until",
      "ko",
      "tarikh",
      "tareekh",
      "st",
      "nd",
      "rd",
      "th",
      "and",
      "generate",
      "link",
      "google",
      "meet",
      // Month names & abbreviations
      "january",
      "february",
      "march",
      "april",
      "may",
      "june",
      "july",
      "august",
      "september",
      "october",
      "november",
      "december",
      "jan",
      "feb",
      "mar",
      "apr",
      "jun",
      "jul",
      "aug",
      "sep",
      "sept",
      "oct",
      "nov",
      "dec",
      "janwari",
      "janwary",
      "farwari",
      "farwary",
      "fabrwari",
      "mai",
      "joon",
      "julai",
      "julaai",
      "agast",
      "sitambar",
      "sitamber",
      "aktoobar",
      "navambar",
      "navamber",
      "novambar",
      "disambar",
      "disamber",
      // Weekdays
      "sunday",
      "monday",
      "tuesday",
      "wednesday",
      "thursday",
      "friday",
      "saturday",
      "somwar",
      "somvaar",
      "mangalwar",
      "mangalvaar",
      "budhwar",
      "budhvaar",
      "guruwar",
      "guruvaar",
      "brihaspatiwar",
      "shukrawar",
      "shukravaar",
      "jumma",
      "shaniwar",
      "shanivaar",
      "raviwar",
      "itwar",
    ]);

    const withAttendeeMatch =
      clean.match(/\bwith\s+([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/i) ||
      clean.match(/\bwith\s+([a-zA-Z]+(?:\s+[a-zA-Z]+)*)\b/i) ||
      clean.match(/\b([a-zA-Z]+(?:\s+[a-zA-Z]+)*)\s+ke\s+saath\b/i);

    if (withAttendeeMatch && withAttendeeMatch[1]) {
      const parts = withAttendeeMatch[1].trim().split(/\s+/);
      const filteredParts: string[] = [];
      for (const p of parts) {
        if (stopWords.has(p.toLowerCase())) break;
        filteredParts.push(p);
      }
      if (filteredParts.length > 0) {
        const att = filteredParts.join(" ");
        const forbidden = ["me", "us", "them", "everyone", "all"];
        if (!forbidden.includes(att.toLowerCase())) {
          const capAtt = att
            .split(" ")
            .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
            .join(" ");
          attendees.push(capAtt);
        }
      }
    }

    // 8. Parse Reminders
    let reminderMinutes: number | undefined = undefined;
    const reminderMatch =
      clean.match(/\bremind\s+(?:me\s+)?(\d+)\s+min(?:ute)?s?\s*(?:before|pehle)?\b/i) ||
      clean.match(/\b(\d+)\s+min(?:ute)?s?\s+pehle\s+reminder\b/i) ||
      clean.match(/\breminder\s+(\d+)\s+min(?:ute)?s?\b/i);

    if (reminderMatch && reminderMatch[1]) {
      reminderMinutes = parseInt(reminderMatch[1], 10);
    }

    // 9. All-Day Event Classification
    const isExplicitAllDay = /\b(?:all[\s-]day|whole[\s-]day|full[\s-]day|din\s+bhar|pura\s+din|poora\s+din)\b/i.test(clean);
    const isReminder = /\breminder\s+for\b/i.test(clean);
    const isGenericEventWithoutTime =
      !parsedTime &&
      /\b(?:event|reminder|task)\b/i.test(clean) &&
      !/\b(?:meeting|call|sync|discussion|catchup|interview)\b/i.test(clean);
    const isAllDay = isExplicitAllDay || isReminder || isGenericEventWithoutTime;

    // 10. Meeting Type / Google Meet Detection
    const isOnlineMeeting = /\b(?:online\s+meeting|virtual\s+meeting|video\s+meeting|video\s+call|google\s+meet)\b/i.test(clean);
    const hasMeetRequest =
      /\b(?:generate|create|add|include)\s+(?:a\s+)?(?:google\s+)?meet\s+link\b/i.test(clean) ||
      /\b(?:with\s+a\s+google\s+meet\s+link|with\s+meet\s+link)\b/i.test(clean);
    const createMeet = (isOnlineMeeting || hasMeetRequest || action === "create") && !isAllDay;

    // 11. Parse Summary / Title / Target Query
    let summary: string | undefined = undefined;
    let targetQuery: string | undefined = undefined;

    // Explicit title keywords: "named Mayank", "called Team Sync", "called Project Discussion", "titled Sprint Review", "as Mayank"
    const explicitTitleMatch =
      clean.match(/\b(?:named|called|titled)\s+([a-zA-Z0-9\s]+?)(?:\s+(?:tomorrow|today|yesterday|on\s+\d+|on\s+[a-z]+|at\s+\d+|with\s+|for\s+\d+|and\s+generate))/i) ||
      clean.match(/\b(?:named|called|titled)\s+([a-zA-Z0-9\s]+)$/i) ||
      clean.match(/\bevent\s+as\s+([a-zA-Z0-9\s]+?)(?:\s+(?:tomorrow|today|yesterday|on\s+\d+|on\s+[a-z]+|at\s+\d+|with\s+|for\s+\d+))/i) ||
      clean.match(/\b(?:event\s+as|as)\s+([a-zA-Z0-9\s]+)$/i);

    if (explicitTitleMatch && explicitTitleMatch[1]) {
      const rawTitle = explicitTitleMatch[1].trim();
      if (rawTitle.length > 0 && !stopWords.has(rawTitle.toLowerCase())) {
        summary = rawTitle
          .split(" ")
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
          .join(" ");
        targetQuery = summary;
      }
    }

    // Action-specific target title extraction:
    // e.g. "Delete my Project Discussion meeting", "Move my Project Review meeting to 5 PM",
    // "Delete my Standup meeting", "Cancel the Design Sync event"
    if (!summary && (action === "delete" || action === "update" || action === "duplicate" || action === "search")) {
      const targetMatch = clean.match(
        /\b(?:delete|cancel|remove|drop|erase|update|move|reschedule|postpone|shift|duplicate|repeat|find|search)\s+(?:my\s+|the\s+|an?\s+)?(?:meeting\s+called\s+|event\s+called\s+)?([a-zA-Z0-9\s]+?)(?:\s+(?:meeting|call|event|to\s+\d+|at\s+\d+|on\s+\d+|tomorrow|today|yesterday)|$)/i
      );
      if (targetMatch && targetMatch[1]) {
        const rawTarget = targetMatch[1].trim();
        const isTimeOrDate =
          /^(?:\d{1,2}(?::\d{2})?\s*(?:am|pm)|\d{1,2}(?:st|nd|rd|th)?\s+[a-z]+|tomorrow|today|yesterday|this\s+week)$/i.test(
            rawTarget
          );
        if (
          rawTarget.length > 0 &&
          !isTimeOrDate &&
          !stopWords.has(rawTarget.toLowerCase()) &&
          !["meeting", "call", "event", "all", "upcoming"].includes(rawTarget.toLowerCase())
        ) {
          summary = rawTarget
            .split(" ")
            .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
            .join(" ");
          targetQuery = summary;
        }
      }
    }

    if (!summary) {
      if (clean.includes("project submission")) {
        summary = "Project Submission";
        targetQuery = "Project Submission";
      } else if (clean.includes("project discussion")) {
        summary = "Project Discussion";
        targetQuery = "Project Discussion";
      } else if (clean.includes("project work")) {
        summary = "Project Work";
        targetQuery = "Project Work";
      } else if (clean.includes("project review")) {
        summary = "Project Review";
        targetQuery = "Project Review";
      } else if (clean.includes("team sync")) {
        summary = "Team Sync";
        targetQuery = "Team Sync";
      } else if (clean.includes("team meeting")) {
        summary = "Team Meeting";
        targetQuery = "Team Meeting";
      } else if (clean.includes("sprint planning")) {
        summary = "Sprint Planning";
        targetQuery = "Sprint Planning";
      } else if (attendees.length > 0) {
        summary = `Meeting with ${attendees[0]}`;
        targetQuery = `Meeting with ${attendees[0]}`;
      } else {
        // Fallback title from action context
        if (clean.includes("meeting") || clean.includes("call")) {
          summary = "Meeting";
        } else if (clean.includes("reminder")) {
          summary = "Reminder";
        } else {
          summary = "Calendar Event";
        }
        targetQuery = summary;
      }
    }

    // For updates / moves / deletes / duplicates:
    if (action === "update" || action === "delete" || action === "duplicate" || action === "search") {
      if (!targetQuery && summary && summary !== "Meeting" && summary !== "Calendar Event") {
        targetQuery = summary;
      }
      if (!targetQuery && clean.includes("meeting")) {
        targetQuery = "meeting";
      }
    }

    // 12. Required-Field Validation
    const missingFields: string[] = [];
    if (action === "create") {
      // Title is required
      if (!summary) {
        missingFields.push("title");
      }
      // Date is required for both timed and all-day events
      if (!parsedDate && !recurrence) {
        missingFields.push("date");
      }
      // Time is required ONLY for timed events (never required for all-day events)
      if (!isAllDay && !parsedTime && !recurrence) {
        missingFields.push("time");
      }
    }

    return {
      action,
      summary: summary || "Calendar Event",
      targetQuery,
      targetDate,
      date: parsedDate,
      time: parsedTime,
      durationMinutes,
      isAllDay,
      location,
      attendees: attendees.length > 0 ? attendees : undefined,
      recurrence,
      recurrenceLabel,
      reminderMinutes,
      reminderMethod: "popup",
      missingFields: missingFields.length > 0 ? missingFields : undefined,
      createMeet,
      rawText: raw,
    };
  }
}
