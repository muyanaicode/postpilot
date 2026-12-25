// Client-side zero-dependency platform constraint intersection, prompt decoupling,
// and click-to-jump validation issue grouping for PostPilot Workbench.

export interface PlatformLimitSpec {
  platform: string;
  labelZh: string;
  labelEn: string;
  contentType: "dynamic" | "video" | "article";
  titleMin?: number;
  titleMax?: number;
  titleNoPunctuation?: boolean;
  bodyMax?: number;
  tagMax: number;
  imageMin?: number;
  imageMax?: number;
  supportsImages: boolean;
  supportsVideo: boolean;
  videoMaxSec?: number;
  minAspectRatio?: number;
  maxAspectRatio?: number;
  recommendedAspect?: string;
}

export interface MediaLimitMeta {
  count?: number;
  isVideo?: boolean;
  aspectRatio?: number;
  durationSec?: number;
}

export interface LimitAttribution {
  platform: string;
  labelZh: string;
  labelEn: string;
  limit: number;
}

export interface PlatformIncompatibility {
  platform: string;
  labelZh: string;
  labelEn: string;
  reasonZh: string;
  reasonEn: string;
  fixHintZh: string;
  fixHintEn: string;
}

export interface EffectiveLimitsResult {
  titleMax: number | null;
  bodyMax: number | null;
  tagMax: number | null;
  imageMax: number | null;
  videoMaxSec: number | null;
  limitedBy: {
    title?: LimitAttribution;
    body?: LimitAttribution;
    tags?: LimitAttribution;
    images?: LimitAttribution;
    videoSec?: LimitAttribution;
  };
  incompatibilities: PlatformIncompatibility[];
}

export interface DecoupledPromptResult {
  visualPrompt: string;
  captionPrompt: string;
  extractedDirectives: {
    visual: string[];
    caption: string[];
  };
  hadMixedDirectives: boolean;
}

export interface PromptDecouplingWarning {
  target: "visual" | "caption";
  reasonZh: string;
  reasonEn: string;
}

export interface TargetValidationIssueInput {
  targetKey?: string;
  platform?: string;
  label?: string;
  level?: "error" | "warn";
  severity?: "error" | "warning" | "warn";
  key?: string;
  subs?: (string | number)[];
  message?: string;
  messageZh?: string;
  messageEn?: string;
  fixHint?: string;
  fixHintZh?: string;
  fixHintEn?: string;
  field?: string;
  fieldId?: string;
}

export interface ErrorSummaryItem {
  id: string;
  level: "error" | "warn";
  message: string;
  fieldId: string;
  fixHint?: string;
  key?: string;
}

export interface ErrorSummaryGroup {
  targetKey: string;
  label: string;
  errors: ErrorSummaryItem[];
  warnings: ErrorSummaryItem[];
  fieldId: string;
}

