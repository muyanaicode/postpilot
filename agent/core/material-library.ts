// Two-tier Material & Reusable Media Library for PostPilot Agent Hub.
// Persists metadata atomically in <POSTPILOT_HOME>/material-library.json (0600)
// and stages local media assets via APFS copy-on-write clone in <POSTPILOT_HOME>/material-assets/.
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  constants as fsConstants,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { chmod, copyFile, mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { type MediaKind, detectMimeFromHeader, preflightMediaFile } from "./media-preflight.js";
import { getPlatformIntegrationSettings, resolvePlatformSettingsKey } from "./platform-settings.js";
import { getProfile } from "./profiles.js";

const execFileAsync = promisify(execFile);

export type MediaAssetKind = MediaKind;
export type MaterialContentType = "dynamic" | "article" | "video" | "podcast";
export type MaterialPackStatus = "active" | "archived";

export interface MediaGroup {
  id: string;
  name: string;
  description?: string;
  kind: MediaAssetKind | "mixed";
  isDefault?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MediaAsset {
  id: string;
  groupId: string;
  kind: MediaAssetKind;
  title: string;
  fileName: string;
  stagedPath: string;
  sourcePath?: string;
  coverPath?: string;
  sha256: string;
  mimeType?: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  durationSec?: number;
  aspectRatio?: string;
  aspectRatioValue?: number;
  tags: string[];
  favorite: boolean;
  useCount: number;
  lastUsedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface MaterialGroup {
  id: string;
  name: string;
  description?: string;
  brandGroupId?: string;
  defaultVoicePresetId?: string;
  defaultPlatforms?: string[];
  isDefault?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MaterialCommentItem {
  content: string;
  mediaPaths?: string[];
  delayMinutes?: number;
}

export interface MaterialPack {
  id: string;
  groupId: string;
  title: string;
  content: string;
  tags: string[];
  contentType: MaterialContentType;
  mediaIds: string[];
  mediaPaths: string[];
  coverPath?: string;
  targetPlatforms: string[];
  platformSettings: Record<string, Record<string, unknown>>;
  firstComment?: string;
  comments: MaterialCommentItem[];
  voicePresetId?: string;
  useCount: number;
  maxUseCount: number;
  status: MaterialPackStatus;
  lastUsedAt?: string;
  createdAt: string;
  updatedAt: string;
}

interface PersistedMaterialLibraryState {
  schema: "postpilot.material-library/v1";
  updatedAt: string;
  mediaGroups: MediaGroup[];
  mediaAssets: MediaAsset[];
  materialGroups: MaterialGroup[];
  materials: MaterialPack[];
}

export interface AddMediaAssetInput {
  filePath: string;
  groupId?: string;
  title?: string;
  kind?: MediaAssetKind;
  tags?: string[];
  favorite?: boolean;
  coverPath?: string;
  extractCover?: boolean;
  coverTimeSec?: number;
  allowDuplicateInGroup?: boolean;
}

export interface AddMediaAssetResult {
  asset: MediaAsset;
  deduplicated: boolean;
  coverExtracted: boolean;
}

export interface MediaAssetFilter {
  groupId?: string;
  kind?: MediaAssetKind;
  tags?: string[];
  favorite?: boolean;
  search?: string;
  minUseCount?: number;
  maxUseCount?: number;
  unusedOnly?: boolean;
  sortBy?: "createdAt" | "updatedAt" | "useCount" | "title";
  sortOrder?: "asc" | "desc";
}

export interface TransferMediaAssetsInput {
  assetIds: string[];
  targetGroupId: string;
  mode: "move" | "copy";
}

export interface TransferMediaAssetsResult {
  mode: "move" | "copy";
  targetGroupId: string;
  transferred: MediaAsset[];
  skippedIds: string[];
  missingIds: string[];
}

export interface DeleteMediaAssetsFilter {
  ids?: string[];
  groupId?: string;
  kind?: MediaAssetKind;
  tags?: string[];
  favorite?: boolean;
  minUseCount?: number;
  maxUseCount?: number;
  unusedOnly?: boolean;
  olderThanIso?: string;
  search?: string;
  all?: boolean;
  unlinkUnreferencedFiles?: boolean;
}

export interface DeleteMediaAssetsResult {
  deletedIds: string[];
  deletedCount: number;
  unlinkedFiles: string[];
}

export interface CreateMaterialPackInput {
  groupId?: string;
  title: string;
  content: string;
  tags?: string[];
  contentType?: MaterialContentType;
  mediaIds?: string[];
  mediaPaths?: string[];
  coverPath?: string;
  targetPlatforms?: string[];
  platformSettings?: Record<string, Record<string, unknown>>;
  firstComment?: string;
  comments?: Array<string | MaterialCommentItem>;
  voicePresetId?: string;
  maxUseCount?: number;
  status?: MaterialPackStatus;
}

export interface UpdateMaterialPackPatch {
  groupId?: string;
  title?: string;
  content?: string;
  tags?: string[];
  contentType?: MaterialContentType;
  mediaIds?: string[];
  mediaPaths?: string[];
  coverPath?: string | null;
  targetPlatforms?: string[];
  platformSettings?: Record<string, Record<string, unknown>>;
  firstComment?: string | null;
  comments?: Array<string | MaterialCommentItem>;
  voicePresetId?: string | null;
  maxUseCount?: number;
  status?: MaterialPackStatus;
}

export interface MaterialPackFilter {
  groupId?: string;
  status?: MaterialPackStatus;
  platform?: string;
  contentType?: MaterialContentType;
  tags?: string[];
  search?: string;
  underQuotaOnly?: boolean;
}

export interface PickOptimalMaterialInput {
  groupId?: string;
  platform: string;
  contentType?: MaterialContentType;
  excludeMaterialIds?: string[];
}

export interface PickOptimalMaterialResult {
  found: boolean;
  material: MaterialPack | null;
  platform: string;
  totalChecked: number;
  eligibleCount: number;
  skippedReasons: Array<{ materialId: string; reason: string }>;
}

export interface RecordMaterialUseResult {
  material: MaterialPack;
  autoArchived: boolean;
}

export interface MaterialLibrarySummary {
  mediaGroupCount: number;
  mediaAssetCount: number;
  mediaTotalBytes: number;
  materialGroupCount: number;
  materialPackCount: number;
  activePackCount: number;
  archivedPackCount: number;
  updatedAt: string;
}

const DEFAULT_MEDIA_GROUP_ID = "media_default";
const DEFAULT_MATERIAL_GROUP_ID = "mat_default";

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"]);
const VIDEO_EXTENSIONS = new Set([".mp4", ".m4v", ".mov", ".webm", ".mkv"]);
const AUDIO_EXTENSIONS = new Set([".mp3", ".m4a", ".wav", ".ogg", ".flac"]);

function resolvePostPilotHome(): string {
  return process.env.POSTPILOT_HOME?.trim() || join(homedir(), ".postpilot");
}

export function getMaterialLibraryPath(): string {
  return join(resolvePostPilotHome(), "material-library.json");
}

export function getMaterialAssetsDir(): string {
  return join(resolvePostPilotHome(), "material-assets");
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
}

function normalizeTags(tags?: string[]): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const cleaned = String(raw || "")
      .replace(/^#+|#+$/g, "")
      .trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

function normalizeComments(comments?: Array<string | MaterialCommentItem>): MaterialCommentItem[] {
  if (!Array.isArray(comments)) return [];
  const out: MaterialCommentItem[] = [];
  for (const entry of comments) {
    if (typeof entry === "string") {
      const content = entry.trim();
      if (content) out.push({ content });
    } else if (entry && typeof entry === "object") {
      const content = String(entry.content || "").trim();
      if (!content) continue;
      const mediaPaths = Array.isArray(entry.mediaPaths)
        ? entry.mediaPaths.map((p) => String(p || "").trim()).filter(Boolean)
        : undefined;
      const delayMinutes =
        typeof entry.delayMinutes === "number" && Number.isFinite(entry.delayMinutes) && entry.delayMinutes >= 0
          ? Math.floor(entry.delayMinutes)
          : undefined;
      out.push({
        content,
        ...(mediaPaths && mediaPaths.length > 0 ? { mediaPaths } : {}),
        ...(delayMinutes !== undefined ? { delayMinutes } : {}),
      });
    }
  }
  return out;
}

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

function formatAspectRatio(width?: number, height?: number): { ratio?: string; value?: number } {
  if (!width || !height || width <= 0 || height <= 0) return {};
  const d = gcd(width, height);
  const rw = Math.round(width / d);
  const rh = Math.round(height / d);
  const val = Number((width / height).toFixed(4));
  // Snap common near-standard ratios cleanly (e.g. 1920x1080 -> 16:9, 1080x1440 -> 3:4)
  if (rw <= 32 && rh <= 32) {
    return { ratio: `${rw}:${rh}`, value: val };
  }
  const common: Array<[string, number]> = [
    ["16:9", 16 / 9],
    ["9:16", 9 / 16],
    ["4:3", 4 / 3],
    ["3:4", 3 / 4],
    ["4:5", 4 / 5],
    ["5:4", 5 / 4],
    ["1:1", 1],
    ["21:9", 21 / 9],
  ];
  for (const [label, target] of common) {
    if (Math.abs(val - target) / target <= 0.015) {
      return { ratio: label, value: val };
    }
  }
  return { ratio: `${rw}:${rh}`, value: val };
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

function createInitialState(): PersistedMaterialLibraryState {
  const now = new Date().toISOString();
  return {
    schema: "postpilot.material-library/v1",
    updatedAt: now,
    mediaGroups: [
      {
        id: DEFAULT_MEDIA_GROUP_ID,
        name: "Default Media",
        description: "Default reusable media library group",
        kind: "mixed",
        isDefault: true,
        createdAt: now,
        updatedAt: now,
      },
    ],
    mediaAssets: [],
    materialGroups: [
      {
        id: DEFAULT_MATERIAL_GROUP_ID,
        name: "Default Material Packs",
        description: "Default reusable publishing packs",
        isDefault: true,
        createdAt: now,
        updatedAt: now,
      },
    ],
    materials: [],
  };
}

function loadState(): PersistedMaterialLibraryState {
  const filePath = getMaterialLibraryPath();
  try {
    if (!existsSync(filePath)) return createInitialState();
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as Partial<PersistedMaterialLibraryState>;
    const base = createInitialState();
    const mediaGroups =
      Array.isArray(raw.mediaGroups) && raw.mediaGroups.length > 0 ? raw.mediaGroups : base.mediaGroups;
    const materialGroups =
      Array.isArray(raw.materialGroups) && raw.materialGroups.length > 0 ? raw.materialGroups : base.materialGroups;
    return {
      schema: "postpilot.material-library/v1",
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : base.updatedAt,
      mediaGroups,
      mediaAssets: Array.isArray(raw.mediaAssets) ? raw.mediaAssets : [],
      materialGroups,
      materials: Array.isArray(raw.materials) ? raw.materials : [],
    };
  } catch {
    return createInitialState();
  }
}

function saveState(state: PersistedMaterialLibraryState): void {
  state.updatedAt = new Date().toISOString();
  writeJsonAtomic(getMaterialLibraryPath(), state);
}

function inferMediaKindFromPath(filePath: string, header?: Buffer): MediaAssetKind | null {
  const ext = extname(filePath).toLowerCase();
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  if (VIDEO_EXTENSIONS.has(ext)) return "video";
  if (AUDIO_EXTENSIONS.has(ext)) return "audio";
  if (header) {
    const mime = detectMimeFromHeader(header);
    if (mime?.startsWith("image/")) return "image";
    if (mime?.startsWith("video/")) return "video";
    if (mime?.startsWith("audio/")) return "audio";
  }
  return null;
}

function isPathInsideDir(targetPath: string, rootDir: string): boolean {
  const resolvedRoot = resolve(rootDir);
  const resolvedTarget = resolve(targetPath);
  return resolvedTarget === resolvedRoot || resolvedTarget.startsWith(`${resolvedRoot}/`);
}

function sanitizeFileName(rawName: string): string {
  const cleaned = basename(rawName).replace(/[^A-Za-z0-9._\-\u4e00-\u9fff]+/g, "_");
  return cleaned || "asset";
}

function collectReferencedPaths(state: PersistedMaterialLibraryState): Set<string> {
  const refs = new Set<string>();
  for (const asset of state.mediaAssets) {
    if (asset.stagedPath) refs.add(resolve(asset.stagedPath));
    if (asset.coverPath) refs.add(resolve(asset.coverPath));
  }
  for (const pack of state.materials) {
    for (const p of pack.mediaPaths) {
      if (p) refs.add(resolve(p));
    }
    if (pack.coverPath) refs.add(resolve(pack.coverPath));
  }
  return refs;
}

async function copyFileCoW(src: string, dest: string): Promise<void> {
  await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
  await copyFile(src, dest, fsConstants.COPYFILE_FICLONE).catch(() => copyFile(src, dest));
  await chmod(dest, 0o600).catch(() => {});
}

export async function extractVideoAutoCover(
  videoPath: string,
  opts?: { timeSec?: number; outputDir?: string; durationSec?: number },
): Promise<string | null> {
  const resolvedVideo = resolve(String(videoPath || "").trim());
  if (!resolvedVideo || resolvedVideo.includes("\0") || !existsSync(resolvedVideo)) return null;
  const outputDir = opts?.outputDir ? resolve(opts.outputDir) : join(getMaterialAssetsDir(), "covers");
  await mkdir(outputDir, { recursive: true, mode: 0o700 });

  const requestedTime =
    typeof opts?.timeSec === "number" && Number.isFinite(opts.timeSec) && opts.timeSec >= 0 ? opts.timeSec : 2;
  const seekSec =
    typeof opts?.durationSec === "number" && Number.isFinite(opts.durationSec) && opts.durationSec > 0
      ? Math.min(requestedTime, Math.max(0, opts.durationSec * 0.5))
      : requestedTime;

  const coverPath = join(outputDir, `cover_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}.jpg`);

  const runSeek = async (sec: number): Promise<boolean> => {
    try {
      await execFileAsync(
        "ffmpeg",
        ["-y", "-ss", String(Number(sec.toFixed(2))), "-i", resolvedVideo, "-frames:v", "1", "-q:v", "2", coverPath],
        { timeout: 15_000, maxBuffer: 512 * 1024 },
      );
      return existsSync(coverPath) && statSync(coverPath).size > 0;
    } catch {
      return false;
    }
  };

  let ok = await runSeek(seekSec);
  if (!ok && seekSec > 0) {
    ok = await runSeek(0);
  }
  if (!ok) {
    try {
      if (existsSync(coverPath)) unlinkSync(coverPath);
    } catch {
      // ignore
    }
    return null;
  }
  await chmod(coverPath, 0o600).catch(() => {});
  return coverPath;
}

// ---------- Tier 1: Media Groups & Media Assets ----------

export function listMediaGroups(): MediaGroup[] {
  return loadState().mediaGroups;
}

export function getMediaGroup(id: string): MediaGroup | null {
  return loadState().mediaGroups.find((g) => g.id === id) ?? null;
}

export function createMediaGroup(input: {
  name: string;
  description?: string;
  kind?: MediaAssetKind | "mixed";
}): MediaGroup {
  const name = String(input.name || "").trim();
  if (!name) throw new Error("MEDIA_GROUP_NAME_REQUIRED: Media group name is required.");
  const state = loadState();
  const now = new Date().toISOString();
  const group: MediaGroup = {
    id: makeId("mg"),
    name,
    ...(input.description?.trim() ? { description: input.description.trim() } : {}),
    kind: input.kind ?? "mixed",
    createdAt: now,
    updatedAt: now,
  };
  state.mediaGroups.push(group);
  saveState(state);
  return group;
}

export function updateMediaGroup(
  id: string,
  patch: { name?: string; description?: string | null; kind?: MediaAssetKind | "mixed" },
): MediaGroup {
  const state = loadState();
  const group = state.mediaGroups.find((g) => g.id === id);
  if (!group) throw new Error(`MEDIA_GROUP_NOT_FOUND: Media group "${id}" does not exist.`);
  if (patch.name !== undefined) {
    const trimmed = String(patch.name).trim();
    if (!trimmed) throw new Error("MEDIA_GROUP_NAME_REQUIRED: Media group name cannot be empty.");
    group.name = trimmed;
  }
  if (patch.description === null) {
    group.description = undefined;
  } else if (patch.description !== undefined) {
    group.description = patch.description.trim() || undefined;
  }
  if (patch.kind !== undefined) {
    group.kind = patch.kind;
  }
  group.updatedAt = new Date().toISOString();
  saveState(state);
  return group;
}

export function deleteMediaGroup(
  id: string,
  opts?: { moveAssetsToGroupId?: string; deleteAssets?: boolean },
): { deletedGroupId: string; movedCount: number; deletedAssetCount: number } {
  if (id === DEFAULT_MEDIA_GROUP_ID) {
    throw new Error("CANNOT_DELETE_DEFAULT_GROUP: Default media group cannot be deleted.");
  }
  const state = loadState();
  const idx = state.mediaGroups.findIndex((g) => g.id === id);
  if (idx === -1) throw new Error(`MEDIA_GROUP_NOT_FOUND: Media group "${id}" does not exist.`);

  let movedCount = 0;
  let deletedAssetCount = 0;
  if (opts?.deleteAssets) {
    const before = state.mediaAssets.length;
    const removed = state.mediaAssets.filter((a) => a.groupId === id);
    state.mediaAssets = state.mediaAssets.filter((a) => a.groupId !== id);
    deletedAssetCount = before - state.mediaAssets.length;
    const refs = collectReferencedPaths(state);
    const stageDir = getMaterialAssetsDir();
    for (const asset of removed) {
      for (const candidate of [asset.stagedPath, asset.coverPath]) {
        if (candidate && isPathInsideDir(candidate, stageDir) && !refs.has(resolve(candidate))) {
          try {
            if (existsSync(candidate)) unlinkSync(candidate);
          } catch {
            // ignore
          }
        }
      }
    }
  } else {
    const targetId = opts?.moveAssetsToGroupId || DEFAULT_MEDIA_GROUP_ID;
    if (!state.mediaGroups.some((g) => g.id === targetId)) {
      throw new Error(`MEDIA_GROUP_NOT_FOUND: Target media group "${targetId}" does not exist.`);
    }
    const now = new Date().toISOString();
    for (const asset of state.mediaAssets) {
      if (asset.groupId === id) {
        asset.groupId = targetId;
        asset.updatedAt = now;
        movedCount += 1;
      }
    }
  }

  state.mediaGroups.splice(idx, 1);
  saveState(state);
  return { deletedGroupId: id, movedCount, deletedAssetCount };
}

export async function addMediaAsset(input: AddMediaAssetInput): Promise<AddMediaAssetResult> {
  const rawPath = String(input.filePath || "").trim();
  if (!rawPath || rawPath.includes("\0")) {
    throw new Error("MEDIA_INVALID_PATH: A valid local filePath is required.");
  }
  const absPath = isAbsolute(rawPath) ? resolve(rawPath) : resolve(process.cwd(), rawPath);
  if (!existsSync(absPath)) {
    throw new Error(`MEDIA_FILE_NOT_FOUND: Local file does not exist: ${absPath}`);
  }
  const st = statSync(absPath);
  if (!st.isFile() || st.size <= 0) {
    throw new Error(`MEDIA_INVALID_FILE: Path must be a non-empty regular file: ${absPath}`);
  }

  const buf = await readFile(absPath);
  const sha256 = createHash("sha256").update(buf).digest("hex");
  const inferredKind = input.kind ?? inferMediaKindFromPath(absPath, buf.subarray(0, 64));
  if (!inferredKind) {
    throw new Error(
      `MEDIA_UNSUPPORTED_TYPE: Could not identify image/video/audio media type for ${basename(absPath)}.`,
    );
  }

  const state = loadState();
  const groupId = input.groupId?.trim() || DEFAULT_MEDIA_GROUP_ID;
  if (!state.mediaGroups.some((g) => g.id === groupId)) {
    throw new Error(`MEDIA_GROUP_NOT_FOUND: Media group "${groupId}" does not exist.`);
  }

  if (!input.allowDuplicateInGroup) {
    const existingInGroup = state.mediaAssets.find((a) => a.groupId === groupId && a.sha256 === sha256);
    if (existingInGroup) {
      const mergedTags = normalizeTags([...existingInGroup.tags, ...(input.tags ?? [])]);
      if (mergedTags.length !== existingInGroup.tags.length) {
        existingInGroup.tags = mergedTags;
        existingInGroup.updatedAt = new Date().toISOString();
        saveState(state);
      }
      return { asset: existingInGroup, deduplicated: true, coverExtracted: false };
    }
  }

  // Probe metadata via PostPilot's preflightMediaFile (dimensions, duration, MIME)
  const probed = await preflightMediaFile(absPath, inferredKind, "filePath", {
    maxBytesByKind: {
      image: 100 * 1024 * 1024,
      video: 4096 * 1024 * 1024,
      audio: 500 * 1024 * 1024,
    },
    maxDurationSec: 24 * 3600,
  });

  // Reuse an already-staged identical SHA-256 file if available on disk; otherwise APFS CoW clone
  const existingGlobal = state.mediaAssets.find((a) => a.sha256 === sha256 && a.stagedPath && existsSync(a.stagedPath));
  let stagedPath: string;
  if (existingGlobal) {
    stagedPath = existingGlobal.stagedPath;
  } else {
    const stageDir = getMaterialAssetsDir();
    const fileName = `${sha256.slice(0, 16)}_${sanitizeFileName(basename(absPath))}`;
    stagedPath = join(stageDir, fileName);
    if (!existsSync(stagedPath)) {
      await copyFileCoW(absPath, stagedPath);
    }
  }

  let coverPath: string | undefined;
  let coverExtracted = false;
  if (input.coverPath?.trim() && existsSync(input.coverPath.trim())) {
    const absCover = resolve(input.coverPath.trim());
    const coverDest = join(
      getMaterialAssetsDir(),
      "covers",
      `${sha256.slice(0, 12)}_${sanitizeFileName(basename(absCover))}`,
    );
    if (!existsSync(coverDest)) {
      await copyFileCoW(absCover, coverDest);
    }
    coverPath = coverDest;
  } else if (existingGlobal?.coverPath && existsSync(existingGlobal.coverPath)) {
    coverPath = existingGlobal.coverPath;
  } else if (inferredKind === "video" && input.extractCover !== false) {
    const extracted = await extractVideoAutoCover(stagedPath, {
      timeSec: input.coverTimeSec ?? 2,
      durationSec: probed.durationSec,
    });
    if (extracted) {
      coverPath = extracted;
      coverExtracted = true;
    }
  }

  const aspect = formatAspectRatio(probed.width, probed.height);
  const now = new Date().toISOString();
  const asset: MediaAsset = {
    id: makeId("med"),
    groupId,
    kind: inferredKind,
    title: input.title?.trim() || basename(absPath, extname(absPath)),
    fileName: basename(absPath),
    stagedPath,
    sourcePath: absPath,
    ...(coverPath ? { coverPath } : {}),
    sha256,
    ...(probed.mimeType ? { mimeType: probed.mimeType } : {}),
    sizeBytes: st.size,
    ...(probed.width !== undefined ? { width: probed.width } : {}),
    ...(probed.height !== undefined ? { height: probed.height } : {}),
    ...(probed.durationSec !== undefined ? { durationSec: probed.durationSec } : {}),
    ...(aspect.ratio ? { aspectRatio: aspect.ratio } : {}),
    ...(aspect.value !== undefined ? { aspectRatioValue: aspect.value } : {}),
    tags: normalizeTags(input.tags),
    favorite: Boolean(input.favorite),
    useCount: 0,
    createdAt: now,
    updatedAt: now,
  };

  // Re-load state after async I/O so concurrent edits aren't clobbered
  const freshState = loadState();
  freshState.mediaAssets.push(asset);
  saveState(freshState);
  return { asset, deduplicated: false, coverExtracted };
}

function matchesMediaAssetFilter(asset: MediaAsset, filter?: MediaAssetFilter | DeleteMediaAssetsFilter): boolean {
  if (!filter) return true;
  if ("ids" in filter && Array.isArray(filter.ids) && filter.ids.length > 0 && !filter.ids.includes(asset.id)) {
    return false;
  }
  if (filter.groupId && asset.groupId !== filter.groupId) return false;
  if (filter.kind && asset.kind !== filter.kind) return false;
  if (filter.favorite !== undefined && asset.favorite !== filter.favorite) return false;
  if (filter.unusedOnly && asset.useCount > 0) return false;
  if (filter.minUseCount !== undefined && asset.useCount < filter.minUseCount) return false;
  if (filter.maxUseCount !== undefined && asset.useCount > filter.maxUseCount) return false;
  if (Array.isArray(filter.tags) && filter.tags.length > 0) {
    const assetTags = new Set(asset.tags.map((t) => t.toLowerCase()));
    const wantTags = normalizeTags(filter.tags).map((t) => t.toLowerCase());
    if (!wantTags.every((t) => assetTags.has(t))) return false;
  }
  if ("olderThanIso" in filter && filter.olderThanIso) {
    const cutoff = Date.parse(filter.olderThanIso);
    if (Number.isFinite(cutoff) && Date.parse(asset.createdAt) >= cutoff) return false;
  }
  if (filter.search?.trim()) {
    const q = filter.search.trim().toLowerCase();
    const hay = `${asset.title} ${asset.fileName} ${asset.tags.join(" ")}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

export function listMediaAssets(filter?: MediaAssetFilter): MediaAsset[] {
  const state = loadState();
  const filtered = state.mediaAssets.filter((asset) => matchesMediaAssetFilter(asset, filter));
  const sortBy = filter?.sortBy ?? "createdAt";
  const dir = filter?.sortOrder === "asc" ? 1 : -1;
  return filtered.sort((a, b) => {
    if (sortBy === "useCount") return (a.useCount - b.useCount) * dir;
    if (sortBy === "title") return a.title.localeCompare(b.title) * dir;
    if (sortBy === "updatedAt") return a.updatedAt.localeCompare(b.updatedAt) * dir;
    return a.createdAt.localeCompare(b.createdAt) * dir;
  });
}

export function getMediaAsset(id: string): MediaAsset | null {
  return loadState().mediaAssets.find((a) => a.id === id) ?? null;
}

export function updateMediaAsset(
  id: string,
  patch: {
    title?: string;
    groupId?: string;
    tags?: string[];
    favorite?: boolean;
    coverPath?: string | null;
  },
): MediaAsset {
  const state = loadState();
  const asset = state.mediaAssets.find((a) => a.id === id);
  if (!asset) throw new Error(`MEDIA_ASSET_NOT_FOUND: Media asset "${id}" does not exist.`);
  if (patch.groupId !== undefined) {
    if (!state.mediaGroups.some((g) => g.id === patch.groupId)) {
      throw new Error(`MEDIA_GROUP_NOT_FOUND: Media group "${patch.groupId}" does not exist.`);
    }
    asset.groupId = patch.groupId;
  }
  if (patch.title?.trim()) {
    asset.title = patch.title.trim();
  }
  if (patch.tags !== undefined) {
    asset.tags = normalizeTags(patch.tags);
  }
  if (patch.favorite !== undefined) {
    asset.favorite = Boolean(patch.favorite);
  }
  if (patch.coverPath === null) {
    asset.coverPath = undefined;
  } else if (patch.coverPath?.trim()) {
    asset.coverPath = resolve(patch.coverPath.trim());
  }
  asset.updatedAt = new Date().toISOString();
  saveState(state);
  return asset;
}

export function recordMediaAssetUse(id: string): MediaAsset {
  const state = loadState();
  const asset = state.mediaAssets.find((a) => a.id === id);
  if (!asset) throw new Error(`MEDIA_ASSET_NOT_FOUND: Media asset "${id}" does not exist.`);
  const now = new Date().toISOString();
  asset.useCount += 1;
  asset.lastUsedAt = now;
  asset.updatedAt = now;
  saveState(state);
  return asset;
}

export function transferMediaAssets(input: TransferMediaAssetsInput): TransferMediaAssetsResult {
  const mode = input.mode;
  if (mode !== "move" && mode !== "copy") {
    throw new Error(`INVALID_TRANSFER_MODE: Mode must be "move" or "copy" (got "${String(mode)}").`);
  }
  const targetGroupId = String(input.targetGroupId || "").trim();
  const state = loadState();
  if (!state.mediaGroups.some((g) => g.id === targetGroupId)) {
    throw new Error(`MEDIA_GROUP_NOT_FOUND: Target media group "${targetGroupId}" does not exist.`);
  }

  const uniqueIds = [...new Set((input.assetIds ?? []).map((id) => String(id || "").trim()).filter(Boolean))];
  const transferred: MediaAsset[] = [];
  const skippedIds: string[] = [];
  const missingIds: string[] = [];
  const now = new Date().toISOString();

  for (const id of uniqueIds) {
    const src = state.mediaAssets.find((a) => a.id === id);
    if (!src) {
      missingIds.push(id);
      continue;
    }
    if (mode === "move") {
      if (src.groupId === targetGroupId) {
        skippedIds.push(id);
        continue;
      }
      const duplicateInTarget = state.mediaAssets.some((a) => a.groupId === targetGroupId && a.sha256 === src.sha256);
      if (duplicateInTarget) {
        skippedIds.push(id);
        continue;
      }
      src.groupId = targetGroupId;
      src.updatedAt = now;
      transferred.push(src);
    } else {
      const cloned: MediaAsset = {
        ...src,
        id: makeId("med"),
        groupId: targetGroupId,
        tags: [...src.tags],
        useCount: 0,
        lastUsedAt: undefined,
        createdAt: now,
        updatedAt: now,
      };
      state.mediaAssets.push(cloned);
      transferred.push(cloned);
    }
  }

  if (transferred.length > 0) {
    saveState(state);
  }
  return { mode, targetGroupId, transferred, skippedIds, missingIds };
}

export function deleteMediaAssetsByFilter(filter: DeleteMediaAssetsFilter): DeleteMediaAssetsResult {
  const hasExplicitFilter = Boolean(
    filter.all ||
      (filter.ids && filter.ids.length > 0) ||
      filter.groupId ||
      filter.kind ||
      (filter.tags && filter.tags.length > 0) ||
      filter.favorite !== undefined ||
      filter.minUseCount !== undefined ||
      filter.maxUseCount !== undefined ||
      filter.unusedOnly ||
      filter.olderThanIso ||
      filter.search?.trim(),
  );
  if (!hasExplicitFilter) {
    throw new Error("DELETE_FILTER_REQUIRED: Provide at least one filter criterion or set all: true.");
  }

  const state = loadState();
  const toDelete: MediaAsset[] = [];
  const kept: MediaAsset[] = [];
  for (const asset of state.mediaAssets) {
    if (matchesMediaAssetFilter(asset, filter)) {
      toDelete.push(asset);
    } else {
      kept.push(asset);
    }
  }

  if (toDelete.length === 0) {
    return { deletedIds: [], deletedCount: 0, unlinkedFiles: [] };
  }

  state.mediaAssets = kept;
  const unlinkedFiles: string[] = [];
  if (filter.unlinkUnreferencedFiles !== false) {
    const remainingRefs = collectReferencedPaths(state);
    const stageDir = getMaterialAssetsDir();
    const candidates = new Set<string>();
    for (const asset of toDelete) {
      if (asset.stagedPath) candidates.add(resolve(asset.stagedPath));
      if (asset.coverPath) candidates.add(resolve(asset.coverPath));
    }
    for (const candidate of candidates) {
      if (isPathInsideDir(candidate, stageDir) && !remainingRefs.has(candidate) && existsSync(candidate)) {
        try {
          unlinkSync(candidate);
          unlinkedFiles.push(candidate);
        } catch {
          // ignore filesystem unlink failure
        }
      }
    }
  }

  saveState(state);
  return {
    deletedIds: toDelete.map((a) => a.id),
    deletedCount: toDelete.length,
    unlinkedFiles,
  };
}

// ---------- Tier 2: Material Groups & Material Packs ----------

export function listMaterialGroups(): MaterialGroup[] {
  return loadState().materialGroups;
}

export function getMaterialGroup(id: string): MaterialGroup | null {
  return loadState().materialGroups.find((g) => g.id === id) ?? null;
}

export function createMaterialGroup(input: {
  name: string;
  description?: string;
  brandGroupId?: string;
  defaultVoicePresetId?: string;
  defaultPlatforms?: string[];
}): MaterialGroup {
  const name = String(input.name || "").trim();
  if (!name) throw new Error("MATERIAL_GROUP_NAME_REQUIRED: Material group name is required.");
  const state = loadState();
  const now = new Date().toISOString();
  const group: MaterialGroup = {
    id: makeId("matg"),
    name,
    ...(input.description?.trim() ? { description: input.description.trim() } : {}),
    ...(input.brandGroupId?.trim() ? { brandGroupId: input.brandGroupId.trim() } : {}),
    ...(input.defaultVoicePresetId?.trim() ? { defaultVoicePresetId: input.defaultVoicePresetId.trim() } : {}),
    ...(Array.isArray(input.defaultPlatforms) && input.defaultPlatforms.length > 0
      ? { defaultPlatforms: [...new Set(input.defaultPlatforms.map((p) => p.trim()).filter(Boolean))] }
      : {}),
    createdAt: now,
    updatedAt: now,
  };
  state.materialGroups.push(group);
  saveState(state);
  return group;
}

export function updateMaterialGroup(
  id: string,
  patch: {
    name?: string;
    description?: string | null;
    brandGroupId?: string | null;
    defaultVoicePresetId?: string | null;
    defaultPlatforms?: string[];
  },
): MaterialGroup {
  const state = loadState();
  const group = state.materialGroups.find((g) => g.id === id);
  if (!group) throw new Error(`MATERIAL_GROUP_NOT_FOUND: Material group "${id}" does not exist.`);
  if (patch.name !== undefined) {
    const trimmed = patch.name.trim();
    if (!trimmed) throw new Error("MATERIAL_GROUP_NAME_REQUIRED: Material group name cannot be empty.");
    group.name = trimmed;
  }
  if (patch.description === null) group.description = undefined;
  else if (patch.description !== undefined) group.description = patch.description.trim() || undefined;
  if (patch.brandGroupId === null) group.brandGroupId = undefined;
  else if (patch.brandGroupId !== undefined) group.brandGroupId = patch.brandGroupId.trim() || undefined;
  if (patch.defaultVoicePresetId === null) group.defaultVoicePresetId = undefined;
  else if (patch.defaultVoicePresetId !== undefined) {
    group.defaultVoicePresetId = patch.defaultVoicePresetId.trim() || undefined;
  }
  if (patch.defaultPlatforms !== undefined) {
    group.defaultPlatforms = [...new Set(patch.defaultPlatforms.map((p) => p.trim()).filter(Boolean))];
  }
  group.updatedAt = new Date().toISOString();
  saveState(state);
  return group;
}

export function deleteMaterialGroup(
  id: string,
  opts?: { movePacksToGroupId?: string; deletePacks?: boolean },
): { deletedGroupId: string; movedCount: number; deletedPackCount: number } {
  if (id === DEFAULT_MATERIAL_GROUP_ID) {
    throw new Error("CANNOT_DELETE_DEFAULT_GROUP: Default material group cannot be deleted.");
  }
  const state = loadState();
  const idx = state.materialGroups.findIndex((g) => g.id === id);
  if (idx === -1) throw new Error(`MATERIAL_GROUP_NOT_FOUND: Material group "${id}" does not exist.`);

  let movedCount = 0;
  let deletedPackCount = 0;
  if (opts?.deletePacks) {
    const before = state.materials.length;
    state.materials = state.materials.filter((m) => m.groupId !== id);
    deletedPackCount = before - state.materials.length;
  } else {
    const targetId = opts?.movePacksToGroupId || DEFAULT_MATERIAL_GROUP_ID;
    if (!state.materialGroups.some((g) => g.id === targetId)) {
      throw new Error(`MATERIAL_GROUP_NOT_FOUND: Target material group "${targetId}" does not exist.`);
    }
    const now = new Date().toISOString();
    for (const pack of state.materials) {
      if (pack.groupId === id) {
        pack.groupId = targetId;
        pack.updatedAt = now;
        movedCount += 1;
      }
    }
  }
  state.materialGroups.splice(idx, 1);
  saveState(state);
  return { deletedGroupId: id, movedCount, deletedPackCount };
}

function hydratePackMedia(
  state: PersistedMaterialLibraryState,
  mediaIds: string[],
  explicitPaths?: string[],
  explicitCover?: string,
): { mediaIds: string[]; mediaPaths: string[]; coverPath?: string; inferredContentType: MaterialContentType } {
  const cleanIds = [...new Set(mediaIds.map((id) => String(id || "").trim()).filter(Boolean))];
  const resolvedAssets = cleanIds
    .map((id) => state.mediaAssets.find((a) => a.id === id))
    .filter((a): a is MediaAsset => Boolean(a));

  const pathList: string[] = [];
  const seenPaths = new Set<string>();
  for (const p of explicitPaths ?? []) {
    const cleaned = String(p || "").trim();
    if (cleaned && !seenPaths.has(cleaned)) {
      seenPaths.add(cleaned);
      pathList.push(cleaned);
    }
  }
  for (const asset of resolvedAssets) {
    if (asset.stagedPath && !seenPaths.has(asset.stagedPath)) {
      seenPaths.add(asset.stagedPath);
      pathList.push(asset.stagedPath);
    }
  }

  let coverPath = explicitCover?.trim() || undefined;
  if (!coverPath) {
    const withCover = resolvedAssets.find((a) => Boolean(a.coverPath));
    if (withCover?.coverPath) coverPath = withCover.coverPath;
  }

  let inferredContentType: MaterialContentType = "dynamic";
  if (
    resolvedAssets.some((a) => a.kind === "video") ||
    pathList.some((p) => VIDEO_EXTENSIONS.has(extname(p).toLowerCase()))
  ) {
    inferredContentType = "video";
  } else if (
    resolvedAssets.some((a) => a.kind === "audio") ||
    pathList.some((p) => AUDIO_EXTENSIONS.has(extname(p).toLowerCase()))
  ) {
    inferredContentType = "podcast";
  }

  return { mediaIds: cleanIds, mediaPaths: pathList, coverPath, inferredContentType };
}

export function createMaterialPack(input: CreateMaterialPackInput): MaterialPack {
  const title = String(input.title || "").trim();
  const content = String(input.content || "").trim();
  if (!title && !content) {
    throw new Error("MATERIAL_EMPTY: Either title or content is required for a material pack.");
  }
  const state = loadState();
  const groupId = input.groupId?.trim() || DEFAULT_MATERIAL_GROUP_ID;
  if (!state.materialGroups.some((g) => g.id === groupId)) {
    throw new Error(`MATERIAL_GROUP_NOT_FOUND: Material group "${groupId}" does not exist.`);
  }
  const group = state.materialGroups.find((g) => g.id === groupId);
  const hydrated = hydratePackMedia(state, input.mediaIds ?? [], input.mediaPaths, input.coverPath);
  const maxUseCount =
    typeof input.maxUseCount === "number" && Number.isFinite(input.maxUseCount) && input.maxUseCount >= 0
      ? Math.floor(input.maxUseCount)
      : 0;
  const targetPlatforms =
    Array.isArray(input.targetPlatforms) && input.targetPlatforms.length > 0
      ? [...new Set(input.targetPlatforms.map((p) => String(p || "").trim()).filter(Boolean))]
      : [...(group?.defaultPlatforms ?? [])];

  const now = new Date().toISOString();
  const pack: MaterialPack = {
    id: makeId("mat"),
    groupId,
    title,
    content,
    tags: normalizeTags(input.tags),
    contentType: input.contentType ?? hydrated.inferredContentType,
    mediaIds: hydrated.mediaIds,
    mediaPaths: hydrated.mediaPaths,
    ...(hydrated.coverPath ? { coverPath: hydrated.coverPath } : {}),
    targetPlatforms,
    platformSettings:
      input.platformSettings && typeof input.platformSettings === "object" ? { ...input.platformSettings } : {},
    ...(input.firstComment?.trim() ? { firstComment: input.firstComment.trim() } : {}),
    comments: normalizeComments(input.comments),
    ...(input.voicePresetId?.trim() || group?.defaultVoicePresetId
      ? { voicePresetId: input.voicePresetId?.trim() || group?.defaultVoicePresetId }
      : {}),
    useCount: 0,
    maxUseCount,
    status: input.status ?? "active",
    createdAt: now,
    updatedAt: now,
  };

  state.materials.push(pack);
  saveState(state);
  return pack;
}

export function getMaterialPack(id: string): MaterialPack | null {
  return loadState().materials.find((m) => m.id === id) ?? null;
}

export function listMaterialPacks(filter?: MaterialPackFilter): MaterialPack[] {
  const state = loadState();
  const targetPlatformKey = filter?.platform ? resolvePlatformSettingsKey(filter.platform) : null;
  const targetPlatformUpper = filter?.platform ? filter.platform.trim().toUpperCase() : null;
  const wantTags = filter?.tags ? normalizeTags(filter.tags).map((t) => t.toLowerCase()) : [];

  return state.materials
    .filter((pack) => {
      if (filter?.groupId && pack.groupId !== filter.groupId) return false;
      if (filter?.status && pack.status !== filter.status) return false;
      if (filter?.contentType && pack.contentType !== filter.contentType) return false;
      if (filter?.underQuotaOnly && pack.maxUseCount > 0 && pack.useCount >= pack.maxUseCount) return false;
      if (targetPlatformUpper && pack.targetPlatforms.length > 0) {
        const matched = pack.targetPlatforms.some((tp) => {
          const upper = tp.trim().toUpperCase();
          return upper === targetPlatformUpper || resolvePlatformSettingsKey(tp) === targetPlatformKey;
        });
        if (!matched) return false;
      }
      if (wantTags.length > 0) {
        const packTags = new Set(pack.tags.map((t) => t.toLowerCase()));
        if (!wantTags.every((t) => packTags.has(t))) return false;
      }
      if (filter?.search?.trim()) {
        const q = filter.search.trim().toLowerCase();
        const hay = `${pack.title} ${pack.content} ${pack.tags.join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function updateMaterialPack(id: string, patch: UpdateMaterialPackPatch): MaterialPack {
  const state = loadState();
  const pack = state.materials.find((m) => m.id === id);
  if (!pack) throw new Error(`MATERIAL_NOT_FOUND: Material pack "${id}" does not exist.`);

  if (patch.groupId !== undefined) {
    if (!state.materialGroups.some((g) => g.id === patch.groupId)) {
      throw new Error(`MATERIAL_GROUP_NOT_FOUND: Material group "${patch.groupId}" does not exist.`);
    }
    pack.groupId = patch.groupId;
  }
  if (patch.title !== undefined) pack.title = patch.title.trim();
  if (patch.content !== undefined) pack.content = patch.content.trim();
  if (patch.tags !== undefined) pack.tags = normalizeTags(patch.tags);
  if (patch.contentType !== undefined) pack.contentType = patch.contentType;

  if (patch.mediaIds !== undefined || patch.mediaPaths !== undefined) {
    const nextIds = patch.mediaIds ?? pack.mediaIds;
    const nextPaths = patch.mediaPaths ?? pack.mediaPaths;
    const hydrated = hydratePackMedia(
      state,
      nextIds,
      nextPaths,
      patch.coverPath === null ? undefined : (patch.coverPath ?? pack.coverPath),
    );
    pack.mediaIds = hydrated.mediaIds;
    pack.mediaPaths = hydrated.mediaPaths;
    if (patch.coverPath === null) {
      pack.coverPath = undefined;
    } else if (hydrated.coverPath) {
      pack.coverPath = hydrated.coverPath;
    }
  } else if (patch.coverPath === null) {
    pack.coverPath = undefined;
  } else if (patch.coverPath !== undefined) {
    pack.coverPath = patch.coverPath.trim() || undefined;
  }

  if (patch.targetPlatforms !== undefined) {
    pack.targetPlatforms = [...new Set(patch.targetPlatforms.map((p) => p.trim()).filter(Boolean))];
  }
  if (patch.platformSettings !== undefined) {
    pack.platformSettings = { ...patch.platformSettings };
  }
  if (patch.firstComment === null) pack.firstComment = undefined;
  else if (patch.firstComment !== undefined) pack.firstComment = patch.firstComment.trim() || undefined;
  if (patch.comments !== undefined) pack.comments = normalizeComments(patch.comments);
  if (patch.voicePresetId === null) pack.voicePresetId = undefined;
  else if (patch.voicePresetId !== undefined) pack.voicePresetId = patch.voicePresetId.trim() || undefined;
  if (patch.maxUseCount !== undefined && Number.isFinite(patch.maxUseCount) && patch.maxUseCount >= 0) {
    pack.maxUseCount = Math.floor(patch.maxUseCount);
  }
  if (patch.status !== undefined) {
    pack.status = patch.status;
  }

  pack.updatedAt = new Date().toISOString();
  saveState(state);
  return pack;
}

export function deleteMaterialPack(id: string): { deleted: boolean; id: string } {
  const state = loadState();
  const idx = state.materials.findIndex((m) => m.id === id);
  if (idx === -1) return { deleted: false, id };
  state.materials.splice(idx, 1);
  saveState(state);
  return { deleted: true, id };
}

function packHasVideo(pack: MaterialPack, assetsById: Map<string, MediaAsset>): boolean {
  if (pack.contentType === "video") return true;
  if (pack.mediaIds.some((id) => assetsById.get(id)?.kind === "video")) return true;
  return pack.mediaPaths.some((p) => VIDEO_EXTENSIONS.has(extname(p).toLowerCase()));
}

function packHasImage(pack: MaterialPack, assetsById: Map<string, MediaAsset>): boolean {
  if (pack.mediaIds.some((id) => assetsById.get(id)?.kind === "image")) return true;
  return pack.mediaPaths.some((p) => IMAGE_EXTENSIONS.has(extname(p).toLowerCase()));
}

function packHasAudio(pack: MaterialPack, assetsById: Map<string, MediaAsset>): boolean {
  if (pack.contentType === "podcast") return true;
  if (pack.mediaIds.some((id) => assetsById.get(id)?.kind === "audio")) return true;
  return pack.mediaPaths.some((p) => AUDIO_EXTENSIONS.has(extname(p).toLowerCase()));
}

function inferPlatformContentType(platform: string): MaterialContentType | undefined {
  const upper = platform.trim().toUpperCase();
  if (upper.startsWith("VIDEO_")) return "video";
  if (upper.startsWith("ARTICLE_")) return "article";
  if (upper.startsWith("PODCAST_")) return "podcast";
  if (upper.startsWith("DYNAMIC_")) return "dynamic";
  return undefined;
}

function matchesTargetPlatform(pack: MaterialPack, platform: string): { matches: boolean; explicit: boolean } {
  if (pack.targetPlatforms.length === 0) return { matches: true, explicit: false };
  const wantUpper = platform.trim().toUpperCase();
  const wantKey = resolvePlatformSettingsKey(platform);
  for (const tp of pack.targetPlatforms) {
    const tpUpper = tp.trim().toUpperCase();
    if (tpUpper === wantUpper || resolvePlatformSettingsKey(tp) === wantKey) {
      return { matches: true, explicit: true };
    }
  }
  return { matches: false, explicit: false };
}

export function pickOptimalMaterial(input: PickOptimalMaterialInput): PickOptimalMaterialResult {
  const platform = String(input.platform || "").trim();
  if (!platform) {
    throw new Error("PICK_MATERIAL_PLATFORM_REQUIRED: platform is required for pickOptimalMaterial.");
  }
  const state = loadState();
  const assetsById = new Map(state.mediaAssets.map((a) => [a.id, a]));
  const excluded = new Set((input.excludeMaterialIds ?? []).map((id) => id.trim()).filter(Boolean));
  const settings = getPlatformIntegrationSettings(platform);
  const profile = getProfile(platform.toUpperCase()) ?? getProfile(settings.canonicalPlatformId);
  const requestedType = input.contentType ?? inferPlatformContentType(platform);
  const skippedReasons: Array<{ materialId: string; reason: string }> = [];

  const pool = input.groupId ? state.materials.filter((m) => m.groupId === input.groupId) : state.materials;
  const eligible: Array<{ pack: MaterialPack; explicitPlatform: boolean; order: number }> = [];

  for (let order = 0; order < pool.length; order += 1) {
    const pack = pool[order];
    if (excluded.has(pack.id)) {
      skippedReasons.push({ materialId: pack.id, reason: "excluded_by_caller" });
      continue;
    }
    if (pack.status !== "active") {
      skippedReasons.push({ materialId: pack.id, reason: `status_${pack.status}` });
      continue;
    }
    if (pack.maxUseCount > 0 && pack.useCount >= pack.maxUseCount) {
      skippedReasons.push({ materialId: pack.id, reason: "max_use_count_reached" });
      continue;
    }
    const platMatch = matchesTargetPlatform(pack, platform);
    if (!platMatch.matches) {
      skippedReasons.push({ materialId: pack.id, reason: "target_platform_mismatch" });
      continue;
    }

    const hasVideo = packHasVideo(pack, assetsById);
    const hasImage = packHasImage(pack, assetsById);
    const hasAudio = packHasAudio(pack, assetsById);
    const totalMediaCount = Math.max(pack.mediaPaths.length, pack.mediaIds.length);

    if (input.contentType && pack.contentType !== input.contentType) {
      skippedReasons.push({ materialId: pack.id, reason: `content_type_${pack.contentType}_ne_${input.contentType}` });
      continue;
    }
    if (requestedType === "video" && !hasVideo) {
      skippedReasons.push({ materialId: pack.id, reason: "missing_video_for_video_platform" });
      continue;
    }
    if (requestedType === "podcast" && !hasAudio) {
      skippedReasons.push({ materialId: pack.id, reason: "missing_audio_for_podcast_platform" });
      continue;
    }
    if (requestedType === "article" && !pack.content.trim()) {
      skippedReasons.push({ materialId: pack.id, reason: "empty_body_for_article_platform" });
      continue;
    }
    if (settings.mediaRules.requiresMedia && totalMediaCount === 0) {
      skippedReasons.push({ materialId: pack.id, reason: "platform_requires_media" });
      continue;
    }
    if (hasVideo && !settings.mediaRules.supportsVideo && requestedType !== "article") {
      skippedReasons.push({ materialId: pack.id, reason: "platform_does_not_support_video" });
      continue;
    }
    if (!hasVideo && hasImage && !settings.mediaRules.supportsImages) {
      skippedReasons.push({ materialId: pack.id, reason: "platform_does_not_support_image_only" });
      continue;
    }
    if (profile?.imageMin && !hasVideo && totalMediaCount < profile.imageMin) {
      skippedReasons.push({ materialId: pack.id, reason: "below_platform_min_images" });
      continue;
    }

    eligible.push({ pack, explicitPlatform: platMatch.explicit, order });
  }

  eligible.sort((a, b) => {
    if (a.pack.useCount !== b.pack.useCount) return a.pack.useCount - b.pack.useCount;
    const lastA = a.pack.lastUsedAt ?? "";
    const lastB = b.pack.lastUsedAt ?? "";
    if (lastA !== lastB) return lastA.localeCompare(lastB);
    if (a.explicitPlatform !== b.explicitPlatform) return a.explicitPlatform ? -1 : 1;
    if (a.pack.createdAt !== b.pack.createdAt) return a.pack.createdAt.localeCompare(b.pack.createdAt);
    return a.order - b.order;
  });

  const best = eligible[0]?.pack ?? null;
  return {
    found: best !== null,
    material: best,
    platform,
    totalChecked: pool.length,
    eligibleCount: eligible.length,
    skippedReasons,
  };
}

export function recordMaterialUse(materialId: string): RecordMaterialUseResult {
  const state = loadState();
  const pack = state.materials.find((m) => m.id === materialId);
  if (!pack) {
    throw new Error(`MATERIAL_NOT_FOUND: Material pack "${materialId}" does not exist.`);
  }
  const now = new Date().toISOString();
  pack.useCount += 1;
  pack.lastUsedAt = now;
  pack.updatedAt = now;

  let autoArchived = false;
  if (pack.maxUseCount > 0 && pack.useCount >= pack.maxUseCount && pack.status !== "archived") {
    pack.status = "archived";
    autoArchived = true;
  }

  for (const mediaId of pack.mediaIds) {
    const asset = state.mediaAssets.find((a) => a.id === mediaId);
    if (asset) {
      asset.useCount += 1;
      asset.lastUsedAt = now;
      asset.updatedAt = now;
    }
  }

  saveState(state);
  return { material: pack, autoArchived };
}

export function getMaterialLibrarySummary(): MaterialLibrarySummary {
  const state = loadState();
  let mediaTotalBytes = 0;
  const seenSha = new Set<string>();
  for (const asset of state.mediaAssets) {
    if (!seenSha.has(asset.sha256)) {
      seenSha.add(asset.sha256);
      mediaTotalBytes += asset.sizeBytes;
    }
  }
  const activePackCount = state.materials.filter((m) => m.status === "active").length;
  return {
    mediaGroupCount: state.mediaGroups.length,
    mediaAssetCount: state.mediaAssets.length,
    mediaTotalBytes,
    materialGroupCount: state.materialGroups.length,
    materialPackCount: state.materials.length,
    activePackCount,
    archivedPackCount: state.materials.length - activePackCount,
    updatedAt: state.updatedAt,
  };
}
