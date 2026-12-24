// Reusable Media Preflight Validator for PostPilot (D-043 product capability).
// Validates local media existence, readability, non-zero size, size limits, allowed extension,
// magic-byte MIME signature, extension/MIME agreement, image/video dimensions, and video duration
// BEFORE dispatching jobs to browser tabs or spending retry attempts.
import { execFile } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, open, stat } from "node:fs/promises";
import { extname } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type MediaKind = "video" | "image" | "audio";

export type MediaPreflightIssueCode =
  | "media_required_missing"
  | "media_file_missing"
  | "media_not_a_file"
  | "media_unreadable"
  | "media_empty_file"
  | "media_unsupported_extension"
  | "media_unsupported_mime"
  | "media_mime_mismatch"
  | "media_corrupt_header"
  | "media_zero_dimensions"
  | "media_invalid_duration"
  | "media_payload_too_large"
  | "media_duration_exceeded"
  | "media_missing_recommended_cover";

export interface MediaPreflightIssue {
  code: MediaPreflightIssueCode;
  severity: "error" | "warning";
  field: string;
  path?: string;
  message: string;
  mediaKind?: MediaKind;
  mimeType?: string;
  sizeBytes?: number;
  limitBytes?: number;
  width?: number;
  height?: number;
  durationSec?: number;
  maxDurationSec?: number;
}

export interface MediaFilePreflightResult {
  ok: boolean;
  field: string;
  path: string;
  mediaKind: MediaKind;
  sizeBytes?: number;
  extension?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  durationSec?: number;
  probeSource?: "header" | "ffprobe";
  errors: MediaPreflightIssue[];
  warnings: MediaPreflightIssue[];
}

export interface MediaPreflightPayload {
  videoPath?: string;
  coverPath?: string;
  verticalCoverPath?: string;
  horizontalCoverPath?: string;
  audioPath?: string;
  imagePaths?: string[];
}

export interface MediaPreflightOptions {
  maxBytesByKind?: Partial<Record<MediaKind, number>>;
  maxDurationSec?: number;
  requireMoovAtom?: boolean;
  probeFfprobe?: boolean;
}

export interface JobMediaPreflightResult {
  ok: boolean;
  platform: string;
  contentType: string;
  checkedFiles: MediaFilePreflightResult[];
  errors: MediaPreflightIssue[];
  warnings: MediaPreflightIssue[];
  summary: string;
}

const MIB = 1024 * 1024;

export const DEFAULT_MAX_BYTES_BY_KIND: Record<MediaKind, number> = {
  image: 20 * MIB,
  video: 500 * MIB,
  audio: 200 * MIB,
};

export const DEFAULT_MAX_DURATION_SEC = 3600;

export const PLATFORM_MEDIA_MAX_BYTES: Partial<Record<string, Partial<Record<MediaKind, number>>>> = {
  VIDEO_ZHIHU: { video: 500 * MIB, image: 20 * MIB },
  VIDEO_KUAISHOU: { video: 500 * MIB, image: 20 * MIB },
  VIDEO_BILIBILI: { video: 4096 * MIB, image: 20 * MIB },
  VIDEO_DOUYIN: { video: 2048 * MIB, image: 20 * MIB },
  VIDEO_REDNOTE: { video: 2048 * MIB, image: 20 * MIB },
  VIDEO_WEIXINCHANNEL: { video: 2048 * MIB, image: 20 * MIB },
  VIDEO_YOUTUBE: { video: 4096 * MIB, image: 20 * MIB },
  VIDEO_TIKTOK: { video: 287 * MIB, image: 20 * MIB },
  VIDEO_X: { video: 512 * MIB, image: 5 * MIB },
  DYNAMIC_X: { image: 5 * MIB, video: 512 * MIB },
};

