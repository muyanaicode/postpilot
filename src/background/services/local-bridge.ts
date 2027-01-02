import { Storage } from "@plasmohq/storage";
import { commitDraft, deleteDraftData, getDraft, getVersions, listDrafts } from "~drafts/storage";
import type { Draft, DraftStatus } from "~drafts/types";
import { CLOUD_SESSION_STORAGE_KEY, type CloudSessionState } from "~postpilot/commercial-catalog";
import {
  type ConnectedAccountsSnapshot,
  PROFILE_META_STORAGE_KEY,
  buildFallbackSnapshotFromLegacyMap,
  readStoredConnectedAccountsSnapshot,
  resolveAccountKeyForPlatformName,
  writeStoredConnectedAccountsSnapshot,
} from "~postpilot/connected-accounts";
import { CONSOLE_BRAND_STORAGE_KEY, resolveConsoleBrand, resolveConsoleOrigin } from "~postpilot/gtm";
import {
  PASSIVE_CAPTURE_STORAGE_KEY,
  isPassiveCaptureHostDenied,
  isPassiveCapturePlatformDenied,
  resolvePassiveCapturePlatform,
} from "~postpilot/passive-capture-policy";
import { AUTO_PUBLISH_CAPABILITIES } from "~postpilot/publish-capabilities";
import { getPublication, publicationId } from "~publications/storage";
import { type RefreshResult, getAllAccountInfo, refreshCoreAccountInfos } from "~sync/account";
import { getPlatformRiskCooldown, isStrictAntiAutomationPlatform } from "~sync/account/probe-policy";
import {
  type DomSentinelPublishSnapshot,
  type SyncData,
  getPlatformInfos,
  registerDomSentinelReporter,
} from "~sync/common";
import { postFirstCommentInTab } from "~sync/first-comment";
import { TRUSTED_RECIPE_PUBLIC_KEYS } from "../../../agent/recipes/public-keys";

const BRIDGE_UI_PROXY_PATTERNS: readonly RegExp[] = [
  /^\/v1\/health(?:\?.*)?$/,
  /^\/v1\/materials(?:\/pick-optimal|\/[A-Za-z0-9._-]+(?:\/archive)?)?(?:\?.*)?$/,
  /^\/v1\/media-library(?:\/[A-Za-z0-9._-]+)?(?:\?.*)?$/,
  /^\/v1\/brand-voice(?:\/presets(?:\/[A-Za-z0-9._-]+)?)?(?:\?.*)?$/,
  /^\/v1\/style-memory(?:\/distill|\/[A-Za-z0-9._-]+)?(?:\?.*)?$/,
  /^\/v1\/ai\/repurpose(?:\?.*)?$/,
  /^\/v1\/limits\/intersect(?:\?.*)?$/,
  /^\/v1\/calendar(?:\?.*)?$/,
  /^\/v1\/queue\/(?:reschedule|update-published|recoverable-paused|status-mode)(?:\?.*)?$/,
  /^\/v1\/analytics\/(?:snapshots|refresh)(?:\?.*)?$/,
  /^\/v1\/official-apis\/health(?:\?.*)?$/,
  /^\/v1\/platform-options\/(?:sources|values|create)(?:\?.*)?$/,
  /^\/v1\/cloud-runner\/(?:config|status|start|stop)(?:\?.*)?$/,
  /^\/v1\/residential-slots(?:\?.*)?$/,
  /^\/v1\/routing\/preview(?:\?.*)?$/,
  /^\/v1\/inbound-sync(?:\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*)?(?:\?.*)?$/,
  /^\/v1\/ingest\/capture(?:\?.*)?$/,
];

const BRIDGE_UI_PROXY_METHODS = new Set(["GET", "POST", "PATCH", "DELETE"]);

function isAllowedBridgeProxyPath(path: string): boolean {
  if (!path || path.includes("..") || path.includes("\\")) return false;
  return BRIDGE_UI_PROXY_PATTERNS.some((pattern) => pattern.test(path));
}

function appendBridgeKeyQuery(baseUrl: string, path: string, secret: string): string {
  const full = new URL(path, baseUrl);
  full.searchParams.set("key", secret);
  return full.toString();
}

function extractPassiveBrowserCaptureEnabled(data: Record<string, unknown> | null): boolean | undefined {
  if (!data) return undefined;
  const result = data.result && typeof data.result === "object" ? (data.result as Record<string, unknown>) : null;
  const store = result?.store && typeof result.store === "object" ? (result.store as Record<string, unknown>) : null;
  const status =
    result?.status && typeof result.status === "object" ? (result.status as Record<string, unknown>) : null;
  const candidate =
    store?.passiveBrowserCaptureEnabled ??
    status?.passiveBrowserCaptureEnabled ??
    result?.passiveBrowserCaptureEnabled ??
    data.passiveBrowserCaptureEnabled;
  return typeof candidate === "boolean" ? candidate : undefined;
}

// Local-only bridge: the Node process binds 127.0.0.1 and the extension polls
// it. No cloud, no inbound port in the browser, and the bridge key never leaves
// extension storage.
const BRIDGE_URL = "http://127.0.0.1:8797";
const KEY_STORAGE = "postpilotLocalBridgeKey";
const AUDIT_STORAGE = "postpilot.agentAudit";
const VERIFIED_RECIPE_STORAGE = "postpilot.verifiedRecipes";
const CLOUD_RELAY_KEY_STORAGE = "postpilot.cloudRelayKey";
const CLOUD_RELAY_ACTIVE_STORAGE = "postpilot.cloudRelayActive";
const CLOUD_RELAY_STATE_STORAGE = "postpilot.cloudRelayState";
const AUTONOMOUS_AGENT_PUBLISH_STORAGE = "postpilot.autonomousAgentPublish";
const DEFAULT_RECIPE_CLOUD_URL = "https://cast.pulseagent.io/v1/dom-recipes";
const ALARM = "postpilot-local-bridge";
const CLOUD_RELAY_PAIR_RE = /^pp_pair_[a-f0-9]{48}$/;
const IS_HEADLESS_BROWSER =
  typeof globalThis.navigator !== "undefined" && /HeadlessChrome/i.test(globalThis.navigator.userAgent || "");

async function isHeadlessBridgeAllowed(): Promise<boolean> {
  if (!IS_HEADLESS_BROWSER) return true;
  if (typeof chrome === "undefined" || !chrome.storage?.local) return false;
  return new Promise((resolve) => {
    chrome.storage.local.get("postpilot.allowHeadlessBridge", (items) => {
      resolve(items?.["postpilot.allowHeadlessBridge"] === true);
    });
  });
}

export type CloudRelayState = {
  connected: boolean;
  agentClientName: string | null;
  agentLastSeenAt: string | null;
  checkedAt: number;
  origin: string;
};

export type AutonomousPlatformSummaryLike = {
  platform: string;
  pending: number;
  running: number;
  waitingQuota: number;
  pausedHuman: number;
  completed: number;
  failed: number;
  cancelled: number;
};

export type AutonomousQueueSummaryLike = {
  total: number;
  pending: number;
  waitingQuota: number;
  pausedHuman: number;
  running: number;
  completed: number;
  failed: number;
  cancelled?: number;
  nextRunAt: string | null;
  updatedAt: string | null;
  pausedPlatforms?: string[];
  byPlatform?: AutonomousPlatformSummaryLike[];
};

export type AgentAuditEntry = {
  id: string;
  action: string;
  at: number;
  ok: boolean;
  summary: string;
};

type SignedEnvelopeLike = {
  schema: string;
  version: number;
  issuedAt: string;
  keyId: string;
  signatureBase64: string;
  payload: {
    platforms: Array<Record<string, unknown>>;
    [k: string]: unknown;
  };
};

type BridgeHandlers = {
  publish: (data: SyncData, sourceWindowId?: number) => Promise<unknown>;
  getWorkerWindowId?: () => Promise<number>;
  isActivePublishTab?: (tabId?: number, windowId?: number) => boolean;
};

type BridgeCommand = {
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
  payload?: {
    data?: SyncData;
    sourceWindowId?: number;
    forwarded?: boolean;
    taskId?: string;
    id?: string;
    status?: string;
    draft?: unknown;
    version?: number;
    envelope?: unknown;
    sourceUrl?: string;
    subAction?: "open" | "inspect" | "trigger";
    hash?: string;
    active?: boolean;
    uiAction?: "heal" | "probe-accounts" | "resume" | "retry-failed" | "reload-extension";
    platform?: string;
    jobId?: string;
    url?: string;
    comment?: string;
  };
};

const DRAFT_STATUSES: DraftStatus[] = [
  "draft",
  "adapted",
  "linted",
  "publishing",
  "needs_review",
  "partial",
  "published",
  "failed",
  "archived",
];
const CONTENT_TYPES: Draft["contentType"][] = ["dynamic", "article", "video", "podcast"];
const CONTENT_TYPE_PLATFORM_PREFIX: Record<Draft["contentType"], string> = {
  dynamic: "DYNAMIC_",
  article: "ARTICLE_",
  video: "VIDEO_",
  podcast: "PODCAST_",
};

function assertDraftChannelsMatchContentType(contentType: Draft["contentType"], platforms: string[]): void {
  const expectedPrefix = CONTENT_TYPE_PLATFORM_PREFIX[contentType];
  if (!expectedPrefix) return;
  const mismatched = platforms.filter((name) => !name.startsWith(expectedPrefix));
  if (mismatched.length > 0) {
    throw new Error(
      `INVALID_DRAFT_CHANNEL_MISMATCH: contentType "${contentType}" expects ${expectedPrefix}* platforms, got ${mismatched.join(", ")}`,
    );
  }
}

function summarizeDraft(draft: Draft) {
  return {
    id: draft.id,
    title: draft.title,
    contentType: draft.contentType,
    status: draft.status,
    version: draft.version,
    platforms: draft.platforms,
    autoPublish: Boolean(draft.autoPublish),
    scheduledPublishTime: draft.scheduledPublishTime,
    updatedAt: draft.updatedAt,
    createdAt: draft.createdAt,
  };
}

