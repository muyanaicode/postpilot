// Official API, RSS/Atom, Bluesky, Threads, WeChat MP, Local Markdown/Obsidian Folder,
// and Universal Push Webhook ingest adapters for PostPilot Inbound Auto-Sync ("EchoSync").
import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { chmod, mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type {
  CanonicalInboundPost,
  CanonicalMediaItem,
  InboundCaptureWebhookPayload,
  InboundDeliveryMode,
  InboundSourceKind,
  InboundVisibility,
} from "../core/inbound-sync-types.js";
import { DEFAULT_WECHAT_MP_API_BASE, readLocalWeChatMpConfig, resolvePostPilotHome } from "../engines/wechat-mp.js";

const REQUEST_TIMEOUT_MS = 25_000;
const DEFAULT_BLUESKY_API_BASE = "https://public.api.bsky.app";
const DEFAULT_THREADS_API_BASE = "https://graph.threads.net";
const MAX_WEBHOOK_CONTENT_CHARS = 50_000;
const MAX_WEBHOOK_BASE64_IMAGES = 9;
const MAX_WEBHOOK_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_MEDIA_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_MEDIA_BYTES = 200 * 1024 * 1024;
const MAX_SAFE_REDIRECTS = 3;
const VALID_VISIBILITIES = new Set<InboundVisibility>(["public", "private", "group_restricted", "unknown"]);
const ALLOWED_IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif"]);
const ALLOWED_LOCAL_IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const ALLOWED_LOCAL_VIDEO_EXTS = new Set([".mp4", ".mov", ".m4v"]);

// ---------------------------------------------------------------------------
// Shared Security, URL, HTML & Cursor Helpers
// ---------------------------------------------------------------------------

function isBlockedIpv4Octets(a: number, b: number, _c: number, _d: number): boolean {
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / IMDS)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmark)
  if (a >= 224) return true; // multicast / reserved / broadcast
  return false;
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

function parseIpv6Groups(rawIp: string): number[] | null {
  let ip = rawIp.split("%")[0]?.toLowerCase() ?? "";
  if (!ip) return null;

  // Handle embedded IPv4 tail (e.g. ::ffff:127.0.0.1)
  if (ip.includes(".")) {
    const lastColon = ip.lastIndexOf(":");
    if (lastColon === -1) return null;
    const octets = parseIpv4Octets(ip.slice(lastColon + 1));
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = ip.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseSegment = (segment: string): number[] | null => {
    if (!segment) return [];
    const tokens = segment.split(":");
    const out: number[] = [];
    for (const tok of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
      out.push(Number.parseInt(tok, 16));
    }
    return out;
  };

  if (doubleColonParts.length === 2) {
    const left = parseSegment(doubleColonParts[0] ?? "");
    const right = parseSegment(doubleColonParts[1] ?? "");
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing <= 0) return null;
    return [...left, ...new Array<number>(missing).fill(0), ...right];
  }

  const groups = parseSegment(ip);
  if (!groups || groups.length !== 8) return null;
  return groups;
}

function isBlockedIpAddress(rawHost: string): boolean {
  const host = rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost;
  const ipv4 = parseIpv4Octets(host);
  if (ipv4) {
    return isBlockedIpv4Octets(ipv4[0], ipv4[1], ipv4[2], ipv4[3]);
  }
  if (host.includes(":")) {
    const groups = parseIpv6Groups(host);
    if (!groups) return true; // Fail closed on malformed IPv6
    const allZeroPrefix6 =
      groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0;
    // Unspecified :: or loopback ::1
    if (allZeroPrefix6 && groups[6] === 0 && (groups[7] === 0 || groups[7] === 1)) {
      return true;
    }
    // IPv4-mapped ::ffff:0:0/96
    const isIpv4Mapped =
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0xffff;
    if (isIpv4Mapped) {
      return isBlockedIpv4Octets((groups[6] >> 8) & 0xff, groups[6] & 0xff, (groups[7] >> 8) & 0xff, groups[7] & 0xff);
    }
    // IPv4-compatible ::/96 (deprecated)
    if (allZeroPrefix6) {
      return isBlockedIpv4Octets((groups[6] >> 8) & 0xff, groups[6] & 0xff, (groups[7] >> 8) & 0xff, groups[7] & 0xff);
    }
    // NAT64 well-known prefix 64:ff9b::/96
    if (
      groups[0] === 0x0064 &&
      groups[1] === 0xff9b &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0
    ) {
      return isBlockedIpv4Octets((groups[6] >> 8) & 0xff, groups[6] & 0xff, (groups[7] >> 8) & 0xff, groups[7] & 0xff);
    }
    // ULA fc00::/7
    if ((groups[0] & 0xfe00) === 0xfc00) return true;
    // Link-local fe80::/10
    if ((groups[0] & 0xffc0) === 0xfe80) return true;
    // Deprecated site-local fec0::/10
    if ((groups[0] & 0xffc0) === 0xfec0) return true;
    // Multicast ff00::/8
    if ((groups[0] & 0xff00) === 0xff00) return true;
    return false;
  }
  return false;
}

