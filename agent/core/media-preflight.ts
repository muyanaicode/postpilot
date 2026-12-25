// Reusable Media Preflight Validator for PostPilot (D-043 product capability).
// Validates local media existence, readability, non-zero size, size limits, allowed extension,
// magic-byte MIME signature, extension/MIME agreement, image/video dimensions, and video duration
// BEFORE dispatching jobs to browser tabs or spending retry attempts.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { access, mkdir, open, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type MediaKind = "video" | "image" | "audio";

export type MediaPreflightIssueCode =
  | "media_required_missing"
  | "media_file_missing"
  | "media_not_a_file"
  | "media_unreadable"
  | "media_empty_file"
  | "media_unsupported_extension"
  | "media_unsupported_mime"
  | "media_mime_mismatch"
  | "media_corrupt_header"
  | "media_zero_dimensions"
  | "media_invalid_duration"
  | "media_payload_too_large"
  | "media_duration_exceeded"
  | "media_duration_too_short"
  | "media_aspect_ratio_out_of_range"
  | "media_image_format_requires_jpeg"
  | "media_image_count_out_of_range"
  | "media_missing_recommended_cover";

export interface PublishValidationIssue {
  code: string;
  severity: "error" | "warning";
  field: string;
  path?: string;
  messageZh: string;
  messageEn: string;
  fixHintZh: string;
  fixHintEn: string;
}

export interface ResolvedPlatformMediaRules {
  platform: string;
  mediaMode: string;
  requiresMedia: boolean;
  supportsImages: boolean;
  supportsVideo: boolean;
  minImages: number;
  maxImages: number;
  minVideoDurationSec?: number;
  maxVideoDurationSec: number;
  maxImageBytes: number;
  maxVideoBytes: number;
  acceptedImageMimes: string[];
  acceptedVideoMimes: string[];
  requiresJpegImages: boolean;
  minAspectRatio?: number;
  maxAspectRatio?: number;
  aspectRatioLabel?: string;
  notesZh: string;
  notesEn: string;
}

export interface MediaPreflightIssue {
  code: MediaPreflightIssueCode;
  severity: "error" | "warning";
  field: string;
  path?: string;
  message: string;
  mediaKind?: MediaKind;
  mimeType?: string;
  sizeBytes?: number;
  limitBytes?: number;
  width?: number;
  height?: number;
  durationSec?: number;
  maxDurationSec?: number;
}

export interface MediaFilePreflightResult {
  ok: boolean;
  field: string;
  path: string;
  mediaKind: MediaKind;
  sizeBytes?: number;
  extension?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  durationSec?: number;
  probeSource?: "header" | "ffprobe";
  errors: MediaPreflightIssue[];
  warnings: MediaPreflightIssue[];
}

export interface MediaPreflightPayload {
  videoPath?: string;
  coverPath?: string;
  verticalCoverPath?: string;
  horizontalCoverPath?: string;
  audioPath?: string;
  imagePaths?: string[];
}

export interface MediaPreflightOptions {
  maxBytesByKind?: Partial<Record<MediaKind, number>>;
  maxDurationSec?: number;
  requireMoovAtom?: boolean;
  probeFfprobe?: boolean;
}

export interface JobMediaPreflightResult {
  ok: boolean;
  platform: string;
  contentType: string;
  checkedFiles: MediaFilePreflightResult[];
  errors: MediaPreflightIssue[];
  warnings: MediaPreflightIssue[];
  issues: PublishValidationIssue[];
  resolvedRules?: ResolvedPlatformMediaRules;
  summary: string;
}

const MIB = 1024 * 1024;

export const DEFAULT_MAX_BYTES_BY_KIND: Record<MediaKind, number> = {
  image: 20 * MIB,
  video: 500 * MIB,
  audio: 200 * MIB,
};

export const DEFAULT_MAX_DURATION_SEC = 3600;

export const PLATFORM_MEDIA_MAX_BYTES: Partial<Record<string, Partial<Record<MediaKind, number>>>> = {
  VIDEO_ZHIHU: { video: 500 * MIB, image: 20 * MIB },
  VIDEO_KUAISHOU: { video: 500 * MIB, image: 20 * MIB },
  VIDEO_BILIBILI: { video: 4096 * MIB, image: 20 * MIB },
  VIDEO_DOUYIN: { video: 2048 * MIB, image: 20 * MIB },
  VIDEO_REDNOTE: { video: 2048 * MIB, image: 20 * MIB },
  VIDEO_WEIXINCHANNEL: { video: 2048 * MIB, image: 20 * MIB },
  VIDEO_YOUTUBE: { video: 4096 * MIB, image: 20 * MIB },
  VIDEO_TIKTOK: { video: 287 * MIB, image: 20 * MIB },
  DYNAMIC_TIKTOK: { image: 20 * MIB },
  VIDEO_X: { video: 512 * MIB, image: 5 * MIB },
  DYNAMIC_X: { image: 5 * MIB, video: 512 * MIB },
  DYNAMIC_INSTAGRAM: { image: 8 * MIB, video: 1024 * MIB },
  VIDEO_INSTAGRAM: { image: 8 * MIB, video: 1024 * MIB },
  DYNAMIC_THREADS: { image: 8 * MIB, video: 1024 * MIB },
  DYNAMIC_PINTEREST: { image: 20 * MIB, video: 2048 * MIB },
  DYNAMIC_FACEBOOK: { image: 10 * MIB, video: 4096 * MIB },
};

export const PLATFORM_VIDEO_MAX_DURATION_SEC: Partial<Record<string, number>> = {
  VIDEO_X: 140,
  VIDEO_TIKTOK: 600,
  VIDEO_WEIXINCHANNEL: 3600,
  VIDEO_KUAISHOU: 900,
  VIDEO_BILIBILI: 10 * 3600,
  VIDEO_YOUTUBE: 12 * 3600,
  VIDEO_INSTAGRAM: 900,
  DYNAMIC_INSTAGRAM: 900,
  DYNAMIC_THREADS: 300,
  DYNAMIC_PINTEREST: 300,
  DYNAMIC_FACEBOOK: 240 * 60,
};