export const PLATFORM_VIDEO_MAX_DURATION_SEC: Partial<Record<string, number>> = {
  VIDEO_X: 140,
  VIDEO_TIKTOK: 600,
  VIDEO_WEIXINCHANNEL: 3600,
  VIDEO_KUAISHOU: 900,
  VIDEO_BILIBILI: 10 * 3600,
  VIDEO_YOUTUBE: 12 * 3600,
};

export const MEDIA_REQUIRED_DYNAMIC_PLATFORMS = new Set<string>([
  "DYNAMIC_DOUYIN",
  "DYNAMIC_INSTAGRAM",
  "DYNAMIC_REDNOTE",
]);

const EXT_TO_KIND_AND_MIMES: Record<string, { kind: MediaKind; mimes: readonly string[] }> = {
  ".png": { kind: "image", mimes: ["image/png"] },
  ".jpg": { kind: "image", mimes: ["image/jpeg"] },
  ".jpeg": { kind: "image", mimes: ["image/jpeg"] },
  ".webp": { kind: "image", mimes: ["image/webp"] },
  ".gif": { kind: "image", mimes: ["image/gif"] },
  ".bmp": { kind: "image", mimes: ["image/bmp"] },
  ".mp4": { kind: "video", mimes: ["video/mp4", "video/quicktime"] },
  ".m4v": { kind: "video", mimes: ["video/mp4", "video/quicktime"] },
  ".mov": { kind: "video", mimes: ["video/quicktime", "video/mp4"] },
  ".webm": { kind: "video", mimes: ["video/webm"] },
  ".mkv": { kind: "video", mimes: ["video/x-matroska", "video/webm"] },
  ".mp3": { kind: "audio", mimes: ["audio/mpeg"] },
  ".m4a": { kind: "audio", mimes: ["audio/mp4", "video/mp4"] },
  ".wav": { kind: "audio", mimes: ["audio/wav"] },
  ".ogg": { kind: "audio", mimes: ["audio/ogg"] },
  ".flac": { kind: "audio", mimes: ["audio/flac"] },
};

const ALLOWED_MIMES_BY_KIND: Record<MediaKind, ReadonlySet<string>> = {
  image: new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp"]),
  video: new Set(["video/mp4", "video/quicktime", "video/webm", "video/x-matroska"]),
  audio: new Set(["audio/mpeg", "audio/mp4", "audio/wav", "audio/ogg", "audio/flac"]),
};

const MAX_IMAGE_PROBE_BYTES = 256 * 1024;
const MAX_MP4_BOXES = 64;
const MAX_MOOV_BYTES = 16 * MIB;

export function detectMimeFromHeader(header: Buffer): string | null {
  if (header.length >= 8) {
    if (
      header[0] === 0x89 &&
      header[1] === 0x50 &&
      header[2] === 0x4e &&
      header[3] === 0x47 &&
      header[4] === 0x0d &&
      header[5] === 0x0a &&
      header[6] === 0x1a &&
      header[7] === 0x0a
    ) {
      return "image/png";
    }
  }
  if (header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return "image/jpeg";
  }
  if (header.length >= 6) {
    const sig6 = header.subarray(0, 6).toString("ascii");
    if (sig6 === "GIF87a" || sig6 === "GIF89a") {
      return "image/gif";
    }
  }
  if (header.length >= 2 && header[0] === 0x42 && header[1] === 0x4d) {
    return "image/bmp";
  }
  if (header.length >= 12) {
    const riff = header.subarray(0, 4).toString("ascii");
    const form = header.subarray(8, 12).toString("ascii");
    if (riff === "RIFF" && form === "WEBP") return "image/webp";
    if (riff === "RIFF" && form === "WAVE") return "audio/wav";
    const boxType = header.subarray(4, 8).toString("ascii");
    if (boxType === "ftyp") {
      const majorBrand = header.subarray(8, 12).toString("ascii");
      if (majorBrand === "qt  ") return "video/quicktime";
      if (majorBrand === "M4A " || majorBrand === "M4B ") return "audio/mp4";
      return "video/mp4";
    }
  }
  if (header.length >= 4 && header[0] === 0x1a && header[1] === 0x45 && header[2] === 0xdf && header[3] === 0xa3) {
    const sliceAscii = header.subarray(0, Math.min(header.length, 64)).toString("latin1").toLowerCase();
    if (sliceAscii.includes("webm")) return "video/webm";
    return "video/x-matroska";
  }
  if (header.length >= 4) {
    const sig4 = header.subarray(0, 4).toString("ascii");
    if (sig4 === "OggS") return "audio/ogg";
    if (sig4 === "fLaC") return "audio/flac";
  }
  if (header.length >= 3 && header.subarray(0, 3).toString("ascii") === "ID3") {
    return "audio/mpeg";
  }
  if (header.length >= 2 && header[0] === 0xff && (header[1] & 0xe0) === 0xe0) {
    return "audio/mpeg";
  }
  return null;
}

