// Official WeChat Official Account (微信公众号) Direct & Console-Proxied API Engine.
// Supports both direct WeChat API calls (stable_token -> uploadimg -> add_material -> draft/add -> freepublish/submit)
// and fixed-IP Console proxy forwarding so residential IPs never struggle with WeChat's IP whitelist.
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, isAbsolute, join } from "node:path";

export const DEFAULT_WECHAT_MP_API_BASE = "https://api.weixin.qq.com";
const MAX_MEDIA_BYTES = 5 * 1024 * 1024;
const TOKEN_REFRESH_LEAD_MS = 300_000;
const REQUEST_TIMEOUT_MS = 25_000;

export type WeChatMpAccountType = "service" | "subscription_verified" | "subscription_personal";
export type WeChatMpPublishMode = "draft_only" | "freepublish";

export interface WeChatMpLocalConfig {
  id?: string;
  label?: string;
  mode: "direct" | "console_proxy";
  appId?: string;
  appSecret?: string;
  consoleOrigin?: string;
  pairKey?: string;
  accountType: WeChatMpAccountType;
  defaultPublishMode: WeChatMpPublishMode;
  verifiedAt?: string | null;
  lastError?: string | null;
  updatedAt: string;
}

export interface WeChatMpAccountSummary {
  id: string;
  label: string;
  mode: "direct" | "console_proxy";
  appIdMasked?: string;
  consoleOrigin?: string;
  accountType: WeChatMpAccountType;
  defaultPublishMode: WeChatMpPublishMode;
  verifiedAt?: string | null;
  lastError?: string | null;
  updatedAt: string;
}

export interface WeChatMpConfigSummary {
  configured: boolean;
  id?: string;
  label?: string;
  mode?: "direct" | "console_proxy";
  appIdMasked?: string;
  consoleOrigin?: string;
  accountType?: WeChatMpAccountType;
  defaultPublishMode?: WeChatMpPublishMode;
  verifiedAt?: string | null;
  lastError?: string | null;
  updatedAt?: string;
  accounts?: WeChatMpAccountSummary[];
}

export interface WeChatMpPublishParams {
  accountId?: string;
  appId?: string;
  title: string;
  contentHtml: string;
  author?: string;
  digest?: string;
  contentSourceUrl?: string;
  coverPath?: string;
  coverImageUrl?: string;
  coverImageDataUrl?: string;
  coverThumbMediaId?: string;
  publishMode?: WeChatMpPublishMode;
  needOpenComment?: 0 | 1;
  onlyFansCanComment?: 0 | 1;
  apiBaseUrl?: string;
  fetchFn?: typeof fetch;
}

export type WeChatMpPublishReceipt =
  | {
      ok: true;
      via: "direct" | "console_proxy";
      mode: WeChatMpPublishMode;
      draftMediaId: string;
      thumbMediaId?: string;
      publishId?: string;
      msgDataId?: string;
      rewrittenImageCount?: number;
      warnings?: string[];
    }
  | {
      ok: false;
      code: string;
      errcode?: number;
      errmsg: string;
      egressIp?: string;
      draftMediaId?: string;
      fallbackToBrowserDraft?: boolean;
    };

interface TokenCacheEntry {
  token: string;
  expiresAtMs: number;
}

const tokenCache = new Map<string, TokenCacheEntry>();

export function clearLocalWeChatTokenCache(): void {
  tokenCache.clear();
}

export function resolvePostPilotHome(): string {
  return process.env.POSTPILOT_HOME?.trim() || join(homedir(), ".postpilot");
}

function wechatConfigFilePath(): string {
  return join(resolvePostPilotHome(), "wechat-mp.json");
}

export function maskWeChatAppId(appId: string): string {
  const trimmed = appId.trim();
  if (trimmed.length <= 8) return `${trimmed.slice(0, 4)}****`;
  return `${trimmed.slice(0, 6)}****${trimmed.slice(-4)}`;
}

export function extractWeChatEgressIp(errmsg: string): string | undefined {
  const text = String(errmsg || "");
  const ipv4 = text.match(/\b((?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3})\b/);
  if (ipv4?.[1]) return ipv4[1];
  const ipv6 = text.match(/ipv6\s+([0-9a-fA-F:]+)/i);
  return ipv6?.[1];
}

