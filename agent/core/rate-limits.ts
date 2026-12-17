// 15 大核心创作者平台发布频率与单日防限流安全上限唯一事实源。
// 由 AutonomousDripScheduler、Local Bridge、MCP/CLI/A2A 与扩展 UI 共同读取，避免多处硬编码。

export interface PlatformRateLimitPolicy {
  accountKey: string;
  nameZh: string;
  nameEn: string;
  safeDailyMax: number;
  hardDailyMax: number | null;
  minIntervalMinutes: number;
  maxActiveNativeSchedules: number | null;
  noteZh: string;
  noteEn: string;
}

export const PLATFORM_RATE_LIMITS: Record<string, PlatformRateLimitPolicy> = {
  rednote: {
    accountKey: "rednote",
    nameZh: "小红书",
    nameEn: "Xiaohongshu",
    safeDailyMax: 3,
    hardDailyMax: null,
    minIntervalMinutes: 60,
    maxActiveNativeSchedules: null,
    noteZh: "单号单日安全上限 3 条（超额易降信誉分压流）",
    noteEn: "Safe cap 3/day per account (higher volume risks trust-score throttling)",
  },
  bilibili: {
    accountKey: "bilibili",
    nameZh: "哔哩哔哩",
    nameEn: "Bilibili",
    safeDailyMax: 3,
    hardDailyMax: 5,
    minIntervalMinutes: 60,
    maxActiveNativeSchedules: 7,
    noteZh: "单号单日安全上限 3 条 · 原生定时队列同时最多 7 条待发",
    noteEn: "Safe cap 3/day per account; max 7 active native scheduled slots",
  },
  kuaishou: {
    accountKey: "kuaishou",
    nameZh: "快手",
    nameEn: "Kuaishou",
    safeDailyMax: 4,
    hardDailyMax: null,
    minIntervalMinutes: 60,
    maxActiveNativeSchedules: null,
    noteZh: "单号单日安全上限 4 条（短时高频易触发滑块或后台限流）",
    noteEn: "Safe cap 4/day per account (burst uploads trigger captcha/throttling)",
  },
  weixinchannel: {
    accountKey: "weixinchannel",
    nameZh: "微信视频号",
    nameEn: "WeChat Channels",
    safeDailyMax: 5,
    hardDailyMax: 10,
    minIntervalMinutes: 60,
    maxActiveNativeSchedules: null,
    noteZh: "单号单日安全上限 5 条（超额易弹窗「操作次数已达上限」）",
    noteEn: "Safe cap 5/day per account (burst uploads trigger daily action cap)",
  },
  douyin: {
    accountKey: "douyin",
    nameZh: "抖音",
    nameEn: "Douyin",
    safeDailyMax: 5,
    hardDailyMax: 20,
    minIntervalMinutes: 60,
    maxActiveNativeSchedules: null,
    noteZh: "单号单日安全上限 5 条（普通号 >10 条易审慢或判营销号）",
    noteEn: "Safe cap 5/day per account (>10/day slows review on personal accounts)",
  },
  zhihu: {
    accountKey: "zhihu",
    nameZh: "知乎",
    nameEn: "Zhihu",
    safeDailyMax: 3,
    hardDailyMax: null,
    minIntervalMinutes: 60,
    maxActiveNativeSchedules: null,
    noteZh: "单号单日安全上限 3 条（批量连发视频极易折叠或禁言）",
    noteEn: "Safe cap 3/day per account (bulk video bursts risk spam collapse)",
  },
  weibo: {
    accountKey: "weibo",
    nameZh: "微博",
    nameEn: "Weibo",
    safeDailyMax: 15,
    hardDailyMax: 50,
    minIntervalMinutes: 60,
    maxActiveNativeSchedules: null,
    noteZh: "单号单日安全上限 15 条（>50 条不进公域推荐流）",
    noteEn: "Safe cap 15/day per account (>50/day excluded from public feed)",
  },
  weixin: {
    accountKey: "weixin",
    nameZh: "微信公众号",
    nameEn: "WeChat Official Account",
    safeDailyMax: 2,
    hardDailyMax: null,
    minIntervalMinutes: 60,
    maxActiveNativeSchedules: null,
    noteZh: "单日安全上限 2 篇（订阅号群发 1 次/天，服务号 4 次/月）",
    noteEn: "Safe cap 2/day (Subscription broadcast 1/day, Service 4/month)",
  },
  youtube: {
    accountKey: "youtube",
    nameZh: "YouTube",
    nameEn: "YouTube",
    safeDailyMax: 5,
    hardDailyMax: 10,
    minIntervalMinutes: 60,
    maxActiveNativeSchedules: null,
    noteZh: "单号单日安全上限 5 条（新频道日上传硬上限通常 6-10 条）",
    noteEn: "Safe cap 5/day per channel (new channels hit 6-10/day upload cap)",
  },
  tiktok: {
    accountKey: "tiktok",
    nameZh: "TikTok",
    nameEn: "TikTok",
    safeDailyMax: 4,
    hardDailyMax: 15,
    minIntervalMinutes: 60,
    maxActiveNativeSchedules: null,
    noteZh: "单号单日安全上限 4 条（自动接口硬上限 15 条/24h）",
    noteEn: "Safe cap 4/day per account (Direct Post API hard cap 15/24h)",
  },
  linkedin: {
    accountKey: "linkedin",
    nameZh: "LinkedIn",
    nameEn: "LinkedIn",
    safeDailyMax: 3,
    hardDailyMax: 150,
    minIntervalMinutes: 60,
    maxActiveNativeSchedules: null,
    noteZh: "单号单日安全上限 3 条（同日多发会互相稀释曝光）",
    noteEn: "Safe cap 3/day per account (>3/day dilutes reach across posts)",
  },
  x: {
    accountKey: "x",
    nameZh: "X",
    nameEn: "X",
    safeDailyMax: 15,
    hardDailyMax: 50,
    minIntervalMinutes: 60,
    maxActiveNativeSchedules: null,
    noteZh: "单号单日安全上限 15 条（免费号硬上限 50 条/天）",
    noteEn: "Safe cap 15/day per account (free-tier hard cap 50 original posts/day)",
  },
  instagram: {
    accountKey: "instagram",
    nameZh: "Instagram",
    nameEn: "Instagram",
    safeDailyMax: 3,
    hardDailyMax: 25,
    minIntervalMinutes: 60,
    maxActiveNativeSchedules: null,
    noteZh: "单号单日安全上限 3 条（专业号硬上限 25-50 条/24h）",
    noteEn: "Safe cap 3/day per account (pro API cap 25-50/24h)",
  },
  threads: {
    accountKey: "threads",
    nameZh: "Threads",
    nameEn: "Threads",
    safeDailyMax: 8,
    hardDailyMax: 250,
    minIntervalMinutes: 60,
    maxActiveNativeSchedules: null,
    noteZh: "单号单日安全上限 8 条（官方硬上限 250 条/24h）",
    noteEn: "Safe cap 8/day per account (official hard cap 250/24h)",
  },
  facebook: {
    accountKey: "facebook",
    nameZh: "Facebook",
    nameEn: "Facebook",
    safeDailyMax: 5,
    hardDailyMax: 25,
    minIntervalMinutes: 60,
    maxActiveNativeSchedules: null,
    noteZh: "单号单日安全上限 5 条（主页高频 >25 条/天易限流）",
    noteEn: "Safe cap 5/day per page (high-frequency bursts >25/day risk spam limit)",
  },
};

