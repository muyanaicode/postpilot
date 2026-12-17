// PostPilot v1.0 — Single Reusable Unfocused Silent Worker Window (FM-080 Immune).
// Guarantees zero focus stealing across both manual Workbench publishing and Agent Bridge runs.

let cachedWorkerWindowId: number | null = null;
let workerWindowPromise: Promise<number> | null = null;

async function isValidWindow(windowId: number): Promise<boolean> {
  try {
    const win = await chrome.windows.get(windowId);
    return Boolean(win && typeof win.id === "number");
  } catch {
    return false;
  }
}

export async function ensureSilentWorkerWindow(): Promise<number> {
  if (cachedWorkerWindowId !== null && (await isValidWindow(cachedWorkerWindowId))) {
    return cachedWorkerWindowId;
  }
  if (workerWindowPromise) return workerWindowPromise;

  workerWindowPromise = (async () => {
    const created = await chrome.windows.create({
      url: "about:blank",
      type: "normal",
      focused: false,
      width: 1280,
      height: 860,
    });
    const id = created?.id;
    if (typeof id !== "number") throw new Error("WORKER_WINDOW_CREATE_FAILED");
    cachedWorkerWindowId = id;
    return id;
  })();

  try {
    return await workerWindowPromise;
  } finally {
    workerWindowPromise = null;
  }
}

export async function openSilentBackgroundTab(url: string): Promise<chrome.tabs.Tab> {
  const windowId = await ensureSilentWorkerWindow();
  // The dedicated worker window is created with focused: false and never focused,
  // so keeping the tab active inside it avoids Chrome's hidden-tab timer freezing
  // without ever stealing OS/browser focus (FM-080 immune).
  const tab = await chrome.tabs.create({
    windowId,
    url,
    active: true,
  });
  if (typeof tab.id !== "number") throw new Error("WORKER_TAB_CREATE_FAILED");
  return tab;
}

export async function waitForTabComplete(tabId: number, timeoutMs = 45_000): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      fn();
    };
    const timer = setTimeout(() => {
      finish(() => reject(new Error("TAB_LOAD_TIMEOUT")));
    }, timeoutMs);

    const onUpdated = (updatedId: number, info: chrome.tabs.TabChangeInfo) => {
      if (updatedId === tabId && info.status === "complete") {
        finish(resolve);
      }
    };
    const onRemoved = (removedId: number) => {
      if (removedId === tabId) {
        finish(() => reject(new Error("TAB_CLOSED_DURING_LOAD")));
      }
    };
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs
      .get(tabId)
      .then((current) => {
        if (current.status === "complete" && !current.pendingUrl) {
          finish(resolve);
        }
      })
      .catch(() => {
        finish(() => reject(new Error("TAB_CLOSED_DURING_LOAD")));
      });
  });
}

export function scheduleTabClose(tabId: number, delayMs = 1000): void {
  setTimeout(() => {
    chrome.tabs.remove(tabId).catch(() => {
      // Tab already closed
    });
  }, delayMs);
}