export function parseImageDimensions(buf: Buffer, mimeType: string): { width: number; height: number } | null {
  if (mimeType === "image/png") {
    if (buf.length < 24) return null;
    if (buf.subarray(12, 16).toString("ascii") !== "IHDR") return null;
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (mimeType === "image/gif") {
    if (buf.length < 10) return null;
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  if (mimeType === "image/bmp") {
    if (buf.length < 26) return null;
    const width = buf.readInt32LE(18);
    const height = Math.abs(buf.readInt32LE(22));
    return { width, height };
  }
  if (mimeType === "image/webp") {
    if (buf.length < 21) return null;
    const chunk = buf.subarray(12, 16).toString("ascii");
    if (chunk === "VP8X" && buf.length >= 30) {
      const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      return { width, height };
    }
    if (chunk === "VP8L" && buf.length >= 25 && buf[20] === 0x2f) {
      const b0 = buf[21];
      const b1 = buf[22];
      const b2 = buf[23];
      const b3 = buf[24];
      const width = 1 + (b0 | ((b1 & 0x3f) << 8));
      const height = 1 + ((b1 >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10));
      return { width, height };
    }
    if (chunk === "VP8 " && buf.length >= 30) {
      if (buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
        return {
          width: buf.readUInt16LE(26) & 0x3fff,
          height: buf.readUInt16LE(28) & 0x3fff,
        };
      }
    }
    return null;
  }
  if (mimeType === "image/jpeg") {
    let offset = 2;
    while (offset + 4 <= buf.length) {
      if (buf[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      while (offset < buf.length && buf[offset] === 0xff) offset += 1;
      if (offset >= buf.length) break;
      const marker = buf[offset];
      offset += 1;
      if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      if (offset + 2 > buf.length) break;
      const segLen = buf.readUInt16BE(offset);
      if (segLen < 2 || offset + segLen > buf.length) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && segLen >= 7) {
        const height = buf.readUInt16BE(offset + 3);
        const width = buf.readUInt16BE(offset + 5);
        return { width, height };
      }
      offset += segLen;
    }
    return null;
  }
  return null;
}

interface Mp4ParsedMetadata {
  hasMoov: boolean;
  durationSec?: number;
  width?: number;
  height?: number;
}

function parseMoovBuffer(moov: Buffer): Mp4ParsedMetadata {
  let durationSec: number | undefined;
  let width: number | undefined;
  let height: number | undefined;

  const walkBoxes = (start: number, end: number, depth: number): void => {
    if (depth > 4) return;
    let offset = start;
    let seen = 0;
    while (offset + 8 <= end && seen < MAX_MP4_BOXES) {
      seen += 1;
      let size = moov.readUInt32BE(offset);
      const type = moov.subarray(offset + 4, offset + 8).toString("ascii");
      let headerSize = 8;
      if (size === 1) {
        if (offset + 16 > end) break;
        const big = moov.readBigUInt64BE(offset + 8);
        if (big > BigInt(end - offset)) break;
        size = Number(big);
        headerSize = 16;
      } else if (size === 0) {
        size = end - offset;
      }
      if (size < headerSize || offset + size > end) break;
      const payloadStart = offset + headerSize;
      const payloadEnd = offset + size;

      if (type === "mvhd" && payloadEnd - payloadStart >= 20) {
        const version = moov[payloadStart];
        if (version === 0 && payloadEnd - payloadStart >= 20) {
          const timescale = moov.readUInt32BE(payloadStart + 12);
          const duration = moov.readUInt32BE(payloadStart + 16);
          if (timescale > 0) durationSec = duration / timescale;
        } else if (version === 1 && payloadEnd - payloadStart >= 32) {
          const timescale = moov.readUInt32BE(payloadStart + 20);
          const duration = Number(moov.readBigUInt64BE(payloadStart + 24));
          if (timescale > 0 && Number.isFinite(duration)) durationSec = duration / timescale;
        }
      } else if (type === "tkhd" && payloadEnd - payloadStart >= 84) {
        const version = moov[payloadStart];
        const widthOffset = version === 1 ? payloadStart + 88 : payloadStart + 76;
        if (widthOffset + 8 <= payloadEnd) {
          const w = Math.round(moov.readUInt32BE(widthOffset) / 65536);
          const h = Math.round(moov.readUInt32BE(widthOffset + 4) / 65536);
          if (w > 0 || h > 0) {
            if (width === undefined || w * h > (width ?? 0) * (height ?? 0)) {
              width = w;
              height = h;
            }
          }
        }
      } else if (type === "trak" || type === "mdia" || type === "minf") {
        walkBoxes(payloadStart, payloadEnd, depth + 1);
      }
      offset += size;
    }
  };

  walkBoxes(0, moov.length, 0);
  return { hasMoov: true, durationSec, width, height };
}

async function parseMp4Metadata(filePath: string, fileSize: number): Promise<Mp4ParsedMetadata> {
  const fh = await open(filePath, "r");
  try {
    let offset = 0;
    const hdr = Buffer.alloc(16);
    for (let i = 0; i < MAX_MP4_BOXES && offset + 8 <= fileSize; i += 1) {
      const readLen = Math.min(16, fileSize - offset);
      const { bytesRead } = await fh.read(hdr, 0, readLen, offset);
      if (bytesRead < 8) break;
      let boxSize = hdr.readUInt32BE(0);
      const boxType = hdr.subarray(4, 8).toString("ascii");
      let headerSize = 8;
      if (boxSize === 1) {
        if (bytesRead < 16) break;
        const big = hdr.readBigUInt64BE(8);
        if (big > BigInt(fileSize - offset)) break;
        boxSize = Number(big);
        headerSize = 16;
      } else if (boxSize === 0) {
        boxSize = fileSize - offset;
      }
      if (boxSize < headerSize || offset + boxSize > fileSize) break;
      if (boxType === "moov") {
        const payloadLen = boxSize - headerSize;
        if (payloadLen > MAX_MOOV_BYTES) {
          return { hasMoov: true };
        }
        const moovBuf = Buffer.alloc(payloadLen);
        const res = await fh.read(moovBuf, 0, payloadLen, offset + headerSize);
        return parseMoovBuffer(moovBuf.subarray(0, res.bytesRead));
      }
      offset += boxSize;
    }
    return { hasMoov: false };
  } finally {
    await fh.close();
  }
}

async function probeVideoWithFfprobe(
  filePath: string,
): Promise<{ width?: number; height?: number; durationSec?: number } | null> {
  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height,duration:format=duration",
        "-of",
        "json",
        filePath,
      ],
      { timeout: 5000, maxBuffer: 256 * 1024 },
    );
    const parsed = JSON.parse(stdout) as {
      streams?: Array<{ width?: number; height?: number; duration?: string }>;
      format?: { duration?: string };
    };
    const stream = parsed.streams?.[0];
    const durRaw = stream?.duration ?? parsed.format?.duration;
    const durNum = durRaw !== undefined ? Number(durRaw) : Number.NaN;
    return {
      ...(typeof stream?.width === "number" ? { width: stream.width } : {}),
      ...(typeof stream?.height === "number" ? { height: stream.height } : {}),
      ...(Number.isFinite(durNum) ? { durationSec: durNum } : {}),
    };
  } catch {
    return null;
  }
}

