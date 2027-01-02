// Strictly passive, opt-in browser manual-publish capture policy & payload sanitizer.
// Anti-ban iron law: Meta (Facebook/Instagram/Threads) and LinkedIn are hard-blocked
// from passive browser capture and must only use Official APIs or manual Share Sheet.

export const PASSIVE_CAPTURE_STORAGE_KEY = "postpilot.passiveBrowserCaptureEnabled";

export const PASSIVE_CAPTURE_DENY_HOSTS = [
  "facebook.com",
  "fb.com",
  "instagram.com",
  "instagr.am",
  "threads.com",
  "threads.net",
  "linkedin.com",
  "lnkd.in",
] as const;

const PASSIVE_CAPTURE_DENY_PLATFORM_RE = /(?:facebook|instagram|threads|linkedin)/i;

export const PASSIVE_CAPTURE_ALLOWED_HOSTS: Readonly<Record<string, string>> = {
  "x.com": "DYNAMIC_X",
  "twitter.com": "DYNAMIC_X",
  "creator.xiaohongshu.com": "DYNAMIC_REDNOTE",
  "zhuanlan.zhihu.com": "ARTICLE_ZHIHU",
  "www.zhihu.com": "ARTICLE_ZHIHU",
  "zhihu.com": "ARTICLE_ZHIHU",
  "weibo.com": "DYNAMIC_WEIBO",
  "mp.weixin.qq.com": "ARTICLE_WEIXIN",
  "web.okjike.com": "DYNAMIC_OKJIKE",
};

const ZHIHU_HOSTS = new Set(["zhuanlan.zhihu.com", "www.zhihu.com", "zhihu.com"]);
const MIN_CONTENT_LENGTH = 8;
const MAX_CONTENT_LENGTH = 20_000;
const MAX_TITLE_LENGTH = 300;
const MAX_IMAGE_URLS = 9;

