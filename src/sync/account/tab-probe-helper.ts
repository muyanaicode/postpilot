// Safe open-tab & silent-background-tab DOM/API account probe helpers for CSR platforms
// (e.g. YouTube Studio, LinkedIn, Kuaishou, RedNote Creator) when Service Worker fetch
// cannot read client-rendered user state or signed API headers.
import type { AccountInfo } from "~sync/common";
import { detectRiskSignal, isStrictAntiAutomationUrl } from "./probe-policy";

export type TabExtractedAccount = {
  accountId?: string;
  username?: string;
  avatarUrl?: string;
  profileUrl?: string;
  description?: string;
  loggedOut?: boolean;
  riskReason?: string;
} | null;

export interface SilentTabProbeOptions {
  initialDelayMs?: number;
  maxAttempts?: number;
  intervalMs?: number;
  timeoutMs?: number;
  probeWhileLoading?: boolean;
}

export type SilentTabProbeOutcome =
  | { status: "authenticated"; account: AccountInfo }
  | { status: "logged_out" }
  | { status: "risk_blocked"; reason: string }
  | { status: "indeterminate"; reason: string };

export class AccountProbeIndeterminateError extends Error {
  readonly provider: string;
  readonly reason: string;
  readonly indeterminate = true;

  constructor(provider: string, reason: string) {
    super(`Account probe indeterminate for ${provider}: ${reason}`);
    this.name = "AccountProbeIndeterminateError";
    this.provider = provider;
    this.reason = reason;
  }
}

export function isAccountProbeIndeterminateError(err: unknown): err is AccountProbeIndeterminateError {
  return (
    err instanceof AccountProbeIndeterminateError ||
    (Boolean(err) && typeof err === "object" && (err as { indeterminate?: unknown }).indeterminate === true)
  );
}

const MAX_CONCURRENT_SILENT_TABS = 2;
let activeSilentTabSlots = 0;
const silentTabWaiters: Array<() => void> = [];

async function withSilentTabSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeSilentTabSlots >= MAX_CONCURRENT_SILENT_TABS) {
    await new Promise<void>((resolve) => {
      silentTabWaiters.push(resolve);
    });
  }
  activeSilentTabSlots += 1;
  try {
    return await fn();
  } finally {
    activeSilentTabSlots = Math.max(0, activeSilentTabSlots - 1);
    const next = silentTabWaiters.shift();
    if (next) next();
  }
}

const IS_HEADLESS_BROWSER =
  typeof globalThis.navigator !== "undefined" && /HeadlessChrome/i.test(globalThis.navigator.userAgent || "");

let sharedTempWindowId: number | undefined;
let sharedTempWindowCreating: Promise<number | undefined> | null = null;
let activeTempWindowProbes = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeExtractedAccount(
  raw: unknown,
  fallbackProfileUrl: string | undefined,
  extraData: Record<string, unknown>,
): AccountInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (record.loggedOut === true) return null;
  const username = String(record.username || "").trim();
  const accountId = String(record.accountId || username).trim();
  if (!username || !accountId) return null;
  return {
    provider: "",
    accountId,
    username,
    avatarUrl: record.avatarUrl ? String(record.avatarUrl) : undefined,
    profileUrl: record.profileUrl ? String(record.profileUrl) : fallbackProfileUrl,
    description: record.description ? String(record.description) : undefined,
    extraData,
  };
}

async function acquireSilentProbeWindow(): Promise<{ windowId: number | undefined; usesTempWindow: boolean }> {
  const wins = await chrome.windows.getAll({ windowTypes: ["normal"] }).catch(() => []);
  const unfocused = wins.find((w) => !w.focused && typeof w.id === "number");
  if (unfocused?.id !== undefined) {
    return { windowId: unfocused.id, usesTempWindow: false };
  }
  const existing = wins.find((w) => typeof w.id === "number");
  if (existing?.id !== undefined) {
    return { windowId: existing.id, usesTempWindow: false };
  }

  if (sharedTempWindowId !== undefined) {
    const alive = await chrome.windows.get(sharedTempWindowId).catch(() => null);
    if (alive?.id !== undefined) {
      activeTempWindowProbes += 1;
      return { windowId: alive.id, usesTempWindow: true };
    }
    sharedTempWindowId = undefined;
  }

  if (!sharedTempWindowCreating) {
    sharedTempWindowCreating = chrome.windows
      .create({
        url: "about:blank",
        type: "normal",
        focused: false,
        width: 1024,
        height: 720,
      })
      .then((created) => {
        sharedTempWindowId = created.id;
        return created.id;
      })
      .catch(() => undefined)
      .finally(() => {
        sharedTempWindowCreating = null;
      });
  }

  const createdId = await sharedTempWindowCreating;
  if (createdId === undefined) {
    return { windowId: undefined, usesTempWindow: false };
  }
  activeTempWindowProbes += 1;
  return { windowId: createdId, usesTempWindow: true };
}

