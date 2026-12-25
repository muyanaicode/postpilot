// Brand Voice Presets & Editable 90-Day Style Memory for PostPilot Agent Hub.
// Persists atomically in <POSTPILOT_HOME>/brand-voice.json (0600).
// Integrates with PostPilot's brand/account groups and strictly excludes one-off promos, prices, and dates.
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const STYLE_MEMORY_MAX_ACTIVE_RULES = 20;
export const STYLE_MEMORY_MAX_RULE_CHARS = 120;
export const STYLE_MEMORY_TTL_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

export type StyleMemoryCategory = "tone" | "structure" | "visual" | "cta" | "formatting";
export type StyleMemorySource = "manual" | "distilled";

export interface BrandVoicePromptPreset {
  id: string;
  name: string;
  purpose?: "adapt" | "repurpose" | "hooks" | "translate" | "plan_draft" | "custom";
  instruction: string;
}

export interface BrandVoicePreset {
  id: string;
  name: string;
  groupId?: string;
  isDefault?: boolean;
  persona: string;
  tone: string;
  audience: string;
  forbiddenWords: string[];
  defaultCta: string;
  defaultSignature: string;
  defaultFirstComment: string;
  hookTemplates: string[];
  promptPresets: BrandVoicePromptPreset[];
  createdAt: string;
  updatedAt: string;
}

export interface StyleMemoryRule {
  id: string;
  groupId?: string;
  category: StyleMemoryCategory;
  rule: string;
  enabled: boolean;
  source: StyleMemorySource;
  confidence?: number;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

interface PersistedBrandVoiceState {
  schema: "postpilot.brand-voice/v1";
  updatedAt: string;
  presets: BrandVoicePreset[];
  memoryRules: StyleMemoryRule[];
}

export type BrandVoicePromptPresetInput =
  | string
  | {
      id?: string;
      name: string;
      purpose?: BrandVoicePromptPreset["purpose"];
      instruction: string;
    };

export interface CreateVoicePresetInput {
  id?: string;
  name: string;
  groupId?: string;
  isDefault?: boolean;
  persona?: string;
  tone?: string;
  audience?: string;
  forbiddenWords?: string[];
  defaultCta?: string;
  defaultSignature?: string;
  defaultFirstComment?: string;
  hookTemplates?: string[];
  promptPresets?: BrandVoicePromptPresetInput[];
}

export interface UpdateVoicePresetPatch {
  name?: string;
  groupId?: string | null;
  isDefault?: boolean;
  persona?: string;
  tone?: string;
  audience?: string;
  forbiddenWords?: string[];
  defaultCta?: string;
  defaultSignature?: string;
  defaultFirstComment?: string;
  hookTemplates?: string[];
  promptPresets?: BrandVoicePromptPresetInput[];
}

export interface CreateStyleMemoryRuleInput {
  groupId?: string;
  category: StyleMemoryCategory;
  rule: string;
  enabled?: boolean;
  source?: StyleMemorySource;
  confidence?: number;
  ttlDays?: number;
}

export interface UpdateStyleMemoryRulePatch {
  groupId?: string | null;
  category?: StyleMemoryCategory;
  rule?: string;
  enabled?: boolean;
  extendTtlDays?: number;
}

export interface StyleDistillSample {
  title?: string;
  content: string;
  platform?: string;
  tags?: string[];
  firstComment?: string;
}

export interface DistillStyleMemoryOptions {
  groupId?: string;
  maxRules?: number;
  persist?: boolean;
  useLlm?: boolean;
  llmConfig?: {
    baseUrl: string;
    apiKey: string;
    model: string;
  };
  nowMs?: number;
}

export interface DistillStyleMemoryResult {
  rules: StyleMemoryRule[];
  addedCount: number;
  skippedDuplicates: number;
  strippedEphemeralCount: number;
  executionMode: "ai" | "deterministic";
}

export interface VoiceSystemAddendumOptions {
  groupId?: string;
  presetId?: string;
  disableMemory?: boolean;
  nowMs?: number;
}

export interface ResolvedVoiceContext {
  preset: BrandVoicePreset | null;
  activeRules: StyleMemoryRule[];
  addendum: string;
  forbiddenWords: string[];
  defaultCta: string;
  defaultSignature: string;
  defaultFirstComment: string;
}

const VALID_CATEGORIES = new Set<StyleMemoryCategory>(["tone", "structure", "visual", "cta", "formatting"]);

// Patterns representing one-off promotions, prices, discounts, and calendar dates that must NOT enter 90-day memory.
const EPHEMERAL_PROMO_PATTERNS: readonly RegExp[] = [
  /(?:¥|￥|\$|€|£)\s*\d+(?:[.,]\d+)?/gi,
  /\b\d+(?:[.,]\d+)?\s*(?:元|块|rmb|cny|usd|eur|dollars?)\b/gi,
  /(?:\d+(?:\.\d+)?\s*折|满\s*\d+\s*减\s*\d+|立减\s*\d+|直降\s*\d+|优惠券|折扣码|限时特惠|限时秒杀|买一送一|仅限今日|仅限今天|今晚\s*\d+\s*点|明天截止)/gi,
  /\b(?:\d{1,2}%\s*off|promo\s*code|coupon\s*code|flash\s*sale|limited[- ]time\s*offer|black\s*friday|cyber\s*monday|ends?\s+(?:today|tonight|tomorrow|friday|sunday))\b/gi,
  /(?:双\s*11|双\s*12|618\s*大促|年货节|女神节大促)/gi,
  /\b20\d{2}[-/.年]\d{1,2}(?:[-/.月]\d{1,2}日?)?\b/g,
  /\b\d{1,2}\s*月\s*\d{1,2}\s*[日号]\b/g,
  /https?:\/\/\S+/gi,
];

function resolvePostPilotHome(): string {
  return process.env.POSTPILOT_HOME?.trim() || join(homedir(), ".postpilot");
}

export function getBrandVoicePath(): string {
  return join(resolvePostPilotHome(), "brand-voice.json");
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
}

function charLen(text: string): number {
  return [...text].length;
}

function clipChars(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : chars.slice(0, max).join("").trim();
}

function normalizeStringList(items?: string[]): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const cleaned = String(raw || "").trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

function normalizePromptPresets(items?: BrandVoicePromptPresetInput[]): BrandVoicePromptPreset[] {
  if (!Array.isArray(items)) return [];
  const out: BrandVoicePromptPreset[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const entry = items[i];
    if (typeof entry === "string") {
      const instruction = entry.trim();
      if (!instruction) continue;
      out.push({
        id: makeId("pp"),
        name: `Preset ${i + 1}`,
        purpose: "custom",
        instruction,
      });
    } else if (entry && typeof entry === "object") {
      const instruction = String(entry.instruction || "").trim();
      if (!instruction) continue;
      const name = String(entry.name || "").trim() || `Preset ${i + 1}`;
      out.push({
        id: entry.id?.trim() || makeId("pp"),
        name,
        ...(entry.purpose ? { purpose: entry.purpose } : { purpose: "custom" }),
        instruction,
      });
    }
  }
  return out;
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  try {
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, filePath);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // ignore temp cleanup failure
    }
    throw err;
  }
}