const SENSITIVE_QUERY_PARAM_RE = /(?:token|key|sig|code|secret)/i;
const BEARER_SECRET_RE = /\bBearer\s+[^\s,'";]+/gi;
const SK_SECRET_RE = /\bsk-[^\s,'";]+/g;
const LIC_SECRET_RE = /\blic_[^\s,'";]+/g;
const SESSDATA_SECRET_RE = /\bSESSDATA=[^\s;,'"&]+/gi;
const INLINE_URL_RE = /https?:\/\/[^\s<>"'`)\]]+/gi;

export interface PassiveCaptureInput {
  originPlatform?: string | null;
  sourceUrl?: string;
  originNativeId?: string;
  title?: string;
  content: string;
  links?: string[];
  imageUrls?: string[];
  capturedAt?: string;
}

export interface PassiveCapturePayload {
  originPlatform: string;
  sourceKind: "browser_passive";
  originNativeId: string;
  title: string;
  content: string;
  links: string[];
  imageUrls: string[];
  sourceUrl: string;
  visibility: "public";
  capturedAt: string;
}

export function isPassiveCapturePlatformDenied(platform?: string | null): boolean {
  if (typeof platform !== "string") return false;
  const trimmed = platform.trim();
  if (!trimmed) return false;
  return PASSIVE_CAPTURE_DENY_PLATFORM_RE.test(trimmed);
}

export function isPassiveCaptureHostDenied(rawUrl: string): boolean {
  if (!rawUrl) return false;
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase();
    return PASSIVE_CAPTURE_DENY_HOSTS.some((host) => hostname === host || hostname.endsWith(`.${host}`));
  } catch {
    return false;
  }
}

export function resolvePassiveCapturePlatform(rawUrl: string): string | null {
  if (!rawUrl || isPassiveCaptureHostDenied(rawUrl)) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    const hostname = parsed.hostname.toLowerCase();
    const mapped = PASSIVE_CAPTURE_ALLOWED_HOSTS[hostname];
    if (!mapped) return null;
    if (ZHIHU_HOSTS.has(hostname)) {
      const path = parsed.pathname.toLowerCase();
      const isArticlePath = path.startsWith("/p/") || path === "/write" || path.startsWith("/write/");
      return isArticlePath ? "ARTICLE_ZHIHU" : "DYNAMIC_ZHIHU";
    }
    return mapped;
  } catch {
    return null;
  }
}

export function sanitizePassiveCaptureUrl(rawUrl?: string): string | undefined {
  if (!rawUrl || typeof rawUrl !== "string") return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    parsed.username = "";
    parsed.password = "";
    parsed.hash = "";
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_QUERY_PARAM_RE.test(key)) {
        parsed.searchParams.delete(key);
      }
    }
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export function stripPassiveCaptureSecrets(text: string): string {
  return String(text || "")
    .replace(BEARER_SECRET_RE, "[REDACTED]")
    .replace(SK_SECRET_RE, "[REDACTED]")
    .replace(LIC_SECRET_RE, "[REDACTED]")
    .replace(SESSDATA_SECRET_RE, "[REDACTED]");
}

export function computePassiveCaptureHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function extractNativeIdFromUrl(sourceUrl: string): string | null {
  if (!sourceUrl) return null;
  try {
    const parsed = new URL(sourceUrl);
    const statusMatch = parsed.pathname.match(/\/status\/(\d+)/);
    if (statusMatch?.[1]) return statusMatch[1];
    const zhihuArticleMatch = parsed.pathname.match(/\/p\/(\d+)/);
    if (zhihuArticleMatch?.[1]) return zhihuArticleMatch[1];
    const okjikeMatch = parsed.pathname.match(/\/originalPost\/([a-zA-Z0-9]+)/);
    if (okjikeMatch?.[1]) return okjikeMatch[1];
  } catch {
    return null;
  }
  return null;
}

export function buildPassiveCapturePayload(input: PassiveCaptureInput): PassiveCapturePayload | null {
  if (!input || typeof input !== "object") return null;
  if (isPassiveCapturePlatformDenied(input.originPlatform)) return null;
  if (isPassiveCaptureHostDenied(input.sourceUrl || "")) return null;

  const resolvedPlatform = input.sourceUrl ? resolvePassiveCapturePlatform(input.sourceUrl) : null;
  const originPlatform = String(input.originPlatform || resolvedPlatform || "").trim();
  if (!originPlatform || isPassiveCapturePlatformDenied(originPlatform)) return null;

  const sanitizedTitle = stripPassiveCaptureSecrets(input.title ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TITLE_LENGTH);

  const sanitizedContent = stripPassiveCaptureSecrets(input.content ?? "")
    .replace(/\r\n/g, "\n")
    .trim()
    .slice(0, MAX_CONTENT_LENGTH);

  if (sanitizedContent.length < MIN_CONTENT_LENGTH) return null;

  const sourceUrl = sanitizePassiveCaptureUrl(input.sourceUrl) ?? "";

  const linkSet = new Set<string>();
  for (const rawLink of input.links ?? []) {
    const cleanLink = sanitizePassiveCaptureUrl(rawLink);
    if (cleanLink) linkSet.add(cleanLink);
  }
  for (const match of sanitizedContent.match(INLINE_URL_RE) ?? []) {
    const cleanLink = sanitizePassiveCaptureUrl(match);
    if (cleanLink) linkSet.add(cleanLink);
  }

  const imageSet = new Set<string>();
  for (const rawImg of input.imageUrls ?? []) {
    if (imageSet.size >= MAX_IMAGE_URLS) break;
    const cleanImg = sanitizePassiveCaptureUrl(rawImg);
    if (cleanImg?.startsWith("https://")) {
      imageSet.add(cleanImg);
    }
  }

  const explicitNativeId = String(input.originNativeId || "").trim();
  const originNativeId =
    explicitNativeId ||
    extractNativeIdFromUrl(sourceUrl) ||
    `passive_${computePassiveCaptureHash(`${originPlatform}|${sanitizedTitle}|${sanitizedContent}`)}`;

  const capturedAt =
    input.capturedAt && !Number.isNaN(Date.parse(input.capturedAt)) ? input.capturedAt : new Date().toISOString();

  return {
    originPlatform,
    sourceKind: "browser_passive",
    originNativeId,
    title: sanitizedTitle,
    content: sanitizedContent,
    links: Array.from(linkSet),
    imageUrls: Array.from(imageSet),
    sourceUrl,
    visibility: "public",
    capturedAt,
  };
}
