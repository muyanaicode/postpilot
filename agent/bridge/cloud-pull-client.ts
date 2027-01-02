// Cloud Control Plane Pull-Worker Client (Channel B Local Companion execution hand).
// Strictly aligned to crosspost-cloud/shared/contract.ts:
// - GET  /api/v1/runner/jobs/next?runnerId=&channels=&leaseSeconds=
// - POST /api/v1/runner/jobs/:id/heartbeat
// - POST /api/v1/runner/jobs/:id/report
// - GET  /api/v1/recipes/signed
// Enforces Bearer token auth, graceful exponential backoff, lease renewal, idempotent reporting,
// Ed25519 signed recipe verification, and LinkedIn DOM ban protection.
import { createPublicKey, verify as cryptoVerify, randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import {
  type CoreChannelId,
  type ExecutionPreference,
  isCoreChannel,
  listCoreChannelIds,
  resolveCoreChannelId,
} from "../core/top18-channels.js";
import { type XUrlLinkMode, banProtectionReason } from "../engines/hybrid-router.js";
import { resolvePostPilotHome } from "../engines/wechat-mp.js";

export const DEFAULT_CLOUD_CONTROL_ORIGIN = "https://cast.pulseagent.io" as const;

export function resolveCloudControlOrigin(explicit?: string, env: NodeJS.ProcessEnv = process.env): string {
  const candidate =
    String(explicit || "").trim() ||
    String(env.CASTWREN_CLOUD_ORIGIN || "").trim() ||
    String(env.POSTPILOT_CLOUD_ORIGIN || "").trim() ||
    DEFAULT_CLOUD_CONTROL_ORIGIN;
  const parsed = new URL(candidate);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`INVALID_CLOUD_ORIGIN_PROTOCOL: ${parsed.protocol}`);
  }
  return candidate.replace(/\/+$/, "");
}

export interface CloudRunnerConfig {
  schema: "postpilot.cloud-runner/v1";
  origin: string;
  apiKey: string;
  runnerId: string;
  channels: CoreChannelId[];
  pairedAt: string;
}

export interface CloudRunnerConfigSummary {
  configured: boolean;
  origin: string;
  runnerId: string | null;
  apiKeyMasked: string | null;
  channels: CoreChannelId[];
  pairedAt: string | null;
  configPath: string;
}

export function cloudRunnerConfigPath(): string {
  return join(resolvePostPilotHome(), "cloud-runner.json");
}

export function maskCloudApiKey(apiKey: string): string {
  const trimmed = String(apiKey || "").trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}****`;
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
}

const EXCLUDED_RUNNER_CHANNELS = new Set<CoreChannelId>(["linkedin", "facebook", "instagram", "threads"]);

export function defaultRunnerChannels(): CoreChannelId[] {
  return listCoreChannelIds().filter((c) => !EXCLUDED_RUNNER_CHANNELS.has(c));
}

export async function saveCloudRunnerConfig(input: {
  apiKey: string;
  origin?: string;
  runnerId?: string;
  channels?: CoreChannelId[];
  env?: NodeJS.ProcessEnv;
}): Promise<CloudRunnerConfigSummary> {
  const apiKey = String(input.apiKey || "").trim();
  if (!apiKey) {
    throw new Error("CLOUD_RUNNER_API_KEY_REQUIRED");
  }
  const origin = resolveCloudControlOrigin(input.origin, input.env);
  const defaultId = `${
    hostname()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-") || "local"
  }-companion`;
  const runnerId = String(input.runnerId || "").trim() || defaultId;
  const filteredChannels = (input.channels?.length ? input.channels : defaultRunnerChannels()).filter(
    (c): c is CoreChannelId => isCoreChannel(c) && !EXCLUDED_RUNNER_CHANNELS.has(c),
  );
  const channels = filteredChannels.length > 0 ? filteredChannels : defaultRunnerChannels();
  const cfg: CloudRunnerConfig = {
    schema: "postpilot.cloud-runner/v1",
    origin,
    apiKey,
    runnerId,
    channels,
    pairedAt: new Date().toISOString(),
  };

  const target = cloudRunnerConfigPath();
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const tmp = `${target}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  await writeFile(tmp, `${JSON.stringify(cfg, null, 2)}\n`, { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, target);

  return {
    configured: true,
    origin: cfg.origin,
    runnerId: cfg.runnerId,
    apiKeyMasked: maskCloudApiKey(cfg.apiKey),
    channels: cfg.channels,
    pairedAt: cfg.pairedAt,
    configPath: target,
  };
}

