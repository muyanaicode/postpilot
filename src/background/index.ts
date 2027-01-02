import { commitDraft } from "~drafts/storage";
import type { Draft } from "~drafts/types";
import { ruleAdaptAll } from "~postpilot/ai";
import { resolveAccountKeyForPlatformName } from "~postpilot/connected-accounts";
import { STAGED_DRAFT_STORAGE_KEY } from "~postpilot/gtm";
import { LocalizedError, uiError } from "~postpilot/i18n";
import { mergePreparedPlatformAssets } from "~postpilot/platform-assets";
import {
  PLATFORM_COVER_QA_ACTION,
  inspectPlatformCoverAssets,
  resolvePlatformCoverAssets,
} from "~postpilot/platform-covers";
import { startSessionKeeper } from "~postpilot/sessions";
import {
  claimBridgePublication,
  claimPublication,
  failQueuedPublication,
  recoverInterruptedPublications,
} from "~publications/storage";
import { getAllAccountInfo } from "~sync/account";
import {
  // injectScriptsToTabs,
  type SyncData,
  type SyncDataPlatform,
  createTabsForPlatforms,
  getPlatformInfos,
  getPublishTargets,
} from "~sync/common";
import { imageGenMessageHandler } from "./services/image-gen";
import {
  dispatchRemoteProfilePublish,
  getBridgeAssignedProfileId,
  getLocalProfileMeta,
  startLocalBridge,
  syncLocalAccountsToBridge,
} from "./services/local-bridge";
import {
  addTabsManagerMessages,
  getTabsManagerMessages,
  tabsManagerHandleTabRemoved,
  tabsManagerHandleTabUpdated,
  tabsManagerMessageHandler,
} from "./services/tabs";
import { syncTrustedDomainContentScripts, trustDomainMessageHandler } from "./services/trust-domain";
import { ensureLegacyVendorCleanup } from "./services/vendor-cleanup";

// PostPilot：本分支不依赖任何上游在线服务。
// 每次 Service Worker 启动即清理上游账号关联数据与 multipost.app 默认信任域，
// 保证授权检查永远看不到上游默认可信域（与 onInstalled 使用的是同一个幂等 Promise）。
void ensureLegacyVendorCleanup()
  .then(() => syncTrustedDomainContentScripts())
  .catch(console.error);
const publicationRecovery = recoverInterruptedPublications(Date.now());
void publicationRecovery.catch((error) =>
  console.error("PostPilot publication recovery failed", error instanceof Error ? error.name : "Error"),
);
const BUILD_CHANNEL = process.env.PLASMO_PUBLIC_BUILD_CHANNEL || "dev";
const PROFILE_TIER_STORAGE_KEY = "postpilot.profile.tier";
const DOM_BLOCKED_PUBLISH_PLATFORMS = new Set(["facebook", "instagram", "threads", "linkedin"]);

function isDomPublishBlocked(platformName: string): boolean {
  const key = resolveAccountKeyForPlatformName(platformName);
  return DOM_BLOCKED_PUBLISH_PLATFORMS.has(key) || DOM_BLOCKED_PUBLISH_PLATFORMS.has(platformName.trim().toLowerCase());
}

async function startGuardedBackgroundLoops(): Promise<void> {
  let profileTier: string | undefined;
  try {
    const bag = await chrome.storage.local.get(PROFILE_TIER_STORAGE_KEY);
    if (typeof bag?.[PROFILE_TIER_STORAGE_KEY] === "string") {
      profileTier = bag[PROFILE_TIER_STORAGE_KEY];
    }
  } catch {
    // Ignore storage read errors
  }
  if (BUILD_CHANNEL === "dev" && profileTier === "main") {
    console.error("[postpilot][ALERT] Refusing to start dev build background loops on main profile.");
    await chrome.action?.setBadgeBackgroundColor?.({ color: "#dc2626" }).catch(() => undefined);
    await chrome.action?.setBadgeText?.({ text: "DEV!" }).catch(() => undefined);
    await chrome.action?.setTitle?.({ title: "PostPilot DEV build blocked on main profile" }).catch(() => undefined);
    return;
  }
  startLocalBridge({
    publish: (data, sourceWindowId) => startPublicationDelivery(data, { sourceWindowId, internal: true }),
    getWorkerWindowId: getOrCreatePublishWorkerWindow,
    isActivePublishTab,
  });
  await startSessionKeeper();
}

