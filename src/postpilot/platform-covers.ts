import { PLATFORM_COVER_BACKGROUND, VIDEO_COVER_SPECS, type VideoCoverFile } from "./video-cover-specs";

type CoverSource = { url: string; name?: string; type?: string };

export const PLATFORM_COVER_QA_ACTION = "MULTIPOST_EXTENSION_PLATFORM_COVER_QA";

export interface PlatformCoverInspectionSlot {
  slot: string;
  name: string;
  width: number;
  height: number;
  expectedWidth: number;
  expectedHeight: number;
  background: string;
  sizeMatches: boolean;
  backgroundMatches: boolean;
}

export interface PlatformCoverInspection {
  ok: boolean;
  background: string;
  platforms: Array<{
    name: string;
    slots: PlatformCoverInspectionSlot[];
  }>;
}

function isCoverSource(value: unknown): value is CoverSource {
  return Boolean(value && typeof value === "object" && typeof (value as CoverSource).url === "string");
}

function isVideoCoverFile(value: unknown): value is VideoCoverFile {
  return Boolean(
    value &&
      typeof value === "object" &&
      typeof (value as VideoCoverFile).name === "string" &&
      typeof (value as VideoCoverFile).url === "string",
  );
}

function hexColor(red: number, green: number, blue: number): string {
  return `#${[red, green, blue].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

function coverSource(content: Record<string, unknown>, role: "portrait" | "landscape"): CoverSource | undefined {
  const explicit = role === "portrait" ? content.verticalCover : content.horizontalCover;
  const fallback = content.cover;
  return isCoverSource(explicit) ? explicit : isCoverSource(fallback) ? fallback : undefined;
}

async function loadBitmap(url: string): Promise<ImageBitmap> {
  const response = await fetch(url);
  if (!response.ok) throw new Error("Cannot load platform cover source");
  return createImageBitmap(await response.blob());
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunkSize = 0x8000;
  let binary = "";
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return `data:${blob.type || "image/png"};base64,${btoa(binary)}`;
}

function sampleBackgroundColor(bitmap: ImageBitmap): string {
  try {
    const probe = new OffscreenCanvas(1, 1);
    const ctx = probe.getContext("2d");
    if (!ctx) return PLATFORM_COVER_BACKGROUND;
    ctx.drawImage(bitmap, 0, 0, 1, 1, 0, 0, 1, 1);
    const [red, green, blue, alpha] = ctx.getImageData(0, 0, 1, 1).data;
    return alpha >= 240 ? hexColor(red, green, blue) : PLATFORM_COVER_BACKGROUND;
  } catch {
    return PLATFORM_COVER_BACKGROUND;
  }
}

async function renderCover(source: CoverSource, slot: string, width: number, height: number): Promise<VideoCoverFile> {
  const bitmap = await loadBitmap(source.url);
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Cannot create platform cover canvas");
  const srcRatio = bitmap.width / bitmap.height;
  const dstRatio = width / height;
  const bg = sampleBackgroundColor(bitmap);
  context.fillStyle = bg;
  context.fillRect(0, 0, width, height);
  if (Math.abs(srcRatio - dstRatio) / dstRatio <= 0.03) {
    context.drawImage(bitmap, 0, 0, width, height);
  } else {
    const scale = Math.min(width / bitmap.width, height / bitmap.height);
    const drawWidth = bitmap.width * scale;
    const drawHeight = bitmap.height * scale;
    context.drawImage(bitmap, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
  }
  bitmap.close();
  const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 });
  return {
    name: `${slot}-${width}x${height}.jpg`,
    url: await blobToDataUrl(blob),
    type: "image/jpeg",
    size: blob.size,
    width,
    height,
  };
}

export async function resolvePlatformCoverAssets<
  T extends { platforms: Array<{ name: string }>; data: object; variants?: Record<string, unknown> },
>(syncData: T): Promise<T> {
  const content = syncData.data as Record<string, unknown>;
  const masterPortrait = coverSource(content, "portrait");
  const masterLandscape = coverSource(content, "landscape");
  const variants = { ...(syncData.variants ?? {}) };
  const requiredPlatforms = new Set(syncData.platforms.map((platform) => platform.name));
  for (const platform of requiredPlatforms) {
    const spec = VIDEO_COVER_SPECS[platform];
    if (!spec) continue;
    const current = variants[platform];
    const currentObj = current && typeof current === "object" ? (current as Record<string, unknown>) : undefined;
    const currentAssets: Record<string, unknown> =
      currentObj && typeof currentObj.platformAssets === "object" && currentObj.platformAssets
        ? (currentObj.platformAssets as Record<string, unknown>)
        : {};
    const variantPortrait = currentObj ? coverSource(currentObj, "portrait") : undefined;
    const variantLandscape = currentObj ? coverSource(currentObj, "landscape") : undefined;
    const entries: Array<readonly [string, unknown]> = [];
    for (const [slot, slotSpec] of Object.entries(spec.slots)) {
      const existingAsset = currentAssets[slot];
      if (
        isVideoCoverFile(existingAsset) &&
        existingAsset.width === slotSpec.width &&
        existingAsset.height === slotSpec.height
      ) {
        entries.push([slot, existingAsset] as const);
        continue;
      }
      const explicitSlot =
        currentObj && isCoverSource(currentObj[slot]) ? (currentObj[slot] as CoverSource) : undefined;
      const source =
        explicitSlot ??
        (slotSpec.source === "portrait" ? (variantPortrait ?? masterPortrait) : (variantLandscape ?? masterLandscape));
      if (!source) continue;
      const file = await renderCover(source, slot, slotSpec.width, slotSpec.height);
      entries.push([slot, slot === "images" ? [file] : file] as const);
    }
    if (!entries.length) continue;
    variants[platform] = {
      ...(currentObj ?? {}),
      platformAssets: { ...currentAssets, ...Object.fromEntries(entries) },
    };
  }
  return { ...syncData, variants };
}

async function inspectCoverFile(
  file: VideoCoverFile,
  slot: string,
  expectedWidth: number,
  expectedHeight: number,
): Promise<PlatformCoverInspectionSlot> {
  const bitmap = await loadBitmap(file.url);
  const canvas = new OffscreenCanvas(1, 1);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Cannot inspect platform cover canvas");
  context.drawImage(bitmap, 0, 0, 1, 1, 0, 0, 1, 1);
  const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
  const background = hexColor(red, green, blue);
  const width = bitmap.width;
  const height = bitmap.height;
  bitmap.close();
  return {
    slot,
    name: file.name,
    width,
    height,
    expectedWidth,
    expectedHeight,
    background,
    sizeMatches: width === expectedWidth && height === expectedHeight,
    backgroundMatches: /^#[0-9a-f]{6}$/i.test(background),
  };
}

export async function inspectPlatformCoverAssets<
  T extends { platforms: Array<{ name: string }>; data: object; variants?: Record<string, unknown> },
>(syncData: T): Promise<PlatformCoverInspection> {
  const resolved = await resolvePlatformCoverAssets(syncData);
  const platforms: PlatformCoverInspection["platforms"] = [];
  for (const platform of resolved.platforms) {
    const spec = VIDEO_COVER_SPECS[platform.name];
    if (!spec) continue;
    const variant = resolved.variants?.[platform.name];
    const platformAssets =
      variant && typeof variant === "object" && "platformAssets" in variant
        ? ((variant as { platformAssets?: unknown }).platformAssets as Record<string, unknown>) || {}
        : {};
    const slots: PlatformCoverInspectionSlot[] = [];
    for (const [slot, expected] of Object.entries(spec.slots)) {
      const value = platformAssets[slot];
      const files = Array.isArray(value) ? value : [value];
      for (const file of files) {
        if (!isVideoCoverFile(file)) continue;
        slots.push(await inspectCoverFile(file, slot, expected.width, expected.height));
      }
    }
    platforms.push({ name: platform.name, slots });
  }
  const inspectedSlots = platforms.flatMap((platform) => platform.slots);
  return {
    ok: inspectedSlots.length > 0 && inspectedSlots.every((slot) => slot.sizeMatches && slot.backgroundMatches),
    background: PLATFORM_COVER_BACKGROUND,
    platforms,
  };
}