export const DEFAULT_FALLBACK_RATE_LIMIT: PlatformRateLimitPolicy = {
  accountKey: "default",
  nameZh: "通用平台",
  nameEn: "Platform",
  safeDailyMax: 5,
  hardDailyMax: null,
  minIntervalMinutes: 60,
  maxActiveNativeSchedules: null,
  noteZh: "单号每小时最多 1 条 · 单日安全上限 5 条",
  noteEn: "Max 1/hour and safe cap 5/day per account",
};

const PLATFORM_ALIAS_MAP: Record<string, string> = {
  xarticle: "x",
  twitter: "x",
  xiaohongshu: "rednote",
  xhs: "rednote",
  wechat: "weixin",
  wechatmp: "weixin",
  wechatchannels: "weixinchannel",
  channels: "weixinchannel",
  bili: "bilibili",
  ks: "kuaishou",
  yt: "youtube",
  ig: "instagram",
  fb: "facebook",
  tt: "tiktok",
};

export function resolveRateLimitAccountKey(platformIdOrKey: string): string {
  const cleaned = String(platformIdOrKey || "")
    .trim()
    .replace(/^(?:VIDEO|DYNAMIC|ARTICLE|PODCAST)_/i, "")
    .toLowerCase();
  if (!cleaned) return "default";
  if (Object.prototype.hasOwnProperty.call(PLATFORM_RATE_LIMITS, cleaned)) return cleaned;
  return PLATFORM_ALIAS_MAP[cleaned] ?? cleaned;
}

export function getPlatformRateLimitPolicy(platformIdOrKey: string): PlatformRateLimitPolicy {
  const key = resolveRateLimitAccountKey(platformIdOrKey);
  return Object.prototype.hasOwnProperty.call(PLATFORM_RATE_LIMITS, key)
    ? PLATFORM_RATE_LIMITS[key]
    : DEFAULT_FALLBACK_RATE_LIMIT;
}

export function listPlatformRateLimits(): PlatformRateLimitPolicy[] {
  return Object.values(PLATFORM_RATE_LIMITS);
}