export function resolveMediaRules(platform: string, mediaMode?: string): ResolvedPlatformMediaRules {
  const normPlatform = String(platform || "")
    .trim()
    .toUpperCase();
  const rawMode = String(mediaMode || "")
    .trim()
    .toUpperCase();
  const baseKey = normPlatform.replace(/^(?:VIDEO|DYNAMIC|ARTICLE|PODCAST)_/, "");

  // Instagram: IMAGE / CAROUSEL (0.8..1.91 JPG-only) vs REELS (3..900s) vs STORIES (3..60s)
  if (baseKey === "INSTAGRAM" || normPlatform === "IG") {
    const mode =
      rawMode === "REELS" || rawMode === "REEL"
        ? "REELS"
        : rawMode === "STORIES" || rawMode === "STORY"
          ? "STORIES"
          : rawMode === "CAROUSEL"
            ? "CAROUSEL"
            : rawMode === "IMAGE" || rawMode === "POST"
              ? "IMAGE"
              : normPlatform === "VIDEO_INSTAGRAM"
                ? "REELS"
                : "IMAGE";
    if (mode === "REELS") {
      return {
        platform: normPlatform || "VIDEO_INSTAGRAM",
        mediaMode: "REELS",
        requiresMedia: true,
        supportsImages: false,
        supportsVideo: true,
        minImages: 0,
        maxImages: 0,
        minVideoDurationSec: 3,
        maxVideoDurationSec: 900,
        maxImageBytes: 8 * MIB,
        maxVideoBytes: 1024 * MIB,
        acceptedImageMimes: ["image/jpeg"],
        acceptedVideoMimes: ["video/mp4", "video/quicktime"],
        requiresJpegImages: true,
        minAspectRatio: 0.5,
        maxAspectRatio: 1.91,
        aspectRatioLabel: "9:16 (recommended)",
        notesZh: "Instagram Reels 需 MP4/MOV 视频，时长 3–900 秒（推荐 9:16 竖屏）。",
        notesEn: "Instagram Reels require MP4/MOV video between 3s and 900s (9:16 recommended).",
      };
    }
    if (mode === "STORIES") {
      return {
        platform: normPlatform || "DYNAMIC_INSTAGRAM",
        mediaMode: "STORIES",
        requiresMedia: true,
        supportsImages: true,
        supportsVideo: true,
        minImages: 0,
        maxImages: 1,
        minVideoDurationSec: 3,
        maxVideoDurationSec: 60,
        maxImageBytes: 8 * MIB,
        maxVideoBytes: 100 * MIB,
        acceptedImageMimes: ["image/jpeg"],
        acceptedVideoMimes: ["video/mp4", "video/quicktime"],
        requiresJpegImages: true,
        minAspectRatio: 0.5,
        maxAspectRatio: 1.91,
        aspectRatioLabel: "9:16 (Stories)",
        notesZh: "Instagram Stories 视频限 3–60 秒，图片仅支持 JPEG 格式。",
        notesEn: "Instagram Stories support 3–60s video or single JPEG image.",
      };
    }
    const isCarousel = mode === "CAROUSEL";
    return {
      platform: normPlatform || "DYNAMIC_INSTAGRAM",
      mediaMode: mode,
      requiresMedia: true,
      supportsImages: true,
      supportsVideo: isCarousel,
      minImages: isCarousel ? 2 : 1,
      maxImages: isCarousel ? 10 : 1,
      maxVideoDurationSec: 60,
      maxImageBytes: 8 * MIB,
      maxVideoBytes: 100 * MIB,
      acceptedImageMimes: ["image/jpeg"],
      acceptedVideoMimes: ["video/mp4", "video/quicktime"],
      requiresJpegImages: true,
      minAspectRatio: 0.8,
      maxAspectRatio: 1.91,
      aspectRatioLabel: "4:5 (0.8) to 1.91:1",
      notesZh: isCarousel
        ? "Instagram 轮播支持 2–10 张 JPEG 图片，宽高比须在 0.8（4:5）至 1.91 之间。"
        : "Instagram 图文仅支持 JPEG 格式，宽高比须在 0.8（4:5）至 1.91 之间。",
      notesEn: isCarousel
        ? "Instagram Carousel supports 2–10 JPEG images with aspect ratio 0.8 (4:5) to 1.91."
        : "Instagram Feed Photo requires JPEG format with aspect ratio 0.8 (4:5) to 1.91.",
    };
  }

  // TikTok: PHOTO (2..35 images) vs VIDEO (<= 10m / 600s)
  if (baseKey === "TIKTOK" || normPlatform === "TT") {
    const isPhoto = rawMode === "PHOTO" || rawMode === "IMAGE" || normPlatform === "DYNAMIC_TIKTOK";
    if (isPhoto) {
      return {
        platform: normPlatform || "DYNAMIC_TIKTOK",
        mediaMode: "PHOTO",
        requiresMedia: true,
        supportsImages: true,
        supportsVideo: false,
        minImages: 2,
        maxImages: 35,
        maxVideoDurationSec: 600,
        maxImageBytes: 20 * MIB,
        maxVideoBytes: 287 * MIB,
        acceptedImageMimes: ["image/jpeg", "image/webp"],
        acceptedVideoMimes: ["video/mp4", "video/quicktime"],
        requiresJpegImages: false,
        notesZh: "TikTok 图文模式需 2–35 张 JPG/WebP 图片。",
        notesEn: "TikTok Photo Mode requires 2–35 JPEG/WebP images.",
      };
    }
    return {
      platform: normPlatform || "VIDEO_TIKTOK",
      mediaMode: "VIDEO",
      requiresMedia: true,
      supportsImages: false,
      supportsVideo: true,
      minImages: 0,
      maxImages: 0,
      minVideoDurationSec: 1,
      maxVideoDurationSec: 600,
      maxImageBytes: 20 * MIB,
      maxVideoBytes: 287 * MIB,
      acceptedImageMimes: ["image/jpeg", "image/png", "image/webp"],
      acceptedVideoMimes: ["video/mp4", "video/quicktime", "video/webm"],
      requiresJpegImages: false,
      notesZh: "TikTok 视频上限 10 分钟（600 秒）且文件不超过 287 MiB。",
      notesEn: "TikTok video limit is 10 minutes (600s) and 287 MiB.",
    };
  }

  // Threads: <= 10 images / <= 5m video
  if (baseKey === "THREADS") {
    return {
      platform: normPlatform || "DYNAMIC_THREADS",
      mediaMode: rawMode || "MIXED",
      requiresMedia: false,
      supportsImages: true,
      supportsVideo: true,
      minImages: 0,
      maxImages: 10,
      maxVideoDurationSec: 300,
      maxImageBytes: 8 * MIB,
      maxVideoBytes: 1024 * MIB,
      acceptedImageMimes: ["image/jpeg", "image/png"],
      acceptedVideoMimes: ["video/mp4", "video/quicktime"],
      requiresJpegImages: false,
      notesZh: "Threads 支持最多 10 张图或 5 分钟（300 秒）以内视频。",
      notesEn: "Threads supports up to 10 images or video up to 5 minutes (300s).",
    };
  }

  // Pinterest: <= 5m video, image required
  if (baseKey === "PINTEREST" || normPlatform === "PIN") {
    return {
      platform: normPlatform || "DYNAMIC_PINTEREST",
      mediaMode: rawMode || "PIN",
      requiresMedia: true,
      supportsImages: true,
      supportsVideo: true,
      minImages: 1,
      maxImages: 5,
      minVideoDurationSec: 4,
      maxVideoDurationSec: 300,
      maxImageBytes: 20 * MIB,
      maxVideoBytes: 2048 * MIB,
      acceptedImageMimes: ["image/jpeg", "image/png", "image/webp"],
      acceptedVideoMimes: ["video/mp4", "video/quicktime"],
      requiresJpegImages: false,
      notesZh: "Pinterest Pin 需附图或 4 秒–5 分钟（300 秒）视频，推荐 2:3 竖图。",
      notesEn: "Pinterest Pins require an image or 4s–5m (300s) video (2:3 vertical recommended).",
    };
  }

  // X
  if (baseKey === "X" || baseKey === "TWITTER") {
    return {
      platform: normPlatform || "DYNAMIC_X",
      mediaMode: rawMode || (normPlatform === "VIDEO_X" ? "VIDEO" : "POST"),
      requiresMedia: normPlatform === "VIDEO_X",
      supportsImages: true,
      supportsVideo: true,
      minImages: 0,
      maxImages: 4,
      maxVideoDurationSec: 140,
      maxImageBytes: 5 * MIB,
      maxVideoBytes: 512 * MIB,
      acceptedImageMimes: ["image/jpeg", "image/png", "image/webp", "image/gif"],
      acceptedVideoMimes: ["video/mp4", "video/quicktime"],
      requiresJpegImages: false,
      notesZh: "X 单条最多 4 张图（每张 ≤5 MiB），标准账号视频限 140 秒。",
      notesEn: "X supports up to 4 images (<=5 MiB each) and videos up to 140s on standard accounts.",
    };
  }

  // Facebook
  if (baseKey === "FACEBOOK" || normPlatform === "FB") {
    return {
      platform: normPlatform || "DYNAMIC_FACEBOOK",
      mediaMode: rawMode || "FEED",
      requiresMedia: false,
      supportsImages: true,
      supportsVideo: true,
      minImages: 0,
      maxImages: 10,
      maxVideoDurationSec: 240 * 60,
      maxImageBytes: 10 * MIB,
      maxVideoBytes: 4096 * MIB,
      acceptedImageMimes: ["image/jpeg", "image/png", "image/webp", "image/gif"],
      acceptedVideoMimes: ["video/mp4", "video/quicktime"],
      requiresJpegImages: false,
      notesZh: "Facebook 主页支持纯文字、多图（最多 10 张）与长视频。",
      notesEn: "Facebook Pages support text, multi-photo (up to 10), and video posts.",
    };
  }

  // YouTube
  if (baseKey === "YOUTUBE" || normPlatform === "YT") {
    return {
      platform: normPlatform || "VIDEO_YOUTUBE",
      mediaMode: rawMode || "VIDEO",
      requiresMedia: true,
      supportsImages: false,
      supportsVideo: true,
      minImages: 0,
      maxImages: 1,
      maxVideoDurationSec: 12 * 3600,
      maxImageBytes: 2 * MIB,
      maxVideoBytes: 4096 * MIB,
      acceptedImageMimes: ["image/jpeg", "image/png"],
      acceptedVideoMimes: ["video/mp4", "video/quicktime", "video/webm"],
      requiresJpegImages: false,
      notesZh: "YouTube 需上传视频文件，自定义封面限 2 MiB（推荐 1280×720）。",
      notesEn: "YouTube requires a video file; custom thumbnails max 2 MiB (1280x720 recommended).",
    };
  }

  // Generic / CN fallback grounded in PLATFORM_MEDIA_MAX_BYTES & PLATFORM_VIDEO_MAX_DURATION_SEC
  const platBytes = PLATFORM_MEDIA_MAX_BYTES[normPlatform] ?? {};
  const maxImageBytes = platBytes.image ?? DEFAULT_MAX_BYTES_BY_KIND.image;
  const maxVideoBytes = platBytes.video ?? DEFAULT_MAX_BYTES_BY_KIND.video;
  const maxVideoDurationSec = PLATFORM_VIDEO_MAX_DURATION_SEC[normPlatform] ?? DEFAULT_MAX_DURATION_SEC;
  const isVideo = normPlatform.startsWith("VIDEO_");
  const maxImagesByKey: Record<string, number> = {
    DOUYIN: 35,
    REDNOTE: 18,
    KUAISHOU: 31,
    WEIXIN: 20,
    BILIBILI: 9,
    WEIXINCHANNEL: 9,
    ZHIHU: 9,
    WEIBO: 9,
    LINKEDIN: 9,
  };
  const maxImages = maxImagesByKey[baseKey] ?? 9;
  const requiresMedia = isVideo || MEDIA_REQUIRED_DYNAMIC_PLATFORMS.has(normPlatform);
  return {
    platform: normPlatform || "DEFAULT",
    mediaMode: rawMode || (isVideo ? "VIDEO" : "POST"),
    requiresMedia,
    supportsImages: !isVideo || maxImages > 0,
    supportsVideo: true,
    minImages: requiresMedia && !isVideo ? 1 : 0,
    maxImages,
    maxVideoDurationSec,
    maxImageBytes,
    maxVideoBytes,
    acceptedImageMimes: ["image/jpeg", "image/png", "image/webp"],
    acceptedVideoMimes: ["video/mp4", "video/quicktime"],
    requiresJpegImages: false,
    notesZh: `单图上限 ${(maxImageBytes / MIB).toFixed(0)} MiB，视频上限 ${(maxVideoBytes / MIB).toFixed(0)} MiB / ${maxVideoDurationSec} 秒。`,
    notesEn: `Max image ${(maxImageBytes / MIB).toFixed(0)} MiB; max video ${(maxVideoBytes / MIB).toFixed(0)} MiB / ${maxVideoDurationSec}s.`,
  };
}

