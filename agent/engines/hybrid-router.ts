// Hard 3-Tier Hybrid Execution Router for PostPilot.
// Single deterministic policy layer shared by scheduler, official-apis, cloud runner, and local bridge:
// 1. Canonical Top-18 Core Channels allowlist (long-tail isolated behind POSTPILOT_ENABLE_LONG_TAIL=1).
// 2. LinkedIn Ban Protection: forces DYNAMIC_LINKEDIN to Channel A Official API, fallbackToBrowser=false,
//    and blocks BOTH local DOM extension injection AND Channel C residential containers unless
//    POSTPILOT_ALLOW_UNSAFE_LINKEDIN_DOM=1 is explicitly set.
// 3. X URL Link-Tax Dodger: detects external URLs in DYNAMIC_X payloads and saves $0.200/post via
//    first_comment_cta, Channel B (local extension), OR Channel C (24/7 cloud static residential IP container).
// 4. Channel C 24/7 Cloud Static Residential IP Container: routes CN 6 + Reddit + Substack + X URL posts
//    to channel_c_cloud_residential when requested OR automatically on offline failover
//    (hasActiveResidentialSlot && !localExtensionOnline).
// 5. CN Native-Schedule Preference: prefers native server-side scheduled publish on weixinchannel, bilibili,
//    rednote, and douyin when scheduled >2h out.
import {
  CN_NATIVE_SCHEDULE_CHANNEL_IDS,
  CN_NATIVE_SCHEDULE_PLATFORM_IDS,
  CN_NATIVE_SCHEDULE_THRESHOLD_MS,
  type CoreChannelId,
  type ExecutionPreference,
  type ExecutionTier,
  UNSAFE_LINKEDIN_DOM_ENV_FLAG,
  UNSAFE_META_DOM_ENV_FLAG,
  X_URL_TAX_USD_PER_POST,
  getCoreChannel,
  isLongTailEnabled,
  isUnsafeLinkedInDomOptIn,
  isUnsafeMetaDomOptIn,
  resolveCoreChannelId,
} from "../core/top18-channels.js";

export type { ExecutionPreference };

export type HybridStrategy =
  | "cloud_wechat_mp_api"
  | "official_api"
  | "cloud_residential"
  | "native_schedule"
  | "due_time_direct"
  | "blocked_requires_official_api"
  | "blocked_long_tail";

export type XUrlLinkMode = "auto" | "route_browser" | "strip_to_first_comment";

export type LinkHandlingMode = "keep" | "route_local_extension" | "route_cloud_residential" | "first_comment_cta";

