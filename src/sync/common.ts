import { type Variant, applyVariant } from "~postpilot/adapt";
import { uiError } from "~postpilot/i18n";
import { isAutoPublishVerified } from "~postpilot/publish-capabilities";
import { supportsNativeScheduling } from "~postpilot/scheduling";
import { applyPlatformCoverSpecs } from "~postpilot/video-cover-specs";
import {
  type PublicationReference,
  type PublicationTask,
  getPublication,
  recordPublicationAutoResult,
  recordPublicationTarget,
  startPublicationTarget,
} from "~publications/storage";
import { getAccountInfoFromPlatformInfo, getAccountInfoFromPlatformInfos } from "./account";
import { ArticleInfoMap } from "./article";
import { DynamicInfoMap } from "./dynamic";
import { getExtraConfigFromPlatformInfo, getExtraConfigFromPlatformInfos } from "./extraconfig";
import { type FirstCommentStatus, isDirectPublicPostUrl, postFirstCommentInTab } from "./first-comment";
import { PodcastInfoMap } from "./podcast";
import { REQUIRED_PUBLISH_TARGETS, normalizePublishTarget } from "./publish-targets";
import { VideoInfoMap } from "./video";

export interface SyncDataPlatform {
  name: string;
  publicationTargetId?: string;
  accountId?: string;
  accountName?: string;
  profileId?: string;
  injectUrl?: string;
  extraConfig?:
    | {
        customInjectUrls?: string[]; // Beta 功能，用于自定义注入 URL
      }
    | unknown;
}

export interface SyncData {
  platforms: SyncDataPlatform[];
  isAutoPublish: boolean;
  data: DynamicData | ArticleData | VideoData | PodcastData;
  origin?: DynamicData | ArticleData | VideoData | PodcastData; // Beta 功能，用于临时存储，发布时不需要提供该字段
  variants?: Record<string, Variant>; // PostPilot：按平台适配后的版本，注入时覆盖 data
  publication?: PublicationReference;
}

export interface DynamicData {
  title: string;
  content: string;
  images: FileData[];
  videos: FileData[];
  tags?: string[];
  scheduledPublishTime?: number;
  firstComment?: string;
}

export interface PodcastData {
  title: string;
  description: string;
  audio: FileData;
  cover?: FileData;
  tags?: string[];
  category?: string | number;
}

export interface FileData {
  name: string;
  url: string;
  originUrl?: string;
  type?: string;
  size?: number;
}

export interface ArticleData {
  title: string;
  digest: string;
  cover: FileData;
  htmlContent: string;
  markdownContent: string;
  images?: FileData[]; // 发布时可不提供该字段
  tags?: string[];
  category?: string | number; // 平台分类 ID 或名称
  original?: boolean; // 原创声明
  allowComment?: boolean;
  platformSettings?: Record<string, unknown>; // 平台扩展配置（如公众号原创/转载/赞赏）
  wordFileData?: FileData;
  author?: string;
  scheduledPublishTime?: number;
  firstComment?: string;
}

export interface VideoData {
  title: string;
  content: string;
  video: FileData;
  tags?: string[];
  cover?: FileData;
  verticalCover?: FileData;
  horizontalCover?: FileData;
  videoFile?: File; // 原始 File 对象，用于避免 blob URL 问题
  scheduledPublishTime?: number;
  category?: string | number; // 平台分区 ID（如 B 站 tid，YouTube category）
  original?: boolean; // 原创声明
  alteredContent?: boolean; // YouTube 合成/修改内容声明
  platformSettings?: Record<string, unknown>; // 平台扩展配置
  collectionId?: string | number; // 合集/系列 ID（如 B 站 list_id）
  description?: string; // 描述（独立于 content/简介）
  firstComment?: string;
}

export interface PlatformInfo {
  type: "DYNAMIC" | "VIDEO" | "ARTICLE" | "PODCAST";
  name: string;
  homeUrl: string;
  faviconUrl?: string;
  iconifyIcon?: string;
  platformName: string;
  injectUrl: string;
  injectFunction: (data: SyncData) => Promise<unknown>;
  runInBackground?: boolean;
  tags?: string[];
  accountKey: string;
  accountInfo?: AccountInfo;
  connectedAccounts?: import("~postpilot/connected-accounts").ConnectedAccountRecord[];
  extraConfig?: unknown;
}

export interface AccountInfo {
  provider: string;
  accountId: string;
  username: string;
  description?: string;
  profileUrl?: string;
  avatarUrl?: string;
  followerCount?: number;
  extraData: unknown;
}

export const infoMap: Record<string, PlatformInfo> = {
  ...DynamicInfoMap,
  ...ArticleInfoMap,
  ...VideoInfoMap,
  ...PodcastInfoMap,
};

export async function getPlatformInfo(platform: string): Promise<PlatformInfo | null> {
  const platformInfo = infoMap[platform];
  if (platformInfo) {
    return await getExtraConfigFromPlatformInfo(await getAccountInfoFromPlatformInfo(platformInfo));
  }
  return null;
}