export function isSafeHttpUrl(raw: string | undefined | null): raw is string {
  if (!raw || typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    if (!parsed.hostname) return false;

    const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
    const unwrapped = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
    if (!unwrapped) return false;

    if (
      unwrapped === "localhost" ||
      unwrapped === "ip6-localhost" ||
      unwrapped === "ip6-loopback" ||
      unwrapped.endsWith(".localhost") ||
      unwrapped.endsWith(".local") ||
      unwrapped.endsWith(".internal") ||
      unwrapped.endsWith(".localdomain") ||
      unwrapped.endsWith(".home.arpa")
    ) {
      return false;
    }

    if (isBlockedIpAddress(unwrapped)) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

export async function assertSafeRemoteUrl(urlStr: string, opts?: { resolveDns?: boolean }): Promise<string> {
  if (!isSafeHttpUrl(urlStr)) {
    throw new Error("UNSAFE_REMOTE_URL");
  }
  const normalized = urlStr.trim();
  if (opts?.resolveDns === true) {
    const parsed = new URL(normalized);
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
    const unwrapped = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
    if (!parseIpv4Octets(unwrapped) && !unwrapped.includes(":")) {
      const records = await lookup(unwrapped, { all: true });
      if (!records.length) {
        throw new Error("UNSAFE_REMOTE_URL");
      }
      for (const rec of records) {
        if (isBlockedIpAddress(rec.address)) {
          throw new Error("UNSAFE_REMOTE_URL");
        }
      }
    }
  }
  return normalized;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const SAFE_REDIRECT_ERROR_CODES = new Set([
  "UNSAFE_REMOTE_URL",
  "UNSAFE_REDIRECT_URL",
  "TOO_MANY_REDIRECTS",
  "INVALID_REDIRECT_LOCATION",
]);

async function fetchWithSafeRedirects(
  initialUrl: string,
  init: RequestInit,
  customFetchFn?: typeof fetch,
): Promise<Response> {
  const fetchFn = customFetchFn ?? fetch;
  const resolveDns = !customFetchFn;
  let currentUrl = await assertSafeRemoteUrl(initialUrl, { resolveDns });
  let currentMethod = (init.method || "GET").toUpperCase();
  let currentBody = init.body;
  let currentHeaders = new Headers(init.headers);

  for (let hop = 0; hop <= MAX_SAFE_REDIRECTS; hop++) {
    const res = await fetchFn(currentUrl, {
      ...init,
      method: currentMethod,
      headers: currentHeaders,
      ...(currentBody !== undefined ? { body: currentBody } : {}),
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!REDIRECT_STATUSES.has(res.status)) {
      return res;
    }

    if (hop === MAX_SAFE_REDIRECTS) {
      throw new Error("TOO_MANY_REDIRECTS");
    }

    const location = res.headers.get("location")?.trim();
    if (!location) {
      throw new Error("INVALID_REDIRECT_LOCATION");
    }

    let nextUrl: string;
    try {
      nextUrl = new URL(location, currentUrl).toString();
    } catch {
      throw new Error("INVALID_REDIRECT_LOCATION");
    }

    if (!isSafeHttpUrl(nextUrl)) {
      throw new Error("UNSAFE_REDIRECT_URL");
    }
    try {
      nextUrl = await assertSafeRemoteUrl(nextUrl, { resolveDns });
    } catch {
      throw new Error("UNSAFE_REDIRECT_URL");
    }

    // Strip credentials when redirecting across origins
    if (new URL(nextUrl).origin !== new URL(currentUrl).origin) {
      currentHeaders = new Headers(currentHeaders);
      currentHeaders.delete("authorization");
      currentHeaders.delete("cookie");
    }

    if (res.status === 303 || ((res.status === 301 || res.status === 302) && currentMethod === "POST")) {
      currentMethod = "GET";
      currentBody = undefined;
      currentHeaders = new Headers(currentHeaders);
      currentHeaders.delete("content-type");
      currentHeaders.delete("content-length");
    }

    currentUrl = nextUrl;
  }

  throw new Error("TOO_MANY_REDIRECTS");
}

function normalizeHttpUrl(raw: string | undefined | null): string | undefined {
  if (!isSafeHttpUrl(raw)) return undefined;
  return raw.trim();
}

function hasPathTraversalSegment(rawPath: string): boolean {
  const normalized = rawPath.replace(/\\/g, "/");
  return normalized.split("/").some((segment) => segment === "..");
}

function isContainedInRoot(candidateReal: string, rootReal: string): boolean {
  if (candidateReal === rootReal) return true;
  const prefix = rootReal.endsWith(sep) ? rootReal : `${rootReal}${sep}`;
  return candidateReal.startsWith(prefix);
}

function toIsoTimestamp(raw: string | number | Date | undefined | null, fallbackIso: string): string {
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? fallbackIso : raw.toISOString();
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? fallbackIso : d.toISOString();
  }
  if (typeof raw === "string" && raw.trim()) {
    const parsed = Date.parse(raw.trim());
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return fallbackIso;
}

function isIsoCursor(cursor: string): boolean {
  return /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2})/.test(cursor.trim()) && !Number.isNaN(Date.parse(cursor.trim()));
}

function filterByCursor(
  posts: CanonicalInboundPost[],
  cursor: string | undefined,
): { filtered: CanonicalInboundPost[]; nextCursor?: string } {
  const trimmedCursor = cursor?.trim();
  let filtered = posts;

  if (trimmedCursor) {
    if (isIsoCursor(trimmedCursor)) {
      const cursorMs = Date.parse(trimmedCursor);
      filtered = posts.filter((p) => {
        const ts = Date.parse(p.createdAt);
        return !Number.isNaN(ts) && ts > cursorMs;
      });
    } else {
      const idx = posts.findIndex((p) => p.originNativeId === trimmedCursor);
      if (idx >= 0) {
        filtered = posts.slice(0, idx);
      }
    }
  }

  let nextCursor = trimmedCursor;
  if (filtered.length > 0) {
    if (trimmedCursor && !isIsoCursor(trimmedCursor)) {
      nextCursor = filtered[0]?.originNativeId;
    } else {
      let maxMs = Number.NEGATIVE_INFINITY;
      let maxIso: string | undefined;
      for (const post of filtered) {
        const ms = Date.parse(post.createdAt);
        if (!Number.isNaN(ms) && ms > maxMs) {
          maxMs = ms;
          maxIso = post.createdAt;
        }
      }
      nextCursor = maxIso ?? filtered[0]?.originNativeId;
    }
  }

  return { filtered, nextCursor };
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

function extractHtmlAssetsAndText(html: string): { text: string; imageUrls: string[]; links: string[] } {
  const imageUrls: string[] = [];
  const links: string[] = [];
  const seenImages = new Set<string>();
  const seenLinks = new Set<string>();

  const unwrapped = html.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");

  for (const match of unwrapped.matchAll(/<img\b[^>]*?\b(?:src|data-src)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)) {
    const rawUrl = decodeXmlEntities((match[1] ?? match[2] ?? match[3] ?? "").trim());
    const safe = normalizeHttpUrl(rawUrl);
    if (safe && !seenImages.has(safe)) {
      seenImages.add(safe);
      imageUrls.push(safe);
    }
  }

  for (const match of unwrapped.matchAll(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)) {
    const rawUrl = decodeXmlEntities((match[1] ?? match[2] ?? match[3] ?? "").trim());
    const safe = normalizeHttpUrl(rawUrl);
    if (safe && !seenLinks.has(safe)) {
      seenLinks.add(safe);
      links.push(safe);
    }
  }

  const withoutScripts = unwrapped
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");

  const withBreaks = withoutScripts
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|section|article|blockquote|h[1-6]|pre|ul|ol|table)>/gi, "\n\n")
    .replace(/<\/(?:li|tr)>/gi, "\n")
    .replace(/<hr\s*\/?>/gi, "\n\n")
    .replace(/<[^>]+>/g, "");

  const decoded = decodeXmlEntities(withBreaks);
  const text = decoded
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { text, imageUrls, links };
}

function dedupeStrings(values: Array<string | undefined | null>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function dedupeMedia(items: CanonicalMediaItem[]): CanonicalMediaItem[] {
  const out: CanonicalMediaItem[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const key = `${item.kind}|${item.localPath ?? ""}|${item.url ?? ""}|${item.thumbUrl ?? ""}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

function extractInlineUrls(text: string): string[] {
  const urls: string[] = [];
  for (const m of text.matchAll(/https?:\/\/[^\s<>()[\]"']+/gi)) {
    const cleaned = m[0].replace(/[.,;:!?]+$/, "");
    const safe = normalizeHttpUrl(cleaned);
    if (safe) urls.push(safe);
  }
  return dedupeStrings(urls);
}

function mimeForExt(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".gif") return "image/gif";
  if (ext === ".webp") return "image/webp";
  if (ext === ".avif") return "image/avif";
  if (ext === ".mp4" || ext === ".m4v") return "video/mp4";
  if (ext === ".mov") return "video/quicktime";
  if (ext === ".webm") return "video/webm";
  return "image/jpeg";
}

function extForMime(mime: string | undefined, fallbackName?: string): string {
  const normalized = (mime || "").toLowerCase();
  if (normalized.includes("png")) return ".png";
  if (normalized.includes("gif")) return ".gif";
  if (normalized.includes("webp")) return ".webp";
  if (normalized.includes("avif")) return ".avif";
  if (normalized.includes("jpeg") || normalized.includes("jpg")) return ".jpg";
  if (fallbackName) {
    const ext = extname(fallbackName).toLowerCase();
    if (ALLOWED_IMAGE_EXTS.has(ext)) return ext === ".jpeg" ? ".jpg" : ext;
  }
  return ".jpg";
}

// ---------------------------------------------------------------------------
// 1. RSS 2.0 & Atom Feed Parser + Poller
// ---------------------------------------------------------------------------

export interface ParseRssAtomOptions {
  feedUrl?: string;
  originPlatform?: string;
  sourceKind?: InboundSourceKind;
  limit?: number;
  capturedAt?: string;
}

export interface PollRssAtomOptions {
  feedUrl: string;
  originPlatform?: string;
  sourceKind?: InboundSourceKind;
  cursor?: string;
  etag?: string;
  lastModified?: string;
  limit?: number;
  fetchFn?: typeof fetch;
}

export interface PollRssAtomResult {
  ok: boolean;
  posts: CanonicalInboundPost[];
  nextCursor?: string;
  etag?: string;
  lastModified?: string;
  notModified?: boolean;
  error?: string;
}

export function buildYouTubeRssUrl(channelId: string): string {
  const trimmed = channelId.trim();
  if (!trimmed || /[\s/?#&]/.test(trimmed)) {
    throw new Error("INVALID_YOUTUBE_CHANNEL_ID");
  }
  return `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(trimmed)}`;
}

function extractFirstTagText(xml: string, tagNames: string[]): string | undefined {
  for (const tag of tagNames) {
    const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "i");
    const match = xml.match(re);
    if (match?.[1] !== undefined) {
      const value = decodeXmlEntities(match[1]).trim();
      if (value) return value;
    }
  }
  return undefined;
}

function extractFirstTagRaw(xml: string, tagNames: string[]): string | undefined {
  for (const tag of tagNames) {
    const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "i");
    const match = xml.match(re);
    if (match?.[1] !== undefined) {
      const value = match[1].trim();
      if (value) return value;
    }
  }
  return undefined;
}

function parseAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const m of attrText.matchAll(/([a-zA-Z0-9:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    const key = (m[1] || "").toLowerCase();
    const val = decodeXmlEntities(m[2] ?? m[3] ?? "").trim();
    if (key) attrs[key] = val;
  }
  return attrs;
}

function extractAllBlocks(xml: string, tagName: string): string[] {
  const blocks: string[] = [];
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, "gi");
  for (const m of xml.matchAll(re)) {
    if (m[1]) blocks.push(m[1]);
  }
  return blocks;
}

function inferFeedPlatformAndKind(
  xml: string,
  opts?: ParseRssAtomOptions,
): { originPlatform: string; sourceKind: InboundSourceKind } {
  const feedUrl = (opts?.feedUrl || "").toLowerCase();
  const isYouTube = feedUrl.includes("youtube.com/feeds/videos.xml") || /<yt:videoId\b/i.test(xml);
  const isSubstack = feedUrl.includes("substack.com");

  if (isYouTube) {
    return {
      originPlatform: opts?.originPlatform || "VIDEO_YOUTUBE",
      sourceKind: opts?.sourceKind || "youtube_rss",
    };
  }
  if (isSubstack) {
    return {
      originPlatform: opts?.originPlatform || "ARTICLE_SUBSTACK",
      sourceKind: opts?.sourceKind || "substack_rss",
    };
  }
  return {
    originPlatform: opts?.originPlatform || "RSS_FEED",
    sourceKind: opts?.sourceKind || "rss_feed",
  };
}

function extractAtomLink(entryXml: string): string | undefined {
  let fallback: string | undefined;
  for (const m of entryXml.matchAll(/<link\b([^>]*?)\/?>(?:<\/link>)?/gi)) {
    const attrs = parseAttributes(m[1] || "");
    const href = normalizeHttpUrl(attrs.href);
    if (!href) continue;
    const rel = (attrs.rel || "alternate").toLowerCase();
    if (rel === "alternate") return href;
    if (!fallback && rel !== "self" && rel !== "hub") {
      fallback = href;
    }
  }
  return fallback;
}

function extractMediaTags(blockXml: string): CanonicalMediaItem[] {
  const media: CanonicalMediaItem[] = [];

  for (const m of blockXml.matchAll(/<media:thumbnail\b([^>]*?)\/?>(?:<\/media:thumbnail>)?/gi)) {
    const attrs = parseAttributes(m[1] || "");
    const url = normalizeHttpUrl(attrs.url);
    if (url) media.push({ kind: "image", url, thumbUrl: url });
  }

  for (const m of blockXml.matchAll(/<enclosure\b([^>]*?)\/?>(?:<\/enclosure>)?/gi)) {
    const attrs = parseAttributes(m[1] || "");
    const url = normalizeHttpUrl(attrs.url);
    if (!url) continue;
    const type = (attrs.type || "").toLowerCase();
    if (type.startsWith("video/")) {
      media.push({ kind: "video", url, mimeType: type });
    } else if (!type || type.startsWith("image/")) {
      media.push({ kind: "image", url, ...(type ? { mimeType: type } : {}) });
    }
  }

  for (const m of blockXml.matchAll(/<media:content\b([^>]*?)\/?>(?:<\/media:content>)?/gi)) {
    const attrs = parseAttributes(m[1] || "");
    const url = normalizeHttpUrl(attrs.url);
    if (!url) continue;
    const type = (attrs.type || "").toLowerCase();
    const medium = (attrs.medium || "").toLowerCase();
    if (medium === "video" || type.startsWith("video/")) {
      media.push({ kind: "video", url, ...(type ? { mimeType: type } : {}) });
    } else if (medium === "image" || type.startsWith("image/")) {
      media.push({ kind: "image", url, ...(type ? { mimeType: type } : {}) });
    }
  }

  return media;
}

function extractCategories(blockXml: string): string[] {
  const tags: string[] = [];
  for (const m of blockXml.matchAll(/<category\b([^>]*?)(?:\/>|>([\s\S]*?)<\/category>)/gi)) {
    const attrs = parseAttributes(m[1] || "");
    const text = m[2] ? decodeXmlEntities(m[2]).trim() : "";
    const candidate = attrs.label || attrs.term || text;
    if (candidate) tags.push(candidate);
  }
  return dedupeStrings(tags);
}

export function parseRssOrAtomXml(xml: string, opts?: ParseRssAtomOptions): CanonicalInboundPost[] {
  const capturedAt = opts?.capturedAt ?? new Date().toISOString();
  const { originPlatform, sourceKind } = inferFeedPlatformAndKind(xml, opts);

  const isAtom = /<feed\b/i.test(xml) && /<entry\b/i.test(xml);
  const posts: CanonicalInboundPost[] = [];

  if (isAtom) {
    const feedAuthor = extractFirstTagText(xml.replace(/<entry\b[\s\S]*$/i, ""), ["name"]);
    const entries = extractAllBlocks(xml, "entry");
    for (const entry of entries) {
      const ytVideoId = extractFirstTagText(entry, ["yt:videoId"]);
      const ytChannelId = extractFirstTagText(entry, ["yt:channelId"]);
      const title = extractFirstTagText(entry, ["title"]);
      const sourceUrl =
        extractAtomLink(entry) ??
        (ytVideoId ? `https://www.youtube.com/watch?v=${encodeURIComponent(ytVideoId)}` : undefined);
      const rawContent =
        extractFirstTagRaw(entry, ["content:encoded", "content", "media:description", "summary"]) ?? "";
      const extracted = extractHtmlAssetsAndText(rawContent);
      const authorBlock = extractFirstTagRaw(entry, ["author"]);
      const authorName = (authorBlock ? extractFirstTagText(authorBlock, ["name"]) : undefined) ?? feedAuthor;
      const rawId =
        ytVideoId ??
        extractFirstTagText(entry, ["id"]) ??
        sourceUrl ??
        createHash("sha256")
          .update(`${title ?? ""}|${extracted.text.slice(0, 200)}`, "utf8")
          .digest("hex")
          .slice(0, 24);
      const createdAt = toIsoTimestamp(extractFirstTagText(entry, ["published", "updated"]), capturedAt);
      const media = dedupeMedia([
        ...extractMediaTags(entry),
        ...extracted.imageUrls.map((url): CanonicalMediaItem => ({ kind: "image", url })),
      ]);
      const links = dedupeStrings([sourceUrl, ...extracted.links]);
      const rawTags = extractCategories(entry);

      posts.push({
        originPlatform,
        sourceKind,
        originNativeId: rawId,
        ...(ytChannelId ? { authorId: ytChannelId } : {}),
        ...(authorName ? { authorName } : {}),
        ...(title ? { title } : {}),
        content: extracted.text || title || "",
        links,
        media,
        visibility: "public",
        createdAt,
        capturedAt,
        ...(sourceUrl ? { sourceUrl } : {}),
        ...(rawTags.length > 0 ? { rawTags } : {}),
        ...(ytVideoId ? { metadata: { ytVideoId, ...(ytChannelId ? { ytChannelId } : {}) } } : {}),
      });
    }
  } else {
    const items = extractAllBlocks(xml, "item");
    for (const item of items) {
      const title = extractFirstTagText(item, ["title"]);
      const rawLink = extractFirstTagText(item, ["link"]);
      const sourceUrl = normalizeHttpUrl(rawLink);
      const encoded = extractFirstTagRaw(item, ["content:encoded"]);
      const description = extractFirstTagRaw(item, ["description", "media:description"]);
      const primaryHtml = encoded && encoded.length >= (description?.length ?? 0) ? encoded : (description ?? "");
      const extracted = extractHtmlAssetsAndText(primaryHtml);
      const authorName = extractFirstTagText(item, ["dc:creator", "author"]);
      const guid = extractFirstTagText(item, ["guid"]);
      const originNativeId =
        guid ??
        sourceUrl ??
        createHash("sha256")
          .update(`${title ?? ""}|${extracted.text.slice(0, 200)}`, "utf8")
          .digest("hex")
          .slice(0, 24);
      const createdAt = toIsoTimestamp(
        extractFirstTagText(item, ["pubDate", "dc:date", "published", "updated"]),
        capturedAt,
      );
      const media = dedupeMedia([
        ...extractMediaTags(item),
        ...extracted.imageUrls.map((url): CanonicalMediaItem => ({ kind: "image", url })),
      ]);
      const links = dedupeStrings([sourceUrl, ...extracted.links]);
      const rawTags = extractCategories(item);

      posts.push({
        originPlatform,
        sourceKind,
        originNativeId,
        ...(authorName ? { authorName } : {}),
        ...(title ? { title } : {}),
        content: extracted.text || title || "",
        links,
        media,
        visibility: "public",
        createdAt,
        capturedAt,
        ...(sourceUrl ? { sourceUrl } : {}),
        ...(rawTags.length > 0 ? { rawTags } : {}),
      });
    }
  }

  if (opts?.limit && opts.limit > 0) {
    return posts.slice(0, opts.limit);
  }
  return posts;
}

