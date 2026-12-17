// Safe open-tab DOM account probe fallback for CSR platforms (e.g. WeChat Channels, YouTube Studio, X)
// when background fetch returns a client-rendered shell without embedded user JSON.
import type { AccountInfo } from "~sync/common";

export async function probeOpenTabAccountFallback(
  urlPatterns: string[],
  extractFn: () => {
    accountId?: string;
    username?: string;
    avatarUrl?: string;
    profileUrl?: string;
    description?: string;
  } | null,
): Promise<AccountInfo | null> {
  if (typeof chrome === "undefined" || !chrome.tabs?.query || !chrome.scripting?.executeScript) {
    return null;
  }
  try {
    const tabs = await chrome.tabs.query({ url: urlPatterns });
    const candidate = tabs.find((tab) => typeof tab.id === "number" && tab.status === "complete") ?? tabs[0];
    if (!candidate?.id) return null;
    const results = await chrome.scripting.executeScript({
      target: { tabId: candidate.id },
      func: extractFn,
    });
    const raw = results?.[0]?.result;
    if (!raw || typeof raw !== "object") return null;
    const username = String(raw.username || "").trim();
    const accountId = String(raw.accountId || username).trim();
    if (!username || !accountId) return null;
    return {
      provider: "",
      accountId,
      username,
      avatarUrl: raw.avatarUrl ? String(raw.avatarUrl) : undefined,
      profileUrl: raw.profileUrl ? String(raw.profileUrl) : candidate.url,
      description: raw.description ? String(raw.description) : undefined,
      extraData: { fromOpenTab: true },
    };
  } catch {
    return null;
  }
}
