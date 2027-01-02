// Global Official API Hybrid Engine for PostPilot (8 Global Official APIs:
// YouTube Data API v3, LinkedIn UGC/Posts API v2, X API v2, TikTok Content Posting API v2,
// Instagram Graph API, Threads Official API, Pinterest API v5, Facebook Pages Graph API).
// Persists user OAuth credentials locally in ${POSTPILOT_HOME}/official-apis.json (0600, never echoed),
// executes official API publishing, metadata updates, metrics & first-comment CTAs when configured,
// performs proactive token health checks + single-retry 401 refresh, and signals `fallbackToBrowser: true`
// whenever quotas, permissions, or media tiers block API delivery so the scheduler seamlessly falls back to local Chrome.
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, extname, isAbsolute, join } from "node:path";
import { detectExternalUrls, shouldFallbackToBrowserForProvider } from "./hybrid-router.js";
import { resolvePostPilotHome } from "./wechat-mp.js";

export type OfficialApiProvider =
  | "youtube"
  | "linkedin"
  | "x"
  | "tiktok"
  | "instagram"
  | "threads"
  | "pinterest"
  | "facebook"
  | "reddit";

export const PLATFORM_TO_OFFICIAL_PROVIDER: Record<string, OfficialApiProvider> = {
  VIDEO_YOUTUBE: "youtube",
  DYNAMIC_LINKEDIN: "linkedin",
  DYNAMIC_X: "x",
  VIDEO_TIKTOK: "tiktok",
  DYNAMIC_TIKTOK: "tiktok",
  DYNAMIC_INSTAGRAM: "instagram",
  VIDEO_INSTAGRAM: "instagram",
  DYNAMIC_THREADS: "threads",
  DYNAMIC_PINTEREST: "pinterest",
  DYNAMIC_FACEBOOK: "facebook",
  DYNAMIC_REDDIT: "reddit",
  ARTICLE_REDDIT: "reddit",
};

const DEFAULT_API_BASES: Record<OfficialApiProvider, string> = {
  youtube: "https://www.googleapis.com",
  linkedin: "https://api.linkedin.com",
  x: "https://api.x.com",
  tiktok: "https://open.tiktokapis.com",
  instagram: "https://graph.facebook.com",
  threads: "https://graph.threads.net",
  pinterest: "https://api.pinterest.com",
  facebook: "https://graph.facebook.com",
  reddit: "https://oauth.reddit.com",
};

const DEFAULT_TOKEN_URLS: Record<OfficialApiProvider, string> = {
  youtube: "https://oauth2.googleapis.com/token",
  linkedin: "https://www.linkedin.com/oauth/v2/accessToken",
  x: "https://api.x.com/2/oauth2/token",
  tiktok: "https://open.tiktokapis.com/v2/oauth/token/",
  instagram: "https://graph.facebook.com/v21.0/oauth/access_token",
  threads: "https://graph.threads.net/refresh_access_token",
  pinterest: "https://api.pinterest.com/v5/oauth/token",
  facebook: "https://graph.facebook.com/v21.0/oauth/access_token",
  reddit: "https://www.reddit.com/api/v1/access_token",
};

const REQUEST_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 180_000;
export const TOKEN_PRE_EXPIRY_WINDOW_MS = 10 * 60_000;
const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const TIKTOK_MIN_CHUNK_BYTES = 5 * 1024 * 1024;
const TIKTOK_DEFAULT_CHUNK_BYTES = 10 * 1024 * 1024;
const TIKTOK_SINGLE_UPLOAD_MAX_BYTES = 64 * 1024 * 1024;
const DEFAULT_POLL_INTERVAL_MS = 1500;
const DEFAULT_MAX_POLL_ATTEMPTS = 20;

export type PlatformErrorCategory =
  | "auth"
  | "quota"
  | "validation"
  | "rate_limit"
  | "transient"
  | "platform_policy"
  | "unknown";

export interface ClassifiedPlatformError {
  category: PlatformErrorCategory;
  retryable: boolean;
  needsReauth: boolean;
  fallbackToBrowser: boolean;
  status?: number;
  subcode?: number | string;
  code?: string;
  message: string;
  hintZh: string;
  hintEn: string;
}

export interface OfficialApiConnectorConfig {
  id: string;
  provider: OfficialApiProvider;
  label: string;
  enabled: boolean;
  fallbackToBrowser: boolean;
  clientId?: string;
  clientSecret?: string;
  accessToken?: string;
  refreshToken?: string;
  tokenExpiresAtMs?: number;
  authorUrn?: string;
  channelTitle?: string;
  username?: string;
  openId?: string;
  igUserId?: string;
  threadsUserId?: string;
  pageId?: string;
  pageName?: string;
  defaultBoardId?: string;
  defaultSubreddit?: string;
  userAgent?: string;
  privacyStatus?: "public" | "unlisted" | "private";
  apiBaseUrl?: string;
  uploadBaseUrl?: string;
  tokenUrl?: string;
  verifiedAt?: string | null;
  lastError?: string | null;
  updatedAt: string;
}

export interface OfficialApiConnectorSummary {
  id: string;
  provider: OfficialApiProvider;
  label: string;
  enabled: boolean;
  fallbackToBrowser: boolean;
  configured: boolean;
  tokenMasked?: string;
  clientIdMasked?: string;
  hasRefreshToken: boolean;
  tokenExpiresAt?: string | null;
  authorUrn?: string;
  channelTitle?: string;
  username?: string;
  openId?: string;
  igUserId?: string;
  threadsUserId?: string;
  pageId?: string;
  pageName?: string;
  defaultBoardId?: string;
  defaultSubreddit?: string;
  userAgent?: string;
  privacyStatus?: "public" | "unlisted" | "private";
  verifiedAt: string | null;
  lastError: string | null;
  updatedAt: string;
}

export interface OfficialApiConfigSummary {
  configured: boolean;
  connectors: OfficialApiConnectorSummary[];
  byProvider: Partial<Record<OfficialApiProvider, OfficialApiConnectorSummary>>;
}

export interface OfficialApiPublishParams {
  platform: string;
  accountId?: string;
  title?: string;
  content?: string;
  description?: string;
  tags?: string[];
  videoPath?: string;
  coverPath?: string;
  horizontalCoverPath?: string;
  imagePaths?: string[];
  mediaUrls?: string[];
  scheduledAtMs?: number;
  firstComment?: string;
  privacyStatus?: "public" | "unlisted" | "private";
  settings?: Record<string, unknown>;
  // YouTube extras
  categoryId?: string;
  containsSyntheticMedia?: boolean;
  embeddable?: boolean;
  notifySubscribers?: boolean;
  selfDeclaredMadeForKids?: boolean;
  // X extras
  poll?: { options: string[]; durationMinutes: number };
  replySettings?: "everyone" | "following" | "mentionedUsers" | "subscribers" | "verified";
  quoteTweetId?: string;
  madeWithAi?: boolean;
  // TikTok extras
  mediaMode?: "video" | "photo";
  privacyLevel?: string;
  isAigc?: boolean;
  autoAddMusic?: boolean;
  photoCoverIndex?: number;
  disableComment?: boolean;
  disableDuet?: boolean;
  disableStitch?: boolean;
  brandContentToggle?: boolean;
  brandOrganicToggle?: boolean;
  videoDurationSec?: number;
  // Instagram / Threads extras
  igMediaType?: "IMAGE" | "CAROUSEL" | "REELS" | "STORIES";
  collaborators?: string[];
  altText?: string;
  locationId?: string;
  replyControl?: "everyone" | "accounts_you_follow" | "mentioned_only" | "parent_post_author_only" | "followers_only";
  linkAttachment?: string;
  replyToId?: string;
  quotePostId?: string;
  // Pinterest / Facebook / Reddit extras
  boardId?: string;
  link?: string;
  pageId?: string;
  subreddit?: string;
  flairId?: string;
  flairText?: string;
  postKind?: "self" | "link";
  // Transport & polling overrides
  apiBaseUrl?: string;
  uploadBaseUrl?: string;
  tokenUrl?: string;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
  fetchFn?: typeof fetch;
}

export type OfficialApiPublishReceipt =
  | {
      ok: true;
      provider: OfficialApiProvider;
      remoteId: string;
      url: string;
      scheduled: boolean;
      firstCommentId?: string;
      firstCommentError?: string;
      warnings?: string[];
      metadata?: Record<string, unknown>;
    }
  | {
      ok: false;
      provider: OfficialApiProvider;
      code: string;
      status?: number;
      errmsg: string;
      fallbackToBrowser: boolean;
      errorCategory?: PlatformErrorCategory;
      needsReauth?: boolean;
      emptyAccountHint?: string;
    };

export interface OfficialApiCommentParams {
  provider: OfficialApiProvider;
  targetIdOrUrl: string;
  comment: string;
  accountId?: string;
  apiBaseUrl?: string;
  tokenUrl?: string;
  fetchFn?: typeof fetch;
}

export type OfficialApiCommentReceipt =
  | { ok: true; provider: OfficialApiProvider; commentId: string }
  | { ok: false; provider: OfficialApiProvider; code: string; errmsg: string; fallbackToBrowser: boolean };

export interface OfficialApiHealthItem {
  id: string;
  provider: OfficialApiProvider;
  label: string;
  enabled: boolean;
  status: "healthy" | "refreshed" | "expiring_soon" | "needs_reauth" | "disabled" | "error";
  expiresAt: string | null;
  expiresInMs: number | null;
  hasRefreshToken: boolean;
  refreshed: boolean;
  needsReauth: boolean;
  hintZh?: string;
  hintEn?: string;
  error?: string;
}

export interface OfficialApiHealthReport {
  ok: boolean;
  checkedAt: string;
  items: OfficialApiHealthItem[];
  needsReauthCount: number;
  refreshedCount: number;
}

export interface OfficialAccountMetrics {
  ok: boolean;
  provider: OfficialApiProvider;
  accountId?: string;
  username?: string;
  displayName?: string;
  followers?: number;
  following?: number;
  postsCount?: number;
  viewsTotal?: number;
  likesTotal?: number;
  fetchedAt: string;
  raw?: Record<string, unknown>;
  error?: ClassifiedPlatformError;
}

export interface OfficialWorkMetrics {
  ok: boolean;
  provider: OfficialApiProvider;
  workId: string;
  url?: string;
  views?: number;
  impressions?: number;
  reach?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
  clicks?: number;
  fetchedAt: string;
  raw?: Record<string, unknown>;
  error?: ClassifiedPlatformError;
}

export interface OfficialMetricsResult {
  ok: boolean;
  provider: OfficialApiProvider | null;
  kind: "account" | "work";
  account?: OfficialAccountMetrics;
  work?: OfficialWorkMetrics;
  error?: ClassifiedPlatformError;
}

export interface TikTokCreatorInfo {
  ok: boolean;
  creatorUsername?: string;
  creatorNickname?: string;
  privacyLevelOptions: string[];
  maxVideoPostDurationSec: number;
  commentDisabled: boolean;
  duetDisabled: boolean;
  stitchDisabled: boolean;
  code?: string;
  errmsg?: string;
  error?: ClassifiedPlatformError;
}

export interface PinterestBoard {
  id: string;
  name: string;
  privacy: "PUBLIC" | "PROTECTED" | "SECRET";
  description?: string;
  pinCount?: number;
}

export interface ThreadsLocationResult {
  id: string;
  name: string;
  address?: string;
  city?: string;
  country?: string;
}

interface TokenCacheEntry {
  token: string;
  expiresAtMs: number;
}

interface ApiCallOptions {
  accountId?: string;
  apiBaseUrl?: string;
  tokenUrl?: string;
  fetchFn?: typeof fetch;
}

const tokenCache = new Map<string, TokenCacheEntry>();

const CURATED_YOUTUBE_CATEGORIES: Array<{ id: string; title: string; assignable: boolean }> = [
  { id: "1", title: "Film & Animation", assignable: true },
  { id: "2", title: "Autos & Vehicles", assignable: true },
  { id: "10", title: "Music", assignable: true },
  { id: "15", title: "Pets & Animals", assignable: true },
  { id: "17", title: "Sports", assignable: true },
  { id: "19", title: "Travel & Events", assignable: true },
  { id: "20", title: "Gaming", assignable: true },
  { id: "22", title: "People & Blogs", assignable: true },
  { id: "23", title: "Comedy", assignable: true },
  { id: "24", title: "Entertainment", assignable: true },
  { id: "25", title: "News & Politics", assignable: true },
  { id: "26", title: "Howto & Style", assignable: true },
  { id: "27", title: "Education", assignable: true },
  { id: "28", title: "Science & Technology", assignable: true },
  { id: "29", title: "Nonprofits & Activism", assignable: true },
];

export function clearLocalOfficialApiTokenCache(): void {
  tokenCache.clear();
}

export function resolveOfficialProviderForPlatform(platform: string): OfficialApiProvider | null {
  const key = String(platform || "").trim();
  if (PLATFORM_TO_OFFICIAL_PROVIDER[key]) return PLATFORM_TO_OFFICIAL_PROVIDER[key];
  const upper = key.toUpperCase();
  return PLATFORM_TO_OFFICIAL_PROVIDER[upper] ?? null;
}

function configFilePath(): string {
  return join(resolvePostPilotHome(), "official-apis.json");
}

