// Local-only HTTP bridge for PostPilot (v0.3.0 + v1.0 Clean-Room Multi-Extension & Dual-Engine Bridge).
//
// Chrome extensions poll this process over 127.0.0.1; API/MCP/A2A/CLI clients call
// the HTTP endpoints. Supports simultaneous pairing of multiple extensions (keyed by extensionId,
// preferring highest semver v1.0 > v0.3.0 unless targetExtensionId is specified),
// Ed25519 signed DOM Recipe hot-sync, and Node CDP/biliup Dual-Engine execution.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { chmod, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import { homedir } from "node:os";
import { basename, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { sanitizeWeixinChannelShortTitle } from "../core/adapt.js";
import {
  type CoverResolutionTier,
  type MediaConstraintMeta,
  type RepurposeMode,
  calcEffectiveLimitsDetailed,
  clearLlmConfig,
  generateSrtSubtitles,
  getLlmConfigSummary,
  repurposeWithAI,
  saveLlmConfig,
} from "../core/ai-repurpose.js";
import {
  type StyleMemoryCategory,
  buildVoiceSystemAddendum,
  createStyleMemoryRule,
  deleteStyleMemoryRule,
  deleteVoicePreset,
  distillStyleMemory,
  listStyleMemoryRules,
  listVoicePresets,
  updateStyleMemoryRule,
  upsertVoicePreset,
} from "../core/brand-voice.js";
import {
  buildCalendarView,
  getAccountMetricsSummary,
  getWorkMetricsSummary,
  recordAccountSnapshot,
  recordWorkSnapshot,
  runDedupedRefresh,
} from "../core/calendar-analytics.js";
import {
  STRICT_AUDIT_PLATFORM_POLICIES,
  evaluateTrustReadiness,
  lintStrictAuditPost,
  normalizeStrictAuditPlatform,
  readCommunityTrustLedger,
  recordCommunityAction,
  upsertAccountTrustProfile,
} from "../core/community-compliance.js";
import {
  type DomSentinelPublishSnapshot,
  buildDomSentinelStatusBoard,
  buildFastMatchPatchPlan,
  ingestDomSentinelSnapshot,
  promoteGoldenBaseline,
  readDomSentinelStore,
} from "../core/dom-sentinel.js";
import type {
  CanonicalInboundPost,
  InboundCaptureWebhookPayload,
  InboundDeliveryMode,
  InboundSourceKind,
  InboundVisibility,
  SyncInboxItemStatus,
  SyncRule,
} from "../core/inbound-sync-types.js";
import { type InboundEnqueueInput, InboundSyncOrchestrator, loadInboundSyncStore } from "../core/inbound-sync.js";
import {
  type MaterialContentType,
  type MediaAssetKind,
  addMediaAsset,
  createMaterialGroup,
  createMaterialPack,
  createMediaGroup,
  deleteMaterialPack,
  deleteMediaAssetsByFilter,
  getMaterialLibrarySummary,
  getMaterialPack,
  listMaterialGroups,
  listMaterialPacks,
  listMediaAssets,
  listMediaGroups,
  pickOptimalMaterial,
  recordMaterialUse,
  transferMediaAssets,
  updateMaterialPack,
  updateMediaAsset,
} from "../core/material-library.js";
import {
  findNextOptimalWindowMs,
  getPlatformOptimalScheduleProfile,
  listOptimalScheduleMatrix,
} from "../core/optimal-publish-windows.js";
import {
  checkEvergreenEligibility,
  createDynamicOptionValue,
  getDynamicOptionValues,
  getPlatformIntegrationSettings,
  listDynamicOptionSources,
  listEvergreenHistory,
  listPlatformIntegrationSettings,
  recordEvergreenDispatch,
  resolvePlatformSettingsKey,
  triggerPlatformIntegrationTool,
} from "../core/platform-settings.js";
import { listPlatformRateLimits } from "../core/rate-limits.js";
import {
  type CoreChannelId,
  type ExecutionPreference,
  TOP18_ENGINE_CAPABILITY,
  isCoreChannel,
  isLongTailEnabled,
  listCoreChannelIds,
  resolveCoreChannelId,
} from "../core/top18-channels.js";
import { type BiliupPublishInput, executeBiliupPublish } from "../engines/biliup.js";
import { type CdpStepAction, executeCdpActions } from "../engines/cdp.js";
import {
  type XUrlLinkMode,
  assertPlatformAllowed,
  banProtectionReason,
  routePublishExecution,
} from "../engines/hybrid-router.js";
import {
  checkOfficialApiHealth,
  deleteLocalOfficialApiConfig,
  executeLocalOfficialApiPublish,
  executeOfficialApiComment,
  extractOfficialTargetId,
  fetchOfficialMetrics,
  fetchRedditSubredditPreflight,
  getLocalOfficialApiConfigSummary,
  isLocalOfficialApiConfiguredForPlatform,
  resolveOfficialProviderForPlatform,
  saveLocalOfficialApiConfig,
} from "../engines/official-apis.js";
import {
  deleteLocalWeChatMpConfig,
  executeLocalWeChatMpPublish,
  getLocalWeChatMpConfigSummary,
  saveLocalWeChatMpConfig,
} from "../engines/wechat-mp.js";
import {
  deleteLocalWeComMomentsConfig,
  executeLocalWeComMomentsPublish,
  fetchWeComFollowUsers,
  getLocalWeComMomentsConfigSummary,
  saveLocalWeComMomentsConfig,
} from "../engines/wecom-moments.js";
import {
  buildYouTubeRssUrl,
  normalizeWebhookCapturePayload,
  pollBlueskyAuthorFeed,
  pollRssAtomFeed,
  pollThreadsOwnPosts,
  pollWeChatMpPublished,
  scanLocalMarkdownFolder,
} from "../ingest/official-rss-sources.js";
import {
  pollWeChatFavoriteSource,
  pollWeChatFileHelperSource,
  pollWeChatMomentsSource,
  pollWeComCustomerMoments,
} from "../ingest/wechat-sources.js";
import { TRUSTED_RECIPE_PUBLIC_KEYS } from "../recipes/public-keys.js";
import { type SignedDomRecipeEnvelope, verifyRecipeEnvelopeNode } from "../recipes/schema.js";
import {
  ConnectedAccountsRegistry,
  type ProbedAccountInput,
  isAutomationBrowserUserAgent,
  isLegacySyntheticBrowserSlot,
  normalizeAccountKey,
  sanitizeProfileId,
} from "./accounts-registry.js";
import {
  CloudPullClient,
  type CloudResidentialProxyProtocol,
  type CloudResidentialProxyProvider,
  type CloudResidentialSlotRegion,
  type RunnerExecutionResult,
  type RunnerJobLease,
  deleteCloudRunnerConfig,
  getCloudRunnerConfigSummary,
  readCloudRunnerConfig,
  redactCloudSecrets,
  resolveCloudControlOrigin,
  saveCloudRunnerConfig,
} from "./cloud-pull-client.js";
import {
  AutonomousDripScheduler,
  type CancelQueueJobsFilter,
  type EnqueueRequest,
  type PurgeQueueHistoryFilter,
  type SchedulerDispatchOutcome,
  type UpdateQueueJobPatch,
} from "./scheduler.js";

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
    | "drafts.delete"
    | "workspace.ui"
    | "comment.post";
  payload?: Record<string, unknown>;
};

type ExtensionSession = {
  sessionKey: string;
  key: string;
  extensionId: string;
  instanceId: string;
  profileId: string;
  profileLabel: string;
  userAgent?: string;
  version: string;
  engineCapabilities: string[];
  lastContact: number;
  pollWaiter: ((value: ExtensionCommand | null) => void) | null;
  queued: ExtensionCommand[];
};

type Pending = {
  action: ExtensionCommand["action"];
  payload?: Record<string, unknown>;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

const HOST = "127.0.0.1";
const DEFAULT_PORT = 8797;
const CONFIG_DIR = process.env.POSTPILOT_HOME?.trim() || join(homedir(), ".postpilot");
const CONFIG_PATH = join(CONFIG_DIR, "local-api.json");
const MEDIA_STAGE_DIR = join(CONFIG_DIR, "media-stage");
const RECIPE_CACHE_PATH = join(CONFIG_DIR, "dom-recipes.signed.json");
const DRIFT_BREAKER_PATH = join(CONFIG_DIR, "publish-drift-breaker.json");
const PLATFORM_LEASE_LOCK_PATH = join(CONFIG_DIR, "platform-lease.lock");
const INSTANCE_LEASE_TTL_MS = 180_000;
const PLATFORM_LEASE_TTL_MS = 120_000;
const OFFICIAL_API_HEALTH_INTERVAL_MS = 10 * 60_000;
const DRIFT_FAILURE_RE = /publish_unconfirmed|SELECTOR_MISS|wsAutoPublishUnconfirmed/i;
const REPO_ROOT = resolve(__dirname, "..", "..", "..");
function readPackageVersion(fallback = "1.1.0"): string {
  try {
    const pkg = JSON.parse(readFileSync(resolve(REPO_ROOT, "package.json"), "utf8")) as { version?: unknown };
    return typeof pkg.version === "string" && pkg.version.trim() ? pkg.version.trim() : fallback;
  } catch {
    return fallback;
  }
}
const SERVICE_VERSION = readPackageVersion("1.1.0");
const EXTENSION_BUILD_DIR = resolve(REPO_ROOT, "build", "chrome-mv3-prod");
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
let officialApiHealthTimer: ReturnType<typeof setInterval> | null = null;
let inboundSyncTimer: ReturnType<typeof setInterval> | null = null;
const INBOUND_SYNC_POLL_TICK_MS = 60_000;
const profileInstanceLeases = new Map<
  string,
  { instanceId: string; extensionId: string; version: string; keyTag: string; lastSeenAt: number }
>();
const conflictLogCooldown = new Map<string, number>();

function hasActivePollSessionForLease(profileId: string, instanceId: string): boolean {
  for (const sess of sessions.values()) {
    if (sess.profileId === profileId && sess.instanceId === instanceId && sess.pollWaiter !== null) {
      return true;
    }
  }
  return false;
}

const REAUTH_REQUIRED_REASONS = new Set(["login_required", "account_restricted"]);

async function syncNeedsReauthFromTaskResult(result: unknown, fallbackProfileId?: string): Promise<void> {
  if (!result || typeof result !== "object") return;
  const obj = result as {
    platform?: unknown;
    reason?: unknown;
    targets?: Array<{ platform?: unknown; reason?: unknown; state?: unknown }>;
  };
  const candidates: Array<{ platform: string; reason: string }> = [];
  if (Array.isArray(obj.targets)) {
    for (const t of obj.targets) {
      const plat = typeof t?.platform === "string" ? t.platform.trim() : "";
      const rsn = typeof t?.reason === "string" ? t.reason.trim() : "";
      if (plat && REAUTH_REQUIRED_REASONS.has(rsn)) {
        candidates.push({ platform: plat, reason: rsn });
      }
    }
  } else if (typeof obj.platform === "string" && typeof obj.reason === "string") {
    const plat = obj.platform.trim();
    const rsn = obj.reason.trim();
    if (plat && REAUTH_REQUIRED_REASONS.has(rsn)) {
      candidates.push({ platform: plat, reason: rsn });
    }
  }
  for (const item of candidates) {
    await accountsRegistry
      .markAccountNeedsReauth({ platform: item.platform, profileId: fallbackProfileId })
      .catch(() => undefined);
  }
}
const accountsRegistry = new ConnectedAccountsRegistry();

type DriftBreakerEntry = {
  consecutiveFailures: number;
  paused: boolean;
  tier: 3 | null;
  lastReason: string | null;
  lastFailureAt: number;
  pausedAt: number | null;
};

type DriftBreakerState = {
  schema: "postpilot.publish-drift-breaker/v1";
  updatedAt: string;
  platforms: Record<string, DriftBreakerEntry>;
};

export class PublishDriftBreaker {
  private readonly filePath: string;
  private readonly threshold: number;
  private loaded = false;
  private state: DriftBreakerState = {
    schema: "postpilot.publish-drift-breaker/v1",
    updatedAt: new Date().toISOString(),
    platforms: {},
  };

  constructor(filePath = DRIFT_BREAKER_PATH, threshold = 2) {
    this.filePath = filePath;
    this.threshold = threshold;
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = JSON.parse(await readFile(this.filePath, "utf8")) as Partial<DriftBreakerState>;
      if (raw && typeof raw === "object" && raw.platforms && typeof raw.platforms === "object") {
        this.state = {
          schema: "postpilot.publish-drift-breaker/v1",
          updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
          platforms: { ...raw.platforms },
        };
      }
    } catch {
      // Clean initial state
    }
  }

  private async persist(): Promise<void> {
    await mkdir(join(this.filePath, ".."), { recursive: true, mode: 0o700 });
    this.state.updatedAt = new Date().toISOString();
    const tmp = `${this.filePath}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
    await writeFile(tmp, `${JSON.stringify(this.state, null, 2)}\n`, { mode: 0o600 });
    await chmod(tmp, 0o600);
    await rename(tmp, this.filePath);
  }

  private key(platform: string): string {
    return (
      normalizeAccountKey(platform) ||
      String(platform || "")
        .trim()
        .toLowerCase()
    );
  }

  isPaused(platform: string): { paused: boolean; tier: 3 | null; reason?: string; consecutiveFailures: number } {
    const k = this.key(platform);
    const entry = this.state.platforms[k];
    if (!entry) return { paused: false, tier: null, consecutiveFailures: 0 };
    return {
      paused: entry.paused === true,
      tier: entry.tier ?? null,
      reason: entry.lastReason ?? undefined,
      consecutiveFailures: entry.consecutiveFailures ?? 0,
    };
  }

  async recordFailure(platform: string, reason: string): Promise<DriftBreakerEntry> {
    await this.load();
    const k = this.key(platform);
    const now = Date.now();
    const prev = this.state.platforms[k] ?? {
      consecutiveFailures: 0,
      paused: false,
      tier: null,
      lastReason: null,
      lastFailureAt: 0,
      pausedAt: null,
    };
    const nextCount = prev.consecutiveFailures + 1;
    const tripped = prev.paused || nextCount >= this.threshold;
    const entry: DriftBreakerEntry = {
      consecutiveFailures: nextCount,
      paused: tripped,
      tier: tripped ? 3 : null,
      lastReason: String(reason || "publish_unconfirmed").slice(0, 120),
      lastFailureAt: now,
      pausedAt: prev.pausedAt ?? (tripped ? now : null),
    };
    this.state.platforms[k] = entry;
    await this.persist();
    if (!prev.paused && tripped) {
      console.error(
        `[bridge][ALERT] DRIFT_BREAKER_TRIPPED platform=${k} count=${nextCount} tier=3 reason=${entry.lastReason}`,
      );
    }
    return entry;
  }

  async recordSuccess(platform: string): Promise<void> {
    await this.load();
    const k = this.key(platform);
    const prev = this.state.platforms[k];
    if (!prev || prev.paused || prev.consecutiveFailures === 0) return;
    delete this.state.platforms[k];
    await this.persist();
  }

  async reset(platform?: string): Promise<string[]> {
    await this.load();
    if (platform?.trim()) {
      const k = this.key(platform);
      if (k in this.state.platforms) {
        delete this.state.platforms[k];
        await this.persist();
        return [k];
      }
      return [];
    }
    const keys = Object.keys(this.state.platforms);
    this.state.platforms = {};
    await this.persist();
    return keys;
  }

  snapshot(): DriftBreakerState {
    return {
      schema: this.state.schema,
      updatedAt: this.state.updatedAt,
      platforms: { ...this.state.platforms },
    };
  }
}

const driftBreaker = new PublishDriftBreaker();

type PlatformLeaseRecord = {
  platform: string;
  holder: string;
  pid: number;
  acquiredAt: number;
  expiresAt: number;
};

async function acquirePlatformLeaseLock(
  platform: string,
  holder: string,
  ttlMs = PLATFORM_LEASE_TTL_MS,
): Promise<{ ok: true } | { ok: false; conflict: PlatformLeaseRecord }> {
  const normPlatform =
    normalizeAccountKey(platform) ||
    String(platform || "")
      .trim()
      .toLowerCase();
  const now = Date.now();
  await mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 });
  try {
    const raw = JSON.parse(await readFile(PLATFORM_LEASE_LOCK_PATH, "utf8")) as Partial<PlatformLeaseRecord>;
    if (
      raw &&
      typeof raw.expiresAt === "number" &&
      raw.expiresAt > now &&
      typeof raw.holder === "string" &&
      raw.holder !== holder &&
      typeof raw.platform === "string" &&
      raw.platform === normPlatform
    ) {
      return {
        ok: false,
        conflict: {
          platform: raw.platform,
          holder: raw.holder,
          pid: typeof raw.pid === "number" ? raw.pid : 0,
          acquiredAt: typeof raw.acquiredAt === "number" ? raw.acquiredAt : 0,
          expiresAt: raw.expiresAt,
        },
      };
    }
  } catch {
    // Missing or invalid lock file: proceed to acquire
  }
  const record: PlatformLeaseRecord = {
    platform: normPlatform,
    holder,
    pid: process.pid,
    acquiredAt: now,
    expiresAt: now + Math.max(5_000, ttlMs),
  };
  const tmp = `${PLATFORM_LEASE_LOCK_PATH}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  await writeFile(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, PLATFORM_LEASE_LOCK_PATH);
  return { ok: true };
}

async function releasePlatformLeaseLock(holder: string): Promise<void> {
  try {
    const raw = JSON.parse(await readFile(PLATFORM_LEASE_LOCK_PATH, "utf8")) as Partial<PlatformLeaseRecord>;
    if (raw?.holder === holder) {
      await unlink(PLATFORM_LEASE_LOCK_PATH).catch(() => undefined);
    }
  } catch {
    // Already released or missing
  }
}

function extractPlatformNamesFromSyncData(data: Record<string, unknown>): string[] {
  if (!Array.isArray(data.platforms)) return [];
  return data.platforms
    .map((item) =>
      typeof item === "string"
        ? item.trim()
        : item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string"
          ? ((item as { name: string }).name || "").trim()
          : "",
    )
    .filter(Boolean);
}
let cloudRunnerClient: CloudPullClient | null = null;
let cloudRunnerRunning = false;
let cloudRunnerAutoStarted = false;
let cloudRunnerLastError: string | null = null;

function bridgeKeyTag(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 12);
}

async function ensureProfileSessionOnline(profileId?: string, platform?: string): Promise<ExtensionSession | null> {
  const rawPid = profileId ? sanitizeProfileId(profileId) : undefined;
  const pid = rawPid && isLegacySyntheticBrowserSlot(rawPid) ? "profile-default" : rawPid;
  const pick = async (): Promise<ExtensionSession | null> => {
    const live = activeSessions().filter((s) => s.engineCapabilities.includes("media-chunk-v1"));
    const realLive = live.filter((s) => !isAutomationBrowserUserAgent(s.userAgent));
    const pool = realLive.length > 0 ? realLive : live;
    if (pid && pid !== "profile-default") {
      return pool.find((s) => s.profileId === pid) ?? live.find((s) => s.profileId === pid) ?? null;
    }
    if (platform && pool.length > 1) {
      const preferred = await accountsRegistry.resolvePreferredProfileForPlatform(
        platform,
        pool.map((s) => s.profileId),
      );
      if (preferred) {
        const matched = pool.find((s) => s.profileId === preferred);
        if (matched) return matched;
      }
    }
    return pool.find((s) => s.profileId === "profile-default") ?? pool[0] ?? null;
  };
  const immediate = await pick();
  if (immediate || !pid || pid === "profile-default") return immediate;

  // Attempt to wake an isolated standby account profile container in the background
  const profileDir = await accountsRegistry.getProfileUserDataDir(pid);
  if (!profileDir) return null;
  const launched = await accountsRegistry.launchIsolatedProfileLogin({
    accountKey: normalizeAccountKey(platform || "bilibili"),
    profileId: pid,
    bridgePort: port,
    extensionDir: EXTENSION_BUILD_DIR,
    backgroundOnly: true,
  });
  if (!launched.ok) return null;

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 600));
    const awake = await pick();
    if (awake) return awake;
  }
  return null;
}

export function isSelfProfileForwardLoop(
  callerProfileId: string,
  targetProfileId: string,
  alreadyForwarded?: boolean,
): boolean {
  const rawCaller = callerProfileId.trim() ? sanitizeProfileId(callerProfileId) : "";
  const rawTarget = targetProfileId.trim() ? sanitizeProfileId(targetProfileId) : "";
  const caller = rawCaller && isLegacySyntheticBrowserSlot(rawCaller) ? "profile-default" : rawCaller;
  const target = rawTarget && isLegacySyntheticBrowserSlot(rawTarget) ? "profile-default" : rawTarget;
  if (!target || target === "profile-default") return true;
  if (caller && caller === target) return true;
  return alreadyForwarded === true;
}

async function dispatchScheduledJobToExtension(input: {
  platform: string;
  syncData: Record<string, unknown>;
  autoPublish: boolean;
  accountId?: string;
  profileId?: string;
}): Promise<SchedulerDispatchOutcome> {
  const gate = assertPlatformAllowed(input.platform);
  if (!gate.allowed) {
    const blockedReason = gate.reason || banProtectionReason(input.platform) || "platform_dom_blocked";
    const isMeta = blockedReason === "meta_dom_blocked_ban_protection";
    return {
      ok: false,
      reason: blockedReason,
      error: isMeta
        ? "Meta browser DOM injection is blocked by default to prevent Accounts Center cascade bans. Connect Official Meta Graph / Threads OAuth API (or set POSTPILOT_ALLOW_UNSAFE_META_DOM=1 at your own risk)."
        : "LinkedIn browser DOM injection is blocked by default to prevent account fingerprint bans. Connect LinkedIn Official OAuth API (or set POSTPILOT_ALLOW_UNSAFE_LINKEDIN_DOM=1 at your own risk).",
    };
  }
  const driftState = driftBreaker.isPaused(input.platform);
  if (driftState.paused) {
    return {
      ok: false,
      reason: `drift_breaker_paused:${driftState.reason || "selector_drift"}`,
      error: `Platform "${input.platform}" is paused (Tier 3 degraded) by PublishDriftBreaker. Reset via POST /v1/drift-breaker/reset after verifying selectors.`,
    };
  }
  const leaseHolder = `sched:${randomUUID()}`;
  const lease = await acquirePlatformLeaseLock(input.platform, leaseHolder);
  if (!lease.ok) {
    return {
      ok: false,
      reason: "platform_lease_conflict",
      error: `Platform "${input.platform}" is locked by ${lease.conflict.holder} until ${new Date(lease.conflict.expiresAt).toISOString()}.`,
    };
  }
  try {
    const targetSession = await ensureProfileSessionOnline(input.profileId, input.platform);
    if (!targetSession) {
      return {
        ok: false,
        reason: "extension_offline",
        error: input.profileId
          ? `PROFILE_OFFLINE: browser account space "${input.profileId}" is not connected.`
          : "EXTENSION_UPGRADE_REQUIRED: reload PostPilot extension to enable media-chunk-v1.",
      };
    }
    const normalizedData = await normalizeSyncDataForLocalMedia(input.syncData);
    const pubRes = (await callExtension(
      "publish",
      { data: normalizedData, forwarded: true },
      90_000,
      targetSession.extensionId,
      targetSession.profileId,
    )) as {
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
    const deadline = Date.now() + 630_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 4000));
      const task = (await callExtension(
        "status",
        { taskId },
        20_000,
        targetSession.extensionId,
        targetSession.profileId,
      ).catch(() => null)) as {
        targets?: Array<{
          platform?: string;
          state?: string;
          reason?: string;
          message?: string;
          url?: string;
          evidence?: { source?: string; url?: string; timestamp?: number };
          firstCommentStatus?: string;
          firstCommentReason?: string;
        }>;
      } | null;
      if (!task || !Array.isArray(task.targets) || task.targets.length === 0) continue;
      const target = task.targets.find((t) => t.platform === input.platform) ?? task.targets[0];
      if (!target) continue;
      if (target.state === "queued" || target.state === "running") continue;
      const resolvedUrl = target.evidence?.url || target.url;
      if (target.state === "confirmed_published") {
        await driftBreaker.recordSuccess(input.platform);
        return {
          ok: true,
          taskId,
          targetStatus: target.state,
          reason: target.reason || "confirmed_published",
          url: resolvedUrl,
          ...(target.firstCommentStatus
            ? { firstCommentStatus: target.firstCommentStatus as SchedulerDispatchOutcome["firstCommentStatus"] }
            : {}),
          ...(target.firstCommentReason ? { firstCommentReason: target.firstCommentReason } : {}),
        };
      }
      const blockingReason =
        /^(?:login_required|captcha_required|qr_required|sms_required|account_restricted|upload_failed|upload_timeout|daily_quota_reached|media_required_missing)$/i.test(
          target.reason || "",
        );
      if (
        (!input.autoPublish || /^ARTICLE_(?!WEIXIN$)/i.test(input.platform)) &&
        (target.state === "confirmed_draft" || target.state === "needs_review") &&
        !blockingReason
      ) {
        await driftBreaker.recordSuccess(input.platform);
        return {
          ok: true,
          taskId,
          targetStatus: target.state,
          reason: target.reason || "confirmed_draft",
          url: resolvedUrl,
        };
      }
      const failureSignal = `${target.reason || ""} ${target.state || ""} ${target.message || ""}`;
      if (target.reason && REAUTH_REQUIRED_REASONS.has(target.reason)) {
        await accountsRegistry
          .markAccountNeedsReauth({
            platform: input.platform,
            accountId: input.accountId,
            profileId: input.profileId,
          })
          .catch(() => undefined);
      }
      if (DRIFT_FAILURE_RE.test(failureSignal)) {
        await driftBreaker.recordFailure(input.platform, target.reason || target.state || "publish_unconfirmed");
      }
      return {
        ok: false,
        taskId,
        targetStatus: target.state,
        reason: target.reason || target.state || "publish_unconfirmed",
        error: target.message || target.reason || target.state || "publish_unconfirmed",
        url: resolvedUrl,
      };
    }
    return {
      ok: false,
      taskId,
      reason: "upload_timeout",
      error: "Timed out waiting for extension publication task completion.",
    };
  } finally {
    await releasePlatformLeaseLock(leaseHolder);
  }
}