export async function pollRssAtomFeed(opts: PollRssAtomOptions): Promise<PollRssAtomResult> {
  const safeFeedUrl = normalizeHttpUrl(opts.feedUrl);
  if (!safeFeedUrl) {
    return { ok: false, posts: [], error: "INVALID_FEED_URL" };
  }

  const headers: Record<string, string> = {
    accept: "application/atom+xml, application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
    "user-agent": "PostPilot-EchoSync/1.0",
  };
  if (opts.etag?.trim()) headers["if-none-match"] = opts.etag.trim();
  if (opts.lastModified?.trim()) headers["if-modified-since"] = opts.lastModified.trim();

  let res: Response;
  try {
    res = await fetchWithSafeRedirects(
      safeFeedUrl,
      {
        method: "GET",
        headers,
      },
      opts.fetchFn,
    );
  } catch (err) {
    return {
      ok: false,
      posts: [],
      error: err instanceof Error ? err.message : "RSS_FETCH_FAILED",
    };
  }

  const etag = res.headers.get("etag") ?? opts.etag;
  const lastModified = res.headers.get("last-modified") ?? opts.lastModified;

  if (res.status === 304) {
    return {
      ok: true,
      posts: [],
      ...(opts.cursor ? { nextCursor: opts.cursor } : {}),
      ...(etag ? { etag } : {}),
      ...(lastModified ? { lastModified } : {}),
      notModified: true,
    };
  }

  if (!res.ok) {
    return {
      ok: false,
      posts: [],
      ...(etag ? { etag } : {}),
      ...(lastModified ? { lastModified } : {}),
      error: `RSS_HTTP_${res.status}`,
    };
  }

  const xml = await res.text();
  const parsed = parseRssOrAtomXml(xml, {
    feedUrl: safeFeedUrl,
    originPlatform: opts.originPlatform,
    sourceKind: opts.sourceKind,
  });

  const { filtered, nextCursor } = filterByCursor(parsed, opts.cursor);
  const limited = opts.limit && opts.limit > 0 ? filtered.slice(0, opts.limit) : filtered;

  return {
    ok: true,
    posts: limited,
    ...(nextCursor ? { nextCursor } : {}),
    ...(etag ? { etag } : {}),
    ...(lastModified ? { lastModified } : {}),
    notModified: false,
  };
}

