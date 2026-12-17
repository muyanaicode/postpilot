// Single-source commercialization catalog & passwordless RFC 8628 Cloud IAM client for PostPilot.
// Pure TypeScript (compatible with both Plasmo browser bundles and Node 22+ selfcheck).

import {
  type ActiveConsoleBrand,
  CONSOLE_TOKEN_STORAGE_KEY,
  PAIBAOWORK_CONSOLE_ORIGIN,
  PULSEAGENT_CONSOLE_ORIGIN,
  resolveConsoleOrigin,
} from "./gtm.ts";

export const CLOUD_SESSION_STORAGE_KEY = "postpilot.cloudSession";
export const POSTPILOT_NPX_MCP_CMD = "npx @pulseagent/postpilot-mcp";

export interface CommercialTier {
  id: "community_local" | "cloud_pro" | "cloud_team";
  badge: string;
  name: string;
  summary: string;
  priceLabel: string;
  yearlyLabel: string | null;
  monthlyCny: number;
  monthlyUsd: number;
  ctaLabel: string;
  ctaUrl: string;
  highlights: string[];
}

export interface FoundersPassOffer {
  id: "founders_pass";
  active: boolean;
  seatCap: number;
  name: string;
  summary: string;
  priceLabel: string;
  topupPackLabel: string;
  ctaLabel: string;
  ctaUrl: string;
}

export interface CommercialCatalog {
  version: string;
  brand: ActiveConsoleBrand;
  locale: "zh" | "en";
  currency: "CNY" | "USD";
  consoleOrigin: string;
  upgradeUrl: string;
  tiers: CommercialTier[];
  foundersPass: FoundersPassOffer;
}

export interface CloudDeviceStartResult {
  ok: boolean;
  device_code?: string;
  user_code?: string;
  verification_uri?: string;
  verification_uri_complete?: string;
  expires_in?: number;
  interval?: number;
  error?: string;
  hint?: string;
}

export interface CloudDevicePollResult {
  ok: boolean;
  status?: "approved" | "authorization_pending" | "access_denied" | "expired_token";
  access_token?: string;
  expires_at?: string;
  tenant_name?: string | null;
  granted_scopes?: string[];
  error?: string;
}

export interface CloudSessionState {
  brand: ActiveConsoleBrand;
  origin: string;
  accessToken: string;
  tenantName: string | null;
  expiresAt: string | null;
  connectedAt: number;
}

export interface CloudAccountProfile {
  ok: boolean;
  authenticated?: boolean;
  brand?: ActiveConsoleBrand;
  tenantId?: string;
  tenantName?: string | null;
  actorEmail?: string | null;
  connectedAgents?: {
    count: number;
    latestClientName: string | null;
    lastSeenAt: string | null;
  };
  quota?: {
    configured: boolean;
    hasKey: boolean;
    budgetUsd: number;
    spendUsd: number;
    remainingUsd: number;
  };
  upgradeUrl?: string;
  links?: {
    workspace: string;
    social: string;
    agents: string;
    buy: string;
  };
}

export function buildCloudAgentOnboardingPrompt(consoleOrigin: string, pairKey: string, locale: "zh" | "en"): string {
  const cleanOrigin = consoleOrigin.replace(/\/+$/, "");
  const cleanKey = pairKey.trim();
  const installUrl = `${cleanOrigin}/api/postpilot/v1/install.md?key=${encodeURIComponent(cleanKey)}${
    locale === "en" ? "&lang=en" : ""
  }`;
  const mcpUrl = `${cleanOrigin}/api/postpilot/v1/mcp?key=${encodeURIComponent(cleanKey)}`;
  if (locale === "en") {
    return (
      `Please read ${installUrl} and connect my PostPilot social publishing workspace ` +
      `(Remote HTTP MCP: ${mcpUrl}), then call postpilot_status once to complete the handshake and let me know when connected.`
    );
  }
  return (
    `请阅读 ${installUrl} 并帮我连接 PostPilot 多平台发布工作台` +
    `（云端远程 MCP 服务地址：${mcpUrl}），接入后请立即调用一次 postpilot_status 完成握手并告诉我连接成功。`
  );
}

export function buildUpgradeUrl(origin: string, brand: ActiveConsoleBrand, locale: "zh" | "en", plan?: string): string {
  const base = origin.replace(/\/+$/, "");
  const params = new URLSearchParams();
  params.set("currency", brand === "pulseagent" ? "USD" : "CNY");
  if (locale === "en") params.set("lang", "en");
  if (plan) params.set("plan", plan);
  else params.set("product", "postpilot");
  return `${base}/buy?${params.toString()}`;
}

