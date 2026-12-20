// PostPilot A2A Server
// Agent-to-Agent 协议实现

import { createServer } from "node:http";
import {
  bridgeAccountGroups,
  bridgeAccounts,
  bridgeAnalyticsPlatform,
  bridgeAnalyticsPost,
  bridgeAssignAccountGroup,
  bridgeDraft,
  bridgeDraftDelete,
  bridgeDraftRestore,
  bridgeDraftSave,
  bridgeDrafts,
  bridgeEngineExecute,
  bridgeEvergreenCheck,
  bridgeEvergreenHistory,
  bridgeEvergreenRecord,
  bridgeOfficialApiDeleteConfig,
  bridgeOfficialApiGetConfig,
  bridgeOfficialApiSaveConfig,
  bridgePlatformSettings,
  bridgePlatformTrigger,
  bridgePlatforms,
  bridgePostComment,
  bridgePublish,
  bridgeQueueCancel,
  bridgeQueueConnectRelease,
  bridgeQueueEnqueue,
  bridgeQueueFindSlot,
  bridgeQueueHeal,
  bridgeQueueMissing,
  bridgeQueuePatchSettings,
  bridgeQueuePurge,
  bridgeQueueRebalance,
  bridgeQueueReplaceAttachments,
  bridgeQueueSetMode,
  bridgeQueueStatus,
  bridgeQueueUpdate,
  bridgeRateLimits,
  bridgeRecipes,
  bridgeSyncRecipes,
  bridgeTask,
} from "../bridge/client.js";
import { lint, ruleAdapt } from "../core/adapt.js";
import {
  getPlatformIntegrationSettings,
  listPlatformIntegrationSettings,
  triggerPlatformIntegrationTool,
} from "../core/platform-settings.js";
import { getProfile, listPlatforms } from "../core/profiles.js";

const A2A_PORT = Number(process.env.POSTPILOT_A2A_PORT || 8796);

const AGENT_CARD = {
  name: "PostPilot Agent",
  description: "PostPilot v1.0 多渠道适配、Ed25519 云端签名 DOM Recipes 热更新、静默排期发布与 CDP/biliup 双引擎调度",
  version: "1.0.0",
  url: `http://127.0.0.1:${A2A_PORT}`,
  capabilities: { streaming: false, pushNotifications: false },
  defaultInputModes: ["text/plain", "application/json"],
  defaultOutputModes: ["text/plain", "application/json"],
  skills: [
    { id: "adapt-content", name: "内容适配", description: "将母稿适配为各平台的原生版本" },
    { id: "publish-content", name: "内容发布", description: "在本机扩展中创建静默投递（需 bridge）" },
    { id: "dual-engine-publish", name: "双引擎直传", description: "经 biliup 协议或无焦点 CDP 引擎执行发布" },
    { id: "get-recipes", name: "查询签名配方", description: "读取已验签的声明式 DOM Recipes" },
    { id: "sync-recipes", name: "热更新配方", description: "从云端拉取并验签最新 DOM Recipes" },
    { id: "task-status", name: "任务状态", description: "读取发布任务台账" },
    { id: "lint-content", name: "发布前体检", description: "检查内容是否符合平台规范" },
    { id: "check-accounts", name: "账号检查", description: "读取扩展缓存的平台账号" },
    { id: "list-platforms", name: "平台列表", description: "列出扩展平台与本地内容画像" },
    { id: "get-rate-limits", name: "频率与限流上限", description: "查询 15 大平台每小时 1 条与单日防限流安全上限策略" },
    { id: "rebalance-queue", name: "重排自主队列", description: "按跨平台公平轮转与单日安全上限重排在途任务" },
    { id: "queue-management", name: "自主队列管理", description: "列出/入队/编辑/自愈/批量取消/清理历史排期任务" },
    { id: "draft-management", name: "草稿管理", description: "通过本机 bridge 列出/读取/保存/恢复/删除草稿" },
    {
      id: "official-api-management",
      name: "海外官方 API 混合配置",
      description: "读取/保存/删除 YouTube/LinkedIn/X 官方 API 凭据（受限时自动回退本地浏览器）",
    },
    {
      id: "post-first-comment",
      name: "自动首评 CTA",
      description: "在已发布帖子/视频下自动发表第一条评论（支持官方 API 与本地浏览器双轨）",
    },
    {
      id: "platform-settings-discovery",
      name: "平台设置发现与局部更新",
      description: "查询平台动态 Schema、防坑规则与发现工具；支持 draft/schedule 切换、settings 局部合并与空槽计算",
    },
    {
      id: "post-analytics-and-release-link",
      name: "交付统计与缺失回执补挂",
      description: "查询平台/单帖统计（含 missing:true 恢复协议），补挂 releaseId/直链并重武装待发评论链",
    },
    {
      id: "account-groups-and-evergreen",
      name: "客户分组与常青防重发",
      description: "管理多品牌账号分组（Customer Groups）并维护 30 天 Evergreen 防刷屏冷却台账",
    },
  ],
};