function isRemoteOrInlineUrl(raw: string): boolean {
  return /^(?:https?:|data:|blob:)/i.test(raw.trim());
}

export async function preflightMediaFile(
  rawPath: string,
  expectedKind: MediaKind,
  field: string,
  options: MediaPreflightOptions = {},
): Promise<MediaFilePreflightResult> {
  const filePath = String(rawPath || "").trim();
  const errors: MediaPreflightIssue[] = [];
  const warnings: MediaPreflightIssue[] = [];
  const maxBytes = options.maxBytesByKind?.[expectedKind] ?? DEFAULT_MAX_BYTES_BY_KIND[expectedKind];
  const maxDurationSec = options.maxDurationSec ?? DEFAULT_MAX_DURATION_SEC;

  if (!filePath) {
    errors.push({
      code: "media_file_missing",
      severity: "error",
      field,
      mediaKind: expectedKind,
      message: `${field} path is empty.`,
    });
    return { ok: false, field, path: filePath, mediaKind: expectedKind, errors, warnings };
  }

  if (isRemoteOrInlineUrl(filePath)) {
    return { ok: true, field, path: filePath, mediaKind: expectedKind, errors, warnings };
  }

  const ext = extname(filePath).toLowerCase();
  const extSpec = EXT_TO_KIND_AND_MIMES[ext];

  let fileStat;
  try {
    fileStat = await stat(filePath);
  } catch {
    errors.push({
      code: "media_file_missing",
      severity: "error",
      field,
      path: filePath,
      mediaKind: expectedKind,
      message: `Media file does not exist: ${filePath}`,
    });
    return { ok: false, field, path: filePath, mediaKind: expectedKind, extension: ext, errors, warnings };
  }

  if (!fileStat.isFile()) {
    errors.push({
      code: "media_not_a_file",
      severity: "error",
      field,
      path: filePath,
      mediaKind: expectedKind,
      message: `Media path is not a regular file: ${filePath}`,
    });
    return { ok: false, field, path: filePath, mediaKind: expectedKind, extension: ext, errors, warnings };
  }

  try {
    await access(filePath, fsConstants.R_OK);
  } catch {
    errors.push({
      code: "media_unreadable",
      severity: "error",
      field,
      path: filePath,
      mediaKind: expectedKind,
      sizeBytes: fileStat.size,
      message: `Media file is not readable: ${filePath}`,
    });
    return {
      ok: false,
      field,
      path: filePath,
      mediaKind: expectedKind,
      sizeBytes: fileStat.size,
      extension: ext,
      errors,
      warnings,
    };
  }

  const sizeBytes = fileStat.size;
  if (sizeBytes <= 0) {
    errors.push({
      code: "media_empty_file",
      severity: "error",
      field,
      path: filePath,
      mediaKind: expectedKind,
      sizeBytes,
      message: `Media file is 0 bytes: ${filePath}`,
    });
    return { ok: false, field, path: filePath, mediaKind: expectedKind, sizeBytes, extension: ext, errors, warnings };
  }

  if (!extSpec || extSpec.kind !== expectedKind) {
    errors.push({
      code: "media_unsupported_extension",
      severity: "error",
      field,
      path: filePath,
      mediaKind: expectedKind,
      sizeBytes,
      message: `Unsupported ${expectedKind} extension "${ext || "(none)"}".`,
    });
  }

  if (sizeBytes > maxBytes) {
    errors.push({
      code: "media_payload_too_large",
      severity: "error",
      field,
      path: filePath,
      mediaKind: expectedKind,
      sizeBytes,
      limitBytes: maxBytes,
      message: `${expectedKind} payload (${(sizeBytes / MIB).toFixed(1)} MiB) exceeds limit (${(maxBytes / MIB).toFixed(1)} MiB).`,
    });
  }

  // Read header bytes for magic-byte MIME verification & image dimensions.
  let probeBuf: Buffer;
  try {
    const fh = await open(filePath, "r");
    try {
      const want = expectedKind === "image" ? Math.min(sizeBytes, MAX_IMAGE_PROBE_BYTES) : Math.min(sizeBytes, 64);
      const buf = Buffer.alloc(want);
      const { bytesRead } = await fh.read(buf, 0, want, 0);
      if (bytesRead <= 0) {
        errors.push({
          code: "media_unreadable",
          severity: "error",
          field,
          path: filePath,
          mediaKind: expectedKind,
          sizeBytes,
          message: `Could not read bytes from media file: ${filePath}`,
        });
        return {
          ok: false,
          field,
          path: filePath,
          mediaKind: expectedKind,
          sizeBytes,
          extension: ext,
          errors,
          warnings,
        };
      }
      probeBuf = buf.subarray(0, bytesRead);
    } finally {
      await fh.close();
    }
  } catch {
    errors.push({
      code: "media_unreadable",
      severity: "error",
      field,
      path: filePath,
      mediaKind: expectedKind,
      sizeBytes,
      message: `Failed reading bytes from media file: ${filePath}`,
    });
    return { ok: false, field, path: filePath, mediaKind: expectedKind, sizeBytes, extension: ext, errors, warnings };
  }

  const detectedMime = detectMimeFromHeader(probeBuf);
  if (!detectedMime) {
    errors.push({
      code: "media_corrupt_header",
      severity: "error",
      field,
      path: filePath,
      mediaKind: expectedKind,
      sizeBytes,
      message: `Unrecognized or corrupt ${expectedKind} header in ${filePath}.`,
    });
    return { ok: false, field, path: filePath, mediaKind: expectedKind, sizeBytes, extension: ext, errors, warnings };
  }

  if (!ALLOWED_MIMES_BY_KIND[expectedKind].has(detectedMime)) {
    errors.push({
      code: extSpec && extSpec.kind === expectedKind ? "media_mime_mismatch" : "media_unsupported_mime",
      severity: "error",
      field,
      path: filePath,
      mediaKind: expectedKind,
      mimeType: detectedMime,
      sizeBytes,
      message: `Detected MIME "${detectedMime}" is not valid for ${expectedKind} field "${field}" (${ext || "no ext"}).`,
    });
  } else if (extSpec && extSpec.kind === expectedKind && !extSpec.mimes.includes(detectedMime)) {
    errors.push({
      code: "media_mime_mismatch",
      severity: "error",
      field,
      path: filePath,
      mediaKind: expectedKind,
      mimeType: detectedMime,
      sizeBytes,
      message: `Extension "${ext}" does not match detected MIME "${detectedMime}".`,
    });
  }

  let width: number | undefined;
  let height: number | undefined;
  let durationSec: number | undefined;
  let probeSource: "header" | "ffprobe" | undefined;

  if (expectedKind === "image" && ALLOWED_MIMES_BY_KIND.image.has(detectedMime)) {
    const dims = parseImageDimensions(probeBuf, detectedMime);
    if (dims) {
      width = dims.width;
      height = dims.height;
      probeSource = "header";
      if (width <= 0 || height <= 0) {
        errors.push({
          code: "media_zero_dimensions",
          severity: "error",
          field,
          path: filePath,
          mediaKind: expectedKind,
          mimeType: detectedMime,
          sizeBytes,
          width,
          height,
          message: `Image has invalid zero dimensions (${width}x${height}).`,
        });
      }
    } else if (detectedMime === "image/png" || detectedMime === "image/gif" || detectedMime === "image/bmp") {
      errors.push({
        code: "media_corrupt_header",
        severity: "error",
        field,
        path: filePath,
        mediaKind: expectedKind,
        mimeType: detectedMime,
        sizeBytes,
        message: `Truncated or corrupt ${detectedMime} dimension header.`,
      });
    }
  }

  if (expectedKind === "video" && (detectedMime === "video/mp4" || detectedMime === "video/quicktime")) {
    const mp4 = await parseMp4Metadata(filePath, sizeBytes).catch(() => ({
      hasMoov: false,
      durationSec: undefined,
      width: undefined,
      height: undefined,
    }));
    if (mp4.hasMoov) {
      probeSource = "header";
      durationSec = mp4.durationSec;
      width = mp4.width;
      height = mp4.height;
    } else if (options.requireMoovAtom) {
      errors.push({
        code: "media_corrupt_header",
        severity: "error",
        field,
        path: filePath,
        mediaKind: expectedKind,
        mimeType: detectedMime,
        sizeBytes,
        message: `MP4/MOV container is missing a moov atom: ${filePath}`,
      });
    }

    if (options.probeFfprobe !== false && (durationSec === undefined || width === undefined || height === undefined)) {
      const ff = await probeVideoWithFfprobe(filePath);
      if (ff) {
        probeSource = "ffprobe";
        if (durationSec === undefined && ff.durationSec !== undefined) durationSec = ff.durationSec;
        if (width === undefined && ff.width !== undefined) width = ff.width;
        if (height === undefined && ff.height !== undefined) height = ff.height;
      }
    }

    if (width !== undefined && height !== undefined && (width <= 0 || height <= 0)) {
      errors.push({
        code: "media_zero_dimensions",
        severity: "error",
        field,
        path: filePath,
        mediaKind: expectedKind,
        mimeType: detectedMime,
        sizeBytes,
        width,
        height,
        message: `Video has invalid zero dimensions (${width}x${height}).`,
      });
    }
    if (durationSec !== undefined) {
      if (!Number.isFinite(durationSec) || durationSec <= 0) {
        errors.push({
          code: "media_invalid_duration",
          severity: "error",
          field,
          path: filePath,
          mediaKind: expectedKind,
          mimeType: detectedMime,
          sizeBytes,
          durationSec,
          message: `Video duration must be > 0s (got ${durationSec}).`,
        });
      } else if (durationSec > maxDurationSec) {
        errors.push({
          code: "media_duration_exceeded",
          severity: "error",
          field,
          path: filePath,
          mediaKind: expectedKind,
          mimeType: detectedMime,
          sizeBytes,
          durationSec,
          maxDurationSec,
          message: `Video duration (${durationSec.toFixed(1)}s) exceeds limit (${maxDurationSec}s).`,
        });
      }
    }
  }

  return {
    ok: errors.length === 0,
    field,
    path: filePath,
    mediaKind: expectedKind,
    sizeBytes,
    extension: ext,
    mimeType: detectedMime,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(durationSec !== undefined ? { durationSec: Number(durationSec.toFixed(3)) } : {}),
    ...(probeSource ? { probeSource } : {}),
    errors,
    warnings,
  };
}