function parseScheduledPublishTime(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return Math.floor(raw);
  if (typeof raw === "string" && raw.trim()) {
    const numeric = Number(raw.trim());
    if (Number.isFinite(numeric) && numeric > 1_000_000_000_000) return Math.floor(numeric);
    const parsed = Date.parse(raw.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

function draftFromInput(value: unknown, existing?: Draft): Draft {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("INVALID_INPUT");
  const source = value as Partial<Draft> & Record<string, unknown>;
  if (
    (source.title !== undefined && typeof source.title !== "string") ||
    (source.content !== undefined && typeof source.content !== "string") ||
    (source.tags !== undefined &&
      (!Array.isArray(source.tags) || !source.tags.every((tag) => typeof tag === "string"))) ||
    (source.platforms !== undefined &&
      (!Array.isArray(source.platforms) || !source.platforms.every((name) => typeof name === "string"))) ||
    (source.variants !== undefined &&
      (typeof source.variants !== "object" || source.variants === null || Array.isArray(source.variants)))
  )
    throw new Error("INVALID_INPUT");
  if (existing && typeof source.version === "number" && source.version !== existing.version)
    throw new Error("DRAFT_CONFLICT");
  const now = Date.now();
  const contentType =
    typeof source.contentType === "string" && CONTENT_TYPES.includes(source.contentType as Draft["contentType"])
      ? (source.contentType as Draft["contentType"])
      : (existing?.contentType ?? "dynamic");
  const platforms = Array.isArray(source.platforms) ? source.platforms : (existing?.platforms ?? []);
  assertDraftChannelsMatchContentType(contentType, platforms);
  const status =
    typeof source.status === "string" && DRAFT_STATUSES.includes(source.status as DraftStatus)
      ? (source.status as DraftStatus)
      : (existing?.status ?? "draft");
  return {
    ...existing,
    ...(source as Partial<Draft>),
    id: existing?.id ?? (typeof source.id === "string" && source.id ? source.id : crypto.randomUUID()),
    title: typeof source.title === "string" ? source.title : (existing?.title ?? ""),
    content: typeof source.content === "string" ? source.content : (existing?.content ?? ""),
    tags: Array.isArray(source.tags) ? source.tags : existing?.tags,
    contentType,
    platforms,
    variants:
      source.variants && typeof source.variants === "object"
        ? (source.variants as Draft["variants"])
        : (existing?.variants ?? {}),
    status,
    scheduledPublishTime:
      source.scheduledPublishTime !== undefined
        ? parseScheduledPublishTime(source.scheduledPublishTime)
        : existing?.scheduledPublishTime,
    description: typeof source.description === "string" ? source.description : existing?.description,
    firstComment: typeof source.firstComment === "string" ? source.firstComment : existing?.firstComment,
    category:
      typeof source.category === "string" && source.category.trim() ? source.category.trim() : existing?.category,
    version: existing?.version ?? 0,
    createdAt: existing?.createdAt ?? now,
    updatedAt: existing?.updatedAt ?? now,
    autoSave: source.autoSave !== undefined ? Boolean(source.autoSave) : (existing?.autoSave ?? true),
    autoPublish: source.autoPublish !== undefined ? Boolean(source.autoPublish) : (existing?.autoPublish ?? false),
  };
}

const storage = new Storage({ area: "local" });
const INSTANCE_ID_LOCAL_KEY = "postpilot.bridge.instance_id.v1";
const INSTANCE_ID_SESSION_KEY = "postpilot.bridge.instance_id.v1";
const DOM_BLOCKED_COMMENT_PLATFORMS = new Set(["facebook", "instagram", "threads", "linkedin"]);
let cachedInstanceId: string | null = null;
let handlers: BridgeHandlers | null = null;

function isDomCommentBlocked(platformName: string): boolean {
  const accountKey = resolveAccountKeyForPlatformName(platformName).trim().toLowerCase();
  const normalized = platformName.trim().toLowerCase();
  return DOM_BLOCKED_COMMENT_PLATFORMS.has(accountKey) || DOM_BLOCKED_COMMENT_PLATFORMS.has(normalized);
}

async function getExtensionInstanceId(): Promise<string> {
  if (cachedInstanceId) return cachedInstanceId;
  // Prefer chrome.storage.local (profile-scoped, survives MV3 SW restarts, extension reloads, and Chrome restarts)
  // so reloading the same profile never mints a competing instanceId and triggers 409 INSTANCE_CONFLICT.
  if (typeof chrome !== "undefined" && chrome.storage?.local?.get) {
    try {
      const bag = await chrome.storage.local.get(INSTANCE_ID_LOCAL_KEY);
      const existing = bag?.[INSTANCE_ID_LOCAL_KEY];
      if (typeof existing === "string" && existing.trim()) {
        cachedInstanceId = existing.trim();
        return cachedInstanceId;
      }
    } catch {
      // Fall through to session storage / minting
    }
  }
  if (typeof chrome !== "undefined" && chrome.storage?.session?.get) {
    try {
      const bag = await chrome.storage.session.get(INSTANCE_ID_SESSION_KEY);
      const existing = bag?.[INSTANCE_ID_SESSION_KEY];
      if (typeof existing === "string" && existing.trim()) {
        cachedInstanceId = existing.trim();
        if (chrome.storage?.local?.set) {
          await chrome.storage.local.set({ [INSTANCE_ID_LOCAL_KEY]: cachedInstanceId }).catch(() => undefined);
        }
        return cachedInstanceId;
      }
    } catch {
      // Fall through to minting an instanceId
    }
  }
  const created = `${chrome.runtime.id}:${crypto.randomUUID()}`;
  cachedInstanceId = created;
  if (typeof chrome !== "undefined" && chrome.storage?.local?.set) {
    await chrome.storage.local.set({ [INSTANCE_ID_LOCAL_KEY]: created }).catch(() => undefined);
  }
  if (typeof chrome !== "undefined" && chrome.storage?.session?.set) {
    await chrome.storage.session.set({ [INSTANCE_ID_SESSION_KEY]: created }).catch(() => undefined);
  }
  return created;
}
let started = false;
let paired = false;
let lastHelloAt = 0;
let lastError = "";
let bridgeAssignedProfileId: string | null = null;
let activeAbort: AbortController | null = null;

export function getBridgeAssignedProfileId(): string | null {
  return bridgeAssignedProfileId;
}
let wakeSleep: (() => void) | null = null;
const POSTPILOT_LAST_CORE_PROBE_KEY = "postpilot.probe.last_core_at.v1";
const _CORE_AUTO_PROBE_MIN_INTERVAL_MS = 6 * 60 * 60_000;
const MANUAL_PROBE_MIN_INTERVAL_MS = 60_000;
const HELLO_HEARTBEAT_INTERVAL_MS = 10 * 60_000;

let lastCloudRelaySyncAt = 0;
let lastCoreAccountProbeAt = 0;
let activeCoreProbePromise: Promise<RefreshResult> | null = null;
let relayKeyPromise: Promise<string> | null = null;

async function readLastCoreProbeAt(): Promise<number> {
  if (typeof chrome !== "undefined" && chrome.storage?.local?.get) {
    try {
      const bag = await chrome.storage.local.get(POSTPILOT_LAST_CORE_PROBE_KEY);
      const raw = Number(bag?.[POSTPILOT_LAST_CORE_PROBE_KEY] ?? 0);
      if (Number.isFinite(raw) && raw > 0) {
        lastCoreAccountProbeAt = Math.max(lastCoreAccountProbeAt, raw);
      }
    } catch {
      // ignore storage errors
    }
  }
  return lastCoreAccountProbeAt;
}

async function writeLastCoreProbeAt(ts: number): Promise<void> {
  lastCoreAccountProbeAt = ts;
  if (typeof chrome !== "undefined" && chrome.storage?.local?.set) {
    try {
      await chrome.storage.local.set({ [POSTPILOT_LAST_CORE_PROBE_KEY]: ts });
    } catch {
      // ignore storage errors
    }
  }
}

async function runCoreAccountProbeSingleFlight(): Promise<RefreshResult> {
  if (!activeCoreProbePromise) {
    activeCoreProbePromise = refreshCoreAccountInfos()
      .catch(() => ({ accounts: {}, errors: {}, unconfirmed: [], indeterminate: [] }))
      .finally(async () => {
        await writeLastCoreProbeAt(Date.now());
        activeCoreProbePromise = null;
      });
  }
  return activeCoreProbePromise;
}

function isTrustedExtensionSender(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && Boolean(sender.url?.startsWith(chrome.runtime.getURL("")));
}

function bytesToBase64(bytes: Uint8Array): string {
  const maybeToBase64 = (bytes as Uint8Array & { toBase64?: () => string }).toBase64;
  if (typeof maybeToBase64 === "function") {
    return maybeToBase64.call(bytes);
  }
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function ensureCloudRelayKey(): Promise<string> {
  if (!relayKeyPromise) {
    relayKeyPromise = (async () => {
      const bag = await chrome.storage.local.get(CLOUD_RELAY_KEY_STORAGE).catch(() => ({}));
      const existing = typeof bag?.[CLOUD_RELAY_KEY_STORAGE] === "string" ? bag[CLOUD_RELAY_KEY_STORAGE].trim() : "";
      if (CLOUD_RELAY_PAIR_RE.test(existing)) return existing;
      const bytes = new Uint8Array(24);
      crypto.getRandomValues(bytes);
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      const created = `pp_pair_${hex}`;
      await chrome.storage.local.set({ [CLOUD_RELAY_KEY_STORAGE]: created }).catch(() => undefined);
      return created;
    })().finally(() => {
      relayKeyPromise = null;
    });
  }
  return relayKeyPromise;
}

async function readCloudRelayState(): Promise<CloudRelayState | null> {
  const bag = await chrome.storage.local.get(CLOUD_RELAY_STATE_STORAGE).catch(() => ({}));
  const raw = bag?.[CLOUD_RELAY_STATE_STORAGE];
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  return {
    connected: rec.connected === true,
    agentClientName: typeof rec.agentClientName === "string" ? rec.agentClientName : null,
    agentLastSeenAt: typeof rec.agentLastSeenAt === "string" ? rec.agentLastSeenAt : null,
    checkedAt: typeof rec.checkedAt === "number" ? rec.checkedAt : 0,
    origin: typeof rec.origin === "string" ? rec.origin : "",
  };
}

async function resolveCloudRelayTarget(preferredOrigin?: string): Promise<{
  origin: string;
  tenantToken: string | null;
}> {
  const bag = await chrome.storage.local.get([CLOUD_SESSION_STORAGE_KEY, CONSOLE_BRAND_STORAGE_KEY]).catch(() => ({}));
  const session = bag?.[CLOUD_SESSION_STORAGE_KEY] as CloudSessionState | undefined;
  const tenantToken =
    session && typeof session.accessToken === "string" && session.accessToken.startsWith("pb_agt_")
      ? session.accessToken.trim()
      : null;
  if (preferredOrigin && /^https:\/\/console\.(paibaowork\.com|pulseagent\.io)$/.test(preferredOrigin.trim())) {
    return { origin: preferredOrigin.trim(), tenantToken };
  }
  if (session && typeof session.origin === "string" && session.origin.startsWith("https://")) {
    return { origin: session.origin.replace(/\/+$/, ""), tenantToken };
  }
  const savedBrand = typeof bag?.[CONSOLE_BRAND_STORAGE_KEY] === "string" ? bag[CONSOLE_BRAND_STORAGE_KEY] : "auto";
  const uiLang = typeof chrome.i18n?.getUILanguage === "function" ? chrome.i18n.getUILanguage() : "zh-CN";
  return {
    origin: resolveConsoleOrigin(resolveConsoleBrand(savedBrand, uiLang)),
    tenantToken,
  };
}

async function readAutonomousPublishEnabled(): Promise<boolean> {
  const bag = await chrome.storage.local.get(AUTONOMOUS_AGENT_PUBLISH_STORAGE).catch(() => ({}));
  return bag?.[AUTONOMOUS_AGENT_PUBLISH_STORAGE] !== false;
}

async function fetchLocalAutonomousQueue(): Promise<{
  summary: AutonomousQueueSummaryLike;
  jobs: Array<Record<string, unknown>>;
} | null> {
  if (!paired) return null;
  try {
    const secret = await key();
    const res = await fetch(`${BRIDGE_URL}/v1/extension/queue?key=${encodeURIComponent(secret)}`, {
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return null;
    const payload = (await res.json().catch(() => null)) as {
      ok?: boolean;
      result?: { summary?: AutonomousQueueSummaryLike; jobs?: Array<Record<string, unknown>> };
    } | null;
    if (!payload?.ok || !payload.result?.summary) return null;
    return {
      summary: payload.result.summary,
      jobs: Array.isArray(payload.result.jobs) ? payload.result.jobs : [],
    };
  } catch {
    return null;
  }
}

async function forwardDraftToLocalAutonomousQueue(rawDraft: Record<string, unknown>): Promise<boolean> {
  if (!paired) return false;
  try {
    const secret = await key();
    const platforms = Array.isArray(rawDraft.platforms)
      ? rawDraft.platforms.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
      : [];
    if (platforms.length === 0) return false;
    const resp = await fetch(`${BRIDGE_URL}/v1/extension/enqueue`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        key: secret,
        request: {
          title: typeof rawDraft.title === "string" ? rawDraft.title : "",
          content: typeof rawDraft.content === "string" ? rawDraft.content : "",
          description: typeof rawDraft.description === "string" ? rawDraft.description : undefined,
          firstComment: typeof rawDraft.firstComment === "string" ? rawDraft.firstComment : undefined,
          category: typeof rawDraft.category === "string" ? rawDraft.category : undefined,
          contentType: typeof rawDraft.contentType === "string" ? rawDraft.contentType : "dynamic",
          tags: Array.isArray(rawDraft.tags) ? rawDraft.tags : [],
          platforms,
          scheduledPublishTime: rawDraft.scheduledPublishTime ?? undefined,
          intervalMinutes: typeof rawDraft.intervalMinutes === "number" ? rawDraft.intervalMinutes : undefined,
          mediaHints:
            rawDraft.mediaHints && typeof rawDraft.mediaHints === "object" && !Array.isArray(rawDraft.mediaHints)
              ? rawDraft.mediaHints
              : undefined,
          variants:
            rawDraft.variants && typeof rawDraft.variants === "object" && !Array.isArray(rawDraft.variants)
              ? rawDraft.variants
              : {},
          autoPublish: rawDraft.autoPublish === true,
          sourceClient: typeof rawDraft.sourceClient === "string" ? rawDraft.sourceClient : "Cloud MCP",
        },
      }),
      signal: AbortSignal.timeout(5000),
    });
    const parsed = (await resp.json().catch(() => null)) as { ok?: boolean } | null;
    return resp.ok && parsed?.ok === true;
  } catch {
    return false;
  }
}

async function syncCloudAgentRelay(options?: {
  activate?: boolean;
  preferredOrigin?: string;
}): Promise<{
  ok: boolean;
  pairKey: string;
  relayState: CloudRelayState;
  deliveredCount: number;
  autonomousForwardedCount?: number;
  error?: string;
}> {
  const pairKey = await ensureCloudRelayKey();
  if (options?.activate) {
    await chrome.storage.local.set({ [CLOUD_RELAY_ACTIVE_STORAGE]: true }).catch(() => undefined);
  }
  const { origin, tenantToken } = await resolveCloudRelayTarget(options?.preferredOrigin);
  const previous = await readCloudRelayState();
  const [platforms, autonomousEnabled, localQueue] = await Promise.all([
    getPlatformInfos().catch(() => []),
    readAutonomousPublishEnabled(),
    fetchLocalAutonomousQueue(),
  ]);
  const signedInChannels = platforms.slice(0, 120).map((p) => {
    const accountsList =
      Array.isArray(p.connectedAccounts) && p.connectedAccounts.length > 0
        ? p.connectedAccounts.slice(0, 10).map((acct) => ({
            id: acct.id.slice(0, 120),
            username: acct.username.slice(0, 80),
            ...(acct.handleOrNote ? { handleOrNote: acct.handleOrNote.slice(0, 80) } : {}),
            ...(acct.avatarUrl ? { avatarUrl: acct.avatarUrl.slice(0, 300) } : {}),
            ...(acct.profileUrl ? { profileUrl: acct.profileUrl.slice(0, 300) } : {}),
            profileLabel: acct.profileLabel.slice(0, 48),
            source: acct.source,
            state: acct.state,
          }))
        : p.accountInfo?.username
          ? [
              {
                id: `${resolveAccountKeyForPlatformName(p.accountKey)}:profile-default:${String(p.accountInfo.accountId || p.accountInfo.username)}`.slice(
                  0,
                  120,
                ),
                username: String(p.accountInfo.username).slice(0, 80),
                ...(p.accountInfo.profileUrl ? { profileUrl: String(p.accountInfo.profileUrl).slice(0, 300) } : {}),
                profileLabel: "默认空间",
                source: "browser_profile" as const,
                state: "connected" as const,
              },
            ]
          : [];
    return {
      key: String(p.name || "").slice(0, 80),
      name: String(p.platformName || p.name || "").slice(0, 80),
      kind: String(p.type || "dynamic").slice(0, 32),
      signedIn:
        accountsList.some((a) => a.state !== "needs_reauth") ||
        Boolean(p.accountInfo?.username || p.accountInfo?.accountId),
      ...(accountsList.length > 0 ? { accounts: accountsList } : {}),
    };
  });

  try {
    lastCloudRelaySyncAt = Date.now();
    const resp = await fetch(`${origin}/api/postpilot/v1/relay/sync`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${pairKey}`,
      },
      body: JSON.stringify({
        extensionId: chrome.runtime.id,
        extensionVersion: chrome.runtime.getManifest().version || "1.0.1",
        ...(tenantToken ? { tenantToken } : {}),
        signedInChannels,
        autonomousEnabled,
        ...(localQueue?.summary ? { queueSummary: localQueue.summary } : {}),
      }),
      signal: AbortSignal.timeout(8000),
    });
    const data = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      connected?: boolean;
      agentClientName?: string | null;
      agentLastSeenAt?: string | null;
      deliveredDrafts?: Array<Record<string, unknown>>;
      error?: string;
    };
    if (!resp.ok || !data.ok) {
      const fallbackState: CloudRelayState = previous ?? {
        connected: false,
        agentClientName: null,
        agentLastSeenAt: null,
        checkedAt: Date.now(),
        origin,
      };
      return {
        ok: false,
        pairKey,
        relayState: fallbackState,
        deliveredCount: 0,
        error: data.error || `HTTP_${resp.status}`,
      };
    }

    const incomingDrafts = Array.isArray(data.deliveredDrafts) ? data.deliveredDrafts : [];
    let deliveredCount = 0;
    let autonomousForwardedCount = 0;
    for (const rawDraft of incomingDrafts) {
      try {
        const wantsAutonomous = autonomousEnabled && (rawDraft.autoPublish === true || Boolean(rawDraft.mediaHints));
        if (wantsAutonomous && (await forwardDraftToLocalAutonomousQueue(rawDraft))) {
          autonomousForwardedCount += 1;
          deliveredCount += 1;
          await appendAudit({
            id: typeof rawDraft.id === "string" ? rawDraft.id : crypto.randomUUID(),
            action: "cloud.autonomous_enqueue",
            at: Date.now(),
            ok: true,
            summary: `${typeof rawDraft.sourceClient === "string" ? rawDraft.sourceClient : "AI Assistant"} → 24/7 Queue: ${String(rawDraft.title || rawDraft.content || "").slice(0, 60)}`,
          });
          continue;
        }
        const parsedSchedule = parseScheduledPublishTime(rawDraft.scheduledPublishTime);
        const nextDraft = draftFromInput({
          title: typeof rawDraft.title === "string" ? rawDraft.title : "",
          content: typeof rawDraft.content === "string" ? rawDraft.content : "",
          description: typeof rawDraft.description === "string" ? rawDraft.description : undefined,
          firstComment: typeof rawDraft.firstComment === "string" ? rawDraft.firstComment : undefined,
          category:
            typeof rawDraft.category === "string" && rawDraft.category.trim() ? rawDraft.category.trim() : undefined,
          contentType: typeof rawDraft.contentType === "string" ? rawDraft.contentType : "dynamic",
          tags: Array.isArray(rawDraft.tags) ? rawDraft.tags : [],
          platforms: Array.isArray(rawDraft.platforms) ? rawDraft.platforms : [],
          scheduledPublishTime: parsedSchedule,
          variants:
            rawDraft.variants && typeof rawDraft.variants === "object" && !Array.isArray(rawDraft.variants)
              ? rawDraft.variants
              : {},
          autoPublish: false,
          status: "draft",
        });
        await commitDraft(nextDraft, 0);
        deliveredCount += 1;
        await appendAudit({
          id: typeof rawDraft.id === "string" ? rawDraft.id : nextDraft.id,
          action: "cloud.stage_draft",
          at: Date.now(),
          ok: true,
          summary: `${typeof rawDraft.sourceClient === "string" ? rawDraft.sourceClient : "AI Assistant"}: ${(nextDraft.title || nextDraft.content).slice(0, 60)}`,
        });
      } catch {
        // Ignore malformed relay item and continue delivering remaining drafts
      }
    }

    const nextState: CloudRelayState = {
      connected: data.connected === true,
      agentClientName: typeof data.agentClientName === "string" ? data.agentClientName : null,
      agentLastSeenAt: typeof data.agentLastSeenAt === "string" ? data.agentLastSeenAt : null,
      checkedAt: Date.now(),
      origin,
    };
    await chrome.storage.local.set({ [CLOUD_RELAY_STATE_STORAGE]: nextState }).catch(() => undefined);
    return { ok: true, pairKey, relayState: nextState, deliveredCount, autonomousForwardedCount };
  } catch (err) {
    const fallbackState: CloudRelayState = previous ?? {
      connected: false,
      agentClientName: null,
      agentLastSeenAt: null,
      checkedAt: Date.now(),
      origin,
    };
    return {
      ok: false,
      pairKey,
      relayState: fallbackState,
      deliveredCount: 0,
      error: err instanceof Error ? err.message : "NETWORK_ERROR",
    };
  }
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function verifySignedEnvelope(raw: unknown, minVersion = 0): Promise<SignedEnvelopeLike> {
  if (!raw || typeof raw !== "object") throw new Error("INVALID_ENVELOPE");
  const env = raw as SignedEnvelopeLike;
  if (env.schema !== "postpilot.dom-recipes/v1" || typeof env.version !== "number" || !env.payload) {
    throw new Error("INVALID_ENVELOPE_SCHEMA");
  }
  if (env.version < minVersion) throw new Error("VERSION_ROLLBACK_REJECTED");
  const pubB64 = TRUSTED_RECIPE_PUBLIC_KEYS[env.keyId];
  if (!pubB64) throw new Error("UNTRUSTED_KEY_ID");
  const key = await crypto.subtle.importKey("spki", base64ToBytes(pubB64), { name: "Ed25519" }, false, ["verify"]);
  const ok = await crypto.subtle.verify(
    { name: "Ed25519" },
    key,
    base64ToBytes(env.signatureBase64),
    new TextEncoder().encode(canonicalJson(env.payload)),
  );
  if (!ok) throw new Error("SIGNATURE_INVALID");
  return env;
}

async function getStoredRecipes(): Promise<{
  verified: boolean;
  source: string;
  envelope: SignedEnvelopeLike | null;
}> {
  const cached = await storage.get<SignedEnvelopeLike>(VERIFIED_RECIPE_STORAGE);
  if (cached && typeof cached.version === "number") {
    return { verified: true, source: "extension-cache", envelope: cached };
  }
  return { verified: false, source: "none", envelope: null };
}

async function syncCloudRecipes(sourceUrl = DEFAULT_RECIPE_CLOUD_URL): Promise<{
  verified: true;
  source: string;
  envelope: SignedEnvelopeLike;
}> {
  const current = await getStoredRecipes();
  const minVer = current.envelope?.version ?? 0;
  const resp = await fetch(sourceUrl, { signal: AbortSignal.timeout(8000) });
  if (!resp.ok) throw new Error(`RECIPE_SYNC_HTTP_${resp.status}`);
  const raw = (await resp.json()) as unknown;
  const verified = await verifySignedEnvelope(raw, minVer);
  await storage.set(VERIFIED_RECIPE_STORAGE, verified);
  return { verified: true, source: sourceUrl, envelope: verified };
}

async function appendAudit(entry: AgentAuditEntry): Promise<void> {
  try {
    const prev = (await storage.get<AgentAuditEntry[]>(AUDIT_STORAGE)) ?? [];
    const next = [entry, ...prev].slice(0, 15);
    await storage.set(AUDIT_STORAGE, next);
  } catch {
    // Non-fatal audit persistence error
  }
}

async function readAudit(): Promise<AgentAuditEntry[]> {
  try {
    return (await storage.get<AgentAuditEntry[]>(AUDIT_STORAGE)) ?? [];
  } catch {
    return [];
  }
}

async function key(): Promise<string> {
  const saved = await storage.get<string>(KEY_STORAGE);
  if (saved) return saved;
  const created = crypto.randomUUID();
  await storage.set(KEY_STORAGE, created);
  return created;
}

export interface LocalProfileMeta {
  profileId: string;
  profileLabel: string;
}

export async function getLocalProfileMeta(): Promise<LocalProfileMeta> {
  try {
    const bootTabs = await chrome.tabs.query({ url: `${BRIDGE_URL}/v1/profile-boot*` });
    for (const tab of bootTabs) {
      if (!tab.url) continue;
      const parsed = new URL(tab.url);
      const pid = parsed.searchParams.get("profileId")?.trim();
      const label = parsed.searchParams.get("label")?.trim();
      if (pid && !/^browser-[a-z0-9_-]+$/i.test(pid)) {
        const meta: LocalProfileMeta = { profileId: pid, profileLabel: label || pid };
        await storage.set(PROFILE_META_STORAGE_KEY, meta);
        return meta;
      }
    }
  } catch {
    // Ignore tab query errors
  }
  const saved = await storage.get<LocalProfileMeta>(PROFILE_META_STORAGE_KEY).catch(() => null);
  if (saved?.profileId && !/^browser-[a-z0-9_-]+$/i.test(saved.profileId)) {
    const normalizedLabel =
      saved.profileId === "profile-default" && (!saved.profileLabel || saved.profileLabel === "默认空间")
        ? "默认浏览器"
        : saved.profileLabel || saved.profileId;
    if (normalizedLabel !== saved.profileLabel) {
      await storage
        .set(PROFILE_META_STORAGE_KEY, { profileId: saved.profileId, profileLabel: normalizedLabel })
        .catch(() => undefined);
    }
    return { profileId: saved.profileId, profileLabel: normalizedLabel };
  }
  const fallback: LocalProfileMeta = { profileId: "profile-default", profileLabel: "默认浏览器" };
  await storage.set(PROFILE_META_STORAGE_KEY, fallback).catch(() => undefined);
  return fallback;
}

export async function syncLocalAccountsToBridge(options?: {
  probeCore?: boolean;
}): Promise<{ snapshot: ConnectedAccountsSnapshot; indeterminateKeys: string[] }> {
  const meta = await getLocalProfileMeta();
  let unconfirmedKeys: string[] = [];
  let indeterminateKeys: string[] = [];
  if (options?.probeCore) {
    const res = await runCoreAccountProbeSingleFlight();
    unconfirmedKeys = res.unconfirmed;
    indeterminateKeys = res.indeterminate;
  }
  const allLocal = await getAllAccountInfo().catch(() => ({}));
  const stripped = Object.fromEntries(
    Object.entries(allLocal).map(([k, account]) => [
      k,
      {
        provider: account.provider,
        accountId: String(account.accountId || ""),
        username: String(account.username || ""),
        description: account.description,
        profileUrl: account.profileUrl,
        avatarUrl: account.avatarUrl,
        followerCount: account.followerCount,
      },
    ]),
  );

  if (paired) {
    try {
      const secret = await key();
      const resp = await fetch(`${BRIDGE_URL}/v1/extension/accounts-sync`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          key: secret,
          profileId: meta.profileId,
          profileLabel: meta.profileLabel,
          probedAccounts: stripped,
          unconfirmedKeys,
          indeterminateKeys,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      const data = (await resp.json().catch(() => null)) as { ok?: boolean; result?: ConnectedAccountsSnapshot } | null;
      if (resp.ok && data?.ok && data.result) {
        await writeStoredConnectedAccountsSnapshot(data.result);
        return { snapshot: data.result, indeterminateKeys };
      }
    } catch {
      // Fall back to local snapshot below
    }
  }

  const cached = await readStoredConnectedAccountsSnapshot();
  const localSnap = buildFallbackSnapshotFromLegacyMap(stripped, meta.profileId, meta.profileLabel);
  if (localSnap.records.length > 0 || !cached?.records?.length) {
    await writeStoredConnectedAccountsSnapshot(localSnap);
    return { snapshot: localSnap, indeterminateKeys };
  }
  return { snapshot: cached, indeterminateKeys };
}

export async function dispatchRemoteProfilePublish(
  profileId: string,
  data: SyncData,
): Promise<{ status: "received"; taskId?: string; failedPlatforms: string[] }> {
  const secret = await key();
  const resp = await fetch(`${BRIDGE_URL}/v1/extension/publish-profile`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: secret, profileId, data, forwarded: true }),
    signal: AbortSignal.timeout(35_000),
  });
  const payload = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    result?: { taskId?: string; failedPlatforms?: string[] };
    error?: { message?: string };
  };
  if (!resp.ok || !payload.ok) {
    throw new Error(payload.error?.message || `REMOTE_PROFILE_PUBLISH_HTTP_${resp.status}`);
  }
  return {
    status: "received",
    taskId: payload.result?.taskId,
    failedPlatforms: payload.result?.failedPlatforms ?? [],
  };
}

async function execute(command: BridgeCommand): Promise<unknown> {
  switch (command.action) {
    case "ping":
      return {
        extensionId: chrome.runtime.id,
        extensionVersion: chrome.runtime.getManifest().version,
        edition: "unified-v1",
      };
    case "reload":
      setTimeout(() => {
        try {
          chrome.runtime.reload();
        } catch {
          // Ignore reload failure
        }
      }, 150);
      return { reloading: true };
    case "workspace.ui": {
      const subAction = command.payload?.subAction ?? "inspect";
      const rawHash =
        typeof command.payload?.hash === "string" && command.payload.hash.trim()
          ? command.payload.hash.trim()
          : "#view=agents&tab=dynamic";
      const normalizedHash = rawHash.startsWith("#") ? rawHash : `#${rawHash}`;
      const optionsBase = chrome.runtime.getURL("options.html");
      const targetUrl = `${optionsBase}${normalizedHash}`;
      const shouldActivate = command.payload?.active !== false;

      const existingTabs = await chrome.tabs.query({ url: `${optionsBase}*` }).catch(() => [] as chrome.tabs.Tab[]);
      let targetTab = existingTabs.find((t) => typeof t.id === "number");
      if (targetTab && typeof targetTab.id === "number") {
        if (targetTab.url !== targetUrl) {
          targetTab = await chrome.tabs.update(targetTab.id, { url: targetUrl, active: shouldActivate });
        } else if (shouldActivate) {
          targetTab = await chrome.tabs.update(targetTab.id, { active: true });
        }
        if (shouldActivate && typeof targetTab?.windowId === "number") {
          await chrome.windows.update(targetTab.windowId, { focused: true }).catch(() => undefined);
        }
      } else {
        targetTab = await chrome.tabs.create({ url: targetUrl, active: shouldActivate });
      }
      if (!targetTab || typeof targetTab.id !== "number") {
        throw new Error("WORKSPACE_TAB_UNAVAILABLE");
      }
      const tabId = targetTab.id;
      const loadDeadline = Date.now() + 8000;
      while (Date.now() < loadDeadline) {
        const latest = await chrome.tabs.get(tabId).catch(() => null);
        if (latest?.status === "complete") break;
        await new Promise((r) => setTimeout(r, 200));
      }
      await new Promise((r) => setTimeout(r, 350));

      if (subAction === "open") {
        return { ok: true, tabId, windowId: targetTab.windowId, url: targetUrl };
      }

      let lastErr = "WORKSPACE_UI_NO_RESPONSE";
      for (let attempt = 0; attempt < 8; attempt += 1) {
        try {
          const response = await chrome.tabs.sendMessage(tabId, {
            action: "POSTPILOT_WORKSPACE_UI_BRIDGE",
            subAction,
            uiAction: command.payload?.uiAction,
            platform: command.payload?.platform,
            jobId: command.payload?.jobId,
          });
          if (response && typeof response === "object") {
            return { ok: true, tabId, url: targetUrl, ...(response as Record<string, unknown>) };
          }
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
        }
        await new Promise((r) => setTimeout(r, 400));
      }
      throw new Error(lastErr);
    }
    case "recipes.get":
      return getStoredRecipes();
    case "recipes.reload": {
      if (command.payload?.envelope) {
        const current = await getStoredRecipes();
        const verified = await verifySignedEnvelope(command.payload.envelope, current.envelope?.version ?? 0);
        await storage.set(VERIFIED_RECIPE_STORAGE, verified);
        return { verified: true, source: "bridge-push", envelope: verified };
      }
      return syncCloudRecipes(command.payload?.sourceUrl || DEFAULT_RECIPE_CLOUD_URL);
    }
    case "platforms": {
      const platforms = await getPlatformInfos();
      // Account probes carry provider-specific extraData; the API only needs
      // the identity fields and the catalog metadata.
      return platforms.map((platform) => ({
        ...platform,
        accountInfo: platform.accountInfo
          ? {
              provider: platform.accountInfo.provider,
              accountId: platform.accountInfo.accountId,
              username: platform.accountInfo.username,
              description: platform.accountInfo.description,
              profileUrl: platform.accountInfo.profileUrl,
              avatarUrl: platform.accountInfo.avatarUrl,
            }
          : undefined,
      }));
    }
    case "capabilities":
      return AUTO_PUBLISH_CAPABILITIES;
    case "accounts": {
      if (!IS_HEADLESS_BROWSER && command.payload?.forceProbe === true) {
        const lastAt = await readLastCoreProbeAt();
        if (Date.now() - lastAt > MANUAL_PROBE_MIN_INTERVAL_MS) {
          await runCoreAccountProbeSingleFlight();
        }
      }
      const accounts = await getAllAccountInfo();
      return Object.fromEntries(
        Object.entries(accounts).map(([key, account]) => [
          key,
          {
            provider: account.provider,
            accountId: account.accountId,
            username: account.username,
            description: account.description,
            profileUrl: account.profileUrl,
            avatarUrl: account.avatarUrl,
          },
        ]),
      );
    }
    case "publish": {
      if (!handlers) throw new Error("BRIDGE_NOT_READY");
      const incoming = command.payload?.data;
      if (!incoming || !Array.isArray(incoming.platforms) || !incoming.data) throw new Error("INVALID_INPUT");
      const source = incoming.data as { title?: unknown; content?: unknown };
      const title =
        (typeof source.title === "string" && source.title.trim()) ||
        (typeof source.content === "string" ? source.content.trim().slice(0, 120) : "") ||
        "PostPilot API delivery";
      // A local API delivery has no editor draft. Give it a synthetic, durable
      // publication reference so status and the target ledger keep working.
      const draftId = `bridge:${crypto.randomUUID()}`;
      const normalizedPlatforms =
        command.payload?.forwarded === true
          ? incoming.platforms.map(({ profileId: _stripped, ...rest }) => rest)
          : incoming.platforms;
      const data: SyncData = {
        ...incoming,
        platforms: normalizedPlatforms,
        publication: {
          id: publicationId(draftId, 0),
          draftId,
          draftVersion: 0,
          bridge: true,
          allowBridgeAutoPublish: incoming.isAutoPublish === true,
          title,
        },
      };
      return handlers.publish(data, command.payload.sourceWindowId);
    }
    case "status": {
      if (!command.payload?.taskId) throw new Error("INVALID_INPUT");
      const task = await getPublication(command.payload.taskId);
      if (!task) throw new Error("TASK_NOT_FOUND");
      // The commit token is an internal auto-publish authorization, not part of
      // the public task contract.
      const safe: Record<string, unknown> = { ...task, commitToken: undefined };
      return safe;
    }
    case "drafts.list": {
      const drafts = await listDrafts(command.payload?.status);
      return drafts.map(summarizeDraft);
    }
    case "drafts.get": {
      if (!command.payload?.id) throw new Error("INVALID_INPUT");
      const draft = await getDraft(command.payload.id);
      if (!draft) throw new Error("DRAFT_NOT_FOUND");
      return draft;
    }
    case "drafts.save": {
      const draftInput = command.payload?.draft;
      const id = command.payload?.id;
      const existing = id ? await getDraft(id) : undefined;
      if (id && !existing) throw new Error("DRAFT_NOT_FOUND");
      const input =
        draftInput && typeof draftInput === "object" && !Array.isArray(draftInput)
          ? { ...(draftInput as Record<string, unknown>), ...(id ? { id } : {}) }
          : id
            ? { id }
            : draftInput;
      const next = draftFromInput(input, existing);
      const saved = await commitDraft(next, existing?.version ?? 0);
      return summarizeDraft(saved);
    }
    case "drafts.versions": {
      if (!command.payload?.id) throw new Error("INVALID_INPUT");
      const versions = await getVersions(command.payload.id);
      return versions.map((entry) => ({
        id: entry.id,
        draftId: entry.draftId,
        version: entry.version,
        title: entry.title,
        content: entry.content,
        tags: entry.tags,
        variants: entry.variants,
        createdAt: entry.createdAt,
        changeSummary: entry.changeSummary,
      }));
    }
    case "drafts.restore": {
      const id = command.payload?.id;
      const version = command.payload?.version;
      if (!id || typeof version !== "number" || !Number.isInteger(version)) throw new Error("INVALID_INPUT");
      const draft = await getDraft(id);
      if (!draft) throw new Error("DRAFT_NOT_FOUND");
      const target = (await getVersions(id)).find((entry) => entry.version === version);
      if (!target?.snapshot) throw new Error("VERSION_NOT_FOUND");
      assertDraftChannelsMatchContentType(target.snapshot.contentType, target.snapshot.platforms ?? []);
      const restored = await commitDraft({ ...target.snapshot, id, version: draft.version }, draft.version);
      return summarizeDraft(restored);
    }
    case "drafts.delete": {
      if (!command.payload?.id) throw new Error("INVALID_INPUT");
      const draft = await getDraft(command.payload.id);
      if (!draft) throw new Error("DRAFT_NOT_FOUND");
      await deleteDraftData(draft);
      return { deleted: true, id: draft.id };
    }
    case "comment.post": {
      const platform = typeof command.payload?.platform === "string" ? command.payload.platform.trim() : "";
      const targetUrl = typeof command.payload?.url === "string" ? command.payload.url.trim() : "";
      const comment = typeof command.payload?.comment === "string" ? command.payload.comment.trim() : "";
      if (!platform || !targetUrl || !comment || !/^https?:\/\//i.test(targetUrl)) {
        throw new Error("INVALID_INPUT");
      }
      const accountKey = resolveAccountKeyForPlatformName(platform);
      if (isDomCommentBlocked(platform)) {
        throw new Error(
          `PLATFORM_DOM_BLOCKED: comment.post DOM injection is blocked on ban-protected platform "${platform}".`,
        );
      }
      if (isStrictAntiAutomationPlatform(accountKey)) {
        const cooldown = await getPlatformRiskCooldown(accountKey).catch(() => ({ active: false, until: 0 }));
        if (cooldown.active) {
          throw new Error(
            `PLATFORM_RISK_COOLDOWN: comment.post paused on "${platform}" due to active risk cooldown (${cooldown.reason || "risk_signal"}).`,
          );
        }
      }
      const windowId = await handlers?.getWorkerWindowId?.().catch(() => undefined);
      const tab = await chrome.tabs.create({
        url: targetUrl,
        active: false,
        ...(windowId !== undefined ? { windowId } : {}),
      });
      const tabId = tab.id;
      if (tabId === undefined) throw new Error("COMMENT_TAB_CREATE_FAILED");
      try {
        return await postFirstCommentInTab({
          tabId,
          platformName: platform,
          comment,
          postUrl: targetUrl,
          navigateIfNeeded: false,
        });
      } finally {
        await chrome.tabs.remove(tabId).catch(() => undefined);
      }
    }
    default:
      throw new Error("UNSUPPORTED_ACTION");
  }
}

async function postResult(id: string, ok: boolean, value: unknown): Promise<void> {
  await fetch(`${BRIDGE_URL}/v1/extension/result`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      key: await key(),
      id,
      ok,
      ...(ok ? { result: value } : { error: { message: String(value) } }),
    }),
  });
}