const send = (res: any, code: number, body: any) => {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

const unavailable = (operation: string) => ({
  error: { code: "CAPABILITY_NOT_CONNECTED", message: `${operation}尚未接通，本次未执行。` },
});

const bridgeError = (error: unknown) => ({
  error: {
    code: error instanceof Error ? error.message : "BRIDGE_ERROR",
    message: error instanceof Error ? error.message : String(error),
  },
});

async function handleTask(task: any): Promise<any> {
  const message = task.message?.parts?.[0]?.text || "";
  const data = task.data || {};

  // Route based on message content or explicit skill
  const skill = task.skill || detectSkill(message);

  switch (skill) {
    case "adapt-content": {
      const { title, content, tags, platforms, useAI } = data;
      if (useAI) return unavailable("AI 适配");
      const master = { title, content, tags };
      const variants: Record<string, any> = {};
      for (const key of platforms || []) {
        const profile = getProfile(key);
        if (profile) variants[key] = ruleAdapt(master, profile);
      }
      return { variants };
    }

    case "publish-content": {
      const syncData =
        data.syncData && typeof data.syncData === "object"
          ? data.syncData
          : {
              platforms: Array.isArray(data.platforms) ? data.platforms.map((name: string) => ({ name })) : [],
              isAutoPublish: data.autoPublish === true,
              data:
                data.data && typeof data.data === "object"
                  ? data.data
                  : {
                      title: data.title ?? "",
                      content: data.content ?? "",
                      tags: Array.isArray(data.tags) ? data.tags : [],
                      ...(typeof data.firstComment === "string" && data.firstComment.trim()
                        ? { firstComment: data.firstComment.trim() }
                        : {}),
                      images: [],
                      videos: [],
                    },
            };
      try {
        const result = await bridgePublish(
          syncData,
          Number.isInteger(data.sourceWindowId) ? data.sourceWindowId : undefined,
        );
        return { ...result, note: "Delivery started; poll task-status. Auto-publish only runs on verified channels." };
      } catch (error) {
        return bridgeError(error);
      }
    }

    case "task-status": {
      if (typeof data.taskId !== "string" || !data.taskId) return { error: "taskId is required" };
      try {
        return await bridgeTask(data.taskId);
      } catch (error) {
        return bridgeError(error);
      }
    }

    case "lint-content": {
      const { platform, title, content, tags, imageCount, videoCount, audioCount, kind } = data;
      const profile = getProfile(platform);
      if (!profile) return { error: "Unknown platform" };
      const issues = lint({ title, content, tags }, profile, imageCount || 0, { kind, videoCount, audioCount });
      return { issues, pass: issues.filter((i: any) => i.level === "error").length === 0 };
    }

    case "check-accounts":
      try {
        const snapshot = await bridgeAccounts();
        return typeof snapshot === "object" && snapshot !== null ? snapshot : { accounts: snapshot };
      } catch (error) {
        return bridgeError(error);
      }

    case "list-platforms": {
      const profiles = listPlatforms().map((key) => ({ key, ...getProfile(key) }));
      try {
        const platforms = await bridgePlatforms();
        return { source: "extension", platforms, profiles };
      } catch (error) {
        return { source: "local-profiles", platforms: profiles, bridgeError: bridgeError(error) };
      }
    }

    case "draft-management": {
      try {
        if (typeof data.draftId === "string" && data.delete === true) {
          return await bridgeDraftDelete(data.draftId);
        }
        if (typeof data.draftId === "string" && Number.isInteger(data.version)) {
          return await bridgeDraftRestore(data.draftId, data.version);
        }
        if (data.draft && typeof data.draft === "object" && !Array.isArray(data.draft)) {
          return await bridgeDraftSave(data.draft, typeof data.draftId === "string" ? data.draftId : undefined);
        }
        if (typeof data.draftId === "string") return await bridgeDraft(data.draftId);
        return {
          drafts: await bridgeDrafts(typeof data.status === "string" ? data.status : undefined),
        };
      } catch (error) {
        return bridgeError(error);
      }
    }

    case "get-recipes": {
      try {
        return await bridgeRecipes();
      } catch (error) {
        return bridgeError(error);
      }
    }

    case "sync-recipes": {
      try {
        return await bridgeSyncRecipes({
          ...(typeof data.sourceUrl === "string" && data.sourceUrl ? { sourceUrl: data.sourceUrl } : {}),
          ...(typeof data.allowSameVersion === "boolean" ? { allowSameVersion: data.allowSameVersion } : {}),
        });
      } catch (error) {
        return bridgeError(error);
      }
    }

    case "get-rate-limits": {
      try {
        return await bridgeRateLimits();
      } catch (error) {
        return bridgeError(error);
      }
    }

    case "rebalance-queue": {
      try {
        return await bridgeQueueRebalance({
          intervalMinutes: typeof data.intervalMinutes === "number" ? data.intervalMinutes : undefined,
        });
      } catch (error) {
        return bridgeError(error);
      }
    }

    case "queue-management": {
      try {
        const op = typeof data.action === "string" ? data.action : "status";
        if (op === "enqueue") return await bridgeQueueEnqueue(data);
        if (op === "update" && typeof data.jobId === "string") {
          const patch = data.patch && typeof data.patch === "object" ? data.patch : data;
          return await bridgeQueueUpdate(data.jobId, patch);
        }
        if (op === "heal") {
          return await bridgeQueueHeal({
            intervalMinutes: typeof data.intervalMinutes === "number" ? data.intervalMinutes : undefined,
          });
        }
        if (op === "cancel") {
          return await bridgeQueueCancel({
            ...(typeof data.jobId === "string" ? { jobId: data.jobId } : {}),
            ...(Array.isArray(data.jobIds) ? { jobIds: data.jobIds.map(String) } : {}),
            ...(typeof data.platform === "string" ? { platform: data.platform } : {}),
            ...(typeof data.seriesId === "string" ? { seriesId: data.seriesId } : {}),
            ...(typeof data.status === "string" ? { status: data.status } : {}),
          });
        }
        if (op === "purge") {
          return await bridgeQueuePurge({
            ...(Array.isArray(data.statuses) ? { statuses: data.statuses } : {}),
            ...(typeof data.platform === "string" ? { platform: data.platform } : {}),
            ...(typeof data.seriesId === "string" ? { seriesId: data.seriesId } : {}),
            ...(typeof data.jobId === "string" ? { jobId: data.jobId } : {}),
          });
        }
        return await bridgeQueueStatus({
          status: typeof data.status === "string" ? data.status : undefined,
          platform: typeof data.platform === "string" ? data.platform : undefined,
        });
      } catch (error) {
        return bridgeError(error);
      }
    }

    case "dual-engine-publish": {
      if ((data.engine !== "biliup" && data.engine !== "cdp") || !data.params || typeof data.params !== "object") {
        return { error: "engine (biliup|cdp) and params are required" };
      }
      try {
        return await bridgeEngineExecute({ engine: data.engine, params: data.params });
      } catch (error) {
        return bridgeError(error);
      }
    }

    case "official-api-management": {
      try {
        const op = typeof data.action === "string" ? data.action : "get";
        if (op === "save") {
          const { action: _action, ...payload } = data;
          return await bridgeOfficialApiSaveConfig(payload);
        }
        if (op === "delete") {
          const targetKey =
            typeof data.id === "string" ? data.id : typeof data.provider === "string" ? data.provider : undefined;
          return await bridgeOfficialApiDeleteConfig(targetKey);
        }
        return await bridgeOfficialApiGetConfig();
      } catch (error) {
        return bridgeError(error);
      }
    }

    case "post-first-comment": {
      const platform = typeof data.platform === "string" ? data.platform.trim() : "";
      const comment = typeof data.comment === "string" ? data.comment.trim() : "";
      const postUrl = typeof data.url === "string" && data.url.trim() ? data.url.trim() : undefined;
      const remoteId = typeof data.remoteId === "string" && data.remoteId.trim() ? data.remoteId.trim() : undefined;
      if (!platform || !comment || (!postUrl && !remoteId)) {
        return { error: "platform, comment, and url (or remoteId) are required" };
      }
      try {
        return await bridgePostComment({
          platform,
          comment,
          ...(postUrl ? { url: postUrl } : {}),
          ...(remoteId ? { remoteId } : {}),
          ...(typeof data.accountId === "string" ? { accountId: data.accountId } : {}),
          ...(typeof data.profileId === "string" ? { profileId: data.profileId } : {}),
        });
      } catch (error) {
        return bridgeError(error);
      }
    }

    case "platform-settings-discovery": {
      try {
        const op = typeof data.action === "string" ? data.action : "settings";
        if (op === "trigger") {
          if (typeof data.id !== "string" || typeof data.method !== "string") {
            return { error: "id and method are required" };
          }
          try {
            return await bridgePlatformTrigger({
              id: data.id,
              method: data.method,
              data: data.data && typeof data.data === "object" ? data.data : {},
            });
          } catch {
            return await triggerPlatformIntegrationTool(data.id, data.method, data.data || {});
          }
        }
        if (
          op === "set_mode" &&
          typeof data.jobId === "string" &&
          (data.status === "draft" || data.status === "schedule")
        ) {
          return await bridgeQueueSetMode(data.jobId, data.status);
        }
        if (
          op === "patch_settings" &&
          typeof data.jobId === "string" &&
          data.settings &&
          typeof data.settings === "object"
        ) {
          return await bridgeQueuePatchSettings(data.jobId, data.settings);
        }
        if (op === "attachments" && typeof data.jobId === "string" && Array.isArray(data.mediaPaths)) {
          return await bridgeQueueReplaceAttachments(data.jobId, data.mediaPaths.map(String));
        }
        if (op === "find_slot" && typeof data.platform === "string") {
          return await bridgeQueueFindSlot({
            platform: data.platform,
            accountId: typeof data.accountId === "string" ? data.accountId : undefined,
            intervalMinutes: typeof data.intervalMinutes === "number" ? data.intervalMinutes : undefined,
          });
        }
        const targetId =
          typeof data.id === "string" ? data.id : typeof data.platform === "string" ? data.platform : undefined;
        try {
          return await bridgePlatformSettings(targetId);
        } catch {
          return targetId ? getPlatformIntegrationSettings(targetId) : { platforms: listPlatformIntegrationSettings() };
        }
      } catch (error) {
        return bridgeError(error);
      }
    }

    case "post-analytics-and-release-link": {
      try {
        const op = typeof data.action === "string" ? data.action : "platform";
        if (op === "missing") {
          return await bridgeQueueMissing(typeof data.jobId === "string" ? data.jobId : undefined);
        }
        if (op === "connect") {
          if (typeof data.jobId !== "string" || typeof data.releaseId !== "string") {
            return { error: "jobId and releaseId are required" };
          }
          return await bridgeQueueConnectRelease(data.jobId, {
            releaseId: data.releaseId,
            url: typeof data.url === "string" ? data.url : undefined,
          });
        }
        const targetId = typeof data.id === "string" ? data.id : typeof data.jobId === "string" ? data.jobId : "";
        if (!targetId) return { error: "id is required" };
        const days = typeof data.days === "number" ? data.days : 7;
        return op === "post"
          ? await bridgeAnalyticsPost(targetId, days)
          : await bridgeAnalyticsPlatform(targetId, days);
      } catch (error) {
        return bridgeError(error);
      }
    }

    case "account-groups-and-evergreen": {
      try {
        const op = typeof data.action === "string" ? data.action : "groups";
        if (op === "assign_group") {
          if (typeof data.accountId !== "string") return { error: "accountId is required" };
          return await bridgeAssignAccountGroup({
            accountId: data.accountId,
            groupId: data.groupId === null ? null : typeof data.groupId === "string" ? data.groupId : null,
            groupName: typeof data.groupName === "string" ? data.groupName : undefined,
          });
        }
        if (op === "evergreen_check") {
          if (typeof data.contentKey !== "string" || typeof data.platform !== "string") {
            return { error: "contentKey and platform are required" };
          }
          return await bridgeEvergreenCheck({
            contentKey: data.contentKey,
            platform: data.platform,
            minCooldownDays: typeof data.minCooldownDays === "number" ? data.minCooldownDays : 30,
          });
        }
        if (op === "evergreen_record") {
          if (typeof data.contentKey !== "string" || typeof data.platform !== "string") {
            return { error: "contentKey and platform are required" };
          }
          return await bridgeEvergreenRecord({
            contentKey: data.contentKey,
            platform: data.platform,
            jobId: typeof data.jobId === "string" ? data.jobId : undefined,
            url: typeof data.url === "string" ? data.url : undefined,
            title: typeof data.title === "string" ? data.title : undefined,
          });
        }
        if (op === "evergreen_history") {
          return await bridgeEvergreenHistory({
            platform: typeof data.platform === "string" ? data.platform : undefined,
            contentKey: typeof data.contentKey === "string" ? data.contentKey : undefined,
          });
        }
        return await bridgeAccountGroups();
      } catch (error) {
        return bridgeError(error);
      }
    }

    default:
      return { error: `Unknown skill: ${skill}` };
  }
}

function detectSkill(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes("evergreen") || lower.includes("常青") || lower.includes("分组") || lower.includes("group"))
    return "account-groups-and-evergreen";
  if (lower.includes("analytics") || lower.includes("统计") || lower.includes("release") || lower.includes("missing"))
    return "post-analytics-and-release-link";
  if (lower.includes("settings") || lower.includes("schema") || lower.includes("find-slot") || lower.includes("空槽"))
    return "platform-settings-discovery";
  if (lower.includes("官方 api") || lower.includes("official api") || lower.includes("oauth"))
    return "official-api-management";
  if (lower.includes("首评") || lower.includes("first comment") || lower.includes("发评论"))
    return "post-first-comment";
  if (lower.includes("重排") || lower.includes("rebalance")) return "rebalance-queue";
  if (lower.includes("队列") || lower.includes("排期") || lower.includes("queue")) return "queue-management";
  if (lower.includes("频率") || lower.includes("限流") || lower.includes("rate limit") || lower.includes("上限"))
    return "get-rate-limits";
  if (lower.includes("配方") || lower.includes("recipe"))
    return lower.includes("同步") || lower.includes("sync") ? "sync-recipes" : "get-recipes";
  if (lower.includes("biliup") || lower.includes("cdp") || lower.includes("双引擎")) return "dual-engine-publish";
  if (lower.includes("状态") || lower.includes("status") || lower.includes("task")) return "task-status";
  if (lower.includes("草稿") || lower.includes("draft") || lower.includes("恢复")) return "draft-management";
  if (lower.includes("账号") || lower.includes("account") || lower.includes("登录")) return "check-accounts";
  if (lower.includes("适配") || lower.includes("adapt")) return "adapt-content";
  if (lower.includes("发布") || lower.includes("publish") || lower.includes("同步")) return "publish-content";
  if (lower.includes("体检") || lower.includes("lint") || lower.includes("检查")) return "lint-content";
  if (lower.includes("平台") || lower.includes("platform")) return "list-platforms";
  return "adapt-content";
}

createServer(async (req, res) => {
  if (req.url === "/.well-known/agent.json") {
    return send(res, 200, AGENT_CARD);
  }

  if (req.method === "POST" && req.url === "/tasks/send") {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    try {
      const task = JSON.parse(raw);
      const result = await handleTask(task);
      send(res, 200, {
        id: task.id || crypto.randomUUID(),
        status: { state: result.error ? "failed" : "completed" },
        artifacts: [{ parts: [{ type: "application/json", text: JSON.stringify(result) }] }],
      });
    } catch (e: any) {
      send(res, 400, { error: e.message });
    }
    return;
  }

  // GET agent card
  if (req.method === "GET" && req.url === "/") {
    return send(res, 200, AGENT_CARD);
  }

  send(res, 404, { error: "not found" });
}).listen(A2A_PORT, "127.0.0.1", () => {
  console.log(`PostPilot A2A Server started on port ${A2A_PORT}`);
});
