// Global Official API Hybrid Engine for PostPilot (YouTube Data API v3, LinkedIn UGC/Posts API v2, X API v2).
// Persists user OAuth credentials locally in ${POSTPILOT_HOME}/official-apis.json (0600, never echoed),
// executes official API publishing + first-comment CTAs when configured, and signals `fallbackToBrowser: true`
// whenever quotas, permissions, or media tiers block API delivery so the scheduler seamlessly falls back to local Chrome.
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, extname, isAbsolute, join } from "node:path";
import { resolvePostPilotHome } from "./wechat-mp.js";

export type OfficialApiProvider = "youtube" | "linkedin" | "x";

export const PLATFORM_TO_OFFICIAL_PROVIDER: Record<string, OfficialApiProvider> = {
  VIDEO_YOUTUBE: "youtube",
  DYNAMIC_LINKEDIN: "linkedin",
  DYNAMIC_X: "x",
};

const DEFAULT_API_BASES: Record<OfficialApiProvider, string> = {
  youtube: "https://www.googleapis.com",
  linkedin: "https://api.linkedin.com",
  x: "https://api.x.com",
};

const DEFAULT_TOKEN_URLS: Record<OfficialApiProvider, string> = {
  youtube: "https://oauth2.googleapis.com/token",
  linkedin: "https://www.linkedin.com/oauth/v2/accessToken",
  x: "https://api.x.com/2/oauth2/token",
};

const REQUEST_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 180_000;
const TOKEN_REFRESH_LEAD_MS = 300_000;
const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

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
  authorUrn?: string;
  channelTitle?: string;
  username?: string;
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
  scheduledAtMs?: number;
  firstComment?: string;
  privacyStatus?: "public" | "unlisted" | "private";
  apiBaseUrl?: string;
  uploadBaseUrl?: string;
  tokenUrl?: string;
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
    }
  | {
      ok: false;
      provider: OfficialApiProvider;
      code: string;
      status?: number;
      errmsg: string;
      fallbackToBrowser: boolean;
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

interface TokenCacheEntry {
  token: string;
  expiresAtMs: number;
}

const tokenCache = new Map<string, TokenCacheEntry>();

export function clearLocalOfficialApiTokenCache(): void {
  tokenCache.clear();
}

export function resolveOfficialProviderForPlatform(platform: string): OfficialApiProvider | null {
  return PLATFORM_TO_OFFICIAL_PROVIDER[platform] ?? null;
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
  if (raw === "youtube" || raw === "linkedin" || raw === "x") return raw;
  if (typeof raw === "string") {
    const key = raw.trim().toLowerCase();
    if (key === "video_youtube" || key === "yt") return "youtube";
    if (key === "dynamic_linkedin" || key === "li") return "linkedin";
    if (key === "dynamic_x" || key === "twitter") return "x";
  }
  return null;
}

function sanitizePrivacy(raw: unknown): "public" | "unlisted" | "private" {
  if (raw === "unlisted" || raw === "private") return raw;
  return "public";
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
  };
  const id =
    typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : `${provider}:api:${idx === 0 ? "default" : idx + 1}`;
  return {
    id,
    provider,
    label: typeof raw.label === "string" && raw.label.trim() ? raw.label.trim() : defaultLabels[provider],
    enabled: raw.enabled !== false,
    fallbackToBrowser: raw.fallbackToBrowser !== false,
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
    const exact = matching.find((c) => c.id === target || c.authorUrn === target || c.username === target);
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
    ...(cfg.authorUrn ? { authorUrn: cfg.authorUrn } : {}),
    ...(cfg.channelTitle ? { channelTitle: cfg.channelTitle } : {}),
    ...(cfg.username ? { username: cfg.username } : {}),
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
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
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

async function resolveAccessToken(
  cfg: OfficialApiConnectorConfig,
  opts?: { tokenUrl?: string; fetchFn?: typeof fetch; forceRefresh?: boolean },
): Promise<{ ok: true; accessToken: string } | { ok: false; code: string; errmsg: string }> {
  const fetchFn = opts?.fetchFn ?? fetch;
  const now = Date.now();
  const tokenKey = createHash("sha256")
    .update(`${cfg.provider}|${cfg.id}|${cfg.refreshToken || cfg.accessToken || ""}`, "utf8")
    .digest("hex")
    .slice(0, 16);

  if (!opts?.forceRefresh) {
    const cached = tokenCache.get(tokenKey);
    if (cached && cached.expiresAtMs - now > TOKEN_REFRESH_LEAD_MS) {
      return { ok: true, accessToken: cached.token };
    }
    if (cfg.accessToken && (!cfg.tokenExpiresAtMs || cfg.tokenExpiresAtMs - now > TOKEN_REFRESH_LEAD_MS)) {
      return { ok: true, accessToken: cfg.accessToken };
    }
  }

  if (!cfg.refreshToken || !cfg.clientId) {
    if (cfg.accessToken) return { ok: true, accessToken: cfg.accessToken };
    return {
      ok: false,
      code: "OFFICIAL_API_TOKEN_MISSING",
      errmsg: "Access token or OAuth refresh credentials missing.",
    };
  }

  const tokenUrl = opts?.tokenUrl || cfg.tokenUrl || DEFAULT_TOKEN_URLS[cfg.provider];
  const form = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: cfg.refreshToken,
    client_id: cfg.clientId,
  });
  if (cfg.clientSecret) {
    form.set("client_secret", cfg.clientSecret);
  }
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
  };
  if (cfg.provider === "x" && cfg.clientSecret) {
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
    };
  }

  const data = await parseJsonLoose(res);
  const newToken = typeof data.access_token === "string" ? data.access_token.trim() : "";
  if (!res.ok || !newToken) {
    return {
      ok: false,
      code: "OFFICIAL_API_TOKEN_REFRESH_FAILED",
      errmsg: extractApiErrorMessage(data, `Token refresh HTTP ${res.status}`),
    };
  }
  const expiresIn = typeof data.expires_in === "number" && data.expires_in > 0 ? data.expires_in : 3600;
  const expiresAtMs = now + expiresIn * 1000;
  tokenCache.set(tokenKey, { token: newToken, expiresAtMs });
  return { ok: true, accessToken: newToken };
}

