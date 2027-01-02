// 24/7 Autonomous Drip Scheduler for PostPilot Local Agent Hub.
// Persists multi-platform publishing jobs in ${POSTPILOT_HOME}/autonomous-queue.json (0600),
// stages local media durably in ${POSTPILOT_HOME}/autonomous-media/ via APFS copy-on-write clone,
// enforces platform quota windows (B站 7-slot native schedule cap, 快手 4/day rolling window),
// executes due-time direct publishing for platforms without native schedulers (知乎/微博/动态),
// routes certified 微信公众号 articles through official API with automatic browser fallback,
// and auto-pauses on human gates (login/QR/CAPTCHA) with 1-click resume.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createReadStream, constants as fsConstants } from "node:fs";
import { chmod, copyFile, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sanitizeWeixinChannelShortTitle } from "../core/adapt.js";
import type { SyncLineageMeta } from "../core/inbound-sync-types.js";
import { formatMediaPreflightError, validateJobMediaPreflight } from "../core/media-preflight.js";
import { findNextOptimalWindowMs, getPlatformOptimalScheduleProfile } from "../core/optimal-publish-windows.js";
import {
  getPlatformIntegrationSettings,
  resolvePlatformSettingsKey,
  validateAndMergePlatformSettings,
} from "../core/platform-settings.js";
import { getPlatformRateLimitPolicy } from "../core/rate-limits.js";
import { type ExecutionTier, UNSAFE_LINKEDIN_DOM_ENV_FLAG, UNSAFE_META_DOM_ENV_FLAG } from "../core/top18-channels.js";
import {
  type XUrlLinkMode,
  banProtectionReason,
  isDomInjectionBanProtected,
  routePublishExecution,
} from "../engines/hybrid-router.js";
import {
  type OfficialApiPublishParams,
  type OfficialApiPublishReceipt,
  executeLocalOfficialApiPublish,
  extractOfficialTargetId,
  isLocalOfficialApiConfiguredForPlatform,
  resolveOfficialProviderForPlatform,
  updatePinterestPin,
  updateYouTubeVideoMetadata,
} from "../engines/official-apis.js";
import {
  type WeChatMpPublishParams,
  type WeChatMpPublishReceipt,
  executeLocalWeChatMpPublish,
  readLocalWeChatMpConfig,
  resolvePostPilotHome,
} from "../engines/wechat-mp.js";
import { normalizeAccountKey } from "./accounts-registry.js";

export type AutonomousJobStrategy = "cloud_wechat_mp_api" | "official_api" | "native_schedule" | "due_time_direct";

export type AutonomousJobStatus =
  | "draft"
  | "pending"
  | "running"
  | "waiting_quota_window"
  | "paused_human_action"
  | "completed"
  | "failed"
  | "cancelled";

export interface AutonomousCommentItem {
  content: string;
  mediaPaths?: string[];
  delayMinutes?: number;
  status?: "pending" | "posted" | "scheduled_followup" | "skipped" | "failed";
  commentId?: string;
  dueAtMs?: number;
  error?: string;
}

export interface AutonomousMediaPayload {
  videoPath?: string;
  coverPath?: string;
  verticalCoverPath?: string;
  horizontalCoverPath?: string;
  audioPath?: string;
  imagePaths?: string[];
}

