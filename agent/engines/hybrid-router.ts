// Hard Hybrid Execution Router for PostPilot.
// Single deterministic policy layer shared by scheduler, official-apis, and local bridge:
// 1. Canonical Top-18 Core Channels allowlist (long-tail isolated behind POSTPILOT_ENABLE_LONG_TAIL=1).
// 2. LinkedIn Ban Protection: forces DYNAMIC_LINKEDIN to Channel A Official API, fallbackToBrowser=false,
//    and blocks DOM extension injection unless POSTPILOT_ALLOW_UNSAFE_LINKEDIN_DOM=1 is explicitly set.
// 3. X URL Link-Tax Dodger: detects external URLs in DYNAMIC_X payloads and either routes to Channel B
//    (local extension) OR strips URLs into firstComment CTA so users pay $0 instead of X's $0.200/post URL API fee.
// 4. CN Native-Schedule Preference: prefers native server-side scheduled publish on weixinchannel, bilibili,
//    rednote, and douyin when scheduled >2h out.
import {
  CN_NATIVE_SCHEDULE_CHANNEL_IDS,
  CN_NATIVE_SCHEDULE_THRESHOLD_MS,
  type CoreChannelId,
  type ExecutionTier,
  UNSAFE_LINKEDIN_DOM_ENV_FLAG,
  X_URL_TAX_USD_PER_POST,
  getCoreChannel,
  isLongTailEnabled,
  isUnsafeLinkedInDomOptIn,
  resolveCoreChannelId,
} from "../core/top18-channels.js";

export type HybridStrategy =
  | "cloud_wechat_mp_api"
  | "official_api"
  | "native_schedule"
  | "due_time_direct"
  | "blocked_requires_official_api"
  | "blocked_long_tail";

export type XUrlLinkMode = "auto" | "route_browser" | "strip_to_first_comment";

export interface HybridRouteInput {
  platform: string;
  title?: string;
  content?: string;
  description?: string;
  firstComment?: string;
  hasMedia?: boolean;
  scheduledAtMs?: number;
  nowMs?: number;
  officialApiConfigured?: boolean;
  wechatMpConfigured?: boolean;
  xUrlMode?: XUrlLinkMode;
  env?: NodeJS.ProcessEnv;
}

export interface HybridRouteDecision {
  allowed: boolean;
  platform: string;
  coreChannel: CoreChannelId | null;
  tier: ExecutionTier;
  strategy: HybridStrategy;
  allowDomInjection: boolean;
  fallbackToBrowser: boolean;
  preferNativeSchedule: boolean;
  linkedinProtected: boolean;
  linkDetected: boolean;
  detectedUrls: string[];
  linkHandlingMode: "keep" | "route_local_extension" | "first_comment_cta";
  estimatedTaxSavedUsd: number;
  transformedContent?: string;
  transformedFirstComment?: string;
  reason: string;
  message?: string;
}