export async function validateJobMediaPreflight(input: {
  platform: string;
  contentType?: string;
  media?: MediaPreflightPayload | null;
  requireMediaForPlatform?: boolean;
  options?: MediaPreflightOptions;
}): Promise<JobMediaPreflightResult> {
  const platform = String(input.platform || "")
    .trim()
    .toUpperCase();
  const contentType = String(input.contentType || "dynamic")
    .trim()
    .toLowerCase();
  const media = input.media ?? {};
  const platformLimits = PLATFORM_MEDIA_MAX_BYTES[platform] ?? {};
  const mergedOptions: MediaPreflightOptions = {
    ...input.options,
    maxBytesByKind: {
      ...DEFAULT_MAX_BYTES_BY_KIND,
      ...platformLimits,
      ...(input.options?.maxBytesByKind ?? {}),
    },
    maxDurationSec:
      input.options?.maxDurationSec ?? PLATFORM_VIDEO_MAX_DURATION_SEC[platform] ?? DEFAULT_MAX_DURATION_SEC,
  };

  const checkedFiles: MediaFilePreflightResult[] = [];
  const errors: MediaPreflightIssue[] = [];
  const warnings: MediaPreflightIssue[] = [];

  const hasVideo = Boolean(media.videoPath?.trim());
  const hasAudio = Boolean(media.audioPath?.trim());
  const images = Array.isArray(media.imagePaths) ? media.imagePaths.filter((p) => Boolean(p?.trim())) : [];
  const hasCover = Boolean(
    media.coverPath?.trim() || media.verticalCoverPath?.trim() || media.horizontalCoverPath?.trim(),
  );

  const isVideoTarget = platform.startsWith("VIDEO_") || contentType === "video";
  const isPodcastTarget = platform.startsWith("PODCAST_") || contentType === "podcast";
  const dynamicNeedsMedia =
    MEDIA_REQUIRED_DYNAMIC_PLATFORMS.has(platform) && !hasVideo && !hasAudio && images.length === 0;
  const forceRequired = input.requireMediaForPlatform === true && !hasVideo && !hasAudio && images.length === 0;

  if (isVideoTarget && !hasVideo) {
    errors.push({
      code: "media_required_missing",
      severity: "error",
      field: "videoPath",
      mediaKind: "video",
      message: `${platform} requires a videoPath before dispatch.`,
    });
  } else if (isPodcastTarget && !hasAudio) {
    errors.push({
      code: "media_required_missing",
      severity: "error",
      field: "audioPath",
      mediaKind: "audio",
      message: `${platform} requires an audioPath before dispatch.`,
    });
  } else if (dynamicNeedsMedia || forceRequired) {
    errors.push({
      code: "media_required_missing",
      severity: "error",
      field: "imagePaths",
      mediaKind: "image",
      message: `${platform} requires at least one image or video attachment before dispatch.`,
    });
  }

  if (isVideoTarget && hasVideo && !hasCover) {
    warnings.push({
      code: "media_missing_recommended_cover",
      severity: "warning",
      field: "coverPath",
      mediaKind: "image",
      message: `${platform} has no cover image attached; platform will auto-pick a frame.`,
    });
  }

  const singleChecks: Array<{ field: keyof MediaPreflightPayload; kind: MediaKind }> = [
    { field: "videoPath", kind: "video" },
    { field: "coverPath", kind: "image" },
    { field: "verticalCoverPath", kind: "image" },
    { field: "horizontalCoverPath", kind: "image" },
    { field: "audioPath", kind: "audio" },
  ];

  for (const check of singleChecks) {
    const val = media[check.field];
    if (typeof val === "string" && val.trim()) {
      const res = await preflightMediaFile(val, check.kind, check.field, mergedOptions);
      checkedFiles.push(res);
      errors.push(...res.errors);
      warnings.push(...res.warnings);
    }
  }

  for (let i = 0; i < images.length; i += 1) {
    const res = await preflightMediaFile(images[i], "image", `imagePaths[${i}]`, mergedOptions);
    checkedFiles.push(res);
    errors.push(...res.errors);
    warnings.push(...res.warnings);
  }

  const ok = errors.length === 0;
  const summary = ok
    ? `preflight ok (${checkedFiles.length} file(s) checked${warnings.length ? `, ${warnings.length} warning(s)` : ""})`
    : `preflight failed: ${errors.map((e) => `${e.code}(${e.field})`).join(", ")}`;

  return { ok, platform, contentType, checkedFiles, errors, warnings, summary };
}

export function formatMediaPreflightError(result: JobMediaPreflightResult): string {
  const first = result.errors[0];
  if (!first) return "MEDIA_PREFLIGHT_FAILED";
  const extra = result.errors.length > 1 ? ` (+${result.errors.length - 1} more)` : "";
  return `MEDIA_PREFLIGHT_FAILED: [${first.code}] ${first.message}${extra}`;
}