export const PLATFORM_LIMIT_MAP: Record<string, PlatformLimitSpec> = {
  // Dynamic / Image-Text channels
  DYNAMIC_WEIXIN: {
    platform: "DYNAMIC_WEIXIN",
    labelZh: "微信公众号图文",
    labelEn: "WeChat MP Post",
    contentType: "dynamic",
    titleMax: 20,
    bodyMax: 1000,
    tagMax: 3,
    imageMax: 9,
    supportsImages: true,
    supportsVideo: false,
    recommendedAspect: "3:4",
  },
  DYNAMIC_WEIXINCHANNEL: {
    platform: "DYNAMIC_WEIXINCHANNEL",
    labelZh: "视频号图文",
    labelEn: "WeChat Channels Photo",
    contentType: "dynamic",
    titleMax: 22,
    bodyMax: 1000,
    tagMax: 5,
    imageMax: 9,
    supportsImages: true,
    supportsVideo: false,
    recommendedAspect: "3:4",
  },
  DYNAMIC_REDNOTE: {
    platform: "DYNAMIC_REDNOTE",
    labelZh: "小红书图文",
    labelEn: "RedNote Post",
    contentType: "dynamic",
    titleMax: 20,
    bodyMax: 1000,
    tagMax: 10,
    imageMin: 1,
    imageMax: 18,
    supportsImages: true,
    supportsVideo: true,
    videoMaxSec: 3600,
    minAspectRatio: 0.5,
    maxAspectRatio: 2.0,
    recommendedAspect: "3:4",
  },
  DYNAMIC_DOUYIN: {
    platform: "DYNAMIC_DOUYIN",
    labelZh: "抖音图文",
    labelEn: "Douyin Photo",
    contentType: "dynamic",
    titleMax: 20,
    bodyMax: 1000,
    tagMax: 5,
    imageMin: 1,
    imageMax: 35,
    supportsImages: true,
    supportsVideo: false,
    recommendedAspect: "3:4",
  },
  DYNAMIC_KUAISHOU: {
    platform: "DYNAMIC_KUAISHOU",
    labelZh: "快手图文",
    labelEn: "Kuaishou Photo",
    contentType: "dynamic",
    titleMax: 20,
    bodyMax: 1000,
    tagMax: 4,
    imageMin: 1,
    imageMax: 31,
    supportsImages: true,
    supportsVideo: false,
    recommendedAspect: "3:4",
  },
  DYNAMIC_ZHIHU: {
    platform: "DYNAMIC_ZHIHU",
    labelZh: "知乎想法",
    labelEn: "Zhihu Pin",
    contentType: "dynamic",
    bodyMax: 2000,
    tagMax: 3,
    imageMax: 9,
    supportsImages: true,
    supportsVideo: false,
  },
  DYNAMIC_BILIBILI: {
    platform: "DYNAMIC_BILIBILI",
    labelZh: "B站动态",
    labelEn: "Bilibili Feed",
    contentType: "dynamic",
    bodyMax: 2000,
    tagMax: 5,
    imageMax: 9,
    supportsImages: true,
    supportsVideo: false,
  },
  DYNAMIC_WEIBO: {
    platform: "DYNAMIC_WEIBO",
    labelZh: "微博动态",
    labelEn: "Weibo Post",
    contentType: "dynamic",
    bodyMax: 2000,
    tagMax: 5,
    imageMax: 9,
    supportsImages: true,
    supportsVideo: true,
    videoMaxSec: 900,
  },
  DYNAMIC_X: {
    platform: "DYNAMIC_X",
    labelZh: "X 动态",
    labelEn: "X Post",
    contentType: "dynamic",
    bodyMax: 280,
    tagMax: 2,
    imageMax: 4,
    supportsImages: true,
    supportsVideo: true,
    videoMaxSec: 140,
    recommendedAspect: "16:9",
  },
  DYNAMIC_LINKEDIN: {
    platform: "DYNAMIC_LINKEDIN",
    labelZh: "LinkedIn 动态",
    labelEn: "LinkedIn Post",
    contentType: "dynamic",
    bodyMax: 3000,
    tagMax: 5,
    imageMax: 9,
    supportsImages: true,
    supportsVideo: true,
    videoMaxSec: 600,
    recommendedAspect: "1:1",
  },
  DYNAMIC_INSTAGRAM: {
    platform: "DYNAMIC_INSTAGRAM",
    labelZh: "Instagram 图文",
    labelEn: "Instagram Feed",
    contentType: "dynamic",
    bodyMax: 2200,
    tagMax: 30,
    imageMin: 1,
    imageMax: 10,
    supportsImages: true,
    supportsVideo: true,
    videoMaxSec: 900,
    minAspectRatio: 0.8,
    maxAspectRatio: 1.91,
    recommendedAspect: "4:5",
  },
  DYNAMIC_THREADS: {
    platform: "DYNAMIC_THREADS",
    labelZh: "Threads 动态",
    labelEn: "Threads Post",
    contentType: "dynamic",
    bodyMax: 500,
    tagMax: 5,
    imageMax: 10,
    supportsImages: true,
    supportsVideo: true,
    videoMaxSec: 300,
  },
  DYNAMIC_FACEBOOK: {
    platform: "DYNAMIC_FACEBOOK",
    labelZh: "Facebook 动态",
    labelEn: "Facebook Post",
    contentType: "dynamic",
    bodyMax: 5000,
    tagMax: 10,
    imageMax: 10,
    supportsImages: true,
    supportsVideo: true,
    videoMaxSec: 14400,
  },
  DYNAMIC_PINTEREST: {
    platform: "DYNAMIC_PINTEREST",
    labelZh: "Pinterest 图钉",
    labelEn: "Pinterest Pin",
    contentType: "dynamic",
    titleMax: 100,
    bodyMax: 500,
    tagMax: 5,
    imageMin: 1,
    imageMax: 1,
    supportsImages: true,
    supportsVideo: true,
    videoMaxSec: 300,
    minAspectRatio: 0.5,
    maxAspectRatio: 1.5,
    recommendedAspect: "2:3",
  },
  DYNAMIC_BLUESKY: {
    platform: "DYNAMIC_BLUESKY",
    labelZh: "Bluesky 动态",
    labelEn: "Bluesky Post",
    contentType: "dynamic",
    bodyMax: 300,
    tagMax: 5,
    imageMax: 4,
    supportsImages: true,
    supportsVideo: true,
    videoMaxSec: 60,
  },
  DYNAMIC_REDDIT: {
    platform: "DYNAMIC_REDDIT",
    labelZh: "Reddit 帖子",
    labelEn: "Reddit Post",
    contentType: "dynamic",
    titleMax: 300,
    bodyMax: 40000,
    tagMax: 3,
    imageMax: 20,
    supportsImages: true,
    supportsVideo: true,
    videoMaxSec: 900,
  },
  DYNAMIC_TOUTIAO: {
    platform: "DYNAMIC_TOUTIAO",
    labelZh: "今日头条微头条",
    labelEn: "Toutiao Feed",
    contentType: "dynamic",
    bodyMax: 2000,
    tagMax: 5,
    imageMax: 9,
    supportsImages: true,
    supportsVideo: false,
  },
  DYNAMIC_OKJIKE: {
    platform: "DYNAMIC_OKJIKE",
    labelZh: "即刻动态",
    labelEn: "Jike Post",
    contentType: "dynamic",
    bodyMax: 2000,
    tagMax: 3,
    imageMax: 9,
    supportsImages: true,
    supportsVideo: false,
  },

  // Video channels
  VIDEO_WEIXINCHANNEL: {
    platform: "VIDEO_WEIXINCHANNEL",
    labelZh: "微信视频号",
    labelEn: "WeChat Channels Video",
    contentType: "video",
    titleMin: 6,
    titleMax: 16,
    titleNoPunctuation: true,
    bodyMax: 1000,
    tagMax: 5,
    supportsImages: false,
    supportsVideo: true,
    videoMaxSec: 3600,
    recommendedAspect: "6:7",
  },
  VIDEO_DOUYIN: {
    platform: "VIDEO_DOUYIN",
    labelZh: "抖音视频",
    labelEn: "Douyin Video",
    contentType: "video",
    titleMax: 30,
    bodyMax: 1000,
    tagMax: 5,
    supportsImages: false,
    supportsVideo: true,
    videoMaxSec: 900,
    recommendedAspect: "3:4",
  },
  VIDEO_REDNOTE: {
    platform: "VIDEO_REDNOTE",
    labelZh: "小红书视频",
    labelEn: "RedNote Video",
    contentType: "video",
    titleMax: 20,
    bodyMax: 1000,
    tagMax: 10,
    supportsImages: false,
    supportsVideo: true,
    videoMaxSec: 3600,
    recommendedAspect: "3:4",
  },
  VIDEO_BILIBILI: {
    platform: "VIDEO_BILIBILI",
    labelZh: "B站视频",
    labelEn: "Bilibili Video",
    contentType: "video",
    titleMax: 80,
    bodyMax: 2000,
    tagMax: 10,
    supportsImages: false,
    supportsVideo: true,
    videoMaxSec: 36000,
    recommendedAspect: "16:9",
  },
  VIDEO_KUAISHOU: {
    platform: "VIDEO_KUAISHOU",
    labelZh: "快手视频",
    labelEn: "Kuaishou Video",
    contentType: "video",
    titleMax: 30,
    bodyMax: 500,
    tagMax: 4,
    supportsImages: false,
    supportsVideo: true,
    videoMaxSec: 900,
    recommendedAspect: "3:4",
  },
  VIDEO_ZHIHU: {
    platform: "VIDEO_ZHIHU",
    labelZh: "知乎视频",
    labelEn: "Zhihu Video",
    contentType: "video",
    titleMax: 50,
    bodyMax: 1000,
    tagMax: 5,
    supportsImages: false,
    supportsVideo: true,
    videoMaxSec: 3600,
    recommendedAspect: "16:9",
  },
  VIDEO_WEIBO: {
    platform: "VIDEO_WEIBO",
    labelZh: "微博视频",
    labelEn: "Weibo Video",
    contentType: "video",
    titleMax: 30,
    bodyMax: 2000,
    tagMax: 5,
    supportsImages: false,
    supportsVideo: true,
    videoMaxSec: 900,
    recommendedAspect: "16:9",
  },
  VIDEO_YOUTUBE: {
    platform: "VIDEO_YOUTUBE",
    labelZh: "YouTube 视频",
    labelEn: "YouTube Video",
    contentType: "video",
    titleMax: 100,
    bodyMax: 5000,
    tagMax: 15,
    supportsImages: false,
    supportsVideo: true,
    videoMaxSec: 43200,
    recommendedAspect: "16:9",
  },
  VIDEO_TIKTOK: {
    platform: "VIDEO_TIKTOK",
    labelZh: "TikTok 视频",
    labelEn: "TikTok Video",
    contentType: "video",
    bodyMax: 2200,
    tagMax: 5,
    imageMax: 35,
    supportsImages: true,
    supportsVideo: true,
    videoMaxSec: 600,
    recommendedAspect: "9:16",
  },
  VIDEO_X: {
    platform: "VIDEO_X",
    labelZh: "X 视频",
    labelEn: "X Video",
    contentType: "video",
    bodyMax: 280,
    tagMax: 2,
    supportsImages: false,
    supportsVideo: true,
    videoMaxSec: 140,
    recommendedAspect: "16:9",
  },
  VIDEO_BAIJIAHAO: {
    platform: "VIDEO_BAIJIAHAO",
    labelZh: "百家号视频",
    labelEn: "Baijiahao Video",
    contentType: "video",
    titleMax: 40,
    bodyMax: 1000,
    tagMax: 5,
    supportsImages: false,
    supportsVideo: true,
    videoMaxSec: 3600,
    recommendedAspect: "16:9",
  },
  VIDEO_TOUTIAOHAO: {
    platform: "VIDEO_TOUTIAOHAO",
    labelZh: "头条号视频",
    labelEn: "Toutiao Video",
    contentType: "video",
    titleMax: 30,
    bodyMax: 1000,
    tagMax: 5,
    supportsImages: false,
    supportsVideo: true,
    videoMaxSec: 3600,
    recommendedAspect: "16:9",
  },

  // Article channels
  ARTICLE_WEIXIN: {
    platform: "ARTICLE_WEIXIN",
    labelZh: "微信公众号文章",
    labelEn: "WeChat MP Article",
    contentType: "article",
    titleMax: 64,
    bodyMax: 20000,
    tagMax: 5,
    imageMax: 20,
    supportsImages: true,
    supportsVideo: false,
    recommendedAspect: "16:9",
  },
  ARTICLE_ZHIHU: {
    platform: "ARTICLE_ZHIHU",
    labelZh: "知乎专栏",
    labelEn: "Zhihu Article",
    contentType: "article",
    titleMax: 50,
    bodyMax: 50000,
    tagMax: 5,
    imageMax: 50,
    supportsImages: true,
    supportsVideo: false,
  },
  ARTICLE_DOUYIN: {
    platform: "ARTICLE_DOUYIN",
    labelZh: "抖音长文",
    labelEn: "Douyin Article",
    contentType: "article",
    titleMax: 30,
    bodyMax: 20000,
    tagMax: 5,
    imageMax: 20,
    supportsImages: true,
    supportsVideo: false,
  },
  ARTICLE_XARTICLE: {
    platform: "ARTICLE_XARTICLE",
    labelZh: "X 长文",
    labelEn: "X Article",
    contentType: "article",
    titleMax: 100,
    bodyMax: 25000,
    tagMax: 3,
    imageMax: 20,
    supportsImages: true,
    supportsVideo: false,
  },
  ARTICLE_BAIJIAHAO: {
    platform: "ARTICLE_BAIJIAHAO",
    labelZh: "百家号文章",
    labelEn: "Baijiahao Article",
    contentType: "article",
    titleMax: 40,
    bodyMax: 20000,
    tagMax: 5,
    imageMax: 20,
    supportsImages: true,
    supportsVideo: false,
  },
  ARTICLE_TOUTIAO: {
    platform: "ARTICLE_TOUTIAO",
    labelZh: "今日头条文章",
    labelEn: "Toutiao Article",
    contentType: "article",
    titleMax: 30,
    bodyMax: 20000,
    tagMax: 5,
    imageMax: 20,
    supportsImages: true,
    supportsVideo: false,
  },
  ARTICLE_CSDN: {
    platform: "ARTICLE_CSDN",
    labelZh: "CSDN 博客",
    labelEn: "CSDN Article",
    contentType: "article",
    titleMax: 100,
    bodyMax: 50000,
    tagMax: 7,
    imageMax: 30,
    supportsImages: true,
    supportsVideo: false,
  },
  ARTICLE_JUEJIN: {
    platform: "ARTICLE_JUEJIN",
    labelZh: "掘金文章",
    labelEn: "Juejin Article",
    contentType: "article",
    titleMax: 80,
    bodyMax: 50000,
    tagMax: 5,
    imageMax: 30,
    supportsImages: true,
    supportsVideo: false,
  },
  ARTICLE_MEDIUM: {
    platform: "ARTICLE_MEDIUM",
    labelZh: "Medium 文章",
    labelEn: "Medium Story",
    contentType: "article",
    titleMax: 100,
    bodyMax: 50000,
    tagMax: 5,
    imageMax: 30,
    supportsImages: true,
    supportsVideo: false,
  },
  ARTICLE_SUBSTACK: {
    platform: "ARTICLE_SUBSTACK",
    labelZh: "Substack 文章",
    labelEn: "Substack Post",
    contentType: "article",
    titleMax: 120,
    bodyMax: 50000,
    tagMax: 5,
    imageMax: 30,
    supportsImages: true,
    supportsVideo: false,
  },
};