// ---------------------------------------------------------------------------
// 2. Official WeChat MP Published Articles Poller
// ---------------------------------------------------------------------------

export interface PollWeChatMpOptions {
  accountId?: string;
  accessToken?: string;
  apiBaseUrl?: string;
  cursor?: string;
  limit?: number;
  offset?: number;
  fetchFn?: typeof fetch;
}

export interface PollWeChatMpResult {
  ok: boolean;
  posts: CanonicalInboundPost[];
  nextCursor?: string;
  totalCount?: number;
  error?: string;
}

interface WeChatNewsItem {
  title?: string;
  author?: string;
  digest?: string;
  content?: string;
  url?: string;
  thumb_url?: string;
}

interface WeChatPublishedItem {
  article_id?: string;
  update_time?: number;
  content?: {
    news_item?: WeChatNewsItem[];
  };
}

interface WeChatBatchGetResponse {
  errcode?: number;
  errmsg?: string;
  total_count?: number;
  item_count?: number;
  item?: WeChatPublishedItem[];
}

export async function pollWeChatMpPublished(opts: PollWeChatMpOptions = {}): Promise<PollWeChatMpResult> {
  const apiBase = normalizeHttpUrl((opts.apiBaseUrl || DEFAULT_WECHAT_MP_API_BASE).replace(/\/+$/, ""));
  if (!apiBase) {
    return { ok: false, posts: [], error: "INVALID_WECHAT_API_BASE" };
  }

  let accessToken = opts.accessToken?.trim();
  if (!accessToken) {
    const cfg = await readLocalWeChatMpConfig(opts.accountId);
    if (!cfg) {
      return { ok: false, posts: [], error: "WECHAT_MP_NOT_CONFIGURED" };
    }
    if (cfg.mode !== "direct" || !cfg.appId || !cfg.appSecret) {
      return { ok: false, posts: [], error: "WECHAT_MP_DIRECT_CREDENTIALS_REQUIRED" };
    }

    let tokenRes: Response;
    try {
      tokenRes = await fetchWithSafeRedirects(
        `${apiBase}/cgi-bin/stable_token`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            grant_type: "client_credential",
            appid: cfg.appId,
            secret: cfg.appSecret,
            force_refresh: false,
          }),
        },
        opts.fetchFn,
      );
    } catch (err) {
      const code = err instanceof Error && SAFE_REDIRECT_ERROR_CODES.has(err.message) ? err.message : undefined;
      return { ok: false, posts: [], error: code ?? "WECHAT_TOKEN_REQUEST_FAILED" };
    }

    const tokenJson = (await tokenRes.json().catch(() => ({}))) as {
      errcode?: number;
      access_token?: string;
    };
    if (!tokenRes.ok || (typeof tokenJson.errcode === "number" && tokenJson.errcode !== 0) || !tokenJson.access_token) {
      return {
        ok: false,
        posts: [],
        error: `WECHAT_TOKEN_ERROR_${tokenJson.errcode ?? tokenRes.status}`,
      };
    }
    accessToken = tokenJson.access_token;
  }

  const count = Math.min(Math.max(1, opts.limit ?? 20), 20);
  const offset = Math.max(0, opts.offset ?? 0);

  let res: Response;
  try {
    res = await fetchWithSafeRedirects(
      `${apiBase}/cgi-bin/freepublish/batchget?access_token=${encodeURIComponent(accessToken)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ offset, count, no_content: 0 }),
      },
      opts.fetchFn,
    );
  } catch (err) {
    const code = err instanceof Error && SAFE_REDIRECT_ERROR_CODES.has(err.message) ? err.message : undefined;
    return { ok: false, posts: [], error: code ?? "WECHAT_BATCHGET_REQUEST_FAILED" };
  }

  const data = (await res.json().catch(() => ({}))) as WeChatBatchGetResponse;
  if (!res.ok || (typeof data.errcode === "number" && data.errcode !== 0)) {
    return {
      ok: false,
      posts: [],
      error: `WECHAT_API_ERROR_${data.errcode ?? res.status}`,
    };
  }

  const capturedAt = new Date().toISOString();
  const posts: CanonicalInboundPost[] = [];

  for (const entry of data.item ?? []) {
    const articleId = String(entry.article_id ?? "").trim();
    const createdAt = toIsoTimestamp(entry.update_time, capturedAt);
    const newsItems = entry.content?.news_item ?? [];

    newsItems.forEach((news, idx) => {
      const title = news.title?.trim() || undefined;
      const digest = news.digest?.trim() || undefined;
      const authorName = news.author?.trim() || undefined;
      const sourceUrl = normalizeHttpUrl(news.url);
      const thumbUrl = normalizeHttpUrl(news.thumb_url);
      const extracted = extractHtmlAssetsAndText(news.content ?? "");
      const content = extracted.text || digest || title || "";

      const mediaItems: CanonicalMediaItem[] = [];
      if (thumbUrl) {
        mediaItems.push({ kind: "image", url: thumbUrl, thumbUrl });
      }
      for (const imgUrl of extracted.imageUrls) {
        mediaItems.push({ kind: "image", url: imgUrl });
      }

      const nativeId = articleId
        ? `${articleId}:${idx}`
        : `wechat_mp:${createHash("sha256")
            .update(`${title ?? ""}|${sourceUrl ?? ""}|${idx}`)
            .digest("hex")
            .slice(0, 16)}`;

      posts.push({
        originPlatform: "ARTICLE_WEIXIN",
        sourceKind: "wechat_mp",
        originNativeId: nativeId,
        ...(authorName ? { authorName } : {}),
        ...(title ? { title } : {}),
        content,
        links: dedupeStrings([sourceUrl, ...extracted.links]),
        media: dedupeMedia(mediaItems),
        visibility: "public",
        createdAt,
        capturedAt,
        ...(sourceUrl ? { sourceUrl } : {}),
        metadata: {
          articleId,
          itemIndex: idx,
          ...(digest ? { digest } : {}),
        },
      });
    });
  }

  const { filtered, nextCursor } = filterByCursor(posts, opts.cursor);
  return {
    ok: true,
    posts: filtered,
    ...(nextCursor ? { nextCursor } : {}),
    ...(typeof data.total_count === "number" ? { totalCount: data.total_count } : {}),
  };
}

// ---------------------------------------------------------------------------
// 3. Bluesky ATProto Author Feed Poller
// ---------------------------------------------------------------------------

export interface PollBlueskyOptions {
  actor: string;
  cursor?: string;
  limit?: number;
  apiBaseUrl?: string;
  fetchFn?: typeof fetch;
}

export interface PollBlueskyResult {
  ok: boolean;
  posts: CanonicalInboundPost[];
  nextCursor?: string;
  error?: string;
}

interface BlueskyFeedItem {
  reason?: unknown;
  post?: {
    uri?: string;
    cid?: string;
    indexedAt?: string;
    author?: {
      did?: string;
      handle?: string;
      displayName?: string;
    };
    record?: {
      text?: string;
      createdAt?: string;
      facets?: Array<{
        features?: Array<{
          $type?: string;
          uri?: string;
          tag?: string;
        }>;
      }>;
    };
    embed?: {
      $type?: string;
      images?: Array<{ fullsize?: string; thumb?: string }>;
      external?: { uri?: string; thumb?: string; title?: string };
      playlist?: string;
      thumbnail?: string;
      media?: {
        images?: Array<{ fullsize?: string; thumb?: string }>;
        external?: { uri?: string; thumb?: string; title?: string };
        playlist?: string;
        thumbnail?: string;
      };
    };
  };
}

function collectBlueskyEmbed(
  embed: NonNullable<BlueskyFeedItem["post"]>["embed"],
  media: CanonicalMediaItem[],
  links: string[],
): void {
  if (!embed) return;
  for (const img of embed.images ?? []) {
    const url = normalizeHttpUrl(img.fullsize) ?? normalizeHttpUrl(img.thumb);
    const thumbUrl = normalizeHttpUrl(img.thumb);
    if (url) {
      media.push({ kind: "image", url, ...(thumbUrl ? { thumbUrl } : {}) });
    }
  }
  if (embed.external) {
    const extUrl = normalizeHttpUrl(embed.external.uri);
    if (extUrl) links.push(extUrl);
    const thumbUrl = normalizeHttpUrl(embed.external.thumb);
    if (thumbUrl) media.push({ kind: "link_thumb", url: thumbUrl, thumbUrl });
  }
  if (embed.playlist || embed.thumbnail) {
    const url = normalizeHttpUrl(embed.playlist);
    const thumbUrl = normalizeHttpUrl(embed.thumbnail);
    if (url || thumbUrl) {
      media.push({ kind: "video", ...(url ? { url } : {}), ...(thumbUrl ? { thumbUrl } : {}) });
    }
  }
  if (embed.media) {
    collectBlueskyEmbed(embed.media, media, links);
  }
}

export async function pollBlueskyAuthorFeed(opts: PollBlueskyOptions): Promise<PollBlueskyResult> {
  const actor = opts.actor?.trim();
  if (!actor) {
    return { ok: false, posts: [], error: "BLUESKY_ACTOR_REQUIRED" };
  }
  const apiBase = normalizeHttpUrl((opts.apiBaseUrl || DEFAULT_BLUESKY_API_BASE).replace(/\/+$/, ""));
  if (!apiBase) {
    return { ok: false, posts: [], error: "INVALID_BLUESKY_API_BASE" };
  }

  const limit = Math.min(Math.max(1, opts.limit ?? 20), 100);
  const url = `${apiBase}/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(actor)}&filter=posts_no_replies&limit=${limit}`;

  let res: Response;
  try {
    res = await fetchWithSafeRedirects(
      url,
      {
        method: "GET",
        headers: { accept: "application/json" },
      },
      opts.fetchFn,
    );
  } catch (err) {
    return {
      ok: false,
      posts: [],
      error: err instanceof Error ? err.message : "BLUESKY_FETCH_FAILED",
    };
  }

  if (!res.ok) {
    return { ok: false, posts: [], error: `BLUESKY_HTTP_${res.status}` };
  }

  const data = (await res.json().catch(() => ({}))) as { feed?: BlueskyFeedItem[] };
  const capturedAt = new Date().toISOString();
  const posts: CanonicalInboundPost[] = [];

  for (const item of data.feed ?? []) {
    if (item.reason || !item.post) continue;
    const post = item.post;
    const uri = post.uri?.trim() || "";
    const cid = post.cid?.trim() || "";
    const text = post.record?.text?.trim() || "";
    const media: CanonicalMediaItem[] = [];
    const links: string[] = [];
    const rawTags: string[] = [];

    collectBlueskyEmbed(post.embed, media, links);

    for (const facet of post.record?.facets ?? []) {
      for (const feature of facet.features ?? []) {
        if (feature.uri) {
          const safe = normalizeHttpUrl(feature.uri);
          if (safe) links.push(safe);
        }
        if (feature.tag?.trim()) {
          rawTags.push(feature.tag.trim());
        }
      }
    }

    const rkey = uri.includes("/") ? uri.split("/").pop() : undefined;
    const handleOrDid = post.author?.handle || post.author?.did;
    const sourceUrl =
      handleOrDid && rkey
        ? `https://bsky.app/profile/${encodeURIComponent(handleOrDid)}/post/${encodeURIComponent(rkey)}`
        : undefined;

    posts.push({
      originPlatform: "DYNAMIC_BLUESKY",
      sourceKind: "bluesky",
      originNativeId: uri || cid || createHash("sha256").update(text).digest("hex").slice(0, 24),
      ...(post.author?.did ? { authorId: post.author.did } : {}),
      ...(post.author?.displayName || post.author?.handle
        ? { authorName: post.author.displayName || post.author.handle }
        : {}),
      content: text,
      links: dedupeStrings([sourceUrl, ...links, ...extractInlineUrls(text)]),
      media: dedupeMedia(media),
      visibility: "public",
      createdAt: toIsoTimestamp(post.record?.createdAt ?? post.indexedAt, capturedAt),
      capturedAt,
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(rawTags.length > 0 ? { rawTags: dedupeStrings(rawTags) } : {}),
      metadata: {
        ...(uri ? { uri } : {}),
        ...(cid ? { cid } : {}),
        ...(post.author?.handle ? { handle: post.author.handle } : {}),
      },
    });
  }

  const { filtered, nextCursor } = filterByCursor(posts, opts.cursor);
  return {
    ok: true,
    posts: filtered,
    ...(nextCursor ? { nextCursor } : {}),
  };
}

