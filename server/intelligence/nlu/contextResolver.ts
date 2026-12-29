/**
 * LUMA NLU Context Resolver
 *
 * Merges system state, conversation context, current time/date,
 * active window/application, and anaphoric references into NLU interpretation.
 */

export interface NLUContext {
  baseDate?: Date;
  activeApp?: string;
  activeWindow?: string;
  currentUrl?: string;
  recentCommand?: string;
  recentIntent?: string;
  localRouted?: any;
}

export class ContextResolver {
  /**
   * Prepares contextual metadata to feed into the NLU prompt.
   */
  static buildPromptContext(context?: NLUContext): string {
    const now = context?.baseDate || new Date();
    const dateStr = now.toLocaleDateString("en-US", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    });
    const timeStr = now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", hour12: true });
    const isoDate = now.toISOString().slice(0, 10);

    const lines: string[] = [
      `Current Date: ${dateStr} (ISO: ${isoDate})`,
      `Current Time: ${timeStr}`,
    ];

    if (context?.activeApp) {
      lines.push(`Active Application: "${context.activeApp}"`);
    }
    if (context?.activeWindow) {
      lines.push(`Active Window Title: "${context.activeWindow}"`);
    }
    if (context?.currentUrl) {
      lines.push(`Current Browser URL: "${context.currentUrl}"`);
    }
    if (context?.recentIntent) {
      lines.push(`Previous User Intent: "${context.recentIntent}"`);
    }

    return lines.join("\n");
  }

  /**
   * Resolves simple pronoun references locally when obvious from context.
   */
  static resolveAnaphora(command: string, context?: NLUContext): { resolvedCommand: string; anaphoraResolved: boolean } {
    const clean = command.trim();
    if (!context?.activeApp) {
      return { resolvedCommand: clean, anaphoraResolved: false };
    }

    // "close it" -> "close <activeApp>"
    if (/^(?:close\s+it|ise\s+band\s+karo|band\s+kar\s+do)$/i.test(clean)) {
      return {
        resolvedCommand: `close ${context.activeApp}`,
        anaphoraResolved: true,
      };
    }

    // "minimize it" -> "minimize <activeApp>"
    if (/^(?:minimize\s+it|ise\s+chhota\s+karo)$/i.test(clean)) {
      return {
        resolvedCommand: `minimize ${context.activeApp}`,
        anaphoraResolved: true,
      };
    }

    return { resolvedCommand: clean, anaphoraResolved: false };
  }
}
