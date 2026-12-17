export interface VideoCoverFile {
  name: string;
  url: string;
  type?: string;
  size?: number;
  width?: number;
  height?: number;
}

export interface VideoCoverSlotSpec {
  width: number;
  height: number;
  source: "portrait" | "landscape";
}

export interface VideoCoverSpec {
  aspect: string;
  width: number;
  height: number;
  safeArea: string;
  slots: Record<string, VideoCoverSlotSpec>;
}

export const VIDEO_COVER_SPECS: Record<string, VideoCoverSpec> = {
  VIDEO_YOUTUBE: {
    aspect: "16:9",
    width: 1280,
    height: 720,
    safeArea: "title 10% inset; face 12% right inset",
    slots: { cover: { width: 1280, height: 720, source: "landscape" } },
  },
  VIDEO_BILIBILI: {
    aspect: "16:9",
    width: 1280,
    height: 720,
    safeArea: "title 8% inset; face 10% right inset",
    slots: {
      horizontalCover: { width: 1280, height: 720, source: "landscape" },
      cover: { width: 1280, height: 720, source: "landscape" },
    },
  },
  VIDEO_DOUYIN: {
    aspect: "3:4",
    width: 1080,
    height: 1440,
    safeArea: "title 8% inset; bottom 18% UI-free",
    slots: {
      verticalCover: { width: 1080, height: 1440, source: "portrait" },
      cover: { width: 1080, height: 1440, source: "portrait" },
      horizontalCover: { width: 1280, height: 720, source: "landscape" },
    },
  },
  VIDEO_REDNOTE: {
    aspect: "3:4",
    width: 1080,
    height: 1440,
    safeArea: "title 10% inset; bottom 15% UI-free",
    slots: { cover: { width: 1080, height: 1440, source: "portrait" } },
  },
  VIDEO_WEIXINCHANNEL: {
    aspect: "6:7 + 16:9",
    width: 1080,
    height: 1260,
    safeArea: "vertical title 8% inset; horizontal title 10% inset",
    slots: {
      verticalCover: { width: 1080, height: 1260, source: "portrait" },
      horizontalCover: { width: 1080, height: 608, source: "landscape" },
    },
  },
  VIDEO_KUAISHOU: {
    aspect: "3:4",
    width: 1080,
    height: 1440,
    safeArea: "title 10% inset; bottom 16% UI-free",
    slots: { cover: { width: 1080, height: 1440, source: "portrait" } },
  },
  VIDEO_ZHIHU: {
    aspect: "16:9",
    width: 1280,
    height: 720,
    safeArea: "title 8% inset; face 10% right inset",
    slots: { cover: { width: 1280, height: 720, source: "landscape" } },
  },
  DYNAMIC_PINTEREST: {
    aspect: "2:3",
    width: 1000,
    height: 1500,
    safeArea: "title 8% inset; bottom 14% UI-free",
    slots: { images: { width: 1000, height: 1500, source: "portrait" } },
  },
};

export const PLATFORM_COVER_BACKGROUND = "#061836";

export type PlatformCoverSource = Partial<Record<"portrait" | "landscape", VideoCoverFile>>;

export function platformCoverSpec(platform: string, slot: string): VideoCoverSlotSpec | undefined {
  const spec = VIDEO_COVER_SPECS[platform];
  return spec?.slots[slot];
}

export function platformCoverMedia(_platform: string): Record<string, unknown> | undefined {
  return undefined;
}

export function applySourcePlatformCovers<
  T extends { platforms?: Array<{ name: string }>; variants?: Record<string, unknown>; data?: Record<string, unknown> },
>(syncData: T, _sources: PlatformCoverSource): T {
  return syncData;
}

export function applyPlatformCoverSpecs<
  T extends { platforms?: Array<{ name: string }>; variants?: Record<string, unknown> },
>(syncData: T): T {
  return syncData;
}