export function getPlatformLimitSpec(platform: string): PlatformLimitSpec | undefined {
  return Object.prototype.hasOwnProperty.call(PLATFORM_LIMIT_MAP, platform) ? PLATFORM_LIMIT_MAP[platform] : undefined;
}

export function getPlatformDisplayLabel(platform: string, isEn = false): string {
  const spec = getPlatformLimitSpec(platform);
  if (spec) return isEn ? spec.labelEn : spec.labelZh;
  const cleaned = platform.replace(/^(DYNAMIC|VIDEO|ARTICLE|PODCAST)_/, "");
  if (!cleaned) return isEn ? "Channel" : "发布渠道";
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1).toLowerCase();
}

function formatDurationLabel(seconds: number, isEn: boolean): string {
  if (seconds >= 3600) {
    const hrs = (seconds / 3600).toFixed(seconds % 3600 === 0 ? 0 : 1);
    return isEn ? `${hrs}h` : `${hrs} 小时`;
  }
  if (seconds >= 60) {
    const mins = Math.floor(seconds / 60);
    const rem = Math.round(seconds % 60);
    if (rem === 0) return isEn ? `${mins}m` : `${mins} 分钟`;
    return isEn ? `${mins}m ${rem}s` : `${mins} 分 ${rem} 秒`;
  }
  return isEn ? `${Math.round(seconds)}s` : `${Math.round(seconds)} 秒`;
}

