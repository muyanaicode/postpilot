// AI Content Repurposing, Strict Multi-Platform Limits, Decoupled Visual/Caption Prompts,
// Exact 16px-Aligned Cover Solver, Redacted BYOK LLM Config, and Safe SRT Subtitle Generator.
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdir, readFile, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { type Issue, type Master, type Variant, lint, ruleAdapt, sanitizeWeixinChannelShortTitle } from "./adapt.js";
import { buildVoiceSystemAddendum, resolveVoiceContext } from "./brand-voice.js";
import { SYSTEM_PROMPT, callLLM } from "./llm.js";
import { type MediaKind, PLATFORM_VIDEO_MAX_DURATION_SEC, preflightMediaFile } from "./media-preflight.js";
import { getPlatformIntegrationSettings, resolvePlatformSettingsKey } from "./platform-settings.js";
import { FALLBACK_PROFILE, type PlatformProfile, getProfile } from "./profiles.js";

const execFileAsync = promisify(execFile);

export interface MediaConstraintMeta {
  count?: number;
  isVideo?: boolean;
  aspectRatio?: number;
  durationSec?: number;
}

export interface PlatformIncompatibility {
  platform: string;
  platformKey: string;
  code:
    | "missing_required_media"
    | "video_not_supported"
    | "images_not_supported"
    | "image_count_exceeded"
    | "image_count_below_min"
    | "video_duration_exceeded"
    | "aspect_ratio_out_of_range";
  reasonZh: string;
  reasonEn: string;
  fixHintZh: string;
  fixHintEn: string;
}

export interface PerPlatformEffectiveLimit {
  platform: string;
  platformKey: string;
  nameZh: string;
  nameEn: string;
  titleMin: number | null;
  titleMax: number | null;
  bodyMax: number | null;
  tagMax: number;
  imageMin: number | null;
  imageMax: number | null;
  videoMaxSec: number | null;
  requiresMedia: boolean;
  supportsVideo: boolean;
  supportsImages: boolean;
  titleNoPunctuation: boolean;
  lang: "zh" | "en";
}

export interface EffectiveLimitsDetailed {
  platforms: string[];
  titleMin: number | null;
  titleMax: number | null;
  bodyMax: number | null;
  tagMax: number | null;
  imageMax: number | null;
  videoMaxSec: number | null;
  limitedBy: {
    title?: string;
    body?: string;
    tags?: string;
    images?: string;
    videoDuration?: string;
  };
  incompatibilities: PlatformIncompatibility[];
  compatiblePlatforms: string[];
  perPlatform: Record<string, PerPlatformEffectiveLimit>;
}

export interface DecoupledPromptIssue {
  side: "visual" | "caption";
  leak: string;
  messageZh: string;
  messageEn: string;
}

export interface DecoupledPromptValidation {
  valid: boolean;
  visualLeaksInCaption: string[];
  captionLeaksInVisual: string[];
  issues: DecoupledPromptIssue[];
}

export interface SplitPromptResult {
  visualPrompt: string;
  negativePrompt: string;
  captionPrompt: string;
  extractedVisualCues: string[];
  extractedCaptionCues: string[];
  validation: DecoupledPromptValidation;
}

export type CoverResolutionTier = "1K" | "2K" | "4K";

export interface CoverDimensionSolution {
  width: number;
  height: number;
  aspectRatio: string;
  reducedWidth: number;
  reducedHeight: number;
  tier: CoverResolutionTier;
  exactRatio: boolean;
  pixelCount: number;
}

export interface LlmRuntimeConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  source: "env" | "file" | "mixed";
  updatedAt?: string;
}

export interface LlmConfigSummary {
  configured: boolean;
  source: "env" | "file" | "mixed" | "none";
  baseUrl?: string;
  model?: string;
  hasApiKey: boolean;
  apiKeyMasked?: string;
  updatedAt?: string;
}

export type RepurposeMode = "adapt" | "repurpose" | "hooks" | "translate" | "plan_draft";

export interface RepurposeWithAIInput {
  mode: RepurposeMode;
  title?: string;
  content?: string;
  tags?: string[];
  platforms?: string[];
  kind?: "dynamic" | "article" | "video" | "podcast";
  targetLang?: "zh" | "en";
  groupId?: string;
  voicePresetId?: string;
  disableMemory?: boolean;
  rawPrompt?: string;
  coverAspectRatio?: string;
  coverTier?: CoverResolutionTier;
  mediaMeta?: MediaConstraintMeta;
  sourceUrl?: string;
  mediaPath?: string;
  extractThumbnail?: boolean;
  thumbnailOutputPath?: string;
  hookCount?: number;
  llmConfigOverride?: { baseUrl: string; apiKey: string; model: string } | null;
}

export interface RepurposedPlatformVariant extends Variant {
  platform: string;
  platformKey: string;
  lang: "zh" | "en";
  comments?: string[];
  lintIssues: Issue[];
}

export interface DraftPlanSourceUrlMeta {
  url: string;
  hostname: string;
  pathSegments: string[];
  inferredTitle: string;
  inferredTags: string[];
}

export interface DraftPlanMediaMetadata {
  mediaPath: string;
  mediaKind: MediaKind;
  ok: boolean;
  mimeType?: string;
  sizeBytes?: number;
  width?: number;
  height?: number;
  aspectRatio?: number;
  durationSec?: number;
  probeSource?: "header" | "ffprobe";
  thumbnailPath?: string;
  thumbnailSeekSec?: number;
  thumbnailStatus?: "extracted" | "unavailable" | "skipped";
  errors?: string[];
}

export interface DraftPlanStructuredDraft {
  title: string;
  body: string;
  tags: string[];
  firstComment: string;
  visualPrompt: string;
  negativePrompt: string;
  captionPrompt: string;
}

export interface DraftPlanOutline {
  headline: string;
  angle: string;
  sections: string[];
  recommendedIntervalMinutes: number;
  suggestedCta: string;
  title: string;
  body: string;
  tags: string[];
  firstComment: string;
  compatiblePlatforms: string[];
  coverDimensions: Record<string, CoverDimensionSolution>;
  visualPrompt: string;
  captionPrompt: string;
  sourceUrlMeta?: DraftPlanSourceUrlMeta;
  mediaMetadata?: DraftPlanMediaMetadata;
  draft: DraftPlanStructuredDraft;
}

export interface RepurposeWithAIResult {
  ok: true;
  mode: RepurposeMode;
  executionMode: "ai" | "rule_fallback";
  fallbackReason?: string;
  voiceAddendum: string;
  voicePresetId?: string;
  effectiveLimits: EffectiveLimitsDetailed;
  compatiblePlatforms: string[];
  prompts: SplitPromptResult;
  coverSpec: CoverDimensionSolution;
  variants: Record<string, RepurposedPlatformVariant>;
  hooks?: string[];
  plan?: DraftPlanOutline;
  translationNote?: string;
}

export interface SrtEntry {
  index?: number;
  startSec: number;
  endSec: number;
  text: string;
}

export interface GenerateSrtOptions {
  language?: string;
  outputSrtPath?: string;
  allowedRootDir?: string;
  keepExtractedAudio?: boolean;
  llmConfigOverride?: { baseUrl: string; apiKey: string; model: string } | null;
}

export interface GenerateSrtResult {
  ok: boolean;
  reason?:
    | "invalid_path"
    | "path_outside_root"
    | "file_not_found"
    | "unsupported_media"
    | "file_too_large"
    | "ffmpeg_unavailable"
    | "audio_extract_failed"
    | "llm_not_configured"
    | "audio_payload_too_large"
    | "llm_transcription_failed";
  message?: string;
  entries?: SrtEntry[];
  srt?: string;
  outputSrtPath?: string;
  extractedAudioBytes?: number;
  model?: string;
}

const EXTRA_VIDEO_MAX_SEC_BY_KEY: Record<string, number> = {
  x: 140,
  tiktok: 600,
  kuaishou: 900,
  douyin: 900,
  rednote: 900,
  instagram: 900,
  threads: 300,
  pinterest: 300,
  linkedin: 600,
  weixinchannel: 3600,
  zhihu: 3600,
  weibo: 3600,
  facebook: 14400,
  bilibili: 36000,
  youtube: 43200,
};

const SRT_ALLOWED_EXTENSIONS = new Set([
  ".mp4",
  ".m4v",
  ".mov",
  ".webm",
  ".mkv",
  ".mp3",
  ".m4a",
  ".wav",
  ".ogg",
  ".flac",
]);

const MAX_SRT_SOURCE_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_SRT_AUDIO_BYTES = 20 * 1024 * 1024;

function resolvePostPilotHome(): string {
  return process.env.POSTPILOT_HOME?.trim() || join(homedir(), ".postpilot");
}

export function getLlmConfigPath(): string {
  return join(resolvePostPilotHome(), "llm-config.json");
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  try {
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, filePath);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // ignore
    }
    throw err;
  }
}

function maskSecret(secret: string): string {
  const clean = secret.trim();
  if (!clean) return "";
  if (clean.length < 10) return "***";
  return `${clean.slice(0, 3)}***${clean.slice(-3)}`;
}

function isLocalhostUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1";
  } catch {
    return false;
  }
}

// ---------- LLM Config (Redacted BYOK) ----------

interface PersistedLlmConfig {
  schema: "postpilot.llm-config/v1";
  baseUrl: string;
  apiKey: string;
  model: string;
  updatedAt: string;
}