export function fallbackCommercialCatalog(brand: ActiveConsoleBrand, locale: "zh" | "en"): CommercialCatalog {
  const isEn = locale === "en";
  const isGlobal = brand === "pulseagent";
  const consoleOrigin = isGlobal ? PULSEAGENT_CONSOLE_ORIGIN : PAIBAOWORK_CONSOLE_ORIGIN;
  const currency: "CNY" | "USD" = isGlobal ? "USD" : "CNY";
  const upgradeUrl = buildUpgradeUrl(consoleOrigin, brand, locale);
  const brandName = isGlobal ? "PulseAgent" : "PaibaoWork";

  return {
    version: "2026-12-16",
    brand,
    locale,
    currency,
    consoleOrigin,
    upgradeUrl,
    tiers: [
      {
        id: "community_local",
        badge: isEn ? "Open-Core Local" : "开源极客本地版",
        name: isEn ? "Community Local" : "本地开源免费版",
        summary: isEn
          ? "Unthrottled local Agent runtime for Claude Code, Cursor, Codex, and CLI with your own API keys."
          : "面向开发者与极客的本地智能体发布运行时，完整开放本地协议与自带密钥直连。",
        priceLabel: isGlobal ? "$0" : "¥0",
        yearlyLabel: null,
        monthlyCny: 0,
        monthlyUsd: 0,
        ctaLabel: isEn ? "Active Locally" : "本机免费可用",
        ctaUrl: `${consoleOrigin}/agents`,
        highlights: isEn
          ? [
              "Unlimited local MCP, CLI, A2A, and Skill publishing runs",
              "100+ browser channels with quiet background scheduling",
              "Lossless dual-ratio cover canvas & bring-your-own API keys",
            ]
          : [
              "本地智能体协议（MCP / CLI / A2A / Skill）不限次调用",
              "100+ 国内外浏览器登录态渠道，独立后台静默排期不抢焦点",
              "双比例无损封面画布与本地格式整理，自带模型密钥零云端成本",
            ],
      },
      {
        id: "cloud_pro",
        badge: isEn ? "Most Popular" : "创作者主推",
        name: isEn ? "Cloud Managed Pro" : "个人云托管版",
        summary: isEn
          ? "One-click cloud sign-in with hosted AI channel rewriting, lossless dual-ratio covers, and fixed-IP WeChat publishing."
          : "一键免密连接即用，免配密钥自动完成多平台文案改写、双比例无损封面与固定 IP 公众号代理。",
        priceLabel: isGlobal ? (isEn ? "$19 / mo" : "$19 / 月") : isEn ? "CNY 68 / mo" : "¥68 / 月",
        yearlyLabel: isGlobal
          ? isEn
            ? "$15 / mo billed yearly"
            : "年付 $15 / 月"
          : isEn
            ? "CNY 599 / yr"
            : "年付 ¥599 / 年",
        monthlyCny: 68,
        monthlyUsd: 19,
        ctaLabel: isEn ? "Upgrade to Cloud Pro" : "升级个人云托管版",
        ctaUrl: buildUpgradeUrl(consoleOrigin, brand, locale, "postpilot-pro"),
        highlights: isEn
          ? [
              "Includes $5/mo hosted AI writing allowance + unlimited lossless dual-ratio cover studio",
              "Multi-language native channel rewriting & native metadata adaptation",
              "Cloud Social Workbench, fixed-IP Official WeChat publishing proxy, and automatic platform updates",
            ]
          : [
              "每月含 $5 云端大模型改写额度 + 不限次双比例无损封面工坊",
              "一键生成小红书、抖音、视频号、B站、X 与 LinkedIn 原生风格版本",
              "含云端社媒工作台、固定出口 IP 公众号代理与平台改版持续热更新",
            ],
      },
      {
        id: "cloud_team",
        badge: isEn ? `${brandName} Suite` : `${brandName} 企业套件`,
        name: isEn ? "Cloud Managed Team" : "企业矩阵托管版",
        summary: isEn
          ? "Official cloud social connections + 100+ browser channels, company knowledge base, content autopilot, and team approvals."
          : "官方云端矩阵 + 100+ 浏览器渠道双轨合一，直连企业知识库、内容运营官与团队审批流。",
        priceLabel: isGlobal ? (isEn ? "$79 / mo" : "$79 / 月") : isEn ? "CNY 399 / mo" : "¥399 / 月",
        yearlyLabel: null,
        monthlyCny: 399,
        monthlyUsd: 79,
        ctaLabel: isEn ? "Start Team Suite" : "开通企业矩阵版",
        ctaUrl: buildUpgradeUrl(consoleOrigin, brand, locale, "postpilot-team"),
        highlights: isEn
          ? [
              "10 concurrent devices + $30/mo hosted AI writing allowance + unlimited lossless cover studio",
              "Direct company knowledge base pull & 1-click multi-channel article distribution",
              "Team approval queue and comment-to-lead capture",
            ]
          : [
              "支持 10 台设备并发，每月含 $30 云端多语言改写额度与不限次无损封面工坊",
              "直连企业知识库拉取产品事实，内容运营官长文一键多渠道分发",
              "支持团队审批流与社媒评论线索沉淀，闭环驱动获客转化",
            ],
      },
    ],
    foundersPass: {
      id: "founders_pass",
      active: true,
      seatCap: 500,
      name: isEn ? "Founders Lifetime Seat Pass (500 Seats)" : "首批创始席位买断版（限量 500 席）",
      summary: isEn
        ? "One-time permanent Pro cloud seat plus starter $5 hosted AI writing pack and unlimited lossless cover studio; add $10 compute top-ups anytime."
        : "一次买断个人云托管永久席位，赠首包 $5 改写额度与不限次双比例无损封面工坊；用完随时按需加购算力包。",
      priceLabel: isGlobal ? "$79" : "¥299",
      topupPackLabel: isGlobal
        ? isEn
          ? "$10 AI Compute Top-Up Pack"
          : "$10 算力加油包"
        : isEn
          ? "CNY 38 AI Compute Top-Up Pack"
          : "¥38 算力加油包",
      ctaLabel: isEn ? "Claim Founders Pass" : "抢购创始买断席位",
      ctaUrl: buildUpgradeUrl(consoleOrigin, brand, locale, "postpilot-founders"),
    },
  };
}

