// HTTP client for the local PostPilot bridge. The bridge owns the extension
// connection; MCP/A2A/CLI are clients of the same 127.0.0.1 API.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { copyFile, mkdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PublicationTask } from "../core/publication.js";

export interface BridgeConfig {
  token: string;
  port: number;
  configPath: string;
}

export interface BridgeHealth {
  ok: boolean;
  service: string;
  extensionConnected: boolean;
  extensionId?: string | null;
  port: number;
}

export interface BridgePublishResult {
  status: "received" | "existing";
  taskId?: string;
  failedPlatforms: string[];
  extensionId?: string;
}

// The local API exposes the task ledger but never the internal commit token.
export type BridgeTask = Omit<PublicationTask, "commitToken">;

export interface BridgePlatform {
  name: string;
  platformName?: string;
  type?: string;
  injectUrl?: string;
  [key: string]: unknown;
}

export interface BridgeDraftSummary {
  id: string;
  title: string;
  contentType: string;
  status: string;
  version: number;
  platforms: string[];
  autoPublish: boolean;
  scheduledPublishTime?: number;
  updatedAt: number;
  createdAt: number;
}

export interface BridgeDraft extends Record<string, unknown> {
  id: string;
  title: string;
  content: string;
  contentType: string;
  status: string;
  version: number;
  platforms: string[];
}

export interface BridgeDraftVersion {
  id?: number;
  draftId: string;
  version: number;
  title: string;
  content: string;
  tags?: string[];
  variants: Record<string, unknown>;
  createdAt: number;
  changeSummary: string;
}

export interface BridgeCapability {
  label: string;
  status: "verified" | "unverified";
  verifiedAt?: string;
  evidence?: string;
  fillStatus?: "verified";
  fillVerifiedAt?: string;
  fillEvidence?: string;
  loginRequired?: boolean;
  note?: string;
}

function resolvePostPilotBaseDir(): string {
  return process.env.POSTPILOT_HOME?.trim() || join(homedir(), ".postpilot");
}
function configPath(): string {
  return join(resolvePostPilotBaseDir(), "local-api.json");
}
function mediaStageDir(): string {
  return join(resolvePostPilotBaseDir(), "media-stage");
}
function autonomousMediaDir(): string {
  return join(resolvePostPilotBaseDir(), "autonomous-media");
}
const DEFAULT_PORT = 8797;

function extractLocalFileCandidate(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^file:\/\//i.test(trimmed)) {
    try {
      return fileURLToPath(trimmed);
    } catch {
      return null;
    }
  }
  if (/^https?:\/\//i.test(trimmed) || /^data:/i.test(trimmed) || /^blob:/i.test(trimmed)) return null;
  return isAbsolute(trimmed) ? trimmed : null;
}

// Stage local files from TCC-protected folders (~/Documents, ~/Desktop, ~/Downloads)
// inside ~/.postpilot/media-stage using APFS copy-on-write clone so the background
// launchd bridge daemon can stream them without hanging on macOS TCC prompts.
async function stageLocalFileInDir(rawPath: string, targetDir: string): Promise<string> {
  const localPath = extractLocalFileCandidate(rawPath);
  if (!localPath) return rawPath;
  if (localPath.startsWith(`${targetDir}/`)) return localPath;
  const info = await stat(localPath).catch(() => null);
  if (!info?.isFile()) {
    throw new BridgeError(`LOCAL_MEDIA_NOT_FOUND: ${localPath}`);
  }
  await mkdir(targetDir, { recursive: true, mode: 0o700 });
  const safeName = basename(localPath).replace(/[/\\]/g, "_");
  const stagedPath = join(targetDir, `${randomBytes(12).toString("hex")}_${safeName}`);
  await copyFile(localPath, stagedPath, fsConstants.COPYFILE_FICLONE);
  return stagedPath;
}

async function stageLocalFileForBridge(rawPath: string): Promise<string> {
  return stageLocalFileInDir(rawPath, mediaStageDir());
}

export async function bridgeStageDurableUpload(rawPath: string): Promise<{
  id: string;
  name: string;
  path: string;
  size: number;
  stagedAt: string;
}> {
  const staged = await stageLocalFileInDir(rawPath, autonomousMediaDir());
  const info = await stat(staged);
  const name = basename(staged);
  return {
    id: name.split("_")[0] || name,
    name: basename(rawPath),
    path: staged,
    size: info.size,
    stagedAt: new Date().toISOString(),
  };
}

