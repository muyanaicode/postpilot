// Canonical Top-18 Core Channels Registry (single source of truth for PostPilot hybrid runtime).
// Mirrors crosspost-cloud/shared/contract.ts exactly:
// - CN (7): 6 browser/local (rednote, weixinchannel, douyin, bilibili, zhihu, weibo) + 1 certified API (weixin_mp)
// - Global (11): linkedin, youtube, instagram, facebook, threads, pinterest, tiktok, x, reddit, substack, bluesky
// Unsupported long-tail adapters remain in-tree only behind POSTPILOT_ENABLE_LONG_TAIL=1.

export const TOP18_ENGINE_CAPABILITY = "dom-adapter-top18" as const;
export const LONG_TAIL_ENV_FLAG = "POSTPILOT_ENABLE_LONG_TAIL" as const;
export const UNSAFE_LINKEDIN_DOM_ENV_FLAG = "POSTPILOT_ALLOW_UNSAFE_LINKEDIN_DOM" as const;
export const UNSAFE_META_DOM_ENV_FLAG = "POSTPILOT_ALLOW_UNSAFE_META_DOM" as const;
export const X_URL_TAX_USD_PER_POST = 0.2 as const;
export const CN_NATIVE_SCHEDULE_THRESHOLD_MS = 2 * 60 * 60_000;

export const TOP_18_CHANNEL_IDS = [
  // CN 7 Browser/Local + 1 Certified Official API (8)
  "rednote",
  "weixinchannel",
  "douyin",
  "bilibili",
  "kuaishou",
  "zhihu",
  "weibo",
  "weixin_mp",
  // Global 11 (8 Official API/Hybrid + 2 Local Extension + 1 AT Protocol)
  "linkedin",
  "youtube",
  "instagram",
  "facebook",
  "threads",
  "pinterest",
  "tiktok",
  "x",
  "reddit",
  "substack",
  "bluesky",
] as const;

export type CoreChannelId = (typeof TOP_18_CHANNEL_IDS)[number];
export type ChannelRegion = "cn" | "global";
export type ExecutionTier =
  | "channel_a_cloud_oauth"
  | "channel_b_local_extension"
  | "channel_c_cloud_residential"
  | "channel_c_waitlist";
export type ExecutionPreference = "auto" | "local_extension" | "cloud_residential" | "official_api";

export interface CoreChannelDefinition {
  readonly id: CoreChannelId;
  readonly region: ChannelRegion;
  readonly displayNameZh: string;
  readonly displayNameEn: string;
  readonly canonicalPlatformId: string;
  readonly legacyPlatformKeys: readonly string[];
  readonly aliases: readonly string[];
  readonly defaultTier: ExecutionTier;
  readonly officialApiAvailable: boolean;
  readonly officialProvider?: string;
  readonly forceCloudOAuth: boolean;
  readonly domInjectionBlockedByDefault: boolean;
  readonly preferNativeSchedule: boolean;
  readonly nativeScheduleLeadMinutes: number;
  readonly xLinkTaxSensitive: boolean;
  readonly adapterFiles: readonly string[];
  readonly deprecatedLongTail: false;
  readonly shortHint: string;
}