chrome.runtime.onInstalled.addListener((object) => {
  if (object.reason === chrome.runtime.OnInstalledReason.INSTALL) {
    chrome.runtime.openOptionsPage(); // PostPilot：安装后打开本地编辑器
  }
  // 安装与升级都要迁移历史数据（幂等，可重复执行）
  void ensureLegacyVendorCleanup()
    .then(() => syncTrustedDomainContentScripts())
    .catch(console.error);
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
});

// Listen Message || 监听消息 || START
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  const handled =
    defaultMessageHandler(request, sender, sendResponse) ||
    imageGenMessageHandler(request, sender, sendResponse) ||
    tabsManagerMessageHandler(request, sender, sendResponse) ||
    trustDomainMessageHandler(request, sender, sendResponse);
  return handled;
});
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  tabsManagerHandleTabUpdated(tabId, changeInfo, tab);
});
chrome.tabs.onRemoved.addListener((tabId) => {
  tabsManagerHandleTabRemoved(tabId);
  for (const [id, delivery] of deliveries) {
    if (delivery.publishTabId !== tabId) continue;
    delivery.publishTabId = undefined;
    if (delivery.data.publication)
      void failQueuedPublication(delivery.data.publication.id, "wsPublicationNotStarted").catch(console.error);
    if (!delivery.executing) deliveries.delete(id);
  }
});
// Listen Message || 监听消息 || END

// Message Handler || 消息处理器 || START
const deliveries = new Map<
  string,
  { data: SyncData; sourceWindowId: number; publishTabId?: number; executing: boolean; completed: boolean }
>();
let publishWorkerWindowId: number | undefined;

async function getOrCreatePublishWorkerWindow(): Promise<number> {
  if (publishWorkerWindowId !== undefined) {
    const existing = await chrome.windows.get(publishWorkerWindowId).catch(() => undefined);
    if (existing?.id !== undefined && existing.type === "normal") {
      return existing.id;
    }
    publishWorkerWindowId = undefined;
  }
  const created = await chrome.windows.create({
    url: "about:blank",
    type: "normal",
    focused: false,
    width: 1280,
    height: 860,
  });
  if (created.id === undefined) throw uiError("wsPublicationWindowUnavailable");
  publishWorkerWindowId = created.id;
  return created.id;
}

function isActivePublishTab(tabId?: number, windowId?: number): boolean {
  if (tabId === undefined && windowId === undefined) return false;
  if (windowId !== undefined && publishWorkerWindowId !== undefined && windowId === publishWorkerWindowId) {
    return true;
  }
  for (const delivery of deliveries.values()) {
    if (tabId !== undefined && delivery.publishTabId === tabId) return true;
    if ((delivery.executing || !delivery.completed) && windowId !== undefined && windowId === delivery.sourceWindowId) {
      return true;
    }
  }
  if (tabId !== undefined) {
    for (const group of getTabsManagerMessages()) {
      if (group.tabs.some((item) => item.tab.id === tabId)) return true;
    }
  }
  return false;
}

chrome.windows.onRemoved.addListener((windowId) => {
  if (windowId === publishWorkerWindowId) publishWorkerWindowId = undefined;
  for (const [id, delivery] of deliveries) {
    if (delivery.sourceWindowId !== windowId) continue;
    delivery.publishTabId = undefined;
    if (delivery.data.publication)
      void failQueuedPublication(delivery.data.publication.id, "wsPublicationNotStarted").catch(console.error);
    if (!delivery.executing) deliveries.delete(id);
  }
});
const isExtensionPage = (sender: chrome.runtime.MessageSender) =>
  sender.id === chrome.runtime.id && Boolean(sender.url?.startsWith(chrome.runtime.getURL("")));