async function stageDurableEnqueueItem(item: Record<string, unknown>): Promise<Record<string, unknown>> {
  const autoDir = autonomousMediaDir();
  const out: Record<string, unknown> = { ...item };
  const sourceMedia: Record<string, unknown> =
    out.sourceMedia && typeof out.sourceMedia === "object" && !Array.isArray(out.sourceMedia)
      ? { ...(out.sourceMedia as Record<string, unknown>) }
      : {};
  let hasSourceMedia = Object.keys(sourceMedia).length > 0;

  for (const field of ["videoPath", "coverPath", "verticalCoverPath", "horizontalCoverPath", "audioPath"] as const) {
    const candidate = extractLocalFileCandidate(out[field]);
    if (candidate) {
      if (!candidate.startsWith(`${autoDir}/`) && typeof sourceMedia[field] !== "string") {
        sourceMedia[field] = candidate;
        hasSourceMedia = true;
      }
      out[field] = await stageLocalFileInDir(out[field] as string, autoDir);
    }
  }
  if (Array.isArray(out.imagePaths)) {
    const origImages: string[] = [];
    let anyNonStagedImg = false;
    out.imagePaths = await Promise.all(
      (out.imagePaths as unknown[]).map((p) => {
        const candidate = extractLocalFileCandidate(p);
        if (candidate && !candidate.startsWith(`${autoDir}/`)) {
          origImages.push(candidate);
          anyNonStagedImg = true;
        } else if (typeof p === "string") {
          origImages.push(p);
        }
        return candidate ? stageLocalFileInDir(p as string, autoDir) : p;
      }),
    );
    if (anyNonStagedImg && !Array.isArray(sourceMedia.imagePaths)) {
      sourceMedia.imagePaths = origImages;
      hasSourceMedia = true;
    }
  }
  if (Array.isArray(out.comments)) {
    out.comments = await Promise.all(
      (out.comments as unknown[]).map(async (entry) => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
        const rec = { ...(entry as Record<string, unknown>) };
        if (Array.isArray(rec.mediaPaths)) {
          rec.mediaPaths = await Promise.all(
            (rec.mediaPaths as unknown[]).map((p) => {
              const candidate = extractLocalFileCandidate(p);
              return candidate ? stageLocalFileInDir(p as string, autoDir) : p;
            }),
          );
        }
        return rec;
      }),
    );
  }
  if (hasSourceMedia) {
    out.sourceMedia = sourceMedia;
  }
  if (out.mediaHints && typeof out.mediaHints === "object" && !Array.isArray(out.mediaHints)) {
    out.mediaHints = await stageDurableEnqueueItem(out.mediaHints as Record<string, unknown>);
  }
  if (out.variants && typeof out.variants === "object" && !Array.isArray(out.variants)) {
    const nextVariants: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(out.variants as Record<string, unknown>)) {
      nextVariants[k] =
        v && typeof v === "object" && !Array.isArray(v)
          ? await stageDurableEnqueueItem(v as Record<string, unknown>)
          : v;
    }
    out.variants = nextVariants;
  }
  return out;
}

async function stageDurableEnqueueRequest(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const out = await stageDurableEnqueueItem(payload);
  if (Array.isArray(out.items)) {
    out.items = await Promise.all(
      (out.items as unknown[]).map((item) =>
        item && typeof item === "object" && !Array.isArray(item)
          ? stageDurableEnqueueItem(item as Record<string, unknown>)
          : item,
      ),
    );
  }
  return out;
}

async function stageMediaFieldEntry(entry: unknown): Promise<unknown> {
  if (typeof entry === "string") {
    const candidate = extractLocalFileCandidate(entry);
    return candidate ? stageLocalFileForBridge(candidate) : entry;
  }
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
  const rec = entry as Record<string, unknown>;
  if (typeof rec.path === "string" && extractLocalFileCandidate(rec.path)) {
    return { ...rec, path: await stageLocalFileForBridge(rec.path) };
  }
  if (typeof rec.url === "string" && extractLocalFileCandidate(rec.url)) {
    return { ...rec, url: await stageLocalFileForBridge(rec.url) };
  }
  return entry;
}

async function stageMediaObject(source: Record<string, unknown>): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { ...source };
  for (const field of ["videoPath", "coverPath", "verticalCoverPath", "horizontalCoverPath", "audioPath"] as const) {
    const val = out[field];
    if (typeof val === "string" && extractLocalFileCandidate(val)) {
      out[field] = await stageLocalFileForBridge(val);
    }
  }
  for (const listField of ["imagePaths", "videoPaths"] as const) {
    if (Array.isArray(out[listField])) {
      out[listField] = await Promise.all(
        (out[listField] as unknown[]).map((item) =>
          typeof item === "string" && extractLocalFileCandidate(item) ? stageLocalFileForBridge(item) : item,
        ),
      );
    }
  }
  for (const field of ["video", "cover", "verticalCover", "horizontalCover", "audio"] as const) {
    if (out[field] !== undefined) {
      out[field] = await stageMediaFieldEntry(out[field]);
    }
  }
  for (const listField of ["images", "videos"] as const) {
    if (Array.isArray(out[listField])) {
      out[listField] = await Promise.all((out[listField] as unknown[]).map((item) => stageMediaFieldEntry(item)));
    }
  }
  return out;
}

async function stageSyncDataLocalMedia(data: unknown): Promise<unknown> {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const rec = { ...(data as Record<string, unknown>) };
  if (rec.data && typeof rec.data === "object" && !Array.isArray(rec.data)) {
    rec.data = await stageMediaObject(rec.data as Record<string, unknown>);
  }
  if (rec.variants && typeof rec.variants === "object" && !Array.isArray(rec.variants)) {
    const nextVariants: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec.variants as Record<string, unknown>)) {
      nextVariants[k] =
        v && typeof v === "object" && !Array.isArray(v) ? await stageMediaObject(v as Record<string, unknown>) : v;
    }
    rec.variants = nextVariants;
  }
  return rec;
}

export class BridgeError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "BridgeError";
  }
}

function configuredPort(): number {
  const value = Number(process.env.POSTPILOT_BRIDGE_PORT || DEFAULT_PORT);
  return Number.isInteger(value) && value > 0 && value < 65536 ? value : DEFAULT_PORT;
}

function baseUrl(port: number): string {
  return `http://127.0.0.1:${port}`;
}

async function readConfig(): Promise<BridgeConfig | null> {
  const cfgPath = configPath();
  try {
    const parsed = JSON.parse(await readFile(cfgPath, "utf8")) as { token?: unknown; port?: unknown };
    if (typeof parsed.token !== "string" || parsed.token.length < 32) return null;
    const envPort = Number(process.env.POSTPILOT_BRIDGE_PORT || 0);
    const port =
      Number.isInteger(envPort) && envPort > 0 && envPort < 65536
        ? envPort
        : typeof parsed.port === "number" && Number.isInteger(parsed.port) && parsed.port > 0 && parsed.port < 65536
          ? parsed.port
          : configuredPort();
    return { token: parsed.token, port, configPath: cfgPath };
  } catch {
    return null;
  }
}

