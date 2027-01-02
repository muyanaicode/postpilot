// Read-only WeChat Personal Moments (sns.db), WeChat FileHelper / Favorites (message_*.db / favorite.db),
// and Official WeCom Customer Moments (get_moment_list) source adapters for PostPilot Inbound Auto-Sync.
//
// Security & Privacy Guarantees:
//   - Strictly read-only: NEVER writes to WeChat DBs, NEVER hooks the WeChat process.
//   - Zero shell interpolation: all subprocess calls use spawnSync with explicit argv arrays.
//   - Fail-closed visibility parser for WeChat Moments: missing or ambiguous <private> tags -> "unknown".
//   - Zero secret leakage: never echoes customerContactSecret, proxyToken, or contact wxids in diagnostics.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { CanonicalInboundPost, CanonicalMediaItem, InboundVisibility } from "../core/inbound-sync-types.js";
import { resolvePostPilotHome } from "../engines/wechat-mp.js";
import {
  DEFAULT_WECOM_API_BASE,
  type WeComMomentsLocalConfig,
  getLocalWeComMomentsConfigSummary,
} from "../engines/wecom-moments.js";

const REQUEST_TIMEOUT_MS = 25_000;
const SUBPROCESS_TIMEOUT_MS = 15_000;
const SUBPROCESS_MAX_BUFFER = 20 * 1024 * 1024;
const TOKEN_REFRESH_LEAD_MS = 300_000;
const WECOM_MAX_WINDOW_SEC = 29 * 86_400;

export const SAFE_WXID_RE = /^[A-Za-z0-9_@.-]{1,128}$/;
export const DEFAULT_WECHAT_TRIGGER_TAGS = ["#同步", "#全网"] as const;

const wecomTokenCache = new Map<string, { token: string; expiresAtMs: number }>();

export function clearWeComMomentsSourceTokenCache(): void {
  wecomTokenCache.clear();
}

// ---------------------------------------------------------------------------
// Shared XML, URL, Timestamp, Cursor & SQLite Helpers
// ---------------------------------------------------------------------------

function decodeXmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

function normalizeHttpUrl(raw: string | undefined | null): string | undefined {
  if (!raw || typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    if (parsed.username || parsed.password) return undefined;
    if (!parsed.hostname) return undefined;
    return trimmed;
  } catch {
    return undefined;
  }
}