export function toPublishValidationIssue(issue: MediaPreflightIssue, platform?: string): PublishValidationIssue {
  const platLabel = platform || "当前平台";
  const platEn = platform || "this platform";
  switch (issue.code) {
    case "media_required_missing":
      return {
        code: issue.code,
        severity: issue.severity,
        field: issue.field,
        ...(issue.path ? { path: issue.path } : {}),
        messageZh: `${platLabel} 发布必须附带媒体素材（${issue.field} 为空）。`,
        messageEn: `${platEn} requires a media attachment (${issue.field} is missing).`,
        fixHintZh: "请先添加对应的视频、音频或图片文件后再发布。",
        fixHintEn: "Attach the required video, audio, or image file before publishing.",
      };
    case "media_file_missing":
      return {
        code: issue.code,
        severity: issue.severity,
        field: issue.field,
        ...(issue.path ? { path: issue.path } : {}),
        messageZh: `找不到本地素材文件：${issue.path || issue.field}。`,
        messageEn: `Local media file not found: ${issue.path || issue.field}.`,
        fixHintZh: "请确认文件未被移动或删除，然后重新选择素材。",
        fixHintEn: "Verify the file still exists on disk and re-select it.",
      };
    case "media_empty_file":
      return {
        code: issue.code,
        severity: issue.severity,
        field: issue.field,
        ...(issue.path ? { path: issue.path } : {}),
        messageZh: `素材文件为空（0 字节）：${issue.field}。`,
        messageEn: `Media file is empty (0 bytes): ${issue.field}.`,
        fixHintZh: "请重新导出完整文件并替换该素材。",
        fixHintEn: "Re-export a non-empty media file and replace the attachment.",
      };
    case "media_payload_too_large": {
      const sizeStr = issue.sizeBytes ? `${(issue.sizeBytes / MIB).toFixed(1)} MiB` : "";
      const limitStr = issue.limitBytes ? `${(issue.limitBytes / MIB).toFixed(1)} MiB` : "";
      return {
        code: issue.code,
        severity: issue.severity,
        field: issue.field,
        ...(issue.path ? { path: issue.path } : {}),
        messageZh: `文件体积过大（${sizeStr}），超出 ${platLabel} 上限（${limitStr}）。`,
        messageEn: `File size (${sizeStr}) exceeds ${platEn} limit (${limitStr}).`,
        fixHintZh: "请压缩视频码率或图片尺寸后再上传。",
        fixHintEn: "Compress the video bitrate or image resolution to fit within the limit.",
      };
    }
    case "media_duration_exceeded":
      return {
        code: issue.code,
        severity: issue.severity,
        field: issue.field,
        ...(issue.path ? { path: issue.path } : {}),
        messageZh: `视频时长（${issue.durationSec?.toFixed(1) ?? "?"} 秒）超过 ${platLabel} 上限（${issue.maxDurationSec ?? "?"} 秒）。`,
        messageEn: `Video duration (${issue.durationSec?.toFixed(1) ?? "?"}s) exceeds ${platEn} limit (${issue.maxDurationSec ?? "?"}s).`,
        fixHintZh: "请裁剪视频时长，或仅投递到支持更长视频的平台。",
        fixHintEn: "Trim the video duration or publish only to platforms supporting longer videos.",
      };
    case "media_duration_too_short":
      return {
        code: issue.code,
        severity: issue.severity,
        field: issue.field,
        ...(issue.path ? { path: issue.path } : {}),
        messageZh: `视频时长过短（${issue.durationSec?.toFixed(1) ?? "?"} 秒），低于 ${platLabel} 最短要求。`,
        messageEn: `Video duration (${issue.durationSec?.toFixed(1) ?? "?"}s) is below ${platEn} minimum.`,
        fixHintZh: "请补充片段使视频满足最短时长要求。",
        fixHintEn: "Extend the clip so it meets the minimum duration requirement.",
      };
    case "media_aspect_ratio_out_of_range":
      return {
        code: issue.code,
        severity: issue.severity,
        field: issue.field,
        ...(issue.path ? { path: issue.path } : {}),
        messageZh: `图片宽高比（${issue.width ?? "?"}×${issue.height ?? "?"}）不符合 ${platLabel} 要求。`,
        messageEn: `Image aspect ratio (${issue.width ?? "?"}x${issue.height ?? "?"}) is outside ${platEn} allowed range.`,
        fixHintZh: "请使用封面裁剪工具调整为 4:5、1:1 或 1.91:1 后再发布。",
        fixHintEn: "Crop the image to 4:5 (0.8), 1:1, or 1.91:1 using the cover crop tool.",
      };
    case "media_image_format_requires_jpeg":
      return {
        code: issue.code,
        severity: issue.severity,
        field: issue.field,
        ...(issue.path ? { path: issue.path } : {}),
        messageZh: `${platLabel} 仅接受 JPEG 图片（当前为 ${issue.mimeType ?? "非 JPEG"}）。`,
        messageEn: `${platEn} requires JPEG images (got ${issue.mimeType ?? "non-JPEG"}).`,
        fixHintZh: "开启自动转码（adaptMediaForPlatform）或将图片导出为 .jpg 格式。",
        fixHintEn: "Enable automatic JPEG adaptation or convert the image to .jpg.",
      };
    case "media_image_count_out_of_range":
      return {
        code: issue.code,
        severity: issue.severity,
        field: issue.field,
        ...(issue.path ? { path: issue.path } : {}),
        messageZh: `图片数量不符合 ${platLabel} 当前发布模式要求。`,
        messageEn: `Image count is outside the allowed range for ${platEn} in this mode.`,
        fixHintZh: "请增减图片数量，或切换为单图/轮播/视频模式。",
        fixHintEn: "Add or remove images to match the mode limits, or switch media mode.",
      };
    case "media_missing_recommended_cover":
      return {
        code: issue.code,
        severity: issue.severity,
        field: issue.field,
        messageZh: `${platLabel} 未设置封面图，平台将自动截取视频帧。`,
        messageEn: `${platEn} has no cover image attached; the platform will auto-select a frame.`,
        fixHintZh: "建议在封面设计中截取高点击率关键帧或上传定制封面。",
        fixHintEn: "Pick a key video frame or upload a custom cover image for better click-through.",
      };
    case "media_mime_mismatch":
    case "media_unsupported_extension":
    case "media_unsupported_mime":
    case "media_corrupt_header":
      return {
        code: issue.code,
        severity: issue.severity,
        field: issue.field,
        ...(issue.path ? { path: issue.path } : {}),
        messageZh: `素材格式异常或已损坏（${issue.code}）：${issue.message}`,
        messageEn: `Invalid or corrupt media format (${issue.code}): ${issue.message}`,
        fixHintZh: "请用标准 MP4（H.264）或 JPG/PNG 格式重新导出该文件。",
        fixHintEn: "Re-export the file as standard MP4 (H.264) or JPG/PNG.",
      };
    default:
      return {
        code: issue.code,
        severity: issue.severity,
        field: issue.field,
        ...(issue.path ? { path: issue.path } : {}),
        messageZh: issue.message,
        messageEn: issue.message,
        fixHintZh: "请检查该素材文件权限与完整性后重试。",
        fixHintEn: "Verify file permissions and integrity, then retry.",
      };
  }
}