async function healthy(port: number): Promise<BridgeHealth | null> {
  try {
    const response = await fetch(`${baseUrl(port)}/v1/health`, { signal: AbortSignal.timeout(1500) });
    if (!response.ok) return null;
    return (await response.json()) as BridgeHealth;
  } catch {
    return null;
  }
}

function spawnBridge(port: number): void {
  // Compiled by tsc to CommonJS next to this client.
  const entry = join(__dirname, "server.js");
  const child = spawn(process.execPath, [entry], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, POSTPILOT_BRIDGE_PORT: String(port) },
  });
  child.unref();
}

export async function ensureBridge(): Promise<BridgeConfig> {
  const saved = await readConfig();
  const port = saved?.port ?? configuredPort();
  if (await healthy(port)) {
    return { token: saved?.token ?? (await readConfig())?.token ?? "", port, configPath: configPath() };
  }
  spawnBridge(port);
  const deadline = Date.now() + 12_000;
  let started = false;
  while (Date.now() < deadline) {
    const health = await healthy(port);
    if (health) {
      started = true;
      // A freshly spawned bridge needs the extension's next poll/hello. Wait a
      // little for it, but do not turn a sleeping extension into a spawn loop.
      if (health.extensionConnected || Date.now() > deadline - 4000) {
        const config = await readConfig();
        if (config) return config;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (started) {
    const config = await readConfig();
    if (config) return config;
  }
  throw new BridgeError("BRIDGE_UNAVAILABLE");
}

async function request<T>(config: BridgeConfig, path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${baseUrl(config.port)}${path}`, {
    ...init,
    headers: {
      ...(init.body ? { "content-type": "application/json" } : {}),
      authorization: `Bearer ${config.token}`,
      ...(init.headers ?? {}),
    },
    signal: init.signal ?? AbortSignal.timeout(120_000),
  });
  const body = (await response.json().catch(() => null)) as {
    ok?: boolean;
    result?: T;
    error?: { code?: string; message?: string };
  } | null;
  if (!response.ok || body?.ok !== true) {
    const message = body?.error?.message || body?.error?.code || `HTTP_${response.status}`;
    throw new BridgeError(message, response.status);
  }
  return body.result as T;
}

export async function bridgeHealth(): Promise<BridgeHealth> {
  const config = await ensureBridge();
  const health = await healthy(config.port);
  return health ?? { ok: false, service: "postpilot-local-api", extensionConnected: false, port: config.port };
}

export async function bridgePlatforms(): Promise<BridgePlatform[]> {
  return request<BridgePlatform[]>(await ensureBridge(), "/v1/platforms");
}

export async function bridgeAccounts(groupId?: string): Promise<unknown> {
  const qs = groupId?.trim() ? `?group=${encodeURIComponent(groupId.trim())}` : "";
  return request<unknown>(await ensureBridge(), `/v1/accounts${qs}`);
}

export async function bridgeAccountGroups(): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/groups");
}

export async function bridgeAssignAccountGroup(input: {
  accountId: string;
  groupId: string | null;
  groupName?: string;
}): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/accounts/group", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function bridgePlatformSettings(id?: string): Promise<Record<string, unknown>> {
  const qs = id?.trim() ? `?id=${encodeURIComponent(id.trim())}` : "";
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/platform-settings${qs}`);
}

export async function bridgePlatformTrigger(input: {
  id: string;
  method: string;
  data?: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/platform-trigger", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function bridgeOpenAccountProfile(input: {
  accountKey: string;
  profileId?: string;
  profileLabel?: string;
  targetUrl?: string;
}): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/accounts/open-profile", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function bridgeRemoveConnectedAccount(accountId: string): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/accounts/${encodeURIComponent(accountId)}`, {
    method: "DELETE",
  });
}

export async function bridgeCapabilities(): Promise<Record<string, BridgeCapability>> {
  return request<Record<string, BridgeCapability>>(await ensureBridge(), "/v1/capabilities");
}

export async function bridgePublish(
  data: unknown,
  sourceWindowId?: number,
  profileId?: string,
): Promise<BridgePublishResult> {
  const stagedData = await stageSyncDataLocalMedia(data);
  return request<BridgePublishResult>(await ensureBridge(), "/v1/publish", {
    method: "POST",
    body: JSON.stringify({
      data: stagedData,
      ...(sourceWindowId === undefined ? {} : { sourceWindowId }),
      ...(profileId ? { profileId } : {}),
    }),
  });
}

export async function bridgeTask(taskId: string): Promise<BridgeTask> {
  return request<BridgeTask>(await ensureBridge(), `/v1/tasks/${encodeURIComponent(taskId)}`);
}

export async function bridgeDrafts(status?: string): Promise<BridgeDraftSummary[]> {
  return request<BridgeDraftSummary[]>(
    await ensureBridge(),
    `/v1/drafts${status ? `?status=${encodeURIComponent(status)}` : ""}`,
  );
}

export async function bridgeDraft(id: string): Promise<BridgeDraft> {
  return request<BridgeDraft>(await ensureBridge(), `/v1/drafts/${encodeURIComponent(id)}`);
}

export async function bridgeDraftSave(draft: Record<string, unknown>, id?: string): Promise<BridgeDraftSummary> {
  return request<BridgeDraftSummary>(await ensureBridge(), "/v1/drafts", {
    method: "POST",
    body: JSON.stringify({ draft, ...(id ? { id } : {}) }),
  });
}

export async function bridgeDraftVersions(id: string): Promise<BridgeDraftVersion[]> {
  return request<BridgeDraftVersion[]>(await ensureBridge(), `/v1/drafts/${encodeURIComponent(id)}/versions`);
}

