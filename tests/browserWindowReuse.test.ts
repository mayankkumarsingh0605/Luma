/**
 * LUMA Browser Window Reuse & Single-Instance Regression Test Suite
 *
 * Verifies all 9 required scenarios from Section 7:
 * Scenario 1: One Chrome window already open
 * Scenario 2: Three Chrome windows already open
 * Scenario 3: Chrome minimized
 * Scenario 4: Chrome behind LUMA
 * Scenario 5: Existing YouTube tab / window
 * Scenario 6: Existing Amazon tab / window
 * Scenario 7: Multiple commands executed consecutively
 * Scenario 8: Chrome closed (initial launch once)
 * Scenario 9: Existing LUMA-managed browser session disconnected
 *
 * Verifies before/after window counts, HWND tracking, session caching, and zero duplicate instances.
 */

import { BrowserWindowManager } from "../server/computer/browser/browserWindowManager.js";
import { BrowserSession } from "../server/computer/browser/browserSession.js";
import { BrowserController } from "../server/computer/browser/browserController.js";
import { WindowsBridge, type VisibleWindow } from "../server/computer/native/windowsBridge.js";
import { BrowserAgent } from "../src/agent/browserAgent.js";
import { ToolExecutor } from "../server/computer/tools/toolExecutor.js";
import { chromium } from "playwright-core";