export async function readCloudRunnerConfig(): Promise<CloudRunnerConfig | null> {
  try {
    const raw = JSON.parse(await readFile(cloudRunnerConfigPath(), "utf8")) as Partial<CloudRunnerConfig>;
    if (!raw || typeof raw !== "object") return null;
    if (typeof raw.apiKey !== "string" || !raw.apiKey.trim()) return null;
    if (typeof raw.origin !== "string" || !raw.origin.trim()) return null;
    if (typeof raw.runnerId !== "string" || !raw.runnerId.trim()) return null;
    const channels = Array.isArray(raw.channels)
      ? raw.channels.filter(
          (c): c is CoreChannelId => typeof c === "string" && isCoreChannel(c) && !EXCLUDED_RUNNER_CHANNELS.has(c),
        )
      : defaultRunnerChannels();
    return {
      schema: "postpilot.cloud-runner/v1",
      origin: resolveCloudControlOrigin(raw.origin),
      apiKey: raw.apiKey.trim(),
      runnerId: raw.runnerId.trim(),
      channels: channels.length > 0 ? channels : defaultRunnerChannels(),
      pairedAt: typeof raw.pairedAt === "string" ? raw.pairedAt : "",
    };
  } catch {
    return null;
  }
}

export async function deleteCloudRunnerConfig(): Promise<boolean> {
  try {
    await unlink(cloudRunnerConfigPath());
    return true;
  } catch {
    return false;
  }
}

export async function getCloudRunnerConfigSummary(
  env: NodeJS.ProcessEnv = process.env,
): Promise<CloudRunnerConfigSummary> {
  const target = cloudRunnerConfigPath();
  const cfg = await readCloudRunnerConfig();
  if (!cfg) {
    return {
      configured: false,
      origin: resolveCloudControlOrigin(undefined, env),
      runnerId: null,
      apiKeyMasked: null,
      channels: defaultRunnerChannels(),
      pairedAt: null,
      configPath: target,
    };
  }
  return {
    configured: true,
    origin: cfg.origin,
    runnerId: cfg.runnerId,
    apiKeyMasked: maskCloudApiKey(cfg.apiKey),
    channels: cfg.channels,
    pairedAt: cfg.pairedAt || null,
    configPath: target,
  };
}

export type RunnerOutcome = "succeeded" | "failed" | "native_scheduled";

export interface RunnerJobLease {
  id: string;
  channel: CoreChannelId;
  legacyPlatformKey: string;
  executionTier: "channel_b_local_extension";
  contentFormat: "dynamic" | "article" | "video" | "carousel";
  title: string;
  content: string;
  tags: string[];
  mediaUrls: string[];
  firstComment: string | null;
  scheduledAt: string | null;
  preferNativeSchedule: boolean;
  estimatedTaxSavedUsd: number;
  leaseToken: string;
  leaseExpiresAt: string;
  attempts: number;
  metadata: Record<string, unknown>;
}

export interface RunnerNextJobResponse {
  ok: true;
  job: RunnerJobLease | null;
  serverTime: string;
  pollAfterMs: number;
}

export interface RunnerHeartbeatRequest {
  runnerId: string;
  leaseToken: string;
  extendSeconds?: number;
}

export interface RunnerReportRequest {
  runnerId: string;
  leaseToken: string;
  outcome: RunnerOutcome;
  remoteId?: string;
  remoteUrl?: string;
  nativeScheduledFor?: string;
  errorCode?: string;
  errorMessage?: string;
  retryable?: boolean;
}

export interface RunnerReportResponse {
  ok: boolean;
  idempotent: boolean;
  job: { id: string; status: string; [key: string]: unknown } | null;
}

export interface SignedRecipeEntry {
  channel: CoreChannelId;
  legacyPlatformKey: string;
  version: string;
  editorUrl: string;
  preferNativeSchedule: boolean;
  selectors: Record<string, string[]>;
  steps: string[];
  updatedAt: string;
}

export interface SignedRecipeManifestResponse {
  ok: true;
  algorithm: "Ed25519";
  keyId: string;
  publicKeySpkiBase64: string;
  issuedAt: string;
  expiresAt: string;
  manifest: {
    schemaVersion: "1.0";
    channels: SignedRecipeEntry[];
  };
  payloadJson: string;
  signature: string;
}

export type CloudResidentialSlotRegion = "us" | "cn" | "eu" | "sg" | "jp";
export type CloudResidentialProxyProvider = "brightdata_isp" | "byo_static" | "managed_pool";

export interface CloudResidentialSlotSummary {
  id: string;
  workspaceId?: string;
  channel: CoreChannelId | string;
  accountLabel: string;
  region: CloudResidentialSlotRegion | string;
  proxyProvider: CloudResidentialProxyProvider | string;
  proxyHostMasked?: string | null;
  proxyPort?: number | null;
  stickySessionId?: string | null;
  exitIpObserved?: string | null;
  sessionStatus: "unpaired" | "qr_pending" | "connected" | "needs_reauth" | "paused" | string;
  qrChallengeHint?: string | null;
  containerId?: string | null;
  lastHeartbeatAt?: string | null;
  monthlyUsd?: number;
  status: "active" | "suspended" | "cancelled" | string;
  createdAt?: string;
  updatedAt?: string;
  [key: string]: unknown;
}