export const MEDIA_REQUIRED_DYNAMIC_PLATFORMS = new Set<string>([
  "DYNAMIC_DOUYIN",
  "DYNAMIC_INSTAGRAM",
  "DYNAMIC_REDNOTE",
]);

const EXT_TO_KIND_AND_MIMES: Record<string, { kind: MediaKind; mimes: readonly string[] }> = {
  ".png": { kind: "image", mimes: ["image/png"] },
  ".jpg": { kind: "image", mimes: ["image/jpeg"] },
  ".jpeg": { kind: "image", mimes: ["image/jpeg"] },
  ".webp": { kind: "image", mimes: ["image/webp"] },
  ".gif": { kind: "image", mimes: ["image/gif"] },
  ".bmp": { kind: "image", mimes: ["image/bmp"] },
  ".mp4": { kind: "video", mimes: ["video/mp4", "video/quicktime"] },
  ".m4v": { kind: "video", mimes: ["video/mp4", "video/quicktime"] },
  ".mov": { kind: "video", mimes: ["video/quicktime", "video/mp4"] },
  ".webm": { kind: "video", mimes: ["video/webm"] },
  ".mkv": { kind: "video", mimes: ["video/x-matroska", "video/webm"] },
  ".mp3": { kind: "audio", mimes: ["audio/mpeg"] },
  ".m4a": { kind: "audio", mimes: ["audio/mp4", "video/mp4"] },
  ".wav": { kind: "audio", mimes: ["audio/wav"] },
  ".ogg": { kind: "audio", mimes: ["audio/ogg"] },
  ".flac": { kind: "audio", mimes: ["audio/flac"] },
};

const ALLOWED_MIMES_BY_KIND: Record<MediaKind, ReadonlySet<string>> = {
  image: new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp"]),
  video: new Set(["video/mp4", "video/quicktime", "video/webm", "video/x-matroska"]),
  audio: new Set(["audio/mpeg", "audio/mp4", "audio/wav", "audio/ogg", "audio/flac"]),
};

const MAX_IMAGE_PROBE_BYTES = 256 * 1024;
const MAX_MP4_BOXES = 64;
const MAX_MOOV_BYTES = 16 * MIB;

export function detectMimeFromHeader(header: Buffer): string | null {
  if (header.length >= 8) {
    if (
      header[0] === 0x89 &&
      header[1] === 0x50 &&
      header[2] === 0x4e &&
      header[3] === 0x47 &&
      header[4] === 0x0d &&
      header[5] === 0x0a &&
      header[6] === 0x1a &&
      header[7] === 0x0a
    ) {
      return "image/png";
    }
  }
  if (header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return "image/jpeg";
  }
  if (header.length >= 6) {
    const sig6 = header.subarray(0, 6).toString("ascii");
    if (sig6 === "GIF87a" || sig6 === "GIF89a") {
      return "image/gif";
    }
  }
  if (header.length >= 2 && header[0] === 0x42 && header[1] === 0x4d) {
    return "image/bmp";
  }
  if (header.length >= 12) {
    const riff = header.subarray(0, 4).toString("ascii");
    const form = header.subarray(8, 12).toString("ascii");
    if (riff === "RIFF" && form === "WEBP") return "image/webp";
    if (riff === "RIFF" && form === "WAVE") return "audio/wav";
    const boxType = header.subarray(4, 8).toString("ascii");
    if (boxType === "ftyp") {
      const majorBrand = header.subarray(8, 12).toString("ascii");
      if (majorBrand === "qt  ") return "video/quicktime";
      if (majorBrand === "M4A " || majorBrand === "M4B ") return "audio/mp4";
      return "video/mp4";
    }
  }
  if (header.length >= 4 && header[0] === 0x1a && header[1] === 0x45 && header[2] === 0xdf && header[3] === 0xa3) {
    const sliceAscii = header.subarray(0, Math.min(header.length, 64)).toString("latin1").toLowerCase();
    if (sliceAscii.includes("webm")) return "video/webm";
    return "video/x-matroska";
  }
  if (header.length >= 4) {
    const sig4 = header.subarray(0, 4).toString("ascii");
    if (sig4 === "OggS") return "audio/ogg";
    if (sig4 === "fLaC") return "audio/flac";
  }
  if (header.length >= 3 && header.subarray(0, 3).toString("ascii") === "ID3") {
    return "audio/mpeg";
  }
  if (header.length >= 2 && header[0] === 0xff && (header[1] & 0xe0) === 0xe0) {
    return "audio/mpeg";
  }
  return null;
}

