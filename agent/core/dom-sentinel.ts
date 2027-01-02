/**
 * DOM Evolution Sentinel & Fast-Match Engine (`postpilot.dom-sentinel/v1`).
 *
 * Piggybacks zero-overhead, PII-free UI landmark snapshots from real content publishes
 * to detect platform DOM upgrades BEFORE adapters break (`signature_shifted`), diagnose
 * hard failures immediately (`drifted_broken`), and rank stable replacement selectors
 * while rejecting brittle hashed CSS classes.
 *
 * Strictly anti-ban safe: NEVER opens hidden browsers, NEVER stores post content,
 * user credentials, query strings, or hash tokens.
 */
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { resolvePostPilotHome } from "../engines/wechat-mp.js";
import { BASELINE_PLATFORM_RECIPES } from "../recipes/catalog.js";
import type { PlatformDomRecipe } from "../recipes/schema.js";
import { TOP_18_CORE_CHANNELS, resolveCoreChannelId } from "./top18-channels.js";

export type DomSentinelHealthStatus = "healthy" | "signature_shifted" | "drifted_broken" | "stale_unverified";
export type FastMatchRole = "upload_file" | "fill_title" | "fill_content" | "click_submit";
export type FastMatchBasis = "data-testid" | "aria-label" | "name" | "placeholder" | "custom-element" | "role-text";

export interface DomLandmarkItem {
  tag: string;
  dataTestId?: string;
  ariaLabel?: string;
  role?: string;
  name?: string;
  placeholder?: string;
  accept?: string;
  text?: string;
  disabled?: boolean;
  inShadow?: boolean;
  isCustomElement?: boolean;
}

export interface DomSentinelOutcome {
  prepared?: boolean;
  published?: boolean;
  reason?: string;
}

export interface DomSentinelPublishSnapshot {
  platform: string;
  capturedAt: string;
  urlOriginPath: string;
  outcome: DomSentinelOutcome;
  autoPublish: boolean;
  customElements: string[];
  fileInputs: DomLandmarkItem[];
  editors: DomLandmarkItem[];
  submitButtons: DomLandmarkItem[];
  dialogCount: number;
  domSignature?: string;
}

export interface FastMatchCandidate {
  role: FastMatchRole;
  selector: string;
  stabilityScore: number;
  basis: FastMatchBasis;
  existingRecipeMatch: boolean;
}

export interface DomSentinelHistoryEntry {
  capturedAt: string;
  status: DomSentinelHealthStatus;
  domSignature: string;
  reason?: string;
  urlOriginPath: string;
}

export interface PlatformDomSentinelRecord {
  platform: string;
  status: DomSentinelHealthStatus;
  lastObservedAt: string;
  lastConfirmedAt: string | null;
  goldenSignature: string | null;
  latestSignature: string | null;
  consecutiveDriftSignals: number;
  adapterFiles: string[];
  recipeId?: string;
  latestSnapshot?: DomSentinelPublishSnapshot;
  fastMatchCandidates: FastMatchCandidate[];
  history: DomSentinelHistoryEntry[];
}

export interface DomSentinelStore {
  schema: "postpilot.dom-sentinel/v1";
  updatedAt: string;
  platforms: Record<string, PlatformDomSentinelRecord>;
}

export interface FastMatchStepPatch {
  stepId?: string;
  op: FastMatchRole;
  currentSelectors: string[];
  suggestedSelectors: FastMatchCandidate[];
}

export interface FastMatchPatchPlan {
  platform: string;
  status: DomSentinelHealthStatus;
  recipeId?: string;
  targetFiles: string[];
  hotSignEligible: boolean;
  recommendedStepPatches: FastMatchStepPatch[];
  acceptanceCommands: string[];
  markdownSummary: string;
}

export interface DomSentinelBoardRow {
  platform: string;
  coreChannelId: string | null;
  status: DomSentinelHealthStatus;
  lastObservedAt: string | null;
  lastConfirmedAt: string | null;
  goldenSignature: string | null;
  latestSignature: string | null;
  consecutiveDriftSignals: number;
  driftBreakerPaused: boolean;
  driftBreakerReason?: string;
  recentQueueFailures7d: number;
  adapterFiles: string[];
  recipeId?: string;
  fastMatchCount: number;
}