async function releaseSilentProbeWindow(usesTempWindow: boolean): Promise<void> {
  if (!usesTempWindow) return;
  activeTempWindowProbes = Math.max(0, activeTempWindowProbes - 1);
  if (activeTempWindowProbes === 0 && sharedTempWindowId !== undefined) {
    const winId = sharedTempWindowId;
    sharedTempWindowId = undefined;
    await chrome.windows.remove(winId).catch(() => undefined);
  }
}

export async function probeOpenTabAccountDetailed(
  urlPatterns: string[],
  extractFn: () => TabExtractedAccount | Promise<TabExtractedAccount>,
): Promise<SilentTabProbeOutcome> {
  if (typeof chrome === "undefined" || !chrome.tabs?.query || !chrome.scripting?.executeScript) {
    return { status: "indeterminate", reason: "no_api" };
  }
  try {
    let sawOpenTab = false;
    let lastReason = "no_open_tab";
    for (const pattern of urlPatterns) {
      const tabs = await chrome.tabs.query({ url: [pattern] });
      const candidates = tabs
        .filter((tab): tab is chrome.tabs.Tab & { id: number } => typeof tab.id === "number")
        .sort((a, b) => Number(b.status === "complete") - Number(a.status === "complete"));
      for (const candidate of candidates) {
        sawOpenTab = true;
        const urlRisk = detectRiskSignal(candidate.url || "");
        if (urlRisk) {
          return { status: "risk_blocked", reason: urlRisk };
        }
        try {
          const results = await chrome.scripting.executeScript({
            target: { tabId: candidate.id },
            func: extractFn,
          });
          const raw = results?.[0]?.result as TabExtractedAccount | undefined;
          if (raw && typeof raw === "object" && typeof raw.riskReason === "string" && raw.riskReason.trim()) {
            return { status: "risk_blocked", reason: raw.riskReason.trim() };
          }
          if (raw && typeof raw === "object" && raw.loggedOut === true) {
            return { status: "logged_out" };
          }
          const account = normalizeExtractedAccount(raw, candidate.url, { fromOpenTab: true });
          if (account) return { status: "authenticated", account };
          lastReason = "open_tab_unresolved";
        } catch {
          lastReason = "open_tab_error";
        }
      }
    }
    return { status: "indeterminate", reason: sawOpenTab ? lastReason : "no_open_tab" };
  } catch {
    return { status: "indeterminate", reason: "open_tab_error" };
  }
}

export async function probeOpenTabAccountFallback(
  urlPatterns: string[],
  extractFn: () => TabExtractedAccount | Promise<TabExtractedAccount>,
): Promise<AccountInfo | null> {
  const outcome = await probeOpenTabAccountDetailed(urlPatterns, extractFn);
  return outcome.status === "authenticated" ? outcome.account : null;
}