export const TOP_18_CORE_CHANNELS: readonly CoreChannelDefinition[] = Object.freeze([
  // --- CN 7 (6 Local/Browser + 1 Certified WeChat MP API) ---
  {
    id: "rednote",
    region: "cn",
    displayNameZh: "小红书",
    displayNameEn: "Xiaohongshu (RedNote)",
    canonicalPlatformId: "VIDEO_REDNOTE",
    legacyPlatformKeys: ["VIDEO_REDNOTE", "DYNAMIC_REDNOTE"],
    aliases: ["rednote", "xiaohongshu", "xhs"],
    defaultTier: "channel_b_local_extension",
    officialApiAvailable: false,
    forceCloudOAuth: false,
    domInjectionBlockedByDefault: false,
    preferNativeSchedule: true,
    nativeScheduleLeadMinutes: 125,
    xLinkTaxSensitive: false,
    adapterFiles: ["src/sync/video/rednote.ts", "src/sync/dynamic/rednote.ts"],
    deprecatedLongTail: false,
    shortHint: "Local companion with native scheduled publishing (>2h ahead).",
  },
  {
    id: "weixinchannel",
    region: "cn",
    displayNameZh: "微信视频号",
    displayNameEn: "WeChat Channels",
    canonicalPlatformId: "VIDEO_WEIXINCHANNEL",
    legacyPlatformKeys: ["VIDEO_WEIXINCHANNEL", "DYNAMIC_WEIXINCHANNEL"],
    aliases: ["weixinchannel", "wechat_channels", "channels", "finder"],
    defaultTier: "channel_b_local_extension",
    officialApiAvailable: false,
    forceCloudOAuth: false,
    domInjectionBlockedByDefault: false,
    preferNativeSchedule: true,
    nativeScheduleLeadMinutes: 125,
    xLinkTaxSensitive: false,
    adapterFiles: ["src/sync/video/weixinchannel.ts", "src/sync/dynamic/weixinchannel.ts"],
    deprecatedLongTail: false,
    shortHint: "Local companion with native scheduled publishing (>2h ahead).",
  },
  {
    id: "douyin",
    region: "cn",
    displayNameZh: "抖音",
    displayNameEn: "Douyin",
    canonicalPlatformId: "VIDEO_DOUYIN",
    legacyPlatformKeys: ["VIDEO_DOUYIN", "DYNAMIC_DOUYIN", "ARTICLE_DOUYIN"],
    aliases: ["douyin", "dy"],
    defaultTier: "channel_b_local_extension",
    officialApiAvailable: false,
    forceCloudOAuth: false,
    domInjectionBlockedByDefault: false,
    preferNativeSchedule: true,
    nativeScheduleLeadMinutes: 125,
    xLinkTaxSensitive: false,
    adapterFiles: ["src/sync/video/douyin.ts", "src/sync/dynamic/douyin.ts"],
    deprecatedLongTail: false,
    shortHint: "Local companion with native creator-studio scheduling (>2h ahead).",
  },
  {
    id: "bilibili",
    region: "cn",
    displayNameZh: "B 站",
    displayNameEn: "Bilibili",
    canonicalPlatformId: "VIDEO_BILIBILI",
    legacyPlatformKeys: ["VIDEO_BILIBILI", "DYNAMIC_BILIBILI", "ARTICLE_BILIBILI"],
    aliases: ["bilibili", "bili"],
    defaultTier: "channel_b_local_extension",
    officialApiAvailable: false,
    forceCloudOAuth: false,
    domInjectionBlockedByDefault: false,
    preferNativeSchedule: true,
    nativeScheduleLeadMinutes: 125,
    xLinkTaxSensitive: false,
    adapterFiles: ["src/sync/video/bilibili.ts", "src/sync/dynamic/bilibili.ts"],
    deprecatedLongTail: false,
    shortHint: "Local companion with native scheduled publishing (>2h ahead).",
  },
  {
    id: "kuaishou",
    region: "cn",
    displayNameZh: "快手",
    displayNameEn: "Kuaishou",
    canonicalPlatformId: "VIDEO_KUAISHOU",
    legacyPlatformKeys: ["VIDEO_KUAISHOU", "DYNAMIC_KUAISHOU"],
    aliases: ["kuaishou", "ks"],
    defaultTier: "channel_b_local_extension",
    officialApiAvailable: false,
    forceCloudOAuth: false,
    domInjectionBlockedByDefault: false,
    preferNativeSchedule: true,
    nativeScheduleLeadMinutes: 70,
    xLinkTaxSensitive: false,
    adapterFiles: ["src/sync/video/kuaishou.ts", "src/sync/dynamic/kuaishou.ts"],
    deprecatedLongTail: false,
    shortHint: "Local companion with native creator-studio scheduling (>70m ahead).",
  },
  {
    id: "zhihu",
    region: "cn",
    displayNameZh: "知乎",
    displayNameEn: "Zhihu",
    canonicalPlatformId: "VIDEO_ZHIHU",
    legacyPlatformKeys: ["VIDEO_ZHIHU", "DYNAMIC_ZHIHU", "ARTICLE_ZHIHU"],
    aliases: ["zhihu"],
    defaultTier: "channel_b_local_extension",
    officialApiAvailable: false,
    forceCloudOAuth: false,
    domInjectionBlockedByDefault: false,
    preferNativeSchedule: false,
    nativeScheduleLeadMinutes: 0,
    xLinkTaxSensitive: false,
    adapterFiles: ["src/sync/video/zhihu.ts", "src/sync/dynamic/zhihu.ts", "src/sync/article/zhihu.ts"],
    deprecatedLongTail: false,
    shortHint: "Runs safely inside your local signed-in browser.",
  },
  {
    id: "weibo",
    region: "cn",
    displayNameZh: "微博",
    displayNameEn: "Weibo",
    canonicalPlatformId: "VIDEO_WEIBO",
    legacyPlatformKeys: ["VIDEO_WEIBO", "DYNAMIC_WEIBO", "ARTICLE_WEIBO"],
    aliases: ["weibo"],
    defaultTier: "channel_b_local_extension",
    officialApiAvailable: false,
    forceCloudOAuth: false,
    domInjectionBlockedByDefault: false,
    preferNativeSchedule: false,
    nativeScheduleLeadMinutes: 0,
    xLinkTaxSensitive: false,
    adapterFiles: ["src/sync/video/weibo.ts", "src/sync/dynamic/weibo.ts", "src/sync/article/weibo.ts"],
    deprecatedLongTail: false,
    shortHint: "Runs safely inside your local signed-in browser.",
  },
  {
    id: "weixin_mp",
    region: "cn",
    displayNameZh: "微信公众号（认证）",
    displayNameEn: "WeChat Official Account (Certified)",
    canonicalPlatformId: "ARTICLE_WEIXIN",
    legacyPlatformKeys: ["ARTICLE_WEIXIN", "DYNAMIC_WEIXIN", "WEIXIN_MP"],
    aliases: ["weixin_mp", "wechat_mp", "weixinmp", "weixin"],
    defaultTier: "channel_a_cloud_oauth",
    officialApiAvailable: true,
    officialProvider: "wechat_mp",
    forceCloudOAuth: false,
    domInjectionBlockedByDefault: false,
    preferNativeSchedule: false,
    nativeScheduleLeadMinutes: 0,
    xLinkTaxSensitive: false,
    adapterFiles: ["src/sync/article/weixin.ts", "src/sync/dynamic/weixin.ts"],
    deprecatedLongTail: false,
    shortHint: "Certified Official API via fixed IP (draft/add + freepublish).",
  },

  // --- Global 11 ---
  {
    id: "linkedin",
    region: "global",
    displayNameZh: "LinkedIn",
    displayNameEn: "LinkedIn",
    canonicalPlatformId: "DYNAMIC_LINKEDIN",
    legacyPlatformKeys: ["DYNAMIC_LINKEDIN", "VIDEO_LINKEDIN", "ARTICLE_LINKEDIN"],
    aliases: ["linkedin", "li"],
    defaultTier: "channel_a_cloud_oauth",
    officialApiAvailable: true,
    officialProvider: "linkedin",
    forceCloudOAuth: true,
    domInjectionBlockedByDefault: true,
    preferNativeSchedule: false,
    nativeScheduleLeadMinutes: 0,
    xLinkTaxSensitive: false,
    adapterFiles: ["src/sync/dynamic/linkedin.ts"],
    deprecatedLongTail: false,
    shortHint: "Always Official OAuth — DOM extension injection blocked by default to prevent account bans.",
  },
  {
    id: "youtube",
    region: "global",
    displayNameZh: "YouTube",
    displayNameEn: "YouTube",
    canonicalPlatformId: "VIDEO_YOUTUBE",
    legacyPlatformKeys: ["VIDEO_YOUTUBE"],
    aliases: ["youtube", "yt"],
    defaultTier: "channel_a_cloud_oauth",
    officialApiAvailable: true,
    officialProvider: "youtube",
    forceCloudOAuth: false,
    domInjectionBlockedByDefault: false,
    preferNativeSchedule: true,
    nativeScheduleLeadMinutes: 15,
    xLinkTaxSensitive: false,
    adapterFiles: ["src/sync/video/youtube.ts"],
    deprecatedLongTail: false,
    shortHint: "Official Data API v3 with scheduled publishAt and automatic browser fallback.",
  },
  {
    id: "instagram",
    region: "global",
    displayNameZh: "Instagram",
    displayNameEn: "Instagram",
    canonicalPlatformId: "DYNAMIC_INSTAGRAM",
    legacyPlatformKeys: ["DYNAMIC_INSTAGRAM", "VIDEO_INSTAGRAM"],
    aliases: ["instagram", "ig"],
    defaultTier: "channel_a_cloud_oauth",
    officialApiAvailable: true,
    officialProvider: "instagram",
    forceCloudOAuth: true,
    domInjectionBlockedByDefault: true,
    preferNativeSchedule: false,
    nativeScheduleLeadMinutes: 0,
    xLinkTaxSensitive: false,
    adapterFiles: ["src/sync/dynamic/instagram.ts"],
    deprecatedLongTail: false,
    shortHint: "Official Meta Graph API required by default to prevent Meta Accounts Center cascade bans.",
  },
  {
    id: "facebook",
    region: "global",
    displayNameZh: "Facebook Pages",
    displayNameEn: "Facebook Pages",
    canonicalPlatformId: "DYNAMIC_FACEBOOK",
    legacyPlatformKeys: ["DYNAMIC_FACEBOOK", "VIDEO_FACEBOOK"],
    aliases: ["facebook", "fb"],
    defaultTier: "channel_a_cloud_oauth",
    officialApiAvailable: true,
    officialProvider: "facebook",
    forceCloudOAuth: true,
    domInjectionBlockedByDefault: true,
    preferNativeSchedule: false,
    nativeScheduleLeadMinutes: 0,
    xLinkTaxSensitive: false,
    adapterFiles: ["src/sync/dynamic/facebook.ts"],
    deprecatedLongTail: false,
    shortHint: "Official Meta Pages Graph API required by default to prevent Meta Accounts Center cascade bans.",
  },
  {
    id: "threads",
    region: "global",
    displayNameZh: "Threads",
    displayNameEn: "Threads",
    canonicalPlatformId: "DYNAMIC_THREADS",
    legacyPlatformKeys: ["DYNAMIC_THREADS"],
    aliases: ["threads"],
    defaultTier: "channel_a_cloud_oauth",
    officialApiAvailable: true,
    officialProvider: "threads",
    forceCloudOAuth: true,
    domInjectionBlockedByDefault: true,
    preferNativeSchedule: false,
    nativeScheduleLeadMinutes: 0,
    xLinkTaxSensitive: false,
    adapterFiles: ["src/sync/dynamic/threads.ts"],
    deprecatedLongTail: false,
    shortHint: "Official Threads API required by default to prevent Meta Accounts Center cascade bans.",
  },
  {
    id: "pinterest",
    region: "global",
    displayNameZh: "Pinterest",
    displayNameEn: "Pinterest",
    canonicalPlatformId: "DYNAMIC_PINTEREST",
    legacyPlatformKeys: ["DYNAMIC_PINTEREST"],
    aliases: ["pinterest", "pin"],
    defaultTier: "channel_a_cloud_oauth",
    officialApiAvailable: true,
    officialProvider: "pinterest",
    forceCloudOAuth: false,
    domInjectionBlockedByDefault: false,
    preferNativeSchedule: false,
    nativeScheduleLeadMinutes: 0,
    xLinkTaxSensitive: false,
    adapterFiles: ["src/sync/dynamic/pinterest.ts"],
    deprecatedLongTail: false,
    shortHint: "Pinterest API v5.",
  },
  {
    id: "tiktok",
    region: "global",
    displayNameZh: "TikTok",
    displayNameEn: "TikTok",
    canonicalPlatformId: "VIDEO_TIKTOK",
    legacyPlatformKeys: ["VIDEO_TIKTOK", "DYNAMIC_TIKTOK"],
    aliases: ["tiktok", "tt"],
    defaultTier: "channel_a_cloud_oauth",
    officialApiAvailable: true,
    officialProvider: "tiktok",
    forceCloudOAuth: false,
    domInjectionBlockedByDefault: false,
    preferNativeSchedule: false,
    nativeScheduleLeadMinutes: 0,
    xLinkTaxSensitive: false,
    adapterFiles: ["src/sync/video/tiktok.ts"],
    deprecatedLongTail: false,
    shortHint: "TikTok Content Posting API v2 (video & photo mode).",
  },
  {
    id: "x",
    region: "global",
    displayNameZh: "X",
    displayNameEn: "X",
    canonicalPlatformId: "DYNAMIC_X",
    legacyPlatformKeys: ["DYNAMIC_X", "VIDEO_X", "ARTICLE_XARTICLE", "TWITTER"],
    aliases: ["x", "twitter"],
    defaultTier: "channel_a_cloud_oauth",
    officialApiAvailable: true,
    officialProvider: "x",
    forceCloudOAuth: false,
    domInjectionBlockedByDefault: false,
    preferNativeSchedule: false,
    nativeScheduleLeadMinutes: 0,
    xLinkTaxSensitive: true,
    adapterFiles: ["src/sync/dynamic/x.ts"],
    deprecatedLongTail: false,
    shortHint: "Auto-avoids the $0.20/post X URL API fee via local extension or first-comment CTA.",
  },
  {
    id: "reddit",
    region: "global",
    displayNameZh: "Reddit",
    displayNameEn: "Reddit",
    canonicalPlatformId: "DYNAMIC_REDDIT",
    legacyPlatformKeys: ["DYNAMIC_REDDIT", "ARTICLE_REDDIT"],
    aliases: ["reddit"],
    defaultTier: "channel_b_local_extension",
    officialApiAvailable: true,
    forceCloudOAuth: false,
    domInjectionBlockedByDefault: false,
    preferNativeSchedule: false,
    nativeScheduleLeadMinutes: 0,
    xLinkTaxSensitive: false,
    adapterFiles: ["src/sync/dynamic/reddit.ts"],
    deprecatedLongTail: false,
    shortHint: "Supports local BYO Reddit OAuth2 API (strict 429/403 stop) and hardened Shreddit DOM fallback.",
  },
  {
    id: "substack",
    region: "global",
    displayNameZh: "Substack",
    displayNameEn: "Substack",
    canonicalPlatformId: "DYNAMIC_SUBSTACK",
    legacyPlatformKeys: ["DYNAMIC_SUBSTACK", "ARTICLE_SUBSTACK"],
    aliases: ["substack"],
    defaultTier: "channel_b_local_extension",
    officialApiAvailable: false,
    forceCloudOAuth: false,
    domInjectionBlockedByDefault: false,
    preferNativeSchedule: false,
    nativeScheduleLeadMinutes: 0,
    xLinkTaxSensitive: false,
    adapterFiles: ["src/sync/dynamic/substack.ts", "src/sync/article/substack.ts"],
    deprecatedLongTail: false,
    shortHint: "Runs cleanly via your local companion browser session.",
  },
  {
    id: "bluesky",
    region: "global",
    displayNameZh: "Bluesky",
    displayNameEn: "Bluesky",
    canonicalPlatformId: "DYNAMIC_BLUESKY",
    legacyPlatformKeys: ["DYNAMIC_BLUESKY", "VIDEO_BLUESKY"],
    aliases: ["bluesky", "bsky"],
    defaultTier: "channel_a_cloud_oauth",
    officialApiAvailable: true,
    officialProvider: "bluesky",
    forceCloudOAuth: false,
    domInjectionBlockedByDefault: false,
    preferNativeSchedule: false,
    nativeScheduleLeadMinutes: 0,
    xLinkTaxSensitive: false,
    adapterFiles: ["src/sync/dynamic/bluesky.ts", "src/sync/video/bluesky.ts"],
    deprecatedLongTail: false,
    shortHint: "AT Protocol Official API & local companion support.",
  },
]);