function classifyWeChatError(errcode: number | undefined, errmsg: string) {
  if (errcode === 40164) {
    return {
      code: "WECHAT_IP_NOT_WHITELISTED",
      egressIp: extractWeChatEgressIp(errmsg),
      fallbackToBrowserDraft: false,
    };
  }
  if (errcode === 48001 || errcode === 48004) {
    return {
      code: "WECHAT_API_UNAUTHORIZED",
      egressIp: undefined,
      fallbackToBrowserDraft: true,
    };
  }
  if (errcode === 40001 || errcode === 40013 || errcode === 40125 || errcode === 41002 || errcode === 41004) {
    return {
      code: "WECHAT_INVALID_CREDENTIAL",
      egressIp: undefined,
      fallbackToBrowserDraft: false,
    };
  }
  return {
    code: "WECHAT_UPSTREAM_ERROR",
    egressIp: undefined,
    fallbackToBrowserDraft: false,
  };
}

function sanitizeAccountType(raw: unknown): WeChatMpAccountType {
  if (raw === "service" || raw === "subscription_verified" || raw === "subscription_personal") {
    return raw;
  }
  return "subscription_verified";
}

function sanitizePublishMode(raw: unknown): WeChatMpPublishMode {
  return raw === "draft_only" ? "draft_only" : "freepublish";
}

function normalizeWeChatEntry(raw: Partial<WeChatMpLocalConfig>, idx: number): WeChatMpLocalConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const mode = raw.mode === "console_proxy" ? "console_proxy" : "direct";
  if (mode === "direct" && (!raw.appId || !raw.appSecret)) return null;
  if (mode === "console_proxy" && (!raw.consoleOrigin || !raw.pairKey)) return null;
  const appId = typeof raw.appId === "string" && raw.appId.trim() ? raw.appId.trim() : undefined;
  const id =
    typeof raw.id === "string" && raw.id.trim()
      ? raw.id.trim()
      : appId
        ? `weixin:api:${appId}`
        : `weixin:api:account-${idx + 1}`;
  const label =
    typeof raw.label === "string" && raw.label.trim()
      ? raw.label.trim()
      : appId
        ? `微信公众号 (${maskWeChatAppId(appId)})`
        : "微信公众号 (官方 API)";
  return {
    id,
    label,
    mode,
    appId,
    appSecret: typeof raw.appSecret === "string" ? raw.appSecret.trim() : undefined,
    consoleOrigin: typeof raw.consoleOrigin === "string" ? raw.consoleOrigin.trim().replace(/\/+$/, "") : undefined,
    pairKey: typeof raw.pairKey === "string" ? raw.pairKey.trim() : undefined,
    accountType: sanitizeAccountType(raw.accountType),
    defaultPublishMode: sanitizePublishMode(raw.defaultPublishMode),
    verifiedAt: typeof raw.verifiedAt === "string" ? raw.verifiedAt : null,
    lastError: typeof raw.lastError === "string" ? raw.lastError : null,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
  };
}

export async function readAllLocalWeChatMpConfigs(): Promise<WeChatMpLocalConfig[]> {
  try {
    const raw = JSON.parse(await readFile(wechatConfigFilePath(), "utf8")) as
      | (Partial<WeChatMpLocalConfig> & { accounts?: Partial<WeChatMpLocalConfig>[] })
      | null;
    if (!raw || typeof raw !== "object") return [];
    if (Array.isArray(raw.accounts)) {
      return raw.accounts
        .map((entry, idx) => normalizeWeChatEntry(entry, idx))
        .filter((entry): entry is WeChatMpLocalConfig => Boolean(entry));
    }
    const single = normalizeWeChatEntry(raw, 0);
    return single ? [single] : [];
  } catch {
    return [];
  }
}

export async function readLocalWeChatMpConfig(accountIdOrAppId?: string): Promise<WeChatMpLocalConfig | null> {
  const all = await readAllLocalWeChatMpConfigs();
  if (!all.length) return null;
  const target = (accountIdOrAppId || "").trim();
  if (target) {
    const matched = all.find((c) => c.id === target || c.appId === target || `weixin:api:${c.appId}` === target);
    if (matched) return matched;
  }
  return all[0] ?? null;
}