async function buildMergedAccountsResult(groupId?: string) {
  const [wechatSummary, live] = await Promise.all([
    getLocalWeChatMpConfigSummary().catch(() => ({ configured: false, accounts: [] })),
    Promise.resolve(activeSessions().filter((s) => !isAutomationBrowserUserAgent(s.userAgent))),
  ]);
  const summary = autonomousScheduler.getSummary();
  const perPlatformStats: Record<string, { publishedCount: number; queuedCount: number; pausedCount: number }> = {};
  for (const row of summary.byPlatform) {
    const key = normalizeAccountKey(row.platform);
    const prev = perPlatformStats[key] ?? { publishedCount: 0, queuedCount: 0, pausedCount: 0 };
    prev.publishedCount += row.completed;
    prev.queuedCount += row.pending + row.running + row.waitingQuota;
    prev.pausedCount += row.pausedHuman;
    perPlatformStats[key] = prev;
  }
  return accountsRegistry.buildSnapshot({
    activeSessions: live.map((s) => ({
      profileId: s.profileId,
      profileLabel: s.profileLabel,
      extensionId: s.extensionId,
      lastContact: s.lastContact,
    })),
    wechatAccounts: wechatSummary.accounts ?? [],
    ...(groupId ? { groupId } : {}),
    perAccountStats: summary.byAccount,
    perPlatformStats,
  });
}

async function runSmartQueueHeal(input?: {
  intervalMinutes?: number;
  restagedMedia?: Record<string, Record<string, unknown>>;
}) {
  const live = activeSessions().filter((s) => !isAutomationBrowserUserAgent(s.userAgent));
  await Promise.allSettled(
    live.map(async (session) => {
      const resAccounts = (await callExtension(
        "accounts",
        undefined,
        35_000,
        session.extensionId,
        session.profileId,
      ).catch(() => null)) as Record<string, ProbedAccountInput> | null;
      if (resAccounts && typeof resAccounts === "object") {
        await accountsRegistry.syncProfileProbedAccounts({
          profileId: session.profileId,
          profileLabel: session.profileLabel,
          probedAccounts: resAccounts,
          userAgent: session.userAgent,
        });
      }
    }),
  );
  const wechatSummary = await getLocalWeChatMpConfigSummary().catch(() => ({ configured: false, accounts: [] }));
  const connectedKeys = await accountsRegistry.getOnlineConnectedPlatformKeys(
    live.map((s) => s.profileId),
    wechatSummary.accounts ?? [],
  );
  const healResult = await autonomousScheduler.healReadyJobs({
    connectedPlatformKeys: connectedKeys,
    intervalMinutes: input?.intervalMinutes,
    restagedMedia: input?.restagedMedia,
  });
  void autonomousScheduler.tick().catch(() => undefined);
  const accountsSnapshot = await buildMergedAccountsResult();
  return {
    ...healResult,
    accountsSnapshot,
  };
}

async function dispatchFirstCommentUnified(input: {
  platform: string;
  url?: string;
  remoteId?: string;
  comment: string;
  accountId?: string;
  profileId?: string;
}): Promise<{ ok: boolean; status: "posted" | "skipped" | "failed"; commentId?: string; reason?: string }> {
  const comment = input.comment.trim();
  if (!comment) {
    return { ok: false, status: "skipped", reason: "empty_comment" };
  }
  const provider = resolveOfficialProviderForPlatform(input.platform);
  if (provider && (await isLocalOfficialApiConfiguredForPlatform(input.platform, input.accountId))) {
    const targetId = extractOfficialTargetId(provider, input.remoteId || input.url || "");
    if (targetId) {
      const receipt = await executeOfficialApiComment({
        provider,
        targetIdOrUrl: targetId,
        comment,
        accountId: input.accountId,
      });
      if (receipt.ok) {
        return {
          ok: true,
          status: "posted",
          commentId: receipt.commentId,
          reason: "official_api_comment_posted",
        };
      }
      if (!receipt.fallbackToBrowser) {
        return {
          ok: false,
          status: "failed",
          reason: `${receipt.code}: ${receipt.errmsg}`,
        };
      }
    }
  }
  const domGate = assertPlatformAllowed(input.platform);
  if (!domGate.allowed) {
    return {
      ok: false,
      status: "skipped",
      reason: domGate.reason || banProtectionReason(input.platform) || "platform_dom_blocked",
    };
  }
  const targetUrl = (input.url || "").trim();
  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
    return { ok: false, status: "skipped", reason: "comment_target_url_missing" };
  }
  const targetSession = await ensureProfileSessionOnline(input.profileId, input.platform);
  if (!targetSession) {
    return { ok: false, status: "skipped", reason: "extension_offline" };
  }
  const leaseHolder = `comment:${randomUUID()}`;
  const lease = await acquirePlatformLeaseLock(input.platform, leaseHolder, 45_000);
  if (!lease.ok) {
    return { ok: false, status: "skipped", reason: "platform_lease_conflict" };
  }
  try {
    const res = (await callExtension(
      "comment.post",
      { platform: input.platform, url: targetUrl, comment },
      35_000,
      targetSession.extensionId,
      targetSession.profileId,
    )) as { ok?: boolean; status?: string; reason?: string } | null;
    const status =
      res?.status === "posted" || res?.status === "skipped" || res?.status === "failed"
        ? res.status
        : res?.ok === true
          ? "posted"
          : "failed";
    return {
      ok: status === "posted",
      status,
      reason: typeof res?.reason === "string" ? res.reason : undefined,
    };
  } catch (err) {
    return {
      ok: false,
      status: "failed",
      reason: err instanceof Error ? err.message : String(err),
    };
  } finally {
    await releasePlatformLeaseLock(leaseHolder);
  }
}

const autonomousScheduler = new AutonomousDripScheduler({
  isExtensionConnected: (profileId?: string) => {
    const live = activeSessions().filter((s) => s.engineCapabilities.includes("media-chunk-v1"));
    if (!profileId || profileId === "profile-default") return live.length > 0;
    const pid = sanitizeProfileId(profileId);
    // Allow tick to proceed if profile is online OR has a persisted isolated dir that can auto-wake
    return live.some((s) => s.profileId === pid) || live.length > 0;
  },
  dispatchBrowserPublish: dispatchScheduledJobToExtension,
  dispatchFirstComment: dispatchFirstCommentUnified,
  isOfficialApiConfigured: isLocalOfficialApiConfiguredForPlatform,
  isPlatformBlocked: (platform: string) => {
    const state = driftBreaker.isPaused(platform);
    return state.paused ? { blocked: true, reason: state.reason || "drift_breaker_paused" } : { blocked: false };
  },
  executeOfficialApi: executeLocalOfficialApiPublish,
  onHumanGate: async ({ platform, accountId, profileId }) => {
    await accountsRegistry.markAccountNeedsReauth({ platform, accountId, profileId });
  },
  onJobCompleted: (job) => {
    try {
      inboundSync.recordExternalPublishEcho({
        canonicalId: job.syncLineage?.canonicalId,
        hop: job.syncLineage ? 1 : 0,
        platform: job.platform,
        nativeWorkId: job.platformWorkId || job.officialApiRemoteId || job.wechatPublishId,
        sourceText: [job.title, job.content || job.description || ""].filter(Boolean).join("\n"),
        variantTexts: [job.title, job.content || "", job.description || ""].filter(Boolean),
        sourceClient: job.syncLineage ? "inbound_auto_sync" : "postpilot_scheduler",
      });
    } catch {
      // Never disrupt scheduler completion on echo ledger write failure.
    }
  },
});

const PASSIVE_CAPTURE_DENIED_HOSTS = [
  "facebook.com",
  "fb.com",
  "instagram.com",
  "instagr.am",
  "threads.com",
  "threads.net",
  "linkedin.com",
  "lnkd.in",
] as const;

const PASSIVE_CAPTURE_DENIED_CHANNELS = new Set<string>(["facebook", "instagram", "threads", "linkedin"]);

const VALID_INBOUND_VISIBILITIES = new Set<InboundVisibility>(["public", "private", "group_restricted", "unknown"]);

const DEFAULT_AUTO_RULE_TARGETS = ["DYNAMIC_WEIBO", "DYNAMIC_ZHIHU", "DYNAMIC_REDNOTE", "DYNAMIC_BILIBILI"] as const;

const SOURCE_KIND_OWN_CHANNELS: Partial<Record<InboundSourceKind, string[]>> = {
  wechat_mp: ["weixin", "ARTICLE_WEIXIN"],
  youtube_rss: ["youtube", "VIDEO_YOUTUBE"],
  substack_rss: ["substack", "ARTICLE_SUBSTACK"],
  bluesky: ["bluesky", "DYNAMIC_BLUESKY"],
  threads_api: ["threads", "DYNAMIC_THREADS"],
};

function isPassiveCaptureUrlDenied(rawUrl: unknown): boolean {
  if (typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const host = new URL(trimmed).hostname.toLowerCase().replace(/\.+$/, "");
    return PASSIVE_CAPTURE_DENIED_HOSTS.some((denied) => host === denied || host.endsWith(`.${denied}`));
  } catch {
    const lower = trimmed.toLowerCase();
    return PASSIVE_CAPTURE_DENIED_HOSTS.some((denied) => lower.includes(denied));
  }
}

function isPassiveCaptureOriginPlatformDenied(rawPlatform: unknown): boolean {
  if (typeof rawPlatform !== "string") return false;
  const trimmed = rawPlatform.trim();
  if (!trimmed) return false;
  const core = resolveCoreChannelId(trimmed);
  if (core && PASSIVE_CAPTURE_DENIED_CHANNELS.has(core)) return true;
  const lower = trimmed.toLowerCase();
  return (
    PASSIVE_CAPTURE_DENIED_CHANNELS.has(lower) ||
    /(?:^|[_\-\s])(facebook|instagram|threads|linkedin)(?:$|[_\-\s])/i.test(lower)
  );
}

function sanitizeInboundVisibilityInput(raw: unknown): InboundVisibility | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") return "unknown";
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return undefined;
  return VALID_INBOUND_VISIBILITIES.has(trimmed as InboundVisibility) ? (trimmed as InboundVisibility) : "unknown";
}

function defaultTargetsForSourceKind(sourceKind: InboundSourceKind, sourcePlatform?: string): string[] {
  const excludedCores = new Set<string>();
  const excludedUpper = new Set<string>();
  for (const own of SOURCE_KIND_OWN_CHANNELS[sourceKind] ?? []) {
    excludedUpper.add(own.toUpperCase());
    const core = resolveCoreChannelId(own);
    if (core) excludedCores.add(core);
  }
  if (sourcePlatform?.trim()) {
    excludedUpper.add(sourcePlatform.trim().toUpperCase());
    const core = resolveCoreChannelId(sourcePlatform);
    if (core) excludedCores.add(core);
  }
  return DEFAULT_AUTO_RULE_TARGETS.filter((platform) => {
    if (excludedUpper.has(platform.toUpperCase())) return false;
    const core = resolveCoreChannelId(platform);
    if (core && excludedCores.has(core)) return false;
    return true;
  });
}

const inboundSync = new InboundSyncOrchestrator({
  enqueueFn: async (input: InboundEnqueueInput) => {
    const localImages = input.mediaPaths.filter((p) => !/\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(p));
    const localVideo = input.mediaPaths.find((p) => /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(p));
    const imageCandidates = localImages.length > 0 ? localImages : !localVideo ? input.mediaUrls : [];
    return autonomousScheduler.enqueue({
      platforms: [input.platform],
      title: input.title,
      content: input.content,
      tags: input.tags,
      ...(imageCandidates.length > 0 ? { imagePaths: imageCandidates } : {}),
      ...(localVideo ? { videoPath: localVideo } : {}),
      ...(input.scheduledAt ? { startAt: input.scheduledAt } : {}),
      scheduleMode: input.mode === "draft_first" ? "draft" : "schedule",
      autoPublish: input.mode === "publish",
      priority: input.priority,
      syncLineage: input.syncLineage,
      sourceClient: "inbound_auto_sync",
    });
  },
  getOfficialApiConfiguredPlatforms: async () => {
    const summary = await getLocalOfficialApiConfigSummary().catch(() => ({
      configured: false,
      connectors: [],
      byProvider: {},
    }));
    const configured = new Set<string>();
    for (const connector of summary.connectors ?? []) {
      if (connector.enabled && connector.configured) {
        configured.add(connector.provider);
      }
    }
    return [...configured];
  },
  getWeChatMpConfigured: async () => {
    const summary = await getLocalWeChatMpConfigSummary().catch(() => ({ configured: false, accounts: [] }));
    return Boolean(summary.configured);
  },
});

const recordedPublishEchoKeys = new Set<string>();

function rememberPublishEchoKey(key: string): boolean {
  if (recordedPublishEchoKeys.has(key)) return false;
  if (recordedPublishEchoKeys.size > 1000) {
    const oldest = recordedPublishEchoKeys.values().next().value;
    if (oldest !== undefined) recordedPublishEchoKeys.delete(oldest);
  }
  recordedPublishEchoKeys.add(key);
  return true;
}

function extractNativeWorkIdFromUrl(rawUrl: unknown, platform?: string): string | undefined {
  if (typeof rawUrl !== "string") return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  if (platform) {
    const provider = resolveOfficialProviderForPlatform(platform);
    if (provider) {
      const officialId = extractOfficialTargetId(provider, trimmed);
      if (officialId) return officialId;
    }
  }
  const patterns = [
    /\/status\/(\d+)/i,
    /\/video\/(BV[A-Za-z0-9]+|\d+)/i,
    /\/(?:explore|discovery\/item)\/([A-Za-z0-9]+)/i,
    /\/(?:p|pin|zvideo)\/(\d+)/i,
    /\/post\/([A-Za-z0-9_-]+)/i,
    /weibo\.com\/\d+\/([A-Za-z0-9]+)/i,
  ];
  for (const re of patterns) {
    const m = trimmed.match(re);
    if (m?.[1]) return m[1];
  }
  return undefined;
}

function extractTextsFromRecord(rec: Record<string, unknown> | undefined): {
  title: string;
  body: string;
  variants: string[];
} {
  if (!rec) return { title: "", body: "", variants: [] };
  const title = typeof rec.title === "string" ? rec.title.trim() : "";
  const content = typeof rec.content === "string" ? rec.content.trim() : "";
  const description = typeof rec.description === "string" ? rec.description.trim() : "";
  const desc = typeof rec.desc === "string" ? rec.desc.trim() : "";
  const digest = typeof rec.digest === "string" ? rec.digest.trim() : "";
  const markdown = typeof rec.markdownContent === "string" ? rec.markdownContent.trim() : "";
  const body = content || description || desc || markdown || digest;
  const variants = [
    ...new Set(
      [title, content, description, desc, digest, markdown, [title, body].filter(Boolean).join("\n")].filter(Boolean),
    ),
  ];
  return { title, body, variants };
}

function recordSyncDataPublishEcho(
  syncData: Record<string, unknown>,
  targetPlatforms: string[],
  result: unknown,
  sourceClient: string,
): void {
  try {
    const resObj =
      result && typeof result === "object" && !Array.isArray(result) ? (result as Record<string, unknown>) : null;
    const taskId = typeof resObj?.taskId === "string" && resObj.taskId.trim() ? resObj.taskId.trim() : undefined;
    const failedSet = new Set(
      resObj && Array.isArray(resObj.failedPlatforms)
        ? resObj.failedPlatforms.map((p) => String(p).trim().toUpperCase())
        : [],
    );
    const resultTargets =
      resObj && Array.isArray(resObj.targets) ? (resObj.targets as Array<Record<string, unknown>>) : [];
    const baseData =
      syncData.data && typeof syncData.data === "object" && !Array.isArray(syncData.data)
        ? (syncData.data as Record<string, unknown>)
        : syncData;
    const variantsMap =
      syncData.variants && typeof syncData.variants === "object" && !Array.isArray(syncData.variants)
        ? (syncData.variants as Record<string, unknown>)
        : undefined;
    const baseTexts = extractTextsFromRecord(baseData);

    for (const platform of targetPlatforms) {
      const upper = platform.toUpperCase();
      if (failedSet.has(upper)) continue;
      if (taskId && !rememberPublishEchoKey(`pub:${taskId}:${upper}`)) continue;
      const rawVar = variantsMap?.[platform];
      const varRecord =
        rawVar && typeof rawVar === "object" && !Array.isArray(rawVar)
          ? (rawVar as Record<string, unknown>)
          : undefined;
      const varTexts = extractTextsFromRecord(varRecord);
      const matchedTarget = resultTargets.find(
        (t) => typeof t?.platform === "string" && t.platform.trim().toUpperCase() === upper,
      );
      const evidence =
        matchedTarget?.evidence && typeof matchedTarget.evidence === "object"
          ? (matchedTarget.evidence as Record<string, unknown>)
          : undefined;
      const resolvedUrl = evidence?.url ?? matchedTarget?.url;
      const nativeWorkId =
        (typeof matchedTarget?.platformWorkId === "string" && matchedTarget.platformWorkId.trim()) ||
        (typeof matchedTarget?.nativeWorkId === "string" && matchedTarget.nativeWorkId.trim()) ||
        (typeof matchedTarget?.remoteId === "string" && matchedTarget.remoteId.trim()) ||
        extractNativeWorkIdFromUrl(resolvedUrl, platform);
      const variantTexts = [...new Set([...baseTexts.variants, ...varTexts.variants])];
      const sourceText = [varTexts.title || baseTexts.title, varTexts.body || baseTexts.body]
        .filter(Boolean)
        .join("\n");
      if (!sourceText && variantTexts.length === 0 && !nativeWorkId) continue;
      inboundSync.recordExternalPublishEcho({
        hop: 0,
        platform,
        ...(nativeWorkId ? { nativeWorkId } : {}),
        ...(sourceText ? { sourceText } : {}),
        ...(variantTexts.length > 0 ? { variantTexts } : {}),
        sourceClient,
      });
    }
  } catch {
    // Never disrupt direct publishing on echo ledger write failure.
  }
}

function recordExtensionResultPublishEcho(result: unknown, fallbackId: string, pendingEntry?: Pending): void {
  try {
    if (!result || typeof result !== "object" || Array.isArray(result)) return;
    const resObj = result as Record<string, unknown>;
    const taskId =
      (typeof resObj.taskId === "string" && resObj.taskId.trim()) ||
      (typeof resObj.id === "string" && resObj.id.trim()) ||
      fallbackId;

    if (Array.isArray(resObj.targets)) {
      const taskData =
        resObj.data && typeof resObj.data === "object" && !Array.isArray(resObj.data)
          ? (resObj.data as Record<string, unknown>)
          : resObj;
      const taskTexts = extractTextsFromRecord(taskData);
      for (const rawTarget of resObj.targets) {
        if (!rawTarget || typeof rawTarget !== "object" || Array.isArray(rawTarget)) continue;
        const target = rawTarget as Record<string, unknown>;
        if (target.state !== "confirmed_published") continue;
        const platform = typeof target.platform === "string" ? target.platform.trim() : "";
        if (!platform) continue;
        const evidence =
          target.evidence && typeof target.evidence === "object"
            ? (target.evidence as Record<string, unknown>)
            : undefined;
        const resolvedUrl = evidence?.url ?? target.url;
        const nativeWorkId =
          (typeof target.platformWorkId === "string" && target.platformWorkId.trim()) ||
          (typeof target.nativeWorkId === "string" && target.nativeWorkId.trim()) ||
          (typeof target.remoteId === "string" && target.remoteId.trim()) ||
          extractNativeWorkIdFromUrl(resolvedUrl, platform);
        const targetTexts = extractTextsFromRecord(target);
        const variantTexts = [...new Set([...taskTexts.variants, ...targetTexts.variants])];
        const sourceText = [targetTexts.title || taskTexts.title, targetTexts.body || taskTexts.body]
          .filter(Boolean)
          .join("\n");
        if (!nativeWorkId && !sourceText && variantTexts.length === 0) continue;
        const dedupKey = `ext:${taskId}:${platform.toUpperCase()}:${nativeWorkId ?? ""}`;
        if (!rememberPublishEchoKey(dedupKey)) continue;
        inboundSync.recordExternalPublishEcho({
          hop: 0,
          platform,
          ...(nativeWorkId ? { nativeWorkId } : {}),
          ...(sourceText ? { sourceText } : {}),
          ...(variantTexts.length > 0 ? { variantTexts } : {}),
          sourceClient: "extension_result",
        });
      }
      return;
    }

    if (
      pendingEntry?.action === "publish" &&
      pendingEntry.payload?.data &&
      typeof pendingEntry.payload.data === "object" &&
      !Array.isArray(pendingEntry.payload.data)
    ) {
      const syncData = pendingEntry.payload.data as Record<string, unknown>;
      const platforms = extractPlatformNamesFromSyncData(syncData);
      if (platforms.length > 0) {
        recordSyncDataPublishEcho(syncData, platforms, resObj, "extension_publish_result");
      }
    }
  } catch {
    // Never disrupt extension result handling on echo ledger write failure.
  }
}

interface InboundPollRuleSummary {
  ruleId: string;
  sourceKind: InboundSourceKind;
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  postsFound: number;
  ingested: number;
  error?: string;
}