export async function bridgeDraftRestore(id: string, version: number): Promise<BridgeDraftSummary> {
  return request<BridgeDraftSummary>(await ensureBridge(), `/v1/drafts/${encodeURIComponent(id)}/restore`, {
    method: "POST",
    body: JSON.stringify({ version }),
  });
}

export async function bridgeDraftDelete(id: string): Promise<{ deleted: boolean; id: string }> {
  return request<{ deleted: boolean; id: string }>(await ensureBridge(), `/v1/drafts/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export interface BridgeRecipesResult {
  verified: boolean;
  source: string;
  schema: string;
  version: number;
  issuedAt: string;
  keyId: string;
  platformCount: number;
  platforms: Array<Record<string, unknown>>;
}

export async function bridgeRecipes(): Promise<BridgeRecipesResult> {
  return request<BridgeRecipesResult>(await ensureBridge(), "/v1/recipes");
}

export async function bridgeSyncRecipes(opts?: {
  sourceUrl?: string;
  allowSameVersion?: boolean;
}): Promise<{
  verified: boolean;
  sourceUrl: string;
  version: number;
  keyId: string;
  platformCount: number;
  reloadedExtensions: string[];
}> {
  return request(await ensureBridge(), "/v1/recipes/sync", {
    method: "POST",
    body: JSON.stringify(opts ?? {}),
  });
}

export async function bridgeEngineExecute(payload: {
  engine: "biliup" | "cdp";
  params: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/engine/execute", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function bridgeQueueStatus(filter?: {
  status?: string;
  platform?: string;
  group?: string;
  startDate?: string;
  endDate?: string;
}): Promise<Record<string, unknown>> {
  const qs = new URLSearchParams();
  if (filter?.status) qs.set("status", filter.status);
  if (filter?.platform) qs.set("platform", filter.platform);
  if (filter?.group) qs.set("group", filter.group);
  if (filter?.startDate) qs.set("startDate", filter.startDate);
  if (filter?.endDate) qs.set("endDate", filter.endDate);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/queue${suffix}`);
}

export async function bridgeQueueFindSlot(input: {
  platform: string;
  accountId?: string;
  intervalMinutes?: number;
  optimal?: boolean;
  contentType?: string;
}): Promise<Record<string, unknown>> {
  const qs = new URLSearchParams({ platform: input.platform });
  if (input.accountId) qs.set("accountId", input.accountId);
  if (typeof input.intervalMinutes === "number") qs.set("intervalMinutes", String(input.intervalMinutes));
  if (input.optimal) qs.set("optimal", "1");
  if (input.contentType) qs.set("contentType", input.contentType);
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/queue/find-slot?${qs.toString()}`);
}

export async function bridgeQueueSetMode(
  jobId: string,
  status: "draft" | "schedule",
): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/queue/status-mode", {
    method: "POST",
    body: JSON.stringify({ jobId, status }),
  });
}

export async function bridgeQueuePatchSettings(
  jobId: string,
  settings: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/queue/settings", {
    method: "PUT",
    body: JSON.stringify({ jobId, settings }),
  });
}

export async function bridgeQueueReplaceAttachments(
  jobId: string,
  mediaPaths: string[],
): Promise<Record<string, unknown>> {
  const autoDir = autonomousMediaDir();
  const staged = await Promise.all(
    mediaPaths.map((p) => {
      const candidate = extractLocalFileCandidate(p);
      return candidate ? stageLocalFileInDir(candidate, autoDir) : p;
    }),
  );
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/queue/attachments", {
    method: "POST",
    body: JSON.stringify({ jobId, mediaPaths: staged }),
  });
}

export async function bridgeQueueMissing(jobId?: string): Promise<Record<string, unknown>> {
  const qs = jobId?.trim() ? `?jobId=${encodeURIComponent(jobId.trim())}` : "";
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/queue/missing${qs}`);
}

export async function bridgeQueueConnectRelease(
  jobId: string,
  input: { releaseId: string; url?: string },
): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/queue/connect-release", {
    method: "POST",
    body: JSON.stringify({ jobId, ...input }),
  });
}

export async function bridgeAnalyticsPlatform(id: string, days = 7): Promise<Record<string, unknown>> {
  const qs = new URLSearchParams({ id, days: String(days) });
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/analytics/platform?${qs.toString()}`);
}

export async function bridgeAnalyticsPost(id: string, days = 7): Promise<Record<string, unknown>> {
  const qs = new URLSearchParams({ id, days: String(days) });
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/analytics/post?${qs.toString()}`);
}