export async function fetchCommercialCatalog(
  brand: ActiveConsoleBrand,
  locale: "zh" | "en",
): Promise<CommercialCatalog> {
  const origin = resolveConsoleOrigin(brand);
  try {
    const resp = await fetch(`${origin}/api/postpilot/v1/catalog?lang=${locale}`, {
      signal: AbortSignal.timeout(4000),
    });
    if (resp.ok) {
      const data = (await resp.json()) as Partial<CommercialCatalog>;
      if (Array.isArray(data.tiers) && data.tiers.length >= 3 && data.foundersPass) {
        return data as CommercialCatalog;
      }
    }
  } catch {
    // Offline fallback uses the exact synchronized single-source structure
  }
  return fallbackCommercialCatalog(brand, locale);
}

export async function startConsoleDeviceLogin(
  consoleOrigin: string,
  clientName = "PostPilot",
): Promise<CloudDeviceStartResult> {
  const resp = await fetch(`${consoleOrigin.replace(/\/+$/, "")}/api/agent/device/start`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: clientName, requested_scopes: ["*"] }),
    signal: AbortSignal.timeout(8000),
  });
  return (await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }))) as CloudDeviceStartResult;
}

export async function pollConsoleDeviceLogin(
  consoleOrigin: string,
  deviceCode: string,
): Promise<CloudDevicePollResult> {
  const resp = await fetch(`${consoleOrigin.replace(/\/+$/, "")}/api/agent/device/poll`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ device_code: deviceCode }),
    signal: AbortSignal.timeout(8000),
  });
  return (await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }))) as CloudDevicePollResult;
}

export async function fetchConsoleCloudProfile(
  consoleOrigin: string,
  token: string,
  locale: "zh" | "en",
): Promise<CloudAccountProfile | null> {
  if (!token.trim()) return null;
  try {
    const resp = await fetch(`${consoleOrigin.replace(/\/+$/, "")}/api/postpilot/v1/me?lang=${locale}`, {
      headers: { authorization: `Bearer ${token.trim()}` },
      signal: AbortSignal.timeout(6000),
    });
    if (!resp.ok) return null;
    return (await resp.json()) as CloudAccountProfile;
  } catch {
    return null;
  }
}

export async function persistCloudSession(session: CloudSessionState): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return;
  const existing = await chrome.storage.local.get("postpilot.ai").catch(() => ({}));
  let keepExplicitByok = false;
  try {
    const rawAi = existing?.["postpilot.ai"];
    const parsed = typeof rawAi === "string" ? JSON.parse(rawAi) : rawAi;
    if (parsed && parsed.mode === "byok" && typeof parsed.byokBase === "string" && parsed.byokBase.trim()) {
      keepExplicitByok = true;
    }
  } catch {
    keepExplicitByok = false;
  }
  const updates: Record<string, unknown> = {
    [CLOUD_SESSION_STORAGE_KEY]: session,
    [CONSOLE_TOKEN_STORAGE_KEY]: session.accessToken,
  };
  if (!keepExplicitByok) {
    updates["postpilot.ai"] = JSON.stringify({
      mode: "cloud",
      url: `${session.origin.replace(/\/+$/, "")}/api/postpilot`,
      token: session.accessToken,
    });
  }
  await chrome.storage.local.set(updates);
}

export async function clearCloudSession(): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return;
  const existing = await chrome.storage.local.get("postpilot.ai").catch(() => ({}));
  const keysToRemove = [CLOUD_SESSION_STORAGE_KEY, CONSOLE_TOKEN_STORAGE_KEY];
  try {
    const rawAi = existing?.["postpilot.ai"];
    const parsed = typeof rawAi === "string" ? JSON.parse(rawAi) : rawAi;
    if (parsed && parsed.mode === "cloud") {
      keysToRemove.push("postpilot.ai");
    }
  } catch {
    // Keep non-cloud or unreadable AI config untouched
  }
  await chrome.storage.local.remove(keysToRemove);
}