async function pollEnabledInboundSources(opts?: {
  sourceKind?: InboundSourceKind;
  ruleId?: string;
  respectInterval?: boolean;
  force?: boolean;
}): Promise<{
  polledSources: number;
  captured: number;
  skippedReason?: string;
  polledRules: number;
  skippedRules: number;
  totalPostsFound: number;
  totalIngested: number;
  graceReleased: number;
  results: InboundPollRuleSummary[];
  status: ReturnType<InboundSyncOrchestrator["getStatus"]>;
}> {
  const currentStatus = inboundSync.getStatus();
  if (!currentStatus.globalEnabled && !opts?.force) {
    return {
      polledSources: 0,
      captured: 0,
      skippedReason: "global_disabled",
      polledRules: 0,
      skippedRules: 0,
      totalPostsFound: 0,
      totalIngested: 0,
      graceReleased: 0,
      results: [],
      status: currentStatus,
    };
  }

  const allRules = inboundSync.listRules();
  const targetRules = allRules.filter((rule) => {
    if (opts?.ruleId) return rule.id === opts.ruleId;
    if (!rule.enabled) return false;
    if (opts?.sourceKind && rule.sourceKind !== opts.sourceKind) return false;
    return true;
  });

  const results: InboundPollRuleSummary[] = [];
  let polledRules = 0;
  let skippedRules = 0;
  let totalPostsFound = 0;
  let totalIngested = 0;

  for (const rule of targetRules) {
    const sourceKey = `rule:${rule.id}`;
    const state = inboundSync.getSourceState(sourceKey);
    const cfg = rule.sourceConfig ?? {};

    if (rule.sourceKind === "browser_passive" || rule.sourceKind === "webhook_push") {
      skippedRules += 1;
      results.push({
        ruleId: rule.id,
        sourceKind: rule.sourceKind,
        ok: true,
        skipped: true,
        reason: "push_only_source",
        postsFound: 0,
        ingested: 0,
      });
      continue;
    }

    if (opts?.respectInterval && state?.lastPollAt) {
      const intervalMin = Math.max(1, cfg.pollIntervalMinutes ?? 10);
      const lastMs = Date.parse(state.lastPollAt);
      if (Number.isFinite(lastMs) && Date.now() - lastMs < intervalMin * 60_000) {
        skippedRules += 1;
        results.push({
          ruleId: rule.id,
          sourceKind: rule.sourceKind,
          ok: true,
          skipped: true,
          reason: "interval_not_elapsed",
          postsFound: 0,
          ingested: 0,
        });
        continue;
      }
    }

    polledRules += 1;
    const pollNowIso = new Date().toISOString();
    try {
      let ok = true;
      let posts: CanonicalInboundPost[] = [];
      let nextCursor: string | undefined;
      let etag: string | undefined;
      let lastModified: string | undefined;
      let error: string | undefined;

      switch (rule.sourceKind) {
        case "wechat_moments": {
          const r = await pollWeChatMomentsSource({
            decryptedVaultDir: cfg.decryptedVaultDir,
            ownerWxid: cfg.ownerWxid,
            cursor: state?.cursor,
          });
          ok = r.ok;
          posts = r.posts;
          nextCursor = r.nextCursor;
          error = r.error;
          break;
        }
        case "wechat_filehelper": {
          const r = await pollWeChatFileHelperSource({
            decryptedVaultDir: cfg.decryptedVaultDir,
            ownerWxid: cfg.ownerWxid,
            cursor: state?.cursor,
            triggerTags: rule.triggerTags,
          });
          ok = r.ok;
          posts = r.posts;
          nextCursor = r.nextCursor;
          error = r.error;
          break;
        }
        case "wechat_favorite": {
          const r = await pollWeChatFavoriteSource({
            decryptedVaultDir: cfg.decryptedVaultDir,
            ownerWxid: cfg.ownerWxid,
            cursor: state?.cursor,
            triggerTags: rule.triggerTags,
          });
          ok = r.ok;
          posts = r.posts;
          nextCursor = r.nextCursor;
          error = r.error;
          break;
        }
        case "wecom_moments": {
          const r = await pollWeComCustomerMoments({
            cursor: state?.cursor,
            filterType: cfg.wecomFilterType,
            creator: cfg.wecomCreator,
          });
          ok = r.ok;
          posts = r.posts;
          nextCursor = r.nextCursor;
          error = r.error;
          break;
        }
        case "wechat_mp": {
          const r = await pollWeChatMpPublished({
            accountId: cfg.wechatMpAccountId,
            cursor: state?.cursor,
          });
          ok = r.ok;
          posts = r.posts;
          nextCursor = r.nextCursor;
          error = r.error;
          break;
        }
        case "rss_feed":
        case "youtube_rss":
        case "substack_rss": {
          const feedUrl =
            cfg.feedUrl ||
            (rule.sourceKind === "youtube_rss" && cfg.channelId ? buildYouTubeRssUrl(cfg.channelId) : "");
          if (!feedUrl) {
            ok = false;
            error = "Missing feedUrl or channelId in rule.sourceConfig.";
            break;
          }
          const originPlatform =
            rule.sourceKind === "youtube_rss" ? "youtube" : rule.sourceKind === "substack_rss" ? "substack" : "rss";
          const r = await pollRssAtomFeed({
            feedUrl,
            originPlatform,
            sourceKind: rule.sourceKind,
            cursor: state?.cursor,
            etag: state?.etag,
            lastModified: state?.lastModified,
          });
          ok = r.ok;
          posts = r.posts;
          nextCursor = r.nextCursor;
          etag = r.etag;
          lastModified = r.lastModified;
          error = r.error;
          break;
        }
        case "bluesky": {
          if (!cfg.blueskyActor) {
            ok = false;
            error = "Missing blueskyActor in rule.sourceConfig.";
            break;
          }
          const r = await pollBlueskyAuthorFeed({
            actor: cfg.blueskyActor,
            cursor: state?.cursor,
          });
          ok = r.ok;
          posts = r.posts;
          nextCursor = r.nextCursor;
          error = r.error;
          break;
        }
        case "threads_api": {
          const r = await pollThreadsOwnPosts({
            cursor: state?.cursor,
          });
          ok = r.ok;
          posts = r.posts;
          nextCursor = r.nextCursor;
          error = r.error;
          break;
        }
        case "local_folder": {
          if (!cfg.folderPath) {
            ok = false;
            error = "Missing folderPath in rule.sourceConfig.";
            break;
          }
          const r = await scanLocalMarkdownFolder({
            folderPath: cfg.folderPath,
            cursor: state?.cursor,
            triggerTags: rule.triggerTags,
          });
          ok = r.ok;
          posts = r.posts;
          nextCursor = r.nextCursor;
          error = r.error;
          break;
        }
      }

      let ruleIngested = 0;
      let anyIgnoredDisabled = false;
      for (const post of posts) {
        const decision = await inboundSync.ingestPost(post, {
          ruleId: rule.id,
          ...(opts?.force ? { forceBypassDisabled: true } : {}),
        });
        if (decision.outcome === "ignored_disabled") {
          anyIgnoredDisabled = true;
        } else if (
          decision.outcome === "enqueued_inbox" ||
          decision.outcome === "scheduled_grace" ||
          decision.outcome === "dispatched_immediately"
        ) {
          ruleIngested += 1;
        }
      }

      const shouldAdvanceCursor = ok && !anyIgnoredDisabled;
      inboundSync.updateSourceState(sourceKey, {
        sourceKind: rule.sourceKind,
        enabled: rule.enabled,
        cursor: shouldAdvanceCursor ? (nextCursor ?? state?.cursor) : state?.cursor,
        ...(shouldAdvanceCursor && etag !== undefined ? { etag } : {}),
        ...(shouldAdvanceCursor && lastModified !== undefined ? { lastModified } : {}),
        lastPollAt: pollNowIso,
        ...(ok ? { lastSuccessAt: pollNowIso, lastError: undefined } : { lastError: error }),
        itemsCaptured: (state?.itemsCaptured ?? 0) + ruleIngested,
      });

      totalPostsFound += posts.length;
      totalIngested += ruleIngested;
      results.push({
        ruleId: rule.id,
        sourceKind: rule.sourceKind,
        ok,
        postsFound: posts.length,
        ingested: ruleIngested,
        ...(error ? { error } : {}),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      inboundSync.updateSourceState(sourceKey, {
        sourceKind: rule.sourceKind,
        enabled: rule.enabled,
        lastPollAt: pollNowIso,
        lastError: message,
      });
      results.push({
        ruleId: rule.id,
        sourceKind: rule.sourceKind,
        ok: false,
        postsFound: 0,
        ingested: 0,
        error: message,
      });
    }
  }

  const grace = await inboundSync.tickGraceItems();
  return {
    polledSources: polledRules,
    captured: totalIngested,
    polledRules,
    skippedRules,
    totalPostsFound,
    totalIngested,
    graceReleased: grace.count,
    results,
    status: inboundSync.getStatus(),
  };
}

async function executeLeasedCloudJob(
  job: RunnerJobLease,
  _ctx: { signal?: AbortSignal },
): Promise<RunnerExecutionResult> {
  const chGate = assertPlatformAllowed(job.channel);
  const legGate = assertPlatformAllowed(job.legacyPlatformKey);
  const cloudBlock = !chGate.allowed ? chGate.reason : !legGate.allowed ? legGate.reason : null;
  if (cloudBlock) {
    const isMeta = cloudBlock === "meta_dom_blocked_ban_protection";
    return {
      outcome: "failed",
      errorCode: isMeta ? "META_DOM_BLOCKED_BAN_PROTECTION" : "LINKEDIN_DOM_BLOCKED_BAN_PROTECTION",
      errorMessage: isMeta
        ? "Refused Meta browser DOM execution on local bridge pull-worker. Connect Official Meta Graph / Threads OAuth API instead."
        : "Refused LinkedIn browser DOM execution on local bridge pull-worker. Connect LinkedIn Official OAuth API instead.",
      retryable: false,
    };
  }
  const scheduledMs = job.scheduledAt ? Date.parse(job.scheduledAt) : Number.NaN;
  const syncData: Record<string, unknown> = {
    platforms: [{ name: job.legacyPlatformKey }],
    isAutoPublish: true,
    data: {
      title: job.title,
      content: job.content,
      tags: job.tags,
      ...(job.firstComment ? { firstComment: job.firstComment } : {}),
      ...(Number.isFinite(scheduledMs) && job.preferNativeSchedule ? { scheduledPublishTime: scheduledMs } : {}),
      ...(job.mediaUrls.length > 0 ? { imagePaths: job.mediaUrls } : {}),
    },
  };
  const outcome = await dispatchScheduledJobToExtension({
    platform: job.legacyPlatformKey,
    syncData,
    autoPublish: true,
  });
  if (outcome.ok) {
    return {
      outcome: job.preferNativeSchedule && job.scheduledAt ? "native_scheduled" : "succeeded",
      ...(outcome.taskId ? { remoteId: outcome.taskId } : {}),
      ...(outcome.url ? { remoteUrl: outcome.url } : {}),
      ...(job.preferNativeSchedule && job.scheduledAt ? { nativeScheduledFor: job.scheduledAt } : {}),
    };
  }
  return {
    outcome: "failed",
    errorCode: outcome.reason || "LOCAL_EXTENSION_DISPATCH_FAILED",
    errorMessage: outcome.error || "Local extension did not confirm publication.",
    retryable:
      outcome.reason !== "linkedin_dom_blocked_ban_protection" &&
      outcome.reason !== "meta_dom_blocked_ban_protection" &&
      outcome.targetStatus !== "needs_review",
  };
}

async function getCloudRunnerDaemonStatus() {
  const summary = await getCloudRunnerConfigSummary();
  const runtime = cloudRunnerClient?.getRuntimeStatus() ?? null;
  return {
    ...summary,
    running: cloudRunnerRunning && Boolean(cloudRunnerClient?.isRunning()),
    autoStarted: cloudRunnerAutoStarted,
    localExtensionOnline: activeSessions().length > 0,
    runtime,
    lastError: runtime?.lastError ?? cloudRunnerLastError,
  };
}

async function startCloudRunnerDaemon(opts?: { autoStart?: boolean }) {
  const cfg = await readCloudRunnerConfig();
  if (!cfg) {
    cloudRunnerRunning = false;
    return {
      started: false,
      reason: "CLOUD_RUNNER_NOT_PAIRED",
      status: await getCloudRunnerDaemonStatus(),
    };
  }
  if (cloudRunnerClient) {
    cloudRunnerClient.stop();
    cloudRunnerClient = null;
  }
  const client = new CloudPullClient({
    baseUrl: cfg.origin,
    bearerToken: cfg.apiKey,
    runnerId: cfg.runnerId,
    channels: cfg.channels,
    executeJob: executeLeasedCloudJob,
    onError: (err) => {
      cloudRunnerLastError = err.message;
    },
  });
  cloudRunnerClient = client;
  cloudRunnerRunning = true;
  cloudRunnerAutoStarted = Boolean(opts?.autoStart);
  cloudRunnerLastError = null;
  void client
    .start()
    .catch((err) => {
      cloudRunnerLastError = err instanceof Error ? err.message : String(err);
    })
    .finally(() => {
      if (cloudRunnerClient === client) {
        cloudRunnerRunning = false;
      }
    });
  return {
    started: true,
    status: await getCloudRunnerDaemonStatus(),
  };
}

async function stopCloudRunnerDaemon() {
  if (cloudRunnerClient) {
    cloudRunnerClient.stop();
    cloudRunnerClient = null;
  }
  cloudRunnerRunning = false;
  return {
    stopped: true,
    status: await getCloudRunnerDaemonStatus(),
  };
}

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
      if (val && typeof val === "object" && !Array.isArray(val)) {
        const normalizedVariant = await normalizeMediaPayloadObject(val as Record<string, unknown>);
        if (plat === "VIDEO_WEIXINCHANNEL" && typeof normalizedVariant.title === "string") {
          const fallbackText =
            typeof normalizedVariant.content === "string"
              ? normalizedVariant.content
              : typeof normalizedVariant.description === "string"
                ? normalizedVariant.description
                : "";
          normalizedVariant.title = sanitizeWeixinChannelShortTitle(normalizedVariant.title, {
            enforceMinLength: true,
            fallbackText,
          });
        }
        nextVariants[plat] = normalizedVariant;
      } else {
        nextVariants[plat] = val;
      }
    }
    out.variants = nextVariants;
  }
  const platformNames = Array.isArray(out.platforms)
    ? out.platforms
        .map((p) =>
          typeof p === "string" ? p : p && typeof p === "object" ? String((p as { name?: unknown }).name ?? "") : "",
        )
        .filter(Boolean)
    : [];
  if (
    platformNames.length === 1 &&
    platformNames[0] === "VIDEO_WEIXINCHANNEL" &&
    out.data &&
    typeof out.data === "object" &&
    !Array.isArray(out.data)
  ) {
    const payload = out.data as Record<string, unknown>;
    if (typeof payload.title === "string") {
      const fallbackText =
        typeof payload.content === "string"
          ? payload.content
          : typeof payload.description === "string"
            ? payload.description
            : "";
      out.data = {
        ...payload,
        title: sanitizeWeixinChannelShortTitle(payload.title, {
          enforceMinLength: true,
          fallbackText,
        }),
      };
    }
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
    .sort(
      (a, b) =>
        Number(isAutomationBrowserUserAgent(a.userAgent)) - Number(isAutomationBrowserUserAgent(b.userAgent)) ||
        compareSemver(b.version, a.version) ||
        b.lastContact - a.lastContact,
    );
}

function selectSession(targetExtensionId?: string, targetProfileId?: string): ExtensionSession | null {
  const live = activeSessions();
  const rawPid = targetProfileId ? sanitizeProfileId(targetProfileId) : undefined;
  const pid = rawPid && isLegacySyntheticBrowserSlot(rawPid) ? "profile-default" : rawPid;
  if (pid && pid !== "profile-default") {
    const exact = live.find((s) => s.profileId === pid && (!targetExtensionId || s.extensionId === targetExtensionId));
    if (exact) return exact;
    return null;
  }
  if (targetExtensionId) {
    return (
      live.find((s) => s.extensionId === targetExtensionId && s.profileId === "profile-default") ??
      live.find((s) => s.extensionId === targetExtensionId) ??
      null
    );
  }
  return live.find((s) => s.profileId === "profile-default") ?? live[0] ?? null;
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
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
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
  if (!envPort || envPort === DEFAULT_PORT || Boolean(process.env.POSTPILOT_HOME?.trim())) {
    await writeFile(
      CONFIG_PATH,
      JSON.stringify({ token: clientToken, port, createdAt: new Date().toISOString() }, null, 2),
      { mode: 0o600 },
    );
    await chmod(CONFIG_PATH, 0o600);
  }
}

const EXTENSION_PROXY_ALLOWED_PATTERNS: readonly RegExp[] = [
  /^\/v1\/materials(?:\/pick-optimal|\/[A-Za-z0-9._-]+(?:\/(?:archive|use))?)?$/,
  /^\/v1\/media-library(?:\/(?:transfer|delete-by-filter|[A-Za-z0-9._-]+))?$/,
  /^\/v1\/brand-voice(?:\/presets(?:\/[A-Za-z0-9._-]+)?)?$/,
  /^\/v1\/style-memory(?:\/distill|\/[A-Za-z0-9._-]+)?$/,
  /^\/v1\/ai\/repurpose$/,
  /^\/v1\/limits\/intersect$/,
  /^\/v1\/calendar$/,
  /^\/v1\/queue\/(?:reschedule|update-published|recoverable-paused|status-mode)$/,
  /^\/v1\/analytics\/(?:snapshots|refresh)$/,
  /^\/v1\/official-apis\/health$/,
  /^\/v1\/platform-options\/(?:sources|values|create)$/,
  /^\/v1\/cloud-runner\/(?:config|status|start|stop)$/,
  /^\/v1\/residential-slots$/,
  /^\/v1\/routing\/preview$/,
  /^\/v1\/inbound-sync(?:\/(?:status|config|rules(?:\/[A-Za-z0-9._-]+)?|poll|shortcut-blueprint|audit|inbox(?:\/[A-Za-z0-9._-]+(?:\/(?:approve|digest|reject|cancel))?)?))?$/,
  /^\/v1\/ingest\/capture$/,
];

function authorized(req: IncomingMessage): boolean {
  const header = req.headers.authorization;
  return typeof header === "string" && header.startsWith("Bearer ") && header.slice(7) === clientToken;
}

function authorizedOrPairedExtension(req: IncomingMessage, url: URL, path: string): boolean {
  if (authorized(req)) return true;
  if (!EXTENSION_PROXY_ALLOWED_PATTERNS.some((pattern) => pattern.test(path))) return false;
  const header = req.headers.authorization;
  const bearerKey = typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const queryKey = (url.searchParams.get("key") || "").trim();
  const session = (bearerKey ? findSessionByKey(bearerKey) : null) ?? (queryKey ? findSessionByKey(queryKey) : null);
  if (!session) return false;
  session.lastContact = Date.now();
  return true;
}

function dispatch(session: ExtensionSession, command: ExtensionCommand): void {
  console.log(
    `[bridge] dispatch ${command.action} ${command.id} -> ${session.extensionId}[${session.profileId}]@${session.version}`,
  );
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
  targetProfileId?: string,
): Promise<unknown> {
  const session = selectSession(targetExtensionId, targetProfileId);
  if (!session) return Promise.reject(new Error("EXTENSION_NOT_CONNECTED"));
  const id = randomUUID();
  return new Promise((resolvePromise, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      console.error(`[bridge] timeout ${action} ${id}`);
      reject(new Error("EXTENSION_TIMEOUT"));
    }, timeoutMs);
    pending.set(id, { action, payload, resolve: resolvePromise, reject, timer });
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
  const targetProfile = url.searchParams.get("profileId") || undefined;

  // Lightweight local profile bootstrap page so a newly launched isolated browser space
  // lets its PostPilot extension claim profileId/profileLabel and immediately redirects to login.
  if (req.method === "GET" && path === "/v1/profile-boot") {
    const token = url.searchParams.get("token") || "";
    const boot = accountsRegistry.consumeBootToken(token);
    const targetUrl = boot?.targetUrl || url.searchParams.get("target") || "https://www.google.com/";
    const safeTarget = /^https?:\/\//i.test(targetUrl) ? targetUrl : "https://www.google.com/";
    const safeLabel = (boot?.profileLabel || url.searchParams.get("label") || "新账号空间")
      .replace(/[<>&"']/g, "")
      .slice(0, 48);
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="refresh" content="1;url=${safeTarget.replace(/"/g, "&quot;")}" />
  <title>PostPilot · ${safeLabel}</title>
  <style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:grid;place-items:center;min-height:100dvh;margin:0;color:#111;background:#fafafa}.card{max-width:420px;padding:24px;border:1px solid #e5e5e5;border-radius:12px;background:#fff}a{color:#0b66c3}</style>
</head>
<body>
  <div class="card">
    <h1 style="font-size:18px;margin:0 0 8px">正在进入「${safeLabel}」</h1>
    <p style="font-size:14px;color:#555;margin:0 0 12px">已为该账号创建独立隔离浏览器空间，登录完成后 PostPilot 将自动识别并同步账号状态。</p>
    <p style="font-size:13px;margin:0"><a href="${safeTarget.replace(/"/g, "&quot;")}">立即前往平台登录页 ↗</a></p>
  </div>
