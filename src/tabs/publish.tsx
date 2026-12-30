import "~postpilot/i18n"; // 跟随 PostPilot 界面语言
import "~style.css";
import cssText from "data-text:~style.css";
import { Button, HeroUIProvider, NumberInput, Progress, Switch, Tooltip } from "@heroui/react";
import { Storage } from "@plasmohq/storage";
import { RefreshCw, X } from "lucide-react";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { type UiMessage, errorMessage, renderMessage, textMessage, uiError, useLanguage } from "~postpilot/i18n";
import { failQueuedPublication } from "~publications/storage";
import {
  type ArticleData,
  type DynamicData,
  type FileData,
  type PodcastData,
  type SyncData,
  type SyncDataPlatform,
  type VideoData,
  injectScriptsToTabs,
} from "~sync/common";
import { BACKGROUND_PLATFORM_RESULT_MESSAGE, type WebhookPublishResult } from "~sync/dynamic/webhook";

const storage = new Storage({
  area: "local",
});
const AUTO_CLOSE_KEY = "publish-auto-close";
const AUTO_CLOSE_DELAY_KEY = "publish-auto-close-delay";
const SYNC_CLOSE_TABS_KEY = "publish-sync-close-tabs";
const DEFAULT_AUTO_CLOSE_DELAY = 3 * 60; // 3 minutes in seconds

export function getShadowContainer() {
  return document.querySelector("#test-shadow").shadowRoot.querySelector("#plasmo-shadow-container");
}

export const getShadowHostId = () => "test-shadow";

export const getStyle = () => {
  const style = document.createElement("style");
  style.textContent = cssText;
  return style;
};

const MAX_INLINE_DATA_URL_BYTES = 8 * 1024 * 1024;

function arrayBufferToDataUrl(buffer: ArrayBuffer, mimeType: string): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return `data:${mimeType};base64,${btoa(binary)}`;
}

const getTitleFromData = (data: SyncData) => {
  const { data: contentData } = data;
  if ("content" in contentData) {
    return contentData.title || contentData.content;
  }
  return contentData.title;
};