function sleepInterruptible(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (wakeSleep === done) wakeSleep = null;
      resolve();
    }, ms);
    const done = () => {
      clearTimeout(timer);
      if (wakeSleep === done) wakeSleep = null;
      resolve();
    };
    wakeSleep = done;
  });
}

function triggerImmediateReconnect(): void {
  activeAbort?.abort();
  wakeSleep?.();
}

async function syncPassiveCaptureSettingFromBridge(secret: string): Promise<void> {
  try {
    const res = await fetch(appendBridgeKeyQuery(BRIDGE_URL, "/v1/inbound-sync/status", secret), {
      headers: { authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return;
    const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    const passiveEnabled = extractPassiveBrowserCaptureEnabled(payload);
    if (typeof passiveEnabled === "boolean") {
      await chrome.storage.local.set({ [PASSIVE_CAPTURE_STORAGE_KEY]: passiveEnabled }).catch(() => undefined);
    }
  } catch {
    // Best-effort mirror on Bridge pair/hello; never disrupt bridge loop
  }
}

async function loop(): Promise<void> {
  let retryDelay = 3000;
  while (true) {
    if (!(await isHeadlessBridgeAllowed())) {
      paired = false;
      await sleepInterruptible(30_000);
      continue;
    }
    try {
      const [secret, profileMeta] = await Promise.all([key(), getLocalProfileMeta()]);
      const nowMs = Date.now();
      const shouldHello = !paired || nowMs - lastHelloAt >= HELLO_HEARTBEAT_INTERVAL_MS;
      if (shouldHello) {
        const version = chrome.runtime.getManifest().version || "1.0.1";
        const instanceId = await getExtensionInstanceId();
        const helloRes = await fetch(`${BRIDGE_URL}/v1/extension/hello`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            key: secret,
            extensionId: chrome.runtime.id,
            instanceId,
            profileId: profileMeta.profileId,
            profileLabel: profileMeta.profileLabel,
            userAgent: typeof globalThis.navigator !== "undefined" ? globalThis.navigator.userAgent : "",
            version,
            engineCapabilities: [
              "dom-adapter-top18",
              "dom-recipe-ed25519",
              "biliup",
              "cdp",
              "media-chunk-v1",
              "multi-profile-v1",
              "workspace-ui-v1",
            ],
          }),
          signal: AbortSignal.timeout(5000),
        });
        if (helloRes.status === 409) {
          paired = false;
          const conflictBody = (await helloRes.json().catch(() => null)) as {
            error?: { retryAfterMs?: unknown };
          } | null;
          const suggestedRetry = Number(conflictBody?.error?.retryAfterMs);
          retryDelay =
            Number.isFinite(suggestedRetry) && suggestedRetry > 0
              ? Math.min(Math.max(Math.round(suggestedRetry), 10_000), 120_000)
              : Math.min(Math.max(retryDelay * 2, 15_000), 120_000);
          throw new Error("HELLO_HTTP_409_INSTANCE_CONFLICT");
        }
        if (!helloRes.ok) throw new Error(`HELLO_HTTP_${helloRes.status}`);
        const helloBody = (await helloRes.json().catch(() => null)) as { profileId?: unknown } | null;
        if (typeof helloBody?.profileId === "string" && helloBody.profileId.trim()) {
          bridgeAssignedProfileId = helloBody.profileId.trim();
        }
        const wasPaired = paired;
        paired = true;
        lastHelloAt = nowMs;
        lastError = "";
        if (!wasPaired) {
          // Cache-only sync on reconnect; never auto-blast 15 platforms across MV3 Service Worker wakes.
          void syncLocalAccountsToBridge({ probeCore: false }).catch(() => undefined);
        }
        void syncPassiveCaptureSettingFromBridge(secret);
      }

      const controller = new AbortController();
      activeAbort = controller;
      const pollTimeout = setTimeout(() => controller.abort(), 32_000);
      let response: Response;
      try {
        response = await fetch(`${BRIDGE_URL}/v1/extension/poll?key=${encodeURIComponent(secret)}`, {
          signal: controller.signal,
        });
      } finally {
        clearTimeout(pollTimeout);
        if (activeAbort === controller) activeAbort = null;
      }
      retryDelay = 3000;
      if (response.status === 204) {
        await sleepInterruptible(200);
        continue;
      }
      if (!response.ok) {
        paired = false;
        throw new Error(`BRIDGE_HTTP_${response.status}`);
      }
      const command = (await response.json()) as BridgeCommand;
      const runCommand = async (cmd: BridgeCommand) => {
        try {
          const result = await execute(cmd);
          await postResult(cmd.id, true, result);
          await appendAudit({
            id: cmd.id,
            action: cmd.action,
            at: Date.now(),
            ok: true,
            summary: `${cmd.action} succeeded`,
          });
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          await postResult(cmd.id, false, msg);
          await appendAudit({
            id: cmd.id,
            action: cmd.action,
            at: Date.now(),
            ok: false,
            summary: msg.slice(0, 120),
          });
        }
      };
      if (command.action === "reload") {
        await runCommand(command);
      } else {
        // Dispatch concurrently so long account probes or publish prep never head-of-line block subsequent polls.
        void runCommand(command);
      }
    } catch (err) {
      paired = false;
      lastError = err instanceof Error ? err.message : "Bridge offline";
      await sleepInterruptible(retryDelay);
      retryDelay =
        lastError === "HELLO_HTTP_409_INSTANCE_CONFLICT"
          ? Math.min(Math.max(retryDelay, 15_000), 120_000)
          : Math.min(retryDelay * 2, 30_000);
    }
  }
}