/**
 * Compute the strictest shared constraints across all selected platforms,
 * identify which platform enforces each tightest bound, and list actionable incompatibilities.
 */
export function calcEffectiveLimitsDetailed(
  selectedPlatforms: string[],
  mediaMeta?: MediaLimitMeta,
): EffectiveLimitsResult {
  let titleMax: number | null = null;
  let bodyMax: number | null = null;
  let tagMax: number | null = null;
  let imageMax: number | null = null;
  let videoMaxSec: number | null = null;
  const limitedBy: EffectiveLimitsResult["limitedBy"] = {};
  const incompatibilities: PlatformIncompatibility[] = [];

  const seen = new Set<string>();

  for (const platform of selectedPlatforms) {
    if (!platform || seen.has(platform)) continue;
    seen.add(platform);
    const spec = getPlatformLimitSpec(platform);
    if (!spec) continue;

    if (spec.titleMax !== undefined && (titleMax === null || spec.titleMax < titleMax)) {
      titleMax = spec.titleMax;
      limitedBy.title = { platform, labelZh: spec.labelZh, labelEn: spec.labelEn, limit: spec.titleMax };
    }
    if (spec.bodyMax !== undefined && (bodyMax === null || spec.bodyMax < bodyMax)) {
      bodyMax = spec.bodyMax;
      limitedBy.body = { platform, labelZh: spec.labelZh, labelEn: spec.labelEn, limit: spec.bodyMax };
    }
    if (tagMax === null || spec.tagMax < tagMax) {
      tagMax = spec.tagMax;
      limitedBy.tags = { platform, labelZh: spec.labelZh, labelEn: spec.labelEn, limit: spec.tagMax };
    }
    if (spec.imageMax !== undefined && (imageMax === null || spec.imageMax < imageMax)) {
      imageMax = spec.imageMax;
      limitedBy.images = { platform, labelZh: spec.labelZh, labelEn: spec.labelEn, limit: spec.imageMax };
    }
    if (spec.videoMaxSec !== undefined && (videoMaxSec === null || spec.videoMaxSec < videoMaxSec)) {
      videoMaxSec = spec.videoMaxSec;
      limitedBy.videoSec = { platform, labelZh: spec.labelZh, labelEn: spec.labelEn, limit: spec.videoMaxSec };
    }

    if (!mediaMeta) continue;

    const isVideo = Boolean(mediaMeta.isVideo);
    const count = mediaMeta.count;
    const durationSec = mediaMeta.durationSec;
    const aspectRatio = mediaMeta.aspectRatio;

    if (isVideo && !spec.supportsVideo) {
      incompatibilities.push({
        platform,
        labelZh: spec.labelZh,
        labelEn: spec.labelEn,
        reasonZh: "该渠道当前不支持直接发视频",
        reasonEn: "This channel does not accept video uploads directly",
        fixHintZh: "取消勾选此渠道，或切换为图文内容后再发布",
        fixHintEn: "Uncheck this channel or switch to images/text",
      });
      continue;
    }

    if (!isVideo && spec.contentType === "video" && !spec.supportsImages) {
      incompatibilities.push({
        platform,
        labelZh: spec.labelZh,
        labelEn: spec.labelEn,
        reasonZh: "该渠道需要上传视频文件",
        reasonEn: "This channel requires a video file",
        fixHintZh: "先添加一个视频文件，或取消勾选该视频渠道",
        fixHintEn: "Attach a video file or uncheck this video channel",
      });
      continue;
    }

    if (!isVideo && count !== undefined) {
      if (spec.imageMin !== undefined && count < spec.imageMin) {
        incompatibilities.push({
          platform,
          labelZh: spec.labelZh,
          labelEn: spec.labelEn,
          reasonZh: `至少需要 ${spec.imageMin} 张图片（当前 ${count} 张）`,
          reasonEn: `Requires at least ${spec.imageMin} image(s) (currently ${count})`,
          fixHintZh: `再补充 ${spec.imageMin - count} 张图片，或取消勾选该渠道`,
          fixHintEn: `Add ${spec.imageMin - count} more image(s) or uncheck this channel`,
        });
      } else if (spec.imageMax !== undefined && count > spec.imageMax) {
        incompatibilities.push({
          platform,
          labelZh: spec.labelZh,
          labelEn: spec.labelEn,
          reasonZh: `最多支持 ${spec.imageMax} 张图片（当前 ${count} 张）`,
          reasonEn: `Allows up to ${spec.imageMax} image(s) (currently ${count})`,
          fixHintZh: `精简至 ${spec.imageMax} 张以内，或在该渠道单独删减图片`,
          fixHintEn: `Reduce to ${spec.imageMax} image(s) or adjust for this channel`,
        });
      }
    }

    if (isVideo && durationSec !== undefined && spec.videoMaxSec !== undefined && durationSec > spec.videoMaxSec) {
      incompatibilities.push({
        platform,
        labelZh: spec.labelZh,
        labelEn: spec.labelEn,
        reasonZh: `视频时长超过上限 ${formatDurationLabel(spec.videoMaxSec, false)}（当前 ${formatDurationLabel(durationSec, false)}）`,
        reasonEn: `Video exceeds ${formatDurationLabel(spec.videoMaxSec, true)} limit (currently ${formatDurationLabel(durationSec, true)})`,
        fixHintZh: `裁剪至 ${formatDurationLabel(spec.videoMaxSec, false)}以内，或取消勾选该渠道`,
        fixHintEn: `Trim under ${formatDurationLabel(spec.videoMaxSec, true)} or uncheck this channel`,
      });
    }

    if (
      aspectRatio !== undefined &&
      aspectRatio > 0 &&
      ((spec.minAspectRatio !== undefined && aspectRatio < spec.minAspectRatio) ||
        (spec.maxAspectRatio !== undefined && aspectRatio > spec.maxAspectRatio))
    ) {
      const rec = spec.recommendedAspect ?? "4:5";
      incompatibilities.push({
        platform,
        labelZh: spec.labelZh,
        labelEn: spec.labelEn,
        reasonZh: `画面比例不在平台支持范围内（建议 ${rec}）`,
        reasonEn: `Media aspect ratio is outside supported bounds (recommended ${rec})`,
        fixHintZh: `使用封面裁剪器调整为 ${rec} 比例后再发布`,
        fixHintEn: `Crop media to ${rec} ratio before publishing`,
      });
    }
  }

  return {
    titleMax,
    bodyMax,
    tagMax,
    imageMax,
    videoMaxSec,
    limitedBy,
    incompatibilities,
  };
}