export interface ListCloudResidentialSlotsResponse {
  ok: boolean;
  slots: CloudResidentialSlotSummary[];
  [key: string]: unknown;
}

export type CloudResidentialProxyProtocol = "http" | "https" | "socks5";

export interface ProvisionCloudResidentialSlotInput {
  channel: CoreChannelId | string;
  accountLabel?: string;
  region?: CloudResidentialSlotRegion;
  proxyProvider?: CloudResidentialProxyProvider;
  proxyProtocol?: CloudResidentialProxyProtocol;
  proxyHost?: string;
  proxyPort?: number;
  proxyUsername?: string;
  proxyPassword?: string;
}

export interface ProvisionCloudResidentialSlotResponse {
  ok: boolean;
  slot?: CloudResidentialSlotSummary;
  [key: string]: unknown;
}

export interface CloudHybridRoutingPreviewInput {
  platform?: string;
  channel?: string;
  title?: string;
  content?: string;
  description?: string;
  firstComment?: string;
  hasMedia?: boolean;
  scheduledAt?: string;
  scheduledAtMs?: number;
  executionPreference?: ExecutionPreference;
  xUrlMode?: XUrlLinkMode;
  hasActiveResidentialSlot?: boolean;
  localExtensionOnline?: boolean;
  officialApiConfigured?: boolean;
  wechatMpConfigured?: boolean;
}

export interface CloudPullClientRuntimeStatus {
  running: boolean;
  origin: string;
  runnerId: string;
  channels: CoreChannelId[];
  startedAt: string | null;
  lastPollAt: string | null;
  lastJobId: string | null;
  lastOutcome: RunnerOutcome | null;
  lastError: string | null;
  consecutiveErrors: number;
  jobsProcessed: number;
}

const SENSITIVE_CLOUD_FIELD_RE =
  /(?:password|passwd|secret|proxy_?host_?enc|proxy_?auth(?:_enc)?|storage_?state(?:_enc)?|bearer_?token|api_?key|access_?token|refresh_?token|private_?key)/i;
const SAFE_MASKED_FIELD_RE =
  /^(?:has[A-Z_]|is[A-Z_])|(?:masked|configured|hint|status|count|url|mode|provider|region)$/i;

export function redactCloudSecrets<T>(value: T, knownSecrets: readonly string[] = []): T {
  const secretNeedles = knownSecrets.filter((s) => typeof s === "string" && s.length >= 6);
  const scrubString = (str: string): string => {
    let out = str;
    for (const needle of secretNeedles) {
      if (out.includes(needle)) out = out.split(needle).join("[REDACTED]");
    }
    return out;
  };
  const walk = (node: unknown, depth: number): unknown => {
    if (depth > 12 || node === null || node === undefined) return node;
    if (typeof node === "string") return scrubString(node);
    if (typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map((item) => walk(item, depth + 1));
    const rec = node as Record<string, unknown>;
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      if (SENSITIVE_CLOUD_FIELD_RE.test(k) && !SAFE_MASKED_FIELD_RE.test(k)) {
        continue;
      }
      clean[k] = walk(v, depth + 1);
    }
    return clean;
  };
  return walk(value, 0) as T;
}

export interface RunnerExecutionResult {
  outcome: RunnerOutcome;
  remoteId?: string;
  remoteUrl?: string;
  nativeScheduledFor?: string;
  errorCode?: string;
  errorMessage?: string;
  retryable?: boolean;
}

export interface CloudPullClientOptions {
  baseUrl?: string;
  bearerToken: string;
  runnerId: string;
  channels?: CoreChannelId[];
  leaseSeconds?: number;
  minBackoffMs?: number;
  maxBackoffMs?: number;
  requestTimeoutMs?: number;
  /** Optional map of pinned keyId -> SPKI base64 public key for zero-trust recipe pinning */
  trustedRecipePublicKeys?: Record<string, string>;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
  executeJob?: (job: RunnerJobLease, ctx: { signal?: AbortSignal }) => Promise<RunnerExecutionResult>;
  onError?: (err: Error) => void;
  env?: NodeJS.ProcessEnv;
}

export class CloudPullApiError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(message: string, status: number, retryable: boolean) {
    super(message);
    this.name = "CloudPullApiError";
    this.status = status;
    this.retryable = retryable;
  }
}

