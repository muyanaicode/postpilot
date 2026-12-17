// PostPilot v1.0 — Clean-Room Zero-Dependency Chrome DevTools Protocol (CDP) Engine.
// Author: MuYan AI (MIT). Executes trusted DOM.setFileInputFiles, Input.insertText, and
// Input.dispatchMouseEvent on background/unfocused pages without ever calling Page.bringToFront().

export interface CdpTargetInfo {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

export interface CdpStepAction {
  op: "upload_file" | "insert_text" | "click_trusted" | "evaluate_check";
  selectors?: string[];
  filePaths?: string[];
  text?: string;
  expression?: string;
}

export interface CdpExecutionReport {
  ok: true;
  engine: "cdp";
  targetUrl: string;
  stepsCompleted: number;
  details: Array<{ op: string; ok: boolean; matchedSelector?: string; result?: unknown }>;
}

export async function listCdpPages(debugPort: number): Promise<CdpTargetInfo[]> {
  const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`CDP_LIST_HTTP_${res.status}`);
  const targets = (await res.json()) as CdpTargetInfo[];
  return targets.filter((t) => t.type === "page" && Boolean(t.webSocketDebuggerUrl));
}

export class CdpSession {
  private nextId = 0;
  private pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();

  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data)) as {
        id?: number;
        result?: unknown;
        error?: { message?: string };
      };
      if (msg.id === undefined) return;
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) entry.reject(new Error(msg.error.message || "CDP_PROTOCOL_ERROR"));
      else entry.resolve(msg.result);
    });
  }

  static async connect(wsUrl: string, timeoutMs = 10_000): Promise<CdpSession> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP_CONNECT_TIMEOUT")), timeoutMs);
      ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error("CDP_CONNECT_ERROR"));
        },
        { once: true },
      );
    });
    return new CdpSession(ws);
  }

  send<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>, timeoutMs = 20_000): Promise<T> {
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP_TIMEOUT:${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
      this.ws.send(JSON.stringify({ id, method, ...(params ? { params } : {}) }));
    });
  }

  async evaluate<T = unknown>(expression: string): Promise<T> {
    const res = await this.send<{ result?: { value?: T }; exceptionDetails?: { text?: string } }>("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`CDP_EVAL_EXCEPTION:${res.exceptionDetails.text || "unknown"}`);
    }
    return res.result?.value as T;
  }

  async setFileInputBySelector(selectors: string[], filePaths: string[], timeoutMs = 10_000): Promise<string> {
    await this.send("DOM.enable");
    const deadline = Date.now() + timeoutMs;
    while (Date.now() <= deadline) {
      const doc = await this.send<{ root: { nodeId: number } }>("DOM.getDocument", { depth: -1, pierce: true });
      for (const selector of selectors) {
        const found = await this.send<{ nodeId: number }>("DOM.querySelector", {
          nodeId: doc.root.nodeId,
          selector,
        }).catch(() => ({ nodeId: 0 }));
        if (found.nodeId > 0) {
          await this.send("DOM.setFileInputFiles", {
            nodeId: found.nodeId,
            files: filePaths,
          });
          return selector;
        }
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`CDP_FILE_INPUT_NOT_FOUND:${selectors.join(",")}`);
  }

  async insertTrustedText(selectors: string[], text: string): Promise<string> {
    const matched = await this.evaluate<string | null>(`(() => {
      const sels = ${JSON.stringify(selectors)};
      for (const s of sels) {
        const el = document.querySelector(s);
        if (!el) continue;
        el.focus();
        if ("value" in el && typeof el.value === "string") {
          el.value = "";
        } else if (el.isContentEditable) {
          el.textContent = "";
        }
        return s;
      }
      return null;
    })()`);
    if (!matched) throw new Error(`CDP_TEXT_INPUT_NOT_FOUND:${selectors.join(",")}`);
    await this.send("Input.insertText", { text });
    return matched;
  }

  async clickSelectorTrusted(selectors: string[]): Promise<string> {
    const box = await this.evaluate<{ selector: string; x: number; y: number } | null>(`(() => {
      const sels = ${JSON.stringify(selectors)};
      for (const s of sels) {
        const el = document.querySelector(s);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        return { selector: s, x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
      return null;
    })()`);
    if (!box) throw new Error(`CDP_CLICK_TARGET_NOT_FOUND:${selectors.join(",")}`);
    await this.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: box.x,
      y: box.y,
      button: "left",
      clickCount: 1,
    });
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: box.x,
      y: box.y,
      button: "left",
      clickCount: 1,
    });
    return box.selector;
  }

  close(): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("CDP_SESSION_CLOSED"));
    }
    this.pending.clear();
    try {
      this.ws.close();
    } catch {
      // ignore close errors
    }
  }
}

export async function executeCdpActions(opts: {
  wsUrl?: string;
  debugPort?: number;
  urlContains?: string;
  actions: CdpStepAction[];
}): Promise<CdpExecutionReport> {
  let wsUrl = opts.wsUrl;
  let targetUrl = "";
  if (!wsUrl) {
    if (!opts.debugPort) throw new Error("CDP_MISSING_TARGET: provide wsUrl or debugPort.");
    const pages = await listCdpPages(opts.debugPort);
    const chosen = opts.urlContains ? pages.find((p) => p.url.includes(opts.urlContains as string)) : pages[0];
    if (!chosen?.webSocketDebuggerUrl) throw new Error("CDP_TARGET_PAGE_NOT_FOUND");
    wsUrl = chosen.webSocketDebuggerUrl;
    targetUrl = chosen.url;
  }
  const session = await CdpSession.connect(wsUrl);
  try {
    const details: CdpExecutionReport["details"] = [];
    if (!targetUrl) {
      targetUrl = await session.evaluate<string>("location.href");
    }
    for (const action of opts.actions) {
      if (action.op === "upload_file") {
        const matchedSelector = await session.setFileInputBySelector(
          action.selectors || ['input[type="file"]'],
          action.filePaths || [],
        );
        details.push({ op: action.op, ok: true, matchedSelector });
      } else if (action.op === "insert_text") {
        const matchedSelector = await session.insertTrustedText(action.selectors || [], action.text || "");
        details.push({ op: action.op, ok: true, matchedSelector });
      } else if (action.op === "click_trusted") {
        const matchedSelector = await session.clickSelectorTrusted(action.selectors || []);
        details.push({ op: action.op, ok: true, matchedSelector });
      } else if (action.op === "evaluate_check") {
        const result = await session.evaluate(action.expression || "true");
        details.push({ op: action.op, ok: true, result });
      }
    }
    return {
      ok: true,
      engine: "cdp",
      targetUrl,
      stepsCompleted: details.length,
      details,
    };
  } finally {
    session.close();
  }
}