const VISUAL_HEADER_RE = /^(?:\[?(?:封面|配图|画面|视觉|生图|图片提示词?|visual|cover|image|art)\]?\s*[:：]\s*)/i;
const CAPTION_HEADER_RE = /^(?:\[?(?:文案|正文|标题|配文|口播|caption|copy|text|post)\]?\s*[:：]\s*)/i;

const VISUAL_DIRECTIVE_RE =
  /(?:\b(?:16:9|9:16|3:4|4:3|1:1|4:5|2:3|2k|4k|uhd|hdr|bokeh|cinematic|photorealistic|minimalist|watercolor|cyberpunk|studio lighting|soft light|close-up|wide shot|depth of field|flat lay|isometric|3d render|no text|no watermark|negative prompt|aspect ratio|color palette)\b|不要文字|无文字|无水印|不要水印|封面图|画面|构图|光影|景深|特写|广角|插画风|电影感|写实风|极简风|配色|横版|竖版|高清|分辨率)/i;

const CAPTION_DIRECTIVE_RE =
  /(?:\b(?:hashtag|hashtags|cta|call to action|hook|thread|caption|tone|audience|emoji|emojis|first comment|seo|keywords?|bullet points?|within \d+ (?:chars?|characters?|words?))\b|\d+\s*(?:字以内|字左右|个字|个标签)|标签|话题|口吻|语气|痛点|钩子|引导评论|引导关注|评论区|首评|互动|干货清单|分段|标题党|口语化|专业风格)/i;

