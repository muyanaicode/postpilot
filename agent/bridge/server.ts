// Local-only HTTP bridge for PostPilot (v0.3.0 + v1.0 Clean-Room Multi-Extension & Dual-Engine Bridge).
//
// Chrome extensions poll this process over 127.0.0.1; API/MCP/A2A/CLI clients call
// the HTTP endpoints. Supports simultaneous pairing of multiple extensions (keyed by extensionId,
// preferring highest semver v1.0 > v0.3.0 unless targetExtensionId is specified),
// Ed25519 signed DOM Recipe hot-sync, and Node CDP/biliup Dual-Engine execution.
import { randomBytes, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, mkdir, readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import { homedir } from "node:os";
import { basename, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type BiliupPublishInput, executeBiliupPublish } from "../engines/biliup.js";
import { type CdpStepAction, executeCdpActions } from "../engines/cdp.js";
import {
  deleteLocalWeChatMpConfig,
  executeLocalWeChatMpPublish,
  getLocalWeChatMpConfigSummary,
  saveLocalWeChatMpConfig,
} from "../engines/wechat-mp.js";
import { TRUSTED_RECIPE_PUBLIC_KEYS } from "../recipes/public-keys.js";
import { type SignedDomRecipeEnvelope, verifyRecipeEnvelopeNode } from "../recipes/schema.js";
import { AutonomousDripScheduler, type EnqueueRequest, type SchedulerDispatchOutcome } from "./scheduler.js";

type ExtensionCommand = {
  id: string;
  action:
    | "ping"
    | "reload"
    | "platforms"
    | "accounts"
    | "publish"
    | "status"
    | "capabilities"
    | "recipes.get"
    | "recipes.reload"
    | "drafts.list"
    | "drafts.get"
    | "drafts.save"
    | "drafts.versions"
    | "drafts.restore"
    | "drafts.delete";
  payload?: Record<string, unknown>;
};

type ExtensionSession = {
  key: string;
  extensionId: string;
  version: string;
  engineCapabilities: string[];
  lastContact: number;
  pollWaiter: ((value: ExtensionCommand | null) => void) | null;
  queued: ExtensionCommand[];
};

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

const HOST = "127.0.0.1";
const DEFAULT_PORT = 8797;
const CONFIG_DIR = join(homedir(), ".postpilot");
const CONFIG_PATH = join(CONFIG_DIR, "local-api.json");
const MEDIA_STAGE_DIR = join(CONFIG_DIR, "media-stage");
const RECIPE_CACHE_PATH = join(CONFIG_DIR, "dom-recipes.signed.json");
const REPO_ROOT = resolve(__dirname, "..", "..", "..");
const STUDIO_RECIPE_PATH = resolve(REPO_ROOT, "apps", "studio", "src", "dom_recipes.signed.json");
const PRICE_BOOK_SEED_PATH = resolve(REPO_ROOT, "apps", "studio", "src", "price_book.seed.mjs");
const MAX_BODY = 15 * 1024 * 1024;
const HEARTBEAT_TTL_MS = 45_000;
const MEDIA_TOKEN_TTL_MS = 60 * 60 * 1000;
const MEDIA_TOKEN_MAX_ENTRIES = 512;
const MEDIA_INLINE_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

type MediaTokenEntry = {
  filePath: string;
  mimeType: string;
  size: number;
  fileName: string;
  expiresAt: number;
};

const MIME_BY_EXT: Record<string, string> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
};

let port = Number(process.env.POSTPILOT_BRIDGE_PORT || DEFAULT_PORT);
let clientToken = "";
const sessions = new Map<string, ExtensionSession>();
const pending = new Map<string, Pending>();
const mediaTokens = new Map<string, MediaTokenEntry>();
let schedulerTimer: ReturnType<typeof setInterval> | null = null;

async function dispatchScheduledJobToExtension(input: {
  platform: string;
  syncData: Record<string, unknown>;
  autoPublish: boolean;
}): Promise<SchedulerDispatchOutcome> {
  const targetSession = activeSessions().find((s) => s.engineCapabilities.includes("media-chunk-v1"));
  if (!targetSession) {
    return {
      ok: false,
      reason: "extension_offline",
      error: "EXTENSION_UPGRADE_REQUIRED: reload PostPilot extension to enable media-chunk-v1.",
    };
  }
  const normalizedData = await normalizeSyncDataForLocalMedia(input.syncData);
  const pubRes = (await callExtension("publish", { data: normalizedData }, 30_000, targetSession.extensionId)) as {
    taskId?: string;
    failedPlatforms?: string[];
  };
  const taskId = typeof pubRes?.taskId === "string" ? pubRes.taskId : undefined;
  if (!taskId) {
    return {
      ok: false,
      reason: "dispatch_no_task_id",
      error: "Extension publish did not return a taskId.",
    };
  }
  const deadline = Date.now() + 360_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 4000));
    const task = (await callExtension("status", { taskId }, 20_000, targetSession.extensionId).catch(() => null)) as {
      targets?: Array<{
        platform?: string;
        state?: string;
        reason?: string;
        message?: string;
        url?: string;
      }>;
    } | null;
    if (!task || !Array.isArray(task.targets) || task.targets.length === 0) continue;
    const target = task.targets.find((t) => t.platform === input.platform) ?? task.targets[0];
    if (!target) continue;
    if (target.state === "queued" || target.state === "running") continue;
    if (target.state === "confirmed_published") {
      return {
        ok: true,
        taskId,
        targetStatus: target.state,
        reason: target.reason || "confirmed_published",
        url: target.url,
      };
    }
    const blockingReason =
      /^(?:login_required|captcha_required|qr_required|sms_required|account_restricted|upload_failed|upload_timeout|daily_quota_reached)$/i.test(
        target.reason || "",
      );
    if (
      !input.autoPublish &&
      (target.state === "confirmed_draft" || target.state === "needs_review") &&
      !blockingReason
    ) {
      return {
        ok: true,
        taskId,
        targetStatus: target.state,
        reason: target.reason || "confirmed_draft",
        url: target.url,
      };
    }
    return {
      ok: false,
      taskId,
      targetStatus: target.state,
      reason: target.reason || target.state || "publish_unconfirmed",
      error: target.message || target.reason || target.state || "publish_unconfirmed",
      url: target.url,
    };
  }
  return {
    ok: false,
    taskId,
    reason: "upload_timeout",
    error: "Timed out waiting for extension publication task completion.",
  };
}