export function parseImageDimensions(buf: Buffer, mimeType: string): { width: number; height: number } | null {
  if (mimeType === "image/png") {
    if (buf.length < 24) return null;
    if (buf.subarray(12, 16).toString("ascii") !== "IHDR") return null;
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (mimeType === "image/gif") {
    if (buf.length < 10) return null;
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  if (mimeType === "image/bmp") {
    if (buf.length < 26) return null;
    const width = buf.readInt32LE(18);
    const height = Math.abs(buf.readInt32LE(22));
    return { width, height };
  }
  if (mimeType === "image/webp") {
    if (buf.length < 21) return null;
    const chunk = buf.subarray(12, 16).toString("ascii");
    if (chunk === "VP8X" && buf.length >= 30) {
      const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      return { width, height };
    }
    if (chunk === "VP8L" && buf.length >= 25 && buf[20] === 0x2f) {
      const b0 = buf[21];
      const b1 = buf[22];
      const b2 = buf[23];
      const b3 = buf[24];
      const width = 1 + (b0 | ((b1 & 0x3f) << 8));
      const height = 1 + ((b1 >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10));
      return { width, height };
    }
    if (chunk === "VP8 " && buf.length >= 30) {
      if (buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
        return {
          width: buf.readUInt16LE(26) & 0x3fff,
          height: buf.readUInt16LE(28) & 0x3fff,
        };
      }
    }
    return null;
  }
  if (mimeType === "image/jpeg") {
    let offset = 2;
    while (offset + 4 <= buf.length) {
      if (buf[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      while (offset < buf.length && buf[offset] === 0xff) offset += 1;
      if (offset >= buf.length) break;
      const marker = buf[offset];
      offset += 1;
      if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      if (offset + 2 > buf.length) break;
      const segLen = buf.readUInt16BE(offset);
      if (segLen < 2 || offset + segLen > buf.length) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && segLen >= 7) {
        const height = buf.readUInt16BE(offset + 3);
        const width = buf.readUInt16BE(offset + 5);
        return { width, height };
      }
      offset += segLen;
    }
    return null;
  }
  return null;
}

interface Mp4ParsedMetadata {
  hasMoov: boolean;
  durationSec?: number;
  width?: number;
  height?: number;
}

function parseMoovBuffer(moov: Buffer): Mp4ParsedMetadata {
  let durationSec: number | undefined;
  let width: number | undefined;
  let height: number | undefined;

  const walkBoxes = (start: number, end: number, depth: number): void => {
    if (depth > 4) return;
    let offset = start;
    let seen = 0;
    while (offset + 8 <= end && seen < MAX_MP4_BOXES) {
      seen += 1;
      let size = moov.readUInt32BE(offset);
      const type = moov.subarray(offset + 4, offset + 8).toString("ascii");
      let headerSize = 8;
      if (size === 1) {
        if (offset + 16 > end) break;
        const big = moov.readBigUInt64BE(offset + 8);
        if (big > BigInt(end - offset)) break;
        size = Number(big);
        headerSize = 16;
      } else if (size === 0) {
        size = end - offset;
      }
      if (size < headerSize || offset + size > end) break;
      const payloadStart = offset + headerSize;
      const payloadEnd = offset + size;

      if (type === "mvhd" && payloadEnd - payloadStart >= 20) {
        const version = moov[payloadStart];
        if (version === 0 && payloadEnd - payloadStart >= 20) {
          const timescale = moov.readUInt32BE(payloadStart + 12);
          const duration = moov.readUInt32BE(payloadStart + 16);
          if (timescale > 0) durationSec = duration / timescale;
        } else if (version === 1 && payloadEnd - payloadStart >= 32) {
          const timescale = moov.readUInt32BE(payloadStart + 20);
          const duration = Number(moov.readBigUInt64BE(payloadStart + 24));
          if (timescale > 0 && Number.isFinite(duration)) durationSec = duration / timescale;
        }
      } else if (type === "tkhd" && payloadEnd - payloadStart >= 84) {
        const version = moov[payloadStart];
        const widthOffset = version === 1 ? payloadStart + 88 : payloadStart + 76;
        if (widthOffset + 8 <= payloadEnd) {
          const w = Math.round(moov.readUInt32BE(widthOffset) / 65536);
          const h = Math.round(moov.readUInt32BE(widthOffset + 4) / 65536);
          if (w > 0 || h > 0) {
            if (width === undefined || w * h > (width ?? 0) * (height ?? 0)) {
              width = w;
              height = h;
            }
          }
        }
      } else if (type === "trak" || type === "mdia" || type === "minf") {
        walkBoxes(payloadStart, payloadEnd, depth + 1);
      }
      offset += size;
    }
  };

  walkBoxes(0, moov.length, 0);
  return { hasMoov: true, durationSec, width, height };
}

async function parseMp4Metadata(filePath: string, fileSize: number): Promise<Mp4ParsedMetadata> {
  const fh = await open(filePath, "r");
  try {
    let offset = 0;
    const hdr = Buffer.alloc(16);
    for (let i = 0; i < MAX_MP4_BOXES && offset + 8 <= fileSize; i += 1) {
      const readLen = Math.min(16, fileSize - offset);
      const { bytesRead } = await fh.read(hdr, 0, readLen, offset);
      if (bytesRead < 8) break;
      let boxSize = hdr.readUInt32BE(0);
      const boxType = hdr.subarray(4, 8).toString("ascii");
      let headerSize = 8;
      if (boxSize === 1) {
        if (bytesRead < 16) break;
        const big = hdr.readBigUInt64BE(8);
        if (big > BigInt(fileSize - offset)) break;
        boxSize = Number(big);
        headerSize = 16;
      } else if (boxSize === 0) {
        boxSize = fileSize - offset;
      }
      if (boxSize < headerSize || offset + boxSize > fileSize) break;
      if (boxType === "moov") {
        const payloadLen = boxSize - headerSize;
        if (payloadLen > MAX_MOOV_BYTES) {
          return { hasMoov: true };
        }
        const moovBuf = Buffer.alloc(payloadLen);
        const res = await fh.read(moovBuf, 0, payloadLen, offset + headerSize);
        return parseMoovBuffer(moovBuf.subarray(0, res.bytesRead));
      }
      offset += boxSize;
    }
    return { hasMoov: false };
  } finally {
    await fh.close();
  }
}

async function probeVideoWithFfprobe(
  filePath: string,
): Promise<{ width?: number; height?: number; durationSec?: number } | null> {
  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height,duration:format=duration",
        "-of",
        "json",
        filePath,
      ],
      { timeout: 5000, maxBuffer: 256 * 1024 },
    );
    const parsed = JSON.parse(stdout) as {
      streams?: Array<{ width?: number; height?: number; duration?: string }>;
      format?: { duration?: string };
    };
    const stream = parsed.streams?.[0];
    const durRaw = stream?.duration ?? parsed.format?.duration;
    const durNum = durRaw !== undefined ? Number(durRaw) : Number.NaN;
    return {
      ...(typeof stream?.width === "number" ? { width: stream.width } : {}),
      ...(typeof stream?.height === "number" ? { height: stream.height } : {}),
      ...(Number.isFinite(durNum) ? { durationSec: durNum } : {}),
    };
  } catch {
    return null;
  }
}

function isRemoteOrInlineUrl(raw: string): boolean {
  return /^(?:https?:|data:|blob:)/i.test(raw.trim());
}