function dedupeStrings(values: Array<string | undefined | null>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function extractInlineUrls(text: string): string[] {
  const urls: string[] = [];
  for (const m of text.matchAll(/https?:\/\/[^\s<>()[\]"']+/gi)) {
    const cleaned = m[0].replace(/[.,;:!?]+$/, "");
    const safe = normalizeHttpUrl(cleaned);
    if (safe) urls.push(safe);
  }
  return dedupeStrings(urls);
}

function extractHashtags(text: string): string[] {
  const tags: string[] = [];
  for (const m of text.matchAll(/(?:^|[\s(])(#[^\s#()[\]{}<>,.;:!?，。；：！？]{1,48})/g)) {
    if (m[1]) tags.push(m[1]);
  }
  return dedupeStrings(tags);
}

function toTimestampMs(raw: string | number | Date | undefined | null): number | undefined {
  if (raw instanceof Date) {
    const ms = raw.getTime();
    return Number.isNaN(ms) ? undefined : ms;
  }
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw > 1e12 ? raw : raw * 1000;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const num = Number(trimmed);
      if (Number.isFinite(num) && num > 0) {
        return num > 1e12 ? num : num * 1000;
      }
    }
    const parsed = Date.parse(trimmed);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return undefined;
}

function toIsoTimestamp(raw: string | number | Date | undefined | null, fallbackIso: string): string {
  const ms = toTimestampMs(raw);
  if (ms === undefined) return fallbackIso;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? fallbackIso : d.toISOString();
}

function formatNextCursor(lastTsMs: number, inputCursor?: string): string {
  const trimmed = inputCursor?.trim();
  if (trimmed && /^\d+$/.test(trimmed)) {
    const asNum = Number(trimmed);
    if (asNum > 1e12) return String(Math.floor(lastTsMs));
    return String(Math.floor(lastTsMs / 1000));
  }
  return new Date(lastTsMs).toISOString();
}

function escapeSqlStringLiteral(value: string): string {
  return value.replace(/'/g, "''");
}

function parseXmlAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const m of attrText.matchAll(/([a-zA-Z0-9:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    const key = (m[1] || "").toLowerCase();
    const val = decodeXmlEntities(m[2] ?? m[3] ?? "").trim();
    if (key) attrs[key] = val;
  }
  return attrs;
}

function extractFirstTagRaw(xml: string, tagName: string): string | undefined {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "i");
  const match = xml.match(re);
  return match?.[1];
}

function extractFirstTagText(xml: string, tagName: string): string | undefined {
  const raw = extractFirstTagRaw(xml, tagName);
  if (raw === undefined) return undefined;
  return decodeXmlEntities(raw).trim();
}

function extractAllBlocks(xml: string, tagName: string): string[] {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "gi");
  const blocks: string[] = [];
  for (const m of xml.matchAll(re)) {
    if (m[1] !== undefined) blocks.push(m[1]);
  }
  return blocks;
}

function extractAllTagTexts(xml: string, tagName: string): string[] {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "gi");
  const values: string[] = [];
  for (const m of xml.matchAll(re)) {
    if (m[1] !== undefined) {
      values.push(decodeXmlEntities(m[1]).trim());
    }
  }
  return values;
}

function clampLimit(raw: number | undefined, defaultVal = 50, maxVal = 500): number {
  const n = typeof raw === "number" && Number.isFinite(raw) ? Math.floor(raw) : defaultVal;
  return Math.min(Math.max(1, n), maxVal);
}

function isRowPrivateFlagTruthy(val: unknown): boolean {
  if (typeof val === "boolean") return val;
  if (typeof val === "number") return Number.isFinite(val) && val > 0;
  if (typeof val === "string") {
    const trimmed = val.trim().toLowerCase();
    if (!trimmed) return false;
    if (trimmed === "true") return true;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed > 0;
  }
  return false;
}

function hasNonEmptyTagContent(xml: string, tagName: string): boolean {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "gi");
  for (const m of xml.matchAll(re)) {
    const inner = (m[1] ?? "").trim();
    if (!inner) continue;
    // Check either non-empty decoded text OR child tags
    if (/<[a-zA-Z_][^>]*>/.test(inner)) return true;
    if (decodeXmlEntities(inner).trim().length > 0) return true;
  }
  return false;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

interface LocalVaultConfig {
  decryptedVaultDir?: string;
  ownerWxid?: string;
}

async function resolveLocalVaultDefaults(opts?: {
  decryptedVaultDir?: string;
  ownerWxid?: string;
}): Promise<{ decryptedVaultDir: string; ownerWxid?: string }> {
  let cfgVaultDir: string | undefined;
  let cfgOwnerWxid: string | undefined;

  const cfgPath = join(homedir(), ".config", "wechat-local-vault.json");
  try {
    const raw = JSON.parse(await readFile(cfgPath, "utf8")) as Record<string, unknown>;
    if (raw && typeof raw === "object") {
      const dirCandidate =
        raw.decryptedVaultDir ??
        raw.decrypted_vault_dir ??
        raw.decryptedDir ??
        raw.decrypted_dir ??
        raw.vaultDir ??
        raw.currentDir;
      if (typeof dirCandidate === "string" && dirCandidate.trim()) {
        cfgVaultDir = dirCandidate.trim();
      }
      const wxidCandidate =
        raw.ownerWxid ?? raw.owner_wxid ?? raw.selfWxid ?? raw.self_wxid ?? raw.wxid ?? raw.username;
      if (typeof wxidCandidate === "string" && wxidCandidate.trim()) {
        cfgOwnerWxid = wxidCandidate.trim();
      }
    }
  } catch {
    // Config file optional; fall back to default path
  }

  const defaultVaultDir = join(
    homedir(),
    "Library",
    "Application Support",
    "wechat-local-vault",
    "decrypted",
    "current",
  );

  const cfg: LocalVaultConfig = {
    decryptedVaultDir: opts?.decryptedVaultDir?.trim() || cfgVaultDir || defaultVaultDir,
    ownerWxid: opts?.ownerWxid?.trim() || cfgOwnerWxid,
  };

  return {
    decryptedVaultDir: cfg.decryptedVaultDir ?? defaultVaultDir,
    ...(cfg.ownerWxid ? { ownerWxid: cfg.ownerWxid } : {}),
  };
}

function runReadOnlySqliteJson(
  sqliteBin: string,
  dbPath: string,
  sql: string,
): { ok: true; rows: Array<Record<string, unknown>> } | { ok: false; error: string } {
  const resolvedDbPath = resolve(dbPath);
  const fileUriBase = pathToFileURL(resolvedDbPath).href;
  // Use RFC-encoded SQLite URI with ?mode=ro (no -readonly flag, which fails with exit 14
  // on Apple sqlite3 3.54+ for WAL-header decrypted snapshots without a -shm file).
  const attempts = [
    ["-json", `${fileUriBase}?mode=ro`, sql],
    ["-json", `${fileUriBase}?mode=ro&immutable=1`, sql],
  ];

  let res = spawnSync(sqliteBin, attempts[0], {
    encoding: "utf8",
    timeout: SUBPROCESS_TIMEOUT_MS,
    maxBuffer: SUBPROCESS_MAX_BUFFER,
    shell: false,
  });

  if (
    !res.error &&
    res.status !== 0 &&
    /unable to open database file|readonly|cannot open|\(14\)/i.test(`${res.stderr || ""}\n${res.stdout || ""}`)
  ) {
    res = spawnSync(sqliteBin, attempts[1], {
      encoding: "utf8",
      timeout: SUBPROCESS_TIMEOUT_MS,
      maxBuffer: SUBPROCESS_MAX_BUFFER,
      shell: false,
    });
  }

  if (res.error) {
    const code = (res.error as NodeJS.ErrnoException).code;
    return { ok: false, error: code === "ENOENT" ? "SQLITE_BIN_NOT_FOUND" : res.error.message };
  }
  if (res.status !== 0) {
    const errMsg = (res.stderr || res.stdout || `sqlite3_exit_${res.status}`).trim().slice(0, 240);
    return { ok: false, error: errMsg };
  }

  const stdout = (res.stdout || "").trim();
  if (!stdout) {
    return { ok: true, rows: [] };
  }
  try {
    const parsed = JSON.parse(stdout) as unknown;
    if (Array.isArray(parsed)) {
      return {
        ok: true,
        rows: parsed.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object")),
      };
    }
    return { ok: true, rows: [] };
  } catch {
    return { ok: false, error: "SQLITE_INVALID_JSON_OUTPUT" };
  }
}

function matchesTriggerTags(texts: Array<string | undefined>, triggerTags: readonly string[]): string[] {
  const normalizedTags = triggerTags.map((t) => t.trim()).filter(Boolean);
  if (normalizedTags.length === 0) return [];
  const haystack = texts.filter(Boolean).join("\n").toLowerCase();
  if (!haystack) return [];
  const matched: string[] = [];
  for (const tag of normalizedTags) {
    if (haystack.includes(tag.toLowerCase())) {
      matched.push(tag);
    }
  }
  return dedupeStrings(matched);
}

// ---------------------------------------------------------------------------
// 1. Pure Fail-Closed WeChat Moments XML Parser
// ---------------------------------------------------------------------------

export function parseWeChatMomentVisibility(timelineBody: string): {
  visibility: InboundVisibility;
  visibilityRaw: string;
  extFlag?: string;
} {
  // Strip untrusted body/nested blocks BEFORE inspecting TimelineObject privacy header tags
  // so user prose, titles, nicknames, locations, comments, or media entries can never spoof <private>0</private>.
  const scope = timelineBody
    .replace(/<ContentObject\b[^>]*>[\s\S]*?<\/ContentObject>/gi, "")
    .replace(/<contentDesc\b[^>]*>[\s\S]*?<\/contentDesc>/gi, "")
    .replace(/<mediaList\b[^>]*>[\s\S]*?<\/mediaList>/gi, "")
    .replace(/<nickname\b[^>]*>[\s\S]*?<\/nickname>/gi, "")
    .replace(/<location\b[^>]*>[\s\S]*?<\/location>/gi, "")
    .replace(/<commentList\b[^>]*>[\s\S]*?<\/commentList>/gi, "")
    .replace(/<comment\b[^>]*>[\s\S]*?<\/comment>/gi, "");

  const extFlagMatches = extractAllTagTexts(scope, "extFlag").filter((v) => /^-?\d{1,16}$/.test(v));
  const extFlag = extFlagMatches[0];
  const extSuffix = extFlag && extFlag !== "0" ? `;extFlag=${extFlag}` : "";

  const privateValues = [...extractAllTagTexts(scope, "private"), ...extractAllTagTexts(scope, "isPrivate")];

  // 1. Check ALL <private>/<isPrivate> matches in header: if ANY is "1" or "true" -> "private"
  if (privateValues.some((v) => v === "1" || v.toLowerCase() === "true")) {
    return {
      visibility: "private",
      visibilityRaw: `private=1${extSuffix}`,
      ...(extFlag !== undefined ? { extFlag } : {}),
    };
  }

  // 2. Group / blacklist / tag-based / partial visibility tags or positive count tags -> "group_restricted"
  const restrictedTags = [
    "blackList",
    "groupUser",
    "groupUserList",
    "publicUser",
    "blackContactTagIdList",
    "groupContactTagIdList",
    "withUserList",
  ] as const;
  const presentRestricted: string[] = [];
  for (const tag of restrictedTags) {
    if (hasNonEmptyTagContent(scope, tag)) {
      presentRestricted.push(`${tag}_present`);
    }
  }
  const restrictedCountTags = ["blackListCount", "groupUserCount", "publicUserCount", "groupCount"] as const;
  for (const tag of restrictedCountTags) {
    for (const val of extractAllTagTexts(scope, tag)) {
      const count = Number(val);
      if (Number.isFinite(count) && count > 0) {
        presentRestricted.push(`${tag}=${count}`);
      }
    }
  }
  if (presentRestricted.length > 0) {
    return {
      visibility: "group_restricted",
      visibilityRaw: `${presentRestricted.join(",")}${extSuffix}`,
      ...(extFlag !== undefined ? { extFlag } : {}),
    };
  }

  // 3. Inspect extFlag privacy/group restriction bitmask: bit 0 ((num & 1) !== 0) -> "group_restricted"
  for (const rawExt of extFlagMatches) {
    const num = Number.parseInt(rawExt, 10);
    if (Number.isFinite(num) && (num & 1) !== 0) {
      return {
        visibility: "group_restricted",
        visibilityRaw: `extFlag_restricted;extFlag=${rawExt}`,
        extFlag: rawExt,
      };
    }
  }

  // 4. Explicit public confirmation ONLY when at least one <private>/<isPrivate> tag is present
  //    and EVERY match cleanly equals "0" or "false"
  if (privateValues.length > 0 && privateValues.every((v) => v === "0" || v.toLowerCase() === "false")) {
    return {
      visibility: "public",
      visibilityRaw: `private=0${extSuffix}`,
      ...(extFlag !== undefined ? { extFlag } : {}),
    };
  }

  // 5. Fail-Closed: missing or ambiguous <private> tag -> "unknown"
  const firstAmbiguous = privateValues.find((v) => v !== "0" && v.toLowerCase() !== "false");
  const diag =
    privateValues.length === 0
      ? "missing_private_tag"
      : `ambiguous_private=${(firstAmbiguous ?? "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 16) || "empty"}`;

  return {
    visibility: "unknown",
    visibilityRaw: `${diag}${extSuffix}`,
    ...(extFlag !== undefined ? { extFlag } : {}),
  };
}

function parseWeChatMomentMedia(contentObjectXml: string): CanonicalMediaItem[] {
  const mediaListXml = extractFirstTagRaw(contentObjectXml, "mediaList");
  if (!mediaListXml) return [];

  const mediaBlocks = extractAllBlocks(mediaListXml, "media");
  const items: CanonicalMediaItem[] = [];

  for (const block of mediaBlocks) {
    const typeText = extractFirstTagText(block, "type") ?? "";
    const kind: CanonicalMediaItem["kind"] = typeText === "4" || typeText === "6" ? "video" : "image";

    const urlMatch = block.match(/<url\b([^>]*)>([\s\S]*?)<\/url>/i);
    const urlAttrs = urlMatch ? parseXmlAttributes(urlMatch[1] ?? "") : {};
    const urlRaw = urlMatch?.[2] !== undefined ? decodeXmlEntities(urlMatch[2]).trim() : undefined;
    const url = normalizeHttpUrl(urlRaw);

    const thumbRaw = extractFirstTagText(block, "thumb");
    const thumbUrl = normalizeHttpUrl(thumbRaw);

    const md5Tag = extractFirstTagText(block, "md5");
    const md5 = (md5Tag || urlAttrs.md5 || "").trim() || undefined;

    const encIdxRaw = urlAttrs.enc_idx;
    const encIdxNum = encIdxRaw !== undefined && encIdxRaw !== "" ? Number(encIdxRaw) : Number.NaN;
    const encrypted = Number.isFinite(encIdxNum) && encIdxNum > 0;

    if (!url && !thumbUrl && !md5 && !encrypted) continue;

    items.push({
      kind,
      ...(url ? { url } : {}),
      ...(thumbUrl ? { thumbUrl } : {}),
      ...(md5 ? { md5 } : {}),
      ...(encrypted ? { encrypted: true, encryptedHint: "wechat_sns_cdn_encrypted" } : {}),
    });
  }

  return items;
}

export function parseWeChatMomentXml(xml: string, tid: string, dbUser: string): CanonicalInboundPost {
  const capturedAt = new Date().toISOString();
  const timelineBody = extractFirstTagRaw(xml, "TimelineObject") ?? xml;
  const contentObjectXml = extractFirstTagRaw(timelineBody, "ContentObject") ?? "";

  const username = extractFirstTagText(timelineBody, "username") || dbUser.trim() || undefined;
  const nickname = extractFirstTagText(timelineBody, "nickname") || undefined;
  const createTimeRaw = extractFirstTagText(timelineBody, "createTime");
  const contentDesc = extractFirstTagText(timelineBody, "contentDesc") ?? "";

  const contentTitle = extractFirstTagText(contentObjectXml, "title") || undefined;
  const contentUrlRaw = extractFirstTagText(contentObjectXml, "contentUrl");
  const contentUrl = normalizeHttpUrl(contentUrlRaw);
  const contentStyle = extractFirstTagText(contentObjectXml, "contentStyle") || undefined;
  const contentSubStyle = extractFirstTagText(contentObjectXml, "contentSubStyle") || undefined;

  const { visibility, visibilityRaw, extFlag } = parseWeChatMomentVisibility(timelineBody);
  const media = parseWeChatMomentMedia(contentObjectXml);
  const links = dedupeStrings([contentUrl, ...extractInlineUrls(contentDesc)]);
  const rawTags = extractHashtags(contentDesc);

  const createdAt = toIsoTimestamp(createTimeRaw, capturedAt);
  const metadata: Record<string, unknown> = {};
  if (contentStyle !== undefined) metadata.contentStyle = contentStyle;
  if (contentSubStyle !== undefined) metadata.contentSubStyle = contentSubStyle;
  if (extFlag !== undefined) metadata.extFlag = extFlag;

  return {
    originPlatform: "WECHAT_MOMENTS",
    sourceKind: "wechat_moments",
    originNativeId: String(tid).trim(),
    ...(username ? { authorId: username } : {}),
    ...(nickname ? { authorName: nickname } : {}),
    ...(contentTitle ? { title: contentTitle } : {}),
    content: contentDesc || contentTitle || "",
    links,
    media,
    visibility,
    visibilityRaw,
    createdAt,
    capturedAt,
    ...(contentUrl ? { sourceUrl: contentUrl } : {}),
    ...(rawTags.length > 0 ? { rawTags } : {}),
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
  };
}

// ---------------------------------------------------------------------------
// 2. Read-Only Local sns.db Poller
// ---------------------------------------------------------------------------

export interface PollWeChatMomentsOptions {
  decryptedVaultDir?: string;
  ownerWxid?: string;
  cursor?: string;
  limit?: number;
  sqliteBin?: string;
}

export interface PollWeChatMomentsResult {
  ok: boolean;
  posts: CanonicalInboundPost[];
  nextCursor?: string;
  inspectedCount: number;
  skippedReason?: string;
  error?: string;
}

async function locateSnsDb(vaultDir: string): Promise<string | undefined> {
  const candidates = [join(vaultDir, "sns.db"), join(vaultDir, "sns", "sns.db")];
  for (const candidate of candidates) {
    if (await fileExists(candidate)) return candidate;
  }
  return undefined;
}

export async function pollWeChatMomentsSource(opts: PollWeChatMomentsOptions = {}): Promise<PollWeChatMomentsResult> {
  const { decryptedVaultDir, ownerWxid } = await resolveLocalVaultDefaults(opts);
  const cursor = opts.cursor?.trim() || undefined;

  const snsDbPath = await locateSnsDb(decryptedVaultDir);
  if (!snsDbPath) {
    return {
      ok: true,
      posts: [],
      ...(cursor ? { nextCursor: cursor } : {}),
      inspectedCount: 0,
      skippedReason: "vault_not_found",
    };
  }

  if (!ownerWxid) {
    return {
      ok: true,
      posts: [],
      ...(cursor ? { nextCursor: cursor } : {}),
      inspectedCount: 0,
      skippedReason: "owner_wxid_missing",
    };
  }

  if (!SAFE_WXID_RE.test(ownerWxid)) {
    return {
      ok: false,
      posts: [],
      ...(cursor ? { nextCursor: cursor } : {}),
      inspectedCount: 0,
      error: "INVALID_OWNER_WXID",
    };
  }

  const sqliteBin = opts.sqliteBin?.trim() || "sqlite3";
  const limit = clampLimit(opts.limit, 50, 500);
  const fetchLimit = clampLimit(Math.max(limit * 4, 100), 100, 1000);
  // macOS WeChat 4.x xwechat_files folder wxids often include a trailing _<4+hex> suffix
  // while SnsTimeLine.user_name stores the bare wxid; match both safely.
  const strippedWxid = ownerWxid.replace(/_[0-9a-f]{4,}$/i, "");
  const ownerWxidCandidates = [...new Set([ownerWxid, strippedWxid].filter((w) => w && SAFE_WXID_RE.test(w)))];
  const wxidInSql = ownerWxidCandidates.map((w) => `'${escapeSqlStringLiteral(w)}'`).join(", ");

  // Discover the moments table name safely (supports SnsTimeLine and SnsInfo schemas)
  const tablesRes = runReadOnlySqliteJson(
    sqliteBin,
    snsDbPath,
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('SnsTimeLine', 'SnsInfo', 'wc_sns_timeline');",
  );
  if (!tablesRes.ok) {
    return {
      ok: false,
      posts: [],
      ...(cursor ? { nextCursor: cursor } : {}),
      inspectedCount: 0,
      error: tablesRes.error,
    };
  }

  const tableNames = new Set(tablesRes.rows.map((r) => (typeof r.name === "string" ? r.name : "")).filter(Boolean));
  const targetTable = tableNames.has("SnsTimeLine")
    ? "SnsTimeLine"
    : tableNames.has("SnsInfo")
      ? "SnsInfo"
      : tableNames.has("wc_sns_timeline")
        ? "wc_sns_timeline"
        : undefined;

  if (!targetTable) {
    return {
      ok: true,
      posts: [],
      ...(cursor ? { nextCursor: cursor } : {}),
      inspectedCount: 0,
      skippedReason: "sns_table_not_found",
    };
  }

  const userCol = targetTable === "SnsInfo" ? "userName" : "user_name";
  const selectPrefix = targetTable === "SnsTimeLine" ? "CAST(tid AS TEXT) AS tid_text, *" : "*";
  const sql = `SELECT ${selectPrefix} FROM "${targetTable}" WHERE "${userCol}" IN (${wxidInSql}) ORDER BY rowid DESC LIMIT ${fetchLimit};`;
  const queryRes = runReadOnlySqliteJson(sqliteBin, snsDbPath, sql);
  if (!queryRes.ok) {
    return {
      ok: false,
      posts: [],
      ...(cursor ? { nextCursor: cursor } : {}),
      inspectedCount: 0,
      error: queryRes.error,
    };
  }

  const cursorTsMs = toTimestampMs(cursor);
  const parsedEntries: Array<{ post: CanonicalInboundPost; tsMs: number }> = [];

  for (const row of queryRes.rows) {
    const rawXml = (typeof row.content === "string" && row.content) || (typeof row.xml === "string" && row.xml) || "";
    if (!rawXml.trim()) continue;

    const rawTid = row.tid_text ?? row.tid ?? row.snsId ?? row.sns_id ?? row.id ?? row.rowid;
    const tid =
      rawTid !== undefined && rawTid !== null && String(rawTid).trim()
        ? String(rawTid).trim()
        : createHash("sha256").update(rawXml, "utf8").digest("hex").slice(0, 24);

    const dbUser =
      (typeof row.user_name === "string" && row.user_name) ||
      (typeof row.userName === "string" && row.userName) ||
      ownerWxid;

    const post = parseWeChatMomentXml(rawXml, tid, dbUser);

    // Enforce SQLite row-level privacy flags even if XML says <private>0</private>
    if (
      isRowPrivateFlagTruthy(row.pravited) ||
      isRowPrivateFlagTruthy(row.localPrivate) ||
      isRowPrivateFlagTruthy(row.local_private) ||
      isRowPrivateFlagTruthy(row.is_private) ||
      isRowPrivateFlagTruthy(row.private)
    ) {
      post.visibility = "private";
      post.visibilityRaw = `${post.visibilityRaw ? `${post.visibilityRaw};` : ""}db_row_private=1`;
    }

    // Prefer XML createTime, fall back to DB create_time / timestamp columns if present
    const rowTsMs =
      toTimestampMs(extractFirstTagText(rawXml, "createTime")) ??
      toTimestampMs(row.create_time as string | number | undefined) ??
      toTimestampMs(row.createTime as string | number | undefined) ??
      toTimestampMs(row.timestamp as string | number | undefined) ??
      toTimestampMs(post.createdAt) ??
      Date.now();

    post.createdAt = new Date(rowTsMs).toISOString();

    if (cursorTsMs !== undefined && rowTsMs <= cursorTsMs) {
      continue;
    }

    parsedEntries.push({ post, tsMs: rowTsMs });
  }

  // Sort ascending by timestamp (tie-break by originNativeId)
  parsedEntries.sort((a, b) => {
    if (a.tsMs !== b.tsMs) return a.tsMs - b.tsMs;
    return a.post.originNativeId.localeCompare(b.post.originNativeId);
  });

  // When polling with a cursor, advance chronologically from oldest unseen;
  // when polling without a cursor, return the newest `limit` moments (still chronological ascending).
  const sliced = cursorTsMs !== undefined ? parsedEntries.slice(0, limit) : parsedEntries.slice(-limit);
  const lastEntry = sliced[sliced.length - 1];
  const nextCursor = lastEntry ? formatNextCursor(lastEntry.tsMs, cursor) : cursor;

  return {
    ok: true,
    posts: sliced.map((e) => e.post),
    ...(nextCursor ? { nextCursor } : {}),
    inspectedCount: queryRes.rows.length,
  };
}

// ---------------------------------------------------------------------------
// 3. Read-Only WeChat filehelper & favorite.db Pollers
// ---------------------------------------------------------------------------

export interface PollWeChatFileHelperOptions {
  decryptedVaultDir?: string;
  ownerWxid?: string;
  cursor?: string;
  limit?: number;
  triggerTags?: string[];
  wechatVaultBin?: string;
  sqliteBin?: string;
  preferCli?: boolean;
}

export interface PollWeChatFileHelperResult {
  ok: boolean;
  posts: CanonicalInboundPost[];
  nextCursor?: string;
  inspectedCount: number;
  skippedReason?: string;
  error?: string;
}

interface RawFileHelperMessage {
  id: string;
  content: string;
  timestampMs: number;
  isOwner: boolean;
  authorId?: string;
  authorName?: string;
  media?: CanonicalMediaItem[];
}

function tryWeChatVaultCliJson(
  cliBin: string,
  args: string[],
): { available: boolean; rows?: Array<Record<string, unknown>>; error?: string } {
  const res = spawnSync(cliBin, args, {
    encoding: "utf8",
    timeout: SUBPROCESS_TIMEOUT_MS,
    maxBuffer: SUBPROCESS_MAX_BUFFER,
    shell: false,
  });

  if (res.error) {
    const code = (res.error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { available: false };
    return { available: true, error: res.error.message };
  }
  if (res.status !== 0) {
    return {
      available: true,
      error: (res.stderr || res.stdout || `wechat_vault_exit_${res.status}`).trim().slice(0, 240),
    };
  }
  const stdout = (res.stdout || "").trim();
  if (!stdout) return { available: true, rows: [] };
  try {
    const parsed = JSON.parse(stdout) as unknown;
    if (Array.isArray(parsed)) {
      return {
        available: true,
        rows: parsed.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object")),
      };
    }
    if (parsed && typeof parsed === "object") {
      const obj = parsed as Record<string, unknown>;
      const list = obj.messages ?? obj.items ?? obj.favorites ?? obj.data;
      if (Array.isArray(list)) {
        return {
          available: true,
          rows: list.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object")),
        };
      }
    }
    return { available: true, rows: [] };
  } catch {
    return { available: true, error: "WECHAT_VAULT_INVALID_JSON" };
  }
}

function normalizeFileHelperRow(row: Record<string, unknown>, ownerWxid?: string): RawFileHelperMessage | null {
  const rawContent =
    (typeof row.content === "string" && row.content) ||
    (typeof row.message_content === "string" && row.message_content) ||
    (typeof row.text === "string" && row.text) ||
    (typeof row.strContent === "string" && row.strContent) ||
    "";
  const content = rawContent.trim();
  if (!content) return null;

  const sender =
    (typeof row.sender === "string" && row.sender.trim()) ||
    (typeof row.sender_username === "string" && row.sender_username.trim()) ||
    (typeof row.from === "string" && row.from.trim()) ||
    (typeof row.user_name === "string" && row.user_name.trim()) ||
    undefined;

  const isSelfFlag = row.is_self ?? row.isSelf ?? row.is_sender ?? row.isSender ?? row.IsSender;
  let isOwner: boolean;
  if (typeof isSelfFlag === "boolean") {
    isOwner = isSelfFlag;
  } else if (typeof isSelfFlag === "number") {
    isOwner = isSelfFlag === 1;
  } else if (sender && ownerWxid) {
    isOwner = sender === ownerWxid;
  } else if (sender && sender.toLowerCase() === "filehelper") {
    isOwner = false;
  } else {
    // Messages in filehelper chat without explicit incoming flag default to owner-authored
    isOwner = true;
  }

  const tsMs =
    toTimestampMs(row.create_time as string | number | undefined) ??
    toTimestampMs(row.createTime as string | number | undefined) ??
    toTimestampMs(row.timestamp as string | number | undefined) ??
    toTimestampMs(row.time as string | number | undefined) ??
    Date.now();

  const rawId = row.server_id ?? row.local_id ?? row.msg_id ?? row.msgId ?? row.id ?? row.rowid;
  const id =
    rawId !== undefined && rawId !== null && String(rawId).trim()
      ? String(rawId).trim()
      : createHash("sha256")
          .update(`fh|${tsMs}|${content.slice(0, 200)}`)
          .digest("hex")
          .slice(0, 24);

  const authorName =
    (typeof row.sender_name === "string" && row.sender_name.trim()) ||
    (typeof row.nickname === "string" && row.nickname.trim()) ||
    undefined;

  return {
    id,
    content,
    timestampMs: tsMs,
    isOwner,
    ...(sender || ownerWxid ? { authorId: sender || ownerWxid } : {}),
    ...(authorName ? { authorName } : {}),
  };
}

async function listMessageDbPaths(vaultDir: string): Promise<string[]> {
  const dirsToCheck = [join(vaultDir, "message"), vaultDir];
  const found: string[] = [];
  for (const dir of dirsToCheck) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isFile() && /^message_\d+\.db$/i.test(entry.name)) {
        found.push(join(dir, entry.name));
      }
    }
    if (found.length > 0) break;
  }
  return found.sort();
}

function queryFileHelperFromMessageDbs(
  dbPaths: string[],
  sqliteBin: string,
  limit: number,
  ownerWxid?: string,
): { ok: true; messages: RawFileHelperMessage[] } | { ok: false; error: string } {
  const safeLimit = clampLimit(limit, 50, 1000);
  const fhHash = createHash("md5").update("filehelper", "utf8").digest("hex");
  const exactTableCandidates = [`Msg_${fhHash}`, `Chat_${fhHash}`];
  const dedicatedTableRe = new RegExp(`^(?:(?:msg|chat)_${fhHash}|filehelper)$`, "i");
  const messages: RawFileHelperMessage[] = [];

  for (const dbPath of dbPaths) {
    const resolvedDbPath = resolve(dbPath);
    const tablesRes = runReadOnlySqliteJson(
      sqliteBin,
      resolvedDbPath,
      "SELECT name FROM sqlite_master WHERE type='table';",
    );
    if (!tablesRes.ok) {
      return { ok: false, error: tablesRes.error };
    }
    const tableList = tablesRes.rows
      .map((r) => (typeof r.name === "string" ? r.name : ""))
      .filter((name) => Boolean(name) && !name.startsWith("sqlite_"));
    const tableSet = new Set(tableList);

    let chosenTable = exactTableCandidates.find((t) => tableSet.has(t));
    if (!chosenTable) {
      chosenTable = tableList.find((t) => t.toLowerCase() === `msg_${fhHash}` || t.toLowerCase() === `chat_${fhHash}`);
    }
    if (!chosenTable) {
      chosenTable = tableList.find((t) => /^(msg|messages|filehelper)$/i.test(t));
    }
    if (!chosenTable) continue;

    // Validate table identifier strictly before quoting
    if (!/^[A-Za-z0-9_]+$/.test(chosenTable)) continue;

    const isDedicatedFileHelperTable = dedicatedTableRe.test(chosenTable);
    const sql = `SELECT * FROM "${chosenTable}" ORDER BY rowid DESC LIMIT ${safeLimit};`;
    const rowsRes = runReadOnlySqliteJson(sqliteBin, resolvedDbPath, sql);
    if (!rowsRes.ok) continue;

    for (const row of rowsRes.rows) {
      const talker =
        (typeof row.talker === "string" && row.talker.trim()) ||
        (typeof row.strTalker === "string" && row.strTalker.trim()) ||
        (typeof row.chat_username === "string" && row.chat_username.trim()) ||
        (typeof row.username === "string" && row.username.trim()) ||
        undefined;

      // Fail-closed for generic msg/messages tables: require explicit talker == "filehelper"
      if (isDedicatedFileHelperTable) {
        if (talker && talker.toLowerCase() !== "filehelper") continue;
      } else {
        if (!talker || talker.toLowerCase() !== "filehelper") continue;
      }

      const normalized = normalizeFileHelperRow(row, ownerWxid);
      if (normalized) messages.push(normalized);
    }
  }

  return { ok: true, messages };
}

export async function pollWeChatFileHelperSource(
  opts: PollWeChatFileHelperOptions = {},
): Promise<PollWeChatFileHelperResult> {
  const cursor = opts.cursor?.trim() || undefined;
  const limit = clampLimit(opts.limit, 50, 500);
  const fetchLimit = clampLimit(Math.max(limit * 4, 100), 100, 1000);
  const triggerTags = opts.triggerTags ?? [...DEFAULT_WECHAT_TRIGGER_TAGS];
  const cliBin = opts.wechatVaultBin?.trim() || "wechat-vault";
  const sqliteBin = opts.sqliteBin?.trim() || "sqlite3";

  const { decryptedVaultDir, ownerWxid } = await resolveLocalVaultDefaults(opts);

  let rawMessages: RawFileHelperMessage[] | undefined;

  // Prefer CLI when installed and no explicit decryptedVaultDir override was provided (unless preferCli is true)
  const shouldTryCli = opts.preferCli === true || !opts.decryptedVaultDir?.trim();
  if (shouldTryCli) {
    const cliRes = tryWeChatVaultCliJson(cliBin, [
      "history",
      "--username",
      "filehelper",
      "--limit",
      String(fetchLimit),
      "--format",
      "json",
    ]);
    if (cliRes.available && cliRes.rows) {
      rawMessages = cliRes.rows
        .map((row) => normalizeFileHelperRow(row, ownerWxid))
        .filter((m): m is RawFileHelperMessage => Boolean(m));
    }
  }

  if (rawMessages === undefined) {
    const dbPaths = await listMessageDbPaths(decryptedVaultDir);
    if (dbPaths.length === 0) {
      return {
        ok: true,
        posts: [],
        ...(cursor ? { nextCursor: cursor } : {}),
        inspectedCount: 0,
        skippedReason: "vault_not_found",
      };
    }
    const dbRes = queryFileHelperFromMessageDbs(dbPaths, sqliteBin, fetchLimit, ownerWxid);
    if (!dbRes.ok) {
      return {
        ok: false,
        posts: [],
        ...(cursor ? { nextCursor: cursor } : {}),
        inspectedCount: 0,
        error: dbRes.error,
      };
    }
    rawMessages = dbRes.messages;
  }

  const cursorTsMs = toTimestampMs(cursor);
  const capturedAt = new Date().toISOString();
  const entries: Array<{ post: CanonicalInboundPost; tsMs: number }> = [];

  for (const msg of rawMessages) {
    if (!msg.isOwner) continue;
    if (cursorTsMs !== undefined && msg.timestampMs <= cursorTsMs) continue;

    const matchedTags = matchesTriggerTags([msg.content], triggerTags);
    if (matchedTags.length === 0) continue;

    const links = extractInlineUrls(msg.content);
    const allTags = dedupeStrings([...matchedTags, ...extractHashtags(msg.content)]);

    const post: CanonicalInboundPost = {
      originPlatform: "WECHAT_FILEHELPER",
      sourceKind: "wechat_filehelper",
      originNativeId: msg.id,
      ...(msg.authorId ? { authorId: msg.authorId } : {}),
      ...(msg.authorName ? { authorName: msg.authorName } : {}),
      content: msg.content,
      links,
      media: msg.media ?? [],
      visibility: "public",
      visibilityRaw: "filehelper_trigger_tag",
      createdAt: new Date(msg.timestampMs).toISOString(),
      capturedAt,
      ...(links[0] ? { sourceUrl: links[0] } : {}),
      ...(allTags.length > 0 ? { rawTags: allTags } : {}),
    };

    entries.push({ post, tsMs: msg.timestampMs });
  }

  entries.sort((a, b) => {
    if (a.tsMs !== b.tsMs) return a.tsMs - b.tsMs;
    return a.post.originNativeId.localeCompare(b.post.originNativeId);
  });

  const sliced = entries.slice(0, limit);
  const lastEntry = sliced[sliced.length - 1];
  const nextCursor = lastEntry ? formatNextCursor(lastEntry.tsMs, cursor) : cursor;

  return {
    ok: true,
    posts: sliced.map((e) => e.post),
    ...(nextCursor ? { nextCursor } : {}),
    inspectedCount: rawMessages.length,
  };
}

export interface PollWeChatFavoriteOptions {
  decryptedVaultDir?: string;
  ownerWxid?: string;
  cursor?: string;
  limit?: number;
  triggerTags?: string[];
  wechatVaultBin?: string;
  sqliteBin?: string;
  preferCli?: boolean;
  includeUntagged?: boolean;
}

export interface PollWeChatFavoriteResult {
  ok: boolean;
  posts: CanonicalInboundPost[];
  nextCursor?: string;
  inspectedCount: number;
  skippedReason?: string;
  error?: string;
}

interface RawFavoriteRecord {
  id: string;
  title?: string;
  content: string;
  sourceUrl?: string;
  tags: string[];
  timestampMs: number;
  authorId?: string;
  authorName?: string;
}

function normalizeFavoriteRow(row: Record<string, unknown>, ownerWxid?: string): RawFavoriteRecord | null {
  const xmlPayload =
    (typeof row.xml === "string" && row.xml) ||
    (typeof row.xml_content === "string" && row.xml_content) ||
    (typeof row.fav_xml === "string" && row.fav_xml) ||
    "";

  const title =
    (typeof row.title === "string" && row.title.trim()) ||
    (xmlPayload ? extractFirstTagText(xmlPayload, "title") : undefined) ||
    undefined;

  const content =
    (typeof row.content === "string" && row.content.trim()) ||
    (typeof row.desc === "string" && row.desc.trim()) ||
    (typeof row.text === "string" && row.text.trim()) ||
    (xmlPayload ? extractFirstTagText(xmlPayload, "desc") || extractFirstTagText(xmlPayload, "datadesc") : undefined) ||
    title ||
    "";

  if (!content.trim() && !title) return null;

  const rawUrl =
    (typeof row.url === "string" && row.url) ||
    (typeof row.link === "string" && row.link) ||
    (typeof row.source_url === "string" && row.source_url) ||
    (xmlPayload ? extractFirstTagText(xmlPayload, "link") : undefined);
  const sourceUrl = normalizeHttpUrl(rawUrl);

  const rowTags: string[] = [];
  if (Array.isArray(row.tags)) {
    for (const t of row.tags) {
      if (typeof t === "string" && t.trim()) rowTags.push(t.trim());
    }
  } else if (typeof row.tags === "string" && row.tags.trim()) {
    for (const t of row.tags.split(/[,，\s]+/)) {
      if (t.trim()) rowTags.push(t.trim());
    }
  } else if (typeof row.tag_list === "string" && row.tag_list.trim()) {
    for (const t of row.tag_list.split(/[,，\s]+/)) {
      if (t.trim()) rowTags.push(t.trim());
    }
  }

  const tsMs =
    toTimestampMs(row.update_time as string | number | undefined) ??
    toTimestampMs(row.create_time as string | number | undefined) ??
    toTimestampMs(row.timestamp as string | number | undefined) ??
    toTimestampMs(row.time as string | number | undefined) ??
    Date.now();

  const rawId = row.fav_id ?? row.local_id ?? row.id ?? row.rowid;
  const id =
    rawId !== undefined && rawId !== null && String(rawId).trim()
      ? String(rawId).trim()
      : createHash("sha256")
          .update(`fav|${tsMs}|${title ?? ""}|${content.slice(0, 200)}`)
          .digest("hex")
          .slice(0, 24);

  const authorId =
    (typeof row.from_user === "string" && row.from_user.trim()) ||
    (typeof row.author_id === "string" && row.author_id.trim()) ||
    ownerWxid;

  return {
    id,
    ...(title ? { title } : {}),
    content: content.trim(),
    ...(sourceUrl ? { sourceUrl } : {}),
    tags: dedupeStrings(rowTags),
    timestampMs: tsMs,
    ...(authorId ? { authorId } : {}),
  };
}

async function locateFavoriteDb(vaultDir: string): Promise<string | undefined> {
  const candidates = [join(vaultDir, "favorite", "favorite.db"), join(vaultDir, "favorite.db")];
  for (const candidate of candidates) {
    if (await fileExists(candidate)) return candidate;
  }
  return undefined;
}

export async function pollWeChatFavoriteSource(
  opts: PollWeChatFavoriteOptions = {},
): Promise<PollWeChatFavoriteResult> {
  const cursor = opts.cursor?.trim() || undefined;
  const limit = clampLimit(opts.limit, 50, 500);
  const fetchLimit = clampLimit(Math.max(limit * 4, 100), 100, 1000);
  const triggerTags = opts.triggerTags ?? [...DEFAULT_WECHAT_TRIGGER_TAGS];
  const cliBin = opts.wechatVaultBin?.trim() || "wechat-vault";
  const sqliteBin = opts.sqliteBin?.trim() || "sqlite3";

  const { decryptedVaultDir, ownerWxid } = await resolveLocalVaultDefaults(opts);

  let rawRecords: RawFavoriteRecord[] | undefined;

  const shouldTryCli = opts.preferCli === true || !opts.decryptedVaultDir?.trim();
  if (shouldTryCli) {
    const cliRes = tryWeChatVaultCliJson(cliBin, ["favorites", "--format", "json"]);
    if (cliRes.available && cliRes.rows) {
      rawRecords = cliRes.rows
        .map((row) => normalizeFavoriteRow(row, ownerWxid))
        .filter((r): r is RawFavoriteRecord => Boolean(r));
    }
  }

  if (rawRecords === undefined) {
    const favDbPath = await locateFavoriteDb(decryptedVaultDir);
    if (!favDbPath) {
      return {
        ok: true,
        posts: [],
        ...(cursor ? { nextCursor: cursor } : {}),
        inspectedCount: 0,
        skippedReason: "vault_not_found",
      };
    }

    const tablesRes = runReadOnlySqliteJson(sqliteBin, favDbPath, "SELECT name FROM sqlite_master WHERE type='table';");
    if (!tablesRes.ok) {
      return {
        ok: false,
        posts: [],
        ...(cursor ? { nextCursor: cursor } : {}),
        inspectedCount: 0,
        error: tablesRes.error,
      };
    }

    const tableList = tablesRes.rows
      .map((r) => (typeof r.name === "string" ? r.name : ""))
      .filter((name) => Boolean(name) && !name.startsWith("sqlite_") && /^[A-Za-z0-9_]+$/.test(name));

    const preferred = ["FavItem", "fav_item", "favorites", "favorite_items"];
    const targetTable =
      preferred.find((p) => tableList.some((t) => t.toLowerCase() === p.toLowerCase())) ?? tableList[0];

    if (!targetTable) {
      return {
        ok: true,
        posts: [],
        ...(cursor ? { nextCursor: cursor } : {}),
        inspectedCount: 0,
        skippedReason: "favorite_table_not_found",
      };
    }

    const actualTable = tableList.find((t) => t.toLowerCase() === targetTable.toLowerCase()) ?? targetTable;
    const rowsRes = runReadOnlySqliteJson(
      sqliteBin,
      favDbPath,
      `SELECT * FROM "${actualTable}" ORDER BY rowid DESC LIMIT ${fetchLimit};`,
    );
    if (!rowsRes.ok) {
      return {
        ok: false,
        posts: [],
        ...(cursor ? { nextCursor: cursor } : {}),
        inspectedCount: 0,
        error: rowsRes.error,
      };
    }

    rawRecords = rowsRes.rows
      .map((row) => normalizeFavoriteRow(row, ownerWxid))
      .filter((r): r is RawFavoriteRecord => Boolean(r));
  }

  const cursorTsMs = toTimestampMs(cursor);
  const capturedAt = new Date().toISOString();
  const entries: Array<{ post: CanonicalInboundPost; tsMs: number }> = [];

  for (const rec of rawRecords) {
    if (cursorTsMs !== undefined && rec.timestampMs <= cursorTsMs) continue;

    const matchedTags = matchesTriggerTags([rec.title, rec.content, rec.tags.join(" ")], triggerTags);
    const triggerMatched = matchedTags.length > 0;

    if (!triggerMatched && opts.includeUntagged !== true) {
      continue;
    }

    const visibility: InboundVisibility = triggerMatched ? "public" : "private";
    const visibilityRaw = triggerMatched ? "favorite_trigger_tag" : "favorite_no_trigger_tag";
    const links = dedupeStrings([rec.sourceUrl, ...extractInlineUrls(rec.content)]);
    const allTags = dedupeStrings([...rec.tags, ...matchedTags, ...extractHashtags(rec.content)]);

    const post: CanonicalInboundPost = {
      originPlatform: "WECHAT_FAVORITE",
      sourceKind: "wechat_favorite",
      originNativeId: rec.id,
      ...(rec.authorId ? { authorId: rec.authorId } : {}),
      ...(rec.authorName ? { authorName: rec.authorName } : {}),
      ...(rec.title ? { title: rec.title } : {}),
      content: rec.content,
      links,
      media: [],
      visibility,
      visibilityRaw,
      createdAt: new Date(rec.timestampMs).toISOString(),
      capturedAt,
      ...(rec.sourceUrl ? { sourceUrl: rec.sourceUrl } : {}),
      ...(allTags.length > 0 ? { rawTags: allTags } : {}),
    };

    entries.push({ post, tsMs: rec.timestampMs });
  }

  entries.sort((a, b) => {
    if (a.tsMs !== b.tsMs) return a.tsMs - b.tsMs;
    return a.post.originNativeId.localeCompare(b.post.originNativeId);
  });

  const sliced = entries.slice(0, limit);
  const lastEntry = sliced[sliced.length - 1];
  const nextCursor = lastEntry ? formatNextCursor(lastEntry.tsMs, cursor) : cursor;

  return {
    ok: true,
    posts: sliced.map((e) => e.post),
    ...(nextCursor ? { nextCursor } : {}),
    inspectedCount: rawRecords.length,
  };
}

// ---------------------------------------------------------------------------
// 4. Official WeCom Customer Moments Poller (get_moment_list)
// ---------------------------------------------------------------------------

export interface PollWeComCustomerMomentsOptions {
  cursor?: string;
  startTimeSec?: number;
  endTimeSec?: number;
  filterType?: 0 | 1 | 2;
  creator?: string;
  limit?: number;
  fetchFn?: typeof fetch;
  apiBaseUrl?: string;
  accessToken?: string;
}

export interface PollWeComCustomerMomentsResult {
  ok: boolean;
  posts: CanonicalInboundPost[];
  nextCursor?: string;
  error?: string;
  errcode?: number;
}

interface WeComMomentListItem {
  moment_id?: string;
  creator?: string;
  create_time?: number;
  create_type?: number;
  visible_type?: number;
  text?: { content?: string };
  image?: Array<{ media_id?: string; url?: string }>;
  video?: { media_id?: string; thumb_media_id?: string; url?: string; thumb_url?: string };
  link?: { title?: string; url?: string };
}

interface WeComMomentListResponse {
  errcode?: number;
  errmsg?: string;
  next_cursor?: string;
  moment_list?: WeComMomentListItem[];
}

async function readLocalWeComConfigFile(): Promise<WeComMomentsLocalConfig | null> {
  const summary = await getLocalWeComMomentsConfigSummary();
  if (!summary.configured) return null;
  try {
    const filePath = join(resolvePostPilotHome(), "wecom-moments.json");
    const parsed = JSON.parse(await readFile(filePath, "utf8")) as Partial<WeComMomentsLocalConfig>;
    if (!parsed || (parsed.mode !== "direct" && parsed.mode !== "proxy" && parsed.mode !== "ssh_bridge")) {
      return null;
    }
    return {
      mode: parsed.mode,
      corpId: typeof parsed.corpId === "string" ? parsed.corpId.trim() : undefined,
      customerContactSecret:
        typeof parsed.customerContactSecret === "string" ? parsed.customerContactSecret.trim() : undefined,
      apiBaseUrl: typeof parsed.apiBaseUrl === "string" ? parsed.apiBaseUrl.trim() : undefined,
      proxyBaseUrl: typeof parsed.proxyBaseUrl === "string" ? parsed.proxyBaseUrl.trim() : undefined,
      proxyToken: typeof parsed.proxyToken === "string" ? parsed.proxyToken.trim() : undefined,
      defaultSenderMode: parsed.defaultSenderMode === "list" ? "list" : "all",
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

async function fetchWeComSourceAccessToken(
  cfg: WeComMomentsLocalConfig,
  fetchFn: typeof fetch,
  baseUrl: string,
  extraHeaders: Record<string, string>,
): Promise<{ ok: true; token: string } | { ok: false; errcode?: number; error: string }> {
  const cacheKey = `${baseUrl}::${cfg.corpId || "proxy"}`;
  const cached = wecomTokenCache.get(cacheKey);
  if (cached && cached.expiresAtMs - TOKEN_REFRESH_LEAD_MS > Date.now()) {
    return { ok: true, token: cached.token };
  }
  if (!cfg.corpId || !cfg.customerContactSecret) {
    return { ok: false, error: "WECOM_CREDENTIALS_INCOMPLETE" };
  }

  let res: Response;
  try {
    const url = `${baseUrl}/cgi-bin/gettoken?corpid=${encodeURIComponent(cfg.corpId)}&corpsecret=${encodeURIComponent(cfg.customerContactSecret)}`;
    res = await fetchFn(url, {
      method: "GET",
      headers: extraHeaders,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, error: "WECOM_TOKEN_REQUEST_FAILED" };
  }

  const data = (await res.json().catch(() => ({}))) as {
    errcode?: number;
    access_token?: string;
    expires_in?: number;
  };
  if (!res.ok || (typeof data.errcode === "number" && data.errcode !== 0) || !data.access_token) {
    return {
      ok: false,
      ...(typeof data.errcode === "number" ? { errcode: data.errcode } : {}),
      error: `WECOM_TOKEN_ERROR_${data.errcode ?? res.status}`,
    };
  }

  const expiresInMs = Math.max(60, Number(data.expires_in || 7200)) * 1000;
  wecomTokenCache.set(cacheKey, { token: data.access_token, expiresAtMs: Date.now() + expiresInMs });
  return { ok: true, token: data.access_token };
}

export async function pollWeComCustomerMoments(
  opts: PollWeComCustomerMomentsOptions = {},
): Promise<PollWeComCustomerMomentsResult> {
  const fetchFn = opts.fetchFn ?? fetch;
  let baseUrl: string | undefined;
  let extraHeaders: Record<string, string> = {};
  let accessToken = opts.accessToken?.trim();

  if (accessToken) {
    baseUrl = normalizeHttpUrl((opts.apiBaseUrl || DEFAULT_WECOM_API_BASE).replace(/\/+$/, ""));
    if (!baseUrl) {
      return { ok: false, error: "INVALID_WECOM_API_BASE", posts: [] };
    }
  } else {
    const cfg = await readLocalWeComConfigFile();
    if (!cfg) {
      return { ok: false, error: "WECOM_NOT_CONFIGURED", posts: [] };
    }
    if (cfg.mode === "ssh_bridge") {
      return { ok: false, error: "WECOM_SSH_BRIDGE_UNSUPPORTED_FOR_POLL", posts: [] };
    }
    if (cfg.mode === "proxy") {
      const candidate = (opts.apiBaseUrl || cfg.proxyBaseUrl || "").replace(/\/+$/, "");
      baseUrl = normalizeHttpUrl(candidate);
      if (!baseUrl) {
        return { ok: false, error: "WECOM_PROXY_URL_REQUIRED", posts: [] };
      }
      if (cfg.proxyToken) {
        extraHeaders = { Authorization: `Bearer ${cfg.proxyToken}` };
      }
    } else {
      const candidate = (opts.apiBaseUrl || cfg.apiBaseUrl || DEFAULT_WECOM_API_BASE).replace(/\/+$/, "");
      baseUrl = normalizeHttpUrl(candidate);
      if (!baseUrl) {
        return { ok: false, error: "INVALID_WECOM_API_BASE", posts: [] };
      }
    }

    const tok = await fetchWeComSourceAccessToken(cfg, fetchFn, baseUrl, extraHeaders);
    if (!tok.ok) {
      return {
        ok: false,
        error: tok.error,
        ...(tok.errcode !== undefined ? { errcode: tok.errcode } : {}),
        posts: [],
      };
    }
    accessToken = tok.token;
  }

  // Clamp start_time..end_time window to <= 29 days per WeCom 30-day API rule
  const nowSec = Math.floor(Date.now() / 1000);
  const endTimeSec = Math.floor(opts.endTimeSec ?? nowSec);
  let startTimeSec = Math.floor(opts.startTimeSec ?? endTimeSec - WECOM_MAX_WINDOW_SEC);
  if (endTimeSec - startTimeSec > WECOM_MAX_WINDOW_SEC) {
    startTimeSec = endTimeSec - WECOM_MAX_WINDOW_SEC;
  }
  if (startTimeSec > endTimeSec) {
    startTimeSec = endTimeSec;
  }

  const filterType: 0 | 1 | 2 = opts.filterType ?? 1;
  const limit = clampLimit(opts.limit, 20, 20);
  const body: Record<string, unknown> = {
    start_time: startTimeSec,
    end_time: endTimeSec,
    filter_type: filterType,
    limit,
  };
  if (opts.creator?.trim()) body.creator = opts.creator.trim();
  if (opts.cursor?.trim()) body.cursor = opts.cursor.trim();

  let res: Response;
  try {
    res = await fetchFn(
      `${baseUrl}/cgi-bin/externalcontact/get_moment_list?access_token=${encodeURIComponent(accessToken)}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...extraHeaders,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
  } catch {
    return { ok: false, error: "WECOM_MOMENT_LIST_REQUEST_FAILED", posts: [] };
  }

  const data = (await res.json().catch(() => ({}))) as WeComMomentListResponse;
  if (!res.ok || (typeof data.errcode === "number" && data.errcode !== 0)) {
    return {
      ok: false,
      error: `WECOM_API_ERROR_${data.errcode ?? res.status}`,
      ...(typeof data.errcode === "number" ? { errcode: data.errcode } : {}),
      posts: [],
    };
  }

  const capturedAt = new Date().toISOString();
  const posts: CanonicalInboundPost[] = [];

  for (const item of data.moment_list ?? []) {
    const momentId = String(item.moment_id ?? "").trim();
    if (!momentId) continue;

    const textContent = item.text?.content?.trim() || "";
    const linkTitle = item.link?.title?.trim() || undefined;
    const linkUrl = normalizeHttpUrl(item.link?.url);

    const media: CanonicalMediaItem[] = [];
    const imageMediaIds: string[] = [];

    for (const img of item.image ?? []) {
      const imgUrl = normalizeHttpUrl(img.url);
      if (img.media_id?.trim()) imageMediaIds.push(img.media_id.trim());
      media.push({
        kind: "image",
        ...(imgUrl ? { url: imgUrl } : {}),
      });
    }

    let videoMediaId: string | undefined;
    let videoThumbMediaId: string | undefined;
    if (item.video) {
      const videoUrl = normalizeHttpUrl(item.video.url);
      const thumbUrl = normalizeHttpUrl(item.video.thumb_url);
      if (item.video.media_id?.trim()) videoMediaId = item.video.media_id.trim();
      if (item.video.thumb_media_id?.trim()) videoThumbMediaId = item.video.thumb_media_id.trim();
      media.push({
        kind: "video",
        ...(videoUrl ? { url: videoUrl } : {}),
        ...(thumbUrl ? { thumbUrl } : {}),
      });
    }

    const links = dedupeStrings([linkUrl, ...extractInlineUrls(textContent)]);
    const rawTags = extractHashtags(textContent);
    const metadata: Record<string, unknown> = {
      filterType,
      ...(typeof item.create_type === "number" ? { createType: item.create_type } : {}),
      ...(typeof item.visible_type === "number" ? { visibleType: item.visible_type } : {}),
      ...(imageMediaIds.length > 0 ? { imageMediaIds } : {}),
      ...(videoMediaId ? { videoMediaId } : {}),
      ...(videoThumbMediaId ? { videoThumbMediaId } : {}),
    };

    posts.push({
      originPlatform: "WECOM_MOMENTS",
      sourceKind: "wecom_moments",
      originNativeId: momentId,
      ...(item.creator?.trim() ? { authorId: item.creator.trim() } : {}),
      ...(linkTitle ? { title: linkTitle } : {}),
      content: textContent || linkTitle || "",
      links,
      media,
      visibility: "public",
      visibilityRaw: `wecom_filter_type=${filterType}`,
      createdAt: toIsoTimestamp(item.create_time, capturedAt),
      capturedAt,
      ...(linkUrl ? { sourceUrl: linkUrl } : {}),
      ...(rawTags.length > 0 ? { rawTags } : {}),
      metadata,
    });
  }

  const nextCursor = data.next_cursor?.trim() || undefined;
  return {
    ok: true,
    posts,
    ...(nextCursor ? { nextCursor } : {}),
  };
}