function createEmptyState(): PersistedBrandVoiceState {
  return {
    schema: "postpilot.brand-voice/v1",
    updatedAt: new Date().toISOString(),
    presets: [],
    memoryRules: [],
  };
}

function loadState(): PersistedBrandVoiceState {
  const filePath = getBrandVoicePath();
  try {
    if (!existsSync(filePath)) return createEmptyState();
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as Partial<PersistedBrandVoiceState>;
    return {
      schema: "postpilot.brand-voice/v1",
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
      presets: Array.isArray(raw.presets) ? raw.presets : [],
      memoryRules: Array.isArray(raw.memoryRules) ? raw.memoryRules : [],
    };
  } catch {
    return createEmptyState();
  }
}

function saveState(state: PersistedBrandVoiceState): void {
  state.updatedAt = new Date().toISOString();
  writeJsonAtomic(getBrandVoicePath(), state);
}

function isRuleExpired(rule: StyleMemoryRule, nowMs: number): boolean {
  const exp = Date.parse(rule.expiresAt);
  return Number.isFinite(exp) && exp <= nowMs;
}

function countActiveEnabledRules(rules: StyleMemoryRule[], nowMs: number, excludeId?: string): number {
  let count = 0;
  for (const r of rules) {
    if (excludeId && r.id === excludeId) continue;
    if (r.enabled && !isRuleExpired(r, nowMs)) count += 1;
  }
  return count;
}

// ---------- Brand Voice Preset CRUD ----------