export function saveLlmConfig(input: { baseUrl: string; apiKey?: string; model: string }): LlmConfigSummary {
  const baseUrl = String(input.baseUrl || "").trim();
  const model = String(input.model || "").trim();
  const apiKey = String(input.apiKey || "").trim();
  if (!baseUrl || !model) {
    throw new Error("LLM_CONFIG_INVALID: baseUrl and model are required.");
  }
  const payload: PersistedLlmConfig = {
    schema: "postpilot.llm-config/v1",
    baseUrl,
    apiKey,
    model,
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomic(getLlmConfigPath(), payload);
  return getLlmConfigSummary();
}

export function clearLlmConfig(): { cleared: boolean } {
  const path = getLlmConfigPath();
  if (!existsSync(path)) return { cleared: false };
  unlinkSync(path);
  return { cleared: true };
}

export function loadLlmConfig(): LlmRuntimeConfig | null {
  const envBase = process.env.POSTPILOT_LLM_BASE_URL?.trim() || "";
  const envKey = process.env.POSTPILOT_LLM_API_KEY?.trim() || "";
  const envModel = process.env.POSTPILOT_LLM_MODEL?.trim() || "";

  let fileCfg: Partial<PersistedLlmConfig> | null = null;
  const cfgPath = getLlmConfigPath();
  if (existsSync(cfgPath)) {
    try {
      fileCfg = JSON.parse(readFileSync(cfgPath, "utf8")) as Partial<PersistedLlmConfig>;
    } catch {
      fileCfg = null;
    }
  }

  const baseUrl = envBase || String(fileCfg?.baseUrl || "").trim();
  const apiKey = envKey || String(fileCfg?.apiKey || "").trim();
  const model = envModel || String(fileCfg?.model || "").trim();

  if (!baseUrl || !model) return null;
  if (!apiKey && !isLocalhostUrl(baseUrl)) return null;

  const hasEnv = Boolean(envBase || envKey || envModel);
  const hasFile = Boolean(fileCfg?.baseUrl || fileCfg?.apiKey || fileCfg?.model);
  const source: LlmRuntimeConfig["source"] = hasEnv && hasFile ? "mixed" : hasEnv ? "env" : "file";

  return {
    baseUrl,
    apiKey,
    model,
    source,
    ...(typeof fileCfg?.updatedAt === "string" ? { updatedAt: fileCfg.updatedAt } : {}),
  };
}

export function getLlmConfigSummary(): LlmConfigSummary {
  const cfg = loadLlmConfig();
  if (!cfg) {
    return {
      configured: false,
      source: "none",
      hasApiKey: false,
    };
  }
  return {
    configured: true,
    source: cfg.source,
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    hasApiKey: Boolean(cfg.apiKey),
    ...(cfg.apiKey ? { apiKeyMasked: maskSecret(cfg.apiKey) } : {}),
    ...(cfg.updatedAt ? { updatedAt: cfg.updatedAt } : {}),
  };
}

// ---------- Strictest Shared Multi-Platform Limits ----------

function resolvePlatformProfile(platform: string, canonicalId: string): PlatformProfile {
  return getProfile(platform.toUpperCase()) ?? getProfile(canonicalId) ?? FALLBACK_PROFILE;
}

export function calcEffectiveLimitsDetailed(
  platforms: string[],
  mediaMeta?: MediaConstraintMeta,
): EffectiveLimitsDetailed {
  const uniquePlatforms = [...new Set((platforms ?? []).map((p) => String(p || "").trim()).filter(Boolean))];
  let titleMin: number | null = null;
  let titleMax: number | null = null;
  let bodyMax: number | null = null;
  let tagMax: number | null = null;
  let imageMax: number | null = null;
  let videoMaxSec: number | null = null;

  const limitedBy: EffectiveLimitsDetailed["limitedBy"] = {};
  const incompatibilities: PlatformIncompatibility[] = [];
  const incompatibleSet = new Set<string>();
  const perPlatform: Record<string, PerPlatformEffectiveLimit> = {};

  for (const platform of uniquePlatforms) {
    const settings = getPlatformIntegrationSettings(platform);
    const profile = resolvePlatformProfile(platform, settings.canonicalPlatformId);
    const key = settings.platformKey;

    const pTitleMin = profile.titleMin ?? settings.titleMinLength ?? null;
    const pTitleMax = profile.titleMax ?? settings.titleMaxLength ?? null;
    const pBodyMax = profile.bodyMax ?? settings.maxLength ?? null;
    const pTagMax = profile.tagMax ?? settings.tagMax;
    const pImageMin =
      profile.imageMin ?? (settings.mediaRules.requiresMedia && !settings.mediaRules.supportsVideo ? 1 : null);
    const pImageMax = settings.mediaRules.supportsImages
      ? (profile.imageMax ?? settings.mediaRules.maxImages ?? null)
      : 0;
    const pVideoMaxSec = settings.mediaRules.supportsVideo
      ? (PLATFORM_VIDEO_MAX_DURATION_SEC[platform.toUpperCase()] ??
        PLATFORM_VIDEO_MAX_DURATION_SEC[settings.canonicalPlatformId] ??
        EXTRA_VIDEO_MAX_SEC_BY_KEY[key] ??
        null)
      : null;

    perPlatform[platform] = {
      platform,
      platformKey: key,
      nameZh: settings.nameZh,
      nameEn: settings.nameEn,
      titleMin: pTitleMin,
      titleMax: pTitleMax,
      bodyMax: pBodyMax,
      tagMax: pTagMax,
      imageMin: pImageMin,
      imageMax: pImageMax,
      videoMaxSec: pVideoMaxSec,
      requiresMedia: settings.mediaRules.requiresMedia,
      supportsVideo: settings.mediaRules.supportsVideo,
      supportsImages: settings.mediaRules.supportsImages,
      titleNoPunctuation: Boolean(profile.titleNoPunctuation),
      lang: profile.lang,
    };

    if (pTitleMin !== null && (titleMin === null || pTitleMin > titleMin)) {
      titleMin = pTitleMin;
    }
    if (pTitleMax !== null && (titleMax === null || pTitleMax < titleMax)) {
      titleMax = pTitleMax;
      limitedBy.title = platform;
    }
    if (pBodyMax !== null && (bodyMax === null || pBodyMax < bodyMax)) {
      bodyMax = pBodyMax;
      limitedBy.body = platform;
    }
    if (tagMax === null || pTagMax < tagMax) {
      tagMax = pTagMax;
      limitedBy.tags = platform;
    }
    if (pImageMax !== null && pImageMax > 0 && (imageMax === null || pImageMax < imageMax)) {
      imageMax = pImageMax;
      limitedBy.images = platform;
    }
    if (pVideoMaxSec !== null && (videoMaxSec === null || pVideoMaxSec < videoMaxSec)) {
      videoMaxSec = pVideoMaxSec;
      limitedBy.videoDuration = platform;
    }

    if (mediaMeta) {
      const count = mediaMeta.count ?? 0;
      const isVideo = Boolean(mediaMeta.isVideo);
      const upper = platform.toUpperCase();
      const isVideoChannel = upper.startsWith("VIDEO_");

      if ((settings.mediaRules.requiresMedia || isVideoChannel) && count === 0 && !isVideo) {
        incompatibleSet.add(platform);
        incompatibilities.push({
          platform,
          platformKey: key,
          code: "missing_required_media",
          reasonZh: `${settings.nameZh}要求至少附带 1 个图片或视频素材，当前无媒体附件。`,
          reasonEn: `${settings.nameEn} requires at least 1 image or video attachment.`,
          fixHintZh: `请添加图片或视频，或在本次发布中取消勾选${settings.nameZh}。`,
          fixHintEn: `Attach an image/video or deselect ${settings.nameEn} for this text-only post.`,
        });
      }

      if (isVideo && !settings.mediaRules.supportsVideo) {
        incompatibleSet.add(platform);
        incompatibilities.push({
          platform,
          platformKey: key,
          code: "video_not_supported",
          reasonZh: `${settings.nameZh}当前发文形式不支持直接上传视频。`,
          reasonEn: `${settings.nameEn} does not support direct video uploads for this content mode.`,
          fixHintZh: "改用图文封面或将视频单独发往支持视频的平台。",
          fixHintEn: "Use an image cover or publish the video separately to video-enabled channels.",
        });
      }

      if (!isVideo && count > 0 && (!settings.mediaRules.supportsImages || isVideoChannel)) {
        incompatibleSet.add(platform);
        incompatibilities.push({
          platform,
          platformKey: key,
          code: "images_not_supported",
          reasonZh: `${settings.nameZh}（${platform}）需要视频素材，不支持仅上传图片。`,
          reasonEn: `${settings.nameEn} (${platform}) requires a video file rather than images only.`,
          fixHintZh: "请附上视频文件，或改选图文动态形式发布。",
          fixHintEn: "Attach a video file or switch to an image-capable channel mode.",
        });
      }

      if (!isVideo && pImageMin !== null && count > 0 && count < pImageMin) {
        incompatibleSet.add(platform);
        incompatibilities.push({
          platform,
          platformKey: key,
          code: "image_count_below_min",
          reasonZh: `${settings.nameZh}至少需要 ${pImageMin} 张图片，当前仅 ${count} 张。`,
          reasonEn: `${settings.nameEn} requires at least ${pImageMin} image(s) (got ${count}).`,
          fixHintZh: `补足至至少 ${pImageMin} 张图片。`,
          fixHintEn: `Add at least ${pImageMin} image(s) before publishing.`,
        });
      }

      if (!isVideo && pImageMax !== null && pImageMax > 0 && count > pImageMax) {
        incompatibleSet.add(platform);
        incompatibilities.push({
          platform,
          platformKey: key,
          code: "image_count_exceeded",
          reasonZh: `${settings.nameZh}最多支持 ${pImageMax} 张图片，当前有 ${count} 张。`,
          reasonEn: `${settings.nameEn} allows at most ${pImageMax} image(s) (got ${count}).`,
          fixHintZh: `精简至 ${pImageMax} 张以内，或为${settings.nameZh}配置独立图集。`,
          fixHintEn: `Trim images to <= ${pImageMax} or customize the image set for ${settings.nameEn}.`,
        });
      }

      if (
        isVideo &&
        typeof mediaMeta.durationSec === "number" &&
        Number.isFinite(mediaMeta.durationSec) &&
        pVideoMaxSec !== null &&
        mediaMeta.durationSec > pVideoMaxSec
      ) {
        incompatibleSet.add(platform);
        incompatibilities.push({
          platform,
          platformKey: key,
          code: "video_duration_exceeded",
          reasonZh: `${settings.nameZh}视频时长上限为 ${pVideoMaxSec} 秒，当前视频约 ${Math.round(mediaMeta.durationSec)} 秒。`,
          reasonEn: `${settings.nameEn} limits video duration to ${pVideoMaxSec}s (got ${Math.round(mediaMeta.durationSec)}s).`,
          fixHintZh: `剪辑精华片段至 ${pVideoMaxSec} 秒以内再投放${settings.nameZh}。`,
          fixHintEn: `Trim a highlight clip under ${pVideoMaxSec}s for ${settings.nameEn}.`,
        });
      }

      if (
        typeof mediaMeta.aspectRatio === "number" &&
        Number.isFinite(mediaMeta.aspectRatio) &&
        mediaMeta.aspectRatio > 0
      ) {
        if (key === "instagram" && !isVideo && (mediaMeta.aspectRatio < 0.8 || mediaMeta.aspectRatio > 1.91)) {
          incompatibleSet.add(platform);
          incompatibilities.push({
            platform,
            platformKey: key,
            code: "aspect_ratio_out_of_range",
            reasonZh: `Instagram 图文要求画幅比例在 4:5 (0.8) 至 1.91:1 之间，当前比例为 ${mediaMeta.aspectRatio.toFixed(2)}。`,
            reasonEn: `Instagram feed photos require an aspect ratio between 0.8 (4:5) and 1.91:1 (got ${mediaMeta.aspectRatio.toFixed(2)}).`,
            fixHintZh: "请使用封面裁切工具调整为 4:5、1:1 或 16:9 以内比例。",
            fixHintEn: "Crop the image to 4:5, 1:1, or <= 1.91:1 using the cover composer.",
          });
        }
      }
    }
  }

  return {
    platforms: uniquePlatforms,
    titleMin,
    titleMax,
    bodyMax,
    tagMax,
    imageMax,
    videoMaxSec,
    limitedBy,
    incompatibilities,
    compatiblePlatforms: uniquePlatforms.filter((p) => !incompatibleSet.has(p)),
    perPlatform,
  };
}

// ---------- Decoupled Visual vs Caption Prompts ----------

const VISUAL_DIRECTIVE_PATTERNS: readonly { label: string; regex: RegExp }[] = [
  { label: "aspect_ratio_flag", regex: /--ar\s+\d+(?:\.\d+)?:\d+(?:\.\d+)?/gi },
  { label: "negative_prompt", regex: /(?:negative\s*prompt|负面提示词|反向提示词)\s*[:：]?[^。.;；\n]*/gi },
  {
    label: "visual_no_constraints",
    regex:
      /\b(?:no\s+text|no\s+watermark|no\s+logo|without\s+text|watermark[- ]free)\b|(?:不要水印|无水印|不要文字|无文字|去水印)/gi,
  },
  {
    label: "render_style",
    regex:
      /\b(?:photorealistic|cinematic\s+lighting|studio\s+lighting|volumetric\s+lighting|bokeh|depth\s+of\s+field|isometric|3d\s+render|vector\s+illustration|editorial\s+photography|minimalist\s+poster|flat\s+design|oil\s+painting|watercolor|color\s+palette|gradient\s+background|ultra[- ]detailed|4k|8k|hdr|octane\s+render)\b/gi,
  },
  {
    label: "zh_visual_style",
    regex:
      /(?:电影光影|棚拍光|景深|虚化|扁平风|赛博朋克|极简海报|手绘插画|插画风|三维渲染|3D渲染|写实摄影|高级配色|渐变背景|构图|画面比例|封面图风格|主体居中|高对比度|留白构图)/g,
  },
];

const CAPTION_DIRECTIVE_PATTERNS: readonly { label: string; regex: RegExp }[] = [
  {
    label: "char_limit",
    regex:
      /(?:(?:不超过|控制在|最多|以内|<=|under|max|within)\s*\d+\s*(?:字|字符|chars?|characters?|words?)|\d+\s*(?:字|chars?)\s*以内)/gi,
  },
  {
    label: "hashtag_directive",
    regex: /(?:#[^\s#]{1,30}|(?:话题标签|加\s*\d*\s*个?标签|hashtags?|tags?\s*<=?\s*\d+))/gi,
  },
  {
    label: "cta_directive",
    regex:
      /(?:点赞|收藏|转发|关注我|评论区|置顶评论|引导互动|互动提问|私信|首评|\b(?:cta|call\s+to\s+action|link\s+in\s+bio|first\s+comment|like\s+and\s+subscribe|comment\s+below|repost|bookmark\s+this)\b)/gi,
  },
  {
    label: "copy_meta_directive",
    regex:
      /(?:小红书文案|抖音文案|公众号文案|种草文案|口语化文案|首句钩子|标题党|SEO\s*描述|TDK|正文分段|\b(?:caption\s+tone|copywriting|thread\s+format|hook\s+first|seo\s+description)\b)/gi,
  },
];

function findPatternHits(text: string, patterns: readonly { label: string; regex: RegExp }[]): string[] {
  const hits: string[] = [];
  const seen = new Set<string>();
  for (const { label, regex } of patterns) {
    regex.lastIndex = 0;
    const matches = text.match(regex);
    if (matches) {
      for (const m of matches) {
        const cleaned = m.trim();
        const key = `${label}:${cleaned.toLowerCase()}`;
        if (cleaned && !seen.has(key)) {
          seen.add(key);
          hits.push(cleaned);
        }
      }
    }
  }
  return hits;
}

function stripPatterns(text: string, patterns: readonly { label: string; regex: RegExp }[]): string {
  let out = text;
  for (const { regex } of patterns) {
    regex.lastIndex = 0;
    out = out.replace(regex, " ");
  }
  return out
    .replace(/\s*[,，;；、]+\s*(?=[,，;；、。.]|$)/g, "")
    .replace(/^[\s,，;；、:：-]+|[\s,，;；、:：-]+$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function validateDecoupledPrompts(visualPrompt: string, captionPrompt: string): DecoupledPromptValidation {
  const visualLeaksInCaption = findPatternHits(captionPrompt || "", VISUAL_DIRECTIVE_PATTERNS);
  const captionLeaksInVisual = findPatternHits(visualPrompt || "", CAPTION_DIRECTIVE_PATTERNS);
  const issues: DecoupledPromptIssue[] = [];

  for (const leak of visualLeaksInCaption) {
    issues.push({
      side: "caption",
      leak,
      messageZh: `文案提示词混入了视觉/出图指令「${leak}」，应移至封面视觉提示词。`,
      messageEn: `Caption prompt contains visual/render directive "${leak}"; move it to visualPrompt.`,
    });
  }
  for (const leak of captionLeaksInVisual) {
    issues.push({
      side: "visual",
      leak,
      messageZh: `封面视觉提示词混入了文案/标签/CTA 指令「${leak}」，应移至文案提示词。`,
      messageEn: `Visual prompt contains copy/hashtag/CTA directive "${leak}"; move it to captionPrompt.`,
    });
  }

  return {
    valid: issues.length === 0,
    visualLeaksInCaption,
    captionLeaksInVisual,
    issues,
  };
}

export function splitVisualAndCaptionPrompts(rawPrompt: string): SplitPromptResult {
  const input = String(rawPrompt || "").trim();
  if (!input) {
    return {
      visualPrompt: "",
      negativePrompt: "",
      captionPrompt: "",
      extractedVisualCues: [],
      extractedCaptionCues: [],
      validation: { valid: true, visualLeaksInCaption: [], captionLeaksInVisual: [], issues: [] },
    };
  }

  const visualSegments: string[] = [];
  const negativeSegments: string[] = [];
  const captionSegments: string[] = [];
  const sharedContext: string[] = [];

  const chunks = input
    .split(/\r?\n+|(?<=[。！？.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const chunk of chunks) {
    const explicitNeg = chunk.match(/^(?:negative\s*prompt|负面提示词|反向提示词)\s*[:：]\s*(.+)$/i);
    if (explicitNeg) {
      negativeSegments.push(explicitNeg[1].trim());
      continue;
    }
    const explicitVisual = chunk.match(
      /^(?:visual(?:\s*prompt)?|cover(?:\s*prompt)?|image(?:\s*prompt)?|封面|画面|视觉)\s*[:：]\s*(.+)$/i,
    );
    if (explicitVisual) {
      visualSegments.push(explicitVisual[1].trim());
      continue;
    }
    const explicitCaption = chunk.match(
      /^(?:caption(?:\s*prompt)?|copy(?:\s*prompt)?|text|文案|正文|配文)\s*[:：]\s*(.+)$/i,
    );
    if (explicitCaption) {
      captionSegments.push(explicitCaption[1].trim());
      continue;
    }

    const vHits = findPatternHits(chunk, VISUAL_DIRECTIVE_PATTERNS);
    const cHits = findPatternHits(chunk, CAPTION_DIRECTIVE_PATTERNS);

    if (vHits.length > 0 && cHits.length === 0) {
      visualSegments.push(chunk);
    } else if (cHits.length > 0 && vHits.length === 0) {
      captionSegments.push(chunk);
    } else if (vHits.length > 0 && cHits.length > 0) {
      const cleanedVisual = stripPatterns(chunk, CAPTION_DIRECTIVE_PATTERNS);
      const cleanedCaption = stripPatterns(chunk, VISUAL_DIRECTIVE_PATTERNS);
      if (cleanedVisual) visualSegments.push(cleanedVisual);
      if (cleanedCaption) captionSegments.push(cleanedCaption);
    } else {
      sharedContext.push(chunk);
    }
  }

  // Extract inline negative prompt clauses from visualSegments cleanly
  const finalVisualParts: string[] = [];
  for (const seg of visualSegments) {
    const inlineNeg = seg.match(/(?:negative\s*prompt|负面提示词|反向提示词)\s*[:：]\s*([^。.;；\n]+)/i);
    if (inlineNeg) {
      negativeSegments.push(inlineNeg[1].trim());
      const withoutNeg = seg.replace(inlineNeg[0], "").trim();
      if (withoutNeg) finalVisualParts.push(withoutNeg);
    } else {
      finalVisualParts.push(seg);
    }
  }

  const rawVisual = [...sharedContext, ...finalVisualParts].join(" ").trim();
  const rawCaption = [...sharedContext, ...captionSegments].join(" ").trim();

  // Strictly enforce clean separation on final outputs
  const visualPrompt = stripPatterns(rawVisual, CAPTION_DIRECTIVE_PATTERNS);
  const captionPrompt = stripPatterns(rawCaption, VISUAL_DIRECTIVE_PATTERNS);
  const negativePrompt = stripPatterns(negativeSegments.join(", ").trim(), CAPTION_DIRECTIVE_PATTERNS);

  const extractedVisualCues = findPatternHits(input, VISUAL_DIRECTIVE_PATTERNS);
  const extractedCaptionCues = findPatternHits(input, CAPTION_DIRECTIVE_PATTERNS);
  const validation = validateDecoupledPrompts(visualPrompt, captionPrompt);

  return {
    visualPrompt,
    negativePrompt,
    captionPrompt,
    extractedVisualCues,
    extractedCaptionCues,
    validation,
  };
}

// ---------- GCD-Reduced 16px-Aligned Cover Dimension Solver ----------

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

const TIER_LONG_EDGE: Record<CoverResolutionTier, number> = {
  "1K": 1024,
  "2K": 2048,
  "4K": 4096,
};

export function solveCoverDimensions(aspectRatio: string, tier: CoverResolutionTier = "1K"): CoverDimensionSolution {
  const raw = String(aspectRatio || "16:9").trim();
  let rw = 16;
  let rh = 9;

  const colonMatch = raw.match(/^(\d+(?:\.\d+)?)\s*[:/xX]\s*(\d+(?:\.\d+)?)$/);
  if (colonMatch) {
    const a = Number(colonMatch[1]);
    const b = Number(colonMatch[2]);
    if (Number.isFinite(a) && Number.isFinite(b) && a > 0 && b > 0) {
      const scale = Number.isInteger(a) && Number.isInteger(b) ? 1 : 100;
      const ia = Math.round(a * scale);
      const ib = Math.round(b * scale);
      const d = gcd(ia, ib);
      rw = Math.max(1, Math.round(ia / d));
      rh = Math.max(1, Math.round(ib / d));
    }
  } else {
    const num = Number(raw);
    if (Number.isFinite(num) && num > 0) {
      const ia = Math.round(num * 100);
      const ib = 100;
      const d = gcd(ia, ib);
      rw = Math.max(1, Math.round(ia / d));
      rh = Math.max(1, Math.round(ib / d));
    }
  }

  const targetLong = TIER_LONG_EDGE[tier] ?? TIER_LONG_EDGE["1K"];
  const maxUnit = Math.max(rw, rh);
  let width: number;
  let height: number;

  // When reduced ratio fits cleanly inside exact 16px-stepped multiples, solve exact ratio!
  if (maxUnit * 16 <= targetLong * 1.25) {
    const step = Math.max(1, Math.round(targetLong / (maxUnit * 16)));
    width = rw * 16 * step;
    height = rh * 16 * step;
  } else {
    const ratio = rw / rh;
    if (ratio >= 1) {
      width = Math.max(64, Math.round(targetLong / 16) * 16);
      height = Math.max(64, Math.round(width / ratio / 16) * 16);
    } else {
      height = Math.max(64, Math.round(targetLong / 16) * 16);
      width = Math.max(64, Math.round((height * ratio) / 16) * 16);
    }
  }

  return {
    width,
    height,
    aspectRatio: `${rw}:${rh}`,
    reducedWidth: rw,
    reducedHeight: rh,
    tier,
    exactRatio: width * rh === height * rw,
    pixelCount: width * height,
  };
}

// ---------- Deterministic URL / Video Metadata Structuring for plan_draft ----------

const URL_STOPWORDS = new Set([
  "www",
  "com",
  "org",
  "net",
  "io",
  "co",
  "cn",
  "app",
  "dev",
  "ai",
  "blog",
  "post",
  "posts",
  "article",
  "articles",
  "watch",
  "video",
  "videos",
  "index",
  "html",
  "htm",
  "php",
  "docs",
  "doc",
  "guide",
  "guides",
  "page",
  "pages",
  "p",
  "s",
  "v",
  "v1",
  "v2",
  "en",
  "zh",
  "zh-cn",
]);

function inferMediaKindFromPath(filePath: string): MediaKind {
  const ext = extname(filePath).toLowerCase();
  if ([".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".avif"].includes(ext)) return "image";
  if ([".mp3", ".m4a", ".wav", ".ogg", ".flac", ".aac"].includes(ext)) return "audio";
  return "video";
}

function humanizeSlugToken(raw: string): string {
  const cleaned = raw
    .replace(/\.(?:html?|php|md|mdx|mp4|mov|m4v|webm|mkv|jpe?g|png|webp)$/i, "")
    .replace(/[-_+]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  if (/[\u4e00-\u9fff]/.test(cleaned)) return cleaned;
  return cleaned
    .split(" ")
    .map((w) => (w.length <= 2 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
    .join(" ");
}

export function parseSourceUrlMetadata(rawUrl?: string): DraftPlanSourceUrlMeta | undefined {
  const clean = String(rawUrl || "").trim();
  if (!clean) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  const hostname = parsed.hostname.replace(/^www\./i, "").toLowerCase();
  const pathSegments = parsed.pathname
    .split("/")
    .map((seg) => {
      try {
        return decodeURIComponent(seg).trim();
      } catch {
        return seg.trim();
      }
    })
    .filter(Boolean);

  const meaningfulSegments = pathSegments.filter((seg) => {
    const base = seg.replace(/\.(?:html?|php|md|mdx)$/i, "").toLowerCase();
    return base.length >= 2 && !URL_STOPWORDS.has(base) && !/^\d{4}$/.test(base);
  });
  const titleSeed = meaningfulSegments[meaningfulSegments.length - 1] ?? hostname.split(".")[0] ?? hostname;
  const inferredTitle = humanizeSlugToken(titleSeed) || hostname;

  const tagSet = new Set<string>();
  const hostPrimary = hostname.split(".")[0] ?? "";
  if (hostPrimary && hostPrimary.length >= 2 && !URL_STOPWORDS.has(hostPrimary)) {
    tagSet.add(hostPrimary);
  }
  for (const seg of meaningfulSegments) {
    const tokens = seg
      .replace(/\.(?:html?|php|md|mdx)$/i, "")
      .split(/[-_+.\s]+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2 && !URL_STOPWORDS.has(t.toLowerCase()) && !/^\d+$/.test(t));
    for (const tok of tokens) {
      if (tagSet.size >= 6) break;
      tagSet.add(tok);
    }
  }

  return {
    url: parsed.toString(),
    hostname,
    pathSegments,
    inferredTitle,
    inferredTags: [...tagSet].slice(0, 6),
  };
}

function resolveRecommendedCoverRatioForPlatform(
  platform: string,
  mediaMeta?: MediaConstraintMeta,
  overrideRatio?: string,
): string {
  if (overrideRatio?.trim()) return overrideRatio.trim();
  const key = resolvePlatformSettingsKey(platform);
  if (key === "rednote") return "3:4";
  if (key === "pinterest") return "2:3";
  if (key === "douyin" || key === "tiktok" || key === "kuaishou" || key === "weixinchannel") {
    return mediaMeta?.aspectRatio && mediaMeta.aspectRatio >= 1.25 ? "16:9" : "9:16";
  }
  if (key === "instagram") {
    return mediaMeta?.isVideo ? "9:16" : "4:5";
  }
  if (mediaMeta?.isVideo && mediaMeta.aspectRatio && mediaMeta.aspectRatio < 0.8) {
    return "9:16";
  }
  return "16:9";
}

function solveCoverDimensionsByPlatform(
  platforms: string[],
  mediaMeta?: MediaConstraintMeta,
  tier: CoverResolutionTier = "1K",
  overrideRatio?: string,
): Record<string, CoverDimensionSolution> {
  const out: Record<string, CoverDimensionSolution> = {};
  for (const platform of platforms) {
    const ratio = resolveRecommendedCoverRatioForPlatform(platform, mediaMeta, overrideRatio);
    out[platform] = solveCoverDimensions(ratio, tier);
  }
  return out;
}

async function extractPlanDraftMediaMetadata(
  rawMediaPath: string,
  opts?: { extractThumbnail?: boolean; thumbnailOutputPath?: string },
): Promise<DraftPlanMediaMetadata> {
  const trimmed = rawMediaPath.trim();
  const isRemote = /^(?:https?:|data:|blob:)/i.test(trimmed);
  const resolvedPath = isRemote ? trimmed : isAbsolute(trimmed) ? resolve(trimmed) : resolve(process.cwd(), trimmed);
  const mediaKind = inferMediaKindFromPath(resolvedPath);
  const pf = await preflightMediaFile(resolvedPath, mediaKind, "mediaPath", { probeFfprobe: true });
  const aspectRatio =
    typeof pf.width === "number" && typeof pf.height === "number" && pf.width > 0 && pf.height > 0
      ? Number((pf.width / pf.height).toFixed(4))
      : undefined;

  let thumbnailPath: string | undefined;
  let thumbnailSeekSec: number | undefined;
  let thumbnailStatus: DraftPlanMediaMetadata["thumbnailStatus"] = "skipped";

  if (!isRemote && mediaKind === "video" && pf.ok && opts?.extractThumbnail !== false) {
    const hasFfmpeg = await isFfmpegAvailable();
    if (!hasFfmpeg) {
      thumbnailStatus = "unavailable";
    } else {
      const seekSec =
        typeof pf.durationSec === "number" && pf.durationSec > 0 && pf.durationSec < 2.2
          ? Number((pf.durationSec / 2).toFixed(2))
          : 2;
      thumbnailSeekSec = seekSec;
      const targetThumb = opts?.thumbnailOutputPath?.trim()
        ? isAbsolute(opts.thumbnailOutputPath.trim())
          ? resolve(opts.thumbnailOutputPath.trim())
          : resolve(process.cwd(), opts.thumbnailOutputPath.trim())
        : join(
            resolvePostPilotHome(),
            "tmp-thumbs",
            `thumb_${createHash("sha1").update(resolvedPath).digest("hex").slice(0, 12)}_${Math.round(seekSec * 10)}.jpg`,
          );
      try {
        await mkdir(dirname(targetThumb), { recursive: true, mode: 0o700 });
        await execFileAsync(
          "ffmpeg",
          ["-y", "-ss", String(seekSec), "-i", resolvedPath, "-frames:v", "1", "-q:v", "2", targetThumb],
          { timeout: 15_000, maxBuffer: 256 * 1024 },
        );
        if (existsSync(targetThumb) && statSync(targetThumb).size > 0) {
          chmodSync(targetThumb, 0o600);
          thumbnailPath = targetThumb;
          thumbnailStatus = "extracted";
        } else {
          thumbnailStatus = "unavailable";
        }
      } catch {
        thumbnailStatus = "unavailable";
      }
    }
  }

  return {
    mediaPath: resolvedPath,
    mediaKind,
    ok: pf.ok,
    ...(pf.mimeType ? { mimeType: pf.mimeType } : {}),
    ...(typeof pf.sizeBytes === "number" ? { sizeBytes: pf.sizeBytes } : {}),
    ...(typeof pf.width === "number" ? { width: pf.width } : {}),
    ...(typeof pf.height === "number" ? { height: pf.height } : {}),
    ...(aspectRatio !== undefined ? { aspectRatio } : {}),
    ...(typeof pf.durationSec === "number" ? { durationSec: pf.durationSec } : {}),
    ...(pf.probeSource ? { probeSource: pf.probeSource } : {}),
    ...(thumbnailPath ? { thumbnailPath } : {}),
    ...(thumbnailSeekSec !== undefined ? { thumbnailSeekSec } : {}),
    thumbnailStatus,
    ...(pf.errors.length > 0 ? { errors: pf.errors.map((e) => e.message) } : {}),
  };
}

// ---------- AI Repurposing with Deterministic Rule Fallback ----------

function removeForbiddenWords(text: string, forbiddenWords: string[]): string {
  let out = text;
  for (const word of forbiddenWords) {
    const clean = word.trim();
    if (!clean) continue;
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(escaped, "gi"), "");
  }
  return out.replace(/[ \t]{2,}/g, " ").trim();
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[。！？.!?])\s+|\r?\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function extractKeyPhrases(title: string, content: string): string[] {
  const lines = splitSentences(`${title}\n${content}`);
  const clean = lines.map((l) => l.replace(/^#+\s*|[-*•]\s*/g, "").trim()).filter((l) => l.length >= 6);
  return clean.slice(0, 6);
}

function buildDeterministicHooks(
  title: string,
  content: string,
  lang: "zh" | "en",
  hookTemplates: string[],
  count: number,
): string[] {
  const coreTopic = (title || extractKeyPhrases(title, content)[0] || "this topic").slice(0, 48).trim();
  const hooks: string[] = [];
  for (const tpl of hookTemplates) {
    if (hooks.length >= count) break;
    hooks.push(tpl.replace(/\{\{\s*topic\s*\}\}|\{topic\}/gi, coreTopic));
  }

  const defaults =
    lang === "zh"
      ? [
          `为什么大多数人在「${coreTopic}」上反复踩坑？先看这 3 个关键判断`,
          `实测总结：做「${coreTopic}」最省时间的完整清单`,
          `别再凭感觉做「${coreTopic}」了，这套可复用流程直接照抄`,
          `关于「${coreTopic}」，只保留真正有效的一步是什么？`,
          `一文讲透「${coreTopic}」：从踩坑复盘到落地步骤`,
        ]
      : [
          `Why most teams get "${coreTopic}" backwards (and the 3-step fix)`,
          `What actually worked when we rebuilt "${coreTopic}" from scratch`,
          `Stop overcomplicating "${coreTopic}" — here is the repeatable checklist`,
          `The single constraint that decides whether "${coreTopic}" scales`,
          `Field notes on "${coreTopic}": real tradeoffs, zero fluff`,
        ];

  for (const candidate of defaults) {
    if (hooks.length >= count) break;
    if (!hooks.includes(candidate)) hooks.push(candidate);
  }
  return hooks.slice(0, count);
}

function splitThreadChunks(content: string, maxLen: number): string[] {
  const sentences = splitSentences(content);
  const chunks: string[] = [];
  let current = "";
  for (const s of sentences) {
    const next = current ? `${current}\n${s}` : s;
    if ([...next].length <= maxLen - 8) {
      current = next;
    } else {
      if (current) chunks.push(current);
      current = [...s].length > maxLen - 8 ? [...s].slice(0, maxLen - 8).join("") : s;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

interface PlanDraftEnrichmentContext {
  effectiveLimits: EffectiveLimitsDetailed;
  prompts: SplitPromptResult;
  coverDimensions: Record<string, CoverDimensionSolution>;
  sourceUrlMeta?: DraftPlanSourceUrlMeta;
  mediaMetadata?: DraftPlanMediaMetadata;
}

function buildDeterministicVariants(
  input: RepurposeWithAIInput,
  platforms: string[],
  voice: ReturnType<typeof resolveVoiceContext>,
  enrichment?: PlanDraftEnrichmentContext,
): {
  variants: Record<string, RepurposedPlatformVariant>;
  hooks?: string[];
  plan?: DraftPlanOutline;
  translationNote?: string;
} {
  const sourceUrlMeta = enrichment?.sourceUrlMeta;
  const mediaMetaInfo = enrichment?.mediaMetadata;
  const mediaFallbackTitle = mediaMetaInfo
    ? humanizeSlugToken(basename(mediaMetaInfo.mediaPath, extname(mediaMetaInfo.mediaPath)))
    : "";
  const cleanTitle = removeForbiddenWords(
    String(input.title || sourceUrlMeta?.inferredTitle || mediaFallbackTitle || "").trim(),
    voice.forbiddenWords,
  );
  const rawContentStr = String(input.content || "").trim();
  const synthesizedBodyParts: string[] = [];
  if (!rawContentStr) {
    if (cleanTitle) synthesizedBodyParts.push(cleanTitle);
    if (mediaMetaInfo?.ok) {
      const dims =
        mediaMetaInfo.width && mediaMetaInfo.height ? `${mediaMetaInfo.width}x${mediaMetaInfo.height}` : undefined;
      const dur =
        typeof mediaMetaInfo.durationSec === "number" ? `${Math.round(mediaMetaInfo.durationSec)}s` : undefined;
      const metaSummary = [mediaMetaInfo.mediaKind, dims, dur].filter(Boolean).join(" / ");
      if (metaSummary) synthesizedBodyParts.push(`Media ready: ${metaSummary}.`);
    }
    if (sourceUrlMeta) {
      synthesizedBodyParts.push(`Key takeaways distilled from ${sourceUrlMeta.hostname}.`);
    }
  }
  const cleanContent = removeForbiddenWords(rawContentStr || synthesizedBodyParts.join("\n"), voice.forbiddenWords);
  const mergedTagList = [...(input.tags ?? []), ...(sourceUrlMeta?.inferredTags ?? [])]
    .map((t) => t.replace(/^#+|#+$/g, "").trim())
    .filter(Boolean);
  const cleanTags = [...new Set(mergedTagList)].slice(0, 8);
  const keyPoints = extractKeyPhrases(cleanTitle, cleanContent);
  const variants: Record<string, RepurposedPlatformVariant> = {};

  const primaryLang =
    input.targetLang ??
    (platforms[0]
      ? resolvePlatformProfile(platforms[0], getPlatformIntegrationSettings(platforms[0]).canonicalPlatformId).lang
      : "zh");

  const defaultFirstComment =
    voice.defaultFirstComment ||
    (sourceUrlMeta
      ? primaryLang === "zh"
        ? `完整参考链接：${sourceUrlMeta.url}`
        : `Full source & details: ${sourceUrlMeta.url}`
      : primaryLang === "zh"
        ? "欢迎在评论区交流你的实践经验。"
        : "Share your thoughts or workflow in the comments.");

  for (const platform of platforms) {
    const settings = getPlatformIntegrationSettings(platform);
    const profile = resolvePlatformProfile(platform, settings.canonicalPlatformId);
    const targetLang = input.mode === "translate" && input.targetLang ? input.targetLang : profile.lang;
    const draftTitle = cleanTitle || keyPoints[0] || "";
    let draftBody = cleanContent;
    let threadComments: string[] | undefined;

    if (input.mode === "repurpose") {
      if (settings.platformKey === "rednote") {
        const bullets = keyPoints.slice(0, 4).map((p, idx) => `${idx + 1}. ${p}`);
        draftBody =
          `${bullets.join("\n")}\n\n${voice.defaultCta || "觉得有用可以先收藏备用，评论区聊聊你的做法。"}`.trim();
      } else if (settings.platformKey === "x" || settings.platformKey === "threads") {
        const limit = profile.bodyMax ?? settings.maxLength;
        const chunks = splitThreadChunks(cleanContent || cleanTitle, limit);
        draftBody = chunks[0] ?? cleanContent;
        if (chunks.length > 1) threadComments = chunks.slice(1, 5);
      } else if (settings.platformKey === "linkedin") {
        const bullets = keyPoints.slice(0, 4).map((p) => `- ${p}`);
        draftBody = [draftTitle, "", ...bullets, "", voice.defaultCta].filter(Boolean).join("\n");
      } else if (voice.defaultCta && !draftBody.includes(voice.defaultCta)) {
        draftBody = `${draftBody}\n\n${voice.defaultCta}`.trim();
      }
    }

    if (voice.defaultSignature && !draftBody.includes(voice.defaultSignature)) {
      const candidateBody = `${draftBody}\n\n${voice.defaultSignature}`.trim();
      if (!profile.bodyMax || [...candidateBody].length <= profile.bodyMax) {
        draftBody = candidateBody;
      }
    }

    const master: Master = { title: draftTitle, content: draftBody, tags: cleanTags };
    const adapted = ruleAdapt(master, profile);
    if (profile.titleNoPunctuation) {
      adapted.title = sanitizeWeixinChannelShortTitle(draftTitle || draftBody, {
        enforceMinLength: true,
        fallbackText: draftBody,
        maxChars: profile.titleMax ?? 16,
      });
    }
    if (profile.tdk) {
      const summaryBase = (adapted.content || adapted.title || "").replace(/\s+/g, " ").trim();
      adapted.description = [...summaryBase].slice(0, 120).join("");
      adapted.keywords = (adapted.tags?.length ? adapted.tags : cleanTags).slice(0, 8);
    }
    if ((voice.defaultFirstComment || sourceUrlMeta) && !adapted.firstComment) {
      adapted.firstComment = defaultFirstComment;
    }

    const lintIssues = lint(adapted, profile, input.mediaMeta?.count ?? (mediaMetaInfo?.ok ? 1 : 0), {
      kind: input.kind ?? (mediaMetaInfo?.mediaKind === "video" ? "video" : undefined),
      videoCount: input.mediaMeta?.isVideo || mediaMetaInfo?.mediaKind === "video" ? 1 : 0,
    });

    variants[platform] = {
      ...adapted,
      platform,
      platformKey: settings.platformKey,
      lang: targetLang,
      ...(threadComments && threadComments.length > 0 ? { comments: threadComments } : {}),
      lintIssues,
    };
  }

  const hooks =
    input.mode === "hooks" || input.mode === "plan_draft"
      ? buildDeterministicHooks(
          cleanTitle,
          cleanContent,
          primaryLang,
          voice.preset?.hookTemplates ?? [],
          input.hookCount ?? 5,
        )
      : undefined;

  const planHeadline = cleanTitle || keyPoints[0] || "Untitled Campaign Draft";
  const planBody = cleanContent || planHeadline;
  const planVisualPrompt = enrichment?.prompts.visualPrompt ?? "";
  const planNegativePrompt = enrichment?.prompts.negativePrompt ?? "";
  const planCaptionPrompt = enrichment?.prompts.captionPrompt ?? "";
  const planCompatiblePlatforms = enrichment?.effectiveLimits.compatiblePlatforms ?? platforms;
  const planCoverDimensions =
    enrichment?.coverDimensions ??
    solveCoverDimensionsByPlatform(platforms, input.mediaMeta, input.coverTier ?? "1K", input.coverAspectRatio);

  const plan: DraftPlanOutline | undefined =
    input.mode === "plan_draft"
      ? {
          headline: planHeadline,
          angle: voice.preset?.persona || "Practitioner-first walkthrough with clear takeaways",
          sections:
            keyPoints.length > 0
              ? keyPoints
              : ["Hook & problem context", "Step-by-step breakdown", "Actionable takeaway & CTA"],
          recommendedIntervalMinutes: 60,
          suggestedCta:
            voice.defaultCta ||
            (primaryLang === "zh" ? "欢迎在评论区交流你的实践经验。" : "Share your workflow in the comments."),
          title: planHeadline,
          body: planBody,
          tags: cleanTags,
          firstComment: defaultFirstComment,
          compatiblePlatforms: planCompatiblePlatforms,
          coverDimensions: planCoverDimensions,
          visualPrompt: planVisualPrompt,
          captionPrompt: planCaptionPrompt,
          ...(sourceUrlMeta ? { sourceUrlMeta } : {}),
          ...(mediaMetaInfo ? { mediaMetadata: mediaMetaInfo } : {}),
          draft: {
            title: planHeadline,
            body: planBody,
            tags: cleanTags,
            firstComment: defaultFirstComment,
            visualPrompt: planVisualPrompt,
            negativePrompt: planNegativePrompt,
            captionPrompt: planCaptionPrompt,
          },
        }
      : undefined;

  const translationNote =
    input.mode === "translate"
      ? "LLM is not configured; returned rule-adapted structure preserving original text. Configure POSTPILOT_LLM_* or llm-config.json for full AI translation."
      : undefined;

  return { variants, hooks, plan, translationNote };
}

async function callRepurposeLlm(
  llmCfg: { baseUrl: string; apiKey: string; model: string },
  input: RepurposeWithAIInput,
  platforms: string[],
  voiceAddendum: string,
  effectiveLimits: EffectiveLimitsDetailed,
): Promise<{
  variants?: Record<string, Variant & { comments?: string[] }>;
  hooks?: string[];
  plan?: DraftPlanOutline;
  visualPrompt?: string;
  captionPrompt?: string;
}> {
  const platformSpecs = platforms.map((key) => {
    const settings = getPlatformIntegrationSettings(key);
    const profile = resolvePlatformProfile(key, settings.canonicalPlatformId);
    return { key, ...profile, platformKey: settings.platformKey };
  });

  // For pure adapt without extra voice addendum, reuse PostPilot's core callLLM directly
  if (input.mode === "adapt" && !voiceAddendum && !input.rawPrompt) {
    const variants = await callLLM(llmCfg.baseUrl, llmCfg.apiKey, llmCfg.model, {
      master: { title: input.title ?? "", content: input.content ?? "", tags: input.tags ?? [] },
      kind: input.kind ?? "dynamic",
      platforms: platformSpecs,
    });
    return { variants };
  }

  const systemParts = [
    SYSTEM_PROMPT,
    voiceAddendum,
    `Current mode: ${input.mode}.`,
    "Strict prompt separation rule: visualPrompt MUST contain ONLY visual composition/style/lighting/negative cues (ZERO hashtags, char limits, or CTAs). Caption/variants MUST contain ZERO image-render/camera/aspect-ratio/negative-prompt directives.",
    `Shared strictest limits across selected platforms: ${JSON.stringify({
      titleMax: effectiveLimits.titleMax,
      bodyMax: effectiveLimits.bodyMax,
      tagMax: effectiveLimits.tagMax,
    })}`,
    input.mode === "hooks"
      ? `Also include "hooks": string[] (${input.hookCount ?? 5} distinct high-retention opening hooks).`
      : "",
    input.mode === "translate" && input.targetLang
      ? `Translate naturally into target language "${input.targetLang}".`
      : "",
    input.mode === "plan_draft"
      ? `Also include "plan": {"headline":"","angle":"","sections":[],"recommendedIntervalMinutes":60,"suggestedCta":""}, "hooks": string[], "visualPrompt": "", "captionPrompt": "".`
      : `Optionally include decoupled "visualPrompt" and "captionPrompt" strings.`,
  ].filter(Boolean);

  const url = `${llmCfg.baseUrl.replace(/\/$/, "")}/chat/completions`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(llmCfg.apiKey ? { authorization: `Bearer ${llmCfg.apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: llmCfg.model,
      temperature: input.mode === "translate" ? 0.3 : 0.6,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemParts.join("\n\n") },
        {
          role: "user",
          content: JSON.stringify({
            mode: input.mode,
            master: { title: input.title ?? "", content: input.content ?? "", tags: input.tags ?? [] },
            kind: input.kind ?? "dynamic",
            targetLang: input.targetLang,
            rawPrompt: input.rawPrompt,
            sourceUrl: input.sourceUrl,
            platforms: platformSpecs,
          }),
        },
      ],
    }),
    signal: AbortSignal.timeout(45_000),
  });

  if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const text = data.choices?.[0]?.message?.content ?? "";
  return JSON.parse(text) as {
    variants?: Record<string, Variant & { comments?: string[] }>;
    hooks?: string[];
    plan?: DraftPlanOutline;
    visualPrompt?: string;
    captionPrompt?: string;
  };
}

export async function repurposeWithAI(input: RepurposeWithAIInput): Promise<RepurposeWithAIResult> {
  const platforms =
    Array.isArray(input.platforms) && input.platforms.length > 0
      ? [...new Set(input.platforms.map((p) => String(p || "").trim()).filter(Boolean))]
      : ["DYNAMIC_REDNOTE", "DYNAMIC_X"];

  const sourceUrlMeta = input.mode === "plan_draft" ? parseSourceUrlMetadata(input.sourceUrl) : undefined;
  const mediaMetadata =
    input.mode === "plan_draft" && input.mediaPath?.trim()
      ? await extractPlanDraftMediaMetadata(input.mediaPath.trim(), {
          extractThumbnail: input.extractThumbnail,
          thumbnailOutputPath: input.thumbnailOutputPath,
        })
      : undefined;

  let effectiveMediaMeta: MediaConstraintMeta | undefined = input.mediaMeta ? { ...input.mediaMeta } : undefined;
  if (mediaMetadata?.ok) {
    effectiveMediaMeta = {
      count: effectiveMediaMeta?.count ?? 1,
      isVideo: effectiveMediaMeta?.isVideo ?? mediaMetadata.mediaKind === "video",
      ...(effectiveMediaMeta?.durationSec !== undefined
        ? { durationSec: effectiveMediaMeta.durationSec }
        : mediaMetadata.durationSec !== undefined
          ? { durationSec: mediaMetadata.durationSec }
          : {}),
      ...(effectiveMediaMeta?.aspectRatio !== undefined
        ? { aspectRatio: effectiveMediaMeta.aspectRatio }
        : mediaMetadata.aspectRatio !== undefined
          ? { aspectRatio: mediaMetadata.aspectRatio }
          : {}),
    };
  }

  const effectiveLimits = calcEffectiveLimitsDetailed(platforms, effectiveMediaMeta);
  const voiceContext = resolveVoiceContext({
    groupId: input.groupId,
    presetId: input.voicePresetId,
    disableMemory: input.disableMemory,
  });
  const voiceAddendum = buildVoiceSystemAddendum({
    groupId: input.groupId,
    presetId: input.voicePresetId,
    disableMemory: input.disableMemory,
  });

  const defaultRatio =
    input.coverAspectRatio ||
    (effectiveMediaMeta?.isVideo && effectiveMediaMeta.aspectRatio && effectiveMediaMeta.aspectRatio < 0.8
      ? "9:16"
      : platforms.some((p) => resolvePlatformSettingsKey(p) === "rednote")
        ? "3:4"
        : "16:9");
  const coverSpec = solveCoverDimensions(defaultRatio, input.coverTier ?? "1K");
  const coverDimensions = solveCoverDimensionsByPlatform(
    platforms,
    effectiveMediaMeta,
    input.coverTier ?? "1K",
    input.coverAspectRatio,
  );

  const topicSeed =
    input.title?.trim() ||
    sourceUrlMeta?.inferredTitle ||
    (mediaMetadata ? humanizeSlugToken(basename(mediaMetadata.mediaPath, extname(mediaMetadata.mediaPath))) : "") ||
    "creator post";
  const orientationCue =
    effectiveMediaMeta?.aspectRatio && effectiveMediaMeta.aspectRatio < 0.85
      ? "vertical 9:16 focal composition"
      : "balanced wide focal composition";
  const defaultPromptSeed =
    input.rawPrompt?.trim() ||
    [
      `Visual: clean minimalist cover for ${topicSeed}, ${orientationCue}, studio lighting, high contrast, no text, no watermark. Negative prompt: blurry, cluttered text, watermark`,
      `Caption: concise practitioner copy for ${topicSeed} tailored to ${platforms.join(", ")}, clear CTA in first comment`,
    ]
      .filter(Boolean)
      .join("\n");
  let prompts = splitVisualAndCaptionPrompts(defaultPromptSeed);
  const enrichmentCtx: PlanDraftEnrichmentContext = {
    effectiveLimits,
    prompts,
    coverDimensions,
    ...(sourceUrlMeta ? { sourceUrlMeta } : {}),
    ...(mediaMetadata ? { mediaMetadata } : {}),
  };

  const llmCfg = input.llmConfigOverride !== undefined ? input.llmConfigOverride : loadLlmConfig();

  if (llmCfg?.baseUrl && llmCfg.model) {
    try {
      const llmOut = await callRepurposeLlm(llmCfg, input, platforms, voiceAddendum, effectiveLimits);
      if (llmOut.visualPrompt || llmOut.captionPrompt) {
        const nextVisual = stripPatterns(llmOut.visualPrompt || prompts.visualPrompt, CAPTION_DIRECTIVE_PATTERNS);
        const nextCaption = stripPatterns(llmOut.captionPrompt || prompts.captionPrompt, VISUAL_DIRECTIVE_PATTERNS);
        prompts = {
          ...prompts,
          visualPrompt: nextVisual,
          captionPrompt: nextCaption,
          validation: validateDecoupledPrompts(nextVisual, nextCaption),
        };
        enrichmentCtx.prompts = prompts;
      }

      const fallback = buildDeterministicVariants(
        { ...input, mediaMeta: effectiveMediaMeta },
        platforms,
        voiceContext,
        enrichmentCtx,
      );
      const mergedVariants: Record<string, RepurposedPlatformVariant> = {};

      for (const platform of platforms) {
        const settings = getPlatformIntegrationSettings(platform);
        const profile = resolvePlatformProfile(platform, settings.canonicalPlatformId);
        const rawVar = llmOut.variants?.[platform];
        if (rawVar && (rawVar.content || rawVar.title)) {
          const cleanedTitle = removeForbiddenWords(
            String(rawVar.title ?? input.title ?? topicSeed),
            voiceContext.forbiddenWords,
          );
          const cleanedContent = removeForbiddenWords(
            String(rawVar.content ?? input.content ?? ""),
            voiceContext.forbiddenWords,
          );
          const adapted = ruleAdapt({ ...rawVar, title: cleanedTitle, content: cleanedContent }, profile);
          if (profile.titleNoPunctuation) {
            adapted.title = sanitizeWeixinChannelShortTitle(adapted.title || cleanedContent, {
              enforceMinLength: true,
              fallbackText: cleanedContent,
              maxChars: profile.titleMax ?? 16,
            });
          }
          if (voiceContext.defaultFirstComment && !adapted.firstComment) {
            adapted.firstComment = voiceContext.defaultFirstComment;
          }
          const lintIssues = lint(adapted, profile, effectiveMediaMeta?.count ?? 0, {
            kind: input.kind ?? (mediaMetadata?.mediaKind === "video" ? "video" : undefined),
            videoCount: effectiveMediaMeta?.isVideo ? 1 : 0,
          });
          mergedVariants[platform] = {
            ...adapted,
            platform,
            platformKey: settings.platformKey,
            lang: input.mode === "translate" && input.targetLang ? input.targetLang : profile.lang,
            ...(Array.isArray(rawVar.comments) && rawVar.comments.length > 0 ? { comments: rawVar.comments } : {}),
            lintIssues,
          };
        } else {
          mergedVariants[platform] = fallback.variants[platform];
        }
      }

      const llmPlan = llmOut.plan;
      const llmPlanTags = llmPlan?.tags;
      const mergedPlan: DraftPlanOutline | undefined =
        input.mode === "plan_draft" && fallback.plan
          ? {
              ...fallback.plan,
              ...(llmPlan ?? {}),
              compatiblePlatforms: effectiveLimits.compatiblePlatforms,
              coverDimensions,
              visualPrompt: prompts.visualPrompt,
              captionPrompt: prompts.captionPrompt,
              ...(sourceUrlMeta ? { sourceUrlMeta } : {}),
              ...(mediaMetadata ? { mediaMetadata } : {}),
              draft: {
                title: llmPlan?.headline || fallback.plan.title,
                body: llmPlan?.body || fallback.plan.body,
                tags: Array.isArray(llmPlanTags) && llmPlanTags.length > 0 ? llmPlanTags : fallback.plan.tags,
                firstComment: llmPlan?.firstComment || fallback.plan.firstComment,
                visualPrompt: prompts.visualPrompt,
                negativePrompt: prompts.negativePrompt,
                captionPrompt: prompts.captionPrompt,
              },
            }
          : (llmPlan ?? fallback.plan);

      return {
        ok: true,
        mode: input.mode,
        executionMode: "ai",
        voiceAddendum,
        ...(voiceContext.preset?.id ? { voicePresetId: voiceContext.preset.id } : {}),
        effectiveLimits,
        compatiblePlatforms: effectiveLimits.compatiblePlatforms,
        prompts,
        coverSpec,
        variants: mergedVariants,
        ...(Array.isArray(llmOut.hooks) && llmOut.hooks.length > 0
          ? { hooks: llmOut.hooks }
          : fallback.hooks
            ? { hooks: fallback.hooks }
            : {}),
        ...(mergedPlan ? { plan: mergedPlan } : {}),
      };
    } catch (err) {
      const fallback = buildDeterministicVariants(
        { ...input, mediaMeta: effectiveMediaMeta },
        platforms,
        voiceContext,
        enrichmentCtx,
      );
      return {
        ok: true,
        mode: input.mode,
        executionMode: "rule_fallback",
        fallbackReason: err instanceof Error ? err.message : "llm_request_failed",
        voiceAddendum,
        ...(voiceContext.preset?.id ? { voicePresetId: voiceContext.preset.id } : {}),
        effectiveLimits,
        compatiblePlatforms: effectiveLimits.compatiblePlatforms,
        prompts,
        coverSpec,
        variants: fallback.variants,
        ...(fallback.hooks ? { hooks: fallback.hooks } : {}),
        ...(fallback.plan ? { plan: fallback.plan } : {}),
        ...(fallback.translationNote ? { translationNote: fallback.translationNote } : {}),
      };
    }
  }

  const fallback = buildDeterministicVariants(
    { ...input, mediaMeta: effectiveMediaMeta },
    platforms,
    voiceContext,
    enrichmentCtx,
  );
  return {
    ok: true,
    mode: input.mode,
    executionMode: "rule_fallback",
    fallbackReason: "llm_not_configured",
    voiceAddendum,
    ...(voiceContext.preset?.id ? { voicePresetId: voiceContext.preset.id } : {}),
    effectiveLimits,
    compatiblePlatforms: effectiveLimits.compatiblePlatforms,
    prompts,
    coverSpec,
    variants: fallback.variants,
    ...(fallback.hooks ? { hooks: fallback.hooks } : {}),
    ...(fallback.plan ? { plan: fallback.plan } : {}),
    ...(fallback.translationNote ? { translationNote: fallback.translationNote } : {}),
  };
}

// ---------- SRT Subtitle Formatting & Safe Audio-to-SRT Pipeline ----------

export function formatSrtTimestamp(sec: number): string {
  const safeSec = Number.isFinite(sec) && sec > 0 ? sec : 0;
  const totalMs = Math.round(safeSec * 1000);
  const hours = Math.floor(totalMs / 3_600_000);
  const remAfterHours = totalMs % 3_600_000;
  const minutes = Math.floor(remAfterHours / 60_000);
  const remAfterMinutes = remAfterHours % 60_000;
  const seconds = Math.floor(remAfterMinutes / 1000);
  const ms = remAfterMinutes % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

export function entriesToSrt(entries: SrtEntry[]): string {
  const normalized = (entries ?? [])
    .map((e) => ({
      startSec: Number.isFinite(e.startSec) && e.startSec >= 0 ? e.startSec : 0,
      endSec: Number.isFinite(e.endSec) ? e.endSec : 0,
      text: String(e.text || "").trim(),
    }))
    .filter((e) => e.text.length > 0)
    .map((e) => ({
      ...e,
      endSec: e.endSec > e.startSec ? e.endSec : e.startSec + 1,
    }))
    .sort((a, b) => a.startSec - b.startSec);

  return normalized
    .map((e, idx) => `${idx + 1}\n${formatSrtTimestamp(e.startSec)} --> ${formatSrtTimestamp(e.endSec)}\n${e.text}`)
    .join("\n\n");
}

async function isFfmpegAvailable(): Promise<boolean> {
  try {
    await execFileAsync("ffmpeg", ["-version"], { timeout: 3000, maxBuffer: 64 * 1024 });
    return true;
  } catch {
    return false;
  }
}

export async function generateSrtSubtitles(mediaPath: string, opts?: GenerateSrtOptions): Promise<GenerateSrtResult> {
  const rawPath = String(mediaPath || "").trim();
  if (!rawPath || rawPath.includes("\0") || /^(?:https?:|data:|blob:)/i.test(rawPath)) {
    return { ok: false, reason: "invalid_path", message: "A valid local audio/video file path is required." };
  }

  const resolvedMedia = isAbsolute(rawPath) ? resolve(rawPath) : resolve(process.cwd(), rawPath);
  if (opts?.allowedRootDir) {
    const root = resolve(opts.allowedRootDir);
    if (resolvedMedia !== root && !resolvedMedia.startsWith(`${root}/`)) {
      return {
        ok: false,
        reason: "path_outside_root",
        message: "Media path is outside the allowed workspace root directory.",
      };
    }
  }

  if (!existsSync(resolvedMedia)) {
    return { ok: false, reason: "file_not_found", message: `Media file does not exist: ${resolvedMedia}` };
  }
  const st = statSync(resolvedMedia);
  if (!st.isFile() || st.size <= 0) {
    return { ok: false, reason: "invalid_path", message: "Media path must point to a non-empty regular file." };
  }
  if (st.size > MAX_SRT_SOURCE_BYTES) {
    return { ok: false, reason: "file_too_large", message: "Media file exceeds 2 GiB safety limit." };
  }
  const ext = extname(resolvedMedia).toLowerCase();
  if (!SRT_ALLOWED_EXTENSIONS.has(ext)) {
    return { ok: false, reason: "unsupported_media", message: `Unsupported media extension "${ext}" for subtitles.` };
  }

  const hasFfmpeg = await isFfmpegAvailable();
  if (!hasFfmpeg) {
    return {
      ok: false,
      reason: "ffmpeg_unavailable",
      message: "Local ffmpeg binary is not installed or not on PATH; cannot extract mono AAC audio.",
    };
  }

  const tmpDir = join(resolvePostPilotHome(), "tmp-srt");
  await mkdir(tmpDir, { recursive: true, mode: 0o700 });
  const aacPath = join(tmpDir, `srt_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}.m4a`);

  try {
    try {
      await execFileAsync(
        "ffmpeg",
        ["-y", "-i", resolvedMedia, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "aac", "-b:a", "64k", aacPath],
        { timeout: 60_000, maxBuffer: 512 * 1024 },
      );
    } catch {
      return {
        ok: false,
        reason: "audio_extract_failed",
        message: "ffmpeg failed to extract a mono AAC audio track (media may have no audio stream).",
      };
    }

    if (!existsSync(aacPath) || statSync(aacPath).size <= 0) {
      return {
        ok: false,
        reason: "audio_extract_failed",
        message: "Extracted mono AAC audio file is empty.",
      };
    }

    const extractedAudioBytes = statSync(aacPath).size;
    const llmCfg = opts?.llmConfigOverride !== undefined ? opts.llmConfigOverride : loadLlmConfig();
    if (!llmCfg || !llmCfg.baseUrl || !llmCfg.model) {
      return {
        ok: false,
        reason: "llm_not_configured",
        extractedAudioBytes,
        message:
          "Audio extracted cleanly, but no multimodal LLM is configured (set POSTPILOT_LLM_BASE_URL/API_KEY/MODEL or llm-config.json).",
      };
    }

    if (extractedAudioBytes > MAX_SRT_AUDIO_BYTES) {
      return {
        ok: false,
        reason: "audio_payload_too_large",
        extractedAudioBytes,
        message: `Extracted mono AAC audio (${(extractedAudioBytes / (1024 * 1024)).toFixed(1)} MiB) exceeds 20 MiB inline request limit.`,
      };
    }

    const audioBase64 = (await readFile(aacPath)).toString("base64");
    const url = `${llmCfg.baseUrl.replace(/\/$/, "")}/chat/completions`;
    const langHint = opts?.language ? `Language hint: ${opts.language}.` : "Auto-detect spoken language.";

    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(llmCfg.apiKey ? { authorization: `Bearer ${llmCfg.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: llmCfg.model,
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content: `Transcribe the spoken audio accurately into concise subtitle cues. ${langHint} Return ONLY JSON: {"entries":[{"startSec":0.0,"endSec":2.5,"text":"..."}]}`,
          },
          {
            role: "user",
            content: [
              { type: "text", text: "Transcribe this audio into timestamped SRT entries." },
              { type: "input_audio", input_audio: { data: audioBase64, format: "m4a" } },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(90_000),
    });

    if (!res.ok) {
      return {
        ok: false,
        reason: "llm_transcription_failed",
        extractedAudioBytes,
        model: llmCfg.model,
        message: `Multimodal LLM returned HTTP ${res.status}.`,
      };
    }

    const payload = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const text = payload.choices?.[0]?.message?.content ?? "";
    const parsed = JSON.parse(text) as { entries?: SrtEntry[] };
    if (!Array.isArray(parsed.entries) || parsed.entries.length === 0) {
      return {
        ok: false,
        reason: "llm_transcription_failed",
        extractedAudioBytes,
        model: llmCfg.model,
        message: "Multimodal LLM response contained no valid subtitle entries.",
      };
    }

    const srt = entriesToSrt(parsed.entries);
    let outputSrtPath: string | undefined;
    if (opts?.outputSrtPath?.trim()) {
      const target = isAbsolute(opts.outputSrtPath.trim())
        ? resolve(opts.outputSrtPath.trim())
        : resolve(process.cwd(), opts.outputSrtPath.trim());
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      const tmp = `${target}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
      writeFileSync(tmp, `${srt}\n`, { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, target);
      outputSrtPath = target;
    }

    return {
      ok: true,
      entries: parsed.entries,
      srt,
      ...(outputSrtPath ? { outputSrtPath } : {}),
      extractedAudioBytes,
      model: llmCfg.model,
    };
  } catch (err) {
    return {
      ok: false,
      reason: "llm_transcription_failed",
      message: err instanceof Error ? err.message : "Subtitle generation failed.",
    };
  } finally {
    if (!opts?.keepExtractedAudio) {
      await unlink(aacPath).catch(() => {});
    }
  }
}
