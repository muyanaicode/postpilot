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

export function ruleAdapt(v: Master | Variant, p: PlatformProfile): Variant {
  const tags = normTags(v.tags, p.tagMax);
  const bodyMax = p.bodyMax ? Math.max(0, p.bodyMax - tagCost(tags)) : undefined;
  return {
    ...v,
    title: clip(v.title ?? "", p.titleMax),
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
  const body = len(v.content) + tagCost(v.tags ?? []);
  if (p.bodyMax && body > p.bodyMax) out.push({ level: "error", key: "ppLintBody", subs: [body, p.bodyMax] });
  if ((v.tags?.length ?? 0) > p.tagMax)
    out.push({ level: "error", key: "ppLintTags", subs: [v.tags?.length ?? 0, p.tagMax] });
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