/**
 * Split a mixed user prompt into clean decoupled visual (cover/image) and caption (copywriting)
 * prompts so visual negative rules never leak into post text and character limits never pollute image prompts.
 */
export function splitVisualAndCaptionPrompts(rawPrompt: string): DecoupledPromptResult {
  const trimmed = rawPrompt.trim();
  if (!trimmed) {
    return {
      visualPrompt: "",
      captionPrompt: "",
      extractedDirectives: { visual: [], caption: [] },
      hadMixedDirectives: false,
    };
  }

  const rawSegments = trimmed
    .split(/[\n\r]+|(?<=[。！？!?;；])\s*/)
    .map((segment) => segment.trim())
    .filter(Boolean);

  const visualOnly: string[] = [];
  const captionOnly: string[] = [];
  const sharedTopic: string[] = [];

  for (const segment of rawSegments) {
    if (VISUAL_HEADER_RE.test(segment)) {
      const cleaned = segment.replace(VISUAL_HEADER_RE, "").trim();
      if (cleaned) visualOnly.push(cleaned);
      continue;
    }
    if (CAPTION_HEADER_RE.test(segment)) {
      const cleaned = segment.replace(CAPTION_HEADER_RE, "").trim();
      if (cleaned) captionOnly.push(cleaned);
      continue;
    }

    const subClauses = segment
      .split(/[，,、；;]/)
      .map((part) => part.trim())
      .filter(Boolean);

    if (subClauses.length > 1) {
      const segVisual: string[] = [];
      const segCaption: string[] = [];
      const segNeutral: string[] = [];
      for (const clause of subClauses) {
        const isVis = VISUAL_DIRECTIVE_RE.test(clause);
        const isCap = CAPTION_DIRECTIVE_RE.test(clause);
        if (isVis && !isCap) {
          segVisual.push(clause);
        } else if (isCap && !isVis) {
          segCaption.push(clause);
        } else {
          segNeutral.push(clause);
        }
      }
      if (segVisual.length > 0) visualOnly.push(...segVisual);
      if (segCaption.length > 0) captionOnly.push(...segCaption);
      if (segNeutral.length > 0) sharedTopic.push(segNeutral.join(", "));
      continue;
    }

    const isVis = VISUAL_DIRECTIVE_RE.test(segment);
    const isCap = CAPTION_DIRECTIVE_RE.test(segment);
    if (isVis && !isCap) {
      visualOnly.push(segment);
    } else if (isCap && !isVis) {
      captionOnly.push(segment);
    } else {
      sharedTopic.push(segment);
    }
  }

  const dedupe = (items: string[]) => [...new Set(items.map((item) => item.trim()).filter(Boolean))];
  const visualDirectives = dedupe(visualOnly);
  const captionDirectives = dedupe(captionOnly);
  const topicLines = dedupe(sharedTopic);

  const visualPrompt = dedupe([...topicLines, ...visualDirectives]).join(" · ");
  const captionPrompt = dedupe([...topicLines, ...captionDirectives]).join("\n");

  return {
    visualPrompt: visualPrompt || trimmed,
    captionPrompt: captionPrompt || trimmed,
    extractedDirectives: {
      visual: visualDirectives,
      caption: captionDirectives,
    },
    hadMixedDirectives: visualDirectives.length > 0 && captionDirectives.length > 0,
  };
}