export function verifySignedRecipeManifestResponse(
  doc: unknown,
  trustedKeys?: Record<string, string>,
): { ok: true; manifest: SignedRecipeManifestResponse } | { ok: false; code: string; message: string } {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    return { ok: false, code: "INVALID_RESPONSE", message: "Recipe manifest response must be a JSON object." };
  }
  const r = doc as Partial<SignedRecipeManifestResponse>;
  if (
    r.ok !== true ||
    r.algorithm !== "Ed25519" ||
    typeof r.keyId !== "string" ||
    !r.keyId ||
    typeof r.publicKeySpkiBase64 !== "string" ||
    !r.publicKeySpkiBase64 ||
    typeof r.payloadJson !== "string" ||
    !r.payloadJson ||
    typeof r.signature !== "string" ||
    !r.signature ||
    !r.manifest ||
    r.manifest.schemaVersion !== "1.0" ||
    !Array.isArray(r.manifest.channels)
  ) {
    return { ok: false, code: "INVALID_SCHEMA", message: "Signed recipe manifest shape does not match contract." };
  }

  let spkiBase64 = r.publicKeySpkiBase64;
  if (trustedKeys && Object.keys(trustedKeys).length > 0) {
    const pinned = trustedKeys[r.keyId];
    if (!pinned) {
      return { ok: false, code: "UNTRUSTED_KEY_ID", message: `Recipe keyId ${r.keyId} is not in trusted keys.` };
    }
    if (pinned !== r.publicKeySpkiBase64) {
      return { ok: false, code: "KEY_MISMATCH", message: `Recipe public key does not match pinned key ${r.keyId}.` };
    }
    spkiBase64 = pinned;
  }

  if (typeof r.expiresAt === "string") {
    const expMs = Date.parse(r.expiresAt);
    if (Number.isFinite(expMs) && expMs < Date.now()) {
      return { ok: false, code: "MANIFEST_EXPIRED", message: `Signed recipe manifest expired at ${r.expiresAt}.` };
    }
  }

  try {
    const pubKey = createPublicKey({
      key: Buffer.from(spkiBase64, "base64"),
      format: "der",
      type: "spki",
    });
    const sigBuf = Buffer.from(r.signature, "base64");
    const valid = cryptoVerify(null, Buffer.from(r.payloadJson, "utf8"), pubKey, sigBuf);
    if (!valid) {
      return { ok: false, code: "SIGNATURE_INVALID", message: "Ed25519 signature verification failed." };
    }
  } catch (err) {
    return {
      ok: false,
      code: "CRYPTO_ERROR",
      message: err instanceof Error ? err.message : String(err),
    };
  }

  return { ok: true, manifest: r as SignedRecipeManifestResponse };
}

