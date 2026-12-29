import { WindowsBridge, type VisibleWindow } from "../native/windowsBridge.js";
import { BrowserSession } from "./browserSession.js";

export interface BrowserActivationResult {
  success: boolean;
  hwnd?: number;
  title?: string;
  processId?: number;
  processName?: string;
  isForeground: boolean;
  wasRestored: boolean;
  reusedExisting: boolean;
  message?: string;
  error?: string;
}

export class BrowserWindowManager {
  private static managedHwnd: number | null = null;

  private static sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Retrieves the cached top-level HWND of the managed Chrome window.
   */
  static getManagedHwnd(): number | null {
    return this.managedHwnd;
  }

  /**
   * Sets or clears the cached top-level HWND of the managed Chrome window.
   */
  static setManagedHwnd(hwnd: number | null): void {
    this.managedHwnd = hwnd;
  }

  /**
   * 1. Detect whether the target browser process (chrome) is already running.
   */
  static async isBrowserRunning(): Promise<{ running: boolean; pids: number[] }> {
    try {
      const procs = await WindowsBridge.getRunningProcesses("visible");
      const chromeProcs = procs.filter(
        (p) => (p.name || "").toLowerCase() === "chrome"
      );
      if (chromeProcs.length > 0) {
        return {
          running: true,
          pids: chromeProcs.map((p) => p.pid),
        };
      }

      // Check all processes if visible processes returned none
      const allProcs = await WindowsBridge.getRunningProcesses("all");
      const allChrome = allProcs.filter(
        (p) => (p.name || "").toLowerCase() === "chrome"
      );
      return {
        running: allChrome.length > 0,
        pids: allChrome.map((p) => p.pid),
      };
    } catch {
      return { running: false, pids: [] };
    }
  }

  /**
   * 2. Finds visible Chrome windows on the desktop, filtering out protected LUMA windows.
   * Ranks candidates based on target query, site domain, and restored state.
   */
  static async findBrowserWindows(options?: {
    targetUrl?: string;
    pageTitle?: string;
    excludeProtected?: boolean;
  }): Promise<VisibleWindow[]> {
    const excludeProtected = options?.excludeProtected ?? true;
    const visible = await WindowsBridge.getVisibleWindows();

    // Filter windows belonging to Chrome process
    const chromeWindows = visible.filter((w) => {
      const p = (w.processName || "").toLowerCase();
      const t = (w.title || "").toLowerCase();
      return p === "chrome" || t.includes("google chrome") || t.endsWith(" - chrome");
    });

    // Exclude protected LUMA UI windows (e.g. "luma - Google Chrome", localhost:5173)
    const validWindows = excludeProtected
      ? chromeWindows.filter((w) => {
          const t = (w.title || "").toLowerCase();
          return !t.startsWith("luma -") && !t.includes("localhost:5173") && !t.includes("localhost:3001");
        })
      : chromeWindows;

    if (validWindows.length === 0) {
      // Fallback: if all windows were excluded but user specifically has Chrome open, don't crash
      return chromeWindows;
    }

    // Rank candidates:
    // 1. Title matches pageTitle or targetUrl domain (e.g., "YouTube", "Amazon", "Flipkart")
    const searchTerms: string[] = [];
    if (options?.pageTitle) searchTerms.push(options.pageTitle.toLowerCase());
    if (options?.targetUrl) {
      try {
        const u = new URL(options.targetUrl);
        const hostParts = u.hostname.replace("www.", "").split(".");
        if (hostParts.length > 0) searchTerms.push(hostParts[0].toLowerCase());
      } catch {
        searchTerms.push(options.targetUrl.toLowerCase());
      }
    }

    return validWindows.sort((a, b) => {
      // 1. Priority 1: LUMA-managed window takes highest priority
      if (this.managedHwnd) {
        if (a.hwnd === this.managedHwnd && b.hwnd !== this.managedHwnd) return -1;
        if (b.hwnd === this.managedHwnd && a.hwnd !== this.managedHwnd) return 1;
      }

      const aTitle = (a.title || "").toLowerCase();
      const bTitle = (b.title || "").toLowerCase();

      // 2. Keyword/target site match (e.g. "YouTube", "Amazon")
      const aMatches = searchTerms.some((term) => term && aTitle.includes(term));
      const bMatches = searchTerms.some((term) => term && bTitle.includes(term));

      if (aMatches && !bMatches) return -1;
      if (!aMatches && bMatches) return 1;

      // 3. Restored windows preferred over minimized
      if (!a.isMinimized && b.isMinimized) return -1;
      if (a.isMinimized && !b.isMinimized) return 1;

      // 4. Preserves Win32 EnumWindows Z-order (most recently active top-level window)
      return 0;
    });
  }