export interface DomSentinelStatusBoard {
  schema: "postpilot.dom-sentinel/v1";
  generatedAt: string;
  summary: {
    total: number;
    healthy: number;
    signatureShifted: number;
    driftedBroken: number;
    staleUnverified: number;
  };
  platforms: DomSentinelBoardRow[];
}

const STORE_FILENAME = "dom-sentinel.json";
const MAX_HISTORY = 30;
const DAY_MS = 24 * 60 * 60_000;

const DRIFT_FAILURE_REASONS = new Set([
  "composer_not_found",
  "publish_button_disabled",
  "submit_button_disabled",
  "publish_unconfirmed",
  "upload_failed",
  "validation_error",
  "upload_timeout",
  "media_required_missing",
  "selector_miss",
]);

const NON_DRIFT_USER_REASONS = new Set([
  "login_required",
  "captcha_required",
  "qr_required",
  "sms_required",
  "account_suspended",
  "account_restricted",
  "premium_required",
  "rate_limited",
  "daily_quota_reached",
  "schedule_quota_reached",
  "description_too_long",
  "no_native_schedule_saved_draft",
]);

const HASHED_CLASS_RE = /(?:\bcss-[a-z0-9]{4,}\b|\b_[a-z0-9]+_[a-z0-9]{4,}\b|\b[a-z]{1,3}[A-Z][a-z0-9]{5,}\b)/;

function trunc(raw: unknown, maxLen: number): string {
  return typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, maxLen) : "";
}

function escapeAttrValue(val: string): string {
  return val.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function domSentinelStorePath(): string {
  return join(resolvePostPilotHome(), STORE_FILENAME);
}

/**
 * Strips query parameters and hash fragments so session tokens, draft IDs, or OAuth
 * nonces never leak into telemetry snapshots.
 */
export function sanitizeUrlOriginPath(rawUrl: string): string {
  const input = String(rawUrl || "").trim();
  if (!input) return "";
  try {
    const parsed = new URL(input);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return `${parsed.protocol}//${parsed.hostname || "unknown"}${parsed.pathname || "/"}`;
    }
    return `${parsed.origin}${parsed.pathname || "/"}`;
  } catch {
    return input.split("?")[0]?.split("#")[0]?.slice(0, 200) || "";
  }
}

function normalizeLandmarkItem(raw: Partial<DomLandmarkItem>): DomLandmarkItem {
  const tag = trunc(raw.tag, 48).toLowerCase() || "unknown";
  const out: DomLandmarkItem = { tag };
  const dataTestId = trunc(raw.dataTestId, 80);
  const ariaLabel = trunc(raw.ariaLabel, 80);
  const role = trunc(raw.role, 40);
  const name = trunc(raw.name, 60);
  const placeholder = trunc(raw.placeholder, 80);
  const accept = trunc(raw.accept, 100);
  const text = trunc(raw.text, 40);
  if (dataTestId && !HASHED_CLASS_RE.test(dataTestId)) out.dataTestId = dataTestId;
  if (ariaLabel) out.ariaLabel = ariaLabel;
  if (role) out.role = role;
  if (name && !HASHED_CLASS_RE.test(name)) out.name = name;
  if (placeholder) out.placeholder = placeholder;
  if (accept) out.accept = accept;
  if (text) out.text = text;
  if (typeof raw.disabled === "boolean") out.disabled = raw.disabled;
  if (raw.inShadow === true) out.inShadow = true;
  if (raw.isCustomElement === true || tag.includes("-")) out.isCustomElement = true;
  return out;
}