export async function bridgeEvergreenCheck(input: {
  contentKey: string;
  platform: string;
  minCooldownDays?: number;
}): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/evergreen/check", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function bridgeEvergreenRecord(input: {
  contentKey: string;
  platform: string;
  jobId?: string;
  url?: string;
  title?: string;
}): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/evergreen/record", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function bridgeEvergreenHistory(filter?: {
  platform?: string;
  contentKey?: string;
}): Promise<Record<string, unknown>> {
  const qs = new URLSearchParams();
  if (filter?.platform) qs.set("platform", filter.platform);
  if (filter?.contentKey) qs.set("contentKey", filter.contentKey);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/evergreen/history${suffix}`);
}

export async function bridgeQueueEnqueue(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const staged = await stageDurableEnqueueRequest(payload);
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/queue/enqueue", {
    method: "POST",
    body: JSON.stringify(staged),
  });
}

export async function bridgeQueueResume(filter?: {
  jobId?: string;
  platform?: string;
  status?: "paused_human_action" | "failed" | "waiting_quota_window" | "all";
  intervalMinutes?: number;
}): Promise<Record<string, unknown>> {
  const base = await ensureBridge();
  // Stage missing media in the foreground CLI process (which has TCC access to ~/Documents)
  // before sending resume to the background launchd daemon.
  const restagedMedia: Record<string, Record<string, unknown>> = {};
  try {
    const q = await request<{
      jobs?: Array<{
        id: string;
        platform: string;
        status: string;
        media?: Record<string, unknown>;
        sourceMedia?: Record<string, unknown>;
      }>;
    }>(base, "/v1/queue");
    const targetStatus = filter?.status ?? "all";
    for (const job of q.jobs ?? []) {
      if (targetStatus === "all") {
        if (job.status !== "paused_human_action" && job.status !== "waiting_quota_window" && job.status !== "failed") {
          continue;
        }
      } else if (job.status !== targetStatus) {
        continue;
      }
      if (filter?.jobId && job.id !== filter.jobId) continue;
      if (filter?.platform && job.platform !== filter.platform) continue;
      if (!job.sourceMedia) continue;

      const patch: Record<string, unknown> = {};
      let hasPatch = false;
      for (const field of [
        "videoPath",
        "coverPath",
        "verticalCoverPath",
        "horizontalCoverPath",
        "audioPath",
      ] as const) {
        const curPath = typeof job.media?.[field] === "string" ? (job.media[field] as string) : undefined;
        const srcPath = typeof job.sourceMedia[field] === "string" ? (job.sourceMedia[field] as string) : undefined;
        if (!srcPath) continue;
        const curOk = curPath ? Boolean((await stat(curPath).catch(() => null))?.isFile()) : false;
        if (!curOk) {
          patch[field] = await stageLocalFileInDir(srcPath, autonomousMediaDir());
          hasPatch = true;
        }
      }
      if (Array.isArray(job.sourceMedia.imagePaths)) {
        const curImgs = Array.isArray(job.media?.imagePaths) ? ((job.media?.imagePaths ?? []) as string[]) : [];
        const srcImgs = job.sourceMedia.imagePaths as string[];
        const nextImgs: string[] = [];
        let imgChanged = false;
        for (let i = 0; i < srcImgs.length; i += 1) {
          const curImg = curImgs[i];
          const curOk = curImg ? Boolean((await stat(curImg).catch(() => null))?.isFile()) : false;
          if (curOk && curImg) {
            nextImgs.push(curImg);
          } else if (typeof srcImgs[i] === "string") {
            nextImgs.push(await stageLocalFileInDir(srcImgs[i], autonomousMediaDir()));
            imgChanged = true;
          }
        }
        if (imgChanged) {
          patch.imagePaths = nextImgs;
          hasPatch = true;
        }
      }
      if (hasPatch) restagedMedia[job.id] = patch;
    }
  } catch {
    // Fallback to scheduler-side restaging
  }
  return request<Record<string, unknown>>(base, "/v1/queue/resume", {
    method: "POST",
    body: JSON.stringify({
      ...(filter ?? {}),
      ...(Object.keys(restagedMedia).length > 0 ? { restagedMedia } : {}),
    }),
  });
}

export async function bridgeUpdateConnectedAccount(input: {
  accountId?: string;
  profileId?: string;
  profileLabel?: string;
  isDefaultForPlatform?: boolean;
}): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/accounts/update", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function bridgeQueueUpdate(
  jobId: string,
  patch: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const staged = await stageDurableEnqueueItem(patch);
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/queue/${encodeURIComponent(jobId)}`, {
    method: "PATCH",
    body: JSON.stringify(staged),
  });
}

export async function bridgeQueueCancel(
  input:
    | string
    | {
        jobId?: string;
        jobIds?: string[];
        platform?: string;
        seriesId?: string;
        status?: "pending" | "waiting_quota_window" | "paused_human_action" | "failed" | "all_active";
      },
): Promise<Record<string, unknown>> {
  const payload = typeof input === "string" ? { jobId: input } : input;
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/queue/cancel", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function bridgeQueuePurge(filter?: {
  statuses?: Array<"completed" | "cancelled" | "failed">;
  platform?: string;
  seriesId?: string;
  jobId?: string;
}): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/queue/purge", {
    method: "POST",
    body: JSON.stringify(filter ?? {}),
  });
}

export async function bridgeQueueHeal(input?: { intervalMinutes?: number }): Promise<Record<string, unknown>> {
  const base = await ensureBridge();
  const restagedMedia: Record<string, Record<string, unknown>> = {};
  try {
    const q = await request<{
      jobs?: Array<{
        id: string;
        platform: string;
        status: string;
        media?: Record<string, unknown>;
        sourceMedia?: Record<string, unknown>;
      }>;
    }>(base, "/v1/queue");
    for (const job of q.jobs ?? []) {
      if (job.status !== "paused_human_action" && job.status !== "failed") continue;
      if (!job.sourceMedia) continue;
      const patch: Record<string, unknown> = {};
      let hasPatch = false;
      for (const field of [
        "videoPath",
        "coverPath",
        "verticalCoverPath",
        "horizontalCoverPath",
        "audioPath",
      ] as const) {
        const curPath = typeof job.media?.[field] === "string" ? (job.media[field] as string) : undefined;
        const srcPath = typeof job.sourceMedia[field] === "string" ? (job.sourceMedia[field] as string) : undefined;
        if (!srcPath) continue;
        const curOk = curPath ? Boolean((await stat(curPath).catch(() => null))?.isFile()) : false;
        if (!curOk) {
          patch[field] = await stageLocalFileInDir(srcPath, autonomousMediaDir());
          hasPatch = true;
        }
      }
      if (Array.isArray(job.sourceMedia.imagePaths)) {
        const curImgs = Array.isArray(job.media?.imagePaths) ? ((job.media?.imagePaths ?? []) as string[]) : [];
        const srcImgs = job.sourceMedia.imagePaths as string[];
        const nextImgs: string[] = [];
        let imgChanged = false;
        for (let i = 0; i < srcImgs.length; i += 1) {
          const curImg = curImgs[i];
          const curOk = curImg ? Boolean((await stat(curImg).catch(() => null))?.isFile()) : false;
          if (curOk && curImg) {
            nextImgs.push(curImg);
          } else if (typeof srcImgs[i] === "string") {
            nextImgs.push(await stageLocalFileInDir(srcImgs[i], autonomousMediaDir()));
            imgChanged = true;
          }
        }
        if (imgChanged) {
          patch.imagePaths = nextImgs;
          hasPatch = true;
        }
      }
      if (hasPatch) restagedMedia[job.id] = patch;
    }
  } catch {
    // Fallback to scheduler-side restaging
  }
  return request<Record<string, unknown>>(base, "/v1/queue/heal", {
    method: "POST",
    body: JSON.stringify({
      ...(input ?? {}),
      ...(Object.keys(restagedMedia).length > 0 ? { restagedMedia } : {}),
    }),
  });
}