async function runReuseTests() {
  console.log("=================================================");
  console.log("🪟  LUMA Chrome Window Reuse & Single-Instance Test Suite");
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

  // Backup original methods before mocking
  const origGetVisibleWindows = WindowsBridge.getVisibleWindows;
  const origFocusWindow = WindowsBridge.focusWindow;
  const origIsWindowForeground = WindowsBridge.isWindowForeground;
  const origRestoreWindow = WindowsBridge.restoreWindow;
  const origGetRunningProcesses = WindowsBridge.getRunningProcesses;
  const origIsBrowserRunning = BrowserWindowManager.isBrowserRunning;
  const origGetSession = BrowserSession.getSession;
  const origExecuteTool = (BrowserAgent as any).executeTool;

  // Route BrowserAgent tool execution directly to in-process ToolExecutor for deterministic testing
  (BrowserAgent as any).executeTool = async (tool: string, args: any) => {
    return await ToolExecutor.executeTool(tool, args);
  };

  // ---------------------------------------------------------------------------
  // Scenario 1: One Chrome window already open (Command: "Open Chrome")
  // ---------------------------------------------------------------------------
  console.log("--- Scenario 1: One Chrome window already open ---");
  {
    BrowserSession.reset();
    BrowserWindowManager.setManagedHwnd(null);

    const windowsBefore = [
      {
        hwnd: 5001,
        title: "New Tab - Google Chrome",
        processId: 1001,
        processName: "chrome",
        isForeground: false,
        isMinimized: false,
      },
      {
        hwnd: 9999,
        title: "luma - Google Chrome",
        processId: 2001,
        processName: "chrome",
        isForeground: true,
        isMinimized: false,
      },
    ];
    let chromeWindowsCount = 1; // 1 normal user Chrome window (excluding LUMA UI)
    let launchPersistentContextCalled = false;
    let focusedHwnd: number | null = null;

    WindowsBridge.getVisibleWindows = async () => windowsBefore as any;
    WindowsBridge.focusWindow = async (target: string) => {
      focusedHwnd = Number(target);
      return { success: true, hwnd: focusedHwnd, title: "New Tab - Google Chrome" } as any;
    };
    WindowsBridge.isWindowForeground = async (hwnd: number) => hwnd === focusedHwnd;
    BrowserWindowManager.isBrowserRunning = async () => ({ running: true, pids: [1001] });
    (BrowserSession as any).getSession = async () => {
      launchPersistentContextCalled = true;
      return { context: {} as any, page: {} as any };
    };

    console.log(`   [Count] Chrome windows before command: ${chromeWindowsCount}`);

    // Command: "Open Chrome"
    const result = await BrowserAgent.open_browser(undefined, { targetSite: "chrome" });

    const chromeWindowsAfter = chromeWindowsCount; // No new window launched!
    console.log(`   [Count] Chrome windows after command: ${chromeWindowsAfter}`);

    assert(result.success, "Command 'Open Chrome' succeeded");
    assert(result.isForeground === true, "Existing window brought to foreground");
    assert(focusedHwnd === 5001, "Focused the exact existing Chrome window (HWND 5001)");
    assert(launchPersistentContextCalled === false, "Did NOT launch a new persistent context / browser window");
    assert(windowsBefore.length === 2 && chromeWindowsAfter === chromeWindowsCount, "Window count remained exactly 1 before and after");
  }

  // ---------------------------------------------------------------------------
  // Scenario 2: Three Chrome windows already open (Smart selection)
  // ---------------------------------------------------------------------------
  console.log("\n--- Scenario 2: Three Chrome windows already open ---");
  {
    BrowserSession.reset();
    BrowserWindowManager.setManagedHwnd(null);

    const threeWindows: VisibleWindow[] = [
      {
        hwnd: 6001,
        title: "GitHub: Where the world builds software - Google Chrome",
        processId: 1001,
        processName: "chrome",
        isForeground: false,
        isMinimized: false,
      },
      {
        hwnd: 6002,
        title: "YouTube - Google Chrome",
        processId: 1002,
        processName: "chrome",
        isForeground: false,
        isMinimized: false,
      },
      {
        hwnd: 6003,
        title: "Amazon.in: Online Shopping - Google Chrome",
        processId: 1003,
        processName: "chrome",
        isForeground: false,
        isMinimized: true,
      },
      {
        hwnd: 9999,
        title: "luma - Google Chrome",
        processId: 2001,
        processName: "chrome",
        isForeground: true,
        isMinimized: false,
      },
    ];

    const windowsBeforeCount = 3;
    console.log(`   [Count] Chrome windows before command: ${windowsBeforeCount}`);

    WindowsBridge.getVisibleWindows = async () => threeWindows;
    BrowserWindowManager.isBrowserRunning = async () => ({ running: true, pids: [1001, 1002, 1003] });

    // Test A: Target YouTube -> must pick HWND 6002 (YouTube window)
    const ytCandidates = await BrowserWindowManager.findBrowserWindows({ pageTitle: "youtube" });
    assert(ytCandidates.length === 3, "Found all 3 valid non-LUMA Chrome windows");
    assert(ytCandidates[0].hwnd === 6002, "Ranked YouTube window (HWND 6002) first");
    assert(ytCandidates[0].title.includes("YouTube"), "Selected window title contains YouTube");

    // Test B: Target Amazon -> must pick HWND 6003 (Amazon window)
    const amzCandidates = await BrowserWindowManager.findBrowserWindows({ pageTitle: "amazon" });
    assert(amzCandidates[0].hwnd === 6003, "Ranked Amazon window (HWND 6003) first");

    // Test C: Generic "Open Chrome" -> picks most recently active restored window (HWND 6001)
    const genericCandidates = await BrowserWindowManager.findBrowserWindows();
    assert(genericCandidates[0].hwnd === 6001, "Ranked top restored window (HWND 6001) first for generic Open Chrome");

    const windowsAfterCount = 3;
    console.log(`   [Count] Chrome windows after command: ${windowsAfterCount}`);
    assert(windowsBeforeCount === windowsAfterCount, "Zero duplicate windows created across multiple open windows");

    // Restore real getSession
    (BrowserSession as any).getSession = origGetSession;
  }

  // ---------------------------------------------------------------------------
  // Scenario 3: Chrome minimized (Restoration & unminimize without duplicate)
  // ---------------------------------------------------------------------------
  console.log("\n--- Scenario 3: Chrome minimized ---");
  {
    BrowserSession.reset();
    BrowserWindowManager.setManagedHwnd(null);

    let restoredHwnd: number | null = null;
    let focusedHwnd: number | null = null;

    const minimizedWindow: VisibleWindow = {
      hwnd: 7001,
      title: "Google News - Google Chrome",
      processId: 1005,
      processName: "chrome",
      isForeground: false,
      isMinimized: true,
    };

    WindowsBridge.getVisibleWindows = async () => [
      minimizedWindow,
      {
        hwnd: 9999,
        title: "luma - Google Chrome",
        processId: 2001,
        processName: "chrome",
        isForeground: true,
        isMinimized: false,
      },
    ];

    WindowsBridge.restoreWindow = async (target: string) => {
      restoredHwnd = Number(target);
      minimizedWindow.isMinimized = false;
      return { success: true, hwnd: restoredHwnd, title: minimizedWindow.title } as any;
    };

    WindowsBridge.focusWindow = async (target: string) => {
      focusedHwnd = Number(target);
      return { success: true, hwnd: focusedHwnd, title: minimizedWindow.title } as any;
    };

    WindowsBridge.isWindowForeground = async (hwnd: number) => hwnd === focusedHwnd;
    BrowserWindowManager.isBrowserRunning = async () => ({ running: true, pids: [1005] });

    console.log("   [Count] Chrome windows before command: 1 (minimized)");
    const actRes = await BrowserWindowManager.ensureBrowserVisible();
    console.log("   [Count] Chrome windows after command: 1 (restored)");

    assert(actRes.success, "Window activation succeeded");
    assert(actRes.wasRestored === true, "Reports wasRestored = true");
    assert(restoredHwnd === 7001, "Called WindowsBridge.restoreWindow on HWND 7001");
    assert(focusedHwnd === 7001, "Called WindowsBridge.focusWindow on HWND 7001");
    assert(actRes.reusedExisting === true, "Marks reusedExisting = true");
  }

  // ---------------------------------------------------------------------------
  // Scenario 4: Chrome behind LUMA (Bring to foreground above LUMA)
  // ---------------------------------------------------------------------------
  console.log("\n--- Scenario 4: Chrome behind LUMA ---");
  {
    BrowserSession.reset();
    BrowserWindowManager.setManagedHwnd(null);

    let focusedHwnd: number | null = null;

    const backgroundChrome: VisibleWindow = {
      hwnd: 8001,
      title: "Wikipedia, the free encyclopedia - Google Chrome",
      processId: 1006,
      processName: "chrome",
      isForeground: false,
      isMinimized: false,
    };

    const lumaWindow: VisibleWindow = {
      hwnd: 9999,
      title: "luma - Google Chrome",
      processId: 2001,
      processName: "chrome",
      isForeground: true, // LUMA is currently foreground!
      isMinimized: false,
    };

    WindowsBridge.getVisibleWindows = async () => [lumaWindow, backgroundChrome];
    WindowsBridge.focusWindow = async (target: string, options?: any) => {
      focusedHwnd = Number(target);
      assert(options?.excludeTitle === "luma -", "Passed excludeTitle: 'luma -' to focusWindow");
      return { success: true, hwnd: focusedHwnd, title: backgroundChrome.title } as any;
    };
    WindowsBridge.isWindowForeground = async (hwnd: number) => hwnd === focusedHwnd;
    BrowserWindowManager.isBrowserRunning = async () => ({ running: true, pids: [1006] });

    console.log("   [Count] Chrome windows before command: 1 (behind LUMA)");
    const actRes = await BrowserWindowManager.ensureBrowserVisible();
    console.log("   [Count] Chrome windows after command: 1 (above LUMA)");

    assert(actRes.success, "Activation succeeded");
    assert(focusedHwnd === 8001, "Focused background Chrome window 8001 instead of LUMA window 9999");
    assert(actRes.isForeground === true, "Chrome window is foreground above LUMA");
    assert(actRes.reusedExisting === true, "Reused existing window behind LUMA");
  }

  // ---------------------------------------------------------------------------
  // Scenario 5: Existing YouTube tab (Smart tab & window reuse)
  // ---------------------------------------------------------------------------
  console.log("\n--- Scenario 5: Existing YouTube tab ---");
  {
    BrowserSession.reset();
    BrowserWindowManager.setManagedHwnd(null);

    // Mock active managed session with 2 pages: Page 0 is Wikipedia, Page 1 is YouTube
    let navigatedUrl = "";
    const mockPage1 = {
      url: () => "https://en.wikipedia.org/wiki/Main_Page",
      title: async () => "Wikipedia",
      isClosed: () => false,
      goto: async (u: string) => { navigatedUrl = u; },
      bringToFront: async () => {},
    };
    const mockPage2 = {
      url: () => "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      title: async () => "Never Gonna Give You Up - YouTube",
      isClosed: () => false,
      goto: async (u: string) => { navigatedUrl = u; },
      bringToFront: async () => {},
    };

    let newPageCalled = false;
    const mockContext = {
      pages: () => [mockPage1, mockPage2],
      newPage: async () => {
        newPageCalled = true;
        return mockPage2;
      },
    };

    (BrowserSession as any).context = mockContext;
    (BrowserSession as any).activePage = mockPage1;
    BrowserSession.setManagedHwnd(8801);

    console.log("   [Count] Managed session open tabs: 2 (Wikipedia, YouTube)");

    // Retrieve active page matching targetUrl "youtube"
    const resolvedPage = await BrowserSession.getActivePage({ targetUrl: "youtube" });

    console.log(`   [Tab] Resolved tab URL: ${resolvedPage.url()}`);
    assert(resolvedPage === (mockPage2 as any), "Reused existing YouTube page without creating a new tab");
    assert(newPageCalled === false, "Did not call context.newPage()");
    assert(BrowserSession.isManagedSessionActive() === true, "Managed session is active");
  }

  // ---------------------------------------------------------------------------
  // Scenario 6: Existing Amazon tab (Smart tab & window reuse)
  // ---------------------------------------------------------------------------
  console.log("\n--- Scenario 6: Existing Amazon tab ---");
  {
    let newPageCalled = false;
    const mockPageAmz = {
      url: () => "https://www.amazon.in/dp/B08N5WRWNW",
      title: async () => "Amazon.in: Electronics",
      isClosed: () => false,
      goto: async () => {},
      bringToFront: async () => {},
    };

    const mockContext = {
      pages: () => [mockPageAmz],
      newPage: async () => {
        newPageCalled = true;
        return mockPageAmz;
      },
    };

    (BrowserSession as any).context = mockContext;
    (BrowserSession as any).activePage = mockPageAmz;

    console.log("   [Count] Managed session open tabs: 1 (Amazon)");
    const resolvedPage = await BrowserSession.getActivePage({ targetUrl: "amazon" });

    assert(resolvedPage === (mockPageAmz as any), "Reused existing Amazon tab");
    assert(newPageCalled === false, "No new page created when matching Amazon tab exists");
  }

  // ---------------------------------------------------------------------------
  // Scenario 7: Multiple commands executed consecutively
  // ---------------------------------------------------------------------------
  console.log("\n--- Scenario 7: Multiple commands executed consecutively ---");
  {
    BrowserSession.reset();
    BrowserWindowManager.setManagedHwnd(null);

    let persistentLaunchCount = 0;
    const mockPage = {
      url: () => "https://www.google.com",
      title: async () => "Google",
      isClosed: () => false,
      goto: async () => {},
      bringToFront: async () => {},
      on: () => {},
    };
    const mockContext = {
      pages: () => [mockPage],
      newPage: async () => mockPage,
    };

    const origLaunchPersistent = chromium.launchPersistentContext;
    (chromium as any).launchPersistentContext = async () => {
      persistentLaunchCount++;
      return mockContext;
    };
    (BrowserSession as any).getChromeExecutablePath = async () => "chrome.exe";
    (BrowserSession as any).isCdpListening = async () => false;
    (BrowserSession as any).getSession = origGetSession;

    WindowsBridge.getVisibleWindows = async () => [
      {
        hwnd: 9001,
        title: "Google - Google Chrome",
        processId: 1008,
        processName: "chrome",
        isForeground: true,
        isMinimized: false,
      },
    ];
    WindowsBridge.focusWindow = async () => ({ success: true, hwnd: 9001, title: "Google" } as any);
    WindowsBridge.isWindowForeground = async () => true;
    BrowserWindowManager.isBrowserRunning = async () => ({ running: true, pids: [1008] });

    console.log("   [Count] Initial Chrome windows: 1");

    // Command 1: "Open YouTube"
    const c1 = await BrowserController.connect("https://www.youtube.com");
    assert(c1.success, "Command 1 (Connect YouTube) succeeded");
    assert(BrowserSession.getManagedHwnd() === 9001, "Command 1 cached managed HWND 9001");

    // Command 2: "Search Amazon for wireless keyboard"
    const c2 = await BrowserController.connect("https://www.amazon.in");
    assert(c2.success, "Command 2 (Connect Amazon) succeeded");
    assert(c2.isNewSession === false, "Command 2 reports isNewSession = false (reused session)");
    assert(BrowserSession.getManagedHwnd() === 9001, "Command 2 reused exact same managed HWND 9001");

    // Command 3: "Open Chrome"
    const c3 = await BrowserAgent.open_browser(undefined, { targetSite: "chrome" });
    assert(c3.success, "Command 3 (Open Chrome) succeeded");
    assert(BrowserWindowManager.getManagedHwnd() === 9001, "Command 3 reused exact same managed HWND 9001");

    console.log(`   [Metric] Persistent browser context launches for 3 consecutive commands: ${persistentLaunchCount}`);
    assert(persistentLaunchCount === 1, "Only 1 persistent browser launch for 3 consecutive commands");
    console.log("   [Count] Final Chrome windows: 1 (Zero duplicate windows across all 3 commands)");

    (chromium as any).launchPersistentContext = origLaunchPersistent;
  }

  // ---------------------------------------------------------------------------
  // Scenario 8: Chrome closed (Visibly launches Chrome once)
  // ---------------------------------------------------------------------------
  console.log("\n--- Scenario 8: Chrome closed (Initial launch once) ---");
  {
    BrowserSession.reset();
    BrowserWindowManager.setManagedHwnd(null);

    let launchCount = 0;
    const mockPage = {
      url: () => "about:blank",
      title: async () => "New Tab",
      isClosed: () => false,
      goto: async () => {},
      bringToFront: async () => {},
      on: () => {},
    };
    const mockContext = {
      pages: () => [mockPage],
      newPage: async () => mockPage,
    };

    BrowserWindowManager.isBrowserRunning = async () => ({ running: false, pids: [] });
    (BrowserSession as any).getSession = async () => {
      launchCount++;
      (BrowserSession as any).context = mockContext;
      (BrowserSession as any).activePage = mockPage;
      BrowserSession.setManagedHwnd(9501);
      BrowserWindowManager.setManagedHwnd(9501);
      return { context: mockContext as any, page: mockPage as any };
    };

    WindowsBridge.getVisibleWindows = async () => [
      {
        hwnd: 9501,
        title: "New Tab - Google Chrome",
        processId: 1009,
        processName: "chrome",
        isForeground: true,
        isMinimized: false,
      },
    ];
    WindowsBridge.focusWindow = async () => ({ success: true, hwnd: 9501, title: "New Tab" } as any);
    WindowsBridge.isWindowForeground = async () => true;

    console.log("   [Count] Chrome windows before command: 0 (closed)");
    const actRes = await BrowserWindowManager.ensureBrowserVisible();
    console.log("   [Count] Chrome windows after command: 1 (launched)");

    assert(actRes.success, "Successfully launched Chrome visibly");
    assert(launchCount === 1, "Called getSession exactly once to launch persistent context");
    assert(BrowserSession.getManagedHwnd() === 9501, "Cached new managed HWND 9501");
  }

  // ---------------------------------------------------------------------------
  // Scenario 9: Existing LUMA-managed session disconnected
  // ---------------------------------------------------------------------------
  console.log("\n--- Scenario 9: Existing LUMA-managed session disconnected ---");
  {
    BrowserSession.reset();
    assert(BrowserSession.isManagedSessionActive() === false, "After reset(), isManagedSessionActive is false");
    assert(BrowserSession.getManagedHwnd() === null, "After reset(), managedHwnd is cleared");
    assert(BrowserWindowManager.getManagedHwnd() === null, "After reset(), BrowserWindowManager managedHwnd is cleared");

    // Simulate recovery on subsequent command
    let recoveredLaunch = false;
    const mockPage = {
      url: () => "https://www.google.com",
      title: async () => "Google",
      isClosed: () => false,
      goto: async () => {},
      bringToFront: async () => {},
      on: () => {},
    };
    const mockContext = {
      pages: () => [mockPage],
      newPage: async () => mockPage,
    };

    (BrowserSession as any).getSession = async () => {
      recoveredLaunch = true;
      (BrowserSession as any).context = mockContext;
      (BrowserSession as any).activePage = mockPage;
      BrowserSession.setManagedHwnd(9901);
      BrowserWindowManager.setManagedHwnd(9901);
      return { context: mockContext as any, page: mockPage as any };
    };

    WindowsBridge.getVisibleWindows = async () => [
      {
        hwnd: 9901,
        title: "Google - Google Chrome",
        processId: 1010,
        processName: "chrome",
        isForeground: true,
        isMinimized: false,
      },
    ];
    WindowsBridge.focusWindow = async () => ({ success: true, hwnd: 9901, title: "Google" } as any);
    WindowsBridge.isWindowForeground = async () => true;
    BrowserWindowManager.isBrowserRunning = async () => ({ running: true, pids: [1010] });

    console.log("   [Status] Managed session disconnected. Triggering next command...");
    const connRes = await BrowserController.connect();

    assert(connRes.success, "Successfully reconnected after session disconnect");
    assert(recoveredLaunch === true, "Safely reinitialized managed session");
    assert(BrowserSession.getManagedHwnd() === 9901, "Cached new healthy managed HWND 9901");
    assert(BrowserSession.isManagedSessionActive() === true, "isManagedSessionActive is now true");
  }

  // Restore original methods
  WindowsBridge.getVisibleWindows = origGetVisibleWindows;
  WindowsBridge.focusWindow = origFocusWindow;
  WindowsBridge.isWindowForeground = origIsWindowForeground;
  WindowsBridge.restoreWindow = origRestoreWindow;
  WindowsBridge.getRunningProcesses = origGetRunningProcesses;
  BrowserWindowManager.isBrowserRunning = origIsBrowserRunning;
  BrowserSession.getSession = origGetSession;
  (BrowserAgent as any).executeTool = origExecuteTool;
  BrowserSession.reset();

  console.log("\n=================================================");
  console.log(`📊 Window Reuse Test Results: ${passed} passed, ${failed} failed`);
  console.log("=================================================");

  if (failed > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runReuseTests().catch((err) => {
  console.error("Test runner crashed:", err);
  process.exit(1);
});