export const TOP_18_CHANNEL_MAP: Readonly<Record<CoreChannelId, CoreChannelDefinition>> = Object.freeze(
  Object.fromEntries(TOP_18_CORE_CHANNELS.map((c) => [c.id, c])) as Record<CoreChannelId, CoreChannelDefinition>,
);

export const CN_NATIVE_SCHEDULE_CHANNEL_IDS: ReadonlySet<CoreChannelId> = new Set([
  "weixinchannel",
  "bilibili",
  "rednote",
  "douyin",
  "kuaishou",
]);

export const CN_NATIVE_SCHEDULE_PLATFORM_IDS: ReadonlySet<string> = new Set([
  "VIDEO_WEIXINCHANNEL",
  "VIDEO_BILIBILI",
  "VIDEO_REDNOTE",
  "VIDEO_DOUYIN",
  "VIDEO_KUAISHOU",
]);

export const CLOUD_RESIDENTIAL_PREFERRED_CHANNEL_IDS: ReadonlySet<CoreChannelId> = new Set([
  "rednote",
  "weixinchannel",
  "douyin",
  "bilibili",
  "kuaishou",
  "zhihu",
  "weibo",
  "reddit",
  "substack",
  "x",
]);

export function isCloudResidentialEligible(platformOrKey: string): boolean {
  const id = resolveCoreChannelId(platformOrKey);
  return Boolean(id && CLOUD_RESIDENTIAL_PREFERRED_CHANNEL_IDS.has(id));
}