const autonomousScheduler = new AutonomousDripScheduler({
  isExtensionConnected: () => activeSessions().some((s) => s.engineCapabilities.includes("media-chunk-v1")),
  dispatchBrowserPublish: dispatchScheduledJobToExtension,
});

function maybeRemoveStagedFile(filePath: string): void {
  if (filePath.startsWith(`${MEDIA_STAGE_DIR}/`)) {
    void unlink(filePath).catch(() => undefined);
  }
}

function pruneMediaTokens(): void {
  const now = Date.now();
  for (const [token, entry] of mediaTokens) {
    if (entry.expiresAt <= now) {
      mediaTokens.delete(token);
      maybeRemoveStagedFile(entry.filePath);
    }
  }
  while (mediaTokens.size > MEDIA_TOKEN_MAX_ENTRIES) {
    const oldestKey = mediaTokens.keys().next().value;
    if (!oldestKey) break;
    const evicted = mediaTokens.get(oldestKey);
    mediaTokens.delete(oldestKey);
    if (evicted) maybeRemoveStagedFile(evicted.filePath);
  }
}

async function sweepStaleStagedMedia(): Promise<void> {
  const files = await readdir(MEDIA_STAGE_DIR).catch(() => []);
  const cutoff = Date.now() - MEDIA_TOKEN_TTL_MS;
  for (const name of files) {
    const full = join(MEDIA_STAGE_DIR, name);
    const info = await stat(full).catch(() => null);
    if (info?.isFile() && info.mtimeMs < cutoff) {
      await unlink(full).catch(() => undefined);
    }
  }
}

function resolveLocalFilePathCandidate(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^file:\/\//i.test(trimmed)) {
    try {
      return fileURLToPath(trimmed);
    } catch {
      return null;
    }
  }
  if (/^https?:\/\//i.test(trimmed) || /^data:/i.test(trimmed) || /^blob:/i.test(trimmed)) {
    return null;
  }
  if (isAbsolute(trimmed)) return trimmed;
  return null;
}

export async function registerLocalMediaPath(
  rawPathOrFileUrl: string,
  options?: { inlineSmallImage?: boolean },
): Promise<{ name: string; url: string; originUrl: string; type: string; size: number }> {
  const localPath = resolveLocalFilePathCandidate(rawPathOrFileUrl);
  if (!localPath) throw new Error(`INVALID_LOCAL_MEDIA_PATH: ${rawPathOrFileUrl}`);
  const info = await stat(localPath).catch(() => null);
  if (!info || !info.isFile()) {
    throw new Error(`LOCAL_MEDIA_NOT_FOUND: ${localPath}`);
  }
  const fileName = basename(localPath);
  const mimeType = MIME_BY_EXT[extname(fileName).toLowerCase()] || "application/octet-stream";
  pruneMediaTokens();
  const token = randomBytes(32).toString("hex");
  mediaTokens.set(token, {
    filePath: localPath,
    mimeType,
    size: info.size,
    fileName,
    expiresAt: Date.now() + MEDIA_TOKEN_TTL_MS,
  });
  const mediaUrl = `http://${HOST}:${port}/v1/media/${token}/${encodeURIComponent(fileName)}`;
  let url = mediaUrl;
  if (
    options?.inlineSmallImage !== false &&
    mimeType.startsWith("image/") &&
    info.size <= MEDIA_INLINE_IMAGE_MAX_BYTES
  ) {
    const buf = await readFile(localPath);
    url = `data:${mimeType};base64,${buf.toString("base64")}`;
  }
  return {
    name: fileName,
    url,
    originUrl: mediaUrl,
    type: mimeType,
    size: info.size,
  };
}