export interface HybridRouteInput {
  platform: string;
  title?: string;
  content?: string;
  description?: string;
  firstComment?: string;
  hasMedia?: boolean;
  scheduledAtMs?: number;
  nowMs?: number;
  preferNativeSchedule?: boolean;
  officialApiConfigured?: boolean;
  wechatMpConfigured?: boolean;
  xUrlMode?: XUrlLinkMode;
  executionPreference?: ExecutionPreference;
  hasActiveResidentialSlot?: boolean;
  localExtensionOnline?: boolean;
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
  metaProtected?: boolean;
  linkDetected: boolean;
  detectedUrls: string[];
  linkHandlingMode: LinkHandlingMode;
  estimatedTaxSavedUsd: number;
  offlineFailoverUsed?: boolean;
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
    cleaned && cta && cleaned.length + cta.length + 1 <= 280 ? `${cleaned}\n${cta}` : cleaned || cta;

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

export function isMetaPlatform(platform: string): boolean {
  const ch = resolveCoreChannelId(platform);
  return ch === "instagram" || ch === "facebook" || ch === "threads";
}

export function isLinkedInDomInjectionBlocked(platform: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return isLinkedInPlatform(platform) && !isUnsafeLinkedInDomOptIn(env);
}

export function isMetaDomInjectionBlocked(platform: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return isMetaPlatform(platform) && !isUnsafeMetaDomOptIn(env);
}

export function isDomInjectionBanProtected(platform: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return isLinkedInDomInjectionBlocked(platform, env) || isMetaDomInjectionBlocked(platform, env);
}

export function banProtectionReason(
  platform: string,
  env: NodeJS.ProcessEnv = process.env,
): "linkedin_dom_blocked_ban_protection" | "meta_dom_blocked_ban_protection" | null {
  if (isLinkedInDomInjectionBlocked(platform, env)) return "linkedin_dom_blocked_ban_protection";
  if (isMetaDomInjectionBlocked(platform, env)) return "meta_dom_blocked_ban_protection";
  return null;
}

export function assertPlatformAllowed(
  platform: string,
  env: NodeJS.ProcessEnv = process.env,
): { allowed: boolean; reason: string | null } {
  const reason = banProtectionReason(platform, env);
  return { allowed: reason === null, reason };
}

export function shouldFallbackToBrowserForProvider(
  provider: string,
  configuredFallback: boolean | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const norm = String(provider || "").toLowerCase();
  if (norm === "linkedin") {
    if (!isUnsafeLinkedInDomOptIn(env)) return false;
    return configuredFallback === true;
  }
  if (norm === "instagram" || norm === "facebook" || norm === "threads") {
    if (!isUnsafeMetaDomOptIn(env)) return false;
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
  const pref: ExecutionPreference = input.executionPreference ?? "auto";
  const wantsCloudResidential = pref === "cloud_residential";
  const autoOfflineFailover =
    env.POSTPILOT_ALLOW_AUTO_OFFLINE_CLOUD_FAILOVER === "1" &&
    pref !== "local_extension" &&
    pref !== "official_api" &&
    input.hasActiveResidentialSlot === true &&
    input.localExtensionOnline === false;
  const useCloudResidential = wantsCloudResidential || autoOfflineFailover;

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

  // 2) LinkedIn Ban Protection (HARD RULE: Channel A Official API only; BOTH local DOM and Channel C blocked by default)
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
        reason: input.officialApiConfigured ? "linkedin_forced_official_api" : "linkedin_dom_blocked_ban_protection",
        ...(input.officialApiConfigured
          ? {}
          : {
              message: `LinkedIn browser/container DOM injection is blocked by default to prevent account fingerprint bans. Connect LinkedIn Official OAuth API (or explicitly set ${UNSAFE_LINKEDIN_DOM_ENV_FLAG}=1 at your own risk).`,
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

  // 2b) Meta Family Ban Protection (Instagram / Facebook / Threads: Official API only by default to avoid Accounts Center cascade bans)
  if (isMetaPlatform(coreChannel)) {
    const unsafeOptIn = isUnsafeMetaDomOptIn(env);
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
        linkedinProtected: false,
        metaProtected: true,
        linkDetected: false,
        detectedUrls: [],
        linkHandlingMode: "keep",
        estimatedTaxSavedUsd: 0,
        reason: input.officialApiConfigured ? "meta_forced_official_api" : "meta_dom_blocked_ban_protection",
        ...(input.officialApiConfigured
          ? {}
          : {
              message: `Meta (${coreChannel}) browser/container DOM injection is blocked by default to prevent Accounts Center cascade bans. Connect Official Meta Graph / Threads OAuth API (or explicitly set ${UNSAFE_META_DOM_ENV_FLAG}=1 at your own risk).`,
            }),
      };
    }
  }

  // 3) X URL Link-Tax Dodger (save $0.200/post via first_comment_cta, Channel B, OR Channel C!)
  if (coreChannel === "x") {
    const detectedUrls = detectExternalUrls(input.title, input.content, input.description);
    const linkDetected = detectedUrls.length > 0;
    if (linkDetected) {
      const requestedMode = input.xUrlMode ?? "auto";
      const stripMode =
        requestedMode === "strip_to_first_comment" ||
        (requestedMode === "auto" && pref === "official_api" && Boolean(input.officialApiConfigured));
      if (stripMode) {
        const stripped = stripUrlsToFirstComment({
          content: input.content || "",
          firstComment: input.firstComment,
        });
        if (wantsCloudResidential) {
          return {
            allowed: true,
            platform,
            coreChannel,
            tier: "channel_c_cloud_residential",
            strategy: "cloud_residential",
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
            reason: "x_url_link_tax_stripped_cloud_residential",
            message: `Stripped ${detectedUrls.length} URL(s) into firstComment CTA on Channel C residential container to avoid X's $${X_URL_TAX_USD_PER_POST.toFixed(2)}/post URL API fee.`,
          };
        }
        const useOfficialApi = Boolean(input.officialApiConfigured) && pref !== "local_extension";
        if (useOfficialApi) {
          return {
            allowed: true,
            platform,
            coreChannel,
            tier: "channel_a_cloud_oauth",
            strategy: "official_api",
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
        if (autoOfflineFailover) {
          return {
            allowed: true,
            platform,
            coreChannel,
            tier: "channel_c_cloud_residential",
            strategy: "cloud_residential",
            allowDomInjection: true,
            fallbackToBrowser: true,
            preferNativeSchedule: false,
            linkedinProtected: false,
            linkDetected: true,
            detectedUrls,
            linkHandlingMode: "first_comment_cta",
            estimatedTaxSavedUsd: X_URL_TAX_USD_PER_POST,
            offlineFailoverUsed: true,
            transformedContent: stripped.content,
            transformedFirstComment: stripped.firstComment,
            reason: "x_url_link_tax_stripped_offline_failover",
            message: `Local extension offline: routed stripped URL X post to 24/7 Cloud Static Residential container saving $${X_URL_TAX_USD_PER_POST.toFixed(2)}/post.`,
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
          linkHandlingMode: "first_comment_cta",
          estimatedTaxSavedUsd: X_URL_TAX_USD_PER_POST,
          transformedContent: stripped.content,
          transformedFirstComment: stripped.firstComment,
          reason: "x_url_link_tax_stripped_to_first_comment",
          message: `Stripped ${detectedUrls.length} URL(s) into firstComment CTA to avoid X's $${X_URL_TAX_USD_PER_POST.toFixed(2)}/post URL API fee.`,
        };
      }
      if (useCloudResidential) {
        return {
          allowed: true,
          platform,
          coreChannel,
          tier: "channel_c_cloud_residential",
          strategy: "cloud_residential",
          allowDomInjection: true,
          fallbackToBrowser: true,
          preferNativeSchedule: false,
          linkedinProtected: false,
          linkDetected: true,
          detectedUrls,
          linkHandlingMode: "route_cloud_residential",
          estimatedTaxSavedUsd: X_URL_TAX_USD_PER_POST,
          offlineFailoverUsed: autoOfflineFailover && !wantsCloudResidential,
          reason: wantsCloudResidential
            ? "x_url_link_tax_routed_to_cloud_residential"
            : "x_url_link_tax_offline_failover_cloud_residential",
          message: `Routed URL-bearing X post to 24/7 Cloud Static Residential container to save $${X_URL_TAX_USD_PER_POST.toFixed(2)}/post in X API URL fees.`,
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
    if (wantsCloudResidential) {
      return {
        allowed: true,
        platform,
        coreChannel,
        tier: "channel_c_cloud_residential",
        strategy: "cloud_residential",
        allowDomInjection: true,
        fallbackToBrowser: true,
        preferNativeSchedule: false,
        linkedinProtected: false,
        linkDetected: false,
        detectedUrls: [],
        linkHandlingMode: "keep",
        estimatedTaxSavedUsd: 0,
        reason: "x_cloud_residential_requested",
      };
    }
    if (pref === "local_extension") {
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
        reason: "x_clean_local_extension",
      };
    }
    if (input.officialApiConfigured) {
      return {
        allowed: true,
        platform,
        coreChannel,
        tier: "channel_a_cloud_oauth",
        strategy: "official_api",
        allowDomInjection: true,
        fallbackToBrowser: true,
        preferNativeSchedule: false,
        linkedinProtected: false,
        linkDetected: false,
        detectedUrls: [],
        linkHandlingMode: "keep",
        estimatedTaxSavedUsd: 0,
        reason: "x_clean_official_api",
      };
    }
    if (autoOfflineFailover) {
      return {
        allowed: true,
        platform,
        coreChannel,
        tier: "channel_c_cloud_residential",
        strategy: "cloud_residential",
        allowDomInjection: true,
        fallbackToBrowser: true,
        preferNativeSchedule: false,
        linkedinProtected: false,
        linkDetected: false,
        detectedUrls: [],
        linkHandlingMode: "keep",
        estimatedTaxSavedUsd: 0,
        offlineFailoverUsed: true,
        reason: "x_offline_failover_cloud_residential",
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
      linkDetected: false,
      detectedUrls: [],
      linkHandlingMode: "keep",
      estimatedTaxSavedUsd: 0,
      reason: "x_clean_local_extension",
    };
  }

  // 4) Certified WeChat MP (Official API when configured, else local browser or Channel C failover)
  if (coreChannel === "weixin_mp") {
    const useApi = Boolean(input.wechatMpConfigured) && pref !== "local_extension" && !wantsCloudResidential;
    if (useApi) {
      return {
        allowed: true,
        platform,
        coreChannel,
        tier: "channel_a_cloud_oauth",
        strategy: "cloud_wechat_mp_api",
        allowDomInjection: true,
        fallbackToBrowser: true,
        preferNativeSchedule: false,
        linkedinProtected: false,
        linkDetected: false,
        detectedUrls: [],
        linkHandlingMode: "keep",
        estimatedTaxSavedUsd: 0,
        reason: "weixin_mp_official_api",
      };
    }
    if (useCloudResidential) {
      return {
        allowed: true,
        platform,
        coreChannel,
        tier: "channel_c_cloud_residential",
        strategy: "cloud_residential",
        allowDomInjection: true,
        fallbackToBrowser: true,
        preferNativeSchedule: false,
        linkedinProtected: false,
        linkDetected: false,
        detectedUrls: [],
        linkHandlingMode: "keep",
        estimatedTaxSavedUsd: 0,
        offlineFailoverUsed: autoOfflineFailover && !wantsCloudResidential,
        reason: wantsCloudResidential ? "weixin_mp_cloud_residential_requested" : "offline_failover_cloud_residential",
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
      linkDetected: false,
      detectedUrls: [],
      linkHandlingMode: "keep",
      estimatedTaxSavedUsd: 0,
      reason: "weixin_mp_browser_fallback",
    };
  }

  // 5) CN Native-Schedule Channels (weixinchannel, bilibili, rednote, douyin, kuaishou) + Channel C 24/7 failover
  // Only VIDEO_* adapters implement scheduledPublishTime; ARTICLE_* and DYNAMIC_* MUST run due_time_direct.
  // Near-term/immediate (<=2h) publishes or explicit preferNativeSchedule=false MUST also run due_time_direct
  // so operators can publish immediately without the scheduler rolling slots +2h into the future.
  if (CN_NATIVE_SCHEDULE_CHANNEL_IDS.has(coreChannel)) {
    const supportsNativeSchedule = CN_NATIVE_SCHEDULE_PLATFORM_IDS.has(platform);
    const allowNative = input.preferNativeSchedule !== false;
    const preferNative = allowNative && supportsNativeSchedule && isBeyondTwoHours;
    if (useCloudResidential) {
      return {
        allowed: true,
        platform,
        coreChannel,
        tier: "channel_c_cloud_residential",
        strategy: "cloud_residential",
        allowDomInjection: true,
        fallbackToBrowser: true,
        preferNativeSchedule: preferNative,
        linkedinProtected: false,
        linkDetected: false,
        detectedUrls: [],
        linkHandlingMode: "keep",
        estimatedTaxSavedUsd: 0,
        offlineFailoverUsed: autoOfflineFailover && !wantsCloudResidential,
        reason: wantsCloudResidential
          ? preferNative
            ? "cn_native_schedule_cloud_residential"
            : "cn_cloud_residential_requested"
          : "cn_offline_failover_cloud_residential",
      };
    }
    return {
      allowed: true,
      platform,
      coreChannel,
      tier: "channel_b_local_extension",
      strategy: preferNative ? "native_schedule" : "due_time_direct",
      allowDomInjection: true,
      fallbackToBrowser: true,
      preferNativeSchedule: preferNative,
      linkedinProtected: false,
      linkDetected: false,
      detectedUrls: [],
      linkHandlingMode: "keep",
      estimatedTaxSavedUsd: 0,
      reason: preferNative
        ? "cn_native_schedule_preferred"
        : input.preferNativeSchedule === false
          ? "native_schedule_disabled_by_request"
          : "cn_local_extension_near_term",
    };
  }

  // 6) Remaining Global Official API channels (youtube, instagram, facebook, threads, pinterest, tiktok, bluesky)
  if (channelDef.officialApiAvailable) {
    const nativeFallback = NATIVE_SCHEDULE_NON_CN_PLATFORMS.has(platform);
    const allowNative = input.preferNativeSchedule !== false;
    const preferNativeNonCn = allowNative && nativeFallback && isBeyondTwoHours;
    if (wantsCloudResidential) {
      return {
        allowed: true,
        platform,
        coreChannel,
        tier: "channel_c_cloud_residential",
        strategy: "cloud_residential",
        allowDomInjection: true,
        fallbackToBrowser: true,
        preferNativeSchedule: preferNativeNonCn,
        linkedinProtected: false,
        linkDetected: false,
        detectedUrls: [],
        linkHandlingMode: "keep",
        estimatedTaxSavedUsd: 0,
        reason: "cloud_residential_requested",
      };
    }
    if (pref === "local_extension") {
      return {
        allowed: true,
        platform,
        coreChannel,
        tier: "channel_b_local_extension",
        strategy: allowNative && nativeFallback ? "native_schedule" : "due_time_direct",
        allowDomInjection: true,
        fallbackToBrowser: true,
        preferNativeSchedule: preferNativeNonCn,
        linkedinProtected: false,
        linkDetected: false,
        detectedUrls: [],
        linkHandlingMode: "keep",
        estimatedTaxSavedUsd: 0,
        reason:
          input.preferNativeSchedule === false ? "native_schedule_disabled_by_request" : "local_extension_requested",
      };
    }
    const useOfficialApi = Boolean(input.officialApiConfigured);
    if (useOfficialApi) {
      return {
        allowed: true,
        platform,
        coreChannel,
        tier: "channel_a_cloud_oauth",
        strategy: "official_api",
        allowDomInjection: true,
        fallbackToBrowser: true,
        preferNativeSchedule: preferNativeNonCn,
        linkedinProtected: false,
        linkDetected: false,
        detectedUrls: [],
        linkHandlingMode: "keep",
        estimatedTaxSavedUsd: 0,
        reason: "official_api_configured",
      };
    }
    if (autoOfflineFailover) {
      return {
        allowed: true,
        platform,
        coreChannel,
        tier: "channel_c_cloud_residential",
        strategy: "cloud_residential",
        allowDomInjection: true,
        fallbackToBrowser: true,
        preferNativeSchedule: preferNativeNonCn,
        linkedinProtected: false,
        linkDetected: false,
        detectedUrls: [],
        linkHandlingMode: "keep",
        estimatedTaxSavedUsd: 0,
        offlineFailoverUsed: true,
        reason: "offline_failover_cloud_residential",
      };
    }
    return {
      allowed: true,
      platform,
      coreChannel,
      tier: "channel_b_local_extension",
      strategy: allowNative && nativeFallback ? "native_schedule" : "due_time_direct",
      allowDomInjection: true,
      fallbackToBrowser: true,
      preferNativeSchedule: preferNativeNonCn,
      linkedinProtected: false,
      linkDetected: false,
      detectedUrls: [],
      linkHandlingMode: "keep",
      estimatedTaxSavedUsd: 0,
      reason: input.preferNativeSchedule === false ? "native_schedule_disabled_by_request" : "local_extension_fallback",
    };
  }

  // 7) Browser-first Top-18 channels (zhihu, weibo, reddit, substack) + Channel C 24/7 failover
  if (useCloudResidential) {
    return {
      allowed: true,
      platform,
      coreChannel,
      tier: "channel_c_cloud_residential",
      strategy: "cloud_residential",
      allowDomInjection: true,
      fallbackToBrowser: true,
      preferNativeSchedule: false,
      linkedinProtected: false,
      linkDetected: false,
      detectedUrls: [],
      linkHandlingMode: "keep",
      estimatedTaxSavedUsd: 0,
      offlineFailoverUsed: autoOfflineFailover && !wantsCloudResidential,
      reason: wantsCloudResidential ? "cloud_residential_requested" : "offline_failover_cloud_residential",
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
    linkDetected: false,
    detectedUrls: [],
    linkHandlingMode: "keep",
    estimatedTaxSavedUsd: 0,
    reason: "local_extension_default",
  };
}