const HTTP_URL_RE = /https?:\/\/[^\s<>"')\]}]+/gi;
const WWW_URL_RE = /\bwww\.[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s<>"')\]}]*)?/gi;
// Bare domain matcher restricted to common web TLDs so filenames (foo.ts, clip.mp4) and versions (v1.2.3) don't false-positive.
const BARE_DOMAIN_RE =
  /(?<![@/.\w-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|io|app|ai|dev|org|net|co|cn|me|gg|xyz|tv|link|ly|be|so|sh|page|site|cloud|tech|store|shop)(?:\/[^\s<>"')\]}]*)?/gi;

const TRAILING_PUNCT_RE = /[.,;:!?，。；：！？)）\]】'"]+$/u;

const FILE_EXT_SKIP_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|png|jpg|jpeg|webp|gif|mp4|mov|webm|mkv|mp3|wav|pdf|zip)$/i;

const NATIVE_SCHEDULE_NON_CN_PLATFORMS = new Set(["VIDEO_YOUTUBE", "ARTICLE_CSDN", "VIDEO_KUAISHOU"]);

export function detectExternalUrls(...parts: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  const found: string[] = [];

  const push = (raw: string) => {
    const cleaned = raw.trim().replace(TRAILING_PUNCT_RE, "");
    if (!cleaned) return;
    if (!/^https?:\/\//i.test(cleaned) && FILE_EXT_SKIP_RE.test(cleaned)) return;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      found.push(cleaned);
    }
  };

  for (const part of parts) {
    if (!part) continue;
    const text = String(part);
    const maskedEmail = text.replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, (m) => " ".repeat(m.length));
    for (const match of maskedEmail.matchAll(HTTP_URL_RE)) {
      push(match[0]);
    }
    const afterHttp = maskedEmail.replace(HTTP_URL_RE, (m) => " ".repeat(m.length));
    for (const match of afterHttp.matchAll(WWW_URL_RE)) {
      push(match[0]);
    }
    const afterWww = afterHttp.replace(WWW_URL_RE, (m) => " ".repeat(m.length));
    for (const match of afterWww.matchAll(BARE_DOMAIN_RE)) {
      push(match[0]);
    }
  }

  return found;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function stripUrlsToFirstComment(input: {
  content: string;
  firstComment?: string;
  ctaHint?: string;
}): {
  content: string;
  firstComment: string;
  extractedUrls: string[];
} {
  const extractedUrls = detectExternalUrls(input.content);
  if (extractedUrls.length === 0) {
    return {
      content: input.content.trim(),
      firstComment: (input.firstComment || "").trim(),
      extractedUrls: [],
    };
  }

  let cleaned = input.content;
  for (const rawUrl of extractedUrls) {
    cleaned = cleaned.replace(new RegExp(escapeRegExp(rawUrl), "gi"), "");
  }
  cleaned = cleaned
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[:：]\s*$/u, "")
    .trim();

  const cta = (input.ctaHint || "Link in first reply ↓").trim();
  const contentWithCta =
    cleaned && cta && cleaned.length + cta.length + 1 <= 280
      ? `${cleaned}\n${cta}`
      : cleaned || cta;

  const existingComment = (input.firstComment || "").trim();
  const missingUrls = extractedUrls.filter((u) => !existingComment.toLowerCase().includes(u.toLowerCase()));
  const normalizedLinks = missingUrls.map((u) => (/^https?:\/\//i.test(u) ? u : `https://${u}`));
  const firstComment = existingComment
    ? normalizedLinks.length > 0
      ? `${existingComment}\n${normalizedLinks.join("\n")}`
      : existingComment
    : `Links: ${normalizedLinks.join(" | ")}`;

  return {
    content: contentWithCta.slice(0, 280),
    firstComment,
    extractedUrls,
  };
}

export function isLinkedInPlatform(platform: string): boolean {
  return resolveCoreChannelId(platform) === "linkedin";
}

export function isLinkedInDomInjectionBlocked(
  platform: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return isLinkedInPlatform(platform) && !isUnsafeLinkedInDomOptIn(env);
}

export function shouldFallbackToBrowserForProvider(
  provider: string,
  configuredFallback: boolean | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (String(provider || "").toLowerCase() === "linkedin") {
    if (!isUnsafeLinkedInDomOptIn(env)) return false;
    return configuredFallback === true;
  }
  return configuredFallback !== false;
}

export function routePublishExecution(input: HybridRouteInput): HybridRouteDecision {
  const env = input.env ?? process.env;
  const platform = String(input.platform || "").trim();
  const coreChannel = resolveCoreChannelId(platform);
  const channelDef = coreChannel ? getCoreChannel(coreChannel) : null;
  const nowMs = input.nowMs ?? Date.now();
  const scheduledAtMs = input.scheduledAtMs;
  const isBeyondTwoHours =
    typeof scheduledAtMs === "number" &&
    Number.isFinite(scheduledAtMs) &&
    scheduledAtMs - nowMs > CN_NATIVE_SCHEDULE_THRESHOLD_MS;

  // 1) Top-18 Core Channels allowlist gate
  if (!coreChannel || !channelDef) {
    if (!isLongTailEnabled(env)) {
      return {
        allowed: false,
        platform,
        coreChannel: null,
        tier: "channel_b_local_extension",
        strategy: "blocked_long_tail",
        allowDomInjection: false,
        fallbackToBrowser: false,
        preferNativeSchedule: false,
        linkedinProtected: false,
        linkDetected: false,
        detectedUrls: [],
        linkHandlingMode: "keep",
        estimatedTaxSavedUsd: 0,
        reason: "long_tail_deprecated",
        message: `Platform "${platform}" is outside the canonical Top-18 core channels and is disabled by default.`,
      };
    }
    const longTailNative = NATIVE_SCHEDULE_NON_CN_PLATFORMS.has(platform);
    return {
      allowed: true,
      platform,
      coreChannel: null,
      tier: "channel_b_local_extension",
      strategy: longTailNative ? "native_schedule" : "due_time_direct",
      allowDomInjection: true,
      fallbackToBrowser: true,
      preferNativeSchedule: longTailNative && isBeyondTwoHours,
      linkedinProtected: false,
      linkDetected: false,
      detectedUrls: [],
      linkHandlingMode: "keep",
      estimatedTaxSavedUsd: 0,
      reason: "long_tail_internal_flag_enabled",
    };
  }

  // 2) LinkedIn Ban Protection (HARD RULE: Channel A Official API only; DOM injection blocked by default)
  if (coreChannel === "linkedin") {
    const unsafeOptIn = isUnsafeLinkedInDomOptIn(env);
    if (!unsafeOptIn) {
      return {
        allowed: true,
        platform,
        coreChannel,
        tier: "channel_a_cloud_oauth",
        strategy: input.officialApiConfigured ? "official_api" : "blocked_requires_official_api",
        allowDomInjection: false,
        fallbackToBrowser: false,
        preferNativeSchedule: false,
        linkedinProtected: true,
        linkDetected: false,
        detectedUrls: [],
        linkHandlingMode: "keep",
        estimatedTaxSavedUsd: 0,
        reason: input.officialApiConfigured
          ? "linkedin_forced_official_api"
          : "linkedin_dom_blocked_ban_protection",
        ...(input.officialApiConfigured
          ? {}
          : {
              message: `LinkedIn browser DOM injection is blocked by default to prevent account fingerprint bans. Connect LinkedIn Official OAuth API (or explicitly set ${UNSAFE_LINKEDIN_DOM_ENV_FLAG}=1 at your own risk).`,
            }),
      };
    }
    return {
      allowed: true,
      platform,
      coreChannel,
      tier: input.officialApiConfigured ? "channel_a_cloud_oauth" : "channel_b_local_extension",
      strategy: input.officialApiConfigured ? "official_api" : "due_time_direct",
      allowDomInjection: true,
      fallbackToBrowser: true,
      preferNativeSchedule: false,
      linkedinProtected: false,
      linkDetected: false,
      detectedUrls: [],
      linkHandlingMode: "keep",
      estimatedTaxSavedUsd: 0,
      reason: "linkedin_unsafe_dom_opt_in",
    };
  }

  // 3) X URL Link-Tax Dodger (save $0.200/post X URL API fee!)
  if (coreChannel === "x") {
    const detectedUrls = detectExternalUrls(input.title, input.content, input.description);
    const linkDetected = detectedUrls.length > 0;
    if (linkDetected) {
      const requestedMode = input.xUrlMode ?? "auto";
      if (requestedMode === "strip_to_first_comment") {
        const stripped = stripUrlsToFirstComment({
          content: input.content || "",
          firstComment: input.firstComment,
        });
        const useOfficialApi = Boolean(input.officialApiConfigured);
        return {
          allowed: true,
          platform,
          coreChannel,
          tier: useOfficialApi ? "channel_a_cloud_oauth" : "channel_b_local_extension",
          strategy: useOfficialApi ? "official_api" : "due_time_direct",
          allowDomInjection: true,
          fallbackToBrowser: true,
          preferNativeSchedule: false,
          linkedinProtected: false,
          linkDetected: true,
          detectedUrls,
          linkHandlingMode: "first_comment_cta",
          estimatedTaxSavedUsd: X_URL_TAX_USD_PER_POST,
          transformedContent: stripped.content,
          transformedFirstComment: stripped.firstComment,
          reason: "x_url_link_tax_stripped_to_first_comment",
          message: `Stripped ${detectedUrls.length} URL(s) into firstComment CTA to avoid X's $${X_URL_TAX_USD_PER_POST.toFixed(2)}/post URL API fee.`,
        };
      }
      return {
        allowed: true,
        platform,
        coreChannel,
        tier: "channel_b_local_extension",
        strategy: "due_time_direct",
        allowDomInjection: true,
        fallbackToBrowser: true,
        preferNativeSchedule: false,
        linkedinProtected: false,
        linkDetected: true,
        detectedUrls,
        linkHandlingMode: "route_local_extension",
        estimatedTaxSavedUsd: X_URL_TAX_USD_PER_POST,
        reason: "x_url_link_tax_routed_to_extension",
        message: `Routed URL-bearing X post to local browser extension to save $${X_URL_TAX_USD_PER_POST.toFixed(2)}/post in X API URL fees.`,
      };
    }
    return {
      allowed: true,
      platform,
      coreChannel,
      tier: input.officialApiConfigured ? "channel_a_cloud_oauth" : "channel_b_local_extension",
      strategy: input.officialApiConfigured ? "official_api" : "due_time_direct",
      allowDomInjection: true,
      fallbackToBrowser: true,
      preferNativeSchedule: false,
      linkedinProtected: false,
      linkDetected: false,
      detectedUrls: [],
      linkHandlingMode: "keep",
      estimatedTaxSavedUsd: 0,
      reason: input.officialApiConfigured ? "x_clean_official_api" : "x_clean_local_extension",
    };
  }

  // 4) Certified WeChat MP (Official API when configured, else local browser draft)
  if (coreChannel === "weixin_mp") {
    const useApi = Boolean(input.wechatMpConfigured);
    return {
      allowed: true,
      platform,
      coreChannel,
      tier: useApi ? "channel_a_cloud_oauth" : "channel_b_local_extension",
      strategy: useApi ? "cloud_wechat_mp_api" : "due_time_direct",
      allowDomInjection: true,
      fallbackToBrowser: true,
      preferNativeSchedule: false,
      linkedinProtected: false,
      linkDetected: false,
      detectedUrls: [],
      linkHandlingMode: "keep",
      estimatedTaxSavedUsd: 0,
      reason: useApi ? "weixin_mp_official_api" : "weixin_mp_browser_fallback",
    };
  }

  // 5) CN Native-Schedule Preference (weixinchannel, bilibili, rednote, douyin when >2h out)
  if (CN_NATIVE_SCHEDULE_CHANNEL_IDS.has(coreChannel)) {
    const preferNative = isBeyondTwoHours || platform.startsWith("VIDEO_");
    return {
      allowed: true,
      platform,
      coreChannel,
      tier: "channel_b_local_extension",
      strategy: preferNative ? "native_schedule" : "due_time_direct",
      allowDomInjection: true,
      fallbackToBrowser: true,
      preferNativeSchedule: isBeyondTwoHours,
      linkedinProtected: false,
      linkDetected: false,
      detectedUrls: [],
      linkHandlingMode: "keep",
      estimatedTaxSavedUsd: 0,
      reason: isBeyondTwoHours ? "cn_native_schedule_preferred" : "cn_local_extension_near_term",
    };
  }

  // 6) Remaining Global Official API channels (youtube, instagram, facebook, threads, pinterest, tiktok, bluesky)
  if (channelDef.officialApiAvailable) {
    const useOfficialApi = Boolean(input.officialApiConfigured);
    const nativeFallback = NATIVE_SCHEDULE_NON_CN_PLATFORMS.has(platform);
    return {
      allowed: true,
      platform,
      coreChannel,
      tier: useOfficialApi ? "channel_a_cloud_oauth" : "channel_b_local_extension",
      strategy: useOfficialApi ? "official_api" : nativeFallback ? "native_schedule" : "due_time_direct",
      allowDomInjection: true,
      fallbackToBrowser: true,
      preferNativeSchedule: nativeFallback && isBeyondTwoHours,
      linkedinProtected: false,
      linkDetected: false,
      detectedUrls: [],
      linkHandlingMode: "keep",
      estimatedTaxSavedUsd: 0,
      reason: useOfficialApi ? "official_api_configured" : "local_extension_fallback",
    };
  }

  // 7) Local browser Top-18 channels (zhihu, weibo, reddit, substack)
  return {
    allowed: true,
    platform,
    coreChannel,
    tier: "channel_b_local_extension",
    strategy: "due_time_direct",
    allowDomInjection: true,
    fallbackToBrowser: true,
    preferNativeSchedule: false,
    linkedinProtected: false,
    linkDetected: false,
    detectedUrls: [],
    linkHandlingMode: "keep",
    estimatedTaxSavedUsd: 0,
    reason: "local_extension_default",
  };
}