export async function verifyOfficialApiCredentials(
  cfg: OfficialApiConnectorConfig,
  opts?: { apiBaseUrl?: string; tokenUrl?: string; fetchFn?: typeof fetch },
): Promise<
  | { ok: true; checkedAt: string; authorUrn?: string; channelTitle?: string; username?: string }
  | { ok: false; code: string; status?: number; errmsg: string }
> {
  const fetchFn = opts?.fetchFn ?? fetch;
  const tokenRes = await resolveAccessToken(cfg, { tokenUrl: opts?.tokenUrl, fetchFn });
  if (!tokenRes.ok) return tokenRes;

  const apiBase = (opts?.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES[cfg.provider]).replace(/\/+$/, "");
  const headers = {
    authorization: `Bearer ${tokenRes.accessToken}`,
    ...(cfg.provider === "linkedin" ? { "X-Restli-Protocol-Version": "2.0.0" } : {}),
  };

  let endpoint = "";
  if (cfg.provider === "youtube") endpoint = `${apiBase}/youtube/v3/channels?part=snippet&mine=true`;
  else if (cfg.provider === "linkedin") endpoint = `${apiBase}/v2/userinfo`;
  else endpoint = `${apiBase}/2/users/me`;

  let res: Response;
  try {
    res = await fetchFn(endpoint, { method: "GET", headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (err) {
    return { ok: false, code: "OFFICIAL_API_NETWORK_ERROR", errmsg: err instanceof Error ? err.message : String(err) };
  }
  const data = await parseJsonLoose(res);
  if (!res.ok) {
    return {
      ok: false,
      code: res.status === 401 || res.status === 403 ? "OFFICIAL_API_UNAUTHORIZED" : "OFFICIAL_API_VERIFY_FAILED",
      status: res.status,
      errmsg: extractApiErrorMessage(data, `Verify HTTP ${res.status}`),
    };
  }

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
  const userObj = (
    data.data && typeof data.data === "object" ? (data.data as Record<string, unknown>) : data
  ) as Record<string, unknown>;
  const username = typeof userObj.username === "string" ? userObj.username : undefined;
  return { ok: true, checkedAt, ...(username ? { username } : {}) };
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
  authorUrn?: string;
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
  verifyError?: { code: string; status?: number; errmsg: string };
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
      fallbackToBrowser: input.fallbackToBrowser ?? existing?.fallbackToBrowser ?? true,
      clientId,
      clientSecret,
      accessToken,
      refreshToken,
      authorUrn: input.authorUrn?.trim() || existing?.authorUrn,
      channelTitle: existing?.channelTitle,
      username: existing?.username,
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

  let verifyError: { code: string; status?: number; errmsg: string } | undefined;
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
    } else {
      candidate.verifiedAt = null;
      candidate.lastError = check.errmsg;
      verifyError = { code: check.code, ...(check.status ? { status: check.status } : {}), errmsg: check.errmsg };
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
  const statusMatch = raw.match(/(?:x\.com|twitter\.com)\/[^/]+\/status\/(\d+)/i);
  if (statusMatch?.[1]) return statusMatch[1];
  if (/^\d{6,30}$/.test(raw)) return raw;
  return null;
}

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
      fallbackToBrowser: true,
    };
  }
  const targetId = extractOfficialTargetId(provider, params.targetIdOrUrl);
  if (!targetId) {
    return {
      ok: false,
      provider,
      code: "OFFICIAL_API_INVALID_TARGET",
      errmsg: `Could not extract ${provider} post/video ID from target URL.`,
      fallbackToBrowser: true,
    };
  }
  const fetchFn = params.fetchFn ?? fetch;
  const tokenRes = await resolveAccessToken(cfg, { tokenUrl: params.tokenUrl, fetchFn });
  if (!tokenRes.ok) {
    return {
      ok: false,
      provider,
      code: tokenRes.code,
      errmsg: tokenRes.errmsg,
      fallbackToBrowser: cfg.fallbackToBrowser !== false,
    };
  }
  const apiBase = (params.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES[provider]).replace(/\/+$/, "");

  try {
    if (provider === "youtube") {
      const res = await fetchFn(`${apiBase}/youtube/v3/commentThreads?part=snippet`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${tokenRes.accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          snippet: {
            videoId: targetId,
            topLevelComment: { snippet: { textOriginal: text } },
          },
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const data = await parseJsonLoose(res);
      const commentId = typeof data.id === "string" ? data.id : "";
      if (!res.ok || !commentId) {
        return {
          ok: false,
          provider,
          code: "YOUTUBE_COMMENT_FAILED",
          errmsg: extractApiErrorMessage(data, `YouTube comment HTTP ${res.status}`),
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
          fallbackToBrowser: cfg.fallbackToBrowser !== false,
        };
      }
      const res = await fetchFn(`${apiBase}/v2/socialActions/${encodeURIComponent(targetId)}/comments`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${tokenRes.accessToken}`,
          "content-type": "application/json",
          "X-Restli-Protocol-Version": "2.0.0",
        },
        body: JSON.stringify({
          actor: cfg.authorUrn,
          message: { text },
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const data = await parseJsonLoose(res);
      const commentId =
        (typeof data.id === "string" && data.id) ||
        (typeof data.$URN === "string" && data.$URN) ||
        res.headers.get("x-restli-id") ||
        "";
      if (!res.ok || !commentId) {
        return {
          ok: false,
          provider,
          code: "LINKEDIN_COMMENT_FAILED",
          errmsg: extractApiErrorMessage(data, `LinkedIn comment HTTP ${res.status}`),
          fallbackToBrowser: cfg.fallbackToBrowser !== false,
        };
      }
      return { ok: true, provider, commentId };
    }

    const res = await fetchFn(`${apiBase}/2/tweets`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${tokenRes.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        text: text.slice(0, 280),
        reply: { in_reply_to_tweet_id: targetId },
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const data = await parseJsonLoose(res);
    const inner = (
      data.data && typeof data.data === "object" ? (data.data as Record<string, unknown>) : data
    ) as Record<string, unknown>;
    const commentId = typeof inner.id === "string" ? inner.id : "";
    if (!res.ok || !commentId) {
      return {
        ok: false,
        provider,
        code: "X_REPLY_FAILED",
        errmsg: extractApiErrorMessage(data, `X reply HTTP ${res.status}`),
        fallbackToBrowser: cfg.fallbackToBrowser !== false,
      };
    }
    return { ok: true, provider, commentId };
  } catch (err) {
    return {
      ok: false,
      provider,
      code: "OFFICIAL_API_COMMENT_NETWORK_ERROR",
      errmsg: err instanceof Error ? err.message : String(err),
      fallbackToBrowser: cfg.fallbackToBrowser !== false,
    };
  }
}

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
      fallbackToBrowser: true,
    };
  }

  const fetchFn = params.fetchFn ?? fetch;
  const fallback = cfg.fallbackToBrowser !== false;
  const tokenRes = await resolveAccessToken(cfg, { tokenUrl: params.tokenUrl, fetchFn });
  if (!tokenRes.ok) {
    return { ok: false, provider, code: tokenRes.code, errmsg: tokenRes.errmsg, fallbackToBrowser: fallback };
  }
  const accessToken = tokenRes.accessToken;
  const apiBase = (params.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_API_BASES[provider]).replace(/\/+$/, "");
  const uploadBase = (params.uploadBaseUrl || cfg.uploadBaseUrl || apiBase).replace(/\/+$/, "");
  const warnings: string[] = [];

  try {
    if (provider === "youtube") {
      if (!params.videoPath || !isAbsolute(params.videoPath)) {
        return {
          ok: false,
          provider,
          code: "YOUTUBE_VIDEO_PATH_REQUIRED",
          errmsg: "A local videoPath is required for YouTube Data API resumable upload.",
          fallbackToBrowser: fallback,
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
        };
      }
      const videoMime = mimeForExt(params.videoPath, "video/mp4");
      const now = Date.now();
      const isFutureSchedule = Boolean(params.scheduledAtMs && params.scheduledAtMs > now + 5 * 60_000);
      const privacyStatus = isFutureSchedule ? "private" : (params.privacyStatus ?? cfg.privacyStatus ?? "public");
      const metadata = {
        snippet: {
          title: (params.title || basename(params.videoPath)).trim().slice(0, 100),
          description: (params.content || params.description || "").trim().slice(0, 5000),
          ...(Array.isArray(params.tags) && params.tags.length ? { tags: params.tags.slice(0, 30) } : {}),
        },
        status: {
          privacyStatus,
          ...(isFutureSchedule && params.scheduledAtMs
            ? { publishAt: new Date(params.scheduledAtMs).toISOString() }
            : {}),
          selfDeclaredMadeForKids: false,
        },
      };

      const initRes = await fetchFn(`${uploadBase}/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json; charset=UTF-8",
          "X-Upload-Content-Type": videoMime,
          "X-Upload-Content-Length": String(videoStat.size),
        },
        body: JSON.stringify(metadata),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const uploadLocation = initRes.headers.get("location") || "";
      if (!initRes.ok || !uploadLocation) {
        const errData = await parseJsonLoose(initRes);
        return {
          ok: false,
          provider,
          code: initRes.status === 403 || initRes.status === 429 ? "YOUTUBE_QUOTA_OR_FORBIDDEN" : "YOUTUBE_INIT_FAILED",
          status: initRes.status,
          errmsg: extractApiErrorMessage(errData, `YouTube resumable init HTTP ${initRes.status}`),
          fallbackToBrowser: fallback,
        };
      }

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
        return {
          ok: false,
          provider,
          code: "YOUTUBE_UPLOAD_FAILED",
          status: putRes.status,
          errmsg: extractApiErrorMessage(putData, `YouTube upload HTTP ${putRes.status}`),
          fallbackToBrowser: fallback,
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
        };
      }
      const tagText = params.tags?.length ? `\n\n${params.tags.map((t) => `#${t.replace(/^#+/, "")}`).join(" ")}` : "";
      const commentary = `${params.title ? `${params.title}\n\n` : ""}${params.content || ""}${tagText}`.trim();

      let mediaUrn: string | undefined;
      const firstImage = params.imagePaths?.[0];
      if (firstImage && isAbsolute(firstImage)) {
        const imgStat = await stat(firstImage).catch(() => null);
        if (imgStat?.isFile() && imgStat.size > 0 && imgStat.size <= MAX_IMAGE_BYTES) {
          const regRes = await fetchFn(`${apiBase}/v2/assets?action=registerUpload`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${accessToken}`,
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
          });
          const regJson = await parseJsonLoose(regRes);
          const val = (
            regJson.value && typeof regJson.value === "object" ? (regJson.value as Record<string, unknown>) : {}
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
          if (regRes.ok && uploadUrl && assetUrn) {
            const imgBytes = await readFile(firstImage);
            const upRes = await fetchFn(uploadUrl, {
              method: "PUT",
              headers: {
                authorization: `Bearer ${accessToken}`,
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

      const shareContent: Record<string, unknown> = {
        shareCommentary: { text: commentary },
        shareMediaCategory: mediaUrn ? "IMAGE" : "NONE",
        ...(mediaUrn ? { media: [{ status: "READY", media: mediaUrn }] } : {}),
      };
      const postRes = await fetchFn(`${apiBase}/v2/ugcPosts`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
          "X-Restli-Protocol-Version": "2.0.0",
        },
        body: JSON.stringify({
          author: cfg.authorUrn,
          lifecycleState: "PUBLISHED",
          specificContent: { "com.linkedin.ugc.ShareContent": shareContent },
          visibility: { "com.linkedin.ugc.MemberNetworkVisibility": "PUBLIC" },
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const postData = await parseJsonLoose(postRes);
      const postUrn = (typeof postData.id === "string" && postData.id) || postRes.headers.get("x-restli-id") || "";
      if (!postRes.ok || !postUrn) {
        return {
          ok: false,
          provider: "linkedin",
          code: "LINKEDIN_PUBLISH_FAILED",
          status: postRes.status,
          errmsg: extractApiErrorMessage(postData, `LinkedIn ugcPosts HTTP ${postRes.status}`),
          fallbackToBrowser: fallback,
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

    // X API v2
    if (params.videoPath || (Array.isArray(params.imagePaths) && params.imagePaths.length > 0)) {
      return {
        ok: false,
        provider: "x",
        code: "X_MEDIA_FALLBACK_BROWSER",
        errmsg: "Media post routed to signed-in browser session to avoid paid X media API tier restrictions.",
        fallbackToBrowser: fallback,
      };
    }
    const xTags = params.tags?.length ? ` ${params.tags.map((t) => `#${t.replace(/^#+/, "")}`).join(" ")}` : "";
    const tweetText = `${params.title ? `${params.title}\n` : ""}${params.content || ""}${xTags}`.trim().slice(0, 280);
    const tweetRes = await fetchFn(`${apiBase}/2/tweets`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ text: tweetText }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const tweetJson = await parseJsonLoose(tweetRes);
    const inner = (
      tweetJson.data && typeof tweetJson.data === "object" ? (tweetJson.data as Record<string, unknown>) : tweetJson
    ) as Record<string, unknown>;
    const tweetId = typeof inner.id === "string" ? inner.id : "";
    if (!tweetRes.ok || !tweetId) {
      return {
        ok: false,
        provider: "x",
        code: tweetRes.status === 429 || tweetRes.status === 403 ? "X_API_QUOTA_OR_TIER" : "X_PUBLISH_FAILED",
        status: tweetRes.status,
        errmsg: extractApiErrorMessage(tweetJson, `X tweets HTTP ${tweetRes.status}`),
        fallbackToBrowser: fallback,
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
    };
  } catch (err) {
    return {
      ok: false,
      provider,
      code: "OFFICIAL_API_NETWORK_ERROR",
      errmsg: err instanceof Error ? err.message : String(err),
      fallbackToBrowser: fallback,
    };
  }
}