export interface AutonomousQueueJob {
  id: string;
  seriesId: string;
  clipId?: string;
  platform: string;
  accountId?: string;
  accountName?: string;
  profileId?: string;
  groupId?: string;
  contentType: "dynamic" | "article" | "video" | "podcast";
  strategy: AutonomousJobStrategy;
  status: AutonomousJobStatus;
  scheduledAt: string;
  scheduledAtMs: number;
  nextAttemptAtMs: number;
  attempts: number;
  maxAttempts: number;
  transportRetries?: number;
  title: string;
  content: string;
  description?: string;
  digest?: string;
  htmlContent?: string;
  markdownContent?: string;
  tags: string[];
  category?: string;
  original?: boolean;
  media?: AutonomousMediaPayload;
  sourceMedia?: AutonomousMediaPayload;
  autoPublish: boolean;
  sourceClient: string;
  lastTaskId?: string;
  lastReason?: string;
  lastError?: string;
  humanActionReason?: string;
  resultUrl?: string;
  releaseId?: string;
  settings?: Record<string, unknown>;
  wechatDraftMediaId?: string;
  wechatPublishId?: string;
  firstComment?: string;
  firstCommentStatus?: "pending" | "posted" | "scheduled_followup" | "skipped" | "failed";
  firstCommentId?: string;
  firstCommentError?: string;
  firstCommentDueAtMs?: number;
  comments?: AutonomousCommentItem[];
  officialApiProvider?: string;
  officialApiRemoteId?: string;
  executionTier?: ExecutionTier;
  linkHandlingMode?: "keep" | "route_local_extension" | "route_cloud_residential" | "first_comment_cta";
  estimatedTaxSavedUsd?: number;
  preferNativeSchedule?: boolean;
  routeReason?: string;
  platformWorkId?: string;
  linkStatus?: "pending" | "ready" | "failed";
  linkMeta?: Record<string, unknown>;
  materialId?: string;
  voicePresetId?: string;
  priority?: "normal" | "impromptu";
  syncLineage?: SyncLineageMeta;
  lastUpdatedAt?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface UpdatePublishedJobPatch {
  title?: string;
  description?: string;
  content?: string;
  tags?: string[];
  categoryId?: string;
  privacyStatus?: "public" | "unlisted" | "private";
  embeddable?: boolean;
  containsSyntheticMedia?: boolean;
  selfDeclaredMadeForKids?: boolean;
  link?: string;
  altText?: string;
  boardId?: string;
}

export interface RecoverablePausedPlatformGroup {
  platform: string;
  accountKey: string;
  count: number;
  jobIds: string[];
  reasons: string[];
  earliestScheduledAt: string | null;
}

export interface RecoverablePausedSummary {
  recoverableTotal: number;
  excludedUncertainCount: number;
  stillOfflinePausedCount: number;
  onlinePlatforms: string[];
  platforms: RecoverablePausedPlatformGroup[];
}

export interface AutonomousPlatformSummary {
  platform: string;
  draft: number;
  pending: number;
  running: number;
  waitingQuota: number;
  pausedHuman: number;
  completed: number;
  failed: number;
  cancelled: number;
}

export interface AutonomousAccountSummary {
  publishedCount: number;
  queuedCount: number;
  pausedCount: number;
  lastPublishedAt: string | null;
}

export interface AutonomousQueueSummary {
  total: number;
  draft: number;
  pending: number;
  waitingQuota: number;
  pausedHuman: number;
  running: number;
  completed: number;
  failed: number;
  cancelled: number;
  nextRunAt: string | null;
  updatedAt: string;
  pausedPlatforms: string[];
  byPlatform: AutonomousPlatformSummary[];
  byAccount?: Record<string, AutonomousAccountSummary>;
}

export interface EnqueueItemInput {
  clipId?: string;
  title?: string;
  content?: string;
  description?: string;
  digest?: string;
  htmlContent?: string;
  markdownContent?: string;
  contentType?: "dynamic" | "article" | "video" | "podcast";
  tags?: string[];
  category?: string;
  original?: boolean;
  platforms?: string[];
  accountId?: string;
  accountName?: string;
  profileId?: string;
  groupId?: string;
  materialId?: string;
  voicePresetId?: string;
  priority?: "normal" | "impromptu";
  syncLineage?: SyncLineageMeta;
  scheduleMode?: "schedule" | "draft";
  settings?: Record<string, unknown>;
  /** Optional map of platformName -> list of target account descriptors for simultaneous multi-account publishing */
  platformAccounts?: Record<string, Array<string | { accountId: string; accountName?: string; profileId?: string }>>;
  scheduledPublishTime?: string | number;
  preferNativeSchedule?: boolean;
  xUrlMode?: XUrlLinkMode;
  firstComment?: string;
  comments?: Array<string | { content: string; mediaPaths?: string[]; delayMinutes?: number }>;
  commentDelayMinutes?: number;
  autoPublish?: boolean;
  videoPath?: string;
  coverPath?: string;
  verticalCoverPath?: string;
  horizontalCoverPath?: string;
  audioPath?: string;
  imagePaths?: string[];
  mediaHints?: AutonomousMediaPayload | null;
  sourceMedia?: AutonomousMediaPayload | null;
  variants?: Record<string, Record<string, unknown>>;
}

export interface EnqueueRequest extends EnqueueItemInput {
  seriesId?: string;
  startAt?: string | number;
  intervalMinutes?: number;
  autoStagger?: boolean;
  useOptimalWindow?: boolean;
  forceDuplicate?: boolean;
  sourceClient?: string;
  items?: EnqueueItemInput[];
  seedBilibiliActiveSlots?: Array<string | number>;
  seedKuaishouRecentDispatches?: Array<string | number>;
}

export interface UpdateQueueJobPatch {
  title?: string;
  content?: string;
  description?: string;
  tags?: string[];
  category?: string;
  accountId?: string;
  accountName?: string;
  profileId?: string;
  groupId?: string;
  materialId?: string;
  voicePresetId?: string;
  scheduledPublishTime?: string | number;
  preferNativeSchedule?: boolean;
  xUrlMode?: XUrlLinkMode;
  firstComment?: string;
  comments?: Array<string | { content: string; mediaPaths?: string[]; delayMinutes?: number }>;
  settings?: Record<string, unknown>;
  media?: Partial<AutonomousMediaPayload>;
  sourceMedia?: Partial<AutonomousMediaPayload>;
}

export interface CancelQueueJobsFilter {
  jobId?: string;
  jobIds?: string[];
  platform?: string;
  seriesId?: string;
  status?: "draft" | "pending" | "waiting_quota_window" | "paused_human_action" | "failed" | "all_active";
}

export interface PurgeQueueHistoryFilter {
  statuses?: Array<"completed" | "cancelled" | "failed">;
  platform?: string;
  seriesId?: string;
  jobId?: string;
}

export interface SchedulerDispatchOutcome {
  ok: boolean;
  taskId?: string;
  targetStatus?: string;
  reason?: string;
  error?: string;
  url?: string;
  firstCommentStatus?: AutonomousQueueJob["firstCommentStatus"];
  firstCommentReason?: string;
}

export interface SchedulerDeps {
  isExtensionConnected: (profileId?: string) => boolean;
  dispatchBrowserPublish: (input: {
    platform: string;
    syncData: Record<string, unknown>;
    autoPublish: boolean;
    accountId?: string;
    profileId?: string;
  }) => Promise<SchedulerDispatchOutcome>;
  dispatchFirstComment?: (input: {
    platform: string;
    url?: string;
    remoteId?: string;
    comment: string;
    accountId?: string;
    profileId?: string;
  }) => Promise<{ ok: boolean; status: "posted" | "skipped" | "failed"; commentId?: string; reason?: string }>;
  onHumanGate?: (input: {
    platform: string;
    accountId?: string;
    profileId?: string;
    reason: string;
  }) => Promise<void> | void;
  onJobCompleted?: (job: AutonomousQueueJob) => void;
  executeWeChatMp?: (params: WeChatMpPublishParams) => Promise<WeChatMpPublishReceipt>;
  isWeChatMpConfigured?: () => Promise<boolean>;
  executeOfficialApi?: (params: OfficialApiPublishParams) => Promise<OfficialApiPublishReceipt>;
  isOfficialApiConfigured?: (platform: string, accountId?: string) => Promise<boolean>;
  isPlatformBlocked?: (platform: string) => { blocked: boolean; reason?: string };
  verifyPublishedWork?: (input: {
    platform: string;
    platformWorkId: string;
    accountId?: string;
    profileId?: string;
    linkMeta?: Record<string, unknown>;
  }) => Promise<{
    ok: boolean;
    url?: string;
    linkStatus?: "pending" | "ready" | "failed";
    linkMeta?: Record<string, unknown>;
    error?: string;
  }>;
  updateOfficialPublishedWork?: (input: {
    provider: "youtube" | "pinterest";
    workId: string;
    patch: UpdatePublishedJobPatch;
    accountId?: string;
  }) => Promise<{
    ok: boolean;
    updatedFields?: string[];
    url?: string;
    code?: string;
    errmsg?: string;
  }>;
  nowMs?: () => number;
  pacingMs?: number;
  perPlatformUploadCooldownMs?: number;
  enforceDailySafetyCaps?: boolean;
  platformDailyCapOverrides?: Record<string, number>;
  bilibiliMaxActive?: number;
  kuaishouMaxPer24h?: number;
  quotaRetryDelayMs?: number;
  uploadTimeoutRetryMs?: number;
}

interface PersistedQueueState {
  schema: "postpilot.autonomous-queue/v1";
  updatedAt: string;
  platformActiveSlots: Record<string, number[]>;
  platformRecentDispatches: Record<string, number[]>;
  jobs: AutonomousQueueJob[];
}

const NATIVE_SCHEDULE_PLATFORMS = new Set([
  "VIDEO_BILIBILI",
  "VIDEO_DOUYIN",
  "VIDEO_KUAISHOU",
  "VIDEO_REDNOTE",
  "VIDEO_WEIXINCHANNEL",
  "VIDEO_YOUTUBE",
  "ARTICLE_CSDN",
]);

const HUMAN_GATE_REASONS = new Set([
  "login_required",
  "captcha_required",
  "qr_required",
  "sms_required",
  "account_restricted",
  "human_review_required",
]);

const UNCERTAIN_PUBLISH_HUMAN_REASON = "publish_outcome_uncertain";
const UNCERTAIN_PAUSE_NEXT_ATTEMPT_MS = Date.parse("2099-01-01T00:00:00.000Z");
const UNCERTAIN_PUBLISH_PLAIN_ERROR =
  "已提交到平台但未确认结果，为防重复发布已自动暂停；请先在平台确认是否已发出，再决定标记完成或手动重试。";
const UNCERTAIN_PUBLISH_OUTCOME_RE =
  /wsAutoPublishUnconfirmed|wsPublicationInterrupted|needs_review|upload_timeout|Timed out waiting for extension publication|EXTENSION_TIMEOUT|publish_outcome_uncertain/i;
const PROVEN_PRE_SUBMIT_HUMAN_REASONS = new Set([
  "login_required",
  "captcha_required",
  "qr_required",
  "sms_required",
  "account_restricted",
]);
const DEDUP_ACTIVE_OR_SETTLED_STATUSES = new Set<AutonomousJobStatus>([
  "draft",
  "pending",
  "running",
  "waiting_quota_window",
  "paused_human_action",
  "completed",
]);

export function isUncertainPublishOutcome(
  outcome:
    | {
        reason?: string | null;
        error?: string | null;
        targetStatus?: string | null;
        humanActionReason?: string | null;
      }
    | null
    | undefined,
): boolean {
  if (!outcome) return false;
  const reasonErrorAndHuman = [outcome.reason, outcome.error, outcome.humanActionReason]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .join(" ");
  if (UNCERTAIN_PUBLISH_OUTCOME_RE.test(reasonErrorAndHuman)) {
    return true;
  }
  const rawReason = typeof outcome.reason === "string" ? outcome.reason.trim() : "";
  const rawError = typeof outcome.error === "string" ? outcome.error.trim() : "";
  if (
    PROVEN_PRE_SUBMIT_HUMAN_REASONS.has(rawReason) ||
    rawError === "wsAutoPublishLoginRequiredNote" ||
    rawError === "wsPublicationCaptchaRequired" ||
    rawError === "wsPublicationNotStarted"
  ) {
    return false;
  }
  return typeof outcome.targetStatus === "string" && UNCERTAIN_PUBLISH_OUTCOME_RE.test(outcome.targetStatus);
}

function isJobUncertainPublish(job: AutonomousQueueJob): boolean {
  return (
    job.humanActionReason === UNCERTAIN_PUBLISH_HUMAN_REASON ||
    isUncertainPublishOutcome({
      reason: job.lastReason,
      error: job.lastError,
      humanActionReason: job.humanActionReason,
    })
  );
}

function normalizeFingerprintText(raw?: string): string {
  return (raw || "").trim().replace(/\s+/g, " ").toLowerCase();
}

function extractCanonicalVideoRef(videoPath?: string): string {
  const raw = (videoPath || "").trim();
  if (!raw) return "";
  const base = basename(raw).replace(/^[0-9a-f]{16}_/i, "");
  return base.toLowerCase();
}

function computeJobContentFingerprint(input: {
  platform: string;
  accountId?: string;
  title?: string;
  content?: string;
  videoPath?: string;
}): string | null {
  const normTitle = normalizeFingerprintText(input.title);
  const normContent = normalizeFingerprintText(input.content);
  const normVideo = extractCanonicalVideoRef(input.videoPath);
  if (!normTitle && !normContent && !normVideo) {
    return null;
  }
  return createHash("sha256")
    .update(JSON.stringify([input.platform.trim(), (input.accountId || "").trim(), normTitle, normContent, normVideo]))
    .digest("hex");
}

function jobLastActivityMs(job: AutonomousQueueJob): number {
  const candidates = [job.createdAt, job.updatedAt, job.completedAt];
  let latest = 0;
  for (const iso of candidates) {
    if (!iso) continue;
    const ms = Date.parse(iso);
    if (Number.isFinite(ms) && ms > latest) latest = ms;
  }
  return latest;
}

const TRANSIENT_TRANSPORT_RE =
  /EXTENSION_NOT_CONNECTED|extension_offline|LOCAL_BRIDGE_OFFLINE|PROFILE_OFFLINE|BRIDGE_NOT_READY|Tabs cannot be edited right now/i;

const SCHEDULER_DIRECT_POST_URL_RE =
  /^https?:\/\/(?:(?:www\.)?youtu\.be\/[A-Za-z0-9_-]{6,}|(?:www\.|m\.)?youtube\.com\/(?:watch\?.*v=[A-Za-z0-9_-]{6,}|shorts\/[A-Za-z0-9_-]{6,})|(?:www\.)?bilibili\.com\/video\/BV[A-Za-z0-9]+|(?:x\.com|twitter\.com)\/[^/]+\/status\/\d+|(?:www\.)?linkedin\.com\/(?:feed\/update\/|posts\/)|(?:www\.)?xiaohongshu\.com\/(?:explore|discovery\/item)\/[A-Za-z0-9]+|(?:www\.)?douyin\.com\/video\/\d+|(?:www\.|zhuanlan\.)?zhihu\.com\/(?:zvideo\/\d+|p\/\d+|pin\/\d+)|(?:www\.)?threads\.(?:com|net)\/@[^/]+\/post\/[A-Za-z0-9_-]+|(?:www\.)?weibo\.com\/\d+\/[A-Za-z0-9]+)/i;

function isDirectPublicPostUrlForScheduler(url?: string): boolean {
  const raw = (url || "").trim();
  return Boolean(raw && SCHEDULER_DIRECT_POST_URL_RE.test(raw));
}

const CORE_PLATFORM_ACCOUNT_KEYS = new Set([
  "bilibili",
  "douyin",
  "rednote",
  "weixinchannel",
  "weixin",
  "kuaishou",
  "zhihu",
  "weibo",
  "youtube",
  "x",
  "linkedin",
  "tiktok",
  "facebook",
  "instagram",
  "threads",
]);

const DEFAULT_PACING_MS = 35_000;
const DEFAULT_DRIP_INTERVAL_MINUTES = 60;
const MIN_NATIVE_SCHEDULE_LEAD_MS = 125 * 60_000;
const DEFAULT_QUOTA_RETRY_MS = 30 * 60_000;
const DEFAULT_BILIBILI_MAX_ACTIVE = 7;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

function ceilTo15Min(ms: number): number {
  const step = 15 * 60_000;
  return Math.ceil(ms / step) * step;
}

function normalizeMediaObject(
  raw: AutonomousMediaPayload | null | undefined,
  excludeDirPrefix?: string,
): AutonomousMediaPayload | undefined {
  if (!raw) return undefined;
  const pick = (val: unknown): string | undefined => {
    const local = resolveLocalPath(val);
    if (!local) return undefined;
    if (excludeDirPrefix && local.startsWith(`${excludeDirPrefix}/`)) return undefined;
    return local;
  };
  const videoPath = pick(raw.videoPath);
  const coverPath = pick(raw.coverPath);
  const verticalCoverPath = pick(raw.verticalCoverPath);
  const horizontalCoverPath = pick(raw.horizontalCoverPath);
  const audioPath = pick(raw.audioPath);
  const imagePaths = Array.isArray(raw.imagePaths)
    ? raw.imagePaths.map((p) => pick(p)).filter((p): p is string => Boolean(p))
    : undefined;
  if (!videoPath && !coverPath && !verticalCoverPath && !horizontalCoverPath && !audioPath && !imagePaths?.length) {
    return undefined;
  }
  return {
    ...(videoPath ? { videoPath } : {}),
    ...(coverPath ? { coverPath } : {}),
    ...(verticalCoverPath ? { verticalCoverPath } : {}),
    ...(horizontalCoverPath ? { horizontalCoverPath } : {}),
    ...(audioPath ? { audioPath } : {}),
    ...(imagePaths?.length ? { imagePaths } : {}),
  };
}

function mergeMediaPayloads(
  base?: AutonomousMediaPayload,
  override?: AutonomousMediaPayload,
): AutonomousMediaPayload | undefined {
  if (!base && !override) return undefined;
  const merged: AutonomousMediaPayload = {
    ...(base ?? {}),
    ...(override ?? {}),
  };
  if (
    !merged.videoPath &&
    !merged.coverPath &&
    !merged.verticalCoverPath &&
    !merged.horizontalCoverPath &&
    !merged.audioPath &&
    !merged.imagePaths?.length
  ) {
    return undefined;
  }
  return merged;
}

function parseTimestampMs(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return Math.floor(raw);
  if (typeof raw === "string" && raw.trim()) {
    const num = Number(raw.trim());
    if (Number.isFinite(num) && num > 1_000_000_000_000) return Math.floor(num);
    const parsed = Date.parse(raw.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

function resolveLocalPath(raw: unknown): string | null {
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
  if (/^https?:\/\//i.test(trimmed) || /^data:/i.test(trimmed) || /^blob:/i.test(trimmed)) {
    return null;
  }
  return isAbsolute(trimmed) ? trimmed : null;
}

export async function computeFileMd5Hex(filePath: string): Promise<string> {
  const localPath = resolveLocalPath(filePath) ?? String(filePath || "").trim();
  if (!localPath) {
    throw new Error("FILE_PATH_REQUIRED");
  }
  const info = await stat(localPath);
  if (!info.isFile()) {
    throw new Error(`NOT_A_REGULAR_FILE: ${localPath}`);
  }
  return await new Promise<string>((resolveHash, rejectHash) => {
    const hash = createHash("md5");
    const stream = createReadStream(localPath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", rejectHash);
    stream.on("end", () => resolveHash(hash.digest("hex")));
  });
}

function isQuotaLimitFailure(outcome: SchedulerDispatchOutcome): boolean {
  const reason = (outcome.reason || "").toLowerCase();
  const err = (outcome.error || "").toLowerCase();
  if (reason === "daily_quota_reached" || reason === "schedule_quota_reached" || reason === "quota_window_full") {
    return true;
  }
  return /上限|最多.*定时|每日.*次数|quota|rate.?limit|daily.?limit|too many scheduled/i.test(`${reason} ${err}`);
}

export class AutonomousDripScheduler {
  private readonly deps: SchedulerDeps;
  private state: PersistedQueueState = {
    schema: "postpilot.autonomous-queue/v1",
    updatedAt: new Date().toISOString(),
    platformActiveSlots: {},
    platformRecentDispatches: {},
    jobs: [],
  };
  private loaded = false;
  private tickInFlight = false;
  private lastBrowserDispatchAtMs = 0;

  constructor(deps: SchedulerDeps) {
    this.deps = deps;
  }

  private now(): number {
    return this.deps.nowMs ? this.deps.nowMs() : Date.now();
  }

  private queueFilePath(): string {
    return join(resolvePostPilotHome(), "autonomous-queue.json");
  }

  private mediaStageDir(): string {
    return join(resolvePostPilotHome(), "autonomous-media");
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const parsed = JSON.parse(await readFile(this.queueFilePath(), "utf8")) as Partial<PersistedQueueState>;
      if (parsed && Array.isArray(parsed.jobs)) {
        let normalizedLegacy = false;
        const normalizedJobs = parsed.jobs.map((rawJob) => {
          let job: AutonomousQueueJob;
          if (rawJob.status === "running") {
            const nowIso = new Date(this.now()).toISOString();
            if (typeof rawJob.platformWorkId === "string" && rawJob.platformWorkId.trim()) {
              // At-Most-Once checkpoint invariant: workId already persisted on platform -> finalize ONLY, never re-upload.
              const cleanWorkId = rawJob.platformWorkId.trim();
              job = {
                ...rawJob,
                status: "completed" as const,
                platformWorkId: cleanWorkId,
                releaseId: rawJob.releaseId || cleanWorkId,
                officialApiRemoteId: rawJob.officialApiRemoteId || cleanWorkId,
                linkStatus: rawJob.resultUrl ? "ready" : (rawJob.linkStatus ?? "pending"),
                lastReason: "crash_recovery_finalized_from_checkpoint",
                lastError: undefined,
                humanActionReason: undefined,
                completedAt: rawJob.completedAt || nowIso,
                updatedAt: nowIso,
                lastUpdatedAt: nowIso,
              };
            } else {
              const diag = [rawJob.lastReason, rawJob.lastError]
                .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
                .join(" / ");
              const suffix = diag ? `${diag}; crash_recovery_while_running` : "crash_recovery_while_running";
              job = {
                ...rawJob,
                status: "paused_human_action" as const,
                humanActionReason: UNCERTAIN_PUBLISH_HUMAN_REASON,
                lastReason: UNCERTAIN_PUBLISH_HUMAN_REASON,
                lastError: `${UNCERTAIN_PUBLISH_PLAIN_ERROR} (${suffix})`,
                nextAttemptAtMs: UNCERTAIN_PAUSE_NEXT_ATTEMPT_MS,
                updatedAt: nowIso,
                lastUpdatedAt: nowIso,
              };
            }
            normalizedLegacy = true;
          } else {
            job = { ...rawJob };
          }
          if (typeof job.profileId === "string" && /^browser-[a-z0-9_-]+$/i.test(job.profileId.trim())) {
            const { profileId: _stripped, ...rest } = job;
            job = rest;
            normalizedLegacy = true;
          }
          if (typeof job.accountId === "string" && /:browser-[a-z0-9_-]+:/i.test(job.accountId)) {
            job = { ...job, accountId: job.accountId.replace(/:browser-[a-z0-9_-]+:/gi, ":profile-default:") };
            normalizedLegacy = true;
          }
          return job;
        });
        this.state = {
          schema: "postpilot.autonomous-queue/v1",
          updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date(this.now()).toISOString(),
          platformActiveSlots:
            parsed.platformActiveSlots && typeof parsed.platformActiveSlots === "object"
              ? parsed.platformActiveSlots
              : {},
          platformRecentDispatches:
            parsed.platformRecentDispatches && typeof parsed.platformRecentDispatches === "object"
              ? parsed.platformRecentDispatches
              : {},
          jobs: normalizedJobs,
        };
        if (normalizedLegacy) {
          await this.save();
        }
      }
    } catch {
      // First run or clean state
    }
  }

  async save(): Promise<void> {
    const home = resolvePostPilotHome();
    await mkdir(home, { recursive: true, mode: 0o700 });
    this.state.updatedAt = new Date(this.now()).toISOString();
    const target = this.queueFilePath();
    const tmp = `${target}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
    await writeFile(tmp, `${JSON.stringify(this.state, null, 2)}\n`, { mode: 0o600 });
    await chmod(tmp, 0o600);
    await rename(tmp, target);
  }

  private async stageOneFile(
    rawPath: string | undefined,
    stagedCache?: Map<string, string>,
  ): Promise<string | undefined> {
    if (!rawPath) return undefined;
    const localPath = resolveLocalPath(rawPath);
    if (!localPath) return rawPath;
    const dir = this.mediaStageDir();
    if (localPath.startsWith(`${dir}/`)) return localPath;
    const cached = stagedCache?.get(localPath);
    if (cached) return cached;
    const info = await stat(localPath).catch(() => null);
    if (!info?.isFile()) {
      throw new Error(`LOCAL_MEDIA_NOT_FOUND: ${localPath}`);
    }
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const safeName = basename(localPath).replace(/[/\\]/g, "_");
    const dest = join(dir, `${randomBytes(8).toString("hex")}_${safeName}`);
    await copyFile(localPath, dest, fsConstants.COPYFILE_FICLONE).catch(() => copyFile(localPath, dest));
    stagedCache?.set(localPath, dest);
    return dest;
  }

  private async stageMediaPayload(
    raw?: AutonomousMediaPayload | null,
    stagedCache?: Map<string, string>,
  ): Promise<AutonomousMediaPayload | undefined> {
    if (!raw) return undefined;
    const videoPath = await this.stageOneFile(raw.videoPath, stagedCache);
    const coverPath = await this.stageOneFile(raw.coverPath, stagedCache);
    const verticalCoverPath = await this.stageOneFile(raw.verticalCoverPath, stagedCache);
    const horizontalCoverPath = await this.stageOneFile(raw.horizontalCoverPath, stagedCache);
    const audioPath = await this.stageOneFile(raw.audioPath, stagedCache);
    const imagePaths = Array.isArray(raw.imagePaths)
      ? ((await Promise.all(raw.imagePaths.map((p) => this.stageOneFile(p, stagedCache)))).filter(Boolean) as string[])
      : undefined;
    if (!videoPath && !coverPath && !verticalCoverPath && !horizontalCoverPath && !audioPath && !imagePaths?.length) {
      return undefined;
    }
    return {
      ...(videoPath ? { videoPath } : {}),
      ...(coverPath ? { coverPath } : {}),
      ...(verticalCoverPath ? { verticalCoverPath } : {}),
      ...(horizontalCoverPath ? { horizontalCoverPath } : {}),
      ...(audioPath ? { audioPath } : {}),
      ...(imagePaths?.length ? { imagePaths } : {}),
    };
  }

  private async attachWeixinChannelLinkMeta(
    job: AutonomousQueueJob,
    opts?: { forceRehash?: boolean },
  ): Promise<boolean> {
    if (job.platform !== "VIDEO_WEIXINCHANNEL") return false;
    if (isDirectPublicPostUrlForScheduler(job.resultUrl)) {
      if (job.linkStatus !== "ready") {
        job.linkStatus = "ready";
        return true;
      }
      return false;
    }

    const candidatePath =
      job.media?.videoPath ||
      job.sourceMedia?.videoPath ||
      job.media?.imagePaths?.[0] ||
      job.sourceMedia?.imagePaths?.[0];
    const existingMd5 =
      typeof job.linkMeta?.mediaMd5sum === "string" && /^[0-9a-f]{32}$/i.test(job.linkMeta.mediaMd5sum)
        ? job.linkMeta.mediaMd5sum.toLowerCase()
        : undefined;
    let mediaMd5sum = existingMd5;
    if (candidatePath && (!mediaMd5sum || opts?.forceRehash)) {
      mediaMd5sum = await computeFileMd5Hex(candidatePath).catch(() => existingMd5);
    }

    const prevStatus = job.linkStatus;
    const prevMd5 = job.linkMeta?.mediaMd5sum;
    const prevScheduled = job.linkMeta?.scheduledTime;
    const nextMeta: Record<string, unknown> = {
      ...(job.linkMeta ?? {}),
      ...(mediaMd5sum ? { mediaMd5sum } : {}),
      scheduledTime: job.scheduledAt,
    };
    job.linkStatus = "pending";
    job.linkMeta = nextMeta;
    return prevStatus !== "pending" || prevMd5 !== nextMeta.mediaMd5sum || prevScheduled !== nextMeta.scheduledTime;
  }

  private async ensureJobMediaStaged(job: AutonomousQueueJob): Promise<boolean> {
    const src = job.sourceMedia;
    const cur = job.media;
    if (!src && !cur) return false;

    const singleFields = ["videoPath", "coverPath", "verticalCoverPath", "horizontalCoverPath", "audioPath"] as const;
    const nextMedia: AutonomousMediaPayload = { ...(cur ?? {}) };
    let changed = false;

    for (const field of singleFields) {
      const stagedPath = nextMedia[field];
      const sourcePath = src?.[field];
      if (stagedPath) {
        const local = resolveLocalPath(stagedPath);
        const exists = local ? Boolean((await stat(local).catch(() => null))?.isFile()) : false;
        if (exists) {
          if (local && !local.startsWith(`${this.mediaStageDir()}/`)) {
            if (!job.sourceMedia) job.sourceMedia = {};
            if (!job.sourceMedia[field]) job.sourceMedia[field] = local;
            nextMedia[field] = await this.stageOneFile(local);
            changed = true;
          }
          continue;
        }
      }
      if (sourcePath) {
        nextMedia[field] = await this.stageOneFile(sourcePath);
        changed = true;
      } else if (stagedPath) {
        throw new Error(`LOCAL_MEDIA_NOT_FOUND: ${stagedPath}`);
      }
    }

    const curImages = Array.isArray(cur?.imagePaths) ? (cur?.imagePaths ?? []) : [];
    const srcImages = Array.isArray(src?.imagePaths) ? (src?.imagePaths ?? []) : [];
    if (curImages.length > 0 || srcImages.length > 0) {
      const count = Math.max(curImages.length, srcImages.length);
      const nextImages: string[] = [];
      for (let i = 0; i < count; i += 1) {
        const curImg = curImages[i];
        const srcImg = srcImages[i];
        if (curImg) {
          const local = resolveLocalPath(curImg);
          const exists = local ? Boolean((await stat(local).catch(() => null))?.isFile()) : false;
          if (exists) {
            if (local && !local.startsWith(`${this.mediaStageDir()}/`)) {
              if (!job.sourceMedia) job.sourceMedia = {};
              if (!Array.isArray(job.sourceMedia.imagePaths)) job.sourceMedia.imagePaths = [...curImages];
              nextImages.push((await this.stageOneFile(local)) || local);
              changed = true;
            } else {
              nextImages.push(curImg);
            }
            continue;
          }
        }
        if (srcImg) {
          const restaged = await this.stageOneFile(srcImg);
          if (restaged) nextImages.push(restaged);
          changed = true;
        } else if (curImg) {
          throw new Error(`LOCAL_MEDIA_NOT_FOUND: ${curImg}`);
        }
      }
      if (nextImages.length > 0) nextMedia.imagePaths = nextImages;
    }

    if (changed) {
      job.media = nextMedia;
    }
    return changed;
  }

  private async cleanupUnusedMedia(): Promise<void> {
    const dir = this.mediaStageDir();
    const activeFiles = new Set<string>();
    for (const job of this.state.jobs) {
      // Only release staged files once a job is completed or cancelled.
      // Failed jobs keep their staged files so 1-click retry works offline or across restarts.
      if (job.status === "completed" || job.status === "cancelled") continue;
      const m = job.media;
      if (!m) continue;
      for (const p of [m.videoPath, m.coverPath, m.verticalCoverPath, m.horizontalCoverPath, m.audioPath]) {
        if (p) activeFiles.add(p);
      }
      if (Array.isArray(m.imagePaths)) {
        for (const p of m.imagePaths) activeFiles.add(p);
      }
      if (Array.isArray(job.comments)) {
        for (const c of job.comments) {
          if (Array.isArray(c.mediaPaths)) {
            for (const p of c.mediaPaths) activeFiles.add(p);
          }
        }
      }
    }
    const entries = await readdir(dir).catch(() => []);
    for (const name of entries) {
      const full = join(dir, name);
      if (!activeFiles.has(full)) {
        await unlink(full).catch(() => undefined);
      }
    }
  }

  private quotaScopeKey(platform: string, accountId?: string): string {
    return accountId ? `${platform}::${accountId}` : platform;
  }

  private sameAccountScope(
    a: { platform: string; accountId?: string },
    b: { platform: string; accountId?: string },
  ): boolean {
    return a.platform === b.platform && (a.accountId || "") === (b.accountId || "");
  }

  private prunePlatformCounters(now: number): void {
    for (const [key, list] of Object.entries(this.state.platformActiveSlots)) {
      if (key === "VIDEO_BILIBILI" || key.startsWith("VIDEO_BILIBILI::")) {
        this.state.platformActiveSlots[key] = (list ?? []).filter((ts) => ts > now);
      }
    }
    for (const [key, list] of Object.entries(this.state.platformRecentDispatches)) {
      const pruned = (list ?? []).filter((ts) => now - ts < ONE_DAY_MS);
      if (pruned.length > 0) {
        this.state.platformRecentDispatches[key] = pruned;
      } else {
        delete this.state.platformRecentDispatches[key];
      }
    }
  }

  private resolveDailyCap(platform: string): number {
    const explicit = this.deps.platformDailyCapOverrides?.[platform];
    if (typeof explicit === "number" && Number.isFinite(explicit) && explicit >= 1) {
      return Math.floor(explicit);
    }
    if (platform === "VIDEO_KUAISHOU" && typeof this.deps.kuaishouMaxPer24h === "number") {
      return Math.max(1, Math.floor(this.deps.kuaishouMaxPer24h));
    }
    return getPlatformRateLimitPolicy(platform).safeDailyMax;
  }

  private collectPlatformRecent24hTimestamps(now: number, platform: string, accountId?: string): number[] {
    this.prunePlatformCounters(now);
    const scopeKey = this.quotaScopeKey(platform, accountId);
    const merged = new Set<number>();
    for (const ts of this.state.platformRecentDispatches[scopeKey] ?? []) {
      if (ts > 0 && now - ts < ONE_DAY_MS) merged.add(ts);
    }
    for (const job of this.state.jobs) {
      if (job.status !== "completed") continue;
      if (!this.sameAccountScope(job, { platform, accountId })) continue;
      const doneMs = Date.parse(job.completedAt || job.updatedAt || "");
      if (Number.isFinite(doneMs) && doneMs > 0 && now - doneMs < ONE_DAY_MS) {
        merged.add(doneMs);
      }
    }
    return [...merged].sort((a, b) => a - b);
  }

  private recordPlatformDispatch(platform: string, accountId: string | undefined, timestampMs: number): void {
    const scopeKey = this.quotaScopeKey(platform, accountId);
    const list = this.state.platformRecentDispatches[scopeKey] ?? [];
    if (!list.includes(timestampMs)) {
      list.push(timestampMs);
      this.state.platformRecentDispatches[scopeKey] = list;
    }
  }

  private countBilibiliActiveSlots(now: number, accountId?: string): number {
    this.prunePlatformCounters(now);
    const scopeKey = this.quotaScopeKey("VIDEO_BILIBILI", accountId);
    const known = new Set<number>(this.state.platformActiveSlots[scopeKey] ?? []);
    for (const job of this.state.jobs) {
      if (
        job.platform === "VIDEO_BILIBILI" &&
        (job.accountId || "") === (accountId || "") &&
        job.status === "completed" &&
        job.scheduledAtMs > now
      ) {
        known.add(job.scheduledAtMs);
      }
    }
    return known.size;
  }

  private earliestBilibiliReleaseMs(now: number, accountId?: string): number | null {
    this.prunePlatformCounters(now);
    const scopeKey = this.quotaScopeKey("VIDEO_BILIBILI", accountId);
    const slots: number[] = [...(this.state.platformActiveSlots[scopeKey] ?? [])];
    for (const job of this.state.jobs) {
      if (
        job.platform === "VIDEO_BILIBILI" &&
        (job.accountId || "") === (accountId || "") &&
        job.status === "completed" &&
        job.scheduledAtMs > now
      ) {
        slots.push(job.scheduledAtMs);
      }
    }
    if (!slots.length) return null;
    slots.sort((a, b) => a - b);
    return slots[0] ?? null;
  }

  private countKuaishouRecent24h(now: number, accountId?: string): number {
    this.prunePlatformCounters(now);
    const scopeKey = this.quotaScopeKey("VIDEO_KUAISHOU", accountId);
    return (this.state.platformRecentDispatches[scopeKey] ?? []).length;
  }

  private earliestKuaishouWindowOpenMs(now: number, accountId?: string): number | null {
    this.prunePlatformCounters(now);
    const scopeKey = this.quotaScopeKey("VIDEO_KUAISHOU", accountId);
    const recent = (this.state.platformRecentDispatches[scopeKey] ?? []).slice();
    recent.sort((a, b) => a - b);
    if (!recent.length) return null;
    return (recent[0] ?? now) + ONE_DAY_MS + 60_000;
  }

  private async isWeChatApiConfigured(): Promise<boolean> {
    if (this.deps.isWeChatMpConfigured) {
      return this.deps.isWeChatMpConfigured();
    }
    return Boolean(await readLocalWeChatMpConfig());
  }

  private async isOfficialApiReady(platform: string, accountId?: string): Promise<boolean> {
    if (!resolveOfficialProviderForPlatform(platform)) return false;
    if (this.deps.isOfficialApiConfigured) {
      return this.deps.isOfficialApiConfigured(platform, accountId);
    }
    return isLocalOfficialApiConfiguredForPlatform(platform, accountId);
  }

  async enqueue(request: EnqueueRequest): Promise<{
    seriesId: string;
    jobs: AutonomousQueueJob[];
    skippedDuplicates?: Array<{
      platform: string;
      accountId?: string;
      title: string;
      existingJobId: string;
      existingStatus: AutonomousJobStatus;
    }>;
    summary: AutonomousQueueSummary;
  }> {
    await this.load();
    const now = this.now();
    let seedsMutated = false;

    if (Array.isArray(request.seedBilibiliActiveSlots)) {
      const existing = new Set<number>(this.state.platformActiveSlots.VIDEO_BILIBILI ?? []);
      for (const raw of request.seedBilibiliActiveSlots) {
        const ts = parseTimestampMs(raw);
        if (ts && ts > now) existing.add(ts);
      }
      this.state.platformActiveSlots.VIDEO_BILIBILI = [...existing].sort((a, b) => a - b);
      seedsMutated = true;
    }
    if (Array.isArray(request.seedKuaishouRecentDispatches)) {
      const existing = new Set<number>(this.state.platformRecentDispatches.VIDEO_KUAISHOU ?? []);
      for (const raw of request.seedKuaishouRecentDispatches) {
        const ts = parseTimestampMs(raw);
        if (ts && now - ts < ONE_DAY_MS) existing.add(ts);
      }
      this.state.platformRecentDispatches.VIDEO_KUAISHOU = [...existing].sort((a, b) => a - b);
      seedsMutated = true;
    }

    const forceDuplicate = request.forceDuplicate === true;
    const recentFingerprints = new Map<string, { id: string; status: AutonomousJobStatus }>();
    if (!forceDuplicate) {
      for (const existing of this.state.jobs) {
        if (!DEDUP_ACTIVE_OR_SETTLED_STATUSES.has(existing.status)) continue;
        if (now - jobLastActivityMs(existing) > ONE_DAY_MS) continue;
        const fp = computeJobContentFingerprint({
          platform: existing.platform,
          accountId: existing.accountId,
          title: existing.title,
          content: existing.content,
          videoPath: existing.sourceMedia?.videoPath || existing.media?.videoPath,
        });
        if (fp && !recentFingerprints.has(fp)) {
          recentFingerprints.set(fp, { id: existing.id, status: existing.status });
        }
      }
    }

    const seriesId = request.seriesId?.trim() || `ser_${randomBytes(6).toString("hex")}`;
    const intervalMinutes =
      typeof request.intervalMinutes === "number" &&
      Number.isFinite(request.intervalMinutes) &&
      request.intervalMinutes >= 1
        ? Math.min(Math.floor(request.intervalMinutes), 10_080)
        : DEFAULT_DRIP_INTERVAL_MINUTES;
    const baseStartMs = parseTimestampMs(request.startAt) ?? parseTimestampMs(request.scheduledPublishTime) ?? now;
    const defaultPlatforms = Array.isArray(request.platforms)
      ? request.platforms.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
      : [];
    const sourceClient = request.sourceClient?.trim() || "PostPilot";
    const wechatReady = await this.isWeChatApiConfigured();

    const rawItems: EnqueueItemInput[] =
      Array.isArray(request.items) && request.items.length > 0 ? request.items : [request];

    const createdJobs: AutonomousQueueJob[] = [];
    const skippedDuplicates: Array<{
      platform: string;
      accountId?: string;
      title: string;
      existingJobId: string;
      existingStatus: AutonomousJobStatus;
    }> = [];
    const stagedCache = new Map<string, string>();

    for (let idx = 0; idx < rawItems.length; idx += 1) {
      const item = rawItems[idx];
      const platforms =
        Array.isArray(item.platforms) && item.platforms.length > 0
          ? item.platforms.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
          : defaultPlatforms;
      if (!platforms.length) {
        throw new Error(`ENQUEUE_MISSING_PLATFORMS: item #${idx + 1}`);
      }

      const explicitItemMs = parseTimestampMs(item.scheduledPublishTime);
      const itemScheduledMs = explicitItemMs ?? baseStartMs + idx * intervalMinutes * 60_000;
      const baseMediaRaw: AutonomousMediaPayload = {
        ...(item.mediaHints ?? {}),
        ...(item.videoPath ? { videoPath: item.videoPath } : {}),
        ...(item.coverPath ? { coverPath: item.coverPath } : {}),
        ...(item.verticalCoverPath ? { verticalCoverPath: item.verticalCoverPath } : {}),
        ...(item.horizontalCoverPath ? { horizontalCoverPath: item.horizontalCoverPath } : {}),
        ...(item.audioPath ? { audioPath: item.audioPath } : {}),
        ...(Array.isArray(item.imagePaths) ? { imagePaths: item.imagePaths } : {}),
      };
      const stageDir = this.mediaStageDir();
      const baseSourceMedia = mergeMediaPayloads(
        normalizeMediaObject(item.sourceMedia, stageDir),
        normalizeMediaObject(baseMediaRaw, stageDir),
      );
      const stagedBaseMedia = await this.stageMediaPayload(baseMediaRaw, stagedCache);
      const contentType =
        item.contentType && ["dynamic", "article", "video", "podcast"].includes(item.contentType)
          ? item.contentType
          : stagedBaseMedia?.videoPath
            ? "video"
            : "dynamic";
      const baseAutoPublish = item.autoPublish !== undefined ? item.autoPublish : request.autoPublish !== false;

      for (const platform of platforms) {
        const variant =
          item.variants && typeof item.variants[platform] === "object" && item.variants[platform]
            ? item.variants[platform]
            : undefined;
        const explicitVariantMs = parseTimestampMs(variant?.scheduledPublishTime);
        const platScheduledMs = explicitVariantMs ?? itemScheduledMs;
        let platMedia = stagedBaseMedia ? { ...stagedBaseMedia } : undefined;
        let platSourceMedia = baseSourceMedia ? { ...baseSourceMedia } : undefined;
        if (variant) {
          const variantMediaOverrides: AutonomousMediaPayload = {
            ...(typeof variant.videoPath === "string" ? { videoPath: variant.videoPath } : {}),
            ...(typeof variant.coverPath === "string" ? { coverPath: variant.coverPath } : {}),
            ...(typeof variant.verticalCoverPath === "string" ? { verticalCoverPath: variant.verticalCoverPath } : {}),
            ...(typeof variant.horizontalCoverPath === "string"
              ? { horizontalCoverPath: variant.horizontalCoverPath }
              : {}),
            ...(typeof variant.audioPath === "string" ? { audioPath: variant.audioPath } : {}),
            ...(Array.isArray(variant.imagePaths)
              ? { imagePaths: variant.imagePaths.filter((x): x is string => typeof x === "string") }
              : {}),
          };
          const variantExplicitSource =
            variant.sourceMedia && typeof variant.sourceMedia === "object" && !Array.isArray(variant.sourceMedia)
              ? normalizeMediaObject(variant.sourceMedia as AutonomousMediaPayload, stageDir)
              : undefined;
          platSourceMedia = mergeMediaPayloads(
            platSourceMedia,
            mergeMediaPayloads(variantExplicitSource, normalizeMediaObject(variantMediaOverrides, stageDir)),
          );
          const stagedOverride = await this.stageMediaPayload(variantMediaOverrides, stagedCache);
          if (stagedOverride) {
            platMedia = { ...(platMedia ?? {}), ...stagedOverride };
          }
        }

        const rawAccountTargets = item.platformAccounts?.[platform] ?? request.platformAccounts?.[platform];
        const targetAccounts: Array<{ accountId?: string; accountName?: string; profileId?: string }> =
          Array.isArray(rawAccountTargets) && rawAccountTargets.length > 0
            ? rawAccountTargets.map((entry) =>
                typeof entry === "string"
                  ? { accountId: entry }
                  : {
                      accountId: entry.accountId,
                      accountName: entry.accountName,
                      profileId: entry.profileId,
                    },
              )
            : [
                {
                  ...(item.accountId || request.accountId ? { accountId: item.accountId || request.accountId } : {}),
                  ...(item.accountName || request.accountName
                    ? { accountName: item.accountName || request.accountName }
                    : {}),
                  ...(item.profileId || request.profileId ? { profileId: item.profileId || request.profileId } : {}),
                },
              ];

        const rawJobTitle =
          typeof variant?.title === "string" && variant.title.trim() ? variant.title.trim() : (item.title ?? "").trim();
        const jobTitle =
          platform === "VIDEO_WEIXINCHANNEL" && rawJobTitle
            ? sanitizeWeixinChannelShortTitle(rawJobTitle, { enforceMinLength: false })
            : rawJobTitle;
        const jobContent =
          typeof variant?.content === "string" && variant.content.trim()
            ? variant.content.trim()
            : (item.content ?? "").trim();
        const jobDescription =
          typeof variant?.description === "string"
            ? variant.description
            : typeof item.description === "string"
              ? item.description
              : undefined;
        const variantTags = variant && Array.isArray(variant.tags) ? variant.tags : null;
        const jobTags = variantTags
          ? variantTags.filter((t): t is string => typeof t === "string")
          : Array.isArray(item.tags)
            ? item.tags.filter((t): t is string => typeof t === "string")
            : [];
        const jobCategory =
          typeof variant?.category === "string" && variant.category.trim() ? variant.category.trim() : item.category;
        const rawFirstComment =
          typeof variant?.firstComment === "string"
            ? variant.firstComment
            : typeof item.firstComment === "string"
              ? item.firstComment
              : typeof request.firstComment === "string"
                ? request.firstComment
                : undefined;
        const rawCommentsInput =
          variant && Array.isArray(variant.comments)
            ? variant.comments
            : Array.isArray(item.comments)
              ? item.comments
              : Array.isArray(request.comments)
                ? request.comments
                : undefined;
        const defaultCommentDelay =
          typeof variant?.commentDelayMinutes === "number" && Number.isFinite(variant.commentDelayMinutes)
            ? Math.max(0, Math.floor(variant.commentDelayMinutes))
            : typeof item.commentDelayMinutes === "number" && Number.isFinite(item.commentDelayMinutes)
              ? Math.max(0, Math.floor(item.commentDelayMinutes))
              : typeof request.commentDelayMinutes === "number" && Number.isFinite(request.commentDelayMinutes)
                ? Math.max(0, Math.floor(request.commentDelayMinutes))
                : 0;
        const normalizedComments: AutonomousCommentItem[] = [];
        if (rawCommentsInput && rawCommentsInput.length > 0) {
          for (const rawEntry of rawCommentsInput) {
            if (typeof rawEntry === "string") {
              const txt = rawEntry.trim();
              if (txt) {
                normalizedComments.push({
                  content: txt,
                  delayMinutes: defaultCommentDelay,
                  status: "pending",
                });
              }
            } else if (rawEntry && typeof rawEntry === "object") {
              const rec = rawEntry as { content?: unknown; mediaPaths?: unknown; delayMinutes?: unknown };
              const txt = typeof rec.content === "string" ? rec.content.trim() : "";
              if (!txt) continue;
              const stagedCommentMedia = Array.isArray(rec.mediaPaths)
                ? ((
                    await Promise.all(
                      rec.mediaPaths
                        .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
                        .map((p) => this.stageOneFile(p, stagedCache)),
                    )
                  ).filter(Boolean) as string[])
                : undefined;
              const itemDelay =
                typeof rec.delayMinutes === "number" && Number.isFinite(rec.delayMinutes)
                  ? Math.max(0, Math.floor(rec.delayMinutes))
                  : defaultCommentDelay;
              normalizedComments.push({
                content: txt,
                ...(stagedCommentMedia?.length ? { mediaPaths: stagedCommentMedia } : {}),
                delayMinutes: itemDelay,
                status: "pending",
              });
            }
          }
        }
        const jobFirstComment = rawFirstComment?.trim() || normalizedComments[0]?.content || undefined;
        if (jobFirstComment && normalizedComments.length === 0) {
          normalizedComments.push({
            content: jobFirstComment,
            delayMinutes: defaultCommentDelay,
            status: "pending",
          });
        }

        const rawSettingsCandidate =
          variant?.settings && typeof variant.settings === "object" && !Array.isArray(variant.settings)
            ? (variant.settings as Record<string, unknown>)
            : item.settings && typeof item.settings === "object" && !Array.isArray(item.settings)
              ? item.settings
              : request.settings && typeof request.settings === "object" && !Array.isArray(request.settings)
                ? request.settings
                : undefined;
        let validatedSettings: Record<string, unknown> | undefined;
        if (rawSettingsCandidate && Object.keys(rawSettingsCandidate).length > 0) {
          const check = validateAndMergePlatformSettings(platform, undefined, rawSettingsCandidate, {
            hasVideo: Boolean(platMedia?.videoPath),
            hasImages: Boolean(platMedia?.imagePaths?.length),
          });
          if (!check.valid) {
            throw new Error(`INVALID_PLATFORM_SETTINGS: ${check.errors.join("; ")}`);
          }
          if (Object.keys(check.settings).length > 0) {
            validatedSettings = check.settings;
          }
        }
        const sigText = typeof validatedSettings?.signature === "string" ? validatedSettings.signature.trim() : "";
        const finalJobContent =
          sigText && !jobContent.endsWith(sigText)
            ? jobContent
              ? `${jobContent}\n\n${sigText}`
              : sigText
            : jobContent;
        const jobGroupId =
          typeof variant?.groupId === "string" && variant.groupId.trim()
            ? variant.groupId.trim()
            : typeof item.groupId === "string" && item.groupId.trim()
              ? item.groupId.trim()
              : typeof request.groupId === "string" && request.groupId.trim()
                ? request.groupId.trim()
                : undefined;
        const jobMaterialId =
          typeof variant?.materialId === "string" && variant.materialId.trim()
            ? variant.materialId.trim()
            : typeof item.materialId === "string" && item.materialId.trim()
              ? item.materialId.trim()
              : typeof request.materialId === "string" && request.materialId.trim()
                ? request.materialId.trim()
                : undefined;
        const jobVoicePresetId =
          typeof variant?.voicePresetId === "string" && variant.voicePresetId.trim()
            ? variant.voicePresetId.trim()
            : typeof item.voicePresetId === "string" && item.voicePresetId.trim()
              ? item.voicePresetId.trim()
              : typeof request.voicePresetId === "string" && request.voicePresetId.trim()
                ? request.voicePresetId.trim()
                : undefined;
        const jobScheduleMode: "schedule" | "draft" =
          variant?.scheduleMode === "draft" || item.scheduleMode === "draft" || request.scheduleMode === "draft"
            ? "draft"
            : "schedule";

        for (const targetAcct of targetAccounts) {
          const normalizedAccountId =
            typeof targetAcct.accountId === "string" && targetAcct.accountId.trim()
              ? targetAcct.accountId.trim().replace(/:browser-[a-z0-9_-]+:/gi, ":profile-default:")
              : undefined;
          const fingerprint = computeJobContentFingerprint({
            platform,
            accountId: normalizedAccountId,
            title: jobTitle,
            content: finalJobContent,
            videoPath: platSourceMedia?.videoPath || platMedia?.videoPath,
          });
          if (!forceDuplicate && fingerprint) {
            const dup = recentFingerprints.get(fingerprint);
            if (dup) {
              skippedDuplicates.push({
                platform,
                ...(normalizedAccountId ? { accountId: normalizedAccountId } : {}),
                title: jobTitle,
                existingJobId: dup.id,
                existingStatus: dup.status,
              });
              continue;
            }
          }

          const officialReady =
            platform !== "ARTICLE_WEIXIN" && (await this.isOfficialApiReady(platform, targetAcct.accountId));
          const xUrlMode =
            variant?.xUrlMode === "route_browser" ||
            variant?.xUrlMode === "strip_to_first_comment" ||
            variant?.xUrlMode === "auto"
              ? variant.xUrlMode
              : (item.xUrlMode ?? request.xUrlMode ?? "auto");
          const requestedPreferNative =
            typeof variant?.preferNativeSchedule === "boolean"
              ? variant.preferNativeSchedule
              : typeof item.preferNativeSchedule === "boolean"
                ? item.preferNativeSchedule
                : typeof request.preferNativeSchedule === "boolean"
                  ? request.preferNativeSchedule
                  : undefined;
          const autoManagedFutureSlot =
            (request.autoStagger === true || request.useOptimalWindow === true) &&
            !explicitVariantMs &&
            !explicitItemMs &&
            request.startAt === undefined &&
            request.scheduledPublishTime === undefined;
          const routingScheduledAtMs =
            autoManagedFutureSlot && requestedPreferNative !== false
              ? Math.max(platScheduledMs, now + MIN_NATIVE_SCHEDULE_LEAD_MS)
              : platScheduledMs;
          const routeDecision = routePublishExecution({
            platform,
            title: jobTitle,
            content: finalJobContent,
            description: jobDescription,
            firstComment: jobFirstComment,
            hasMedia: Boolean(platMedia?.videoPath || platMedia?.imagePaths?.length),
            scheduledAtMs: routingScheduledAtMs,
            nowMs: now,
            ...(requestedPreferNative !== undefined ? { preferNativeSchedule: requestedPreferNative } : {}),
            officialApiConfigured: officialReady,
            wechatMpConfigured: wechatReady,
            xUrlMode,
          });
          if (!routeDecision.allowed) {
            throw new Error(routeDecision.message || `UNSUPPORTED_LONG_TAIL_PLATFORM: ${platform}`);
          }
          const routedContent = routeDecision.transformedContent ?? finalJobContent;
          const routedFirstComment = routeDecision.transformedFirstComment ?? jobFirstComment;
          if (routeDecision.transformedFirstComment && normalizedComments.length > 0) {
            normalizedComments[0] = { ...normalizedComments[0], content: routeDecision.transformedFirstComment };
          } else if (routeDecision.transformedFirstComment && normalizedComments.length === 0) {
            normalizedComments.push({
              content: routeDecision.transformedFirstComment,
              delayMinutes: defaultCommentDelay,
              status: "pending",
            });
          }
          const strategy: AutonomousJobStrategy =
            routeDecision.strategy === "cloud_wechat_mp_api"
              ? "cloud_wechat_mp_api"
              : routeDecision.strategy === "official_api" || routeDecision.strategy === "blocked_requires_official_api"
                ? "official_api"
                : routeDecision.strategy === "native_schedule"
                  ? "native_schedule"
                  : "due_time_direct";

          let effectiveScheduledMs = platScheduledMs;
          if (request.useOptimalWindow === true && !explicitVariantMs && !explicitItemMs) {
            const isNative =
              strategy === "native_schedule" || (strategy === "official_api" && platform === "VIDEO_YOUTUBE");
            const minFloor = isNative ? ceilTo15Min(now + MIN_NATIVE_SCHEDULE_LEAD_MS) : now;
            const occupied = this.collectOccupiedPlatformSlots(platform, now, new Set(), targetAcct.accountId);
            const optimal = findNextOptimalWindowMs({
              platform,
              contentType,
              fromMs: Math.max(effectiveScheduledMs, minFloor),
              occupiedMs: occupied,
              minIntervalMs: intervalMinutes * 60_000,
              isNativeSchedule: isNative,
            });
            effectiveScheduledMs = optimal.timestampMs;
          } else if (request.autoStagger === true && !explicitVariantMs && !explicitItemMs) {
            const isNative =
              strategy === "native_schedule" || (strategy === "official_api" && platform === "VIDEO_YOUTUBE");
            const minFloor = isNative ? ceilTo15Min(now + MIN_NATIVE_SCHEDULE_LEAD_MS) : now;
            const occupied = this.collectOccupiedPlatformSlots(platform, now, new Set(), targetAcct.accountId);
            effectiveScheduledMs = this.allocateFreeSlot(
              Math.max(effectiveScheduledMs, minFloor),
              isNative,
              occupied,
              intervalMinutes * 60_000,
            );
          }

          const nextAttemptAtMs =
            strategy === "due_time_direct" || (strategy === "official_api" && platform !== "VIDEO_YOUTUBE")
              ? Math.max(now, effectiveScheduledMs)
              : now;

          const normalizedProfileId =
            typeof targetAcct.profileId === "string" &&
            targetAcct.profileId.trim() &&
            !/^browser-[a-z0-9_-]+$/i.test(targetAcct.profileId.trim())
              ? targetAcct.profileId.trim()
              : undefined;
          const rawPriority = variant?.priority ?? item.priority ?? request.priority;
          const jobPriority: "normal" | "impromptu" | undefined =
            rawPriority === "impromptu" || rawPriority === "normal" ? rawPriority : undefined;
          const jobSyncLineage =
            (variant?.syncLineage as SyncLineageMeta | undefined) ?? item.syncLineage ?? request.syncLineage;
          const job: AutonomousQueueJob = {
            id: `job_${randomUUID().slice(0, 12)}`,
            seriesId,
            ...(item.clipId ? { clipId: item.clipId } : {}),
            platform,
            ...(normalizedAccountId ? { accountId: normalizedAccountId } : {}),
            ...(targetAcct.accountName ? { accountName: targetAcct.accountName } : {}),
            ...(normalizedProfileId ? { profileId: normalizedProfileId } : {}),
            ...(jobGroupId ? { groupId: jobGroupId } : {}),
            ...(jobMaterialId ? { materialId: jobMaterialId } : {}),
            ...(jobVoicePresetId ? { voicePresetId: jobVoicePresetId } : {}),
            ...(jobPriority ? { priority: jobPriority } : {}),
            ...(jobSyncLineage ? { syncLineage: jobSyncLineage } : {}),
            contentType,
            strategy,
            status: jobScheduleMode === "draft" ? "draft" : "pending",
            scheduledAt: new Date(effectiveScheduledMs).toISOString(),
            scheduledAtMs: effectiveScheduledMs,
            nextAttemptAtMs,
            attempts: 0,
            maxAttempts: 3,
            title: jobTitle,
            content: routedContent,
            ...(jobDescription !== undefined ? { description: jobDescription } : {}),
            ...(item.digest ? { digest: item.digest } : {}),
            ...(item.htmlContent ? { htmlContent: item.htmlContent } : {}),
            ...(item.markdownContent ? { markdownContent: item.markdownContent } : {}),
            tags: jobTags,
            ...(jobCategory ? { category: jobCategory } : {}),
            ...(typeof item.original === "boolean" ? { original: item.original } : {}),
            ...(validatedSettings ? { settings: validatedSettings } : {}),
            ...(routedFirstComment ? { firstComment: routedFirstComment, firstCommentStatus: "pending" as const } : {}),
            ...(normalizedComments.length > 0 ? { comments: normalizedComments.map((c) => ({ ...c })) } : {}),
            executionTier: routeDecision.tier,
            linkHandlingMode: routeDecision.linkHandlingMode,
            ...(routeDecision.estimatedTaxSavedUsd > 0
              ? { estimatedTaxSavedUsd: routeDecision.estimatedTaxSavedUsd }
              : {}),
            preferNativeSchedule: routeDecision.preferNativeSchedule,
            routeReason: routeDecision.reason,
            ...(platMedia ? { media: platMedia } : {}),
            ...(platSourceMedia ? { sourceMedia: platSourceMedia } : {}),
            autoPublish: baseAutoPublish,
            sourceClient,
            createdAt: new Date(now).toISOString(),
            updatedAt: new Date(now).toISOString(),
            lastUpdatedAt: new Date(now).toISOString(),
          };
          if (job.platform === "VIDEO_WEIXINCHANNEL" && (platMedia || platSourceMedia)) {
            await this.attachWeixinChannelLinkMeta(job);
          }
          this.state.jobs.push(job);
          createdJobs.push(job);
          if (fingerprint && !recentFingerprints.has(fingerprint)) {
            recentFingerprints.set(fingerprint, { id: job.id, status: job.status });
          }
        }
      }
    }

    if (createdJobs.length > 0 || seedsMutated) {
      await this.save();
    }
    return {
      seriesId,
      jobs: createdJobs,
      ...(skippedDuplicates.length > 0 ? { skippedDuplicates } : {}),
      summary: this.getSummary(),
    };
  }

  async listJobs(filter?: {
    status?: string;
    platform?: string;
    groupId?: string;
    startDate?: string | number;
    endDate?: string | number;
  }): Promise<AutonomousQueueJob[]> {
    await this.load();
    const startMs = filter?.startDate !== undefined ? parseTimestampMs(filter.startDate) : undefined;
    const endMs = filter?.endDate !== undefined ? parseTimestampMs(filter.endDate) : undefined;
    const targetGroup = filter?.groupId?.trim().toLowerCase();
    return this.state.jobs.filter((job) => {
      if (filter?.status && job.status !== filter.status) return false;
      if (filter?.platform && job.platform !== filter.platform) return false;
      if (targetGroup && (job.groupId || "").toLowerCase() !== targetGroup) return false;
      if (startMs !== undefined && job.scheduledAtMs < startMs) return false;
      if (endMs !== undefined && job.scheduledAtMs > endMs) return false;
      return true;
    });
  }

  getSummary(): AutonomousQueueSummary {
    const counts = {
      draft: 0,
      pending: 0,
      waitingQuota: 0,
      pausedHuman: 0,
      running: 0,
      completed: 0,
      failed: 0,
      cancelled: 0,
    };
    let nextRunMs = Number.POSITIVE_INFINITY;
    const pausedPlatforms = new Set<string>();
    const byPlatformMap = new Map<string, AutonomousPlatformSummary>();
    const byAccount: Record<string, AutonomousAccountSummary> = {};

    const ensureAccount = (accountId: string): AutonomousAccountSummary => {
      let row = byAccount[accountId];
      if (!row) {
        row = { publishedCount: 0, queuedCount: 0, pausedCount: 0, lastPublishedAt: null };
        byAccount[accountId] = row;
      }
      return row;
    };

    const ensurePlatform = (platform: string): AutonomousPlatformSummary => {
      let row = byPlatformMap.get(platform);
      if (!row) {
        row = {
          platform,
          draft: 0,
          pending: 0,
          running: 0,
          waitingQuota: 0,
          pausedHuman: 0,
          completed: 0,
          failed: 0,
          cancelled: 0,
        };
        byPlatformMap.set(platform, row);
      }
      return row;
    };

    for (const job of this.state.jobs) {
      const platRow = ensurePlatform(job.platform);
      const acctRow = job.accountId ? ensureAccount(job.accountId) : null;
      switch (job.status) {
        case "draft":
          counts.draft += 1;
          platRow.draft += 1;
          break;
        case "pending":
          counts.pending += 1;
          platRow.pending += 1;
          if (acctRow) acctRow.queuedCount += 1;
          nextRunMs = Math.min(nextRunMs, job.nextAttemptAtMs);
          break;
        case "waiting_quota_window":
          counts.waitingQuota += 1;
          platRow.waitingQuota += 1;
          if (acctRow) acctRow.queuedCount += 1;
          nextRunMs = Math.min(nextRunMs, job.nextAttemptAtMs);
          break;
        case "paused_human_action":
          counts.pausedHuman += 1;
          platRow.pausedHuman += 1;
          if (acctRow) acctRow.pausedCount += 1;
          pausedPlatforms.add(job.platform);
          break;
        case "running":
          counts.running += 1;
          platRow.running += 1;
          if (acctRow) acctRow.queuedCount += 1;
          break;
        case "completed":
          counts.completed += 1;
          platRow.completed += 1;
          if (job.firstCommentStatus === "scheduled_followup" && typeof job.firstCommentDueAtMs === "number") {
            nextRunMs = Math.min(nextRunMs, job.firstCommentDueAtMs);
          }
          if (Array.isArray(job.comments)) {
            for (const c of job.comments) {
              if (c.status === "scheduled_followup" && typeof c.dueAtMs === "number") {
                nextRunMs = Math.min(nextRunMs, c.dueAtMs);
              }
            }
          }
          if (acctRow) {
            acctRow.publishedCount += 1;
            const completedIso = job.completedAt || job.updatedAt;
            if (completedIso && (!acctRow.lastPublishedAt || completedIso > acctRow.lastPublishedAt)) {
              acctRow.lastPublishedAt = completedIso;
            }
          }
          break;
        case "failed":
          counts.failed += 1;
          platRow.failed += 1;
          break;
        case "cancelled":
          counts.cancelled += 1;
          platRow.cancelled += 1;
          break;
      }
    }

    const byPlatform = [...byPlatformMap.values()].sort((a, b) => {
      const aActive = a.pending + a.running + a.waitingQuota + a.pausedHuman + a.failed;
      const bActive = b.pending + b.running + b.waitingQuota + b.pausedHuman + b.failed;
      return bActive - aActive || b.completed - a.completed || a.platform.localeCompare(b.platform);
    });

    return {
      total: this.state.jobs.length,
      ...counts,
      nextRunAt: Number.isFinite(nextRunMs) ? new Date(nextRunMs).toISOString() : null,
      updatedAt: this.state.updatedAt,
      pausedPlatforms: [...pausedPlatforms],
      byPlatform,
      byAccount,
    };
  }

  private collectOccupiedPlatformSlots(
    platform: string,
    now: number,
    excludeIds: Set<string>,
    accountId?: string,
  ): number[] {
    const occupied: number[] = [];
    for (const job of this.state.jobs) {
      if (job.platform !== platform || (job.accountId || "") !== (accountId || "") || excludeIds.has(job.id)) continue;
      if (
        job.status === "pending" ||
        job.status === "waiting_quota_window" ||
        job.status === "running" ||
        (job.status === "paused_human_action" && job.scheduledAtMs > now) ||
        (job.status === "completed" && job.scheduledAtMs > now)
      ) {
        occupied.push(job.scheduledAtMs);
      }
    }
    if (platform === "VIDEO_BILIBILI") {
      const scopeKey = this.quotaScopeKey("VIDEO_BILIBILI", accountId);
      for (const ts of this.state.platformActiveSlots[scopeKey] ?? []) {
        if (ts > now) occupied.push(ts);
      }
    }
    occupied.sort((a, b) => a - b);
    return occupied;
  }

  private allocateFreeSlot(preferredMs: number, isNative: boolean, occupied: number[], intervalMs: number): number {
    let candidate = isNative ? ceilTo15Min(preferredMs) : preferredMs;
    const minGap = Math.max(60_000, intervalMs);
    occupied.sort((a, b) => a - b);
    while (true) {
      const colliding = occupied.find((s) => Math.abs(s - candidate) < minGap);
      if (colliding === undefined) break;
      candidate = isNative ? ceilTo15Min(colliding + intervalMs) : colliding + intervalMs;
    }
    occupied.push(candidate);
    occupied.sort((a, b) => a - b);
    return candidate;
  }

  async resumeJobs(filter?: {
    jobId?: string;
    platform?: string;
    status?: "paused_human_action" | "failed" | "waiting_quota_window" | "all";
    intervalMinutes?: number;
    allowUncertainRetry?: boolean;
    restagedMedia?: Record<string, AutonomousMediaPayload>;
  }): Promise<{
    resumed: number;
    skippedUncertain: number;
    restaged: number;
    mediaErrors: number;
    summary: AutonomousQueueSummary;
  }> {
    await this.load();
    const now = this.now();
    const intervalMinutes =
      typeof filter?.intervalMinutes === "number" &&
      Number.isFinite(filter.intervalMinutes) &&
      filter.intervalMinutes >= 1
        ? Math.min(Math.floor(filter.intervalMinutes), 10_080)
        : DEFAULT_DRIP_INTERVAL_MINUTES;
    const intervalMs = intervalMinutes * 60_000;
    const targetStatus = filter?.status ?? "all";
    const allowExplicitUncertain = Boolean(filter?.jobId?.trim()) || filter?.allowUncertainRetry === true;
    let skippedUncertain = 0;

    const matched = this.state.jobs.filter((job) => {
      if (targetStatus === "all") {
        if (job.status !== "paused_human_action" && job.status !== "waiting_quota_window" && job.status !== "failed") {
          return false;
        }
      } else if (job.status !== targetStatus) {
        return false;
      }
      if (filter?.jobId && job.id !== filter.jobId) return false;
      if (filter?.platform && job.platform !== filter.platform) return false;
      // D-043 At-Most-Once Invariant: refuse bulk auto-resume of uncertain publish outcomes
      if (isJobUncertainPublish(job) && !allowExplicitUncertain) {
        skippedUncertain += 1;
        return false;
      }
      return true;
    });

    if (matched.length === 0) {
      return { resumed: 0, skippedUncertain, restaged: 0, mediaErrors: 0, summary: this.getSummary() };
    }

    const matchedIds = new Set(matched.map((j) => j.id));
    const grouped = new Map<string, { platform: string; accountId?: string; jobs: AutonomousQueueJob[] }>();
    for (const job of matched) {
      const scopeKey = this.quotaScopeKey(job.platform, job.accountId);
      const entry = grouped.get(scopeKey) ?? { platform: job.platform, accountId: job.accountId, jobs: [] };
      entry.jobs.push(job);
      grouped.set(scopeKey, entry);
    }

    let resumed = 0;
    let restaged = 0;
    let mediaErrors = 0;

    for (const { platform, accountId, jobs: group } of grouped.values()) {
      group.sort((a, b) => a.scheduledAtMs - b.scheduledAtMs || a.createdAt.localeCompare(b.createdAt));
      const occupied = this.collectOccupiedPlatformSlots(platform, now, matchedIds, accountId);
      let cursorNativeMs = ceilTo15Min(now + MIN_NATIVE_SCHEDULE_LEAD_MS);
      let cursorDirectMs = now;

      for (const job of group) {
        const jobIsNative = job.strategy === "native_schedule";
        const minFirstMs = jobIsNative ? ceilTo15Min(now + MIN_NATIVE_SCHEDULE_LEAD_MS) : now;
        const cursorMs = jobIsNative ? cursorNativeMs : cursorDirectMs;
        const override = filter?.restagedMedia?.[job.id];
        if (override) {
          job.media = { ...(job.media ?? {}), ...override };
          restaged += 1;
        }
        try {
          if (await this.ensureJobMediaStaged(job)) {
            restaged += 1;
          }
        } catch (err) {
          mediaErrors += 1;
          job.status = "failed";
          job.lastReason = "local_media_missing";
          job.lastError = err instanceof Error ? err.message : String(err);
          job.updatedAt = new Date(now).toISOString();
          continue;
        }

        const prevStatus = job.status;
        const minGap = Math.floor(intervalMs * 0.5);
        const collides = occupied.some((s) => Math.abs(s - job.scheduledAtMs) < minGap);
        const isExpiredOrBehindCursor =
          (jobIsNative ? job.scheduledAtMs < minFirstMs : job.scheduledAtMs < now) || job.scheduledAtMs < cursorMs;

        if (isExpiredOrBehindCursor || collides) {
          const nextSlot = this.allocateFreeSlot(
            Math.max(job.scheduledAtMs, cursorMs),
            jobIsNative,
            occupied,
            intervalMs,
          );
          job.scheduledAtMs = nextSlot;
          job.scheduledAt = new Date(nextSlot).toISOString();
        } else {
          occupied.push(job.scheduledAtMs);
        }
        if (jobIsNative) cursorNativeMs = job.scheduledAtMs + intervalMs;
        else cursorDirectMs = job.scheduledAtMs + intervalMs;

        job.status = "pending";
        job.humanActionReason = undefined;
        job.lastError = undefined;
        job.transportRetries = 0;
        job.nextAttemptAtMs =
          job.strategy === "due_time_direct" || (job.strategy === "official_api" && job.platform !== "VIDEO_YOUTUBE")
            ? Math.max(now, job.scheduledAtMs)
            : now;
        if (job.attempts >= job.maxAttempts || prevStatus === "failed") job.attempts = 0;
        job.updatedAt = new Date(now).toISOString();
        resumed += 1;
      }
    }

    if (resumed > 0 || restaged > 0 || mediaErrors > 0) await this.save();
    return { resumed, skippedUncertain, restaged, mediaErrors, summary: this.getSummary() };
  }

  async healReadyJobs(input: {
    connectedPlatformKeys: ReadonlySet<string>;
    intervalMinutes?: number;
    restagedMedia?: Record<string, AutonomousMediaPayload>;
  }): Promise<{
    resumed: number;
    retried: number;
    movedFailedToPaused: number;
    restaged: number;
    mediaErrors: number;
    keptPausedPlatforms: string[];
    connectedPlatforms: string[];
    summary: AutonomousQueueSummary;
  }> {
    await this.load();
    const now = this.now();
    this.prunePlatformCounters(now);
    const intervalMinutes =
      typeof input.intervalMinutes === "number" && Number.isFinite(input.intervalMinutes) && input.intervalMinutes >= 1
        ? Math.min(Math.floor(input.intervalMinutes), 10_080)
        : DEFAULT_DRIP_INTERVAL_MINUTES;
    const intervalMs = intervalMinutes * 60_000;
    const connectedKeys = new Set(
      Array.from(input.connectedPlatformKeys, (k) => normalizeAccountKey(k)).filter(Boolean),
    );

    const keptPausedPlatforms = new Set<string>();
    const toHeal: Array<{ job: AutonomousQueueJob; fromStatus: AutonomousJobStatus }> = [];
    let movedFailedToPaused = 0;

    for (const job of this.state.jobs) {
      const accountKey = normalizeAccountKey(job.platform);
      const isCore = CORE_PLATFORM_ACCOUNT_KEYS.has(accountKey);
      const isConnected = connectedKeys.has(accountKey);

      // D-043 At-Most-Once Invariant: never auto-resume or reset attempts on uncertain publish outcomes
      if (
        (job.status === "paused_human_action" ||
          job.status === "waiting_quota_window" ||
          job.status === "failed" ||
          job.status === "pending") &&
        isJobUncertainPublish(job)
      ) {
        keptPausedPlatforms.add(job.platform);
        continue;
      }

      if (job.status === "paused_human_action") {
        if (isConnected) {
          toHeal.push({ job, fromStatus: "paused_human_action" });
        } else {
          keptPausedPlatforms.add(job.platform);
        }
        continue;
      }

      if (job.status === "failed") {
        if (isConnected || !isCore) {
          toHeal.push({ job, fromStatus: "failed" });
        } else {
          job.status = "paused_human_action";
          job.humanActionReason = "login_required";
          job.lastReason = "login_required";
          job.lastError = "当前 Chrome 尚未检测到该平台登录态，登录后可一键恢复投递。";
          job.attempts = 0;
          job.transportRetries = 0;
          job.updatedAt = new Date(now).toISOString();
          keptPausedPlatforms.add(job.platform);
          movedFailedToPaused += 1;
        }
      }
    }

    const matchedIds = new Set(toHeal.map((entry) => entry.job.id));
    const grouped = new Map<
      string,
      {
        platform: string;
        accountId?: string;
        entries: Array<{ job: AutonomousQueueJob; fromStatus: AutonomousJobStatus }>;
      }
    >();
    for (const entry of toHeal) {
      const scopeKey = this.quotaScopeKey(entry.job.platform, entry.job.accountId);
      const bucket = grouped.get(scopeKey) ?? {
        platform: entry.job.platform,
        accountId: entry.job.accountId,
        entries: [],
      };
      bucket.entries.push(entry);
      grouped.set(scopeKey, bucket);
    }

    let resumed = 0;
    let retried = 0;
    let restaged = 0;
    let mediaErrors = 0;

    for (const { platform, accountId, entries } of grouped.values()) {
      entries.sort(
        (a, b) => a.job.scheduledAtMs - b.job.scheduledAtMs || a.job.createdAt.localeCompare(b.job.createdAt),
      );
      const policy = getPlatformRateLimitPolicy(platform);
      const effectiveIntervalMs = Math.max(intervalMs, policy.minIntervalMinutes * 60_000);
      const recent24h = this.collectPlatformRecent24hTimestamps(now, platform, accountId);
      const latestDispatch = recent24h.length > 0 ? (recent24h[recent24h.length - 1] ?? 0) : 0;
      const firstReadyAtMs =
        latestDispatch > 0 && now - latestDispatch < effectiveIntervalMs ? latestDispatch + effectiveIntervalMs : now;
      const occupied = this.collectOccupiedPlatformSlots(platform, now, matchedIds, accountId);
      let cursorNativeMs = ceilTo15Min(firstReadyAtMs + MIN_NATIVE_SCHEDULE_LEAD_MS);
      let cursorDirectMs = firstReadyAtMs;
      let readyIndex = 0;

      for (const { job, fromStatus } of entries) {
        const jobIsNative = job.strategy === "native_schedule";
        const override = input.restagedMedia?.[job.id];
        if (override) {
          job.media = { ...(job.media ?? {}), ...override };
          restaged += 1;
        }
        try {
          if (await this.ensureJobMediaStaged(job)) {
            restaged += 1;
          }
        } catch (err) {
          mediaErrors += 1;
          job.status = "failed";
          job.lastReason = "local_media_missing";
          job.lastError = err instanceof Error ? err.message : String(err);
          job.updatedAt = new Date(now).toISOString();
          continue;
        }

        const cursorMs = jobIsNative ? cursorNativeMs : cursorDirectMs;
        const nextSlot = this.allocateFreeSlot(cursorMs, jobIsNative, occupied, effectiveIntervalMs);
        job.scheduledAtMs = nextSlot;
        job.scheduledAt = new Date(nextSlot).toISOString();
        if (jobIsNative) cursorNativeMs = nextSlot + effectiveIntervalMs;
        else cursorDirectMs = nextSlot + effectiveIntervalMs;

        job.status = "pending";
        job.humanActionReason = undefined;
        job.lastError = undefined;
        job.lastReason = undefined;
        job.attempts = 0;
        job.transportRetries = 0;
        job.nextAttemptAtMs =
          job.strategy === "due_time_direct" || (job.strategy === "official_api" && job.platform !== "VIDEO_YOUTUBE")
            ? Math.max(now, job.scheduledAtMs)
            : readyIndex === 0
              ? firstReadyAtMs
              : firstReadyAtMs + readyIndex * effectiveIntervalMs;
        job.updatedAt = new Date(now).toISOString();
        readyIndex += 1;
        if (fromStatus === "failed") retried += 1;
        else resumed += 1;
      }
    }

    if (resumed > 0 || retried > 0 || movedFailedToPaused > 0 || restaged > 0 || mediaErrors > 0) {
      await this.save();
    }
    return {
      resumed,
      retried,
      movedFailedToPaused,
      restaged,
      mediaErrors,
      keptPausedPlatforms: [...keptPausedPlatforms],
      connectedPlatforms: [...connectedKeys],
      summary: this.getSummary(),
    };
  }

  async updateJob(
    jobId: string,
    patch: UpdateQueueJobPatch,
  ): Promise<{ updated: boolean; error?: string; job?: AutonomousQueueJob; summary: AutonomousQueueSummary }> {
    await this.load();
    const now = this.now();
    const target = this.state.jobs.find((j) => j.id === jobId);
    if (!target) {
      return { updated: false, error: "JOB_NOT_FOUND", summary: this.getSummary() };
    }
    if (target.status === "running" || target.status === "completed" || target.status === "cancelled") {
      return { updated: false, error: "JOB_NOT_EDITABLE", summary: this.getSummary() };
    }

    let parsedScheduleMs: number | undefined;
    if (patch.scheduledPublishTime !== undefined) {
      const parsedMs = parseTimestampMs(patch.scheduledPublishTime);
      if (!parsedMs) {
        return { updated: false, error: "INVALID_SCHEDULE_TIME", summary: this.getSummary() };
      }
      parsedScheduleMs = parsedMs;
    }

    let changed = false;
    if (typeof patch.content === "string") {
      target.content = patch.content;
      changed = true;
    }
    if (typeof patch.description === "string") {
      target.description = patch.description.trim() || undefined;
      changed = true;
    }
    if (typeof patch.category === "string") {
      target.category = patch.category.trim() || undefined;
      changed = true;
    }
    if (Array.isArray(patch.tags)) {
      target.tags = patch.tags
        .map((t) =>
          String(t)
            .replace(/^#+|#+$/g, "")
            .trim(),
        )
        .filter(Boolean)
        .slice(0, 20);
      changed = true;
    }
    if (typeof patch.title === "string") {
      const trimmedTitle = patch.title.trim();
      target.title =
        target.platform === "VIDEO_WEIXINCHANNEL" && trimmedTitle
          ? sanitizeWeixinChannelShortTitle(trimmedTitle, {
              fallbackText: target.content || target.description || "",
            })
          : trimmedTitle;
      changed = true;
    }
    if (typeof patch.accountId === "string") {
      target.accountId = patch.accountId.trim() || undefined;
      changed = true;
    }
    if (typeof patch.accountName === "string") {
      target.accountName = patch.accountName.trim() || undefined;
      changed = true;
    }
    if (typeof patch.profileId === "string") {
      target.profileId = patch.profileId.trim() || undefined;
      changed = true;
    }
    if (typeof patch.groupId === "string") {
      target.groupId = patch.groupId.trim() || undefined;
      changed = true;
    }
    if (typeof patch.materialId === "string") {
      target.materialId = patch.materialId.trim() || undefined;
      changed = true;
    }
    if (typeof patch.voicePresetId === "string") {
      target.voicePresetId = patch.voicePresetId.trim() || undefined;
      changed = true;
    }
    if (patch.settings && typeof patch.settings === "object" && !Array.isArray(patch.settings)) {
      const check = validateAndMergePlatformSettings(target.platform, target.settings, patch.settings, {
        hasVideo: Boolean(target.media?.videoPath),
        hasImages: Boolean(target.media?.imagePaths?.length),
      });
      if (!check.valid) {
        return {
          updated: false,
          error: `INVALID_PLATFORM_SETTINGS: ${check.errors.join("; ")}`,
          summary: this.getSummary(),
        };
      }
      target.settings = Object.keys(check.settings).length > 0 ? check.settings : undefined;
      changed = true;
    }
    if (Array.isArray(patch.comments)) {
      const nextComments: AutonomousCommentItem[] = [];
      for (const raw of patch.comments) {
        if (typeof raw === "string") {
          const txt = raw.trim();
          if (txt) nextComments.push({ content: txt, delayMinutes: 0, status: "pending" });
        } else if (raw && typeof raw === "object") {
          const txt = typeof raw.content === "string" ? raw.content.trim() : "";
          if (!txt) continue;
          const stagedMedia = Array.isArray(raw.mediaPaths)
            ? ((await Promise.all(raw.mediaPaths.map((p) => this.stageOneFile(p)))).filter(Boolean) as string[])
            : undefined;
          nextComments.push({
            content: txt,
            ...(stagedMedia?.length ? { mediaPaths: stagedMedia } : {}),
            delayMinutes:
              typeof raw.delayMinutes === "number" && Number.isFinite(raw.delayMinutes)
                ? Math.max(0, Math.floor(raw.delayMinutes))
                : 0,
            status: "pending",
          });
        }
      }
      target.comments = nextComments.length > 0 ? nextComments : undefined;
      target.firstComment = nextComments[0]?.content;
      target.firstCommentStatus = nextComments[0] ? "pending" : undefined;
      target.firstCommentId = undefined;
      target.firstCommentError = undefined;
      target.firstCommentDueAtMs = undefined;
      changed = true;
    }
    if (typeof patch.firstComment === "string") {
      const trimmedFc = patch.firstComment.trim();
      target.firstComment = trimmedFc || undefined;
      target.firstCommentStatus = trimmedFc ? "pending" : undefined;
      target.firstCommentId = undefined;
      target.firstCommentError = undefined;
      target.firstCommentDueAtMs = undefined;
      if (trimmedFc) {
        if (Array.isArray(target.comments) && target.comments.length > 0) {
          target.comments[0] = { ...target.comments[0], content: trimmedFc, status: "pending", error: undefined };
        } else {
          target.comments = [{ content: trimmedFc, delayMinutes: 0, status: "pending" }];
        }
      } else {
        target.comments = undefined;
      }
      changed = true;
    }

    if (typeof patch.preferNativeSchedule === "boolean") {
      if (patch.preferNativeSchedule === false && target.strategy === "native_schedule") {
        target.strategy = "due_time_direct";
        target.preferNativeSchedule = false;
        target.routeReason = "native_schedule_disabled_by_request";
        target.nextAttemptAtMs = Math.max(now, parsedScheduleMs ?? target.scheduledAtMs);
        if (target.status === "waiting_quota_window" && target.nextAttemptAtMs <= now + 60_000) {
          target.status = "pending";
        }
        changed = true;
      } else if (
        patch.preferNativeSchedule === true &&
        target.strategy === "due_time_direct" &&
        NATIVE_SCHEDULE_PLATFORMS.has(target.platform)
      ) {
        target.strategy = "native_schedule";
        target.preferNativeSchedule = true;
        target.nextAttemptAtMs = now;
        if (target.status === "waiting_quota_window") {
          target.status = "pending";
        }
        changed = true;
      }
    }

    if (parsedScheduleMs !== undefined) {
      target.scheduledAtMs = parsedScheduleMs;
      target.scheduledAt = new Date(parsedScheduleMs).toISOString();
      if (
        target.strategy === "due_time_direct" ||
        (target.strategy === "official_api" && target.platform !== "VIDEO_YOUTUBE")
      ) {
        target.nextAttemptAtMs = Math.max(now, parsedScheduleMs);
        if (target.status === "pending" || target.status === "waiting_quota_window") {
          target.status = target.nextAttemptAtMs > now + 60_000 ? "waiting_quota_window" : "pending";
        }
      } else {
        target.nextAttemptAtMs = Math.min(
          target.nextAttemptAtMs,
          Math.max(now, parsedScheduleMs - MIN_NATIVE_SCHEDULE_LEAD_MS),
        );
        if (target.status === "waiting_quota_window" && target.nextAttemptAtMs <= now + 60_000) {
          target.status = "pending";
        }
      }
      changed = true;
    }

    let mediaChanged = false;
    if (patch.media && typeof patch.media === "object") {
      const normalized = normalizeMediaObject(patch.media);
      if (normalized) {
        target.media = mergeMediaPayloads(target.media, normalized);
        mediaChanged = true;
        changed = true;
      }
    }
    if (patch.sourceMedia && typeof patch.sourceMedia === "object") {
      const normalizedSrc = normalizeMediaObject(patch.sourceMedia, this.mediaStageDir());
      if (normalizedSrc) {
        target.sourceMedia = mergeMediaPayloads(target.sourceMedia, normalizedSrc);
        changed = true;
      }
    }

    if (!changed) {
      return { updated: false, error: "NO_CHANGES", summary: this.getSummary() };
    }

    if (target.platform === "VIDEO_WEIXINCHANNEL" && (parsedScheduleMs !== undefined || mediaChanged)) {
      await this.attachWeixinChannelLinkMeta(target, { forceRehash: mediaChanged });
    }

    target.updatedAt = new Date(now).toISOString();
    target.lastUpdatedAt = target.updatedAt;
    await this.save();
    if (mediaChanged) {
      await this.cleanupUnusedMedia();
    }
    return { updated: true, job: target, summary: this.getSummary() };
  }

  private async finalizeJobFromCheckpointedWorkId(
    job: AutonomousQueueJob,
    reasonTag: string,
  ): Promise<{ finalized: boolean; job: AutonomousQueueJob }> {
    const workId = (job.platformWorkId || "").trim();
    const now = this.now();
    const nowIso = new Date(now).toISOString();
    if (!workId) return { finalized: false, job };

    let verifiedUrl = job.resultUrl;
    let verifiedLinkStatus: "pending" | "ready" | "failed" = verifiedUrl ? "ready" : (job.linkStatus ?? "pending");
    let mergedLinkMeta = job.linkMeta ? { ...job.linkMeta } : undefined;

    if (this.deps.verifyPublishedWork) {
      try {
        const verified = await this.deps.verifyPublishedWork({
          platform: job.platform,
          platformWorkId: workId,
          accountId: job.accountId,
          profileId: job.profileId,
          linkMeta: job.linkMeta,
        });
        if (verified.url?.trim()) {
          verifiedUrl = verified.url.trim();
        }
        if (verified.linkMeta) {
          mergedLinkMeta = { ...(mergedLinkMeta ?? {}), ...verified.linkMeta };
        }
        if (verified.linkStatus) {
          verifiedLinkStatus = verified.linkStatus;
        } else if (verifiedUrl) {
          verifiedLinkStatus = "ready";
        }
      } catch (err) {
        mergedLinkMeta = {
          ...(mergedLinkMeta ?? {}),
          verifyError: err instanceof Error ? err.message : String(err),
        };
      }
    }

    job.status = "completed";
    job.platformWorkId = workId;
    job.releaseId = job.releaseId || workId;
    job.officialApiRemoteId = job.officialApiRemoteId || workId;
    if (verifiedUrl) job.resultUrl = verifiedUrl;
    job.linkStatus = verifiedLinkStatus;
    if (mergedLinkMeta) job.linkMeta = mergedLinkMeta;
    job.lastReason = reasonTag;
    job.lastError = undefined;
    job.humanActionReason = undefined;
    job.completedAt = job.completedAt || nowIso;
    job.updatedAt = nowIso;
    job.lastUpdatedAt = nowIso;

    // Arm follow-up comment if pending and we now have a direct URL or releaseId
    if (job.firstComment?.trim() && (!job.firstCommentStatus || job.firstCommentStatus === "pending")) {
      if (isDirectPublicPostUrlForScheduler(job.resultUrl) || job.releaseId) {
        const delayMin = Math.max(0, job.comments?.[0]?.delayMinutes ?? 0);
        job.firstCommentStatus = "scheduled_followup";
        job.firstCommentDueAtMs = now + delayMin * 60_000;
        if (Array.isArray(job.comments) && job.comments[0]) {
          job.comments[0].status = "scheduled_followup";
          job.comments[0].dueAtMs = job.firstCommentDueAtMs;
        }
      }
    }

    this.recordPlatformDispatch(job.platform, job.accountId, now);
    this.notifyJobCompleted(job);
    return { finalized: true, job };
  }

  private notifyJobCompleted(job: AutonomousQueueJob): void {
    if (!this.deps.onJobCompleted) return;
    try {
      this.deps.onJobCompleted(job);
    } catch {
      // Keep completion hooks non-fatal so scheduler state persistence is never interrupted.
    }
  }

  async checkpointWorkId(
    jobId: string,
    platformWorkId: string,
    linkMeta?: Record<string, unknown>,
  ): Promise<{
    ok: boolean;
    error?: string;
    job?: AutonomousQueueJob;
    summary: AutonomousQueueSummary;
  }> {
    await this.load();
    const now = this.now();
    const nowIso = new Date(now).toISOString();
    const target = this.state.jobs.find((j) => j.id === jobId);
    if (!target) {
      return { ok: false, error: "JOB_NOT_FOUND", summary: this.getSummary() };
    }
    const cleanWorkId = String(platformWorkId || "").trim();
    if (!cleanWorkId) {
      return { ok: false, error: "PLATFORM_WORK_ID_REQUIRED", summary: this.getSummary() };
    }

    target.platformWorkId = cleanWorkId;
    target.releaseId = target.releaseId || cleanWorkId;
    target.officialApiRemoteId = target.officialApiRemoteId || cleanWorkId;
    if (linkMeta && typeof linkMeta === "object" && !Array.isArray(linkMeta)) {
      target.linkMeta = { ...(target.linkMeta ?? {}), ...linkMeta };
      if (typeof linkMeta.url === "string" && linkMeta.url.trim()) {
        target.resultUrl = linkMeta.url.trim();
      }
    }
    target.linkStatus = target.resultUrl ? "ready" : (target.linkStatus ?? "pending");
    target.updatedAt = nowIso;
    target.lastUpdatedAt = nowIso;
    await this.save();
    return { ok: true, job: target, summary: this.getSummary() };
  }

  async reapStaleRunningJobs(staleCutoffMs = 30 * 60_000): Promise<{
    reaped: number;
    finalizedCount: number;
    pausedUncertainCount: number;
    finalizedIds: string[];
    pausedUncertainIds: string[];
    summary: AutonomousQueueSummary;
  }> {
    await this.load();
    const now = this.now();
    const nowIso = new Date(now).toISOString();
    const cutoff = Math.max(1_000, Math.floor(Number(staleCutoffMs) || 30 * 60_000));
    const finalizedIds: string[] = [];
    const pausedUncertainIds: string[] = [];

    for (const job of this.state.jobs) {
      if (job.status !== "running") continue;
      const touchIso = job.lastUpdatedAt || job.updatedAt || job.createdAt;
      const touchMs = Date.parse(touchIso || "");
      if (Number.isFinite(touchMs) && now - touchMs < cutoff) continue;

      if (job.platformWorkId?.trim()) {
        // Already uploaded/created on platform -> finalize/verify ONLY, NEVER re-upload or double-publish!
        await this.finalizeJobFromCheckpointedWorkId(job, "stale_running_finalized_from_checkpoint");
        finalizedIds.push(job.id);
      } else {
        // At-Most-Once Invariant: never reset attempts or blindly requeue an uncertain running job
        const diag = [job.lastReason, job.lastError]
          .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
          .join(" / ");
        const suffix = diag ? `${diag}; stale_running_reaped` : "stale_running_reaped";
        job.status = "paused_human_action";
        job.humanActionReason = UNCERTAIN_PUBLISH_HUMAN_REASON;
        job.lastReason = UNCERTAIN_PUBLISH_HUMAN_REASON;
        job.lastError = `${UNCERTAIN_PUBLISH_PLAIN_ERROR} (${suffix})`;
        job.nextAttemptAtMs = UNCERTAIN_PAUSE_NEXT_ATTEMPT_MS;
        job.updatedAt = nowIso;
        job.lastUpdatedAt = nowIso;
        pausedUncertainIds.push(job.id);
      }
    }

    const reaped = finalizedIds.length + pausedUncertainIds.length;
    if (reaped > 0) {
      await this.save();
      if (finalizedIds.length > 0) {
        await this.cleanupUnusedMedia();
      }
    }
    return {
      reaped,
      finalizedCount: finalizedIds.length,
      pausedUncertainCount: pausedUncertainIds.length,
      finalizedIds,
      pausedUncertainIds,
      summary: this.getSummary(),
    };
  }

  async rescheduleJob(
    jobId: string,
    newScheduledAtIso: string | number,
    opts?: { preserveTimeOfDay?: boolean },
  ): Promise<{
    updated: boolean;
    error?: string;
    messageZh?: string;
    messageEn?: string;
    minScheduledAt?: string;
    minLeadMinutes?: number;
    previousScheduledAt?: string;
    job?: AutonomousQueueJob;
    summary: AutonomousQueueSummary;
  }> {
    await this.load();
    const now = this.now();
    const nowIso = new Date(now).toISOString();
    const target = this.state.jobs.find((j) => j.id === jobId);
    if (!target) {
      return { updated: false, error: "JOB_NOT_FOUND", summary: this.getSummary() };
    }
    if (target.status === "completed") {
      return {
        updated: false,
        error: "ALREADY_PUBLISHED_IMMUTABLE",
        messageZh: "已发布的任务无法调整排期时间。",
        messageEn: "Completed jobs cannot be rescheduled.",
        summary: this.getSummary(),
      };
    }
    if (target.status === "running" || target.status === "cancelled") {
      return {
        updated: false,
        error: "JOB_NOT_EDITABLE",
        messageZh: "执行中或已取消的任务无法调整排期时间。",
        messageEn: "Running or cancelled jobs cannot be rescheduled.",
        summary: this.getSummary(),
      };
    }

    let candidateMs: number | undefined;
    const rawStr = typeof newScheduledAtIso === "string" ? newScheduledAtIso.trim() : "";
    const dateOnlyMatch = rawStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (dateOnlyMatch && opts?.preserveTimeOfDay) {
      const orig = new Date(target.scheduledAtMs);
      const merged = new Date(
        Number(dateOnlyMatch[1]),
        Number(dateOnlyMatch[2]) - 1,
        Number(dateOnlyMatch[3]),
        orig.getHours(),
        orig.getMinutes(),
        orig.getSeconds(),
        orig.getMilliseconds(),
      );
      candidateMs = merged.getTime();
    } else if (dateOnlyMatch) {
      candidateMs = new Date(
        Number(dateOnlyMatch[1]),
        Number(dateOnlyMatch[2]) - 1,
        Number(dateOnlyMatch[3]),
        0,
        0,
        0,
        0,
      ).getTime();
    } else {
      const parsedMs = parseTimestampMs(newScheduledAtIso);
      if (!parsedMs) {
        return {
          updated: false,
          error: "INVALID_SCHEDULE_TIME",
          messageZh: "无效的排期时间格式。",
          messageEn: "Invalid schedule timestamp.",
          summary: this.getSummary(),
        };
      }
      if (opts?.preserveTimeOfDay) {
        const dropDate = new Date(parsedMs);
        const orig = new Date(target.scheduledAtMs);
        const merged = new Date(
          dropDate.getFullYear(),
          dropDate.getMonth(),
          dropDate.getDate(),
          orig.getHours(),
          orig.getMinutes(),
          orig.getSeconds(),
          orig.getMilliseconds(),
        );
        candidateMs = merged.getTime();
      } else {
        candidateMs = parsedMs;
      }
    }

    if (!Number.isFinite(candidateMs) || candidateMs <= now) {
      return {
        updated: false,
        error: "SCHEDULE_TIME_IN_PAST",
        messageZh: "不能将发布时间调整到过去的时间。",
        messageEn: "Cannot reschedule a job to a past timestamp.",
        summary: this.getSummary(),
      };
    }

    const requiresNativeLead = target.strategy === "native_schedule" && NATIVE_SCHEDULE_PLATFORMS.has(target.platform);
    if (requiresNativeLead && candidateMs < now + MIN_NATIVE_SCHEDULE_LEAD_MS) {
      const minMs = ceilTo15Min(now + MIN_NATIVE_SCHEDULE_LEAD_MS);
      const minLeadMinutes = Math.round(MIN_NATIVE_SCHEDULE_LEAD_MS / 60_000);
      return {
        updated: false,
        error: "LEAD_TIME_NOT_MET",
        minScheduledAt: new Date(minMs).toISOString(),
        minLeadMinutes,
        messageZh: `${target.platform} 原生定时至少需要提前 ${minLeadMinutes} 分钟（最早 ${new Date(minMs).toISOString()}）。`,
        messageEn: `${target.platform} native scheduling requires at least ${minLeadMinutes} minutes lead time (earliest ${new Date(minMs).toISOString()}).`,
        summary: this.getSummary(),
      };
    }

    const previousScheduledAt = target.scheduledAt;
    target.scheduledAtMs = candidateMs;
    target.scheduledAt = new Date(candidateMs).toISOString();
    if (
      target.strategy === "due_time_direct" ||
      (target.strategy === "official_api" && target.platform !== "VIDEO_YOUTUBE")
    ) {
      target.nextAttemptAtMs = Math.max(now, candidateMs);
      if (target.status === "pending" || target.status === "waiting_quota_window") {
        target.status = target.nextAttemptAtMs > now + 60_000 ? "waiting_quota_window" : "pending";
      }
    } else if (target.status === "waiting_quota_window" || target.status === "pending") {
      target.nextAttemptAtMs = Math.min(
        target.nextAttemptAtMs,
        Math.max(now, candidateMs - MIN_NATIVE_SCHEDULE_LEAD_MS),
      );
      if (target.status === "waiting_quota_window" && target.nextAttemptAtMs <= now + 60_000) {
        target.status = "pending";
      }
    }
    if (target.platform === "VIDEO_WEIXINCHANNEL") {
      await this.attachWeixinChannelLinkMeta(target);
    }
    target.updatedAt = nowIso;
    target.lastUpdatedAt = nowIso;
    await this.save();
    return {
      updated: true,
      previousScheduledAt,
      job: target,
      summary: this.getSummary(),
    };
  }

  async updatePublishedJob(
    jobId: string,
    patch: UpdatePublishedJobPatch,
  ): Promise<{
    ok: boolean;
    updated: boolean;
    provider?: "youtube" | "pinterest";
    workId?: string;
    updatedFields?: string[];
    error?: string;
    errmsg?: string;
    messageZh?: string;
    messageEn?: string;
    job?: AutonomousQueueJob;
    summary: AutonomousQueueSummary;
  }> {
    await this.load();
    const now = this.now();
    const nowIso = new Date(now).toISOString();
    const target = this.state.jobs.find((j) => j.id === jobId);
    if (!target) {
      return { ok: false, updated: false, error: "JOB_NOT_FOUND", summary: this.getSummary() };
    }
    if (target.status !== "completed") {
      return {
        ok: false,
        updated: false,
        error: "JOB_NOT_COMPLETED",
        messageZh: "仅已发布的任务支持发布后修改元数据；未发布任务请直接编辑。",
        messageEn: "Only completed jobs support post-publish metadata updates; edit queued jobs directly.",
        summary: this.getSummary(),
      };
    }

    const provider = resolveOfficialProviderForPlatform(target.platform);
    if (provider !== "youtube" && provider !== "pinterest") {
      return {
        ok: false,
        updated: false,
        error: "POST_PUBLISH_UPDATE_UNSUPPORTED",
        messageZh: `${target.platform} 暂不支持发布后通过官方 API 修改元数据（当前仅支持 YouTube 与 Pinterest）。`,
        messageEn: `Post-publish metadata updates via official API are not supported on ${target.platform} (supported: YouTube, Pinterest).`,
        summary: this.getSummary(),
      };
    }

    const workId =
      target.platformWorkId?.trim() ||
      target.officialApiRemoteId?.trim() ||
      target.releaseId?.trim() ||
      extractOfficialTargetId(provider, target.resultUrl || "") ||
      "";
    if (!workId) {
      return {
        ok: false,
        updated: false,
        provider,
        error: "PUBLISHED_WORK_ID_MISSING",
        messageZh: "缺少已发布作品 ID，请先通过「关联发布链接」绑定作品 ID 后再更新。",
        messageEn: "Published platform work ID is missing; connect the release ID before updating metadata.",
        summary: this.getSummary(),
      };
    }

    let apiRes: { ok: boolean; updatedFields?: string[]; url?: string; code?: string; errmsg?: string };
    if (this.deps.updateOfficialPublishedWork) {
      apiRes = await this.deps.updateOfficialPublishedWork({
        provider,
        workId,
        patch,
        accountId: target.accountId,
      });
    } else if (provider === "youtube") {
      apiRes = await updateYouTubeVideoMetadata(
        workId,
        {
          title: patch.title,
          description: patch.description ?? patch.content,
          tags: patch.tags,
          categoryId: patch.categoryId,
          privacyStatus: patch.privacyStatus,
          embeddable: patch.embeddable,
          containsSyntheticMedia: patch.containsSyntheticMedia,
          selfDeclaredMadeForKids: patch.selfDeclaredMadeForKids,
        },
        { accountId: target.accountId },
      );
    } else {
      apiRes = await updatePinterestPin(
        workId,
        {
          title: patch.title,
          description: patch.description ?? patch.content,
          link: patch.link,
          altText: patch.altText,
          boardId: patch.boardId,
        },
        { accountId: target.accountId },
      );
    }

    if (!apiRes.ok) {
      return {
        ok: false,
        updated: false,
        provider,
        workId,
        error: apiRes.code || "POST_PUBLISH_UPDATE_FAILED",
        errmsg: apiRes.errmsg,
        messageZh: `发布后元数据更新失败：${apiRes.errmsg || apiRes.code || "未知错误"}`,
        messageEn: `Post-publish update failed: ${apiRes.errmsg || apiRes.code || "unknown error"}`,
        summary: this.getSummary(),
      };
    }

    if (typeof patch.title === "string" && patch.title.trim()) target.title = patch.title.trim();
    if (typeof patch.description === "string") target.description = patch.description;
    if (typeof patch.content === "string") target.content = patch.content;
    if (Array.isArray(patch.tags)) target.tags = [...patch.tags];
    if (typeof patch.categoryId === "string" && patch.categoryId.trim()) target.category = patch.categoryId.trim();
    if (apiRes.url) target.resultUrl = apiRes.url;
    target.platformWorkId = workId;
    target.linkStatus = target.resultUrl ? "ready" : target.linkStatus;
    target.updatedAt = nowIso;
    target.lastUpdatedAt = nowIso;
    await this.save();

    return {
      ok: true,
      updated: true,
      provider,
      workId,
      updatedFields: apiRes.updatedFields ?? [],
      job: target,
      summary: this.getSummary(),
    };
  }

  async getRecoverablePausedSummary(onlinePlatforms: string[]): Promise<RecoverablePausedSummary> {
    await this.load();
    const normalizedOnline = [
      ...new Set(
        (Array.isArray(onlinePlatforms) ? onlinePlatforms : []).map((p) => normalizeAccountKey(p)).filter(Boolean),
      ),
    ];
    const onlineSet = new Set(normalizedOnline);

    const grouped = new Map<
      string,
      {
        platform: string;
        accountKey: string;
        jobIds: string[];
        reasons: Set<string>;
        earliestMs: number;
      }
    >();
    let excludedUncertainCount = 0;
    let stillOfflinePausedCount = 0;

    for (const job of this.state.jobs) {
      if (job.status !== "paused_human_action") continue;
      // D-043 At-Most-Once Invariant: uncertain publish outcomes must NEVER appear as 1-click auto-recoverable
      if (isJobUncertainPublish(job)) {
        excludedUncertainCount += 1;
        continue;
      }
      const accountKey = normalizeAccountKey(job.platform);
      if (!onlineSet.has(accountKey)) {
        stillOfflinePausedCount += 1;
        continue;
      }
      const bucket = grouped.get(job.platform) ?? {
        platform: job.platform,
        accountKey,
        jobIds: [],
        reasons: new Set<string>(),
        earliestMs: Number.POSITIVE_INFINITY,
      };
      bucket.jobIds.push(job.id);
      if (job.humanActionReason) bucket.reasons.add(job.humanActionReason);
      else if (job.lastReason) bucket.reasons.add(job.lastReason);
      if (Number.isFinite(job.scheduledAtMs) && job.scheduledAtMs < bucket.earliestMs) {
        bucket.earliestMs = job.scheduledAtMs;
      }
      grouped.set(job.platform, bucket);
    }

    const platforms: RecoverablePausedPlatformGroup[] = [...grouped.values()]
      .map((g) => ({
        platform: g.platform,
        accountKey: g.accountKey,
        count: g.jobIds.length,
        jobIds: g.jobIds,
        reasons: [...g.reasons],
        earliestScheduledAt: Number.isFinite(g.earliestMs) ? new Date(g.earliestMs).toISOString() : null,
      }))
      .sort((a, b) => b.count - a.count || a.platform.localeCompare(b.platform));

    const recoverableTotal = platforms.reduce((acc, g) => acc + g.count, 0);
    return {
      recoverableTotal,
      excludedUncertainCount,
      stillOfflinePausedCount,
      onlinePlatforms: normalizedOnline,
      platforms,
    };
  }

  async setJobScheduleMode(
    jobId: string,
    mode: "draft" | "schedule",
  ): Promise<{ updated: boolean; error?: string; job?: AutonomousQueueJob; summary: AutonomousQueueSummary }> {
    await this.load();
    const now = this.now();
    const target = this.state.jobs.find((j) => j.id === jobId);
    if (!target) {
      return { updated: false, error: "JOB_NOT_FOUND", summary: this.getSummary() };
    }
    if (target.status === "completed") {
      return { updated: false, error: "ALREADY_PUBLISHED_IMMUTABLE", summary: this.getSummary() };
    }
    if (target.status === "running" || target.status === "cancelled") {
      return { updated: false, error: "JOB_NOT_EDITABLE", summary: this.getSummary() };
    }
    if (mode === "draft") {
      target.status = "draft";
      target.lastReason = "moved_to_draft";
      target.updatedAt = new Date(now).toISOString();
      await this.save();
      return { updated: true, job: target, summary: this.getSummary() };
    }
    target.status = "pending";
    target.lastReason = undefined;
    target.lastError = undefined;
    target.humanActionReason = undefined;
    target.nextAttemptAtMs =
      target.strategy === "due_time_direct" ||
      (target.strategy === "official_api" && target.platform !== "VIDEO_YOUTUBE")
        ? Math.max(now, target.scheduledAtMs)
        : now;
    target.updatedAt = new Date(now).toISOString();
    await this.save();
    return { updated: true, job: target, summary: this.getSummary() };
  }

  async patchJobSettings(
    jobId: string,
    partialSettings: Record<string, unknown>,
  ): Promise<{
    updated: boolean;
    error?: string;
    errors?: string[];
    strippedLegacyType?: boolean;
    job?: AutonomousQueueJob;
    summary: AutonomousQueueSummary;
  }> {
    await this.load();
    const now = this.now();
    const target = this.state.jobs.find((j) => j.id === jobId);
    if (!target) {
      return { updated: false, error: "JOB_NOT_FOUND", summary: this.getSummary() };
    }
    if (target.status === "completed") {
      return { updated: false, error: "ALREADY_PUBLISHED_IMMUTABLE", summary: this.getSummary() };
    }
    if (target.status === "running" || target.status === "cancelled") {
      return { updated: false, error: "JOB_NOT_EDITABLE", summary: this.getSummary() };
    }
    const check = validateAndMergePlatformSettings(target.platform, target.settings, partialSettings, {
      hasVideo: Boolean(target.media?.videoPath),
      hasImages: Boolean(target.media?.imagePaths?.length),
    });
    if (!check.valid) {
      return {
        updated: false,
        error: `INVALID_PLATFORM_SETTINGS: ${check.errors.join("; ")}`,
        errors: check.errors,
        strippedLegacyType: check.strippedLegacyType,
        summary: this.getSummary(),
      };
    }
    target.settings = Object.keys(check.settings).length > 0 ? check.settings : undefined;
    target.updatedAt = new Date(now).toISOString();
    await this.save();
    return {
      updated: true,
      strippedLegacyType: check.strippedLegacyType,
      job: target,
      summary: this.getSummary(),
    };
  }

  async replaceJobAttachments(
    jobId: string,
    mediaPaths: string[],
  ): Promise<{ updated: boolean; error?: string; job?: AutonomousQueueJob; summary: AutonomousQueueSummary }> {
    await this.load();
    const now = this.now();
    const target = this.state.jobs.find((j) => j.id === jobId);
    if (!target) {
      return { updated: false, error: "JOB_NOT_FOUND", summary: this.getSummary() };
    }
    if (target.status === "completed") {
      return { updated: false, error: "ALREADY_PUBLISHED_IMMUTABLE", summary: this.getSummary() };
    }
    if (target.status === "running" || target.status === "cancelled") {
      return { updated: false, error: "JOB_NOT_EDITABLE", summary: this.getSummary() };
    }
    const cleanPaths = mediaPaths.map((p) => String(p || "").trim()).filter(Boolean);
    const schema = getPlatformIntegrationSettings(target.platform);
    if (cleanPaths.length === 0) {
      if (schema.mediaRules.requiresMedia && target.status !== "draft") {
        return {
          updated: false,
          error: `MEDIA_REQUIRED_FOR_PLATFORM: ${target.platform} requires at least one media attachment when scheduled.`,
          summary: this.getSummary(),
        };
      }
      if (!target.content.trim() && !target.title.trim()) {
        return {
          updated: false,
          error: "EMPTY_POST_INVALID: Cannot remove all attachments from a post with empty text.",
          summary: this.getSummary(),
        };
      }
      target.media = undefined;
      target.sourceMedia = undefined;
      target.updatedAt = new Date(now).toISOString();
      await this.save();
      await this.cleanupUnusedMedia();
      return { updated: true, job: target, summary: this.getSummary() };
    }

    const nextMedia: AutonomousMediaPayload = {};
    const nextSource: AutonomousMediaPayload = {};
    const imagePaths: string[] = [];
    const srcImagePaths: string[] = [];
    const stageDir = this.mediaStageDir();
    for (const rawPath of cleanPaths) {
      const staged = await this.stageOneFile(rawPath);
      if (!staged) continue;
      const lower = rawPath.toLowerCase();
      const origLocal = resolveLocalPath(rawPath);
      const isNonStagedLocal = Boolean(origLocal && !origLocal.startsWith(`${stageDir}/`));
      if (/\.(?:mp4|mov|m4v|webm|mkv)(?:$|\?)/i.test(lower)) {
        nextMedia.videoPath = staged;
        if (isNonStagedLocal && origLocal) nextSource.videoPath = origLocal;
      } else if (/\.(?:mp3|m4a|wav|ogg|aac|flac)(?:$|\?)/i.test(lower)) {
        nextMedia.audioPath = staged;
        if (isNonStagedLocal && origLocal) nextSource.audioPath = origLocal;
      } else {
        imagePaths.push(staged);
        if (isNonStagedLocal && origLocal) srcImagePaths.push(origLocal);
      }
    }
    if (imagePaths.length > 0) nextMedia.imagePaths = imagePaths;
    if (srcImagePaths.length > 0) nextSource.imagePaths = srcImagePaths;

    if (target.settings && Object.keys(target.settings).length > 0) {
      const recheck = validateAndMergePlatformSettings(target.platform, target.settings, undefined, {
        hasVideo: Boolean(nextMedia.videoPath),
        hasImages: Boolean(nextMedia.imagePaths?.length),
      });
      if (!recheck.valid) {
        return {
          updated: false,
          error: `INVALID_PLATFORM_SETTINGS: ${recheck.errors.join("; ")}`,
          summary: this.getSummary(),
        };
      }
    }

    target.media = nextMedia;
    target.sourceMedia = Object.keys(nextSource).length > 0 ? nextSource : undefined;
    target.updatedAt = new Date(now).toISOString();
    await this.save();
    await this.cleanupUnusedMedia();
    return { updated: true, job: target, summary: this.getSummary() };
  }

  async findNextFreeSlot(
    platform: string,
    accountId?: string,
    intervalMinutes = DEFAULT_DRIP_INTERVAL_MINUTES,
    options?: {
      useOptimalWindow?: boolean;
      contentType?: string;
      timezoneOffsetMinutes?: number;
    },
  ): Promise<{
    platform: string;
    accountId: string | null;
    date: string;
    timestampMs: number;
    strategy: AutonomousJobStrategy;
    dailyCap: number;
    usedLast24h: number;
    remainingLast24h: number;
    optimalWindow: {
      applied: boolean;
      recommendedNextAt: string;
      recommendedTimestampMs: number;
      windowLabelZh: string;
      windowLabelEn: string;
      audienceTimezone: string;
      rationaleZh: string;
      rationaleEn: string;
      shiftedFromBaseMinutes: number;
    };
  }> {
    await this.load();
    const now = this.now();
    this.prunePlatformCounters(now);
    const policy = getPlatformRateLimitPolicy(platform);
    const effectiveIntervalMs = Math.max(intervalMinutes, policy.minIntervalMinutes) * 60_000;
    const isNative = NATIVE_SCHEDULE_PLATFORMS.has(platform);
    const dailyCap = this.resolveDailyCap(platform);
    const recent24h = this.collectPlatformRecent24hTimestamps(now, platform, accountId);
    const latestDispatch = recent24h.length > 0 ? (recent24h[recent24h.length - 1] ?? 0) : 0;
    let baseMs = Math.max(now, latestDispatch > 0 ? latestDispatch + effectiveIntervalMs : now);
    if (recent24h.length >= dailyCap) {
      const releaseBase = recent24h[recent24h.length - dailyCap] ?? recent24h[0] ?? now;
      baseMs = Math.max(baseMs, releaseBase + ONE_DAY_MS + 60_000);
    }
    const occupied = this.collectOccupiedPlatformSlots(platform, now, new Set(), accountId);
    const minPreferred = isNative ? ceilTo15Min(baseMs + MIN_NATIVE_SCHEDULE_LEAD_MS) : baseMs;
    const freeMs = this.allocateFreeSlot(minPreferred, isNative, occupied, effectiveIntervalMs);
    const profile = getPlatformOptimalScheduleProfile(platform);
    const optimal = findNextOptimalWindowMs({
      platform,
      contentType: options?.contentType,
      fromMs: minPreferred,
      occupiedMs: occupied,
      minIntervalMs: effectiveIntervalMs,
      isNativeSchedule: isNative,
      timezoneOffsetMinutes: options?.timezoneOffsetMinutes,
    });
    const useOptimal = options?.useOptimalWindow === true;
    const chosenMs = useOptimal ? optimal.timestampMs : freeMs;
    return {
      platform,
      accountId: accountId ?? null,
      date: new Date(chosenMs).toISOString(),
      timestampMs: chosenMs,
      strategy: isNative ? "native_schedule" : "due_time_direct",
      dailyCap,
      usedLast24h: recent24h.length,
      remainingLast24h: Math.max(0, dailyCap - recent24h.length),
      optimalWindow: {
        applied: useOptimal,
        recommendedNextAt: optimal.date,
        recommendedTimestampMs: optimal.timestampMs,
        windowLabelZh: optimal.windowLabelZh,
        windowLabelEn: optimal.windowLabelEn,
        audienceTimezone: profile.audienceTimezone,
        rationaleZh: optimal.rationaleZh,
        rationaleEn: optimal.rationaleEn,
        shiftedFromBaseMinutes: optimal.shiftedFromNowMinutes,
      },
    };
  }

  async listMissingReleaseJobs(jobId?: string): Promise<
    Array<{
      jobId: string;
      platform: string;
      title: string;
      accountId?: string;
      completedAt?: string;
      resultUrl?: string;
      releaseId?: string;
      missing: true;
      hint: string;
    }>
  > {
    await this.load();
    return this.state.jobs
      .filter((job) => {
        if (job.status !== "completed") return false;
        if (jobId && job.id !== jobId) return false;
        const hasRelease = Boolean(
          job.releaseId?.trim() || job.officialApiRemoteId?.trim() || job.wechatPublishId?.trim(),
        );
        const hasDirectUrl = isDirectPublicPostUrlForScheduler(job.resultUrl);
        return !hasRelease && !hasDirectUrl;
      })
      .map((job) => ({
        jobId: job.id,
        platform: job.platform,
        title: job.title,
        ...(job.accountId ? { accountId: job.accountId } : {}),
        ...(job.completedAt ? { completedAt: job.completedAt } : {}),
        ...(job.resultUrl ? { resultUrl: job.resultUrl } : {}),
        missing: true as const,
        hint: `Run posts:connect ${job.id} --release-id "<platform-post-id>" [--url "<public-url>"] to enable post analytics and re-arm pending follow-up comments.`,
      }));
  }

  async connectJobRelease(
    jobId: string,
    input: { releaseId: string; url?: string },
  ): Promise<{
    connected: boolean;
    rearmedComments: number;
    error?: string;
    job?: AutonomousQueueJob;
    summary: AutonomousQueueSummary;
  }> {
    await this.load();
    const now = this.now();
    const target = this.state.jobs.find((j) => j.id === jobId);
    if (!target) {
      return { connected: false, rearmedComments: 0, error: "JOB_NOT_FOUND", summary: this.getSummary() };
    }
    const cleanReleaseId = String(input.releaseId || "").trim();
    if (!cleanReleaseId) {
      return { connected: false, rearmedComments: 0, error: "RELEASE_ID_REQUIRED", summary: this.getSummary() };
    }
    target.releaseId = cleanReleaseId;
    if (!target.officialApiRemoteId) {
      target.officialApiRemoteId = cleanReleaseId;
    }
    if (typeof input.url === "string" && input.url.trim()) {
      target.resultUrl = input.url.trim();
    }

    // Re-arm any pending or skipped comments that were blocked waiting for a direct post URL / releaseId
    let rearmedComments = 0;
    if (Array.isArray(target.comments) && target.comments.length > 0) {
      let armedFirst = false;
      for (let i = 0; i < target.comments.length; i += 1) {
        const c = target.comments[i];
        if (c.status === "skipped" || c.status === "pending") {
          if (!armedFirst) {
            c.status = "scheduled_followup";
            c.dueAtMs = now + Math.max(0, c.delayMinutes ?? 0) * 60_000;
            c.error = undefined;
            armedFirst = true;
            if (i === 0) {
              target.firstCommentStatus = "scheduled_followup";
              target.firstCommentDueAtMs = c.dueAtMs;
              target.firstCommentError = undefined;
            }
          } else {
            c.status = "pending";
            c.error = undefined;
          }
          rearmedComments += 1;
        }
      }
    } else if (
      target.firstComment?.trim() &&
      (target.firstCommentStatus === "skipped" || target.firstCommentStatus === "pending")
    ) {
      target.firstCommentStatus = "scheduled_followup";
      target.firstCommentDueAtMs = now;
      target.firstCommentError = undefined;
      rearmedComments = 1;
    }

    target.updatedAt = new Date(now).toISOString();
    await this.save();
    return {
      connected: true,
      rearmedComments,
      job: target,
      summary: this.getSummary(),
    };
  }

  async getPlatformAnalytics(platformOrAccountId: string, days = 7): Promise<Record<string, unknown>> {
    await this.load();
    const now = this.now();
    this.prunePlatformCounters(now);
    const lookbackDays = Math.max(1, Math.min(365, Math.floor(Number(days) || 7)));
    const cutoffMs = now - lookbackDays * ONE_DAY_MS;
    const rawTarget = String(platformOrAccountId || "").trim();
    const targetKey = resolvePlatformSettingsKey(rawTarget);
    const isExactAccountId = rawTarget.includes(":");

    const matched = this.state.jobs.filter((job) => {
      if (isExactAccountId) return job.accountId === rawTarget;
      return job.platform === rawTarget || resolvePlatformSettingsKey(job.platform) === targetKey;
    });
    const inWindow = matched.filter((job) => {
      const ts = Date.parse(job.completedAt || job.updatedAt || job.createdAt || "");
      return Number.isFinite(ts) && ts >= cutoffMs;
    });

    const dailyMap = new Map<string, { date: string; published: number; failed: number; queued: number }>();
    for (let i = lookbackDays - 1; i >= 0; i -= 1) {
      const dayIso = new Date(now - i * ONE_DAY_MS).toISOString().slice(0, 10);
      dailyMap.set(dayIso, { date: dayIso, published: 0, failed: 0, queued: 0 });
    }
    let published = 0;
    let failed = 0;
    let queued = 0;
    let draft = 0;
    let commentsPosted = 0;
    let missingReleaseCount = 0;

    for (const job of inWindow) {
      const dayKey = (job.completedAt || job.scheduledAt || job.createdAt).slice(0, 10);
      const bucket = dailyMap.get(dayKey);
      if (job.status === "completed") {
        published += 1;
        if (bucket) bucket.published += 1;
        const hasRelease = Boolean(
          job.releaseId ||
            job.officialApiRemoteId ||
            job.wechatPublishId ||
            isDirectPublicPostUrlForScheduler(job.resultUrl),
        );
        if (!hasRelease) missingReleaseCount += 1;
      } else if (job.status === "failed") {
        failed += 1;
        if (bucket) bucket.failed += 1;
      } else if (job.status === "draft") {
        draft += 1;
      } else if (job.status !== "cancelled") {
        queued += 1;
        if (bucket) bucket.queued += 1;
      }
      if (Array.isArray(job.comments)) {
        commentsPosted += job.comments.filter((c) => c.status === "posted").length;
      } else if (job.firstCommentStatus === "posted") {
        commentsPosted += 1;
      }
    }

    const policy = getPlatformRateLimitPolicy(rawTarget);
    const canonicalPlatform = getPlatformIntegrationSettings(rawTarget).canonicalPlatformId;
    const recent24h = this.collectPlatformRecent24hTimestamps(
      now,
      canonicalPlatform,
      isExactAccountId ? rawTarget : undefined,
    );

    return {
      target: rawTarget,
      platformKey: targetKey,
      days: lookbackDays,
      source: "local-delivery-ledger",
      totals: {
        totalJobs: inWindow.length,
        published,
        failed,
        queued,
        draft,
        commentsPosted,
        missingReleaseCount,
        deliveryRate: published + failed > 0 ? Math.round((published / (published + failed)) * 1000) / 10 : null,
      },
      quotaHeadroom: {
        safeDailyMax: policy.safeDailyMax,
        usedLast24h: recent24h.length,
        remainingLast24h: Math.max(0, policy.safeDailyMax - recent24h.length),
      },
      series: [...dailyMap.values()],
    };
  }

  async getPostAnalytics(jobId: string, days = 7): Promise<Record<string, unknown>> {
    await this.load();
    const target = this.state.jobs.find((j) => j.id === jobId);
    if (!target) {
      return { ok: false, error: "JOB_NOT_FOUND", jobId };
    }
    const releaseId = target.releaseId || target.officialApiRemoteId || target.wechatPublishId || undefined;
    const hasDirectUrl = isDirectPublicPostUrlForScheduler(target.resultUrl);
    if (target.status === "completed" && !releaseId && !hasDirectUrl) {
      return {
        missing: true,
        jobId: target.id,
        platform: target.platform,
        title: target.title,
        status: target.status,
        completedAt: target.completedAt ?? null,
        hint: `Release ID/URL missing. Run posts:missing ${target.id} and posts:connect ${target.id} --release-id "<rid>" [--url "<url>"] to link it.`,
      };
    }
    const comments = Array.isArray(target.comments)
      ? target.comments
      : target.firstComment
        ? [
            {
              content: target.firstComment,
              status: target.firstCommentStatus ?? "pending",
              commentId: target.firstCommentId,
              dueAtMs: target.firstCommentDueAtMs,
              error: target.firstCommentError,
            },
          ]
        : [];
    return {
      missing: false,
      jobId: target.id,
      platform: target.platform,
      title: target.title,
      status: target.status,
      days: Math.max(1, Math.min(365, Math.floor(Number(days) || 7))),
      releaseId: releaseId ?? null,
      resultUrl: target.resultUrl ?? null,
      strategy: target.strategy,
      scheduledAt: target.scheduledAt,
      completedAt: target.completedAt ?? null,
      attempts: target.attempts,
      commentsSummary: {
        total: comments.length,
        posted: comments.filter((c) => c.status === "posted").length,
        scheduledFollowup: comments.filter((c) => c.status === "scheduled_followup").length,
        pending: comments.filter((c) => c.status === "pending").length,
        failed: comments.filter((c) => c.status === "failed").length,
        items: comments,
      },
      settings: target.settings ?? {},
      source: "local-delivery-ledger",
    };
  }

  async cancelJobs(filter: CancelQueueJobsFilter): Promise<{
    cancelled: boolean;
    cancelledCount: number;
    cancelledIds: string[];
    summary: AutonomousQueueSummary;
  }> {
    await this.load();
    const idSet = new Set<string>();
    if (typeof filter.jobId === "string" && filter.jobId.trim()) idSet.add(filter.jobId.trim());
    if (Array.isArray(filter.jobIds)) {
      for (const raw of filter.jobIds) {
        if (typeof raw === "string" && raw.trim()) idSet.add(raw.trim());
      }
    }
    const hasPlatform = typeof filter.platform === "string" && filter.platform.trim().length > 0;
    const hasSeries = typeof filter.seriesId === "string" && filter.seriesId.trim().length > 0;
    const hasStatus = typeof filter.status === "string" && filter.status.length > 0;
    if (idSet.size === 0 && !hasPlatform && !hasSeries && !hasStatus) {
      return { cancelled: false, cancelledCount: 0, cancelledIds: [], summary: this.getSummary() };
    }

    const now = this.now();
    const cancelledIds: string[] = [];
    for (const job of this.state.jobs) {
      if (job.status === "running" || job.status === "completed" || job.status === "cancelled") continue;
      if (idSet.size > 0 && !idSet.has(job.id)) continue;
      if (hasPlatform && job.platform !== filter.platform?.trim()) continue;
      if (hasSeries && job.seriesId !== filter.seriesId?.trim()) continue;
      if (hasStatus && filter.status !== "all_active" && job.status !== filter.status) continue;
      job.status = "cancelled";
      job.updatedAt = new Date(now).toISOString();
      cancelledIds.push(job.id);
    }

    if (cancelledIds.length > 0) {
      await this.save();
      await this.cleanupUnusedMedia();
    }
    return {
      cancelled: cancelledIds.length > 0,
      cancelledCount: cancelledIds.length,
      cancelledIds,
      summary: this.getSummary(),
    };
  }

  async cancelJob(jobId: string): Promise<{ cancelled: boolean; summary: AutonomousQueueSummary }> {
    const res = await this.cancelJobs({ jobId });
    return { cancelled: res.cancelled, summary: res.summary };
  }

  async purgeHistoryJobs(
    filter?: PurgeQueueHistoryFilter,
  ): Promise<{ purgedCount: number; summary: AutonomousQueueSummary }> {
    await this.load();
    const allowedTerminal = new Set<AutonomousJobStatus>(["completed", "cancelled", "failed"]);
    const rawStatuses = filter?.statuses;
    const requestedStatuses =
      Array.isArray(rawStatuses) && rawStatuses.length > 0
        ? rawStatuses.filter((s): s is "completed" | "cancelled" | "failed" => allowedTerminal.has(s))
        : (["completed", "cancelled"] as Array<"completed" | "cancelled" | "failed">);
    const statusSet = new Set<AutonomousJobStatus>(requestedStatuses);
    if (statusSet.size === 0) {
      return { purgedCount: 0, summary: this.getSummary() };
    }

    const targetJobId = typeof filter?.jobId === "string" && filter.jobId.trim() ? filter.jobId.trim() : undefined;
    const targetPlatform =
      typeof filter?.platform === "string" && filter.platform.trim() ? filter.platform.trim() : undefined;
    const targetSeries =
      typeof filter?.seriesId === "string" && filter.seriesId.trim() ? filter.seriesId.trim() : undefined;

    const before = this.state.jobs.length;
    this.state.jobs = this.state.jobs.filter((job) => {
      if (!statusSet.has(job.status)) return true;
      if (targetJobId && job.id !== targetJobId) return true;
      if (targetPlatform && job.platform !== targetPlatform) return true;
      if (targetSeries && job.seriesId !== targetSeries) return true;
      return false;
    });
    const purgedCount = before - this.state.jobs.length;
    if (purgedCount > 0) {
      await this.save();
      await this.cleanupUnusedMedia();
    }
    return { purgedCount, summary: this.getSummary() };
  }

  async rebalanceQueue(opts?: {
    intervalMinutes?: number;
  }): Promise<{ rebalanced: number; summary: AutonomousQueueSummary }> {
    await this.load();
    const now = this.now();
    this.prunePlatformCounters(now);
    const baseIntervalMinutes =
      typeof opts?.intervalMinutes === "number" && Number.isFinite(opts.intervalMinutes) && opts.intervalMinutes >= 1
        ? Math.min(Math.floor(opts.intervalMinutes), 10_080)
        : DEFAULT_DRIP_INTERVAL_MINUTES;
    const biliMax = this.deps.bilibiliMaxActive ?? DEFAULT_BILIBILI_MAX_ACTIVE;

    const activeJobs = this.state.jobs.filter(
      (job) => job.status === "pending" || job.status === "waiting_quota_window",
    );
    if (activeJobs.length === 0) {
      return { rebalanced: 0, summary: this.getSummary() };
    }

    const activeIds = new Set(activeJobs.map((j) => j.id));
    const grouped = new Map<string, { platform: string; accountId?: string; jobs: AutonomousQueueJob[] }>();
    for (const job of activeJobs) {
      const scopeKey = this.quotaScopeKey(job.platform, job.accountId);
      const entry = grouped.get(scopeKey) ?? { platform: job.platform, accountId: job.accountId, jobs: [] };
      entry.jobs.push(job);
      grouped.set(scopeKey, entry);
    }

    let rebalanced = 0;
    for (const { platform, accountId, jobs: group } of grouped.values()) {
      group.sort((a, b) => a.scheduledAtMs - b.scheduledAtMs || a.createdAt.localeCompare(b.createdAt));
      const policy = getPlatformRateLimitPolicy(platform);
      const dailyCap = this.resolveDailyCap(platform);
      const intervalMs = Math.max(baseIntervalMinutes, policy.minIntervalMinutes) * 60_000;
      const simDispatches = [...this.collectPlatformRecent24hTimestamps(now, platform, accountId)];
      const occupied = this.collectOccupiedPlatformSlots(platform, now, activeIds, accountId);

      for (const job of group) {
        let dispatchMs = Math.max(
          now,
          simDispatches.length > 0 ? (simDispatches[simDispatches.length - 1] ?? now) + intervalMs : now,
        );

        while (true) {
          const activeInWindow = simDispatches.filter((ts) => dispatchMs - ts < ONE_DAY_MS);
          if (activeInWindow.length < dailyCap) break;
          const releaseBase = activeInWindow[activeInWindow.length - dailyCap] ?? activeInWindow[0] ?? dispatchMs;
          const nextOpen = releaseBase + ONE_DAY_MS + 60_000;
          dispatchMs = Math.max(dispatchMs + 60_000, nextOpen);
        }

        if (platform === "VIDEO_BILIBILI") {
          while (true) {
            const activeSlots = occupied.filter((ts) => ts > dispatchMs).sort((a, b) => a - b);
            if (activeSlots.length < biliMax) break;
            const releaseSlot = activeSlots[activeSlots.length - biliMax] ?? activeSlots[0] ?? dispatchMs;
            dispatchMs = Math.max(dispatchMs + 60_000, releaseSlot + 60_000);
          }
        }

        if (job.strategy === "native_schedule") {
          const minPub = ceilTo15Min(dispatchMs + MIN_NATIVE_SCHEDULE_LEAD_MS);
          const nextSched = this.allocateFreeSlot(minPub, true, occupied, intervalMs);
          job.scheduledAtMs = nextSched;
          job.scheduledAt = new Date(nextSched).toISOString();
          job.nextAttemptAtMs = dispatchMs;
        } else {
          const nextSched = this.allocateFreeSlot(dispatchMs, false, occupied, intervalMs);
          job.scheduledAtMs = nextSched;
          job.scheduledAt = new Date(nextSched).toISOString();
          job.nextAttemptAtMs = nextSched;
          dispatchMs = nextSched;
        }

        const recentAtNow = simDispatches.filter((ts) => now - ts < ONE_DAY_MS).length;
        if (job.nextAttemptAtMs > now + 60_000) {
          job.status = "waiting_quota_window";
          job.lastReason =
            recentAtNow >= dailyCap
              ? platform === "VIDEO_KUAISHOU"
                ? `kuaishou_rolling_24h_cap_${dailyCap}`
                : `daily_safety_cap_${dailyCap}`
              : "hourly_platform_pacing";
        } else {
          job.status = "pending";
          job.lastReason = undefined;
        }
        job.updatedAt = new Date(now).toISOString();
        simDispatches.push(dispatchMs);
        simDispatches.sort((a, b) => a - b);
        rebalanced += 1;
      }
    }

    await this.save();
    return { rebalanced, summary: this.getSummary() };
  }

  private buildBrowserSyncData(job: AutonomousQueueJob, now: number): Record<string, unknown> {
    const isFutureNativeSchedule = job.strategy === "native_schedule" && job.scheduledAtMs > now + 5 * 60_000;
    const isDynamic = job.platform.startsWith("DYNAMIC_");
    const hasVideo = Boolean(job.media?.videoPath);
    const dispatchTitle =
      job.platform === "VIDEO_WEIXINCHANNEL"
        ? sanitizeWeixinChannelShortTitle(job.title, {
            enforceMinLength: true,
            fallbackText: job.content || job.description,
          })
        : job.title;
    const data: Record<string, unknown> = {
      title: dispatchTitle,
      content: job.content,
      ...(job.description !== undefined ? { description: job.description } : {}),
      ...(job.digest ? { digest: job.digest } : {}),
      ...(job.htmlContent ? { htmlContent: job.htmlContent } : {}),
      ...(job.markdownContent ? { markdownContent: job.markdownContent } : {}),
      tags: job.tags,
      ...(job.category ? { category: job.category } : {}),
      ...(typeof job.original === "boolean" ? { original: job.original } : {}),
      ...(job.settings && Object.keys(job.settings).length > 0 ? { platformSettings: job.settings } : {}),
      ...(job.firstComment ? { firstComment: job.firstComment } : {}),
      ...(isFutureNativeSchedule ? { scheduledPublishTime: job.scheduledAtMs } : {}),
      ...(job.media?.videoPath ? { videoPath: job.media.videoPath } : {}),
      ...(isDynamic && job.media?.videoPath ? { videoPaths: [job.media.videoPath], images: [] } : {}),
      ...(job.media?.coverPath && !(isDynamic && hasVideo) ? { coverPath: job.media.coverPath } : {}),
      ...(job.media?.verticalCoverPath ? { verticalCoverPath: job.media.verticalCoverPath } : {}),
      ...(job.media?.horizontalCoverPath ? { horizontalCoverPath: job.media.horizontalCoverPath } : {}),
      ...(job.media?.audioPath ? { audioPath: job.media.audioPath } : {}),
      ...(job.media?.imagePaths?.length && !(isDynamic && hasVideo) ? { imagePaths: job.media.imagePaths } : {}),
      ...(isDynamic && !hasVideo && !job.media?.imagePaths?.length ? { images: [], videos: [] } : {}),
      ...(isDynamic && !hasVideo && job.media?.imagePaths?.length ? { videos: [] } : {}),
    };
    return {
      platforms: [
        {
          name: job.platform,
          ...(job.accountId ? { accountId: job.accountId } : {}),
          ...(job.accountName ? { accountName: job.accountName } : {}),
          ...(job.profileId ? { profileId: job.profileId } : {}),
        },
      ],
      isAutoPublish: job.autoPublish,
      data,
    };
  }

  async tick(): Promise<{
    processed: number;
    jobId?: string;
    platform?: string;
    status?: AutonomousJobStatus;
    reason?: string;
  }> {
    if (this.tickInFlight) return { processed: 0 };
    this.tickInFlight = true;
    try {
      await this.load();
      const now = this.now();
      this.prunePlatformCounters(now);
      const quotaRetryMs = this.deps.quotaRetryDelayMs ?? DEFAULT_QUOTA_RETRY_MS;
      const biliMax = this.deps.bilibiliMaxActive ?? DEFAULT_BILIBILI_MAX_ACTIVE;
      const pacingMs = this.deps.pacingMs ?? DEFAULT_PACING_MS;
      const enforceDailySafetyCaps = this.deps.enforceDailySafetyCaps !== false;
      const perPlatformCooldownMs =
        this.deps.perPlatformUploadCooldownMs !== undefined
          ? Math.max(0, this.deps.perPlatformUploadCooldownMs)
          : pacingMs === 0
            ? 0
            : DEFAULT_DRIP_INTERVAL_MINUTES * 60_000;

      const lastDispatchByScope = new Map<string, number>();
      const rawCandidates = this.state.jobs.filter(
        (job) => (job.status === "pending" || job.status === "waiting_quota_window") && job.nextAttemptAtMs <= now,
      );
      for (const job of rawCandidates) {
        const scopeKey = this.quotaScopeKey(job.platform, job.accountId);
        if (!lastDispatchByScope.has(scopeKey)) {
          const recent = this.collectPlatformRecent24hTimestamps(now, job.platform, job.accountId);
          lastDispatchByScope.set(scopeKey, recent.length > 0 ? (recent[recent.length - 1] ?? 0) : 0);
        }
      }

      const candidates = rawCandidates.sort((a, b) => {
        const aImpromptu = a.priority === "impromptu" ? 0 : 1;
        const bImpromptu = b.priority === "impromptu" ? 0 : 1;
        if (aImpromptu !== bImpromptu) return aImpromptu - bImpromptu;
        const scopeA = this.quotaScopeKey(a.platform, a.accountId);
        const scopeB = this.quotaScopeKey(b.platform, b.accountId);
        if (scopeA !== scopeB) {
          const triesDiff = a.attempts + (a.transportRetries ?? 0) - (b.attempts + (b.transportRetries ?? 0));
          if (triesDiff !== 0) return triesDiff;
          const lastA = lastDispatchByScope.get(scopeA) ?? 0;
          const lastB = lastDispatchByScope.get(scopeB) ?? 0;
          if (lastA !== lastB) return lastA - lastB;
          if (a.nextAttemptAtMs !== b.nextAttemptAtMs) return a.nextAttemptAtMs - b.nextAttemptAtMs;
        }
        return a.scheduledAtMs - b.scheduledAtMs || a.createdAt.localeCompare(b.createdAt);
      });

      let stateMutated = false;

      // 0) Sweep completed jobs whose scheduled follow-up comments (multi-comment chain or firstComment) are due
      if (this.deps.dispatchFirstComment) {
        let dueJob: AutonomousQueueJob | undefined;
        let dueCommentIdx = -1;
        for (const job of this.state.jobs) {
          if (job.status !== "completed") continue;
          if (Array.isArray(job.comments) && job.comments.length > 0) {
            const idx = job.comments.findIndex(
              (c) => c.status === "scheduled_followup" && typeof c.dueAtMs === "number" && c.dueAtMs <= now,
            );
            if (idx >= 0) {
              dueJob = job;
              dueCommentIdx = idx;
              break;
            }
          } else if (
            Boolean(job.firstComment?.trim()) &&
            job.firstCommentStatus === "scheduled_followup" &&
            typeof job.firstCommentDueAtMs === "number" &&
            job.firstCommentDueAtMs <= now
          ) {
            dueJob = job;
            dueCommentIdx = 0;
            break;
          }
        }
        if (dueJob) {
          const commentText =
            Array.isArray(dueJob.comments) && dueJob.comments[dueCommentIdx]
              ? dueJob.comments[dueCommentIdx].content
              : (dueJob.firstComment ?? "");
          const fcRes = await this.deps
            .dispatchFirstComment({
              platform: dueJob.platform,
              url: dueJob.resultUrl,
              remoteId: dueJob.releaseId || dueJob.officialApiRemoteId,
              comment: commentText,
              accountId: dueJob.accountId,
              profileId: dueJob.profileId,
            })
            .catch((err) => ({
              ok: false,
              status: "failed" as const,
              reason: err instanceof Error ? err.message : String(err),
            }));
          const commentFinishedNow = this.now();
          if (Array.isArray(dueJob.comments) && dueJob.comments[dueCommentIdx]) {
            dueJob.comments[dueCommentIdx].status = fcRes.status;
            dueJob.comments[dueCommentIdx].commentId = "commentId" in fcRes ? fcRes.commentId : undefined;
            dueJob.comments[dueCommentIdx].error = fcRes.ok ? undefined : fcRes.reason;
            const nextComment = dueJob.comments[dueCommentIdx + 1];
            if (nextComment && nextComment.status === "pending") {
              nextComment.status = "scheduled_followup";
              nextComment.dueAtMs = commentFinishedNow + Math.max(0, nextComment.delayMinutes ?? 0) * 60_000;
            }
          }
          if (dueCommentIdx === 0) {
            dueJob.firstCommentStatus = fcRes.status;
            dueJob.firstCommentId = "commentId" in fcRes ? fcRes.commentId : undefined;
            dueJob.firstCommentError = fcRes.ok ? undefined : fcRes.reason;
          }
          dueJob.updatedAt = new Date(commentFinishedNow).toISOString();
          await this.save();
          return {
            processed: 1,
            jobId: dueJob.id,
            platform: dueJob.platform,
            status: dueJob.status,
            reason:
              dueCommentIdx === 0 ? `first_comment_${fcRes.status}` : `comment_${dueCommentIdx + 1}_${fcRes.status}`,
          };
        }
      }

      for (const job of candidates) {
        // At-Most-Once checkpoint guard: if this job already has a checkpointed platformWorkId,
        // perform finalize/verify ONLY and NEVER re-upload or double-publish!
        if (job.platformWorkId?.trim()) {
          await this.finalizeJobFromCheckpointedWorkId(job, "checkpoint_work_id_finalized");
          await this.save();
          await this.cleanupUnusedMedia();
          return {
            processed: 1,
            jobId: job.id,
            platform: job.platform,
            status: job.status,
            reason: "checkpoint_work_id_finalized",
          };
        }

        // 1) Official WeChat MP API jobs never need Chrome extension or browser pacing
        if (job.strategy === "cloud_wechat_mp_api") {
          job.status = "running";
          job.attempts += 1;
          job.updatedAt = new Date(now).toISOString();
          job.lastUpdatedAt = job.updatedAt;
          await this.save();

          const runWeChat = this.deps.executeWeChatMp ?? executeLocalWeChatMpPublish;
          const receipt = await runWeChat({
            ...(job.accountId ? { accountId: job.accountId } : {}),
            title: job.title,
            contentHtml: job.htmlContent || job.content,
            digest: job.digest || job.description,
            coverPath: job.media?.coverPath || job.media?.horizontalCoverPath,
            publishMode: job.autoPublish ? "freepublish" : "draft_only",
          });

          const finishedNow = this.now();
          if (receipt.ok) {
            job.status = "completed";
            job.wechatDraftMediaId = receipt.draftMediaId;
            job.wechatPublishId = receipt.publishId;
            if (receipt.publishId || receipt.draftMediaId) {
              job.platformWorkId = receipt.publishId || receipt.draftMediaId;
            }
            job.linkStatus = receipt.publishId ? "ready" : "pending";
            job.lastReason = receipt.mode === "freepublish" ? "wechat_freepublish_submitted" : "wechat_draft_saved";
            job.lastError = undefined;
            job.completedAt = new Date(finishedNow).toISOString();
            job.updatedAt = job.completedAt;
            job.lastUpdatedAt = job.completedAt;
            this.recordPlatformDispatch(job.platform, job.accountId, finishedNow);
            this.notifyJobCompleted(job);
            await this.save();
            await this.cleanupUnusedMedia();
            return { processed: 1, jobId: job.id, platform: job.platform, status: job.status, reason: job.lastReason };
          }

          if (receipt.fallbackToBrowserDraft) {
            job.strategy = "due_time_direct";
            job.autoPublish = false;
            job.status = "pending";
            job.nextAttemptAtMs = finishedNow;
            job.lastReason = "wechat_api_fallback_browser_draft";
            job.lastError = receipt.errmsg;
            job.updatedAt = new Date(finishedNow).toISOString();
            await this.save();
            return { processed: 1, jobId: job.id, platform: job.platform, status: job.status, reason: job.lastReason };
          }

          if (receipt.code === "WECHAT_IP_NOT_WHITELISTED") {
            job.status = "paused_human_action";
            job.humanActionReason = receipt.egressIp
              ? `wechat_ip_whitelist_required:${receipt.egressIp}`
              : "wechat_ip_whitelist_required";
            job.lastError = receipt.errmsg;
            job.updatedAt = new Date(finishedNow).toISOString();
            await this.save();
            return { processed: 1, jobId: job.id, platform: job.platform, status: job.status, reason: receipt.code };
          }

          job.status = job.attempts < job.maxAttempts ? "pending" : "failed";
          job.nextAttemptAtMs = finishedNow + 5 * 60_000 * job.attempts;
          job.lastReason = receipt.code;
          job.lastError = receipt.errmsg;
          job.updatedAt = new Date(finishedNow).toISOString();
          await this.save();
          return { processed: 1, jobId: job.id, platform: job.platform, status: job.status, reason: receipt.code };
        }

        // 1b) Global Official API jobs (YouTube/LinkedIn/X) run headless without Chrome,
        // and seamlessly fall back to browser-native delivery whenever quota/tier/auth fails.
        if (job.strategy === "official_api") {
          if (job.platform !== "VIDEO_YOUTUBE" && job.scheduledAtMs > now) {
            job.nextAttemptAtMs = job.scheduledAtMs;
            stateMutated = true;
            continue;
          }

          try {
            if (await this.ensureJobMediaStaged(job)) {
              stateMutated = true;
            }
          } catch (err) {
            job.status = "failed";
            job.lastReason = "local_media_missing";
            job.lastError = err instanceof Error ? err.message : String(err);
            job.updatedAt = new Date(now).toISOString();
            await this.save();
            continue;
          }

          job.status = "running";
          job.attempts += 1;
          job.updatedAt = new Date(now).toISOString();
          job.lastUpdatedAt = job.updatedAt;
          await this.save();

          const runOfficial = this.deps.executeOfficialApi ?? executeLocalOfficialApiPublish;
          const receipt = await runOfficial({
            platform: job.platform,
            ...(job.accountId ? { accountId: job.accountId } : {}),
            title: job.title,
            content: job.content,
            description: job.description,
            tags: job.tags,
            videoPath: job.media?.videoPath,
            coverPath: job.media?.coverPath,
            horizontalCoverPath: job.media?.horizontalCoverPath,
            imagePaths: job.media?.imagePaths,
            ...(job.settings ? { settings: job.settings } : {}),
            scheduledAtMs:
              job.platform === "VIDEO_YOUTUBE" && job.scheduledAtMs > now + 5 * 60_000 ? job.scheduledAtMs : undefined,
            firstComment: job.firstComment,
          }).catch((err) => ({
            ok: false as const,
            provider: resolveOfficialProviderForPlatform(job.platform) ?? ("youtube" as const),
            code: "OFFICIAL_API_EXEC_ERROR",
            errmsg: err instanceof Error ? err.message : String(err),
            fallbackToBrowser: true,
          }));

          const finishedNow = this.now();
          if (receipt.ok) {
            job.status = "completed";
            job.resultUrl = receipt.url;
            job.releaseId = receipt.remoteId;
            job.officialApiProvider = receipt.provider;
            job.officialApiRemoteId = receipt.remoteId;
            job.platformWorkId = receipt.remoteId;
            job.linkStatus = receipt.url ? "ready" : "pending";
            job.lastReason = receipt.scheduled ? "official_api_scheduled" : "official_api_published";
            job.lastError = undefined;
            job.humanActionReason = undefined;
            job.completedAt = new Date(finishedNow).toISOString();
            job.updatedAt = job.completedAt;
            job.lastUpdatedAt = job.completedAt;
            if (job.firstComment?.trim()) {
              if (receipt.firstCommentId) {
                job.firstCommentStatus = "posted";
                job.firstCommentId = receipt.firstCommentId;
                job.firstCommentError = undefined;
              } else if (receipt.scheduled && receipt.url) {
                job.firstCommentStatus = "scheduled_followup";
                job.firstCommentDueAtMs = job.scheduledAtMs + 2 * 60_000;
                job.firstCommentError = receipt.firstCommentError;
              } else if (receipt.firstCommentError) {
                job.firstCommentStatus = "failed";
                job.firstCommentError = receipt.firstCommentError;
              } else {
                job.firstCommentStatus = "skipped";
              }
              if (Array.isArray(job.comments) && job.comments[0]) {
                job.comments[0].status = job.firstCommentStatus;
                job.comments[0].commentId = job.firstCommentId;
                job.comments[0].dueAtMs = job.firstCommentDueAtMs;
                job.comments[0].error = job.firstCommentError;
                if (job.comments[0].status === "posted" && job.comments[1] && job.comments[1].status === "pending") {
                  job.comments[1].status = "scheduled_followup";
                  job.comments[1].dueAtMs = finishedNow + Math.max(0, job.comments[1].delayMinutes ?? 0) * 60_000;
                }
              }
            }
            this.recordPlatformDispatch(job.platform, job.accountId, finishedNow);
            this.notifyJobCompleted(job);
            await this.save();
            await this.cleanupUnusedMedia();
            return { processed: 1, jobId: job.id, platform: job.platform, status: job.status, reason: job.lastReason };
          }

          if (receipt.fallbackToBrowser !== false && !isDomInjectionBanProtected(job.platform)) {
            job.strategy = NATIVE_SCHEDULE_PLATFORMS.has(job.platform) ? "native_schedule" : "due_time_direct";
            job.status = "pending";
            job.attempts = Math.max(0, job.attempts - 1);
            job.nextAttemptAtMs = finishedNow;
            job.lastReason = "official_api_fallback_browser";
            job.lastError = `${receipt.code}: ${receipt.errmsg}`;
            job.updatedAt = new Date(finishedNow).toISOString();
            await this.save();
            return {
              processed: 1,
              jobId: job.id,
              platform: job.platform,
              status: job.status,
              reason: "official_api_fallback_browser",
            };
          }

          const blockedReason = banProtectionReason(job.platform);
          if (blockedReason) {
            const isMeta = blockedReason === "meta_dom_blocked_ban_protection";
            job.status = "paused_human_action";
            job.humanActionReason = isMeta ? "meta_official_api_required" : "linkedin_official_api_required";
            job.lastReason = blockedReason;
            job.lastError = isMeta
              ? `Meta browser DOM fallback blocked by default to prevent Accounts Center cascade bans (${receipt.code}: ${receipt.errmsg}). Reconnect Official Meta Graph / Threads OAuth API or explicitly set ${UNSAFE_META_DOM_ENV_FLAG}=1.`
              : `LinkedIn browser DOM fallback blocked by default to prevent account bans (${receipt.code}: ${receipt.errmsg}). Reconnect LinkedIn Official OAuth API or explicitly set ${UNSAFE_LINKEDIN_DOM_ENV_FLAG}=1.`;
            job.updatedAt = new Date(finishedNow).toISOString();
            await this.save();
            return {
              processed: 1,
              jobId: job.id,
              platform: job.platform,
              status: job.status,
              reason: blockedReason,
            };
          }

          job.status = job.attempts < job.maxAttempts ? "pending" : "failed";
          job.nextAttemptAtMs = finishedNow + 5 * 60_000 * job.attempts;
          job.lastReason = receipt.code;
          job.lastError = receipt.errmsg;
          job.updatedAt = new Date(finishedNow).toISOString();
          await this.save();
          return { processed: 1, jobId: job.id, platform: job.platform, status: job.status, reason: receipt.code };
        }

        // 2) LinkedIn & Meta Ban Protection: never dispatch via DOM extension unless unsafe opt-in env is set
        const preDispatchBlock = banProtectionReason(job.platform);
        if (preDispatchBlock) {
          const isMeta = preDispatchBlock === "meta_dom_blocked_ban_protection";
          job.status = "paused_human_action";
          job.humanActionReason = isMeta ? "meta_official_api_required" : "linkedin_official_api_required";
          job.lastReason = preDispatchBlock;
          job.lastError = isMeta
            ? `Meta browser DOM injection is blocked by default to prevent Accounts Center cascade bans. Connect Official Meta Graph / Threads OAuth API (or set ${UNSAFE_META_DOM_ENV_FLAG}=1 at your own risk).`
            : `LinkedIn browser DOM injection is blocked by default to prevent account fingerprint bans. Connect LinkedIn Official OAuth API (or set ${UNSAFE_LINKEDIN_DOM_ENV_FLAG}=1 at your own risk).`;
          job.updatedAt = new Date(now).toISOString();
          await this.save();
          return {
            processed: 1,
            jobId: job.id,
            platform: job.platform,
            status: job.status,
            reason: preDispatchBlock,
          };
        }

        // 2a) Post-failure DOM drift breaker pause check
        const driftBlock = this.deps.isPlatformBlocked?.(job.platform);
        if (driftBlock?.blocked) {
          continue;
        }

        // 2b) Browser-based jobs require extension connected + pacing window
        if (!this.deps.isExtensionConnected(job.profileId)) {
          continue;
        }
        if (this.lastBrowserDispatchAtMs > 0 && now - this.lastBrowserDispatchAtMs < pacingMs) {
          return { processed: 0 };
        }

        // Due-time direct jobs must wait until scheduledAtMs
        if (job.strategy === "due_time_direct" && job.scheduledAtMs > now) {
          job.nextAttemptAtMs = job.scheduledAtMs;
          stateMutated = true;
          continue;
        }

        // B站 7-slot native scheduled cap check (independent per account!)
        if (job.platform === "VIDEO_BILIBILI" && job.scheduledAtMs > now + 5 * 60_000) {
          if (this.countBilibiliActiveSlots(now, job.accountId) >= biliMax) {
            const earliest = this.earliestBilibiliReleaseMs(now, job.accountId);
            job.status = "waiting_quota_window";
            job.lastReason = "bilibili_schedule_cap_7";
            job.nextAttemptAtMs = earliest ? Math.min(earliest + 60_000, now + quotaRetryMs) : now + quotaRetryMs;
            job.updatedAt = new Date(now).toISOString();
            stateMutated = true;
            continue;
          }
        }

        // All-platform rolling 24h anti-shadowban safety cap check (independent per account!)
        const recent24h = this.collectPlatformRecent24hTimestamps(now, job.platform, job.accountId);
        if (enforceDailySafetyCaps) {
          const dailyCap = this.resolveDailyCap(job.platform);
          if (recent24h.length >= dailyCap) {
            const releaseBase = recent24h[recent24h.length - dailyCap] ?? recent24h[0] ?? now;
            const reopenAt = releaseBase + ONE_DAY_MS + 60_000;
            job.status = "waiting_quota_window";
            job.lastReason =
              job.platform === "VIDEO_KUAISHOU"
                ? `kuaishou_rolling_24h_cap_${dailyCap}`
                : `daily_safety_cap_${dailyCap}`;
            job.nextAttemptAtMs = Math.min(reopenAt, now + quotaRetryMs);
            if (job.scheduledAtMs < reopenAt) {
              const occupied = this.collectOccupiedPlatformSlots(job.platform, now, new Set([job.id]), job.accountId);
              const isNative = job.strategy === "native_schedule";
              const nextSlot = this.allocateFreeSlot(
                isNative ? reopenAt + MIN_NATIVE_SCHEDULE_LEAD_MS : reopenAt,
                isNative,
                occupied,
                DEFAULT_DRIP_INTERVAL_MINUTES * 60_000,
              );
              job.scheduledAtMs = nextSlot;
              job.scheduledAt = new Date(nextSlot).toISOString();
            }
            job.updatedAt = new Date(now).toISOString();
            stateMutated = true;
            continue;
          }
        }

        // Per-(platform, accountId) 1h upload/dispatch cooldown (prevents back-to-back burst uploads)
        if (perPlatformCooldownMs > 0 && recent24h.length > 0) {
          const latestTs = recent24h[recent24h.length - 1] ?? 0;
          if (latestTs > 0 && now - latestTs < perPlatformCooldownMs) {
            const nextUploadAt = latestTs + perPlatformCooldownMs;
            job.status = "waiting_quota_window";
            job.lastReason = "hourly_platform_pacing";
            job.nextAttemptAtMs = nextUploadAt;
            job.updatedAt = new Date(now).toISOString();
            stateMutated = true;
            continue;
          }
        }

        // Roll forward expired native_schedule slots before dispatching so delayed jobs never burst-fire live
        if (job.strategy === "native_schedule" && job.scheduledAtMs < now + MIN_NATIVE_SCHEDULE_LEAD_MS) {
          const occupied = this.collectOccupiedPlatformSlots(job.platform, now, new Set([job.id]), job.accountId);
          const nextSlot = this.allocateFreeSlot(
            now + MIN_NATIVE_SCHEDULE_LEAD_MS,
            true,
            occupied,
            DEFAULT_DRIP_INTERVAL_MINUTES * 60_000,
          );
          job.scheduledAtMs = nextSlot;
          job.scheduledAt = new Date(nextSlot).toISOString();
          job.updatedAt = new Date(now).toISOString();
          stateMutated = true;
        }

        // Ensure local media is staged (auto re-stage from sourceMedia if missing) before dispatching
        try {
          if (await this.ensureJobMediaStaged(job)) {
            stateMutated = true;
          }
        } catch (err) {
          job.status = "failed";
          job.lastReason = "local_media_missing";
          job.lastError = err instanceof Error ? err.message : String(err);
          job.updatedAt = new Date(now).toISOString();
          await this.save();
          continue;
        }

        // Preflight media BEFORE opening a browser tab or burning retry attempts (D-043)
        const preflight = await validateJobMediaPreflight({
          platform: job.platform,
          contentType: job.contentType,
          media: job.media,
        });
        if (!preflight.ok) {
          job.status = "failed";
          job.lastReason = preflight.errors[0]?.code || "media_preflight_failed";
          job.lastError = formatMediaPreflightError(preflight);
          job.updatedAt = new Date(now).toISOString();
          await this.save();
          continue;
        }

        // Dispatch this browser job (single-flight!)
        if (job.platform === "VIDEO_WEIXINCHANNEL") {
          await this.attachWeixinChannelLinkMeta(job);
        }
        job.status = "running";
        job.attempts += 1;
        job.updatedAt = new Date(now).toISOString();
        job.lastUpdatedAt = job.updatedAt;
        await this.save();

        const syncData = this.buildBrowserSyncData(job, now);
        let outcome: SchedulerDispatchOutcome;
        try {
          outcome = await this.deps.dispatchBrowserPublish({
            platform: job.platform,
            syncData,
            autoPublish: job.autoPublish,
            ...(job.accountId ? { accountId: job.accountId } : {}),
            ...(job.profileId ? { profileId: job.profileId } : {}),
          });
        } catch (err) {
          outcome = {
            ok: false,
            reason: "bridge_dispatch_error",
            error: err instanceof Error ? err.message : String(err),
          };
        }

        const finishedNow = this.now();
        this.lastBrowserDispatchAtMs = finishedNow;
        job.lastTaskId = outcome.taskId ?? job.lastTaskId;
        job.lastReason = outcome.reason ?? outcome.targetStatus;

        if (outcome.ok) {
          job.status = "completed";
          job.lastError = undefined;
          job.humanActionReason = undefined;
          job.transportRetries = 0;
          job.resultUrl = outcome.url;
          const prov = resolveOfficialProviderForPlatform(job.platform);
          const extractedWorkId = prov && outcome.url ? extractOfficialTargetId(prov, outcome.url) : null;
          if (extractedWorkId && !job.platformWorkId) {
            job.platformWorkId = extractedWorkId;
          }
          job.linkStatus = isDirectPublicPostUrlForScheduler(outcome.url) ? "ready" : "pending";
          if (job.platform === "VIDEO_WEIXINCHANNEL" && !isDirectPublicPostUrlForScheduler(outcome.url)) {
            await this.attachWeixinChannelLinkMeta(job);
          }
          job.completedAt = new Date(finishedNow).toISOString();
          job.updatedAt = job.completedAt;
          job.lastUpdatedAt = job.completedAt;
          if (job.firstComment?.trim()) {
            const firstDelayMin = Math.max(0, job.comments?.[0]?.delayMinutes ?? 0);
            if (outcome.firstCommentStatus === "posted") {
              job.firstCommentStatus = "posted";
              job.firstCommentError = undefined;
            } else if (job.scheduledAtMs > finishedNow + 5 * 60_000) {
              if (isDirectPublicPostUrlForScheduler(outcome.url)) {
                job.firstCommentStatus = "scheduled_followup";
                job.firstCommentDueAtMs = job.scheduledAtMs + Math.max(2, firstDelayMin) * 60_000;
                job.firstCommentError = undefined;
              } else {
                job.firstCommentStatus = "skipped";
                job.firstCommentError = "native_schedule_url_pending";
              }
            } else if (firstDelayMin > 0 && isDirectPublicPostUrlForScheduler(outcome.url)) {
              job.firstCommentStatus = "scheduled_followup";
              job.firstCommentDueAtMs = finishedNow + firstDelayMin * 60_000;
              job.firstCommentError = undefined;
            } else if (this.deps.dispatchFirstComment && isDirectPublicPostUrlForScheduler(outcome.url)) {
              const fcRes = await this.deps
                .dispatchFirstComment({
                  platform: job.platform,
                  url: outcome.url,
                  comment: job.firstComment,
                  accountId: job.accountId,
                  profileId: job.profileId,
                })
                .catch((err) => ({
                  ok: false,
                  status: "failed" as const,
                  reason: err instanceof Error ? err.message : String(err),
                }));
              job.firstCommentStatus = fcRes.status;
              job.firstCommentId = "commentId" in fcRes ? fcRes.commentId : undefined;
              job.firstCommentError = fcRes.ok ? undefined : fcRes.reason;
            } else {
              job.firstCommentStatus = outcome.firstCommentStatus ?? "skipped";
              job.firstCommentError = outcome.firstCommentReason || "post_url_not_direct";
            }
            if (Array.isArray(job.comments) && job.comments[0]) {
              job.comments[0].status = job.firstCommentStatus;
              job.comments[0].commentId = job.firstCommentId;
              job.comments[0].dueAtMs = job.firstCommentDueAtMs;
              job.comments[0].error = job.firstCommentError;
              if (job.comments[0].status === "posted" && job.comments[1] && job.comments[1].status === "pending") {
                job.comments[1].status = "scheduled_followup";
                job.comments[1].dueAtMs = finishedNow + Math.max(0, job.comments[1].delayMinutes ?? 0) * 60_000;
              }
            }
          }
          if (job.platform === "VIDEO_BILIBILI" && job.scheduledAtMs > finishedNow) {
            const scopeKey = this.quotaScopeKey("VIDEO_BILIBILI", job.accountId);
            const list = this.state.platformActiveSlots[scopeKey] ?? [];
            list.push(job.scheduledAtMs);
            this.state.platformActiveSlots[scopeKey] = list;
          }
          this.recordPlatformDispatch(job.platform, job.accountId, finishedNow);
          this.notifyJobCompleted(job);
          await this.save();
          await this.cleanupUnusedMedia();
          return { processed: 1, jobId: job.id, platform: job.platform, status: job.status, reason: job.lastReason };
        }

        // D-043 At-Most-Once Invariant: any post-dispatch uncertain outcome pauses ONLY this job
        // without decrementing attempts, requeuing, or touching unrelated sibling jobs.
        if (isUncertainPublishOutcome(outcome)) {
          const diag = [outcome.reason, outcome.targetStatus, outcome.error]
            .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
            .join(" / ");
          job.status = "paused_human_action";
          job.humanActionReason = UNCERTAIN_PUBLISH_HUMAN_REASON;
          job.lastReason = UNCERTAIN_PUBLISH_HUMAN_REASON;
          job.lastError = diag ? `${UNCERTAIN_PUBLISH_PLAIN_ERROR} (${diag})` : UNCERTAIN_PUBLISH_PLAIN_ERROR;
          job.nextAttemptAtMs = UNCERTAIN_PAUSE_NEXT_ATTEMPT_MS;
          job.updatedAt = new Date(finishedNow).toISOString();
          await this.save();
          return {
            processed: 1,
            jobId: job.id,
            platform: job.platform,
            status: job.status,
            reason: UNCERTAIN_PUBLISH_HUMAN_REASON,
          };
        }

        const transportSignal = `${outcome.reason || ""} ${outcome.error || ""}`;
        if (!isUncertainPublishOutcome(outcome) && TRANSIENT_TRANSPORT_RE.test(transportSignal)) {
          job.attempts = Math.max(0, job.attempts - 1);
          job.transportRetries = (job.transportRetries ?? 0) + 1;
          job.lastError = outcome.error || outcome.reason || "bridge_transport_timeout";
          if (job.transportRetries <= 8) {
            job.status = "pending";
            job.nextAttemptAtMs = finishedNow + 45_000;
            job.updatedAt = new Date(finishedNow).toISOString();
            await this.save();
            return {
              processed: 1,
              jobId: job.id,
              platform: job.platform,
              status: job.status,
              reason: "transport_requeued",
            };
          }
        }

        const mappedHumanGate =
          outcome.reason && HUMAN_GATE_REASONS.has(outcome.reason)
            ? outcome.reason
            : outcome.error === "wsAutoPublishLoginRequiredNote"
              ? "login_required"
              : outcome.error === "wsPublicationCaptchaRequired"
                ? "captcha_required"
                : null;

        if (mappedHumanGate) {
          job.status = "paused_human_action";
          job.humanActionReason = mappedHumanGate;
          job.lastError = outcome.error || mappedHumanGate;
          job.updatedAt = new Date(finishedNow).toISOString();
          if (this.deps.onHumanGate) {
            await Promise.resolve(
              this.deps.onHumanGate({
                platform: job.platform,
                accountId: job.accountId,
                profileId: job.profileId,
                reason: mappedHumanGate,
              }),
            ).catch(() => undefined);
          }
          // Also pause sibling pending/waiting jobs on the exact same (platform, accountId) until human clears login/captcha
          for (const sibling of this.state.jobs) {
            if (
              sibling.id !== job.id &&
              this.sameAccountScope(sibling, job) &&
              (sibling.status === "pending" || sibling.status === "waiting_quota_window")
            ) {
              sibling.status = "paused_human_action";
              sibling.humanActionReason = mappedHumanGate;
              sibling.updatedAt = new Date(finishedNow).toISOString();
            }
          }
          await this.save();
          return { processed: 1, jobId: job.id, platform: job.platform, status: job.status, reason: mappedHumanGate };
        }

        if (isQuotaLimitFailure(outcome)) {
          const retryAt = finishedNow + quotaRetryMs;
          job.status = "waiting_quota_window";
          job.lastError = outcome.error || outcome.reason || "quota_window_full";
          job.nextAttemptAtMs = retryAt;
          job.updatedAt = new Date(finishedNow).toISOString();
          for (const sibling of this.state.jobs) {
            if (
              sibling.id !== job.id &&
              this.sameAccountScope(sibling, job) &&
              (sibling.status === "pending" || sibling.status === "waiting_quota_window")
            ) {
              sibling.status = "waiting_quota_window";
              sibling.lastReason = job.lastReason || "quota_window_full";
              sibling.nextAttemptAtMs = Math.max(sibling.nextAttemptAtMs, retryAt);
              sibling.updatedAt = new Date(finishedNow).toISOString();
            }
          }
          await this.save();
          return { processed: 1, jobId: job.id, platform: job.platform, status: job.status, reason: job.lastReason };
        }

        job.lastError = outcome.error || outcome.reason || "dispatch_failed";
        if (job.attempts < job.maxAttempts) {
          job.status = "pending";
          job.nextAttemptAtMs = finishedNow + 5 * 60_000 * job.attempts;
        } else {
          job.status = "failed";
        }
        job.updatedAt = new Date(finishedNow).toISOString();
        const platformCooldownUntil = finishedNow + 3 * 60_000;
        for (const sibling of this.state.jobs) {
          if (
            sibling.id !== job.id &&
            this.sameAccountScope(sibling, job) &&
            (sibling.status === "pending" || sibling.status === "waiting_quota_window")
          ) {
            sibling.nextAttemptAtMs = Math.max(sibling.nextAttemptAtMs, platformCooldownUntil);
            sibling.updatedAt = new Date(finishedNow).toISOString();
          }
        }
        await this.save();
        return { processed: 1, jobId: job.id, platform: job.platform, status: job.status, reason: job.lastReason };
      }

      if (stateMutated) {
        await this.save();
      }
      return { processed: 0 };
    } finally {
      this.tickInFlight = false;
    }
  }
}
