// Clean-room Apache-2.0 Platform Settings Schema, Anti-Footgun Validator,
// Local Discovery Tools, and Evergreen 30-Day Anti-Spam Ledger for PostPilot.
// Single source of truth shared across Local Bridge, AutonomousDripScheduler, CLI, MCP, and A2A.
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createPinterestBoard,
  listPinterestBoards,
  listYouTubeAssignableCategories,
  searchThreadsLocations,
} from "../engines/official-apis.js";
import { resolvePostPilotHome } from "../engines/wechat-mp.js";
import { sanitizeWeixinChannelShortTitle } from "./adapt.js";
import { getProfile } from "./profiles.js";
import { type PlatformRateLimitPolicy, getPlatformRateLimitPolicy, resolveRateLimitAccountKey } from "./rate-limits.js";

export interface PlatformMediaRules {
  requiresMedia: boolean;
  supportsVideo: boolean;
  supportsImages: boolean;
  maxImages: number;
  acceptedImageTypes: string[];
  acceptedVideoTypes: string[];
}

export interface PlatformSettingProperty {
  type: "string" | "boolean" | "integer" | "number" | "array" | "object";
  description: string;
  enum?: readonly string[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  items?: { type: "string" | "object" };
  mediaScope?: "video_only" | "photo_only";
}

export interface PlatformDiscoveryTool {
  method: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface PlatformIntegrationSettings {
  platformKey: string;
  canonicalPlatformId: string;
  nameZh: string;
  nameEn: string;
  maxLength: number;
  titleMinLength?: number;
  titleMaxLength?: number;
  tagMax: number;
  mediaRules: PlatformMediaRules;
  rules: string[];
  settingsSchema: {
    type: "object";
    additionalProperties: false;
    properties: Record<string, PlatformSettingProperty>;
  };
  tools: PlatformDiscoveryTool[];
  rateLimit: PlatformRateLimitPolicy;
}

export interface PlatformSettingsValidationResult {
  valid: boolean;
  platformKey: string;
  settings: Record<string, unknown>;
  strippedLegacyType: boolean;
  errors: string[];
}

export interface EvergreenDispatchEntry {
  contentKey: string;
  platform: string;
  accountKey: string;
  dispatchedAt: string;
  dispatchedAtMs: number;
  jobId?: string;
  url?: string;
  title?: string;
}

export interface EvergreenCheckResult {
  eligible: boolean;
  contentKey: string;
  platform: string;
  accountKey: string;
  minCooldownDays: number;
  lastDispatchedAt: string | null;
  daysSinceLastDispatch: number | null;
  nextEligibleAt: string | null;
  reason: string;
}

interface PersistedEvergreenState {
  schema: "postpilot.evergreen-history/v1";
  updatedAt: string;
  entries: EvergreenDispatchEntry[];
}

interface PlatformCatalogEntry {
  platformKey: string;
  canonicalPlatformId: string;
  profileKey: string;
  nameZh: string;
  nameEn: string;
  defaultMaxLength: number;
  defaultTitleMin?: number;
  defaultTitleMax?: number;
  defaultTagMax: number;
  mediaRules: PlatformMediaRules;
  rules: string[];
  categories?: readonly { id: string; name: string }[];
  properties: Record<string, PlatformSettingProperty>;
  extraTools?: PlatformDiscoveryTool[];
}

const COMMON_SIGNATURE_PROP: PlatformSettingProperty = {
  type: "string",
  maxLength: 280,
  description: "Optional footer signature appended cleanly when publishing (hashtags, disclosure, or CTA).",
};

const BASE_TOOLS: PlatformDiscoveryTool[] = [
  {
    method: "getRateLimits",
    description: "Inspect per-account 24h anti-shadowban daily cap, hourly pacing, and native schedule slot limit.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    method: "getNextFreeSlot",
    description: "Compute the next conflict-free scheduling slot obeying platform lead-time and daily caps.",
    inputSchema: {
      type: "object",
      properties: {
        accountId: { type: "string" },
        intervalMinutes: { type: "integer", minimum: 1, default: 60 },
      },
    },
  },
  {
    method: "getCategories",
    description: "List built-in categories/partitions supported by this platform.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    method: "checkEvergreen",
    description: "Check whether a contentKey is outside the 30-day evergreen anti-spam cooldown on this channel.",
    inputSchema: {
      type: "object",
      properties: {
        contentKey: { type: "string" },
        minCooldownDays: { type: "integer", minimum: 1, default: 30 },
      },
      required: ["contentKey"],
    },
  },
];

const DEFAULT_IMG_TYPES = ["image/png", "image/jpeg", "image/webp"];
const DEFAULT_VID_TYPES = ["video/mp4", "video/quicktime"];

const PLATFORM_CATALOG: Record<string, PlatformCatalogEntry> = {
  bilibili: {
    platformKey: "bilibili",
    canonicalPlatformId: "VIDEO_BILIBILI",
    profileKey: "VIDEO_BILIBILI",
    nameZh: "哔哩哔哩",
    nameEn: "Bilibili",
    defaultMaxLength: 2000,
    defaultTitleMax: 80,
    defaultTagMax: 10,
    mediaRules: {
      requiresMedia: true,
      supportsVideo: true,
      supportsImages: true,
      maxImages: 9,
      acceptedImageTypes: DEFAULT_IMG_TYPES,
      acceptedVideoTypes: DEFAULT_VID_TYPES,
    },
    rules: [
      "Bilibili native scheduler caps active future slots at 7 per account; PostPilot auto-queues overflow into waiting_quota_window.",
      "Keep title <= 80 chars and tags <= 10; place external GitHub/product links in comments instead of description when possible.",
      "Safe daily cap: 3 videos/day per account (hard cap 5/day).",
    ],
    categories: [
      { id: "124", name: "知识 -> 社科·法律·心理" },
      { id: "207", name: "知识 -> 财经商业" },
      { id: "208", name: "知识 -> 校园学习" },
      { id: "95", name: "科技 -> 数码" },
      { id: "230", name: "科技 -> 软件应用" },
      { id: "231", name: "科技 -> 计算机技术" },
      { id: "160", name: "生活 -> 日常" },
    ],
    properties: {
      tid: { type: "integer", minimum: 1, maximum: 999, description: "Bilibili partition ID (e.g. 231 计算机技术)." },
      copyright: {
        type: "string",
        enum: ["original", "reprint"],
        default: "original",
        description: "Original work (自制) or reprint (转载).",
      },
      reprint_source: { type: "string", maxLength: 200, description: "Required source URL when copyright=reprint." },
      dynamic_text: { type: "string", maxLength: 233, description: "Optional companion dynamic feed message." },
      signature: COMMON_SIGNATURE_PROP,
    },
  },
  douyin: {
    platformKey: "douyin",
    canonicalPlatformId: "VIDEO_DOUYIN",
    profileKey: "VIDEO_DOUYIN",
    nameZh: "抖音",
    nameEn: "Douyin",
    defaultMaxLength: 1000,
    defaultTitleMax: 30,
    defaultTagMax: 5,
    mediaRules: {
      requiresMedia: true,
      supportsVideo: true,
      supportsImages: true,
      maxImages: 35,
      acceptedImageTypes: DEFAULT_IMG_TYPES,
      acceptedVideoTypes: DEFAULT_VID_TYPES,
    },
    rules: [
      "Put the core hook in the first 30 chars; limit hashtags to <= 5.",
      "Native scheduling requires >= 2h5m lead time from current time.",
      "Safe daily cap: 5 posts/day per personal account to avoid review throttling.",
    ],
    properties: {
      visibility: {
        type: "string",
        enum: ["public", "friends", "private"],
        default: "public",
        description: "Who can view the published video.",
      },
      allow_download: { type: "boolean", default: true, description: "Allow viewers to save the video." },
      declaration: {
        type: "string",
        enum: ["none", "ai_generated", "original"],
        default: "original",
        description: "Creator content declaration.",
      },
      signature: COMMON_SIGNATURE_PROP,
    },
  },
  rednote: {
    platformKey: "rednote",
    canonicalPlatformId: "VIDEO_REDNOTE",
    profileKey: "VIDEO_REDNOTE",
    nameZh: "小红书",
    nameEn: "Xiaohongshu (RedNote)",
    defaultMaxLength: 1000,
    defaultTitleMax: 20,
    defaultTagMax: 10,
    mediaRules: {
      requiresMedia: true,
      supportsVideo: true,
      supportsImages: true,
      maxImages: 18,
      acceptedImageTypes: DEFAULT_IMG_TYPES,
      acceptedVideoTypes: DEFAULT_VID_TYPES,
    },
    rules: [
      "Title must stay <= 20 chars; 3:4 vertical cover performs best in discovery feed.",
      "Avoid putting raw external URLs or WeChat IDs in body text; guide readers safely.",
      "Safe daily cap: 3 notes/day per account to protect account trust score.",
    ],
    properties: {
      visibility: {
        type: "string",
        enum: ["public", "private"],
        default: "public",
        description: "Note visibility.",
      },
      original_declaration: { type: "boolean", default: true, description: "Declare original note." },
      signature: COMMON_SIGNATURE_PROP,
    },
  },
  weixinchannel: {
    platformKey: "weixinchannel",
    canonicalPlatformId: "VIDEO_WEIXINCHANNEL",
    profileKey: "VIDEO_WEIXINCHANNEL",
    nameZh: "微信视频号",
    nameEn: "WeChat Channels",
    defaultMaxLength: 1000,
    defaultTitleMin: 6,
    defaultTitleMax: 16,
    defaultTagMax: 5,
    mediaRules: {
      requiresMedia: true,
      supportsVideo: true,
      supportsImages: true,
      maxImages: 9,
      acceptedImageTypes: DEFAULT_IMG_TYPES,
      acceptedVideoTypes: DEFAULT_VID_TYPES,
    },
    rules: [
      "CRITICAL: Short title MUST be 6-16 chars with ZERO punctuation/symbols (Chinese/English/digits/single spaces only). Use sanitizeShortTitle tool or PostPilot auto-sanitizer.",
      "Web creator session expires in ~1-3 days; batch-schedule ahead using native scheduler (>= 2h5m lead time).",
      "Safe daily cap: 5 videos/day per account.",
    ],
    properties: {
      original_type: {
        type: "string",
        enum: ["none", "life", "knowledge", "tech", "finance"],
        default: "knowledge",
        description: "WeChat Channels original declaration category.",
      },
      collection_name: { type: "string", maxLength: 40, description: "Optional playlist/collection name." },
      signature: COMMON_SIGNATURE_PROP,
    },
    extraTools: [
      {
        method: "sanitizeShortTitle",
        description: "Convert any raw title into a WeChat Channels compliant 6-16 char zero-punctuation short title.",
        inputSchema: {
          type: "object",
          properties: {
            title: { type: "string" },
            fallbackText: { type: "string" },
          },
          required: ["title"],
        },
      },
    ],
  },
  weixin: {
    platformKey: "weixin",
    canonicalPlatformId: "ARTICLE_WEIXIN",
    profileKey: "ARTICLE_WEIXIN",
    nameZh: "微信公众号",
    nameEn: "WeChat Official Account",
    defaultMaxLength: 20000,
    defaultTitleMax: 64,
    defaultTagMax: 5,
    mediaRules: {
      requiresMedia: false,
      supportsVideo: false,
      supportsImages: true,
      maxImages: 20,
      acceptedImageTypes: DEFAULT_IMG_TYPES,
      acceptedVideoTypes: [],
    },
    rules: [
      "Verified accounts with AppID/AppSecret + IP whitelist publish QR-free via Official API (draft/add + freepublish/submit).",
      "Official API draft/add does not support WeChat original-article declaration; browser draft mode declares original via operate_appmsg.",
      "Unverified personal accounts return 48001 on API publish and automatically fall back to local browser draft mode.",
      "Title <= 64 chars; cover image required for Official API draft/add.",
    ],
    properties: {
      publish_mode: {
        type: "string",
        enum: ["freepublish", "draft_only"],
        default: "freepublish",
        description: "Submit freepublish immediately or save only to Draft Box.",
      },
      author: { type: "string", maxLength: 32, description: "Article byline author name." },
      original: {
        type: "boolean",
        default: true,
        description: "Declare original article (声明原创) in WeChat MP browser draft mode.",
      },
      original_article_type: {
        type: "string",
        maxLength: 32,
        description: "Optional WeChat original article category label.",
      },
      allow_reprint: {
        type: "boolean",
        default: true,
        description: "Allow other official accounts to reprint when declaring original.",
      },
      reprint_permit_type: {
        type: "string",
        enum: ["allow_reprint", "white_list_only", "forbid_reprint"],
        default: "allow_reprint",
        description: "Reprint permission policy for declared original articles.",
      },
      allow_reprint_modify: {
        type: "boolean",
        default: false,
        description: "Allow reprint accounts to modify text.",
      },
      can_reward: {
        type: "boolean",
        default: false,
        description: "Enable reader tipping (赞赏) when original is declared.",
      },
      content_source_url: { type: "string", maxLength: 512, description: "Read-original source URL." },
      open_comment: { type: "boolean", default: true, description: "Enable reader comments when supported." },
      signature: COMMON_SIGNATURE_PROP,
    },
  },
  kuaishou: {
    platformKey: "kuaishou",
    canonicalPlatformId: "VIDEO_KUAISHOU",
    profileKey: "VIDEO_KUAISHOU",
    nameZh: "快手",
    nameEn: "Kuaishou",
    defaultMaxLength: 500,
    defaultTitleMax: 30,
    defaultTagMax: 4,
    mediaRules: {
      requiresMedia: true,
      supportsVideo: true,
      supportsImages: true,
      maxImages: 9,
      acceptedImageTypes: DEFAULT_IMG_TYPES,
      acceptedVideoTypes: DEFAULT_VID_TYPES,
    },
    rules: [
      "Keep caption concise (<= 500 chars) and <= 4 hashtags.",
      "Rolling 24h safe cap is 4 videos/day per account to avoid slider captchas.",
    ],
    properties: {
      visibility: {
        type: "string",
        enum: ["public", "friends", "private"],
        default: "public",
        description: "Video visibility.",
      },
      signature: COMMON_SIGNATURE_PROP,
    },
  },
  zhihu: {
    platformKey: "zhihu",
    canonicalPlatformId: "VIDEO_ZHIHU",
    profileKey: "VIDEO_ZHIHU",
    nameZh: "知乎",
    nameEn: "Zhihu",
    defaultMaxLength: 1000,
    defaultTitleMax: 50,
    defaultTagMax: 5,
    mediaRules: {
      requiresMedia: false,
      supportsVideo: true,
      supportsImages: true,
      maxImages: 9,
      acceptedImageTypes: DEFAULT_IMG_TYPES,
      acceptedVideoTypes: DEFAULT_VID_TYPES,
    },
    rules: [
      "Zhihu lacks a native video scheduler; PostPilot holds jobs locally and publishes live via due_time_direct at scheduledAt.",
      "Safe daily cap: 3 posts/day per account to prevent spam folding.",
    ],
    properties: {
      column_name: { type: "string", maxLength: 60, description: "Optional Zhihu column target." },
      original: { type: "boolean", default: true, description: "Declare original video/article." },
      signature: COMMON_SIGNATURE_PROP,
    },
  },
  weibo: {
    platformKey: "weibo",
    canonicalPlatformId: "VIDEO_WEIBO",
    profileKey: "VIDEO_WEIBO",
    nameZh: "微博",
    nameEn: "Weibo",
    defaultMaxLength: 2000,
    defaultTitleMax: 30,
    defaultTagMax: 5,
    mediaRules: {
      requiresMedia: false,
      supportsVideo: true,
      supportsImages: true,
      maxImages: 9,
      acceptedImageTypes: DEFAULT_IMG_TYPES,
      acceptedVideoTypes: DEFAULT_VID_TYPES,
    },
    rules: [
      "Wrap topics as #Topic# for Weibo indexing; place external URLs in firstComment for better reach.",
      "Safe daily cap: 15 posts/day per account.",
    ],
    properties: {
      visibility: {
        type: "string",
        enum: ["public", "fans", "friends", "private"],
        default: "public",
        description: "Post visibility scope.",
      },
      signature: COMMON_SIGNATURE_PROP,
    },
  },
  youtube: {
    platformKey: "youtube",
    canonicalPlatformId: "VIDEO_YOUTUBE",
    profileKey: "VIDEO_YOUTUBE",
    nameZh: "YouTube",
    nameEn: "YouTube",
    defaultMaxLength: 5000,
    defaultTitleMax: 100,
    defaultTagMax: 15,
    mediaRules: {
      requiresMedia: true,
      supportsVideo: true,
      supportsImages: false,
      maxImages: 1,
      acceptedImageTypes: DEFAULT_IMG_TYPES,
      acceptedVideoTypes: DEFAULT_VID_TYPES,
    },
    rules: [
      "Title <= 100 chars; description <= 5000 chars; 16:9 thumbnail recommended (1280x720).",
      "Supports hybrid YouTube Data API v3 (OAuth) with automatic zero-penalty fallback to local Chrome YouTube Studio on quota/403 errors.",
      "Attach firstComment / comments[] to auto-pin CTA links after publication.",
    ],
    categories: [
      { id: "28", name: "Science & Technology" },
      { id: "27", name: "Education" },
      { id: "26", name: "Howto & Style" },
      { id: "22", name: "People & Blogs" },
      { id: "24", name: "Entertainment" },
    ],
    properties: {
      title: { type: "string", maxLength: 100, description: "Video title override." },
      type: {
        type: "string",
        enum: ["public", "unlisted", "private"],
        default: "public",
        description: "YouTube privacy status (alias of privacyStatus).",
      },
      privacyStatus: {
        type: "string",
        enum: ["public", "unlisted", "private"],
        default: "public",
        description: "YouTube Data API v3 privacyStatus.",
      },
      categoryId: { type: "string", maxLength: 16, default: "28", description: "YouTube numeric category ID." },
      playlistId: { type: "string", maxLength: 120, description: "Optional playlist ID." },
      selfDeclaredMadeForKids: { type: "boolean", default: false, description: "COPPA audience flag." },
      containsSyntheticMedia: {
        type: "boolean",
        default: false,
        description: "Disclose altered or synthetic media (YouTube AI content disclosure).",
      },
      embeddable: { type: "boolean", default: true, description: "Allow embedding this video on external sites." },
      notifySubscribers: {
        type: "boolean",
        default: true,
        description: "Notify channel subscribers when the video goes live.",
      },
      tags: { type: "array", items: { type: "string" }, description: "Video SEO tags." },
      signature: COMMON_SIGNATURE_PROP,
    },
  },
  tiktok: {
    platformKey: "tiktok",
    canonicalPlatformId: "VIDEO_TIKTOK",
    profileKey: "VIDEO_TIKTOK",
    nameZh: "TikTok",
    nameEn: "TikTok",
    defaultMaxLength: 2200,
    defaultTitleMax: 90,
    defaultTagMax: 5,
    mediaRules: {
      requiresMedia: true,
      supportsVideo: true,
      supportsImages: true,
      maxImages: 35,
      acceptedImageTypes: DEFAULT_IMG_TYPES,
      acceptedVideoTypes: DEFAULT_VID_TYPES,
    },
    rules: [
      "CRITICAL ANTI-FOOTGUN: duet, stitch, and video_made_with_ai are VIDEO-ONLY; auto_add_music is PHOTO-ONLY. PostPilot rejects incompatible combinations loudly instead of silently discarding settings.",
      "Direct local video paths work natively in PostPilot (no mandatory cloud upload step).",
      "Safe daily cap: 4 videos/day per account (official API hard cap 15/24h).",
    ],
    properties: {
      privacy_level: {
        type: "string",
        enum: ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"],
        default: "PUBLIC_TO_EVERYONE",
        description: "TikTok audience visibility.",
      },
      content_posting_method: {
        type: "string",
        enum: ["DIRECT_POST", "UPLOAD"],
        default: "DIRECT_POST",
        description: "DIRECT_POST publishes directly; UPLOAD sends to Creator Inbox draft.",
      },
      comment: { type: "boolean", default: true, description: "Allow comments." },
      duet: { type: "boolean", default: true, mediaScope: "video_only", description: "Allow Duet (video posts only)." },
      stitch: {
        type: "boolean",
        default: true,
        mediaScope: "video_only",
        description: "Allow Stitch (video posts only).",
      },
      video_made_with_ai: {
        type: "boolean",
        default: false,
        mediaScope: "video_only",
        description: "AI-generated disclosure (video posts only).",
      },
      is_aigc: {
        type: "boolean",
        default: false,
        description: "TikTok Content Posting API v2 AI-generated content (AIGC) disclosure.",
      },
      photo_cover_index: {
        type: "integer",
        minimum: 0,
        maximum: 34,
        default: 0,
        mediaScope: "photo_only",
        description: "Zero-based cover slide index for TikTok Photo Mode (photo posts only).",
      },
      auto_add_music: {
        type: "boolean",
        default: false,
        mediaScope: "photo_only",
        description: "Auto add background music (photo carousel posts only).",
      },
      brand_content_toggle: { type: "boolean", default: false, description: "Paid partnership disclosure." },
      brand_organic_toggle: { type: "boolean", default: false, description: "Own brand promotion disclosure." },
      signature: COMMON_SIGNATURE_PROP,
    },
  },
  x: {
    platformKey: "x",
    canonicalPlatformId: "DYNAMIC_X",
    profileKey: "DYNAMIC_X",
    nameZh: "X",
    nameEn: "X (Twitter)",
    defaultMaxLength: 280,
    defaultTagMax: 2,
    mediaRules: {
      requiresMedia: false,
      supportsVideo: true,
      supportsImages: true,
      maxImages: 4,
      acceptedImageTypes: ["image/png", "image/jpeg", "image/gif", "image/webp"],
      acceptedVideoTypes: DEFAULT_VID_TYPES,
    },
    rules: [
      "Standard X posts max out at 280 chars (URLs count as 23 chars). Use comments[] for multi-tweet threads with optional delayMinutes.",
      "Keep external links in the first reply (comments[0] / firstComment) to avoid main-tweet reach suppression.",
      "Supports Official X API v2 for text/threads with automatic fallback to local Chrome for media-rich tweets.",
    ],
    properties: {
      who_can_reply_post: {
        type: "string",
        enum: ["everyone", "following", "mentionedUsers", "subscribers", "verified"],
        default: "everyone",
        description: "Reply restriction setting.",
      },
      reply_settings: {
        type: "string",
        enum: ["everyone", "following", "mentionedUsers", "subscribers", "verified"],
        default: "everyone",
        description: "Official X API v2 reply_settings (alias of who_can_reply_post).",
      },
      poll: {
        type: "object",
        description: "Optional X poll ({ options: string[] (2-4), durationMinutes: integer (5-10080) }).",
      },
      made_with_ai: {
        type: "boolean",
        default: false,
        description: "Disclose AI-generated content metadata on X.",
      },
      quote_tweet_id: {
        type: "string",
        maxLength: 32,
        description: "Optional tweet ID or URL to quote.",
      },
      community: { type: "string", maxLength: 120, description: "Optional X Community URL or ID." },
      signature: COMMON_SIGNATURE_PROP,
    },
  },
  linkedin: {
    platformKey: "linkedin",
    canonicalPlatformId: "DYNAMIC_LINKEDIN",
    profileKey: "DYNAMIC_LINKEDIN",
    nameZh: "LinkedIn",
    nameEn: "LinkedIn",
    defaultMaxLength: 3000,
    defaultTagMax: 5,
    mediaRules: {
      requiresMedia: false,
      supportsVideo: true,
      supportsImages: true,
      maxImages: 9,
      acceptedImageTypes: DEFAULT_IMG_TYPES,
      acceptedVideoTypes: DEFAULT_VID_TYPES,
    },
    rules: [
      "Put external links in comments[0] / firstComment instead of the main post body to preserve feed distribution.",
      "Safe daily cap: 3 posts/day per account to prevent self-cannibalization.",
      "Supports Official LinkedIn Posts API v2 with automatic local Chrome fallback.",
    ],
    properties: {
      visibility: {
        type: "string",
        enum: ["PUBLIC", "CONNECTIONS"],
        default: "PUBLIC",
        description: "LinkedIn post visibility.",
      },
      companyId: { type: "string", maxLength: 120, description: "Optional LinkedIn Organization URN or numeric ID." },
      post_as_images_carousel: {
        type: "boolean",
        default: false,
        description: "Render multi-image set as document carousel.",
      },
      carousel_name: { type: "string", maxLength: 120, description: "Optional PDF/carousel title." },
      signature: COMMON_SIGNATURE_PROP,
    },
  },
  instagram: {
    platformKey: "instagram",
    canonicalPlatformId: "DYNAMIC_INSTAGRAM",
    profileKey: "DYNAMIC_INSTAGRAM",
    nameZh: "Instagram",
    nameEn: "Instagram",
    defaultMaxLength: 2200,
    defaultTagMax: 10,
    mediaRules: {
      requiresMedia: true,
      supportsVideo: true,
      supportsImages: true,
      maxImages: 10,
      acceptedImageTypes: ["image/jpeg", "image/png"],
      acceptedVideoTypes: DEFAULT_VID_TYPES,
    },
    rules: [
      "Instagram ALWAYS requires at least 1 image or video; text-only posts are rejected.",
      "Safe daily cap: 3 posts/day per account.",
    ],
    properties: {
      post_type: {
        type: "string",
        enum: ["post", "reel", "story"],
        default: "post",
        description: "Instagram surface: feed post, reel (video only), or story.",
      },
      mediaType: {
        type: "string",
        enum: ["IMAGE", "CAROUSEL", "REELS", "STORIES"],
        default: "IMAGE",
        description: "Instagram Graph API container mediaType.",
      },
      collaborators: { type: "array", items: { type: "string" }, description: "Optional collaborator handles." },
      alt_text: { type: "string", maxLength: 1000, description: "Accessibility alt text for image/carousel items." },
      location_id: { type: "string", maxLength: 64, description: "Optional Instagram location/place ID." },
      signature: COMMON_SIGNATURE_PROP,
    },
  },
  threads: {
    platformKey: "threads",
    canonicalPlatformId: "DYNAMIC_THREADS",
    profileKey: "DYNAMIC_THREADS",
    nameZh: "Threads",
    nameEn: "Threads",
    defaultMaxLength: 500,
    defaultTagMax: 3,
    mediaRules: {
      requiresMedia: false,
      supportsVideo: true,
      supportsImages: true,
      maxImages: 10,
      acceptedImageTypes: DEFAULT_IMG_TYPES,
      acceptedVideoTypes: DEFAULT_VID_TYPES,
    },
    rules: [
      "Keep each post <= 500 chars; use comments[] to build multi-post conversational threads.",
      "Safe daily cap: 8 posts/day per account.",
    ],
    properties: {
      reply_control: {
        type: "string",
        enum: ["everyone", "accounts_you_follow", "mentioned_only", "parent_post_author_only", "followers_only"],
        default: "everyone",
        description: "Who can reply to this thread (5 official Threads modes).",
      },
      location_id: { type: "string", maxLength: 64, description: "Optional Threads location tag ID." },
      alt_text: { type: "string", maxLength: 1000, description: "Accessibility alt text for media attachment." },
      link_attachment: { type: "string", maxLength: 2048, description: "Optional URL attached as link preview card." },
      reply_to_id: { type: "string", maxLength: 64, description: "Optional Threads post ID to reply to." },
      quote_post_id: { type: "string", maxLength: 64, description: "Optional Threads post ID to quote." },
      signature: COMMON_SIGNATURE_PROP,
    },
  },
  pinterest: {
    platformKey: "pinterest",
    canonicalPlatformId: "DYNAMIC_PINTEREST",
    profileKey: "DYNAMIC_PINTEREST",
    nameZh: "Pinterest",
    nameEn: "Pinterest",
    defaultMaxLength: 500,
    defaultTitleMax: 100,
    defaultTagMax: 5,
    mediaRules: {
      requiresMedia: true,
      supportsVideo: true,
      supportsImages: true,
      maxImages: 5,
      acceptedImageTypes: DEFAULT_IMG_TYPES,
      acceptedVideoTypes: DEFAULT_VID_TYPES,
    },
    rules: [
      "Pinterest Pins require an image (2:3 vertical recommended) or <= 5m video plus a target boardId.",
      "Supports Pinterest API v5 board listing, on-the-fly board creation, and post-publish Pin editing.",
    ],
    properties: {
      boardId: { type: "string", maxLength: 120, description: "Target Pinterest Board ID." },
      link: { type: "string", maxLength: 2048, description: "Destination URL linked from the Pin." },
      altText: { type: "string", maxLength: 500, description: "Accessibility alt text for the Pin." },
      signature: COMMON_SIGNATURE_PROP,
    },
  },
  facebook: {
    platformKey: "facebook",
    canonicalPlatformId: "DYNAMIC_FACEBOOK",
    profileKey: "DYNAMIC_FACEBOOK",
    nameZh: "Facebook",
    nameEn: "Facebook",
    defaultMaxLength: 5000,
    defaultTagMax: 5,
    mediaRules: {
      requiresMedia: false,
      supportsVideo: true,
      supportsImages: true,
      maxImages: 10,
      acceptedImageTypes: DEFAULT_IMG_TYPES,
      acceptedVideoTypes: DEFAULT_VID_TYPES,
    },
    rules: [
      "Safe daily cap: 5 posts/day per page to stay clear of spam throttles.",
      "Attach firstComment for link CTAs.",
    ],
    properties: {
      page_id: { type: "string", maxLength: 120, description: "Optional Facebook Page identifier." },
      content_category: {
        type: "string",
        enum: ["feed", "photo", "video", "reel", "link"],
        default: "feed",
        description: "Facebook Page post category.",
      },
      link: { type: "string", maxLength: 2048, description: "Optional URL attached to the Facebook Page post." },
      embeddable: { type: "boolean", default: true, description: "Allow embedding Facebook Page videos." },
      signature: COMMON_SIGNATURE_PROP,
    },
  },
  reddit: {
    platformKey: "reddit",
    canonicalPlatformId: "DYNAMIC_REDDIT",
    profileKey: "DYNAMIC_REDDIT",
    nameZh: "Reddit",
    nameEn: "Reddit",
    defaultMaxLength: 10000,
    defaultTitleMax: 300,
    defaultTagMax: 1,
    mediaRules: {
      requiresMedia: false,
      supportsVideo: true,
      supportsImages: true,
      maxImages: 20,
      acceptedImageTypes: DEFAULT_IMG_TYPES,
      acceptedVideoTypes: DEFAULT_VID_TYPES,
    },
    rules: [
      "Every Reddit post targets a specific subreddit and title (<= 300 chars); check flair requirements per subreddit.",
      "Avoid blatant promotional spam; disclose open-source repo & real engineering tradeoffs honestly.",
    ],
    properties: {
      subreddit: { type: "string", maxLength: 64, description: "Target subreddit name without /r/ prefix." },
      post_type: {
        type: "string",
        enum: ["text", "link", "media"],
        default: "text",
        description: "Submission kind.",
      },
      flair_id: { type: "string", maxLength: 120, description: "Optional subreddit flair template ID." },
      flair_text: { type: "string", maxLength: 64, description: "Optional subreddit flair display text." },
      url: { type: "string", maxLength: 1024, description: "Target URL when post_type=link." },
      signature: COMMON_SIGNATURE_PROP,
    },
  },
};

export function resolvePlatformSettingsKey(platformOrId: string): string {
  const raw = String(platformOrId || "").trim();
  if (!raw) return "default";
  // Handle connected account IDs like "bilibili:profile-default:12345" or "weixin:api:wx123"
  const head = raw.includes(":") ? raw.split(":")[0] : raw;
  const resolved = resolveRateLimitAccountKey(head);
  if (Object.prototype.hasOwnProperty.call(PLATFORM_CATALOG, resolved)) {
    return resolved;
  }
  const stripped = head.replace(/^(?:VIDEO|DYNAMIC|ARTICLE|PODCAST)_/i, "").toLowerCase();
  if (stripped === "pin") return "pinterest";
  if (Object.prototype.hasOwnProperty.call(PLATFORM_CATALOG, stripped)) {
    return stripped;
  }
  return resolved;
}

export function listPlatformIntegrationSettings(): PlatformIntegrationSettings[] {
  return Object.keys(PLATFORM_CATALOG).map((key) => getPlatformIntegrationSettings(key));
}

export function getPlatformIntegrationSettings(platformOrId: string): PlatformIntegrationSettings {
  const key = resolvePlatformSettingsKey(platformOrId);
  const entry = PLATFORM_CATALOG[key];
  const rateLimit = getPlatformRateLimitPolicy(platformOrId);
  if (!entry) {
    const profile = getProfile(platformOrId);
    return {
      platformKey: key,
      canonicalPlatformId: platformOrId.includes("_") ? platformOrId.toUpperCase() : `DYNAMIC_${key.toUpperCase()}`,
      nameZh: rateLimit.nameZh,
      nameEn: rateLimit.nameEn,
      maxLength: profile?.bodyMax ?? 2000,
      ...(profile?.titleMin !== undefined ? { titleMinLength: profile.titleMin } : {}),
      ...(profile?.titleMax !== undefined ? { titleMaxLength: profile.titleMax } : {}),
      tagMax: profile?.tagMax ?? 5,
      mediaRules: {
        requiresMedia: false,
        supportsVideo: true,
        supportsImages: true,
        maxImages: profile?.imageMax ?? 9,
        acceptedImageTypes: DEFAULT_IMG_TYPES,
        acceptedVideoTypes: DEFAULT_VID_TYPES,
      },
      rules: [
        `Safe daily cap: ${rateLimit.safeDailyMax}/day, minimum ${rateLimit.minIntervalMinutes}m interval per account.`,
      ],
      settingsSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          signature: COMMON_SIGNATURE_PROP,
        },
      },
      tools: [...BASE_TOOLS],
      rateLimit,
    };
  }