let listenerBound = false;

async function reportDomSentinelSnapshot(snapshot: DomSentinelPublishSnapshot): Promise<void> {
  try {
    const secret = await key();
    await fetch(`${BRIDGE_URL}/v1/extension/dom-sentinel`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: secret, snapshot }),
      signal: AbortSignal.timeout(4000),
    });
  } catch {
    // Telemetry must never block or disrupt content publishing
  }
}

export function startLocalBridge(next: BridgeHandlers): void {
  handlers = next;
  registerDomSentinelReporter(reportDomSentinelSnapshot);
  if (!listenerBound) {
    listenerBound = true;
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
      const action = request && typeof request === "object" ? (request as { action?: string }).action : "";
      if (action === "POSTPILOT_UNTHROTTLED_SLEEP") {
        if (sender.id !== chrome.runtime.id) return false;
        const rawMs = Number((request as { ms?: unknown }).ms);
        const delay = Number.isFinite(rawMs) ? Math.min(Math.max(0, Math.floor(rawMs)), 15_000) : 0;
        setTimeout(() => sendResponse({ ok: true }), delay);
        return true;
      }
      if (action === "POSTPILOT_FETCH_MEDIA_CHUNK") {
        if (sender.id !== chrome.runtime.id) {
          sendResponse({ ok: false, error: "UNAUTHORIZED_SENDER" });
          return true;
        }
        const rawUrl = typeof (request as { url?: unknown }).url === "string" ? (request as { url: string }).url : "";
        if (!/^http:\/\/127\.0\.0\.1:\d+\/v1\/media\/[a-f0-9]{64}(?:\/[^?#]+)?$/i.test(rawUrl)) {
          sendResponse({ ok: false, error: "INVALID_MEDIA_URL" });
          return true;
        }
        const rawStart = Number((request as { start?: unknown }).start);
        const rawEnd = Number((request as { end?: unknown }).end);
        const start = Number.isFinite(rawStart) && rawStart >= 0 ? Math.floor(rawStart) : 0;
        const maxChunkEnd = start + 8 * 1024 * 1024 - 1;
        const end =
          Number.isFinite(rawEnd) && rawEnd >= start ? Math.min(Math.floor(rawEnd), maxChunkEnd) : maxChunkEnd;
        void (async () => {
          const res = await fetch(rawUrl, {
            headers: { range: `bytes=${start}-${end}` },
            signal: AbortSignal.timeout(30_000),
          });
          if (!res.ok && res.status !== 206) {
            return { ok: false, status: res.status, error: `HTTP_${res.status}` };
          }
          const buf = new Uint8Array(await res.arrayBuffer());
          const contentRange = res.headers.get("content-range") || "";
          const rangeMatch = contentRange.match(/bytes\s+(\d+)-(\d+)\/(\d+|\*)/i);
          const total =
            rangeMatch && rangeMatch[3] !== "*"
              ? Number.parseInt(rangeMatch[3], 10)
              : Number.parseInt(res.headers.get("content-length") || "", 10) || buf.byteLength;
          return {
            ok: true,
            status: res.status,
            contentType: res.headers.get("content-type") || "application/octet-stream",
            start: rangeMatch ? Number.parseInt(rangeMatch[1], 10) : start,
            end: rangeMatch ? Number.parseInt(rangeMatch[2], 10) : start + Math.max(0, buf.byteLength - 1),
            total,
            base64: bytesToBase64(buf),
          };
        })()
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        return true;
      }
      if (action === "POSTPILOT_AGENT_STATUS") {
        if (!isTrustedExtensionSender(sender)) {
          sendResponse({ ok: false, error: "UNAUTHORIZED_SENDER" });
          return true;
        }
        void Promise.all([readAudit(), getStoredRecipes()]).then(([audit, recipes]) => {
          sendResponse({
            ok: true,
            extensionId: chrome.runtime.id,
            version: chrome.runtime.getManifest().version || "1.0.1",
            bridgeUrl: BRIDGE_URL,
            paired,
            assignedProfileId: bridgeAssignedProfileId,
            lastHelloAt,
            lastError,
            audit,
            cachedRecipeVersion: recipes.envelope?.version ?? null,
          });
        });
        return true;
      }
      if (action === "POSTPILOT_AGENT_RECONNECT") {
        if (!isTrustedExtensionSender(sender)) {
          sendResponse({ ok: false, error: "UNAUTHORIZED_SENDER" });
          return true;
        }
        triggerImmediateReconnect();
        setTimeout(() => {
          void readAudit().then((audit) => {
            sendResponse({
              ok: true,
              extensionId: chrome.runtime.id,
              version: chrome.runtime.getManifest().version || "1.0.1",
              bridgeUrl: BRIDGE_URL,
              paired,
              lastHelloAt,
              lastError,
              audit,
            });
          });
        }, 450);
        return true;
      }
      if (action === "POSTPILOT_CLOUD_AGENT_INFO") {
        if (!isTrustedExtensionSender(sender)) {
          sendResponse({ ok: false, error: "UNAUTHORIZED_SENDER" });
          return true;
        }
        void Promise.all([ensureCloudRelayKey(), readCloudRelayState()]).then(([pairKey, relayState]) => {
          sendResponse({ ok: true, pairKey, relayState });
        });
        return true;
      }
      if (action === "POSTPILOT_CLOUD_AGENT_ACTIVATE" || action === "POSTPILOT_CLOUD_AGENT_CHECK") {
        if (!isTrustedExtensionSender(sender)) {
          sendResponse({ ok: false, error: "UNAUTHORIZED_SENDER" });
          return true;
        }
        const preferredOrigin =
          typeof (request as { preferredOrigin?: unknown }).preferredOrigin === "string"
            ? (request as { preferredOrigin: string }).preferredOrigin
            : undefined;
        void syncCloudAgentRelay({ activate: true, preferredOrigin }).then(sendResponse);
        return true;
      }
      if (action === "POSTPILOT_AUTONOMOUS_STATUS") {
        if (!isTrustedExtensionSender(sender)) {
          sendResponse({ ok: false, error: "UNAUTHORIZED_SENDER" });
          return true;
        }
        void Promise.all([readAutonomousPublishEnabled(), fetchLocalAutonomousQueue()]).then(
          ([autonomousEnabled, queue]) => {
            sendResponse({
              ok: true,
              autonomousEnabled,
              bridgePaired: paired,
              summary: queue?.summary ?? null,
              jobs: queue?.jobs ?? [],
            });
          },
        );
        return true;
      }
      if (action === "POSTPILOT_SET_AUTONOMOUS_MODE") {
        if (!isTrustedExtensionSender(sender)) {
          sendResponse({ ok: false, error: "UNAUTHORIZED_SENDER" });
          return true;
        }
        const enabled = (request as { enabled?: unknown }).enabled === true;
        void chrome.storage.local
          .set({ [AUTONOMOUS_AGENT_PUBLISH_STORAGE]: enabled })
          .then(() => {
            void syncCloudAgentRelay().catch(() => undefined);
            sendResponse({ ok: true, autonomousEnabled: enabled });
          })
          .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        return true;
      }
      if (action === "POSTPILOT_AUTONOMOUS_QUEUE_ACTION") {
        if (!isTrustedExtensionSender(sender)) {
          sendResponse({ ok: false, error: "UNAUTHORIZED_SENDER" });
          return true;
        }
        const reqObj = request as {
          queueAction?: unknown;
          jobId?: unknown;
          jobIds?: unknown;
          platform?: unknown;
          seriesId?: unknown;
          status?: unknown;
          statuses?: unknown;
          intervalMinutes?: unknown;
          connectedOnly?: unknown;
          patch?: unknown;
        };
        const queueAction = reqObj.queueAction;
        const jobId = typeof reqObj.jobId === "string" ? reqObj.jobId : undefined;
        const jobIds = Array.isArray(reqObj.jobIds)
          ? reqObj.jobIds.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
          : undefined;
        const platform = typeof reqObj.platform === "string" ? reqObj.platform : undefined;
        const seriesId = typeof reqObj.seriesId === "string" ? reqObj.seriesId : undefined;
        const status = typeof reqObj.status === "string" ? reqObj.status : undefined;
        const statuses = Array.isArray(reqObj.statuses)
          ? reqObj.statuses.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
          : undefined;
        const intervalMinutes =
          typeof reqObj.intervalMinutes === "number" && Number.isFinite(reqObj.intervalMinutes)
            ? reqObj.intervalMinutes
            : undefined;
        const connectedOnly = reqObj.connectedOnly === true;
        const patch =
          reqObj.patch && typeof reqObj.patch === "object" && !Array.isArray(reqObj.patch)
            ? (reqObj.patch as Record<string, unknown>)
            : undefined;
        void (async () => {
          if (!paired) return { ok: false, error: "LOCAL_BRIDGE_OFFLINE" };
          const secret = await key();
          const res = await fetch(`${BRIDGE_URL}/v1/extension/queue-action`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              key: secret,
              action: queueAction,
              jobId,
              jobIds,
              platform,
              seriesId,
              status,
              statuses,
              intervalMinutes,
              connectedOnly,
              patch,
            }),
            signal: AbortSignal.timeout(queueAction === "heal" ? 60_000 : 30_000),
          });
          return (await res.json().catch(() => ({ ok: false, error: `HTTP_${res.status}` }))) as Record<
            string,
            unknown
          >;
        })()
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        return true;
      }
      if (action === "POSTPILOT_GET_CONNECTED_ACCOUNTS") {
        if (!isTrustedExtensionSender(sender)) {
          sendResponse({ ok: false, error: "UNAUTHORIZED_SENDER" });
          return true;
        }
        void syncLocalAccountsToBridge({ probeCore: false })
          .then(({ snapshot }) => sendResponse({ ok: true, snapshot }))
          .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        return true;
      }
      if (action === "POSTPILOT_PROBE_CONNECTED_ACCOUNTS") {
        if (!isTrustedExtensionSender(sender)) {
          sendResponse({ ok: false, error: "UNAUTHORIZED_SENDER" });
          return true;
        }
        void syncLocalAccountsToBridge({ probeCore: true })
          .then(({ snapshot, indeterminateKeys }) => {
            void syncCloudAgentRelay().catch(() => undefined);
            sendResponse({ ok: true, snapshot, indeterminateKeys });
          })
          .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        return true;
      }
      if (action === "POSTPILOT_OPEN_ACCOUNT_PROFILE_LOGIN") {
        if (!isTrustedExtensionSender(sender)) {
          sendResponse({ ok: false, error: "UNAUTHORIZED_SENDER" });
          return true;
        }
        const reqObj = request as {
          accountKey?: unknown;
          mode?: unknown;
          profileId?: unknown;
          profileLabel?: unknown;
          targetUrl?: unknown;
        };
        void (async () => {
          if (!paired) return { ok: false, error: "LOCAL_BRIDGE_OFFLINE" };
          const secret = await key();
          const resp = await fetch(`${BRIDGE_URL}/v1/extension/accounts/open-profile`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              key: secret,
              accountKey: typeof reqObj.accountKey === "string" ? reqObj.accountKey : "bilibili",
              ...(reqObj.mode === "reauth" || reqObj.mode === "isolated" ? { mode: reqObj.mode } : {}),
              profileId: typeof reqObj.profileId === "string" ? reqObj.profileId : undefined,
              profileLabel: typeof reqObj.profileLabel === "string" ? reqObj.profileLabel : undefined,
              targetUrl: typeof reqObj.targetUrl === "string" ? reqObj.targetUrl : undefined,
            }),
            signal: AbortSignal.timeout(15_000),
          });
          return (await resp.json().catch(() => ({ ok: false, error: `HTTP_${resp.status}` }))) as Record<
            string,
            unknown
          >;
        })()
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        return true;
      }
      if (action === "POSTPILOT_UPDATE_CONNECTED_ACCOUNT") {
        if (!isTrustedExtensionSender(sender)) {
          sendResponse({ ok: false, error: "UNAUTHORIZED_SENDER" });
          return true;
        }
        const reqObj = request as {
          accountId?: unknown;
          profileId?: unknown;
          profileLabel?: unknown;
          isDefaultForPlatform?: unknown;
        };
        void (async () => {
          if (!paired) return { ok: false, error: "LOCAL_BRIDGE_OFFLINE" };
          const secret = await key();
          const resp = await fetch(`${BRIDGE_URL}/v1/extension/accounts/update`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              key: secret,
              ...(typeof reqObj.accountId === "string" ? { accountId: reqObj.accountId } : {}),
              ...(typeof reqObj.profileId === "string" ? { profileId: reqObj.profileId } : {}),
              ...(typeof reqObj.profileLabel === "string" ? { profileLabel: reqObj.profileLabel } : {}),
              ...(reqObj.isDefaultForPlatform === true ? { isDefaultForPlatform: true } : {}),
            }),
            signal: AbortSignal.timeout(10_000),
          });
          const data = (await resp.json().catch(() => ({ ok: false }))) as {
            ok?: boolean;
            result?: { updated?: boolean; snapshot?: ConnectedAccountsSnapshot };
            error?: { message?: string };
          };
          if (data.ok && data.result?.snapshot) {
            await writeStoredConnectedAccountsSnapshot(data.result.snapshot);
            return { ok: true, snapshot: data.result.snapshot };
          }
          return { ok: false, error: data.error?.message || "ACCOUNT_UPDATE_FAILED" };
        })()
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        return true;
      }
      if (action === "POSTPILOT_REMOVE_CONNECTED_ACCOUNT") {
        if (!isTrustedExtensionSender(sender)) {
          sendResponse({ ok: false, error: "UNAUTHORIZED_SENDER" });
          return true;
        }
        const accountId =
          typeof (request as { accountId?: unknown }).accountId === "string"
            ? (request as { accountId: string }).accountId
            : "";
        void (async () => {
          if (!accountId) return { ok: false, error: "MISSING_ACCOUNT_ID" };
          if (paired) {
            const secret = await key();
            const resp = await fetch(`${BRIDGE_URL}/v1/extension/accounts/remove`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ key: secret, accountId }),
              signal: AbortSignal.timeout(10_000),
            });
            const data = (await resp.json().catch(() => ({ ok: false }))) as {
              ok?: boolean;
              result?: { removed?: boolean; snapshot?: ConnectedAccountsSnapshot };
            };
            if (data.ok && data.result?.snapshot) {
              await writeStoredConnectedAccountsSnapshot(data.result.snapshot);
              return { ok: true, snapshot: data.result.snapshot };
            }
          }
          return { ok: false, error: "LOCAL_BRIDGE_OFFLINE" };
        })()
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        return true;
      }
      if (action === "POSTPILOT_WECHAT_MP_GET_CONFIG") {
        if (!isTrustedExtensionSender(sender)) {
          sendResponse({ ok: false, error: "UNAUTHORIZED_SENDER" });
          return true;
        }
        const preferredOrigin =
          typeof (request as { preferredOrigin?: unknown }).preferredOrigin === "string"
            ? (request as { preferredOrigin: string }).preferredOrigin
            : undefined;
        void (async () => {
          const [pairKey, target, localSummary] = await Promise.all([
            ensureCloudRelayKey(),
            resolveCloudRelayTarget(preferredOrigin),
            paired
              ? key()
                  .then((secret) =>
                    fetch(`${BRIDGE_URL}/v1/extension/wechat-mp/config?key=${encodeURIComponent(secret)}`, {
                      signal: AbortSignal.timeout(4000),
                    }),
                  )
                  .then((r) => (r.ok ? r.json() : null))
                  .then((d: { ok?: boolean; result?: Record<string, unknown> } | null) => (d?.ok ? d.result : null))
                  .catch(() => null)
              : Promise.resolve(null),
          ]);
          const resp = await fetch(`${target.origin}/api/postpilot/v1/wechat-mp/config`, {
            headers: { authorization: `Bearer ${pairKey}` },
            signal: AbortSignal.timeout(8000),
          }).catch(() => null);
          const data = resp
            ? ((await resp.json().catch(() => ({ ok: false }))) as Record<string, unknown>)
            : { ok: false };
          const localAccounts = Array.isArray(localSummary?.accounts) ? localSummary.accounts : [];
          return {
            ...(localSummary ?? {}),
            ...data,
            configured: Boolean(data.configured || localSummary?.configured),
            accounts: localAccounts,
            origin: target.origin,
          };
        })()
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        return true;
      }
      if (action === "POSTPILOT_WECHAT_MP_SAVE_CONFIG") {
        if (!isTrustedExtensionSender(sender)) {
          sendResponse({ ok: false, error: "UNAUTHORIZED_SENDER" });
          return true;
        }
        const reqObj = request as Record<string, unknown>;
        const preferredOrigin = typeof reqObj.preferredOrigin === "string" ? reqObj.preferredOrigin : undefined;
        const label = typeof reqObj.label === "string" && reqObj.label.trim() ? reqObj.label.trim() : undefined;
        void (async () => {
          const [pairKey, target] = await Promise.all([
            ensureCloudRelayKey(),
            resolveCloudRelayTarget(preferredOrigin),
          ]);
          const resp = await fetch(`${target.origin}/api/postpilot/v1/wechat-mp/config`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${pairKey}`,
            },
            body: JSON.stringify({
              appId: reqObj.appId,
              appSecret: reqObj.appSecret,
              accountType: reqObj.accountType,
              defaultPublishMode: reqObj.defaultPublishMode,
              verify: reqObj.verify !== false,
            }),
            signal: AbortSignal.timeout(15_000),
          }).catch(() => null);
          const data = resp
            ? ((await resp.json().catch(() => ({ ok: false }))) as Record<string, unknown>)
            : { ok: false };
          let localAccounts: unknown[] = [];
          if ((data.ok === true || data.saved === true || reqObj.localDirect === true) && paired) {
            const secret = await key();
            const localRes = (await fetch(`${BRIDGE_URL}/v1/extension/wechat-mp/config`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                key: secret,
                id: typeof reqObj.id === "string" ? reqObj.id : undefined,
                label,
                mode: reqObj.localDirect === true ? "direct" : "console_proxy",
                appId: typeof reqObj.appId === "string" ? reqObj.appId : undefined,
                appSecret:
                  reqObj.localDirect === true && typeof reqObj.appSecret === "string" ? reqObj.appSecret : undefined,
                consoleOrigin: target.origin,
                pairKey,
                accountType: reqObj.accountType,
                defaultPublishMode: reqObj.defaultPublishMode,
                verify: reqObj.localDirect === true,
              }),
              signal: AbortSignal.timeout(8000),
            })
              .then((r) => (r.ok ? r.json() : null))
              .catch(() => null)) as { ok?: boolean; result?: { summary?: { accounts?: unknown[] } } } | null;
            if (Array.isArray(localRes?.result?.summary?.accounts)) {
              localAccounts = localRes.result.summary.accounts;
            }
            void syncLocalAccountsToBridge({ probeCore: false }).catch(() => undefined);
          }
          return { ...data, accounts: localAccounts, origin: target.origin };
        })()
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        return true;
      }
      if (action === "POSTPILOT_WECHAT_MP_DELETE_CONFIG") {
        if (!isTrustedExtensionSender(sender)) {
          sendResponse({ ok: false, error: "UNAUTHORIZED_SENDER" });
          return true;
        }
        const reqObj = request as Record<string, unknown>;
        const preferredOrigin = typeof reqObj.preferredOrigin === "string" ? reqObj.preferredOrigin : undefined;
        const accountId = typeof reqObj.accountId === "string" ? reqObj.accountId : undefined;
        void (async () => {
          const [pairKey, target] = await Promise.all([
            ensureCloudRelayKey(),
            resolveCloudRelayTarget(preferredOrigin),
          ]);
          if (!accountId) {
            await fetch(`${target.origin}/api/postpilot/v1/wechat-mp/config`, {
              method: "DELETE",
              headers: { authorization: `Bearer ${pairKey}` },
              signal: AbortSignal.timeout(8000),
            }).catch(() => undefined);
          }
          if (paired) {
            const secret = await key();
            await fetch(`${BRIDGE_URL}/v1/extension/wechat-mp/config`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ key: secret, delete: true, ...(accountId ? { accountId } : {}) }),
              signal: AbortSignal.timeout(5000),
            }).catch(() => undefined);
            void syncLocalAccountsToBridge({ probeCore: false }).catch(() => undefined);
          }
          return { ok: true, deleted: true };
        })()
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        return true;
      }
      if (action === "POSTPILOT_OFFICIAL_API_GET_CONFIG") {
        if (!isTrustedExtensionSender(sender)) {
          sendResponse({ ok: false, error: "UNAUTHORIZED_SENDER" });
          return true;
        }
        void (async () => {
          if (!paired) return { ok: false, error: "LOCAL_BRIDGE_OFFLINE" };
          const secret = await key();
          const res = await fetch(`${BRIDGE_URL}/v1/extension/official-apis/config?key=${encodeURIComponent(secret)}`, {
            signal: AbortSignal.timeout(5000),
          });
          const data = (await res.json().catch(() => null)) as {
            ok?: boolean;
            result?: unknown;
            error?: unknown;
          } | null;
          if (!res.ok || !data?.ok) {
            return {
              ok: false,
              error: (data?.error as { message?: string } | undefined)?.message || `HTTP_${res.status}`,
            };
          }
          return { ok: true, ...(data.result as Record<string, unknown>) };
        })()
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        return true;
      }
      if (action === "POSTPILOT_OFFICIAL_API_SAVE_CONFIG") {
        if (!isTrustedExtensionSender(sender)) {
          sendResponse({ ok: false, error: "UNAUTHORIZED_SENDER" });
          return true;
        }
        const reqObj = request as Record<string, unknown>;
        void (async () => {
          if (!paired) return { ok: false, error: "LOCAL_BRIDGE_OFFLINE" };
          const secret = await key();
          const res = await fetch(`${BRIDGE_URL}/v1/extension/official-apis/config`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              key: secret,
              ...(reqObj.delete === true
                ? {
                    delete: true,
                    ...(typeof reqObj.provider === "string" ? { provider: reqObj.provider } : {}),
                    ...(typeof reqObj.id === "string" ? { id: reqObj.id } : {}),
                  }
                : {
                    id: typeof reqObj.id === "string" ? reqObj.id : undefined,
                    provider: typeof reqObj.provider === "string" ? reqObj.provider : undefined,
                    label: typeof reqObj.label === "string" ? reqObj.label : undefined,
                    enabled: typeof reqObj.enabled === "boolean" ? reqObj.enabled : true,
                    fallbackToBrowser: typeof reqObj.fallbackToBrowser === "boolean" ? reqObj.fallbackToBrowser : true,
                    clientId: typeof reqObj.clientId === "string" ? reqObj.clientId : undefined,
                    clientSecret: typeof reqObj.clientSecret === "string" ? reqObj.clientSecret : undefined,
                    accessToken: typeof reqObj.accessToken === "string" ? reqObj.accessToken : undefined,
                    refreshToken: typeof reqObj.refreshToken === "string" ? reqObj.refreshToken : undefined,
                    authorUrn: typeof reqObj.authorUrn === "string" ? reqObj.authorUrn : undefined,
                    privacyStatus: typeof reqObj.privacyStatus === "string" ? reqObj.privacyStatus : undefined,
                    pageId: typeof reqObj.pageId === "string" ? reqObj.pageId : undefined,
                    accountId: typeof reqObj.accountId === "string" ? reqObj.accountId : undefined,
                    boardId: typeof reqObj.boardId === "string" ? reqObj.boardId : undefined,
                    igUserId: typeof reqObj.igUserId === "string" ? reqObj.igUserId : undefined,
                    threadsUserId: typeof reqObj.threadsUserId === "string" ? reqObj.threadsUserId : undefined,
                    openId: typeof reqObj.openId === "string" ? reqObj.openId : undefined,
                    privacyLevel: typeof reqObj.privacyLevel === "string" ? reqObj.privacyLevel : undefined,
                    verify: reqObj.verify !== false,
                  }),
            }),
            signal: AbortSignal.timeout(20_000),
          });
          const data = (await res.json().catch(() => null)) as {
            ok?: boolean;
            result?: unknown;
            error?: unknown;
          } | null;
          if (!res.ok || !data?.ok) {
            return {
              ok: false,
              error: (data?.error as { message?: string } | undefined)?.message || `HTTP_${res.status}`,
            };
          }
          return { ok: true, ...(data.result as Record<string, unknown>) };
        })()
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        return true;
      }
      if (action === "POSTPILOT_PASSIVE_CAPTURE") {
        if (sender.id !== chrome.runtime.id) {
          sendResponse({ ok: false, error: "UNAUTHORIZED_SENDER" });
          return true;
        }
        const rawPayload = (request as { payload?: unknown }).payload;
        const payload =
          rawPayload && typeof rawPayload === "object" && !Array.isArray(rawPayload)
            ? (rawPayload as Record<string, unknown>)
            : null;
        const senderUrl = sender.tab?.url || "";
        const payloadSourceUrl = typeof payload?.sourceUrl === "string" ? payload.sourceUrl : "";
        const payloadOriginPlatform = typeof payload?.originPlatform === "string" ? payload.originPlatform : "";
        if (
          isPassiveCaptureHostDenied(senderUrl) ||
          isPassiveCaptureHostDenied(payloadSourceUrl) ||
          isPassiveCapturePlatformDenied(payloadOriginPlatform)
        ) {
          sendResponse({ ok: false, skipped: "denied_host" });
          return true;
        }
        if (resolvePassiveCapturePlatform(senderUrl) === null) {
          sendResponse({ ok: false, skipped: "unlisted_host" });
          return true;
        }
        if (handlers?.isActivePublishTab?.(sender.tab?.id, sender.tab?.windowId)) {
          sendResponse({ ok: false, skipped: "postpilot_active_publish_tab" });
          return true;
        }
        if (!payload) {
          sendResponse({ ok: false, error: "INVALID_PAYLOAD" });
          return true;
        }
        void (async () => {
          const secret = await key();
          const res = await fetch(`${BRIDGE_URL}/v1/extension/inbound-capture`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ key: secret, post: payload, payload }),
            signal: AbortSignal.timeout(10_000),
          });
          const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
          if (!res.ok) {
            const errObj = data?.error as { message?: string; code?: string } | string | undefined;
            const message =
              typeof errObj === "string" ? errObj : errObj?.message || errObj?.code || `HTTP_${res.status}`;
            return { ok: false, status: res.status, error: message, data };
          }
          return data ?? { ok: true };
        })()
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        return true;
      }
      if (action === "POSTPILOT_BRIDGE_REQUEST") {
        if (!isTrustedExtensionSender(sender)) {
          sendResponse({ ok: false, error: "UNAUTHORIZED_SENDER" });
          return true;
        }
        const reqObj = request as {
          method?: unknown;
          path?: unknown;
          body?: unknown;
          timeoutMs?: unknown;
        };
        const method = typeof reqObj.method === "string" ? reqObj.method.toUpperCase() : "GET";
        const path = typeof reqObj.path === "string" ? reqObj.path.trim() : "";
        if (!BRIDGE_UI_PROXY_METHODS.has(method) || !isAllowedBridgeProxyPath(path)) {
          sendResponse({ ok: false, error: "INVALID_BRIDGE_ROUTE" });
          return true;
        }
        const requestedTimeout = Number(reqObj.timeoutMs);
        const defaultTimeout =
          path.startsWith("/v1/ai/repurpose") ||
          path.startsWith("/v1/style-memory/distill") ||
          path.startsWith("/v1/inbound-sync/poll") ||
          path.startsWith("/v1/ingest/capture")
            ? 30_000
            : 12_000;
        const timeoutMs =
          Number.isFinite(requestedTimeout) && requestedTimeout >= 1000
            ? Math.min(Math.floor(requestedTimeout), 45_000)
            : defaultTimeout;

        void (async () => {
          if (!paired) {
            return { ok: false, offline: true, error: "LOCAL_BRIDGE_OFFLINE" };
          }
          try {
            const secret = await key();
            const url = appendBridgeKeyQuery(BRIDGE_URL, path, secret);
            const init: RequestInit = {
              method,
              headers: {
                authorization: `Bearer ${secret}`,
                ...(method !== "GET" ? { "content-type": "application/json" } : {}),
              },
              signal: AbortSignal.timeout(timeoutMs),
            };
            if (method !== "GET" && reqObj.body !== undefined) {
              init.body = JSON.stringify(reqObj.body);
            }
            const res = await fetch(url, init);
            const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
            if (!res.ok) {
              const errObj = payload?.error as { message?: string; code?: string } | string | undefined;
              const message =
                typeof errObj === "string" ? errObj : errObj?.message || errObj?.code || `HTTP_${res.status}`;
              return {
                ok: false,
                offline: false,
                status: res.status,
                error: message,
                data: payload,
              };
            }
            if (path.startsWith("/v1/inbound-sync/config") || path.startsWith("/v1/inbound-sync/status")) {
              const passiveEnabled = extractPassiveBrowserCaptureEnabled(payload);
              if (typeof passiveEnabled === "boolean") {
                await chrome.storage.local
                  .set({ [PASSIVE_CAPTURE_STORAGE_KEY]: passiveEnabled })
                  .catch(() => undefined);
              }
            }
            const result = payload && "result" in payload ? payload.result : payload;
            return {
              ok: payload?.ok !== false,
              offline: false,
              status: res.status,
              result,
              data: payload,
            };
          } catch {
            return { ok: false, offline: true, error: "LOCAL_BRIDGE_OFFLINE" };
          }
        })()
          .then(sendResponse)
          .catch(() => sendResponse({ ok: false, offline: true, error: "LOCAL_BRIDGE_OFFLINE" }));
        return true;
      }
      if (action === "POSTPILOT_RECIPE_SYNC") {
        if (!isTrustedExtensionSender(sender)) {
          sendResponse({ ok: false, error: "UNAUTHORIZED_SENDER" });
          return true;
        }
        const sourceUrl =
          typeof (request as { sourceUrl?: unknown }).sourceUrl === "string"
            ? (request as { sourceUrl: string }).sourceUrl
            : DEFAULT_RECIPE_CLOUD_URL;
        void syncCloudRecipes(sourceUrl)
          .then((res) => sendResponse({ ok: true, ...res }))
          .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        return true;
      }
      return false;
    });
  }
  if (started) return;
  started = true;
  void chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
  void syncCloudRecipes().catch(() => undefined);
  void loop();
}

chrome.alarms.onAlarm.addListener((alarm) => {
  // After a service-worker suspension this module is re-evaluated, so
  // `started` is already false. If the worker is alive, leave the existing
  // long-poll loop alone instead of spawning a duplicate.
  if (alarm.name === ALARM && handlers) {
    startLocalBridge(handlers);
    if (Date.now() - lastCloudRelaySyncAt >= 20_000) {
      void chrome.storage.local
        .get([CLOUD_RELAY_ACTIVE_STORAGE, CLOUD_SESSION_STORAGE_KEY])
        .then((bag) => {
          if (bag?.[CLOUD_RELAY_ACTIVE_STORAGE] === true || bag?.[CLOUD_SESSION_STORAGE_KEY]) {
            return syncCloudAgentRelay();
          }
          return undefined;
        })
        .catch(() => undefined);
    }
  }
});
