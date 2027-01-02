/**
 * PostPilot Inbound Auto-Sync Orchestrator ("EchoSync").
 *
 * Single-owner local Bridge authority with fail-closed privacy/PII gating,
 * 3-layer echo & infinite-loop firewall, 3-lane target planner, grace-window
 * auto-release, and Material Library digest routing.
 */
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { routePublishExecution } from "../engines/hybrid-router.js";
import { resolvePostPilotHome } from "../engines/wechat-mp.js";
import { loadLlmConfig, repurposeWithAI } from "./ai-repurpose.js";
import { lintStrictAuditPost, normalizeStrictAuditPlatform } from "./community-compliance.js";
import type {
  CanonicalInboundPost,
  ContentShape,
  EchoLedgerEntry,
  InboundAuditEntry,
  InboundSourceKind,
  InboundSourceState,
  InboundSyncStats,
  InboundSyncStore,
  IngestDecisionResult,
  IosShortcutBlueprint,
  PreparedTargetDispatch,
  SyncInboxItem,
  SyncInboxItemStatus,
  SyncLane,
  SyncLineageMeta,
  SyncRule,
} from "./inbound-sync-types.js";
import { createMaterialPack } from "./material-library.js";
import { findNextOptimalWindowMs } from "./optimal-publish-windows.js";
import { resolveCoreChannelId } from "./top18-channels.js";

const DEFAULT_ECHO_TTL_HOURS = 72;
const MAX_ECHO_LEDGER_ENTRIES = 2000;
const MAX_AUDIT_ENTRIES = 500;
const MAX_INBOX_ENTRIES = 500;
const LOCAL_BRIDGE_PROTOCOL = "http:";
const LOCAL_BRIDGE_HOST = "127.0.0.1:8797";

const DIGEST_SHORT_NOTE_PLATFORMS = new Set([
  "ARTICLE_WEIXIN",
  "ARTICLE_SUBSTACK",
  "DYNAMIC_SUBSTACK",
  "DYNAMIC_REDDIT",
]);

const DRAFT_LONG_ARTICLE_PLATFORMS = new Set(["ARTICLE_WEIXIN", "DYNAMIC_REDDIT"]);

const OPTIMAL_WINDOW_CHANNELS = new Set(["rednote", "zhihu", "douyin", "bilibili", "kuaishou", "linkedin"]);

const CN_MOBILE_REGEX = /(?<!\d)1[3-9]\d{9}(?!\d)/;

