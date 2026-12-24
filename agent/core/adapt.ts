import type { PlatformProfile } from "./profiles.js";

export interface Master {
  title: string;
  content: string;
  tags?: string[];
}

export interface Variant {
  title?: string;
  content?: string;
  tags?: string[];
  description?: string;
  keywords?: string[];
  video?: unknown;
  cover?: unknown;
  verticalCover?: unknown;
  horizontalCover?: unknown;
  scheduledPublishTime?: number;
  category?: string | number;
  original?: boolean;
  collectionId?: string | number;
  platformAssets?: Record<string, unknown>;
  firstComment?: string;
}

export interface Issue {
  level: "error" | "warn";
  key: string;
  subs?: (string | number)[];
}

const clip = (s: string, max?: number) =>
  max !== undefined && [...s].length > max ? [...s].slice(0, max).join("") : s;
const tagCost = (tags: string[]) => tags.reduce((n, t) => n + [...t].length + 2, 0);
const normTags = (tags: string[] | undefined, max: number) =>
  [...new Set((tags ?? []).map((t) => t.replace(/^#+|#+$/g, "").trim()).filter(Boolean))].slice(0, max);

const WEIXINCHANNEL_ALLOWED_CHAR_RE = /[^\u4e00-\u9fffA-Za-z0-9 ]/;

function cleanWeixinChannelClause(raw: string, maxChars: number): string {
  let cleaned = raw
    .replace(/(\d+)\.(\d+)\s*[%％]/g, "百分之$1点$2")
    .replace(/(\d+)\s*[%％]/g, "百分之$1")
    .replace(/(\d+)\.(\d+)/g, "$1点$2")
    .replace(/(?:°C|℃)/g, "度")
    .replace(/[^\u4e00-\u9fffA-Za-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if ([...cleaned].length > maxChars) {
    cleaned = cleaned
      .replace(/([\u4e00-\u9fff])\s+/g, "$1")
      .replace(/\s+([\u4e00-\u9fff])/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
  }
  if ([...cleaned].length > maxChars) {
    cleaned = [...cleaned].slice(0, maxChars).join("").trim();
  }
  return cleaned;
}

/**
 * 微信视频号短标题严禁任何标点或特殊符号（仅允许中文、英文字母、数字与单个空格，建议 6-16 字）。
 */
export function sanitizeWeixinChannelShortTitle(
  raw: string,
  opts?: { enforceMinLength?: boolean; fallbackText?: string; maxChars?: number },
): string {
  const maxChars = opts?.maxChars ?? 16;
  const cleaned = cleanWeixinChannelClause(raw ?? "", maxChars);
  if (!opts?.enforceMinLength || [...cleaned].length >= 6) {
    return cleaned;
  }
  if (opts.fallbackText) {
    const firstLine = opts.fallbackText
      .replace(/#[^\s#]+/g, " ")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    if (firstLine) {
      const fromFallback = cleanWeixinChannelClause(firstLine, maxChars);
      if ([...fromFallback].length >= 6) return fromFallback;
    }
  }
  return "";
}

export function ruleAdapt(v: Master | Variant, p: PlatformProfile): Variant {
  const tags = normTags(v.tags, p.tagMax);
  const bodyMax = p.bodyMax ? Math.max(0, p.bodyMax - tagCost(tags)) : undefined;
  const adaptedTitle = p.titleNoPunctuation
    ? sanitizeWeixinChannelShortTitle(v.title ?? "", {
        enforceMinLength: false,
        maxChars: p.titleMax ?? 16,
      })
    : clip(v.title ?? "", p.titleMax);
  return {
    ...v,
    title: adaptedTitle,
    content: clip(v.content ?? "", bodyMax),
    tags,
  };
}

export interface ContentMedia {
  kind?: "dynamic" | "article" | "video" | "podcast";
  videoCount?: number;
  audioCount?: number;
}

export function hasPublishableContent(v: Variant, imageCount = 0, media: ContentMedia = {}): boolean {
  if (media.kind === "article") return Boolean(v.content?.trim());
  const supportedMedia =
    media.kind === "dynamic"
      ? imageCount || media.videoCount
      : media.kind === "video"
        ? media.videoCount
        : media.kind === "podcast"
          ? media.audioCount
          : imageCount || media.videoCount || media.audioCount;
  return Boolean(v.content?.trim() || v.title?.trim() || supportedMedia);
}

export function lint(v: Variant, p: PlatformProfile, imageCount = 0, media: ContentMedia = {}): Issue[] {
  const out: Issue[] = [];
  const len = (s?: string) => [...(s ?? "")].length;
  if (p.titleMax && len(v.title) > p.titleMax)
    out.push({ level: "error", key: "ppLintTitle", subs: [len(v.title), p.titleMax] });
  if (p.titleMin && len(v.title) > 0 && len(v.title) < p.titleMin)
    out.push({ level: "error", key: "ppLintTitleMin", subs: [len(v.title), p.titleMin] });
  if (p.titleNoPunctuation && v.title && WEIXINCHANNEL_ALLOWED_CHAR_RE.test(v.title))
    out.push({ level: "error", key: "ppLintTitleNoPunct" });
  const body = len(v.content) + tagCost(v.tags ?? []);
  if (p.bodyMax && body > p.bodyMax) out.push({ level: "error", key: "ppLintBody", subs: [body, p.bodyMax] });
  if ((v.tags?.length ?? 0) > p.tagMax)
    out.push({ level: "error", key: "ppLintTags", subs: [v.tags?.length ?? 0, p.tagMax] });
  if (p.imageMin && imageCount < p.imageMin && !media.videoCount)
    out.push({ level: "error", key: "ppLintImagesMin", subs: [imageCount, p.imageMin] });
  if (p.imageMax && imageCount > p.imageMax)
    out.push({ level: "error", key: "ppLintImages", subs: [imageCount, p.imageMax] });
  if (!hasPublishableContent(v, imageCount, media)) out.push({ level: "error", key: "ppLintEmpty" });
  if (
    (media.audioCount && media.kind && media.kind !== "podcast") ||
    (media.videoCount && (media.kind === "article" || media.kind === "podcast"))
  )
    out.push({ level: "error", key: "wsUnsupportedMediaType" });
  if (/https?:\/\//.test(v.content ?? "") && p.lang === "zh") out.push({ level: "warn", key: "ppLintLink" });
  const hit = (v.content ?? "").match(/最好|第一|绝对|国家级|加微信|vx|私信领取/g);
  if (hit) out.push({ level: "warn", key: "ppLintRisky", subs: [[...new Set(hit)].join(", ")] });
  return out;
}
