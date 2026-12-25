// Compose a high-contrast cover from a real video frame or source image.
// Supports deterministic 16px-aligned pixel sizing, interactive MM:SS frame
// scrubbing, local crop/zoom, logo/QR/text watermark overlays, and readable headlines.

export type CoverStyle = "impact" | "banner" | "minimal";
export type CoverAspectRatio = "16:9" | "9:16" | "1:1" | "3:4" | "4:3";
export type CoverResolutionTier = "1K" | "2K";
export type CoverWatermarkPosition = "tl" | "tr" | "bl" | "br";

export interface CoverPixelSize {
  width: number;
  height: number;
  aspectRatio: CoverAspectRatio;
  tier: CoverResolutionTier;
}

export interface ExtractedVideoFrame {
  dataUrl: string;
  width: number;
  height: number;
  durationSec: number;
  timeSec: number;
}

export interface CoverCropOptions {
  /** Horizontal pan offset in [-1, 1]; 0 is centered. */
  x?: number;
  /** Vertical pan offset in [-1, 1]; 0 is centered. */
  y?: number;
  /** Zoom multiplier >= 1 (clamped to [1, 4]). */
  scale?: number;
}

export interface CoverWatermarkOptions {
  text?: string;
  logoDataUrl?: string;
  qrDataUrl?: string;
  position: CoverWatermarkPosition;
  opacity?: number;
  sizeRatio?: number;
}

export interface CoverTitleOverlayOptions {
  title: string;
  subtitle?: string;
  style?: CoverStyle;
}

export interface ComposeCoverOptions {
  aspectRatio: CoverAspectRatio;
  tier?: CoverResolutionTier;
  crop?: CoverCropOptions;
  watermark?: CoverWatermarkOptions;
  titleOverlay?: CoverTitleOverlayOptions;
  format?: "image/jpeg" | "image/png" | "image/webp";
  quality?: number;
}

export interface ComposedCoverResult {
  dataUrl: string;
  width: number;
  height: number;
  mimeType: string;
}

type DrawContext2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const FONT = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Arial Black", sans-serif';

const COVER_PIXEL_TABLE: Record<CoverResolutionTier, Record<CoverAspectRatio, readonly [number, number]>> = {
  "1K": {
    "16:9": [1280, 720],
    "9:16": [720, 1280],
    "1:1": [1024, 1024],
    "3:4": [960, 1280],
    "4:3": [1280, 960],
  },
  "2K": {
    "16:9": [2560, 1440],
    "9:16": [1440, 2560],
    "1:1": [2048, 2048],
    "3:4": [1536, 2048],
    "4:3": [2048, 1536],
  },
};

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * Solve exact 16px-aligned cover dimensions for common creator aspect ratios.
 */
export function solveCoverPixelSize(aspectRatio: CoverAspectRatio, tier: CoverResolutionTier = "1K"): CoverPixelSize {
  const safeTier: CoverResolutionTier = tier === "2K" ? "2K" : "1K";
  const safeRatio: CoverAspectRatio = aspectRatio in COVER_PIXEL_TABLE[safeTier] ? aspectRatio : "16:9";
  const [width, height] = COVER_PIXEL_TABLE[safeTier][safeRatio];
  return { width, height, aspectRatio: safeRatio, tier: safeTier };
}

/**
 * Format playback seconds as MM:SS (or HH:MM:SS for videos >= 1 hour) for interactive frame scrubbers.
 */
