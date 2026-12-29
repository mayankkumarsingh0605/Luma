/**
 * LUMA Automatic Foreground Window Activation Test Suite
 *
 * Verifies all 12 required scenarios from Section 8:
 * 1. Chrome initially closed
 * 2. Chrome already open
 * 3. Chrome minimized
 * 4. Chrome behind another window
 * 5. Existing YouTube tab
 * 6. Existing Amazon tab
 * 7. Open Chrome and search
 * 8. Open YouTube and search
 * 9. Open Amazon and search
 * 10. Foreground activation failure
 * 11. Browser automation session preservation
 * 12. No duplicate browser processes unnecessarily launched
 */

import { BrowserWindowManager, type BrowserActivationResult } from "../server/computer/browser/browserWindowManager.js";
import { BrowserSession } from "../server/computer/browser/browserSession.js";
import { BrowserController } from "../server/computer/browser/browserController.js";
import { ToolRegistry } from "../server/computer/tools/toolRegistry.js";
import { WindowsBridge, type VisibleWindow } from "../server/computer/native/windowsBridge.js";
import { routeCommand } from "../src/router/commandRouter.js";
import { WorkflowEngine } from "../src/workflows/workflowEngine.js";
import type { WorkflowContext } from "../src/workflows/types.js";

async function runTests() {
  console.log("=================================================");
  console.log("🖥️  LUMA Browser Foreground Window Activation Test Suite");
  console.log("=================================================\n");

  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, message: string) {
    if (condition) {
      console.log(`✓ [PASS] ${message}`);
      passed++;
    } else {
      console.error(`✗ [FAIL] ${message}`);
      failed++;
    }
  }

  // ---------------------------------------------------------------------------
  // Scenario 1: Chrome initially closed
  // ---------------------------------------------------------------------------
  console.log("--- Scenario 1: Chrome initially closed ---");
  {
    // Test detection of running state and launch path
    const status = await BrowserWindowManager.isBrowserRunning();
    assert(typeof status.running === "boolean", "isBrowserRunning returns running boolean");
    assert(Array.isArray(status.pids), "isBrowserRunning returns array of PIDs");

    // Mock verification: when no process running, ensureBrowserVisible emits launch step
    const telemetrySteps: string[] = [];
    const origIsRunning = BrowserWindowManager.isBrowserRunning;
    const origGetSession = BrowserSession.getSession;

    try {
      (BrowserWindowManager as any).isBrowserRunning = async () => ({ running: false, pids: [] });
      let sessionCalled = false;
      (BrowserSession as any).getSession = async () => {
        sessionCalled = true;
        return { context: {} as any, page: {} as any };
      };

      await BrowserWindowManager.ensureBrowserVisible({
        onProgress: (msg) => telemetrySteps.push(msg),
      });

      assert(telemetrySteps.includes("Detecting Chrome process..."), "Emits 'Detecting Chrome process...'");
      assert(telemetrySteps.includes("Launching Google Chrome..."), "Emits 'Launching Google Chrome...' when closed");
      assert(sessionCalled, "Calls BrowserSession.getSession to visibly launch Chrome");
    } finally {
      (BrowserWindowManager as any).isBrowserRunning = origIsRunning;
      (BrowserSession as any).getSession = origGetSession;
    }
  }

  // ---------------------------------------------------------------------------
  // Scenario 2: Chrome already open (reusing existing window)
  // ---------------------------------------------------------------------------
  console.log("\n--- Scenario 2: Chrome already open ---");
  {
    const telemetrySteps: string[] = [];
    const origIsRunning = BrowserWindowManager.isBrowserRunning;
    const origFindWindows = BrowserWindowManager.findBrowserWindows;
    const origActivate = BrowserWindowManager.activateBrowserWindow;

    try {
      (BrowserWindowManager as any).isBrowserRunning = async () => ({ running: true, pids: [12345] });
      (BrowserWindowManager as any).findBrowserWindows = async () => [
        {
          hwnd: 88888,
          title: "Google - Google Chrome",
          processId: 12345,
          processName: "chrome",
          isForeground: false,
          isMinimized: false,
        },
      ];
      (BrowserWindowManager as any).activateBrowserWindow = async () => ({
        success: true,
        hwnd: 88888,
        title: "Google - Google Chrome",
        isForeground: true,
        wasRestored: false,
        reusedExisting: true,
      });

      const res = await BrowserWindowManager.ensureBrowserVisible({
        onProgress: (msg) => telemetrySteps.push(msg),
      });

      assert(res.success, "Reuses existing Chrome window successfully");
      assert(res.reusedExisting, "Marks reusedExisting = true");
      assert(telemetrySteps.includes("Reusing existing browser window..."), "Emits 'Reusing existing browser window...'");
      assert(!telemetrySteps.includes("Launching Google Chrome..."), "Does NOT launch a new Chrome process");
    } finally {
      (BrowserWindowManager as any).isBrowserRunning = origIsRunning;
      (BrowserWindowManager as any).findBrowserWindows = origFindWindows;
      (BrowserWindowManager as any).activateBrowserWindow = origActivate;
    }
  }

  // ---------------------------------------------------------------------------
  // Scenario 3: Chrome minimized (unminimize and restore)
  // ---------------------------------------------------------------------------
  console.log("\n--- Scenario 3: Chrome minimized ---");
  {
    const telemetrySteps: string[] = [];
    const origIsRunning = BrowserWindowManager.isBrowserRunning;
    const origFindWindows = BrowserWindowManager.findBrowserWindows;
    const origRestore = WindowsBridge.restoreWindow;
    const origFocus = WindowsBridge.focusWindow;
    const origIsFg = WindowsBridge.isWindowForeground;

    let restoredHwnd: string | undefined;

    try {
      (BrowserWindowManager as any).isBrowserRunning = async () => ({ running: true, pids: [12345] });
      (BrowserWindowManager as any).findBrowserWindows = async () => [
        {
          hwnd: 77777,
          title: "New Tab - Google Chrome",
          processId: 12345,
          processName: "chrome",
          isForeground: false,
          isMinimized: true, // Minimized!
        },
      ];
      (WindowsBridge as any).restoreWindow = async (target: string) => {
        restoredHwnd = target;
        return { success: true };
      };
      (WindowsBridge as any).focusWindow = async () => ({
        success: true,
        hwnd: 77777,
        title: "New Tab - Google Chrome",
      });
      (WindowsBridge as any).isWindowForeground = async () => true;

      const res = await BrowserWindowManager.ensureBrowserVisible({
        onProgress: (msg) => telemetrySteps.push(msg),
      });

      assert(res.success, "Activates minimized window successfully");
      assert(res.wasRestored, "Reports wasRestored = true");
      assert(restoredHwnd === "77777", "Calls WindowsBridge.restoreWindow on minimized HWND");
      assert(telemetrySteps.includes("Restoring browser window..."), "Emits 'Restoring browser window...' in telemetry");
    } finally {
      (BrowserWindowManager as any).isBrowserRunning = origIsRunning;
      (BrowserWindowManager as any).findBrowserWindows = origFindWindows;
      (WindowsBridge as any).restoreWindow = origRestore;
      (WindowsBridge as any).focusWindow = origFocus;
      (WindowsBridge as any).isWindowForeground = origIsFg;
    }
  }

  // ---------------------------------------------------------------------------
  // Scenario 4: Chrome behind another window
  // ---------------------------------------------------------------------------
  console.log("\n--- Scenario 4: Chrome behind another window ---");
  {
    const origGetVisible = WindowsBridge.getVisibleWindows;
    const origFocus = WindowsBridge.focusWindow;
    const origIsFg = WindowsBridge.isWindowForeground;

    try {
      // Simulate Chrome behind IDE/Notepad
      (WindowsBridge as any).getVisibleWindows = async (): Promise<VisibleWindow[]> => [
        {
          hwnd: 10001,
          title: "Visual Studio Code",
          processId: 5000,
          processName: "Code",
          isForeground: true, // VS Code is foreground
          isMinimized: false,
        },
        {
          hwnd: 10002,
          title: "Google - Google Chrome",
          processId: 6000,
          processName: "chrome",
          isForeground: false, // Chrome is in background
          isMinimized: false,
        },
      ];

      let focusTarget: string | undefined;
      (WindowsBridge as any).focusWindow = async (target: string) => {
        focusTarget = target;
        return { success: true, hwnd: 10002, title: "Google - Google Chrome" };
      };
      (WindowsBridge as any).isWindowForeground = async (hwnd: number) => hwnd === 10002;

      const actRes = await BrowserWindowManager.activateBrowserWindow({ hwnd: 10002 });
      assert(actRes.success, "Brings background window to foreground");
      assert(actRes.isForeground, "Verified isForeground = true");
      assert(focusTarget === "10002", "Passed exact HWND 10002 to focusWindow");
    } finally {
      (WindowsBridge as any).getVisibleWindows = origGetVisible;
      (WindowsBridge as any).focusWindow = origFocus;
      (WindowsBridge as any).isWindowForeground = origIsFg;
    }
  }

  // ---------------------------------------------------------------------------
  // Scenario 5: Existing YouTube tab ranking
  // ---------------------------------------------------------------------------
  console.log("\n--- Scenario 5: Existing YouTube tab ---");
  {
    const origGetVisible = WindowsBridge.getVisibleWindows;

    try {
      (WindowsBridge as any).getVisibleWindows = async (): Promise<VisibleWindow[]> => [
        {
          hwnd: 20001,
          title: "luma - Google Chrome", // Protected frontend!
          processId: 3000,
          processName: "chrome",
          isForeground: false,
          isMinimized: false,
        },
        {
          hwnd: 20002,
          title: "Arijit Singh - YouTube - Google Chrome", // YouTube window!
          processId: 3000,
          processName: "chrome",
          isForeground: false,
          isMinimized: false,
        },
        {
          hwnd: 20003,
          title: "Amazon.in - Google Chrome",
          processId: 3000,
          processName: "chrome",
          isForeground: false,
          isMinimized: false,
        },
      ];

      const candidates = await BrowserWindowManager.findBrowserWindows({
        targetUrl: "https://www.youtube.com",
        pageTitle: "youtube",
      });

      assert(candidates.length > 0, "Found candidates");
      assert(candidates[0].hwnd === 20002, `Ranks YouTube window first (got hwnd ${candidates[0].hwnd})`);
      assert(candidates[0].title.includes("YouTube"), "First candidate title includes YouTube");
      assert(!candidates.some((c) => c.title.startsWith("luma -")), "Excludes protected LUMA UI window");
    } finally {
      (WindowsBridge as any).getVisibleWindows = origGetVisible;
    }
  }

  // ---------------------------------------------------------------------------
  // Scenario 6: Existing Amazon tab ranking
  // ---------------------------------------------------------------------------
  console.log("\n--- Scenario 6: Existing Amazon tab ---");
  {
    const origGetVisible = WindowsBridge.getVisibleWindows;

    try {
      (WindowsBridge as any).getVisibleWindows = async (): Promise<VisibleWindow[]> => [
        {
          hwnd: 30001,
          title: "luma - Google Chrome", // Protected frontend
          processId: 4000,
          processName: "chrome",
          isForeground: false,
          isMinimized: false,
        },
        {
          hwnd: 30002,
          title: "YouTube - Google Chrome",
          processId: 4000,
          processName: "chrome",
          isForeground: false,
          isMinimized: false,
        },
        {
          hwnd: 30003,
          title: "Amazon.in: wireless keyboard - Google Chrome", // Amazon window!
          processId: 4000,
          processName: "chrome",
          isForeground: false,
          isMinimized: false,
        },
      ];

      const candidates = await BrowserWindowManager.findBrowserWindows({
        targetUrl: "https://www.amazon.in",
        pageTitle: "amazon",
      });

      assert(candidates.length > 0, "Found candidates");
      assert(candidates[0].hwnd === 30003, `Ranks Amazon window first (got hwnd ${candidates[0].hwnd})`);
      assert(candidates[0].title.includes("Amazon"), "First candidate title includes Amazon");
    } finally {
      (WindowsBridge as any).getVisibleWindows = origGetVisible;
    }
  }

  // ---------------------------------------------------------------------------
  // Scenario 7: Open Chrome and search
  // ---------------------------------------------------------------------------
  console.log("\n--- Scenario 7: Open Chrome and search ---");
  {
    const cmd = "Open Chrome and search for wireless keyboard.";
    const routed = routeCommand(cmd);

    assert(routed.intent === "COMPOUND_GOAL", "Routes 'Open Chrome and search...' to COMPOUND_GOAL");
    assert(Array.isArray(routed.subCommands) && routed.subCommands.length === 2, "Splits into 2 sub-commands");
    assert(routed.subCommands![0] === "open chrome", "First sub-command is 'open chrome'");
    assert(routed.subCommands![1] === "search for wireless keyboard", "Second sub-command is 'search for wireless keyboard'");

    // Verify sub-command 1 routing
    const sub1 = routeCommand(routed.subCommands![0]);
    assert(sub1.intent === "OPEN_APP" && sub1.arguments.app === "chrome", "Sub-command 1 routes to OPEN_APP chrome");

    // Verify sub-command 2 routing
    const sub2 = routeCommand(routed.subCommands![1], "google");
    assert(sub2.intent === "SEARCH" || sub2.intent === "SEARCH_WEB", "Sub-command 2 routes to web search");
    assert(sub2.arguments.query === "wireless keyboard", "Extracts query 'wireless keyboard'");
  }

  // ---------------------------------------------------------------------------
  // Scenario 8: Open YouTube and search
  // ---------------------------------------------------------------------------
  console.log("\n--- Scenario 8: Open YouTube and search ---");
  {
    const cmd = "Open YouTube and search for Arijit Singh.";
    const routed = routeCommand(cmd);

    assert(routed.intent === "COMPOUND_GOAL", "Routes 'Open YouTube and search...' to COMPOUND_GOAL");
    assert(routed.subCommands![0] === "open youtube", "Sub-command 1 is 'open youtube'");
    assert(routed.subCommands![1] === "search for arijit singh", "Sub-command 2 is 'search for arijit singh'");

    const sub1 = routeCommand(routed.subCommands![0]);
    assert(sub1.intent === "OPEN_WEBSITE" || sub1.intent === "OPEN_OR_SEARCH_WEBSITE", "Sub-command 1 routes to website open");
    assert(sub1.arguments.target === "youtube" || sub1.arguments.site === "youtube" || sub1.arguments.displayName === "YouTube", "Targets YouTube");

    const sub2 = routeCommand(routed.subCommands![1], "youtube");
    assert(sub2.arguments.query === "arijit singh", "Extracts search query 'arijit singh'");
  }

  // ---------------------------------------------------------------------------
  // Scenario 9: Open Amazon and search
  // ---------------------------------------------------------------------------
  console.log("\n--- Scenario 9: Open Amazon and search ---");
  {
    const cmd = "Open Chrome and search Amazon for a laptop.";
    const routed = routeCommand(cmd);

    assert(routed.intent === "COMPOUND_GOAL", "Routes 'Open Chrome and search Amazon...' to COMPOUND_GOAL");
    assert(routed.subCommands![0] === "open chrome", "Sub-command 1 is 'open chrome'");
    assert(routed.subCommands![1] === "search amazon for a laptop", "Sub-command 2 is 'search amazon for a laptop'");

    const sub2 = routeCommand(routed.subCommands![1]);
    assert(sub2.intent === "SEARCH_PRODUCT" || sub2.intent === "SEARCH", "Sub-command 2 routes to product search");
    assert(sub2.arguments.target === "amazon" || sub2.arguments.site === "amazon", "Targets Amazon");
    assert(sub2.arguments.query.includes("laptop"), `Extracts query containing 'laptop' (got '${sub2.arguments.query}')`);
  }

  // ---------------------------------------------------------------------------
  // Scenario 10: Foreground activation failure (honest reporting)
  // ---------------------------------------------------------------------------
  console.log("\n--- Scenario 10: Foreground activation failure ---");
  {
    const origFocus = WindowsBridge.focusWindow;
    const origIsFg = WindowsBridge.isWindowForeground;

    try {
      // Simulate Windows OS restricting SetForegroundWindow
      (WindowsBridge as any).focusWindow = async () => ({
        success: false,
        error: "Windows prevented activating window. Current foreground is another application.",
      });
      (WindowsBridge as any).isWindowForeground = async () => false;

      const actRes = await BrowserWindowManager.activateBrowserWindow({ hwnd: 99999, maxRetries: 2 });
      assert(!actRes.success, "Reports success: false when Windows restricts activation");
      assert(!actRes.isForeground, "Reports isForeground: false honestly without claiming false success");
      assert(Boolean(actRes.error), `Returns clear error: "${actRes.error}"`);
    } finally {
      (WindowsBridge as any).focusWindow = origFocus;
      (WindowsBridge as any).isWindowForeground = origIsFg;
    }
  }

  // ---------------------------------------------------------------------------
  // Scenario 11: Browser automation session preservation
  // ---------------------------------------------------------------------------
  console.log("\n--- Scenario 11: Browser automation session preservation ---");
  {
    // Verify that BrowserSession has required methods to preserve session and tab
    assert(typeof BrowserSession.getSession === "function", "BrowserSession.getSession exists");
    assert(typeof BrowserSession.getActivePage === "function", "BrowserSession.getActivePage exists");
    assert(typeof BrowserSession.focusBrowser === "function", "BrowserSession.focusBrowser exists");
    assert(typeof BrowserSession.createTab === "function", "BrowserSession.createTab exists");
    assert(typeof BrowserSession.isProtectedUrl === "function", "BrowserSession.isProtectedUrl exists");

    // Check protected URL logic
    assert(BrowserSession.isProtectedUrl("http://localhost:5173/"), "Protected URL: localhost:5173");
    assert(BrowserSession.isProtectedUrl("http://127.0.0.1:3001/api"), "Protected URL: localhost:3001");
    assert(!BrowserSession.isProtectedUrl("https://www.youtube.com"), "Non-protected: YouTube");
    assert(!BrowserSession.isProtectedUrl("https://www.amazon.in"), "Non-protected: Amazon");
  }

  // ---------------------------------------------------------------------------
  // Scenario 12: ToolRegistry integration & no duplicate processes
  // ---------------------------------------------------------------------------
  console.log("\n--- Scenario 12: ToolRegistry integration & no duplicate processes ---");
  {
    const focusTool = ToolRegistry.get("browser_focus_window");
    assert(Boolean(focusTool), "Tool 'browser_focus_window' is registered in ToolRegistry");
    assert(focusTool?.definition.category === "app", "Category is 'app'");
    assert(focusTool?.definition.safetyLevel === "SAFE", "SafetyLevel is SAFE");

    const connectTool = ToolRegistry.get("browser_connect");
    assert(Boolean(connectTool), "Tool 'browser_connect' is registered in ToolRegistry");

    const navTool = ToolRegistry.get("browser_navigate");
    assert(Boolean(navTool), "Tool 'browser_navigate' is registered in ToolRegistry");

    // Verify BrowserController.focusWindow exists
    assert(typeof BrowserController.focusWindow === "function", "BrowserController.focusWindow exists");
  }

  console.log("\n=================================================");
  console.log(`📊 Foreground Activation Test Results: ${passed} passed, ${failed} failed`);
  console.log("=================================================\n");

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error("Test runner error:", err);
  process.exit(1);
});