// ---------------------------------------------------------------------------
// 4. Official Threads Own-Posts Poller
// ---------------------------------------------------------------------------

export interface PollThreadsOptions {
  accessToken?: string;
  apiBaseUrl?: string;
  cursor?: string;
  limit?: number;
  fetchFn?: typeof fetch;
}

export interface PollThreadsResult {
  ok: boolean;
  posts: CanonicalInboundPost[];
  nextCursor?: string;
  error?: string;
}

interface ThreadsPostItem {
  id?: string;
  text?: string;
  media_type?: string;
  media_url?: string;
  permalink?: string;
  timestamp?: string;
  username?: string;
}

async function readLocalThreadsToken(): Promise<string | undefined> {
  const filePath = join(resolvePostPilotHome(), "official-apis.json");
  try {
    const raw = JSON.parse(await readFile(filePath, "utf8")) as Record<string, unknown>;
    if (!raw || typeof raw !== "object") return undefined;
    const threadsObj = raw.threads as Record<string, unknown> | undefined;
    const candidate =
      (typeof threadsObj?.accessToken === "string" && threadsObj.accessToken) ||
      (typeof threadsObj?.access_token === "string" && threadsObj.access_token) ||
      (typeof raw.threadsAccessToken === "string" && raw.threadsAccessToken) ||
      (typeof raw.THREADS_ACCESS_TOKEN === "string" && raw.THREADS_ACCESS_TOKEN) ||
      "";
    return candidate.trim() || undefined;
  } catch {
    return undefined;
  }
}