function combineSignals(a: AbortSignal | undefined, b: AbortSignal): AbortSignal {
  if (!a) return b;
  const controller = new AbortController();
  const onAbort = (src: AbortSignal) => {
    controller.abort(src.reason);
  };
  if (a.aborted) {
    controller.abort(a.reason);
    return controller.signal;
  }
  if (b.aborted) {
    controller.abort(b.reason);
    return controller.signal;
  }
  a.addEventListener("abort", () => onAbort(a), { once: true });
  b.addEventListener("abort", () => onAbort(b), { once: true });
  return controller.signal;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function computeBackoffMs(attempt: number, minMs: number, maxMs: number): number {
  const exp = Math.min(maxMs, minMs * 2 ** Math.max(0, attempt - 1));
  return Math.max(minMs, Math.floor(exp));
}

export class CloudPullClient {
  private readonly baseUrl: string;
  private readonly bearerToken: string;
  private readonly runnerId: string;
  private readonly channels: CoreChannelId[];
  private readonly leaseSeconds: number;
  private readonly minBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly requestTimeoutMs: number;
  private readonly trustedRecipePublicKeys?: Record<string, string>;
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly executeJob?: (job: RunnerJobLease, ctx: { signal?: AbortSignal }) => Promise<RunnerExecutionResult>;
  private readonly onError?: (err: Error) => void;
  private readonly env: NodeJS.ProcessEnv;

  private readonly reportedOutcomes = new Map<string, { outcome: RunnerOutcome; response: RunnerReportResponse }>();
  private consecutiveErrors = 0;
  private abortController: AbortController | null = null;
  private cachedManifest: SignedRecipeManifestResponse | null = null;
  private startedAt: string | null = null;
  private lastPollAt: string | null = null;
  private lastJobId: string | null = null;
  private lastOutcome: RunnerOutcome | null = null;
  private lastError: string | null = null;
  private jobsProcessed = 0;

  constructor(options: CloudPullClientOptions) {
    const cleanBase = resolveCloudControlOrigin(options.baseUrl, options.env);
    const cleanToken = String(options.bearerToken || "").trim();
    const cleanRunner = String(options.runnerId || "").trim();
    if (!cleanToken) throw new Error("CLOUD_PULL_BEARER_TOKEN_REQUIRED");
    if (!cleanRunner) throw new Error("CLOUD_PULL_RUNNER_ID_REQUIRED");

    this.baseUrl = cleanBase;
    this.bearerToken = cleanToken;
    this.runnerId = cleanRunner;
    this.channels = (options.channels?.length ? options.channels : listCoreChannelIds()).filter(isCoreChannel);
    this.leaseSeconds = Math.max(30, Math.min(900, Math.floor(options.leaseSeconds ?? 180)));
    this.minBackoffMs = Math.max(50, Math.floor(options.minBackoffMs ?? 1_000));
    this.maxBackoffMs = Math.max(this.minBackoffMs, Math.floor(options.maxBackoffMs ?? 60_000));
    this.requestTimeoutMs = Math.max(1_000, Math.floor(options.requestTimeoutMs ?? 15_000));
    this.trustedRecipePublicKeys = options.trustedRecipePublicKeys;
    this.fetchFn = options.fetchFn ?? fetch;
    this.sleepFn = options.sleepFn ?? defaultSleep;
    this.executeJob = options.executeJob;
    this.onError = options.onError;
    this.env = options.env ?? process.env;
  }

  private authHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      authorization: `Bearer ${this.bearerToken}`,
      accept: "application/json",
      ...extra,
    };
  }

  private async requestJson<T>(method: "GET" | "POST", path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const timeout = AbortSignal.timeout(this.requestTimeoutMs);
    const combinedSignal = combineSignals(signal, timeout);
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      method,
      headers: this.authHeaders(body !== undefined ? { "content-type": "application/json" } : undefined),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: combinedSignal,
    });
    const text = await res.text().catch(() => "");
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = { raw: text };
    }
    if (!res.ok) {
      const retryable = res.status === 429 || res.status >= 500 || res.status === 408;
      const errObj = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
      const detail =
        (typeof errObj?.error === "string" ? errObj.error : undefined) ||
        (typeof errObj?.message === "string" ? errObj.message : undefined) ||
        `HTTP_${res.status}`;
      const safeDetail = detail.split(this.bearerToken).join("[REDACTED]");
      throw new CloudPullApiError(
        `Cloud runner API ${method} ${path} failed (${res.status}): ${safeDetail}`,
        res.status,
        retryable,
      );
    }
    return parsed as T;
  }

  isRunning(): boolean {
    return this.abortController !== null && !this.abortController.signal.aborted;
  }

  getRuntimeStatus(): CloudPullClientRuntimeStatus {
    return {
      running: this.isRunning(),
      origin: this.baseUrl,
      runnerId: this.runnerId,
      channels: [...this.channels],
      startedAt: this.startedAt,
      lastPollAt: this.lastPollAt,
      lastJobId: this.lastJobId,
      lastOutcome: this.lastOutcome,
      lastError: this.lastError,
      consecutiveErrors: this.consecutiveErrors,
      jobsProcessed: this.jobsProcessed,
    };
  }

  async listCloudResidentialSlots(opts?: {
    channel?: string;
    status?: string;
    signal?: AbortSignal;
  }): Promise<ListCloudResidentialSlotsResponse> {
    const params = new URLSearchParams();
    if (opts?.channel?.trim()) params.set("channel", opts.channel.trim());
    if (opts?.status?.trim()) params.set("status", opts.status.trim());
    const qs = params.toString();
    const path = qs ? `/api/v1/residential-slots?${qs}` : "/api/v1/residential-slots";
    const raw = await this.requestJson<Record<string, unknown>>("GET", path, undefined, opts?.signal);
    const sanitized = redactCloudSecrets(raw, [this.bearerToken]);
    const slots = Array.isArray(sanitized.slots) ? (sanitized.slots as CloudResidentialSlotSummary[]) : [];
    return {
      ...sanitized,
      ok: sanitized.ok !== false,
      slots,
    };
  }

  async provisionCloudResidentialSlot(
    input: ProvisionCloudResidentialSlotInput,
    opts?: { signal?: AbortSignal },
  ): Promise<ProvisionCloudResidentialSlotResponse> {
    const channelRaw = String(input.channel || "").trim();
    if (!channelRaw) {
      throw new Error("CLOUD_RESIDENTIAL_CHANNEL_REQUIRED");
    }
    const coreId = resolveCoreChannelId(channelRaw) ?? channelRaw.toLowerCase();
    const slotBlock = banProtectionReason(coreId, this.env);
    if (slotBlock) {
      const isMeta = slotBlock === "meta_dom_blocked_ban_protection";
      throw new Error(
        isMeta
          ? "META_DOM_BLOCKED_BAN_PROTECTION: Meta browser/container automation is blocked by default. Connect Official Meta Graph / Threads OAuth API instead."
          : "LINKEDIN_DOM_BLOCKED_BAN_PROTECTION: LinkedIn browser/container automation is blocked by default. Connect LinkedIn Official OAuth API instead.",
      );
    }
    const accountLabel = input.accountLabel?.trim() || `${coreId}-residential-slot`;
    const payload: Record<string, unknown> = {
      channel: coreId,
      accountLabel,
      ...(input.region ? { region: input.region } : {}),
      ...(input.proxyProvider ? { proxyProvider: input.proxyProvider } : {}),
      ...(input.proxyProtocol === "http" || input.proxyProtocol === "https" || input.proxyProtocol === "socks5"
        ? { proxyProtocol: input.proxyProtocol }
        : {}),
      ...(input.proxyHost?.trim() ? { proxyHost: input.proxyHost.trim() } : {}),
      ...(typeof input.proxyPort === "number" && Number.isFinite(input.proxyPort)
        ? { proxyPort: Math.floor(input.proxyPort) }
        : {}),
      ...(input.proxyUsername?.trim() ? { proxyUsername: input.proxyUsername.trim() } : {}),
      ...(input.proxyPassword?.trim() ? { proxyPassword: input.proxyPassword.trim() } : {}),
    };
    const secrets = [this.bearerToken, ...(input.proxyPassword ? [input.proxyPassword] : [])];
    try {
      const raw = await this.requestJson<Record<string, unknown>>(
        "POST",
        "/api/v1/residential-slots",
        payload,
        opts?.signal,
      );
      const sanitized = redactCloudSecrets(raw, secrets);
      return {
        ...sanitized,
        ok: sanitized.ok !== false,
      };
    } catch (err) {
      if (err instanceof Error && input.proxyPassword && err.message.includes(input.proxyPassword)) {
        throw new CloudPullApiError(
          err.message.split(input.proxyPassword).join("[REDACTED]"),
          err instanceof CloudPullApiError ? err.status : 500,
          err instanceof CloudPullApiError ? err.retryable : false,
        );
      }
      throw err;
    }
  }

  async previewCloudHybridRouting(
    input: CloudHybridRoutingPreviewInput,
    opts?: { signal?: AbortSignal },
  ): Promise<Record<string, unknown>> {
    const channelOrPlatform = String(input.channel || input.platform || "").trim();
    if (!channelOrPlatform) {
      throw new Error("CLOUD_ROUTING_PLATFORM_REQUIRED");
    }
    const coreId = resolveCoreChannelId(channelOrPlatform) ?? channelOrPlatform.toLowerCase();
    const mappedXLinkMode =
      input.xUrlMode === "strip_to_first_comment"
        ? "first_comment_cta"
        : input.xUrlMode === "route_browser"
          ? "route_local_extension"
          : input.xUrlMode === "auto"
            ? "auto"
            : undefined;
    const scheduledAtIso =
      typeof input.scheduledAt === "string" && input.scheduledAt.trim()
        ? input.scheduledAt.trim()
        : typeof input.scheduledAtMs === "number" && Number.isFinite(input.scheduledAtMs)
          ? new Date(input.scheduledAtMs).toISOString()
          : undefined;
    const payload: Record<string, unknown> = {
      channel: coreId,
      platform: input.platform || channelOrPlatform,
      ...(typeof input.title === "string" ? { title: input.title } : {}),
      ...(typeof input.content === "string" ? { content: input.content } : {}),
      ...(typeof input.description === "string" ? { description: input.description } : {}),
      ...(typeof input.firstComment === "string" ? { firstComment: input.firstComment } : {}),
      ...(typeof input.hasMedia === "boolean" ? { hasMedia: input.hasMedia } : {}),
      ...(scheduledAtIso ? { scheduledAt: scheduledAtIso } : {}),
      ...(input.executionPreference ? { executionPreference: input.executionPreference } : {}),
      ...(mappedXLinkMode ? { xLinkMode: mappedXLinkMode } : {}),
      ...(typeof input.hasActiveResidentialSlot === "boolean"
        ? { hasActiveResidentialSlot: input.hasActiveResidentialSlot }
        : {}),
      ...(typeof input.localExtensionOnline === "boolean" ? { localCompanionOnline: input.localExtensionOnline } : {}),
      ...(typeof input.officialApiConfigured === "boolean"
        ? { officialApiConfigured: input.officialApiConfigured }
        : {}),
      ...(typeof input.wechatMpConfigured === "boolean" ? { wechatMpConfigured: input.wechatMpConfigured } : {}),
    };
    const raw = await this.requestJson<Record<string, unknown>>(
      "POST",
      "/api/v1/routing/preview",
      payload,
      opts?.signal,
    );
    return redactCloudSecrets(raw, [this.bearerToken]);
  }

  async fetchNextJob(opts?: {
    channels?: CoreChannelId[];
    leaseSeconds?: number;
    signal?: AbortSignal;
  }): Promise<RunnerNextJobResponse> {
    const params = new URLSearchParams();
    params.set("runnerId", this.runnerId);
    const channelList = (opts?.channels ?? this.channels).filter(isCoreChannel);
    if (channelList.length > 0) {
      params.set("channels", channelList.join(","));
    }
    const leaseSec = Math.max(30, Math.min(900, Math.floor(opts?.leaseSeconds ?? this.leaseSeconds)));
    params.set("leaseSeconds", String(leaseSec));

    const data = await this.requestJson<RunnerNextJobResponse>(
      "GET",
      `/api/v1/runner/jobs/next?${params.toString()}`,
      undefined,
      opts?.signal,
    );
    this.consecutiveErrors = 0;
    return data;
  }

  async heartbeatJob(
    jobId: string,
    leaseToken: string,
    extendSeconds?: number,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; leaseExpiresAt?: string }> {
    const payload: RunnerHeartbeatRequest = {
      runnerId: this.runnerId,
      leaseToken,
      extendSeconds: Math.max(30, Math.min(900, Math.floor(extendSeconds ?? this.leaseSeconds))),
    };
    return this.requestJson("POST", `/api/v1/runner/jobs/${encodeURIComponent(jobId)}/heartbeat`, payload, signal);
  }

  async reportJob(
    jobId: string,
    result: RunnerExecutionResult & { leaseToken: string },
    opts?: { signal?: AbortSignal; maxRetries?: number },
  ): Promise<RunnerReportResponse> {
    const idempotencyKey = `${jobId}:${result.leaseToken}:${result.outcome}`;
    const cached = this.reportedOutcomes.get(idempotencyKey);
    if (cached) {
      return { ok: true, idempotent: true, job: cached.response.job };
    }

    const payload: RunnerReportRequest = {
      runnerId: this.runnerId,
      leaseToken: result.leaseToken,
      outcome: result.outcome,
      ...(result.remoteId ? { remoteId: result.remoteId } : {}),
      ...(result.remoteUrl ? { remoteUrl: result.remoteUrl } : {}),
      ...(result.nativeScheduledFor ? { nativeScheduledFor: result.nativeScheduledFor } : {}),
      ...(result.errorCode ? { errorCode: result.errorCode } : {}),
      ...(result.errorMessage ? { errorMessage: result.errorMessage } : {}),
      ...(typeof result.retryable === "boolean" ? { retryable: result.retryable } : {}),
    };

    const maxRetries = Math.max(1, Math.floor(opts?.maxRetries ?? 3));
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
      try {
        const response = await this.requestJson<RunnerReportResponse>(
          "POST",
          `/api/v1/runner/jobs/${encodeURIComponent(jobId)}/report`,
          payload,
          opts?.signal,
        );
        this.reportedOutcomes.set(idempotencyKey, { outcome: result.outcome, response });
        this.consecutiveErrors = 0;
        return response;
      } catch (err) {
        lastError = err;
        const retryable = err instanceof CloudPullApiError ? err.retryable : true;
        if (!retryable || attempt >= maxRetries || opts?.signal?.aborted) break;
        const delay = computeBackoffMs(attempt, this.minBackoffMs, this.maxBackoffMs);
        await this.sleepFn(delay, opts?.signal);
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  async fetchSignedRecipes(signal?: AbortSignal): Promise<SignedRecipeManifestResponse> {
    const raw = await this.requestJson<unknown>("GET", "/api/v1/recipes/signed", undefined, signal);
    const verified = verifySignedRecipeManifestResponse(raw, this.trustedRecipePublicKeys);
    if (!verified.ok) {
      throw new Error(`RECIPE_VERIFY_${verified.code}: ${verified.message}`);
    }
    this.cachedManifest = verified.manifest;
    this.consecutiveErrors = 0;
    return verified.manifest;
  }

  getCachedRecipes(): SignedRecipeManifestResponse | null {
    return this.cachedManifest;
  }

  async pullPendingCloudIngest(
    limit = 20,
    signal?: AbortSignal,
  ): Promise<{ ok?: boolean; items?: Array<Record<string, unknown>>; [key: string]: unknown }> {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(Number.isFinite(limit) ? limit : 20)));
    const raw = await this.requestJson<Record<string, unknown>>(
      "GET",
      `/v1/ingest/pending?limit=${encodeURIComponent(String(safeLimit))}`,
      undefined,
      signal,
    );
    return redactCloudSecrets(raw, [this.bearerToken]);
  }

  async ackCloudIngest(
    ids: string[],
    status: "pulled" | "dispatched" | "rejected" = "pulled",
    signal?: AbortSignal,
  ): Promise<{ ok?: boolean; updatedCount: number; [key: string]: unknown }> {
    const cleanedIds = ids.map((id) => String(id ?? "").trim()).filter(Boolean);
    const ackStatus: "pulled" | "dispatched" | "rejected" =
      status === "pulled" || status === "dispatched" || status === "rejected" ? status : "pulled";
    const raw = await this.requestJson<Record<string, unknown>>(
      "POST",
      "/v1/ingest/ack",
      {
        ids: cleanedIds,
        status: ackStatus,
      },
      signal,
    );
    const sanitized = redactCloudSecrets(raw, [this.bearerToken]);
    const updatedCount =
      typeof sanitized.updatedCount === "number" && Number.isFinite(sanitized.updatedCount)
        ? sanitized.updatedCount
        : 0;
    return {
      ...sanitized,
      updatedCount,
    };
  }

  startLeaseRenewal(jobId: string, leaseToken: string, signal?: AbortSignal): () => void {
    const renewEveryMs = Math.max(15_000, Math.floor((this.leaseSeconds * 1000) / 2));
    let stopped = false;
    const timer = setInterval(() => {
      if (stopped || signal?.aborted) return;
      void this.heartbeatJob(jobId, leaseToken, this.leaseSeconds, signal).catch((err) => {
        if (this.onError) {
          this.onError(err instanceof Error ? err : new Error(String(err)));
        }
      });
    }, renewEveryMs);
    if (typeof timer.unref === "function") timer.unref();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }

  async runOnce(
    signal?: AbortSignal,
  ): Promise<{ processed: boolean; pollAfterMs: number; jobId?: string; outcome?: RunnerOutcome }> {
    this.lastPollAt = new Date().toISOString();
    const next = await this.fetchNextJob({ signal });
    const defaultPoll = Math.max(this.minBackoffMs, next.pollAfterMs || 5_000);
    const job = next.job;
    if (!job) {
      this.lastError = null;
      return { processed: false, pollAfterMs: defaultPoll };
    }

    // Hard safety invariant: refuse any LinkedIn or Meta DOM job leased to Channel B unless explicitly opted in.
    const jobBlock = banProtectionReason(job.channel, this.env) ?? banProtectionReason(job.legacyPlatformKey, this.env);
    if (jobBlock) {
      const isMeta = jobBlock === "meta_dom_blocked_ban_protection";
      await this.reportJob(
        job.id,
        {
          leaseToken: job.leaseToken,
          outcome: "failed",
          errorCode: isMeta ? "META_DOM_BLOCKED_BAN_PROTECTION" : "LINKEDIN_DOM_BLOCKED_BAN_PROTECTION",
          errorMessage: isMeta
            ? "Refused Meta browser DOM execution on local companion runner to prevent Accounts Center cascade bans. Route via Channel A Official OAuth."
            : "Refused LinkedIn browser DOM execution on local companion runner to prevent account fingerprint bans. Route via Channel A Official OAuth.",
          retryable: false,
        },
        { signal },
      );
      this.lastJobId = job.id;
      this.lastOutcome = "failed";
      this.jobsProcessed += 1;
      return { processed: true, pollAfterMs: defaultPoll, jobId: job.id, outcome: "failed" };
    }

    if (!this.executeJob) {
      throw new Error("CLOUD_PULL_EXECUTOR_NOT_CONFIGURED");
    }

    const stopRenew = this.startLeaseRenewal(job.id, job.leaseToken, signal);
    let execResult: RunnerExecutionResult;
    try {
      execResult = await this.executeJob(job, { signal });
    } catch (err) {
      execResult = {
        outcome: "failed",
        errorCode: "RUNNER_EXEC_ERROR",
        errorMessage: err instanceof Error ? err.message : String(err),
        retryable: true,
      };
    } finally {
      stopRenew();
    }

    await this.reportJob(job.id, { ...execResult, leaseToken: job.leaseToken }, { signal });
    this.lastJobId = job.id;
    this.lastOutcome = execResult.outcome;
    this.lastError = execResult.outcome === "failed" ? (execResult.errorMessage ?? execResult.errorCode ?? null) : null;
    this.jobsProcessed += 1;
    return { processed: true, pollAfterMs: defaultPoll, jobId: job.id, outcome: execResult.outcome };
  }

  async start(): Promise<void> {
    if (this.abortController) return;
    this.abortController = new AbortController();
    this.startedAt = new Date().toISOString();
    const signal = this.abortController.signal;
    while (!signal.aborted) {
      let waitMs = this.minBackoffMs;
      try {
        const res = await this.runOnce(signal);
        waitMs = res.processed ? Math.min(res.pollAfterMs, 2_000) : res.pollAfterMs;
      } catch (err) {
        this.consecutiveErrors += 1;
        this.lastError = err instanceof Error ? err.message : String(err);
        waitMs = computeBackoffMs(this.consecutiveErrors, this.minBackoffMs, this.maxBackoffMs);
        if (this.onError) {
          this.onError(err instanceof Error ? err : new Error(String(err)));
        }
      }
      if (!signal.aborted) {
        await this.sleepFn(waitMs, signal);
      }
    }
  }

  stop(): void {
    this.abortController?.abort();
    this.abortController = null;
  }
}