function popupDelivery(sender: chrome.runtime.MessageSender) {
  if (!isExtensionPage(sender) || !sender.url) return null;
  const url = new URL(sender.url);
  return url.pathname === "/tabs/publish.html" ? url.searchParams.get("delivery") : null;
}

type StartDeliveryOptions = {
  sourceWindowId?: number;
  // Only extension-owned callers (options page / local bridge) may start a
  // claimed publication. Trusted external origins are fill-only.
  internal: boolean;
};

export type StartDeliveryResult = {
  status: "received" | "existing";
  taskId?: string;
  failedPlatforms: string[];
  extensionId?: string;
};

export async function startPublicationDelivery(
  input: SyncData,
  options: StartDeliveryOptions,
): Promise<StartDeliveryResult> {
  if (
    !input ||
    typeof input !== "object" ||
    !Array.isArray(input.platforms) ||
    !input.platforms.length ||
    !input.data ||
    typeof input.data !== "object"
  ) {
    throw uiError("wsPublicationInvalid");
  }
  let data: SyncData = { ...input };
  const blockedPlatforms: string[] = [];
  const allowedPlatforms: SyncDataPlatform[] = [];
  for (const plat of data.platforms) {
    const name = typeof plat?.name === "string" ? plat.name : "";
    if (name && isDomPublishBlocked(name)) {
      blockedPlatforms.push(name);
    } else {
      allowedPlatforms.push(plat);
    }
  }
  if (blockedPlatforms.length > 0) {
    console.warn(
      "[postpilot] Blocked Meta/LinkedIn DOM injection in startPublicationDelivery; connect Official OAuth API instead:",
      blockedPlatforms.join(", "),
    );
  }
  if (!allowedPlatforms.length) {
    return {
      status: "received",
      taskId: data.publication?.id,
      failedPlatforms: blockedPlatforms,
      extensionId: chrome.runtime.id,
    };
  }
  data = { ...data, platforms: allowedPlatforms };
  // Never bounce a Bridge-dispatched job back to /v1/extension/publish-profile:
  // Bridge already resolved and routed it to this exact browser session.
  if (options.internal && !data.publication?.bridge) {
    const localMeta = await getLocalProfileMeta().catch(() => ({
      profileId: "profile-default",
      profileLabel: "默认浏览器",
    }));
    const assignedId = getBridgeAssignedProfileId();
    const localProfileIds = new Set<string>([
      "profile-default",
      localMeta.profileId,
      ...(assignedId ? [assignedId] : []),
    ]);
    const remoteByProfile = new Map<string, SyncDataPlatform[]>();
    const localPlatforms: SyncDataPlatform[] = [];
    for (const plat of data.platforms) {
      if (
        plat.profileId &&
        plat.profileId !== "official-api" &&
        !/^browser-[a-z0-9_-]+$/i.test(plat.profileId) &&
        !localProfileIds.has(plat.profileId)
      ) {
        const list = remoteByProfile.get(plat.profileId) ?? [];
        list.push(plat);
        remoteByProfile.set(plat.profileId, list);
      } else {
        localPlatforms.push(plat);
      }
    }
    if (remoteByProfile.size > 0) {
      const remoteTasks: string[] = [];
      for (const [remoteProfileId, remotePlats] of remoteByProfile.entries()) {
        const forwarded = await dispatchRemoteProfilePublish(remoteProfileId, {
          ...data,
          platforms: remotePlats,
          publication: undefined,
        });
        if (forwarded.taskId) remoteTasks.push(forwarded.taskId);
      }
      if (!localPlatforms.length) {
        return {
          status: "received",
          taskId: remoteTasks[0] ?? data.publication?.id,
          failedPlatforms: [],
          extensionId: chrome.runtime.id,
        };
      }
      data = { ...data, platforms: localPlatforms };
    }
  }
  // Auto-publish is only valid through a claimed publication task with a
  // commit token. External trusted-origin callers can still request a
  // fill-only delivery, but can never click publish on the user's behalf.
  if (!data.publication && data.isAutoPublish) data.isAutoPublish = false;
  let claimedTaskId: string | undefined;
  try {
    const targetWindowId = await getOrCreatePublishWorkerWindow();
    if (data.publication) {
      if (!options.internal) throw uiError("wsPublicationInvalid");
      await publicationRecovery;
      const targets = getPublishTargets(data);
      const claimTargets = targets.map((target) => ({ id: target.id, platform: target.platform, url: target.url }));
      const claimed = data.publication.bridge
        ? await claimBridgePublication(data.publication, claimTargets, data.isAutoPublish)
        : await claimPublication(data.publication, claimTargets, data.isAutoPublish);
      data.publication = {
        ...data.publication,
        commitToken: claimed.task.commitToken,
        title: claimed.task.title,
      };
      if (claimed.created) claimedTaskId = claimed.task.id;
      if (
        !claimed.created &&
        (!data.publication.retryFailed || !claimed.task.targets.some((target) => target.state === "failed"))
      ) {
        return {
          status: "existing",
          taskId: claimed.task.id,
          failedPlatforms: claimed.task.targets
            .filter((target) => target.state === "failed")
            .map((target) => target.platform),
        };
      }
      if (
        claimed.task.autoPublish !== data.isAutoPublish ||
        claimed.task.commitToken !== data.publication.commitToken ||
        claimed.task.targets.length !== targets.length ||
        claimed.task.targets.some((target, index) => target.id !== targets[index].id)
      ) {
        throw uiError("wsPublicationInvalid");
      }
    }
    const existing =
      data.publication &&
      [...deliveries.values()].find(
        (delivery) => delivery.data.publication?.id === data.publication?.id && delivery.executing,
      );
    if (existing) {
      return { status: "existing", taskId: data.publication?.id, failedPlatforms: [] };
    }
    data = await resolvePlatformCoverAssets(data);
    const id = crypto.randomUUID();
    const delivery = {
      data,
      sourceWindowId: targetWindowId,
      executing: false,
      completed: false,
      publishTabId: undefined as number | undefined,
    };
    deliveries.set(id, delivery);
    try {
      // 在独立的非聚焦后台发布工作窗口执行，绝不打断用户当前主浏览器窗口和其他应用
      const publishTab = await chrome.tabs.create({
        url: chrome.runtime.getURL(`tabs/publish.html?delivery=${encodeURIComponent(id)}`),
        windowId: targetWindowId,
        active: false,
      });
      delivery.publishTabId = publishTab.id;
      return {
        status: "received",
        taskId: data.publication?.id,
        failedPlatforms: blockedPlatforms,
        extensionId: chrome.runtime.id,
      };
    } catch (error) {
      deliveries.delete(id);
      throw error;
    }
  } catch (error) {
    console.error("PostPilot delivery could not start", error instanceof Error ? error.name : "Error");
    if (claimedTaskId) await failQueuedPublication(claimedTaskId, "wsPublicationNotStarted").catch(console.error);
    throw error;
  }
}