function summarizeWeChatEntry(cfg: WeChatMpLocalConfig): WeChatMpAccountSummary {
  const id = cfg.id || (cfg.appId ? `weixin:api:${cfg.appId}` : "weixin:api:default");
  return {
    id,
    label: cfg.label || (cfg.appId ? `微信公众号 (${maskWeChatAppId(cfg.appId)})` : "微信公众号 (官方 API)"),
    mode: cfg.mode,
    ...(cfg.appId ? { appIdMasked: maskWeChatAppId(cfg.appId) } : {}),
    ...(cfg.consoleOrigin ? { consoleOrigin: cfg.consoleOrigin } : {}),
    accountType: cfg.accountType,
    defaultPublishMode: cfg.defaultPublishMode,
    verifiedAt: cfg.verifiedAt ?? null,
    lastError: cfg.lastError ?? null,
    updatedAt: cfg.updatedAt,
  };
}

export async function getLocalWeChatMpConfigSummary(): Promise<WeChatMpConfigSummary> {
  const all = await readAllLocalWeChatMpConfigs();
  if (!all.length) return { configured: false, accounts: [] };
  const accounts = all.map(summarizeWeChatEntry);
  const primary = accounts[0];
  return {
    configured: true,
    id: primary.id,
    label: primary.label,
    mode: primary.mode,
    ...(primary.appIdMasked ? { appIdMasked: primary.appIdMasked } : {}),
    ...(primary.consoleOrigin ? { consoleOrigin: primary.consoleOrigin } : {}),
    accountType: primary.accountType,
    defaultPublishMode: primary.defaultPublishMode,
    verifiedAt: primary.verifiedAt ?? null,
    lastError: primary.lastError ?? null,
    updatedAt: primary.updatedAt,
    accounts,
  };
}

async function persistWeChatAccounts(accounts: WeChatMpLocalConfig[]): Promise<void> {
  if (!accounts.length) {
    await unlink(wechatConfigFilePath()).catch(() => undefined);
    clearLocalWeChatTokenCache();
    return;
  }
  const home = resolvePostPilotHome();
  await mkdir(home, { recursive: true, mode: 0o700 });
  const target = wechatConfigFilePath();
  // Write backward-compatible primary fields alongside the full multi-account `accounts` array
  const primary = accounts[0];
  const payload = {
    ...primary,
    accounts,
  };
  await writeFile(target, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  await chmod(target, 0o600);
}

export async function deleteLocalWeChatMpConfig(accountIdOrAppId?: string): Promise<boolean> {
  try {
    const target = (accountIdOrAppId || "").trim();
    if (!target) {
      await unlink(wechatConfigFilePath());
      clearLocalWeChatTokenCache();
      return true;
    }
    const all = await readAllLocalWeChatMpConfigs();
    const filtered = all.filter((c) => c.id !== target && c.appId !== target && `weixin:api:${c.appId}` !== target);
    if (filtered.length === all.length) return false;
    await persistWeChatAccounts(filtered);
    clearLocalWeChatTokenCache();
    return true;
  } catch {
    return false;
  }
}

interface WeChatApiResponse {
  errcode?: number;
  errmsg?: string;
  access_token?: string;
  expires_in?: number;
  url?: string;
  media_id?: string;
  publish_id?: string | number;
  msg_data_id?: string | number;
}

async function parseJson(res: Response): Promise<WeChatApiResponse> {
  const text = await res.text();
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as WeChatApiResponse;
    }
  } catch {
    // Fall through
  }
  return { errcode: -1, errmsg: text.slice(0, 240) || `HTTP ${res.status}` };
}

async function getStableToken(
  creds: { appId: string; appSecret: string },
  opts?: { apiBaseUrl?: string; fetchFn?: typeof fetch; forceRefresh?: boolean },
): Promise<
  | { ok: true; accessToken: string; expiresIn: number }
  | { ok: false; code: string; errcode?: number; errmsg: string; egressIp?: string }