</body>
</html>`);
    return;
  }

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
      version: SERVICE_VERSION,
      extensionConnected: live.length > 0,
      extensionId: primary?.extensionId ?? null,
      extensionVersion: primary?.version ?? null,
      connectedExtensions: live.map((s) => ({
        extensionId: s.extensionId,
        instanceId: s.instanceId,
        profileId: s.profileId,
        profileLabel: s.profileLabel,
        version: s.version,
        userAgent: s.userAgent,
        engineCapabilities: s.engineCapabilities,
        lastContact: s.lastContact,
      })),
      engines: [
        TOP18_ENGINE_CAPABILITY,
        "dom-recipe",
        "biliup",
        "cdp",
        "wechat-mp-api",
        "wecom-moments-api",
        "official-apis",
        "hybrid-router",
        "cloud-residential-hybrid",
        "autonomous-drip-scheduler",
        "inbound-auto-sync",
      ],
      coreChannelCount: listCoreChannelIds().length,
      coreChannels: listCoreChannelIds(),
      longTailEnabled: isLongTailEnabled(),
      cloudRunner: await getCloudRunnerDaemonStatus(),
      driftBreaker: driftBreaker.snapshot(),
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
    const instanceId =
      typeof body.instanceId === "string" && body.instanceId.trim() ? body.instanceId.trim().slice(0, 128) : extId;
    const requestedProfileId =
      typeof body.profileId === "string" && body.profileId.trim() ? body.profileId : "profile-default";
    const requestedProfileLabel =
      typeof body.profileLabel === "string" && body.profileLabel.trim()
        ? body.profileLabel.trim().slice(0, 48)
        : undefined;
    const userAgent = typeof body.userAgent === "string" ? body.userAgent : "";
    const keyTag = bridgeKeyTag(body.key);
    const slot = await accountsRegistry.resolveBrowserProfileSlot({
      requestedProfileId,
      requestedProfileLabel,
      bridgeKeyTag: keyTag,
      userAgent,
    });
    const profileId = slot.profileId;
    const profileLabel = slot.profileLabel;
    const isAutomationUa = isAutomationBrowserUserAgent(userAgent);
    const version = typeof body.version === "string" && body.version ? body.version : "0.3.0";
    const now = Date.now();
    const activeLease = profileInstanceLeases.get(profileId);
    const sameExtNewerVersion =
      Boolean(activeLease) && activeLease?.extensionId === extId && compareSemver(version, activeLease.version) > 0;
    const sameExtSameSecretIdleReload =
      Boolean(activeLease) &&
      activeLease?.extensionId === extId &&
      activeLease?.keyTag === keyTag &&
      !hasActivePollSessionForLease(profileId, activeLease.instanceId);
    const canPreemptLease = sameExtNewerVersion || sameExtSameSecretIdleReload;
    if (
      !isAutomationUa &&
      activeLease &&
      now - activeLease.lastSeenAt < INSTANCE_LEASE_TTL_MS &&
      activeLease.instanceId !== instanceId &&
      !canPreemptLease
    ) {
      const cooldownKey = `${profileId}:${instanceId}`;
      const lastLoggedAt = conflictLogCooldown.get(cooldownKey) ?? 0;
      if (now - lastLoggedAt >= 30 * 60_000) {
        conflictLogCooldown.set(cooldownKey, now);
        console.error(
          `[bridge][ALERT] INSTANCE_CONFLICT profile=${profileId} holder=${activeLease.instanceId}@${activeLease.version} intruder=${instanceId}@${version}`,
        );
      }
      json(res, 409, {
        ok: false,
        error: {
          code: "INSTANCE_CONFLICT",
          message: `Profile "${profileId}" is already leased by another extension instance (${activeLease.instanceId}).`,
          profileId,
          activeInstanceId: activeLease.instanceId,
          retryAfterMs: 30_000,
        },
      });
      return;
    }
    if (!isAutomationUa) {
      if (canPreemptLease && activeLease && activeLease.instanceId !== instanceId) {
        console.log(
          `[bridge] lease preempted (${sameExtNewerVersion ? "newer_version" : "same_profile_reload"}) profile=${profileId} old=${activeLease.instanceId}@${activeLease.version} new=${instanceId}@${version}`,
        );
        for (const [sk, sess] of sessions) {
          if (
            sess.profileId === profileId &&
            sess.extensionId === extId &&
            sess.instanceId === activeLease.instanceId
          ) {
            sessions.delete(sk);
          }
        }
      }
      profileInstanceLeases.set(profileId, { instanceId, extensionId: extId, version, keyTag, lastSeenAt: now });
    }
    const sessionKey = isAutomationUa ? `${extId}::automation::${keyTag}` : `${extId}::${profileId}`;
    const engineCapabilities = Array.isArray(body.engineCapabilities)
      ? body.engineCapabilities.filter((v): v is string => typeof v === "string")
      : ["dom-legacy"];

    const existingByKey = findSessionByKey(body.key);
    if (existingByKey && existingByKey.sessionKey !== sessionKey) {
      sessions.delete(existingByKey.sessionKey);
    }
    const existing = sessions.get(sessionKey);
    const shouldLog =
      !existing ||
      existing.key !== body.key ||
      existing.version !== version ||
      now - existing.lastContact > HEARTBEAT_TTL_MS;
    if (existing) {
      existing.key = body.key;
      existing.instanceId = instanceId;
      existing.profileLabel = profileLabel;
      existing.userAgent = userAgent;
      existing.version = version;
      existing.engineCapabilities = engineCapabilities;
      existing.lastContact = now;
    } else {
      sessions.set(sessionKey, {
        sessionKey,
        key: body.key,
        extensionId: extId,
        instanceId,
        profileId,
        profileLabel,
        userAgent,
        version,
        engineCapabilities,
        lastContact: now,
        pollWaiter: null,
        queued: [],
      });
    }
    void accountsRegistry.registerProfilePresence(profileId, profileLabel, slot.isDefault, keyTag, userAgent);
    if (shouldLog) {
      console.log(
        `[bridge] extension hello ${extId}[${profileId}]@${version} id=${instanceId} ua=${userAgent.match(/Chrome\/[\d.]+/)?.[0] || "unknown"}`,
      );
    }
    json(res, 200, { ok: true, extensionId: extId, profileId, profileLabel, version });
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
    if (!isAutomationBrowserUserAgent(session.userAgent)) {
      profileInstanceLeases.set(session.profileId, {
        instanceId: session.instanceId,
        extensionId: session.extensionId,
        version: session.version,
        keyTag: bridgeKeyTag(session.key),
        lastSeenAt: session.lastContact,
      });
    }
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
      const cleanup = () => {
        if (session.pollWaiter === resolvePromise) {
          session.pollWaiter = null;
          resolvePromise(null);
        }
      };
      req.once("close", cleanup);
      setTimeout(() => {
        req.off("close", cleanup);
        cleanup();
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
    if (!isAutomationBrowserUserAgent(session.userAgent)) {
      profileInstanceLeases.set(session.profileId, {
        instanceId: session.instanceId,
        extensionId: session.extensionId,
        version: session.version,
        keyTag: bridgeKeyTag(session.key),
        lastSeenAt: session.lastContact,
      });
    }
    if (typeof body.id !== "string") {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "Missing command id." } });
      return;
    }
    const entry = pending.get(body.id);
    if (body.ok === true) {
      recordExtensionResultPublishEcho(body.result, body.id, entry);
    }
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
    if (action === "heal") {
      const result = await runSmartQueueHeal({
        intervalMinutes: typeof body.intervalMinutes === "number" ? body.intervalMinutes : undefined,
        restagedMedia:
          body.restagedMedia && typeof body.restagedMedia === "object" && !Array.isArray(body.restagedMedia)
            ? (body.restagedMedia as Record<string, Record<string, unknown>>)
            : undefined,
      });
      json(res, 200, { ok: true, result });
      return;
    }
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
    if (action === "update" && typeof body.jobId === "string" && body.jobId.trim()) {
      const rawPatch =
        body.patch && typeof body.patch === "object" && !Array.isArray(body.patch)
          ? (body.patch as Record<string, unknown>)
          : {};
      const result = await autonomousScheduler.updateJob(body.jobId.trim(), rawPatch as UpdateQueueJobPatch);
      json(res, result.updated ? 200 : 400, {
        ok: result.updated,
        result,
        ...(result.error ? { error: { code: result.error, message: result.error } } : {}),
      });
      return;
    }
    if (action === "cancel" || action === "cancel-batch") {
      const cancelFilter: CancelQueueJobsFilter = {
        ...(typeof body.jobId === "string" && body.jobId.trim() ? { jobId: body.jobId.trim() } : {}),
        ...(Array.isArray(body.jobIds)
          ? { jobIds: body.jobIds.filter((v): v is string => typeof v === "string" && v.trim().length > 0) }
          : {}),
        ...(typeof body.platform === "string" && body.platform.trim() ? { platform: body.platform.trim() } : {}),
        ...(typeof body.seriesId === "string" && body.seriesId.trim() ? { seriesId: body.seriesId.trim() } : {}),
        ...(body.status === "pending" ||
        body.status === "waiting_quota_window" ||
        body.status === "paused_human_action" ||
        body.status === "failed" ||
        body.status === "all_active"
          ? { status: body.status }
          : {}),
      };
      const result = await autonomousScheduler.cancelJobs(cancelFilter);
      json(res, 200, { ok: true, result });
      return;
    }
    if (action === "purge-history") {
      const purgeFilter: PurgeQueueHistoryFilter = {
        ...(Array.isArray(body.statuses)
          ? {
              statuses: body.statuses.filter(
                (s): s is "completed" | "cancelled" | "failed" =>
                  s === "completed" || s === "cancelled" || s === "failed",
              ),
            }
          : {}),
        ...(typeof body.platform === "string" && body.platform.trim() ? { platform: body.platform.trim() } : {}),
        ...(typeof body.seriesId === "string" && body.seriesId.trim() ? { seriesId: body.seriesId.trim() } : {}),
        ...(typeof body.jobId === "string" && body.jobId.trim() ? { jobId: body.jobId.trim() } : {}),
      };
      const result = await autonomousScheduler.purgeHistoryJobs(purgeFilter);
      json(res, 200, { ok: true, result });
      return;
    }
    if (action === "rebalance") {
      const result = await autonomousScheduler.rebalanceQueue({
        intervalMinutes: typeof body.intervalMinutes === "number" ? body.intervalMinutes : undefined,
      });
      void autonomousScheduler.tick().catch(() => undefined);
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

  if (req.method === "POST" && path === "/v1/extension/accounts-sync") {
    const body = await readBody(req);
    const session = typeof body.key === "string" ? findSessionByKey(body.key) : null;
    if (!session) {
      json(res, 401, { ok: false, error: { code: "UNAUTHORIZED", message: "Invalid extension key." } });
      return;
    }
    session.lastContact = Date.now();
    const probedAccounts =
      body.probedAccounts && typeof body.probedAccounts === "object" && !Array.isArray(body.probedAccounts)
        ? (body.probedAccounts as Record<string, ProbedAccountInput>)
        : {};
    const unconfirmedKeys = Array.isArray(body.unconfirmedKeys)
      ? body.unconfirmedKeys.filter((k): k is string => typeof k === "string")
      : [];
    const indeterminateKeys = Array.isArray(body.indeterminateKeys)
      ? body.indeterminateKeys.filter((k): k is string => typeof k === "string")
      : [];
    const bodyProfileId =
      typeof body.profileId === "string" && body.profileId.trim() ? sanitizeProfileId(body.profileId) : "";
    if (
      typeof body.profileLabel === "string" &&
      body.profileLabel.trim() &&
      (!bodyProfileId || bodyProfileId === session.profileId)
    ) {
      session.profileLabel = body.profileLabel.trim().slice(0, 48);
    }
    if (Object.keys(probedAccounts).length > 0 || unconfirmedKeys.length > 0 || indeterminateKeys.length > 0) {
      await accountsRegistry.syncProfileProbedAccounts({
        profileId: session.profileId,
        profileLabel: session.profileLabel,
        probedAccounts,
        unconfirmedKeys,
        indeterminateKeys,
        userAgent: session.userAgent,
      });
    }
    json(res, 200, { ok: true, result: await buildMergedAccountsResult() });
    return;
  }

  if (req.method === "POST" && path === "/v1/extension/accounts/open-profile") {
    const body = await readBody(req);
    const session = typeof body.key === "string" ? findSessionByKey(body.key) : null;
    if (!session) {
      json(res, 401, { ok: false, error: { code: "UNAUTHORIZED", message: "Invalid extension key." } });
      return;
    }
    session.lastContact = Date.now();
    const launched = await accountsRegistry.launchIsolatedProfileLogin({
      accountKey: typeof body.accountKey === "string" ? body.accountKey : "bilibili",
      mode: body.mode === "reauth" || body.mode === "isolated" ? body.mode : undefined,
      profileId: typeof body.profileId === "string" && body.profileId.trim() ? body.profileId : undefined,
      profileLabel: typeof body.profileLabel === "string" && body.profileLabel.trim() ? body.profileLabel : undefined,
      targetUrl: typeof body.targetUrl === "string" && body.targetUrl.trim() ? body.targetUrl : undefined,
      bridgePort: port,
      extensionDir: EXTENSION_BUILD_DIR,
    });
    json(res, launched.ok ? 200 : 503, {
      ok: launched.ok,
      result: launched,
      ...(launched.error ? { error: { code: launched.error, message: launched.error } } : {}),
    });
    return;
  }

  if (req.method === "POST" && path === "/v1/extension/accounts/remove") {
    const body = await readBody(req);
    const session = typeof body.key === "string" ? findSessionByKey(body.key) : null;
    if (!session) {
      json(res, 401, { ok: false, error: { code: "UNAUTHORIZED", message: "Invalid extension key." } });
      return;
    }
    session.lastContact = Date.now();
    const accountId = typeof body.accountId === "string" ? body.accountId.trim() : "";
    if (!accountId) {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "accountId is required." } });
      return;
    }
    let removed = await accountsRegistry.removeAccount(accountId);
    if (!removed && accountId.startsWith("weixin:api:")) {
      removed = await deleteLocalWeChatMpConfig(accountId);
    }
    json(res, 200, { ok: true, result: { removed, snapshot: await buildMergedAccountsResult() } });
    return;
  }

  if (req.method === "POST" && path === "/v1/extension/accounts/update") {
    const body = await readBody(req);
    const session = typeof body.key === "string" ? findSessionByKey(body.key) : null;
    if (!session) {
      json(res, 401, { ok: false, error: { code: "UNAUTHORIZED", message: "Invalid extension key." } });
      return;
    }
    session.lastContact = Date.now();
    const accountId = typeof body.accountId === "string" ? body.accountId.trim() : "";
    const profileId = typeof body.profileId === "string" ? body.profileId.trim() : "";
    const profileLabel = typeof body.profileLabel === "string" ? body.profileLabel.trim() : "";
    let updated = false;
    if (accountId && body.isDefaultForPlatform === true) {
      updated = (await accountsRegistry.setDefaultAccount(accountId)) || updated;
    }
    if (profileLabel) {
      let targetPid = profileId;
      if (!targetPid && accountId) {
        const acct = await accountsRegistry.findAccountById(accountId);
        if (acct) targetPid = acct.profileId;
      }
      if (targetPid) {
        const renamed = await accountsRegistry.renameProfile(targetPid, profileLabel);
        if (renamed) {
          updated = true;
          const cleanPid = sanitizeProfileId(targetPid);
          for (const live of sessions.values()) {
            if (sanitizeProfileId(live.profileId) === cleanPid) {
              live.profileLabel = profileLabel.slice(0, 40);
            }
          }
        }
      }
    }
    json(res, updated ? 200 : 400, {
      ok: updated,
      result: { updated, snapshot: await buildMergedAccountsResult() },
      ...(updated ? {} : { error: { code: "INVALID_INPUT", message: "No account or profile update applied." } }),
    });
    return;
  }

  if (req.method === "POST" && path === "/v1/extension/publish-profile") {
    const body = await readBody(req);
    const session = typeof body.key === "string" ? findSessionByKey(body.key) : null;
    if (!session) {
      json(res, 401, { ok: false, error: { code: "UNAUTHORIZED", message: "Invalid extension key." } });
      return;
    }
    session.lastContact = Date.now();
    const targetProfileId =
      typeof body.profileId === "string" && body.profileId.trim() ? sanitizeProfileId(body.profileId) : "";
    const data = body.data;
    if (!targetProfileId || !data || typeof data !== "object" || Array.isArray(data)) {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "profileId and data are required." } });
      return;
    }
    const alreadyForwarded =
      body.alreadyForwarded === true ||
      Boolean((data as { publication?: { bridge?: boolean } }).publication?.bridge === true && body.forwarded === true);
    if (isSelfProfileForwardLoop(session.profileId, targetProfileId, alreadyForwarded)) {
      const isSelfLoop = targetProfileId === sanitizeProfileId(session.profileId);
      json(res, 409, {
        ok: false,
        error: {
          code: isSelfLoop ? "SELF_PROFILE_FORWARD_LOOP" : "MAX_PROFILE_FORWARD_HOPS",
          message: isSelfLoop
            ? "Target profile matches current extension session; execute locally."
            : "Profile forwarding is limited to a single hop.",
        },
      });
      return;
    }
    await ensureProfileSessionOnline(targetProfileId);
    const normalizedData = await normalizeSyncDataForLocalMedia(data as Record<string, unknown>);
    const targetPlatforms = extractPlatformNamesFromSyncData(normalizedData);
    for (const plat of targetPlatforms) {
      const gate = assertPlatformAllowed(plat);
      if (!gate.allowed) {
        json(res, 403, {
          ok: false,
          error: {
            code: "PLATFORM_DOM_BLOCKED",
            message: `Browser DOM publish blocked for "${plat}" (${gate.reason || "ban_protection"}). Use Official OAuth API.`,
            platform: plat,
            reason: gate.reason,
          },
        });
        return;
      }
    }
    const primaryPlatform = targetPlatforms[0] || "";
    const leaseHolder = `publish-profile:${randomUUID()}`;
    if (primaryPlatform) {
      const lease = await acquirePlatformLeaseLock(primaryPlatform, leaseHolder);
      if (!lease.ok) {
        json(res, 409, {
          ok: false,
          error: {
            code: "PLATFORM_LEASE_CONFLICT",
            message: `Platform "${primaryPlatform}" is currently locked by ${lease.conflict.holder}.`,
            conflict: lease.conflict,
          },
        });
        return;
      }
    }
    try {
      const result = await callExtension(
        "publish",
        { data: normalizedData, forwarded: true },
        90_000,
        undefined,
        targetProfileId,
      );
      recordSyncDataPublishEcho(normalizedData, targetPlatforms, result, "extension_publish_profile");
      json(res, 200, { ok: true, result });
    } finally {
      if (primaryPlatform) await releasePlatformLeaseLock(leaseHolder);
    }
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
      const targetId =
        typeof body.accountId === "string" ? body.accountId : typeof body.appId === "string" ? body.appId : undefined;
      json(res, 200, { ok: true, result: { deleted: await deleteLocalWeChatMpConfig(targetId) } });
      return;
    }
    const saved = await saveLocalWeChatMpConfig({
      id: typeof body.id === "string" ? body.id : undefined,
      label: typeof body.label === "string" ? body.label : undefined,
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

  if (req.method === "POST" && path === "/v1/extension/inbound-capture") {
    const body = await readBody(req);
    const session = typeof body.key === "string" ? findSessionByKey(body.key) : null;
    if (!session) {
      json(res, 401, { ok: false, error: { code: "UNAUTHORIZED", message: "Invalid extension key." } });
      return;
    }
    session.lastContact = Date.now();
    const rawSource: Record<string, unknown> =
      body.post && typeof body.post === "object" && !Array.isArray(body.post)
        ? (body.post as Record<string, unknown>)
        : body;
    const {
      key: _strippedKey,
      imagePaths: _strippedImagePaths,
      videoPath: _strippedVideoPath,
      ...cleanRest
    } = rawSource;
    const cleanPayload: Record<string, unknown> = {
      ...cleanRest,
      sourceKind: "browser_passive",
    };
    if (cleanPayload.visibility !== undefined) {
      cleanPayload.visibility = sanitizeInboundVisibilityInput(cleanPayload.visibility) ?? "unknown";
    }

    if (
      isPassiveCaptureUrlDenied(cleanPayload.sourceUrl) ||
      isPassiveCaptureUrlDenied(body.sourceUrl) ||
      isPassiveCaptureOriginPlatformDenied(cleanPayload.originPlatform) ||
      isPassiveCaptureOriginPlatformDenied(body.originPlatform)
    ) {
      json(res, 403, {
        ok: false,
        error: {
          code: "PASSIVE_CAPTURE_HOST_DENIED",
          message:
            "Passive browser capture is strictly blocked for Meta (Facebook/Instagram/Threads) and LinkedIn to prevent account bans. Use official OAuth APIs instead.",
        },
      });
      return;
    }

    if (!inboundSync.getStatus().passiveBrowserCaptureEnabled) {
      json(res, 403, {
        ok: false,
        error: {
          code: "PASSIVE_CAPTURE_DISABLED",
          message: "Passive browser capture is disabled in Auto-Sync config.",
        },
      });
      return;
    }

    const normalized = await normalizeWebhookCapturePayload(cleanPayload as unknown as InboundCaptureWebhookPayload, {
      allowLocalFilePaths: false,
    });
    const result = await inboundSync.ingestPost(normalized.post, {
      ruleId: typeof body.ruleId === "string" ? body.ruleId : undefined,
      forceBypassDisabled: body.force === true,
      useAi: typeof body.useAi === "boolean" ? body.useAi : undefined,
    });
    json(res, 200, { ok: true, result });
    return;
  }

  if (req.method === "GET" && path === "/v1/extension/official-apis/config") {
    const key = url.searchParams.get("key") || "";
    const session = key ? findSessionByKey(key) : null;
    if (!session) {
      json(res, 401, { ok: false, error: { code: "UNAUTHORIZED", message: "Invalid extension key." } });
      return;
    }
    session.lastContact = Date.now();
    json(res, 200, { ok: true, result: await getLocalOfficialApiConfigSummary() });
    return;
  }

  if (req.method === "POST" && path === "/v1/extension/official-apis/config") {
    const body = await readBody(req);
    const session = typeof body.key === "string" ? findSessionByKey(body.key) : null;
    if (!session) {
      json(res, 401, { ok: false, error: { code: "UNAUTHORIZED", message: "Invalid extension key." } });
      return;
    }
    session.lastContact = Date.now();
    if (body.delete === true) {
      const targetKey =
        typeof body.id === "string" ? body.id : typeof body.provider === "string" ? body.provider : undefined;
      const deleted = await deleteLocalOfficialApiConfig(targetKey);
      json(res, 200, { ok: true, result: { deleted, summary: await getLocalOfficialApiConfigSummary() } });
      return;
    }
    const saved = await saveLocalOfficialApiConfig({
      id: typeof body.id === "string" ? body.id : undefined,
      provider: typeof body.provider === "string" ? body.provider : "",
      label: typeof body.label === "string" ? body.label : undefined,
      enabled: typeof body.enabled === "boolean" ? body.enabled : true,
      fallbackToBrowser: typeof body.fallbackToBrowser === "boolean" ? body.fallbackToBrowser : true,
      clientId: typeof body.clientId === "string" ? body.clientId : undefined,
      clientSecret: typeof body.clientSecret === "string" ? body.clientSecret : undefined,
      accessToken: typeof body.accessToken === "string" ? body.accessToken : undefined,
      refreshToken: typeof body.refreshToken === "string" ? body.refreshToken : undefined,
      tokenExpiresAtMs: typeof body.tokenExpiresAtMs === "number" ? body.tokenExpiresAtMs : undefined,
      authorUrn: typeof body.authorUrn === "string" ? body.authorUrn : undefined,
      openId: typeof body.openId === "string" ? body.openId : undefined,
      igUserId: typeof body.igUserId === "string" ? body.igUserId : undefined,
      threadsUserId: typeof body.threadsUserId === "string" ? body.threadsUserId : undefined,
      pageId: typeof body.pageId === "string" ? body.pageId : undefined,
      pageName: typeof body.pageName === "string" ? body.pageName : undefined,
      defaultBoardId:
        typeof body.defaultBoardId === "string"
          ? body.defaultBoardId
          : typeof body.boardId === "string"
            ? body.boardId
            : undefined,
      privacyStatus:
        body.privacyStatus === "public" || body.privacyStatus === "unlisted" || body.privacyStatus === "private"
          ? body.privacyStatus
          : undefined,
      verify: body.verify !== false,
    });
    json(res, 200, { ok: true, result: saved });
    return;
  }

  if (req.method === "POST" && path === "/v1/extension/dom-sentinel") {
    const body = await readBody(req);
    const session = typeof body.key === "string" ? findSessionByKey(body.key) : null;
    if (!session) {
      json(res, 401, { ok: false, error: { code: "UNAUTHORIZED", message: "Invalid extension key." } });
      return;
    }
    const rawSnap = (body.snapshot ?? null) as DomSentinelPublishSnapshot | null;
    if (!rawSnap || typeof rawSnap !== "object" || !rawSnap.platform) {
      json(res, 400, { ok: false, error: { code: "INVALID_SNAPSHOT", message: "snapshot.platform is required." } });
      return;
    }
    const ingested = await ingestDomSentinelSnapshot(rawSnap);
    if (rawSnap.outcome?.reason && REAUTH_REQUIRED_REASONS.has(rawSnap.outcome.reason)) {
      await accountsRegistry
        .markAccountNeedsReauth({ platform: rawSnap.platform, profileId: session.profileId })
        .catch(() => undefined);
    }
    json(res, 200, {
      ok: true,
      result: {
        platform: ingested.record.platform,
        status: ingested.record.status,
        domSignature: ingested.record.latestSignature,
        fastMatchCount: ingested.fastMatchCandidates.length,
      },
    });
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

  if (!authorizedOrPairedExtension(req, url, path)) {
    json(res, 401, { ok: false, error: { code: "UNAUTHORIZED", message: "Missing or invalid bearer token." } });
    return;
  }

  // ---- Clean-Room Creator Studio Endpoints: Materials, Media Library, Brand Voice, AI Repurpose, Calendar, Analytics ----
  if (req.method === "GET" && path === "/v1/materials") {
    const groupId = url.searchParams.get("groupId") || undefined;
    const rawStatus = url.searchParams.get("status");
    const status = rawStatus === "active" || rawStatus === "archived" ? rawStatus : undefined;
    const platform = url.searchParams.get("platform") || undefined;
    const rawCt = url.searchParams.get("contentType");
    const contentType =
      rawCt === "dynamic" || rawCt === "article" || rawCt === "video" || rawCt === "podcast" ? rawCt : undefined;
    const search = url.searchParams.get("search") || undefined;
    const items = listMaterialPacks({ groupId, status, platform, contentType, search });
    json(res, 200, {
      ok: true,
      result: {
        items,
        packs: items,
        groups: listMaterialGroups(),
        summary: getMaterialLibrarySummary(),
      },
    });
    return;
  }

  if (req.method === "POST" && path === "/v1/materials") {
    const body = await readBody(req);
    if (body.action === "create_group") {
      const group = createMaterialGroup({
        name: typeof body.name === "string" ? body.name : "",
        description: typeof body.description === "string" ? body.description : undefined,
        brandGroupId: typeof body.brandGroupId === "string" ? body.brandGroupId : undefined,
        defaultVoicePresetId: typeof body.defaultVoicePresetId === "string" ? body.defaultVoicePresetId : undefined,
        defaultPlatforms: Array.isArray(body.defaultPlatforms) ? body.defaultPlatforms.map(String) : undefined,
      });
      json(res, 200, { ok: true, result: group });
      return;
    }
    const existingId = typeof body.id === "string" && body.id.trim() ? body.id.trim() : "";
    const contentType =
      body.contentType === "dynamic" ||
      body.contentType === "article" ||
      body.contentType === "video" ||
      body.contentType === "podcast"
        ? (body.contentType as MaterialContentType)
        : undefined;
    if (existingId && getMaterialPack(existingId)) {
      const updated = updateMaterialPack(existingId, {
        groupId: typeof body.groupId === "string" ? body.groupId : undefined,
        title: typeof body.title === "string" ? body.title : undefined,
        content: typeof body.content === "string" ? body.content : undefined,
        tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
        contentType,
        mediaIds: Array.isArray(body.mediaIds) ? body.mediaIds.map(String) : undefined,
        mediaPaths: Array.isArray(body.mediaPaths) ? body.mediaPaths.map(String) : undefined,
        coverPath: body.coverPath === null ? null : typeof body.coverPath === "string" ? body.coverPath : undefined,
        targetPlatforms: Array.isArray(body.targetPlatforms) ? body.targetPlatforms.map(String) : undefined,
        platformSettings:
          body.platformSettings && typeof body.platformSettings === "object" && !Array.isArray(body.platformSettings)
            ? (body.platformSettings as Record<string, Record<string, unknown>>)
            : undefined,
        firstComment:
          body.firstComment === null ? null : typeof body.firstComment === "string" ? body.firstComment : undefined,
        comments: Array.isArray(body.comments) ? (body.comments as Array<string | { content: string }>) : undefined,
        voicePresetId:
          body.voicePresetId === null ? null : typeof body.voicePresetId === "string" ? body.voicePresetId : undefined,
        maxUseCount: typeof body.maxUseCount === "number" ? body.maxUseCount : undefined,
        status: body.status === "active" || body.status === "archived" ? body.status : undefined,
      });
      json(res, 200, { ok: true, result: updated });
      return;
    }
    const created = createMaterialPack({
      groupId: typeof body.groupId === "string" ? body.groupId : undefined,
      title: typeof body.title === "string" ? body.title : "",
      content: typeof body.content === "string" ? body.content : "",
      tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
      contentType,
      mediaIds: Array.isArray(body.mediaIds) ? body.mediaIds.map(String) : undefined,
      mediaPaths: Array.isArray(body.mediaPaths) ? body.mediaPaths.map(String) : undefined,
      coverPath: typeof body.coverPath === "string" ? body.coverPath : undefined,
      targetPlatforms: Array.isArray(body.targetPlatforms) ? body.targetPlatforms.map(String) : undefined,
      platformSettings:
        body.platformSettings && typeof body.platformSettings === "object" && !Array.isArray(body.platformSettings)
          ? (body.platformSettings as Record<string, Record<string, unknown>>)
          : undefined,
      firstComment: typeof body.firstComment === "string" ? body.firstComment : undefined,
      comments: Array.isArray(body.comments) ? (body.comments as Array<string | { content: string }>) : undefined,
      voicePresetId: typeof body.voicePresetId === "string" ? body.voicePresetId : undefined,
      maxUseCount: typeof body.maxUseCount === "number" ? body.maxUseCount : undefined,
      status: body.status === "active" || body.status === "archived" ? body.status : undefined,
    });
    json(res, 200, { ok: true, result: created });
    return;
  }

  if (req.method === "POST" && path === "/v1/materials/pick-optimal") {
    const body = await readBody(req);
    const platform = typeof body.platform === "string" && body.platform.trim() ? body.platform.trim() : "DYNAMIC_X";
    const contentType =
      body.contentType === "dynamic" ||
      body.contentType === "article" ||
      body.contentType === "video" ||
      body.contentType === "podcast"
        ? (body.contentType as MaterialContentType)
        : undefined;
    const picked = pickOptimalMaterial({
      groupId: typeof body.groupId === "string" && body.groupId.trim() ? body.groupId.trim() : undefined,
      platform,
      contentType,
      excludeMaterialIds: Array.isArray(body.excludeMaterialIds) ? body.excludeMaterialIds.map(String) : undefined,
    });
    json(res, 200, { ok: true, result: picked });
    return;
  }

  const materialActionMatch = path.match(/^\/v1\/materials\/([^/]+)(?:\/(archive|use))?$/u);
  if (materialActionMatch) {
    const materialId = decodeURIComponent(materialActionMatch[1]);
    const subAction = materialActionMatch[2];
    if (req.method === "DELETE" && !subAction) {
      json(res, 200, { ok: true, result: deleteMaterialPack(materialId) });
      return;
    }
    if (req.method === "POST" && subAction === "archive") {
      const body = await readBody(req);
      const nextStatus = body.status === "active" ? "active" : "archived";
      json(res, 200, { ok: true, result: updateMaterialPack(materialId, { status: nextStatus }) });
      return;
    }
    if (req.method === "POST" && subAction === "use") {
      json(res, 200, { ok: true, result: recordMaterialUse(materialId) });
      return;
    }
  }

  if (req.method === "GET" && path === "/v1/media-library") {
    const groupId = url.searchParams.get("groupId") || undefined;
    const rawKind = url.searchParams.get("kind") || url.searchParams.get("type");
    const kind =
      rawKind === "image" || rawKind === "video" || rawKind === "audio" ? (rawKind as MediaAssetKind) : undefined;
    const favParam = url.searchParams.get("favorite");
    const favorite = favParam === "true" ? true : favParam === "false" ? false : undefined;
    const search = url.searchParams.get("search") || undefined;
    const items = listMediaAssets({ groupId, kind, favorite, search });
    json(res, 200, { ok: true, result: { items, assets: items, groups: listMediaGroups() } });
    return;
  }

  if (req.method === "POST" && path === "/v1/media-library") {
    const body = await readBody(req);
    if (body.action === "create_group") {
      const kind =
        body.kind === "image" || body.kind === "video" || body.kind === "audio" || body.kind === "mixed"
          ? body.kind
          : "mixed";
      json(res, 200, {
        ok: true,
        result: createMediaGroup({
          name: typeof body.name === "string" ? body.name : "",
          description: typeof body.description === "string" ? body.description : undefined,
          kind,
        }),
      });
      return;
    }
    if (body.action === "transfer") {
      const mode = body.mode === "copy" ? "copy" : "move";
      json(res, 200, {
        ok: true,
        result: transferMediaAssets({
          assetIds: Array.isArray(body.assetIds) ? body.assetIds.map(String) : [],
          targetGroupId: typeof body.targetGroupId === "string" ? body.targetGroupId : "",
          mode,
        }),
      });
      return;
    }
    const filePath = typeof body.filePath === "string" ? body.filePath : typeof body.path === "string" ? body.path : "";
    const kind =
      body.kind === "image" || body.kind === "video" || body.kind === "audio"
        ? (body.kind as MediaAssetKind)
        : undefined;
    const added = await addMediaAsset({
      filePath,
      groupId: typeof body.groupId === "string" ? body.groupId : undefined,
      title: typeof body.title === "string" ? body.title : undefined,
      kind,
      tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
      favorite: typeof body.favorite === "boolean" ? body.favorite : undefined,
      coverPath: typeof body.coverPath === "string" ? body.coverPath : undefined,
      extractCover: typeof body.extractCover === "boolean" ? body.extractCover : undefined,
      coverTimeSec: typeof body.coverTimeSec === "number" ? body.coverTimeSec : undefined,
    });
    json(res, 200, { ok: true, result: added });
    return;
  }

  if (req.method === "POST" && path === "/v1/media-library/transfer") {
    const body = await readBody(req);
    json(res, 200, {
      ok: true,
      result: transferMediaAssets({
        assetIds: Array.isArray(body.assetIds) ? body.assetIds.map(String) : [],
        targetGroupId: typeof body.targetGroupId === "string" ? body.targetGroupId : "",
        mode: body.mode === "copy" ? "copy" : "move",
      }),
    });
    return;
  }

  if (req.method === "POST" && path === "/v1/media-library/delete-by-filter") {
    const body = await readBody(req);
    json(res, 200, {
      ok: true,
      result: deleteMediaAssetsByFilter({
        ids: Array.isArray(body.ids) ? body.ids.map(String) : undefined,
        groupId: typeof body.groupId === "string" ? body.groupId : undefined,
        kind:
          body.kind === "image" || body.kind === "video" || body.kind === "audio"
            ? (body.kind as MediaAssetKind)
            : undefined,
        tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
        favorite: typeof body.favorite === "boolean" ? body.favorite : undefined,
        unusedOnly: body.unusedOnly === true,
        search: typeof body.search === "string" ? body.search : undefined,
        all: body.all === true,
      }),
    });
    return;
  }

  const mediaLibIdMatch = path.match(/^\/v1\/media-library\/([^/]+)$/u);
  if (mediaLibIdMatch) {
    const assetId = decodeURIComponent(mediaLibIdMatch[1]);
    if (req.method === "PATCH") {
      const body = await readBody(req);
      const updated = updateMediaAsset(assetId, {
        title: typeof body.title === "string" ? body.title : undefined,
        groupId: typeof body.groupId === "string" ? body.groupId : undefined,
        tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
        favorite: typeof body.favorite === "boolean" ? body.favorite : undefined,
        coverPath: body.coverPath === null ? null : typeof body.coverPath === "string" ? body.coverPath : undefined,
      });
      json(res, 200, { ok: true, result: updated });
      return;
    }
    if (req.method === "DELETE") {
      json(res, 200, { ok: true, result: deleteMediaAssetsByFilter({ ids: [assetId] }) });
      return;
    }
  }

  if (req.method === "GET" && path === "/v1/brand-voice") {
    const groupId = url.searchParams.get("groupId") || undefined;
    const presets = listVoicePresets(groupId ? { groupId } : undefined);
    const rules = listStyleMemoryRules({ groupId, includeGlobal: true });
    json(res, 200, {
      ok: true,
      result: {
        presets,
        styleMemory: rules,
        rules,
        addendum: buildVoiceSystemAddendum({ groupId }),
      },
    });
    return;
  }

  if (req.method === "POST" && path === "/v1/brand-voice/presets") {
    const body = await readBody(req);
    const saved = upsertVoicePreset({
      id: typeof body.id === "string" ? body.id : undefined,
      name: typeof body.name === "string" ? body.name : "",
      groupId: typeof body.groupId === "string" ? body.groupId : undefined,
      isDefault: typeof body.isDefault === "boolean" ? body.isDefault : undefined,
      persona: typeof body.persona === "string" ? body.persona : undefined,
      tone: typeof body.tone === "string" ? body.tone : undefined,
      audience: typeof body.audience === "string" ? body.audience : undefined,
      forbiddenWords: Array.isArray(body.forbiddenWords) ? body.forbiddenWords.map(String) : undefined,
      defaultCta: typeof body.defaultCta === "string" ? body.defaultCta : undefined,
      defaultSignature: typeof body.defaultSignature === "string" ? body.defaultSignature : undefined,
      defaultFirstComment: typeof body.defaultFirstComment === "string" ? body.defaultFirstComment : undefined,
      hookTemplates: Array.isArray(body.hookTemplates) ? body.hookTemplates.map(String) : undefined,
      promptPresets: Array.isArray(body.promptPresets) ? (body.promptPresets as string[]) : undefined,
    });
    json(res, 200, { ok: true, result: saved });
    return;
  }

  const voicePresetDeleteMatch = path.match(/^\/v1\/brand-voice\/presets\/([^/]+)$/u);
  if (req.method === "DELETE" && voicePresetDeleteMatch) {
    json(res, 200, { ok: true, result: deleteVoicePreset(decodeURIComponent(voicePresetDeleteMatch[1])) });
    return;
  }

  if (req.method === "POST" && path === "/v1/style-memory") {
    const body = await readBody(req);
    const category =
      body.category === "tone" ||
      body.category === "structure" ||
      body.category === "visual" ||
      body.category === "cta" ||
      body.category === "formatting"
        ? (body.category as StyleMemoryCategory)
        : "tone";
    const created = createStyleMemoryRule({
      groupId: typeof body.groupId === "string" ? body.groupId : undefined,
      category,
      rule: typeof body.rule === "string" ? body.rule : "",
      enabled: typeof body.enabled === "boolean" ? body.enabled : true,
      source: body.source === "distilled" ? "distilled" : "manual",
    });
    json(res, 200, { ok: true, result: created });
    return;
  }

  if (req.method === "POST" && path === "/v1/style-memory/distill") {
    const body = await readBody(req);
    const groupId = typeof body.groupId === "string" && body.groupId.trim() ? body.groupId.trim() : undefined;
    let samples = Array.isArray(body.samples)
      ? (body.samples as Array<string | { title?: string; content: string; firstComment?: string }>)
      : [];
    if (samples.length === 0) {
      await autonomousScheduler.load();
      const jobs = await autonomousScheduler.listJobs({ groupId });
      samples = jobs
        .filter((j) => Boolean(j.content?.trim() || j.title?.trim()))
        .slice(0, 20)
        .map((j) => ({
          title: j.title,
          content: j.content,
          platform: j.platform,
          tags: j.tags,
          firstComment: j.firstComment,
        }));
    }
    const result = await distillStyleMemory(samples, {
      groupId,
      maxRules: typeof body.maxRules === "number" ? body.maxRules : undefined,
      persist: body.persist !== false,
      useLlm: body.useLlm !== false,
    });
    json(res, 200, { ok: true, result });
    return;
  }

  const styleMemoryIdMatch = path.match(/^\/v1\/style-memory\/([^/]+)$/u);
  if (styleMemoryIdMatch) {
    const ruleId = decodeURIComponent(styleMemoryIdMatch[1]);
    if (req.method === "PATCH") {
      const body = await readBody(req);
      const updated = updateStyleMemoryRule(ruleId, {
        groupId: body.groupId === null ? null : typeof body.groupId === "string" ? body.groupId : undefined,
        category:
          body.category === "tone" ||
          body.category === "structure" ||
          body.category === "visual" ||
          body.category === "cta" ||
          body.category === "formatting"
            ? (body.category as StyleMemoryCategory)
            : undefined,
        rule: typeof body.rule === "string" ? body.rule : undefined,
        enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
        extendTtlDays: typeof body.extendTtlDays === "number" ? body.extendTtlDays : undefined,
      });
      json(res, 200, { ok: true, result: updated });
      return;
    }
    if (req.method === "DELETE") {
      json(res, 200, { ok: true, result: deleteStyleMemoryRule(ruleId) });
      return;
    }
  }

  if (req.method === "POST" && path === "/v1/ai/repurpose") {
    const body = await readBody(req);
    const mode: RepurposeMode =
      body.mode === "adapt" ||
      body.mode === "repurpose" ||
      body.mode === "hooks" ||
      body.mode === "translate" ||
      body.mode === "plan_draft"
        ? body.mode
        : "adapt";
    const composedPrompt =
      typeof body.rawPrompt === "string" && body.rawPrompt.trim()
        ? body.rawPrompt.trim()
        : [
            typeof body.visualPrompt === "string" && body.visualPrompt.trim()
              ? `Visual: ${body.visualPrompt.trim()}`
              : "",
            typeof body.captionPrompt === "string" && body.captionPrompt.trim()
              ? `Caption: ${body.captionPrompt.trim()}`
              : "",
          ]
            .filter(Boolean)
            .join("\n") || undefined;
    const result = await repurposeWithAI({
      mode,
      title: typeof body.title === "string" ? body.title : undefined,
      content: typeof body.content === "string" ? body.content : "",
      tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
      platforms: Array.isArray(body.platforms) ? body.platforms.map(String) : undefined,
      kind:
        body.kind === "dynamic" || body.kind === "article" || body.kind === "video" || body.kind === "podcast"
          ? body.kind
          : undefined,
      targetLang: body.targetLang === "en" || body.targetLang === "zh" ? body.targetLang : undefined,
      groupId: typeof body.groupId === "string" ? body.groupId : undefined,
      voicePresetId:
        typeof body.voicePresetId === "string"
          ? body.voicePresetId
          : typeof body.presetId === "string"
            ? body.presetId
            : undefined,
      disableMemory: body.disableMemory === true,
      rawPrompt: composedPrompt,
      coverAspectRatio: typeof body.coverAspectRatio === "string" ? body.coverAspectRatio : undefined,
      coverTier:
        body.coverTier === "1K" || body.coverTier === "2K" || body.coverTier === "4K"
          ? (body.coverTier as CoverResolutionTier)
          : undefined,
      mediaMeta:
        body.mediaMeta && typeof body.mediaMeta === "object" && !Array.isArray(body.mediaMeta)
          ? (body.mediaMeta as MediaConstraintMeta)
          : undefined,
      sourceUrl: typeof body.sourceUrl === "string" ? body.sourceUrl : undefined,
      mediaPath: typeof body.mediaPath === "string" ? body.mediaPath : undefined,
      extractThumbnail: typeof body.extractThumbnail === "boolean" ? body.extractThumbnail : undefined,
      hookCount: typeof body.hookCount === "number" ? body.hookCount : undefined,
    });
    json(res, 200, { ok: true, result });
    return;
  }

  if (req.method === "POST" && path === "/v1/ai/subtitles") {
    const body = await readBody(req);
    const mediaPath =
      typeof body.mediaPath === "string" ? body.mediaPath : typeof body.path === "string" ? body.path : "";
    const result = await generateSrtSubtitles(mediaPath, {
      language: typeof body.language === "string" ? body.language : undefined,
      outputSrtPath: typeof body.outputSrtPath === "string" ? body.outputSrtPath : undefined,
      allowedRootDir: typeof body.allowedRootDir === "string" ? body.allowedRootDir : undefined,
    });
    json(res, 200, { ok: result.ok, result });
    return;
  }

  if (req.method === "POST" && path === "/v1/limits/intersect") {
    const body = await readBody(req);
    const platforms = Array.isArray(body.platforms) ? body.platforms.map(String) : [];
    const mediaMeta =
      body.mediaMeta && typeof body.mediaMeta === "object" && !Array.isArray(body.mediaMeta)
        ? (body.mediaMeta as MediaConstraintMeta)
        : undefined;
    json(res, 200, { ok: true, result: calcEffectiveLimitsDetailed(platforms, mediaMeta) });
    return;
  }

  if (req.method === "GET" && path === "/v1/llm/config") {
    json(res, 200, { ok: true, result: getLlmConfigSummary() });
    return;
  }

  if (req.method === "POST" && path === "/v1/llm/config") {
    const body = await readBody(req);
    if (body.delete === true) {
      clearLlmConfig();
      json(res, 200, { ok: true, result: getLlmConfigSummary() });
      return;
    }
    const summary = saveLlmConfig({
      baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : "",
      apiKey: typeof body.apiKey === "string" ? body.apiKey : "",
      model: typeof body.model === "string" ? body.model : "",
    });
    json(res, 200, { ok: true, result: summary });
    return;
  }

  if (req.method === "GET" && path === "/v1/calendar") {
    await autonomousScheduler.load();
    const now = new Date();
    const defaultStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
    const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const defaultEnd = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
    const startDate = url.searchParams.get("startDate") || defaultStart;
    const endDate = url.searchParams.get("endDate") || defaultEnd;
    const view = url.searchParams.get("view") === "week" ? "week" : "month";
    const groupId = url.searchParams.get("groupId") || undefined;
    const platform = url.searchParams.get("platform") || undefined;
    const tzRaw = url.searchParams.get("timezoneOffsetMinutes");
    const timezoneOffsetMinutes = tzRaw !== null && Number.isFinite(Number(tzRaw)) ? Number(tzRaw) : undefined;
    const jobs = await autonomousScheduler.listJobs();
    const calendar = buildCalendarView(jobs, {
      startDate,
      endDate,
      view,
      groupId,
      platform,
      timezoneOffsetMinutes,
    });
    json(res, 200, { ok: true, result: calendar });
    return;
  }

  if (req.method === "POST" && path === "/v1/queue/reschedule") {
    const body = await readBody(req);
    const jobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
    const scheduledAt =
      typeof body.scheduledAt === "string" || typeof body.scheduledAt === "number"
        ? body.scheduledAt
        : typeof body.scheduledPublishTime === "string" || typeof body.scheduledPublishTime === "number"
          ? body.scheduledPublishTime
          : "";
    if (!jobId || !scheduledAt) {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "jobId and scheduledAt are required." } });
      return;
    }
    const result = await autonomousScheduler.rescheduleJob(jobId, scheduledAt, {
      preserveTimeOfDay: body.preserveTimeOfDay === true,
    });
    json(res, result.updated ? 200 : 400, {
      ok: result.updated,
      result,
      ...(result.error ? { error: { code: result.error, message: result.messageEn || result.error } } : {}),
    });
    return;
  }

  if (req.method === "POST" && path === "/v1/queue/update-published") {
    const body = await readBody(req);
    const jobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
    if (!jobId) {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "jobId is required." } });
      return;
    }
    const result = await autonomousScheduler.updatePublishedJob(jobId, {
      ...(typeof body.title === "string" ? { title: body.title } : {}),
      ...(typeof body.content === "string" ? { content: body.content } : {}),
      ...(typeof body.description === "string" ? { description: body.description } : {}),
      ...(Array.isArray(body.tags) ? { tags: body.tags.map(String) } : {}),
      ...(typeof body.categoryId === "string" ? { categoryId: body.categoryId } : {}),
      ...(body.privacyStatus === "public" || body.privacyStatus === "unlisted" || body.privacyStatus === "private"
        ? { privacyStatus: body.privacyStatus }
        : {}),
      ...(typeof body.boardId === "string" ? { boardId: body.boardId } : {}),
      ...(typeof body.link === "string" ? { link: body.link } : {}),
      ...(typeof body.altText === "string" ? { altText: body.altText } : {}),
    });
    json(res, result.ok ? 200 : 400, {
      ok: result.ok,
      result,
      ...(result.error
        ? { error: { code: result.error, message: result.messageEn || result.errmsg || result.error } }
        : {}),
    });
    return;
  }

  if (req.method === "GET" && path === "/v1/queue/recoverable-paused") {
    const snapshot = await buildMergedAccountsResult();
    const onlinePlatforms = snapshot.records.filter((r) => r.state === "connected").map((r) => r.accountKey);
    const result = await autonomousScheduler.getRecoverablePausedSummary(onlinePlatforms);
    json(res, 200, { ok: true, result });
    return;
  }

  if (req.method === "GET" && path === "/v1/analytics/snapshots") {
    const platform = url.searchParams.get("platform") || undefined;
    const accountKey = url.searchParams.get("accountKey") || url.searchParams.get("accountId") || undefined;
    const workId = url.searchParams.get("workId") || undefined;
    const jobId = url.searchParams.get("jobId") || undefined;
    const groupId = url.searchParams.get("groupId") || undefined;
    const daysRaw = Number(url.searchParams.get("days") || 30);
    const days = Number.isFinite(daysRaw) && daysRaw > 0 ? daysRaw : 30;
    const accounts = getAccountMetricsSummary({ accountKey, platform, groupId, days });
    const works = getWorkMetricsSummary({ workId, jobId, accountKey, platform, groupId, days });
    json(res, 200, { ok: true, result: { accounts, works } });
    return;
  }

  if (req.method === "POST" && path === "/v1/analytics/refresh") {
    const body = await readBody(req);
    const platform = typeof body.platform === "string" ? body.platform.trim() : "";
    if (!platform) {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "platform is required." } });
      return;
    }
    const accountId = typeof body.accountId === "string" && body.accountId.trim() ? body.accountId.trim() : undefined;
    const workId = typeof body.workId === "string" && body.workId.trim() ? body.workId.trim() : undefined;
    const jobId = typeof body.jobId === "string" && body.jobId.trim() ? body.jobId.trim() : undefined;
    const groupId = typeof body.groupId === "string" && body.groupId.trim() ? body.groupId.trim() : undefined;
    const force = body.force === true;
    const platformKey = resolvePlatformSettingsKey(platform);
    const accountKey = accountId || `${platformKey}:default`;
    const refreshKey = workId ? `work:${accountKey}:${workId}` : `acct:${accountKey}`;

    const refreshRes = await runDedupedRefresh(
      refreshKey,
      async () => {
        const metrics = await fetchOfficialMetrics({ platform, workId, accountId });
        if (!metrics.ok) {
          return { metrics, snapshot: null };
        }
        if (metrics.work && workId) {
          const snapshot = recordWorkSnapshot({
            workId,
            jobId,
            accountKey,
            platform,
            groupId,
            url: metrics.work.url,
            source: "official_api",
            views: metrics.work.views ?? metrics.work.impressions ?? 0,
            likes: metrics.work.likes ?? 0,
            comments: metrics.work.comments ?? 0,
            shares: metrics.work.shares ?? 0,
            favorites: metrics.work.saves,
            clickCount: metrics.work.clicks,
          });
          return { metrics, snapshot };
        }
        if (metrics.account) {
          const snapshot = recordAccountSnapshot({
            accountKey,
            platform,
            accountId,
            accountName: metrics.account.displayName || metrics.account.username,
            groupId,
            source: "official_api",
            followers: metrics.account.followers ?? 0,
            following: metrics.account.following,
            totalWorks: metrics.account.postsCount,
            totalViews: metrics.account.viewsTotal,
            totalLikes: metrics.account.likesTotal,
          });
          return { metrics, snapshot };
        }
        return { metrics, snapshot: null };
      },
      { accountKey, force },
    );

    json(res, 200, { ok: refreshRes.ok, result: refreshRes });
    return;
  }

  if (req.method === "GET" && path === "/v1/official-apis/health") {
    const provider = url.searchParams.get("provider") || undefined;
    const accountId = url.searchParams.get("accountId") || undefined;
    const probeRemote = url.searchParams.get("probeRemote") === "true";
    const health = await checkOfficialApiHealth({ provider, accountId, probeRemote });
    json(res, 200, { ok: true, result: health });
    return;
  }

  if (req.method === "GET" && path === "/v1/platform-options/sources") {
    const platform = url.searchParams.get("platform") || "";
    if (!platform.trim()) {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "platform query param is required." } });
      return;
    }
    json(res, 200, {
      ok: true,
      result: { platform: platform.trim(), sources: listDynamicOptionSources(platform.trim()) },
    });
    return;
  }

  if (req.method === "GET" && path === "/v1/platform-options/values") {
    const platform = url.searchParams.get("platform") || "";
    const source = url.searchParams.get("source") || "";
    if (!platform.trim() || !source.trim()) {
      json(res, 400, {
        ok: false,
        error: { code: "INVALID_INPUT", message: "platform and source query params are required." },
      });
      return;
    }
    const result = await getDynamicOptionValues(platform.trim(), source.trim(), {
      query: url.searchParams.get("query") || undefined,
      regionCode: url.searchParams.get("regionCode") || undefined,
      accountId: url.searchParams.get("accountId") || undefined,
      live: url.searchParams.get("live") === "true",
    });
    json(res, result.ok ? 200 : 400, { ok: result.ok, result });
    return;
  }

  if (req.method === "POST" && path === "/v1/platform-options/create") {
    const body = await readBody(req);
    const platform = typeof body.platform === "string" ? body.platform.trim() : "";
    const source = typeof body.source === "string" ? body.source.trim() : "";
    const payload =
      body.payload && typeof body.payload === "object" && !Array.isArray(body.payload)
        ? (body.payload as Record<string, unknown>)
        : {};
    if (!platform || !source) {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "platform and source are required." } });
      return;
    }
    const result = await createDynamicOptionValue(platform, source, payload, {
      accountId: typeof body.accountId === "string" ? body.accountId : undefined,
    });
    json(res, result.ok ? 200 : 400, { ok: result.ok, result });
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
    const groupId = url.searchParams.get("group") || url.searchParams.get("customer") || undefined;
    const startDate = url.searchParams.get("startDate") || undefined;
    const endDate = url.searchParams.get("endDate") || undefined;
    const jobs = await autonomousScheduler.listJobs({ status, platform, groupId, startDate, endDate });
    json(res, 200, { ok: true, result: { summary: autonomousScheduler.getSummary(), jobs } });
    return;
  }

  if (req.method === "GET" && path === "/v1/queue/find-slot") {
    const platform = url.searchParams.get("platform") || url.searchParams.get("id") || "";
    if (!platform.trim()) {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "platform is required." } });
      return;
    }
    const accountId = url.searchParams.get("accountId") || undefined;
    const intervalRaw = Number(url.searchParams.get("intervalMinutes") || 60);
    const useOptimalWindow =
      url.searchParams.get("optimal") === "1" ||
      url.searchParams.get("optimal") === "true" ||
      url.searchParams.get("useOptimalWindow") === "1" ||
      url.searchParams.get("useOptimalWindow") === "true";
    const contentType = url.searchParams.get("contentType") || undefined;
    const tzOffsetParam = url.searchParams.get("tzOffset");
    const tzOffsetRaw = tzOffsetParam !== null && tzOffsetParam !== "" ? Number(tzOffsetParam) : undefined;
    const result = await autonomousScheduler.findNextFreeSlot(
      platform.trim(),
      accountId,
      Number.isFinite(intervalRaw) && intervalRaw >= 1 ? intervalRaw : 60,
      {
        useOptimalWindow,
        ...(contentType ? { contentType } : {}),
        ...(typeof tzOffsetRaw === "number" && Number.isFinite(tzOffsetRaw)
          ? { timezoneOffsetMinutes: tzOffsetRaw }
          : {}),
      },
    );
    json(res, 200, { ok: true, result });
    return;
  }

  if (req.method === "GET" && path === "/v1/queue/optimal-windows") {
    const platform = url.searchParams.get("platform") || "";
    const contentType = url.searchParams.get("contentType") || undefined;
    if (platform.trim()) {
      const profile = getPlatformOptimalScheduleProfile(platform.trim());
      const next = findNextOptimalWindowMs({
        platform: platform.trim(),
        contentType,
      });
      json(res, 200, { ok: true, result: { profile, next } });
      return;
    }
    const matrix = listOptimalScheduleMatrix();
    json(res, 200, { ok: true, result: { count: matrix.length, profiles: matrix } });
    return;
  }

  if ((req.method === "POST" || req.method === "PUT") && path === "/v1/queue/status-mode") {
    const body = await readBody(req);
    const jobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
    const rawStatus = body.status ?? body.mode;
    const nextStatus = rawStatus === "draft" || rawStatus === "schedule" ? rawStatus : null;
    if (!jobId || !nextStatus) {
      json(res, 400, {
        ok: false,
        error: { code: "INVALID_INPUT", message: 'jobId and status ("draft" | "schedule") are required.' },
      });
      return;
    }
    const result = await autonomousScheduler.setJobScheduleMode(jobId, nextStatus);
    if (result.updated && nextStatus === "schedule") {
      void autonomousScheduler.tick().catch(() => undefined);
    }
    json(res, result.updated ? 200 : 400, {
      ok: result.updated,
      result,
      ...(result.error ? { error: { code: result.error, message: result.error } } : {}),
    });
    return;
  }

  if ((req.method === "PUT" || req.method === "POST") && path === "/v1/queue/settings") {
    const body = await readBody(req);
    const jobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
    const settings =
      body.settings && typeof body.settings === "object" && !Array.isArray(body.settings)
        ? (body.settings as Record<string, unknown>)
        : null;
    if (!jobId || !settings) {
      json(res, 400, {
        ok: false,
        error: { code: "INVALID_INPUT", message: "jobId and settings object are required." },
      });
      return;
    }
    const result = await autonomousScheduler.patchJobSettings(jobId, settings);
    json(res, result.updated ? 200 : 400, {
      ok: result.updated,
      result,
      ...(result.error ? { error: { code: result.error, message: result.error } } : {}),
    });
    return;
  }

  if ((req.method === "POST" || req.method === "PUT") && path === "/v1/queue/attachments") {
    const body = await readBody(req);
    const jobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
    const mediaPaths = Array.isArray(body.mediaPaths) ? body.mediaPaths.map(String) : null;
    if (!jobId || !mediaPaths) {
      json(res, 400, {
        ok: false,
        error: { code: "INVALID_INPUT", message: "jobId and mediaPaths array are required." },
      });
      return;
    }
    const result = await autonomousScheduler.replaceJobAttachments(jobId, mediaPaths);
    json(res, result.updated ? 200 : 400, {
      ok: result.updated,
      result,
      ...(result.error ? { error: { code: result.error, message: result.error } } : {}),
    });
    return;
  }

  if (req.method === "GET" && path === "/v1/queue/missing") {
    const jobId = url.searchParams.get("jobId") || undefined;
    const items = await autonomousScheduler.listMissingReleaseJobs(jobId);
    json(res, 200, { ok: true, result: { items, count: items.length } });
    return;
  }

  if ((req.method === "POST" || req.method === "PUT") && path === "/v1/queue/connect-release") {
    const body = await readBody(req);
    const jobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
    const releaseId = typeof body.releaseId === "string" ? body.releaseId.trim() : "";
    const postUrl = typeof body.url === "string" && body.url.trim() ? body.url.trim() : undefined;
    if (!jobId || !releaseId) {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "jobId and releaseId are required." } });
      return;
    }
    const result = await autonomousScheduler.connectJobRelease(jobId, { releaseId, url: postUrl });
    if (result.connected && result.rearmedComments > 0) {
      void autonomousScheduler.tick().catch(() => undefined);
    }
    json(res, result.connected ? 200 : 400, {
      ok: result.connected,
      result,
      ...(result.error ? { error: { code: result.error, message: result.error } } : {}),
    });
    return;
  }

  if (req.method === "GET" && path === "/v1/platform-settings") {
    const rawId = url.searchParams.get("id") || url.searchParams.get("platform") || "";
    if (!rawId.trim()) {
      json(res, 200, { ok: true, result: { platforms: listPlatformIntegrationSettings() } });
      return;
    }
    const acct = await accountsRegistry.findAccountById(rawId.trim());
    const target = acct ? acct.accountKey : rawId.trim();
    json(res, 200, {
      ok: true,
      result: {
        ...getPlatformIntegrationSettings(target),
        ...(acct ? { accountId: acct.id, accountName: acct.username, groupId: acct.groupId ?? null } : {}),
      },
    });
    return;
  }

  if (req.method === "POST" && path === "/v1/platform-trigger") {
    const body = await readBody(req);
    const rawId =
      (typeof body.id === "string" && body.id.trim()) ||
      (typeof body.platform === "string" && body.platform.trim()) ||
      "";
    const method = typeof body.method === "string" ? body.method.trim() : "";
    const data =
      body.data && typeof body.data === "object" && !Array.isArray(body.data)
        ? (body.data as Record<string, unknown>)
        : {};
    if (!rawId || !method) {
      json(res, 400, {
        ok: false,
        error: { code: "INVALID_INPUT", message: "id (or platform) and method are required." },
      });
      return;
    }
    const acct = await accountsRegistry.findAccountById(rawId);
    const result = await triggerPlatformIntegrationTool(acct ? acct.accountKey : rawId, method, data, {
      findNextFreeSlot: (plat, acctId, iv) => autonomousScheduler.findNextFreeSlot(plat, acctId ?? acct?.id, iv),
    });
    json(res, 200, { ok: true, result });
    return;
  }

  if (req.method === "GET" && path === "/v1/analytics/platform") {
    const rawId = url.searchParams.get("id") || url.searchParams.get("platform") || "";
    const days = Number(url.searchParams.get("days") || 7);
    if (!rawId.trim()) {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "id or platform is required." } });
      return;
    }
    json(res, 200, { ok: true, result: await autonomousScheduler.getPlatformAnalytics(rawId.trim(), days) });
    return;
  }

  if (req.method === "GET" && path === "/v1/analytics/post") {
    const jobId = url.searchParams.get("id") || url.searchParams.get("jobId") || "";
    const days = Number(url.searchParams.get("days") || 7);
    if (!jobId.trim()) {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "id (jobId) is required." } });
      return;
    }
    json(res, 200, { ok: true, result: await autonomousScheduler.getPostAnalytics(jobId.trim(), days) });
    return;
  }

  if (req.method === "POST" && path === "/v1/evergreen/check") {
    const body = await readBody(req);
    const contentKey = typeof body.contentKey === "string" ? body.contentKey.trim() : "";
    const platform = typeof body.platform === "string" ? body.platform.trim() : "";
    if (!contentKey || !platform) {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "contentKey and platform are required." } });
      return;
    }
    const result = await checkEvergreenEligibility({
      contentKey,
      platform,
      minCooldownDays: typeof body.minCooldownDays === "number" ? body.minCooldownDays : 30,
    });
    json(res, 200, { ok: true, result });
    return;
  }

  if (req.method === "POST" && path === "/v1/evergreen/record") {
    const body = await readBody(req);
    const contentKey = typeof body.contentKey === "string" ? body.contentKey.trim() : "";
    const platform = typeof body.platform === "string" ? body.platform.trim() : "";
    if (!contentKey || !platform) {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "contentKey and platform are required." } });
      return;
    }
    const result = await recordEvergreenDispatch({
      contentKey,
      platform,
      jobId: typeof body.jobId === "string" ? body.jobId : undefined,
      url: typeof body.url === "string" ? body.url : undefined,
      title: typeof body.title === "string" ? body.title : undefined,
    });
    json(res, 200, { ok: true, result });
    return;
  }

  if (req.method === "GET" && path === "/v1/evergreen/history") {
    const platform = url.searchParams.get("platform") || undefined;
    const contentKey = url.searchParams.get("contentKey") || undefined;
    const entries = await listEvergreenHistory({ platform, contentKey });
    json(res, 200, { ok: true, result: { entries, count: entries.length } });
    return;
  }

  if (req.method === "GET" && path === "/v1/groups") {
    const groups = await accountsRegistry.listAccountGroups();
    json(res, 200, { ok: true, result: { groups } });
    return;
  }

  if (req.method === "POST" && path === "/v1/accounts/group") {
    const body = await readBody(req);
    const accountId = typeof body.accountId === "string" ? body.accountId.trim() : "";
    if (!accountId) {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "accountId is required." } });
      return;
    }
    const groupId = body.groupId === null ? null : typeof body.groupId === "string" ? body.groupId : null;
    const groupName = typeof body.groupName === "string" ? body.groupName : undefined;
    const resGroup = await accountsRegistry.assignAccountGroup({ accountId, groupId, groupName });
    json(res, resGroup.updated ? 200 : 404, {
      ok: resGroup.updated,
      result: { ...resGroup, snapshot: await buildMergedAccountsResult() },
      ...(resGroup.updated ? {} : { error: { code: "ACCOUNT_NOT_FOUND", message: "Account not found." } }),
    });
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

  const queuePatchMatch = path.match(/^\/v1\/queue\/([^/]+)$/u);
  if ((req.method === "PATCH" && queuePatchMatch) || (req.method === "POST" && path === "/v1/queue/update")) {
    const body = await readBody(req);
    const jobId =
      req.method === "PATCH" && queuePatchMatch
        ? decodeURIComponent(queuePatchMatch[1])
        : typeof body.jobId === "string"
          ? body.jobId.trim()
          : "";
    if (!jobId) {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "jobId is required." } });
      return;
    }
    const patchSource =
      body.patch && typeof body.patch === "object" && !Array.isArray(body.patch)
        ? (body.patch as Record<string, unknown>)
        : body;
    const mediaPatch: Record<string, unknown> =
      patchSource.media && typeof patchSource.media === "object" && !Array.isArray(patchSource.media)
        ? { ...(patchSource.media as Record<string, unknown>) }
        : {};
    for (const field of ["videoPath", "coverPath", "verticalCoverPath", "horizontalCoverPath", "audioPath"] as const) {
      const fieldVal = patchSource[field];
      if (typeof fieldVal === "string" && fieldVal.trim()) {
        mediaPatch[field] = fieldVal;
      }
    }
    if (Array.isArray(patchSource.imagePaths)) {
      mediaPatch.imagePaths = patchSource.imagePaths;
    }
    const patch: UpdateQueueJobPatch = {
      ...(typeof patchSource.title === "string" ? { title: patchSource.title } : {}),
      ...(typeof patchSource.content === "string" ? { content: patchSource.content } : {}),
      ...(typeof patchSource.description === "string" ? { description: patchSource.description } : {}),
      ...(Array.isArray(patchSource.tags) ? { tags: patchSource.tags.map(String) } : {}),
      ...(typeof patchSource.category === "string" ? { category: patchSource.category } : {}),
      ...(typeof patchSource.accountId === "string" ? { accountId: patchSource.accountId } : {}),
      ...(typeof patchSource.accountName === "string" ? { accountName: patchSource.accountName } : {}),
      ...(typeof patchSource.profileId === "string" ? { profileId: patchSource.profileId } : {}),
      ...(typeof patchSource.firstComment === "string" ? { firstComment: patchSource.firstComment } : {}),
      ...(patchSource.scheduledPublishTime !== undefined
        ? { scheduledPublishTime: patchSource.scheduledPublishTime as string | number }
        : {}),
      ...(Object.keys(mediaPatch).length > 0 ? { media: mediaPatch } : {}),
      ...(patchSource.sourceMedia &&
      typeof patchSource.sourceMedia === "object" &&
      !Array.isArray(patchSource.sourceMedia)
        ? { sourceMedia: patchSource.sourceMedia as Partial<Record<string, unknown>> }
        : {}),
    };
    const result = await autonomousScheduler.updateJob(jobId, patch);
    json(res, result.updated ? 200 : 400, {
      ok: result.updated,
      result,
      ...(result.error ? { error: { code: result.error, message: result.error } } : {}),
    });
    return;
  }

  if (req.method === "POST" && path === "/v1/queue/cancel") {
    const body = await readBody(req);
    const filter: CancelQueueJobsFilter = {
      ...(typeof body.jobId === "string" && body.jobId.trim() ? { jobId: body.jobId.trim() } : {}),
      ...(Array.isArray(body.jobIds)
        ? { jobIds: body.jobIds.filter((v): v is string => typeof v === "string" && v.trim().length > 0) }
        : {}),
      ...(typeof body.platform === "string" && body.platform.trim() ? { platform: body.platform.trim() } : {}),
      ...(typeof body.seriesId === "string" && body.seriesId.trim() ? { seriesId: body.seriesId.trim() } : {}),
      ...(body.status === "pending" ||
      body.status === "waiting_quota_window" ||
      body.status === "paused_human_action" ||
      body.status === "failed" ||
      body.status === "all_active"
        ? { status: body.status }
        : {}),
    };
    if (!filter.jobId && !filter.jobIds?.length && !filter.platform && !filter.seriesId && !filter.status) {
      json(res, 400, {
        ok: false,
        error: { code: "INVALID_INPUT", message: "Provide jobId, jobIds, platform, seriesId, or status." },
      });
      return;
    }
    const result = await autonomousScheduler.cancelJobs(filter);
    json(res, 200, { ok: true, result });
    return;
  }

  if (
    (req.method === "POST" && path === "/v1/queue/purge") ||
    (req.method === "DELETE" && path === "/v1/queue/history")
  ) {
    const body = req.method === "POST" ? await readBody(req) : {};
    const filter: PurgeQueueHistoryFilter = {
      ...(Array.isArray(body.statuses)
        ? {
            statuses: body.statuses.filter(
              (s): s is "completed" | "cancelled" | "failed" =>
                s === "completed" || s === "cancelled" || s === "failed",
            ),
          }
        : {}),
      ...(typeof body.platform === "string" && body.platform.trim() ? { platform: body.platform.trim() } : {}),
      ...(typeof body.seriesId === "string" && body.seriesId.trim() ? { seriesId: body.seriesId.trim() } : {}),
      ...(typeof body.jobId === "string" && body.jobId.trim() ? { jobId: body.jobId.trim() } : {}),
    };
    const result = await autonomousScheduler.purgeHistoryJobs(filter);
    json(res, 200, { ok: true, result });
    return;
  }

  if (req.method === "GET" && path === "/v1/rate-limits") {
    json(res, 200, { ok: true, result: { policies: listPlatformRateLimits() } });
    return;
  }

  if (req.method === "POST" && path === "/v1/queue/rebalance") {
    const body = await readBody(req);
    const result = await autonomousScheduler.rebalanceQueue({
      intervalMinutes: typeof body.intervalMinutes === "number" ? body.intervalMinutes : undefined,
    });
    json(res, 200, { ok: true, result });
    return;
  }

  if (req.method === "POST" && path === "/v1/queue/heal") {
    const body = await readBody(req);
    const result = await runSmartQueueHeal({
      intervalMinutes: typeof body.intervalMinutes === "number" ? body.intervalMinutes : undefined,
      restagedMedia:
        body.restagedMedia && typeof body.restagedMedia === "object" && !Array.isArray(body.restagedMedia)
          ? (body.restagedMedia as Record<string, Record<string, unknown>>)
          : undefined,
    });
    json(res, 200, { ok: true, result });
    return;
  }

  if (req.method === "POST" && path === "/v1/workspace/ui") {
    const body = await readBody(req);
    const payload = {
      subAction:
        body.subAction === "open" || body.subAction === "inspect" || body.subAction === "trigger"
          ? body.subAction
          : "inspect",
      ...(typeof body.hash === "string" && body.hash.trim() ? { hash: body.hash.trim() } : {}),
      ...(typeof body.active === "boolean" ? { active: body.active } : {}),
      ...(typeof body.uiAction === "string" && body.uiAction.trim() ? { uiAction: body.uiAction.trim() } : {}),
      ...(typeof body.platform === "string" && body.platform.trim() ? { platform: body.platform.trim() } : {}),
      ...(typeof body.jobId === "string" && body.jobId.trim() ? { jobId: body.jobId.trim() } : {}),
    };
    const result = await callExtension("workspace.ui", payload, 65_000, targetExt, targetProfile);
    json(res, 200, { ok: true, result });
    return;
  }

  if (req.method === "POST" && path === "/v1/queue/tick") {
    const result = await autonomousScheduler.tick();
    json(res, 200, { ok: true, result: { ...result, summary: autonomousScheduler.getSummary() } });
    return;
  }

  if (req.method === "POST" && path === "/v1/extension/reload") {
    const live = activeSessions();
    if (!targetExt && !targetProfile && live.length > 1) {
      const settled = await Promise.allSettled(
        live.map((session) => callExtension("reload", {}, 5_000, session.extensionId, session.profileId)),
      );
      json(res, 200, {
        ok: true,
        result: {
          reloading: true,
          sessions: live.map((session, idx) => ({
            extensionId: session.extensionId,
            profileId: session.profileId,
            ok: settled[idx]?.status === "fulfilled",
          })),
        },
      });
      return;
    }
    json(res, 200, { ok: true, result: await callExtension("reload", {}, 5_000, targetExt, targetProfile) });
    return;
  }

  if (req.method === "GET" && path === "/v1/wechat-mp/config") {
    json(res, 200, { ok: true, result: await getLocalWeChatMpConfigSummary() });
    return;
  }

  if (req.method === "POST" && path === "/v1/wechat-mp/config") {
    const body = await readBody(req);
    const saved = await saveLocalWeChatMpConfig({
      id: typeof body.id === "string" ? body.id : undefined,
      label: typeof body.label === "string" ? body.label : undefined,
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
    const accountId = url.searchParams.get("accountId") || url.searchParams.get("appId") || undefined;
    json(res, 200, { ok: true, result: { deleted: await deleteLocalWeChatMpConfig(accountId) } });
    return;
  }

  if (req.method === "POST" && path === "/v1/wechat-mp/publish") {
    const body = await readBody(req);
    const receipt = await executeLocalWeChatMpPublish({
      accountId: typeof body.accountId === "string" ? body.accountId : undefined,
      appId: typeof body.appId === "string" ? body.appId : undefined,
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
    if (receipt.ok) {
      try {
        const mpTitle = typeof body.title === "string" ? body.title.trim() : "";
        const mpBody =
          typeof body.content === "string"
            ? body.content.trim()
            : typeof body.contentHtml === "string"
              ? body.contentHtml.trim()
              : "";
        const mpDigest = typeof body.digest === "string" ? body.digest.trim() : "";
        inboundSync.recordExternalPublishEcho({
          hop: 0,
          platform: "ARTICLE_WEIXIN",
          nativeWorkId: receipt.publishId || receipt.msgDataId || receipt.draftMediaId,
          sourceText: [mpTitle, mpBody || mpDigest].filter(Boolean).join("\n"),
          variantTexts: [mpTitle, mpBody, mpDigest].filter(Boolean),
          sourceClient: "direct_wechat_mp_api",
        });
      } catch {
        // Never disrupt direct WeChat MP publishing on echo ledger write failure.
      }
    }
    json(res, 200, { ok: true, result: receipt });
    return;
  }

  if (req.method === "GET" && path === "/v1/wecom-moments/config") {
    json(res, 200, { ok: true, result: await getLocalWeComMomentsConfigSummary() });
    return;
  }

  if (req.method === "POST" && path === "/v1/wecom-moments/config") {
    const body = await readBody(req);
    const saved = await saveLocalWeComMomentsConfig({
      mode: body.mode === "proxy" || body.mode === "ssh_bridge" ? body.mode : "direct",
      label: typeof body.label === "string" ? body.label : undefined,
      corpId: typeof body.corpId === "string" ? body.corpId : undefined,
      customerContactSecret: typeof body.customerContactSecret === "string" ? body.customerContactSecret : undefined,
      apiBaseUrl: typeof body.apiBaseUrl === "string" ? body.apiBaseUrl : undefined,
      proxyBaseUrl: typeof body.proxyBaseUrl === "string" ? body.proxyBaseUrl : undefined,
      proxyToken: typeof body.proxyToken === "string" ? body.proxyToken : undefined,
      sshHost: typeof body.sshHost === "string" ? body.sshHost : undefined,
      publisherScriptPath: typeof body.publisherScriptPath === "string" ? body.publisherScriptPath : undefined,
      defaultSenderMode: body.defaultSenderMode === "list" ? "list" : "all",
      defaultUserList: Array.isArray(body.defaultUserList)
        ? body.defaultUserList.filter((u): u is string => typeof u === "string")
        : undefined,
    });
    json(res, 200, { ok: true, result: saved });
    return;
  }

  if (req.method === "DELETE" && path === "/v1/wecom-moments/config") {
    json(res, 200, { ok: true, result: { deleted: await deleteLocalWeComMomentsConfig() } });
    return;
  }

  if (req.method === "GET" && path === "/v1/wecom-moments/staff") {
    json(res, 200, { ok: true, result: await fetchWeComFollowUsers() });
    return;
  }

  if (req.method === "POST" && path === "/v1/wecom-moments/publish") {
    const body = await readBody(req);
    const receipt = await executeLocalWeComMomentsPublish({
      text: typeof body.text === "string" ? body.text : typeof body.content === "string" ? body.content : "",
      senderMode: body.senderMode === "list" ? "list" : body.senderMode === "all" ? "all" : undefined,
      userList: Array.isArray(body.userList)
        ? body.userList.filter((u): u is string => typeof u === "string")
        : undefined,
      mediaType:
        body.mediaType === "video" || body.mediaType === "image" || body.mediaType === "text"
          ? body.mediaType
          : undefined,
      videoPath: typeof body.videoPath === "string" ? body.videoPath : undefined,
      imagePaths: Array.isArray(body.imagePaths)
        ? body.imagePaths.filter((p): p is string => typeof p === "string")
        : undefined,
      dryRun: body.dryRun === true,
    });
    if (receipt.ok && !receipt.dryRun) {
      try {
        const text =
          typeof body.text === "string"
            ? body.text.trim()
            : typeof body.content === "string"
              ? body.content.trim()
              : "";
        inboundSync.recordExternalPublishEcho({
          hop: 0,
          platform: "WECOM_MOMENTS",
          nativeWorkId: receipt.momentId || receipt.jobId,
          ...(text ? { sourceText: text, variantTexts: [text] } : {}),
          sourceClient: "direct_wecom_moments_api",
        });
      } catch {
        // Never disrupt direct WeCom Moments publishing on echo ledger write failure.
      }
    }
    json(res, 200, { ok: true, result: receipt });
    return;
  }

  if (req.method === "GET" && path === "/v1/official-apis/config") {
    json(res, 200, { ok: true, result: await getLocalOfficialApiConfigSummary() });
    return;
  }

  if (req.method === "POST" && path === "/v1/official-apis/config") {
    const body = await readBody(req);
    const saved = await saveLocalOfficialApiConfig({
      id: typeof body.id === "string" ? body.id : undefined,
      provider: typeof body.provider === "string" ? body.provider : "",
      label: typeof body.label === "string" ? body.label : undefined,
      enabled: typeof body.enabled === "boolean" ? body.enabled : true,
      fallbackToBrowser: typeof body.fallbackToBrowser === "boolean" ? body.fallbackToBrowser : true,
      clientId: typeof body.clientId === "string" ? body.clientId : undefined,
      clientSecret: typeof body.clientSecret === "string" ? body.clientSecret : undefined,
      accessToken: typeof body.accessToken === "string" ? body.accessToken : undefined,
      refreshToken: typeof body.refreshToken === "string" ? body.refreshToken : undefined,
      tokenExpiresAtMs: typeof body.tokenExpiresAtMs === "number" ? body.tokenExpiresAtMs : undefined,
      authorUrn: typeof body.authorUrn === "string" ? body.authorUrn : undefined,
      openId: typeof body.openId === "string" ? body.openId : undefined,
      igUserId: typeof body.igUserId === "string" ? body.igUserId : undefined,
      threadsUserId: typeof body.threadsUserId === "string" ? body.threadsUserId : undefined,
      pageId: typeof body.pageId === "string" ? body.pageId : undefined,
      pageName: typeof body.pageName === "string" ? body.pageName : undefined,
      defaultBoardId:
        typeof body.defaultBoardId === "string"
          ? body.defaultBoardId
          : typeof body.boardId === "string"
            ? body.boardId
            : undefined,
      privacyStatus:
        body.privacyStatus === "public" || body.privacyStatus === "unlisted" || body.privacyStatus === "private"
          ? body.privacyStatus
          : undefined,
      apiBaseUrl: typeof body.apiBaseUrl === "string" ? body.apiBaseUrl : undefined,
      uploadBaseUrl: typeof body.uploadBaseUrl === "string" ? body.uploadBaseUrl : undefined,
      tokenUrl: typeof body.tokenUrl === "string" ? body.tokenUrl : undefined,
      verify: body.verify !== false,
    });
    json(res, 200, { ok: true, result: saved });
    return;
  }

  if (req.method === "DELETE" && path === "/v1/official-apis/config") {
    const targetKey = url.searchParams.get("id") || url.searchParams.get("provider") || undefined;
    const deleted = await deleteLocalOfficialApiConfig(targetKey);
    json(res, 200, { ok: true, result: { deleted, summary: await getLocalOfficialApiConfigSummary() } });
    return;
  }

  if (req.method === "POST" && path === "/v1/official-apis/publish") {
    const body = await readBody(req);
    const platform = typeof body.platform === "string" ? body.platform.trim() : "";
    if (!platform) {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "platform is required." } });
      return;
    }
    const receipt = await executeLocalOfficialApiPublish({
      platform,
      accountId: typeof body.accountId === "string" ? body.accountId : undefined,
      title: typeof body.title === "string" ? body.title : undefined,
      content: typeof body.content === "string" ? body.content : undefined,
      description: typeof body.description === "string" ? body.description : undefined,
      tags: Array.isArray(body.tags) ? body.tags.filter((t): t is string => typeof t === "string") : undefined,
      videoPath: typeof body.videoPath === "string" ? body.videoPath : undefined,
      coverPath: typeof body.coverPath === "string" ? body.coverPath : undefined,
      horizontalCoverPath: typeof body.horizontalCoverPath === "string" ? body.horizontalCoverPath : undefined,
      imagePaths: Array.isArray(body.imagePaths)
        ? body.imagePaths.filter((p): p is string => typeof p === "string")
        : undefined,
      scheduledAtMs: typeof body.scheduledAtMs === "number" ? body.scheduledAtMs : undefined,
      firstComment: typeof body.firstComment === "string" ? body.firstComment : undefined,
      privacyStatus:
        body.privacyStatus === "public" || body.privacyStatus === "unlisted" || body.privacyStatus === "private"
          ? body.privacyStatus
          : undefined,
    });
    if (receipt.ok) {
      try {
        const title = typeof body.title === "string" ? body.title.trim() : "";
        const content = typeof body.content === "string" ? body.content.trim() : "";
        const description = typeof body.description === "string" ? body.description.trim() : "";
        inboundSync.recordExternalPublishEcho({
          hop: 0,
          platform,
          nativeWorkId: receipt.remoteId || extractNativeWorkIdFromUrl(receipt.url, platform),
          sourceText: [title, content || description].filter(Boolean).join("\n"),
          variantTexts: [title, content, description].filter(Boolean),
          sourceClient: "direct_official_api",
        });
      } catch {
        // Never disrupt direct official API publishing on echo ledger write failure.
      }
    }
    json(res, 200, { ok: true, result: receipt });
    return;
  }

  if (req.method === "POST" && path === "/v1/comments/post") {
    const body = await readBody(req);
    const platform = typeof body.platform === "string" ? body.platform.trim() : "";
    const comment = typeof body.comment === "string" ? body.comment.trim() : "";
    const postUrl = typeof body.url === "string" ? body.url.trim() : undefined;
    const remoteId = typeof body.remoteId === "string" ? body.remoteId.trim() : undefined;
    if (!platform || !comment || (!postUrl && !remoteId)) {
      json(res, 400, {
        ok: false,
        error: { code: "INVALID_INPUT", message: "platform, comment, and url (or remoteId) are required." },
      });
      return;
    }
    const result = await dispatchFirstCommentUnified({
      platform,
      url: postUrl,
      remoteId,
      comment,
      accountId: typeof body.accountId === "string" ? body.accountId : undefined,
      profileId: typeof body.profileId === "string" ? body.profileId : targetProfile,
    });
    json(res, 200, { ok: true, result });
    return;
  }

  // ---- 3-Tier Hybrid Engine: Cloud Pull-Worker Daemon, 24/7 Static Residential Slots & Routing Preview ----
  if (req.method === "GET" && path === "/v1/cloud-runner/config") {
    json(res, 200, { ok: true, result: await getCloudRunnerConfigSummary() });
    return;
  }

  if (req.method === "POST" && path === "/v1/cloud-runner/config") {
    const body = await readBody(req);
    if (body.delete === true) {
      await stopCloudRunnerDaemon();
      const deleted = await deleteCloudRunnerConfig();
      json(res, 200, {
        ok: true,
        result: {
          deleted,
          summary: await getCloudRunnerConfigSummary(),
          status: await getCloudRunnerDaemonStatus(),
        },
      });
      return;
    }
    const existingCfg = await readCloudRunnerConfig();
    const rawKey =
      typeof body.apiKey === "string" && body.apiKey.trim() ? body.apiKey.trim() : existingCfg?.apiKey || "";
    if (!rawKey) {
      json(res, 400, {
        ok: false,
        error: {
          code: "CLOUD_RUNNER_API_KEY_REQUIRED",
          message: "apiKey is required to pair with the cloud control plane.",
        },
      });
      return;
    }
    const parsedChannels = Array.isArray(body.channels)
      ? body.channels
          .map((c) => String(c).trim().toLowerCase())
          .filter(
            (c): c is CoreChannelId =>
              isCoreChannel(c) && c !== "linkedin" && c !== "facebook" && c !== "instagram" && c !== "threads",
          )
      : undefined;
    const summary = await saveCloudRunnerConfig({
      apiKey: rawKey,
      origin:
        typeof body.origin === "string" && body.origin.trim() ? resolveCloudControlOrigin(body.origin) : undefined,
      runnerId: typeof body.runnerId === "string" && body.runnerId.trim() ? body.runnerId.trim() : undefined,
      channels: parsedChannels && parsedChannels.length > 0 ? parsedChannels : undefined,
    });
    const autoStart = body.autoStart !== false;
    const startResult = autoStart ? await startCloudRunnerDaemon({ autoStart: false }) : null;
    json(res, 200, {
      ok: true,
      result: {
        saved: true,
        summary,
        status: startResult ? startResult.status : await getCloudRunnerDaemonStatus(),
      },
    });
    return;
  }

  if (req.method === "POST" && path === "/v1/cloud-runner/start") {
    const started = await startCloudRunnerDaemon({ autoStart: false });
    if (!started.started) {
      json(res, 400, {
        ok: false,
        error: {
          code: started.reason || "CLOUD_RUNNER_NOT_PAIRED",
          message: "Cloud runner is not paired yet. Save a cloud API key first via POST /v1/cloud-runner/config.",
        },
        result: started,
      });
      return;
    }
    json(res, 200, { ok: true, result: started });
    return;
  }

  if (req.method === "POST" && path === "/v1/cloud-runner/stop") {
    const stopped = await stopCloudRunnerDaemon();
    json(res, 200, { ok: true, result: stopped });
    return;
  }

  if (req.method === "GET" && path === "/v1/cloud-runner/status") {
    json(res, 200, { ok: true, result: await getCloudRunnerDaemonStatus() });
    return;
  }

  if (req.method === "GET" && path === "/v1/residential-slots") {
    const cfg = await readCloudRunnerConfig();
    if (!cfg) {
      json(res, 200, {
        ok: true,
        result: {
          configured: false,
          origin: resolveCloudControlOrigin(),
          slots: [],
          hint: "Pair with https://cast.pulseagent.io to view or provision 24/7 Static Residential IP containers.",
        },
      });
      return;
    }
    const client = new CloudPullClient({
      baseUrl: cfg.origin,
      bearerToken: cfg.apiKey,
      runnerId: cfg.runnerId,
      channels: cfg.channels,
    });
    const channel = url.searchParams.get("channel") || undefined;
    const status = url.searchParams.get("status") || undefined;
    try {
      const listed = await client.listCloudResidentialSlots({ channel, status });
      json(res, 200, {
        ok: true,
        result: redactCloudSecrets({ configured: true, origin: cfg.origin, ...listed }, [cfg.apiKey]),
      });
    } catch (err) {
      const msg = (err instanceof Error ? err.message : String(err)).split(cfg.apiKey).join("[REDACTED]");
      json(res, 502, {
        ok: false,
        error: { code: "CLOUD_RESIDENTIAL_SLOTS_FETCH_FAILED", message: msg },
      });
    }
    return;
  }

  if (req.method === "POST" && path === "/v1/residential-slots") {
    const body = await readBody(req);
    const channel =
      typeof body.channel === "string"
        ? body.channel.trim()
        : typeof body.platform === "string"
          ? body.platform.trim()
          : "";
    if (!channel) {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "channel is required." } });
      return;
    }
    const slotBlock = banProtectionReason(channel);
    if (slotBlock) {
      const isMeta = slotBlock === "meta_dom_blocked_ban_protection";
      json(res, 400, {
        ok: false,
        error: {
          code: isMeta ? "META_DOM_BLOCKED_BAN_PROTECTION" : "LINKEDIN_DOM_BLOCKED_BAN_PROTECTION",
          message: isMeta
            ? "Meta container/DOM automation is blocked by default to prevent Accounts Center cascade bans. Connect Official Meta Graph / Threads OAuth API instead."
            : "LinkedIn container/DOM automation is blocked by default to prevent account bans. Connect LinkedIn Official OAuth API instead.",
        },
      });
      return;
    }
    const cfg = await readCloudRunnerConfig();
    if (!cfg) {
      json(res, 400, {
        ok: false,
        error: {
          code: "CLOUD_RUNNER_NOT_PAIRED",
          message: "Pair with https://cast.pulseagent.io first before provisioning a Cloud Static Residential IP slot.",
        },
      });
      return;
    }
    const client = new CloudPullClient({
      baseUrl: cfg.origin,
      bearerToken: cfg.apiKey,
      runnerId: cfg.runnerId,
      channels: cfg.channels,
    });
    const region =
      body.region === "us" ||
      body.region === "cn" ||
      body.region === "eu" ||
      body.region === "sg" ||
      body.region === "jp"
        ? (body.region as CloudResidentialSlotRegion)
        : undefined;
    const proxyProvider =
      body.proxyProvider === "brightdata_isp" ||
      body.proxyProvider === "byo_static" ||
      body.proxyProvider === "managed_pool"
        ? (body.proxyProvider as CloudResidentialProxyProvider)
        : undefined;
    const proxyProtocol =
      body.proxyProtocol === "http" || body.proxyProtocol === "https" || body.proxyProtocol === "socks5"
        ? (body.proxyProtocol as CloudResidentialProxyProtocol)
        : undefined;
    const rawProxyPassword = typeof body.proxyPassword === "string" ? body.proxyPassword : undefined;
    try {
      const created = await client.provisionCloudResidentialSlot({
        channel,
        accountLabel: typeof body.accountLabel === "string" ? body.accountLabel : undefined,
        region,
        proxyProvider,
        proxyProtocol,
        proxyHost: typeof body.proxyHost === "string" ? body.proxyHost : undefined,
        proxyPort: typeof body.proxyPort === "number" ? body.proxyPort : undefined,
        proxyUsername: typeof body.proxyUsername === "string" ? body.proxyUsername : undefined,
        proxyPassword: rawProxyPassword,
      });
      json(res, 200, {
        ok: true,
        result: redactCloudSecrets({ configured: true, origin: cfg.origin, ...created }, [
          cfg.apiKey,
          ...(rawProxyPassword ? [rawProxyPassword] : []),
        ]),
      });
    } catch (err) {
      let msg = err instanceof Error ? err.message : String(err);
      msg = msg.split(cfg.apiKey).join("[REDACTED]");
      if (rawProxyPassword) msg = msg.split(rawProxyPassword).join("[REDACTED]");
      json(res, 502, {
        ok: false,
        error: { code: "CLOUD_RESIDENTIAL_SLOT_PROVISION_FAILED", message: msg },
      });
    }
    return;
  }

  if (req.method === "POST" && path === "/v1/routing/preview") {
    const body = await readBody(req);
    const platform =
      typeof body.platform === "string" && body.platform.trim()
        ? body.platform.trim()
        : typeof body.channel === "string" && body.channel.trim()
          ? body.channel.trim()
          : "";
    if (!platform) {
      json(res, 400, { ok: false, error: { code: "INVALID_INPUT", message: "platform or channel is required." } });
      return;
    }
    const localExtensionOnline =
      typeof body.localExtensionOnline === "boolean"
        ? body.localExtensionOnline
        : typeof body.localCompanionOnline === "boolean"
          ? body.localCompanionOnline
          : activeSessions().length > 0;
    const officialApiConfigured =
      typeof body.officialApiConfigured === "boolean"
        ? body.officialApiConfigured
        : await isLocalOfficialApiConfiguredForPlatform(platform).catch(() => false);
    const wechatMpConfigured =
      typeof body.wechatMpConfigured === "boolean"
        ? body.wechatMpConfigured
        : await getLocalWeChatMpConfigSummary()
            .then((s) => Boolean(s.configured))
            .catch(() => false);
    const executionPreference: ExecutionPreference | undefined =
      body.executionPreference === "auto" ||
      body.executionPreference === "local_extension" ||
      body.executionPreference === "cloud_residential" ||
      body.executionPreference === "official_api"
        ? body.executionPreference
        : undefined;
    const xUrlMode: XUrlLinkMode | undefined =
      body.xUrlMode === "auto" || body.xUrlMode === "route_browser" || body.xUrlMode === "strip_to_first_comment"
        ? body.xUrlMode
        : body.xLinkMode === "first_comment_cta"
          ? "strip_to_first_comment"
          : body.xLinkMode === "route_local_extension"
            ? "route_browser"
            : body.xLinkMode === "auto"
              ? "auto"
              : undefined;
    const scheduledAtMs =
      typeof body.scheduledAtMs === "number"
        ? body.scheduledAtMs
        : typeof body.scheduledAt === "string"
          ? parseScheduledPublishTimeMs(body.scheduledAt)
          : undefined;
    const decision = routePublishExecution({
      platform,
      title: typeof body.title === "string" ? body.title : undefined,
      content: typeof body.content === "string" ? body.content : undefined,
      description: typeof body.description === "string" ? body.description : undefined,
      firstComment: typeof body.firstComment === "string" ? body.firstComment : undefined,
      hasMedia: typeof body.hasMedia === "boolean" ? body.hasMedia : undefined,
      scheduledAtMs,
      officialApiConfigured,
      wechatMpConfigured,
      xUrlMode,
      executionPreference,
      hasActiveResidentialSlot:
        typeof body.hasActiveResidentialSlot === "boolean" ? body.hasActiveResidentialSlot : undefined,
      localExtensionOnline,
    });

    let cloudPreview: Record<string, unknown> | null = null;
    if (body.useCloud === true) {
      const cfg = await readCloudRunnerConfig();
      if (cfg) {
        const client = new CloudPullClient({
          baseUrl: cfg.origin,
          bearerToken: cfg.apiKey,
          runnerId: cfg.runnerId,
          channels: cfg.channels,
        });
        cloudPreview = await client
          .previewCloudHybridRouting({
            platform,
            title: typeof body.title === "string" ? body.title : undefined,
            content: typeof body.content === "string" ? body.content : undefined,
            description: typeof body.description === "string" ? body.description : undefined,
            firstComment: typeof body.firstComment === "string" ? body.firstComment : undefined,
            hasMedia: typeof body.hasMedia === "boolean" ? body.hasMedia : undefined,
            scheduledAt: typeof body.scheduledAt === "string" ? body.scheduledAt : undefined,
            scheduledAtMs,
            executionPreference,
            xUrlMode,
            hasActiveResidentialSlot:
              typeof body.hasActiveResidentialSlot === "boolean" ? body.hasActiveResidentialSlot : undefined,
            localExtensionOnline,
            officialApiConfigured,
            wechatMpConfigured,
          })
          .catch((err) => ({ ok: false, error: err instanceof Error ? err.message : String(err) }));
      }
    }

    json(res, 200, {
      ok: true,
      result: {
        decision,
        localExtensionOnline,
        officialApiConfigured,
        wechatMpConfigured,
        ...(cloudPreview ? { cloudPreview } : {}),
      },
    });
    return;
  }

  // ---- Existing Extension Bridge Endpoints (Backwards-Compatible with v0.3.0 & v1.0) ----
  if (req.method === "GET" && path === "/v1/platforms") {
    json(res, 200, { ok: true, result: await callExtension("platforms", undefined, 30_000, targetExt, targetProfile) });
    return;
  }
  if (req.method === "GET" && path === "/v1/accounts") {
    const groupFilter = url.searchParams.get("group") || undefined;
    const live = activeSessions().filter((s) => !isAutomationBrowserUserAgent(s.userAgent));
    // Pull live accounts from every online non-automation browser session in parallel and merge into authoritative registry
    await Promise.allSettled(
      live.map(async (session) => {
        const resAccounts = (await callExtension(
          "accounts",
          undefined,
          35_000,
          session.extensionId,
          session.profileId,
        ).catch(() => null)) as Record<string, ProbedAccountInput> | null;
        if (resAccounts && typeof resAccounts === "object") {
          await accountsRegistry.syncProfileProbedAccounts({
            profileId: session.profileId,
            profileLabel: session.profileLabel,
            probedAccounts: resAccounts,
            userAgent: session.userAgent,
          });
        }
      }),
    );
    json(res, 200, { ok: true, result: await buildMergedAccountsResult(groupFilter) });
    return;
  }
  if (req.method === "POST" && path === "/v1/accounts/open-profile") {
    const body = await readBody(req);
    const launched = await accountsRegistry.launchIsolatedProfileLogin({
      accountKey:
        typeof body.accountKey === "string"
          ? body.accountKey
          : typeof body.platform === "string"
            ? body.platform
            : "bilibili",
      mode: body.mode === "reauth" || body.mode === "isolated" ? body.mode : undefined,
      profileId: typeof body.profileId === "string" && body.profileId.trim() ? body.profileId : undefined,
      profileLabel: typeof body.profileLabel === "string" && body.profileLabel.trim() ? body.profileLabel : undefined,
      targetUrl: typeof body.targetUrl === "string" && body.targetUrl.trim() ? body.targetUrl : undefined,
      bridgePort: port,
      extensionDir: EXTENSION_BUILD_DIR,
    });
    json(res, launched.ok ? 200 : 503, {
      ok: launched.ok,
      result: launched,
      ...(launched.error ? { error: { code: launched.error, message: launched.error } } : {}),
    });
    return;
  }
  const accountDeleteMatch = path.match(/^\/v1\/accounts\/(.+)$/u);
  if ((req.method === "PATCH" && accountDeleteMatch) || (req.method === "POST" && path === "/v1/accounts/update")) {
    const body = await readBody(req);
    const accountId =
      req.method === "PATCH" && accountDeleteMatch
        ? decodeURIComponent(accountDeleteMatch[1])
        : typeof body.accountId === "string"
          ? body.accountId.trim()
          : "";
    const profileId = typeof body.profileId === "string" ? body.profileId.trim() : "";
    const profileLabel = typeof body.profileLabel === "string" ? body.profileLabel.trim() : "";
    let updated = false;
    if (accountId && body.isDefaultForPlatform === true) {
      updated = (await accountsRegistry.setDefaultAccount(accountId)) || updated;
    }
    if (profileLabel) {
      let targetPid = profileId;
      if (!targetPid && accountId) {
        const acct = await accountsRegistry.findAccountById(accountId);
        if (acct) targetPid = acct.profileId;
      }
      if (targetPid) {
        const renamed = await accountsRegistry.renameProfile(targetPid, profileLabel);
        if (renamed) {
          updated = true;
          const cleanPid = sanitizeProfileId(targetPid);
          for (const live of sessions.values()) {
            if (sanitizeProfileId(live.profileId) === cleanPid) {
              live.profileLabel = profileLabel.slice(0, 40);
            }
          }
        }
      }
    }
    json(res, updated ? 200 : 400, {
      ok: updated,
      result: { updated, snapshot: await buildMergedAccountsResult() },
      ...(updated ? {} : { error: { code: "INVALID_INPUT", message: "No account or profile update applied." } }),
    });
    return;
  }
  if (req.method === "DELETE" && accountDeleteMatch) {
    const accountId = decodeURIComponent(accountDeleteMatch[1]);
    let removed = await accountsRegistry.removeAccount(accountId);
    if (!removed && accountId.startsWith("weixin:api:")) {
      removed = await deleteLocalWeChatMpConfig(accountId);
    }
    json(res, 200, { ok: true, result: { removed, snapshot: await buildMergedAccountsResult() } });
    return;
  }
  if (req.method === "GET" && path === "/v1/capabilities") {
    json(res, 200, {
      ok: true,
      result: await callExtension("capabilities", undefined, 30_000, targetExt, targetProfile),
    });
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
    const targetPlatforms = extractPlatformNamesFromSyncData(normalizedData);
    for (const plat of targetPlatforms) {
      const gate = assertPlatformAllowed(plat);
      if (!gate.allowed) {
        json(res, 403, {
          ok: false,
          error: {
            code: "PLATFORM_DOM_BLOCKED",
            message: `Browser DOM publish blocked for "${plat}" (${gate.reason || "ban_protection"}). Use Official OAuth API.`,
            platform: plat,
            reason: gate.reason,
          },
        });
        return;
      }
      const driftState = driftBreaker.isPaused(plat);
      if (driftState.paused) {
        json(res, 423, {
          ok: false,
          error: {
            code: "PLATFORM_DRIFT_PAUSED",
            message: `Platform "${plat}" is paused (Tier 3 degraded) by PublishDriftBreaker. Reset via POST /v1/drift-breaker/reset.`,
            platform: plat,
            reason: driftState.reason,
          },
        });
        return;
      }
    }
    const extOverride = typeof body.extensionId === "string" ? body.extensionId : targetExt;
    let profileOverride =
      typeof body.profileId === "string" && body.profileId.trim() ? body.profileId.trim() : targetProfile;
    if (!profileOverride) {
      const firstPlatform = targetPlatforms[0] || "";
      if (firstPlatform) {
        const liveProfileIds = activeSessions().map((s) => s.profileId);
        profileOverride = await accountsRegistry.resolvePreferredProfileForPlatform(firstPlatform, liveProfileIds);
      }
    }
    if (profileOverride) {
      await ensureProfileSessionOnline(profileOverride);
    }
    const primaryPlatform = targetPlatforms[0] || "";
    const leaseHolder = `publish:${randomUUID()}`;
    if (primaryPlatform) {
      const lease = await acquirePlatformLeaseLock(primaryPlatform, leaseHolder);
      if (!lease.ok) {
        json(res, 409, {
          ok: false,
          error: {
            code: "PLATFORM_LEASE_CONFLICT",
            message: `Platform "${primaryPlatform}" is currently locked by ${lease.conflict.holder}.`,
            conflict: lease.conflict,
          },
        });
        return;
      }
    }
    try {
      const result = await callExtension(
        "publish",
        {
          data: normalizedData,
          forwarded: true,
          ...(typeof body.sourceWindowId === "number" ? { sourceWindowId: body.sourceWindowId } : {}),
        },
        90_000,
        extOverride,
        profileOverride,
      );
      recordSyncDataPublishEcho(normalizedData, targetPlatforms, result, "direct_api_publish");
      await syncNeedsReauthFromTaskResult(result, profileOverride);
      json(res, 200, { ok: true, result });
    } finally {
      if (primaryPlatform) await releasePlatformLeaseLock(leaseHolder);
    }
    return;
  }
  const statusMatch = path.match(/^\/v1\/tasks\/([^/]+)$/u);
  if (req.method === "GET" && statusMatch) {
    const taskResult = await callExtension("status", { taskId: decodeURIComponent(statusMatch[1]) }, 30_000, targetExt);
    await syncNeedsReauthFromTaskResult(taskResult, targetProfile);
    json(res, 200, {
      ok: true,
      result: taskResult,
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

  if (req.method === "GET" && path === "/v1/drift-breaker/status") {
    json(res, 200, { ok: true, result: driftBreaker.snapshot() });
    return;
  }
  if (req.method === "POST" && path === "/v1/drift-breaker/reset") {
    const body = await readBody(req);
    const platform = typeof body.platform === "string" && body.platform.trim() ? body.platform.trim() : undefined;
    const resetPlatforms = await driftBreaker.reset(platform);
    json(res, 200, { ok: true, result: { resetPlatforms, snapshot: driftBreaker.snapshot() } });
    return;
  }

  // Strict-Audit Community Compliance Engine (Bridge-only, preserves 57 MCP tools / 26 A2A skills)
  if (req.method === "GET" && path === "/v1/compliance/trust-ledger") {
    const ledger = await readCommunityTrustLedger();
    const now = Date.now();
    const readiness = ledger.profiles.map((p) =>
      evaluateTrustReadiness(p, STRICT_AUDIT_PLATFORM_POLICIES[p.platform], now),
    );
    json(res, 200, {
      ok: true,
      result: {
        policies: STRICT_AUDIT_PLATFORM_POLICIES,
        ledger,
        readiness,
      },
    });
    return;
  }
  if (req.method === "POST" && path === "/v1/compliance/trust-ledger") {
    const body = await readBody(req);
    const action = typeof body.action === "string" ? body.action.trim() : "upsert_profile";
    const platform = typeof body.platform === "string" ? body.platform.trim() : "";
    const normalized = normalizeStrictAuditPlatform(platform);
    if (!normalized) {
      json(res, 400, {
        ok: false,
        error: { code: "INVALID_PLATFORM", message: `Unsupported strict-audit platform: ${platform}` },
      });
      return;
    }
    if (action === "record_action") {
      const kind = body.kind === "promo" || body.kind === "strike" || body.kind === "cooldown" ? body.kind : "value";
      const resAction = await recordCommunityAction({
        platform: normalized,
        accountKey: typeof body.accountKey === "string" ? body.accountKey : undefined,
        kind,
        title: typeof body.title === "string" ? body.title : undefined,
        subreddit: typeof body.subreddit === "string" ? body.subreddit : undefined,
        url: typeof body.url === "string" ? body.url : undefined,
        cooldownHours: typeof body.cooldownHours === "number" ? body.cooldownHours : undefined,
      });
      json(res, 200, { ok: true, result: resAction });
      return;
    }
    const profile = await upsertAccountTrustProfile({
      platform: normalized,
      accountKey: typeof body.accountKey === "string" ? body.accountKey : undefined,
      accountAgeDays: typeof body.accountAgeDays === "number" ? body.accountAgeDays : undefined,
      postKarma: typeof body.postKarma === "number" ? body.postKarma : undefined,
      commentKarma: typeof body.commentKarma === "number" ? body.commentKarma : undefined,
      cqsTier:
        body.cqsTier === "lowest" ||
        body.cqsTier === "low" ||
        body.cqsTier === "moderate" ||
        body.cqsTier === "high" ||
        body.cqsTier === "highest"
          ? body.cqsTier
          : undefined,
      warmupDay: typeof body.warmupDay === "number" ? body.warmupDay : undefined,
      recentValueActions: typeof body.recentValueActions === "number" ? body.recentValueActions : undefined,
      recentPromoActions: typeof body.recentPromoActions === "number" ? body.recentPromoActions : undefined,
      strikeCount: typeof body.strikeCount === "number" ? body.strikeCount : undefined,
      cooldownUntilMs:
        body.cooldownUntilMs === null
          ? null
          : typeof body.cooldownUntilMs === "number"
            ? body.cooldownUntilMs
            : undefined,
    });
    const readiness = evaluateTrustReadiness(profile, STRICT_AUDIT_PLATFORM_POLICIES[normalized]);
    json(res, 200, { ok: true, result: { profile, readiness } });
    return;
  }
  if (req.method === "POST" && path === "/v1/compliance/preflight") {
    const body = await readBody(req);
    const platform = typeof body.platform === "string" ? body.platform.trim() : "reddit";
    const normalized = normalizeStrictAuditPlatform(platform) ?? "reddit";
    const accountKey =
      typeof body.accountKey === "string" && body.accountKey.trim() ? body.accountKey.trim() : "default";
    const ledger = await readCommunityTrustLedger();
    const profile = ledger.profiles.find((p) => p.platform === normalized && p.accountKey === accountKey) ?? null;
    const subreddit = typeof body.subreddit === "string" ? body.subreddit : undefined;
    let liveRules: Awaited<ReturnType<typeof fetchRedditSubredditPreflight>> | undefined;
    let flairRequired = body.flairRequired === true;
    if (normalized === "reddit" && body.fetchLiveRules === true && subreddit) {
      liveRules = await fetchRedditSubredditPreflight(subreddit, { accountId: accountKey });
      if (liveRules.ok && liveRules.flairRequired) flairRequired = true;
    }
    const lint = lintStrictAuditPost({
      platform: normalized,
      title: typeof body.title === "string" ? body.title : undefined,
      content: typeof body.content === "string" ? body.content : "",
      tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
      subreddit,
      flair: typeof body.flair === "string" ? body.flair : undefined,
      flairRequired,
      externalUrls: Array.isArray(body.externalUrls) ? body.externalUrls.map(String) : undefined,
      recentPosts: ledger.recentPosts,
      profile,
      isPromo: typeof body.isPromo === "boolean" ? body.isPromo : undefined,
    });
    json(res, 200, {
      ok: true,
      result: {
        ...lint,
        ...(liveRules ? { liveRules } : {}),
      },
    });
    return;
  }

  if (req.method === "POST" && path === "/v1/dom-sentinel/report") {
    const body = await readBody(req);
    const rawSnap = (body.snapshot ?? body) as DomSentinelPublishSnapshot;
    if (!rawSnap || typeof rawSnap !== "object" || !rawSnap.platform) {
      json(res, 400, { ok: false, error: { code: "INVALID_SNAPSHOT", message: "snapshot.platform is required." } });
      return;
    }
    const ingested = await ingestDomSentinelSnapshot(rawSnap);
    json(res, 200, {
      ok: true,
      result: {
        record: ingested.record,
        fastMatchCandidates: ingested.fastMatchCandidates,
      },
    });
    return;
  }

  if (req.method === "GET" && path === "/v1/dom-sentinel/status") {
    await autonomousScheduler.load();
    const store = await readDomSentinelStore();
    const jobs = await autonomousScheduler.listJobs();
    const board = buildDomSentinelStatusBoard({
      store,
      driftBreakerSnapshot: driftBreaker.snapshot(),
      queueJobs: jobs,
    });
    const platformParam = url.searchParams.get("platform");
    if (platformParam) {
      const upper = platformParam.trim().toUpperCase();
      const record = store.platforms[upper] ?? null;
      json(res, 200, {
        ok: true,
        result: {
          board,
          platform: upper,
          record,
          patchPlan: buildFastMatchPatchPlan(upper, record),
        },
      });
      return;
    }
    json(res, 200, { ok: true, result: board });
    return;
  }

  if (req.method === "POST" && path === "/v1/dom-sentinel/scan") {
    const body = await readBody(req);
    const promotePlatform = typeof body.promotePlatform === "string" ? body.promotePlatform.trim() : "";
    let promoted = null;
    if (promotePlatform) {
      promoted = await promoteGoldenBaseline(promotePlatform);
    }
    await autonomousScheduler.load();
    const store = await readDomSentinelStore();
    const jobs = await autonomousScheduler.listJobs();
    const board = buildDomSentinelStatusBoard({
      store,
      driftBreakerSnapshot: driftBreaker.snapshot(),
      queueJobs: jobs,
    });
    const patchPlans = board.platforms
      .filter((r) => r.status === "drifted_broken" || r.status === "signature_shifted")
      .map((r) => buildFastMatchPatchPlan(r.platform, store.platforms[r.platform]));
    json(res, 200, {
      ok: true,
      result: {
        board,
        patchPlans,
        ...(promotePlatform ? { promoted } : {}),
      },
    });
    return;
  }

  if (req.method === "GET" && path === "/v1/inbound-sync/status") {
    json(res, 200, {
      ok: true,
      result: {
        store: loadInboundSyncStore(),
        status: inboundSync.getStatus(),
        shortcut: inboundSync.buildIosShortcutBlueprint({ localOrigin: `http://127.0.0.1:${port}` }),
      },
    });
    return;
  }

  if (req.method === "POST" && path === "/v1/inbound-sync/config") {
    const body = await readBody(req);
    if (typeof body.globalEnabled === "boolean" || typeof body.passiveBrowserCaptureEnabled === "boolean") {
      inboundSync.updateConfig({
        ...(typeof body.globalEnabled === "boolean" ? { globalEnabled: body.globalEnabled } : {}),
        ...(typeof body.passiveBrowserCaptureEnabled === "boolean"
          ? { passiveBrowserCaptureEnabled: body.passiveBrowserCaptureEnabled }
          : {}),
      });
    }
    let updatedRule: SyncRule | undefined;
    const updatedRules: SyncRule[] = [];
    if (typeof body.sourceKind === "string" && body.sourceKind.trim()) {
      const sourceKind = body.sourceKind.trim() as InboundSourceKind;
      const matchingRules = inboundSync.listRules().filter((r) => r.sourceKind === sourceKind);
      const explicitEnabled = typeof body.enabled === "boolean" ? body.enabled : undefined;
      const explicitTargets = Array.isArray(body.targetPlatforms)
        ? body.targetPlatforms.map((p) => String(p).trim()).filter(Boolean)
        : undefined;
      const sourcePlatform =
        typeof body.sourcePlatform === "string" && body.sourcePlatform.trim() ? body.sourcePlatform.trim() : undefined;
      const cfgPatch = {
        ...(typeof body.folderPath === "string" ? { folderPath: body.folderPath.trim() } : {}),
        ...(typeof body.feedUrl === "string" ? { feedUrl: body.feedUrl.trim() } : {}),
        ...(typeof body.channelId === "string" ? { channelId: body.channelId.trim() } : {}),
        ...(typeof body.blueskyActor === "string" ? { blueskyActor: body.blueskyActor.trim() } : {}),
        ...(typeof body.ownerWxid === "string" ? { ownerWxid: body.ownerWxid.trim() } : {}),
        ...(typeof body.decryptedVaultDir === "string" ? { decryptedVaultDir: body.decryptedVaultDir.trim() } : {}),
        ...(typeof body.wechatMpAccountId === "string" ? { wechatMpAccountId: body.wechatMpAccountId.trim() } : {}),
        ...(typeof body.wecomCreator === "string" ? { wecomCreator: body.wecomCreator.trim() } : {}),
        ...(body.wecomFilterType === 0 || body.wecomFilterType === 1 || body.wecomFilterType === 2
          ? { wecomFilterType: body.wecomFilterType as 0 | 1 | 2 }
          : {}),
        ...(typeof body.pollIntervalMinutes === "number" && Number.isFinite(body.pollIntervalMinutes)
          ? { pollIntervalMinutes: body.pollIntervalMinutes }
          : {}),
      };

      if (matchingRules.length > 0) {
        for (const existing of matchingRules) {
          const nextRule = inboundSync.upsertRule({
            ...existing,
            sourceKind,
            ...(explicitEnabled !== undefined ? { enabled: explicitEnabled } : {}),
            ...(typeof body.name === "string" && body.name.trim() && matchingRules.length === 1
              ? { name: body.name.trim() }
              : {}),
            ...(explicitTargets ? { targetPlatforms: explicitTargets } : {}),
            sourceConfig: { ...(existing.sourceConfig ?? {}), ...cfgPatch },
          });
          updatedRules.push(nextRule);
          inboundSync.updateSourceState(`rule:${nextRule.id}`, {
            sourceKind,
            enabled: nextRule.enabled,
          });
        }
        updatedRule = updatedRules[0];
      } else {
        const seededTargets =
          explicitTargets && explicitTargets.length > 0
            ? explicitTargets
            : defaultTargetsForSourceKind(sourceKind, sourcePlatform);
        updatedRule = inboundSync.upsertRule({
          sourceKind,
          ...(sourcePlatform ? { sourcePlatform } : {}),
          enabled: explicitEnabled ?? true,
          name: typeof body.name === "string" && body.name.trim() ? body.name.trim() : `Auto-Sync (${sourceKind})`,
          targetPlatforms: seededTargets,
          sourceConfig: cfgPatch,
        });
        updatedRules.push(updatedRule);
        inboundSync.updateSourceState(`rule:${updatedRule.id}`, {
          sourceKind,
          enabled: updatedRule.enabled,
        });
      }

      if (explicitEnabled !== undefined) {
        const currentStates = inboundSync.getStatus().sourceStates;
        for (const [key, st] of Object.entries(currentStates)) {
          if (st.sourceKind === sourceKind && st.enabled !== explicitEnabled) {
            inboundSync.updateSourceState(key, { sourceKind, enabled: explicitEnabled });
          }
        }
      }
    }
    json(res, 200, {
      ok: true,
      result: {
        store: loadInboundSyncStore(),
        status: inboundSync.getStatus(),
        ...(updatedRule ? { rule: updatedRule } : {}),
        ...(updatedRules.length > 0 ? { rules: updatedRules } : {}),
      },
    });
    return;
  }

  if (req.method === "GET" && path === "/v1/inbound-sync/rules") {
    json(res, 200, { ok: true, result: { rules: inboundSync.listRules() } });
    return;
  }

  if (req.method === "POST" && path === "/v1/inbound-sync/rules") {
    const body = await readBody(req);
    const rule = inboundSync.upsertRule(body as Partial<SyncRule> & { id?: string });
    inboundSync.updateSourceState(`rule:${rule.id}`, {
      sourceKind: rule.sourceKind,
      enabled: rule.enabled,
    });
    json(res, 200, { ok: true, result: { rule, rules: inboundSync.listRules() } });
    return;
  }

  const inboundRuleDeleteMatch = req.method === "DELETE" ? path.match(/^\/v1\/inbound-sync\/rules\/([^/]+)$/) : null;
  if (inboundRuleDeleteMatch?.[1]) {
    const ruleId = decodeURIComponent(inboundRuleDeleteMatch[1]);
    const deleted = inboundSync.deleteRule(ruleId);
    const staleState = inboundSync.getSourceState(`rule:${ruleId}`);
    if (deleted.deleted && staleState && staleState.enabled) {
      inboundSync.updateSourceState(`rule:${ruleId}`, {
        sourceKind: staleState.sourceKind,
        enabled: false,
      });
    }
    json(res, 200, { ok: true, result: { ...deleted, rules: inboundSync.listRules() } });
    return;
  }

  if (req.method === "POST" && path === "/v1/inbound-sync/poll") {
    const body = await readBody(req);
    const summary = await pollEnabledInboundSources({
      sourceKind:
        typeof body.sourceKind === "string" && body.sourceKind.trim()
          ? (body.sourceKind.trim() as InboundSourceKind)
          : undefined,
      ruleId: typeof body.ruleId === "string" && body.ruleId.trim() ? body.ruleId.trim() : undefined,
      force: body.force === true,
    });
    json(res, 200, { ok: true, result: summary });
    return;
  }

  if (req.method === "POST" && path === "/v1/ingest/capture") {
    const body = await readBody(req);
    const isExtensionOrigin = typeof req.headers.origin === "string" && isAllowedExtensionOrigin(req.headers.origin);
    const allowLocalFilePaths = !isExtensionOrigin && authorized(req) && req.headers["x-postpilot-local-media"] === "1";
    const captureBody: Record<string, unknown> = { ...body };
    if (body.visibility !== undefined) {
      captureBody.visibility = sanitizeInboundVisibilityInput(body.visibility) ?? "unknown";
    }
    const normalized = await normalizeWebhookCapturePayload(captureBody as unknown as InboundCaptureWebhookPayload, {
      allowLocalFilePaths,
    });
    const explicitRuleId = typeof body.ruleId === "string" && body.ruleId.trim() ? body.ruleId.trim() : undefined;
    const forceBypassDisabled = body.force === true;
    const useAi = typeof body.useAi === "boolean" ? body.useAi : undefined;
    const ruleOverride: Partial<
      Pick<
        SyncRule,
        | "targetPlatforms"
        | "deliveryMode"
        | "verbatimDefault"
        | "triggerTags"
        | "stripTriggerTags"
        | "digestPlatforms"
        | "draftOnlyPlatforms"
      >
    > = {
      ...(normalized.overrideTargets?.length ? { targetPlatforms: normalized.overrideTargets } : {}),
      ...(normalized.overrideDeliveryMode
        ? { deliveryMode: normalized.overrideDeliveryMode as InboundDeliveryMode }
        : {}),
      ...(typeof normalized.overrideVerbatim === "boolean" ? { verbatimDefault: normalized.overrideVerbatim } : {}),
    };
    const result = await inboundSync.ingestPost(normalized.post, {
      ruleId: explicitRuleId,
      ...(Object.keys(ruleOverride).length > 0 ? { ruleOverride } : {}),
      forceBypassDisabled,
      useAi,
    });
    json(res, 200, { ok: true, result });
    return;
  }

  if (req.method === "GET" && path === "/v1/inbound-sync/inbox") {
    const statusParam = (url.searchParams.get("status") || "").trim();
    const sourceKindParam = (url.searchParams.get("sourceKind") || "").trim();
    const limitRaw = url.searchParams.get("limit");
    const limit = limitRaw ? Number(limitRaw) : undefined;
    const items = inboundSync.listInbox({
      ...(statusParam ? { status: statusParam as SyncInboxItemStatus } : {}),
      ...(sourceKindParam ? { sourceKind: sourceKindParam as InboundSourceKind } : {}),
      ...(typeof limit === "number" && Number.isFinite(limit) ? { limit } : {}),
    });
    json(res, 200, { ok: true, result: { items } });
    return;
  }

  const inboundInboxActionMatch =
    req.method === "POST" ? path.match(/^\/v1\/inbound-sync\/inbox\/([^/]+)\/(approve|digest|reject|cancel)$/) : null;
  if (inboundInboxActionMatch?.[1] && inboundInboxActionMatch[2]) {
    const id = decodeURIComponent(inboundInboxActionMatch[1]);
    const action = inboundInboxActionMatch[2];
    const body = await readBody(req);
    const note = typeof body.note === "string" ? body.note : undefined;
    if (action === "approve") {
      let selectedPlatforms = Array.isArray(body.selectedPlatforms)
        ? body.selectedPlatforms.map((p) => String(p).trim()).filter(Boolean)
        : undefined;
      let overrides =
        body.overrides && typeof body.overrides === "object" && !Array.isArray(body.overrides)
          ? { ...(body.overrides as Record<string, { title?: string; content?: string; tags?: string[] }>) }
          : undefined;

      if (Array.isArray(body.targets)) {
        const derivedSelected: string[] = [];
        const derivedOverrides: Record<string, { title?: string; content?: string; tags?: string[] }> = {
          ...(overrides ?? {}),
        };
        for (const rawTarget of body.targets) {
          if (!rawTarget || typeof rawTarget !== "object" || Array.isArray(rawTarget)) continue;
          const targetObj = rawTarget as Record<string, unknown>;
          const platform = typeof targetObj.platform === "string" ? targetObj.platform.trim() : "";
          if (!platform) continue;
          if (targetObj.selected !== false) {
            derivedSelected.push(platform);
          }
          const entry: { title?: string; content?: string; tags?: string[] } = {
            ...(derivedOverrides[platform] ?? {}),
          };
          if (typeof targetObj.title === "string") entry.title = targetObj.title;
          if (typeof targetObj.content === "string") entry.content = targetObj.content;
          if (Array.isArray(targetObj.tags)) {
            entry.tags = targetObj.tags.map((tag) => String(tag).trim()).filter(Boolean);
          }
          if (entry.title !== undefined || entry.content !== undefined || entry.tags !== undefined) {
            derivedOverrides[platform] = entry;
          }
        }
        if (!selectedPlatforms) {
          selectedPlatforms = derivedSelected;
        }
        if (Object.keys(derivedOverrides).length > 0) {
          overrides = derivedOverrides;
        }
      }

      const result = await inboundSync.approveInboxItem(id, { selectedPlatforms, overrides, note });
      json(res, 200, { ok: true, result });
      return;
    }
    if (action === "digest") {
      const result = inboundSync.digestInboxItem(id, note);
      json(res, 200, { ok: true, result });
      return;
    }
    if (action === "reject") {
      const item = inboundSync.rejectInboxItem(id, note);
      json(res, 200, { ok: true, result: { item } });
      return;
    }
    const item = inboundSync.cancelGraceItem(id, note);
    json(res, 200, { ok: true, result: { item } });
    return;
  }

  if (req.method === "GET" && path === "/v1/inbound-sync/shortcut-blueprint") {
    const cloudOriginParam = (url.searchParams.get("cloudOrigin") || "").trim();
    const blueprint = inboundSync.buildIosShortcutBlueprint({
      localOrigin: `http://127.0.0.1:${port}`,
      ...(cloudOriginParam ? { cloudOrigin: cloudOriginParam } : {}),
    });
    json(res, 200, { ok: true, result: blueprint });
    return;
  }

  if (req.method === "GET" && path === "/v1/inbound-sync/audit") {
    const limitRaw = url.searchParams.get("limit");
    const limit = limitRaw && Number.isFinite(Number(limitRaw)) ? Number(limitRaw) : 100;
    json(res, 200, { ok: true, result: { entries: inboundSync.listAudit(limit) } });
    return;
  }

  json(res, 404, { ok: false, error: { code: "NOT_FOUND", message: "Unknown endpoint." } });
}