export function parseScheduledPublishTimeMs(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return Math.floor(raw);
  if (typeof raw === "string" && raw.trim()) {
    const numeric = Number(raw.trim());
    if (Number.isFinite(numeric) && numeric > 1_000_000_000_000) return Math.floor(numeric);
    const parsed = Date.parse(raw.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

async function normalizeFileDataEntry(value: unknown): Promise<unknown> {
  if (typeof value === "string") {
    const candidate = resolveLocalFilePathCandidate(value);
    if (candidate) return registerLocalMediaPath(candidate);
    return value;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const rec = value as Record<string, unknown>;
  const pathCandidate =
    typeof rec.path === "string"
      ? resolveLocalFilePathCandidate(rec.path)
      : typeof rec.url === "string"
        ? resolveLocalFilePathCandidate(rec.url)
        : null;
  if (!pathCandidate) return value;
  const registered = await registerLocalMediaPath(pathCandidate);
  return {
    ...rec,
    name: typeof rec.name === "string" && rec.name.trim() ? rec.name : registered.name,
    url: registered.url,
    originUrl: registered.originUrl,
    type: typeof rec.type === "string" && rec.type.trim() ? rec.type : registered.type,
    size: typeof rec.size === "number" && rec.size > 0 ? rec.size : registered.size,
  };
}

async function normalizeMediaPayloadObject(source: Record<string, unknown>): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { ...source };
  const singlePathAliases: Array<[string, string]> = [
    ["videoPath", "video"],
    ["coverPath", "cover"],
    ["verticalCoverPath", "verticalCover"],
    ["horizontalCoverPath", "horizontalCover"],
    ["audioPath", "audio"],
  ];
  for (const [alias, targetField] of singlePathAliases) {
    const rawAlias = out[alias];
    if (typeof rawAlias === "string" && rawAlias.trim() && !out[targetField]) {
      out[targetField] = await registerLocalMediaPath(rawAlias);
    }
    if (alias in out) out[alias] = undefined;
  }
  if (Array.isArray(out.imagePaths) && !out.images) {
    out.images = await Promise.all(
      out.imagePaths
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .map((item) => registerLocalMediaPath(item)),
    );
  }
  if ("imagePaths" in out) out.imagePaths = undefined;
  if (Array.isArray(out.videoPaths) && !out.videos) {
    out.videos = await Promise.all(
      out.videoPaths
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .map((item) => registerLocalMediaPath(item)),
    );
  }
  if ("videoPaths" in out) out.videoPaths = undefined;

  for (const field of ["video", "cover", "verticalCover", "horizontalCover", "audio"] as const) {
    if (out[field] !== undefined) {
      out[field] = await normalizeFileDataEntry(out[field]);
    }
  }
  for (const listField of ["images", "videos"] as const) {
    if (Array.isArray(out[listField])) {
      out[listField] = await Promise.all((out[listField] as unknown[]).map((item) => normalizeFileDataEntry(item)));
    }
  }
  if (out.scheduledPublishTime !== undefined) {
    const ms = parseScheduledPublishTimeMs(out.scheduledPublishTime);
    if (ms !== undefined) out.scheduledPublishTime = ms;
  }
  return out;
}

export async function normalizeSyncDataForLocalMedia(
  syncData: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { ...syncData };
  if (out.data && typeof out.data === "object" && !Array.isArray(out.data)) {
    out.data = await normalizeMediaPayloadObject(out.data as Record<string, unknown>);
  }
  if (out.variants && typeof out.variants === "object" && !Array.isArray(out.variants)) {
    const nextVariants: Record<string, unknown> = {};
    for (const [plat, val] of Object.entries(out.variants as Record<string, unknown>)) {
      nextVariants[plat] =
        val && typeof val === "object" && !Array.isArray(val)
          ? await normalizeMediaPayloadObject(val as Record<string, unknown>)
          : val;
    }
    out.variants = nextVariants;
  }
  return out;
}

function compareSemver(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

function activeSessions(): ExtensionSession[] {
  const now = Date.now();
  return Array.from(sessions.values())
    .filter((s) => now - s.lastContact < HEARTBEAT_TTL_MS)
    .sort((a, b) => compareSemver(b.version, a.version) || b.lastContact - a.lastContact);
}

function selectSession(targetExtensionId?: string): ExtensionSession | null {
  const live = activeSessions();
  if (targetExtensionId) {
    return live.find((s) => s.extensionId === targetExtensionId) ?? null;
  }
  return live[0] ?? null;
}

function findSessionByKey(key: string): ExtensionSession | null {
  for (const session of sessions.values()) {
    if (session.key === key) return session;
  }
  return null;
}

const EXTENSION_ORIGIN_RE = /^(?:chrome-extension|moz-extension):\/\/[a-z0-9-]+$/i;

function isAllowedExtensionOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  return EXTENSION_ORIGIN_RE.test(origin.trim());
}

function headers(res: ServerResponse, req?: IncomingMessage, path?: string) {
  const origin = typeof req?.headers.origin === "string" ? req.headers.origin.trim() : "";
  const isExtRoute = Boolean(path?.startsWith("/v1/extension/"));
  if (isExtRoute) {
    if (origin && EXTENSION_ORIGIN_RE.test(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
    }
  } else {
    res.setHeader("Access-Control-Allow-Origin", "*");
  }
  res.setHeader("Access-Control-Allow-Headers", "authorization, content-type");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Private-Network", "true");
  res.setHeader("Cache-Control", "no-store");
}

function json(res: ServerResponse, status: number, body: unknown) {
  if (!res.hasHeader("Cache-Control")) {
    headers(res);
  }
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY) throw new Error("BODY_TOO_LARGE");
    chunks.push(buffer);
  }
  if (!chunks.length) return {};
  const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("INVALID_JSON");
  return value as Record<string, unknown>;
}

async function loadConfig(): Promise<void> {
  await mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 });
  const envPort = Number(process.env.POSTPILOT_BRIDGE_PORT || 0);
  try {
    const saved = JSON.parse(await readFile(CONFIG_PATH, "utf8")) as { token?: unknown; port?: unknown };
    if (typeof saved.token === "string" && saved.token.length >= 32) clientToken = saved.token;
    if (
      !envPort &&
      typeof saved.port === "number" &&
      Number.isInteger(saved.port) &&
      saved.port > 0 &&
      saved.port < 65536
    ) {
      port = saved.port;
    }
  } catch {
    // First run or invalid file: replace below.
  }
  if (!clientToken) clientToken = randomUUID() + randomUUID();
  if (!envPort || envPort === DEFAULT_PORT) {
    await writeFile(
      CONFIG_PATH,
      JSON.stringify({ token: clientToken, port, createdAt: new Date().toISOString() }, null, 2),
      { mode: 0o600 },
    );
    await chmod(CONFIG_PATH, 0o600);
  }
}

function authorized(req: IncomingMessage): boolean {
  const header = req.headers.authorization;
  return typeof header === "string" && header.startsWith("Bearer ") && header.slice(7) === clientToken;
}

function dispatch(session: ExtensionSession, command: ExtensionCommand): void {
  console.log(`[bridge] dispatch ${command.action} ${command.id} -> ${session.extensionId}@${session.version}`);
  if (session.pollWaiter) {
    const waiter = session.pollWaiter;
    session.pollWaiter = null;
    waiter(command);
    return;
  }
  session.queued.push(command);
}

function callExtension(
  action: ExtensionCommand["action"],
  payload?: Record<string, unknown>,
  timeoutMs = 30_000,
  targetExtensionId?: string,
): Promise<unknown> {
  const session = selectSession(targetExtensionId);
  if (!session) return Promise.reject(new Error("EXTENSION_NOT_CONNECTED"));
  const id = randomUUID();
  return new Promise((resolvePromise, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      console.error(`[bridge] timeout ${action} ${id}`);
      reject(new Error("EXTENSION_TIMEOUT"));
    }, timeoutMs);
    pending.set(id, { resolve: resolvePromise, reject, timer });
    dispatch(session, { id, action, payload });
  });
}