export function getRawPlatformInfo(platform: string): PlatformInfo | null {
  return infoMap[platform];
}

export async function getPlatformInfos(type?: "DYNAMIC" | "VIDEO" | "ARTICLE" | "PODCAST"): Promise<PlatformInfo[]> {
  const platformInfos: PlatformInfo[] = [];
  for (const info of Object.values(infoMap)) {
    if (type && info.type !== type) continue;
    platformInfos.push(info);
  }

  return await getExtraConfigFromPlatformInfos(await getAccountInfoFromPlatformInfos(platformInfos));
}

// Inject || 注入 || START
async function waitForTabLoad(tabId: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timeout);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      if (error) reject(error);
      else resolve();
    };
    const onUpdated = (id: number, change: chrome.tabs.TabChangeInfo) => {
      if (id === tabId && change.status === "complete") finish();
    };
    const onRemoved = (id: number) => {
      if (id === tabId) finish(new Error("Publishing tab was closed"));
    };
    const timeout = setTimeout(() => {
      chrome.tabs
        .get(tabId)
        .then((tab) => {
          if (tab?.url && /^https?:\/\//i.test(tab.url)) {
            finish();
            return;
          }
          finish(new Error("Publishing page did not finish loading"));
        })
        .catch(() => finish(new Error("Publishing page did not finish loading")));
    }, 35_000);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs
      .get(tabId)
      .then((tab) => {
        if (tab.status === "complete") finish();
      })
      .catch((error) => finish(error));
  });
}

export function getPublishTargets(data: SyncData) {
  const counts = new Map<string, number>();
  for (const item of data.platforms) {
    counts.set(item.name, (counts.get(item.name) ?? 0) + 1);
  }
  return data.platforms.flatMap((info, itemIndex) => {
    const platform = Object.prototype.hasOwnProperty.call(infoMap, info.name) ? infoMap[info.name] : undefined;
    if (!platform) throw uiError("wsWrongChannel");
    const isMultiForPlatform = (counts.get(info.name) ?? 0) > 1;
    const accountSuffix = isMultiForPlatform ? `#${info.accountId || info.profileId || String(itemIndex)}` : "";
    if (platform.runInBackground)
      return [
        { id: `${info.name}:0${accountSuffix}`, platform: info.name, url: undefined as string | undefined, info },
      ];
    const extra = info.extraConfig as { customInjectUrls?: string[] } | undefined;
    if (REQUIRED_PUBLISH_TARGETS.has(info.name) && !extra?.customInjectUrls?.length)
      throw uiError("wsTargetRequired", platform.platformName);
    const urls =
      platform.accountKey === "linkedin"
        ? [platform.injectUrl]
        : extra?.customInjectUrls?.length
          ? extra.customInjectUrls
          : [info.injectUrl || platform.injectUrl];
    let validUrls: string[];
    try {
      validUrls = [...new Set(urls.map((url) => normalizePublishTarget(info.name, url)))];
    } catch {
      throw uiError("wsTargetInvalid");
    }
    return validUrls.map((url, index) => ({
      id: `${info.name}:${index}${accountSuffix}`,
      platform: info.name,
      url,
      info,
    }));
  });
}

type AdapterOutcome = {
  postpilotPrepared?: boolean;
  postpilotPublished?: boolean;
  postpilotUrl?: string;
  postpilotReason?: string;
  firstCommentStatus?: FirstCommentStatus;
  firstCommentReason?: string;
};

export type DomSentinelLandmarkItem = {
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
};

export type DomSentinelPublishSnapshot = {
  platform: string;
  capturedAt: string;
  urlOriginPath: string;
  outcome: { prepared?: boolean; published?: boolean; reason?: string };
  autoPublish: boolean;
  customElements: string[];
  fileInputs: DomSentinelLandmarkItem[];
  editors: DomSentinelLandmarkItem[];
  submitButtons: DomSentinelLandmarkItem[];
  dialogCount: number;
};

type DomSentinelReporter = (snapshot: DomSentinelPublishSnapshot) => void | Promise<void>;
let domSentinelReporter: DomSentinelReporter | null = null;

export function registerDomSentinelReporter(fn: DomSentinelReporter): void {
  domSentinelReporter = fn;
}