export async function pollThreadsOwnPosts(opts: PollThreadsOptions = {}): Promise<PollThreadsResult> {
  const accessToken = opts.accessToken?.trim() || (await readLocalThreadsToken());
  if (!accessToken) {
    return { ok: false, posts: [], error: "THREADS_NOT_CONFIGURED" };
  }

  const apiBase = normalizeHttpUrl((opts.apiBaseUrl || DEFAULT_THREADS_API_BASE).replace(/\/+$/, ""));
  if (!apiBase) {
    return { ok: false, posts: [], error: "INVALID_THREADS_API_BASE" };
  }

  const limit = Math.min(Math.max(1, opts.limit ?? 25), 100);
  const url = `${apiBase}/v1.0/me/threads?fields=id,text,media_type,media_url,permalink,timestamp&limit=${limit}`;

  let res: Response;
  try {
    res = await fetchWithSafeRedirects(
      url,
      {
        method: "GET",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${accessToken}`,
        },
      },
      opts.fetchFn,
    );
  } catch (err) {
    const code = err instanceof Error && SAFE_REDIRECT_ERROR_CODES.has(err.message) ? err.message : undefined;
    return { ok: false, posts: [], error: code ?? "THREADS_FETCH_FAILED" };
  }

  if (!res.ok) {
    return { ok: false, posts: [], error: `THREADS_HTTP_${res.status}` };
  }

  const data = (await res.json().catch(() => ({}))) as { data?: ThreadsPostItem[] };
  const capturedAt = new Date().toISOString();
  const posts: CanonicalInboundPost[] = [];

  for (const item of data.data ?? []) {
    const id = String(item.id ?? "").trim();
    if (!id) continue;
    const text = item.text?.trim() || "";
    const sourceUrl = normalizeHttpUrl(item.permalink);
    const mediaUrl = normalizeHttpUrl(item.media_url);
    const media: CanonicalMediaItem[] = [];
    if (mediaUrl) {
      const isVideo = (item.media_type || "").toUpperCase() === "VIDEO";
      media.push({ kind: isVideo ? "video" : "image", url: mediaUrl });
    }

    posts.push({
      originPlatform: "DYNAMIC_THREADS",
      sourceKind: "threads_api",
      originNativeId: id,
      ...(item.username ? { authorName: item.username } : {}),
      content: text,
      links: dedupeStrings([sourceUrl, ...extractInlineUrls(text)]),
      media: dedupeMedia(media),
      visibility: "public",
      createdAt: toIsoTimestamp(item.timestamp, capturedAt),
      capturedAt,
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(item.media_type ? { metadata: { mediaType: item.media_type } } : {}),
    });
  }

  const { filtered, nextCursor } = filterByCursor(posts, opts.cursor);
  return {
    ok: true,
    posts: filtered,
    ...(nextCursor ? { nextCursor } : {}),
  };
}

// ---------------------------------------------------------------------------
// 5. Local Markdown / Obsidian Folder Scanner
// ---------------------------------------------------------------------------

export interface ScanLocalMarkdownOptions {
  folderPath: string;
  cursor?: string;
  triggerTags?: string[];
  maxFiles?: number;
}

export interface ScanLocalMarkdownResult {
  ok: boolean;
  posts: CanonicalInboundPost[];
  nextCursor?: string;
  scannedCount: number;
  skippedCount: number;
  error?: string;
}

interface ParsedFrontmatter {
  title?: string;
  tags: string[];
  sync?: boolean;
  publish?: boolean;
  visibility?: InboundVisibility;
  verbatim?: boolean;
  cover?: string;
  created?: string;
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseYamlBool(raw: string): boolean | undefined {
  const lower = unquoteYamlScalar(raw).toLowerCase();
  if (lower === "true" || lower === "yes") return true;
  if (lower === "false" || lower === "no") return false;
  return undefined;
}

function parseFrontmatter(raw: string): { frontmatter: ParsedFrontmatter; body: string } {
  const empty: ParsedFrontmatter = { tags: [] };
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match?.[1]) {
    return { frontmatter: empty, body: raw };
  }

  const fmBlock = match[1];
  const body = raw.slice(match[0].length);
  const fm: ParsedFrontmatter = { tags: [] };
  const lines = fmBlock.split(/\r?\n/);

  let inTagsList = false;
  for (const line of lines) {
    if (inTagsList) {
      const listMatch = line.match(/^\s*-\s+(.+)$/);
      if (listMatch?.[1]) {
        const tag = unquoteYamlScalar(listMatch[1]).replace(/^#/, "").trim();
        if (tag) fm.tags.push(tag);
        continue;
      }
      if (line.trim() === "") continue;
      inTagsList = false;
    }

    const kv = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv?.[1]) continue;
    const key = kv[1].toLowerCase();
    const val = (kv[2] ?? "").trim();

    if (key === "title") {
      const title = unquoteYamlScalar(val);
      if (title) fm.title = title;
    } else if (key === "tags") {
      if (!val) {
        inTagsList = true;
      } else if (val.startsWith("[") && val.endsWith("]")) {
        const inner = val.slice(1, -1);
        for (const part of inner.split(",")) {
          const tag = unquoteYamlScalar(part).replace(/^#/, "").trim();
          if (tag) fm.tags.push(tag);
        }
      } else {
        for (const part of val.split(",")) {
          const tag = unquoteYamlScalar(part).replace(/^#/, "").trim();
          if (tag) fm.tags.push(tag);
        }
      }
    } else if (key === "sync") {
      fm.sync = parseYamlBool(val);
    } else if (key === "publish") {
      fm.publish = parseYamlBool(val);
    } else if (key === "verbatim") {
      fm.verbatim = parseYamlBool(val);
    } else if (key === "visibility") {
      const vis = unquoteYamlScalar(val).toLowerCase() as InboundVisibility;
      fm.visibility = VALID_VISIBILITIES.has(vis) ? vis : "unknown";
    } else if (key === "cover") {
      const cover = unquoteYamlScalar(val);
      if (cover) fm.cover = cover;
    } else if (key === "created" || key === "date" || key === "createdat") {
      const created = unquoteYamlScalar(val);
      if (created && !fm.created) fm.created = created;
    }
  }

  fm.tags = dedupeStrings(fm.tags);
  return { frontmatter: fm, body };
}

function extractMarkdownBodyTags(body: string): string[] {
  const withoutCode = body.replace(/```[\s\S]*?```/g, "").replace(/`[^`]*`/g, "");
  const tags: string[] = [];
  for (const m of withoutCode.matchAll(/(?:^|[\s(])#([a-zA-Z0-9_\u4e00-\u9fff/-]{1,48})/g)) {
    if (m[1]) tags.push(m[1]);
  }
  return dedupeStrings(tags);
}

function extractMarkdownImageRefs(body: string, cover?: string): string[] {
  const refs: string[] = [];
  if (cover?.trim()) refs.push(cover.trim());

  // Standard Markdown image: ![alt](target "optional title")
  for (const m of body.matchAll(/!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^)\s]+))(?:\s+["'][^"']*["'])?\s*\)/g)) {
    const target = (m[1] ?? m[2] ?? "").trim();
    if (target) refs.push(target);
  }

  // Obsidian wikilink image embed: ![[path/to/image.png|alt]]
  for (const m of body.matchAll(/!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)) {
    const target = (m[1] ?? "").trim();
    if (target) refs.push(target);
  }

  return dedupeStrings(refs);
}

async function resolveSafeLocalMediaRef(
  ref: string,
  markdownFileDir: string,
  rootReal: string,
): Promise<CanonicalMediaItem | null> {
  const trimmed = ref.trim();
  if (!trimmed) return null;

  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    const safeUrl = normalizeHttpUrl(trimmed);
    return safeUrl ? { kind: "image", url: safeUrl } : null;
  }

  if (isAbsolute(trimmed) || hasPathTraversalSegment(trimmed)) {
    return null;
  }

  const candidates = [resolve(markdownFileDir, trimmed), resolve(rootReal, trimmed)];
  for (const candidate of candidates) {
    try {
      const candidateReal = await realpath(candidate);
      if (!isContainedInRoot(candidateReal, rootReal)) {
        continue;
      }
      const info = await stat(candidateReal);
      if (!info.isFile() || info.size > MAX_MEDIA_BYTES) continue;
      const buf = await readFile(candidateReal);
      const md5 = createHash("md5").update(buf).digest("hex");
      return {
        kind: "image",
        localPath: candidateReal,
        md5,
        mimeType: mimeForExt(candidateReal),
      };
    } catch {
      // Try next candidate
    }
  }
  return null;
}

async function collectMarkdownFiles(
  currentDir: string,
  rootReal: string,
  visitedDirs: Set<string>,
  collected: string[],
  maxFiles: number,
): Promise<void> {
  if (collected.length >= maxFiles) return;
  const entries = await readdir(currentDir, { withFileTypes: true }).catch(() => []);

  for (const entry of entries) {
    if (collected.length >= maxFiles) break;
    const name = entry.name;
    if (!name || name.startsWith(".") || name === "node_modules") continue;

    const fullPath = join(currentDir, name);
    let entryReal: string;
    try {
      entryReal = await realpath(fullPath);
    } catch {
      continue;
    }

    if (!isContainedInRoot(entryReal, rootReal)) {
      continue;
    }

    const info = await stat(entryReal).catch(() => null);
    if (!info) continue;

    if (info.isDirectory()) {
      if (!visitedDirs.has(entryReal)) {
        visitedDirs.add(entryReal);
        await collectMarkdownFiles(entryReal, rootReal, visitedDirs, collected, maxFiles);
      }
    } else if (info.isFile()) {
      const ext = extname(name).toLowerCase();
      if (ext === ".md" || ext === ".markdown") {
        collected.push(entryReal);
      }
    }
  }
}