const PLATFORM_KEY_TO_CHANNEL_ID = new Map<string, CoreChannelId>();
for (const def of TOP_18_CORE_CHANNELS) {
  PLATFORM_KEY_TO_CHANNEL_ID.set(def.id, def.id);
  PLATFORM_KEY_TO_CHANNEL_ID.set(def.canonicalPlatformId.toUpperCase(), def.id);
  for (const legacy of def.legacyPlatformKeys) {
    PLATFORM_KEY_TO_CHANNEL_ID.set(legacy.toUpperCase(), def.id);
  }
  for (const alias of def.aliases) {
    PLATFORM_KEY_TO_CHANNEL_ID.set(alias.toLowerCase(), def.id);
  }
}

export function resolveCoreChannelId(platformOrKey: string): CoreChannelId | null {
  const raw = String(platformOrKey || "").trim();
  if (!raw) return null;
  const directLower = PLATFORM_KEY_TO_CHANNEL_ID.get(raw.toLowerCase());
  if (directLower) return directLower;
  const directUpper = PLATFORM_KEY_TO_CHANNEL_ID.get(raw.toUpperCase());
  if (directUpper) return directUpper;
  return null;
}

export function getCoreChannel(platformOrKey: string): CoreChannelDefinition | null {
  const id = resolveCoreChannelId(platformOrKey);
  return id ? TOP_18_CHANNEL_MAP[id] : null;
}