async function captureDomSentinelInTab(
  tabId: number,
  platformInfo: SyncDataPlatform,
  outcome: AdapterOutcome | undefined,
  autoPublish: boolean,
): Promise<DomSentinelPublishSnapshot | null> {
  if (!domSentinelReporter || typeof chrome === "undefined" || !chrome.scripting?.executeScript) {
    return null;
  }
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const trunc = (v: unknown, n: number) =>
          typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "";
        const describe = (el: Element, includeText: boolean, inShadow = false) => {
          const item: Record<string, unknown> = { tag: el.tagName.toLowerCase() };
          const tid = trunc(el.getAttribute("data-testid"), 80);
          const aria = trunc(el.getAttribute("aria-label"), 80);
          const role = trunc(el.getAttribute("role"), 40);
          const name = trunc(el.getAttribute("name"), 60);
          const ph = trunc(el.getAttribute("placeholder"), 80);
          const acc = trunc(el.getAttribute("accept"), 100);
          if (tid) item.dataTestId = tid;
          if (aria) item.ariaLabel = aria;
          if (role) item.role = role;
          if (name) item.name = name;
          if (ph) item.placeholder = ph;
          if (acc) item.accept = acc;
          if (includeText) {
            const txt = trunc(el.textContent, 40);
            if (txt) item.text = txt;
          }
          if ((el as HTMLButtonElement).disabled === true || el.getAttribute("aria-disabled") === "true") {
            item.disabled = true;
          }
          if (inShadow) item.inShadow = true;
          if (el.tagName.includes("-")) item.isCustomElement = true;
          return item;
        };
        const customSet = new Set<string>();
        for (const el of Array.from(document.querySelectorAll("*"))) {
          if (el.tagName.includes("-")) {
            customSet.add(el.tagName.toLowerCase());
            if (customSet.size >= 25) break;
          }
        }
        const fileInputs = Array.from(document.querySelectorAll('input[type="file"]'))
          .slice(0, 8)
          .map((el) => describe(el, false));
        const editors = Array.from(
          document.querySelectorAll('textarea, input[type="text"], [contenteditable="true"], [role="textbox"]'),
        )
          .slice(0, 12)
          .map((el) => describe(el, false));
        const submitRe = /发布|發佈|发表|提交|确定|保存|定时|Publish|Post|Submit|Schedule|Done|Apply/i;
        const submitButtons = Array.from(document.querySelectorAll('button, [role="button"]'))
          .filter((el) => submitRe.test(`${el.textContent || ""} ${el.getAttribute("aria-label") || ""}`))
          .slice(0, 15)
          .map((el) => describe(el, true));
        const dialogCount = document.querySelectorAll('[role="dialog"], .weui-desktop-dialog__wrp').length;
        return {
          urlOriginPath: `${location.origin}${location.pathname || "/"}`,
          customElements: Array.from(customSet).sort(),
          fileInputs,
          editors,
          submitButtons,
          dialogCount,
        };
      },
    });
    const raw = results?.[0]?.result as
      | Omit<DomSentinelPublishSnapshot, "platform" | "capturedAt" | "outcome" | "autoPublish">
      | undefined;
    if (!raw) return null;
    const snapshot: DomSentinelPublishSnapshot = {
      platform: platformInfo.name,
      capturedAt: new Date().toISOString(),
      urlOriginPath: raw.urlOriginPath,
      outcome: {
        ...(typeof outcome?.postpilotPrepared === "boolean" ? { prepared: outcome.postpilotPrepared } : {}),
        ...(typeof outcome?.postpilotPublished === "boolean" ? { published: outcome.postpilotPublished } : {}),
        ...(outcome?.postpilotReason ? { reason: outcome.postpilotReason } : {}),
      },
      autoPublish,
      customElements: raw.customElements,
      fileInputs: raw.fileInputs,
      editors: raw.editors,
      submitButtons: raw.submitButtons,
      dialogCount: raw.dialogCount,
    };
    void Promise.resolve(domSentinelReporter(snapshot)).catch(() => undefined);
    return snapshot;
  } catch {
    return null;
  }
}

/**
 * A publication task is the only source of auto-publish authority. Old
 * tab-manager entries without a commit token, and external trusted-origin
 * requests without a publication, are downgraded to fill-only.
 */
async function resolvePublicationContext(
  data: SyncData,
): Promise<{ data: SyncData; task: PublicationTask | undefined }> {
  if (!data.publication) {
    return { data: data.isAutoPublish ? { ...data, isAutoPublish: false } : data, task: undefined };
  }
  const task = await getPublication(data.publication.id);
  if (!task) throw uiError("wsPublicationInvalid");
  const token = data.publication.commitToken;
  if (token && token !== task.commitToken) throw uiError("wsPublicationInvalid");
  return {
    data: token ? data : { ...data, isAutoPublish: false },
    task,
  };
}

function autoPublishAllowed(data: SyncData, task: PublicationTask | undefined, platform: string): boolean {
  const validToken = Boolean(
    task && data.isAutoPublish && data.publication?.commitToken && data.publication.commitToken === task.commitToken,
  );
  if (!validToken) return false;
  if (isAutoPublishVerified(platform)) return true;
  if (data.publication?.bridge && data.publication.allowBridgeAutoPublish === true) return true;
  const contentData = applyVariant(data.data, data.variants?.[platform]) as { scheduledPublishTime?: number };
  return (
    typeof contentData.scheduledPublishTime === "number" &&
    contentData.scheduledPublishTime > Date.now() &&
    supportsNativeScheduling(platform)
  );
}

