// PostPilot v1.0 — Local Bridge Poller (127.0.0.1:8797, multi-extension version-aware pairing).

const BRIDGE_KEY_STORAGE = "postpilot.v1.bridgeKey";
const BRIDGE_URL_STORAGE = "postpilot.v1.bridgeUrl";
const DEFAULT_BRIDGE_URL = "http://127.0.0.1:8797";

export type BridgeCommand = {
  id: string;
  action: string;
  payload?: Record<string, unknown>;
};

export type BridgeCommandHandler = (cmd: BridgeCommand) => Promise<unknown>;

async function getBridgeConfig(): Promise<{ url: string; key: string }> {
  const bag = await chrome.storage.local.get([BRIDGE_KEY_STORAGE, BRIDGE_URL_STORAGE]);
  let key = typeof bag[BRIDGE_KEY_STORAGE] === "string" ? bag[BRIDGE_KEY_STORAGE] : "";
  if (key.length < 24) {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    key = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    await chrome.storage.local.set({ [BRIDGE_KEY_STORAGE]: key });
  }
  const url =
    typeof bag[BRIDGE_URL_STORAGE] === "string" && bag[BRIDGE_URL_STORAGE]
      ? bag[BRIDGE_URL_STORAGE]
      : DEFAULT_BRIDGE_URL;
  return { url: url.replace(/\/$/, ""), key };
}

let running = false;
let activeAbort: AbortController | null = null;
let pairedUrl = "";

export async function startBridgePoller(handler: BridgeCommandHandler): Promise<void> {
  if (running) return;
  running = true;

  if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === "local" && changes[BRIDGE_URL_STORAGE]) {
        pairedUrl = "";
        activeAbort?.abort();
      }
    });
  }

  while (running) {
    try {
      const { url, key } = await getBridgeConfig();
      if (pairedUrl !== url) {
        const hello = await fetch(`${url}/v1/extension/hello`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            key,
            extensionId: chrome.runtime.id,
            version: chrome.runtime.getManifest().version || "1.0.0",
            engineCapabilities: ["dom-recipe", "biliup", "cdp"],
          }),
          signal: AbortSignal.timeout(5000),
        });
        if (!hello.ok) {
          await new Promise((r) => setTimeout(r, 3000));
          continue;
        }
        pairedUrl = url;
      }

      const controller = new AbortController();
      activeAbort = controller;
      const timer = setTimeout(() => controller.abort(), 30_000);
      let pollRes: Response;
      try {
        pollRes = await fetch(`${url}/v1/extension/poll?key=${encodeURIComponent(key)}`, {
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
        if (activeAbort === controller) activeAbort = null;
      }
      if (pollRes.status === 401) {
        pairedUrl = "";
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      if (pollRes.status === 204) continue;
      if (!pollRes.ok) {
        pairedUrl = "";
        await new Promise((r) => setTimeout(r, 2500));
        continue;
      }

      const cmd = (await pollRes.json()) as BridgeCommand;
      let ok = true;
      let result: unknown;
      let error: string | undefined;
      try {
        result = await handler(cmd);
      } catch (err) {
        ok = false;
        error = err instanceof Error ? err.message : String(err);
      }

      await fetch(`${url}/v1/extension/result`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key, id: cmd.id, ok, ...(ok ? { result } : { error }) }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      const switched = pairedUrl === "";
      pairedUrl = "";
      await new Promise((r) => setTimeout(r, switched ? 150 : 3000));
    }
  }
}