export async function preflightMediaFile(
  rawPath: string,
  expectedKind: MediaKind,
  field: string,
  options: MediaPreflightOptions = {},
): Promise<MediaFilePreflightResult> {
  const filePath = String(rawPath || "").trim();
  const errors: MediaPreflightIssue[] = [];
  const warnings: MediaPreflightIssue[] = [];
  const maxBytes = options.maxBytesByKind?.[expectedKind] ?? DEFAULT_MAX_BYTES_BY_KIND[expectedKind];
  const maxDurationSec = options.maxDurationSec ?? DEFAULT_MAX_DURATION_SEC;

  if (!filePath) {
    errors.push({
      code: "media_file_missing",
      severity: "error",
      field,
      mediaKind: expectedKind,
      message: `${field} path is empty.`,
    });
    return { ok: false, field, path: filePath, mediaKind: expectedKind, errors, warnings };
  }

  if (isRemoteOrInlineUrl(filePath)) {
    return { ok: true, field, path: filePath, mediaKind: expectedKind, errors, warnings };
  }

  const ext = extname(filePath).toLowerCase();
  const extSpec = EXT_TO_KIND_AND_MIMES[ext];

  let fileStat;
  try {
    fileStat = await stat(filePath);
  } catch {
    errors.push({
      code: "media_file_missing",
      severity: "error",
      field,
      path: filePath,
      mediaKind: expectedKind,
      message: `Media file does not exist: ${filePath}`,
    });
    return { ok: false, field, path: filePath, mediaKind: expectedKind, extension: ext, errors, warnings };
  }

  if (!fileStat.isFile()) {
    errors.push({
      code: "media_not_a_file",
      severity: "error",
      field,
      path: filePath,
      mediaKind: expectedKind,
      message: `Media path is not a regular file: ${filePath}`,
    });
    return { ok: false, field, path: filePath, mediaKind: expectedKind, extension: ext, errors, warnings };
  }

  try {
    await access(filePath, fsConstants.R_OK);
  } catch {
    errors.push({
      code: "media_unreadable",
      severity: "error",
      field,
      path: filePath,
      mediaKind: expectedKind,
      sizeBytes: fileStat.size,
      message: `Media file is not readable: ${filePath}`,
    });
    return {
      ok: false,
      field,
      path: filePath,
      mediaKind: expectedKind,
      sizeBytes: fileStat.size,
      extension: ext,
      errors,
      warnings,
    };
  }

  const sizeBytes = fileStat.size;
  if (sizeBytes <= 0) {
    errors.push({
      code: "media_empty_file",
      severity: "error",
      field,
      path: filePath,
      mediaKind: expectedKind,
      sizeBytes,
      message: `Media file is 0 bytes: ${filePath}`,
    });
    return { ok: false, field, path: filePath, mediaKind: expectedKind, sizeBytes, extension: ext, errors, warnings };
  }

  if (!extSpec || extSpec.kind !== expectedKind) {
    errors.push({
      code: "media_unsupported_extension",
      severity: "error",
      field,
      path: filePath,
      mediaKind: expectedKind,
      sizeBytes,
      message: `Unsupported ${expectedKind} extension "${ext || "(none)"}".`,
    });
  }

  if (sizeBytes > maxBytes) {
    errors.push({
      code: "media_payload_too_large",
      severity: "error",
      field,
      path: filePath,
      mediaKind: expectedKind,
      sizeBytes,
      limitBytes: maxBytes,
      message: `${expectedKind} payload (${(sizeBytes / MIB).toFixed(1)} MiB) exceeds limit (${(maxBytes / MIB).toFixed(1)} MiB).`,
    });
  }

  // Read header bytes for magic-byte MIME verification & image dimensions.
  let probeBuf: Buffer;
  try {
    const fh = await open(filePath, "r");
    try {
      const want = expectedKind === "image" ? Math.min(sizeBytes, MAX_IMAGE_PROBE_BYTES) : Math.min(sizeBytes, 64);
      const buf = Buffer.alloc(want);
      const { bytesRead } = await fh.read(buf, 0, want, 0);
      if (bytesRead <= 0) {
        errors.push({
          code: "media_unreadable",
          severity: "error",
          field,
          path: filePath,
          mediaKind: expectedKind,
          sizeBytes,
          message: `Could not read bytes from media file: ${filePath}`,
        });
        return {
          ok: false,
          field,
          path: filePath,
          mediaKind: expectedKind,
          sizeBytes,
          extension: ext,
          errors,
          warnings,
        };
      }
      probeBuf = buf.subarray(0, bytesRead);
    } finally {
      await fh.close();
    }
  } catch {
    errors.push({
      code: "media_unreadable",
      severity: "error",
      field,
      path: filePath,
      mediaKind: expectedKind,
      sizeBytes,
      message: `Failed reading bytes from media file: ${filePath}`,
    });
    return { ok: false, field, path: filePath, mediaKind: expectedKind, sizeBytes, extension: ext, errors, warnings };
  }

  const detectedMime = detectMimeFromHeader(probeBuf);
  if (!detectedMime) {
    errors.push({
      code: "media_corrupt_header",
      severity: "error",
      field,
      path: filePath,
      mediaKind: expectedKind,
      sizeBytes,
      message: `Unrecognized or corrupt ${expectedKind} header in ${filePath}.`,
    });
    return { ok: false, field, path: filePath, mediaKind: expectedKind, sizeBytes, extension: ext, errors, warnings };
  }

  if (!ALLOWED_MIMES_BY_KIND[expectedKind].has(detectedMime)) {
    errors.push({
      code: extSpec && extSpec.kind === expectedKind ? "media_mime_mismatch" : "media_unsupported_mime",
      severity: "error",
      field,
      path: filePath,
      mediaKind: expectedKind,
      mimeType: detectedMime,
      sizeBytes,
      message: `Detected MIME "${detectedMime}" is not valid for ${expectedKind} field "${field}" (${ext || "no ext"}).`,
    });
  } else if (extSpec && extSpec.kind === expectedKind && !extSpec.mimes.includes(detectedMime)) {
    errors.push({
      code: "media_mime_mismatch",
      severity: "error",
      field,
      path: filePath,
      mediaKind: expectedKind,
      mimeType: detectedMime,
      sizeBytes,
      message: `Extension "${ext}" does not match detected MIME "${detectedMime}".`,
    });
  }

  let width: number | undefined;
  let height: number | undefined;
  let durationSec: number | undefined;
  let probeSource: "header" | "ffprobe" | undefined;

  if (expectedKind === "image" && ALLOWED_MIMES_BY_KIND.image.has(detectedMime)) {
    const dims = parseImageDimensions(probeBuf, detectedMime);
    if (dims) {
      width = dims.width;
      height = dims.height;
      probeSource = "header";
      if (width <= 0 || height <= 0) {
        errors.push({
          code: "media_zero_dimensions",
          severity: "error",
          field,
          path: filePath,
          mediaKind: expectedKind,
          mimeType: detectedMime,
          sizeBytes,
          width,
          height,
          message: `Image has invalid zero dimensions (${width}x${height}).`,
        });
      }
    } else if (detectedMime === "image/png" || detectedMime === "image/gif" || detectedMime === "image/bmp") {
      errors.push({
        code: "media_corrupt_header",
        severity: "error",
        field,
        path: filePath,
        mediaKind: expectedKind,
        mimeType: detectedMime,
        sizeBytes,
        message: `Truncated or corrupt ${detectedMime} dimension header.`,
      });
    }
  }

  if (expectedKind === "video" && (detectedMime === "video/mp4" || detectedMime === "video/quicktime")) {
    const mp4 = await parseMp4Metadata(filePath, sizeBytes).catch(() => ({
      hasMoov: false,
      durationSec: undefined,
      width: undefined,
      height: undefined,
    }));
    if (mp4.hasMoov) {
      probeSource = "header";
      durationSec = mp4.durationSec;
      width = mp4.width;
      height = mp4.height;
    } else if (options.requireMoovAtom) {
      errors.push({
        code: "media_corrupt_header",
        severity: "error",
        field,
        path: filePath,
        mediaKind: expectedKind,
        mimeType: detectedMime,
        sizeBytes,
        message: `MP4/MOV container is missing a moov atom: ${filePath}`,
      });
    }

    if (options.probeFfprobe !== false && (durationSec === undefined || width === undefined || height === undefined)) {
      const ff = await probeVideoWithFfprobe(filePath);
      if (ff) {
        probeSource = "ffprobe";
        if (durationSec === undefined && ff.durationSec !== undefined) durationSec = ff.durationSec;
        if (width === undefined && ff.width !== undefined) width = ff.width;
        if (height === undefined && ff.height !== undefined) height = ff.height;
      }
    }

    if (width !== undefined && height !== undefined && (width <= 0 || height <= 0)) {
      errors.push({
        code: "media_zero_dimensions",
        severity: "error",
        field,
        path: filePath,
        mediaKind: expectedKind,
        mimeType: detectedMime,
        sizeBytes,
        width,
        height,
        message: `Video has invalid zero dimensions (${width}x${height}).`,
      });
    }
    if (durationSec !== undefined) {
      if (!Number.isFinite(durationSec) || durationSec <= 0) {
        errors.push({
          code: "media_invalid_duration",
          severity: "error",
          field,
          path: filePath,
          mediaKind: expectedKind,
          mimeType: detectedMime,
          sizeBytes,
          durationSec,
          message: `Video duration must be > 0s (got ${durationSec}).`,
        });
      } else if (durationSec > maxDurationSec) {
        errors.push({
          code: "media_duration_exceeded",
          severity: "error",
          field,
          path: filePath,
          mediaKind: expectedKind,
          mimeType: detectedMime,
          sizeBytes,
          durationSec,
          maxDurationSec,
          message: `Video duration (${durationSec.toFixed(1)}s) exceeds limit (${maxDurationSec}s).`,
        });
      }
    }
  }

  return {
    ok: errors.length === 0,
    field,
    path: filePath,
    mediaKind: expectedKind,
    sizeBytes,
    extension: ext,
    mimeType: detectedMime,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(durationSec !== undefined ? { durationSec: Number(durationSec.toFixed(3)) } : {}),
    ...(probeSource ? { probeSource } : {}),
    errors,
    warnings,
  };
}