export function listVoicePresets(filter?: { groupId?: string }): BrandVoicePreset[] {
  const state = loadState();
  const list =
    filter?.groupId !== undefined ? state.presets.filter((p) => p.groupId === filter.groupId) : state.presets;
  return [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getVoicePreset(id: string): BrandVoicePreset | null {
  return loadState().presets.find((p) => p.id === id) ?? null;
}

export function createVoicePreset(input: CreateVoicePresetInput): BrandVoicePreset {
  const name = String(input.name || "").trim();
  if (!name) throw new Error("VOICE_PRESET_NAME_REQUIRED: Brand voice preset name is required.");

  const state = loadState();
  const now = new Date().toISOString();
  const groupId = input.groupId?.trim() || undefined;
  const isDefault = Boolean(input.isDefault);

  if (isDefault) {
    for (const existing of state.presets) {
      if ((existing.groupId ?? undefined) === groupId) {
        existing.isDefault = false;
      }
    }
  }

  const preset: BrandVoicePreset = {
    id: input.id?.trim() || makeId("voice"),
    name,
    ...(groupId ? { groupId } : {}),
    ...(isDefault ? { isDefault: true } : {}),
    persona: String(input.persona || "").trim(),
    tone: String(input.tone || "").trim(),
    audience: String(input.audience || "").trim(),
    forbiddenWords: normalizeStringList(input.forbiddenWords),
    defaultCta: String(input.defaultCta || "").trim(),
    defaultSignature: String(input.defaultSignature || "").trim(),
    defaultFirstComment: String(input.defaultFirstComment || "").trim(),
    hookTemplates: normalizeStringList(input.hookTemplates),
    promptPresets: normalizePromptPresets(input.promptPresets),
    createdAt: now,
    updatedAt: now,
  };

  if (state.presets.some((p) => p.id === preset.id)) {
    throw new Error(`VOICE_PRESET_DUPLICATE_ID: Brand voice preset "${preset.id}" already exists.`);
  }
  state.presets.push(preset);
  saveState(state);
  return preset;
}

export function updateVoicePreset(id: string, patch: UpdateVoicePresetPatch): BrandVoicePreset {
  const state = loadState();
  const preset = state.presets.find((p) => p.id === id);
  if (!preset) throw new Error(`VOICE_PRESET_NOT_FOUND: Brand voice preset "${id}" does not exist.`);

  if (patch.name !== undefined) {
    const trimmed = patch.name.trim();
    if (!trimmed) throw new Error("VOICE_PRESET_NAME_REQUIRED: Brand voice preset name cannot be empty.");
    preset.name = trimmed;
  }
  if (patch.groupId === null) preset.groupId = undefined;
  else if (patch.groupId !== undefined) preset.groupId = patch.groupId.trim() || undefined;

  if (patch.isDefault === true) {
    for (const other of state.presets) {
      if (other.id !== preset.id && (other.groupId ?? undefined) === (preset.groupId ?? undefined)) {
        other.isDefault = false;
      }
    }
    preset.isDefault = true;
  } else if (patch.isDefault === false) {
    preset.isDefault = false;
  }

  if (patch.persona !== undefined) preset.persona = patch.persona.trim();
  if (patch.tone !== undefined) preset.tone = patch.tone.trim();
  if (patch.audience !== undefined) preset.audience = patch.audience.trim();
  if (patch.forbiddenWords !== undefined) preset.forbiddenWords = normalizeStringList(patch.forbiddenWords);
  if (patch.defaultCta !== undefined) preset.defaultCta = patch.defaultCta.trim();
  if (patch.defaultSignature !== undefined) preset.defaultSignature = patch.defaultSignature.trim();
  if (patch.defaultFirstComment !== undefined) preset.defaultFirstComment = patch.defaultFirstComment.trim();
  if (patch.hookTemplates !== undefined) preset.hookTemplates = normalizeStringList(patch.hookTemplates);
  if (patch.promptPresets !== undefined) preset.promptPresets = normalizePromptPresets(patch.promptPresets);

  preset.updatedAt = new Date().toISOString();
  saveState(state);
  return preset;
}

export function upsertVoicePreset(input: CreateVoicePresetInput): BrandVoicePreset {
  if (input.id && getVoicePreset(input.id)) {
    return updateVoicePreset(input.id, {
      name: input.name,
      groupId: input.groupId ?? null,
      isDefault: input.isDefault,
      persona: input.persona,
      tone: input.tone,
      audience: input.audience,
      forbiddenWords: input.forbiddenWords,
      defaultCta: input.defaultCta,
      defaultSignature: input.defaultSignature,
      defaultFirstComment: input.defaultFirstComment,
      hookTemplates: input.hookTemplates,
      promptPresets: input.promptPresets,
    });
  }
  return createVoicePreset(input);
}

export function deleteVoicePreset(id: string): { deleted: boolean; id: string } {
  const state = loadState();
  const idx = state.presets.findIndex((p) => p.id === id);
  if (idx === -1) return { deleted: false, id };
  state.presets.splice(idx, 1);
  saveState(state);
  return { deleted: true, id };
}

export function resolveVoicePresetForGroup(groupId?: string): BrandVoicePreset | null {
  const state = loadState();
  const cleanGroup = groupId?.trim() || undefined;
  const pickBest = (candidates: BrandVoicePreset[]): BrandVoicePreset | null => {
    if (candidates.length === 0) return null;
    return [...candidates].sort((a, b) => {
      if (Boolean(a.isDefault) !== Boolean(b.isDefault)) return a.isDefault ? -1 : 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    })[0];
  };

  if (cleanGroup) {
    const groupMatch = pickBest(state.presets.filter((p) => p.groupId === cleanGroup));
    if (groupMatch) return groupMatch;
  }

  const globalDefault = pickBest(state.presets.filter((p) => !p.groupId));
  if (globalDefault) return globalDefault;
  return null;
}

// ---------- 90-Day Style Memory Rule CRUD ----------

export function pruneExpiredStyleMemoryRules(nowMs = Date.now()): { removedIds: string[]; remainingCount: number } {
  const state = loadState();
  const removedIds: string[] = [];
  const kept: StyleMemoryRule[] = [];
  for (const rule of state.memoryRules) {
    if (isRuleExpired(rule, nowMs)) {
      removedIds.push(rule.id);
    } else {
      kept.push(rule);
    }
  }
  if (removedIds.length > 0) {
    state.memoryRules = kept;
    saveState(state);
  }
  return { removedIds, remainingCount: kept.length };
}

export function listStyleMemoryRules(filter?: {
  groupId?: string;
  includeGlobal?: boolean;
  category?: StyleMemoryCategory;
  enabledOnly?: boolean;
  includeExpired?: boolean;
  nowMs?: number;
}): StyleMemoryRule[] {
  const nowMs = filter?.nowMs ?? Date.now();
  const state = loadState();
  const cleanGroup = filter?.groupId?.trim() || undefined;

  return state.memoryRules
    .filter((rule) => {
      if (!filter?.includeExpired && isRuleExpired(rule, nowMs)) return false;
      if (filter?.enabledOnly && !rule.enabled) return false;
      if (filter?.category && rule.category !== filter.category) return false;
      if (cleanGroup !== undefined) {
        const matchesGroup = rule.groupId === cleanGroup;
        const matchesGlobal = filter?.includeGlobal !== false && !rule.groupId;
        if (!matchesGroup && !matchesGlobal) return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      if (a.source !== b.source) return a.source === "manual" ? -1 : 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
}

export function getStyleMemoryRule(id: string): StyleMemoryRule | null {
  return loadState().memoryRules.find((r) => r.id === id) ?? null;
}

export function createStyleMemoryRule(
  input: CreateStyleMemoryRuleInput,
  opts?: { evictOldestDistilled?: boolean; nowMs?: number },
): StyleMemoryRule {
  const category = input.category;
  if (!VALID_CATEGORIES.has(category)) {
    throw new Error("STYLE_MEMORY_INVALID_CATEGORY: Category must be one of tone, structure, visual, cta, formatting.");
  }
  const normalizedRule = String(input.rule || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalizedRule) {
    throw new Error("STYLE_MEMORY_RULE_EMPTY: Style memory rule text is required.");
  }
  if (charLen(normalizedRule) > STYLE_MEMORY_MAX_RULE_CHARS) {
    throw new Error(
      `STYLE_MEMORY_RULE_TOO_LONG: Rule exceeds ${STYLE_MEMORY_MAX_RULE_CHARS} chars (got ${charLen(normalizedRule)}).`,
    );
  }

  const nowMs = opts?.nowMs ?? Date.now();
  const state = loadState();
  // Auto-prune expired rules before enforcing active cap
  state.memoryRules = state.memoryRules.filter((r) => !isRuleExpired(r, nowMs));

  const enabled = input.enabled !== false;
  if (enabled && countActiveEnabledRules(state.memoryRules, nowMs) >= STYLE_MEMORY_MAX_ACTIVE_RULES) {
    if (opts?.evictOldestDistilled) {
      const oldestDistilled = [...state.memoryRules]
        .filter((r) => r.enabled && r.source === "distilled")
        .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))[0];
      if (oldestDistilled) {
        oldestDistilled.enabled = false;
        oldestDistilled.updatedAt = new Date(nowMs).toISOString();
      } else {
        throw new Error(
          `STYLE_MEMORY_ACTIVE_LIMIT_REACHED: Active enabled style rules are capped at ${STYLE_MEMORY_MAX_ACTIVE_RULES}.`,
        );
      }
    } else {
      throw new Error(
        `STYLE_MEMORY_ACTIVE_LIMIT_REACHED: Active enabled style rules are capped at ${STYLE_MEMORY_MAX_ACTIVE_RULES}. Disable or delete an existing rule first.`,
      );
    }
  }

  const ttlDays =
    typeof input.ttlDays === "number" && Number.isFinite(input.ttlDays) && input.ttlDays >= 1
      ? Math.min(STYLE_MEMORY_TTL_DAYS, Math.floor(input.ttlDays))
      : STYLE_MEMORY_TTL_DAYS;
  const nowIso = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttlDays * DAY_MS).toISOString();

  const created: StyleMemoryRule = {
    id: makeId("smem"),
    ...(input.groupId?.trim() ? { groupId: input.groupId.trim() } : {}),
    category,
    rule: normalizedRule,
    enabled,
    source: input.source ?? "manual",
    ...(typeof input.confidence === "number" && Number.isFinite(input.confidence)
      ? { confidence: Number(Math.max(0, Math.min(1, input.confidence)).toFixed(2)) }
      : {}),
    createdAt: nowIso,
    updatedAt: nowIso,
    expiresAt,
  };

  state.memoryRules.push(created);
  saveState(state);
  return created;
}

export function updateStyleMemoryRule(
  id: string,
  patch: UpdateStyleMemoryRulePatch,
  opts?: { nowMs?: number },
): StyleMemoryRule {
  const nowMs = opts?.nowMs ?? Date.now();
  const state = loadState();
  const rule = state.memoryRules.find((r) => r.id === id);
  if (!rule) throw new Error(`STYLE_MEMORY_NOT_FOUND: Style memory rule "${id}" does not exist.`);

  if (patch.category !== undefined) {
    if (!VALID_CATEGORIES.has(patch.category)) {
      throw new Error(
        "STYLE_MEMORY_INVALID_CATEGORY: Category must be one of tone, structure, visual, cta, formatting.",
      );
    }
    rule.category = patch.category;
  }
  if (patch.rule !== undefined) {
    const cleaned = patch.rule.replace(/\s+/g, " ").trim();
    if (!cleaned) throw new Error("STYLE_MEMORY_RULE_EMPTY: Style memory rule cannot be empty.");
    if (charLen(cleaned) > STYLE_MEMORY_MAX_RULE_CHARS) {
      throw new Error(
        `STYLE_MEMORY_RULE_TOO_LONG: Rule exceeds ${STYLE_MEMORY_MAX_RULE_CHARS} chars (got ${charLen(cleaned)}).`,
      );
    }
    rule.rule = cleaned;
  }
  if (patch.groupId === null) rule.groupId = undefined;
  else if (patch.groupId !== undefined) rule.groupId = patch.groupId.trim() || undefined;

  if (patch.enabled === true && !rule.enabled) {
    if (countActiveEnabledRules(state.memoryRules, nowMs, rule.id) >= STYLE_MEMORY_MAX_ACTIVE_RULES) {
      throw new Error(
        `STYLE_MEMORY_ACTIVE_LIMIT_REACHED: Active enabled style rules are capped at ${STYLE_MEMORY_MAX_ACTIVE_RULES}.`,
      );
    }
    rule.enabled = true;
  } else if (patch.enabled === false) {
    rule.enabled = false;
  }

  if (typeof patch.extendTtlDays === "number" && Number.isFinite(patch.extendTtlDays) && patch.extendTtlDays >= 1) {
    const days = Math.min(STYLE_MEMORY_TTL_DAYS, Math.floor(patch.extendTtlDays));
    rule.expiresAt = new Date(nowMs + days * DAY_MS).toISOString();
  }

  rule.updatedAt = new Date(nowMs).toISOString();
  saveState(state);
  return rule;
}

export function toggleStyleMemoryRule(id: string, enabled?: boolean, opts?: { nowMs?: number }): StyleMemoryRule {
  const existing = getStyleMemoryRule(id);
  if (!existing) throw new Error(`STYLE_MEMORY_NOT_FOUND: Style memory rule "${id}" does not exist.`);
  const next = enabled !== undefined ? enabled : !existing.enabled;
  return updateStyleMemoryRule(id, { enabled: next }, opts);
}

export function deleteStyleMemoryRule(id: string): { deleted: boolean; id: string } {
  const state = loadState();
  const idx = state.memoryRules.findIndex((r) => r.id === id);
  if (idx === -1) return { deleted: false, id };
  state.memoryRules.splice(idx, 1);
  saveState(state);
  return { deleted: true, id };
}

// ---------- Style Memory Distillation ----------

export function stripEphemeralPromoNoise(rawText: string): { cleaned: string; strippedCount: number } {
  let cleaned = String(rawText || "");
  let strippedCount = 0;
  for (const pattern of EPHEMERAL_PROMO_PATTERNS) {
    const matches = cleaned.match(pattern);
    if (matches && matches.length > 0) {
      strippedCount += matches.length;
      cleaned = cleaned.replace(pattern, " ");
    }
  }
  cleaned = cleaned
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { cleaned, strippedCount };
}

export function containsEphemeralPromoNoise(ruleText: string): boolean {
  const text = String(ruleText || "");
  for (const pattern of EPHEMERAL_PROMO_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(text)) return true;
  }
  return false;
}

interface CandidateDistilledRule {
  category: StyleMemoryCategory;
  rule: string;
  confidence: number;
}

function distillDeterministicCandidates(samples: StyleDistillSample[]): {
  candidates: CandidateDistilledRule[];
  strippedEphemeralCount: number;
} {
  let strippedEphemeralCount = 0;
  const cleanedSamples = samples
    .map((s) => {
      const titleRes = stripEphemeralPromoNoise(s.title ?? "");
      const bodyRes = stripEphemeralPromoNoise(s.content ?? "");
      const fcRes = stripEphemeralPromoNoise(s.firstComment ?? "");
      strippedEphemeralCount += titleRes.strippedCount + bodyRes.strippedCount + fcRes.strippedCount;
      return {
        title: titleRes.cleaned,
        content: bodyRes.cleaned,
        firstComment: fcRes.cleaned,
        tags: s.tags ?? [],
      };
    })
    .filter((s) => s.title.length > 0 || s.content.length > 0);

  if (cleanedSamples.length === 0) {
    return { candidates: [], strippedEphemeralCount };
  }

  const total = cleanedSamples.length;
  let zhChars = 0;
  let enChars = 0;
  let emojiSamples = 0;
  let numberedListSamples = 0;
  let bulletListSamples = 0;
  let questionHookSamples = 0;
  let contrastHookSamples = 0;
  let shortParaSamples = 0;
  let ctaQuestionSamples = 0;
  let saveBookmarkCtaSamples = 0;
  let firstCommentSamples = 0;
  let visualCueSamples = 0;

  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  const numberedRe = /(?:^|\n)\s*(?:\d+[.)、]|[①②③④⑤⑥⑦⑧⑨⑩])/m;
  const bulletRe = /(?:^|\n)\s*[-•·*]\s+\S/m;
  const contrastHookRe = /^(?:别再|不要再|千万别|为什么|其实|真相|stop\b|don't\b|instead of\b|why\b)/i;
  const saveCtaRe = /(?:收藏|点赞|关注|转发|save this|bookmark|follow for|share with)/i;
  const visualCueRe = /(?:封面|配图|视觉|色调|留白|构图|thumbnail|cover|clean layout|contrast)/i;

  for (const s of cleanedSamples) {
    const full = `${s.title}\n${s.content}`.trim();
    zhChars += (full.match(/[\u4e00-\u9fff]/g) ?? []).length;
    enChars += (full.match(/[A-Za-z]/g) ?? []).length;

    if (emojiRe.test(full)) emojiSamples += 1;
    if (numberedRe.test(s.content)) numberedListSamples += 1;
    if (bulletRe.test(s.content)) bulletListSamples += 1;

    const firstLine = (s.title || s.content.split(/\r?\n/).find((l) => l.trim()) || "").trim();
    if (/[?？]$/.test(firstLine) || /^(?:为什么|如何|怎么|how |why |what )/i.test(firstLine)) {
      questionHookSamples += 1;
    }
    if (contrastHookRe.test(firstLine)) {
      contrastHookSamples += 1;
    }

    const paras = s.content
      .split(/\r?\n+/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (paras.length >= 2) {
      const avgParaLen = paras.reduce((acc, p) => acc + charLen(p), 0) / paras.length;
      if (avgParaLen <= 95) shortParaSamples += 1;
    }

    const lastLine = paras[paras.length - 1] ?? "";
    if (/[?？]$/.test(lastLine)) ctaQuestionSamples += 1;
    if (saveCtaRe.test(s.content) || saveCtaRe.test(s.firstComment)) saveBookmarkCtaSamples += 1;
    if (s.firstComment.length > 0 || /(?:评论区|置顶评论|first comment|link in comments)/i.test(s.content)) {
      firstCommentSamples += 1;
    }
    if (visualCueRe.test(full)) visualCueSamples += 1;
  }

  const candidates: CandidateDistilledRule[] = [];
  const ratio = (n: number) => n / total;
  const isMostlyZh = zhChars >= enChars * 0.4;

  // Tone / Language balance
  if (zhChars > 0 && enChars > 0 && zhChars / (zhChars + enChars) >= 0.2 && enChars / (zhChars + enChars) >= 0.25) {
    candidates.push({
      category: "tone",
      rule: isMostlyZh
        ? "保持中英术语自然混排，技术专有名词保留英文原文并用中文讲透观点。"
        : "Blend concise English technical terms naturally with clear bilingual explanations.",
      confidence: 0.78,
    });
  } else if (isMostlyZh) {
    candidates.push({
      category: "tone",
      rule: "以口语化中文直接表达核心观点，避免空泛官话与夸张极限词。",
      confidence: 0.72,
    });
  } else {
    candidates.push({
      category: "tone",
      rule: "Write in crisp, direct, practitioner-first English without hype or filler adjectives.",
      confidence: 0.72,
    });
  }

  // Hook structure
  if (ratio(questionHookSamples) >= 0.4) {
    candidates.push({
      category: "structure",
      rule: isMostlyZh
        ? "开头优先用具体问题切入读者痛点，第一句直接抛出现实冲突或疑问。"
        : "Open with a concrete reader question that surfaces a real workflow pain point.",
      confidence: Number((0.65 + ratio(questionHookSamples) * 0.3).toFixed(2)),
    });
  } else if (ratio(contrastHookSamples) >= 0.35) {
    candidates.push({
      category: "structure",
      rule: isMostlyZh
        ? "首句采用反常识或避坑对比结构，先点出常见误区再给出实操方案。"
        : "Lead with a counter-intuitive contrast: call out the common pitfall before the fix.",
      confidence: Number((0.65 + ratio(contrastHookSamples) * 0.3).toFixed(2)),
    });
  }

  // Formatting
  if (ratio(numberedListSamples) >= 0.4) {
    candidates.push({
      category: "formatting",
      rule: isMostlyZh
        ? "正文优先采用编号清单（1/2/3）拆解步骤或要点，每条控制在两行以内。"
        : "Structure takeaways as concise numbered steps (1/2/3) capped at two lines each.",
      confidence: Number((0.68 + ratio(numberedListSamples) * 0.27).toFixed(2)),
    });
  } else if (ratio(bulletListSamples) >= 0.4) {
    candidates.push({
      category: "formatting",
      rule: isMostlyZh
        ? "使用项目符号分段呈现关键论据与实践清单，提升移动端扫读效率。"
        : "Use short bulleted lists for scannable takeaways on mobile feeds.",
      confidence: Number((0.66 + ratio(bulletListSamples) * 0.28).toFixed(2)),
    });
  }

  if (ratio(shortParaSamples) >= 0.5) {
    candidates.push({
      category: "structure",
      rule: isMostlyZh
        ? "坚持短段落留白排版，每段聚焦单一信息点并控制在 80 字以内。"
        : "Keep paragraphs short and mobile-friendly—one clear idea per block.",
      confidence: Number((0.65 + ratio(shortParaSamples) * 0.25).toFixed(2)),
    });
  }

  if (ratio(emojiSamples) >= 0.5) {
    candidates.push({
      category: "formatting",
      rule: isMostlyZh
        ? "每段首或要点前适度点缀 1 个语义化 emoji 作视觉锚点，避免整行堆砌。"
        : "Use at most one purposeful emoji per section header as a visual anchor.",
      confidence: Number((0.62 + ratio(emojiSamples) * 0.25).toFixed(2)),
    });
  } else if (total >= 3 && emojiSamples === 0) {
    candidates.push({
      category: "formatting",
      rule: isMostlyZh
        ? "保持克制零 emoji 的专业排版，依靠标题层级和留白建立节奏。"
        : "Keep copy clean and emoji-free; rely on line breaks and strong verbs for rhythm.",
      confidence: 0.74,
    });
  }

  // CTA patterns
  if (ratio(firstCommentSamples) >= 0.35) {
    candidates.push({
      category: "cta",
      rule: isMostlyZh
        ? "正文保持干净不堆外链，把延伸链接或资料入口统一放到首条置顶评论。"
        : "Keep main post copy link-free; place reference links and resources in the first comment.",
      confidence: Number((0.7 + ratio(firstCommentSamples) * 0.25).toFixed(2)),
    });
  }
  if (ratio(ctaQuestionSamples) >= 0.4) {
    candidates.push({
      category: "cta",
      rule: isMostlyZh
        ? "结尾用低门槛二选一或经验提问收尾，自然邀请读者在评论区分享做法。"
        : "Close with a low-friction question inviting readers to share their workflow in comments.",
      confidence: Number((0.65 + ratio(ctaQuestionSamples) * 0.25).toFixed(2)),
    });
  } else if (ratio(saveBookmarkCtaSamples) >= 0.35) {
    candidates.push({
      category: "cta",
      rule: isMostlyZh
        ? "干货结尾自然提示读者收藏备用或关注后续系列更新，不做生硬硬广。"
        : "End actionable guides with a calm save-for-later or follow-for-next-part cue.",
      confidence: Number((0.64 + ratio(saveBookmarkCtaSamples) * 0.24).toFixed(2)),
    });
  }

  if (ratio(visualCueSamples) >= 0.35) {
    candidates.push({
      category: "visual",
      rule: isMostlyZh
        ? "配图与封面延续高对比、信息聚焦且无杂乱水印的统一品牌版式。"
        : "Keep covers high-contrast, uncluttered, and consistent in visual hierarchy without watermarks.",
      confidence: 0.7,
    });
  }

  return { candidates, strippedEphemeralCount };
}

async function refineStyleRulesWithLlm(
  llmConfig: { baseUrl: string; apiKey: string; model: string },
  cleanedTexts: string[],
  maxRules: number,
): Promise<CandidateDistilledRule[] | null> {
  try {
    const url = `${llmConfig.baseUrl.replace(/\/$/, "")}/chat/completions`;
    const systemPrompt = [
      "You distill durable 90-day brand writing style rules from past creator posts.",
      "Rules MUST describe reusable voice, structure, visual style, CTA, or formatting habits.",
      "NEVER include one-off promotions, discounts, prices, currency numbers, event dates, or URLs.",
      `Each rule MUST be <= ${STYLE_MEMORY_MAX_RULE_CHARS} characters.`,
      `Return ONLY JSON: {"rules":[{"category":"tone|structure|visual|cta|formatting","rule":"..."}]} with at most ${maxRules} rules.`,
    ].join("\n");

    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(llmConfig.apiKey ? { authorization: `Bearer ${llmConfig.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: llmConfig.model,
        temperature: 0.3,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: JSON.stringify({ samples: cleanedTexts.slice(0, 12) }) },
        ],
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return null;
    const payload = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const content = payload.choices?.[0]?.message?.content ?? "";
    const parsed = JSON.parse(content) as { rules?: Array<{ category?: string; rule?: string }> };
    if (!Array.isArray(parsed.rules)) return null;

    const valid: CandidateDistilledRule[] = [];
    for (const item of parsed.rules) {
      if (!item || typeof item.rule !== "string") continue;
      const cat = item.category as StyleMemoryCategory;
      if (!VALID_CATEGORIES.has(cat)) continue;
      const cleaned = stripEphemeralPromoNoise(item.rule).cleaned;
      if (!cleaned || containsEphemeralPromoNoise(cleaned)) continue;
      valid.push({
        category: cat,
        rule: clipChars(cleaned, STYLE_MEMORY_MAX_RULE_CHARS),
        confidence: 0.85,
      });
    }
    return valid.length > 0 ? valid.slice(0, maxRules) : null;
  } catch {
    return null;
  }
}

export async function distillStyleMemory(
  rawSamples: Array<string | StyleDistillSample>,
  opts?: DistillStyleMemoryOptions,
): Promise<DistillStyleMemoryResult> {
  const samples: StyleDistillSample[] = (rawSamples ?? [])
    .map((s) => (typeof s === "string" ? { content: s } : s))
    .filter((s) => Boolean(s && (s.content?.trim() || s.title?.trim())));

  const maxRules = Math.max(1, Math.min(STYLE_MEMORY_MAX_ACTIVE_RULES, opts?.maxRules ?? 8));
  const nowMs = opts?.nowMs ?? Date.now();
  const { candidates: detCandidates, strippedEphemeralCount } = distillDeterministicCandidates(samples);

  let chosenCandidates = detCandidates;
  let executionMode: "ai" | "deterministic" = "deterministic";

  if (opts?.useLlm !== false && opts?.llmConfig?.baseUrl && opts?.llmConfig?.model && samples.length > 0) {
    const cleanedTexts = samples
      .map((s) => stripEphemeralPromoNoise(`${s.title ?? ""}\n${s.content}`).cleaned)
      .filter(Boolean);
    const llmRules = await refineStyleRulesWithLlm(opts.llmConfig, cleanedTexts, maxRules);
    if (llmRules && llmRules.length > 0) {
      chosenCandidates = llmRules;
      executionMode = "ai";
    }
  }

  // Final strict anti-ephemeral & length filter
  const sanitized = chosenCandidates
    .map((c) => ({
      ...c,
      rule: clipChars(stripEphemeralPromoNoise(c.rule).cleaned, STYLE_MEMORY_MAX_RULE_CHARS),
    }))
    .filter((c) => c.rule.length >= 6 && !containsEphemeralPromoNoise(c.rule))
    .slice(0, maxRules);

  const persist = opts?.persist !== false;
  if (!persist) {
    const nowIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + STYLE_MEMORY_TTL_DAYS * DAY_MS).toISOString();
    const previewRules: StyleMemoryRule[] = sanitized.map((c) => ({
      id: makeId("smem"),
      ...(opts?.groupId?.trim() ? { groupId: opts.groupId.trim() } : {}),
      category: c.category,
      rule: c.rule,
      enabled: true,
      source: "distilled",
      confidence: c.confidence,
      createdAt: nowIso,
      updatedAt: nowIso,
      expiresAt,
    }));
    return {
      rules: previewRules,
      addedCount: previewRules.length,
      skippedDuplicates: 0,
      strippedEphemeralCount,
      executionMode,
    };
  }

  const state = loadState();
  state.memoryRules = state.memoryRules.filter((r) => !isRuleExpired(r, nowMs));

  const existingNormalized = new Set(state.memoryRules.map((r) => `${r.category}:${r.rule.toLowerCase()}`));
  const added: StyleMemoryRule[] = [];
  let skippedDuplicates = 0;

  for (const candidate of sanitized) {
    const dedupKey = `${candidate.category}:${candidate.rule.toLowerCase()}`;
    if (existingNormalized.has(dedupKey)) {
      skippedDuplicates += 1;
      continue;
    }

    if (countActiveEnabledRules(state.memoryRules, nowMs) >= STYLE_MEMORY_MAX_ACTIVE_RULES) {
      // Evict oldest enabled distilled rule to respect 20-rule cap while preserving manual rules
      const oldestDistilled = [...state.memoryRules]
        .filter((r) => r.enabled && r.source === "distilled")
        .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))[0];
      if (!oldestDistilled) break;
      oldestDistilled.enabled = false;
      oldestDistilled.updatedAt = new Date(nowMs).toISOString();
    }

    const nowIso = new Date(nowMs).toISOString();
    const created: StyleMemoryRule = {
      id: makeId("smem"),
      ...(opts?.groupId?.trim() ? { groupId: opts.groupId.trim() } : {}),
      category: candidate.category,
      rule: candidate.rule,
      enabled: true,
      source: "distilled",
      confidence: candidate.confidence,
      createdAt: nowIso,
      updatedAt: nowIso,
      expiresAt: new Date(nowMs + STYLE_MEMORY_TTL_DAYS * DAY_MS).toISOString(),
    };
    state.memoryRules.push(created);
    existingNormalized.add(dedupKey);
    added.push(created);
  }

  if (added.length > 0) {
    saveState(state);
  }

  return {
    rules: added,
    addedCount: added.length,
    skippedDuplicates,
    strippedEphemeralCount,
    executionMode,
  };
}

// ---------- Voice Context & System Prompt Addendum ----------

export function resolveVoiceContext(opts?: VoiceSystemAddendumOptions): ResolvedVoiceContext {
  const nowMs = opts?.nowMs ?? Date.now();
  const preset = opts?.presetId ? getVoicePreset(opts.presetId) : resolveVoicePresetForGroup(opts?.groupId);
  const effectiveGroupId = opts?.groupId ?? preset?.groupId;

  const activeRules = opts?.disableMemory
    ? []
    : listStyleMemoryRules({
        groupId: effectiveGroupId,
        includeGlobal: true,
        enabledOnly: true,
        includeExpired: false,
        nowMs,
      }).slice(0, STYLE_MEMORY_MAX_ACTIVE_RULES);

  const lines: string[] = [];
  if (preset) {
    lines.push(`[Brand Voice: ${preset.name}]`);
    if (preset.persona) lines.push(`- Persona: ${preset.persona}`);
    if (preset.tone) lines.push(`- Tone: ${preset.tone}`);
    if (preset.audience) lines.push(`- Target Audience: ${preset.audience}`);
    if (preset.forbiddenWords.length > 0) {
      lines.push(`- Strictly Avoid Words/Phrases: ${preset.forbiddenWords.join(", ")}`);
    }
    if (preset.defaultCta) lines.push(`- Preferred CTA: ${preset.defaultCta}`);
    if (preset.defaultSignature) lines.push(`- Signature Footer: ${preset.defaultSignature}`);
    if (preset.defaultFirstComment) lines.push(`- First Comment Habit: ${preset.defaultFirstComment}`);
    if (preset.hookTemplates.length > 0) {
      lines.push(`- Proven Hook Patterns: ${preset.hookTemplates.slice(0, 4).join(" | ")}`);
    }
  }

  if (activeRules.length > 0) {
    lines.push("[90-Day Style Memory Rules]");
    for (const r of activeRules) {
      lines.push(`- (${r.category}) ${r.rule}`);
    }
  }

  return {
    preset,
    activeRules,
    addendum: lines.join("\n"),
    forbiddenWords: preset?.forbiddenWords ?? [],
    defaultCta: preset?.defaultCta ?? "",
    defaultSignature: preset?.defaultSignature ?? "",
    defaultFirstComment: preset?.defaultFirstComment ?? "",
  };
}

export function buildVoiceSystemAddendum(opts?: VoiceSystemAddendumOptions): string {
  return resolveVoiceContext(opts).addendum;
}