export function validateDecoupledPrompts(visualPrompt: string, captionPrompt: string): PromptDecouplingWarning[] {
  const warnings: PromptDecouplingWarning[] = [];
  if (visualPrompt.trim() && CAPTION_DIRECTIVE_RE.test(visualPrompt)) {
    warnings.push({
      target: "visual",
      reasonZh: "封面提示词中包含字数或文案互动指令，建议移至文案指令区",
      reasonEn: "Cover prompt contains copy/character-limit rules; move them to caption instructions",
    });
  }
  if (
    captionPrompt.trim() &&
    /\b(?:negative prompt|no watermark|bokeh|4k|uhd)\b|无水印|不要水印|景深/i.test(captionPrompt)
  ) {
    warnings.push({
      target: "caption",
      reasonZh: "文案指令中包含画面摄影或负向提示词，建议移至封面提示词区",
      reasonEn: "Caption prompt contains visual/camera negative directives; move them to cover prompt",
    });
  }
  return warnings;
}

export function inferFieldIdForIssue(keyOrField?: string): string {
  const value = (keyOrField ?? "").toLowerCase();
  if (!value) return "pp-field-content";
  if (value.includes("title") || value === "shorttitle") return "pp-field-title";
  if (value.includes("tag") || value.includes("hashtag")) return "pp-field-tags";
  if (
    value.includes("image") ||
    value.includes("media") ||
    value.includes("video") ||
    value.includes("cover") ||
    value.includes("aspect") ||
    value.includes("duration")
  ) {
    return "pp-field-media";
  }
  if (value.includes("firstcomment") || value.includes("first_comment") || value.includes("comment")) {
    return "pp-field-first-comment";
  }
  if (value.includes("schedule") || value.includes("time")) return "pp-field-schedule";
  return "pp-field-content";
}