export function normalizeDomSentinelSnapshot(input: DomSentinelPublishSnapshot): DomSentinelPublishSnapshot {
  const safeUrl = sanitizeUrlOriginPath(input.urlOriginPath || "");
  const customElements = Array.from(
    new Set(
      (Array.isArray(input.customElements) ? input.customElements : [])
        .map((t) => trunc(t, 64).toLowerCase())
        .filter((t) => t.includes("-") && /^[a-z0-9-]+$/.test(t)),
    ),
  )
    .sort()
    .slice(0, 25);
  const fileInputs = (Array.isArray(input.fileInputs) ? input.fileInputs : []).slice(0, 8).map(normalizeLandmarkItem);
  const editors = (Array.isArray(input.editors) ? input.editors : []).slice(0, 12).map(normalizeLandmarkItem);
  const submitButtons = (Array.isArray(input.submitButtons) ? input.submitButtons : [])
    .slice(0, 15)
    .map(normalizeLandmarkItem);

  const normalized: DomSentinelPublishSnapshot = {
    platform: trunc(input.platform, 64).toUpperCase(),
    capturedAt:
      typeof input.capturedAt === "string" && input.capturedAt.trim()
        ? input.capturedAt.trim()
        : new Date().toISOString(),
    urlOriginPath: safeUrl,
    outcome: {
      ...(typeof input.outcome?.prepared === "boolean" ? { prepared: input.outcome.prepared } : {}),
      ...(typeof input.outcome?.published === "boolean" ? { published: input.outcome.published } : {}),
      ...(trunc(input.outcome?.reason, 80) ? { reason: trunc(input.outcome?.reason, 80) } : {}),
    },
    autoPublish: Boolean(input.autoPublish),
    customElements,
    fileInputs,
    editors,
    submitButtons,
    dialogCount:
      typeof input.dialogCount === "number" && Number.isFinite(input.dialogCount)
        ? Math.max(0, Math.min(20, Math.round(input.dialogCount)))
        : 0,
  };
  normalized.domSignature = computeDomSignature(normalized);
  return normalized;
}

function stableDescriptor(item: DomLandmarkItem): string {
  const parts = [
    item.tag,
    item.dataTestId ? `tid=${item.dataTestId}` : "",
    item.ariaLabel ? `aria=${item.ariaLabel}` : "",
    item.role ? `role=${item.role}` : "",
    item.name ? `name=${item.name}` : "",
    item.placeholder ? `ph=${item.placeholder}` : "",
    item.accept ? `acc=${item.accept}` : "",
    item.text ? `txt=${item.text}` : "",
    item.inShadow ? "shadow" : "",
  ].filter(Boolean);
  return parts.join("|");
}

/**
 * Deterministic 16-hex SHA-256 signature over normalized, order-independent UI landmarks.
 */
export function computeDomSignature(snapshot: DomSentinelPublishSnapshot): string {
  const payload = {
    platform: snapshot.platform,
    path: sanitizeUrlOriginPath(snapshot.urlOriginPath),
    customElements: [...snapshot.customElements].sort(),
    fileInputs: snapshot.fileInputs.map(stableDescriptor).sort(),
    editors: snapshot.editors.map(stableDescriptor).sort(),
    submitButtons: snapshot.submitButtons.map(stableDescriptor).sort(),
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16);
}

function findRecipeForPlatform(platform: string): PlatformDomRecipe | undefined {
  const upper = platform.toUpperCase();
  const exact = BASELINE_PLATFORM_RECIPES.find((r) => r.platformId.toUpperCase() === upper);
  if (exact) return exact;
  const channelId = resolveCoreChannelId(upper);
  if (!channelId) return undefined;
  const core = TOP_18_CORE_CHANNELS.find((c) => c.id === channelId);
  if (!core) return undefined;
  return (
    BASELINE_PLATFORM_RECIPES.find((r) => r.platformId === core.canonicalPlatformId) ??
    core.legacyPlatformKeys
      .map((k) => BASELINE_PLATFORM_RECIPES.find((r) => r.platformId === k))
      .find((r): r is PlatformDomRecipe => Boolean(r))
  );
}

function resolveAdapterFiles(platform: string): string[] {
  const channelId = resolveCoreChannelId(platform);
  if (!channelId) return [];
  const core = TOP_18_CORE_CHANNELS.find((c) => c.id === channelId);
  return core ? [...core.adapterFiles] : [];
}

function collectRecipeSelectors(recipe?: PlatformDomRecipe): Set<string> {
  const set = new Set<string>();
  if (!recipe) return set;
  for (const step of recipe.steps) {
    if ("selectors" in step && Array.isArray(step.selectors)) {
      for (const s of step.selectors) set.add(s.trim());
    }
  }
  return set;
}

function inferEditorRole(item: DomLandmarkItem): FastMatchRole {
  const hint = `${item.placeholder || ""} ${item.ariaLabel || ""} ${item.name || ""}`.toLowerCase();
  if (/title|标题|headline/.test(hint)) return "fill_title";
  return "fill_content";
}