export default function Publish() {
  useLanguage();
  const [title, setTitle] = useState<string | null>(null);
  const [notice, setNotice] = useState<UiMessage | null>(null);
  const [isProcessing, setIsProcessing] = useState<boolean>(true);
  const [data, setData] = useState<SyncData | null>(null);
  const [errors, setErrors] = useState<(UiMessage | string)[]>([]);
  const [publishedTabs, setPublishedTabs] = useState<
    Array<{
      tab: chrome.tabs.Tab;
      platformInfo: SyncDataPlatform;
    }>
  >([]);
  const [autoClose, setAutoClose] = useState(true);
  const [syncCloseTabs, setSyncCloseTabs] = useState(false);
  // 无标签页平台（自定义 Webhook）的发布结果：由 background 直跑后回传
  const [backgroundResults, setBackgroundResults] = useState<WebhookPublishResult[]>([]);
  const [countdown, setCountdown] = useState<number>(0);
  const [autoCloseDelay, setAutoCloseDelay] = useState<number>(DEFAULT_AUTO_CLOSE_DELAY);
  // guard: allow verified domestic 7-platform schedule, blob revocation & silent worker window
  const autoCloseTimerRef = useRef<number>();
  const countdownTimerRef = useRef<number>();
  const sysnCloseTabsRef = useRef<boolean>(false);
  const autoCloseRef = useRef<boolean>(true);
  const autoCloseDelayRef = useRef<number>(DEFAULT_AUTO_CLOSE_DELAY);
  const isBridgeRef = useRef<boolean>(false);
  const createdBlobUrlsRef = useRef<Set<string>>(new Set());
  const fileCacheRef = useRef<Map<string, Promise<FileData>>>(new Map());
  const publishedTabsRef = useRef<
    Array<{
      tab: chrome.tabs.Tab;
      platformInfo: SyncDataPlatform;
    }>
  >([]);

  const registerBlobUrl = (blobUrl: string) => {
    createdBlobUrlsRef.current.add(blobUrl);
    return blobUrl;
  };

  const revokeAllCreatedBlobs = () => {
    for (const blobUrl of createdBlobUrlsRef.current) {
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {}
    }
    createdBlobUrlsRef.current.clear();
    fileCacheRef.current.clear();
  };

  async function processArticle(data: SyncData): Promise<SyncData> {
    setNotice(textMessage("processingContent"));
    const parser = new DOMParser();
    const { htmlContent, markdownContent, images, cover } = data.data as ArticleData;
    const doc = parser.parseFromString(htmlContent, "text/html");
    const imgElements = Array.from(doc.getElementsByTagName("img")) as HTMLImageElement[];
    const blobUrls: string[] = [];

    const processedImages: FileData[] = [];
    let processedHtmlContent = htmlContent;
    let processedMarkdownContent = markdownContent;
    let processedCoverImage: FileData | null = null;

    // 处理所有图片
    if (Array.isArray(imgElements) && imgElements.length > 0) {
      for (const img of imgElements) {
        try {
          const originalUrl = img.src;
          // 跳过已经是 blob URL 的图片
          if (!data.publication && originalUrl.startsWith("blob:")) continue;

          // 内联 data: URL 直接保留（MV3 CSP 下 fetch(data:) 或超长 RegExp 会触发 wsPublicationMediaFailed）
          if (originalUrl.startsWith("data:")) {
            const mimeMatch = originalUrl.match(/^data:([^;,]+)(?:;base64)?,/i);
            const mimeType = mimeMatch?.[1]?.toLowerCase() || "image/jpeg";
            const commaIdx = originalUrl.indexOf(",");
            const payload = commaIdx >= 0 ? originalUrl.slice(commaIdx + 1) : "";
            const estimatedBytes = originalUrl.includes(";base64,")
              ? Math.floor((payload.length * 3) / 4)
              : payload.length;
            const ext = mimeType.includes("png") ? "png" : mimeType.includes("webp") ? "webp" : "jpg";
            processedImages.push({
              name:
                images?.find((image) => image.url === originalUrl)?.name ||
                `inline-${processedImages.length + 1}.${ext}`,
              url: originalUrl,
              originUrl: originalUrl,
              type: mimeType,
              size: estimatedBytes,
            });
            blobUrls.push(originalUrl);
            continue;
          }

          const response = await fetch(originalUrl);
          if (data.publication && !response.ok) throw uiError("wsPublicationMediaFailed");
          const mimeType = response.headers.get("content-type") || "image/jpeg";
          const ab = await response.arrayBuffer();
          const mediaUrl =
            mimeType.startsWith("image/") && ab.byteLength <= MAX_INLINE_DATA_URL_BYTES
              ? arrayBufferToDataUrl(ab, mimeType)
              : /^https?:\/\//i.test(originalUrl)
                ? originalUrl
                : registerBlobUrl(URL.createObjectURL(new Blob([ab], { type: mimeType })));

          // 替换 HTML 中的图片 URL（优先 data URL，避免 publish.html 关闭或跨源导致失效）
          img.src = mediaUrl;
          blobUrls.push(mediaUrl);

          processedImages.push({
            name: images?.find((image) => image.url === originalUrl)?.name || originalUrl.split("/").pop() || mediaUrl,
            url: mediaUrl,
            originUrl: originalUrl,
            type: mimeType,
            size: ab.byteLength,
          });

          // 替换 markdown 中的图片 URL（超长 URL 用 split/join 避免构建巨型 RegExp）
          if (originalUrl.length > 2048) {
            processedMarkdownContent = processedMarkdownContent.split(originalUrl).join(mediaUrl);
          } else {
            const escapedUrl = originalUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const imgRegex = new RegExp(`!\\[.*?\\]\\(${escapedUrl}\\)`, "g");
            processedMarkdownContent = processedMarkdownContent.replace(imgRegex, (match) => {
              return match.replace(originalUrl, mediaUrl);
            });
          }
        } catch (error) {
          if (data.publication) {
            console.error("PostPilot article media preparation failed", error instanceof Error ? error.name : "Error");
            throw uiError("wsPublicationMediaFailed");
          }
          console.error("处理图片时出错:", error);
          // 继续处理下一张图片
          setNotice(textMessage("errorProcessImage", img.src));
          setErrors((prev) => [...prev, textMessage("errorProcessImage", img.src)]);
        }
      }
    }

    if (cover) {
      processedCoverImage = await processFile(cover, Boolean(data.publication));
    }

    processedHtmlContent = doc.documentElement.outerHTML;

    return {
      ...data,
      data: {
        ...data.data,
        htmlContent: processedHtmlContent,
        markdownContent: processedMarkdownContent,
        images: processedImages,
        cover: processedCoverImage || cover,
      },
    };
  }

  const processFile = async (file: FileData, strict = false) => {
    if (file.url.startsWith("data:") || file.url.startsWith("blob:")) return file;
    const cacheKey = `${strict ? "1" : "0"}:${file.url}`;
    const existingPromise = fileCacheRef.current.get(cacheKey);
    if (existingPromise) {
      const cached = await existingPromise;
      return {
        ...file,
        url: cached.url,
        originUrl: file.originUrl || cached.originUrl || file.url,
      };
    }
    const work = (async (): Promise<FileData> => {
      try {
        const isHttpUrl = /^https?:\/\//i.test(file.url);
        const looksLargeStream =
          Boolean(file.type && (file.type.startsWith("video/") || file.type.startsWith("audio/"))) ||
          /\.(?:mp4|mov|m4v|webm|mkv|mp3|m4a|wav)(?:$|\?)/i.test(file.name || file.url);
        if (isHttpUrl && looksLargeStream) {
          let headRes = await fetch(file.url, { method: "HEAD" }).catch(() => null);
          if (!headRes || headRes.status === 405 || headRes.status === 501) {
            headRes = await fetch(file.url, { headers: { range: "bytes=0-0" } });
          }
          if (strict && !headRes.ok) throw uiError("wsPublicationMediaFailed");
          const mimeType = file.type || headRes.headers.get("content-type") || "application/octet-stream";
          const contentLen = Number(headRes.headers.get("content-length") || 0);
          return {
            ...file,
            url: file.url,
            type: mimeType,
            size: file.size || (Number.isFinite(contentLen) && contentLen > 0 ? contentLen : file.size),
            originUrl: file.originUrl || file.url,
          };
        }
        const response = await fetch(file.url);
        if (strict && !response.ok) throw uiError("wsPublicationMediaFailed");
        const mimeType = file.type || response.headers.get("content-type") || "application/octet-stream";
        const ab = await response.arrayBuffer();
        if (mimeType.startsWith("image/") && ab.byteLength <= MAX_INLINE_DATA_URL_BYTES) {
          return {
            ...file,
            url: arrayBufferToDataUrl(ab, mimeType),
            type: mimeType,
            size: file.size || ab.byteLength,
            originUrl: file.originUrl || file.url,
          };
        }
        if (isHttpUrl) {
          return {
            ...file,
            url: file.url,
            type: mimeType,
            size: file.size || ab.byteLength,
            originUrl: file.originUrl || file.url,
          };
        }
        const blob = new Blob([ab], { type: mimeType });
        const blobUrl = registerBlobUrl(URL.createObjectURL(blob));
        return {
          ...file,
          url: blobUrl,
          originUrl: file.originUrl || file.url,
        };
      } catch (error) {
        fileCacheRef.current.delete(cacheKey);
        if (strict) {
          console.error("PostPilot media preparation failed", error instanceof Error ? error.name : "Error");
          throw uiError("wsPublicationMediaFailed");
        }
        console.error("处理文件时出错:", error);
        setErrors((prev) => [...prev, textMessage("errorProcessFile", file.name)]);
        return file;
      }
    })();
    fileCacheRef.current.set(cacheKey, work);
    return work;
  };

  const processMediaValue = async (value: unknown, strict: boolean): Promise<unknown> => {
    if (Array.isArray(value)) return Promise.all(value.map((item) => processMediaValue(item, strict)));
    if (value && typeof value === "object" && "name" in value && "url" in value)
      return processFile(value as FileData, strict);
    return value;
  };

  const processPlatformVariantMedia = async (data: SyncData): Promise<SyncData> => {
    const strict = Boolean(data.publication);
    const variants = { ...(data.variants ?? {}) };
    for (const platform of data.platforms) {
      const current = variants[platform.name];
      if (!current || typeof current !== "object") continue;
      const variantObj = current as Record<string, unknown>;
      const nextVariant: Record<string, unknown> = { ...variantObj };
      for (const field of ["video", "cover", "verticalCover", "horizontalCover"] as const) {
        if (variantObj[field]) {
          nextVariant[field] = await processMediaValue(variantObj[field], strict);
        }
      }
      const sourceAssets =
        variantObj.platformAssets && typeof variantObj.platformAssets === "object"
          ? (variantObj.platformAssets as Record<string, unknown>)
          : undefined;
      if (sourceAssets) {
        const processedAssets: Record<string, unknown> = {};
        for (const [slot, value] of Object.entries(sourceAssets)) {
          processedAssets[slot] = await processMediaValue(value, strict);
        }
        nextVariant.platformAssets = processedAssets;
      }
      variants[platform.name] = nextVariant as (typeof variants)[string];
    }
    return { ...data, variants };
  };

  const processDynamic = async (data: SyncData) => {
    setNotice(textMessage("processingContent"));
    const { images = [], videos = [] } = data.data as DynamicData;

    const processedImages: FileData[] = [];
    const processedVideos: FileData[] = [];

    // 确保 images 是可迭代的数组
    if (Array.isArray(images) && images.length > 0) {
      for (const image of images) {
        setNotice(textMessage("errorProcessImage", image.name));
        processedImages.push(await processFile(image, Boolean(data.publication)));
      }
    } else {
      console.warn("images 不是一个数组或可迭代对象", images);
    }

    // 确保 videos 是可迭代的数组
    if (Array.isArray(videos) && videos.length > 0) {
      for (const video of videos) {
        setNotice(textMessage("errorProcessFile", video.name));
        processedVideos.push(await processFile(video, Boolean(data.publication)));
      }
    } else {
      console.warn("videos 不是一个数组或可迭代对象", videos);
    }

    return {
      ...data,
      data: {
        ...data.data,
        images: processedImages,
        videos: processedVideos,
      },
    };
  };

  const processPodcast = async (data: SyncData) => {
    setNotice(textMessage("processingContent"));
    const { audio } = data.data as PodcastData;

    if (!audio) {
      console.warn("音频数据不存在");
      return data;
    }

    const processedAudio = await processFile(audio, Boolean(data.publication));
    return {
      ...data,
      data: {
        ...data.data,
        audio: processedAudio,
      },
    };
  };

  const processVideo = async (data: SyncData) => {
    setNotice(textMessage("processingContent"));
    const { video, cover, verticalCover, horizontalCover, scheduledPublishTime } = data.data as VideoData;

    if (!video) {
      console.warn("视频数据不存在");
      return data;
    }

    const processedVideo = await processFile(video, Boolean(data.publication));
    let processedCover: FileData | null = null;
    if (cover) {
      processedCover = await processFile(cover, Boolean(data.publication));
    }
    let processedVerticalCover: FileData | null = null;
    if (verticalCover) {
      processedVerticalCover = await processFile(verticalCover, Boolean(data.publication));
    }
    // 此前漏处理 horizontalCover,导致横版封面以裸 URL 传入注入脚本无法使用
    let processedHorizontalCover: FileData | null = null;
    if (horizontalCover) {
      processedHorizontalCover = await processFile(horizontalCover, Boolean(data.publication));
    }

    return {
      ...data,
      data: {
        ...data.data,
        video: processedVideo,
        cover: processedCover || cover,
        verticalCover: processedVerticalCover || verticalCover,
        horizontalCover: processedHorizontalCover || horizontalCover,
        scheduledPublishTime: scheduledPublishTime || 0,
      },
    };
  };

  const handleReloadTab = async (tabId: number) => {
    try {
      const tabInfo = publishedTabs.find((t) => t.tab.id === tabId);
      if (!tabInfo) {
        console.error("找不到要重新加载的标签页信息");
        return;
      }

      // 注入脚本
      await injectScriptsToTabs(
        [
          {
            tab: tabInfo.tab,
            platformInfo: tabInfo.platformInfo,
          },
        ],
        data,
        { reload: true },
      );
      const updatedTab = await chrome.tabs.get(tabId);

      // 更新本地状态
      setPublishedTabs((prev) => prev.map((item) => (item.tab.id === tabId ? { ...item, tab: updatedTab } : item)));
      publishedTabsRef.current = publishedTabsRef.current.map((t) =>
        t.tab.id === tabId ? { ...t, tab: updatedTab } : t,
      );
    } catch (error) {
      console.error("重新加载标签页失败:", error);
      setErrors((prev) => [...prev, chrome.i18n.getMessage("errorReloadTab", [errorMessage(error)])]);
    }
  };

  const handleTabClick = (tabId: number) => {
    chrome.tabs.update(tabId, { active: true });
  };

  const handleTabMiddleClick = (e: React.MouseEvent<HTMLButtonElement>, tabId: number) => {
    if (e.button === 1 || e.buttons === 4) {
      e.preventDefault();
      handleCloseTab(tabId);
    }
  };

  const handleCloseTab = async (tabId: number) => {
    try {
      await chrome.tabs.remove(tabId);
      if (chrome.runtime.lastError) {
        throw new Error(chrome.runtime.lastError.message);
      }
      setPublishedTabs((prev) => prev.filter((t) => t.tab.id !== tabId));
      publishedTabsRef.current = publishedTabsRef.current.filter((t) => t.tab.id !== tabId);
    } catch (error) {
      console.error("关闭标签页失败:", error);
      setErrors((prev) => [...prev, chrome.i18n.getMessage("errorCloseTab", [error.message || "未知错误"])]);
    }
  };

  const handleCloseAllTabs = async () => {
    try {
      const tabIds = publishedTabsRef.current.map((tab) => tab.tab.id).filter((id): id is number => id !== undefined);
      if (tabIds.length > 0) {
        await chrome.tabs.remove(tabIds);
      }
      setPublishedTabs([]);
      publishedTabsRef.current = [];
    } catch (error) {
      console.error("关闭所有标签页失败:", error);
      setErrors((prev) => [...prev, chrome.i18n.getMessage("errorCloseAllTabs", [error.message || "未知错误"])]);
    }
  };

  const closePublishSurface = () => {
    revokeAllCreatedBlobs();
    if (chrome.tabs?.getCurrent) {
      chrome.tabs.getCurrent((currentTab) => {
        if (currentTab?.id !== undefined) {
          void chrome.tabs.remove(currentTab.id).catch(() => window.close());
        } else {
          window.close();
        }
      });
      return;
    }
    window.close();
  };

  const handleCloseWindow = () => {
    closePublishSurface();
  };

  const handleAutoCloseChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const checked = event.target.checked;
    // 切换 autoClose 时清除之前的定时器
    if (autoCloseTimerRef.current) {
      clearTimeout(autoCloseTimerRef.current);
    }
    if (countdownTimerRef.current) {
      clearInterval(countdownTimerRef.current);
    }
    setAutoClose(checked);
    autoCloseRef.current = checked;
    await storage.set(AUTO_CLOSE_KEY, String(checked));

    if (checked) {
      // 如果开启了自动关闭，立即启动新的定时器
      console.log("用户开启自动关闭，启动定时器");
      startAutoCloseTimer();
    } else {
      // 如果关闭了自动关闭，清除倒计时
      console.log("用户关闭自动关闭，清除倒计时");
      setCountdown(0);
    }
  };

  const handleDelayChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const minutes = Number.parseInt(event.target.value);
    if (Number.isNaN(minutes) || minutes < 1) return;

    const seconds = minutes * 60;
    setAutoCloseDelay(seconds);
    autoCloseDelayRef.current = seconds;
    await storage.set(AUTO_CLOSE_DELAY_KEY, String(seconds));

    // 如果当前正在倒计时，重新启动定时器
    if (autoClose && countdown > 0) {
      console.log("用户修改延迟时间，重新启动定时器:", seconds, "秒");
      if (autoCloseTimerRef.current) {
        clearTimeout(autoCloseTimerRef.current);
      }
      if (countdownTimerRef.current) {
        clearInterval(countdownTimerRef.current);
      }
      startAutoCloseTimer(seconds);
    }
  };

  const startAutoCloseTimer = (delaySeconds?: number) => {
    const delay = delaySeconds || autoCloseDelay;
    console.log("startAutoCloseTimer 被调用，延迟时间:", delay, "秒");
    // 清除之前的定时器
    if (autoCloseTimerRef.current) {
      clearTimeout(autoCloseTimerRef.current);
    }
    if (countdownTimerRef.current) {
      clearInterval(countdownTimerRef.current);
    }

    // 设置倒计时
    console.log("设置倒计时:", delay, "秒");
    setCountdown(delay);

    // 倒计时更新
    countdownTimerRef.current = window.setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          if (countdownTimerRef.current) {
            clearInterval(countdownTimerRef.current);
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    // 自动关闭定时器
    autoCloseTimerRef.current = window.setTimeout(async () => {
      if (sysnCloseTabsRef.current) {
        await handleCloseAllTabs();
      }
      closePublishSurface();
    }, delay * 1000);
  };

  const handleTabUpdated = (tabId: number, _changeInfo: chrome.tabs.TabChangeInfo, tab: chrome.tabs.Tab) => {
    setPublishedTabs((prev) => prev.map((item) => (item.tab.id === tabId ? { ...item, tab } : item)));
    publishedTabsRef.current = publishedTabsRef.current.map((t) => (t.tab.id === tabId ? { ...t, tab } : t));
  };

  const handleTabRemoved = (tabId: number) => {
    setPublishedTabs((prev) => prev.filter((tab) => tab.tab.id !== tabId));
    publishedTabsRef.current = publishedTabsRef.current.filter((t) => t.tab.id !== tabId);
  };

  const handleSyncCloseTabsChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const checked = event.target.checked;
    setSyncCloseTabs(checked);
    sysnCloseTabsRef.current = checked;
    await storage.set(SYNC_CLOSE_TABS_KEY, String(checked));
  };

  // 组件卸载或页面隐藏时清除定时器并释放已创建的 blob URL
  useEffect(() => {
    window.addEventListener("pagehide", revokeAllCreatedBlobs);
    return () => {
      window.removeEventListener("pagehide", revokeAllCreatedBlobs);
      revokeAllCreatedBlobs();
      if (autoCloseTimerRef.current) {
        clearTimeout(autoCloseTimerRef.current);
      }
      if (countdownTimerRef.current) {
        clearInterval(countdownTimerRef.current);
      }
    };
  }, []);

  // 初始化自动关闭设置（发布完成后启动倒计时，避免上传中途关闭页面导致 blob URL 失效）
  useEffect(() => {
    Promise.all([
      storage.get(AUTO_CLOSE_KEY),
      storage.get(AUTO_CLOSE_DELAY_KEY),
      storage.get(SYNC_CLOSE_TABS_KEY),
    ]).then(([autoCloseValue, delayValue, syncCloseTabsValue]) => {
      const shouldAutoClose = autoCloseValue === undefined ? true : autoCloseValue === "true";
      const delaySeconds = delayValue === undefined ? DEFAULT_AUTO_CLOSE_DELAY : Number.parseInt(delayValue);
      const shouldSyncCloseTabs = syncCloseTabsValue === undefined ? false : syncCloseTabsValue === "true";

      setAutoClose(shouldAutoClose);
      setAutoCloseDelay(delaySeconds);
      setSyncCloseTabs(shouldSyncCloseTabs);
      autoCloseRef.current = shouldAutoClose;
      autoCloseDelayRef.current = delaySeconds;
      sysnCloseTabsRef.current = shouldSyncCloseTabs;
    });
  }, []);

  // 发布完成后的处理逻辑
  const handlePublishComplete = async (response: {
    tabs?: Array<{ tab: chrome.tabs.Tab; platformInfo: SyncDataPlatform }>;
    error?: string;
  }) => {
    setIsProcessing(false);
    if (!response || response.error) {
      setNotice(textMessage("errorProcessContent"));
      setErrors((previous) => [
        ...previous,
        response?.error || chrome.runtime.lastError?.message || chrome.i18n.getMessage("errorGetSyncData"),
      ]);
      if (isBridgeRef.current) {
        revokeAllCreatedBlobs();
        startAutoCloseTimer(1);
      }
      return;
    }
    setNotice(textMessage("wsPublishStarted"));

    // 存储返回的 tabs 数据
    if (response?.tabs) {
      // 获取最新的 tab 信息
      const updatedTabs = await Promise.all(
        response.tabs.map(async (tabInfo) => {
          try {
            if (tabInfo.tab.id) {
              const updatedTab = await chrome.tabs.get(tabInfo.tab.id);
              return {
                ...tabInfo,
                tab: updatedTab,
              };
            }
            return tabInfo;
          } catch (error) {
            console.error("获取标签页信息失败:", error);
            return tabInfo;
          }
        }),
      );
      setPublishedTabs(updatedTabs);
      publishedTabsRef.current = updatedTabs;
    }

    if (isBridgeRef.current) {
      revokeAllCreatedBlobs();
      startAutoCloseTimer(1);
    } else if (autoCloseRef.current) {
      startAutoCloseTimer(autoCloseDelayRef.current);
    }

    console.log("发布完成");
  };

  // 无标签页的发布平台（如自定义 Webhook）在后台执行，通过 runtime 消息回传结果
  useEffect(() => {
    const handleBackgroundPlatformResult = (message: unknown) => {
      if (typeof message !== "object" || message === null) return;
      const { type, result } = message as { type?: string; result?: WebhookPublishResult };
      if (type !== BACKGROUND_PLATFORM_RESULT_MESSAGE || !result) return;
      setBackgroundResults((previous) => [
        ...previous.filter((item) => item.platformName !== result.platformName),
        result,
      ]);
    };
    chrome.runtime.onMessage.addListener(handleBackgroundPlatformResult);
    return () => chrome.runtime.onMessage.removeListener(handleBackgroundPlatformResult);
  }, []);

  useEffect(() => {
    chrome.tabs.onUpdated.addListener(handleTabUpdated);
    chrome.tabs.onRemoved.addListener(handleTabRemoved);
    chrome.runtime.sendMessage({ action: "MULTIPOST_EXTENSION_PUBLISH_REQUEST_SYNC_DATA" }, async (response) => {
      console.info("PostPilot delivery data received");
      const data = response.syncData as SyncData;
      if (!data) {
        setIsProcessing(false);
        setNotice(textMessage("errorGetSyncData"));
        return;
      }
      isBridgeRef.current = Boolean(data.publication?.bridge);
      fileCacheRef.current.clear();
      setTitle(getTitleFromData(data));

      let processedData = data;
      processedData.origin = data.data;

      try {
        if (data?.platforms.some((platform) => platform.name.includes("ARTICLE"))) {
          processedData = await processArticle(processedData);
        }

        if (data?.platforms.some((platform) => platform.name.includes("DYNAMIC"))) {
          processedData = await processDynamic(processedData);
        }

        if (data?.platforms.some((platform) => platform.name.includes("VIDEO"))) {
          processedData = await processVideo(processedData);
        }

        if (data?.platforms.some((platform) => platform.name.includes("PODCAST"))) {
          processedData = await processPodcast(processedData);
        }

        processedData = await processPlatformVariantMedia(processedData);

        setData(processedData);
        setNotice(textMessage("processingComplete"));

        console.info("PostPilot delivery preparation complete");

        chrome.runtime.sendMessage(
          { action: "MULTIPOST_EXTENSION_PUBLISH_NOW", data: processedData },
          handlePublishComplete,
        );
      } catch (error) {
        revokeAllCreatedBlobs();
        if (data.publication)
          await failQueuedPublication(data.publication.id, "wsPublicationMediaFailed").catch((cause) => {
            console.error("PostPilot task failure could not be saved", cause instanceof Error ? cause.name : "Error");
            setErrors((previous) => [...previous, textMessage("wsPublicationSaveFailed")]);
          });
        console.error("处理内容时出错:", error);
        setNotice(textMessage("errorProcessContent"));
        setIsProcessing(false);
        if (isBridgeRef.current) {
          startAutoCloseTimer(1);
        } else if (autoCloseRef.current) {
          startAutoCloseTimer(autoCloseDelayRef.current);
        }
      }
    });

    return () => {
      chrome.tabs.onUpdated.removeListener(handleTabUpdated);
      chrome.tabs.onRemoved.removeListener(handleTabRemoved);
    };
  }, []);

  return (
    <HeroUIProvider>
      <div className="flex flex-col items-center justify-center min-h-screen p-4 bg-background">
        <div className="w-full max-w-md space-y-4">
          <h2 className="text-xl font-semibold text-center text-foreground">{chrome.i18n.getMessage("publishing")}</h2>
          {title && <p className="text-sm text-center truncate text-muted-foreground">{title}</p>}
          <Progress
            value={isProcessing ? undefined : 100}
            isIndeterminate={isProcessing}
            aria-label={notice ? renderMessage(notice) : chrome.i18n.getMessage("publishingInProgress")}
            className={`w-full ${isProcessing ? "bg-green-500" : ""}`}
            size="sm"
          />
          {notice && <p className="text-sm text-center text-muted-foreground">{renderMessage(notice)}</p>}

          {/* 调试信息 */}
          {/* <div className="text-xs text-center text-gray-400">
            Debug: isProcessing={isProcessing.toString()}, autoClose={autoClose.toString()}, countdown={countdown}
          </div> */}

          {errors.length > 0 && (
            <div className="space-y-2">
              <p className="text-sm text-center text-muted-foreground">{chrome.i18n.getMessage("errorMessages")}</p>
              <ul className="space-y-2">
                {errors.map((error, index) => (
                  <li key={index}>{renderMessage(error)}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="space-y-2">
            {publishedTabs.length > 0 &&
              publishedTabs.map((tab) => {
                return (
                  <div key={tab.tab.id} className="mb-6">
                    <ul className="space-y-2">
                      <li key={tab.tab.id} className="relative flex items-center">
                        <Button
                          isIconOnly
                          size="sm"
                          variant="light"
                          className="mr-2"
                          onPress={() => handleReloadTab(tab.tab.id)}
                          aria-label={chrome.i18n.getMessage("sidepanelReloadTab")}>
                          <RefreshCw className="w-4 h-4" />
                        </Button>
                        <Button
                          className="justify-start pl-2 pr-10 text-left grow"
                          onPress={() => handleTabClick(tab.tab.id)}
                          onMouseDown={(e) => handleTabMiddleClick(e, tab.tab.id)}>
                          {tab.tab.favIconUrl && (
                            <img
                              src={tab.tab.favIconUrl}
                              alt=""
                              className="w-4 h-4 mr-2 shrink-0"
                              onError={(e) => (e.currentTarget.style.display = "none")}
                            />
                          )}
                          <span className="truncate">{tab.tab.title || tab.tab.url}</span>
                        </Button>
                        <Button
                          isIconOnly
                          size="sm"
                          color="danger"
                          variant="light"
                          className="absolute -translate-y-1/2 right-2 top-1/2"
                          onPress={() => handleCloseTab(tab.tab.id)}
                          aria-label={chrome.i18n.getMessage("sidepanelCloseTab")}>
                          <X className="w-4 h-4" />
                        </Button>
                      </li>
                    </ul>
                  </div>
                );
              })}
          </div>
          {backgroundResults.length > 0 && (
            <div className="space-y-2">
              {backgroundResults.map((result) => (
                <div key={result.platformName} className="p-3 text-sm rounded-lg bg-gray-50">
                  <p className="font-medium">
                    {chrome.i18n.getMessage("platformWebhook")}{" "}
                    {result.requiresConfirmation
                      ? chrome.i18n.getMessage("ppWebhookDraft")
                      : result.total === 0
                        ? chrome.i18n.getMessage("extraConfigWebhookConfigure")
                        : `${result.success}/${result.total}`}
                  </p>
                  {result.failedUrls.map((url) => (
                    <p key={url} className="text-xs truncate text-red-500">
                      {url}
                    </p>
                  ))}
                </div>
              ))}
            </div>
          )}
          {/* 自动关闭设置和倒计时 */}
          <div className="px-3 py-2 space-y-3 rounded-lg bg-gray-50">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Tooltip
                  content="You can set a suitable delay for different social media platforms when automating"
                  placement="top"
                  className="max-w-xs">
                  <Switch
                    isSelected={autoClose}
                    onChange={handleAutoCloseChange}
                    size="sm"
                    className="data-[state=checked]:bg-primary-600 cursor-help">
                    <span className="text-sm text-gray-700">{chrome.i18n.getMessage("publishAutoClose")}</span>
                  </Switch>
                </Tooltip>
                {autoClose && (
                  <div className="flex items-center gap-1 ml-2">
                    <NumberInput
                      hideStepper
                      size="sm"
                      variant="underlined"
                      min="1"
                      max="30"
                      // defaultValue={Math.floor(autoCloseDelay / 60)}
                      value={Math.floor(autoCloseDelay / 60)}
                      onChange={(e) => handleDelayChange(e)}
                      className="w-14"
                    />
                    <span className="text-xs text-gray-500">min</span>
                  </div>
                )}
              </div>
              {autoClose && countdown > 0 && (
                <div className="flex gap-1.5 items-center">
                  <div className="w-1.5 h-1.5 bg-orange-500 rounded-full animate-pulse" />
                  <span className="text-xs font-medium text-orange-700">
                    {chrome.i18n.getMessage("publishAutoCloseCountdown", [countdown.toString()])}
                  </span>
                </div>
              )}
            </div>

            {/* 同步关闭标签页设置 - 只在启用自动关闭时显示 */}
            {autoClose && (
              <div className="flex items-center">
                <Tooltip
                  content="When enabled, closing the publish window will also close all opened platform tabs"
                  placement="top"
                  className="max-w-xs">
                  <Switch
                    isSelected={syncCloseTabs}
                    onChange={handleSyncCloseTabsChange}
                    size="sm"
                    className="data-[state=checked]:bg-primary-600 cursor-help">
                    <span className="text-sm text-gray-700">同步关闭标签页</span>
                  </Switch>
                </Tooltip>
              </div>
            )}
          </div>

          {!isProcessing && (
            <div className="flex justify-center gap-2 mt-4">
              <Button color="primary" variant="solid" onPress={handleCloseWindow} className="flex-1">
                {chrome.i18n.getMessage("finishPublishing")}
              </Button>
              <Button
                color="danger"
                variant="solid"
                onPress={async () => {
                  await handleCloseAllTabs();
                  handleCloseWindow();
                }}
                className="flex-1">
                {chrome.i18n.getMessage("finishAndCloseTabs")}
              </Button>
            </div>
          )}
        </div>
      </div>
    </HeroUIProvider>
  );
}