const SECRET_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "sk- secret key", regex: /(?:^|[\s"'`=:(\/?&])sk-[A-Za-z0-9_-]{3,}/i },
  { label: "Bearer token", regex: /\bBearer(?:\s+|%20)[A-Za-z0-9._~+/=-]{4,}/i },
  { label: "lic_ license token", regex: /\blic_[A-Za-z0-9_-]{3,}/i },
  { label: "GitHub ghp_ token", regex: /\bghp_[A-Za-z0-9_-]{3,}/ },
  { label: "Slack xoxb- token", regex: /\bxoxb-[A-Za-z0-9_-]{3,}/ },
  { label: "JWT eyJ token", regex: /\beyJ[A-Za-z0-9_-]{6,}/ },
];

export interface PrivacyEvaluationResult {
  allowed: boolean;
  reasons: string[];
}

export interface EchoSuppressionResult {
  suppressed: boolean;
  reason?: string;
  matchedCanonicalId?: string;
}

export interface TriggerAndVerbatimResult {
  matchedTriggerTag?: string;
  verbatim: boolean;
  cleanContent: string;
}

export interface RecordOutboundEchoInput {
  canonicalId?: string;
  hop: 0 | 1;
  platform: string;
  nativeWorkId?: string;
  sourceText?: string;
  sourceHash?: string;
  variantTexts?: string[];
  variantHashes?: string[];
  mediaHashes?: string[];
  sourceClient: string;
  ttlHours?: number;
  nowMs?: number;
}

export interface PrepareTargetsOptions {
  useAi?: boolean;
  nowMs?: number;
  officialApiConfiguredPlatforms?: ReadonlySet<string> | string[];
  wechatMpConfigured?: boolean;
  occupiedMsByPlatform?: Record<string, number[]>;
}

export interface InboundEnqueueInput {
  platform: string;
  title: string;
  content: string;
  tags: string[];
  mediaPaths: string[];
  mediaUrls: string[];
  scheduledAt?: string;
  mode: "publish" | "draft_first";
  priority: "impromptu";
  syncLineage: SyncLineageMeta;
}

export type InboundEnqueueFn = (input: InboundEnqueueInput) => Promise<unknown> | unknown;

export type SyncRuleOverride = Partial<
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
>;

export interface IngestPostOptions {
  ruleId?: string;
  forceBypassDisabled?: boolean;
  useAi?: boolean;
  ruleOverride?: SyncRuleOverride;
}

export interface InboundSyncOrchestratorOptions {
  enqueueFn?: InboundEnqueueFn;
  nowFn?: () => number;
  createMaterialPackFn?: typeof createMaterialPack;
  officialApiConfiguredPlatforms?: ReadonlySet<string> | string[];
  wechatMpConfigured?: boolean;
  getOfficialApiConfiguredPlatforms?: () => Promise<ReadonlySet<string> | string[]> | ReadonlySet<string> | string[];
  getWeChatMpConfigured?: () => Promise<boolean> | boolean;
}

export interface InboundSyncStatusSummary {
  globalEnabled: boolean;
  passiveBrowserCaptureEnabled: boolean;
  stats: InboundSyncStats;
  pendingInboxCount: number;
  graceWaitingCount: number;
  rulesCount: number;
  sourceStates: Record<string, InboundSourceState>;
  updatedAt: string;
}

export interface ApproveInboxItemOptions {
  selectedPlatforms?: string[];
  overrides?: Record<string, { title?: string; content?: string }>;
  note?: string;
  auditAction?: "approved" | "grace_released";
}

export interface ApproveInboxItemResult {
  item: SyncInboxItem;
  queuedJobIds: string[];
  materialPackId?: string;
  alreadyProcessed?: boolean;
  rejectedReason?: string;
}

// ---------- In-Memory Store Cache ----------

let cachedStorePath: string | null = null;
let cachedStore: InboundSyncStore | null = null;

export function clearInboundSyncCache(): void {
  cachedStorePath = null;
  cachedStore = null;
}

export function getInboundSyncStorePath(): string {
  return join(resolvePostPilotHome(), "inbound-sync.json");
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
}

function createEmptyStats(): InboundSyncStats {
  return {
    captured: 0,
    suppressedEcho: 0,
    blockedPrivacy: 0,
    ignoredNoTag: 0,
    dispatched: 0,
    digested: 0,
    cancelled: 0,
  };
}

function createStarterRules(nowIso: string): SyncRule[] {
  return [
    {
      id: "rule_starter_wechat_moments",
      name: "WeChat Moments → Multi-Platform (Review First)",
      enabled: false,
      sourceKind: "wechat_moments",
      sourcePlatform: "wechat_moments",
      targetPlatforms: ["DYNAMIC_REDNOTE", "DYNAMIC_X", "DYNAMIC_WEIBO", "ARTICLE_WEIXIN"],
      deliveryMode: "inbox_review",
      triggerTags: ["#同步", "#sync", "#postpilot"],
      stripTriggerTags: true,
      verbatimTags: ["#原文", "#verbatim"],
      verbatimDefault: false,
      graceWindowMinutes: 15,
      minGapMinutes: 10,
      digestPlatforms: ["ARTICLE_WEIXIN", "ARTICLE_SUBSTACK"],
      draftOnlyPlatforms: ["DYNAMIC_REDDIT"],
      excludeKeywords: ["私密", "内部", "保密", "confidential"],
      allowMediaPassThrough: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: "rule_starter_rss_substack",
      name: "Substack / RSS → Social Distribution (Grace Auto)",
      enabled: false,
      sourceKind: "substack_rss",
      sourcePlatform: "substack",
      targetPlatforms: ["DYNAMIC_X", "DYNAMIC_BLUESKY", "DYNAMIC_ZHIHU", "ARTICLE_WEIXIN"],
      deliveryMode: "grace_auto",
      triggerTags: ["#同步", "#sync"],
      stripTriggerTags: true,
      verbatimTags: ["#原文", "#verbatim"],
      verbatimDefault: false,
      graceWindowMinutes: 20,
      minGapMinutes: 15,
      digestPlatforms: [],
      draftOnlyPlatforms: ["ARTICLE_WEIXIN", "DYNAMIC_REDDIT"],
      excludeKeywords: ["internal", "draft-only"],
      allowMediaPassThrough: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: "rule_starter_webhook_ios",
      name: "iOS Shortcut / Webhook → Fast Sync (Tag Triggered)",
      enabled: false,
      sourceKind: "webhook_push",
      targetPlatforms: ["DYNAMIC_REDNOTE", "DYNAMIC_X", "DYNAMIC_BLUESKY"],
      deliveryMode: "tag_triggered",
      triggerTags: ["#同步", "#sync", "#postpilot"],
      stripTriggerTags: true,
      verbatimTags: ["#原文", "#verbatim"],
      verbatimDefault: false,
      graceWindowMinutes: 10,
      minGapMinutes: 5,
      digestPlatforms: ["ARTICLE_WEIXIN"],
      draftOnlyPlatforms: [],
      excludeKeywords: ["私密", "confidential"],
      allowMediaPassThrough: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ];
}

function createDefaultStore(nowIso = new Date().toISOString()): InboundSyncStore {
  return {
    schema: "postpilot.inbound-sync/v1",
    schemaVersion: 1,
    updatedAt: nowIso,
    globalEnabled: false,
    passiveBrowserCaptureEnabled: false,
    rules: createStarterRules(nowIso),
    inbox: [],
    echoLedger: [],
    sourceStates: {},
    audit: [],
    stats: createEmptyStats(),
  };
}

function cloneStore(store: InboundSyncStore): InboundSyncStore {
  return structuredClone(store);
}

function hydrateStore(raw: Partial<InboundSyncStore> | null | undefined): InboundSyncStore {
  const base = createDefaultStore();
  if (!raw || typeof raw !== "object") return base;
  return {
    schema: "postpilot.inbound-sync/v1",
    schemaVersion: 1,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : base.updatedAt,
    globalEnabled: Boolean(raw.globalEnabled),
    passiveBrowserCaptureEnabled: Boolean(raw.passiveBrowserCaptureEnabled),
    rules: Array.isArray(raw.rules) ? raw.rules : base.rules,
    inbox: Array.isArray(raw.inbox) ? raw.inbox.slice(-MAX_INBOX_ENTRIES) : [],
    echoLedger: Array.isArray(raw.echoLedger) ? raw.echoLedger.slice(-MAX_ECHO_LEDGER_ENTRIES) : [],
    sourceStates:
      raw.sourceStates && typeof raw.sourceStates === "object" && !Array.isArray(raw.sourceStates)
        ? raw.sourceStates
        : {},
    audit: Array.isArray(raw.audit) ? raw.audit.slice(-MAX_AUDIT_ENTRIES) : [],
    stats: {
      ...createEmptyStats(),
      ...(raw.stats && typeof raw.stats === "object" ? raw.stats : {}),
    },
  };
}

export function loadInboundSyncStore(): InboundSyncStore {
  const filePath = getInboundSyncStorePath();
  if (cachedStore && cachedStorePath === filePath) {
    return cloneStore(cachedStore);
  }
  let store: InboundSyncStore;
  try {
    if (!existsSync(filePath)) {
      store = createDefaultStore();
    } else {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<InboundSyncStore>;
      store = hydrateStore(parsed);
    }
  } catch {
    store = createDefaultStore();
  }
  cachedStorePath = filePath;
  cachedStore = cloneStore(store);
  return cloneStore(store);
}

export function saveInboundSyncStore(store: InboundSyncStore): InboundSyncStore {
  const filePath = getInboundSyncStorePath();
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });

  const normalized: InboundSyncStore = {
    ...hydrateStore(store),
    updatedAt: new Date().toISOString(),
  };

  const tmp = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  try {
    writeFileSync(tmp, `${JSON.stringify(normalized, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, filePath);
    try {
      chmodSync(filePath, 0o600);
    } catch {
      // ignore chmod on target if filesystem restricts it
    }
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }

  cachedStorePath = filePath;
  cachedStore = cloneStore(normalized);
  return cloneStore(normalized);
}

// ---------- 2. Hashing & Content-Shape Classification ----------

export function normalizeInboundText(raw: string): string {
  return String(raw || "")
    .normalize("NFKC")
    .replace(/(?:\u200B|\u200C|\u200D|\uFEFF)/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function computeTextHash(raw: string): string {
  return createHash("sha256").update(normalizeInboundText(raw), "utf8").digest("hex").slice(0, 32);
}

function normalizePlatformIdentity(platform: string): string {
  const raw = String(platform || "").trim();
  if (!raw) return "";
  return resolveCoreChannelId(raw) ?? raw.toLowerCase();
}

export function computeCanonicalPostId(originPlatform: string, originNativeId: string, textHash: string): string {
  const seed = `${normalizePlatformIdentity(originPlatform)}|${String(originNativeId || "").trim()}|${String(textHash || "").trim()}`;
  const hex = createHash("sha256").update(seed, "utf8").digest("hex").slice(0, 16);
  return `pp_canon_${hex}`;
}

export function classifyContentShape(post: CanonicalInboundPost): ContentShape {
  const media = Array.isArray(post.media) ? post.media : [];
  const content = String(post.content || "").trim();
  const links = Array.isArray(post.links) ? post.links.filter((l) => Boolean(String(l || "").trim())) : [];

  if (media.some((m) => m.kind === "video")) {
    return "video_post";
  }
  if ([...content].length > 800) {
    return "long_article";
  }
  if (media.some((m) => m.kind === "image")) {
    return "image_gallery";
  }
  if (links.length > 0 && [...content].length < 300) {
    return "link_share";
  }
  return "short_note";
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildTagMatcher(tag: string): RegExp {
  const escaped = escapeRegExp(tag);
  return new RegExp(`(^|[\\s,，。!！?？;；(（\\[])${escaped}(?=$|[\\s,，。!！?？;；)）\\]#])`, "gi");
}

export function extractTriggerAndVerbatim(
  content: string,
  triggerTags: string[],
  verbatimTags: string[],
  stripTriggerTags: boolean,
): TriggerAndVerbatimResult {
  const raw = String(content || "");
  const cleanTriggerTags = (triggerTags ?? []).map((t) => String(t || "").trim()).filter(Boolean);
  const cleanVerbatimTags = (verbatimTags ?? []).map((t) => String(t || "").trim()).filter(Boolean);

  let matchedTriggerTag: string | undefined;
  for (const tag of cleanTriggerTags) {
    const matcher = buildTagMatcher(tag);
    if (matcher.test(raw)) {
      matchedTriggerTag = tag;
      break;
    }
  }

  let verbatim = false;
  for (const tag of cleanVerbatimTags) {
    const matcher = buildTagMatcher(tag);
    if (matcher.test(raw)) {
      verbatim = true;
      break;
    }
  }

  let cleanContent = raw;
  if (stripTriggerTags) {
    for (const tag of [...cleanTriggerTags, ...cleanVerbatimTags]) {
      const matcher = buildTagMatcher(tag);
      cleanContent = cleanContent.replace(matcher, (_full, lead: string) => lead);
    }
    cleanContent = cleanContent
      .replace(/[ \t]{2,}/g, " ")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n[ \t]+/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  return {
    ...(matchedTriggerTag ? { matchedTriggerTag } : {}),
    verbatim,
    cleanContent,
  };
}

// ---------- 3. Fail-Closed Privacy & PII Gate ----------

export function evaluateInboundPrivacy(post: CanonicalInboundPost, rule: SyncRule): PrivacyEvaluationResult {
  const reasons: string[] = [];

  if (post.visibility !== "public") {
    reasons.push(`Fail-closed privacy gate: visibility "${post.visibility}" is not public.`);
  }

  const linksText = Array.isArray(post.links) ? post.links.filter(Boolean).join(" ") : "";
  const combinedText = [post.title ?? "", post.content ?? "", post.sourceUrl ?? "", linksText]
    .filter(Boolean)
    .join("\n");

  if (CN_MOBILE_REGEX.test(combinedText)) {
    reasons.push("Blocked PII: detected raw Chinese mobile phone number.");
  }

  for (const { label, regex } of SECRET_PATTERNS) {
    if (regex.test(combinedText)) {
      reasons.push(`Blocked secret material: matched ${label} pattern.`);
    }
  }

  const lowered = combinedText.toLowerCase();
  const excludeKeywords = Array.isArray(rule.excludeKeywords) ? rule.excludeKeywords : [];
  for (const rawKw of excludeKeywords) {
    const kw = String(rawKw || "").trim();
    if (!kw) continue;
    if (lowered.includes(kw.toLowerCase())) {
      reasons.push(`Blocked by excludeKeyword: "${kw}".`);
    }
  }

  return {
    allowed: reasons.length === 0,
    reasons,
  };
}

// ---------- 4. 3-Layer Echo & Infinite-Loop Firewall ----------

function collectPostMediaHashes(post: CanonicalInboundPost): string[] {
  const hashes = new Set<string>();
  for (const m of post.media ?? []) {
    if (m.md5?.trim()) hashes.add(m.md5.trim().toLowerCase());
    if (m.dHash?.trim()) hashes.add(m.dHash.trim().toLowerCase());
  }
  return [...hashes];
}

export function recordOutboundEcho(store: InboundSyncStore, input: RecordOutboundEchoInput): EchoLedgerEntry {
  const nowMs = input.nowMs ?? Date.now();
  const ttlHours =
    typeof input.ttlHours === "number" && Number.isFinite(input.ttlHours) && input.ttlHours > 0
      ? input.ttlHours
      : DEFAULT_ECHO_TTL_HOURS;

  const sourceHash = input.sourceHash?.trim() || (input.sourceText ? computeTextHash(input.sourceText) : "");
  const variantHashSet = new Set<string>();
  for (const vh of input.variantHashes ?? []) {
    const cleaned = String(vh || "").trim();
    if (cleaned) variantHashSet.add(cleaned);
  }
  for (const vt of input.variantTexts ?? []) {
    const cleaned = String(vt || "").trim();
    if (cleaned) variantHashSet.add(computeTextHash(cleaned));
  }

  const mediaHashSet = new Set<string>();
  for (const mh of input.mediaHashes ?? []) {
    const cleaned = String(mh || "")
      .trim()
      .toLowerCase();
    if (cleaned) mediaHashSet.add(cleaned);
  }

  const canonicalId =
    input.canonicalId?.trim() ||
    computeCanonicalPostId(
      input.platform,
      input.nativeWorkId?.trim() || randomBytes(6).toString("hex"),
      sourceHash || [...variantHashSet][0] || "",
    );

  const entry: EchoLedgerEntry = {
    canonicalId,
    hop: input.hop,
    platform: input.platform,
    ...(input.nativeWorkId?.trim() ? { nativeWorkId: input.nativeWorkId.trim() } : {}),
    sourceHash,
    variantHashes: [...variantHashSet],
    mediaHashes: [...mediaHashSet],
    recordedAt: new Date(nowMs).toISOString(),
    sourceClient: input.sourceClient,
    expiresAt: new Date(nowMs + ttlHours * 3_600_000).toISOString(),
  };

  const pruned = (store.echoLedger ?? []).filter((e) => {
    const exp = Date.parse(e.expiresAt);
    return Number.isFinite(exp) && exp > nowMs;
  });
  pruned.push(entry);
  store.echoLedger = pruned.slice(-MAX_ECHO_LEDGER_ENTRIES);
  return entry;
}

export function checkEchoSuppression(
  store: InboundSyncStore,
  post: CanonicalInboundPost,
  nowMs = Date.now(),
): EchoSuppressionResult {
  // Layer (a): Max hop guard
  const syncHop = post.metadata?.syncHop;
  if (typeof syncHop === "number" && Number.isFinite(syncHop) && syncHop >= 1) {
    return {
      suppressed: true,
      reason: "max_hop_exceeded",
    };
  }

  const activeLedger = (store.echoLedger ?? []).filter((e) => {
    const exp = Date.parse(e.expiresAt);
    return Number.isFinite(exp) && exp > nowMs;
  });
  if (activeLedger.length === 0) {
    return { suppressed: false };
  }

  const postPlatformNorm = normalizePlatformIdentity(post.originPlatform);
  const postNativeId = String(post.originNativeId || "").trim();

  // Layer (b): Native work ID match for same platform
  if (postNativeId) {
    for (const entry of activeLedger) {
      if (
        entry.nativeWorkId &&
        entry.nativeWorkId === postNativeId &&
        normalizePlatformIdentity(entry.platform) === postPlatformNorm
      ) {
        return {
          suppressed: true,
          reason: "echo_native_work_id_match",
          matchedCanonicalId: entry.canonicalId,
        };
      }
    }
  }

  // Layer (c): Source hash match against ANY entry's sourceHash or variantHashes[] (catches cross-language echoes)
  const candidateHashes = new Set<string>();
  if (post.content?.trim()) {
    candidateHashes.add(computeTextHash(post.content));
  }
  if (post.title?.trim()) {
    candidateHashes.add(computeTextHash(`${post.title}\n${post.content || ""}`));
  }

  if (candidateHashes.size > 0) {
    for (const entry of activeLedger) {
      if (entry.sourceHash && candidateHashes.has(entry.sourceHash)) {
        return {
          suppressed: true,
          reason: "echo_source_hash_match",
          matchedCanonicalId: entry.canonicalId,
        };
      }
      for (const vh of entry.variantHashes ?? []) {
        if (vh && candidateHashes.has(vh)) {
          return {
            suppressed: true,
            reason: "echo_variant_hash_match",
            matchedCanonicalId: entry.canonicalId,
          };
        }
      }
    }
  }

  // Layer (d): Media hash overlap (non-empty md5 / dHash)
  const postMediaHashes = collectPostMediaHashes(post);
  if (postMediaHashes.length > 0) {
    for (const entry of activeLedger) {
      if (!entry.mediaHashes?.length) continue;
      const entryMediaSet = new Set(entry.mediaHashes.map((h) => h.toLowerCase()));
      for (const mh of postMediaHashes) {
        if (entryMediaSet.has(mh)) {
          return {
            suppressed: true,
            reason: "echo_media_hash_match",
            matchedCanonicalId: entry.canonicalId,
          };
        }
      }
    }
  }

  return { suppressed: false };
}

// ---------- 5. 3-Lane Target Planner ----------

function platformMatchesList(platform: string, list: string[]): boolean {
  if (!Array.isArray(list) || list.length === 0) return false;
  const upper = platform.trim().toUpperCase();
  const norm = normalizePlatformIdentity(platform);
  return list.some((entry) => {
    const clean = String(entry || "").trim();
    if (!clean) return false;
    return clean.toUpperCase() === upper || normalizePlatformIdentity(clean) === norm;
  });
}

function isSamePlatformAsOrigin(targetPlatform: string, originPlatform: string): boolean {
  const targetTrim = String(targetPlatform || "").trim();
  const originTrim = String(originPlatform || "").trim();
  if (!targetTrim || !originTrim) return false;
  if (targetTrim.toUpperCase() === originTrim.toUpperCase()) return true;
  const targetCore = resolveCoreChannelId(targetTrim);
  const originCore = resolveCoreChannelId(originTrim);
  if (targetCore && originCore && targetCore === originCore) return true;
  return false;
}

function deriveShortTitle(title: string | undefined, content: string, maxChars: number): string {
  const base = (title || "").trim() || (content.split(/\r?\n/).find((l) => l.trim().length > 0) || "").trim();
  const chars = [...base];
  if (chars.length <= maxChars) return base;
  return chars.slice(0, maxChars).join("").trim();
}

function trimToXLimit(content: string, maxChars = 280): string {
  const trimmed = content.trim();
  const chars = [...trimmed];
  if (chars.length <= maxChars) return trimmed;
  const sliced = chars.slice(0, maxChars - 1).join("");
  const lastBreak = Math.max(
    sliced.lastIndexOf("\n"),
    sliced.lastIndexOf("。"),
    sliced.lastIndexOf(". "),
    sliced.lastIndexOf(" "),
  );
  if (lastBreak > Math.floor(maxChars * 0.6)) {
    return `${sliced.slice(0, lastBreak).trim()}…`;
  }
  return `${sliced.trim()}…`;
}

function isOfficialApiConfiguredForPlatform(platform: string, configured?: ReadonlySet<string> | string[]): boolean {
  if (!configured) return false;
  const items = Array.isArray(configured) ? configured : [...configured];
  return platformMatchesList(platform, items);
}

export async function prepareTargetsForPost(
  post: CanonicalInboundPost,
  cleanContent: string,
  contentShape: ContentShape,
  verbatim: boolean,
  rule: SyncRule,
  opts?: PrepareTargetsOptions,
): Promise<PreparedTargetDispatch[]> {
  const nowMs = opts?.nowMs ?? Date.now();
  const seenTargets = new Set<string>();
  const eligibleTargets: string[] = [];

  for (const rawTarget of rule.targetPlatforms ?? []) {
    const target = String(rawTarget || "").trim();
    if (!target) continue;
    const upper = target.toUpperCase();
    if (seenTargets.has(upper)) continue;
    if (isSamePlatformAsOrigin(target, post.originPlatform)) continue;
    seenTargets.add(upper);
    eligibleTargets.push(target);
  }

  if (eligibleTargets.length === 0) {
    return [];
  }

  const contentKind: "dynamic" | "article" | "video" =
    contentShape === "video_post" ? "video" : contentShape === "long_article" ? "article" : "dynamic";

  const stripTagSet = new Set<string>();
  if (rule.stripTriggerTags) {
    for (const t of [...(rule.triggerTags ?? []), ...(rule.verbatimTags ?? [])]) {
      const norm = String(t || "")
        .replace(/^#+/, "")
        .trim()
        .toLowerCase();
      if (norm) stripTagSet.add(norm);
    }
  }
  const sourceHasLiteralRaw = /(?:^|[\s,，。!！?？;；(（[])#?raw(?=$|[\s,，。!！?？;；)）\]#])/i.test(
    `${post.title ?? ""}\n${post.content ?? ""}`,
  );
  const sanitizeTags = (rawTags: string[] | undefined): string[] => [
    ...new Set(
      (rawTags ?? [])
        .map((t) =>
          String(t || "")
            .replace(/^#+/, "")
            .trim(),
        )
        .filter((tag) => {
          if (!tag) return false;
          if (!rule.stripTriggerTags) return true;
          const lower = tag.toLowerCase();
          if (stripTagSet.has(lower)) return false;
          if (lower === "raw" && !sourceHasLiteralRaw) return false;
          return true;
        }),
    ),
  ];

  const baseTags = sanitizeTags(post.rawTags);

  let aiVariants: Record<string, { title?: string; content?: string; tags?: string[] }> | null = null;
  if (!verbatim && opts?.useAi !== false && loadLlmConfig()) {
    try {
      const aiRes = await repurposeWithAI({
        mode: "adapt",
        title: post.title,
        content: cleanContent,
        tags: baseTags,
        platforms: eligibleTargets,
        kind: contentKind,
        groupId: rule.brandVoiceGroupId,
      });
      aiVariants = aiRes.variants;
    } catch {
      aiVariants = null;
    }
  }
  const minGapMs = Math.max(1, rule.minGapMinutes || 5) * 60_000;
  let impromptuIndex = 0;

  const prepared: PreparedTargetDispatch[] = [];

  for (const platform of eligibleTargets) {
    const upper = platform.toUpperCase();
    const core = resolveCoreChannelId(platform);

    // 1) Lane assignment
    let lane: SyncLane;
    let recommendedMode: PreparedTargetDispatch["recommendedMode"];
    let scheduledAt: string | undefined;

    if (
      platformMatchesList(platform, rule.digestPlatforms) ||
      (DIGEST_SHORT_NOTE_PLATFORMS.has(upper) && contentShape === "short_note")
    ) {
      lane = "digest_material";
      recommendedMode = "digest_material";
    } else if (
      platformMatchesList(platform, rule.draftOnlyPlatforms) ||
      (DRAFT_LONG_ARTICLE_PLATFORMS.has(upper) && contentShape === "long_article")
    ) {
      lane = "draft_only";
      recommendedMode = "draft_first";
    } else if (core && OPTIMAL_WINDOW_CHANNELS.has(core)) {
      lane = "optimal_slot";
      recommendedMode = "publish";
      const win = findNextOptimalWindowMs({
        platform,
        contentType: contentKind,
        fromMs: nowMs,
        occupiedMs: opts?.occupiedMsByPlatform?.[platform],
        minIntervalMs: minGapMs,
      });
      scheduledAt = win.date;
    } else {
      lane = "impromptu_fast";
      recommendedMode = "publish";
      scheduledAt = new Date(nowMs + impromptuIndex * minGapMs).toISOString();
      impromptuIndex += 1;
    }

    // 2) Adaptation (verbatim preserves cleanContent 100% verbatim)
    const aiVar = aiVariants?.[platform];
    let adaptedTitle: string;
    let adaptedContent: string;
    let adaptedTags: string[];

    if (verbatim) {
      adaptedContent = cleanContent;
      adaptedTitle =
        upper === "DYNAMIC_REDNOTE" || upper === "VIDEO_REDNOTE"
          ? deriveShortTitle(post.title, cleanContent, 20)
          : (post.title || "").trim();
      adaptedTags = [...baseTags];
    } else {
      adaptedTitle = (aiVar?.title ?? post.title ?? "").trim();
      adaptedContent = (aiVar?.content ?? cleanContent).trim();
      const aiTags = aiVar?.tags;
      adaptedTags = Array.isArray(aiTags) && aiTags.length > 0 ? sanitizeTags(aiTags) : [...baseTags];

      if (upper === "DYNAMIC_REDNOTE" || upper === "VIDEO_REDNOTE") {
        adaptedTitle = deriveShortTitle(adaptedTitle, adaptedContent, 20);
      } else if (upper === "DYNAMIC_X") {
        adaptedContent = trimToXLimit(adaptedContent, 280);
      }
    }

    // 3) Compliance lint for strict-audit platforms
    let complianceVerdict: PreparedTargetDispatch["complianceVerdict"] = "pass";
    let complianceFindings: string[] = [];
    if (normalizeStrictAuditPlatform(platform)) {
      const lintRes = lintStrictAuditPost({
        platform,
        title: adaptedTitle,
        content: adaptedContent,
        tags: adaptedTags,
        externalUrls: post.links,
        nowMs,
      });
      complianceVerdict = lintRes.verdict;
      complianceFindings = lintRes.findings.map((f) => f.message);
      if (lintRes.verdict === "block" && recommendedMode === "publish") {
        recommendedMode = "draft_first";
      }
    }

    // 4) Hybrid Ban Protection check (Meta / LinkedIn official API enforcement)
    let blockedReason: string | undefined;
    let selected = true;
    const routeDecision = routePublishExecution({
      platform,
      title: adaptedTitle,
      content: adaptedContent,
      hasMedia: (post.media?.length ?? 0) > 0,
      scheduledAtMs: scheduledAt ? Date.parse(scheduledAt) : undefined,
      nowMs,
      officialApiConfigured: isOfficialApiConfiguredForPlatform(platform, opts?.officialApiConfiguredPlatforms),
      wechatMpConfigured: opts?.wechatMpConfigured,
    });
    if (routeDecision.strategy === "blocked_requires_official_api") {
      blockedReason = routeDecision.message || routeDecision.reason;
      recommendedMode = "draft_first";
      selected = false;
    }

    const variantHash = computeTextHash(adaptedTitle ? `${adaptedTitle}\n${adaptedContent}` : adaptedContent);

    prepared.push({
      platform,
      lane,
      title: adaptedTitle,
      content: adaptedContent,
      tags: adaptedTags,
      variantHash,
      complianceVerdict,
      complianceFindings,
      recommendedMode,
      ...(scheduledAt ? { scheduledAt } : {}),
      ...(blockedReason ? { blockedReason } : {}),
      selected,
    });
  }

  return prepared;
}

// ---------- 6. Main Orchestrator Class ----------

function isActionableInboxStatus(status: SyncInboxItemStatus): boolean {
  return status === "pending_review" || status === "grace_waiting";
}

function extractQueuedJobIds(res: unknown): string[] {
  const ids: string[] = [];
  if (typeof res === "string") {
    const trimmed = res.trim();
    if (trimmed) ids.push(trimmed);
    return ids;
  }
  if (!res || typeof res !== "object") {
    return ids;
  }
  const obj = res as { jobId?: unknown; id?: unknown; jobs?: unknown };
  if (Array.isArray(obj.jobs)) {
    for (const entry of obj.jobs) {
      if (typeof entry === "string" && entry.trim()) {
        ids.push(entry.trim());
      } else if (entry && typeof entry === "object") {
        const jobObj = entry as { id?: unknown; jobId?: unknown };
        const candidate =
          typeof jobObj.id === "string"
            ? jobObj.id.trim()
            : typeof jobObj.jobId === "string"
              ? jobObj.jobId.trim()
              : "";
        if (candidate) ids.push(candidate);
      }
    }
  }
  if (ids.length === 0) {
    const single = typeof obj.jobId === "string" ? obj.jobId.trim() : typeof obj.id === "string" ? obj.id.trim() : "";
    if (single) ids.push(single);
  }
  return ids;
}

export class InboundSyncOrchestrator {
  private readonly enqueueFn?: InboundEnqueueFn;
  private readonly nowFn: () => number;
  private readonly createMaterialPackFn: typeof createMaterialPack;
  private readonly officialApiConfiguredPlatforms?: ReadonlySet<string> | string[];
  private readonly wechatMpConfigured?: boolean;
  private readonly getOfficialApiConfiguredPlatforms?: () =>
    | Promise<ReadonlySet<string> | string[]>
    | ReadonlySet<string>
    | string[];
  private readonly getWeChatMpConfigured?: () => Promise<boolean> | boolean;
  private graceTickInFlight = false;
  private readonly approveInFlightIds = new Set<string>();

  constructor(opts?: InboundSyncOrchestratorOptions) {
    this.enqueueFn = opts?.enqueueFn;
    this.nowFn = opts?.nowFn ?? (() => Date.now());
    this.createMaterialPackFn = opts?.createMaterialPackFn ?? createMaterialPack;
    this.officialApiConfiguredPlatforms = opts?.officialApiConfiguredPlatforms;
    this.wechatMpConfigured = opts?.wechatMpConfigured;
    this.getOfficialApiConfiguredPlatforms = opts?.getOfficialApiConfiguredPlatforms;
    this.getWeChatMpConfigured = opts?.getWeChatMpConfigured;
  }

  private nowMs(): number {
    return this.nowFn();
  }

  private appendAudit(
    store: InboundSyncStore,
    entry: Omit<InboundAuditEntry, "id" | "at">,
    nowMs = this.nowMs(),
  ): InboundAuditEntry {
    const full: InboundAuditEntry = {
      id: makeId("aud"),
      at: new Date(nowMs).toISOString(),
      ...entry,
    };
    store.audit.push(full);
    if (store.audit.length > MAX_AUDIT_ENTRIES) {
      store.audit = store.audit.slice(-MAX_AUDIT_ENTRIES);
    }
    return full;
  }

  getStatus(): InboundSyncStatusSummary {
    const store = loadInboundSyncStore();
    const pendingInboxCount = store.inbox.filter((i) => i.status === "pending_review").length;
    const graceWaitingCount = store.inbox.filter((i) => i.status === "grace_waiting").length;
    return {
      globalEnabled: store.globalEnabled,
      passiveBrowserCaptureEnabled: store.passiveBrowserCaptureEnabled,
      stats: { ...store.stats },
      pendingInboxCount,
      graceWaitingCount,
      rulesCount: store.rules.length,
      sourceStates: { ...store.sourceStates },
      updatedAt: store.updatedAt,
    };
  }

  updateConfig(patch: { globalEnabled?: boolean; passiveBrowserCaptureEnabled?: boolean }): InboundSyncStatusSummary {
    const store = loadInboundSyncStore();
    if (typeof patch.globalEnabled === "boolean") {
      store.globalEnabled = patch.globalEnabled;
    }
    if (typeof patch.passiveBrowserCaptureEnabled === "boolean") {
      store.passiveBrowserCaptureEnabled = patch.passiveBrowserCaptureEnabled;
    }
    saveInboundSyncStore(store);
    return this.getStatus();
  }

  listRules(): SyncRule[] {
    return loadInboundSyncStore().rules;
  }

  upsertRule(partialRule: Partial<SyncRule> & { id?: string }): SyncRule {
    const store = loadInboundSyncStore();
    const nowIso = new Date(this.nowMs()).toISOString();
    const targetId = partialRule.id?.trim();
    const existingIdx = targetId ? store.rules.findIndex((r) => r.id === targetId) : -1;

    if (existingIdx >= 0) {
      const existing = store.rules[existingIdx];
      const updated: SyncRule = {
        ...existing,
        ...partialRule,
        id: existing.id,
        createdAt: existing.createdAt,
        updatedAt: nowIso,
      };
      store.rules[existingIdx] = updated;
      saveInboundSyncStore(store);
      return updated;
    }

    const created: SyncRule = {
      id: targetId || makeId("rule"),
      name: partialRule.name?.trim() || "Custom Inbound Sync Rule",
      enabled: partialRule.enabled ?? false,
      sourceKind: partialRule.sourceKind ?? "webhook_push",
      ...(partialRule.sourcePlatform ? { sourcePlatform: partialRule.sourcePlatform } : {}),
      ...(partialRule.sourceConfig ? { sourceConfig: partialRule.sourceConfig } : {}),
      targetPlatforms: Array.isArray(partialRule.targetPlatforms) ? [...partialRule.targetPlatforms] : [],
      deliveryMode: partialRule.deliveryMode ?? "inbox_review",
      triggerTags: Array.isArray(partialRule.triggerTags) ? [...partialRule.triggerTags] : ["#同步", "#sync"],
      stripTriggerTags: partialRule.stripTriggerTags ?? true,
      verbatimTags: Array.isArray(partialRule.verbatimTags) ? [...partialRule.verbatimTags] : ["#原文", "#verbatim"],
      verbatimDefault: partialRule.verbatimDefault ?? false,
      graceWindowMinutes:
        typeof partialRule.graceWindowMinutes === "number" && Number.isFinite(partialRule.graceWindowMinutes)
          ? Math.max(1, partialRule.graceWindowMinutes)
          : 15,
      minGapMinutes:
        typeof partialRule.minGapMinutes === "number" && Number.isFinite(partialRule.minGapMinutes)
          ? Math.max(1, partialRule.minGapMinutes)
          : 10,
      digestPlatforms: Array.isArray(partialRule.digestPlatforms) ? [...partialRule.digestPlatforms] : [],
      draftOnlyPlatforms: Array.isArray(partialRule.draftOnlyPlatforms) ? [...partialRule.draftOnlyPlatforms] : [],
      excludeKeywords: Array.isArray(partialRule.excludeKeywords) ? [...partialRule.excludeKeywords] : [],
      ...(partialRule.brandVoiceGroupId ? { brandVoiceGroupId: partialRule.brandVoiceGroupId } : {}),
      allowMediaPassThrough: partialRule.allowMediaPassThrough ?? true,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    store.rules.push(created);
    saveInboundSyncStore(store);
    return created;
  }

  deleteRule(ruleId: string): { deleted: boolean; id: string } {
    const store = loadInboundSyncStore();
    const idx = store.rules.findIndex((r) => r.id === ruleId);
    if (idx === -1) return { deleted: false, id: ruleId };
    store.rules.splice(idx, 1);
    saveInboundSyncStore(store);
    return { deleted: true, id: ruleId };
  }

  listInbox(filter?: {
    status?: SyncInboxItemStatus;
    sourceKind?: InboundSourceKind;
    limit?: number;
  }): SyncInboxItem[] {
    const store = loadInboundSyncStore();
    let items = store.inbox.filter((item) => {
      if (filter?.status && item.status !== filter.status) return false;
      if (filter?.sourceKind && item.sourceKind !== filter.sourceKind) return false;
      return true;
    });
    items = items.sort((a, b) => b.capturedAt.localeCompare(a.capturedAt));
    if (typeof filter?.limit === "number" && Number.isFinite(filter.limit) && filter.limit > 0) {
      return items.slice(0, Math.floor(filter.limit));
    }
    return items;
  }

  getInboxItem(id: string): SyncInboxItem | null {
    return loadInboundSyncStore().inbox.find((i) => i.id === id) ?? null;
  }

  listAudit(limit = 100): InboundAuditEntry[] {
    const store = loadInboundSyncStore();
    const sorted = [...store.audit].sort((a, b) => b.at.localeCompare(a.at));
    if (typeof limit === "number" && Number.isFinite(limit) && limit > 0) {
      return sorted.slice(0, Math.floor(limit));
    }
    return sorted;
  }

  async ingestPost(post: CanonicalInboundPost, opts?: IngestPostOptions): Promise<IngestDecisionResult> {
    const nowMs = this.nowMs();
    const nowIso = new Date(nowMs).toISOString();
    const store = loadInboundSyncStore();
    const rawSourceHash = computeTextHash(post.content || "");
    const canonicalId = computeCanonicalPostId(post.originPlatform, post.originNativeId, rawSourceHash);

    if (!store.globalEnabled && !opts?.forceBypassDisabled) {
      return {
        outcome: "ignored_disabled",
        canonicalId,
        reason: "Inbound auto-sync is globally disabled.",
      };
    }

    // Match rule (never mutate store.rules)
    let matchedRule: SyncRule | undefined;
    if (opts?.ruleId) {
      const byId = store.rules.find((r) => r.id === opts.ruleId);
      if (byId && (byId.enabled || opts.forceBypassDisabled)) {
        matchedRule = byId;
      }
    } else {
      matchedRule = store.rules.find((r) => {
        if (!r.enabled) return false;
        if (r.sourceKind !== post.sourceKind) return false;
        if (
          r.sourcePlatform &&
          normalizePlatformIdentity(r.sourcePlatform) !== normalizePlatformIdentity(post.originPlatform)
        ) {
          return false;
        }
        return true;
      });
      if (!matchedRule && opts?.forceBypassDisabled) {
        matchedRule = store.rules.find((r) => {
          if (r.sourceKind !== post.sourceKind) return false;
          if (
            r.sourcePlatform &&
            normalizePlatformIdentity(r.sourcePlatform) !== normalizePlatformIdentity(post.originPlatform)
          ) {
            return false;
          }
          return true;
        });
      }
      if (
        !matchedRule &&
        opts?.ruleOverride &&
        (opts.forceBypassDisabled ||
          (Array.isArray(opts.ruleOverride.targetPlatforms) && opts.ruleOverride.targetPlatforms.length > 0))
      ) {
        matchedRule = {
          id: "rule_adhoc_override",
          name: `Ad-hoc ${post.sourceKind}`,
          enabled: true,
          sourceKind: post.sourceKind,
          targetPlatforms: [],
          deliveryMode: "inbox_review",
          triggerTags: ["#同步", "#sync"],
          stripTriggerTags: true,
          verbatimTags: ["#原文", "#verbatim"],
          verbatimDefault: false,
          graceWindowMinutes: 15,
          minGapMinutes: 10,
          digestPlatforms: [],
          draftOnlyPlatforms: [],
          excludeKeywords: [],
          allowMediaPassThrough: true,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
      }
    }

    if (!matchedRule) {
      return {
        outcome: "ignored_no_rule",
        canonicalId,
        reason: `No enabled sync rule matches sourceKind "${post.sourceKind}".`,
      };
    }

    // Apply optional in-memory ruleOverride without mutating or persisting store.rules
    const effectiveRule: SyncRule = opts?.ruleOverride
      ? {
          ...matchedRule,
          ...(opts.ruleOverride.targetPlatforms !== undefined
            ? { targetPlatforms: [...opts.ruleOverride.targetPlatforms] }
            : {}),
          ...(opts.ruleOverride.deliveryMode !== undefined ? { deliveryMode: opts.ruleOverride.deliveryMode } : {}),
          ...(opts.ruleOverride.verbatimDefault !== undefined
            ? { verbatimDefault: opts.ruleOverride.verbatimDefault }
            : {}),
          ...(opts.ruleOverride.triggerTags !== undefined ? { triggerTags: [...opts.ruleOverride.triggerTags] } : {}),
          ...(opts.ruleOverride.stripTriggerTags !== undefined
            ? { stripTriggerTags: opts.ruleOverride.stripTriggerTags }
            : {}),
          ...(opts.ruleOverride.digestPlatforms !== undefined
            ? { digestPlatforms: [...opts.ruleOverride.digestPlatforms] }
            : {}),
          ...(opts.ruleOverride.draftOnlyPlatforms !== undefined
            ? { draftOnlyPlatforms: [...opts.ruleOverride.draftOnlyPlatforms] }
            : {}),
        }
      : matchedRule;

    // 1) 3-layer echo & loop suppression
    const echoCheck = checkEchoSuppression(store, post, nowMs);
    if (echoCheck.suppressed) {
      store.stats.suppressedEcho += 1;
      this.appendAudit(
        store,
        {
          action: "suppressed_echo",
          sourceKind: post.sourceKind,
          originPlatform: post.originPlatform,
          originNativeId: post.originNativeId,
          canonicalId: echoCheck.matchedCanonicalId || canonicalId,
          summary: `Suppressed echo (${echoCheck.reason || "echo_detected"}).`,
        },
        nowMs,
      );
      saveInboundSyncStore(store);
      return {
        outcome: "suppressed_echo",
        canonicalId: echoCheck.matchedCanonicalId || canonicalId,
        reason: echoCheck.reason,
      };
    }

    // 2) Fail-closed privacy & PII gate
    const privacy = evaluateInboundPrivacy(post, effectiveRule);
    if (!privacy.allowed) {
      store.stats.blockedPrivacy += 1;
      this.appendAudit(
        store,
        {
          action: "blocked_privacy",
          sourceKind: post.sourceKind,
          originPlatform: post.originPlatform,
          originNativeId: post.originNativeId,
          canonicalId,
          summary: privacy.reasons.join(" | "),
        },
        nowMs,
      );
      saveInboundSyncStore(store);
      return {
        outcome: "blocked_privacy",
        canonicalId,
        reason: privacy.reasons.join("; "),
      };
    }

    // 3) Trigger & verbatim tag extraction
    const extracted = extractTriggerAndVerbatim(
      post.content,
      effectiveRule.triggerTags,
      effectiveRule.verbatimTags,
      effectiveRule.stripTriggerTags,
    );
    if (effectiveRule.deliveryMode === "tag_triggered" && !extracted.matchedTriggerTag) {
      store.stats.ignoredNoTag += 1;
      this.appendAudit(
        store,
        {
          action: "ignored_no_tag",
          sourceKind: post.sourceKind,
          originPlatform: post.originPlatform,
          originNativeId: post.originNativeId,
          canonicalId,
          summary: `Ignored post without required trigger tags (${effectiveRule.triggerTags.join(", ")}).`,
        },
        nowMs,
      );
      saveInboundSyncStore(store);
      return {
        outcome: "ignored_no_trigger_tag",
        canonicalId,
        reason: "Post did not contain any required trigger tag.",
      };
    }

    const verbatim = effectiveRule.verbatimDefault || extracted.verbatim;
    const contentShape = classifyContentShape(post);

    // Resolve live official API & WeChat MP capabilities (fail closed on resolver error)
    let officialApiConfiguredPlatforms = this.officialApiConfiguredPlatforms;
    if (this.getOfficialApiConfiguredPlatforms) {
      try {
        officialApiConfiguredPlatforms = await this.getOfficialApiConfiguredPlatforms();
      } catch {
        officialApiConfiguredPlatforms = [];
      }
    }
    let wechatMpConfigured = this.wechatMpConfigured;
    if (this.getWeChatMpConfigured) {
      try {
        wechatMpConfigured = Boolean(await this.getWeChatMpConfigured());
      } catch {
        wechatMpConfigured = false;
      }
    }

    // 4) Prepare targets across 3 lanes
    const targets = await prepareTargetsForPost(post, extracted.cleanContent, contentShape, verbatim, effectiveRule, {
      useAi: opts?.useAi,
      nowMs,
      officialApiConfiguredPlatforms,
      wechatMpConfigured,
    });

    // Re-load store after async target preparation to avoid clobbering concurrent mutations
    const freshStore = loadInboundSyncStore();

    // 5) Record hop: 0 echo ledger entry with clean sourceHash + raw sourceHash + all target variantHashes & content hashes
    const cleanSourceHash = extracted.cleanContent.trim() ? computeTextHash(extracted.cleanContent) : "";
    const ledgerVariantHashes: string[] = [];
    if (rawSourceHash) ledgerVariantHashes.push(rawSourceHash);
    for (const t of targets) {
      if (t.variantHash) ledgerVariantHashes.push(t.variantHash);
      if (t.content?.trim()) ledgerVariantHashes.push(computeTextHash(t.content));
    }

    recordOutboundEcho(freshStore, {
      canonicalId,
      hop: 0,
      platform: post.originPlatform,
      nativeWorkId: post.originNativeId,
      sourceHash: cleanSourceHash || rawSourceHash,
      variantHashes: ledgerVariantHashes,
      mediaHashes: collectPostMediaHashes(post),
      sourceClient: post.sourceKind,
      nowMs,
    });

    const initialStatus: SyncInboxItemStatus =
      effectiveRule.deliveryMode === "grace_auto" ? "grace_waiting" : "pending_review";
    const graceReleaseAt =
      effectiveRule.deliveryMode === "grace_auto"
        ? new Date(nowMs + Math.max(1, effectiveRule.graceWindowMinutes) * 60_000).toISOString()
        : undefined;

    const item: SyncInboxItem = {
      id: makeId("inb"),
      canonicalId,
      ruleId: effectiveRule.id,
      ruleName: effectiveRule.name,
      status: initialStatus,
      hop: 0,
      originPlatform: post.originPlatform,
      sourceKind: post.sourceKind,
      originNativeId: post.originNativeId,
      createdAt: post.createdAt || nowIso,
      capturedAt: post.capturedAt || nowIso,
      updatedAt: nowIso,
      ...(graceReleaseAt ? { graceReleaseAt } : {}),
      title: (post.title || "").trim(),
      content: post.content,
      cleanContent: extracted.cleanContent,
      links: [...(post.links ?? [])],
      media: [...(post.media ?? [])],
      ...(post.sourceUrl ? { sourceUrl: post.sourceUrl } : {}),
      contentShape,
      verbatim,
      ...(extracted.matchedTriggerTag ? { triggerTagMatched: extracted.matchedTriggerTag } : {}),
      privacyVerdict: "allow",
      privacyReasons: [],
      targets,
    };

    freshStore.inbox.push(item);
    if (freshStore.inbox.length > MAX_INBOX_ENTRIES) {
      freshStore.inbox = freshStore.inbox.slice(-MAX_INBOX_ENTRIES);
    }
    freshStore.stats.captured += 1;
    this.appendAudit(
      freshStore,
      {
        action: "captured",
        sourceKind: post.sourceKind,
        originPlatform: post.originPlatform,
        originNativeId: post.originNativeId,
        canonicalId,
        inboxItemId: item.id,
        summary: `Captured via "${effectiveRule.name}" (${effectiveRule.deliveryMode}, ${targets.length} targets).`,
      },
      nowMs,
    );
    saveInboundSyncStore(freshStore);

    if (effectiveRule.deliveryMode === "grace_auto") {
      return {
        outcome: "scheduled_grace",
        canonicalId,
        item,
      };
    }

    if (effectiveRule.deliveryMode === "tag_triggered") {
      const approved = await this.approveInboxItem(item.id, {
        note: `Auto-dispatched via trigger tag ${extracted.matchedTriggerTag ?? ""}`.trim(),
      });
      return {
        outcome: "dispatched_immediately",
        canonicalId,
        item: approved.item,
        queuedJobIds: approved.queuedJobIds,
        ...(approved.materialPackId ? { materialPackId: approved.materialPackId } : {}),
      };
    }

    return {
      outcome: "enqueued_inbox",
      canonicalId,
      item,
    };
  }

  async approveInboxItem(id: string, opts?: ApproveInboxItemOptions): Promise<ApproveInboxItemResult> {
    const nowMs = this.nowMs();
    const nowIso = new Date(nowMs).toISOString();
    const store = loadInboundSyncStore();
    const item = store.inbox.find((i) => i.id === id);
    if (!item) {
      throw new Error(`INBOX_ITEM_NOT_FOUND: Inbox item "${id}" does not exist.`);
    }

    if (!isActionableInboxStatus(item.status)) {
      const alreadyDispatched = item.status === "queued" || item.status === "digested";
      return {
        item,
        queuedJobIds: alreadyDispatched ? [...(item.queuedJobIds ?? [])] : [],
        ...(alreadyDispatched && item.materialPackId ? { materialPackId: item.materialPackId } : {}),
        alreadyProcessed: true,
        ...(alreadyDispatched ? {} : { rejectedReason: `INBOX_ITEM_NOT_ACTIONABLE:${item.status}` }),
      };
    }

    if (this.approveInFlightIds.has(id)) {
      return {
        item,
        queuedJobIds: [...(item.queuedJobIds ?? [])],
        ...(item.materialPackId ? { materialPackId: item.materialPackId } : {}),
        alreadyProcessed: true,
        rejectedReason: "INBOX_ITEM_APPROVAL_IN_FLIGHT",
      };
    }

    this.approveInFlightIds.add(id);
    try {
      const selectedSet = opts?.selectedPlatforms
        ? new Set(opts.selectedPlatforms.map((p) => p.trim().toUpperCase()))
        : null;

      // Apply platform selection & title/content overrides onto working targets snapshot
      const updatedTargets = item.targets.map((rawTarget) => {
        const target = { ...rawTarget };
        if (selectedSet) {
          target.selected = selectedSet.has(target.platform.toUpperCase()) && !target.blockedReason;
        }
        const override = opts?.overrides?.[target.platform];
        if (override) {
          if (typeof override.title === "string") target.title = override.title;
          if (typeof override.content === "string") target.content = override.content;
          target.variantHash = computeTextHash(target.title ? `${target.title}\n${target.content}` : target.content);
        }
        return target;
      });

      const mediaPaths = item.media.map((m) => m.localPath).filter((p): p is string => Boolean(p?.trim()));
      const mediaUrls = item.media.map((m) => m.url).filter((u): u is string => Boolean(u?.trim()));
      const mediaHashes = item.media.flatMap((m) => [m.md5, m.dHash]).filter((h): h is string => Boolean(h?.trim()));

      const activeTargets = updatedTargets.filter((t) => t.selected && !t.blockedReason);
      const dispatchTargets = activeTargets.filter((t) => t.lane !== "digest_material");
      const digestTargets = activeTargets.filter((t) => t.lane === "digest_material");

      const queuedJobIds: string[] = [];
      const pendingEchoInputs: RecordOutboundEchoInput[] = [];

      for (const target of dispatchTargets) {
        const lineage: SyncLineageMeta = {
          canonicalId: item.canonicalId,
          originPlatform: item.originPlatform,
          originNativeId: item.originNativeId,
          sourceKind: item.sourceKind,
          hop: 1,
          inboxItemId: item.id,
          ruleId: item.ruleId,
        };

        if (this.enqueueFn) {
          const res = await this.enqueueFn({
            platform: target.platform,
            title: target.title,
            content: target.content,
            tags: target.tags,
            mediaPaths,
            mediaUrls,
            ...(target.scheduledAt ? { scheduledAt: target.scheduledAt } : {}),
            mode: target.recommendedMode === "draft_first" ? "draft_first" : "publish",
            priority: "impromptu",
            syncLineage: lineage,
          });
          for (const jid of extractQueuedJobIds(res)) {
            if (!queuedJobIds.includes(jid)) queuedJobIds.push(jid);
          }
        } else {
          queuedJobIds.push(makeId("syncjob"));
        }

        const variantHashes: string[] = [];
        if (target.variantHash) variantHashes.push(target.variantHash);
        if (target.content?.trim()) variantHashes.push(computeTextHash(target.content));
        if (item.content?.trim()) variantHashes.push(computeTextHash(item.content));

        pendingEchoInputs.push({
          canonicalId: item.canonicalId,
          hop: 1,
          platform: target.platform,
          sourceHash: computeTextHash(item.cleanContent || item.content),
          variantHashes,
          mediaHashes,
          sourceClient: "inbound_sync_orchestrator",
          nowMs,
        });
      }

      let materialPackId: string | undefined;
      if (digestTargets.length > 0) {
        const pack = this.createMaterialPackFn({
          title: item.title || deriveShortTitle(item.title, item.cleanContent, 60) || "Inbound Sync Digest",
          content: item.cleanContent || item.content,
          tags: [...new Set(digestTargets.flatMap((t) => t.tags))],
          contentType:
            item.contentShape === "video_post" ? "video" : item.contentShape === "long_article" ? "article" : "dynamic",
          mediaPaths,
          targetPlatforms: digestTargets.map((t) => t.platform),
        });
        materialPackId = pack.id;
      }

      // Reload latest store after async enqueueFn calls to avoid clobbering concurrent mutations
      const freshStore = loadInboundSyncStore();
      const freshItem = freshStore.inbox.find((i) => i.id === id) ?? item;
      freshItem.targets = updatedTargets;

      for (const echoInput of pendingEchoInputs) {
        recordOutboundEcho(freshStore, echoInput);
      }

      if (materialPackId) {
        freshStore.stats.digested += 1;
      }
      if (dispatchTargets.length > 0) {
        freshStore.stats.dispatched += dispatchTargets.length;
      }

      freshItem.status = dispatchTargets.length > 0 ? "queued" : materialPackId ? "digested" : "queued";
      freshItem.queuedJobIds = queuedJobIds;
      if (materialPackId) freshItem.materialPackId = materialPackId;
      if (opts?.note) freshItem.decisionNote = opts.note;
      freshItem.updatedAt = nowIso;

      this.appendAudit(
        freshStore,
        {
          action: opts?.auditAction ?? "approved",
          sourceKind: freshItem.sourceKind,
          originPlatform: freshItem.originPlatform,
          originNativeId: freshItem.originNativeId,
          canonicalId: freshItem.canonicalId,
          inboxItemId: freshItem.id,
          summary: `Dispatched ${dispatchTargets.length} target(s)${materialPackId ? ` + digested into ${materialPackId}` : ""}.`,
        },
        nowMs,
      );

      saveInboundSyncStore(freshStore);
      return {
        item: freshItem,
        queuedJobIds,
        ...(materialPackId ? { materialPackId } : {}),
      };
    } finally {
      this.approveInFlightIds.delete(id);
    }
  }

  digestInboxItem(
    id: string,
    note?: string,
  ): { item: SyncInboxItem; materialPackId: string; alreadyProcessed?: boolean; rejectedReason?: string } {
    const nowMs = this.nowMs();
    const nowIso = new Date(nowMs).toISOString();
    const store = loadInboundSyncStore();
    const item = store.inbox.find((i) => i.id === id);
    if (!item) {
      throw new Error(`INBOX_ITEM_NOT_FOUND: Inbox item "${id}" does not exist.`);
    }
    if (!isActionableInboxStatus(item.status)) {
      return {
        item,
        materialPackId: item.materialPackId ?? "",
        alreadyProcessed: true,
        ...(item.status !== "digested" ? { rejectedReason: `INBOX_ITEM_NOT_ACTIONABLE:${item.status}` } : {}),
      };
    }

    const mediaPaths = item.media.map((m) => m.localPath).filter((p): p is string => Boolean(p?.trim()));
    const pack = this.createMaterialPackFn({
      title: item.title || deriveShortTitle(item.title, item.cleanContent, 60) || "Inbound Sync Digest",
      content: item.cleanContent || item.content,
      tags: [...new Set(item.targets.flatMap((t) => t.tags))],
      contentType:
        item.contentShape === "video_post" ? "video" : item.contentShape === "long_article" ? "article" : "dynamic",
      mediaPaths,
      targetPlatforms: item.targets.map((t) => t.platform),
    });

    item.status = "digested";
    item.materialPackId = pack.id;
    if (note) item.decisionNote = note;
    item.updatedAt = nowIso;
    store.stats.digested += 1;

    this.appendAudit(
      store,
      {
        action: "digested",
        sourceKind: item.sourceKind,
        originPlatform: item.originPlatform,
        originNativeId: item.originNativeId,
        canonicalId: item.canonicalId,
        inboxItemId: item.id,
        summary: `Saved inbox item to Material Library pack ${pack.id}.`,
      },
      nowMs,
    );

    saveInboundSyncStore(store);
    return { item, materialPackId: pack.id };
  }

  rejectInboxItem(id: string, note?: string): SyncInboxItem {
    const nowMs = this.nowMs();
    const store = loadInboundSyncStore();
    const item = store.inbox.find((i) => i.id === id);
    if (!item) {
      throw new Error(`INBOX_ITEM_NOT_FOUND: Inbox item "${id}" does not exist.`);
    }
    if (!isActionableInboxStatus(item.status)) {
      return item;
    }
    item.status = "rejected";
    if (note) item.decisionNote = note;
    item.updatedAt = new Date(nowMs).toISOString();

    this.appendAudit(
      store,
      {
        action: "rejected",
        sourceKind: item.sourceKind,
        originPlatform: item.originPlatform,
        originNativeId: item.originNativeId,
        canonicalId: item.canonicalId,
        inboxItemId: item.id,
        summary: note ? `Rejected: ${note}` : "Rejected by user.",
      },
      nowMs,
    );

    saveInboundSyncStore(store);
    return item;
  }

  cancelGraceItem(id: string, note?: string): SyncInboxItem {
    const nowMs = this.nowMs();
    const store = loadInboundSyncStore();
    const item = store.inbox.find((i) => i.id === id);
    if (!item) {
      throw new Error(`INBOX_ITEM_NOT_FOUND: Inbox item "${id}" does not exist.`);
    }
    if (!isActionableInboxStatus(item.status)) {
      return item;
    }
    item.status = "cancelled";
    if (note) item.decisionNote = note;
    item.updatedAt = new Date(nowMs).toISOString();
    store.stats.cancelled += 1;

    this.appendAudit(
      store,
      {
        action: "cancelled",
        sourceKind: item.sourceKind,
        originPlatform: item.originPlatform,
        originNativeId: item.originNativeId,
        canonicalId: item.canonicalId,
        inboxItemId: item.id,
        summary: note ? `Cancelled grace item: ${note}` : "Cancelled during grace window.",
      },
      nowMs,
    );

    saveInboundSyncStore(store);
    return item;
  }

  cancelByOriginNativeId(originPlatform: string, originNativeId: string): { cancelledIds: string[]; count: number } {
    const nowMs = this.nowMs();
    const nowIso = new Date(nowMs).toISOString();
    const store = loadInboundSyncStore();
    const targetPlatformNorm = normalizePlatformIdentity(originPlatform);
    const targetNativeId = String(originNativeId || "").trim();
    const cancelledIds: string[] = [];

    for (const item of store.inbox) {
      if (item.status !== "pending_review" && item.status !== "grace_waiting") continue;
      if (item.originNativeId !== targetNativeId) continue;
      if (normalizePlatformIdentity(item.originPlatform) !== targetPlatformNorm) continue;

      item.status = "cancelled";
      item.decisionNote = "Auto-cancelled because source post was deleted during review/grace window.";
      item.updatedAt = nowIso;
      store.stats.cancelled += 1;
      cancelledIds.push(item.id);

      this.appendAudit(
        store,
        {
          action: "source_deleted_cancel",
          sourceKind: item.sourceKind,
          originPlatform: item.originPlatform,
          originNativeId: item.originNativeId,
          canonicalId: item.canonicalId,
          inboxItemId: item.id,
          summary: "Auto-cancelled pending/grace item after source post deletion.",
        },
        nowMs,
      );
    }

    if (cancelledIds.length > 0) {
      saveInboundSyncStore(store);
    }

    return { cancelledIds, count: cancelledIds.length };
  }

  async tickGraceItems(
    nowMs = this.nowMs(),
  ): Promise<{ releasedIds: string[]; count: number; results: ApproveInboxItemResult[] }> {
    if (this.graceTickInFlight) {
      return { releasedIds: [], count: 0, results: [] };
    }
    this.graceTickInFlight = true;
    try {
      const store = loadInboundSyncStore();
      const dueIds = store.inbox
        .filter(
          (item) =>
            item.status === "grace_waiting" &&
            typeof item.graceReleaseAt === "string" &&
            Date.parse(item.graceReleaseAt) <= nowMs,
        )
        .map((item) => item.id);

      const releasedIds: string[] = [];
      const results: ApproveInboxItemResult[] = [];
      for (const id of dueIds) {
        const res = await this.approveInboxItem(id, {
          note: "Auto-released after grace window elapsed.",
          auditAction: "grace_released",
        });
        if (!res.alreadyProcessed) {
          releasedIds.push(id);
          results.push(res);
        }
      }

      return { releasedIds, count: releasedIds.length, results };
    } finally {
      this.graceTickInFlight = false;
    }
  }

  recordExternalPublishEcho(input: {
    canonicalId?: string;
    hop?: 0 | 1;
    platform: string;
    nativeWorkId?: string;
    sourceText?: string;
    sourceHash?: string;
    variantTexts?: string[];
    variantHashes?: string[];
    mediaHashes?: string[];
    sourceClient?: string;
    ttlHours?: number;
  }): EchoLedgerEntry {
    const store = loadInboundSyncStore();
    const entry = recordOutboundEcho(store, {
      ...input,
      hop: input.hop ?? 1,
      sourceClient: input.sourceClient || "postpilot_scheduler",
      nowMs: this.nowMs(),
    });
    saveInboundSyncStore(store);
    return entry;
  }

  getSourceState(sourceKey: string): InboundSourceState | null {
    const store = loadInboundSyncStore();
    return store.sourceStates[sourceKey] ?? null;
  }

  updateSourceState(
    sourceKey: string,
    patch: Partial<InboundSourceState> & { sourceKind?: InboundSourceKind },
  ): InboundSourceState {
    const store = loadInboundSyncStore();
    const existing = store.sourceStates[sourceKey];
    const next: InboundSourceState = {
      ...(existing ?? {}),
      ...patch,
      sourceKind: patch.sourceKind ?? existing?.sourceKind ?? "webhook_push",
      sourceKey,
      enabled: patch.enabled ?? existing?.enabled ?? false,
      itemsCaptured: patch.itemsCaptured ?? existing?.itemsCaptured ?? 0,
    };
    store.sourceStates[sourceKey] = next;
    saveInboundSyncStore(store);
    return next;
  }

  buildIosShortcutBlueprint(opts?: { localOrigin?: string; cloudOrigin?: string }): IosShortcutBlueprint {
    const defaultLocalOrigin = `${LOCAL_BRIDGE_PROTOCOL}//${LOCAL_BRIDGE_HOST}`;
    const localOrigin = (opts?.localOrigin || defaultLocalOrigin).replace(/\/+$/, "");
    const cloudOrigin = (
      opts?.cloudOrigin ||
      process.env.POSTPILOT_CLOUD_ORIGIN?.trim() ||
      "<YOUR_POSTPILOT_CLOUD_ORIGIN>"
    ).replace(/\/+$/, "");
    const localEndpointUrl = `${localOrigin}/v1/ingest/capture`;
    const cloudEndpointUrl = `${cloudOrigin}/v1/ingest/capture`;
    const endpointUrl = cloudEndpointUrl;

    return {
      schema: "postpilot.ios-shortcut/v1",
      endpointUrl,
      localEndpointUrl,
      cloudEndpointUrl,
      method: "POST",
      authHeader: "Authorization: Bearer <YOUR_POSTPILOT_TOKEN>",
      sampleBody: {
        originPlatform: "wechat_moments",
        sourceKind: "webhook_push",
        content: "Shortcut input text #同步",
        visibility: "public",
        tags: ["同步"],
        imageUrls: [],
        sourceUrl: "",
      },
      stepsZh: [
        "1. 在 iPhone「快捷指令」App 中新建快捷指令，并开启「在共享表单中显示」（接收文本、URL、图像）。",
        "2. 添加「获取 URL 内容」动作，方法选择 POST：iPhone 在外网/移动网络下默认填写 cloudEndpointUrl（endpointUrl），若仅在局域网或 Tailscale 内网使用可改填 localEndpointUrl。",
        "3. 在请求头中添加 Authorization: Bearer <YOUR_POSTPILOT_TOKEN>（从 PostPilot 设置页复制你的个人令牌，切勿明文分享）。",
        "4. 请求体选择 JSON，按 sampleBody 传入 content、visibility（必须显式为 public）及可选 tags/imageUrls。",
        "5. 发布朋友圈或任意图文时，点击共享 -> 运行该快捷指令即可一键进入 PostPilot 收件箱或自动同步。",
      ],
      stepsEn: [
        "1. Create a new Shortcut in the iOS Shortcuts app and enable 'Show in Share Sheet' (accepting Text, URLs, and Images).",
        "2. Add a 'Get Contents of URL' action with method POST: use cloudEndpointUrl (endpointUrl) when your iPhone is outside your LAN, or localEndpointUrl when connected over Tailscale/LAN.",
        "3. Add header Authorization: Bearer <YOUR_POSTPILOT_TOKEN> (paste your personal token from PostPilot Settings; never hardcode or share it).",
        "4. Set Request Body to JSON matching sampleBody with content, explicit visibility ('public'), and optional tags/imageUrls.",
        "5. Share any post from WeChat or mobile apps to this Shortcut to capture it into your PostPilot Inbound Sync Inbox.",
      ],
    };
  }
}
