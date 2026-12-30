import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
// Official WeCom Customer Moments (企业微信客户朋友圈) Engine for PostPilot.
// Supports 3 multi-tenant execution modes:
//   - "direct": direct HTTPS calls to https://qyapi.weixin.qq.com (fixed egress IP required by WeCom whitelist)
//   - "proxy": HTTPS proxy forwarding through a whitelisted cloud gateway (zero residential IP headache)
//   - "ssh_bridge": invokes a trusted local/remote publisher script (e.g. wecom_moments_publisher.py) with zero local secret copies
// Stores tenant configuration in ${POSTPILOT_HOME}/wecom-moments.json (0600, secrets never echoed).
import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, extname, isAbsolute, join } from "node:path";
import { resolvePostPilotHome } from "./wechat-mp.js";

export const DEFAULT_WECOM_API_BASE = "https://qyapi.weixin.qq.com";
const MAX_TEXT_LEN = 2000;
const MAX_IMAGES = 9;
const MAX_MEDIA_BYTES = 10 * 1024 * 1024;
const TOKEN_REFRESH_LEAD_MS = 300_000;
const REQUEST_TIMEOUT_MS = 25_000;
const CN_MOBILE_RE = /(?<!\d)1[3-9]\d{9}(?!\d)/;
const GLOBAL_DOMAIN_RE = /pulseagent\.io/i;
const SAFE_USER_RE = /^[A-Za-z0-9._@-]{1,64}$/;
const SAFE_HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$/;

export type WeComMomentsMode = "direct" | "proxy" | "ssh_bridge";
export type WeComSenderMode = "all" | "list";
export type WeComMediaType = "video" | "image" | "text";

export interface WeComMomentsLocalConfig {
  mode: WeComMomentsMode;
  label?: string;
  corpId?: string;
  customerContactSecret?: string;
  apiBaseUrl?: string;
  proxyBaseUrl?: string;
  proxyToken?: string;
  sshHost?: string;
  publisherScriptPath?: string;
  defaultSenderMode: WeComSenderMode;
  defaultUserList?: string[];
  updatedAt: string;
}

export interface WeComMomentsConfigSummary {
  configured: boolean;
  mode?: WeComMomentsMode;
  label?: string;
  corpIdMasked?: string;
  proxyBaseUrl?: string;
  sshHost?: string;
  publisherScriptPath?: string;
  defaultSenderMode?: WeComSenderMode;
  defaultUserList?: string[];
  updatedAt?: string;
}

export interface WeComMomentsPublishParams {
  text: string;
  senderMode?: WeComSenderMode;
  userList?: string[];
  mediaType?: WeComMediaType;
  videoPath?: string;
  imagePaths?: string[];
  dryRun?: boolean;
  fetchFn?: typeof fetch;
  apiBaseUrl?: string;
  maxPollAttempts?: number;
  pollIntervalMs?: number;
}

export type WeComMomentsPublishReceipt =
  | {
      ok: true;
      dryRun?: boolean;
      via: WeComMomentsMode;
      senders: string[];
      senderCount: number;
      mediaType: WeComMediaType;
      mediaIds?: string[];
      jobId?: string;
      jobStatus?: number;
      momentId?: string;
      invalidSenderList?: string[];
      dedupKey: string;
    }
  | {
      ok: false;
      code: string;
      errcode?: number;
      errmsg: string;
      hintZh?: string;
      hintEn?: string;
    };

const tokenCache = new Map<string, { token: string; expiresAtMs: number }>();

export function clearLocalWeComMomentsTokenCache(): void {
  tokenCache.clear();
}

function configFilePath(): string {
  return join(resolvePostPilotHome(), "wecom-moments.json");
}