export async function validateJobMediaPreflight(input: {
  platform: string;
  contentType?: string;
  mediaMode?: string;
  media?: MediaPreflightPayload | null;
  requireMediaForPlatform?: boolean;
  options?: MediaPreflightOptions;
}): Promise<JobMediaPreflightResult> {
  const platform = String(input.platform || "")
    .trim()
    .toUpperCase();
  const contentType = String(input.contentType || "dynamic")
    .trim()
    .toLowerCase();
  const media = input.media ?? {};
  const resolvedRules = resolveMediaRules(platform, input.mediaMode);
  const platformLimits = PLATFORM_MEDIA_MAX_BYTES[platform] ?? {};
  const mergedOptions: MediaPreflightOptions = {
    ...input.options,
    maxBytesByKind: {
      ...DEFAULT_MAX_BYTES_BY_KIND,
      ...platformLimits,
      ...(input.mediaMode ? { image: resolvedRules.maxImageBytes, video: resolvedRules.maxVideoBytes } : {}),
      ...(input.options?.maxBytesByKind ?? {}),
    },
    maxDurationSec:
      input.options?.maxDurationSec ??
      (input.mediaMode ? resolvedRules.maxVideoDurationSec : undefined) ??
      PLATFORM_VIDEO_MAX_DURATION_SEC[platform] ??
      DEFAULT_MAX_DURATION_SEC,
  };

  const checkedFiles: MediaFilePreflightResult[] = [];
  const errors: MediaPreflightIssue[] = [];
  const warnings: MediaPreflightIssue[] = [];

  const hasVideo = Boolean(media.videoPath?.trim());
  const hasAudio = Boolean(media.audioPath?.trim());
  const images = Array.isArray(media.imagePaths) ? media.imagePaths.filter((p) => Boolean(p?.trim())) : [];
  const hasCover = Boolean(
    media.coverPath?.trim() || media.verticalCoverPath?.trim() || media.horizontalCoverPath?.trim(),
  );

  const isVideoTarget = platform.startsWith("VIDEO_") || contentType === "video";
  const isPodcastTarget = platform.startsWith("PODCAST_") || contentType === "podcast";
  const dynamicNeedsMedia =
    MEDIA_REQUIRED_DYNAMIC_PLATFORMS.has(platform) && !hasVideo && !hasAudio && images.length === 0;
  const forceRequired = input.requireMediaForPlatform === true && !hasVideo && !hasAudio && images.length === 0;

  if (isVideoTarget && !hasVideo) {
    errors.push({
      code: "media_required_missing",
      severity: "error",
      field: "videoPath",
      mediaKind: "video",
      message: `${platform} requires a videoPath before dispatch.`,
    });
  } else if (isPodcastTarget && !hasAudio) {
    errors.push({
      code: "media_required_missing",
      severity: "error",
      field: "audioPath",
      mediaKind: "audio",
      message: `${platform} requires an audioPath before dispatch.`,
    });
  } else if (dynamicNeedsMedia || forceRequired) {
    errors.push({
      code: "media_required_missing",
      severity: "error",
      field: "imagePaths",
      mediaKind: "image",
      message: `${platform} requires at least one image or video attachment before dispatch.`,
    });
  }

  if (isVideoTarget && hasVideo && !hasCover) {
    warnings.push({
      code: "media_missing_recommended_cover",
      severity: "warning",
      field: "coverPath",
      mediaKind: "image",
      message: `${platform} has no cover image attached; platform will auto-pick a frame.`,
    });
  }

  const singleChecks: Array<{ field: keyof MediaPreflightPayload; kind: MediaKind }> = [
    { field: "videoPath", kind: "video" },
    { field: "coverPath", kind: "image" },
    { field: "verticalCoverPath", kind: "image" },
    { field: "horizontalCoverPath", kind: "image" },
    { field: "audioPath", kind: "audio" },
  ];

  for (const check of singleChecks) {
    const val = media[check.field];
    if (typeof val === "string" && val.trim()) {
      const res = await preflightMediaFile(val, check.kind, check.field, mergedOptions);
      checkedFiles.push(res);
      errors.push(...res.errors);
      warnings.push(...res.warnings);
    }
  }

  for (let i = 0; i < images.length; i += 1) {
    const res = await preflightMediaFile(images[i], "image", `imagePaths[${i}]`, mergedOptions);
    checkedFiles.push(res);
    errors.push(...res.errors);
    warnings.push(...res.warnings);
  }

  // Dynamic mode-aware rule checks when mediaMode is specified
  if (input.mediaMode) {
    if (resolvedRules.supportsImages && images.length > 0) {
      if (images.length < resolvedRules.minImages || images.length > resolvedRules.maxImages) {
        errors.push({
          code: "media_image_count_out_of_range",
          severity: "error",
          field: "imagePaths",
          mediaKind: "image",
          message: `${platform} (${resolvedRules.mediaMode}) requires ${resolvedRules.minImages}..${resolvedRules.maxImages} images (got ${images.length}).`,
        });
      }
      for (const cf of checkedFiles) {
        if (!cf.field.startsWith("imagePaths[")) continue;
        if (resolvedRules.requiresJpegImages && cf.mimeType && cf.mimeType !== "image/jpeg") {
          errors.push({
            code: "media_image_format_requires_jpeg",
            severity: "error",
            field: cf.field,
            path: cf.path,
            mediaKind: "image",
            mimeType: cf.mimeType,
            message: `${platform} (${resolvedRules.mediaMode}) requires image/jpeg (got ${cf.mimeType}).`,
          });
        }
        if (
          cf.width &&
          cf.height &&
          (resolvedRules.minAspectRatio !== undefined || resolvedRules.maxAspectRatio !== undefined)
        ) {
          const ratio = cf.width / cf.height;
          if (
            (resolvedRules.minAspectRatio !== undefined && ratio < resolvedRules.minAspectRatio - 0.005) ||
            (resolvedRules.maxAspectRatio !== undefined && ratio > resolvedRules.maxAspectRatio + 0.005)
          ) {
            errors.push({
              code: "media_aspect_ratio_out_of_range",
              severity: "error",
              field: cf.field,
              path: cf.path,
              mediaKind: "image",
              width: cf.width,
              height: cf.height,
              message: `${platform} (${resolvedRules.mediaMode}) aspect ratio ${ratio.toFixed(2)} outside ${resolvedRules.minAspectRatio ?? 0}..${resolvedRules.maxAspectRatio ?? "∞"}.`,
            });
          }
        }
      }
    }
    if (resolvedRules.minVideoDurationSec !== undefined) {
      const vidFile = checkedFiles.find((cf) => cf.field === "videoPath");
      if (vidFile?.durationSec !== undefined && vidFile.durationSec < resolvedRules.minVideoDurationSec) {
        errors.push({
          code: "media_duration_too_short",
          severity: "error",
          field: "videoPath",
          path: vidFile.path,
          mediaKind: "video",
          durationSec: vidFile.durationSec,
          message: `${platform} (${resolvedRules.mediaMode}) video duration (${vidFile.durationSec.toFixed(1)}s) is below minimum (${resolvedRules.minVideoDurationSec}s).`,
        });
      }
    }
  }

  const issues: PublishValidationIssue[] = [
    ...errors.map((e) => toPublishValidationIssue(e, platform)),
    ...warnings.map((w) => toPublishValidationIssue(w, platform)),
  ];

  const ok = errors.length === 0;
  const summary = ok
    ? `preflight ok (${checkedFiles.length} file(s) checked${warnings.length ? `, ${warnings.length} warning(s)` : ""})`
    : `preflight failed: ${errors.map((e) => `${e.code}(${e.field})`).join(", ")}`;

  return { ok, platform, contentType, checkedFiles, errors, warnings, issues, resolvedRules, summary };
}

export function formatMediaPreflightError(result: JobMediaPreflightResult): string {
  const first = result.errors[0];
  if (!first) return "MEDIA_PREFLIGHT_FAILED";
  const extra = result.errors.length > 1 ? ` (+${result.errors.length - 1} more)` : "";
  return `MEDIA_PREFLIGHT_FAILED: [${first.code}] ${first.message}${extra}`;
}

export interface MediaAdaptationCacheEntry {
  outputPath: string;
  converted: boolean;
  sourceSha256: string;
  targetSpec: string;
  sourceMime: string;
  targetMime: string;
  sizeBytes: number;
  converter: "sips" | "ffmpeg" | "passthrough";
}

export class MediaAdaptationCache {
  private readonly entries = new Map<string, MediaAdaptationCacheEntry>();
  private hits = 0;
  private misses = 0;

  buildKey(sha256: string, targetSpec: string): string {
    return `${sha256}::${targetSpec}`;
  }