export function formatScrubTimestamp(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? Math.floor(seconds) : 0);
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const mm = String(mins).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  return hours > 0 ? `${String(hours).padStart(2, "0")}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function shortenCoverTitle(value: string): string {
  const clean = value
    .replace(/[“”"'《》【】]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "";
  if (/[\u3400-\u9fff]/.test(clean)) return [...clean].slice(0, 12).join("");
  return clean.split(" ").slice(0, 6).join(" ");
}

function drawFrame(context: DrawContext2D, video: HTMLVideoElement, width: number, height: number) {
  const scale = Math.max(width / video.videoWidth, height / video.videoHeight);
  const sourceWidth = width / scale;
  const sourceHeight = height / scale;
  context.drawImage(
    video,
    (video.videoWidth - sourceWidth) / 2,
    (video.videoHeight - sourceHeight) / 2,
    sourceWidth,
    sourceHeight,
    0,
    0,
    width,
    height,
  );
}

function layoutTitle(context: DrawContext2D, text: string, width: number, portrait: boolean) {
  const maxWidth = width * 0.86;
  const maxLines = portrait ? 3 : 2;
  const base = Math.round(width * (portrait ? 0.12 : 0.11));
  const spaced = /\s/.test(text);
  const tokens = spaced ? text.split(/\s+/).filter(Boolean) : [...text];
  for (let size = base; size >= 40; size -= 4) {
    context.font = `900 ${size}px ${FONT}`;
    const lines: string[] = [];
    let line = "";
    for (const token of tokens) {
      const candidate = line ? `${line}${spaced ? " " : ""}${token}` : token;
      if (context.measureText(candidate).width > maxWidth && line) {
        lines.push(line);
        line = token;
        if (lines.length === maxLines) break;
      } else {
        line = candidate;
      }
    }
    if (lines.length < maxLines && line) lines.push(line);
    if (lines.length <= maxLines) {
      if (lines.length > 1) {
        const last = [...lines[lines.length - 1]];
        if (last.length === 1) {
          const previous = [...lines[lines.length - 2]];
          if (previous.length > 1) {
            last.unshift(previous.pop() as string);
            lines[lines.length - 2] = previous.join("");
            lines[lines.length - 1] = last.join("");
          }
        }
      }
      const joined = spaced ? lines.join(" ") : lines.join("");
      if (joined.replace(/\s/g, "").length < text.replace(/\s/g, "").length) {
        const last = [...(lines[lines.length - 1] ?? "")];
        lines[lines.length - 1] = `${last.slice(0, -1).join("")}…`;
      }
      return { lines, size };
    }
  }
  return { lines: [[...text].slice(0, 10).join("")], size: 48 };
}

function drawText(
  context: DrawContext2D,
  layout: { lines: string[]; size: number },
  width: number,
  height: number,
  style: CoverStyle,
  subtitle?: string,
) {
  const { lines, size } = layout;
  const lineHeight = size * 1.08;
  const padding = width * 0.06;
  const cleanSubtitle = subtitle?.trim() ?? "";
  const subtitleReserve = cleanSubtitle ? Math.round(size * 0.65) : 0;
  const baseY = height - padding - subtitleReserve - (lines.length - 1) * lineHeight - size * 0.15;

  if (style === "banner") {
    const blockHeight = lines.length * lineHeight + size * 0.55;
    const top = baseY - size - size * 0.1;
    context.save();
    context.translate(width / 2, top + blockHeight / 2);
    context.rotate(-0.025);
    context.fillStyle = "rgba(215, 38, 46, 1)";
    context.fillRect(-width / 2 - 20, -blockHeight / 2, width + 40, blockHeight);
    context.restore();
  }

  context.textBaseline = "alphabetic";
  context.textAlign = "left";
  context.lineJoin = "round";
  lines.forEach((line, index) => {
    const y = baseY + index * lineHeight;
    context.font = `900 ${size}px ${FONT}`;
    context.lineWidth = Math.max(6, size * (style === "minimal" ? 0.08 : 0.12));
    context.strokeStyle = "rgba(8, 8, 10, 0.92)";
    context.shadowColor = "rgba(0, 0, 0, 0.55)";
    context.shadowBlur = size * 0.18;
    context.shadowOffsetY = size * 0.04;
    context.strokeText(line, padding, y);
    context.shadowColor = "transparent";
    context.shadowBlur = 0;
    context.shadowOffsetY = 0;
    context.fillStyle = style === "impact" ? "rgba(255, 225, 77, 1)" : "rgba(255, 255, 255, 1)";
    context.fillText(line, padding, y);
  });

  if (style === "impact") {
    context.fillStyle = "rgba(226, 59, 50, 1)";
    context.fillRect(padding + 4, baseY + size * 0.2, Math.min(width * 0.22, 180), Math.max(8, size * 0.07));
  }

  if (cleanSubtitle) {
    const subSize = Math.max(22, Math.round(size * 0.38));
    const subY = height - padding - subSize * 0.12;
    context.save();
    context.font = `700 ${subSize}px ${FONT}`;
    context.lineWidth = Math.max(4, subSize * 0.14);
    context.strokeStyle = "rgba(8, 8, 10, 0.85)";
    context.strokeText(cleanSubtitle, padding, subY, width - padding * 2);
    context.fillStyle = "rgba(248, 250, 252, 0.96)";
    context.fillText(cleanSubtitle, padding, subY, width - padding * 2);
    context.restore();
  }
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunkSize = 0x8000;
  let binary = "";
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return `data:${blob.type || "image/jpeg"};base64,${btoa(binary)}`;
}

async function loadDrawableImage(
  sourceUrl: string,
): Promise<{ source: CanvasImageSource; width: number; height: number; release: () => void }> {
  if (typeof fetch === "function" && typeof createImageBitmap === "function") {
    try {
      const response = await fetch(sourceUrl);
      if (response.ok) {
        const bitmap = await createImageBitmap(await response.blob());
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          release: () => bitmap.close(),
        };
      }
    } catch {
      // Fall back to HTMLImageElement below when fetch/createImageBitmap is restricted.
    }
  }

  if (typeof Image === "undefined") {
    throw new Error("Image decoding is unavailable in this environment");
  }

  return await new Promise((resolve, reject) => {
    const img = new Image();
    if (!sourceUrl.startsWith("data:") && !sourceUrl.startsWith("blob:")) {
      img.crossOrigin = "anonymous";
    }
    img.onload = () => {
      const width = img.naturalWidth || img.width;
      const height = img.naturalHeight || img.height;
      if (!width || !height) {
        reject(new Error("Image has zero dimensions"));
        return;
      }
      resolve({ source: img, width, height, release: () => undefined });
    };
    img.onerror = () => reject(new Error("Failed to load image source"));
    img.src = sourceUrl;
  });
}

function drawRoundedRectPath(
  context: DrawContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  const r = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + r, y);
  context.lineTo(x + width - r, y);
  context.quadraticCurveTo(x + width, y, x + width, y + r);
  context.lineTo(x + width, y + height - r);
  context.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  context.lineTo(x + r, y + height);
  context.quadraticCurveTo(x, y + height, x, y + height - r);
  context.lineTo(x, y + r);
  context.quadraticCurveTo(x, y, x + r, y);
  context.closePath();
}

async function drawWatermark(
  context: DrawContext2D,
  width: number,
  height: number,
  watermark: CoverWatermarkOptions,
): Promise<void> {
  const text = watermark.text?.trim() ?? "";
  const hasLogo = Boolean(watermark.logoDataUrl?.trim());
  const hasQr = Boolean(watermark.qrDataUrl?.trim());
  if (!text && !hasLogo && !hasQr) return;

  const shortEdge = Math.min(width, height);
  const margin = Math.round(shortEdge * 0.045);
  const ratio = clamp(watermark.sizeRatio ?? 0.14, 0.06, 0.35);
  const boxSize = Math.round(shortEdge * ratio);
  const gap = Math.max(10, Math.round(boxSize * 0.14));
  const opacity = clamp(watermark.opacity ?? 0.9, 0.1, 1);

  const logoAsset = hasLogo ? await loadDrawableImage(watermark.logoDataUrl as string) : null;
  const qrAsset = hasQr ? await loadDrawableImage(watermark.qrDataUrl as string) : null;

  try {
    context.save();
    context.globalAlpha = opacity;

    const qrPad = Math.max(6, Math.round(boxSize * 0.08));
    const qrOuter = qrAsset ? boxSize + qrPad * 2 : 0;

    let logoW = 0;
    let logoH = 0;
    if (logoAsset) {
      const logoScale = Math.min(boxSize / logoAsset.width, boxSize / logoAsset.height);
      logoW = Math.max(16, Math.round(logoAsset.width * logoScale));
      logoH = Math.max(16, Math.round(logoAsset.height * logoScale));
    }

    let textPillW = 0;
    let textPillH = 0;
    const textFontSize = Math.max(16, Math.round(shortEdge * 0.028));
    const textPadX = Math.round(textFontSize * 0.72);
    const textPadY = Math.round(textFontSize * 0.42);
    if (text) {
      context.font = `700 ${textFontSize}px ${FONT}`;
      const maxTextW = Math.round(width * 0.48);
      const measured = Math.min(maxTextW, Math.ceil(context.measureText(text).width));
      textPillW = measured + textPadX * 2;
      textPillH = textFontSize + textPadY * 2;
    }

    const parts: Array<{ kind: "logo" | "text" | "qr"; w: number; h: number }> = [];
    if (logoAsset) parts.push({ kind: "logo", w: logoW, h: logoH });
    if (text) parts.push({ kind: "text", w: textPillW, h: textPillH });
    if (qrAsset) parts.push({ kind: "qr", w: qrOuter, h: qrOuter });

    const totalW = parts.reduce((acc, part, idx) => acc + part.w + (idx > 0 ? gap : 0), 0);
    const totalH = parts.reduce((acc, part) => Math.max(acc, part.h), 0);

    const isRight = watermark.position === "tr" || watermark.position === "br";
    const isBottom = watermark.position === "bl" || watermark.position === "br";
    const startX = isRight ? Math.max(margin, width - margin - totalW) : margin;
    const startY = isBottom ? Math.max(margin, height - margin - totalH) : margin;

    let cursorX = startX;
    for (const part of parts) {
      const y = startY + Math.round((totalH - part.h) / 2);
      if (part.kind === "logo" && logoAsset) {
        context.drawImage(logoAsset.source, cursorX, y, part.w, part.h);
      } else if (part.kind === "text") {
        drawRoundedRectPath(context, cursorX, y, part.w, part.h, Math.round(part.h / 2));
        context.fillStyle = "rgba(15, 23, 42, 0.72)";
        context.fill();
        context.font = `700 ${textFontSize}px ${FONT}`;
        context.textBaseline = "middle";
        context.textAlign = "left";
        context.fillStyle = "rgba(255, 255, 255, 0.96)";
        context.fillText(text, cursorX + textPadX, y + part.h / 2, part.w - textPadX * 2);
      } else if (part.kind === "qr" && qrAsset) {
        drawRoundedRectPath(context, cursorX, y, part.w, part.h, Math.max(8, Math.round(part.w * 0.1)));
        context.fillStyle = "rgba(255, 255, 255, 0.96)";
        context.fill();
        const prevSmooth = context.imageSmoothingEnabled;
        context.imageSmoothingEnabled = false;
        context.drawImage(qrAsset.source, cursorX + qrPad, y + qrPad, boxSize, boxSize);
        context.imageSmoothingEnabled = prevSmooth;
      }
      cursorX += part.w + gap;
    }

    context.restore();
  } finally {
    logoAsset?.release();
    qrAsset?.release();
  }
}

/**
 * Extract a frame at a specific timestamp (seconds) from a local File or video URL
 * for interactive MM:SS video cover scrubbing.
 */
export async function extractVideoFrameAtTime(videoSrc: string | File, timeSec: number): Promise<ExtractedVideoFrame> {
  if (typeof document === "undefined") {
    throw new Error("Video frame extraction requires a browser document context");
  }
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";

  let objectUrl: string | null = null;
  if (typeof videoSrc === "string") {
    if (!videoSrc.startsWith("blob:") && !videoSrc.startsWith("data:")) {
      video.crossOrigin = "anonymous";
    }
    video.src = videoSrc;
  } else {
    objectUrl = URL.createObjectURL(videoSrc);
    video.src = objectUrl;
  }

  const waitForEvent = (eventName: string, timeoutMs = 15_000) =>
    new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out waiting for video ${eventName}`));
      }, timeoutMs);
      const onDone = () => {
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error("Failed to decode video source"));
      };
      const cleanup = () => {
        window.clearTimeout(timer);
        video.removeEventListener(eventName, onDone);
        video.removeEventListener("error", onError);
      };
      video.addEventListener(eventName, onDone, { once: true });
      video.addEventListener("error", onError, { once: true });
    });

  try {
    if (video.readyState < 1) {
      await waitForEvent("loadedmetadata");
    }
    const durationSec = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const requested = Number.isFinite(timeSec) ? Math.max(0, timeSec) : 0;
    const targetTime = durationSec > 0 ? Math.min(requested, Math.max(0, durationSec - 0.05)) : requested;

    if (Math.abs(video.currentTime - targetTime) > 0.01) {
      const seekPromise = waitForEvent("seeked");
      video.currentTime = targetTime;
      await seekPromise;
    } else if (video.readyState < 2) {
      await waitForEvent("loadeddata");
    }

    const naturalW = video.videoWidth;
    const naturalH = video.videoHeight;
    if (!naturalW || !naturalH) {
      throw new Error("Video frame is not ready");
    }

    const maxEdge = 2560;
    const downscale = Math.min(1, maxEdge / Math.max(naturalW, naturalH));
    const width = Math.max(1, Math.round(naturalW * downscale));
    const height = Math.max(1, Math.round(naturalH * downscale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable");
    context.drawImage(video, 0, 0, width, height);

    const dataUrl = canvas.toDataURL("image/jpeg", 0.92);
    return {
      dataUrl,
      width,
      height,
      durationSec,
      timeSec: targetTime,
    };
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Local deterministic cover compositor: resizes/crops to exact 16px-aligned aspect ratios,
 * applies optional headline overlay, and stamps brand logo / QR / text watermarks with zero server round-trips.
 */
export async function composeCoverImage(
  sourceDataUrl: string,
  opts: ComposeCoverOptions,
): Promise<ComposedCoverResult> {
  const { width, height } = solveCoverPixelSize(opts.aspectRatio, opts.tier ?? "1K");
  const mimeType = opts.format ?? "image/jpeg";
  const quality = clamp(opts.quality ?? 0.92, 0.4, 1);

  const useOffscreen = typeof OffscreenCanvas !== "undefined";
  const offscreen = useOffscreen ? new OffscreenCanvas(width, height) : null;
  const domCanvas = !offscreen && typeof document !== "undefined" ? document.createElement("canvas") : null;
  if (domCanvas) {
    domCanvas.width = width;
    domCanvas.height = height;
  }

  const context: DrawContext2D | null = offscreen
    ? offscreen.getContext("2d")
    : domCanvas
      ? domCanvas.getContext("2d")
      : null;
  if (!context) {
    throw new Error("Canvas is unavailable");
  }

  const sourceAsset = await loadDrawableImage(sourceDataUrl);
  try {
    // Solid neutral dark backdrop prevents transparent edges on PNG sources
    context.fillStyle = "rgba(12, 18, 34, 1)";
    context.fillRect(0, 0, width, height);

    // Deterministic cover-fit + crop/zoom
    const zoom = clamp(opts.crop?.scale ?? 1, 1, 4);
    const panX = clamp(opts.crop?.x ?? 0, -1, 1);
    const panY = clamp(opts.crop?.y ?? 0, -1, 1);
    const baseScale = Math.max(width / sourceAsset.width, height / sourceAsset.height);
    const drawW = sourceAsset.width * baseScale * zoom;
    const drawH = sourceAsset.height * baseScale * zoom;
    const overflowX = Math.max(0, drawW - width);
    const overflowY = Math.max(0, drawH - height);
    const drawX = -overflowX / 2 - panX * (overflowX / 2);
    const drawY = -overflowY / 2 - panY * (overflowY / 2);

    context.drawImage(sourceAsset.source, drawX, drawY, drawW, drawH);

    // Optional headline & subtitle overlay
    const headlineRaw = opts.titleOverlay?.title?.trim() ?? "";
    if (headlineRaw) {
      const scrim = context.createLinearGradient(0, height * 0.38, 0, height);
      scrim.addColorStop(0, "rgba(0, 0, 0, 0)");
      scrim.addColorStop(1, "rgba(0, 0, 0, 0.74)");
      context.fillStyle = scrim;
      context.fillRect(0, height * 0.38, width, height * 0.62);

      const portrait = height > width;
      const headline = shortenCoverTitle(headlineRaw) || headlineRaw.slice(0, 24);
      const layout = layoutTitle(context, headline, width, portrait);
      drawText(context, layout, width, height, opts.titleOverlay?.style ?? "impact", opts.titleOverlay?.subtitle);
    }

    // Optional brand logo / QR / text watermark
    if (opts.watermark) {
      await drawWatermark(context, width, height, opts.watermark);
    }
  } finally {
    sourceAsset.release();
  }

  let dataUrl: string;
  if (offscreen) {
    const blob = await offscreen.convertToBlob({ type: mimeType, quality });
    dataUrl = await blobToDataUrl(blob);
  } else if (domCanvas) {
    dataUrl = domCanvas.toDataURL(mimeType, quality);
  } else {
    throw new Error("Canvas export failed");
  }

  return { dataUrl, width, height, mimeType };
}

export async function coverFileFromVideo(
  video: HTMLVideoElement,
  aspect: "16:9" | "9:16",
  title: string,
  style: CoverStyle,
): Promise<File> {
  if (!video.videoWidth || !video.videoHeight) throw new Error("Video frame is not ready");
  const portrait = aspect === "9:16";
  const { width, height } = solveCoverPixelSize(aspect, "1K");
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas is unavailable");

  context.filter = "contrast(1.06) saturate(1.12)";
  drawFrame(context, video, width, height);
  context.filter = "none";

  const scrim = context.createLinearGradient(0, height * 0.35, 0, height);
  scrim.addColorStop(0, "rgba(0, 0, 0, 0)");
  scrim.addColorStop(1, "rgba(0, 0, 0, 0.74)");
  context.fillStyle = scrim;
  context.fillRect(0, height * 0.35, width, height * 0.65);

  const vignette = context.createRadialGradient(
    width / 2,
    height / 2,
    height * 0.3,
    width / 2,
    height / 2,
    height * 0.9,
  );
  vignette.addColorStop(0, "rgba(0, 0, 0, 0)");
  vignette.addColorStop(1, "rgba(0, 0, 0, 0.26)");
  context.fillStyle = vignette;
  context.fillRect(0, 0, width, height);

  const headline = shortenCoverTitle(title) || "封面标题";
  drawText(context, layoutTitle(context, headline, width, portrait), width, height, style);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
  if (!blob) throw new Error("Cover generation failed");
  return new File([blob], `cover-generated-${style}-${portrait ? "portrait" : "landscape"}.jpg`, {
    type: "image/jpeg",
  });
}