function outcomeMessage(reason?: string): string | undefined {
  if (!reason) return undefined;
  if (reason === "login_required") return "wsAutoPublishLoginRequiredNote";
  if (reason === "captcha_required" || reason === "qr_required" || reason === "sms_required")
    return "wsPublicationCaptchaRequired";
  if (reason === "upload_timeout" || reason === "upload_failed" || reason === "media_required_missing")
    return "wsPublicationMediaFailed";
  if (reason === "daily_quota_reached" || reason === "schedule_quota_reached") return "wsAutoPublishUnconfirmed";
  if (reason === "no_native_schedule_saved_draft") return "wsScheduleNeedsConfirmation";
  return undefined;
}

async function recordExecutionOutcome(
  task: PublicationTask | undefined,
  targetId: string,
  autoRequested: boolean,
  autoAllowed: boolean,
  outcome: AdapterOutcome | undefined,
  tabId?: number,
): Promise<void> {
  if (!task) return;
  const reason = outcome?.postpilotReason;
  if (outcome?.postpilotPrepared === false) {
    await recordPublicationTarget(
      task.id,
      targetId,
      "failed",
      outcomeMessage(reason) ?? "wsPublicationNotStarted",
      tabId,
      reason,
    );
    return;
  }
  if (autoAllowed) {
    const firstComment = outcome?.firstCommentStatus
      ? { status: outcome.firstCommentStatus, reason: outcome.firstCommentReason }
      : undefined;
    if (outcome?.postpilotPublished === true) {
      await recordPublicationAutoResult(
        task.id,
        targetId,
        true,
        undefined,
        outcome.postpilotUrl,
        reason,
        tabId,
        firstComment,
      );
    } else {
      // The adapter may have filled the page and even clicked, but without a
      // platform-side success signal this must stay reviewable.
      await recordPublicationAutoResult(
        task.id,
        targetId,
        false,
        outcomeMessage(reason) ?? "wsAutoPublishUnconfirmed",
        outcome?.postpilotUrl,
        reason,
        tabId,
        firstComment,
      );
    }
    return;
  }
  await recordPublicationTarget(
    task.id,
    targetId,
    "needs_review",
    outcomeMessage(reason) ?? (autoRequested ? "wsAutoPublishDowngraded" : "wsPublicationExecuted"),
    tabId,
    reason,
  );
}