function defaultIssueMessage(issue: TargetValidationIssueInput, isEn: boolean): string {
  if (isEn && issue.messageEn) return issue.messageEn;
  if (!isEn && issue.messageZh) return issue.messageZh;
  if (issue.message) return issue.message;

  const subs = issue.subs ?? [];
  switch (issue.key) {
    case "ppLintTitle":
      return isEn
        ? `Title length (${subs[0] ?? "?"}) exceeds max (${subs[1] ?? "?"})`
        : `标题字数（${subs[0] ?? "?"}）超过上限（${subs[1] ?? "?"} 字）`;
    case "ppLintTitleMin":
      return isEn
        ? `Title length (${subs[0] ?? "?"}) is shorter than minimum (${subs[1] ?? "?"})`
        : `标题字数（${subs[0] ?? "?"}）少于最低要求（${subs[1] ?? "?"} 字）`;
    case "ppLintTitleNoPunct":
      return isEn
        ? "Short title cannot include punctuation or special symbols"
        : "短标题不能包含标点或特殊符号，仅支持中英文、数字与空格";
    case "ppLintBody":
      return isEn
        ? `Body length (${subs[0] ?? "?"}) exceeds max (${subs[1] ?? "?"})`
        : `正文字数（${subs[0] ?? "?"}）超过上限（${subs[1] ?? "?"} 字）`;
    case "ppLintTags":
      return isEn
        ? `Too many tags (${subs[0] ?? "?"} / ${subs[1] ?? "?"})`
        : `话题标签过多（${subs[0] ?? "?"} / 最多 ${subs[1] ?? "?"} 个）`;
    case "ppLintImagesMin":
      return isEn
        ? `Needs at least ${subs[1] ?? 1} image(s) (currently ${subs[0] ?? 0})`
        : `至少需要 ${subs[1] ?? 1} 张图片（当前 ${subs[0] ?? 0} 张）`;
    case "ppLintImages":
      return isEn
        ? `Too many images (${subs[0] ?? "?"} / ${subs[1] ?? "?"})`
        : `图片数量超过上限（${subs[0] ?? "?"} / 最多 ${subs[1] ?? "?"} 张）`;
    case "ppLintEmpty":
      return isEn ? "Add a title, body text, or media before publishing" : "请先填写标题、正文或添加素材";
    case "wsUnsupportedMediaType":
      return isEn ? "Selected media type is not supported by this channel" : "当前素材类型与该渠道不兼容";
    case "ppLintLink":
      return isEn
        ? "External URLs in body may reduce reach; consider moving them to first comment"
        : "正文包含外部链接可能影响推荐，建议移至首评引流";
    case "ppLintRisky":
      return isEn ? `Sensitive wording detected: ${subs[0] ?? ""}` : `正文包含敏感或易限流词：${subs[0] ?? ""}`;
    default:
      return issue.key ?? (isEn ? "Needs attention before publishing" : "发布前需检查此项");
  }
}

/**
 * Group heterogeneous platform/draft validation issues by target key into click-to-jump summary groups.
 */
export function groupValidationIssuesByTarget(
  issues: TargetValidationIssueInput[],
  opts?: {
    isEn?: boolean;
    resolveLabel?: (targetKey: string) => string;
    resolveMessage?: (issue: TargetValidationIssueInput) => string;
  },
): ErrorSummaryGroup[] {
  const isEn = Boolean(opts?.isEn);
  const map = new Map<string, ErrorSummaryGroup>();

  issues.forEach((issue, index) => {
    const targetKey = issue.targetKey || issue.platform || "master";
    const label =
      issue.label ||
      opts?.resolveLabel?.(targetKey) ||
      (targetKey === "master" ? (isEn ? "Main Draft" : "母稿内容") : getPlatformDisplayLabel(targetKey, isEn));

    const level: "error" | "warn" = issue.level === "error" || issue.severity === "error" ? "error" : "warn";
    const fieldId = issue.fieldId || inferFieldIdForIssue(issue.field || issue.key);
    const message = opts?.resolveMessage?.(issue) ?? defaultIssueMessage(issue, isEn);
    const fixHint = isEn ? (issue.fixHintEn ?? issue.fixHint) : (issue.fixHintZh ?? issue.fixHint);

    let group = map.get(targetKey);
    if (!group) {
      group = {
        targetKey,
        label,
        errors: [],
        warnings: [],
        fieldId,
      };
      map.set(targetKey, group);
    }

    const item: ErrorSummaryItem = {
      id: `${targetKey}:${issue.key || fieldId}:${index}`,
      level,
      message,
      fieldId,
      fixHint,
      key: issue.key,
    };

    if (level === "error") {
      if (group.errors.length === 0) group.fieldId = fieldId;
      group.errors.push(item);
    } else {
      group.warnings.push(item);
    }
  });

  return [...map.values()]
    .filter((group) => group.errors.length > 0 || group.warnings.length > 0)
    .sort((a, b) => {
      if (a.errors.length !== b.errors.length) return b.errors.length - a.errors.length;
      return b.warnings.length - a.warnings.length;
    });
}