export async function bridgeWorkspaceUi(input: {
  subAction: "open" | "inspect" | "trigger";
  hash?: string;
  active?: boolean;
  uiAction?: "heal" | "probe-accounts" | "resume" | "retry-failed" | "reload-extension";
  platform?: string;
  jobId?: string;
}): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/workspace/ui", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function bridgeQueueTick(): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/queue/tick", {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export async function bridgeQueueRebalance(input?: { intervalMinutes?: number }): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/queue/rebalance", {
    method: "POST",
    body: JSON.stringify(input ?? {}),
  });
}

export async function bridgeRateLimits(): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/rate-limits");
}

export async function bridgeReloadExtension(): Promise<{ reloading: boolean }> {
  return request<{ reloading: boolean }>(await ensureBridge(), "/v1/extension/reload", {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export async function bridgeWeChatMpGetConfig(): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/wechat-mp/config");
}

export async function bridgeWeChatMpSaveConfig(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/wechat-mp/config", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function bridgeWeChatMpDeleteConfig(accountId?: string): Promise<Record<string, unknown>> {
  const qs = accountId ? `?accountId=${encodeURIComponent(accountId)}` : "";
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/wechat-mp/config${qs}`, {
    method: "DELETE",
  });
}

export async function bridgeWeChatMpPublish(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const next = { ...payload };
  if (typeof next.coverPath === "string" && extractLocalFileCandidate(next.coverPath)) {
    next.coverPath = await stageLocalFileForBridge(next.coverPath);
  }
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/wechat-mp/publish", {
    method: "POST",
    body: JSON.stringify(next),
  });
}

export async function bridgeWeComMomentsGetConfig(): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/wecom-moments/config");
}

export async function bridgeWeComMomentsSaveConfig(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/wecom-moments/config", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function bridgeWeComMomentsDeleteConfig(): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/wecom-moments/config", {
    method: "DELETE",
  });
}

export async function bridgeWeComMomentsListStaff(): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/wecom-moments/staff");
}

export async function bridgeWeComMomentsPublish(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const next = { ...payload };
  if (typeof next.videoPath === "string" && extractLocalFileCandidate(next.videoPath)) {
    next.videoPath = await stageLocalFileForBridge(next.videoPath);
  }
  if (Array.isArray(next.imagePaths)) {
    const staged: string[] = [];
    for (const p of next.imagePaths) {
      if (typeof p === "string" && extractLocalFileCandidate(p)) {
        staged.push(await stageLocalFileForBridge(p));
      } else if (typeof p === "string") {
        staged.push(p);
      }
    }
    next.imagePaths = staged;
  }
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/wecom-moments/publish", {
    method: "POST",
    body: JSON.stringify(next),
  });
}

export async function bridgeOfficialApiGetConfig(): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/official-apis/config");
}

export async function bridgeOfficialApiSaveConfig(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/official-apis/config", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function bridgeOfficialApiDeleteConfig(providerOrId?: string): Promise<Record<string, unknown>> {
  const qs = providerOrId ? `?provider=${encodeURIComponent(providerOrId)}` : "";
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/official-apis/config${qs}`, {
    method: "DELETE",
  });
}

export async function bridgeOfficialApiPublish(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const next = await stageMediaObject(payload);
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/official-apis/publish", {
    method: "POST",
    body: JSON.stringify(next),
  });
}

export async function bridgePostComment(payload: {
  platform: string;
  url?: string;
  remoteId?: string;
  comment: string;
  accountId?: string;
  profileId?: string;
}): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/comments/post", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// ---- Clean-Room Creator Studio Client Methods ----

export async function bridgeMaterialsList(filter?: {
  groupId?: string;
  status?: string;
  platform?: string;
  contentType?: string;
  search?: string;
}): Promise<Record<string, unknown>> {
  const qs = new URLSearchParams();
  if (filter?.groupId) qs.set("groupId", filter.groupId);
  if (filter?.status) qs.set("status", filter.status);
  if (filter?.platform) qs.set("platform", filter.platform);
  if (filter?.contentType) qs.set("contentType", filter.contentType);
  if (filter?.search) qs.set("search", filter.search);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/materials${suffix}`);
}

export async function bridgeMaterialSave(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/materials", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function bridgeMaterialDelete(id: string): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/materials/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function bridgeMaterialArchive(
  id: string,
  status: "active" | "archived" = "archived",
): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/materials/${encodeURIComponent(id)}/archive`, {
    method: "POST",
    body: JSON.stringify({ status }),
  });
}

export async function bridgeMaterialRecordUse(id: string): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/materials/${encodeURIComponent(id)}/use`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export async function bridgeMaterialPickOptimal(input: {
  groupId?: string;
  platform?: string;
  contentType?: string;
  excludeMaterialIds?: string[];
}): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/materials/pick-optimal", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function bridgeMediaLibraryList(filter?: {
  groupId?: string;
  kind?: string;
  favorite?: boolean;
  search?: string;
}): Promise<Record<string, unknown>> {
  const qs = new URLSearchParams();
  if (filter?.groupId) qs.set("groupId", filter.groupId);
  if (filter?.kind) qs.set("kind", filter.kind);
  if (filter?.favorite !== undefined) qs.set("favorite", String(filter.favorite));
  if (filter?.search) qs.set("search", filter.search);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/media-library${suffix}`);
}

