// 平台画像唯一事实源，由扩展和 Agent 共用；未配置的限制不代表平台没有限制。

export interface PlatformProfile {
  titleMin?: number;
  titleMax?: number;
  titleNoPunctuation?: boolean;
  bodyMax?: number;
  tagMax: number;
  imageMin?: number;
  imageMax?: number;
  tdk?: boolean;
  tone: string;
  lang: "zh" | "en";
}

const zhShort = "中文社交动态，口语化，开头一句抓人";
const enPro = "English, professional yet personal, clear hook in first line";

export const PROFILES: Record<string, PlatformProfile> = {
  DYNAMIC_WEIXIN: {
    titleMax: 20,
    bodyMax: 1000,
    tagMax: 3,
    imageMax: 9,
    tone: "公众号图片消息，温和有信息量",
    lang: "zh",
  },
  MOMENT_WECOM: {
    bodyMax: 2000,
    tagMax: 3,
    imageMax: 9,
    tone: "企业微信客户朋友圈，真诚务实，直说业务痛点与实测数据，不刷屏硬广",
    lang: "zh",
  },
  DYNAMIC_WEIXINCHANNEL: {
    titleMax: 22,
    bodyMax: 1000,
    tagMax: 5,
    imageMax: 9,
    tone: "视频号图文，生活化、真诚",
    lang: "zh",
  },
  DYNAMIC_REDNOTE: {
    titleMax: 20,
    bodyMax: 1000,
    tagMax: 10,
    imageMin: 1,
    imageMax: 18,
    tone: "小红书种草笔记，emoji 分段，干货清单感",
    lang: "zh",
  },
  DYNAMIC_DOUYIN: {
    titleMax: 20,
    bodyMax: 1000,
    tagMax: 5,
    imageMin: 1,
    imageMax: 35,
    tone: "抖音图文，节奏快、情绪强",
    lang: "zh",
  },
  DYNAMIC_KUAISHOU: {
    titleMax: 20,
    bodyMax: 1000,
    tagMax: 4,
    imageMin: 1,
    imageMax: 31,
    tone: "快手图文，痛点前置，简洁真实",
    lang: "zh",
  },
  DYNAMIC_ZHIHU: { bodyMax: 2000, tagMax: 3, tone: "知乎想法，观点鲜明有论据", lang: "zh" },
  DYNAMIC_BILIBILI: { bodyMax: 2000, tagMax: 5, tone: "B 站动态，年轻、梗感", lang: "zh" },
  DYNAMIC_X: { bodyMax: 280, tagMax: 2, imageMax: 4, tone: "English tweet, punchy, one idea", lang: "en" },
  DYNAMIC_LINKEDIN: { bodyMax: 3000, tagMax: 5, imageMax: 9, tone: enPro, lang: "en" },
  ARTICLE_WEIXIN: { titleMax: 64, tagMax: 5, tdk: true, tone: "公众号长文，标题有信息增量，不标题党", lang: "zh" },
  ARTICLE_ZHIHU: { titleMax: 50, tagMax: 5, tdk: true, tone: "知乎专栏，专业可引用", lang: "zh" },
  ARTICLE_DOUYIN: { titleMax: 30, tagMax: 5, tdk: true, tone: "抖音长文，开篇给出清晰观点，分段易读", lang: "zh" },
  ARTICLE_XARTICLE: { titleMax: 100, tagMax: 3, tdk: true, tone: "English long-form, skimmable", lang: "en" },
  VIDEO_WEIXINCHANNEL: {
    titleMin: 6,
    titleMax: 16,
    titleNoPunctuation: true,
    bodyMax: 1000,
    tagMax: 5,
    tdk: true,
    tone: "视频号视频描述，真诚、引导互动；短标题6-16字且严禁任何标点或特殊符号（仅限中英文、数字与单个空格）",
    lang: "zh",
  },
  VIDEO_DOUYIN: { titleMax: 30, bodyMax: 1000, tagMax: 5, tdk: true, tone: "抖音视频文案，钩子前置", lang: "zh" },
  VIDEO_X: {
    bodyMax: 280,
    tagMax: 2,
    tdk: true,
    tone: "English X video caption, concise and conversational",
    lang: "en",
  },
  VIDEO_REDNOTE: { titleMax: 20, bodyMax: 1000, tagMax: 10, tdk: true, tone: "小红书视频笔记，干货感", lang: "zh" },
  VIDEO_BILIBILI: { titleMax: 80, bodyMax: 2000, tagMax: 10, tdk: true, tone: "B 站视频，信息密度高", lang: "zh" },
  VIDEO_KUAISHOU: {
    titleMax: 30,
    bodyMax: 500,
    tagMax: 4,
    tdk: true,
    tone: "快手视频，痛点前置，简洁直接",
    lang: "zh",
  },
  VIDEO_ZHIHU: {
    titleMax: 50,
    bodyMax: 1000,
    tagMax: 5,
    tdk: true,
    tone: "知乎视频，重第一性原理与数据论据",
    lang: "zh",
  },
  VIDEO_WEIBO: {
    titleMax: 30,
    bodyMax: 2000,
    tagMax: 5,
    tdk: true,
    tone: "微博视频，话题标签前置，互动讨论感",
    lang: "zh",
  },
  VIDEO_YOUTUBE: {
    titleMax: 100,
    bodyMax: 5000,
    tagMax: 15,
    tdk: true,
    tone: "YouTube, SEO-friendly title and description",
    lang: "en",
  },
  VIDEO_TIKTOK: { bodyMax: 2200, tagMax: 5, tdk: true, tone: "TikTok caption, hook first, casual", lang: "en" },
};

export const FALLBACK_PROFILE: PlatformProfile = { tagMax: 5, tone: zhShort, lang: "zh" };

export function getProfile(key: string): PlatformProfile | undefined {
  return Object.prototype.hasOwnProperty.call(PROFILES, key) ? PROFILES[key] : undefined;
}

export function listPlatforms(): string[] {
  return Object.keys(PROFILES);
}