function pushCandidate(
  out: FastMatchCandidate[],
  seen: Set<string>,
  recipeSelectors: Set<string>,
  role: FastMatchRole,
  selector: string,
  stabilityScore: number,
  basis: FastMatchBasis,
): void {
  const clean = selector.trim();
  if (!clean || HASHED_CLASS_RE.test(clean)) return;
  const key = `${role}:${clean}`;
  if (seen.has(key)) return;
  seen.add(key);
  out.push({
    role,
    selector: clean,
    stabilityScore,
    basis,
    existingRecipeMatch: recipeSelectors.has(clean),
  });
}

function deriveCandidatesFromItem(
  out: FastMatchCandidate[],
  seen: Set<string>,
  recipeSelectors: Set<string>,
  item: DomLandmarkItem,
  role: FastMatchRole,
): void {
  const tag = item.tag || "*";
  if (item.dataTestId) {
    pushCandidate(
      out,
      seen,
      recipeSelectors,
      role,
      `${tag}[data-testid="${escapeAttrValue(item.dataTestId)}"]`,
      95,
      "data-testid",
    );
  }
  if (item.ariaLabel) {
    pushCandidate(
      out,
      seen,
      recipeSelectors,
      role,
      `${tag}[aria-label="${escapeAttrValue(item.ariaLabel)}"]`,
      85,
      "aria-label",
    );
  }
  if (role === "upload_file" && item.accept) {
    const firstAccept = item.accept.split(",")[0]?.trim() || "";
    if (firstAccept) {
      const token = firstAccept.includes("video") ? "video" : firstAccept.includes("image") ? "image" : firstAccept;
      pushCandidate(
        out,
        seen,
        recipeSelectors,
        role,
        `input[type="file"][accept*="${escapeAttrValue(token)}"]`,
        80,
        "name",
      );
    }
  }
  if (item.name) {
    pushCandidate(out, seen, recipeSelectors, role, `${tag}[name="${escapeAttrValue(item.name)}"]`, 80, "name");
  }
  if (item.placeholder) {
    pushCandidate(
      out,
      seen,
      recipeSelectors,
      role,
      `${tag}[placeholder="${escapeAttrValue(item.placeholder)}"]`,
      75,
      "placeholder",
    );
  }
  if (item.isCustomElement && tag.includes("-")) {
    pushCandidate(out, seen, recipeSelectors, role, tag, 70, "custom-element");
  }
  if (role === "click_submit" && item.text && item.role) {
    pushCandidate(
      out,
      seen,
      recipeSelectors,
      role,
      `[role="${escapeAttrValue(item.role)}"]:has-text("${escapeAttrValue(item.text)}")`,
      65,
      "role-text",
    );
  }
}

/**
 * Generates ranked, stability-first selector candidates while rejecting hashed CSS classes.
 */
export function rankStableSelectors(
  snapshot: DomSentinelPublishSnapshot,
  recipe?: PlatformDomRecipe,
): FastMatchCandidate[] {
  const recipeSelectors = collectRecipeSelectors(recipe);
  const candidates: FastMatchCandidate[] = [];
  const seen = new Set<string>();

  for (const item of snapshot.fileInputs) {
    deriveCandidatesFromItem(candidates, seen, recipeSelectors, item, "upload_file");
  }
  for (const item of snapshot.editors) {
    deriveCandidatesFromItem(candidates, seen, recipeSelectors, item, inferEditorRole(item));
  }
  for (const item of snapshot.submitButtons) {
    deriveCandidatesFromItem(candidates, seen, recipeSelectors, item, "click_submit");
  }
  for (const ce of snapshot.customElements) {
    if (/composer|editor|submit|upload|title/i.test(ce)) {
      const role: FastMatchRole = /upload|media/i.test(ce)
        ? "upload_file"
        : /submit/i.test(ce)
          ? "click_submit"
          : /title/i.test(ce)
            ? "fill_title"
            : "fill_content";
      pushCandidate(candidates, seen, recipeSelectors, role, ce, 70, "custom-element");
    }
  }

  return candidates.sort((a, b) => {
    if (b.stabilityScore !== a.stabilityScore) return b.stabilityScore - a.stabilityScore;
    if (a.existingRecipeMatch !== b.existingRecipeMatch) return a.existingRecipeMatch ? 1 : -1;
    return a.selector.localeCompare(b.selector);
  });
}