  const profile = getProfile(entry.profileKey);
  return {
    platformKey: entry.platformKey,
    canonicalPlatformId: entry.canonicalPlatformId,
    nameZh: entry.nameZh,
    nameEn: entry.nameEn,
    maxLength: profile?.bodyMax ?? entry.defaultMaxLength,
    ...((profile?.titleMin ?? entry.defaultTitleMin)
      ? { titleMinLength: profile?.titleMin ?? entry.defaultTitleMin }
      : {}),
    ...((profile?.titleMax ?? entry.defaultTitleMax)
      ? { titleMaxLength: profile?.titleMax ?? entry.defaultTitleMax }
      : {}),
    tagMax: profile?.tagMax ?? entry.defaultTagMax,
    mediaRules: entry.mediaRules,
    rules: entry.rules,
    settingsSchema: {
      type: "object",
      additionalProperties: false,
      properties: entry.properties,
    },
    tools: [...BASE_TOOLS, ...(entry.extraTools ?? [])],
    rateLimit,
  };
}

export function validateAndMergePlatformSettings(
  platformOrId: string,
  existingSettings?: Record<string, unknown>,
  patchSettings?: Record<string, unknown>,
  context?: { hasVideo?: boolean; hasImages?: boolean },
): PlatformSettingsValidationResult {
  const schemaDoc = getPlatformIntegrationSettings(platformOrId);
  const props = schemaDoc.settingsSchema.properties;
  const allowedKeys = Object.keys(props);
  let strippedLegacyType = false;

  const base: Record<string, unknown> = {};
  if (existingSettings && typeof existingSettings === "object" && !Array.isArray(existingSettings)) {
    for (const [k, v] of Object.entries(existingSettings)) {
      if (k === "__type") {
        strippedLegacyType = true;
        continue;
      }
      if (v !== undefined) base[k] = v;
    }
  }

  if (patchSettings && typeof patchSettings === "object" && !Array.isArray(patchSettings)) {
    for (const [k, v] of Object.entries(patchSettings)) {
      if (k === "__type") {
        strippedLegacyType = true;
        continue;
      }
      if (v === null || v === undefined) {
        delete base[k];
      } else {
        base[k] = v;
      }
    }
  }

  const errors: string[] = [];

  for (const [key, value] of Object.entries(base)) {
    const prop = props[key];
    if (!prop) {
      errors.push(
        `Unknown setting "${key}" for platform "${schemaDoc.platformKey}". Allowed settings: ${allowedKeys.join(", ")}.`,
      );
      continue;
    }

    if (prop.type === "string") {
      if (typeof value !== "string") {
        errors.push(`Setting "${key}" must be a string.`);
        continue;
      }
      if (prop.maxLength !== undefined && value.length > prop.maxLength) {
        errors.push(`Setting "${key}" exceeds maxLength ${prop.maxLength}.`);
      }
      if (prop.enum && !prop.enum.includes(value)) {
        errors.push(`Setting "${key}" has invalid value "${value}". Allowed values: ${prop.enum.join(", ")}.`);
      }
    } else if (prop.type === "boolean") {
      if (typeof value !== "boolean") {
        errors.push(`Setting "${key}" must be a boolean.`);
      }
    } else if (prop.type === "integer" || prop.type === "number") {
      if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        (prop.type === "integer" && !Number.isInteger(value))
      ) {
        errors.push(`Setting "${key}" must be a ${prop.type}.`);
        continue;
      }
      if (prop.minimum !== undefined && value < prop.minimum) {
        errors.push(`Setting "${key}" must be >= ${prop.minimum}.`);
      }
      if (prop.maximum !== undefined && value > prop.maximum) {
        errors.push(`Setting "${key}" must be <= ${prop.maximum}.`);
      }
    } else if (prop.type === "array") {
      if (!Array.isArray(value)) {
        errors.push(`Setting "${key}" must be an array.`);
      } else if (prop.items?.type === "string" && !value.every((entry) => typeof entry === "string")) {
        errors.push(`Setting "${key}" must be an array of strings.`);
      }
    } else if (prop.type === "object") {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        errors.push(`Setting "${key}" must be an object.`);
      } else if (key === "poll") {
        const pollObj = value as Record<string, unknown>;
        const opts = pollObj.options;
        const dur = pollObj.durationMinutes;
        if (
          !Array.isArray(opts) ||
          opts.length < 2 ||
          opts.length > 4 ||
          !opts.every((o) => typeof o === "string" && o.trim().length > 0)
        ) {
          errors.push(`Setting "poll.options" must contain 2 to 4 non-empty strings.`);
        }
        if (dur !== undefined && (typeof dur !== "number" || !Number.isInteger(dur) || dur < 5 || dur > 10_080)) {
          errors.push(`Setting "poll.durationMinutes" must be an integer between 5 and 10080.`);
        }
      }
    }

    if (prop.mediaScope === "video_only" && context?.hasImages && !context?.hasVideo) {
      errors.push(
        `Setting "${key}" is video-only on ${schemaDoc.platformKey} and cannot be used with photo-only posts.`,
      );
    }
    if (prop.mediaScope === "photo_only" && context?.hasVideo) {
      errors.push(`Setting "${key}" is photo-only on ${schemaDoc.platformKey} and cannot be used with video posts.`);
    }
  }

  if (
    schemaDoc.platformKey === "instagram" &&
    (base.post_type === "reel" || base.mediaType === "REELS") &&
    context?.hasImages &&
    !context?.hasVideo
  ) {
    errors.push(`Instagram setting post_type="reel" / mediaType="REELS" requires a video asset.`);
  }
  if (
    schemaDoc.platformKey === "bilibili" &&
    base.copyright === "reprint" &&
    !String(base.reprint_source || "").trim()
  ) {
    errors.push(`Bilibili setting copyright="reprint" requires a non-empty "reprint_source" URL.`);
  }
  if (schemaDoc.platformKey === "reddit" && base.post_type === "link" && !String(base.url || "").trim()) {
    errors.push(`Reddit setting post_type="link" requires a non-empty "url".`);
  }

  return {
    valid: errors.length === 0,
    platformKey: schemaDoc.platformKey,
    settings: base,
    strippedLegacyType,
    errors,
  };
}