export async function probeSilentTabAccountDetailed(
  targetUrl: string,
  extractFn: () => TabExtractedAccount | Promise<TabExtractedAccount>,
  options?: SilentTabProbeOptions,
): Promise<SilentTabProbeOutcome> {
  if (isStrictAntiAutomationUrl(targetUrl)) {
    return { status: "indeterminate", reason: "strict_anti_automation_silent_tab_blocked" };
  }
  if (IS_HEADLESS_BROWSER) {
    return { status: "indeterminate", reason: "headless" };
  }
  if (
    typeof chrome === "undefined" ||
    !chrome.tabs?.create ||
    !chrome.windows?.getAll ||
    !chrome.scripting?.executeScript
  ) {
    return { status: "indeterminate", reason: "no_api" };
  }

  return withSilentTabSlot(async () => {
    const timeoutMs = Math.max(2_500, Math.min(options?.timeoutMs ?? 9_500, 14_000));
    const initialDelayMs = Math.max(0, options?.initialDelayMs ?? 450);
    const maxAttempts = Math.max(1, options?.maxAttempts ?? 6);
    const intervalMs = Math.max(150, options?.intervalMs ?? 450);
    const deadline = Date.now() + timeoutMs;

    let tabId: number | undefined;
    let usesTempWindow = false;
    try {
      const win = await acquireSilentProbeWindow();
      usesTempWindow = win.usesTempWindow;
      const createOpts: chrome.tabs.CreateProperties = {
        url: targetUrl,
        active: false,
        ...(win.windowId !== undefined ? { windowId: win.windowId } : {}),
      };
      const createdTab = await chrome.tabs.create(createOpts);
      if (typeof createdTab.id !== "number") {
        return { status: "indeterminate", reason: "tab_create_failed" };
      }
      tabId = createdTab.id;

      // Poll tab load status from the Service Worker (immune to background-tab timer throttling).
      // For heavy infinite-scroll SPAs (probeWhileLoading=true), cap the complete-wait to 2.5s once
      // the tab reaches the target origin so probing begins before media streams finish loading.
      let targetOrigin = "";
      try {
        targetOrigin = new URL(targetUrl).origin;
      } catch {
        targetOrigin = "";
      }
      const probeWhileLoading = Boolean(options?.probeWhileLoading);
      const loadDeadline = Math.min(deadline, Date.now() + Math.min(timeoutMs, 6_500));
      let targetOriginDeadline: number | null = null;
      while (Date.now() < loadDeadline) {
        const info = await chrome.tabs.get(tabId).catch(() => null);
        if (!info) return { status: "indeterminate", reason: "tab_closed" };
        if (info.status === "complete") break;
        if (probeWhileLoading) {
          let currentOrigin = "";
          try {
            currentOrigin = info.url ? new URL(info.url).origin : "";
          } catch {
            currentOrigin = "";
          }
          const onTargetOrigin =
            currentOrigin !== "" && currentOrigin !== "null" && (!targetOrigin || currentOrigin === targetOrigin);
          if (onTargetOrigin) {
            if (targetOriginDeadline === null) {
              targetOriginDeadline = Date.now() + 2_500;
            }
            if (Date.now() >= targetOriginDeadline) break;
          }
        }
        await sleep(250);
      }

      if (initialDelayMs > 0 && Date.now() < deadline) {
        await sleep(Math.min(initialDelayMs, Math.max(0, deadline - Date.now())));
      }

      for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt += 1) {
        const info = await chrome.tabs.get(tabId).catch(() => null);
        if (!info) return { status: "indeterminate", reason: "tab_closed" };
        const results = await chrome.scripting
          .executeScript({
            target: { tabId },
            func: extractFn,
          })
          .catch(() => null);
        const raw = results?.[0]?.result as TabExtractedAccount | undefined;
        if (raw && typeof raw === "object") {
          if (raw.loggedOut === true) return { status: "logged_out" };
          const normalized = normalizeExtractedAccount(raw, info.url, { fromSilentTab: true });
          if (normalized) return { status: "authenticated", account: normalized };
        }
        if (attempt + 1 < maxAttempts && Date.now() < deadline) {
          await sleep(Math.min(intervalMs, Math.max(0, deadline - Date.now())));
        }
      }
      return { status: "indeterminate", reason: "deadline_exhausted" };
    } catch {
      return { status: "indeterminate", reason: "probe_exception" };
    } finally {
      if (typeof tabId === "number") {
        await chrome.tabs.remove(tabId).catch(() => undefined);
      }
      await releaseSilentProbeWindow(usesTempWindow);
    }
  });
}

export async function probeSilentTabAccountFallback(
  targetUrl: string,
  extractFn: () => TabExtractedAccount | Promise<TabExtractedAccount>,
  options?: SilentTabProbeOptions,
): Promise<AccountInfo | null> {
  const outcome = await probeSilentTabAccountDetailed(targetUrl, extractFn, options);
  return outcome.status === "authenticated" ? outcome.account : null;
}