export function isCoreChannel(platformOrKey: string): boolean {
  return resolveCoreChannelId(platformOrKey) !== null;
}

export function listCoreChannelIds(): CoreChannelId[] {
  return [...TOP_18_CHANNEL_IDS];
}

export function listCorePlatformIds(): string[] {
  const ids = new Set<string>();
  for (const def of TOP_18_CORE_CHANNELS) {
    for (const key of def.legacyPlatformKeys) {
      ids.add(key);
    }
  }
  return [...ids];
}

export function isTruthyEnvFlag(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

export function isLongTailEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return isTruthyEnvFlag(env[LONG_TAIL_ENV_FLAG]);
}

export function isUnsafeLinkedInDomOptIn(env: NodeJS.ProcessEnv = process.env): boolean {
  return isTruthyEnvFlag(env[UNSAFE_LINKEDIN_DOM_ENV_FLAG]);
}

export function isUnsafeMetaDomOptIn(env: NodeJS.ProcessEnv = process.env): boolean {
  return isTruthyEnvFlag(env[UNSAFE_META_DOM_ENV_FLAG]);
}

export function isPlatformAllowed(platformOrKey: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (isCoreChannel(platformOrKey)) return true;
  return isLongTailEnabled(env);
}

export function assertCorePlatformAllowed(platformOrKey: string, env: NodeJS.ProcessEnv = process.env): void {
  if (!isPlatformAllowed(platformOrKey, env)) {
    throw new Error(
      `UNSUPPORTED_LONG_TAIL_PLATFORM: "${platformOrKey}" is outside the canonical Top-18 core channels. ` +
        `Supported core channels: ${TOP_18_CHANNEL_IDS.join(", ")}. ` +
        `Set ${LONG_TAIL_ENV_FLAG}=1 only for internal legacy adapter testing.`,
    );
  }
}

export function filterToAllowedPlatforms<T extends string>(
  platforms: readonly T[],
  env: NodeJS.ProcessEnv = process.env,
): { allowed: T[]; rejected: T[] } {
  const allowed: T[] = [];
  const rejected: T[] = [];
  for (const p of platforms) {
    if (isPlatformAllowed(p, env)) allowed.push(p);
    else rejected.push(p);
  }
  return { allowed, rejected };
}