function installPostPilotExecEnv(token: string): void {
  const w = window as unknown as {
    __ppExecToken?: string;
    __ppBridgeFetchInstalled?: boolean;
    __ppReadBridgeFile?: (
      media: { url?: string; originUrl?: string; name?: string; type?: string },
      fallbackName: string,
      fallbackType: string,
    ) => Promise<File | null>;
  };
  w.__ppExecToken = token;
  if (w.__ppBridgeFetchInstalled && typeof w.__ppReadBridgeFile === "function") return;
  w.__ppBridgeFetchInstalled = true;

  const origFetch = globalThis.fetch.bind(globalThis);
  const mediaRe = /^http:\/\/127\.0\.0\.1:\d+\/v1\/media\/[a-f0-9]{64}(?:\/[^?#]+)?$/i;

  function decodeBase64(b64: string): Uint8Array {
    const fromB64 = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }).fromBase64;
    if (typeof fromB64 === "function") {
      return fromB64.call(Uint8Array, b64);
    }
    const bin = atob(b64);
    const ab = new ArrayBuffer(bin.length);
    const bytes = new Uint8Array(ab);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  async function fetchBridgeBlobParts(
    rawUrl: string,
  ): Promise<{ parts: Blob[]; detectedType: string; totalSize: number } | null> {
    if (!mediaRe.test(rawUrl) || typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
      return null;
    }
    const chunkSize = 4 * 1024 * 1024;
    const parts: Blob[] = [];
    let offset = 0;
    let detectedType = "application/octet-stream";
    let totalSize = 0;

    while (true) {
      const end = offset + chunkSize - 1;
      const chunk = await new Promise<{
        ok?: boolean;
        status?: number;
        total?: number;
        contentType?: string;
        base64?: string;
      } | null>((resolve) => {
        chrome.runtime.sendMessage(
          { action: "POSTPILOT_FETCH_MEDIA_CHUNK", url: rawUrl, start: offset, end },
          (res) => {
            if (chrome.runtime.lastError) {
              resolve(null);
              return;
            }
            resolve((res as { ok?: boolean }) ?? null);
          },
        );
      });
      if (!chunk?.ok || typeof chunk.base64 !== "string") {
        return null;
      }
      if (chunk.contentType) detectedType = chunk.contentType;
      if (typeof chunk.total === "number") totalSize = chunk.total;
      const bytes = decodeBase64(chunk.base64);
      if (bytes.byteLength === 0) break;
      parts.push(new Blob([bytes]));
      offset += bytes.byteLength;
      if (typeof chunk.total === "number" && offset >= chunk.total) break;
      if (chunk.status !== 206) break;
    }

    return parts.length > 0 ? { parts, detectedType, totalSize: totalSize || offset } : null;
  }

  w.__ppReadBridgeFile = async (
    media: { url?: string; originUrl?: string; name?: string; type?: string },
    fallbackName: string,
    fallbackType: string,
  ): Promise<File | null> => {
    const targetName = media.name || fallbackName;
    const targetType = media.type || fallbackType;
    const candidates = [media.url, media.originUrl].filter(
      (u, idx, arr): u is string => Boolean(u) && arr.indexOf(u) === idx,
    );
    for (const url of candidates) {
      const streamed = await fetchBridgeBlobParts(url);
      if (streamed) {
        return new File(streamed.parts, targetName, { type: targetType || streamed.detectedType });
      }
    }
    for (const url of candidates) {
      try {
        const res = await globalThis.fetch(url);
        if (!res.ok) continue;
        const blob = await res.blob();
        if (blob.size > 0) {
          return new File([blob], targetName, { type: targetType || blob.type });
        }
      } catch {}
    }
    return null;
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!mediaRe.test(rawUrl) || typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
      return origFetch(input, init);
    }
    const method = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      return origFetch(input, init);
    }

    if (method === "HEAD") {
      const chunk = await new Promise<{
        ok?: boolean;
        total?: number;
        contentType?: string;
      } | null>((resolve) => {
        chrome.runtime.sendMessage({ action: "POSTPILOT_FETCH_MEDIA_CHUNK", url: rawUrl, start: 0, end: 0 }, (res) => {
          if (chrome.runtime.lastError) {
            resolve(null);
            return;
          }
          resolve((res as { ok?: boolean }) ?? null);
        });
      });
      if (!chunk?.ok) {
        return origFetch(input, init);
      }
      return new Response(null, {
        status: 200,
        headers: {
          "content-type": chunk.contentType || "application/octet-stream",
          "content-length": String(typeof chunk.total === "number" ? chunk.total : 0),
          "accept-ranges": "bytes",
        },
      });
    }

    const streamed = await fetchBridgeBlobParts(rawUrl);
    if (!streamed) {
      return origFetch(input, init);
    }

    const blob = new Blob(streamed.parts, { type: streamed.detectedType });
    return new Response(blob, {
      status: 200,
      headers: {
        "content-type": streamed.detectedType,
        "content-length": String(blob.size),
      },
    });
  }) as typeof globalThis.fetch;
}