const defaultMessageHandler = (request, sender: chrome.runtime.MessageSender, sendResponse) => {
  if (!request || typeof request !== "object") return false;
  if (request.action === PLATFORM_COVER_QA_ACTION) {
    if (!isExtensionPage(sender)) {
      sendResponse({ ok: false, error: "Unauthorized platform cover QA request" });
      return true;
    }
    const syncData = request.data as SyncData;
    if (!syncData || !Array.isArray(syncData.platforms) || !syncData.data || typeof syncData.data !== "object") {
      sendResponse({ ok: false, error: "Invalid platform cover QA request" });
      return true;
    }
    void inspectPlatformCoverAssets(syncData)
      .then(sendResponse)
      .catch((error) => {
        sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
      });
    return true;
  }
  if (request.action === "MULTIPOST_EXTENSION_CHECK_SERVICE_STATUS") {
    sendResponse({
      extensionId: chrome.runtime.id,
      extensionVersion: chrome.runtime.getManifest().version,
      edition: "community",
    });
    return true;
  }
  if (request.action === "MULTIPOST_EXTENSION_PUBLISH") {
    const data = request.data as SyncData;
    const sourceWindowId =
      sender.tab?.windowId ??
      (isExtensionPage(sender) && Number.isInteger(request.sourceWindowId)
        ? (request.sourceWindowId as number)
        : undefined);
    void startPublicationDelivery(data, { sourceWindowId, internal: isExtensionPage(sender) })
      .then(sendResponse)
      .catch((error) => {
        sendResponse({ errorKey: error instanceof LocalizedError ? error.key : "wsPublicationNotStarted" });
      });
    return true;
  }
  if (request.action === "MULTIPOST_EXTENSION_PLATFORMS") {
    getPlatformInfos()
      .then((platforms) => {
        sendResponse({ platforms });
      })
      .catch((error) => {
        sendResponse({ error: String(error instanceof Error ? error.message : error) });
      });
    return true;
  }
  if (request.action === "MULTIPOST_EXTENSION_GET_ACCOUNT_INFOS") {
    Promise.all([getAllAccountInfo(), syncLocalAccountsToBridge({ probeCore: false }).catch(() => null)])
      .then(([accountInfo, snapshot]) => {
        sendResponse({
          accountInfo,
          connectedPlatforms: snapshot?.connectedPlatforms ?? [],
          profiles: snapshot?.profiles ?? [],
        });
      })
      .catch((error) => {
        sendResponse({ error: String(error instanceof Error ? error.message : error) });
      });
    return true;
  }
  if (request.action === "MULTIPOST_EXTENSION_STAGE_DRAFT") {
    const raw = request.data && typeof request.data === "object" ? (request.data as Record<string, unknown>) : {};
    const title = typeof raw.title === "string" ? raw.title.trim().slice(0, 200) : "";
    const content = typeof raw.content === "string" ? raw.content.trim().slice(0, 50_000) : "";
    if (!title && !content) {
      sendResponse({ ok: false, error: "EMPTY_DRAFT_CONTENT" });
      return true;
    }
    const rawKind = typeof raw.contentType === "string" ? raw.contentType : "";
    const contentType: Draft["contentType"] =
      rawKind === "dynamic" || rawKind === "article" || rawKind === "video" || rawKind === "podcast"
        ? rawKind
        : title.length > 0 && content.length > 500
          ? "article"
          : "dynamic";
    const tags = Array.isArray(raw.tags)
      ? raw.tags
          .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
          .map((item) => item.trim())
          .slice(0, 15)
      : [];
    const platforms = Array.isArray(raw.platforms)
      ? raw.platforms
          .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
          .map((item) => item.trim())
          .slice(0, 30)
      : [];
    const firstComment =
      typeof raw.firstComment === "string" && raw.firstComment.trim()
        ? raw.firstComment.trim().slice(0, 1000)
        : undefined;
    const openWorkspace = raw.openWorkspace !== false;
    const now = Date.now();
    const baseDraft: Draft = {
      id: crypto.randomUUID(),
      title,
      content,
      tags,
      ...(firstComment ? { firstComment } : {}),
      contentType,
      platforms,
      variants: platforms.length > 0 ? ruleAdaptAll({ title, content, tags }, platforms) : {},
      media: [],
      status: "draft",
      createdAt: now,
      updatedAt: now,
      version: 0,
      autoSave: true,
      autoPublish: false,
    };
    void (async () => {
      try {
        const saved = await commitDraft(baseDraft, 0);
        await chrome.storage.local.set({ [STAGED_DRAFT_STORAGE_KEY]: saved.id });
        if (openWorkspace) {
          await chrome.tabs.create({
            url: chrome.runtime.getURL(`options.html#view=workbench&draft=${encodeURIComponent(saved.id)}`),
            active: true,
          });
        }
        sendResponse({
          ok: true,
          draftId: saved.id,
          extensionId: chrome.runtime.id,
          extensionVersion: chrome.runtime.getManifest().version,
        });
      } catch (error) {
        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    })();
    return true;
  }
  if (request.action === "MULTIPOST_EXTENSION_OPEN_OPTIONS") {
    chrome.runtime.openOptionsPage();
    sendResponse({ extensionId: chrome.runtime.id });
    return true;
  }
  if (request.action === "MULTIPOST_EXTENSION_REFRESH_ACCOUNT_INFOS") {
    void chrome.tabs.create({
      url: chrome.runtime.getURL("tabs/refresh-accounts.html"),
      active: Boolean(request.data?.isFocused),
    });
    sendResponse({ status: "ok" });
    return true;
  }
  if (request.action === "MULTIPOST_EXTENSION_PUBLISH_REQUEST_SYNC_DATA") {
    const id = popupDelivery(sender);
    sendResponse({ syncData: id ? deliveries.get(id)?.data : undefined });
    return true;
  }
  if (request.action === "MULTIPOST_EXTENSION_PUBLISH_NOW") {
    const data = request.data as SyncData;
    if (!data || !Array.isArray(data.platforms) || !data.data) {
      sendResponse({ error: "Invalid delivery request" });
      return true;
    }
    const deliveryId = popupDelivery(sender);
    const delivery = deliveryId ? deliveries.get(deliveryId) : undefined;
    if (!delivery || delivery.data.publication?.id !== data.publication?.id) {
      sendResponse({ error: "Publication context is unavailable" });
      return true;
    }
    // 媒体预处理可替换 data 内的 URL，但不能更换已确认的目标、模式、版本或渠道文案。
    const executionData: SyncData = {
      ...data,
      platforms: delivery.data.platforms,
      variants: mergePreparedPlatformAssets(delivery.data.variants, data.variants),
      publication: delivery.data.publication,
      isAutoPublish: delivery.data.isAutoPublish,
    };
    if (delivery?.executing || delivery?.completed) {
      sendResponse({ tabs: [], duplicate: true });
      return true;
    }
    if (Array.isArray(data.platforms) && data.platforms.length > 0) {
      (async () => {
        try {
          if (delivery) {
            delivery.executing = true;
            delivery.data = executionData;
          }
          const tabs = await createTabsForPlatforms(executionData, { windowId: delivery.sourceWindowId });

          addTabsManagerMessages({
            syncData: executionData,
            tabs: tabs.map((t: { tab: chrome.tabs.Tab; platformInfo: SyncDataPlatform }) => ({
              tab: t.tab,
              platformInfo: t.platformInfo,
            })),
          });

          sendResponse({
            tabs: tabs.map((t: { tab: chrome.tabs.Tab; platformInfo: SyncDataPlatform }) => ({
              tab: t.tab,
              platformInfo: t.platformInfo,
            })),
          });
        } catch (error) {
          console.error("Content synchronization failed:", error);
          sendResponse({ error: error instanceof Error ? error.message : String(error) });
        } finally {
          if (delivery) {
            delivery.executing = false;
            delivery.completed = true;
            if (delivery.publishTabId === undefined && deliveryId) deliveries.delete(deliveryId);
          }
        }
      })();
    }
    return true;
  }
  return false;
};
// Message Handler || 消息处理器 || END

// PostPilot：受 BUILD_CHANNEL 守卫的后台循环（含 6 小时会话保活与本地 Bridge）
void startGuardedBackgroundLoops();
