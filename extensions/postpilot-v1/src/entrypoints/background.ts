// PostPilot v1.0 — Clean-Room WXT Background Service Worker.
// Author: MuYan AI (MIT). Wires Ed25519 Recipe Sync, Silent Worker Window DOM Recipe Runner,
// Local Bridge Poller (127.0.0.1:8797), and Options/Popup Runtime Messages.
import { adaptForPlatform } from "../core/adapt";
import { type BridgeCommand, startBridgePoller } from "../core/bridge-poller";
import {
  type DeliveryTargetReceipt,
  type DeliveryTask,
  deleteDraft,
  getDraft,
  getTask,
  listDrafts,
  listTasks,
  saveDraft,
  saveTask,
} from "../core/storage";
import { getStudioBaseUrl, reportRuntimeBug } from "../core/telemetry";
import { runDomRecipeDelivery } from "../recipes/runner";
import {
  DEFAULT_RECIPE_CLOUD_URL,
  getActiveRecipeState,
  installVerifiedEnvelope,
  syncRecipesFromCloud,
} from "../recipes/store";

const ALARM_RECIPE_SYNC = "postpilot-v1-recipe-sync";

async function executeMultiPlatformPublish(payload: Record<string, unknown>): Promise<DeliveryTask> {
  const [active, studioBaseUrl] = await Promise.all([getActiveRecipeState(), getStudioBaseUrl()]);
  const telemetryUrl = `${studioBaseUrl}/v1/dom-recipes/telemetry`;
  const rawData = (payload.data && typeof payload.data === "object" ? payload.data : payload) as Record<
    string,
    unknown
  >;
  const rawPlatforms = Array.isArray(rawData.platforms)
    ? rawData.platforms.map((p) => (typeof p === "string" ? p : String((p as { name?: string }).name || "")))
    : [];
  const platformIds = rawPlatforms.filter(Boolean);
  const autoPublish = rawData.isAutoPublish === true || rawData.autoPublish === true;
  const contentObj = (rawData.data && typeof rawData.data === "object" ? rawData.data : rawData) as Record<
    string,
    unknown
  >;
  const master = {
    title: typeof contentObj.title === "string" ? contentObj.title : "",
    content: typeof contentObj.content === "string" ? contentObj.content : "",
    tags: Array.isArray(contentObj.tags) ? contentObj.tags.filter((t): t is string => typeof t === "string") : [],
  };
  const mediaUrl =
    typeof contentObj.mediaUrl === "string"
      ? contentObj.mediaUrl
      : Array.isArray(contentObj.videos) && typeof (contentObj.videos[0] as { url?: string })?.url === "string"
        ? (contentObj.videos[0] as { url: string }).url
        : undefined;
  const coverUrl =
    typeof contentObj.coverUrl === "string"
      ? contentObj.coverUrl
      : typeof (contentObj.cover as { url?: string })?.url === "string"
        ? (contentObj.cover as { url: string }).url
        : undefined;
  const scheduledAt =
    typeof contentObj.scheduledPublishTime === "number"
      ? new Date(
          contentObj.scheduledPublishTime > 1e12
            ? contentObj.scheduledPublishTime
            : contentObj.scheduledPublishTime * 1000,
        ).toISOString()
      : typeof contentObj.scheduledAt === "string"
        ? contentObj.scheduledAt
        : undefined;
  const overrideStudioUrl = typeof contentObj.overrideStudioUrl === "string" ? contentObj.overrideStudioUrl : undefined;

  const taskId = `ppv1-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const initialTargets: DeliveryTargetReceipt[] = platformIds.map((pid) => {
    const recipe = active.envelope.payload.platforms.find((p) => p.platformId === pid);
    return {
      platformId: pid,
      displayName: recipe?.displayName || pid,
      engineUsed: recipe?.preferredEngine || "dom-recipe",
      recipeVersion: active.envelope.version,
      status: "queued",
      scheduledAt,
      manageUrl: recipe?.manageUrl,
      updatedAt: Date.now(),
    };
  });

  const task: DeliveryTask = {
    id: taskId,
    draftId: typeof rawData.draftId === "string" ? rawData.draftId : "bridge",
    title: master.title || "未命名投递",
    autoPublish,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    status: "running",
    targets: initialTargets,
  };
  await saveTask(task);

  // Run sequentially in the single silent background worker window to respect platform cooldowns and avoid focus stealing.
  void (async () => {
    for (let i = 0; i < platformIds.length; i++) {
      const pid = platformIds[i];
      const recipe = active.envelope.payload.platforms.find((p) => p.platformId === pid);
      if (!recipe) {
        task.targets[i] = {
          ...task.targets[i],
          status: "failed",
          detail: `配方库中未找到平台 ${pid}`,
          updatedAt: Date.now(),
        };
        await saveTask({ ...task, updatedAt: Date.now() });
        continue;
      }
      task.targets[i] = { ...task.targets[i], status: "running", updatedAt: Date.now() };
      await saveTask({ ...task, updatedAt: Date.now() });

      const adapted = adaptForPlatform(master, recipe, undefined, scheduledAt);
      const receipt = await runDomRecipeDelivery({
        recipe,
        recipeVersion: active.envelope.version,
        title: adapted.title,
        content: adapted.content,
        tags: adapted.tags,
        mediaUrl,
        coverUrl,
        scheduledAt: adapted.scheduledAt,
        autoPublish,
        overrideStudioUrl,
        telemetryUrl,
      });
      if (receipt.status === "failed") {
        void reportRuntimeBug({
          platformId: pid,
          recipeVersion: active.envelope.version,
          stepId: receipt.stepReached || "delivery_step",
          errorCode: "DELIVERY_TARGET_FAILED",
          detail: receipt.detail || "Target delivery failed",
          studioBaseUrl,
        });
      }
      task.targets[i] = receipt;
      await saveTask({ ...task, updatedAt: Date.now() });
    }

    const okCount = task.targets.filter((t) => t.status === "confirmed_published" || t.status === "saved_draft").length;
    task.status = okCount === task.targets.length ? "completed" : okCount > 0 ? "partial" : "failed";
    task.updatedAt = Date.now();
    await saveTask(task);
  })();

  return task;
}

async function handleBridgeCommand(cmd: BridgeCommand): Promise<unknown> {
  const payload = cmd.payload ?? {};
  switch (cmd.action) {
    case "ping": {
      const active = await getActiveRecipeState();
      return {
        ok: true,
        version: chrome.runtime.getManifest().version,
        extensionId: chrome.runtime.id,
        recipeVersion: active.envelope.version,
        keyId: active.envelope.keyId,
      };
    }
    case "platforms": {
      const active = await getActiveRecipeState();
      return active.envelope.payload.platforms.map((p) => ({
        name: p.platformId,
        platformName: p.displayName,
        type: p.kind,
        injectUrl: p.studioUrl,
        preferredEngine: p.preferredEngine,
        supportsNativeSchedule: p.supportsNativeSchedule,
      }));
    }
    case "capabilities": {
      const active = await getActiveRecipeState();
      return Object.fromEntries(
        active.envelope.payload.platforms.map((p) => [
          p.platformId,
          {
            label: p.displayName,
            status: p.verifiedPublish ? "verified" : "unverified",
            preferredEngine: p.preferredEngine,
            fallbackEngine: p.fallbackEngine,
            supportsNativeSchedule: p.supportsNativeSchedule,
          },
        ]),
      );
    }
    case "recipes.get":
      return getActiveRecipeState();
    case "recipes.reload":
      if (payload.envelope) {
        return installVerifiedEnvelope(payload.envelope);
      }
      return syncRecipesFromCloud(typeof payload.sourceUrl === "string" ? payload.sourceUrl : DEFAULT_RECIPE_CLOUD_URL);
    case "publish": {
      const task = await executeMultiPlatformPublish(payload);
      return {
        status: "received",
        taskId: task.id,
        failedPlatforms: [],
        extensionId: chrome.runtime.id,
      };
    }
    case "status": {
      const id = typeof payload.taskId === "string" ? payload.taskId : "";
      const task = await getTask(id);
      if (!task) throw new Error("TASK_NOT_FOUND");
      return task;
    }
    case "drafts.list":
      return listDrafts();
    case "drafts.get": {
      const draft = await getDraft(String(payload.id || ""));
      if (!draft) throw new Error("DRAFT_NOT_FOUND");
      return draft;
    }
    case "drafts.save": {
      const raw = (payload.draft && typeof payload.draft === "object" ? payload.draft : payload) as Record<
        string,
        unknown
      >;
      return saveDraft({
        id: typeof payload.id === "string" ? payload.id : undefined,
        title: String(raw.title || ""),
        content: String(raw.content || ""),
        tags: Array.isArray(raw.tags) ? raw.tags.map(String) : [],
        kind: raw.kind === "article" || raw.kind === "dynamic" ? raw.kind : "video",
        mediaUrl: String(raw.mediaUrl || ""),
        coverUrl: String(raw.coverUrl || ""),
        selectedPlatforms: Array.isArray(raw.platforms) ? raw.platforms.map(String) : [],
        autoPublish: raw.autoPublish === true,
        staggerStartIso: "",
        staggerIntervalMinutes: 20,
        overrides: {},
        version: typeof raw.version === "number" ? raw.version : undefined,
      });
    }
    case "drafts.delete":
      return deleteDraft(String(payload.id || ""));
    default:
      throw new Error(`UNSUPPORTED_BRIDGE_ACTION:${cmd.action}`);
  }
}

export default defineBackground(() => {
  // Verify builtin/cached Ed25519 recipes immediately on service worker startup
  void getActiveRecipeState().catch((err) => {
    console.error("[PostPilot v1.0] Recipe verification boot error:", err);
  });

  // Periodic cloud hot-update alarm (every 60 min)
  chrome.alarms.create(ALARM_RECIPE_SYNC, { periodInMinutes: 60 });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM_RECIPE_SYNC) {
      void syncRecipesFromCloud().catch((err) => {
        console.error("[PostPilot v1.0] Scheduled recipe sync skipped:", err);
      });
    }
  });

  // Start Local Bridge poller
  void startBridgePoller(handleBridgeCommand);

  // Runtime message API for Options Workbench & Popup
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    const req = (message || {}) as { type?: string; payload?: Record<string, unknown> };
    (async () => {
      switch (req.type) {
        case "PPV1_GET_STATE": {
          const [recipes, drafts, tasks] = await Promise.all([getActiveRecipeState(), listDrafts(), listTasks()]);
          return { ok: true, recipes, drafts, tasks, extensionId: chrome.runtime.id };
        }
        case "PPV1_SYNC_RECIPES": {
          const endpoint = typeof req.payload?.endpoint === "string" ? req.payload.endpoint : DEFAULT_RECIPE_CLOUD_URL;
          const recipes = await syncRecipesFromCloud(endpoint);
          return { ok: true, recipes };
        }
        case "PPV1_PUBLISH": {
          const task = await executeMultiPlatformPublish(req.payload ?? {});
          return { ok: true, task };
        }
        default:
          return { ok: false, error: `UNKNOWN_MESSAGE:${String(req.type)}` };
      }
    })()
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  });
});