export async function bridgeMediaLibraryAdd(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/media-library", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function bridgeMediaLibraryUpdate(
  id: string,
  patch: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/media-library/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function bridgeMediaLibraryDelete(id: string): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/media-library/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function bridgeMediaLibraryTransfer(payload: {
  assetIds: string[];
  targetGroupId: string;
  mode: "move" | "copy";
}): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/media-library/transfer", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function bridgeBrandVoiceGet(groupId?: string): Promise<Record<string, unknown>> {
  const qs = groupId ? `?groupId=${encodeURIComponent(groupId)}` : "";
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/brand-voice${qs}`);
}

export async function bridgeBrandVoiceSavePreset(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/brand-voice/presets", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function bridgeBrandVoiceDeletePreset(id: string): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/brand-voice/presets/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function bridgeStyleMemoryAdd(payload: {
  groupId?: string;
  category: string;
  rule: string;
  enabled?: boolean;
}): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/style-memory", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function bridgeStyleMemoryUpdate(
  id: string,
  patch: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/style-memory/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function bridgeStyleMemoryDelete(id: string): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/style-memory/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function bridgeStyleMemoryDistill(payload?: Record<string, unknown>): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/style-memory/distill", {
    method: "POST",
    body: JSON.stringify(payload ?? {}),
  });
}

export async function bridgeAiRepurpose(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/ai/repurpose", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function bridgeAiSubtitles(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/ai/subtitles", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function bridgeLimitsIntersect(payload: {
  platforms: string[];
  mediaMeta?: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/limits/intersect", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function bridgeLlmGetConfig(): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/llm/config");
}

export async function bridgeLlmSaveConfig(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/llm/config", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function bridgeCalendarView(params?: {
  startDate?: string;
  endDate?: string;
  view?: "month" | "week";
  groupId?: string;
  platform?: string;
  timezoneOffsetMinutes?: number;
}): Promise<Record<string, unknown>> {
  const qs = new URLSearchParams();
  if (params?.startDate) qs.set("startDate", params.startDate);
  if (params?.endDate) qs.set("endDate", params.endDate);
  if (params?.view) qs.set("view", params.view);
  if (params?.groupId) qs.set("groupId", params.groupId);
  if (params?.platform) qs.set("platform", params.platform);
  if (params?.timezoneOffsetMinutes !== undefined) {
    qs.set("timezoneOffsetMinutes", String(params.timezoneOffsetMinutes));
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/calendar${suffix}`);
}

export async function bridgeQueueReschedule(payload: {
  jobId: string;
  scheduledAt: string | number;
  preserveTimeOfDay?: boolean;
}): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/queue/reschedule", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function bridgeQueueUpdatePublished(payload: {
  jobId: string;
  title?: string;
  content?: string;
  description?: string;
  tags?: string[];
  categoryId?: string;
  privacyStatus?: "public" | "unlisted" | "private";
  boardId?: string;
  link?: string;
  altText?: string;
}): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/queue/update-published", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function bridgeQueueRecoverablePaused(): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/queue/recoverable-paused");
}

export async function bridgeAnalyticsSnapshots(params?: {
  platform?: string;
  accountId?: string;
  accountKey?: string;
  workId?: string;
  jobId?: string;
  groupId?: string;
  days?: number;
}): Promise<Record<string, unknown>> {
  const qs = new URLSearchParams();
  if (params?.platform) qs.set("platform", params.platform);
  if (params?.accountId) qs.set("accountId", params.accountId);
  if (params?.accountKey) qs.set("accountKey", params.accountKey);
  if (params?.workId) qs.set("workId", params.workId);
  if (params?.jobId) qs.set("jobId", params.jobId);
  if (params?.groupId) qs.set("groupId", params.groupId);
  if (params?.days !== undefined) qs.set("days", String(params.days));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/analytics/snapshots${suffix}`);
}

export async function bridgeAnalyticsRefresh(payload: {
  platform: string;
  accountId?: string;
  workId?: string;
  jobId?: string;
  groupId?: string;
  force?: boolean;
}): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/analytics/refresh", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function bridgeOfficialApiHealth(params?: {
  provider?: string;
  accountId?: string;
  probeRemote?: boolean;
}): Promise<Record<string, unknown>> {
  const qs = new URLSearchParams();
  if (params?.provider) qs.set("provider", params.provider);
  if (params?.accountId) qs.set("accountId", params.accountId);
  if (params?.probeRemote) qs.set("probeRemote", "true");
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/official-apis/health${suffix}`);
}

export async function bridgePlatformOptionSources(platform: string): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(
    await ensureBridge(),
    `/v1/platform-options/sources?platform=${encodeURIComponent(platform)}`,
  );
}