export async function readDomSentinelStore(): Promise<DomSentinelStore> {
  try {
    const raw = JSON.parse(await readFile(domSentinelStorePath(), "utf8")) as Partial<DomSentinelStore>;
    return {
      schema: "postpilot.dom-sentinel/v1",
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
      platforms:
        raw.platforms && typeof raw.platforms === "object" && !Array.isArray(raw.platforms) ? raw.platforms : {},
    };
  } catch {
    return {
      schema: "postpilot.dom-sentinel/v1",
      updatedAt: new Date().toISOString(),
      platforms: {},
    };
  }
}

async function persistDomSentinelStore(store: DomSentinelStore): Promise<DomSentinelStore> {
  const home = resolvePostPilotHome();
  await mkdir(home, { recursive: true, mode: 0o700 });
  const target = domSentinelStorePath();
  const tmp = `${target}.tmp.${process.pid}.${Date.now()}`;
  const payload: DomSentinelStore = {
    schema: "postpilot.dom-sentinel/v1",
    updatedAt: new Date().toISOString(),
    platforms: store.platforms,
  };
  await writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, target);
  await chmod(target, 0o600).catch(() => undefined);
  return payload;
}

export async function ingestDomSentinelSnapshot(
  rawSnapshot: DomSentinelPublishSnapshot,
  options?: { nowMs?: number },
): Promise<{
  record: PlatformDomSentinelRecord;
  fastMatchCandidates: FastMatchCandidate[];
  store: DomSentinelStore;
}> {
  const snapshot = normalizeDomSentinelSnapshot(rawSnapshot);
  const sig = snapshot.domSignature || computeDomSignature(snapshot);
  const platform = snapshot.platform;
  if (!platform) throw new Error("DOM_SENTINEL_PLATFORM_REQUIRED");

  const recipe = findRecipeForPlatform(platform);
  const adapterFiles = resolveAdapterFiles(platform);
  const candidates = rankStableSelectors(snapshot, recipe);
  const store = await readDomSentinelStore();
  const prev = store.platforms[platform];
  const reason = (snapshot.outcome.reason || "").trim().toLowerCase();
  const observedAt = snapshot.capturedAt || new Date(options?.nowMs ?? Date.now()).toISOString();

  const isNonDriftUserStop = NON_DRIFT_USER_REASONS.has(reason);
  const isDriftFailure =
    !isNonDriftUserStop &&
    (snapshot.outcome.prepared === false ||
      (snapshot.autoPublish && snapshot.outcome.published === false && DRIFT_FAILURE_REASONS.has(reason)) ||
      DRIFT_FAILURE_REASONS.has(reason));
  const isConfirmedSuccess =
    snapshot.outcome.published === true ||
    (!snapshot.autoPublish && snapshot.outcome.prepared === true && !isDriftFailure && !isNonDriftUserStop);

  let status: DomSentinelHealthStatus = prev?.status ?? "stale_unverified";
  let goldenSignature = prev?.goldenSignature ?? null;
  let lastConfirmedAt = prev?.lastConfirmedAt ?? null;
  let consecutiveDriftSignals = prev?.consecutiveDriftSignals ?? 0;

  if (isNonDriftUserStop && !isDriftFailure) {
    // Preserve prior DOM health when stopped by login, captcha, rate limit, or user quota.
    status = prev?.status ?? "stale_unverified";
  } else if (isDriftFailure) {
    status = "drifted_broken";
    consecutiveDriftSignals += 1;
  } else if (isConfirmedSuccess) {
    lastConfirmedAt = observedAt;
    if (!goldenSignature) {
      goldenSignature = sig;
      status = "healthy";
      consecutiveDriftSignals = 0;
    } else if (sig !== goldenSignature) {
      // Early warning BEFORE breakage: publish still succeeded, but DOM structure evolved.
      status = "signature_shifted";
    } else {
      status = "healthy";
      consecutiveDriftSignals = 0;
    }
  }

  const historyEntry: DomSentinelHistoryEntry = {
    capturedAt: observedAt,
    status,
    domSignature: sig,
    ...(reason ? { reason } : {}),
    urlOriginPath: snapshot.urlOriginPath,
  };
  const nextHistory = [...(prev?.history ?? []), historyEntry].slice(-MAX_HISTORY);

  const record: PlatformDomSentinelRecord = {
    platform,
    status,
    lastObservedAt: observedAt,
    lastConfirmedAt,
    goldenSignature,
    latestSignature: sig,
    consecutiveDriftSignals,
    adapterFiles,
    ...(recipe ? { recipeId: recipe.platformId } : prev?.recipeId ? { recipeId: prev.recipeId } : {}),
    latestSnapshot: snapshot,
    fastMatchCandidates: candidates,
    history: nextHistory,
  };

  store.platforms[platform] = record;
  const saved = await persistDomSentinelStore(store);
  return { record, fastMatchCandidates: candidates, store: saved };
}

