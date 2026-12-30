// Centralized anti-automation & risk circuit-breaker policy for PostPilot account probes.
// All major social platforms aggressively flag bare Service Worker fetches, private edit APIs,
// and hidden background tabs. Keep these platforms strictly passive (open-tab read-only DOM
// inspection only) and trip a persistent cooldown on any checkpoint / challenge / suspended /
// disabled / locked signal (manualResetOnly latches never auto-expire).

export const STRICT_ANTI_AUTOMATION_PLATFORMS = new Set([
  "facebook",
  "instagram",
  "threads",
  "linkedin",
  "x",
  "youtube",
  "tiktok",
  "rednote",
  "weixinchannel",
  "kuaishou",
  "weibo",
]);

export const STRICT_ANTI_AUTOMATION_HOSTS = [
  "facebook.com",
  "instagram.com",
  "threads.com",
  "threads.net",
  "linkedin.com",
  "x.com",
  "twitter.com",
  "youtube.com",
  "tiktok.com",
  "xiaohongshu.com",
  "channels.weixin.qq.com",
  "kuaishou.com",
  "weibo.com",
  "weibo.cn",
] as const;

export const RISK_COOLDOWN_MS = 24 * 60 * 60_000;
const RISK_COOLDOWN_STORAGE_KEY = "postpilot.probe.risk_cooldowns.v1";

type RiskCooldownEntry = {
  until: number;
  reason: string;
  trippedAt: number;
  manualResetOnly?: boolean;
};

export interface TripCooldownOptions {
  durationMs?: number;
  nowMs?: number;
  manualResetOnly?: boolean;
}

const PERMANENT_RISK_RE =
  /(?:checkpoint|suspended|disabled|locked|authwall|challenge|risk_url_detected|risk_copy_detected)/i;

const memoryRiskCooldowns = new Map<string, RiskCooldownEntry>();

export function isStrictAntiAutomationPlatform(accountKey: string): boolean {
  return STRICT_ANTI_AUTOMATION_PLATFORMS.has(
    String(accountKey || "")
      .trim()
      .toLowerCase(),
  );
}

export function isStrictAntiAutomationUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase();
    return STRICT_ANTI_AUTOMATION_HOSTS.some((host) => hostname === host || hostname.endsWith(`.${host}`));
  } catch {
    return false;
  }
}

const RISK_URL_RE =
  /\/(?:checkpoint|challenge|accounts\/suspended|suspended|disabled|locked|two_step_verification|authwall|account\/access|security\/check)(?:[/?#]|$)/i;
const RISK_TEXT_RE =
  /account_disabled|we suspended your account|your account has been disabled|temporarily locked|unusual activity|confirm your identity|暂时停用|永久禁用|违反.{0,12}规则|账号受限|限制访问|安全验证|账号异常|封禁/i;

export function detectRiskSignal(url: string, text?: string): string | null {
  if (url && RISK_URL_RE.test(url)) {
    return "risk_url_detected";
  }
  if (text && RISK_TEXT_RE.test(text)) {
    return "risk_copy_detected";
  }
  return null;
}

async function readAllCooldowns(): Promise<Record<string, RiskCooldownEntry>> {
  if (typeof chrome !== "undefined" && chrome.storage?.local?.get) {
    try {
      const bag = await chrome.storage.local.get(RISK_COOLDOWN_STORAGE_KEY);
      const raw = bag?.[RISK_COOLDOWN_STORAGE_KEY];
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        return { ...(raw as Record<string, RiskCooldownEntry>) };
      }
      return {};
    } catch {
      // Fall back to in-memory map
    }
  }
  return Object.fromEntries(memoryRiskCooldowns.entries());
}

async function writeAllCooldowns(map: Record<string, RiskCooldownEntry>): Promise<void> {
  memoryRiskCooldowns.clear();
  for (const [k, v] of Object.entries(map)) memoryRiskCooldowns.set(k, v);
  if (typeof chrome !== "undefined" && chrome.storage?.local?.set) {
    try {
      await chrome.storage.local.set({ [RISK_COOLDOWN_STORAGE_KEY]: map });
    } catch {
      // Keep in-memory state when storage unavailable
    }
  }
}

export async function getPlatformRiskCooldown(
  accountKey: string,
  nowMs = Date.now(),
): Promise<{ active: boolean; until: number; reason?: string; manualResetOnly?: boolean }> {
  const key = String(accountKey || "")
    .trim()
    .toLowerCase();
  if (!key) return { active: false, until: 0 };
  const all = await readAllCooldowns();
  const entry = all[key];
  if (!entry) return { active: false, until: 0 };
  if (entry.manualResetOnly === true) {
    return {
      active: true,
      until: typeof entry.until === "number" ? entry.until : Number.MAX_SAFE_INTEGER,
      reason: entry.reason,
      manualResetOnly: true,
    };
  }
  if (typeof entry.until !== "number" || entry.until <= nowMs) {
    return { active: false, until: 0 };
  }
  return { active: true, until: entry.until, reason: entry.reason };
}

export async function tripPlatformRiskCooldown(
  accountKey: string,
  reason: string,
  durationMsOrOptions: number | TripCooldownOptions = RISK_COOLDOWN_MS,
  nowMsArg = Date.now(),
): Promise<void> {
  const key = String(accountKey || "")
    .trim()
    .toLowerCase();
  if (!key) return;
  const opts: TripCooldownOptions =
    typeof durationMsOrOptions === "number"
      ? { durationMs: durationMsOrOptions, nowMs: nowMsArg }
      : (durationMsOrOptions ?? {});
  const nowMs = opts.nowMs ?? Date.now();
  const durationMs = opts.durationMs ?? RISK_COOLDOWN_MS;
  const reasonStr = String(reason || "risk_signal").slice(0, 120);
  const manualResetOnly = opts.manualResetOnly === true || PERMANENT_RISK_RE.test(reasonStr);
  const all = await readAllCooldowns();
  all[key] = {
    until: manualResetOnly ? Number.MAX_SAFE_INTEGER : nowMs + Math.max(60_000, durationMs),
    reason: reasonStr,
    trippedAt: nowMs,
    ...(manualResetOnly ? { manualResetOnly: true } : {}),
  };
  await writeAllCooldowns(all);
}

export async function clearPlatformRiskCooldown(accountKey: string): Promise<void> {
  const key = String(accountKey || "")
    .trim()
    .toLowerCase();
  if (!key) return;
  const all = await readAllCooldowns();
  if (!(key in all)) return;
  delete all[key];
  await writeAllCooldowns(all);
}