export function maskApiSecret(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}****`;
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
}

function normalizeProvider(raw: unknown): OfficialApiProvider | null {
  if (
    raw === "youtube" ||
    raw === "linkedin" ||
    raw === "x" ||
    raw === "tiktok" ||
    raw === "instagram" ||
    raw === "threads" ||
    raw === "pinterest" ||
    raw === "facebook" ||
    raw === "reddit"
  ) {
    return raw;
  }
  if (typeof raw === "string") {
    const key = raw.trim().toLowerCase();
    if (key === "video_youtube" || key === "yt") return "youtube";
    if (key === "dynamic_linkedin" || key === "li") return "linkedin";
    if (key === "dynamic_x" || key === "video_x" || key === "twitter") return "x";
    if (key === "video_tiktok" || key === "dynamic_tiktok" || key === "tt") return "tiktok";
    if (key === "dynamic_instagram" || key === "video_instagram" || key === "ig") return "instagram";
    if (key === "dynamic_threads") return "threads";
    if (key === "dynamic_pinterest" || key === "pin") return "pinterest";
    if (key === "dynamic_facebook" || key === "fb") return "facebook";
    if (key === "dynamic_reddit" || key === "article_reddit" || key === "rd") return "reddit";
  }
  return null;
}

function sanitizePrivacy(raw: unknown): "public" | "unlisted" | "private" {
  if (raw === "unlisted" || raw === "private") return raw;
  return "public";
}

function extractSubcodeAndCode(body: unknown): { code?: string; subcode?: number | string; message: string } {
  if (typeof body === "string") {
    return { message: body.trim() || "Unknown platform error" };
  }
  if (!body || typeof body !== "object") {
    return { message: "Unknown platform error" };
  }
  const obj = body as Record<string, unknown>;
  const errField = obj.error;
  let code: string | undefined;
  let subcode: number | string | undefined;
  let message = "";

  if (errField && typeof errField === "object" && !Array.isArray(errField)) {
    const e = errField as Record<string, unknown>;
    if (typeof e.code === "string" || typeof e.code === "number") code = String(e.code);
    if (typeof e.error_subcode === "number" || typeof e.error_subcode === "string") subcode = e.error_subcode;
    if (typeof e.message === "string" && e.message.trim()) message = e.message.trim();
    if (!message && typeof e.error_user_msg === "string" && e.error_user_msg.trim()) {
      message = e.error_user_msg.trim();
    }
    if (Array.isArray(e.errors) && e.errors.length > 0) {
      const firstErr = e.errors[0] as Record<string, unknown> | undefined;
      if (firstErr && typeof firstErr.reason === "string" && !code) code = firstErr.reason;
      if (firstErr && typeof firstErr.message === "string" && !message) message = firstErr.message;
    }
  } else if (typeof errField === "string" && errField.trim()) {
    code = errField.trim();
    message = errField.trim();
  }

  if (!code && (typeof obj.code === "string" || typeof obj.code === "number")) code = String(obj.code);
  if (subcode === undefined && (typeof obj.error_subcode === "number" || typeof obj.error_subcode === "string")) {
    subcode = obj.error_subcode;
  }
  if (!message && typeof obj.message === "string" && obj.message.trim()) message = obj.message.trim();
  if (!message && typeof obj.detail === "string" && obj.detail.trim()) message = obj.detail.trim();
  if (!message && typeof obj.error_description === "string" && obj.error_description.trim()) {
    message = obj.error_description.trim();
  }
  if (!message && typeof obj._raw === "string" && obj._raw.trim()) message = obj._raw.trim();

  return {
    ...(code ? { code } : {}),
    ...(subcode !== undefined ? { subcode } : {}),
    message: message || "Platform request failed",
  };
}

export function classifyPlatformError(status: number | undefined, bodyOrMessage: unknown): ClassifiedPlatformError {
  const { code, subcode, message } = extractSubcodeAndCode(bodyOrMessage);
  const haystack = `${code ?? ""} ${subcode ?? ""} ${message}`.toLowerCase();

  // Meta / Instagram Graph publishing limit subcode 2207069
  if (
    Number(subcode) === 2207069 ||
    /2207069|content_publishing_limit|quotaexceeded|dailylimitexceeded|uploadlimitexceeded|daily.?limit|quota.?exceeded|publishing.?limit/i.test(
      haystack,
    )
  ) {
    return {
      category: "quota",
      retryable: false,
      needsReauth: false,
      fallbackToBrowser: true,
      ...(status !== undefined ? { status } : {}),
      ...(subcode !== undefined ? { subcode } : {}),
      ...(code ? { code } : {}),
      message,
      hintZh: "官方接口今日发布配额已达上限，将自动切换到本地浏览器或等待次日配额恢复。",
      hintEn: "Official API publishing quota reached; falling back to local browser or wait for quota reset.",
    };
  }

  // Auth / expired / revoked tokens (HTTP 401, Meta OAuth code 190, TikTok access_token_invalid)
  if (
    status === 401 ||
    code === "190" ||
    /invalid_token|token.?expired|access_token_invalid|unauthorized|oauthexception|invalid_grant|scope_not_authorized|authentication.?failed|expired.?session/i.test(
      haystack,
    )
  ) {
    return {
      category: "auth",
      retryable: false,
      needsReauth: true,
      fallbackToBrowser: true,
      ...(status !== undefined ? { status } : {}),
      ...(subcode !== undefined ? { subcode } : {}),
      ...(code ? { code } : {}),
      message,
      hintZh: "平台授权已过期或权限不足，请在「官方 API 连接」重新授权，或改用本地浏览器发布。",
      hintEn: "Platform authorization expired or lacks scope; re-authorize in Official API settings or use browser.",
    };
  }

  // Rate limit (HTTP 429 or explicit rate-limit codes)
  if (status === 429 || /rate.?limit|too.?many.?requests|throttle|spam_risk_too_many_posts|429/i.test(haystack)) {
    return {
      category: "rate_limit",
      retryable: true,
      needsReauth: false,
      fallbackToBrowser: false,
      ...(status !== undefined ? { status } : {}),
      ...(subcode !== undefined ? { subcode } : {}),
      ...(code ? { code } : {}),
      message,
      hintZh: "触发平台频率限制，为防风控不会回退浏览器，请稍后由调度器自动错峰重试。",
      hintEn: "Platform rate limit triggered; browser fallback is disabled for ban protection—retry later.",
    };
  }

  // Platform policy / content moderation / unaudited app / duplicate content
  if (
    /policy|spam|prohibited|violat|copyright|community.?guideline|unaudited_client|duplicate.?content|account.?restricted|suspended|blocked|forbidden.?action|not.?permitted/i.test(
      haystack,
    ) ||
    (status === 403 && /forbidden|permission|access.?denied/i.test(haystack))
  ) {
    return {
      category: "platform_policy",
      retryable: false,
      needsReauth: false,
      fallbackToBrowser: false,
      ...(status !== undefined ? { status } : {}),
      ...(subcode !== undefined ? { subcode } : {}),
      ...(code ? { code } : {}),
      message,
      hintZh: "平台接口策略或权限拦截了该发布请求，为防风控不会回退浏览器，请先排查内容合规性或应用权限。",
      hintEn:
        "Blocked by platform API policy or app permissions; browser fallback is disabled—review compliance or scopes.",
    };
  }

  // Validation / client input error (HTTP 400 / 422 / 404)
  if (
    status === 400 ||
    status === 404 ||
    status === 422 ||
    /invalid_param|invalid.?argument|bad.?request|aspect.?ratio|picture_size|unsupported.?format|missing.?required|too.?long/i.test(
      haystack,
    )
  ) {
    return {
      category: "validation",
      retryable: false,
      needsReauth: false,
      fallbackToBrowser: false,
      ...(status !== undefined ? { status } : {}),
      ...(subcode !== undefined ? { subcode } : {}),
      ...(code ? { code } : {}),
      message,
      hintZh: "请求参数或素材规格不符合平台要求，请修正标题、尺寸或格式后再试。",
      hintEn: "Request payload or media spec failed platform validation; adjust fields/media and retry.",
    };
  }

  // Transient / server / network / timeout errors
  if (
    status === 408 ||
    (typeof status === "number" && status >= 500 && status <= 599) ||
    /timeout|timed.?out|econnreset|enotfound|etimedout|network|fetch.?failed|temporarily.?unavailable|service.?unavailable|internal.?error|abort/i.test(
      haystack,
    )
  ) {
    return {
      category: "transient",
      retryable: true,
      needsReauth: false,
      fallbackToBrowser: true,
      ...(status !== undefined ? { status } : {}),
      ...(subcode !== undefined ? { subcode } : {}),
      ...(code ? { code } : {}),
      message,
      hintZh: "平台服务或网络临时波动，系统可稍后重试或回退浏览器。",
      hintEn: "Transient upstream or network error; safe to retry or fall back to browser.",
    };
  }

  if (status === 403) {
    return {
      category: "platform_policy",
      retryable: false,
      needsReauth: false,
      fallbackToBrowser: false,
      status,
      ...(subcode !== undefined ? { subcode } : {}),
      ...(code ? { code } : {}),
      message,
      hintZh: "接口访问被平台拒绝 (HTTP 403)，为防风控不会回退浏览器，请检查应用权限。",
      hintEn: "Platform API access forbidden (HTTP 403); browser fallback is disabled—verify app permissions.",
    };
  }

  return {
    category: "unknown",
    retryable: false,
    needsReauth: false,
    fallbackToBrowser: true,
    ...(status !== undefined ? { status } : {}),
    ...(subcode !== undefined ? { subcode } : {}),
    ...(code ? { code } : {}),
    message,
    hintZh: "平台接口返回未知错误，建议查看错误详情或回退本地浏览器完成发布。",
    hintEn: "Unexpected platform API error; inspect details or fall back to local browser.",
  };
}

function normalizeConnector(raw: Partial<OfficialApiConnectorConfig>, idx: number): OfficialApiConnectorConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const provider = normalizeProvider(raw.provider);
  if (!provider) return null;
  const accessToken =
    typeof raw.accessToken === "string" && raw.accessToken.trim() ? raw.accessToken.trim() : undefined;
  const refreshToken =
    typeof raw.refreshToken === "string" && raw.refreshToken.trim() ? raw.refreshToken.trim() : undefined;
  const clientId = typeof raw.clientId === "string" && raw.clientId.trim() ? raw.clientId.trim() : undefined;
  const clientSecret =
    typeof raw.clientSecret === "string" && raw.clientSecret.trim() ? raw.clientSecret.trim() : undefined;
  if (!accessToken && !(refreshToken && clientId)) return null;

  const defaultLabels: Record<OfficialApiProvider, string> = {
    youtube: "YouTube Data API v3",
    linkedin: "LinkedIn Official API",
    x: "X Official API v2",
    tiktok: "TikTok Content Posting API v2",
    instagram: "Instagram Graph API",
    threads: "Threads Official API",
    pinterest: "Pinterest API v5",
    facebook: "Facebook Pages Graph API",
    reddit: "Reddit BYO OAuth2 API",
  };
  const id =
    typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : `${provider}:api:${idx === 0 ? "default" : idx + 1}`;
  return {
    id,
    provider,
    label: typeof raw.label === "string" && raw.label.trim() ? raw.label.trim() : defaultLabels[provider],
    enabled: raw.enabled !== false,
    fallbackToBrowser: shouldFallbackToBrowserForProvider(provider, raw.fallbackToBrowser),
    ...(clientId ? { clientId } : {}),
    ...(clientSecret ? { clientSecret } : {}),
    ...(accessToken ? { accessToken } : {}),
    ...(refreshToken ? { refreshToken } : {}),
    ...(typeof raw.tokenExpiresAtMs === "number" && Number.isFinite(raw.tokenExpiresAtMs)
      ? { tokenExpiresAtMs: raw.tokenExpiresAtMs }
      : {}),
    ...(typeof raw.authorUrn === "string" && raw.authorUrn.trim() ? { authorUrn: raw.authorUrn.trim() } : {}),
    ...(typeof raw.channelTitle === "string" && raw.channelTitle.trim()
      ? { channelTitle: raw.channelTitle.trim() }
      : {}),
    ...(typeof raw.username === "string" && raw.username.trim() ? { username: raw.username.trim() } : {}),
    ...(typeof raw.openId === "string" && raw.openId.trim() ? { openId: raw.openId.trim() } : {}),
    ...(typeof raw.igUserId === "string" && raw.igUserId.trim() ? { igUserId: raw.igUserId.trim() } : {}),
    ...(typeof raw.threadsUserId === "string" && raw.threadsUserId.trim()
      ? { threadsUserId: raw.threadsUserId.trim() }
      : {}),
    ...(typeof raw.pageId === "string" && raw.pageId.trim() ? { pageId: raw.pageId.trim() } : {}),
    ...(typeof raw.pageName === "string" && raw.pageName.trim() ? { pageName: raw.pageName.trim() } : {}),
    ...(typeof raw.defaultBoardId === "string" && raw.defaultBoardId.trim()
      ? { defaultBoardId: raw.defaultBoardId.trim() }
      : {}),
    ...(typeof raw.defaultSubreddit === "string" && raw.defaultSubreddit.trim()
      ? {
          defaultSubreddit: raw.defaultSubreddit
            .trim()
            .replace(/^\/?r\//i, "")
            .replace(/\/.*$/, ""),
        }
      : {}),
    ...(typeof raw.userAgent === "string" && raw.userAgent.trim() ? { userAgent: raw.userAgent.trim() } : {}),
    privacyStatus: sanitizePrivacy(raw.privacyStatus),
    ...(typeof raw.apiBaseUrl === "string" && raw.apiBaseUrl.trim()
      ? { apiBaseUrl: raw.apiBaseUrl.trim().replace(/\/+$/, "") }
      : {}),
    ...(typeof raw.uploadBaseUrl === "string" && raw.uploadBaseUrl.trim()
      ? { uploadBaseUrl: raw.uploadBaseUrl.trim().replace(/\/+$/, "") }
      : {}),
    ...(typeof raw.tokenUrl === "string" && raw.tokenUrl.trim() ? { tokenUrl: raw.tokenUrl.trim() } : {}),
    verifiedAt: typeof raw.verifiedAt === "string" ? raw.verifiedAt : null,
    lastError: typeof raw.lastError === "string" ? raw.lastError : null,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
  };
}

export async function readAllLocalOfficialApiConfigs(): Promise<OfficialApiConnectorConfig[]> {
  try {
    const parsed = JSON.parse(await readFile(configFilePath(), "utf8")) as {
      connectors?: Partial<OfficialApiConnectorConfig>[];
    } | null;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.connectors)) return [];
    return parsed.connectors
      .map((entry, idx) => normalizeConnector(entry, idx))
      .filter((entry): entry is OfficialApiConnectorConfig => Boolean(entry));
  } catch {
    return [];
  }
}

export async function readLocalOfficialApiConfig(
  providerOrPlatform: string,
  accountId?: string,
): Promise<OfficialApiConnectorConfig | null> {
  const provider = normalizeProvider(providerOrPlatform);
  if (!provider) return null;
  const all = await readAllLocalOfficialApiConfigs();
  const matching = all.filter((c) => c.provider === provider && c.enabled !== false);
  if (!matching.length) return null;
  const target = (accountId || "").trim();
  if (target) {
    const exact = matching.find(
      (c) =>
        c.id === target ||
        c.authorUrn === target ||
        c.username === target ||
        c.igUserId === target ||
        c.threadsUserId === target ||
        c.pageId === target ||
        c.openId === target,
    );
    if (exact) return exact;
  }
  return matching[0] ?? null;
}

export async function isLocalOfficialApiConfiguredForPlatform(platform: string, accountId?: string): Promise<boolean> {
  const cfg = await readLocalOfficialApiConfig(platform, accountId);
  return Boolean(cfg?.enabled);
}

function summarizeConnector(cfg: OfficialApiConnectorConfig): OfficialApiConnectorSummary {
  const secretForMask = cfg.accessToken || cfg.refreshToken || "";
  return {
    id: cfg.id,
    provider: cfg.provider,
    label: cfg.label,
    enabled: cfg.enabled,
    fallbackToBrowser: cfg.fallbackToBrowser,
    configured: true,
    ...(secretForMask ? { tokenMasked: maskApiSecret(secretForMask) } : {}),
    ...(cfg.clientId ? { clientIdMasked: maskApiSecret(cfg.clientId) } : {}),
    hasRefreshToken: Boolean(cfg.refreshToken),
    tokenExpiresAt: cfg.tokenExpiresAtMs ? new Date(cfg.tokenExpiresAtMs).toISOString() : null,
    ...(cfg.authorUrn ? { authorUrn: cfg.authorUrn } : {}),
    ...(cfg.channelTitle ? { channelTitle: cfg.channelTitle } : {}),
    ...(cfg.username ? { username: cfg.username } : {}),
    ...(cfg.openId ? { openId: cfg.openId } : {}),
    ...(cfg.igUserId ? { igUserId: cfg.igUserId } : {}),
    ...(cfg.threadsUserId ? { threadsUserId: cfg.threadsUserId } : {}),
    ...(cfg.pageId ? { pageId: cfg.pageId } : {}),
    ...(cfg.pageName ? { pageName: cfg.pageName } : {}),
    ...(cfg.defaultBoardId ? { defaultBoardId: cfg.defaultBoardId } : {}),
    ...(cfg.defaultSubreddit ? { defaultSubreddit: cfg.defaultSubreddit } : {}),
    ...(cfg.userAgent ? { userAgent: cfg.userAgent } : {}),
    privacyStatus: cfg.privacyStatus,
    verifiedAt: cfg.verifiedAt ?? null,
    lastError: cfg.lastError ?? null,
    updatedAt: cfg.updatedAt,
  };
}

export async function getLocalOfficialApiConfigSummary(): Promise<OfficialApiConfigSummary> {
  const all = await readAllLocalOfficialApiConfigs();
  const connectors = all.map(summarizeConnector);
  const byProvider: Partial<Record<OfficialApiProvider, OfficialApiConnectorSummary>> = {};
  for (const item of connectors) {
    if (!byProvider[item.provider]) {
      byProvider[item.provider] = item;
    }
  }
  return {
    configured: connectors.some((c) => c.enabled),
    connectors,
    byProvider,
  };
}

async function persistConnectors(connectors: OfficialApiConnectorConfig[]): Promise<void> {
  const target = configFilePath();
  if (!connectors.length) {
    await unlink(target).catch(() => undefined);
    clearLocalOfficialApiTokenCache();
    return;
  }
  const home = resolvePostPilotHome();
  await mkdir(home, { recursive: true, mode: 0o700 });
  const tmp = `${target}.tmp.${process.pid}.${Date.now()}`;
  const payload = {
    schema: "postpilot.official-apis/v1",
    updatedAt: new Date().toISOString(),
    connectors,
  };
  await writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, target);
}

async function persistUpdatedTokenIfPresent(
  connectorId: string,
  accessToken: string,
  expiresAtMs: number,
  rotatedRefreshToken?: string,
): Promise<void> {
  const all = await readAllLocalOfficialApiConfigs();
  const idx = all.findIndex((c) => c.id === connectorId);
  if (idx < 0) return;
  const current = all[idx];
  all[idx] = {
    ...current,
    accessToken,
    tokenExpiresAtMs: expiresAtMs,
    ...(rotatedRefreshToken ? { refreshToken: rotatedRefreshToken } : {}),
    lastError: null,
    updatedAt: new Date().toISOString(),
  };
  await persistConnectors(all).catch(() => undefined);
}

export async function deleteLocalOfficialApiConfig(providerOrId?: string): Promise<boolean> {
  const target = (providerOrId || "").trim();
  if (!target) {
    await persistConnectors([]);
    return true;
  }
  const provider = normalizeProvider(target);
  const all = await readAllLocalOfficialApiConfigs();
  const filtered = all.filter((c) => c.id !== target && (!provider || c.provider !== provider));
  if (filtered.length === all.length) return false;
  await persistConnectors(filtered);
  return true;
}

async function parseJsonLoose(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === "object") {
      if (Array.isArray(parsed)) {
        return { items: parsed };
      }
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Non-JSON upstream error body
  }
  return { _raw: text.slice(0, 300) };
}

function extractApiErrorMessage(data: Record<string, unknown>, fallback: string): string {
  const errObj = data.error as Record<string, unknown> | string | undefined;
  if (typeof errObj === "string" && errObj.trim()) return errObj.trim();
  if (errObj && typeof errObj === "object") {
    if (typeof errObj.message === "string" && errObj.message.trim()) return errObj.message.trim();
  }
  if (typeof data.message === "string" && data.message.trim()) return data.message.trim();
  if (typeof data.detail === "string" && data.detail.trim()) return data.detail.trim();
  if (typeof data.error_description === "string" && data.error_description.trim()) return data.error_description.trim();
  if (typeof data._raw === "string" && data._raw.trim()) return data._raw.trim();
  return fallback;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function computeTokenCacheKey(cfg: OfficialApiConnectorConfig): string {
  return createHash("sha256")
    .update(`${cfg.provider}|${cfg.id}|${cfg.refreshToken || cfg.accessToken || ""}`, "utf8")
    .digest("hex")
    .slice(0, 16);
}

async function resolveAccessToken(
  cfg: OfficialApiConnectorConfig,
  opts?: { tokenUrl?: string; fetchFn?: typeof fetch; forceRefresh?: boolean; persistRefresh?: boolean },
): Promise<
  | { ok: true; accessToken: string; refreshed: boolean; expiresAtMs?: number }
  | { ok: false; code: string; errmsg: string; needsReauth: boolean }
> {
  const fetchFn = opts?.fetchFn ?? fetch;
  const now = Date.now();
  const tokenKey = computeTokenCacheKey(cfg);

  if (!opts?.forceRefresh) {
    const cached = tokenCache.get(tokenKey);
    if (cached && cached.expiresAtMs - now > TOKEN_PRE_EXPIRY_WINDOW_MS) {
      return { ok: true, accessToken: cached.token, refreshed: false, expiresAtMs: cached.expiresAtMs };
    }
    if (cfg.accessToken && (!cfg.tokenExpiresAtMs || cfg.tokenExpiresAtMs - now > TOKEN_PRE_EXPIRY_WINDOW_MS)) {
      return { ok: true, accessToken: cfg.accessToken, refreshed: false, expiresAtMs: cfg.tokenExpiresAtMs };
    }
  }

  // Threads long-lived token refresh uses GET /refresh_access_token?grant_type=th_refresh_token&access_token=...
  if (cfg.provider === "threads" && !cfg.refreshToken && cfg.accessToken) {
    const baseTokenUrl = opts?.tokenUrl || cfg.tokenUrl || DEFAULT_TOKEN_URLS.threads;
    const sep = baseTokenUrl.includes("?") ? "&" : "?";
    const refreshEndpoint = `${baseTokenUrl}${sep}grant_type=th_refresh_token&access_token=${encodeURIComponent(cfg.accessToken)}`;
    try {
      const res = await fetchFn(refreshEndpoint, {
        method: "GET",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const data = await parseJsonLoose(res);
      const newToken = typeof data.access_token === "string" ? data.access_token.trim() : "";
      if (res.ok && newToken) {
        const expiresIn = typeof data.expires_in === "number" && data.expires_in > 0 ? data.expires_in : 5184000;
        const expiresAtMs = now + expiresIn * 1000;
        tokenCache.set(tokenKey, { token: newToken, expiresAtMs });
        if (opts?.persistRefresh) {
          await persistUpdatedTokenIfPresent(cfg.id, newToken, expiresAtMs);
        }
        return { ok: true, accessToken: newToken, refreshed: true, expiresAtMs };
      }
      return {
        ok: false,
        code: "OFFICIAL_API_TOKEN_REFRESH_FAILED",
        errmsg: extractApiErrorMessage(data, `Threads token refresh HTTP ${res.status}`),
        needsReauth: true,
      };
    } catch (err) {
      return {
        ok: false,
        code: "OFFICIAL_API_TOKEN_NETWORK_ERROR",
        errmsg: err instanceof Error ? err.message : String(err),
        needsReauth: false,
      };
    }
  }

  // Meta (Facebook / Instagram) long-lived token exchange via grant_type=fb_exchange_token
  if (
    (cfg.provider === "facebook" || cfg.provider === "instagram") &&
    cfg.clientId &&
    cfg.clientSecret &&
    cfg.accessToken &&
    !cfg.refreshToken
  ) {
    const baseTokenUrl = opts?.tokenUrl || cfg.tokenUrl || DEFAULT_TOKEN_URLS[cfg.provider];
    const sep = baseTokenUrl.includes("?") ? "&" : "?";
    const exchangeEndpoint =
      `${baseTokenUrl}${sep}grant_type=fb_exchange_token` +
      `&client_id=${encodeURIComponent(cfg.clientId)}` +
      `&client_secret=${encodeURIComponent(cfg.clientSecret)}` +
      `&fb_exchange_token=${encodeURIComponent(cfg.accessToken)}`;
    try {
      const res = await fetchFn(exchangeEndpoint, {
        method: "GET",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const data = await parseJsonLoose(res);
      const newToken = typeof data.access_token === "string" ? data.access_token.trim() : "";
      if (res.ok && newToken) {
        const expiresIn = typeof data.expires_in === "number" && data.expires_in > 0 ? data.expires_in : 5184000;
        const expiresAtMs = now + expiresIn * 1000;
        tokenCache.set(tokenKey, { token: newToken, expiresAtMs });
        if (opts?.persistRefresh) {
          await persistUpdatedTokenIfPresent(cfg.id, newToken, expiresAtMs);
        }
        return { ok: true, accessToken: newToken, refreshed: true, expiresAtMs };
      }
      return {
        ok: false,
        code: "OFFICIAL_API_TOKEN_REFRESH_FAILED",
        errmsg: extractApiErrorMessage(data, `Meta fb_exchange_token HTTP ${res.status}`),
        needsReauth: true,
      };
    } catch (err) {
      return {
        ok: false,
        code: "OFFICIAL_API_TOKEN_NETWORK_ERROR",
        errmsg: err instanceof Error ? err.message : String(err),
        needsReauth: false,
      };
    }
  }

  if (!cfg.refreshToken || !cfg.clientId) {
    if (cfg.accessToken && !opts?.forceRefresh) {
      return { ok: true, accessToken: cfg.accessToken, refreshed: false, expiresAtMs: cfg.tokenExpiresAtMs };
    }
    return {
      ok: false,
      code: "OFFICIAL_API_TOKEN_MISSING",
      errmsg: "Access token expired or missing, and OAuth refresh credentials are not stored.",
      needsReauth: true,
    };
  }

  const tokenUrl = opts?.tokenUrl || cfg.tokenUrl || DEFAULT_TOKEN_URLS[cfg.provider];
  const form = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: cfg.refreshToken,
  });
  if (cfg.provider === "tiktok") {
    form.set("client_key", cfg.clientId);
  } else {
    form.set("client_id", cfg.clientId);
  }
  if (cfg.clientSecret) {
    form.set("client_secret", cfg.clientSecret);
  }
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
    ...(cfg.provider === "reddit" ? { "user-agent": buildRedditUserAgent(cfg) } : {}),
  };
  if ((cfg.provider === "x" || cfg.provider === "pinterest" || cfg.provider === "reddit") && cfg.clientSecret) {
    headers.authorization = `Basic ${Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString("base64")}`;
  }

  let res: Response;
  try {
    res = await fetchFn(tokenUrl, {
      method: "POST",
      headers,
      body: form.toString(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    return {
      ok: false,
      code: "OFFICIAL_API_TOKEN_NETWORK_ERROR",
      errmsg: err instanceof Error ? err.message : String(err),
      needsReauth: false,
    };
  }

  const data = await parseJsonLoose(res);
  const newToken = typeof data.access_token === "string" ? data.access_token.trim() : "";
  if (!res.ok || !newToken) {
    return {
      ok: false,
      code: "OFFICIAL_API_TOKEN_REFRESH_FAILED",
      errmsg: extractApiErrorMessage(data, `Token refresh HTTP ${res.status}`),
      needsReauth: res.status === 400 || res.status === 401 || res.status === 403,
    };
  }
  const expiresIn = typeof data.expires_in === "number" && data.expires_in > 0 ? data.expires_in : 3600;
  const expiresAtMs = now + expiresIn * 1000;
  const rotatedRefresh =
    typeof data.refresh_token === "string" && data.refresh_token.trim() ? data.refresh_token.trim() : undefined;
  tokenCache.set(tokenKey, { token: newToken, expiresAtMs });
  if (opts?.persistRefresh) {
    await persistUpdatedTokenIfPresent(cfg.id, newToken, expiresAtMs, rotatedRefresh);
  }
  return { ok: true, accessToken: newToken, refreshed: true, expiresAtMs };
}

async function fetchJsonWith401Retry(
  cfg: OfficialApiConnectorConfig,
  opts: { tokenUrl?: string; fetchFn?: typeof fetch },
  buildReq: (accessToken: string) => Promise<Response>,
): Promise<
  | { ok: true; res: Response; data: Record<string, unknown>; accessToken: string }
  | { ok: false; res?: Response; data: Record<string, unknown>; error: ClassifiedPlatformError }
> {
  const tokenRes = await resolveAccessToken(cfg, {
    tokenUrl: opts.tokenUrl,
    fetchFn: opts.fetchFn,
    persistRefresh: true,
  });
  if (!tokenRes.ok) {
    const err = classifyPlatformError(401, { code: tokenRes.code, message: tokenRes.errmsg });
    return { ok: false, data: { error: tokenRes.errmsg }, error: err };
  }

  let res: Response;
  try {
    res = await buildReq(tokenRes.accessToken);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, data: { error: msg }, error: classifyPlatformError(undefined, msg) };
  }

  // Single retry on HTTP 401 when refresh credentials exist
  if (
    res.status === 401 &&
    ((cfg.refreshToken && cfg.clientId) ||
      cfg.provider === "threads" ||
      ((cfg.provider === "facebook" || cfg.provider === "instagram") &&
        Boolean(cfg.clientId && cfg.clientSecret && cfg.accessToken)))
  ) {
    const retryToken = await resolveAccessToken(cfg, {
      tokenUrl: opts.tokenUrl,
      fetchFn: opts.fetchFn,
      forceRefresh: true,
      persistRefresh: true,
    });
    if (retryToken.ok) {
      try {
        res = await buildReq(retryToken.accessToken);
        const retryData = await parseJsonLoose(res);
        if (res.ok) {
          return { ok: true, res, data: retryData, accessToken: retryToken.accessToken };
        }
        return { ok: false, res, data: retryData, error: classifyPlatformError(res.status, retryData) };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, data: { error: msg }, error: classifyPlatformError(undefined, msg) };
      }
    }
  }

  const data = await parseJsonLoose(res);
  if (!res.ok) {
    return { ok: false, res, data, error: classifyPlatformError(res.status, data) };
  }
  return { ok: true, res, data, accessToken: tokenRes.accessToken };
}

export async function verifyOfficialApiCredentials(
  cfg: OfficialApiConnectorConfig,
  opts?: { apiBaseUrl?: string; tokenUrl?: string; fetchFn?: typeof fetch },
): Promise<
  | {
      ok: true;
      checkedAt: string;
      authorUrn?: string;
      channelTitle?: string;
      username?: string;
      openId?: string;
      igUserId?: string;
      threadsUserId?: string;
      pageId?: string;
      pageName?: string;
    }
  | { ok: false; code: string; status?: number; errmsg: string; emptyAccountHint?: string }
> {
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES[cfg.provider]).replace(/\/+$/, "");

  const call = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, async (accessToken) => {
    const headers: Record<string, string> = {
      authorization: `Bearer ${accessToken}`,
      ...(cfg.provider === "linkedin" ? { "X-Restli-Protocol-Version": "2.0.0" } : {}),
      ...(cfg.provider === "reddit" ? { "user-agent": buildRedditUserAgent(cfg) } : {}),
    };

    let endpoint = "";
    if (cfg.provider === "youtube") endpoint = `${apiBase}/youtube/v3/channels?part=snippet&mine=true`;
    else if (cfg.provider === "linkedin") endpoint = `${apiBase}/v2/userinfo`;
    else if (cfg.provider === "x") endpoint = `${apiBase}/2/users/me`;
    else if (cfg.provider === "tiktok") endpoint = `${apiBase}/v2/user/info/?fields=open_id,display_name,username`;
    else if (cfg.provider === "instagram") {
      endpoint = cfg.igUserId
        ? `${apiBase}/v21.0/${encodeURIComponent(cfg.igUserId)}?fields=id,username,name`
        : `${apiBase}/v21.0/me/accounts?fields=id,name,instagram_business_account{id,username}`;
    } else if (cfg.provider === "threads") endpoint = `${apiBase}/v1.0/me?fields=id,username,name`;
    else if (cfg.provider === "pinterest") endpoint = `${apiBase}/v5/user_account`;
    else if (cfg.provider === "reddit") endpoint = `${apiBase}/api/v1/me`;
    else {
      endpoint = cfg.pageId
        ? `${apiBase}/v21.0/${encodeURIComponent(cfg.pageId)}?fields=id,name`
        : `${apiBase}/v21.0/me/accounts?fields=id,name`;
    }

    return fetchFn(endpoint, { method: "GET", headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  });

  if (!call.ok) {
    const status = call.res?.status;
    return {
      ok: false,
      code:
        status === 401 || status === 403
          ? "OFFICIAL_API_UNAUTHORIZED"
          : status
            ? "OFFICIAL_API_VERIFY_FAILED"
            : "OFFICIAL_API_NETWORK_ERROR",
      ...(status ? { status } : {}),
      errmsg: call.error.message,
    };
  }

  const data = call.data;
  const checkedAt = new Date().toISOString();
  if (cfg.provider === "youtube") {
    const items = Array.isArray(data.items) ? (data.items as Array<Record<string, unknown>>) : [];
    const snippet = items[0]?.snippet as Record<string, unknown> | undefined;
    const channelTitle = typeof snippet?.title === "string" ? snippet.title : undefined;
    return { ok: true, checkedAt, ...(channelTitle ? { channelTitle } : {}) };
  }
  if (cfg.provider === "linkedin") {
    const sub = typeof data.sub === "string" && data.sub.trim() ? data.sub.trim() : "";
    const authorUrn = cfg.authorUrn || (sub ? `urn:li:person:${sub}` : undefined);
    const username = typeof data.name === "string" ? data.name : undefined;
    return { ok: true, checkedAt, ...(authorUrn ? { authorUrn } : {}), ...(username ? { username } : {}) };
  }
  if (cfg.provider === "x") {
    const userObj = (
      data.data && typeof data.data === "object" ? (data.data as Record<string, unknown>) : data
    ) as Record<string, unknown>;
    const username = typeof userObj.username === "string" ? userObj.username : undefined;
    return { ok: true, checkedAt, ...(username ? { username } : {}) };
  }
  if (cfg.provider === "tiktok") {
    const inner = (
      data.data && typeof data.data === "object" ? (data.data as Record<string, unknown>) : data
    ) as Record<string, unknown>;
    const user = (
      inner.user && typeof inner.user === "object" ? (inner.user as Record<string, unknown>) : inner
    ) as Record<string, unknown>;
    const openId = typeof user.open_id === "string" ? user.open_id : undefined;
    const username =
      (typeof user.username === "string" && user.username) ||
      (typeof user.display_name === "string" && user.display_name) ||
      undefined;
    return { ok: true, checkedAt, ...(openId ? { openId } : {}), ...(username ? { username } : {}) };
  }
  if (cfg.provider === "instagram") {
    if (cfg.igUserId) {
      const username = typeof data.username === "string" ? data.username : undefined;
      return { ok: true, checkedAt, igUserId: cfg.igUserId, ...(username ? { username } : {}) };
    }
    const pages = Array.isArray(data.data) ? (data.data as Array<Record<string, unknown>>) : [];
    const linked = pages.find((p) => p.instagram_business_account && typeof p.instagram_business_account === "object");
    const igAcct = linked?.instagram_business_account as Record<string, unknown> | undefined;
    const igUserId = typeof igAcct?.id === "string" ? igAcct.id : undefined;
    const username = typeof igAcct?.username === "string" ? igAcct.username : undefined;
    if (!igUserId) {
      return {
        ok: false,
        code: "INSTAGRAM_BUSINESS_ACCOUNT_MISSING",
        errmsg: "No Instagram Business/Creator account linked to this Meta token.",
        emptyAccountHint:
          "Switch your Instagram account to Professional (Business or Creator) and link it to a Facebook Page, or set igUserId explicitly.",
      };
    }
    return { ok: true, checkedAt, igUserId, ...(username ? { username } : {}) };
  }
  if (cfg.provider === "threads") {
    const threadsUserId = typeof data.id === "string" ? data.id : cfg.threadsUserId;
    const username = typeof data.username === "string" ? data.username : undefined;
    return {
      ok: true,
      checkedAt,
      ...(threadsUserId ? { threadsUserId } : {}),
      ...(username ? { username } : {}),
    };
  }
  if (cfg.provider === "pinterest") {
    const username = typeof data.username === "string" ? data.username : undefined;
    return { ok: true, checkedAt, ...(username ? { username } : {}) };
  }
  if (cfg.provider === "reddit") {
    if (data.is_suspended === true) {
      return {
        ok: false,
        code: "REDDIT_ACCOUNT_SUSPENDED",
        errmsg: "Reddit account reports is_suspended=true; stop all publishing and review manually.",
      };
    }
    const username = typeof data.name === "string" ? data.name : undefined;
    return { ok: true, checkedAt, ...(username ? { username } : {}) };
  }
  // Facebook Pages
  if (cfg.pageId) {
    const pageName = typeof data.name === "string" ? data.name : undefined;
    return { ok: true, checkedAt, pageId: cfg.pageId, ...(pageName ? { pageName } : {}) };
  }
  const pages = Array.isArray(data.data) ? (data.data as Array<Record<string, unknown>>) : [];
  const firstPage = pages[0];
  const pageId = typeof firstPage?.id === "string" ? firstPage.id : undefined;
  const pageName = typeof firstPage?.name === "string" ? firstPage.name : undefined;
  if (!pageId) {
    return {
      ok: false,
      code: "FACEBOOK_PAGE_ID_MISSING",
      errmsg: "No Facebook Page found under this token.",
      emptyAccountHint:
        "Facebook Pages Graph API only publishes to Facebook Pages (not personal profiles). Create a Facebook Page or configure pageId explicitly.",
    };
  }
  return { ok: true, checkedAt, pageId, ...(pageName ? { pageName } : {}) };
}

export async function saveLocalOfficialApiConfig(input: {
  id?: string;
  provider: string;
  label?: string;
  enabled?: boolean;
  fallbackToBrowser?: boolean;
  clientId?: string;
  clientSecret?: string;
  accessToken?: string;
  refreshToken?: string;
  tokenExpiresAtMs?: number;
  authorUrn?: string;
  openId?: string;
  igUserId?: string;
  threadsUserId?: string;
  pageId?: string;
  pageName?: string;
  defaultBoardId?: string;
  defaultSubreddit?: string;
  userAgent?: string;
  privacyStatus?: "public" | "unlisted" | "private";
  apiBaseUrl?: string;
  uploadBaseUrl?: string;
  tokenUrl?: string;
  verify?: boolean;
  fetchFn?: typeof fetch;
}): Promise<{
  ok: boolean;
  saved: boolean;
  verified: boolean;
  summary: OfficialApiConfigSummary;
  connector?: OfficialApiConnectorSummary;
  verifyError?: { code: string; status?: number; errmsg: string; emptyAccountHint?: string };
}> {
  const provider = normalizeProvider(input.provider);
  if (!provider) throw new Error("OFFICIAL_API_INVALID_PROVIDER");

  const all = await readAllLocalOfficialApiConfigs();
  const id = (input.id || `${provider}:api:default`).trim();
  const existing = all.find((c) => c.id === id) ?? all.find((c) => c.provider === provider) ?? null;

  const accessToken = input.accessToken?.trim() || existing?.accessToken;
  const refreshToken = input.refreshToken?.trim() || existing?.refreshToken;
  const clientId = input.clientId?.trim() || existing?.clientId;
  const clientSecret = input.clientSecret?.trim() || existing?.clientSecret;
  if (!accessToken && !(refreshToken && clientId)) {
    throw new Error("OFFICIAL_API_CREDENTIALS_INCOMPLETE");
  }

  const candidate = normalizeConnector(
    {
      id: existing?.id || id,
      provider,
      label: input.label?.trim() || existing?.label,
      enabled: input.enabled ?? existing?.enabled ?? true,
      fallbackToBrowser: shouldFallbackToBrowserForProvider(
        provider,
        input.fallbackToBrowser ?? existing?.fallbackToBrowser,
      ),
      clientId,
      clientSecret,
      accessToken,
      refreshToken,
      tokenExpiresAtMs: input.tokenExpiresAtMs ?? existing?.tokenExpiresAtMs,
      authorUrn: input.authorUrn?.trim() || existing?.authorUrn,
      channelTitle: existing?.channelTitle,
      username: existing?.username,
      openId: input.openId?.trim() || existing?.openId,
      igUserId: input.igUserId?.trim() || existing?.igUserId,
      threadsUserId: input.threadsUserId?.trim() || existing?.threadsUserId,
      pageId: input.pageId?.trim() || existing?.pageId,
      pageName: input.pageName?.trim() || existing?.pageName,
      defaultBoardId: input.defaultBoardId?.trim() || existing?.defaultBoardId,
      defaultSubreddit: input.defaultSubreddit?.trim() || existing?.defaultSubreddit,
      userAgent: input.userAgent?.trim() || existing?.userAgent,
      privacyStatus: input.privacyStatus ?? existing?.privacyStatus ?? "public",
      apiBaseUrl: input.apiBaseUrl?.trim() || existing?.apiBaseUrl,
      uploadBaseUrl: input.uploadBaseUrl?.trim() || existing?.uploadBaseUrl,
      tokenUrl: input.tokenUrl?.trim() || existing?.tokenUrl,
      verifiedAt: existing?.verifiedAt ?? null,
      lastError: null,
      updatedAt: new Date().toISOString(),
    },
    all.length,
  );
  if (!candidate) throw new Error("OFFICIAL_API_CREDENTIALS_INCOMPLETE");

  let verifyError: { code: string; status?: number; errmsg: string; emptyAccountHint?: string } | undefined;
  if (input.verify !== false) {
    const check = await verifyOfficialApiCredentials(candidate, {
      apiBaseUrl: candidate.apiBaseUrl,
      tokenUrl: candidate.tokenUrl,
      fetchFn: input.fetchFn,
    });
    if (check.ok) {
      candidate.verifiedAt = check.checkedAt;
      candidate.lastError = null;
      if (check.authorUrn && !candidate.authorUrn) candidate.authorUrn = check.authorUrn;
      if (check.channelTitle) candidate.channelTitle = check.channelTitle;
      if (check.username) candidate.username = check.username;
      if (check.openId && !candidate.openId) candidate.openId = check.openId;
      if (check.igUserId && !candidate.igUserId) candidate.igUserId = check.igUserId;
      if (check.threadsUserId && !candidate.threadsUserId) candidate.threadsUserId = check.threadsUserId;
      if (check.pageId && !candidate.pageId) candidate.pageId = check.pageId;
      if (check.pageName && !candidate.pageName) candidate.pageName = check.pageName;
    } else {
      candidate.verifiedAt = null;
      candidate.lastError = check.errmsg;
      verifyError = {
        code: check.code,
        ...(check.status ? { status: check.status } : {}),
        errmsg: check.errmsg,
        ...(check.emptyAccountHint ? { emptyAccountHint: check.emptyAccountHint } : {}),
      };
    }
  }

  const nextList = all.filter((c) => c.id !== candidate.id);
  nextList.push(candidate);
  await persistConnectors(nextList);
  const summary = await getLocalOfficialApiConfigSummary();
  return {
    ok: !verifyError,
    saved: true,
    verified: !verifyError,
    summary,
    connector: summarizeConnector(candidate),
    ...(verifyError ? { verifyError } : {}),
  };
}

export async function checkOfficialApiHealth(opts?: {
  provider?: string;
  accountId?: string;
  preExpiryWindowMs?: number;
  probeRemote?: boolean;
  fetchFn?: typeof fetch;
}): Promise<OfficialApiHealthReport> {
  const all = await readAllLocalOfficialApiConfigs();
  const targetProvider = opts?.provider ? normalizeProvider(opts.provider) : null;
  const targetAccountId = opts?.accountId?.trim();
  const windowMs = opts?.preExpiryWindowMs ?? TOKEN_PRE_EXPIRY_WINDOW_MS;
  const now = Date.now();
  const checkedAt = new Date(now).toISOString();

  const filtered = all.filter((c) => {
    if (targetProvider && c.provider !== targetProvider) return false;
    if (targetAccountId && c.id !== targetAccountId) return false;
    return true;
  });

  const items: OfficialApiHealthItem[] = [];
  let needsReauthCount = 0;
  let refreshedCount = 0;

  for (const cfg of filtered) {
    if (!cfg.enabled) {
      items.push({
        id: cfg.id,
        provider: cfg.provider,
        label: cfg.label,
        enabled: false,
        status: "disabled",
        expiresAt: cfg.tokenExpiresAtMs ? new Date(cfg.tokenExpiresAtMs).toISOString() : null,
        expiresInMs: cfg.tokenExpiresAtMs ? cfg.tokenExpiresAtMs - now : null,
        hasRefreshToken: Boolean(cfg.refreshToken),
        refreshed: false,
        needsReauth: false,
      });
      continue;
    }

    const expiresInMs = typeof cfg.tokenExpiresAtMs === "number" ? cfg.tokenExpiresAtMs - now : null;
    const withinPreExpiry = expiresInMs !== null && expiresInMs <= windowMs;
    const canRefresh = Boolean(
      (cfg.refreshToken && cfg.clientId) ||
        (cfg.provider === "threads" && cfg.accessToken) ||
        ((cfg.provider === "facebook" || cfg.provider === "instagram") &&
          cfg.clientId &&
          cfg.clientSecret &&
          cfg.accessToken),
    );

    if (withinPreExpiry) {
      if (canRefresh) {
        const ref = await resolveAccessToken(cfg, {
          fetchFn: opts?.fetchFn,
          forceRefresh: true,
          persistRefresh: true,
        });
        if (ref.ok) {
          refreshedCount += 1;
          const nextExp = ref.expiresAtMs ?? null;
          items.push({
            id: cfg.id,
            provider: cfg.provider,
            label: cfg.label,
            enabled: true,
            status: "refreshed",
            expiresAt: nextExp ? new Date(nextExp).toISOString() : null,
            expiresInMs: nextExp ? nextExp - Date.now() : null,
            hasRefreshToken: Boolean(cfg.refreshToken),
            refreshed: true,
            needsReauth: false,
          });
          continue;
        }
        needsReauthCount += 1;
        items.push({
          id: cfg.id,
          provider: cfg.provider,
          label: cfg.label,
          enabled: true,
          status: "needs_reauth",
          expiresAt: cfg.tokenExpiresAtMs ? new Date(cfg.tokenExpiresAtMs).toISOString() : null,
          expiresInMs,
          hasRefreshToken: Boolean(cfg.refreshToken),
          refreshed: false,
          needsReauth: true,
          error: ref.errmsg,
          hintZh: `${cfg.label} 授权令牌刷新失败，请重新授权。`,
          hintEn: `OAuth token refresh failed for ${cfg.label}; please re-authorize.`,
        });
        continue;
      }

      if (expiresInMs !== null && expiresInMs <= 0) {
        needsReauthCount += 1;
        items.push({
          id: cfg.id,
          provider: cfg.provider,
          label: cfg.label,
          enabled: true,
          status: "needs_reauth",
          expiresAt: cfg.tokenExpiresAtMs ? new Date(cfg.tokenExpiresAtMs).toISOString() : null,
          expiresInMs,
          hasRefreshToken: false,
          refreshed: false,
          needsReauth: true,
          hintZh: `${cfg.label} 访问令牌已过期且未配置 refreshToken，请重新授权。`,
          hintEn: `${cfg.label} access token expired without refresh credentials; re-authorize required.`,
        });
        continue;
      }

      items.push({
        id: cfg.id,
        provider: cfg.provider,
        label: cfg.label,
        enabled: true,
        status: "expiring_soon",
        expiresAt: cfg.tokenExpiresAtMs ? new Date(cfg.tokenExpiresAtMs).toISOString() : null,
        expiresInMs,
        hasRefreshToken: false,
        refreshed: false,
        needsReauth: false,
        hintZh: `${cfg.label} 访问令牌将在 10 分钟内过期，请尽快更新授权。`,
        hintEn: `${cfg.label} access token expires within 10 minutes; update authorization soon.`,
      });
      continue;
    }

    if (opts?.probeRemote) {
      const check = await verifyOfficialApiCredentials(cfg, { fetchFn: opts.fetchFn });
      if (!check.ok) {
        const isAuth = check.code === "OFFICIAL_API_UNAUTHORIZED" || check.status === 401;
        if (isAuth) needsReauthCount += 1;
        items.push({
          id: cfg.id,
          provider: cfg.provider,
          label: cfg.label,
          enabled: true,
          status: isAuth ? "needs_reauth" : "error",
          expiresAt: cfg.tokenExpiresAtMs ? new Date(cfg.tokenExpiresAtMs).toISOString() : null,
          expiresInMs,
          hasRefreshToken: Boolean(cfg.refreshToken),
          refreshed: false,
          needsReauth: isAuth,
          error: check.errmsg,
          ...(isAuth
            ? {
                hintZh: `${cfg.label} 接口鉴权失败 (401)，请重新登录授权。`,
                hintEn: `${cfg.label} returned 401 unauthorized after retry; please re-authorize.`,
              }
            : {}),
        });
        continue;
      }
    }

    items.push({
      id: cfg.id,
      provider: cfg.provider,
      label: cfg.label,
      enabled: true,
      status: "healthy",
      expiresAt: cfg.tokenExpiresAtMs ? new Date(cfg.tokenExpiresAtMs).toISOString() : null,
      expiresInMs,
      hasRefreshToken: Boolean(cfg.refreshToken),
      refreshed: false,
      needsReauth: false,
    });
  }

  return {
    ok: needsReauthCount === 0 && items.every((i) => i.status !== "error"),
    checkedAt,
    items,
    needsReauthCount,
    refreshedCount,
  };
}

function mimeForExt(filePath: string, fallback = "application/octet-stream"): string {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".mp4" || ext === ".m4v") return "video/mp4";
  if (ext === ".mov") return "video/quicktime";
  if (ext === ".webm") return "video/webm";
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  return fallback;
}

function toArrayBuffer(buf: Buffer | Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return copy.buffer;
}

function isHttpUrl(val?: string): boolean {
  return Boolean(val && /^https?:\/\//i.test(val.trim()));
}

function toNumberOpt(val: unknown): number | undefined {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim() !== "") {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

export function extractOfficialTargetId(provider: OfficialApiProvider, idOrUrl: string): string | null {
  const raw = (idOrUrl || "").trim();
  if (!raw) return null;
  if (provider === "youtube") {
    const shortMatch = raw.match(/youtu\.be\/([A-Za-z0-9_-]{6,})/i);
    if (shortMatch?.[1]) return shortMatch[1];
    const watchMatch = raw.match(/[?&]v=([A-Za-z0-9_-]{6,})/i);
    if (watchMatch?.[1]) return watchMatch[1];
    const shortsMatch = raw.match(/youtube\.com\/shorts\/([A-Za-z0-9_-]{6,})/i);
    if (shortsMatch?.[1]) return shortsMatch[1];
    if (/^[A-Za-z0-9_-]{6,32}$/.test(raw)) return raw;
    return null;
  }
  if (provider === "linkedin") {
    if (raw.startsWith("urn:li:")) return raw;
    const feedMatch = raw.match(/linkedin\.com\/feed\/update\/([^/?#]+)/i);
    if (feedMatch?.[1]) {
      try {
        return decodeURIComponent(feedMatch[1]);
      } catch {
        return feedMatch[1];
      }
    }
    return null;
  }
  if (provider === "x") {
    const statusMatch = raw.match(/(?:x\.com|twitter\.com)\/[^/]+\/status\/(\d+)/i);
    if (statusMatch?.[1]) return statusMatch[1];
    if (/^\d{6,30}$/.test(raw)) return raw;
    return null;
  }
  if (provider === "tiktok") {
    const vidMatch = raw.match(/tiktok\.com\/@[^/]+\/(?:video|photo)\/(\d+)/i);
    if (vidMatch?.[1]) return vidMatch[1];
    if (/^[A-Za-z0-9._-]{6,64}$/.test(raw)) return raw;
    return null;
  }
  if (provider === "instagram") {
    const igMatch = raw.match(/instagram\.com\/(?:p|reel|tv)\/([A-Za-z0-9_-]+)/i);
    if (igMatch?.[1]) return igMatch[1];
    if (/^\d{6,30}$/.test(raw)) return raw;
    return null;
  }
  if (provider === "threads") {
    const thMatch = raw.match(/threads\.(?:net|com)\/@[^/]+\/post\/([A-Za-z0-9_-]+)/i);
    if (thMatch?.[1]) return thMatch[1];
    if (/^\d{6,30}$/.test(raw)) return raw;
    return null;
  }
  if (provider === "pinterest") {
    const pinMatch = raw.match(/pinterest\.[^/]+\/pin\/(\d+)/i);
    if (pinMatch?.[1]) return pinMatch[1];
    if (/^\d{6,30}$/.test(raw)) return raw;
    return null;
  }
  // Facebook
  const fbMatch = raw.match(/facebook\.com\/(?:[^/]+\/posts\/|permalink\.php\?story_fbid=)(\d+_\d+|\d+)/i);
  if (fbMatch?.[1]) return fbMatch[1];
  if (/^\d+(?:_\d+)?$/.test(raw)) return raw;
  return null;
}

// ---------- Platform-Specific Hardening, Discovery & Post-Publish Helpers ----------

export async function updateYouTubeVideoMetadata(
  videoId: string,
  patch: {
    title?: string;
    description?: string;
    tags?: string[];
    categoryId?: string;
    privacyStatus?: "public" | "unlisted" | "private";
    embeddable?: boolean;
    containsSyntheticMedia?: boolean;
    selfDeclaredMadeForKids?: boolean;
  },
  opts?: ApiCallOptions,
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<
  | { ok: true; provider: "youtube"; videoId: string; url: string; updatedFields: string[] }
  | { ok: false; provider: "youtube"; code: string; errmsg: string; error: ClassifiedPlatformError }
> {
  const cleanId = extractOfficialTargetId("youtube", videoId) || videoId.trim();
  if (!cleanId) {
    const error = classifyPlatformError(400, "videoId is required.");
    return { ok: false, provider: "youtube", code: "YOUTUBE_VIDEO_ID_REQUIRED", errmsg: error.message, error };
  }
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("youtube", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    const error = classifyPlatformError(401, "YouTube official API is not configured.");
    return { ok: false, provider: "youtube", code: "OFFICIAL_API_NOT_CONFIGURED", errmsg: error.message, error };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.youtube).replace(/\/+$/, "");

  // Fetch current snippet/status so partial updates do not wipe existing required YouTube fields
  const getCall = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(`${apiBase}/youtube/v3/videos?part=snippet,status&id=${encodeURIComponent(cleanId)}`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );

  let existingSnippet: Record<string, unknown> = {};
  let existingStatus: Record<string, unknown> = {};
  if (getCall.ok) {
    const items = Array.isArray(getCall.data.items) ? (getCall.data.items as Array<Record<string, unknown>>) : [];
    const first = items[0];
    if (first?.snippet && typeof first.snippet === "object") existingSnippet = first.snippet as Record<string, unknown>;
    if (first?.status && typeof first.status === "object") existingStatus = first.status as Record<string, unknown>;
  }

  const updatedFields: string[] = [];
  const nextSnippet: Record<string, unknown> = {
    title: typeof existingSnippet.title === "string" ? existingSnippet.title : "",
    description: typeof existingSnippet.description === "string" ? existingSnippet.description : "",
    categoryId: typeof existingSnippet.categoryId === "string" ? existingSnippet.categoryId : "28",
    ...(Array.isArray(existingSnippet.tags) ? { tags: existingSnippet.tags } : {}),
  };
  const nextStatus: Record<string, unknown> = {
    privacyStatus: typeof existingStatus.privacyStatus === "string" ? existingStatus.privacyStatus : "public",
    ...(typeof existingStatus.embeddable === "boolean" ? { embeddable: existingStatus.embeddable } : {}),
    ...(typeof existingStatus.selfDeclaredMadeForKids === "boolean"
      ? { selfDeclaredMadeForKids: existingStatus.selfDeclaredMadeForKids }
      : {}),
  };

  if (typeof patch.title === "string" && patch.title.trim()) {
    nextSnippet.title = patch.title.trim().slice(0, 100);
    updatedFields.push("title");
  }
  if (typeof patch.description === "string") {
    nextSnippet.description = patch.description.trim().slice(0, 5000);
    updatedFields.push("description");
  }
  if (Array.isArray(patch.tags)) {
    nextSnippet.tags = patch.tags
      .map((t) => t.replace(/^#+/, "").trim())
      .filter(Boolean)
      .slice(0, 30);
    updatedFields.push("tags");
  }
  if (typeof patch.categoryId === "string" && patch.categoryId.trim()) {
    nextSnippet.categoryId = patch.categoryId.trim();
    updatedFields.push("categoryId");
  }
  if (patch.privacyStatus) {
    nextStatus.privacyStatus = sanitizePrivacy(patch.privacyStatus);
    updatedFields.push("privacyStatus");
  }
  if (typeof patch.embeddable === "boolean") {
    nextStatus.embeddable = patch.embeddable;
    updatedFields.push("embeddable");
  }
  if (typeof patch.containsSyntheticMedia === "boolean") {
    nextStatus.containsSyntheticMedia = patch.containsSyntheticMedia;
    updatedFields.push("containsSyntheticMedia");
  }
  if (typeof patch.selfDeclaredMadeForKids === "boolean") {
    nextStatus.selfDeclaredMadeForKids = patch.selfDeclaredMadeForKids;
    updatedFields.push("selfDeclaredMadeForKids");
  }

  if (updatedFields.length === 0) {
    const error = classifyPlatformError(400, "No metadata fields provided to update.");
    return { ok: false, provider: "youtube", code: "NO_CHANGES", errmsg: error.message, error };
  }

  const putCall = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(`${apiBase}/youtube/v3/videos?part=snippet,status`, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        id: cleanId,
        snippet: nextSnippet,
        status: nextStatus,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );

  if (!putCall.ok) {
    return {
      ok: false,
      provider: "youtube",
      code: "YOUTUBE_UPDATE_FAILED",
      errmsg: putCall.error.message,
      error: putCall.error,
    };
  }
  return {
    ok: true,
    provider: "youtube",
    videoId: cleanId,
    url: `https://youtu.be/${cleanId}`,
    updatedFields,
  };
}