export async function promoteGoldenBaseline(platformInput: string): Promise<PlatformDomSentinelRecord | null> {
  const platform = String(platformInput || "")
    .trim()
    .toUpperCase();
  const store = await readDomSentinelStore();
  const prev = store.platforms[platform];
  if (!prev || !prev.latestSignature) return null;
  const next: PlatformDomSentinelRecord = {
    ...prev,
    goldenSignature: prev.latestSignature,
    status: "healthy",
    consecutiveDriftSignals: 0,
    lastConfirmedAt: prev.lastObservedAt,
  };
  store.platforms[platform] = next;
  await persistDomSentinelStore(store);
  return next;
}

export function buildFastMatchPatchPlan(
  platform: string,
  record?: PlatformDomSentinelRecord | null,
): FastMatchPatchPlan {
  const upper = platform.toUpperCase();
  const recipe = findRecipeForPlatform(upper);
  const adapterFiles = record?.adapterFiles?.length ? record.adapterFiles : resolveAdapterFiles(upper);
  const targetFiles = Array.from(
    new Set([
      ...adapterFiles,
      ...(recipe ? ["agent/recipes/catalog.ts", "apps/studio/src/dom_recipes.signed.json"] : []),
    ]),
  );
  const candidates = record?.fastMatchCandidates ?? [];
  const roles: FastMatchRole[] = ["upload_file", "fill_title", "fill_content", "click_submit"];
  const recommendedStepPatches: FastMatchStepPatch[] = [];

  for (const role of roles) {
    const matched = candidates.filter((c) => c.role === role).slice(0, 4);
    if (matched.length === 0) continue;
    const step = recipe?.steps.find((s) => {
      if (role === "upload_file") return s.op === "upload_file";
      if (role === "fill_title") return s.op === "fill_text" && s.field === "title";
      if (role === "fill_content") return s.op === "fill_text" && s.field === "content";
      return s.op === "click_submit";
    });
    const currentSelectors = step && "selectors" in step ? [...step.selectors] : [];
    recommendedStepPatches.push({
      ...(step ? { stepId: step.id } : {}),
      op: role,
      currentSelectors,
      suggestedSelectors: matched,
    });
  }

  const lines = [
    `### Fast-Match Plan: ${upper} (${record?.status ?? "stale_unverified"})`,
    `- Golden vs Latest Signature: \`${record?.goldenSignature ?? "none"}\` -> \`${record?.latestSignature ?? "none"}\``,
    `- Target Files: ${targetFiles.map((f) => `\`${f}\``).join(", ") || "none"}`,
    `- Hot-Sign Eligible: ${recipe ? "yes (Ed25519)" : "no (adapter-only)"}`,
  ];
  for (const patch of recommendedStepPatches) {
    const newOnes = patch.suggestedSelectors
      .filter((s) => !s.existingRecipeMatch)
      .map((s) => `\`${s.selector}\` (${s.stabilityScore})`);
    lines.push(`- **${patch.op}** (${patch.stepId ?? "adapter"}): ${newOnes.join(", ") || "matches current recipe"}`);
  }

  return {
    platform: upper,
    status: record?.status ?? "stale_unverified",
    ...(recipe ? { recipeId: recipe.platformId } : {}),
    targetFiles,
    hotSignEligible: Boolean(recipe),
    recommendedStepPatches,
    acceptanceCommands: [
      "pnpm agent:build",
      "node scripts/verify-top18-dom-health.mjs",
      "node scripts/verify-dom-sentinel.mjs",
      "node scripts/verify-adapter-confirmations.mjs",
    ],
    markdownSummary: lines.join("\n"),
  };
}