  get(key: string): MediaAdaptationCacheEntry | undefined {
    const found = this.entries.get(key);
    if (found) this.hits += 1;
    else this.misses += 1;
    return found;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  set(key: string, entry: MediaAdaptationCacheEntry): void {
    this.entries.set(key, entry);
  }

  get size(): number {
    return this.entries.size;
  }

  stats(): { hits: number; misses: number; entries: number } {
    return { hits: this.hits, misses: this.misses, entries: this.entries.size };
  }

  clear(): void {
    this.entries.clear();
    this.hits = 0;
    this.misses = 0;
  }
}

export interface AdaptMediaOptions {
  mediaMode?: string;
  imageFormat?: "off" | "auto" | "jpeg" | "png" | "webp";
  cache?: MediaAdaptationCache;
  workDir?: string;
  quality?: number;
}

export interface AdaptMediaResult {
  ok: boolean;
  inputPath: string;
  outputPath: string;
  converted: boolean;
  cacheHit: boolean;
  sourceMime?: string;
  targetMime?: string;
  sourceSha256?: string;
  targetSpec: string;
  converter?: "sips" | "ffmpeg" | "passthrough";
  reason?: string;
  error?: string;
}

const FORMAT_TO_EXT_AND_MIME: Record<"jpeg" | "png" | "webp", { ext: string; mime: string }> = {
  jpeg: { ext: ".jpg", mime: "image/jpeg" },
  png: { ext: ".png", mime: "image/png" },
  webp: { ext: ".webp", mime: "image/webp" },
};

async function convertImageLocally(
  inputPath: string,
  outputPath: string,
  targetFormat: "jpeg" | "png" | "webp",
  quality: number,
): Promise<{ ok: true; converter: "sips" | "ffmpeg" } | { ok: false; error: string }> {
  const errors: string[] = [];

  if (process.platform === "darwin" && (targetFormat === "jpeg" || targetFormat === "png")) {
    try {
      const sipsArgs =
        targetFormat === "jpeg"
          ? ["-s", "format", "jpeg", "-s", "formatOptions", String(quality), inputPath, "--out", outputPath]
          : ["-s", "format", "png", inputPath, "--out", outputPath];
      await execFileAsync("sips", sipsArgs, { timeout: 15_000, maxBuffer: 512 * 1024 });
      const st = await stat(outputPath).catch(() => null);
      if (st?.isFile() && st.size > 0) {
        return { ok: true, converter: "sips" };
      }
      errors.push("sips produced empty output");
    } catch (err) {
      errors.push(`sips: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  try {
    const ffArgs = ["-y", "-i", inputPath];
    if (targetFormat === "jpeg") {
      // Map quality 1..100 -> ffmpeg qscale 31..2
      const qscale = Math.max(2, Math.min(31, Math.round(31 - ((quality - 1) / 99) * 29)));
      ffArgs.push("-q:v", String(qscale));
    } else if (targetFormat === "webp") {
      ffArgs.push("-quality", String(quality));
    }
    ffArgs.push(outputPath);
    await execFileAsync("ffmpeg", ffArgs, { timeout: 20_000, maxBuffer: 512 * 1024 });
    const st = await stat(outputPath).catch(() => null);
    if (st?.isFile() && st.size > 0) {
      return { ok: true, converter: "ffmpeg" };
    }
    errors.push("ffmpeg produced empty output");
  } catch (err) {
    errors.push(`ffmpeg: ${err instanceof Error ? err.message : String(err)}`);
  }

  return { ok: false, error: errors.join("; ") || "No local image converter (sips/ffmpeg) succeeded." };
}

export async function adaptMediaForPlatform(
  filePath: string,
  platform: string,
  opts?: AdaptMediaOptions,
): Promise<AdaptMediaResult> {
  const inputPath = String(filePath || "").trim();
  const mode = opts?.imageFormat ?? "auto";
  if (!inputPath || isRemoteOrInlineUrl(inputPath)) {
    return {
      ok: true,
      inputPath,
      outputPath: inputPath,
      converted: false,
      cacheHit: false,
      targetSpec: "passthrough",
      converter: "passthrough",
      reason: "non_local_or_empty",
    };
  }

  const fileStat = await stat(inputPath).catch(() => null);
  if (!fileStat?.isFile() || fileStat.size <= 0) {
    return {
      ok: false,
      inputPath,
      outputPath: inputPath,
      converted: false,
      cacheHit: false,
      targetSpec: "error",
      error: `Media file missing or empty: ${inputPath}`,
    };
  }

  const rawBuf = await readFile(inputPath);
  const sourceMime = detectMimeFromHeader(rawBuf.subarray(0, Math.min(rawBuf.length, 64)));
  const sha256 = createHash("sha256").update(rawBuf).digest("hex");

  if (!sourceMime || !ALLOWED_MIMES_BY_KIND.image.has(sourceMime)) {
    return {
      ok: true,
      inputPath,
      outputPath: inputPath,
      converted: false,
      cacheHit: false,
      ...(sourceMime ? { sourceMime, targetMime: sourceMime } : {}),
      sourceSha256: sha256,
      targetSpec: "passthrough",
      converter: "passthrough",
      reason: "non_image_passthrough",
    };
  }

  if (mode === "off") {
    return {
      ok: true,
      inputPath,
      outputPath: inputPath,
      converted: false,
      cacheHit: false,
      sourceMime,
      targetMime: sourceMime,
      sourceSha256: sha256,
      targetSpec: "off",
      converter: "passthrough",
      reason: "adaptation_disabled",
    };
  }

  let targetFormat: "jpeg" | "png" | "webp" | null = null;
  if (mode === "jpeg" || mode === "png" || mode === "webp") {
    targetFormat = mode;
  } else {
    const rules = resolveMediaRules(platform, opts?.mediaMode);
    if (rules.requiresJpegImages && sourceMime !== "image/jpeg") {
      targetFormat = "jpeg";
    }
  }

  if (!targetFormat || FORMAT_TO_EXT_AND_MIME[targetFormat].mime === sourceMime) {
    return {
      ok: true,
      inputPath,
      outputPath: inputPath,
      converted: false,
      cacheHit: false,
      sourceMime,
      targetMime: sourceMime,
      sourceSha256: sha256,
      targetSpec: `passthrough:${sourceMime}`,
      converter: "passthrough",
      reason: "already_compatible",
    };
  }

  const quality = Math.max(40, Math.min(100, Math.round(opts?.quality ?? 90)));
  const targetMeta = FORMAT_TO_EXT_AND_MIME[targetFormat];
  const targetSpec = `${targetFormat}:q${quality}`;
  const cacheKey = opts?.cache?.buildKey(sha256, targetSpec);

  if (opts?.cache && cacheKey) {
    const cached = opts.cache.get(cacheKey);
    if (cached) {
      const exists = Boolean((await stat(cached.outputPath).catch(() => null))?.isFile());
      if (exists) {
        return {
          ok: true,
          inputPath,
          outputPath: cached.outputPath,
          converted: cached.converted,
          cacheHit: true,
          sourceMime: cached.sourceMime,
          targetMime: cached.targetMime,
          sourceSha256: sha256,
          targetSpec,
          converter: cached.converter,
        };
      }
    }
  }

  const outDir = opts?.workDir || join(tmpdir(), "postpilot-media-adapt");
  await mkdir(outDir, { recursive: true, mode: 0o700 });
  const outputPath = join(outDir, `${sha256.slice(0, 16)}_${targetFormat}_q${quality}${targetMeta.ext}`);

  const conv = await convertImageLocally(inputPath, outputPath, targetFormat, quality);
  if (!conv.ok) {
    return {
      ok: false,
      inputPath,
      outputPath: inputPath,
      converted: false,
      cacheHit: false,
      sourceMime,
      targetMime: targetMeta.mime,
      sourceSha256: sha256,
      targetSpec,
      error: conv.error,
    };
  }

  const outStat = await stat(outputPath);
  const outHeader = Buffer.alloc(Math.min(outStat.size, 64));
  const outFh = await open(outputPath, "r");
  try {
    await outFh.read(outHeader, 0, outHeader.length, 0);
  } finally {
    await outFh.close();
  }
  const verifiedMime = detectMimeFromHeader(outHeader) ?? targetMeta.mime;

  if (opts?.cache && cacheKey) {
    opts.cache.set(cacheKey, {
      outputPath,
      converted: true,
      sourceSha256: sha256,
      targetSpec,
      sourceMime,
      targetMime: verifiedMime,
      sizeBytes: outStat.size,
      converter: conv.converter,
    });
  }

  return {
    ok: true,
    inputPath,
    outputPath,
    converted: true,
    cacheHit: false,
    sourceMime,
    targetMime: verifiedMime,
    sourceSha256: sha256,
    targetSpec,
    converter: conv.converter,
  };
}