export async function startBridge(): Promise<{ port: number; configPath: string }> {
  await loadConfig();
  await driftBreaker.load();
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
  if (!officialApiHealthTimer && process.env.POSTPILOT_DISABLE_OFFICIAL_API_HEALTH_TIMER !== "1") {
    officialApiHealthTimer = setInterval(() => {
      void checkOfficialApiHealth().catch((err) => {
        console.error("[official-api-health] check error:", err instanceof Error ? err.message : String(err));
      });
    }, OFFICIAL_API_HEALTH_INTERVAL_MS);
    officialApiHealthTimer.unref();
  }
  if (!inboundSyncTimer && process.env.POSTPILOT_DISABLE_INBOUND_SYNC_TIMER !== "1") {
    inboundSyncTimer = setInterval(() => {
      void (async () => {
        try {
          await inboundSync.tickGraceItems();
          if (inboundSync.getStatus().globalEnabled) {
            await pollEnabledInboundSources({ respectInterval: true });
          }
        } catch (err) {
          console.error("[inbound-sync] tick error:", err instanceof Error ? err.message : String(err));
        }
      })();
    }, INBOUND_SYNC_POLL_TICK_MS);
    inboundSyncTimer.unref();
  }
  if (process.env.POSTPILOT_DISABLE_CLOUD_RUNNER_AUTOSTART !== "1") {
    void readCloudRunnerConfig()
      .then((cfg) => (cfg ? startCloudRunnerDaemon({ autoStart: true }) : undefined))
      .catch((err) => {
        cloudRunnerLastError = err instanceof Error ? err.message : String(err);
      });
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