async function executeInTab(
  tab: chrome.tabs.Tab,
  platformInfo: SyncDataPlatform,
  data: SyncData,
  beforeExecute: () => void,
): Promise<AdapterOutcome | undefined> {
  if (tab.id === undefined) throw uiError("wsPublicationNotStarted");
  const tabId = tab.id;
  await waitForTabLoad(tabId);
  const currentTab = await chrome.tabs.get(tabId).catch(() => undefined);
  const LOGIN_URL_RE = /\/login(?:\.html|[/?#]|$)|\/signin|passport\.|newlogin|accounts\.google\.com|ServiceLogin/i;
  const SUCCESS_URL_RE =
    /\/publish\/success|\/post\/list|\/content\/manage|\/upload-manager|\/note-manager|\/article\/manage|\/tiktokstudio\/content|\/creator-center\/content/i;
  if (currentTab?.url && LOGIN_URL_RE.test(currentTab.url)) {
    return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
  }
  const info = await getPlatformInfo(platformInfo.name);
  if (!info) throw uiError("wsWrongChannel");
  beforeExecute();

  const execPayload = { ...data, data: applyVariant(data.data, data.variants?.[platformInfo.name]) };
  const execToken = crypto.randomUUID();
  const execStartedAt = Date.now();
  await chrome.scripting
    .executeScript({
      target: { tabId },
      func: installPostPilotExecEnv,
      args: [execToken],
    })
    .catch(() => undefined);

  // Guard against Chromium crbug.com/1271527 where executeScript hangs forever if
  // the tab navigates to a new document (e.g. /login.html, /profile, or post-publish redirect).
  let onUpdated: ((id: number, change: chrome.tabs.TabChangeInfo, updated: chrome.tabs.Tab) => void) | undefined;
  let onRemoved: ((id: number) => void) | undefined;
  let hardTimer: ReturnType<typeof setTimeout> | undefined;
  let navTimer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  let reinjected = false;
  let probeInFlight = false;
  const allowAutoSettle = Boolean(data.isAutoPublish);

  const guardPromise = new Promise<AdapterOutcome | undefined>((resolve) => {
    const settle = (value: AdapterOutcome | undefined) => {
      if (settled) return;
      settled = true;
      if (navTimer) clearTimeout(navTimer);
      if (hardTimer) clearTimeout(hardTimer);
      resolve(value);
    };
    onUpdated = (id, change, updated) => {
      if (id !== tabId || settled) return;
      const nextUrl = change.url || (change.status === "complete" ? updated.url : undefined);
      if (nextUrl && LOGIN_URL_RE.test(nextUrl)) {
        if (navTimer) clearTimeout(navTimer);
        navTimer = setTimeout(
          () => settle({ postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" }),
          300,
        );
        return;
      }
      if (nextUrl && SUCCESS_URL_RE.test(nextUrl)) {
        if (navTimer) clearTimeout(navTimer);
        navTimer = setTimeout(
          () =>
            settle({
              postpilotPrepared: true,
              postpilotPublished: allowAutoSettle,
              postpilotUrl: nextUrl,
              ...(allowAutoSettle ? { postpilotReason: "scheduled_confirmed" } : {}),
            }),
          2500,
        );
        return;
      }
      if (change.status === "complete" && !probeInFlight) {
        probeInFlight = true;
        void chrome.scripting
          .executeScript({
            target: { tabId },
            func: (expectedToken: string) => {
              const shadowRoot = document.querySelector("wujie-app")?.shadowRoot;
              const shadowBody = shadowRoot?.querySelector("body") as HTMLElement | null | undefined;
              const hasFile = Boolean(
                document.querySelector('input[type="file"]') || shadowRoot?.querySelector('input[type="file"]'),
              );
              const rawText = [document.body?.innerText || "", shadowBody?.innerText || ""].filter(Boolean).join("\n");
              return {
                alive: (window as unknown as { __ppExecToken?: string }).__ppExecToken === expectedToken,
                hasFile,
                text: rawText.slice(0, 1600),
                href: location.href,
              };
            },
            args: [execToken],
          })
          .then(async (probeResults) => {
            if (settled) return;
            const probe = probeResults.find((f) => f.frameId === 0)?.result as
              | { alive?: boolean; hasFile?: boolean; text?: string; href?: string }
              | undefined;
            if (!probe || probe.alive) return;
            const probeText = probe.text || "";
            const probeHref = probe.href || updated.url || "";
            if (
              LOGIN_URL_RE.test(probeHref) ||
              (!probe.hasFile && /立即登录|扫码登录|微信扫码|请先登录|账号登录|登录创作者|Sign in/i.test(probeText))
            ) {
              settle({ postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" });
              return;
            }
            if (
              SUCCESS_URL_RE.test(probeHref) ||
              /发布成功|发表成功|定时发布成功|定时发表成功|作品管理|视频管理/.test(probeText)
            ) {
              settle({
                postpilotPrepared: true,
                postpilotPublished: allowAutoSettle,
                postpilotUrl: probeHref,
                ...(allowAutoSettle ? { postpilotReason: "scheduled_confirmed" } : {}),
              });
              return;
            }
            if (!reinjected && Date.now() - execStartedAt < 20_000) {
              reinjected = true;
              await chrome.scripting
                .executeScript({
                  target: { tabId },
                  func: installPostPilotExecEnv,
                  args: [execToken],
                })
                .catch(() => undefined);
              chrome.scripting
                .executeScript({
                  target: { tabId },
                  func: info.injectFunction,
                  args: [execPayload],
                })
                .then((results) => {
                  const raw = results.find((frame) => frame.frameId === 0)?.result;
                  const parsed =
                    raw && typeof raw === "object" && ("postpilotPrepared" in raw || "postpilotPublished" in raw)
                      ? (raw as AdapterOutcome)
                      : undefined;
                  settle(parsed);
                })
                .catch(() => {
                  settle({ postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" });
                });
              return;
            }
            settle({ postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_unconfirmed" });
          })
          .catch(() => undefined)
          .finally(() => {
            probeInFlight = false;
          });
      }
    };
    onRemoved = (id) => {
      if (id === tabId) {
        settle({ postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" });
      }
    };
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    hardTimer = setTimeout(() => {
      settle({ postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_timeout" });
    }, 600_000);
  });

  const execPromise = chrome.scripting
    .executeScript({
      target: { tabId },
      func: info.injectFunction,
      args: [execPayload],
    })
    .then(async (results) => {
      const raw = results.find((frame) => frame.frameId === 0)?.result;
      if (raw && typeof raw === "object" && ("postpilotPrepared" in raw || "postpilotPublished" in raw)) {
        return raw as AdapterOutcome;
      }
      if (reinjected || probeInFlight) {
        return guardPromise;
      }
      // If clicking publish triggered a full-page redirect that aborted executeScript mid-flight,
      // wait briefly and inspect whether the tab landed on a confirmed post-publish URL.
      if (allowAutoSettle) {
        await new Promise((r) => setTimeout(r, 2800));
        if (reinjected || probeInFlight) {
          return guardPromise;
        }
        const latestTab = await chrome.tabs.get(tabId).catch(() => undefined);
        const latestUrl = latestTab?.url || "";
        if (
          latestUrl &&
          (SUCCESS_URL_RE.test(latestUrl) ||
            (platformInfo.name === "VIDEO_WEIBO" && /^https:\/\/weibo\.com\/(?:u\/\d+|profile\/)/i.test(latestUrl)))
        ) {
          return {
            postpilotPrepared: true,
            postpilotPublished: true,
            postpilotUrl: latestUrl,
            postpilotReason: "published_confirmed",
          } satisfies AdapterOutcome;
        }
      }
      if (reinjected || probeInFlight) {
        return guardPromise;
      }
      return undefined;
    })
    .catch(async () => {
      // Frame removal / full-page redirect aborts executeScript with a rejection.
      // Never let a raw rejection win Promise.race before guardPromise inspects or reinjects.
      await new Promise((r) => setTimeout(r, 2800));
      if (reinjected || probeInFlight) {
        return guardPromise;
      }
      const latestTab = await chrome.tabs.get(tabId).catch(() => undefined);
      const latestUrl = latestTab?.url || "";
      if (!latestTab) {
        return {
          postpilotPrepared: false,
          postpilotPublished: false,
          postpilotReason: "upload_failed",
        } satisfies AdapterOutcome;
      }
      if (latestUrl && LOGIN_URL_RE.test(latestUrl)) {
        return {
          postpilotPrepared: false,
          postpilotPublished: false,
          postpilotReason: "login_required",
        } satisfies AdapterOutcome;
      }
      if (
        allowAutoSettle &&
        latestUrl &&
        (SUCCESS_URL_RE.test(latestUrl) ||
          (platformInfo.name === "VIDEO_WEIBO" && /^https:\/\/weibo\.com\/(?:u\/\d+|profile\/)/i.test(latestUrl)))
      ) {
        return {
          postpilotPrepared: true,
          postpilotPublished: true,
          postpilotUrl: latestUrl,
          postpilotReason: "published_confirmed",
        } satisfies AdapterOutcome;
      }
      // Give guardPromise's onUpdated probe / reinject path a short window to settle cleanly.
      await new Promise((r) => setTimeout(r, 2500));
      if (reinjected || probeInFlight) {
        return guardPromise;
      }
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: "upload_failed",
      } satisfies AdapterOutcome;
    });

  let outcome: AdapterOutcome | undefined;
  try {
    outcome = await Promise.race([execPromise, guardPromise]);
  } finally {
    settled = true;
    if (onUpdated) chrome.tabs.onUpdated.removeListener(onUpdated);
    if (onRemoved) chrome.tabs.onRemoved.removeListener(onRemoved);
    if (navTimer) clearTimeout(navTimer);
    if (hardTimer) clearTimeout(hardTimer);
  }

  // X is the verified adapter. It must always return an explicit outcome so a
  // silent no-op can never be mistaken for a prepared page.
  if ((platformInfo.name === "DYNAMIC_X" || platformInfo.name === "VIDEO_X") && !outcome) {
    throw uiError("wsPublicationInputUnconfirmed");
  }
  return outcome;
}

export async function createTabsForPlatforms(data: SyncData, options: { windowId?: number } = {}) {
  const resolved = await resolvePublicationContext(data);
  const effective = resolved.data;
  const task = resolved.task;
  const tabs: { tab: chrome.tabs.Tab; platformInfo: SyncDataPlatform }[] = [];
  let groupId: number | undefined;

  for (const target of getPublishTargets(effective)) {
    const { info, id, url } = target;
    if (task && !(await startPublicationTarget(task.id, id, effective.publication?.retryFailed))) continue;
    const autoRequested = Boolean(effective.isAutoPublish);
    const autoAllowed = autoPublishAllowed(effective, task, info.name);
    const targetData = autoAllowed ? effective : { ...effective, isAutoPublish: false };
    let attempted = false;
    let tabId: number | undefined;
    try {
      const platform = infoMap[info.name];
      if (platform.runInBackground) {
        attempted = true;
        await platform.injectFunction({
          ...targetData,
          data: applyVariant(targetData.data, targetData.variants?.[info.name]),
        });
        if (task) await recordExecutionOutcome(task, id, autoRequested, false, undefined);
        continue;
      }
      const tab = await chrome.tabs.create({
        url,
        active: false,
        ...(options.windowId === undefined ? {} : { windowId: options.windowId }),
      });
      tabId = tab.id;
      const platformInfo = { ...info, injectUrl: url, publicationTargetId: id };
      tabs.push({ tab, platformInfo });
      const runTabOpSafe = async (op: () => Promise<unknown>) => {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            return await op();
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (!/Tabs cannot be edited right now/i.test(msg) || attempt === 2) return undefined;
            await new Promise((r) => setTimeout(r, 450));
          }
        }
        return undefined;
      };
      if (groupId === undefined) {
        const createdGroup = (await runTabOpSafe(() =>
          chrome.tabs.group({ tabIds: [tab.id!], createProperties: { windowId: tab.windowId } }),
        )) as number | undefined;
        if (typeof createdGroup === "number") {
          groupId = createdGroup;
          await runTabOpSafe(() =>
            chrome.tabGroups.update(createdGroup, {
              color: "blue",
              title: `PostPilot-${new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`,
            }),
          );
        }
      } else {
        await runTabOpSafe(() => chrome.tabs.group({ tabIds: [tab.id!], groupId }));
      }
      await runTabOpSafe(() => chrome.tabs.update(tab.id!, { active: true }));
      const outcome = await executeInTab(tab, platformInfo, targetData, () => {
        attempted = true;
      });
      if (tabId !== undefined) {
        void captureDomSentinelInTab(tabId, platformInfo, outcome, autoAllowed);
      }
      if (outcome?.postpilotPublished === true && tabId !== undefined) {
        const appliedData = applyVariant(targetData.data, targetData.variants?.[info.name]) as {
          firstComment?: string;
          scheduledPublishTime?: number;
        };
        const firstCommentText = typeof appliedData.firstComment === "string" ? appliedData.firstComment.trim() : "";
        const isFutureScheduled =
          typeof appliedData.scheduledPublishTime === "number" &&
          appliedData.scheduledPublishTime > Date.now() + 5 * 60_000;
        if (firstCommentText && !isFutureScheduled) {
          const fc = await postFirstCommentInTab({
            tabId,
            platformName: info.name,
            comment: firstCommentText,
            postUrl: outcome.postpilotUrl,
            navigateIfNeeded: isDirectPublicPostUrl(info.name, outcome.postpilotUrl),
          }).catch((err) => ({
            ok: false,
            status: "failed" as const,
            reason: err instanceof Error ? err.message.slice(0, 120) : "comment_error",
          }));
          outcome.firstCommentStatus = fc.status;
          outcome.firstCommentReason = fc.reason;
        }
      }
      if (task) await recordExecutionOutcome(task, id, autoRequested, autoAllowed, outcome, tabId);
      await new Promise((resolve) => setTimeout(resolve, effective.publication?.bridge ? 1200 : 3000));
      if (
        effective.publication?.bridge &&
        tabId !== undefined &&
        outcome?.postpilotReason !== "captcha_required" &&
        outcome?.postpilotReason !== "login_required" &&
        outcome?.postpilotReason !== "qr_required" &&
        outcome?.postpilotReason !== "sms_required" &&
        outcome?.postpilotReason !== "account_restricted"
      ) {
        await chrome.tabs.remove(tabId).catch(() => undefined);
      }
    } catch (error) {
      console.error("PostPilot channel execution failed", info.name, error instanceof Error ? error.name : "Error");
      if (!task) throw error;
      await recordPublicationTarget(
        task.id,
        id,
        attempted ? "needs_review" : "failed",
        attempted ? "wsPublicationUncertain" : "wsPublicationNotStarted",
        tabId,
      );
      if (effective.publication?.bridge && tabId !== undefined) {
        await chrome.tabs.remove(tabId).catch(() => undefined);
      }
    }
  }

  return tabs;
}

export async function injectScriptsToTabs(
  tabs: { tab: chrome.tabs.Tab; platformInfo: SyncDataPlatform }[],
  data: SyncData,
  options: { reload?: boolean } = {},
) {
  const resolved = await resolvePublicationContext(applyPlatformCoverSpecs(data));
  const effective = resolved.data;
  const task = resolved.task;
  for (const { tab, platformInfo } of tabs) {
    const targetId = platformInfo.publicationTargetId;
    if (task && (!targetId || !(await startPublicationTarget(task.id, targetId, true))))
      throw uiError("wsPublicationReviewFirst");
    const autoRequested = Boolean(effective.isAutoPublish);
    const autoAllowed = autoPublishAllowed(effective, task, platformInfo.name);
    const targetData = autoAllowed ? effective : { ...effective, isAutoPublish: false };
    let attempted = false;
    try {
      const currentTab =
        options.reload && tab.id !== undefined
          ? await chrome.tabs.update(tab.id, { url: platformInfo.injectUrl, active: false })
          : tab;
      const outcome = await executeInTab(currentTab, platformInfo, targetData, () => {
        attempted = true;
      });
      if (tab.id !== undefined) {
        void captureDomSentinelInTab(tab.id, platformInfo, outcome, autoAllowed);
      }
      if (task && targetId) await recordExecutionOutcome(task, targetId, autoRequested, autoAllowed, outcome, tab.id);
    } catch (error) {
      if (task && targetId)
        await recordPublicationTarget(
          task.id,
          targetId,
          attempted ? "needs_review" : "failed",
          attempted ? "wsPublicationUncertain" : "wsPublicationNotStarted",
          tab.id,
        );
      throw error;
    }
  }
}
// Inject || 注入 || END