export async function bridgePlatformOptionValues(params: {
  platform: string;
  source: string;
  query?: string;
  regionCode?: string;
  accountId?: string;
  live?: boolean;
}): Promise<Record<string, unknown>> {
  const qs = new URLSearchParams({ platform: params.platform, source: params.source });
  if (params.query) qs.set("query", params.query);
  if (params.regionCode) qs.set("regionCode", params.regionCode);
  if (params.accountId) qs.set("accountId", params.accountId);
  if (params.live) qs.set("live", "true");
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/platform-options/values?${qs.toString()}`);
}

export async function bridgePlatformOptionCreate(payload: {
  platform: string;
  source: string;
  payload: Record<string, unknown>;
  accountId?: string;
}): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/platform-options/create", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// ---- 3-Tier Hybrid Engine: Cloud Pull-Worker Daemon, 24/7 Residential Slots & Routing Preview ----

export async function bridgeCloudRunnerGetConfig(): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/cloud-runner/config");
}

export async function bridgeCloudRunnerSaveConfig(payload: {
  apiKey?: string;
  origin?: string;
  runnerId?: string;
  channels?: string[];
  autoStart?: boolean;
  delete?: boolean;
}): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/cloud-runner/config", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function bridgeCloudRunnerStart(): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/cloud-runner/start", {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export async function bridgeCloudRunnerStop(): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/cloud-runner/stop", {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export async function bridgeCloudRunnerStatus(): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/cloud-runner/status");
}

export async function bridgeResidentialSlotsList(filter?: {
  channel?: string;
  status?: string;
}): Promise<Record<string, unknown>> {
  const qs = new URLSearchParams();
  if (filter?.channel) qs.set("channel", filter.channel);
  if (filter?.status) qs.set("status", filter.status);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/residential-slots${suffix}`);
}

export async function bridgeResidentialSlotCreate(payload: {
  channel: string;
  accountLabel?: string;
  region?: "us" | "cn" | "eu" | "sg" | "jp";
  proxyProvider?: "brightdata_isp" | "byo_static" | "managed_pool";
  proxyProtocol?: "http" | "https" | "socks5";
  proxyHost?: string;
  proxyPort?: number;
  proxyUsername?: string;
  proxyPassword?: string;
}): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/residential-slots", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function bridgeRoutingPreview(payload: {
  platform: string;
  title?: string;
  content?: string;
  description?: string;
  firstComment?: string;
  hasMedia?: boolean;
  scheduledAt?: string;
  scheduledAtMs?: number;
  executionPreference?: "auto" | "local_extension" | "cloud_residential" | "official_api";
  xUrlMode?: "auto" | "route_browser" | "strip_to_first_comment";
  hasActiveResidentialSlot?: boolean;
  localExtensionOnline?: boolean;
  officialApiConfigured?: boolean;
  wechatMpConfigured?: boolean;
  useCloud?: boolean;
}): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/routing/preview", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function bridgeInboundSyncStatus(): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/inbound-sync/status");
}

export async function bridgeInboundSyncConfig(payload: {
  globalEnabled?: boolean;
  passiveBrowserCaptureEnabled?: boolean;
  sourceKind?: string;
  enabled?: boolean;
  folderPath?: string;
  feedUrl?: string;
  channelId?: string;
  blueskyActor?: string;
  ownerWxid?: string;
  decryptedVaultDir?: string;
  wechatMpAccountId?: string;
  wecomCreator?: string;
  wecomFilterType?: 0 | 1 | 2;
  pollIntervalMinutes?: number;
  name?: string;
  targetPlatforms?: string[];
}): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/inbound-sync/config", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function bridgeInboundSyncRules(): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/inbound-sync/rules");
}

export async function bridgeInboundSyncSaveRule(rule: Record<string, unknown>): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/inbound-sync/rules", {
    method: "POST",
    body: JSON.stringify(rule),
  });
}

export async function bridgeInboundSyncDeleteRule(ruleId: string): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(
    await ensureBridge(),
    `/v1/inbound-sync/rules/${encodeURIComponent(ruleId)}`,
    {
      method: "DELETE",
    },
  );
}

export async function bridgeInboundSyncPoll(payload?: {
  sourceKind?: string;
  ruleId?: string;
}): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/inbound-sync/poll", {
    method: "POST",
    body: JSON.stringify(payload ?? {}),
  });
}

export async function bridgeInboundSyncCapture(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/ingest/capture", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function bridgeInboundSyncInbox(params?: {
  status?: string;
  sourceKind?: string;
  limit?: number;
}): Promise<Record<string, unknown>> {
  const qs = new URLSearchParams();
  if (params?.status) qs.set("status", params.status);
  if (params?.sourceKind) qs.set("sourceKind", params.sourceKind);
  if (typeof params?.limit === "number" && Number.isFinite(params.limit)) qs.set("limit", String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/inbound-sync/inbox${suffix}`);
}

export async function bridgeInboundSyncApprove(
  id: string,
  payload?: {
    selectedPlatforms?: string[];
    overrides?: Record<string, { title?: string; content?: string; tags?: string[] }>;
    note?: string;
  },
): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(
    await ensureBridge(),
    `/v1/inbound-sync/inbox/${encodeURIComponent(id)}/approve`,
    {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    },
  );
}

export async function bridgeInboundSyncDigest(
  id: string,
  payload?: { note?: string },
): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(
    await ensureBridge(),
    `/v1/inbound-sync/inbox/${encodeURIComponent(id)}/digest`,
    {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    },
  );
}

export async function bridgeInboundSyncReject(
  id: string,
  payload?: { note?: string },
): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(
    await ensureBridge(),
    `/v1/inbound-sync/inbox/${encodeURIComponent(id)}/reject`,
    {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    },
  );
}

export async function bridgeInboundSyncCancel(
  id: string,
  payload?: { note?: string },
): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(
    await ensureBridge(),
    `/v1/inbound-sync/inbox/${encodeURIComponent(id)}/cancel`,
    {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    },
  );
}

export async function bridgeInboundSyncShortcut(): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(await ensureBridge(), "/v1/inbound-sync/shortcut-blueprint");
}

export async function bridgeInboundSyncAudit(limit?: number): Promise<Record<string, unknown>> {
  const suffix =
    typeof limit === "number" && Number.isFinite(limit) ? `?limit=${encodeURIComponent(String(limit))}` : "";
  return request<Record<string, unknown>>(await ensureBridge(), `/v1/inbound-sync/audit${suffix}`);
}