async function loadVerifiedRecipes(): Promise<{
  verified: true;
  source: "cache" | "repo";
  envelope: SignedDomRecipeEnvelope;
}> {
  for (const [source, filePath] of [
    ["cache", RECIPE_CACHE_PATH],
    ["repo", STUDIO_RECIPE_PATH],
  ] as const) {
    try {
      const raw = JSON.parse(await readFile(filePath, "utf8")) as unknown;
      const check = verifyRecipeEnvelopeNode(raw, TRUSTED_RECIPE_PUBLIC_KEYS, 0);
      if (check.ok) {
        return { verified: true, source, envelope: check.envelope };
      }
    } catch {
      // Try next source
    }
  }
  throw new Error("RECIPE_BUNDLE_UNAVAILABLE");
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", `http://${HOST}:${port}`);
  const path = url.pathname;
  if (path.startsWith("/v1/extension/") && !isAllowedExtensionOrigin(req.headers.origin)) {
    res.setHeader("Cache-Control", "no-store");
    res.writeHead(403, { "content-type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify({
        ok: false,
        error: { code: "FORBIDDEN_ORIGIN", message: "Only browser extension origins may access /v1/extension/*." },
      }),
    );
    return;
  }
  headers(res, req, path);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }
  const targetExt = url.searchParams.get("extensionId") || undefined;

  if (req.method === "GET" && path === "/v1/health") {
    const live = activeSessions();
    const primary = live[0] ?? null;
    const recipeInfo = await loadVerifiedRecipes()
      .then((loaded) => ({
        verified: true,
        source: loaded.source,
        version: loaded.envelope.version,
        keyId: loaded.envelope.keyId,
        issuedAt: loaded.envelope.issuedAt,
        platformCount: loaded.envelope.payload.platforms.length,
      }))
      .catch(() => null);
    const a2aPort = Number(process.env.POSTPILOT_A2A_PORT || 8796);
    json(res, 200, {
      ok: true,
      service: "postpilot-local-api",
      version: "1.0.1",
      extensionConnected: live.length > 0,
      extensionId: primary?.extensionId ?? null,
      extensionVersion: primary?.version ?? null,
      connectedExtensions: live.map((s) => ({
        extensionId: s.extensionId,
        version: s.version,
        engineCapabilities: s.engineCapabilities,
        lastContact: s.lastContact,
      })),
      engines: ["dom-adapter-100+", "dom-recipe", "biliup", "cdp", "wechat-mp-api", "autonomous-drip-scheduler"],
      queueSummary: autonomousScheduler.getSummary(),
      recipeSummary: recipeInfo,
      entrypoints: {
        repoRoot: REPO_ROOT,
        mcpServerPath: resolve(__dirname, "..", "mcp", "server.js"),
        cliPath: resolve(__dirname, "..", "cli.js"),
        skillDocPath: resolve(REPO_ROOT, "skills", "postpilot", "SKILL.md"),
        skillJsonPath: resolve(REPO_ROOT, "agent", "skills", "publish-skill.json"),
        a2aUrl: `http://127.0.0.1:${a2aPort}`,
      },
      port,
    });
    return;
  }

  if (req.method === "GET" && path === "/v1/plg-seed") {
    try {
      const lang = url.searchParams.get("lang") === "en" ? "en" : "zh";
      const mod = (await import(pathToFileURL(PRICE_BOOK_SEED_PATH).href)) as {
        PRICE_BOOK_SEED?: {
          postpilot_plg?: {
            updated_at?: string;
            checkout_base_url?: string;
            free?: Record<string, unknown>;
            plans?: Record<string, Record<string, unknown>>;
            referral?: Record<string, unknown>;
          };
        };
      };
      const seed = mod.PRICE_BOOK_SEED?.postpilot_plg;
      if (!seed || !seed.plans) {
        json(res, 503, { ok: false, error: { code: "PLG_SEED_UNAVAILABLE" } });
        return;
      }
      const plans = Object.entries(seed.plans).map(([id, spec]) => {
        const activePhase = String(spec.active_phase || "founders");
        const phases = (spec.phases || {}) as Record<string, Record<string, unknown>>;
        const phase = phases[activePhase] || Object.values(phases)[0] || {};
        return {
          id,
          name: lang === "en" ? String(spec.name_en || id) : String(spec.name_zh || id),
          maxDevices: Number(spec.max_devices || 2),
          bonusCredits: Number(spec.bonus_credits || 0),
          activePhase,
          phaseLabel: lang === "en" ? String(phase.label_en || activePhase) : String(phase.label_zh || activePhase),
          priceUsd: Number(phase.usd || 0),
          priceCny: Number(phase.cny || 0),
          seatCap: Number(phase.seat_cap || 0),
          checkoutUrl: `${String(seed.checkout_base_url || "/checkout")}?plan=${encodeURIComponent(id)}&phase=${encodeURIComponent(activePhase)}`,
        };
      });
      json(res, 200, {
        ok: true,
        schema: "postpilot.plg-offers/v1",
        lang,
        updatedAt: seed.updated_at || "",
        plans,
        referral: {
          referrerBonusCredits: Number(seed.referral?.referrer_bonus_credits || 20),
          inviteeBonusCredits: Number(seed.referral?.invitee_bonus_credits || 20),
        },
      });
    } catch (error) {
      json(res, 500, { ok: false, error: { code: "PLG_SEED_ERROR", message: String(error) } });
    }
    return;
  }

  if (req.method === "POST" && path === "/v1/extension/hello") {
    const body = await readBody(req);
    if (typeof body.key !== "string" || body.key.length < 16) {
      json(res, 400, { ok: false, error: { code: "INVALID_KEY", message: "A bridge key is required." } });
      return;
    }
    const extId =
      typeof body.extensionId === "string" && body.extensionId ? body.extensionId : `ext-${body.key.slice(0, 8)}`;
    const version = typeof body.version === "string" && body.version ? body.version : "0.3.0";
    const engineCapabilities = Array.isArray(body.engineCapabilities)
      ? body.engineCapabilities.filter((v): v is string => typeof v === "string")
      : ["dom-legacy"];

    const existing = sessions.get(extId);
    if (existing) {
      existing.key = body.key;
      existing.version = version;
      existing.engineCapabilities = engineCapabilities;
      existing.lastContact = Date.now();
    } else {
      sessions.set(extId, {
        key: body.key,
        extensionId: extId,
        version,
        engineCapabilities,
        lastContact: Date.now(),
        pollWaiter: null,
        queued: [],
      });
    }
    console.log(`[bridge] extension hello ${extId}@${version}`);
    json(res, 200, { ok: true, extensionId: extId, version });
    return;
  }

  if (req.method === "GET" && path === "/v1/extension/poll") {
    const key = url.searchParams.get("key") || "";
    const session = key ? findSessionByKey(key) : null;
    if (!session) {
      json(res, 401, { ok: false, error: { code: "UNAUTHORIZED", message: "Invalid extension key." } });
      return;
    }
    session.lastContact = Date.now();
    if (session.queued.length) {
      json(res, 200, session.queued.shift());
      return;
    }
    if (session.pollWaiter) {
      const stale = session.pollWaiter;
      session.pollWaiter = null;
      stale(null);
    }
    const command = await new Promise<ExtensionCommand | null>((resolvePromise) => {
      session.pollWaiter = resolvePromise;
      setTimeout(() => {
        if (session.pollWaiter === resolvePromise) {
          session.pollWaiter = null;
          resolvePromise(null);
        }
      }, 25_000);
    });
    if (!command) {
      res.writeHead(204);
      res.end();
      return;
    }
    json(res, 200, command);
    return;
  }

  if (req.method === "POST" && path === "/v1/extension/result") {
    const body = await readBody(req);
    const session = typeof body.key === "string" ? findSessionByKey(body.key) : null;
    if (!session) {
      json(res, 401, { ok: false, error: { code: "UNAUTHORIZED", message: "Invalid extension key." } });
      return;
    }
    session.lastContact = Date.now();
    if (typeof body.id !== "string") {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "Missing command id." } });
      return;
    }
    const entry = pending.get(body.id);
    if (!entry) {
      json(res, 200, { ok: true, ignored: true });
      return;
    }
    pending.delete(body.id);
    clearTimeout(entry.timer);
    console.log(`[bridge] result ${body.id} ok=${String(body.ok)}`);
    if (body.ok === true) entry.resolve(body.result);
    else
      entry.reject(
        new Error(
          typeof body.error === "object" && body.error
            ? JSON.stringify(body.error)
            : String(body.error ?? "EXTENSION_ERROR"),
        ),
      );
    json(res, 200, { ok: true });
    return;
  }

  // Extension-authenticated autonomous queue & WeChat MP bridge endpoints
  if (req.method === "GET" && path === "/v1/extension/queue") {
    const key = url.searchParams.get("key") || "";
    const session = key ? findSessionByKey(key) : null;
    if (!session) {
      json(res, 401, { ok: false, error: { code: "UNAUTHORIZED", message: "Invalid extension key." } });
      return;
    }
    session.lastContact = Date.now();
    await autonomousScheduler.load();
    const jobs = await autonomousScheduler.listJobs();
    json(res, 200, {
      ok: true,
      result: { summary: autonomousScheduler.getSummary(), jobs: jobs.slice(0, 500) },
    });
    return;
  }

  if (req.method === "POST" && path === "/v1/extension/enqueue") {
    const body = await readBody(req);
    const session = typeof body.key === "string" ? findSessionByKey(body.key) : null;
    if (!session) {
      json(res, 401, { ok: false, error: { code: "UNAUTHORIZED", message: "Invalid extension key." } });
      return;
    }
    session.lastContact = Date.now();
    const payload =
      body.request && typeof body.request === "object" && !Array.isArray(body.request)
        ? (body.request as EnqueueRequest)
        : (body as unknown as EnqueueRequest);
    const result = await autonomousScheduler.enqueue(payload);
    void autonomousScheduler.tick().catch(() => undefined);
    json(res, 200, { ok: true, result });
    return;
  }

  if (req.method === "POST" && path === "/v1/extension/queue-action") {
    const body = await readBody(req);
    const session = typeof body.key === "string" ? findSessionByKey(body.key) : null;
    if (!session) {
      json(res, 401, { ok: false, error: { code: "UNAUTHORIZED", message: "Invalid extension key." } });
      return;
    }
    session.lastContact = Date.now();
    const action = typeof body.action === "string" ? body.action : "";
    if (action === "resume" || action === "retry-failed") {
      const requestedStatus =
        action === "retry-failed"
          ? "failed"
          : body.status === "paused_human_action" ||
              body.status === "failed" ||
              body.status === "waiting_quota_window" ||
              body.status === "all"
            ? body.status
            : undefined;
      const result = await autonomousScheduler.resumeJobs({
        jobId: typeof body.jobId === "string" ? body.jobId : undefined,
        platform: typeof body.platform === "string" ? body.platform : undefined,
        status: requestedStatus,
        intervalMinutes: typeof body.intervalMinutes === "number" ? body.intervalMinutes : undefined,
        restagedMedia:
          body.restagedMedia && typeof body.restagedMedia === "object" && !Array.isArray(body.restagedMedia)
            ? (body.restagedMedia as Record<string, Record<string, unknown>>)
            : undefined,
      });
      void autonomousScheduler.tick().catch(() => undefined);
      json(res, 200, { ok: true, result });
      return;
    }
    if (action === "cancel" && typeof body.jobId === "string") {
      const result = await autonomousScheduler.cancelJob(body.jobId);
      json(res, 200, { ok: true, result });
      return;
    }
    if (action === "tick") {
      const result = await autonomousScheduler.tick();
      json(res, 200, { ok: true, result: { ...result, summary: autonomousScheduler.getSummary() } });
      return;
    }
    json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "Unsupported queue action." } });
    return;
  }

  if (req.method === "GET" && path === "/v1/extension/wechat-mp/config") {
    const key = url.searchParams.get("key") || "";
    const session = key ? findSessionByKey(key) : null;
    if (!session) {
      json(res, 401, { ok: false, error: { code: "UNAUTHORIZED", message: "Invalid extension key." } });
      return;
    }
    session.lastContact = Date.now();
    json(res, 200, { ok: true, result: await getLocalWeChatMpConfigSummary() });
    return;
  }

  if (req.method === "POST" && path === "/v1/extension/wechat-mp/config") {
    const body = await readBody(req);
    const session = typeof body.key === "string" ? findSessionByKey(body.key) : null;
    if (!session) {
      json(res, 401, { ok: false, error: { code: "UNAUTHORIZED", message: "Invalid extension key." } });
      return;
    }
    session.lastContact = Date.now();
    if (body.delete === true) {
      json(res, 200, { ok: true, result: { deleted: await deleteLocalWeChatMpConfig() } });
      return;
    }
    const saved = await saveLocalWeChatMpConfig({
      mode: body.mode === "console_proxy" ? "console_proxy" : "direct",
      appId: typeof body.appId === "string" ? body.appId : undefined,
      appSecret: typeof body.appSecret === "string" ? body.appSecret : undefined,
      consoleOrigin: typeof body.consoleOrigin === "string" ? body.consoleOrigin : undefined,
      pairKey: typeof body.pairKey === "string" ? body.pairKey : undefined,
      accountType:
        body.accountType === "service" ||
        body.accountType === "subscription_verified" ||
        body.accountType === "subscription_personal"
          ? body.accountType
          : undefined,
      defaultPublishMode: body.defaultPublishMode === "draft_only" ? "draft_only" : "freepublish",
      verify: body.verify !== false,
    });
    json(res, 200, { ok: true, result: saved });
    return;
  }

  const mediaMatch = path.match(/^\/v1\/media\/([a-f0-9]{64})(?:\/[^/]+)?$/u);
  if ((req.method === "GET" || req.method === "HEAD") && mediaMatch) {
    pruneMediaTokens();
    const entry = mediaTokens.get(mediaMatch[1]);
    if (!entry) {
      json(res, 404, { ok: false, error: { code: "MEDIA_NOT_FOUND", message: "Media token missing or expired." } });
      return;
    }
    const info = await stat(entry.filePath).catch(() => null);
    if (!info || !info.isFile()) {
      mediaTokens.delete(mediaMatch[1]);
      json(res, 404, { ok: false, error: { code: "MEDIA_NOT_FOUND", message: "Local media file no longer exists." } });
      return;
    }
    const total = info.size;
    const rangeHeader = typeof req.headers.range === "string" ? req.headers.range : "";
    const rangeMatch = rangeHeader.match(/^bytes=(\d*)-(\d*)$/u);
    if (rangeMatch) {
      const start = rangeMatch[1] ? Number.parseInt(rangeMatch[1], 10) : 0;
      const end = rangeMatch[2] ? Math.min(Number.parseInt(rangeMatch[2], 10), total - 1) : total - 1;
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
        res.writeHead(416, { "content-range": `bytes */${total}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        "content-type": entry.mimeType,
        "content-length": String(end - start + 1),
        "content-range": `bytes ${start}-${end}/${total}`,
        "accept-ranges": "bytes",
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      await new Promise<void>((resolveStream, rejectStream) => {
        const stream = createReadStream(entry.filePath, { start, end });
        stream.on("error", rejectStream);
        stream.on("end", resolveStream);
        stream.pipe(res);
      });
      return;
    }
    res.writeHead(200, {
      "content-type": entry.mimeType,
      "content-length": String(total),
      "accept-ranges": "bytes",
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    await new Promise<void>((resolveStream, rejectStream) => {
      const stream = createReadStream(entry.filePath);
      stream.on("error", rejectStream);
      stream.on("end", resolveStream);
      stream.pipe(res);
    });
    return;
  }

  if (!authorized(req)) {
    json(res, 401, { ok: false, error: { code: "UNAUTHORIZED", message: "Missing or invalid bearer token." } });
    return;
  }

  if (req.method === "POST" && path === "/v1/media/register") {
    const body = await readBody(req);
    if (typeof body.path !== "string" || !body.path.trim()) {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "path must be a local file path." } });
      return;
    }
    const registered = await registerLocalMediaPath(body.path, {
      inlineSmallImage: body.inlineSmallImage !== false,
    });
    json(res, 200, { ok: true, result: registered });
    return;
  }

  // ---- PostPilot v1.0 Signed Cloud DOM Recipes & Dual Engine Endpoints ----
  if (req.method === "GET" && path === "/v1/recipes") {
    const loaded = await loadVerifiedRecipes();
    json(res, 200, {
      ok: true,
      result: {
        verified: true,
        source: loaded.source,
        schema: loaded.envelope.schema,
        version: loaded.envelope.version,
        issuedAt: loaded.envelope.issuedAt,
        keyId: loaded.envelope.keyId,
        platformCount: loaded.envelope.payload.platforms.length,
        platforms: loaded.envelope.payload.platforms,
      },
    });
    return;
  }

  if (req.method === "POST" && path === "/v1/recipes/sync") {
    const body = await readBody(req);
    const sourceUrl =
      typeof body.sourceUrl === "string" && body.sourceUrl
        ? body.sourceUrl
        : process.env.POSTPILOT_RECIPE_URL || "https://studio.pulseagent.io/v1/dom-recipes";
    let currentVersion = 0;
    try {
      const existing = await loadVerifiedRecipes();
      currentVersion = existing.envelope.version;
    } catch {
      currentVersion = 0;
    }
    const upstream = await fetch(sourceUrl, { signal: AbortSignal.timeout(15_000) });
    if (!upstream.ok) {
      json(res, 502, {
        ok: false,
        error: { code: `RECIPE_SYNC_HTTP_${upstream.status}`, message: `Upstream ${upstream.status}` },
      });
      return;
    }
    const remoteJson = (await upstream.json()) as unknown;
    const minVersion = body.allowSameVersion === false ? currentVersion + 1 : currentVersion;
    const verified = verifyRecipeEnvelopeNode(remoteJson, TRUSTED_RECIPE_PUBLIC_KEYS, minVersion);
    if (!verified.ok) {
      json(res, 422, { ok: false, error: { code: verified.code, message: verified.message } });
      return;
    }
    await mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 });
    await writeFile(RECIPE_CACHE_PATH, `${JSON.stringify(verified.envelope, null, 2)}\n`, { mode: 0o600 });

    const reloadedExtensions: string[] = [];
    for (const s of activeSessions()) {
      if (s.engineCapabilities.includes("dom-recipe")) {
        try {
          await callExtension("recipes.reload", { envelope: verified.envelope }, 10_000, s.extensionId);
          reloadedExtensions.push(s.extensionId);
        } catch {
          // Extension may reload on next alarm tick
        }
      }
    }
    json(res, 200, {
      ok: true,
      result: {
        verified: true,
        sourceUrl,
        version: verified.envelope.version,
        keyId: verified.envelope.keyId,
        platformCount: verified.envelope.payload.platforms.length,
        reloadedExtensions,
      },
    });
    return;
  }

  if (req.method === "POST" && path === "/v1/engine/execute") {
    const body = await readBody(req);
    const engine = typeof body.engine === "string" ? body.engine : "biliup";
    if (engine === "biliup") {
      const params = (body.params && typeof body.params === "object" ? body.params : body) as Record<string, unknown>;
      const videoBytes = typeof params.videoBase64 === "string" ? Buffer.from(params.videoBase64, "base64") : undefined;
      const coverBytes = typeof params.coverBase64 === "string" ? Buffer.from(params.coverBase64, "base64") : undefined;
      const receipt = await executeBiliupPublish({
        videoPath: typeof params.videoPath === "string" ? params.videoPath : undefined,
        videoBytes,
        videoFilename: typeof params.videoFilename === "string" ? params.videoFilename : undefined,
        coverPath: typeof params.coverPath === "string" ? params.coverPath : undefined,
        coverBytes,
        title: typeof params.title === "string" ? params.title : "",
        desc: typeof params.desc === "string" ? params.desc : "",
        tags: Array.isArray(params.tags) ? params.tags.filter((t): t is string => typeof t === "string") : [],
        tid: typeof params.tid === "number" ? params.tid : undefined,
        scheduledPublishTime: typeof params.scheduledPublishTime === "number" ? params.scheduledPublishTime : undefined,
        cookie: typeof params.cookie === "string" ? params.cookie : undefined,
        memberApiBase: typeof params.memberApiBase === "string" ? params.memberApiBase : undefined,
        uploadBaseOverride: typeof params.uploadBaseOverride === "string" ? params.uploadBaseOverride : undefined,
      } satisfies BiliupPublishInput);
      json(res, 200, { ok: true, result: receipt });
      return;
    }
    if (engine === "cdp") {
      const params = (body.params && typeof body.params === "object" ? body.params : body) as Record<string, unknown>;
      const actions = Array.isArray(params.actions) ? (params.actions as CdpStepAction[]) : [];
      if (!actions.length) {
        json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "CDP actions array is required." } });
        return;
      }
      const receipt = await executeCdpActions({
        wsUrl: typeof params.wsUrl === "string" ? params.wsUrl : undefined,
        debugPort: typeof params.debugPort === "number" ? params.debugPort : undefined,
        urlContains: typeof params.urlContains === "string" ? params.urlContains : undefined,
        actions,
      });
      json(res, 200, { ok: true, result: receipt });
      return;
    }
    json(res, 400, { ok: false, error: { code: "UNKNOWN_ENGINE", message: `Unsupported engine: ${engine}` } });
    return;
  }

  // ---- Autonomous Drip Scheduler & Official WeChat MP Endpoints ----
  if (req.method === "GET" && path === "/v1/queue") {
    await autonomousScheduler.load();
    const status = url.searchParams.get("status") || undefined;
    const platform = url.searchParams.get("platform") || undefined;
    const jobs = await autonomousScheduler.listJobs({ status, platform });
    json(res, 200, { ok: true, result: { summary: autonomousScheduler.getSummary(), jobs } });
    return;
  }

  if (req.method === "POST" && path === "/v1/queue/enqueue") {
    const body = await readBody(req);
    const result = await autonomousScheduler.enqueue(body as unknown as EnqueueRequest);
    json(res, 200, { ok: true, result });
    return;
  }

  if (req.method === "POST" && path === "/v1/queue/resume") {
    const body = await readBody(req);
    const result = await autonomousScheduler.resumeJobs({
      jobId: typeof body.jobId === "string" ? body.jobId : undefined,
      platform: typeof body.platform === "string" ? body.platform : undefined,
      status:
        body.status === "paused_human_action" ||
        body.status === "failed" ||
        body.status === "waiting_quota_window" ||
        body.status === "all"
          ? body.status
          : undefined,
      intervalMinutes: typeof body.intervalMinutes === "number" ? body.intervalMinutes : undefined,
      restagedMedia:
        body.restagedMedia && typeof body.restagedMedia === "object" && !Array.isArray(body.restagedMedia)
          ? (body.restagedMedia as Record<string, Record<string, unknown>>)
          : undefined,
    });
    json(res, 200, { ok: true, result });
    return;
  }

  if (req.method === "POST" && path === "/v1/queue/cancel") {
    const body = await readBody(req);
    if (typeof body.jobId !== "string" || !body.jobId.trim()) {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "jobId is required." } });
      return;
    }
    const result = await autonomousScheduler.cancelJob(body.jobId.trim());
    json(res, 200, { ok: true, result });
    return;
  }

  if (req.method === "POST" && path === "/v1/queue/tick") {
    const result = await autonomousScheduler.tick();
    json(res, 200, { ok: true, result: { ...result, summary: autonomousScheduler.getSummary() } });
    return;
  }

  if (req.method === "POST" && path === "/v1/extension/reload") {
    json(res, 200, { ok: true, result: await callExtension("reload", {}, 5_000, targetExt) });
    return;
  }

  if (req.method === "GET" && path === "/v1/wechat-mp/config") {
    json(res, 200, { ok: true, result: await getLocalWeChatMpConfigSummary() });
    return;
  }

  if (req.method === "POST" && path === "/v1/wechat-mp/config") {
    const body = await readBody(req);
    const saved = await saveLocalWeChatMpConfig({
      mode: body.mode === "console_proxy" ? "console_proxy" : "direct",
      appId: typeof body.appId === "string" ? body.appId : undefined,
      appSecret: typeof body.appSecret === "string" ? body.appSecret : undefined,
      consoleOrigin: typeof body.consoleOrigin === "string" ? body.consoleOrigin : undefined,
      pairKey: typeof body.pairKey === "string" ? body.pairKey : undefined,
      accountType:
        body.accountType === "service" ||
        body.accountType === "subscription_verified" ||
        body.accountType === "subscription_personal"
          ? body.accountType
          : undefined,
      defaultPublishMode: body.defaultPublishMode === "draft_only" ? "draft_only" : "freepublish",
      verify: body.verify !== false,
    });
    json(res, 200, { ok: true, result: saved });
    return;
  }

  if (req.method === "DELETE" && path === "/v1/wechat-mp/config") {
    json(res, 200, { ok: true, result: { deleted: await deleteLocalWeChatMpConfig() } });
    return;
  }

  if (req.method === "POST" && path === "/v1/wechat-mp/publish") {
    const body = await readBody(req);
    const receipt = await executeLocalWeChatMpPublish({
      title: typeof body.title === "string" ? body.title : "",
      contentHtml:
        typeof body.contentHtml === "string" ? body.contentHtml : typeof body.content === "string" ? body.content : "",
      author: typeof body.author === "string" ? body.author : undefined,
      digest: typeof body.digest === "string" ? body.digest : undefined,
      contentSourceUrl: typeof body.contentSourceUrl === "string" ? body.contentSourceUrl : undefined,
      coverPath: typeof body.coverPath === "string" ? body.coverPath : undefined,
      coverImageUrl: typeof body.coverImageUrl === "string" ? body.coverImageUrl : undefined,
      coverImageDataUrl: typeof body.coverImageDataUrl === "string" ? body.coverImageDataUrl : undefined,
      coverThumbMediaId: typeof body.coverThumbMediaId === "string" ? body.coverThumbMediaId : undefined,
      publishMode:
        body.publishMode === "draft_only" || body.publishMode === "freepublish" ? body.publishMode : undefined,
    });
    json(res, 200, { ok: true, result: receipt });
    return;
  }

  // ---- Existing Extension Bridge Endpoints (Backwards-Compatible with v0.3.0 & v1.0) ----
  if (req.method === "GET" && path === "/v1/platforms") {
    json(res, 200, { ok: true, result: await callExtension("platforms", undefined, 30_000, targetExt) });
    return;
  }
  if (req.method === "GET" && path === "/v1/accounts") {
    json(res, 200, { ok: true, result: await callExtension("accounts", undefined, 60_000, targetExt) });
    return;
  }
  if (req.method === "GET" && path === "/v1/capabilities") {
    json(res, 200, { ok: true, result: await callExtension("capabilities", undefined, 30_000, targetExt) });
    return;
  }
  if (req.method === "POST" && path === "/v1/publish") {
    const body = await readBody(req);
    const data = body.data;
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "data must be a SyncData object." } });
      return;
    }
    const normalizedData = await normalizeSyncDataForLocalMedia(data as Record<string, unknown>);
    const extOverride = typeof body.extensionId === "string" ? body.extensionId : targetExt;
    const result = await callExtension(
      "publish",
      {
        data: normalizedData,
        ...(typeof body.sourceWindowId === "number" ? { sourceWindowId: body.sourceWindowId } : {}),
      },
      30_000,
      extOverride,
    );
    json(res, 200, { ok: true, result });
    return;
  }
  const statusMatch = path.match(/^\/v1\/tasks\/([^/]+)$/u);
  if (req.method === "GET" && statusMatch) {
    json(res, 200, {
      ok: true,
      result: await callExtension("status", { taskId: decodeURIComponent(statusMatch[1]) }, 30_000, targetExt),
    });
    return;
  }

  if (req.method === "GET" && path === "/v1/drafts") {
    json(res, 200, {
      ok: true,
      result: await callExtension(
        "drafts.list",
        { ...(url.searchParams.get("status") ? { status: url.searchParams.get("status") as string } : {}) },
        30_000,
        targetExt,
      ),
    });
    return;
  }
  if (req.method === "POST" && path === "/v1/drafts") {
    const body = await readBody(req);
    const draft = body.draft;
    if (!draft || typeof draft !== "object" || Array.isArray(draft)) {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "draft must be an object." } });
      return;
    }
    json(res, 200, {
      ok: true,
      result: await callExtension(
        "drafts.save",
        { draft, ...(typeof body.id === "string" ? { id: body.id } : {}) },
        30_000,
        targetExt,
      ),
    });
    return;
  }
  const draftMatch = path.match(/^\/v1\/drafts\/([^/]+)(\/versions|\/restore)?$/u);
  if (draftMatch) {
    const draftId = decodeURIComponent(draftMatch[1]);
    const suffix = draftMatch[2];
    if (req.method === "GET" && !suffix) {
      json(res, 200, { ok: true, result: await callExtension("drafts.get", { id: draftId }, 30_000, targetExt) });
      return;
    }
    if (req.method === "GET" && suffix === "/versions") {
      json(res, 200, { ok: true, result: await callExtension("drafts.versions", { id: draftId }, 30_000, targetExt) });
      return;
    }
    if (req.method === "POST" && suffix === "/restore") {
      const body = await readBody(req);
      if (typeof body.version !== "number" || !Number.isInteger(body.version)) {
        json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "version must be an integer." } });
        return;
      }
      json(res, 200, {
        ok: true,
        result: await callExtension("drafts.restore", { id: draftId, version: body.version }, 30_000, targetExt),
      });
      return;
    }
    if (req.method === "DELETE" && !suffix) {
      json(res, 200, { ok: true, result: await callExtension("drafts.delete", { id: draftId }, 30_000, targetExt) });
      return;
    }
  }

  json(res, 404, { ok: false, error: { code: "NOT_FOUND", message: "Unknown endpoint." } });
}

export async function startBridge(): Promise<{ port: number; configPath: string }> {
  await loadConfig();
  await autonomousScheduler.load();
  void sweepStaleStagedMedia().catch(() => undefined);
  if (!schedulerTimer) {
    schedulerTimer = setInterval(() => {
      void autonomousScheduler.tick().catch((err) => {
        console.error("[scheduler] tick error:", err instanceof Error ? err.message : String(err));
      });
    }, 20_000);
    schedulerTimer.unref();
  }
  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      const code = message === "EXTENSION_NOT_CONNECTED" ? 503 : message === "EXTENSION_TIMEOUT" ? 504 : 400;
      json(res, code, { ok: false, error: { code: message, message } });
    });
  });
  await new Promise<void>((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(port, HOST, () => resolvePromise());
  });
  return { port, configPath: CONFIG_PATH };
}

if (typeof require !== "undefined" && require.main === module) {
  startBridge()
    .then(({ port: activePort, configPath }) => {
      console.log(`PostPilot v1.0 local API: http://${HOST}:${activePort}`);
      console.log(`Bearer token file: ${configPath}`);
      console.log("Multi-extension pairing (v0.3.0 + v1.0), Ed25519 Recipes & CDP/biliup Dual Engine ready.");
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