export async function listYouTubeAssignableCategories(
  regionCode = "US",
  opts?: ApiCallOptions,
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<{
  ok: boolean;
  source: "official_api" | "fallback";
  regionCode: string;
  categories: Array<{ id: string; title: string; assignable: boolean }>;
  error?: string;
}> {
  const region = (regionCode || "US").trim().toUpperCase().slice(0, 2) || "US";
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("youtube", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    return { ok: true, source: "fallback", regionCode: region, categories: [...CURATED_YOUTUBE_CATEGORIES] };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.youtube).replace(/\/+$/, "");
  const call = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(`${apiBase}/youtube/v3/videoCategories?part=snippet&regionCode=${encodeURIComponent(region)}`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );
  if (!call.ok) {
    return {
      ok: true,
      source: "fallback",
      regionCode: region,
      categories: [...CURATED_YOUTUBE_CATEGORIES],
      error: call.error.message,
    };
  }
  const items = Array.isArray(call.data.items) ? (call.data.items as Array<Record<string, unknown>>) : [];
  const parsed = items
    .map((item) => {
      const snippet = (item.snippet ?? {}) as Record<string, unknown>;
      return {
        id: typeof item.id === "string" ? item.id : "",
        title: typeof snippet.title === "string" ? snippet.title : "",
        assignable: snippet.assignable === true,
      };
    })
    .filter((c) => Boolean(c.id && c.title && c.assignable));
  if (parsed.length === 0) {
    return { ok: true, source: "fallback", regionCode: region, categories: [...CURATED_YOUTUBE_CATEGORIES] };
  }
  return { ok: true, source: "official_api", regionCode: region, categories: parsed };
}

export async function getTikTokCreatorInfo(
  opts?: ApiCallOptions,
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<TikTokCreatorInfo> {
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("tiktok", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    const error = classifyPlatformError(401, "TikTok official API is not configured.");
    return {
      ok: false,
      privacyLevelOptions: [],
      maxVideoPostDurationSec: 600,
      commentDisabled: false,
      duetDisabled: false,
      stitchDisabled: false,
      code: "OFFICIAL_API_NOT_CONFIGURED",
      errmsg: error.message,
      error,
    };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.tiktok).replace(/\/+$/, "");
  const call = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(`${apiBase}/v2/post/publish/creator_info/query/`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json; charset=UTF-8",
      },
      body: "{}",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );
  if (!call.ok) {
    return {
      ok: false,
      privacyLevelOptions: [],
      maxVideoPostDurationSec: 600,
      commentDisabled: false,
      duetDisabled: false,
      stitchDisabled: false,
      code: "TIKTOK_CREATOR_INFO_FAILED",
      errmsg: call.error.message,
      error: call.error,
    };
  }
  const errObj = call.data.error as Record<string, unknown> | undefined;
  if (errObj && typeof errObj.code === "string" && errObj.code !== "ok" && errObj.code !== "") {
    const error = classifyPlatformError(400, call.data);
    return {
      ok: false,
      privacyLevelOptions: [],
      maxVideoPostDurationSec: 600,
      commentDisabled: false,
      duetDisabled: false,
      stitchDisabled: false,
      code: errObj.code,
      errmsg: error.message,
      error,
    };
  }
  const d = (call.data.data && typeof call.data.data === "object" ? call.data.data : call.data) as Record<
    string,
    unknown
  >;
  const privacyLevelOptions = Array.isArray(d.privacy_level_options)
    ? d.privacy_level_options.filter((v): v is string => typeof v === "string")
    : ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"];
  return {
    ok: true,
    ...(typeof d.creator_username === "string" ? { creatorUsername: d.creator_username } : {}),
    ...(typeof d.creator_nickname === "string" ? { creatorNickname: d.creator_nickname } : {}),
    privacyLevelOptions,
    maxVideoPostDurationSec: toNumberOpt(d.max_video_post_duration_sec) ?? 600,
    commentDisabled: d.comment_disabled === true,
    duetDisabled: d.duet_disabled === true,
    stitchDisabled: d.stitch_disabled === true,
  };
}

export async function checkInstagramPublishingLimit(
  opts?: ApiCallOptions & { igUserId?: string },
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<{
  ok: boolean;
  quotaUsage: number;
  quotaTotal: number;
  exceeded: boolean;
  error?: ClassifiedPlatformError;
}> {
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("instagram", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    return {
      ok: false,
      quotaUsage: 0,
      quotaTotal: 25,
      exceeded: false,
      error: classifyPlatformError(401, "Instagram official API is not configured."),
    };
  }
  const igUserId = opts?.igUserId || cfg.igUserId;
  if (!igUserId) {
    return {
      ok: false,
      quotaUsage: 0,
      quotaTotal: 25,
      exceeded: false,
      error: classifyPlatformError(400, "Instagram igUserId is required."),
    };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.instagram).replace(/\/+$/, "");
  const call = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(`${apiBase}/v21.0/${encodeURIComponent(igUserId)}/content_publishing_limit?fields=quota_usage,config`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );
  if (!call.ok) {
    return { ok: false, quotaUsage: 0, quotaTotal: 25, exceeded: false, error: call.error };
  }
  const row = (Array.isArray(call.data.data) ? call.data.data[0] : call.data) as Record<string, unknown> | undefined;
  const quotaUsage = toNumberOpt(row?.quota_usage) ?? 0;
  const configObj = (row?.config && typeof row.config === "object" ? row.config : {}) as Record<string, unknown>;
  const quotaTotal = toNumberOpt(configObj.quota_total) ?? 25;
  return {
    ok: true,
    quotaUsage,
    quotaTotal,
    exceeded: quotaTotal > 0 && quotaUsage >= quotaTotal,
  };
}

export async function searchThreadsLocations(
  query: string,
  opts?: ApiCallOptions,
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<{
  ok: boolean;
  query: string;
  locations: ThreadsLocationResult[];
  error?: ClassifiedPlatformError;
}> {
  const cleanQuery = (query || "").trim();
  if (!cleanQuery) {
    return { ok: true, query: "", locations: [] };
  }
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("threads", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    return {
      ok: false,
      query: cleanQuery,
      locations: [],
      error: classifyPlatformError(401, "Threads official API is not configured."),
    };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.threads).replace(/\/+$/, "");
  const call = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(`${apiBase}/v1.0/location_search?q=${encodeURIComponent(cleanQuery)}&fields=id,name,address,city,country`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );
  if (!call.ok) {
    return { ok: false, query: cleanQuery, locations: [], error: call.error };
  }
  const rows = Array.isArray(call.data.data) ? (call.data.data as Array<Record<string, unknown>>) : [];
  const locations: ThreadsLocationResult[] = rows
    .map((r) => ({
      id: typeof r.id === "string" ? r.id : "",
      name: typeof r.name === "string" ? r.name : "",
      ...(typeof r.address === "string" ? { address: r.address } : {}),
      ...(typeof r.city === "string" ? { city: r.city } : {}),
      ...(typeof r.country === "string" ? { country: r.country } : {}),
    }))
    .filter((l) => Boolean(l.id && l.name));
  return { ok: true, query: cleanQuery, locations };
}

export async function listPinterestBoards(
  opts?: ApiCallOptions,
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<{ ok: boolean; boards: PinterestBoard[]; error?: ClassifiedPlatformError }> {
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("pinterest", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    return {
      ok: false,
      boards: [],
      error: classifyPlatformError(401, "Pinterest official API is not configured."),
    };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.pinterest).replace(/\/+$/, "");
  const call = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(`${apiBase}/v5/boards?page_size=100`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );
  if (!call.ok) {
    return { ok: false, boards: [], error: call.error };
  }
  const items = Array.isArray(call.data.items) ? (call.data.items as Array<Record<string, unknown>>) : [];
  const boards: PinterestBoard[] = items
    .map((b) => {
      const privacyRaw = typeof b.privacy === "string" ? b.privacy.toUpperCase() : "PUBLIC";
      const privacy: PinterestBoard["privacy"] =
        privacyRaw === "SECRET" || privacyRaw === "PROTECTED" ? privacyRaw : "PUBLIC";
      const pinCount = toNumberOpt(b.pin_count);
      return {
        id: typeof b.id === "string" ? b.id : "",
        name: typeof b.name === "string" ? b.name : "",
        privacy,
        ...(typeof b.description === "string" ? { description: b.description } : {}),
        ...(pinCount !== undefined ? { pinCount } : {}),
      };
    })
    .filter((b) => Boolean(b.id && b.name));
  return { ok: true, boards };
}

export async function createPinterestBoard(
  name: string,
  privacy: "PUBLIC" | "PROTECTED" | "SECRET" = "PUBLIC",
  opts?: ApiCallOptions & { description?: string },
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<{ ok: boolean; board?: PinterestBoard; error?: ClassifiedPlatformError }> {
  const cleanName = (name || "").trim();
  if (!cleanName) {
    return { ok: false, error: classifyPlatformError(400, "Board name is required.") };
  }
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("pinterest", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    return { ok: false, error: classifyPlatformError(401, "Pinterest official API is not configured.") };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.pinterest).replace(/\/+$/, "");
  const cleanPrivacy = privacy === "SECRET" || privacy === "PROTECTED" ? privacy : "PUBLIC";
  const call = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(`${apiBase}/v5/boards`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        name: cleanName.slice(0, 180),
        privacy: cleanPrivacy,
        ...(opts?.description?.trim() ? { description: opts.description.trim().slice(0, 500) } : {}),
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );
  if (!call.ok) {
    return { ok: false, error: call.error };
  }
  const id = typeof call.data.id === "string" ? call.data.id : "";
  if (!id) {
    return { ok: false, error: classifyPlatformError(500, "Pinterest board response missing id.") };
  }
  return {
    ok: true,
    board: {
      id,
      name: typeof call.data.name === "string" ? call.data.name : cleanName,
      privacy: cleanPrivacy,
      ...(typeof call.data.description === "string" ? { description: call.data.description } : {}),
    },
  };
}

export async function updatePinterestPin(
  pinId: string,
  patch: {
    title?: string;
    description?: string;
    link?: string;
    altText?: string;
    boardId?: string;
  },
  opts?: ApiCallOptions,
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<
  | { ok: true; provider: "pinterest"; pinId: string; url: string; updatedFields: string[] }
  | { ok: false; provider: "pinterest"; code: string; errmsg: string; error: ClassifiedPlatformError }
> {
  const cleanId = extractOfficialTargetId("pinterest", pinId) || pinId.trim();
  if (!cleanId) {
    const error = classifyPlatformError(400, "pinId is required.");
    return { ok: false, provider: "pinterest", code: "PINTEREST_PIN_ID_REQUIRED", errmsg: error.message, error };
  }
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("pinterest", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    const error = classifyPlatformError(401, "Pinterest official API is not configured.");
    return { ok: false, provider: "pinterest", code: "OFFICIAL_API_NOT_CONFIGURED", errmsg: error.message, error };
  }
  const payload: Record<string, unknown> = {};
  const updatedFields: string[] = [];
  if (typeof patch.title === "string") {
    payload.title = patch.title.trim().slice(0, 100);
    updatedFields.push("title");
  }
  if (typeof patch.description === "string") {
    payload.description = patch.description.trim().slice(0, 500);
    updatedFields.push("description");
  }
  if (typeof patch.link === "string") {
    payload.link = patch.link.trim();
    updatedFields.push("link");
  }
  if (typeof patch.altText === "string") {
    payload.alt_text = patch.altText.trim().slice(0, 500);
    updatedFields.push("altText");
  }
  if (typeof patch.boardId === "string" && patch.boardId.trim()) {
    payload.board_id = patch.boardId.trim();
    updatedFields.push("boardId");
  }
  if (updatedFields.length === 0) {
    const error = classifyPlatformError(400, "No Pin fields provided to update.");
    return { ok: false, provider: "pinterest", code: "NO_CHANGES", errmsg: error.message, error };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.pinterest).replace(/\/+$/, "");
  const call = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(`${apiBase}/v5/pins/${encodeURIComponent(cleanId)}`, {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );
  if (!call.ok) {
    return {
      ok: false,
      provider: "pinterest",
      code: "PINTEREST_UPDATE_FAILED",
      errmsg: call.error.message,
      error: call.error,
    };
  }
  return {
    ok: true,
    provider: "pinterest",
    pinId: cleanId,
    url: `https://www.pinterest.com/pin/${cleanId}/`,
    updatedFields,
  };
}

// ---------- Account & Work Metrics Fetchers (All 8 Official APIs) ----------

export async function fetchYouTubeAccountMetrics(
  opts?: ApiCallOptions,
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<OfficialAccountMetrics> {
  const fetchedAt = new Date().toISOString();
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("youtube", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    return {
      ok: false,
      provider: "youtube",
      fetchedAt,
      error: classifyPlatformError(401, "YouTube official API is not configured."),
    };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.youtube).replace(/\/+$/, "");
  const call = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(`${apiBase}/youtube/v3/channels?part=snippet,statistics&mine=true`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );
  if (!call.ok) return { ok: false, provider: "youtube", fetchedAt, error: call.error };
  const first = (Array.isArray(call.data.items) ? call.data.items[0] : undefined) as
    | Record<string, unknown>
    | undefined;
  const snippet = (first?.snippet ?? {}) as Record<string, unknown>;
  const stats = (first?.statistics ?? {}) as Record<string, unknown>;
  return {
    ok: true,
    provider: "youtube",
    accountId: typeof first?.id === "string" ? first.id : cfg.id,
    displayName: typeof snippet.title === "string" ? snippet.title : cfg.channelTitle,
    username: typeof snippet.customUrl === "string" ? snippet.customUrl : undefined,
    followers: toNumberOpt(stats.subscriberCount),
    postsCount: toNumberOpt(stats.videoCount),
    viewsTotal: toNumberOpt(stats.viewCount),
    fetchedAt,
    raw: call.data,
  };
}

export async function fetchYouTubeWorkMetrics(
  videoId: string,
  opts?: ApiCallOptions,
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<OfficialWorkMetrics> {
  const fetchedAt = new Date().toISOString();
  const cleanId = extractOfficialTargetId("youtube", videoId) || videoId.trim();
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("youtube", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    return {
      ok: false,
      provider: "youtube",
      workId: cleanId,
      fetchedAt,
      error: classifyPlatformError(401, "YouTube official API is not configured."),
    };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.youtube).replace(/\/+$/, "");
  const call = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(`${apiBase}/youtube/v3/videos?part=statistics,snippet&id=${encodeURIComponent(cleanId)}`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );
  if (!call.ok) return { ok: false, provider: "youtube", workId: cleanId, fetchedAt, error: call.error };
  const first = (Array.isArray(call.data.items) ? call.data.items[0] : undefined) as
    | Record<string, unknown>
    | undefined;
  const stats = (first?.statistics ?? {}) as Record<string, unknown>;
  return {
    ok: true,
    provider: "youtube",
    workId: cleanId,
    url: `https://youtu.be/${cleanId}`,
    views: toNumberOpt(stats.viewCount),
    likes: toNumberOpt(stats.likeCount),
    comments: toNumberOpt(stats.commentCount),
    saves: toNumberOpt(stats.favoriteCount),
    fetchedAt,
    raw: call.data,
  };
}

export async function fetchXAccountMetrics(
  opts?: ApiCallOptions,
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<OfficialAccountMetrics> {
  const fetchedAt = new Date().toISOString();
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("x", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    return {
      ok: false,
      provider: "x",
      fetchedAt,
      error: classifyPlatformError(401, "X official API is not configured."),
    };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.x).replace(/\/+$/, "");
  const call = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(`${apiBase}/2/users/me?user.fields=public_metrics,username,name`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );
  if (!call.ok) return { ok: false, provider: "x", fetchedAt, error: call.error };
  const user = (call.data.data && typeof call.data.data === "object" ? call.data.data : call.data) as Record<
    string,
    unknown
  >;
  const pm = (user.public_metrics ?? {}) as Record<string, unknown>;
  return {
    ok: true,
    provider: "x",
    accountId: typeof user.id === "string" ? user.id : cfg.id,
    username: typeof user.username === "string" ? user.username : cfg.username,
    displayName: typeof user.name === "string" ? user.name : undefined,
    followers: toNumberOpt(pm.followers_count),
    following: toNumberOpt(pm.following_count),
    postsCount: toNumberOpt(pm.tweet_count),
    likesTotal: toNumberOpt(pm.like_count),
    fetchedAt,
    raw: call.data,
  };
}

export async function fetchXWorkMetrics(
  tweetId: string,
  opts?: ApiCallOptions,
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<OfficialWorkMetrics> {
  const fetchedAt = new Date().toISOString();
  const cleanId = extractOfficialTargetId("x", tweetId) || tweetId.trim();
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("x", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    return {
      ok: false,
      provider: "x",
      workId: cleanId,
      fetchedAt,
      error: classifyPlatformError(401, "X official API is not configured."),
    };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.x).replace(/\/+$/, "");
  const call = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(`${apiBase}/2/tweets/${encodeURIComponent(cleanId)}?tweet.fields=public_metrics`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );
  if (!call.ok) return { ok: false, provider: "x", workId: cleanId, fetchedAt, error: call.error };
  const tweet = (call.data.data && typeof call.data.data === "object" ? call.data.data : call.data) as Record<
    string,
    unknown
  >;
  const pm = (tweet.public_metrics ?? {}) as Record<string, unknown>;
  return {
    ok: true,
    provider: "x",
    workId: cleanId,
    url: `https://x.com/i/web/status/${cleanId}`,
    impressions: toNumberOpt(pm.impression_count),
    views: toNumberOpt(pm.impression_count),
    likes: toNumberOpt(pm.like_count),
    comments: toNumberOpt(pm.reply_count),
    shares: (toNumberOpt(pm.retweet_count) ?? 0) + (toNumberOpt(pm.quote_count) ?? 0),
    saves: toNumberOpt(pm.bookmark_count),
    fetchedAt,
    raw: call.data,
  };
}

export async function fetchLinkedInWorkMetrics(
  postUrn: string,
  opts?: ApiCallOptions,
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<OfficialWorkMetrics> {
  const fetchedAt = new Date().toISOString();
  const cleanUrn = extractOfficialTargetId("linkedin", postUrn) || postUrn.trim();
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("linkedin", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    return {
      ok: false,
      provider: "linkedin",
      workId: cleanUrn,
      fetchedAt,
      error: classifyPlatformError(401, "LinkedIn official API is not configured."),
    };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.linkedin).replace(/\/+$/, "");
  const call = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(`${apiBase}/v2/socialActions/${encodeURIComponent(cleanUrn)}`, {
      method: "GET",
      headers: {
        authorization: `Bearer ${token}`,
        "X-Restli-Protocol-Version": "2.0.0",
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );
  if (!call.ok) return { ok: false, provider: "linkedin", workId: cleanUrn, fetchedAt, error: call.error };
  const likesSummary = (call.data.likesSummary ?? {}) as Record<string, unknown>;
  const commentsSummary = (call.data.commentsSummary ?? {}) as Record<string, unknown>;
  return {
    ok: true,
    provider: "linkedin",
    workId: cleanUrn,
    url: `https://www.linkedin.com/feed/update/${encodeURIComponent(cleanUrn)}`,
    likes: toNumberOpt(likesSummary.totalLikes),
    comments:
      toNumberOpt(commentsSummary.totalFirstLevelComments) ?? toNumberOpt(commentsSummary.aggregatedTotalComments),
    fetchedAt,
    raw: call.data,
  };
}

export async function fetchTikTokAccountMetrics(
  opts?: ApiCallOptions,
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<OfficialAccountMetrics> {
  const fetchedAt = new Date().toISOString();
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("tiktok", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    return {
      ok: false,
      provider: "tiktok",
      fetchedAt,
      error: classifyPlatformError(401, "TikTok official API is not configured."),
    };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.tiktok).replace(/\/+$/, "");
  const call = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(
      `${apiBase}/v2/user/info/?fields=open_id,display_name,username,follower_count,following_count,likes_count,video_count`,
      {
        method: "GET",
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    ),
  );
  if (!call.ok) return { ok: false, provider: "tiktok", fetchedAt, error: call.error };
  const inner = (call.data.data && typeof call.data.data === "object" ? call.data.data : call.data) as Record<
    string,
    unknown
  >;
  const user = (inner.user && typeof inner.user === "object" ? inner.user : inner) as Record<string, unknown>;
  return {
    ok: true,
    provider: "tiktok",
    accountId: typeof user.open_id === "string" ? user.open_id : cfg.openId || cfg.id,
    username: typeof user.username === "string" ? user.username : cfg.username,
    displayName: typeof user.display_name === "string" ? user.display_name : undefined,
    followers: toNumberOpt(user.follower_count),
    following: toNumberOpt(user.following_count),
    likesTotal: toNumberOpt(user.likes_count),
    postsCount: toNumberOpt(user.video_count),
    fetchedAt,
    raw: call.data,
  };
}

export async function fetchTikTokWorkMetrics(
  videoId: string,
  opts?: ApiCallOptions,
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<OfficialWorkMetrics> {
  const fetchedAt = new Date().toISOString();
  const cleanId = extractOfficialTargetId("tiktok", videoId) || videoId.trim();
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("tiktok", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    return {
      ok: false,
      provider: "tiktok",
      workId: cleanId,
      fetchedAt,
      error: classifyPlatformError(401, "TikTok official API is not configured."),
    };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.tiktok).replace(/\/+$/, "");
  const call = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(`${apiBase}/v2/video/query/?fields=id,share_url,view_count,like_count,comment_count,share_count`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ filters: { video_ids: [cleanId] } }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );
  if (!call.ok) return { ok: false, provider: "tiktok", workId: cleanId, fetchedAt, error: call.error };
  const inner = (call.data.data && typeof call.data.data === "object" ? call.data.data : call.data) as Record<
    string,
    unknown
  >;
  const videos = Array.isArray(inner.videos) ? (inner.videos as Array<Record<string, unknown>>) : [];
  const item = videos[0] ?? {};
  return {
    ok: true,
    provider: "tiktok",
    workId: cleanId,
    url: typeof item.share_url === "string" ? item.share_url : undefined,
    views: toNumberOpt(item.view_count),
    likes: toNumberOpt(item.like_count),
    comments: toNumberOpt(item.comment_count),
    shares: toNumberOpt(item.share_count),
    fetchedAt,
    raw: call.data,
  };
}

export async function fetchInstagramAccountMetrics(
  opts?: ApiCallOptions & { igUserId?: string },
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<OfficialAccountMetrics> {
  const fetchedAt = new Date().toISOString();
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("instagram", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    return {
      ok: false,
      provider: "instagram",
      fetchedAt,
      error: classifyPlatformError(401, "Instagram official API is not configured."),
    };
  }
  const igUserId = opts?.igUserId || cfg.igUserId;
  if (!igUserId) {
    return {
      ok: false,
      provider: "instagram",
      fetchedAt,
      error: classifyPlatformError(400, "Instagram igUserId is missing."),
    };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.instagram).replace(/\/+$/, "");
  const call = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(
      `${apiBase}/v21.0/${encodeURIComponent(igUserId)}?fields=id,username,name,followers_count,follows_count,media_count`,
      {
        method: "GET",
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    ),
  );
  if (!call.ok) return { ok: false, provider: "instagram", fetchedAt, error: call.error };
  return {
    ok: true,
    provider: "instagram",
    accountId: typeof call.data.id === "string" ? call.data.id : igUserId,
    username: typeof call.data.username === "string" ? call.data.username : cfg.username,
    displayName: typeof call.data.name === "string" ? call.data.name : undefined,
    followers: toNumberOpt(call.data.followers_count),
    following: toNumberOpt(call.data.follows_count),
    postsCount: toNumberOpt(call.data.media_count),
    fetchedAt,
    raw: call.data,
  };
}

export async function fetchInstagramWorkMetrics(
  mediaId: string,
  opts?: ApiCallOptions,
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<OfficialWorkMetrics> {
  const fetchedAt = new Date().toISOString();
  const cleanId = extractOfficialTargetId("instagram", mediaId) || mediaId.trim();
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("instagram", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    return {
      ok: false,
      provider: "instagram",
      workId: cleanId,
      fetchedAt,
      error: classifyPlatformError(401, "Instagram official API is not configured."),
    };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.instagram).replace(/\/+$/, "");
  const baseCall = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(`${apiBase}/v21.0/${encodeURIComponent(cleanId)}?fields=id,permalink,like_count,comments_count`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );
  if (!baseCall.ok) return { ok: false, provider: "instagram", workId: cleanId, fetchedAt, error: baseCall.error };

  let impressions: number | undefined;
  let reach: number | undefined;
  let saves: number | undefined;
  let shares: number | undefined;
  let views: number | undefined;

  const insCall = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(`${apiBase}/v21.0/${encodeURIComponent(cleanId)}/insights?metric=impressions,reach,saved,shares,plays`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );
  if (insCall.ok && Array.isArray(insCall.data.data)) {
    for (const metric of insCall.data.data as Array<Record<string, unknown>>) {
      const name = typeof metric.name === "string" ? metric.name : "";
      const values = Array.isArray(metric.values) ? (metric.values as Array<Record<string, unknown>>) : [];
      const val = toNumberOpt(values[0]?.value);
      if (name === "impressions") impressions = val;
      else if (name === "reach") reach = val;
      else if (name === "saved") saves = val;
      else if (name === "shares") shares = val;
      else if (name === "plays" || name === "views") views = val;
    }
  }

  return {
    ok: true,
    provider: "instagram",
    workId: cleanId,
    url: typeof baseCall.data.permalink === "string" ? baseCall.data.permalink : undefined,
    views: views ?? impressions,
    impressions,
    reach,
    likes: toNumberOpt(baseCall.data.like_count),
    comments: toNumberOpt(baseCall.data.comments_count),
    saves,
    shares,
    fetchedAt,
    raw: baseCall.data,
  };
}

export async function fetchThreadsAccountMetrics(
  opts?: ApiCallOptions & { threadsUserId?: string },
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<OfficialAccountMetrics> {
  const fetchedAt = new Date().toISOString();
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("threads", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    return {
      ok: false,
      provider: "threads",
      fetchedAt,
      error: classifyPlatformError(401, "Threads official API is not configured."),
    };
  }
  const userId = opts?.threadsUserId || cfg.threadsUserId || "me";
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.threads).replace(/\/+$/, "");
  const call = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(
      `${apiBase}/v1.0/${encodeURIComponent(userId)}/threads_insights?metric=views,likes,replies,reposts,quotes,followers_count`,
      {
        method: "GET",
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    ),
  );
  if (!call.ok) return { ok: false, provider: "threads", fetchedAt, error: call.error };
  let followers: number | undefined;
  let viewsTotal: number | undefined;
  let likesTotal: number | undefined;
  if (Array.isArray(call.data.data)) {
    for (const metric of call.data.data as Array<Record<string, unknown>>) {
      const name = typeof metric.name === "string" ? metric.name : "";
      const totalValue = (metric.total_value ?? {}) as Record<string, unknown>;
      const values = Array.isArray(metric.values) ? (metric.values as Array<Record<string, unknown>>) : [];
      const val = toNumberOpt(totalValue.value) ?? toNumberOpt(values[0]?.value);
      if (name === "followers_count") followers = val;
      else if (name === "views") viewsTotal = val;
      else if (name === "likes") likesTotal = val;
    }
  }
  return {
    ok: true,
    provider: "threads",
    accountId: userId,
    username: cfg.username,
    followers,
    viewsTotal,
    likesTotal,
    fetchedAt,
    raw: call.data,
  };
}

export async function fetchThreadsWorkMetrics(
  postId: string,
  opts?: ApiCallOptions,
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<OfficialWorkMetrics> {
  const fetchedAt = new Date().toISOString();
  const cleanId = extractOfficialTargetId("threads", postId) || postId.trim();
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("threads", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    return {
      ok: false,
      provider: "threads",
      workId: cleanId,
      fetchedAt,
      error: classifyPlatformError(401, "Threads official API is not configured."),
    };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.threads).replace(/\/+$/, "");
  const call = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(`${apiBase}/v1.0/${encodeURIComponent(cleanId)}/insights?metric=views,likes,replies,reposts,quotes`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );
  if (!call.ok) return { ok: false, provider: "threads", workId: cleanId, fetchedAt, error: call.error };
  let views: number | undefined;
  let likes: number | undefined;
  let comments: number | undefined;
  let shares = 0;
  let hasShares = false;
  if (Array.isArray(call.data.data)) {
    for (const metric of call.data.data as Array<Record<string, unknown>>) {
      const name = typeof metric.name === "string" ? metric.name : "";
      const values = Array.isArray(metric.values) ? (metric.values as Array<Record<string, unknown>>) : [];
      const val = toNumberOpt(values[0]?.value);
      if (name === "views") views = val;
      else if (name === "likes") likes = val;
      else if (name === "replies") comments = val;
      else if (name === "reposts" || name === "quotes") {
        if (val !== undefined) {
          shares += val;
          hasShares = true;
        }
      }
    }
  }
  return {
    ok: true,
    provider: "threads",
    workId: cleanId,
    views,
    likes,
    comments,
    ...(hasShares ? { shares } : {}),
    fetchedAt,
    raw: call.data,
  };
}

export async function fetchPinterestAccountMetrics(
  opts?: ApiCallOptions,
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<OfficialAccountMetrics> {
  const fetchedAt = new Date().toISOString();
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("pinterest", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    return {
      ok: false,
      provider: "pinterest",
      fetchedAt,
      error: classifyPlatformError(401, "Pinterest official API is not configured."),
    };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.pinterest).replace(/\/+$/, "");
  const call = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(`${apiBase}/v5/user_account`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );
  if (!call.ok) return { ok: false, provider: "pinterest", fetchedAt, error: call.error };
  return {
    ok: true,
    provider: "pinterest",
    accountId: typeof call.data.id === "string" ? call.data.id : cfg.id,
    username: typeof call.data.username === "string" ? call.data.username : cfg.username,
    displayName: typeof call.data.business_name === "string" ? call.data.business_name : undefined,
    followers: toNumberOpt(call.data.follower_count),
    following: toNumberOpt(call.data.following_count),
    postsCount: toNumberOpt(call.data.pin_count),
    viewsTotal: toNumberOpt(call.data.monthly_views),
    fetchedAt,
    raw: call.data,
  };
}

export async function fetchPinterestWorkMetrics(
  pinId: string,
  opts?: ApiCallOptions & { startDate?: string; endDate?: string },
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<OfficialWorkMetrics> {
  const fetchedAt = new Date().toISOString();
  const cleanId = extractOfficialTargetId("pinterest", pinId) || pinId.trim();
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("pinterest", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    return {
      ok: false,
      provider: "pinterest",
      workId: cleanId,
      fetchedAt,
      error: classifyPlatformError(401, "Pinterest official API is not configured."),
    };
  }
  const endDate = opts?.endDate || new Date().toISOString().slice(0, 10);
  const startDate = opts?.startDate || new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.pinterest).replace(/\/+$/, "");
  const call = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(
      `${apiBase}/v5/pins/${encodeURIComponent(cleanId)}/analytics?start_date=${encodeURIComponent(startDate)}&end_date=${encodeURIComponent(endDate)}&metric_types=IMPRESSION,SAVE,PIN_CLICK,OUTBOUND_CLICK`,
      {
        method: "GET",
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    ),
  );
  if (!call.ok) return { ok: false, provider: "pinterest", workId: cleanId, fetchedAt, error: call.error };
  const allObj = (call.data.all && typeof call.data.all === "object" ? call.data.all : call.data) as Record<
    string,
    unknown
  >;
  const summary = (
    allObj.summary_metrics && typeof allObj.summary_metrics === "object" ? allObj.summary_metrics : allObj
  ) as Record<string, unknown>;
  const impressions = toNumberOpt(summary.IMPRESSION);
  const saves = toNumberOpt(summary.SAVE);
  const clicks = (toNumberOpt(summary.PIN_CLICK) ?? 0) + (toNumberOpt(summary.OUTBOUND_CLICK) ?? 0);
  return {
    ok: true,
    provider: "pinterest",
    workId: cleanId,
    url: `https://www.pinterest.com/pin/${cleanId}/`,
    impressions,
    views: impressions,
    saves,
    ...(summary.PIN_CLICK !== undefined || summary.OUTBOUND_CLICK !== undefined ? { clicks } : {}),
    fetchedAt,
    raw: call.data,
  };
}

export async function fetchFacebookAccountMetrics(
  opts?: ApiCallOptions & { pageId?: string },
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<OfficialAccountMetrics> {
  const fetchedAt = new Date().toISOString();
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("facebook", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    return {
      ok: false,
      provider: "facebook",
      fetchedAt,
      error: classifyPlatformError(401, "Facebook official API is not configured."),
    };
  }
  const pageId = opts?.pageId || cfg.pageId;
  if (!pageId) {
    return {
      ok: false,
      provider: "facebook",
      fetchedAt,
      error: classifyPlatformError(400, "Facebook Page ID is missing. Configure a Facebook Page ID first."),
    };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.facebook).replace(/\/+$/, "");
  const call = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(`${apiBase}/v21.0/${encodeURIComponent(pageId)}?fields=id,name,followers_count,fan_count`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );
  if (!call.ok) return { ok: false, provider: "facebook", fetchedAt, error: call.error };
  return {
    ok: true,
    provider: "facebook",
    accountId: typeof call.data.id === "string" ? call.data.id : pageId,
    displayName: typeof call.data.name === "string" ? call.data.name : cfg.pageName,
    followers: toNumberOpt(call.data.followers_count) ?? toNumberOpt(call.data.fan_count),
    likesTotal: toNumberOpt(call.data.fan_count),
    fetchedAt,
    raw: call.data,
  };
}

export async function fetchFacebookWorkMetrics(
  postId: string,
  opts?: ApiCallOptions,
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<OfficialWorkMetrics> {
  const fetchedAt = new Date().toISOString();
  const cleanId = extractOfficialTargetId("facebook", postId) || postId.trim();
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("facebook", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    return {
      ok: false,
      provider: "facebook",
      workId: cleanId,
      fetchedAt,
      error: classifyPlatformError(401, "Facebook official API is not configured."),
    };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.facebook).replace(/\/+$/, "");
  const call = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(
      `${apiBase}/v21.0/${encodeURIComponent(cleanId)}?fields=id,permalink_url,shares,likes.summary(true),comments.summary(true)`,
      {
        method: "GET",
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    ),
  );
  if (!call.ok) return { ok: false, provider: "facebook", workId: cleanId, fetchedAt, error: call.error };
  const sharesObj = (call.data.shares ?? {}) as Record<string, unknown>;
  const likesObj = (call.data.likes ?? {}) as Record<string, unknown>;
  const likesSum = (likesObj.summary ?? {}) as Record<string, unknown>;
  const commentsObj = (call.data.comments ?? {}) as Record<string, unknown>;
  const commentsSum = (commentsObj.summary ?? {}) as Record<string, unknown>;
  return {
    ok: true,
    provider: "facebook",
    workId: cleanId,
    url: typeof call.data.permalink_url === "string" ? call.data.permalink_url : undefined,
    likes: toNumberOpt(likesSum.total_count),
    comments: toNumberOpt(commentsSum.total_count),
    shares: toNumberOpt(sharesObj.count),
    fetchedAt,
    raw: call.data,
  };
}

export function buildRedditUserAgent(cfg?: Pick<OfficialApiConnectorConfig, "userAgent" | "username"> | null): string {
  if (cfg?.userAgent?.trim()) return cfg.userAgent.trim();
  const user = (cfg?.username || "local-owner").replace(/^\/?u\//i, "").trim() || "local-owner";
  return `web:postpilot-byo:1.1.4 (by /u/${user})`;
}

export interface RedditSubredditPreflightResult {
  ok: boolean;
  subreddit: string;
  rules: Array<{ shortName: string; description: string; kind: string }>;
  requirements: Record<string, unknown>;
  flairs: Array<{ id: string; text: string; textEditable?: boolean }>;
  flairRequired: boolean;
  error?: ClassifiedPlatformError;
  fallbackToBrowser?: boolean;
}

export async function fetchRedditSubredditPreflight(
  subreddit: string,
  opts?: ApiCallOptions,
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<RedditSubredditPreflightResult> {
  const cleanSub = (subreddit || "")
    .trim()
    .replace(/^https?:\/\/(?:www\.|old\.|new\.)?reddit\.com\/r\//i, "")
    .replace(/^\/?r\//i, "")
    .replace(/\/.*$/, "")
    .trim();
  if (!cleanSub) {
    return {
      ok: false,
      subreddit: "",
      rules: [],
      requirements: {},
      flairs: [],
      flairRequired: false,
      error: classifyPlatformError(400, "Subreddit name is required."),
      fallbackToBrowser: false,
    };
  }
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("reddit", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    return {
      ok: false,
      subreddit: cleanSub,
      rules: [],
      requirements: {},
      flairs: [],
      flairRequired: false,
      error: classifyPlatformError(401, "Reddit BYO OAuth2 API is not configured."),
      fallbackToBrowser: false,
    };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.reddit).replace(/\/+$/, "");
  const ua = buildRedditUserAgent(cfg);

  const [rulesCall, reqCall, flairsCall] = await Promise.all([
    fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
      fetchFn(`${apiBase}/r/${encodeURIComponent(cleanSub)}/about/rules`, {
        method: "GET",
        headers: { authorization: `Bearer ${token}`, "user-agent": ua },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    ),
    fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
      fetchFn(`${apiBase}/r/${encodeURIComponent(cleanSub)}/api/post_requirements`, {
        method: "GET",
        headers: { authorization: `Bearer ${token}`, "user-agent": ua },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    ),
    fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
      fetchFn(`${apiBase}/r/${encodeURIComponent(cleanSub)}/api/link_flair_v2`, {
        method: "GET",
        headers: { authorization: `Bearer ${token}`, "user-agent": ua },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    ),
  ]);

  const firstFail = !rulesCall.ok ? rulesCall : !reqCall.ok ? reqCall : !flairsCall.ok ? flairsCall : null;
  if (firstFail && (firstFail.error.status === 429 || firstFail.error.status === 403)) {
    return {
      ok: false,
      subreddit: cleanSub,
      rules: [],
      requirements: {},
      flairs: [],
      flairRequired: false,
      error: { ...firstFail.error, fallbackToBrowser: false },
      fallbackToBrowser: false,
    };
  }

  const rulesRaw = rulesCall.ok && Array.isArray(rulesCall.data.rules) ? rulesCall.data.rules : [];
  const rules = (rulesRaw as Array<Record<string, unknown>>).map((r) => ({
    shortName: typeof r.short_name === "string" ? r.short_name : "",
    description: typeof r.description === "string" ? r.description : "",
    kind: typeof r.kind === "string" ? r.kind : "all",
  }));
  const requirements = reqCall.ok ? reqCall.data : {};
  const rawFlairData = flairsCall.ok
    ? Array.isArray(flairsCall.data)
      ? flairsCall.data
      : Array.isArray((flairsCall.data as Record<string, unknown>).items)
        ? (flairsCall.data as Record<string, unknown>).items
        : []
    : [];
  const flairs = (rawFlairData as Array<Record<string, unknown>>)
    .map((f) => ({
      id: typeof f.id === "string" ? f.id : "",
      text: typeof f.text === "string" ? f.text : "",
      ...(typeof f.text_editable === "boolean" ? { textEditable: f.text_editable } : {}),
    }))
    .filter((f) => Boolean(f.id || f.text));
  const flairRequired = Boolean(requirements.is_flair_required === true);

  if (firstFail) {
    return {
      ok: false,
      subreddit: cleanSub,
      rules,
      requirements,
      flairs,
      flairRequired,
      error: firstFail.error,
      fallbackToBrowser: firstFail.error.fallbackToBrowser,
    };
  }

  return {
    ok: true,
    subreddit: cleanSub,
    rules,
    requirements,
    flairs,
    flairRequired,
  };
}

export async function fetchRedditAccountMetrics(
  opts?: ApiCallOptions,
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<OfficialAccountMetrics> {
  const fetchedAt = new Date().toISOString();
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig("reddit", opts?.accountId));
  if (!cfg || !cfg.enabled) {
    return {
      ok: false,
      provider: "reddit",
      fetchedAt,
      error: classifyPlatformError(401, "Reddit BYO OAuth2 API is not configured."),
    };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES.reddit).replace(/\/+$/, "");
  const call = await fetchJsonWith401Retry(cfg, { tokenUrl: opts?.tokenUrl, fetchFn }, (token) =>
    fetchFn(`${apiBase}/api/v1/me`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}`, "user-agent": buildRedditUserAgent(cfg) },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );
  if (!call.ok) return { ok: false, provider: "reddit", fetchedAt, error: call.error };
  return {
    ok: true,
    provider: "reddit",
    accountId: typeof call.data.id === "string" ? call.data.id : cfg.id,
    displayName: typeof call.data.name === "string" ? `u/${call.data.name}` : cfg.username,
    username: typeof call.data.name === "string" ? call.data.name : cfg.username,
    likesTotal: toNumberOpt(call.data.total_karma),
    fetchedAt,
    raw: call.data,
  };
}

export async function fetchOfficialMetrics(input: {
  platform: string;
  workId?: string;
  accountId?: string;
  apiBaseUrl?: string;
  tokenUrl?: string;
  fetchFn?: typeof fetch;
}): Promise<OfficialMetricsResult> {
  const provider = normalizeProvider(input.platform) ?? resolveOfficialProviderForPlatform(input.platform);
  if (!provider) {
    return {
      ok: false,
      provider: null,
      kind: input.workId ? "work" : "account",
      error: classifyPlatformError(400, `Platform ${input.platform} does not have an Official API metrics connector.`),
    };
  }
  const opts: ApiCallOptions = {
    ...(input.accountId ? { accountId: input.accountId } : {}),
    ...(input.apiBaseUrl ? { apiBaseUrl: input.apiBaseUrl } : {}),
    ...(input.tokenUrl ? { tokenUrl: input.tokenUrl } : {}),
    ...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
  };

  if (input.workId?.trim()) {
    const wid = input.workId.trim();
    let work: OfficialWorkMetrics;
    switch (provider) {
      case "youtube":
        work = await fetchYouTubeWorkMetrics(wid, opts);
        break;
      case "x":
        work = await fetchXWorkMetrics(wid, opts);
        break;
      case "linkedin":
        work = await fetchLinkedInWorkMetrics(wid, opts);
        break;
      case "tiktok":
        work = await fetchTikTokWorkMetrics(wid, opts);
        break;
      case "instagram":
        work = await fetchInstagramWorkMetrics(wid, opts);
        break;
      case "threads":
        work = await fetchThreadsWorkMetrics(wid, opts);
        break;
      case "pinterest":
        work = await fetchPinterestWorkMetrics(wid, opts);
        break;
      case "facebook":
        work = await fetchFacebookWorkMetrics(wid, opts);
        break;
      case "reddit":
        work = {
          ok: false,
          provider: "reddit",
          workId: wid,
          fetchedAt: new Date().toISOString(),
          error: classifyPlatformError(
            400,
            "Reddit per-post OAuth2 metrics are read via /r/<sub>/comments/<id>.json or RSS; pass no workId for account karma.",
          ),
        };
        break;
    }
    return { ok: work.ok, provider, kind: "work", work, ...(work.error ? { error: work.error } : {}) };
  }

  let account: OfficialAccountMetrics;
  switch (provider) {
    case "youtube":
      account = await fetchYouTubeAccountMetrics(opts);
      break;
    case "x":
      account = await fetchXAccountMetrics(opts);
      break;
    case "tiktok":
      account = await fetchTikTokAccountMetrics(opts);
      break;
    case "instagram":
      account = await fetchInstagramAccountMetrics(opts);
      break;
    case "threads":
      account = await fetchThreadsAccountMetrics(opts);
      break;
    case "pinterest":
      account = await fetchPinterestAccountMetrics(opts);
      break;
    case "facebook":
      account = await fetchFacebookAccountMetrics(opts);
      break;
    case "reddit":
      account = await fetchRedditAccountMetrics(opts);
      break;
    case "linkedin":
      account = {
        ok: false,
        provider: "linkedin",
        fetchedAt: new Date().toISOString(),
        error: classifyPlatformError(
          400,
          "LinkedIn member follower metrics require organization scope; pass workId for post metrics.",
        ),
      };
      break;
  }
  return { ok: account.ok, provider, kind: "account", account, ...(account.error ? { error: account.error } : {}) };
}

// ---------- First-Comment / Reply API Execution ----------

export async function executeOfficialApiComment(
  params: OfficialApiCommentParams,
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<OfficialApiCommentReceipt> {
  const provider = params.provider;
  const text = (params.comment || "").trim();
  if (!text) {
    return { ok: false, provider, code: "EMPTY_COMMENT", errmsg: "Comment text is empty.", fallbackToBrowser: false };
  }
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig(provider, params.accountId));
  if (!cfg || !cfg.enabled) {
    return {
      ok: false,
      provider,
      code: "OFFICIAL_API_NOT_CONFIGURED",
      errmsg: `${provider} official API is not configured.`,
      fallbackToBrowser: shouldFallbackToBrowserForProvider(provider, undefined),
    };
  }
  const targetId = extractOfficialTargetId(provider, params.targetIdOrUrl);
  if (!targetId) {
    return {
      ok: false,
      provider,
      code: "OFFICIAL_API_INVALID_TARGET",
      errmsg: `Could not extract ${provider} post/video ID from target URL.`,
      fallbackToBrowser: shouldFallbackToBrowserForProvider(provider, cfg.fallbackToBrowser),
    };
  }
  const fetchFn = params.fetchFn ?? fetch;
  const apiBase = (params.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES[provider]).replace(/\/+$/, "");

  try {
    if (provider === "youtube") {
      const call = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
        fetchFn(`${apiBase}/youtube/v3/commentThreads?part=snippet`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            snippet: {
              videoId: targetId,
              topLevelComment: { snippet: { textOriginal: text } },
            },
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }),
      );
      const commentId = call.ok && typeof call.data.id === "string" ? call.data.id : "";
      if (!call.ok || !commentId) {
        return {
          ok: false,
          provider,
          code: "YOUTUBE_COMMENT_FAILED",
          errmsg: call.ok ? "YouTube comment missing id" : call.error.message,
          fallbackToBrowser: cfg.fallbackToBrowser !== false,
        };
      }
      return { ok: true, provider, commentId };
    }

    if (provider === "linkedin") {
      if (!cfg.authorUrn) {
        return {
          ok: false,
          provider,
          code: "LINKEDIN_AUTHOR_URN_MISSING",
          errmsg: "LinkedIn authorUrn is required for comment API.",
          fallbackToBrowser: shouldFallbackToBrowserForProvider(provider, cfg.fallbackToBrowser),
        };
      }
      const call = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
        fetchFn(`${apiBase}/v2/socialActions/${encodeURIComponent(targetId)}/comments`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            "X-Restli-Protocol-Version": "2.0.0",
          },
          body: JSON.stringify({
            actor: cfg.authorUrn,
            message: { text },
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }),
      );
      const commentId = call.ok
        ? (typeof call.data.id === "string" && call.data.id) ||
          (typeof call.data.$URN === "string" && call.data.$URN) ||
          call.res.headers.get("x-restli-id") ||
          ""
        : "";
      if (!call.ok || !commentId) {
        return {
          ok: false,
          provider,
          code: "LINKEDIN_COMMENT_FAILED",
          errmsg: call.ok ? "LinkedIn comment missing id" : call.error.message,
          fallbackToBrowser: shouldFallbackToBrowserForProvider(provider, cfg.fallbackToBrowser),
        };
      }
      return { ok: true, provider, commentId };
    }

    if (provider === "x") {
      const call = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
        fetchFn(`${apiBase}/2/tweets`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            text: text.slice(0, 280),
            reply: { in_reply_to_tweet_id: targetId },
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }),
      );
      const inner = (
        call.ok && call.data.data && typeof call.data.data === "object"
          ? (call.data.data as Record<string, unknown>)
          : call.data
      ) as Record<string, unknown>;
      const commentId = call.ok && typeof inner.id === "string" ? inner.id : "";
      if (!call.ok || !commentId) {
        return {
          ok: false,
          provider,
          code: "X_REPLY_FAILED",
          errmsg: call.ok ? "X reply missing id" : call.error.message,
          fallbackToBrowser: cfg.fallbackToBrowser !== false,
        };
      }
      return { ok: true, provider, commentId };
    }

    if (provider === "threads") {
      const userId = cfg.threadsUserId || "me";
      const createCall = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
        fetchFn(`${apiBase}/v1.0/${encodeURIComponent(userId)}/threads`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ media_type: "TEXT", text: text.slice(0, 500), reply_to_id: targetId }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }),
      );
      const creationId = createCall.ok && typeof createCall.data.id === "string" ? createCall.data.id : "";
      if (!createCall.ok || !creationId) {
        return {
          ok: false,
          provider,
          code: "THREADS_REPLY_CREATE_FAILED",
          errmsg: createCall.ok ? "Threads reply container missing id" : createCall.error.message,
          fallbackToBrowser: cfg.fallbackToBrowser !== false,
        };
      }
      const pubCall = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
        fetchFn(`${apiBase}/v1.0/${encodeURIComponent(userId)}/threads_publish`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ creation_id: creationId }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }),
      );
      const commentId = pubCall.ok && typeof pubCall.data.id === "string" ? pubCall.data.id : "";
      if (!pubCall.ok || !commentId) {
        return {
          ok: false,
          provider,
          code: "THREADS_REPLY_PUBLISH_FAILED",
          errmsg: pubCall.ok ? "Threads reply publish missing id" : pubCall.error.message,
          fallbackToBrowser: cfg.fallbackToBrowser !== false,
        };
      }
      return { ok: true, provider, commentId };
    }

    if (provider === "instagram" || provider === "facebook") {
      const call = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
        fetchFn(`${apiBase}/v21.0/${encodeURIComponent(targetId)}/comments`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ message: text }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }),
      );
      const commentId = call.ok && typeof call.data.id === "string" ? call.data.id : "";
      if (!call.ok || !commentId) {
        return {
          ok: false,
          provider,
          code: `${provider.toUpperCase()}_COMMENT_FAILED`,
          errmsg: call.ok ? `${provider} comment missing id` : call.error.message,
          fallbackToBrowser: cfg.fallbackToBrowser !== false,
        };
      }
      return { ok: true, provider, commentId };
    }

    if (provider === "reddit") {
      const thingId = targetId.startsWith("t3_") || targetId.startsWith("t1_") ? targetId : `t3_${targetId}`;
      const form = new URLSearchParams({
        api_type: "json",
        thing_id: thingId,
        text,
      });
      const call = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
        fetchFn(`${apiBase}/api/comment`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "user-agent": buildRedditUserAgent(cfg),
            "content-type": "application/x-www-form-urlencoded",
          },
          body: form.toString(),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }),
      );
      if (!call.ok) {
        return {
          ok: false,
          provider,
          code: "REDDIT_COMMENT_FAILED",
          errmsg: call.error.message,
          fallbackToBrowser:
            call.error.status === 429 || call.error.status === 403
              ? false
              : shouldFallbackToBrowserForProvider(provider, cfg.fallbackToBrowser) && call.error.fallbackToBrowser,
        };
      }
      const jsonObj = (call.data.json ?? {}) as Record<string, unknown>;
      const errors = Array.isArray(jsonObj.errors) ? (jsonObj.errors as unknown[]) : [];
      if (errors.length > 0) {
        const msg = JSON.stringify(errors);
        const stopFallback = /RATELIMIT|USER_SUSPENDED|BAD_CAPTCHA|FORBIDDEN|403|429/i.test(msg);
        return {
          ok: false,
          provider,
          code: "REDDIT_COMMENT_REJECTED",
          errmsg: msg,
          fallbackToBrowser: !stopFallback && shouldFallbackToBrowserForProvider(provider, cfg.fallbackToBrowser),
        };
      }
      const things = (((jsonObj.data ?? {}) as Record<string, unknown>).things ?? []) as Array<{
        data?: { id?: string; name?: string };
      }>;
      const commentId = things[0]?.data?.name || things[0]?.data?.id || "";
      if (!commentId) {
        return {
          ok: false,
          provider,
          code: "REDDIT_COMMENT_MISSING_ID",
          errmsg: "Reddit comment response missing id",
          fallbackToBrowser: false,
        };
      }
      return { ok: true, provider, commentId };
    }

    return {
      ok: false,
      provider,
      code: "OFFICIAL_API_COMMENT_UNSUPPORTED",
      errmsg: `${provider} official API does not expose direct post commenting.`,
      fallbackToBrowser: cfg.fallbackToBrowser !== false,
    };
  } catch (err) {
    return {
      ok: false,
      provider,
      code: "OFFICIAL_API_COMMENT_NETWORK_ERROR",
      errmsg: err instanceof Error ? err.message : String(err),
      fallbackToBrowser: shouldFallbackToBrowserForProvider(provider, cfg.fallbackToBrowser),
    };
  }
}

// ---------- Main Multi-Provider Official API Publisher ----------

export async function executeLocalOfficialApiPublish(
  params: OfficialApiPublishParams,
  overrideConfig?: OfficialApiConnectorConfig,
): Promise<OfficialApiPublishReceipt> {
  const provider = resolveOfficialProviderForPlatform(params.platform);
  if (!provider) {
    return {
      ok: false,
      provider: "youtube",
      code: "UNSUPPORTED_OFFICIAL_API_PLATFORM",
      errmsg: `Platform ${params.platform} uses browser-native delivery.`,
      fallbackToBrowser: true,
    };
  }
  const cfg = overrideConfig ?? (await readLocalOfficialApiConfig(provider, params.accountId));
  if (!cfg || !cfg.enabled) {
    return {
      ok: false,
      provider,
      code: "OFFICIAL_API_NOT_CONFIGURED",
      errmsg: `${provider} official API connector is not configured.`,
      fallbackToBrowser: shouldFallbackToBrowserForProvider(provider, undefined),
    };
  }

  const fetchFn = params.fetchFn ?? fetch;
  const fallback = shouldFallbackToBrowserForProvider(provider, cfg.fallbackToBrowser);
  const apiBase = (params.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES[provider]).replace(/\/+$/, "");
  const uploadBase = (params.uploadBaseUrl || cfg.uploadBaseUrl || apiBase).replace(/\/+$/, "");
  const settings = params.settings ?? {};
  const warnings: string[] = [];
  const pollIntervalMs = params.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const maxPollAttempts = params.maxPollAttempts ?? DEFAULT_MAX_POLL_ATTEMPTS;

  try {
    // 1) YouTube Data API v3
    if (provider === "youtube") {
      if (!params.videoPath || !isAbsolute(params.videoPath)) {
        return {
          ok: false,
          provider,
          code: "YOUTUBE_VIDEO_PATH_REQUIRED",
          errmsg: "A local videoPath is required for YouTube Data API resumable upload.",
          fallbackToBrowser: fallback,
          errorCategory: "validation",
        };
      }
      const videoStat = await stat(params.videoPath).catch(() => null);
      if (!videoStat?.isFile() || videoStat.size === 0) {
        return {
          ok: false,
          provider,
          code: "YOUTUBE_VIDEO_MISSING",
          errmsg: `Video file missing or empty: ${basename(params.videoPath)}`,
          fallbackToBrowser: false,
          errorCategory: "validation",
        };
      }
      const videoMime = mimeForExt(params.videoPath, "video/mp4");
      const now = Date.now();
      const isFutureSchedule = Boolean(params.scheduledAtMs && params.scheduledAtMs > now + 5 * 60_000);
      const settingsPrivacy =
        typeof settings.privacyStatus === "string"
          ? settings.privacyStatus
          : typeof settings.type === "string"
            ? settings.type
            : undefined;
      const privacyStatus = isFutureSchedule
        ? "private"
        : sanitizePrivacy(params.privacyStatus ?? settingsPrivacy ?? cfg.privacyStatus ?? "public");
      const categoryId =
        params.categoryId ?? (typeof settings.categoryId === "string" ? settings.categoryId : undefined);
      const containsSyntheticMedia =
        params.containsSyntheticMedia ??
        (typeof settings.containsSyntheticMedia === "boolean" ? settings.containsSyntheticMedia : undefined);
      const embeddable =
        params.embeddable ?? (typeof settings.embeddable === "boolean" ? settings.embeddable : undefined);
      const notifySubscribers =
        params.notifySubscribers ??
        (typeof settings.notifySubscribers === "boolean" ? settings.notifySubscribers : undefined);
      const selfDeclaredMadeForKids =
        params.selfDeclaredMadeForKids ??
        (typeof settings.selfDeclaredMadeForKids === "boolean" ? settings.selfDeclaredMadeForKids : false);

      const metadata = {
        snippet: {
          title: (params.title || basename(params.videoPath)).trim().slice(0, 100),
          description: (params.content || params.description || "").trim().slice(0, 5000),
          ...(Array.isArray(params.tags) && params.tags.length ? { tags: params.tags.slice(0, 30) } : {}),
          ...(categoryId ? { categoryId } : {}),
        },
        status: {
          privacyStatus,
          ...(isFutureSchedule && params.scheduledAtMs
            ? { publishAt: new Date(params.scheduledAtMs).toISOString() }
            : {}),
          selfDeclaredMadeForKids,
          ...(typeof embeddable === "boolean" ? { embeddable } : {}),
          ...(typeof containsSyntheticMedia === "boolean" ? { containsSyntheticMedia } : {}),
        },
      };

      const notifyQuery = notifySubscribers === false ? "&notifySubscribers=false" : "";
      const initCall = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
        fetchFn(`${uploadBase}/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status${notifyQuery}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json; charset=UTF-8",
            "X-Upload-Content-Type": videoMime,
            "X-Upload-Content-Length": String(videoStat.size),
          },
          body: JSON.stringify(metadata),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }),
      );
      const uploadLocation = initCall.ok ? initCall.res.headers.get("location") || "" : "";
      if (!initCall.ok || !uploadLocation) {
        const status = initCall.ok ? initCall.res.status : initCall.res?.status;
        const classified = initCall.ok
          ? classifyPlatformError(status, "Missing YouTube resumable upload location")
          : initCall.error;
        return {
          ok: false,
          provider,
          code: status === 403 || status === 429 ? "YOUTUBE_QUOTA_OR_FORBIDDEN" : "YOUTUBE_INIT_FAILED",
          ...(status ? { status } : {}),
          errmsg: classified.message,
          fallbackToBrowser: fallback,
          errorCategory: classified.category,
          needsReauth: classified.needsReauth,
        };
      }

      const accessToken = initCall.accessToken;
      const videoBytes = await readFile(params.videoPath);
      const putRes = await fetchFn(uploadLocation, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-type": videoMime,
          "content-length": String(videoBytes.byteLength),
        },
        body: new Blob([toArrayBuffer(videoBytes)], { type: videoMime }),
        signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      });
      const putData = await parseJsonLoose(putRes);
      const videoId = typeof putData.id === "string" ? putData.id : "";
      if (!putRes.ok || !videoId) {
        const classified = classifyPlatformError(putRes.status, putData);
        return {
          ok: false,
          provider,
          code: "YOUTUBE_UPLOAD_FAILED",
          status: putRes.status,
          errmsg: extractApiErrorMessage(putData, `YouTube upload HTTP ${putRes.status}`),
          fallbackToBrowser: fallback,
          errorCategory: classified.category,
          needsReauth: classified.needsReauth,
        };
      }

      const coverCandidate = params.horizontalCoverPath || params.coverPath;
      if (coverCandidate && isAbsolute(coverCandidate)) {
        const covStat = await stat(coverCandidate).catch(() => null);
        if (covStat?.isFile() && covStat.size > 0 && covStat.size <= MAX_THUMBNAIL_BYTES) {
          const covBytes = await readFile(coverCandidate);
          const covMime = mimeForExt(coverCandidate, "image/png");
          const thumbRes = await fetchFn(
            `${uploadBase}/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(videoId)}`,
            {
              method: "POST",
              headers: {
                authorization: `Bearer ${accessToken}`,
                "content-type": covMime,
              },
              body: new Blob([toArrayBuffer(covBytes)], { type: covMime }),
              signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            },
          ).catch(() => null);
          if (!thumbRes?.ok) {
            warnings.push(`YouTube custom thumbnail skipped (${thumbRes?.status ?? "network"})`);
          }
        }
      }

      let firstCommentId: string | undefined;
      let firstCommentError: string | undefined;
      if (params.firstComment?.trim() && !isFutureSchedule) {
        const cRes = await executeOfficialApiComment(
          {
            provider: "youtube",
            targetIdOrUrl: videoId,
            comment: params.firstComment.trim(),
            apiBaseUrl: apiBase,
            tokenUrl: params.tokenUrl,
            fetchFn,
          },
          cfg,
        );
        if (cRes.ok) firstCommentId = cRes.commentId;
        else firstCommentError = cRes.errmsg;
      }

      return {
        ok: true,
        provider: "youtube",
        remoteId: videoId,
        url: `https://youtu.be/${videoId}`,
        scheduled: isFutureSchedule,
        ...(firstCommentId ? { firstCommentId } : {}),
        ...(firstCommentError ? { firstCommentError } : {}),
        ...(warnings.length ? { warnings } : {}),
      };
    }

    // 2) LinkedIn UGC/Posts API v2
    if (provider === "linkedin") {
      if (params.videoPath) {
        return {
          ok: false,
          provider: "linkedin",
          code: "LINKEDIN_VIDEO_PREFERS_BROWSER",
          errmsg: "LinkedIn video post routed to signed-in browser session for native player support.",
          fallbackToBrowser: fallback,
        };
      }
      if (!cfg.authorUrn) {
        return {
          ok: false,
          provider: "linkedin",
          code: "LINKEDIN_AUTHOR_URN_MISSING",
          errmsg: "LinkedIn authorUrn not configured; falling back to signed-in browser.",
          fallbackToBrowser: fallback,
          errorCategory: "validation",
        };
      }
      const tagText = params.tags?.length ? `\n\n${params.tags.map((t) => `#${t.replace(/^#+/, "")}`).join(" ")}` : "";
      const commentary = `${params.title ? `${params.title}\n\n` : ""}${params.content || ""}${tagText}`.trim();
      const visibility = settings.visibility === "CONNECTIONS" ? "CONNECTIONS" : "PUBLIC";

      let mediaUrn: string | undefined;
      const firstImage = params.imagePaths?.[0];
      if (firstImage && isAbsolute(firstImage)) {
        const imgStat = await stat(firstImage).catch(() => null);
        if (imgStat?.isFile() && imgStat.size > 0 && imgStat.size <= MAX_IMAGE_BYTES) {
          const regCall = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
            fetchFn(`${apiBase}/v2/assets?action=registerUpload`, {
              method: "POST",
              headers: {
                authorization: `Bearer ${token}`,
                "content-type": "application/json",
                "X-Restli-Protocol-Version": "2.0.0",
              },
              body: JSON.stringify({
                registerUploadRequest: {
                  recipes: ["urn:li:digitalmediaRecipe:feedshare-image"],
                  owner: cfg.authorUrn,
                  serviceRelationships: [{ relationshipType: "OWNER", identifier: "urn:li:userGeneratedContent" }],
                },
              }),
              signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            }),
          );
          if (regCall.ok) {
            const val = (
              regCall.data.value && typeof regCall.data.value === "object"
                ? (regCall.data.value as Record<string, unknown>)
                : {}
            ) as Record<string, unknown>;
            const mech = (
              val.uploadMechanism && typeof val.uploadMechanism === "object"
                ? (val.uploadMechanism as Record<string, unknown>)
                : {}
            ) as Record<string, unknown>;
            const httpReq = (mech["com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest"] ?? {}) as Record<
              string,
              unknown
            >;
            const uploadUrl = typeof httpReq.uploadUrl === "string" ? httpReq.uploadUrl : "";
            const assetUrn = typeof val.asset === "string" ? val.asset : "";
            if (uploadUrl && assetUrn) {
              const imgBytes = await readFile(firstImage);
              const upRes = await fetchFn(uploadUrl, {
                method: "PUT",
                headers: {
                  authorization: `Bearer ${regCall.accessToken}`,
                  "content-type": mimeForExt(firstImage, "image/png"),
                },
                body: new Blob([toArrayBuffer(imgBytes)], { type: mimeForExt(firstImage, "image/png") }),
                signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
              });
              if (upRes.ok) {
                mediaUrn = assetUrn;
              } else {
                warnings.push(`LinkedIn image upload HTTP ${upRes.status}`);
              }
            }
          }
        }
      }

      const shareContent: Record<string, unknown> = {
        shareCommentary: { text: commentary },
        shareMediaCategory: mediaUrn ? "IMAGE" : "NONE",
        ...(mediaUrn ? { media: [{ status: "READY", media: mediaUrn }] } : {}),
      };
      const postCall = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
        fetchFn(`${apiBase}/v2/ugcPosts`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            "X-Restli-Protocol-Version": "2.0.0",
          },
          body: JSON.stringify({
            author: cfg.authorUrn,
            lifecycleState: "PUBLISHED",
            specificContent: { "com.linkedin.ugc.ShareContent": shareContent },
            visibility: { "com.linkedin.ugc.MemberNetworkVisibility": visibility },
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }),
      );
      const postUrn = postCall.ok
        ? (typeof postCall.data.id === "string" && postCall.data.id) || postCall.res.headers.get("x-restli-id") || ""
        : "";
      if (!postCall.ok || !postUrn) {
        const err = postCall.ok
          ? classifyPlatformError(postCall.res.status, "LinkedIn response missing id")
          : postCall.error;
        return {
          ok: false,
          provider: "linkedin",
          code: "LINKEDIN_PUBLISH_FAILED",
          ...(err.status ? { status: err.status } : {}),
          errmsg: err.message,
          fallbackToBrowser: fallback,
          errorCategory: err.category,
          needsReauth: err.needsReauth,
        };
      }

      let firstCommentId: string | undefined;
      let firstCommentError: string | undefined;
      if (params.firstComment?.trim()) {
        const cRes = await executeOfficialApiComment(
          {
            provider: "linkedin",
            targetIdOrUrl: postUrn,
            comment: params.firstComment.trim(),
            apiBaseUrl: apiBase,
            tokenUrl: params.tokenUrl,
            fetchFn,
          },
          cfg,
        );
        if (cRes.ok) firstCommentId = cRes.commentId;
        else firstCommentError = cRes.errmsg;
      }

      return {
        ok: true,
        provider: "linkedin",
        remoteId: postUrn,
        url: `https://www.linkedin.com/feed/update/${encodeURIComponent(postUrn)}`,
        scheduled: false,
        ...(firstCommentId ? { firstCommentId } : {}),
        ...(firstCommentError ? { firstCommentError } : {}),
        ...(warnings.length ? { warnings } : {}),
      };
    }

    // 3) X API v2 (with poll, replySettings, quoteTweetId, madeWithAi metadata + $0.20 URL link-tax guard)
    if (provider === "x") {
      if (params.videoPath || (Array.isArray(params.imagePaths) && params.imagePaths.length > 0)) {
        return {
          ok: false,
          provider: "x",
          code: "X_MEDIA_FALLBACK_BROWSER",
          errmsg: "Media post routed to signed-in browser session to avoid paid X media API tier restrictions.",
          fallbackToBrowser: fallback,
        };
      }
      const detectedUrls = detectExternalUrls(params.title, params.content);
      if (detectedUrls.length > 0) {
        return {
          ok: false,
          provider: "x",
          code: "X_URL_LINK_TAX_FALLBACK_BROWSER",
          errmsg: `External URL detected (${detectedUrls[0]}): routed to local browser extension to avoid X's $0.200/post URL API fee.`,
          fallbackToBrowser: true,
        };
      }
      const xTags = params.tags?.length ? ` ${params.tags.map((t) => `#${t.replace(/^#+/, "")}`).join(" ")}` : "";
      const tweetText = `${params.title ? `${params.title}\n` : ""}${params.content || ""}${xTags}`
        .trim()
        .slice(0, 280);
      const tweetBody: Record<string, unknown> = { text: tweetText };

      const pollSpec =
        params.poll ??
        (settings.poll && typeof settings.poll === "object"
          ? (settings.poll as { options?: unknown; durationMinutes?: unknown })
          : undefined);
      if (pollSpec && Array.isArray(pollSpec.options)) {
        const cleanOpts = pollSpec.options
          .map((o) =>
            String(o || "")
              .trim()
              .slice(0, 25),
          )
          .filter(Boolean)
          .slice(0, 4);
        const durationMin = Math.max(5, Math.min(10_080, Math.floor(Number(pollSpec.durationMinutes) || 1440)));
        if (cleanOpts.length < 2) {
          return {
            ok: false,
            provider: "x",
            code: "X_POLL_INVALID",
            errmsg: "X poll requires at least 2 non-empty options (max 4).",
            fallbackToBrowser: false,
            errorCategory: "validation",
          };
        }
        tweetBody.poll = { options: cleanOpts, duration_minutes: durationMin };
      }

      const replySettingsRaw =
        params.replySettings ??
        (typeof settings.reply_settings === "string"
          ? settings.reply_settings
          : typeof settings.who_can_reply_post === "string"
            ? settings.who_can_reply_post
            : undefined);
      if (
        replySettingsRaw &&
        replySettingsRaw !== "everyone" &&
        ["following", "mentionedUsers", "subscribers", "verified"].includes(replySettingsRaw)
      ) {
        tweetBody.reply_settings = replySettingsRaw;
      }

      const quoteId =
        params.quoteTweetId?.trim() ||
        (typeof settings.quote_tweet_id === "string" ? settings.quote_tweet_id.trim() : "");
      if (quoteId) {
        const cleanQuote = extractOfficialTargetId("x", quoteId) || quoteId;
        tweetBody.quote_tweet_id = cleanQuote;
      }

      const madeWithAi =
        params.madeWithAi ?? (typeof settings.made_with_ai === "boolean" ? settings.made_with_ai : false);
      if (madeWithAi) {
        tweetBody.made_with_ai = true;
      }

      const tweetCall = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
        fetchFn(`${apiBase}/2/tweets`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(tweetBody),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }),
      );
      const inner = (
        tweetCall.ok && tweetCall.data.data && typeof tweetCall.data.data === "object"
          ? (tweetCall.data.data as Record<string, unknown>)
          : tweetCall.data
      ) as Record<string, unknown>;
      const tweetId = tweetCall.ok && typeof inner.id === "string" ? inner.id : "";
      if (!tweetCall.ok || !tweetId) {
        const status = tweetCall.ok ? tweetCall.res.status : tweetCall.res?.status;
        const err = tweetCall.ok ? classifyPlatformError(status, "X tweets missing id") : tweetCall.error;
        return {
          ok: false,
          provider: "x",
          code: status === 429 || status === 403 ? "X_API_QUOTA_OR_TIER" : "X_PUBLISH_FAILED",
          ...(status ? { status } : {}),
          errmsg: err.message,
          fallbackToBrowser: fallback,
          errorCategory: err.category,
          needsReauth: err.needsReauth,
        };
      }

      let firstCommentId: string | undefined;
      let firstCommentError: string | undefined;
      if (params.firstComment?.trim()) {
        const cRes = await executeOfficialApiComment(
          {
            provider: "x",
            targetIdOrUrl: tweetId,
            comment: params.firstComment.trim(),
            apiBaseUrl: apiBase,
            tokenUrl: params.tokenUrl,
            fetchFn,
          },
          cfg,
        );
        if (cRes.ok) firstCommentId = cRes.commentId;
        else firstCommentError = cRes.errmsg;
      }

      return {
        ok: true,
        provider: "x",
        remoteId: tweetId,
        url: `https://x.com/i/web/status/${tweetId}`,
        scheduled: false,
        ...(firstCommentId ? { firstCommentId } : {}),
        ...(firstCommentError ? { firstCommentError } : {}),
        ...(madeWithAi ? { metadata: { madeWithAi: true } } : {}),
      };
    }

    // 4) TikTok Content Posting API v2 (creator_info preflight + video chunked upload + Photo Mode 2..35 + status polling)
    if (provider === "tiktok") {
      const creatorInfo = await getTikTokCreatorInfo({ apiBaseUrl: apiBase, tokenUrl: params.tokenUrl, fetchFn }, cfg);
      if (!creatorInfo.ok) {
        return {
          ok: false,
          provider: "tiktok",
          code: creatorInfo.code || "TIKTOK_CREATOR_INFO_FAILED",
          status: creatorInfo.error?.status,
          errmsg: creatorInfo.errmsg || "TikTok creator_info preflight failed.",
          fallbackToBrowser: fallback,
          errorCategory: creatorInfo.error?.category,
          needsReauth: creatorInfo.error?.needsReauth,
        };
      }

      const requestedPrivacy =
        params.privacyLevel ??
        (typeof settings.privacy_level === "string" ? settings.privacy_level : "PUBLIC_TO_EVERYONE");
      if (creatorInfo.privacyLevelOptions.length > 0 && !creatorInfo.privacyLevelOptions.includes(requestedPrivacy)) {
        return {
          ok: false,
          provider: "tiktok",
          code: "TIKTOK_PRIVACY_NOT_ALLOWED",
          errmsg: `Creator account only allows privacy_level in [${creatorInfo.privacyLevelOptions.join(", ")}] (got ${requestedPrivacy}).`,
          fallbackToBrowser: fallback,
          errorCategory: "validation",
        };
      }

      const disableComment =
        creatorInfo.commentDisabled || params.disableComment === true || settings.comment === false;
      const disableDuet = creatorInfo.duetDisabled || params.disableDuet === true || settings.duet === false;
      const disableStitch = creatorInfo.stitchDisabled || params.disableStitch === true || settings.stitch === false;
      const isAigc =
        params.isAigc ??
        (typeof settings.is_aigc === "boolean"
          ? settings.is_aigc
          : typeof settings.video_made_with_ai === "boolean"
            ? settings.video_made_with_ai
            : false);
      const brandContentToggle =
        params.brandContentToggle ??
        (typeof settings.brand_content_toggle === "boolean" ? settings.brand_content_toggle : false);
      const brandOrganicToggle =
        params.brandOrganicToggle ??
        (typeof settings.brand_organic_toggle === "boolean" ? settings.brand_organic_toggle : false);
      const isPhotoMode =
        params.mediaMode === "photo" ||
        params.platform === "DYNAMIC_TIKTOK" ||
        (!params.videoPath && ((params.mediaUrls?.length ?? 0) > 0 || (params.imagePaths?.length ?? 0) > 0));

      const captionText = `${params.title ? `${params.title} ` : ""}${params.content || ""}${
        params.tags?.length ? ` ${params.tags.map((t) => `#${t.replace(/^#+/, "")}`).join(" ")}` : ""
      }`
        .trim()
        .slice(0, 2200);

      let publishId = "";

      if (isPhotoMode) {
        const photoUrls = (params.mediaUrls ?? []).filter(isHttpUrl);
        const totalImages = photoUrls.length || (params.imagePaths?.length ?? 0);
        if (totalImages < 2 || totalImages > 35) {
          return {
            ok: false,
            provider: "tiktok",
            code: "TIKTOK_PHOTO_COUNT_INVALID",
            errmsg: `TikTok Photo Mode requires 2..35 images (got ${totalImages}).`,
            fallbackToBrowser: false,
            errorCategory: "validation",
          };
        }
        if (photoUrls.length < 2) {
          return {
            ok: false,
            provider: "tiktok",
            code: "TIKTOK_PHOTO_REQUIRES_PUBLIC_URLS",
            errmsg:
              "TikTok Photo Mode API pulls verified public image URLs; falling back to local browser for local images.",
            fallbackToBrowser: fallback,
          };
        }
        const photoCoverIndex = Math.max(
          0,
          Math.min(
            photoUrls.length - 1,
            Math.floor(
              params.photoCoverIndex ??
                (typeof settings.photo_cover_index === "number" ? settings.photo_cover_index : 0),
            ),
          ),
        );
        const autoAddMusic =
          params.autoAddMusic ?? (typeof settings.auto_add_music === "boolean" ? settings.auto_add_music : false);
        const postMode = settings.content_posting_method === "UPLOAD" ? "MEDIA_UPLOAD" : "DIRECT_POST";

        const photoInit = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
          fetchFn(`${apiBase}/v2/post/publish/content/init/`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json; charset=UTF-8",
            },
            body: JSON.stringify({
              media_type: "PHOTO",
              post_mode: postMode,
              post_info: {
                title: (params.title || "").trim().slice(0, 90),
                description: captionText,
                privacy_level: requestedPrivacy,
                disable_comment: disableComment,
                auto_add_music: autoAddMusic,
                is_aigc: isAigc,
                brand_content_toggle: brandContentToggle,
                brand_organic_toggle: brandOrganicToggle,
              },
              source_info: {
                source: "PULL_FROM_URL",
                photo_cover_index: photoCoverIndex,
                photo_images: photoUrls,
              },
            }),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          }),
        );
        const pData = (
          photoInit.ok && photoInit.data.data && typeof photoInit.data.data === "object"
            ? photoInit.data.data
            : photoInit.data
        ) as Record<string, unknown>;
        publishId = photoInit.ok && typeof pData.publish_id === "string" ? pData.publish_id : "";
        if (!photoInit.ok || !publishId) {
          const err = photoInit.ok ? classifyPlatformError(photoInit.res.status, photoInit.data) : photoInit.error;
          return {
            ok: false,
            provider: "tiktok",
            code: "TIKTOK_PHOTO_INIT_FAILED",
            ...(err.status ? { status: err.status } : {}),
            errmsg: err.message,
            fallbackToBrowser: fallback,
            errorCategory: err.category,
            needsReauth: err.needsReauth,
          };
        }
      } else {
        // Video chunked upload
        if (
          typeof params.videoDurationSec === "number" &&
          params.videoDurationSec > creatorInfo.maxVideoPostDurationSec
        ) {
          return {
            ok: false,
            provider: "tiktok",
            code: "TIKTOK_VIDEO_DURATION_EXCEEDED",
            errmsg: `Video duration (${params.videoDurationSec}s) exceeds creator max (${creatorInfo.maxVideoPostDurationSec}s).`,
            fallbackToBrowser: false,
            errorCategory: "validation",
          };
        }
        if (!params.videoPath || !isAbsolute(params.videoPath)) {
          return {
            ok: false,
            provider: "tiktok",
            code: "TIKTOK_VIDEO_PATH_REQUIRED",
            errmsg: "A local videoPath is required for TikTok chunked video upload.",
            fallbackToBrowser: fallback,
            errorCategory: "validation",
          };
        }
        const vidStat = await stat(params.videoPath).catch(() => null);
        if (!vidStat?.isFile() || vidStat.size === 0) {
          return {
            ok: false,
            provider: "tiktok",
            code: "TIKTOK_VIDEO_MISSING",
            errmsg: `Video file missing or empty: ${basename(params.videoPath)}`,
            fallbackToBrowser: false,
            errorCategory: "validation",
          };
        }

        const fileSize = vidStat.size;
        const chunkSize =
          fileSize <= TIKTOK_SINGLE_UPLOAD_MAX_BYTES
            ? fileSize
            : Math.max(TIKTOK_MIN_CHUNK_BYTES, TIKTOK_DEFAULT_CHUNK_BYTES);
        const totalChunks =
          fileSize <= TIKTOK_SINGLE_UPLOAD_MAX_BYTES ? 1 : Math.max(1, Math.floor(fileSize / chunkSize));
        const initEndpoint =
          settings.content_posting_method === "UPLOAD"
            ? `${apiBase}/v2/post/publish/inbox/video/init/`
            : `${apiBase}/v2/post/publish/video/init/`;

        const vidInit = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
          fetchFn(initEndpoint, {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json; charset=UTF-8",
            },
            body: JSON.stringify({
              post_info: {
                title: captionText,
                privacy_level: requestedPrivacy,
                disable_comment: disableComment,
                disable_duet: disableDuet,
                disable_stitch: disableStitch,
                is_aigc: isAigc,
                brand_content_toggle: brandContentToggle,
                brand_organic_toggle: brandOrganicToggle,
              },
              source_info: {
                source: "FILE_UPLOAD",
                video_size: fileSize,
                chunk_size: chunkSize,
                total_chunk_count: totalChunks,
              },
            }),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          }),
        );
        const vData = (
          vidInit.ok && vidInit.data.data && typeof vidInit.data.data === "object" ? vidInit.data.data : vidInit.data
        ) as Record<string, unknown>;
        publishId = vidInit.ok && typeof vData.publish_id === "string" ? vData.publish_id : "";
        const uploadUrl = vidInit.ok && typeof vData.upload_url === "string" ? vData.upload_url : "";
        if (!vidInit.ok || !publishId || !uploadUrl) {
          const err = vidInit.ok ? classifyPlatformError(vidInit.res.status, vidInit.data) : vidInit.error;
          return {
            ok: false,
            provider: "tiktok",
            code: "TIKTOK_VIDEO_INIT_FAILED",
            ...(err.status ? { status: err.status } : {}),
            errmsg: err.message,
            fallbackToBrowser: fallback,
            errorCategory: err.category,
            needsReauth: err.needsReauth,
          };
        }

        const videoBytes = await readFile(params.videoPath);
        const videoMime = mimeForExt(params.videoPath, "video/mp4");
        for (let i = 0; i < totalChunks; i += 1) {
          const start = i * chunkSize;
          const endExclusive = i === totalChunks - 1 ? fileSize : start + chunkSize;
          const slice = videoBytes.subarray(start, endExclusive);
          const putRes = await fetchFn(uploadUrl, {
            method: "PUT",
            headers: {
              "content-type": videoMime,
              "content-length": String(slice.byteLength),
              "content-range": `bytes ${start}-${endExclusive - 1}/${fileSize}`,
            },
            body: new Blob([toArrayBuffer(slice)], { type: videoMime }),
            signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
          });
          if (!putRes.ok) {
            const putErr = await parseJsonLoose(putRes);
            const err = classifyPlatformError(putRes.status, putErr);
            return {
              ok: false,
              provider: "tiktok",
              code: "TIKTOK_CHUNK_UPLOAD_FAILED",
              status: putRes.status,
              errmsg: `Chunk ${i + 1}/${totalChunks} failed: ${err.message}`,
              fallbackToBrowser: fallback,
              errorCategory: err.category,
            };
          }
        }
      }

      // Status polling
      let finalPublicId = publishId;
      for (let attempt = 0; attempt < maxPollAttempts; attempt += 1) {
        const stCall = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
          fetchFn(`${apiBase}/v2/post/publish/status/fetch/`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json; charset=UTF-8",
            },
            body: JSON.stringify({ publish_id: publishId }),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          }),
        );
        if (!stCall.ok) {
          warnings.push(`TikTok status poll HTTP ${stCall.res?.status ?? "err"}`);
          break;
        }
        const stData = (
          stCall.data.data && typeof stCall.data.data === "object" ? stCall.data.data : stCall.data
        ) as Record<string, unknown>;
        const statusStr = typeof stData.status === "string" ? stData.status.toUpperCase() : "";
        if (Array.isArray(stData.publicaly_available_post_id) && stData.publicaly_available_post_id[0]) {
          finalPublicId = String(stData.publicaly_available_post_id[0]);
        }
        if (statusStr === "PUBLISH_COMPLETE" || statusStr === "SEND_TO_USER_INBOX") {
          break;
        }
        if (statusStr === "FAILED") {
          const failReason = typeof stData.fail_reason === "string" ? stData.fail_reason : "TikTok publish failed";
          const err = classifyPlatformError(400, failReason);
          return {
            ok: false,
            provider: "tiktok",
            code: "TIKTOK_PUBLISH_FAILED",
            errmsg: failReason,
            fallbackToBrowser: fallback,
            errorCategory: err.category,
          };
        }
        if (attempt < maxPollAttempts - 1) {
          await sleep(pollIntervalMs);
        }
      }

      const handle = creatorInfo.creatorUsername || cfg.username || "creator";
      return {
        ok: true,
        provider: "tiktok",
        remoteId: finalPublicId,
        url: `https://www.tiktok.com/@${handle}/${isPhotoMode ? "photo" : "video"}/${finalPublicId}`,
        scheduled: false,
        ...(warnings.length ? { warnings } : {}),
        metadata: {
          publishId,
          mediaMode: isPhotoMode ? "photo" : "video",
          isAigc,
        },
      };
    }

    // 5) Instagram Graph API (2-phase container creation + FINISHED polling + subcode 2207069 quota check)
    if (provider === "instagram") {
      const igUserId = cfg.igUserId;
      if (!igUserId) {
        return {
          ok: false,
          provider: "instagram",
          code: "INSTAGRAM_ACCOUNT_ID_MISSING",
          errmsg: "Instagram igUserId is required for Instagram Graph API publishing.",
          fallbackToBrowser: fallback,
          errorCategory: "validation",
          emptyAccountHint: "Link an Instagram Business/Creator account to your Meta app and configure igUserId.",
        };
      }

      // Pre-check publishing quota limit (fail open on 404 mock, fail closed on exceeded quota)
      const limitCheck = await checkInstagramPublishingLimit(
        { igUserId, apiBaseUrl: apiBase, tokenUrl: params.tokenUrl, fetchFn },
        cfg,
      );
      if (limitCheck.ok && limitCheck.exceeded) {
        return {
          ok: false,
          provider: "instagram",
          code: "INSTAGRAM_QUOTA_EXCEEDED",
          errmsg: `Instagram publishing quota reached (${limitCheck.quotaUsage}/${limitCheck.quotaTotal} in 24h).`,
          fallbackToBrowser: fallback,
          errorCategory: "quota",
        };
      }

      const rawType =
        params.igMediaType ??
        (typeof settings.mediaType === "string"
          ? settings.mediaType.toUpperCase()
          : typeof settings.post_type === "string"
            ? settings.post_type === "reel"
              ? "REELS"
              : settings.post_type === "story"
                ? "STORIES"
                : "IMAGE"
            : params.platform === "VIDEO_INSTAGRAM"
              ? "REELS"
              : "IMAGE");
      const mediaUrls = (params.mediaUrls ?? []).filter(isHttpUrl);
      const effectiveType: "IMAGE" | "CAROUSEL" | "REELS" | "STORIES" =
        rawType === "REELS" || rawType === "STORIES" || rawType === "CAROUSEL"
          ? rawType
          : mediaUrls.length > 1
            ? "CAROUSEL"
            : "IMAGE";

      if (mediaUrls.length === 0) {
        return {
          ok: false,
          provider: "instagram",
          code: "INSTAGRAM_REQUIRES_PUBLIC_MEDIA_URLS",
          errmsg: "Instagram Graph API requires publicly accessible HTTPS mediaUrls; falling back to local browser.",
          fallbackToBrowser: fallback,
        };
      }

      const caption = `${params.title ? `${params.title}\n\n` : ""}${params.content || ""}${
        params.tags?.length ? `\n\n${params.tags.map((t) => `#${t.replace(/^#+/, "")}`).join(" ")}` : ""
      }`
        .trim()
        .slice(0, 2200);
      const collaborators =
        params.collaborators ??
        (Array.isArray(settings.collaborators)
          ? settings.collaborators.filter((v): v is string => typeof v === "string")
          : undefined);
      const altText = params.altText ?? (typeof settings.alt_text === "string" ? settings.alt_text : undefined);
      const locationId =
        params.locationId ?? (typeof settings.location_id === "string" ? settings.location_id : undefined);

      const createIgContainer = async (payload: Record<string, unknown>) =>
        fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
          fetchFn(`${apiBase}/v21.0/${encodeURIComponent(igUserId)}/media`, {
            method: "POST",
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          }),
        );

      let creationId = "";
      if (effectiveType === "CAROUSEL") {
        const childIds: string[] = [];
        for (const url of mediaUrls.slice(0, 10)) {
          const isVid = /\.(?:mp4|mov)(?:$|\?)/i.test(url);
          const childPayload: Record<string, unknown> = {
            is_carousel_item: true,
            ...(isVid ? { media_type: "VIDEO", video_url: url } : { image_url: url }),
            ...(!isVid && altText ? { alt_text: altText.slice(0, 1000) } : {}),
          };
          const childCall = await createIgContainer(childPayload);
          const childId = childCall.ok && typeof childCall.data.id === "string" ? childCall.data.id : "";
          if (!childCall.ok || !childId) {
            const err = childCall.ok ? classifyPlatformError(childCall.res.status, childCall.data) : childCall.error;
            return {
              ok: false,
              provider: "instagram",
              code: err.category === "quota" ? "INSTAGRAM_QUOTA_EXCEEDED" : "INSTAGRAM_CHILD_CONTAINER_FAILED",
              ...(err.status ? { status: err.status } : {}),
              errmsg: err.message,
              fallbackToBrowser: fallback,
              errorCategory: err.category,
              needsReauth: err.needsReauth,
            };
          }
          childIds.push(childId);
        }
        const parentCall = await createIgContainer({
          media_type: "CAROUSEL",
          children: childIds,
          caption,
          ...(locationId ? { location_id: locationId } : {}),
          ...(collaborators?.length ? { collaborators: collaborators.slice(0, 3) } : {}),
        });
        creationId = parentCall.ok && typeof parentCall.data.id === "string" ? parentCall.data.id : "";
        if (!parentCall.ok || !creationId) {
          const err = parentCall.ok ? classifyPlatformError(parentCall.res.status, parentCall.data) : parentCall.error;
          return {
            ok: false,
            provider: "instagram",
            code: err.category === "quota" ? "INSTAGRAM_QUOTA_EXCEEDED" : "INSTAGRAM_CONTAINER_FAILED",
            ...(err.status ? { status: err.status } : {}),
            errmsg: err.message,
            fallbackToBrowser: fallback,
            errorCategory: err.category,
            needsReauth: err.needsReauth,
          };
        }
      } else {
        const primaryUrl = mediaUrls[0];
        const isVideo = effectiveType === "REELS" || /\.(?:mp4|mov)(?:$|\?)/i.test(primaryUrl);
        const containerPayload: Record<string, unknown> = {
          ...(effectiveType === "IMAGE" ? {} : { media_type: effectiveType }),
          ...(isVideo ? { video_url: primaryUrl } : { image_url: primaryUrl }),
          ...(effectiveType !== "STORIES" ? { caption } : {}),
          ...(!isVideo && altText ? { alt_text: altText.slice(0, 1000) } : {}),
          ...(locationId ? { location_id: locationId } : {}),
          ...(collaborators?.length && effectiveType !== "STORIES" ? { collaborators: collaborators.slice(0, 3) } : {}),
        };
        const call = await createIgContainer(containerPayload);
        creationId = call.ok && typeof call.data.id === "string" ? call.data.id : "";
        if (!call.ok || !creationId) {
          const err = call.ok ? classifyPlatformError(call.res.status, call.data) : call.error;
          return {
            ok: false,
            provider: "instagram",
            code: err.category === "quota" ? "INSTAGRAM_QUOTA_EXCEEDED" : "INSTAGRAM_CONTAINER_FAILED",
            ...(err.status ? { status: err.status } : {}),
            errmsg: err.message,
            fallbackToBrowser: fallback,
            errorCategory: err.category,
            needsReauth: err.needsReauth,
          };
        }
      }

      // Poll container status until FINISHED
      for (let attempt = 0; attempt < maxPollAttempts; attempt += 1) {
        const stCall = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
          fetchFn(`${apiBase}/v21.0/${encodeURIComponent(creationId)}?fields=status_code,status`, {
            method: "GET",
            headers: { authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          }),
        );
        if (!stCall.ok) break;
        const sc = typeof stCall.data.status_code === "string" ? stCall.data.status_code.toUpperCase() : "";
        if (!sc || sc === "FINISHED" || sc === "PUBLISHED") break;
        if (sc === "ERROR" || sc === "EXPIRED") {
          const err = classifyPlatformError(400, stCall.data);
          return {
            ok: false,
            provider: "instagram",
            code: "INSTAGRAM_CONTAINER_PROCESSING_FAILED",
            errmsg: `Instagram media container failed with status ${sc}: ${err.message}`,
            fallbackToBrowser: fallback,
            errorCategory: err.category,
          };
        }
        if (attempt < maxPollAttempts - 1) await sleep(pollIntervalMs);
      }

      // Phase 2: Publish container
      const pubCall = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
        fetchFn(`${apiBase}/v21.0/${encodeURIComponent(igUserId)}/media_publish`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ creation_id: creationId }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }),
      );
      const mediaId = pubCall.ok && typeof pubCall.data.id === "string" ? pubCall.data.id : "";
      if (!pubCall.ok || !mediaId) {
        const err = pubCall.ok ? classifyPlatformError(pubCall.res.status, pubCall.data) : pubCall.error;
        return {
          ok: false,
          provider: "instagram",
          code: err.category === "quota" ? "INSTAGRAM_QUOTA_EXCEEDED" : "INSTAGRAM_PUBLISH_FAILED",
          ...(err.status ? { status: err.status } : {}),
          errmsg: err.message,
          fallbackToBrowser: fallback,
          errorCategory: err.category,
          needsReauth: err.needsReauth,
        };
      }

      let firstCommentId: string | undefined;
      let firstCommentError: string | undefined;
      if (params.firstComment?.trim() && effectiveType !== "STORIES") {
        const cRes = await executeOfficialApiComment(
          {
            provider: "instagram",
            targetIdOrUrl: mediaId,
            comment: params.firstComment.trim(),
            apiBaseUrl: apiBase,
            tokenUrl: params.tokenUrl,
            fetchFn,
          },
          cfg,
        );
        if (cRes.ok) firstCommentId = cRes.commentId;
        else firstCommentError = cRes.errmsg;
      }

      return {
        ok: true,
        provider: "instagram",
        remoteId: mediaId,
        url: `https://www.instagram.com/p/${mediaId}/`,
        scheduled: false,
        ...(firstCommentId ? { firstCommentId } : {}),
        ...(firstCommentError ? { firstCommentError } : {}),
        ...(warnings.length ? { warnings } : {}),
        metadata: { mediaType: effectiveType, creationId },
      };
    }

    // 6) Threads Official API (2-phase container publish + 5 reply_control modes + location/alt/link/quote/reply)
    if (provider === "threads") {
      const threadsUserId = cfg.threadsUserId || "me";
      const mediaUrls = (params.mediaUrls ?? []).filter(isHttpUrl);
      if (
        mediaUrls.length === 0 &&
        (params.videoPath || (Array.isArray(params.imagePaths) && params.imagePaths.length > 0))
      ) {
        return {
          ok: false,
          provider: "threads",
          code: "THREADS_REQUIRES_PUBLIC_MEDIA_URLS",
          errmsg: "Threads Official API requires HTTPS mediaUrls for images/videos; falling back to local browser.",
          fallbackToBrowser: fallback,
        };
      }
      const text = `${params.title ? `${params.title}\n` : ""}${params.content || ""}${
        params.tags?.length ? ` ${params.tags.map((t) => `#${t.replace(/^#+/, "")}`).join(" ")}` : ""
      }`
        .trim()
        .slice(0, 500);
      const replyControlRaw =
        params.replyControl ?? (typeof settings.reply_control === "string" ? settings.reply_control : undefined);
      const validReplyModes = new Set([
        "everyone",
        "accounts_you_follow",
        "mentioned_only",
        "parent_post_author_only",
        "followers_only",
      ]);
      const replyControl = replyControlRaw && validReplyModes.has(replyControlRaw) ? replyControlRaw : undefined;
      const altText = params.altText ?? (typeof settings.alt_text === "string" ? settings.alt_text : undefined);
      const linkAttachment =
        params.linkAttachment ?? (typeof settings.link_attachment === "string" ? settings.link_attachment : undefined);
      const replyToId =
        params.replyToId ?? (typeof settings.reply_to_id === "string" ? settings.reply_to_id : undefined);
      const quotePostId =
        params.quotePostId ?? (typeof settings.quote_post_id === "string" ? settings.quote_post_id : undefined);
      const locationId =
        params.locationId ?? (typeof settings.location_id === "string" ? settings.location_id : undefined);

      const createThreadsContainer = async (payload: Record<string, unknown>) =>
        fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
          fetchFn(`${apiBase}/v1.0/${encodeURIComponent(threadsUserId)}/threads`, {
            method: "POST",
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          }),
        );

      let creationId = "";
      let mediaType: "TEXT" | "IMAGE" | "VIDEO" | "CAROUSEL" = "TEXT";
      if (mediaUrls.length >= 2) {
        mediaType = "CAROUSEL";
        const childIds: string[] = [];
        for (const u of mediaUrls.slice(0, 20)) {
          const isVid = /\.(?:mp4|mov)(?:$|\?)/i.test(u);
          const childCall = await createThreadsContainer({
            is_carousel_item: true,
            media_type: isVid ? "VIDEO" : "IMAGE",
            ...(isVid ? { video_url: u } : { image_url: u }),
            ...(!isVid && altText ? { alt_text: altText.slice(0, 1000) } : {}),
          });
          const cid = childCall.ok && typeof childCall.data.id === "string" ? childCall.data.id : "";
          if (!childCall.ok || !cid) {
            const err = childCall.ok ? classifyPlatformError(childCall.res.status, childCall.data) : childCall.error;
            return {
              ok: false,
              provider: "threads",
              code: "THREADS_CHILD_CONTAINER_FAILED",
              ...(err.status ? { status: err.status } : {}),
              errmsg: err.message,
              fallbackToBrowser: fallback,
              errorCategory: err.category,
              needsReauth: err.needsReauth,
            };
          }
          childIds.push(cid);
        }
        const parentCall = await createThreadsContainer({
          media_type: "CAROUSEL",
          children: childIds.join(","),
          text,
          ...(replyControl ? { reply_control: replyControl } : {}),
          ...(replyToId ? { reply_to_id: replyToId } : {}),
          ...(quotePostId ? { quote_post_id: quotePostId } : {}),
          ...(locationId ? { location_id: locationId } : {}),
        });
        creationId = parentCall.ok && typeof parentCall.data.id === "string" ? parentCall.data.id : "";
        if (!parentCall.ok || !creationId) {
          const err = parentCall.ok ? classifyPlatformError(parentCall.res.status, parentCall.data) : parentCall.error;
          return {
            ok: false,
            provider: "threads",
            code: "THREADS_CONTAINER_FAILED",
            ...(err.status ? { status: err.status } : {}),
            errmsg: err.message,
            fallbackToBrowser: fallback,
            errorCategory: err.category,
            needsReauth: err.needsReauth,
          };
        }
      } else {
        const singleUrl = mediaUrls[0];
        if (singleUrl) {
          mediaType = /\.(?:mp4|mov)(?:$|\?)/i.test(singleUrl) ? "VIDEO" : "IMAGE";
        }
        const containerCall = await createThreadsContainer({
          media_type: mediaType,
          text,
          ...(mediaType === "IMAGE" ? { image_url: singleUrl } : {}),
          ...(mediaType === "VIDEO" ? { video_url: singleUrl } : {}),
          ...(mediaType !== "TEXT" && altText ? { alt_text: altText.slice(0, 1000) } : {}),
          ...(mediaType === "TEXT" && linkAttachment ? { link_attachment: linkAttachment } : {}),
          ...(replyControl ? { reply_control: replyControl } : {}),
          ...(replyToId ? { reply_to_id: replyToId } : {}),
          ...(quotePostId ? { quote_post_id: quotePostId } : {}),
          ...(locationId ? { location_id: locationId } : {}),
        });
        creationId = containerCall.ok && typeof containerCall.data.id === "string" ? containerCall.data.id : "";
        if (!containerCall.ok || !creationId) {
          const err = containerCall.ok
            ? classifyPlatformError(containerCall.res.status, containerCall.data)
            : containerCall.error;
          return {
            ok: false,
            provider: "threads",
            code: "THREADS_CONTAINER_FAILED",
            ...(err.status ? { status: err.status } : {}),
            errmsg: err.message,
            fallbackToBrowser: fallback,
            errorCategory: err.category,
            needsReauth: err.needsReauth,
          };
        }
      }

      if (mediaType !== "TEXT") {
        for (let attempt = 0; attempt < maxPollAttempts; attempt += 1) {
          const stCall = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
            fetchFn(`${apiBase}/v1.0/${encodeURIComponent(creationId)}?fields=status,error_message`, {
              method: "GET",
              headers: { authorization: `Bearer ${token}` },
              signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            }),
          );
          if (!stCall.ok) break;
          const st = typeof stCall.data.status === "string" ? stCall.data.status.toUpperCase() : "";
          if (!st || st === "FINISHED" || st === "PUBLISHED") break;
          if (st === "ERROR" || st === "EXPIRED") {
            const err = classifyPlatformError(400, stCall.data);
            return {
              ok: false,
              provider: "threads",
              code: "THREADS_CONTAINER_PROCESSING_FAILED",
              errmsg: typeof stCall.data.error_message === "string" ? stCall.data.error_message : err.message,
              fallbackToBrowser: fallback,
              errorCategory: err.category,
            };
          }
          if (attempt < maxPollAttempts - 1) await sleep(pollIntervalMs);
        }
      }

      const pubCall = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
        fetchFn(`${apiBase}/v1.0/${encodeURIComponent(threadsUserId)}/threads_publish`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ creation_id: creationId }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }),
      );
      const postId = pubCall.ok && typeof pubCall.data.id === "string" ? pubCall.data.id : "";
      if (!pubCall.ok || !postId) {
        const err = pubCall.ok ? classifyPlatformError(pubCall.res.status, pubCall.data) : pubCall.error;
        return {
          ok: false,
          provider: "threads",
          code: "THREADS_PUBLISH_FAILED",
          ...(err.status ? { status: err.status } : {}),
          errmsg: err.message,
          fallbackToBrowser: fallback,
          errorCategory: err.category,
          needsReauth: err.needsReauth,
        };
      }

      let firstCommentId: string | undefined;
      let firstCommentError: string | undefined;
      if (params.firstComment?.trim()) {
        const cRes = await executeOfficialApiComment(
          {
            provider: "threads",
            targetIdOrUrl: postId,
            comment: params.firstComment.trim(),
            apiBaseUrl: apiBase,
            tokenUrl: params.tokenUrl,
            fetchFn,
          },
          cfg,
        );
        if (cRes.ok) firstCommentId = cRes.commentId;
        else firstCommentError = cRes.errmsg;
      }

      const handle = cfg.username || "threads";
      return {
        ok: true,
        provider: "threads",
        remoteId: postId,
        url: `https://www.threads.net/@${handle}/post/${postId}`,
        scheduled: false,
        ...(firstCommentId ? { firstCommentId } : {}),
        ...(firstCommentError ? { firstCommentError } : {}),
        metadata: { mediaType, creationId },
      };
    }

    // 7) Pinterest API v5 (supports both HTTPS image_url and local image_base64)
    if (provider === "pinterest") {
      const boardId =
        params.boardId?.trim() ||
        (typeof settings.boardId === "string" ? settings.boardId.trim() : "") ||
        cfg.defaultBoardId ||
        "";
      if (!boardId) {
        return {
          ok: false,
          provider: "pinterest",
          code: "PINTEREST_BOARD_ID_REQUIRED",
          errmsg: "Pinterest Pin creation requires a boardId (configure defaultBoardId or pass settings.boardId).",
          fallbackToBrowser: fallback,
          errorCategory: "validation",
        };
      }

      let mediaSource: Record<string, unknown> | null = null;
      const firstUrl = (params.mediaUrls ?? []).find(isHttpUrl);
      const firstLocalImg = params.imagePaths?.[0] || params.coverPath;
      if (firstUrl) {
        mediaSource = { source_type: "image_url", url: firstUrl };
      } else if (firstLocalImg && isAbsolute(firstLocalImg)) {
        const imgStat = await stat(firstLocalImg).catch(() => null);
        if (imgStat?.isFile() && imgStat.size > 0 && imgStat.size <= MAX_IMAGE_BYTES) {
          const buf = await readFile(firstLocalImg);
          mediaSource = {
            source_type: "image_base64",
            content_type: mimeForExt(firstLocalImg, "image/jpeg"),
            data: buf.toString("base64"),
          };
        }
      }
      if (!mediaSource) {
        return {
          ok: false,
          provider: "pinterest",
          code: "PINTEREST_MEDIA_REQUIRED",
          errmsg: "Pinterest Pin requires an image URL or local image file.",
          fallbackToBrowser: fallback,
          errorCategory: "validation",
        };
      }

      const link = params.link ?? (typeof settings.link === "string" ? settings.link : undefined);
      const altText =
        params.altText ??
        (typeof settings.altText === "string"
          ? settings.altText
          : typeof settings.alt_text === "string"
            ? settings.alt_text
            : undefined);

      const pinCall = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
        fetchFn(`${apiBase}/v5/pins`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            board_id: boardId,
            title: (params.title || "").trim().slice(0, 100),
            description: (params.content || params.description || "").trim().slice(0, 500),
            ...(link ? { link } : {}),
            ...(altText ? { alt_text: altText.slice(0, 500) } : {}),
            media_source: mediaSource,
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }),
      );
      const pinId = pinCall.ok && typeof pinCall.data.id === "string" ? pinCall.data.id : "";
      if (!pinCall.ok || !pinId) {
        const err = pinCall.ok ? classifyPlatformError(pinCall.res.status, pinCall.data) : pinCall.error;
        return {
          ok: false,
          provider: "pinterest",
          code: "PINTEREST_PUBLISH_FAILED",
          ...(err.status ? { status: err.status } : {}),
          errmsg: err.message,
          fallbackToBrowser: fallback,
          errorCategory: err.category,
          needsReauth: err.needsReauth,
        };
      }
      return {
        ok: true,
        provider: "pinterest",
        remoteId: pinId,
        url: `https://www.pinterest.com/pin/${pinId}/`,
        scheduled: false,
        metadata: { boardId },
      };
    }

    // 7b) Reddit BYO OAuth2 API (/api/submit, zero #hashtags, strict 429/403 stop without DOM fallback)
    if (provider === "reddit") {
      const subreddit = (
        params.subreddit ||
        (typeof settings.subreddit === "string" ? settings.subreddit : "") ||
        cfg.defaultSubreddit ||
        ""
      )
        .trim()
        .replace(/^https?:\/\/(?:www\.|old\.|new\.)?reddit\.com\/r\//i, "")
        .replace(/^\/?r\//i, "")
        .replace(/\/.*$/, "")
        .trim();
      if (!subreddit) {
        return {
          ok: false,
          provider: "reddit",
          code: "REDDIT_SUBREDDIT_REQUIRED",
          errmsg: "Reddit submission requires a target subreddit (pass params.subreddit or settings.subreddit).",
          fallbackToBrowser: false,
          errorCategory: "validation",
        };
      }
      const linkUrl = params.link || (typeof settings.url === "string" ? settings.url : "");
      const postKind: "self" | "link" =
        params.postKind || (settings.postKind === "link" || (!params.content?.trim() && linkUrl) ? "link" : "self");
      const form = new URLSearchParams({
        api_type: "json",
        sr: subreddit,
        kind: postKind,
        title: (params.title || "").trim().slice(0, 300),
        resubmit: "false",
        sendreplies: "true",
      });
      if (postKind === "link" && linkUrl) {
        form.set("url", linkUrl.trim());
      } else {
        // Never append #hashtags on Reddit (anti-spam rule)
        form.set("text", (params.content || params.description || "").trim());
      }
      const flairId = params.flairId || (typeof settings.flairId === "string" ? settings.flairId.trim() : "");
      const flairText = params.flairText || (typeof settings.flair === "string" ? settings.flair.trim() : "");
      if (flairId) form.set("flair_id", flairId);
      if (flairText) form.set("flair_text", flairText);

      const submitCall = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
        fetchFn(`${apiBase}/api/submit`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "user-agent": buildRedditUserAgent(cfg),
            "content-type": "application/x-www-form-urlencoded",
          },
          body: form.toString(),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }),
      );
      if (!submitCall.ok) {
        const err = submitCall.error;
        const allowFallback = err.status === 429 || err.status === 403 ? false : fallback && err.fallbackToBrowser;
        return {
          ok: false,
          provider: "reddit",
          code:
            err.status === 429
              ? "REDDIT_RATE_LIMITED"
              : err.status === 403
                ? "REDDIT_FORBIDDEN"
                : "REDDIT_SUBMIT_FAILED",
          ...(err.status ? { status: err.status } : {}),
          errmsg: err.message,
          fallbackToBrowser: allowFallback,
          errorCategory: err.category,
          needsReauth: err.needsReauth,
        };
      }

      const jsonObj = (submitCall.data.json ?? {}) as Record<string, unknown>;
      const errors = Array.isArray(jsonObj.errors) ? (jsonObj.errors as unknown[]) : [];
      if (errors.length > 0) {
        const errMsg = JSON.stringify(errors);
        const stopFallback = /RATELIMIT|USER_SUSPENDED|BAD_CAPTCHA|FORBIDDEN|SUBREDDIT_NOTALLOWED|NO_TEXT/i.test(
          errMsg,
        );
        return {
          ok: false,
          provider: "reddit",
          code: /RATELIMIT/i.test(errMsg)
            ? "REDDIT_RATE_LIMITED"
            : /USER_SUSPENDED/i.test(errMsg)
              ? "REDDIT_ACCOUNT_SUSPENDED"
              : "REDDIT_SUBMIT_REJECTED",
          errmsg: errMsg,
          fallbackToBrowser: !stopFallback && fallback,
          errorCategory: /RATELIMIT/i.test(errMsg) ? "rate_limit" : "platform_policy",
        };
      }

      const resData = (jsonObj.data ?? {}) as Record<string, unknown>;
      const postId = typeof resData.id === "string" ? resData.id : typeof resData.name === "string" ? resData.name : "";
      const url = typeof resData.url === "string" ? resData.url : "";
      if (!postId && !url) {
        return {
          ok: false,
          provider: "reddit",
          code: "REDDIT_SUBMIT_MISSING_RECEIPT",
          errmsg: "Reddit /api/submit returned ok without post id or URL.",
          fallbackToBrowser: false,
          errorCategory: "unknown",
        };
      }
      return {
        ok: true,
        provider: "reddit",
        remoteId: postId || url,
        url: url || `https://www.reddit.com/r/${encodeURIComponent(subreddit)}/comments/${encodeURIComponent(postId)}/`,
        scheduled: false,
        metadata: { subreddit, postKind, ...(flairId ? { flairId } : {}) },
      };
    }

    // 8) Facebook Pages Graph API (text / single photo / multi-photo / video + clear emptyAccountHint)
    const pageId =
      params.pageId?.trim() ||
      (typeof settings.page_id === "string" ? settings.page_id.trim() : "") ||
      cfg.pageId ||
      "";
    if (!pageId) {
      return {
        ok: false,
        provider: "facebook",
        code: "FACEBOOK_PAGE_ID_MISSING",
        errmsg: "Facebook Page ID is not configured.",
        emptyAccountHint:
          "Facebook Graph API requires a Facebook Page ID (personal profiles are not supported by Meta Pages API). Configure pageId or create a Facebook Page first.",
        fallbackToBrowser: fallback,
        errorCategory: "validation",
      };
    }

    const message = `${params.title ? `${params.title}\n\n` : ""}${params.content || ""}${
      params.tags?.length ? `\n\n${params.tags.map((t) => `#${t.replace(/^#+/, "")}`).join(" ")}` : ""
    }`.trim();
    const link = params.link ?? (typeof settings.link === "string" ? settings.link : undefined);
    const embeddable = params.embeddable ?? (typeof settings.embeddable === "boolean" ? settings.embeddable : true);

    const mediaUrls = (params.mediaUrls ?? []).filter(isHttpUrl);
    const localImages = (params.imagePaths ?? []).filter((p) => Boolean(p && isAbsolute(p)));
    const hasLocalVideo = Boolean(params.videoPath && isAbsolute(params.videoPath));
    const remoteVideoUrl = mediaUrls.find((u) => /\.(?:mp4|mov|webm)(?:$|\?)/i.test(u));

    let postId = "";
    if (hasLocalVideo || remoteVideoUrl) {
      const vidCall = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, async (token) => {
        if (hasLocalVideo && params.videoPath) {
          const buf = await readFile(params.videoPath);
          const form = new FormData();
          form.set(
            "source",
            new Blob([toArrayBuffer(buf)], { type: mimeForExt(params.videoPath, "video/mp4") }),
            basename(params.videoPath),
          );
          if (params.title) form.set("title", params.title.slice(0, 255));
          if (message) form.set("description", message);
          form.set("embeddable", String(embeddable));
          return fetchFn(`${apiBase}/v21.0/${encodeURIComponent(pageId)}/videos`, {
            method: "POST",
            headers: { authorization: `Bearer ${token}` },
            body: form,
            signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
          });
        }
        return fetchFn(`${apiBase}/v21.0/${encodeURIComponent(pageId)}/videos`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({
            file_url: remoteVideoUrl,
            ...(params.title ? { title: params.title.slice(0, 255) } : {}),
            description: message,
            embeddable,
          }),
          signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
        });
      });
      postId = vidCall.ok && typeof vidCall.data.id === "string" ? vidCall.data.id : "";
      if (!vidCall.ok || !postId) {
        const err = vidCall.ok ? classifyPlatformError(vidCall.res.status, vidCall.data) : vidCall.error;
        return {
          ok: false,
          provider: "facebook",
          code: "FACEBOOK_VIDEO_PUBLISH_FAILED",
          ...(err.status ? { status: err.status } : {}),
          errmsg: err.message,
          fallbackToBrowser: fallback,
          errorCategory: err.category,
          needsReauth: err.needsReauth,
        };
      }
    } else if (localImages.length + mediaUrls.length > 1) {
      // Multi-photo: upload unpublished photos then attach to /feed
      const attachedMedia: Array<{ media_fbid: string }> = [];
      const photoSources: Array<{ kind: "url" | "file"; value: string }> = [
        ...mediaUrls.map((value) => ({ kind: "url" as const, value })),
        ...localImages.map((value) => ({ kind: "file" as const, value })),
      ].slice(0, 10);
      for (const src of photoSources) {
        const upCall = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, async (token) => {
          if (src.kind === "file") {
            const buf = await readFile(src.value);
            const form = new FormData();
            form.set(
              "source",
              new Blob([toArrayBuffer(buf)], { type: mimeForExt(src.value, "image/jpeg") }),
              basename(src.value),
            );
            form.set("published", "false");
            return fetchFn(`${apiBase}/v21.0/${encodeURIComponent(pageId)}/photos`, {
              method: "POST",
              headers: { authorization: `Bearer ${token}` },
              body: form,
              signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
            });
          }
          return fetchFn(`${apiBase}/v21.0/${encodeURIComponent(pageId)}/photos`, {
            method: "POST",
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify({ url: src.value, published: false }),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          });
        });
        const fbid = upCall.ok && typeof upCall.data.id === "string" ? upCall.data.id : "";
        if (!upCall.ok || !fbid) {
          const err = upCall.ok ? classifyPlatformError(upCall.res.status, upCall.data) : upCall.error;
          return {
            ok: false,
            provider: "facebook",
            code: "FACEBOOK_PHOTO_UPLOAD_FAILED",
            ...(err.status ? { status: err.status } : {}),
            errmsg: err.message,
            fallbackToBrowser: fallback,
            errorCategory: err.category,
            needsReauth: err.needsReauth,
          };
        }
        attachedMedia.push({ media_fbid: fbid });
      }
      const feedCall = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
        fetchFn(`${apiBase}/v21.0/${encodeURIComponent(pageId)}/feed`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({
            message,
            attached_media: attachedMedia,
            ...(link ? { link } : {}),
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }),
      );
      postId = feedCall.ok && typeof feedCall.data.id === "string" ? feedCall.data.id : "";
      if (!feedCall.ok || !postId) {
        const err = feedCall.ok ? classifyPlatformError(feedCall.res.status, feedCall.data) : feedCall.error;
        return {
          ok: false,
          provider: "facebook",
          code: "FACEBOOK_FEED_PUBLISH_FAILED",
          ...(err.status ? { status: err.status } : {}),
          errmsg: err.message,
          fallbackToBrowser: fallback,
          errorCategory: err.category,
          needsReauth: err.needsReauth,
        };
      }
    } else if (localImages.length === 1 || mediaUrls.length === 1) {
      // Single photo
      const isFile = localImages.length === 1;
      const singleSrc = isFile ? localImages[0] : mediaUrls[0];
      const photoCall = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, async (token) => {
        if (isFile) {
          const buf = await readFile(singleSrc);
          const form = new FormData();
          form.set(
            "source",
            new Blob([toArrayBuffer(buf)], { type: mimeForExt(singleSrc, "image/jpeg") }),
            basename(singleSrc),
          );
          form.set("caption", message);
          form.set("published", "true");
          return fetchFn(`${apiBase}/v21.0/${encodeURIComponent(pageId)}/photos`, {
            method: "POST",
            headers: { authorization: `Bearer ${token}` },
            body: form,
            signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
          });
        }
        return fetchFn(`${apiBase}/v21.0/${encodeURIComponent(pageId)}/photos`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ url: singleSrc, caption: message, published: true }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      });
      postId = photoCall.ok
        ? (typeof photoCall.data.post_id === "string" && photoCall.data.post_id) ||
          (typeof photoCall.data.id === "string" && photoCall.data.id) ||
          ""
        : "";
      if (!photoCall.ok || !postId) {
        const err = photoCall.ok ? classifyPlatformError(photoCall.res.status, photoCall.data) : photoCall.error;
        return {
          ok: false,
          provider: "facebook",
          code: "FACEBOOK_PHOTO_PUBLISH_FAILED",
          ...(err.status ? { status: err.status } : {}),
          errmsg: err.message,
          fallbackToBrowser: fallback,
          errorCategory: err.category,
          needsReauth: err.needsReauth,
        };
      }
    } else {
      // Text / Link Page post
      const feedCall = await fetchJsonWith401Retry(cfg, { tokenUrl: params.tokenUrl, fetchFn }, (token) =>
        fetchFn(`${apiBase}/v21.0/${encodeURIComponent(pageId)}/feed`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({
            message,
            ...(link ? { link } : {}),
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }),
      );
      postId = feedCall.ok && typeof feedCall.data.id === "string" ? feedCall.data.id : "";
      if (!feedCall.ok || !postId) {
        const err = feedCall.ok ? classifyPlatformError(feedCall.res.status, feedCall.data) : feedCall.error;
        return {
          ok: false,
          provider: "facebook",
          code: "FACEBOOK_FEED_PUBLISH_FAILED",
          ...(err.status ? { status: err.status } : {}),
          errmsg: err.message,
          fallbackToBrowser: fallback,
          errorCategory: err.category,
          needsReauth: err.needsReauth,
        };
      }
    }

    let firstCommentId: string | undefined;
    let firstCommentError: string | undefined;
    if (params.firstComment?.trim()) {
      const cRes = await executeOfficialApiComment(
        {
          provider: "facebook",
          targetIdOrUrl: postId,
          comment: params.firstComment.trim(),
          apiBaseUrl: apiBase,
          tokenUrl: params.tokenUrl,
          fetchFn,
        },
        cfg,
      );
      if (cRes.ok) firstCommentId = cRes.commentId;
      else firstCommentError = cRes.errmsg;
    }

    return {
      ok: true,
      provider: "facebook",
      remoteId: postId,
      url: `https://www.facebook.com/${postId}`,
      scheduled: false,
      ...(firstCommentId ? { firstCommentId } : {}),
      ...(firstCommentError ? { firstCommentError } : {}),
      metadata: { pageId, embeddable },
    };
  } catch (err) {
    const classified = classifyPlatformError(undefined, err instanceof Error ? err.message : String(err));
    return {
      ok: false,
      provider,
      code: "OFFICIAL_API_NETWORK_ERROR",
      errmsg: classified.message,
      fallbackToBrowser: fallback,
      errorCategory: classified.category,
    };
  }
}