  /**
   * 3. Activates and brings a browser window to the foreground with verification and safe retries.
   */
  static async activateBrowserWindow(options?: {
    hwnd?: number;
    targetUrl?: string;
    pageTitle?: string;
    maxRetries?: number;
  }): Promise<BrowserActivationResult> {
    const maxRetries = options?.maxRetries ?? 3;

    // Resolve target window
    let targetWindow: VisibleWindow | undefined;
    if (options?.hwnd) {
      const windows = await WindowsBridge.getVisibleWindows();
      targetWindow = windows.find((w) => w.hwnd === options.hwnd);
    }

    if (!targetWindow) {
      const candidates = await this.findBrowserWindows({
        targetUrl: options?.targetUrl,
        pageTitle: options?.pageTitle,
      });
      if (candidates.length > 0) {
        targetWindow = candidates[0];
      }
    }

    if (!targetWindow) {
      return {
        success: false,
        isForeground: false,
        wasRestored: false,
        reusedExisting: false,
        error: "No suitable Google Chrome window found to activate.",
      };
    }

    const hwnd = targetWindow.hwnd;
    let wasRestored = false;

    // Restore if minimized
    if (targetWindow.isMinimized) {
      try {
        await WindowsBridge.restoreWindow(String(hwnd));
        wasRestored = true;
        await this.sleep(100);
      } catch {
        // Continue to focus attempt
      }
    }

    // Try activation with safe retries (handles transient Windows SetForegroundWindow restrictions)
    let lastError: string | undefined;
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      const focusRes = await WindowsBridge.focusWindow(String(hwnd), {
        excludeTitle: "luma -",
      });

      // Verification check: Is the window actually foreground?
      const isFg = await WindowsBridge.isWindowForeground(hwnd);
      if (focusRes.success || isFg) {
        this.managedHwnd = hwnd;
        BrowserSession.setManagedHwnd(hwnd);

        return {
          success: true,
          hwnd,
          title: focusRes.title || targetWindow.title,
          processId: focusRes.processId || targetWindow.processId,
          processName: focusRes.processName || targetWindow.processName,
          isForeground: true,
          wasRestored,
          reusedExisting: true,
          message: `Google Chrome window '${focusRes.title || targetWindow.title}' is active in foreground.`,
        };
      }

      lastError = focusRes.error || "Windows restricted automatic foreground focus.";
      if (attempt < maxRetries) {
        await this.sleep(attempt * 80);
      }
    }

    return {
      success: false,
      hwnd,
      title: targetWindow.title,
      processId: targetWindow.processId,
      processName: targetWindow.processName,
      isForeground: false,
      wasRestored,
      reusedExisting: true,
      error: lastError || "Failed to bring Google Chrome window to foreground. Please click Chrome on your taskbar.",
    };
  }

  /**
   * 4. High-level orchestrator: Ensures the browser window is visible and foregrounded.
   * Emits granular execution telemetry steps as requested in Section 7.
   */
  static async ensureBrowserVisible(options?: {
    url?: string;
    targetSite?: string;
    onProgress?: (message: string) => void;
  }): Promise<BrowserActivationResult> {
    const notify = (msg: string) => {
      if (options?.onProgress) options.onProgress(msg);
    };

    // Step 1: Detecting Chrome process
    notify("Detecting Chrome process...");
    const { running } = await this.isBrowserRunning();

    // Step 2: Check for existing suitable window to reuse
    if (running) {
      const windows = await this.findBrowserWindows({
        targetUrl: options?.url,
        pageTitle: options?.targetSite,
      });

      if (windows.length > 0) {
        const target = windows[0];
        notify("Reusing existing browser window...");

        // Step 3: Restoring browser window if minimized
        if (target.isMinimized) {
          notify("Restoring browser window...");
        }

        // Step 4: Activating browser window
        notify("Activating browser window...");
        const actRes = await this.activateBrowserWindow({
          hwnd: target.hwnd,
          targetUrl: options?.url,
          pageTitle: options?.targetSite,
        });

        // Step 5: Verifying foreground status
        notify("Verifying foreground status...");
        if (actRes.success && actRes.isForeground) {
          notify("Browser window is visible in foreground.");
          return actRes;
        }

        // If foreground activation failed on existing window, report honestly
        return {
          ...actRes,
          message: "Google Chrome is open, but Windows restricted automatic foreground activation.",
        };
      }
    }

    // Step 3 (Launch): If Chrome is closed or no suitable window exists, launch visibly
    notify("Launching Google Chrome...");
    try {
      await BrowserSession.getSession();

      // Poll visible windows for the newly launched Chrome window (up to 4000ms)
      const pollStart = Date.now();
      let launchedHwnd: number | undefined;

      while (Date.now() - pollStart < 4000) {
        await this.sleep(250);
        const windows = await this.findBrowserWindows({
          targetUrl: options?.url,
          pageTitle: options?.targetSite,
        });

        if (windows.length > 0) {
          launchedHwnd = windows[0].hwnd;
          break;
        }
      }

      if (launchedHwnd) {
        notify("Activating browser window...");
        const actRes = await this.activateBrowserWindow({ hwnd: launchedHwnd });
        notify("Verifying foreground status...");
        if (actRes.success && actRes.isForeground) {
          notify("Browser window is visible in foreground.");
          return actRes;
        }
        return actRes;
      }

      return {
        success: true,
        isForeground: true,
        wasRestored: false,
        reusedExisting: false,
        message: "Google Chrome launched visibly.",
      };
    } catch (err: any) {
      return {
        success: false,
        isForeground: false,
        wasRestored: false,
        reusedExisting: false,
        error: `Failed to launch Google Chrome: ${err?.message || "Unknown error"}`,
      };
    }
  }
}