export async function scanLocalMarkdownFolder(opts: ScanLocalMarkdownOptions): Promise<ScanLocalMarkdownResult> {
  const folderPath = opts.folderPath?.trim();
  if (!folderPath) {
    return { ok: false, posts: [], scannedCount: 0, skippedCount: 0, error: "FOLDER_PATH_REQUIRED" };
  }

  let rootReal: string;
  try {
    const rootInfo = await stat(folderPath);
    if (!rootInfo.isDirectory()) {
      return { ok: false, posts: [], scannedCount: 0, skippedCount: 0, error: "FOLDER_NOT_DIRECTORY" };
    }
    rootReal = await realpath(folderPath);
  } catch {
    return { ok: false, posts: [], scannedCount: 0, skippedCount: 0, error: "FOLDER_NOT_FOUND" };
  }

  const maxFiles = Math.max(1, opts.maxFiles ?? 200);
  const visitedDirs = new Set<string>([rootReal]);
  const files: string[] = [];
  await collectMarkdownFiles(rootReal, rootReal, visitedDirs, files, maxFiles);

  const normalizedTriggerTags = new Set(
    (opts.triggerTags ?? []).map((t) => t.replace(/^#/, "").trim().toLowerCase()).filter(Boolean),
  );
  const trimmedCursor = opts.cursor?.trim();
  const cursorIsIso = Boolean(trimmedCursor && isIsoCursor(trimmedCursor));
  const cursorMs = cursorIsIso && trimmedCursor ? Date.parse(trimmedCursor) : undefined;
  const cursorHash = trimmedCursor && !cursorIsIso ? trimmedCursor.toLowerCase() : undefined;

  const capturedAt = new Date().toISOString();
  const candidates: Array<{ post: CanonicalInboundPost; mtimeMs: number; mtimeIso: string }> = [];
  let skippedCount = 0;

  for (const fileReal of files) {
    let fileStat;
    let rawContent: string;
    try {
      fileStat = await stat(fileReal);
      rawContent = await readFile(fileReal, "utf8");
    } catch {
      skippedCount += 1;
      continue;
    }

    const sha256 = createHash("sha256").update(rawContent, "utf8").digest("hex");
    const mtimeMs = fileStat.mtimeMs;
    const mtimeIso = fileStat.mtime.toISOString();

    if (cursorMs !== undefined && mtimeMs <= cursorMs) {
      skippedCount += 1;
      continue;
    }
    if (cursorHash && (sha256.toLowerCase() === cursorHash || cursorHash.endsWith(`:${sha256.slice(0, 16)}`))) {
      skippedCount += 1;
      continue;
    }

    const { frontmatter, body } = parseFrontmatter(rawContent);
    const trimmedBody = body.trim();
    const bodyTags = extractMarkdownBodyTags(trimmedBody);
    const allTags = dedupeStrings([...frontmatter.tags, ...bodyTags]);

    const triggerMatched =
      normalizedTriggerTags.size > 0 &&
      allTags.some((tag) => normalizedTriggerTags.has(tag.replace(/^#/, "").toLowerCase()));

    const optedInPublic = frontmatter.sync === true || frontmatter.publish === true || triggerMatched;
    const visibility: InboundVisibility = frontmatter.visibility ?? (optedInPublic ? "public" : "private");

    const headingMatch = trimmedBody.match(/^#\s+(.+)$/m);
    const title = frontmatter.title || headingMatch?.[1]?.trim() || basename(fileReal, extname(fileReal));

    const imageRefs = extractMarkdownImageRefs(trimmedBody, frontmatter.cover);
    const mediaItems: CanonicalMediaItem[] = [];
    const fileDir = dirname(fileReal);
    for (const ref of imageRefs) {
      const resolved = await resolveSafeLocalMediaRef(ref, fileDir, rootReal);
      if (resolved) mediaItems.push(resolved);
    }

    const relPath = relative(rootReal, fileReal).split(sep).join("/");
    const createdAt = toIsoTimestamp(frontmatter.created, mtimeIso);

    const post: CanonicalInboundPost = {
      originPlatform: "LOCAL_MARKDOWN",
      sourceKind: "local_folder",
      originNativeId: `${relPath}:${sha256.slice(0, 16)}`,
      title,
      content: trimmedBody,
      links: extractInlineUrls(trimmedBody),
      media: dedupeMedia(mediaItems),
      visibility,
      createdAt,
      capturedAt,
      ...(allTags.length > 0 ? { rawTags: allTags } : {}),
      metadata: {
        relativePath: relPath,
        sha256,
        mtime: mtimeIso,
        ...(typeof frontmatter.verbatim === "boolean" ? { verbatim: frontmatter.verbatim } : {}),
        ...(typeof frontmatter.sync === "boolean" ? { sync: frontmatter.sync } : {}),
        ...(typeof frontmatter.publish === "boolean" ? { publish: frontmatter.publish } : {}),
      },
    };

    candidates.push({ post, mtimeMs, mtimeIso });
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const nextCursor = candidates[0]?.mtimeIso ?? trimmedCursor;

  return {
    ok: true,
    posts: candidates.map((c) => c.post),
    ...(nextCursor ? { nextCursor } : {}),
    scannedCount: files.length,
    skippedCount,
  };
}

// ---------------------------------------------------------------------------
// 6. Universal Push Webhook Normalizer
// ---------------------------------------------------------------------------

export interface NormalizeWebhookOptions {
  postPilotHome?: string;
  checkLocalPaths?: boolean;
  allowLocalFilePaths?: boolean;
  allowedMediaRoot?: string;
  capturedAt?: string;
}

export interface NormalizedWebhookResult {
  post: CanonicalInboundPost;
  overrideTargets?: string[];
  overrideDeliveryMode?: InboundDeliveryMode;
  overrideVerbatim?: boolean;
}

function decodeBase64Image(entry: { name?: string; mimeType?: string; data: string }): {
  bytes: Buffer;
  mimeType: string;
  ext: string;
} {
  const raw = (entry.data || "").trim();
  if (!raw) {
    throw new Error("WEBHOOK_EMPTY_BASE64_IMAGE");
  }

  let mimeType = entry.mimeType?.trim().toLowerCase() || "";
  let base64Body = raw;
  const dataUrlMatch = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/i);
  if (dataUrlMatch?.[1] && dataUrlMatch[2]) {
    mimeType = dataUrlMatch[1].toLowerCase();
    base64Body = dataUrlMatch[2];
  }

  const cleaned = base64Body.replace(/\s+/g, "");
  const bytes = Buffer.from(cleaned, "base64");
  if (bytes.byteLength === 0) {
    throw new Error("WEBHOOK_INVALID_BASE64_IMAGE");
  }
  if (bytes.byteLength > MAX_WEBHOOK_IMAGE_BYTES) {
    throw new Error("WEBHOOK_IMAGE_TOO_LARGE");
  }

  const ext = extForMime(mimeType, entry.name);
  const finalMime = mimeType || mimeForExt(`image${ext}`);
  return { bytes, mimeType: finalMime, ext };
}

export async function normalizeWebhookCapturePayload(
  raw: InboundCaptureWebhookPayload,
  opts?: NormalizeWebhookOptions,
): Promise<NormalizedWebhookResult> {
  if (!raw || typeof raw !== "object") {
    throw new Error("WEBHOOK_INVALID_PAYLOAD");
  }

  const rawContent = typeof raw.content === "string" ? raw.content.trim() : "";
  const allowLocalFilePaths = opts?.allowLocalFilePaths === true;
  const hasMediaInput = Boolean(
    raw.imageUrls?.length ||
      raw.imagesBase64?.length ||
      (allowLocalFilePaths && (raw.imagePaths?.length || raw.videoPath?.trim())),
  );

  if (!rawContent && !hasMediaInput) {
    throw new Error("WEBHOOK_EMPTY_PAYLOAD");
  }

  const content = rawContent.slice(0, MAX_WEBHOOK_CONTENT_CHARS);
  const checkLocalPaths = opts?.checkLocalPaths !== false;
  const media: CanonicalMediaItem[] = [];

  for (const imgUrl of raw.imageUrls ?? []) {
    const safeUrl = normalizeHttpUrl(imgUrl);
    if (!safeUrl) {
      throw new Error("WEBHOOK_INVALID_IMAGE_URL");
    }
    media.push({ kind: "image", url: safeUrl });
  }

  // Strictly ignore/drop imagePaths and videoPath unless opts.allowLocalFilePaths === true
  if (allowLocalFilePaths) {
    let allowedRootReal: string | undefined;
    if (opts?.allowedMediaRoot?.trim()) {
      const rootCandidate = opts.allowedMediaRoot.trim();
      if (checkLocalPaths) {
        const rootInfo = await stat(rootCandidate).catch(() => null);
        if (!rootInfo?.isDirectory()) {
          throw new Error("WEBHOOK_INVALID_MEDIA_ROOT");
        }
        allowedRootReal = await realpath(rootCandidate);
      } else {
        allowedRootReal = resolve(rootCandidate);
      }
    }

    for (const imgPath of raw.imagePaths ?? []) {
      const trimmed = imgPath?.trim() || "";
      if (!trimmed || !isAbsolute(trimmed) || hasPathTraversalSegment(trimmed)) {
        throw new Error("WEBHOOK_INVALID_IMAGE_PATH");
      }
      let finalPath = trimmed;
      let md5: string | undefined;
      if (checkLocalPaths) {
        const resolvedPath = await realpath(trimmed).catch(() => null);
        if (!resolvedPath) {
          throw new Error("WEBHOOK_IMAGE_PATH_NOT_FOUND");
        }
        if (allowedRootReal && !isContainedInRoot(resolvedPath, allowedRootReal)) {
          throw new Error("WEBHOOK_IMAGE_PATH_OUTSIDE_ROOT");
        }
        const resolvedExt = extname(resolvedPath).toLowerCase();
        if (!ALLOWED_LOCAL_IMAGE_EXTS.has(resolvedExt)) {
          throw new Error("WEBHOOK_UNSUPPORTED_MEDIA_EXT");
        }
        const info = await stat(resolvedPath).catch(() => null);
        if (!info?.isFile()) {
          throw new Error("WEBHOOK_IMAGE_PATH_NOT_FOUND");
        }
        if (info.size > MAX_MEDIA_BYTES) {
          throw new Error("WEBHOOK_IMAGE_TOO_LARGE");
        }
        const buf = await readFile(resolvedPath);
        md5 = createHash("md5").update(buf).digest("hex");
        finalPath = resolvedPath;
      } else {
        const rawExt = extname(trimmed).toLowerCase();
        if (!ALLOWED_LOCAL_IMAGE_EXTS.has(rawExt)) {
          throw new Error("WEBHOOK_UNSUPPORTED_MEDIA_EXT");
        }
        if (allowedRootReal && !isContainedInRoot(resolve(trimmed), allowedRootReal)) {
          throw new Error("WEBHOOK_IMAGE_PATH_OUTSIDE_ROOT");
        }
      }
      media.push({
        kind: "image",
        localPath: finalPath,
        mimeType: mimeForExt(finalPath),
        ...(md5 ? { md5 } : {}),
      });
    }

    if (raw.videoPath?.trim()) {
      const vPath = raw.videoPath.trim();
      if (!isAbsolute(vPath) || hasPathTraversalSegment(vPath)) {
        throw new Error("WEBHOOK_INVALID_VIDEO_PATH");
      }
      let finalVideoPath = vPath;
      if (checkLocalPaths) {
        const resolvedPath = await realpath(vPath).catch(() => null);
        if (!resolvedPath) {
          throw new Error("WEBHOOK_VIDEO_PATH_NOT_FOUND");
        }
        if (allowedRootReal && !isContainedInRoot(resolvedPath, allowedRootReal)) {
          throw new Error("WEBHOOK_VIDEO_PATH_OUTSIDE_ROOT");
        }
        const resolvedExt = extname(resolvedPath).toLowerCase();
        if (!ALLOWED_LOCAL_VIDEO_EXTS.has(resolvedExt)) {
          throw new Error("WEBHOOK_UNSUPPORTED_MEDIA_EXT");
        }
        const info = await stat(resolvedPath).catch(() => null);
        if (!info?.isFile()) {
          throw new Error("WEBHOOK_VIDEO_PATH_NOT_FOUND");
        }
        if (info.size > MAX_VIDEO_MEDIA_BYTES) {
          throw new Error("WEBHOOK_VIDEO_TOO_LARGE");
        }
        finalVideoPath = resolvedPath;
      } else {
        const rawExt = extname(vPath).toLowerCase();
        if (!ALLOWED_LOCAL_VIDEO_EXTS.has(rawExt)) {
          throw new Error("WEBHOOK_UNSUPPORTED_MEDIA_EXT");
        }
        if (allowedRootReal && !isContainedInRoot(resolve(vPath), allowedRootReal)) {
          throw new Error("WEBHOOK_VIDEO_PATH_OUTSIDE_ROOT");
        }
      }
      media.push({
        kind: "video",
        localPath: finalVideoPath,
        mimeType: mimeForExt(finalVideoPath),
      });
    }
  }

  if (raw.imagesBase64 && raw.imagesBase64.length > 0) {
    if (raw.imagesBase64.length > MAX_WEBHOOK_BASE64_IMAGES) {
      throw new Error("WEBHOOK_TOO_MANY_IMAGES");
    }
    const homeDir = opts?.postPilotHome?.trim() || resolvePostPilotHome();
    const mediaDir = join(homeDir, "inbound-media");
    await mkdir(mediaDir, { recursive: true, mode: 0o700 });

    for (const imgEntry of raw.imagesBase64) {
      const decoded = decodeBase64Image(imgEntry);
      const md5 = createHash("md5").update(decoded.bytes).digest("hex");
      const targetPath = join(mediaDir, `webhook-${md5}${decoded.ext}`);
      await writeFile(targetPath, decoded.bytes, { mode: 0o600 });
      await chmod(targetPath, 0o600);
      media.push({
        kind: "image",
        localPath: targetPath,
        md5,
        mimeType: decoded.mimeType,
      });
    }
  }

  const sourceKind: InboundSourceKind = raw.sourceKind ?? "webhook_push";
  const rawVisibility = typeof raw.visibility === "string" ? raw.visibility.trim().toLowerCase() : "";
  const visibility: InboundVisibility =
    rawVisibility === "public"
      ? "public"
      : rawVisibility === "private"
        ? "private"
        : rawVisibility === "group_restricted"
          ? "group_restricted"
          : "unknown";

  const capturedAt = opts?.capturedAt ?? new Date().toISOString();
  const createdAt = toIsoTimestamp(raw.createdAt, capturedAt);
  const sourceUrl = normalizeHttpUrl(raw.sourceUrl);
  const safeLinks = (raw.links ?? []).map((l) => normalizeHttpUrl(l)).filter((l): l is string => Boolean(l));
  const links = dedupeStrings([sourceUrl, ...safeLinks, ...extractInlineUrls(content)]);
  const rawTags = dedupeStrings((raw.tags ?? []).map((t) => t.replace(/^#/, "").trim()));
  const title = raw.title?.trim() || undefined;
  const originPlatform = raw.originPlatform?.trim() || "WEBHOOK_PUSH";
  const originNativeId =
    raw.originNativeId?.trim() ||
    `webhook:${createHash("sha256")
      .update(`${originPlatform}|${title ?? ""}|${content.slice(0, 500)}|${createdAt}`, "utf8")
      .digest("hex")
      .slice(0, 24)}`;

  const post: CanonicalInboundPost = {
    originPlatform,
    sourceKind,
    originNativeId,
    ...(title ? { title } : {}),
    content,
    links,
    media: dedupeMedia(media),
    visibility,
    createdAt,
    capturedAt,
    ...(sourceUrl ? { sourceUrl } : {}),
    ...(rawTags.length > 0 ? { rawTags } : {}),
  };

  const overrideTargets = raw.targetPlatforms ? dedupeStrings(raw.targetPlatforms) : undefined;

  return {
    post,
    ...(overrideTargets && overrideTargets.length > 0 ? { overrideTargets } : {}),
    ...(raw.deliveryMode ? { overrideDeliveryMode: raw.deliveryMode } : {}),
    ...(typeof raw.verbatim === "boolean" ? { overrideVerbatim: raw.verbatim } : {}),
  };
}