> {
  const apiBase = (opts?.apiBaseUrl || DEFAULT_WECHAT_MP_API_BASE).replace(/\/+$/, "");
  const fetchFn = opts?.fetchFn ?? fetch;
  const secretHash = createHash("sha256").update(creds.appSecret, "utf8").digest("hex").slice(0, 16);
  const cacheKey = `${apiBase}|${creds.appId}|${secretHash}`;
  const now = Date.now();

  if (!opts?.forceRefresh) {
    const cached = tokenCache.get(cacheKey);
    if (cached && cached.expiresAtMs - now > TOKEN_REFRESH_LEAD_MS) {
      return {
        ok: true,
        accessToken: cached.token,
        expiresIn: Math.max(60, Math.floor((cached.expiresAtMs - now) / 1000)),
      };
    }
  }

  let res: Response;
  try {
    res = await fetchFn(`${apiBase}/cgi-bin/stable_token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "client_credential",
        appid: creds.appId,
        secret: creds.appSecret,
        force_refresh: opts?.forceRefresh === true,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    return { ok: false, code: "WECHAT_UPSTREAM_ERROR", errmsg: err instanceof Error ? err.message : String(err) };
  }

  const data = await parseJson(res);
  if (!res.ok || (typeof data.errcode === "number" && data.errcode !== 0) || !data.access_token) {
    const errmsg = data.errmsg || `stable_token HTTP ${res.status}`;
    const classified = classifyWeChatError(data.errcode, errmsg);
    return {
      ok: false,
      code: classified.code,
      ...(typeof data.errcode === "number" ? { errcode: data.errcode } : {}),
      errmsg,
      ...(classified.egressIp ? { egressIp: classified.egressIp } : {}),
    };
  }

  const expiresIn = typeof data.expires_in === "number" && data.expires_in > 0 ? data.expires_in : 7200;
  tokenCache.set(cacheKey, { token: data.access_token, expiresAtMs: now + expiresIn * 1000 });
  return { ok: true, accessToken: data.access_token, expiresIn };
}

export async function verifyLocalWeChatMpCredentials(
  creds: { appId: string; appSecret: string },
  opts?: { apiBaseUrl?: string; fetchFn?: typeof fetch },
) {
  const tokenRes = await getStableToken(creds, { ...opts, forceRefresh: true });
  if (!tokenRes.ok) return tokenRes;
  return { ok: true as const, expiresIn: tokenRes.expiresIn, checkedAt: new Date().toISOString() };
}

export async function saveLocalWeChatMpConfig(input: {
  id?: string;
  label?: string;
  mode?: "direct" | "console_proxy";
  appId?: string;
  appSecret?: string;
  consoleOrigin?: string;
  pairKey?: string;
  accountType?: WeChatMpAccountType;
  defaultPublishMode?: WeChatMpPublishMode;
  verify?: boolean;
  apiBaseUrl?: string;
  fetchFn?: typeof fetch;
}): Promise<{
  ok: boolean;
  summary: WeChatMpConfigSummary;
  verifyError?: { code: string; errcode?: number; errmsg: string; egressIp?: string };
}> {
  const allExisting = await readAllLocalWeChatMpConfigs();
  const matchKey = (input.id || input.appId || "").trim();
  const existing = matchKey
    ? (allExisting.find((c) => c.id === matchKey || c.appId === matchKey || `weixin:api:${c.appId}` === matchKey) ??
      null)
    : input.appId
      ? null
      : (allExisting[0] ?? null);
  const mode = input.mode ?? existing?.mode ?? (input.consoleOrigin && input.pairKey ? "console_proxy" : "direct");
  const accountType = sanitizeAccountType(input.accountType ?? existing?.accountType);
  const defaultPublishMode = sanitizePublishMode(input.defaultPublishMode ?? existing?.defaultPublishMode);
  let verifiedAt: string | null = existing?.verifiedAt ?? null;
  let lastError: string | null = null;
  let verifyError: { code: string; errcode?: number; errmsg: string; egressIp?: string } | undefined;

  let nextCfg: WeChatMpLocalConfig;
  if (mode === "console_proxy") {
    const consoleOrigin = (input.consoleOrigin ?? existing?.consoleOrigin ?? "").trim().replace(/\/+$/, "");
    const pairKey = (input.pairKey ?? existing?.pairKey ?? "").trim();
    if (!consoleOrigin || !pairKey) {
      throw new Error("WECHAT_PROXY_CONFIG_INCOMPLETE");
    }
    const appId = input.appId?.trim() || existing?.appId;
    const id =
      input.id?.trim() ||
      existing?.id ||
      (appId ? `weixin:api:${appId}` : `weixin:api:proxy-${allExisting.length + 1}`);
    const label =
      input.label?.trim() ||
      existing?.label ||
      (appId ? `微信公众号 (${maskWeChatAppId(appId)})` : "微信公众号 (官方 API)");
    nextCfg = {
      id,
      label,
      mode: "console_proxy",
      appId,
      consoleOrigin,
      pairKey,
      accountType,
      defaultPublishMode,
      verifiedAt: new Date().toISOString(),
      lastError: null,
      updatedAt: new Date().toISOString(),
    };
  } else {
    const appId = (input.appId ?? existing?.appId ?? "").trim();
    const appSecret = (input.appSecret ?? existing?.appSecret ?? "").trim();
    if (!/^wx[a-zA-Z0-9]{8,32}$/.test(appId)) throw new Error("WECHAT_INVALID_APPID");
    if (!/^[a-zA-Z0-9_-]{16,128}$/.test(appSecret)) throw new Error("WECHAT_INVALID_SECRET");
    if (input.verify !== false) {
      const check = await verifyLocalWeChatMpCredentials(
        { appId, appSecret },
        { apiBaseUrl: input.apiBaseUrl, fetchFn: input.fetchFn },
      );
      if (check.ok) {
        verifiedAt = check.checkedAt;
        lastError = null;
      } else {
        verifiedAt = null;
        lastError = check.errmsg;
        verifyError = {
          code: check.code,
          errcode: check.errcode,
          errmsg: check.errmsg,
          egressIp: check.egressIp,
        };
        if (check.code === "WECHAT_INVALID_CREDENTIAL") {
          return { ok: false, summary: await getLocalWeChatMpConfigSummary(), verifyError };
        }
      }
    }
    const id = input.id?.trim() || existing?.id || `weixin:api:${appId}`;
    const label = input.label?.trim() || existing?.label || `微信公众号 (${maskWeChatAppId(appId)})`;
    nextCfg = {
      id,
      label,
      mode: "direct",
      appId,
      appSecret,
      accountType,
      defaultPublishMode,
      verifiedAt,
      lastError,
      updatedAt: new Date().toISOString(),
    };
  }

  const nextList = allExisting.filter((c) => c.id !== nextCfg.id && !(nextCfg.appId && c.appId === nextCfg.appId));
  nextList.push(nextCfg);
  await persistWeChatAccounts(nextList);
  const summary = await getLocalWeChatMpConfigSummary();
  return { ok: !verifyError, summary, ...(verifyError ? { verifyError } : {}) };
}

function mimeForExt(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".gif") return "image/gif";
  if (ext === ".webp") return "image/webp";
  return "image/jpeg";
}

function extForMime(mime: string): string {
  if (mime.includes("png")) return "png";
  if (mime.includes("gif")) return "gif";
  if (mime.includes("webp")) return "webp";
  return "jpg";
}

async function loadImageBytes(
  source: { path?: string; dataUrl?: string; url?: string },
  fetchFn: typeof fetch,
): Promise<{ ok: true; bytes: Uint8Array; mime: string; filename: string } | { ok: false; errmsg: string }> {
  if (source.path && isAbsolute(source.path)) {
    const info = await stat(source.path).catch(() => null);
    if (!info?.isFile()) return { ok: false, errmsg: `Cover file not found: ${source.path}` };
    if (info.size === 0 || info.size > MAX_MEDIA_BYTES) {
      return { ok: false, errmsg: "Local cover image is empty or exceeds 5 MB limit." };
    }
    const buf = await readFile(source.path);
    return {
      ok: true,
      bytes: new Uint8Array(buf),
      mime: mimeForExt(source.path),
      filename: basename(source.path),
    };
  }
  const raw = (source.dataUrl || source.url || "").trim();
  if (raw.startsWith("data:image/")) {
    const m = raw.match(/^data:(image\/(?:png|jpeg|jpg|gif|webp));base64,([a-zA-Z0-9+/=\s]+)$/i);
    if (!m?.[1] || !m[2]) return { ok: false, errmsg: "Invalid data URL image." };
    const mime = m[1].toLowerCase() === "image/jpg" ? "image/jpeg" : m[1].toLowerCase();
    const bytes = Buffer.from(m[2].replace(/\s+/g, ""), "base64");
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_MEDIA_BYTES) {
      return { ok: false, errmsg: "Data URL image is empty or exceeds 5 MB limit." };
    }
    return { ok: true, bytes: new Uint8Array(bytes), mime, filename: `image.${extForMime(mime)}` };
  }
  if (/^https?:\/\//i.test(raw)) {
    const res = await fetchFn(raw, { method: "GET", signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return { ok: false, errmsg: `Failed to fetch image (${res.status}).` };
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength === 0 || buf.byteLength > MAX_MEDIA_BYTES) {
      return { ok: false, errmsg: "Downloaded image is empty or exceeds 5 MB limit." };
    }
    const mime = (res.headers.get("content-type") || "image/jpeg").split(";")[0]?.trim().toLowerCase() || "image/jpeg";
    return { ok: true, bytes: buf, mime, filename: `media.${extForMime(mime)}` };
  }
  return { ok: false, errmsg: "Missing cover image source." };
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function normalizeArticleHtml(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "<p></p>";
  if (/<(?:p|div|section|article|h[1-6]|img|ul|ol|blockquote)\b/i.test(trimmed)) return trimmed;
  return trimmed
    .split(/\n{2,}/)
    .map((block) => {
      const line = block.trim();
      if (!line) return "";
      if (line.startsWith("### ")) return `<h3>${escapeHtml(line.slice(4).trim())}</h3>`;
      if (line.startsWith("## ")) return `<h2>${escapeHtml(line.slice(3).trim())}</h2>`;
      if (line.startsWith("# ")) return `<h1>${escapeHtml(line.slice(2).trim())}</h1>`;
      return `<p>${escapeHtml(line).replace(/\n/g, "<br/>")}</p>`;
    })
    .filter(Boolean)
    .join("\n");
}

export async function executeLocalWeChatMpPublish(
  params: WeChatMpPublishParams,
  overrideConfig?: WeChatMpLocalConfig,
): Promise<WeChatMpPublishReceipt> {
  const cfg = overrideConfig ?? (await readLocalWeChatMpConfig(params.accountId || params.appId));
  if (!cfg) {
    return {
      ok: false,
      code: "WECHAT_MP_NOT_CONFIGURED",
      errmsg: "WeChat Official Account API is not configured.",
    };
  }
  const fetchFn = params.fetchFn ?? fetch;
  const publishMode: WeChatMpPublishMode = params.publishMode ?? cfg.defaultPublishMode;
  const title = params.title.trim().slice(0, 64);
  if (!title || !params.contentHtml.trim()) {
    return { ok: false, code: "INVALID_ARTICLE_PAYLOAD", errmsg: "title and contentHtml are required." };
  }

  // Console fixed-IP proxy mode
  if (cfg.mode === "console_proxy") {
    if (!cfg.consoleOrigin || !cfg.pairKey) {
      return { ok: false, code: "WECHAT_MP_NOT_CONFIGURED", errmsg: "Console proxy credentials incomplete." };
    }
    let coverImageDataUrl = params.coverImageDataUrl;
    if (!coverImageDataUrl && params.coverPath) {
      const loaded = await loadImageBytes({ path: params.coverPath }, fetchFn);
      if (!loaded.ok) return { ok: false, code: "WECHAT_COVER_REQUIRED", errmsg: loaded.errmsg };
      coverImageDataUrl = `data:${loaded.mime};base64,${Buffer.from(loaded.bytes).toString("base64")}`;
    }
    const resp = await fetchFn(`${cfg.consoleOrigin}/api/postpilot/v1/wechat-mp/publish`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${cfg.pairKey}`,
      },
      body: JSON.stringify({
        title,
        contentHtml: params.contentHtml,
        author: params.author,
        digest: params.digest,
        contentSourceUrl: params.contentSourceUrl,
        coverImageUrl: params.coverImageUrl,
        coverImageDataUrl,
        coverThumbMediaId: params.coverThumbMediaId,
        publishMode,
        needOpenComment: params.needOpenComment,
        onlyFansCanComment: params.onlyFansCanComment,
      }),
      signal: AbortSignal.timeout(30_000),
    });
    const payload = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
    if (payload.ok === true) {
      return {
        ok: true,
        via: "console_proxy",
        mode: payload.mode === "draft_only" ? "draft_only" : "freepublish",
        draftMediaId: String(payload.draftMediaId || ""),
        ...(payload.thumbMediaId ? { thumbMediaId: String(payload.thumbMediaId) } : {}),
        ...(payload.publishId ? { publishId: String(payload.publishId) } : {}),
        ...(payload.msgDataId ? { msgDataId: String(payload.msgDataId) } : {}),
        ...(typeof payload.rewrittenImageCount === "number"
          ? { rewrittenImageCount: payload.rewrittenImageCount }
          : {}),
        ...(Array.isArray(payload.warnings) ? { warnings: payload.warnings.map(String) } : {}),
      };
    }
    return {
      ok: false,
      code: String(payload.code || payload.error || `HTTP_${resp.status}`),
      ...(typeof payload.errcode === "number" ? { errcode: payload.errcode } : {}),
      errmsg: String(payload.errmsg || payload.message || `Console WeChat API HTTP ${resp.status}`),
      ...(typeof payload.egressIp === "string" ? { egressIp: payload.egressIp } : {}),
      ...(typeof payload.draftMediaId === "string" ? { draftMediaId: payload.draftMediaId } : {}),
      ...(payload.fallbackToBrowserDraft === true ? { fallbackToBrowserDraft: true } : {}),
    };
  }

  // Direct WeChat Official Account API mode
  if (!cfg.appId || !cfg.appSecret) {
    return { ok: false, code: "WECHAT_MP_NOT_CONFIGURED", errmsg: "Missing WeChat AppID or AppSecret." };
  }
  const apiBase = (params.apiBaseUrl || DEFAULT_WECHAT_MP_API_BASE).replace(/\/+$/, "");
  const tokenRes = await getStableToken(
    { appId: cfg.appId, appSecret: cfg.appSecret },
    { apiBaseUrl: apiBase, fetchFn },
  );
  if (!tokenRes.ok) {
    return {
      ok: false,
      code: tokenRes.code,
      ...(tokenRes.errcode !== undefined ? { errcode: tokenRes.errcode } : {}),
      errmsg: tokenRes.errmsg,
      ...(tokenRes.egressIp ? { egressIp: tokenRes.egressIp } : {}),
    };
  }
  const accessToken = tokenRes.accessToken;

  let thumbMediaId = (params.coverThumbMediaId || "").trim();
  if (!thumbMediaId) {
    const loaded = await loadImageBytes(
      { path: params.coverPath, dataUrl: params.coverImageDataUrl, url: params.coverImageUrl },
      fetchFn,
    );
    if (!loaded.ok) {
      return { ok: false, code: "WECHAT_COVER_REQUIRED", errmsg: loaded.errmsg };
    }
    const coverForm = new FormData();
    coverForm.append("media", new Blob([toArrayBuffer(loaded.bytes)], { type: loaded.mime }), loaded.filename);
    const coverRes = await fetchFn(
      `${apiBase}/cgi-bin/material/add_material?access_token=${encodeURIComponent(accessToken)}&type=image`,
      { method: "POST", body: coverForm, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
    );
    const coverJson = await parseJson(coverRes);
    if (!coverRes.ok || (typeof coverJson.errcode === "number" && coverJson.errcode !== 0) || !coverJson.media_id) {
      const errmsg = coverJson.errmsg || `material/add_material HTTP ${coverRes.status}`;
      const classified = classifyWeChatError(coverJson.errcode, errmsg);
      return {
        ok: false,
        code: classified.code,
        ...(typeof coverJson.errcode === "number" ? { errcode: coverJson.errcode } : {}),
        errmsg,
        ...(classified.egressIp ? { egressIp: classified.egressIp } : {}),
        ...(classified.fallbackToBrowserDraft ? { fallbackToBrowserDraft: true } : {}),
      };
    }
    thumbMediaId = coverJson.media_id;
  }

  let finalHtml = normalizeArticleHtml(params.contentHtml);
  const warnings: string[] = [];
  let rewrittenImageCount = 0;
  const imgUrls = new Set<string>();
  for (const m of finalHtml.matchAll(/<img\b[^>]*\bsrc=(["'])([^"']+)\1/gi)) {
    const src = (m[2] || "").trim();
    if (src && !/^https?:\/\/(?:mmbiz\.qpic\.cn|mmbiz\.qlogo\.cn)\//i.test(src)) {
      imgUrls.add(src);
    }
  }
  for (const src of imgUrls) {
    const loaded = await loadImageBytes(
      src.startsWith("data:") ? { dataUrl: src } : isAbsolute(src) ? { path: src } : { url: src },
      fetchFn,
    );
    if (!loaded.ok) {
      warnings.push(`Skipped inline image (${src.slice(0, 64)}): ${loaded.errmsg}`);
      continue;
    }
    const form = new FormData();
    form.append("media", new Blob([toArrayBuffer(loaded.bytes)], { type: loaded.mime }), loaded.filename);
    const upRes = await fetchFn(`${apiBase}/cgi-bin/media/uploadimg?access_token=${encodeURIComponent(accessToken)}`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const upJson = await parseJson(upRes);
    if (upRes.ok && (!upJson.errcode || upJson.errcode === 0) && upJson.url) {
      finalHtml = finalHtml.split(src).join(upJson.url);
      rewrittenImageCount += 1;
    } else {
      warnings.push(`Inline image upload failed: ${upJson.errmsg || upRes.status}`);
    }
  }

  const draftRes = await fetchFn(`${apiBase}/cgi-bin/draft/add?access_token=${encodeURIComponent(accessToken)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      articles: [
        {
          title,
          author: (params.author || "").trim().slice(0, 16),
          digest: (params.digest || "").trim().slice(0, 120),
          content: finalHtml,
          content_source_url: (params.contentSourceUrl || "").trim().slice(0, 500),
          thumb_media_id: thumbMediaId,
          need_open_comment: params.needOpenComment ?? 0,
          only_fans_can_comment: params.onlyFansCanComment ?? 0,
        },
      ],
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const draftJson = await parseJson(draftRes);
  if (!draftRes.ok || (typeof draftJson.errcode === "number" && draftJson.errcode !== 0) || !draftJson.media_id) {
    const errmsg = draftJson.errmsg || `draft/add HTTP ${draftRes.status}`;
    const classified = classifyWeChatError(draftJson.errcode, errmsg);
    return {
      ok: false,
      code: classified.code,
      ...(typeof draftJson.errcode === "number" ? { errcode: draftJson.errcode } : {}),
      errmsg,
      ...(classified.egressIp ? { egressIp: classified.egressIp } : {}),
      ...(classified.fallbackToBrowserDraft ? { fallbackToBrowserDraft: true } : {}),
    };
  }
  const draftMediaId = draftJson.media_id;
  if (publishMode === "draft_only") {
    return { ok: true, via: "direct", mode: "draft_only", draftMediaId, thumbMediaId, rewrittenImageCount, warnings };
  }

  const pubRes = await fetchFn(
    `${apiBase}/cgi-bin/freepublish/submit?access_token=${encodeURIComponent(accessToken)}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ media_id: draftMediaId }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    },
  );
  const pubJson = await parseJson(pubRes);
  if (!pubRes.ok || (typeof pubJson.errcode === "number" && pubJson.errcode !== 0)) {
    const errmsg = pubJson.errmsg || `freepublish/submit HTTP ${pubRes.status}`;
    const classified = classifyWeChatError(pubJson.errcode, errmsg);
    return {
      ok: false,
      code: classified.code,
      ...(typeof pubJson.errcode === "number" ? { errcode: pubJson.errcode } : {}),
      errmsg,
      ...(classified.egressIp ? { egressIp: classified.egressIp } : {}),
      draftMediaId,
      ...(classified.fallbackToBrowserDraft ? { fallbackToBrowserDraft: true } : {}),
    };
  }
  return {
    ok: true,
    via: "direct",
    mode: "freepublish",
    draftMediaId,
    thumbMediaId,
    ...(pubJson.publish_id !== undefined ? { publishId: String(pubJson.publish_id) } : {}),
    ...(pubJson.msg_data_id !== undefined ? { msgDataId: String(pubJson.msg_data_id) } : {}),
    rewrittenImageCount,
    warnings,
  };
}