export function maskCorpId(corpId: string): string {
  const s = corpId.trim();
  if (!s) return "";
  if (s.length <= 6) return `${s.slice(0, 2)}****`;
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

function classifyWeComError(errcode: number | undefined, errmsg: string) {
  if (errcode === 60020 || errcode === 40164) {
    return {
      code: "WECOM_IP_NOT_WHITELISTED",
      hintZh:
        "当前出口 IP 不在企业微信可信 IP 白名单中。请改用 proxy 模式（阿里云/固定 IP 网关）或在企微后台添加出口 IP。",
      hintEn:
        "Egress IP is not in the WeCom trusted IP whitelist. Use proxy mode (fixed IP gateway) or whitelist the IP in WeCom admin.",
    };
  }
  if (errcode === 40013 || errcode === 40001 || errcode === 40014 || errcode === 42001) {
    return {
      code: "WECOM_AUTH_FAILED",
      hintZh: "企业微信凭证无效或已过期，请核对 CorpID 与客户联系 Secret。",
      hintEn: "WeCom credentials are invalid or expired. Check CorpID and Customer Contact Secret.",
    };
  }
  if (errcode === 48002) {
    return {
      code: "WECOM_PERMISSION_DENIED",
      hintZh: "当前密钥无权调用客户朋友圈接口，请在企微后台「客户联系」开启应用/成员权限。",
      hintEn: "Missing Customer Moments API permission. Enable Customer Contact access in WeCom admin.",
    };
  }
  return {
    code: errcode ? `WECOM_ERR_${errcode}` : "WECOM_REQUEST_FAILED",
    hintZh: `企业微信返回错误：${errmsg}`,
    hintEn: `WeCom API error: ${errmsg}`,
  };
}

async function readLocalConfig(): Promise<WeComMomentsLocalConfig | null> {
  try {
    const raw = await readFile(configFilePath(), "utf8");
    const parsed = JSON.parse(raw) as Partial<WeComMomentsLocalConfig>;
    if (!parsed || (parsed.mode !== "direct" && parsed.mode !== "proxy" && parsed.mode !== "ssh_bridge")) {
      return null;
    }
    return {
      mode: parsed.mode,
      label: typeof parsed.label === "string" ? parsed.label : undefined,
      corpId: typeof parsed.corpId === "string" ? parsed.corpId : undefined,
      customerContactSecret:
        typeof parsed.customerContactSecret === "string" ? parsed.customerContactSecret : undefined,
      apiBaseUrl: typeof parsed.apiBaseUrl === "string" ? parsed.apiBaseUrl : undefined,
      proxyBaseUrl: typeof parsed.proxyBaseUrl === "string" ? parsed.proxyBaseUrl : undefined,
      proxyToken: typeof parsed.proxyToken === "string" ? parsed.proxyToken : undefined,
      sshHost: typeof parsed.sshHost === "string" ? parsed.sshHost : undefined,
      publisherScriptPath: typeof parsed.publisherScriptPath === "string" ? parsed.publisherScriptPath : undefined,
      defaultSenderMode: parsed.defaultSenderMode === "list" ? "list" : "all",
      defaultUserList: Array.isArray(parsed.defaultUserList)
        ? parsed.defaultUserList.filter((u): u is string => typeof u === "string" && SAFE_USER_RE.test(u.trim()))
        : undefined,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

function summarize(cfg: WeComMomentsLocalConfig | null): WeComMomentsConfigSummary {
  if (!cfg) return { configured: false };
  return {
    configured: true,
    mode: cfg.mode,
    label: cfg.label,
    corpIdMasked: cfg.corpId ? maskCorpId(cfg.corpId) : undefined,
    proxyBaseUrl: cfg.proxyBaseUrl,
    sshHost: cfg.sshHost,
    publisherScriptPath: cfg.publisherScriptPath,
    defaultSenderMode: cfg.defaultSenderMode,
    defaultUserList: cfg.defaultUserList,
    updatedAt: cfg.updatedAt,
  };
}

export async function getLocalWeComMomentsConfigSummary(): Promise<WeComMomentsConfigSummary> {
  return summarize(await readLocalConfig());
}

export async function saveLocalWeComMomentsConfig(
  input: Partial<WeComMomentsLocalConfig>,
): Promise<WeComMomentsConfigSummary> {
  const existing = await readLocalConfig();
  const mode: WeComMomentsMode =
    input.mode === "proxy" || input.mode === "ssh_bridge" || input.mode === "direct"
      ? input.mode
      : existing?.mode || "direct";

  if (mode === "direct") {
    const corpId = (input.corpId ?? existing?.corpId ?? "").trim();
    const secret = (input.customerContactSecret ?? existing?.customerContactSecret ?? "").trim();
    if (!corpId || !secret) {
      throw new Error("corpId and customerContactSecret are required in direct mode");
    }
  } else if (mode === "proxy") {
    const proxyBaseUrl = (input.proxyBaseUrl ?? existing?.proxyBaseUrl ?? "").trim();
    if (!proxyBaseUrl || !/^https?:\/\//i.test(proxyBaseUrl)) {
      throw new Error("valid proxyBaseUrl is required in proxy mode");
    }
  } else if (mode === "ssh_bridge") {
    const sshHost = (input.sshHost ?? existing?.sshHost ?? "aliyun").trim();
    if (!SAFE_HOST_RE.test(sshHost) || sshHost.startsWith("-")) {
      throw new Error("valid sshHost is required in ssh_bridge mode");
    }
  }

  const cleanList = Array.isArray(input.defaultUserList)
    ? input.defaultUserList.map((u) => u.trim()).filter((u) => SAFE_USER_RE.test(u))
    : existing?.defaultUserList;

  const next: WeComMomentsLocalConfig = {
    mode,
    label: typeof input.label === "string" ? input.label.trim() : existing?.label,
    corpId: (input.corpId ?? existing?.corpId)?.trim() || undefined,
    customerContactSecret: (input.customerContactSecret ?? existing?.customerContactSecret)?.trim() || undefined,
    apiBaseUrl: (input.apiBaseUrl ?? existing?.apiBaseUrl)?.trim() || undefined,
    proxyBaseUrl: (input.proxyBaseUrl ?? existing?.proxyBaseUrl)?.trim().replace(/\/+$/, "") || undefined,
    proxyToken: (input.proxyToken ?? existing?.proxyToken)?.trim() || undefined,
    sshHost: (input.sshHost ?? existing?.sshHost)?.trim() || undefined,
    publisherScriptPath: (input.publisherScriptPath ?? existing?.publisherScriptPath)?.trim() || undefined,
    defaultSenderMode: input.defaultSenderMode === "list" ? "list" : "all",
    defaultUserList: cleanList && cleanList.length > 0 ? cleanList : undefined,
    updatedAt: new Date().toISOString(),
  };

  const home = resolvePostPilotHome();
  await mkdir(home, { recursive: true, mode: 0o700 });
  const fp = configFilePath();
  await writeFile(fp, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await chmod(fp, 0o600);
  clearLocalWeComMomentsTokenCache();
  return summarize(next);
}

export async function deleteLocalWeComMomentsConfig(): Promise<boolean> {
  const { unlink } = await import("node:fs/promises");
  clearLocalWeComMomentsTokenCache();
  try {
    await unlink(configFilePath());
    return true;
  } catch {
    return false;
  }
}

export function validateWeComMomentText(text: string): string {
  const clean = String(text || "").trim();
  if (!clean) throw new Error("EMPTY_MOMENT_TEXT");
  if (clean.length > MAX_TEXT_LEN) throw new Error(`MOMENT_TEXT_TOO_LONG:${clean.length}`);
  if (GLOBAL_DOMAIN_RE.test(clean)) throw new Error("FORBIDDEN_GLOBAL_DOMAIN_IN_WECOM_COPY");
  if (CN_MOBILE_RE.test(clean)) throw new Error("RAW_CN_MOBILE_FORBIDDEN_IN_MOMENT");
  return clean;
}

function buildDedupKey(text: string, mediaType: WeComMediaType, senderKey: string): string {
  const day = new Date().toISOString().slice(0, 10);
  const hash = createHash("sha256").update(`${text}\0${mediaType}`).digest("hex").slice(0, 16);
  return `${day}:${senderKey}:${hash}`;
}

function resolveApiBase(
  cfg: WeComMomentsLocalConfig,
  override?: string,
): { baseUrl: string; headers: Record<string, string> } {
  if (override?.trim()) return { baseUrl: override.trim().replace(/\/+$/, ""), headers: {} };
  if (cfg.mode === "proxy" && cfg.proxyBaseUrl) {
    return {
      baseUrl: cfg.proxyBaseUrl.replace(/\/+$/, ""),
      headers: cfg.proxyToken ? { Authorization: `Bearer ${cfg.proxyToken}` } : {},
    };
  }
  return {
    baseUrl: (cfg.apiBaseUrl || DEFAULT_WECOM_API_BASE).replace(/\/+$/, ""),
    headers: {},
  };
}

async function fetchAccessToken(
  cfg: WeComMomentsLocalConfig,
  fetchFn: typeof fetch,
  baseUrl: string,
  extraHeaders: Record<string, string>,
): Promise<{ ok: true; token: string } | { ok: false; errcode?: number; errmsg: string }> {
  const cacheKey = `${baseUrl}::${cfg.corpId || "proxy"}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAtMs - TOKEN_REFRESH_LEAD_MS > Date.now()) {
    return { ok: true, token: cached.token };
  }
  if (!cfg.corpId || !cfg.customerContactSecret) {
    return { ok: false, errmsg: "missing_corp_id_or_secret" };
  }
  const url = `${baseUrl}/cgi-bin/gettoken?corpid=${encodeURIComponent(cfg.corpId)}&corpsecret=${encodeURIComponent(cfg.customerContactSecret)}`;
  const res = await fetchFn(url, { headers: extraHeaders, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  const data = (await res.json()) as { errcode?: number; errmsg?: string; access_token?: string; expires_in?: number };
  if (data.errcode !== 0 || !data.access_token) {
    return { ok: false, errcode: data.errcode, errmsg: String(data.errmsg || `http_${res.status}`) };
  }
  const expiresInMs = Math.max(60, Number(data.expires_in || 7200)) * 1000;
  tokenCache.set(cacheKey, { token: data.access_token, expiresAtMs: Date.now() + expiresInMs });
  return { ok: true, token: data.access_token };
}

function guessMime(filePath: string, mediaType: "video" | "image"): string {
  const ext = extname(filePath).toLowerCase();
  if (mediaType === "video") return "video/mp4";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  return "image/png";
}

async function uploadAttachment(
  fetchFn: typeof fetch,
  baseUrl: string,
  extraHeaders: Record<string, string>,
  token: string,
  filePath: string,
  mediaType: "video" | "image",
): Promise<{ ok: true; mediaId: string } | { ok: false; errcode?: number; errmsg: string }> {
  if (!isAbsolute(filePath)) return { ok: false, errmsg: `media_path_must_be_absolute:${filePath}` };
  const st = await stat(filePath);
  if (st.size <= 0 || st.size > MAX_MEDIA_BYTES) {
    return { ok: false, errmsg: `media_size_out_of_range:${st.size}` };
  }
  const buf = await readFile(filePath);
  const form = new FormData();
  form.append("media", new Blob([buf], { type: guessMime(filePath, mediaType) }), basename(filePath));
  const url = `${baseUrl}/cgi-bin/media/upload_attachment?access_token=${encodeURIComponent(token)}&media_type=${mediaType}&attachment_type=1`;
  const res = await fetchFn(url, {
    method: "POST",
    headers: extraHeaders,
    body: form,
    signal: AbortSignal.timeout(60_000),
  });
  const data = (await res.json()) as { errcode?: number; errmsg?: string; media_id?: string };
  if (data.errcode !== 0 || !data.media_id) {
    return { ok: false, errcode: data.errcode, errmsg: String(data.errmsg || `http_${res.status}`) };
  }
  return { ok: true, mediaId: data.media_id };
}

function runSshBridge(cfg: WeComMomentsLocalConfig, args: string[]): Record<string, unknown> {
  const script = cfg.publisherScriptPath || "";
  if (!script) throw new Error("publisherScriptPath is required in ssh_bridge mode");
  const run = spawnSync("python3", [script, "--ssh-host", cfg.sshHost || "aliyun", ...args], {
    encoding: "utf8",
    timeout: 90_000,
  });
  const out = (run.stdout || "").trim();
  if (!out.startsWith("{")) {
    throw new Error((run.stderr || out || `SSH_BRIDGE_EXIT_${run.status}`).slice(0, 300));
  }
  return JSON.parse(out) as Record<string, unknown>;
}

export async function fetchWeComFollowUsers(
  opts: { fetchFn?: typeof fetch; apiBaseUrl?: string } = {},
): Promise<
  | { ok: true; followUsers: string[] }
  | { ok: false; code: string; errcode?: number; errmsg: string; hintZh?: string; hintEn?: string }
> {
  const cfg = await readLocalConfig();
  if (!cfg) {
    return { ok: false, code: "WECOM_NOT_CONFIGURED", errmsg: "wecom-moments.json not configured" };
  }
  if (cfg.mode === "ssh_bridge") {
    const res = runSshBridge(cfg, ["--status"]);
    if (res.ok === true && Array.isArray(res.follow_users)) {
      return { ok: true, followUsers: res.follow_users.filter((u): u is string => typeof u === "string") };
    }
    const err = classifyWeComError(
      typeof res.errcode === "number" ? res.errcode : undefined,
      String(res.errmsg || "ssh_bridge_error"),
    );
    return {
      ok: false,
      ...err,
      errcode: typeof res.errcode === "number" ? res.errcode : undefined,
      errmsg: String(res.errmsg || "ssh_bridge_error"),
    };
  }
  const fetchFn = opts.fetchFn ?? fetch;
  const { baseUrl, headers } = resolveApiBase(cfg, opts.apiBaseUrl);
  const tok = await fetchAccessToken(cfg, fetchFn, baseUrl, headers);
  if (!tok.ok) {
    const err = classifyWeComError(tok.errcode, tok.errmsg);
    return { ok: false, ...err, errcode: tok.errcode, errmsg: tok.errmsg };
  }
  const res = await fetchFn(
    `${baseUrl}/cgi-bin/externalcontact/get_follow_user_list?access_token=${encodeURIComponent(tok.token)}`,
    { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
  );
  const data = (await res.json()) as { errcode?: number; errmsg?: string; follow_user?: string[] };
  if (data.errcode !== 0 || !Array.isArray(data.follow_user)) {
    const err = classifyWeComError(data.errcode, String(data.errmsg || `http_${res.status}`));
    return { ok: false, ...err, errcode: data.errcode, errmsg: String(data.errmsg || `http_${res.status}`) };
  }
  return { ok: true, followUsers: data.follow_user };
}

export async function executeLocalWeComMomentsPublish(
  params: WeComMomentsPublishParams,
): Promise<WeComMomentsPublishReceipt> {
  const cfg = await readLocalConfig();
  if (!cfg) {
    return { ok: false, code: "WECOM_NOT_CONFIGURED", errmsg: "wecom-moments.json not configured" };
  }
  const cleanText = validateWeComMomentText(params.text);
  const mediaType: WeComMediaType =
    params.mediaType || (params.videoPath ? "video" : params.imagePaths?.length ? "image" : "text");
  const senderMode: WeComSenderMode = params.senderMode || cfg.defaultSenderMode || "all";
  const explicitList = (params.userList ?? cfg.defaultUserList ?? [])
    .map((u) => u.trim())
    .filter((u) => SAFE_USER_RE.test(u));
  if (senderMode === "list" && explicitList.length === 0) {
    return { ok: false, code: "WECOM_EMPTY_SENDERS", errmsg: "userList is required when senderMode is list" };
  }
  if (mediaType === "image" && (params.imagePaths?.length || 0) > MAX_IMAGES) {
    return { ok: false, code: "WECOM_TOO_MANY_IMAGES", errmsg: `max ${MAX_IMAGES} images allowed` };
  }
  const senderKey = senderMode === "all" ? "ALL_FOLLOW_USERS" : explicitList.join(",");
  const dedupKey = buildDedupKey(cleanText, mediaType, senderKey);

  if (params.dryRun) {
    return {
      ok: true,
      dryRun: true,
      via: cfg.mode,
      senders: senderMode === "all" ? ["ALL_FOLLOW_USERS"] : explicitList,
      senderCount: senderMode === "all" ? 0 : explicitList.length,
      mediaType,
      dedupKey,
    };
  }

  if (cfg.mode === "ssh_bridge") {
    const argv = ["--publish", "--media-type", mediaType, "--text", cleanText, "--confirm-live"];
    if (senderMode === "all") argv.push("--all-follow-users");
    else argv.push("--sender", explicitList.join(","));
    const res = runSshBridge(cfg, argv);
    if (res.ok === true) {
      return {
        ok: true,
        via: "ssh_bridge",
        senders: Array.isArray(res.senders) ? (res.senders as string[]) : [],
        senderCount: typeof res.sender_count === "number" ? res.sender_count : 0,
        mediaType,
        mediaIds: typeof res.media_id === "string" && res.media_id ? [res.media_id] : [],
        jobId: typeof res.jobid === "string" ? res.jobid : undefined,
        jobStatus: typeof res.job_status === "number" ? res.job_status : undefined,
        momentId: typeof res.moment_id === "string" ? res.moment_id : undefined,
        invalidSenderList: Array.isArray(res.invalid_sender_list) ? (res.invalid_sender_list as string[]) : [],
        dedupKey: typeof res.dedup_key === "string" ? res.dedup_key : dedupKey,
      };
    }
    const err = classifyWeComError(
      typeof res.errcode === "number" ? res.errcode : undefined,
      String(res.errmsg || res.error || "ssh_bridge_publish_failed"),
    );
    return {
      ok: false,
      ...err,
      errcode: typeof res.errcode === "number" ? res.errcode : undefined,
      errmsg: String(res.errmsg || res.error || "ssh_bridge_publish_failed"),
    };
  }

  const fetchFn = params.fetchFn ?? fetch;
  const { baseUrl, headers } = resolveApiBase(cfg, params.apiBaseUrl);
  const tok = await fetchAccessToken(cfg, fetchFn, baseUrl, headers);
  if (!tok.ok) {
    const err = classifyWeComError(tok.errcode, tok.errmsg);
    return { ok: false, ...err, errcode: tok.errcode, errmsg: tok.errmsg };
  }

  let senders = explicitList;
  if (senderMode === "all") {
    const fu = await fetchWeComFollowUsers({ fetchFn, apiBaseUrl: baseUrl });
    if (!fu.ok) return fu;
    senders = fu.followUsers;
    if (senders.length === 0) {
      return { ok: false, code: "WECOM_EMPTY_SENDERS", errmsg: "follow_user_list is empty" };
    }
  }

  const attachments: Array<Record<string, unknown>> = [];
  const mediaIds: string[] = [];
  if (mediaType === "video" && params.videoPath) {
    const up = await uploadAttachment(fetchFn, baseUrl, headers, tok.token, params.videoPath, "video");
    if (!up.ok) {
      const err = classifyWeComError(up.errcode, up.errmsg);
      return { ok: false, ...err, errcode: up.errcode, errmsg: up.errmsg };
    }
    mediaIds.push(up.mediaId);
    attachments.push({ msgtype: "video", video: { media_id: up.mediaId } });
  } else if (mediaType === "image" && params.imagePaths?.length) {
    for (const imgPath of params.imagePaths.slice(0, MAX_IMAGES)) {
      const up = await uploadAttachment(fetchFn, baseUrl, headers, tok.token, imgPath, "image");
      if (!up.ok) {
        const err = classifyWeComError(up.errcode, up.errmsg);
        return { ok: false, ...err, errcode: up.errcode, errmsg: up.errmsg };
      }
      mediaIds.push(up.mediaId);
      attachments.push({ msgtype: "image", image: { media_id: up.mediaId } });
    }
  }

  const body: Record<string, unknown> = {
    text: { content: cleanText },
    visible_range: { sender_list: { user_list: senders } },
  };
  if (attachments.length > 0) body.attachments = attachments;

  const addRes = await fetchFn(
    `${baseUrl}/cgi-bin/externalcontact/add_moment_task?access_token=${encodeURIComponent(tok.token)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    },
  );
  const addData = (await addRes.json()) as { errcode?: number; errmsg?: string; jobid?: string };
  if (addData.errcode !== 0 || !addData.jobid) {
    const err = classifyWeComError(addData.errcode, String(addData.errmsg || `http_${addRes.status}`));
    return { ok: false, ...err, errcode: addData.errcode, errmsg: String(addData.errmsg || `http_${addRes.status}`) };
  }

  let jobStatus: number | undefined;
  let momentId: string | undefined;
  let invalidSenderList: string[] = [];
  const attempts = params.maxPollAttempts ?? 5;
  const intervalMs = params.pollIntervalMs ?? 1000;
  for (let i = 0; i < attempts; i++) {
    if (intervalMs > 0) await new Promise((r) => setTimeout(r, intervalMs));
    const pollRes = await fetchFn(
      `${baseUrl}/cgi-bin/externalcontact/get_moment_task_result?access_token=${encodeURIComponent(tok.token)}&jobid=${encodeURIComponent(addData.jobid)}`,
      { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
    );
    const pollData = (await pollRes.json()) as {
      errcode?: number;
      status?: number;
      result?: { moment_id?: string; invalid_sender_list?: { user_list?: string[] } };
    };
    jobStatus = pollData.status;
    momentId = pollData.result?.moment_id;
    invalidSenderList = pollData.result?.invalid_sender_list?.user_list ?? [];
    if (pollData.status === 3 || (pollData.errcode !== undefined && pollData.errcode !== 0)) break;
  }

  return {
    ok: true,
    via: cfg.mode,
    senders,
    senderCount: senders.length,
    mediaType,
    mediaIds,
    jobId: addData.jobid,
    jobStatus,
    momentId,
    invalidSenderList,
    dedupKey,
  };
}