function evergreenFilePath(): string {
  return join(resolvePostPilotHome(), "evergreen-history.json");
}

async function loadEvergreenState(): Promise<PersistedEvergreenState> {
  try {
    const parsed = JSON.parse(await readFile(evergreenFilePath(), "utf8")) as Partial<PersistedEvergreenState>;
    if (parsed && Array.isArray(parsed.entries)) {
      return {
        schema: "postpilot.evergreen-history/v1",
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
        entries: parsed.entries.filter((e): e is EvergreenDispatchEntry =>
          Boolean(
            e &&
              typeof e.contentKey === "string" &&
              typeof e.accountKey === "string" &&
              typeof e.dispatchedAtMs === "number",
          ),
        ),
      };
    }
  } catch {
    // Fresh ledger
  }
  return {
    schema: "postpilot.evergreen-history/v1",
    updatedAt: new Date().toISOString(),
    entries: [],
  };
}

async function saveEvergreenState(state: PersistedEvergreenState): Promise<void> {
  const home = resolvePostPilotHome();
  await mkdir(home, { recursive: true, mode: 0o700 });
  const target = evergreenFilePath();
  const tmp = `${target}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  state.updatedAt = new Date().toISOString();
  await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, target);
}

export async function checkEvergreenEligibility(input: {
  contentKey: string;
  platform: string;
  minCooldownDays?: number;
  nowMs?: number;
}): Promise<EvergreenCheckResult> {
  const contentKey = String(input.contentKey || "").trim();
  const platform = String(input.platform || "").trim();
  if (!contentKey || !platform) {
    throw new Error("EVERGREEN_INVALID_INPUT: contentKey and platform are required.");
  }
  const accountKey = resolvePlatformSettingsKey(platform);
  const minCooldownDays =
    typeof input.minCooldownDays === "number" && Number.isFinite(input.minCooldownDays) && input.minCooldownDays >= 1
      ? Math.floor(input.minCooldownDays)
      : 30;
  const now = typeof input.nowMs === "number" && Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
  const state = await loadEvergreenState();

  const matches = state.entries
    .filter((entry) => entry.contentKey === contentKey && entry.accountKey === accountKey)
    .sort((a, b) => b.dispatchedAtMs - a.dispatchedAtMs);
  const latest = matches[0];
  if (!latest) {
    return {
      eligible: true,
      contentKey,
      platform,
      accountKey,
      minCooldownDays,
      lastDispatchedAt: null,
      daysSinceLastDispatch: null,
      nextEligibleAt: null,
      reason: "never_dispatched_on_channel",
    };
  }

  const cooldownMs = minCooldownDays * 24 * 60 * 60 * 1000;
  const elapsedMs = Math.max(0, now - latest.dispatchedAtMs);
  const daysSince = Math.floor((elapsedMs / (24 * 60 * 60 * 1000)) * 10) / 10;
  const eligible = elapsedMs >= cooldownMs;
  const nextEligibleMs = latest.dispatchedAtMs + cooldownMs;

  return {
    eligible,
    contentKey,
    platform,
    accountKey,
    minCooldownDays,
    lastDispatchedAt: latest.dispatchedAt,
    daysSinceLastDispatch: daysSince,
    nextEligibleAt: eligible ? null : new Date(nextEligibleMs).toISOString(),
    reason: eligible ? "cooldown_elapsed" : `cooldown_active_${minCooldownDays}d`,
  };
}

export async function recordEvergreenDispatch(input: {
  contentKey: string;
  platform: string;
  jobId?: string;
  url?: string;
  title?: string;
  nowMs?: number;
}): Promise<EvergreenDispatchEntry> {
  const contentKey = String(input.contentKey || "").trim();
  const platform = String(input.platform || "").trim();
  if (!contentKey || !platform) {
    throw new Error("EVERGREEN_INVALID_INPUT: contentKey and platform are required.");
  }
  const accountKey = resolvePlatformSettingsKey(platform);
  const now = typeof input.nowMs === "number" && Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
  const entry: EvergreenDispatchEntry = {
    contentKey,
    platform,
    accountKey,
    dispatchedAt: new Date(now).toISOString(),
    dispatchedAtMs: now,
    ...(input.jobId?.trim() ? { jobId: input.jobId.trim() } : {}),
    ...(input.url?.trim() ? { url: input.url.trim() } : {}),
    ...(input.title?.trim() ? { title: input.title.trim() } : {}),
  };
  const state = await loadEvergreenState();
  state.entries.push(entry);
  // Keep latest 5,000 ledger entries bounded cleanly on disk
  if (state.entries.length > 5000) {
    state.entries = state.entries.slice(-5000);
  }
  await saveEvergreenState(state);
  return entry;
}

export async function listEvergreenHistory(filter?: {
  platform?: string;
  contentKey?: string;
}): Promise<EvergreenDispatchEntry[]> {
  const state = await loadEvergreenState();
  const targetAccountKey = filter?.platform ? resolvePlatformSettingsKey(filter.platform) : undefined;
  const targetContentKey = filter?.contentKey?.trim() || undefined;
  return state.entries
    .filter((entry) => {
      if (targetAccountKey && entry.accountKey !== targetAccountKey) return false;
      if (targetContentKey && entry.contentKey !== targetContentKey) return false;
      return true;
    })
    .sort((a, b) => b.dispatchedAtMs - a.dispatchedAtMs);
}

export async function triggerPlatformIntegrationTool(
  platformOrId: string,
  methodName: string,
  params: Record<string, unknown> = {},
  context?: {
    findNextFreeSlot?: (
      platform: string,
      accountId?: string,
      intervalMinutes?: number,
    ) => Promise<Record<string, unknown>> | Record<string, unknown>;
  },
): Promise<Record<string, unknown>> {
  const schemaDoc = getPlatformIntegrationSettings(platformOrId);
  const method = String(methodName || "").trim();
  if (!method) {
    throw new Error("INVALID_TOOL_METHOD: methodName is required.");
  }

  switch (method) {
    case "getRateLimits":
      return {
        platformKey: schemaDoc.platformKey,
        method,
        output: schemaDoc.rateLimit,
      };
    case "getCategories":
    case "getPlaylists":
      return {
        platformKey: schemaDoc.platformKey,
        method,
        output: PLATFORM_CATALOG[schemaDoc.platformKey]?.categories ?? [],
      };
    case "sanitizeShortTitle": {
      const rawTitle = typeof params.title === "string" ? params.title : "";
      const fallbackText = typeof params.fallbackText === "string" ? params.fallbackText : "";
      if (!rawTitle.trim()) {
        throw new Error("INVALID_TOOL_PARAMS: title is required for sanitizeShortTitle.");
      }
      const sanitized = sanitizeWeixinChannelShortTitle(rawTitle, {
        enforceMinLength: true,
        fallbackText,
      });
      return {
        platformKey: schemaDoc.platformKey,
        method,
        output: { rawTitle, sanitizedTitle: sanitized, length: sanitized.length },
      };
    }
    case "getNextFreeSlot": {
      const accountId = typeof params.accountId === "string" ? params.accountId : undefined;
      const intervalMinutes = typeof params.intervalMinutes === "number" ? params.intervalMinutes : 60;
      if (context?.findNextFreeSlot) {
        const slot = await context.findNextFreeSlot(schemaDoc.canonicalPlatformId, accountId, intervalMinutes);
        return { platformKey: schemaDoc.platformKey, method, output: slot };
      }
      return {
        platformKey: schemaDoc.platformKey,
        method,
        output: {
          platform: schemaDoc.canonicalPlatformId,
          suggestedAt: new Date(Date.now() + 130 * 60_000).toISOString(),
          intervalMinutes,
        },
      };
    }
    case "checkEvergreen": {
      const contentKey = typeof params.contentKey === "string" ? params.contentKey : "";
      const minCooldownDays = typeof params.minCooldownDays === "number" ? params.minCooldownDays : 30;
      const res = await checkEvergreenEligibility({
        contentKey,
        platform: schemaDoc.canonicalPlatformId,
        minCooldownDays,
      });
      return { platformKey: schemaDoc.platformKey, method, output: res };
    }
    case "getDynamicOptions": {
      const source = typeof params.source === "string" ? params.source : "";
      const res = await getDynamicOptionValues(schemaDoc.platformKey, source, {
        query: typeof params.query === "string" ? params.query : undefined,
        regionCode: typeof params.regionCode === "string" ? params.regionCode : undefined,
        accountId: typeof params.accountId === "string" ? params.accountId : undefined,
        live: typeof params.live === "boolean" ? params.live : undefined,
      });
      return { platformKey: schemaDoc.platformKey, method, output: res };
    }
    case "createDynamicOption": {
      const source = typeof params.source === "string" ? params.source : "";
      const payload =
        params.payload && typeof params.payload === "object" && !Array.isArray(params.payload)
          ? (params.payload as Record<string, unknown>)
          : params;
      const res = await createDynamicOptionValue(schemaDoc.platformKey, source, payload, {
        accountId: typeof params.accountId === "string" ? params.accountId : undefined,
      });
      return { platformKey: schemaDoc.platformKey, method, output: res };
    }
    default: {
      const available = schemaDoc.tools.map((t) => t.method);
      throw new Error(
        `UNKNOWN_INTEGRATION_TOOL: "${method}" is not supported on ${schemaDoc.platformKey}. Available tools: ${available.join(", ")}.`,
      );
    }
  }
}

// ---------- Native CN/Douyin Topic Insertion Offset Parser ----------

export interface TopicInsertion {
  raw: string;
  title: string;
  startOffset: number;
  endOffset: number;
  length: number;
  cleanOffset: number;
}

export interface ParsedTopicInsertions {
  rawBody: string;
  cleanBody: string;
  topics: string[];
  insertions: TopicInsertion[];
}

export function parseTopicInsertionsFromBody(body: string): ParsedTopicInsertions {
  const rawBody = typeof body === "string" ? body : "";
  if (!rawBody) {
    return { rawBody: "", cleanBody: "", topics: [], insertions: [] };
  }

  // Matches #topic or #topic# when preceded by start-of-string, whitespace, or CJK/Latin punctuation (never inside URLs)
  const hashtagRe = /#([^\s#.,!?;:()[\]{}"'<>，。！？；：（）【】《》“”‘’、]{1,50})#?/gu;
  const insertions: TopicInsertion[] = [];
  const topicSet = new Set<string>();
  const topics: string[] = [];

  let cleanBody = "";
  let cursor = 0;

  for (const match of rawBody.matchAll(hashtagRe)) {
    const startOffset = match.index ?? -1;
    if (startOffset < 0) continue;
    const prevChar = startOffset > 0 ? rawBody[startOffset - 1] : "";
    if (prevChar && /[A-Za-z0-9/_=?&:-]/.test(prevChar)) {
      // Skip URL fragments like https://example.com/path#anchor or word#1
      continue;
    }
    const raw = match[0];
    const title = (match[1] || "").trim();
    if (!title) continue;
    const endOffset = startOffset + raw.length;

    cleanBody += rawBody.slice(cursor, startOffset);
    const cleanOffset = cleanBody.length;
    cursor = endOffset;

    insertions.push({
      raw,
      title,
      startOffset,
      endOffset,
      length: raw.length,
      cleanOffset,
    });
    if (!topicSet.has(title)) {
      topicSet.add(title);
      topics.push(title);
    }
  }

  cleanBody += rawBody.slice(cursor);
  return { rawBody, cleanBody, topics, insertions };
}

// ---------- Dynamic Option Sources (Bilibili tid tree, YouTube categories, Pinterest boards, Threads locations) ----------

export interface DynamicOptionSourceDescriptor {
  platformKey: string;
  source: string;
  labelZh: string;
  labelEn: string;
  field: string;
  supportsSearch: boolean;
  supportsCreate: boolean;
  requiresOfficialApi: boolean;
}

export interface DynamicOptionItem {
  value: string;
  label: string;
  parentValue?: string;
  parentLabel?: string;
  meta?: Record<string, unknown>;
}

export interface DynamicOptionValuesResult {
  ok: boolean;
  platformKey: string;
  source: string;
  live: boolean;
  options: DynamicOptionItem[];
  tree?: Array<{ value: string; label: string; children: DynamicOptionItem[] }>;
  hint?: string;
  error?: string;
}

const BILIBILI_PARTITION_TREE: Array<{
  id: string;
  name: string;
  children: Array<{ id: string; name: string }>;
}> = [
  {
    id: "36",
    name: "知识",
    children: [
      { id: "201", name: "科学科普" },
      { id: "124", name: "社科·法律·心理" },
      { id: "228", name: "人文历史" },
      { id: "207", name: "财经商业" },
      { id: "208", name: "校园学习" },
      { id: "209", name: "职业职场" },
      { id: "229", name: "设计·创意" },
      { id: "122", name: "野生技能协会" },
    ],
  },
  {
    id: "188",
    name: "科技",
    children: [
      { id: "95", name: "数码" },
      { id: "230", name: "软件应用" },
      { id: "231", name: "计算机技术" },
      { id: "232", name: "科工机械" },
      { id: "233", name: "极客DIY" },
    ],
  },
  {
    id: "160",
    name: "生活",
    children: [
      { id: "138", name: "搞笑" },
      { id: "250", name: "出行" },
      { id: "251", name: "三农" },
      { id: "239", name: "家居房产" },
      { id: "161", name: "手工" },
      { id: "162", name: "绘画" },
      { id: "21", name: "日常" },
    ],
  },
  {
    id: "211",
    name: "美食",
    children: [
      { id: "76", name: "美食制作" },
      { id: "212", name: "美食侦探" },
      { id: "213", name: "美食测评" },
      { id: "214", name: "田园美食" },
      { id: "215", name: "美食记录" },
    ],
  },
  {
    id: "4",
    name: "游戏",
    children: [
      { id: "17", name: "单机游戏" },
      { id: "171", name: "电子竞技" },
      { id: "172", name: "手机游戏" },
      { id: "65", name: "网络游戏" },
    ],
  },
  {
    id: "5",
    name: "娱乐",
    children: [
      { id: "71", name: "综艺" },
      { id: "241", name: "娱乐杂谈" },
      { id: "242", name: "粉丝创作" },
    ],
  },
  {
    id: "181",
    name: "影视",
    children: [
      { id: "182", name: "影视杂谈" },
      { id: "183", name: "影视剪辑" },
      { id: "85", name: "小剧场" },
    ],
  },
  {
    id: "3",
    name: "音乐",
    children: [
      { id: "28", name: "原创音乐" },
      { id: "31", name: "翻唱" },
      { id: "59", name: "演奏" },
      { id: "130", name: "音乐综合" },
    ],
  },
  {
    id: "223",
    name: "汽车",
    children: [
      { id: "258", name: "汽车知识科普" },
      { id: "227", name: "购车攻略" },
      { id: "247", name: "新能源车" },
    ],
  },
  {
    id: "234",
    name: "运动",
    children: [
      { id: "164", name: "健身" },
      { id: "235", name: "篮球" },
      { id: "249", name: "足球" },
    ],
  },
  {
    id: "155",
    name: "时尚",
    children: [
      { id: "157", name: "美妆护肤" },
      { id: "158", name: "穿搭" },
      { id: "159", name: "时尚潮流" },
    ],
  },
];

const DYNAMIC_OPTION_SOURCES: Record<string, DynamicOptionSourceDescriptor[]> = {
  bilibili: [
    {
      platformKey: "bilibili",
      source: "partitions",
      labelZh: "B站投稿分区",
      labelEn: "Bilibili Partitions (tid)",
      field: "tid",
      supportsSearch: true,
      supportsCreate: false,
      requiresOfficialApi: false,
    },
  ],
  youtube: [
    {
      platformKey: "youtube",
      source: "categories",
      labelZh: "YouTube 视频分类",
      labelEn: "YouTube Assignable Categories",
      field: "categoryId",
      supportsSearch: true,
      supportsCreate: false,
      requiresOfficialApi: false,
    },
  ],
  pinterest: [
    {
      platformKey: "pinterest",
      source: "boards",
      labelZh: "Pinterest 画板",
      labelEn: "Pinterest Boards",
      field: "boardId",
      supportsSearch: true,
      supportsCreate: true,
      requiresOfficialApi: true,
    },
  ],
  threads: [
    {
      platformKey: "threads",
      source: "locations",
      labelZh: "Threads 地点标签",
      labelEn: "Threads Locations",
      field: "location_id",
      supportsSearch: true,
      supportsCreate: false,
      requiresOfficialApi: true,
    },
  ],
};

export function listDynamicOptionSources(platform: string): DynamicOptionSourceDescriptor[] {
  const key = resolvePlatformSettingsKey(platform);
  return DYNAMIC_OPTION_SOURCES[key] ? [...DYNAMIC_OPTION_SOURCES[key]] : [];
}

function filterDynamicOptions(options: DynamicOptionItem[], query?: string): DynamicOptionItem[] {
  const q = (query || "").trim().toLowerCase();
  if (!q) return options;
  return options.filter(
    (item) =>
      item.label.toLowerCase().includes(q) ||
      item.value.toLowerCase().includes(q) ||
      (item.parentLabel || "").toLowerCase().includes(q),
  );
}

export async function getDynamicOptionValues(
  platform: string,
  source: string,
  opts?: {
    query?: string;
    regionCode?: string;
    accountId?: string;
    live?: boolean;
    apiBaseUrl?: string;
    tokenUrl?: string;
    fetchFn?: typeof fetch;
  },
): Promise<DynamicOptionValuesResult> {
  const platformKey = resolvePlatformSettingsKey(platform);
  const normSource = String(source || "")
    .trim()
    .toLowerCase();

  if (
    platformKey === "bilibili" &&
    (normSource === "partitions" || normSource === "tid" || normSource === "categories")
  ) {
    let rawTree = BILIBILI_PARTITION_TREE;
    let live = false;

    if (opts?.live === true) {
      const fetchFn = opts.fetchFn ?? fetch;
      const endpoint = opts.apiBaseUrl
        ? `${opts.apiBaseUrl.replace(/\/+$/, "")}/x/vupre/web/archive/pre`
        : "https://member.bilibili.com/x/vupre/web/archive/pre";
      try {
        const res = await fetchFn(endpoint, { method: "GET", signal: AbortSignal.timeout(8_000) });
        if (res.ok) {
          const data = (await res.json()) as {
            data?: {
              typelist?: Array<{
                id?: number | string;
                name?: string;
                children?: Array<{ id?: number | string; name?: string }>;
              }>;
            };
          };
          const typelist = data?.data?.typelist;
          if (Array.isArray(typelist) && typelist.length > 0) {
            const parsed = typelist
              .map((parent) => ({
                id: String(parent.id ?? ""),
                name: String(parent.name ?? ""),
                children: Array.isArray(parent.children)
                  ? parent.children
                      .map((c) => ({ id: String(c.id ?? ""), name: String(c.name ?? "") }))
                      .filter((c) => Boolean(c.id && c.name))
                  : [],
              }))
              .filter((p) => Boolean(p.id && p.name && p.children.length > 0));
            if (parsed.length > 0) {
              rawTree = parsed;
              live = true;
            }
          }
        }
      } catch {
        // Gracefully fall back to curated static Bilibili partition tree
      }
    }

    const tree = rawTree.map((parent) => ({
      value: parent.id,
      label: parent.name,
      children: parent.children.map((child) => ({
        value: child.id,
        label: `${parent.name} -> ${child.name}`,
        parentValue: parent.id,
        parentLabel: parent.name,
        meta: { tid: Number(child.id), shortName: child.name },
      })),
    }));
    const flat = filterDynamicOptions(
      tree.flatMap((group) => group.children),
      opts?.query,
    );
    return {
      ok: true,
      platformKey,
      source: "partitions",
      live,
      options: flat,
      tree,
    };
  }

  if (platformKey === "youtube" && (normSource === "categories" || normSource === "categoryid")) {
    const res = await listYouTubeAssignableCategories(opts?.regionCode ?? "US", {
      accountId: opts?.accountId,
      apiBaseUrl: opts?.apiBaseUrl,
      tokenUrl: opts?.tokenUrl,
      fetchFn: opts?.fetchFn,
    });
    const options = filterDynamicOptions(
      res.categories.map((c) => ({
        value: c.id,
        label: c.title,
        meta: { assignable: c.assignable, regionCode: res.regionCode },
      })),
      opts?.query,
    );
    return {
      ok: true,
      platformKey,
      source: "categories",
      live: res.source === "official_api",
      options,
      ...(res.error ? { hint: `Using curated fallback categories (${res.error}).` } : {}),
    };
  }

  if (platformKey === "pinterest" && (normSource === "boards" || normSource === "boardid")) {
    const res = await listPinterestBoards({
      accountId: opts?.accountId,
      apiBaseUrl: opts?.apiBaseUrl,
      tokenUrl: opts?.tokenUrl,
      fetchFn: opts?.fetchFn,
    });
    if (!res.ok) {
      return {
        ok: false,
        platformKey,
        source: "boards",
        live: false,
        options: [],
        error: res.error?.message || "Pinterest official API is not configured.",
        hint: "Configure Pinterest Official API credentials to list or create Boards.",
      };
    }
    const options = filterDynamicOptions(
      res.boards.map((b) => ({
        value: b.id,
        label: b.name,
        meta: { privacy: b.privacy, ...(b.pinCount !== undefined ? { pinCount: b.pinCount } : {}) },
      })),
      opts?.query,
    );
    return { ok: true, platformKey, source: "boards", live: true, options };
  }

  if (platformKey === "threads" && (normSource === "locations" || normSource === "location_id")) {
    const query = (opts?.query || "").trim();
    if (!query) {
      return {
        ok: true,
        platformKey,
        source: "locations",
        live: false,
        options: [],
        hint: "Provide a search query to look up Threads locations.",
      };
    }
    const res = await searchThreadsLocations(query, {
      accountId: opts?.accountId,
      apiBaseUrl: opts?.apiBaseUrl,
      tokenUrl: opts?.tokenUrl,
      fetchFn: opts?.fetchFn,
    });
    if (!res.ok) {
      return {
        ok: false,
        platformKey,
        source: "locations",
        live: false,
        options: [],
        error: res.error?.message || "Threads location search failed.",
      };
    }
    return {
      ok: true,
      platformKey,
      source: "locations",
      live: true,
      options: res.locations.map((loc) => ({
        value: loc.id,
        label: [loc.name, loc.city, loc.country].filter(Boolean).join(" · "),
        meta: { address: loc.address, city: loc.city, country: loc.country },
      })),
    };
  }

  return {
    ok: false,
    platformKey,
    source: normSource,
    live: false,
    options: [],
    error: `DYNAMIC_OPTION_SOURCE_UNSUPPORTED: "${source}" is not available on "${platformKey}".`,
  };
}

export async function createDynamicOptionValue(
  platform: string,
  source: string,
  payload: Record<string, unknown>,
  opts?: {
    accountId?: string;
    apiBaseUrl?: string;
    tokenUrl?: string;
    fetchFn?: typeof fetch;
  },
): Promise<{
  ok: boolean;
  platformKey: string;
  source: string;
  created?: DynamicOptionItem;
  error?: string;
}> {
  const platformKey = resolvePlatformSettingsKey(platform);
  const normSource = String(source || "")
    .trim()
    .toLowerCase();

  if (platformKey === "pinterest" && (normSource === "boards" || normSource === "boardid")) {
    const name = typeof payload.name === "string" ? payload.name.trim() : "";
    if (!name) {
      return {
        ok: false,
        platformKey,
        source: "boards",
        error: "INVALID_INPUT: Pinterest board name is required.",
      };
    }
    const privacyRaw = typeof payload.privacy === "string" ? payload.privacy.trim().toUpperCase() : "PUBLIC";
    const privacy: "PUBLIC" | "PROTECTED" | "SECRET" =
      privacyRaw === "SECRET" || privacyRaw === "PROTECTED" ? privacyRaw : "PUBLIC";
    const description = typeof payload.description === "string" ? payload.description.trim() : undefined;
    const res = await createPinterestBoard(name, privacy, {
      description,
      accountId: opts?.accountId,
      apiBaseUrl: opts?.apiBaseUrl,
      tokenUrl: opts?.tokenUrl,
      fetchFn: opts?.fetchFn,
    });
    if (!res.ok || !res.board) {
      return {
        ok: false,
        platformKey,
        source: "boards",
        error: res.error?.message || "Failed to create Pinterest board.",
      };
    }
    return {
      ok: true,
      platformKey,
      source: "boards",
      created: {
        value: res.board.id,
        label: res.board.name,
        meta: { privacy: res.board.privacy, ...(res.board.description ? { description: res.board.description } : {}) },
      },
    };
  }

  return {
    ok: false,
    platformKey,
    source: normSource,
    error: `DYNAMIC_OPTION_CREATE_UNSUPPORTED: creating "${source}" on "${platformKey}" is not supported.`,
  };
}