export function buildDomSentinelStatusBoard(input?: {
  store?: DomSentinelStore;
  driftBreakerSnapshot?: { platforms?: Record<string, { paused?: boolean; lastReason?: string | null }> };
  queueJobs?: Array<{
    platform?: string;
    status?: string;
    lastError?: string;
    reason?: string;
    updatedAt?: string;
    createdAt?: string;
  }>;
  staleDays?: number;
  nowMs?: number;
}): DomSentinelStatusBoard {
  const nowMs = input?.nowMs ?? Date.now();
  const staleMs = (input?.staleDays ?? 14) * DAY_MS;
  const sevenDaysAgo = nowMs - 7 * DAY_MS;
  const storePlatforms = input?.store?.platforms ?? {};
  const breakerMap = input?.driftBreakerSnapshot?.platforms ?? {};

  const queueFailuresByPlatform = new Map<string, number>();
  for (const job of input?.queueJobs ?? []) {
    const plat = String(job.platform || "").toUpperCase();
    if (!plat) continue;
    const isFail =
      job.status === "failed" ||
      (job.status === "paused_human_action" && DRIFT_FAILURE_REASONS.has(String(job.reason || "").toLowerCase()));
    if (!isFail) continue;
    const ts = Date.parse(job.updatedAt || job.createdAt || "");
    if (!Number.isFinite(ts) || ts >= sevenDaysAgo) {
      queueFailuresByPlatform.set(plat, (queueFailuresByPlatform.get(plat) ?? 0) + 1);
    }
  }

  const allPlatformIds = new Set<string>([
    ...TOP_18_CORE_CHANNELS.map((c) => c.canonicalPlatformId),
    ...Object.keys(storePlatforms),
    ...Object.keys(breakerMap),
  ]);

  const rows: DomSentinelBoardRow[] = [];
  for (const plat of Array.from(allPlatformIds).sort()) {
    const rec = storePlatforms[plat];
    const brk = breakerMap[plat];
    const breakerPaused = Boolean(brk?.paused);
    const recentFails = queueFailuresByPlatform.get(plat) ?? 0;
    const lastObsMs = rec?.lastObservedAt ? Date.parse(rec.lastObservedAt) : Number.NaN;
    const isStale = !rec || !Number.isFinite(lastObsMs) || nowMs - lastObsMs > staleMs;

    let status: DomSentinelHealthStatus = rec?.status ?? "stale_unverified";
    if (breakerPaused || rec?.status === "drifted_broken") status = "drifted_broken";
    else if (rec?.status === "signature_shifted") status = "signature_shifted";
    else if (isStale) status = "stale_unverified";

    rows.push({
      platform: plat,
      coreChannelId: resolveCoreChannelId(plat),
      status,
      lastObservedAt: rec?.lastObservedAt ?? null,
      lastConfirmedAt: rec?.lastConfirmedAt ?? null,
      goldenSignature: rec?.goldenSignature ?? null,
      latestSignature: rec?.latestSignature ?? null,
      consecutiveDriftSignals: rec?.consecutiveDriftSignals ?? 0,
      driftBreakerPaused: breakerPaused,
      ...(brk?.lastReason ? { driftBreakerReason: brk.lastReason } : {}),
      recentQueueFailures7d: recentFails,
      adapterFiles: rec?.adapterFiles?.length ? rec.adapterFiles : resolveAdapterFiles(plat),
      ...(rec?.recipeId ? { recipeId: rec.recipeId } : {}),
      fastMatchCount: rec?.fastMatchCandidates?.length ?? 0,
    });
  }

  const summary = {
    total: rows.length,
    healthy: rows.filter((r) => r.status === "healthy").length,
    signatureShifted: rows.filter((r) => r.status === "signature_shifted").length,
    driftedBroken: rows.filter((r) => r.status === "drifted_broken").length,
    staleUnverified: rows.filter((r) => r.status === "stale_unverified").length,
  };

  return {
    schema: "postpilot.dom-sentinel/v1",
    generatedAt: new Date(nowMs).toISOString(),
    summary,
    platforms: rows,
  };
}
