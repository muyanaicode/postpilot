// PostPilot A2A Server
// Agent-to-Agent 协议实现

import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  bridgeAccountGroups,
  bridgeAccounts,
  bridgeAiRepurpose,
  bridgeAiSubtitles,
  bridgeAnalyticsPlatform,
  bridgeAnalyticsPost,
  bridgeAnalyticsRefresh,
  bridgeAnalyticsSnapshots,
  bridgeAssignAccountGroup,
  bridgeBrandVoiceDeletePreset,
  bridgeBrandVoiceGet,
  bridgeBrandVoiceSavePreset,
  bridgeCalendarView,
  bridgeCloudRunnerStart,
  bridgeCloudRunnerStatus,
  bridgeCloudRunnerStop,
  bridgeDraft,
  bridgeDraftDelete,
  bridgeDraftRestore,
  bridgeDraftSave,
  bridgeDrafts,
  bridgeEngineExecute,
  bridgeEvergreenCheck,
  bridgeEvergreenHistory,
  bridgeEvergreenRecord,
  bridgeInboundSyncApprove,
  bridgeInboundSyncCancel,
  bridgeInboundSyncCapture,
  bridgeInboundSyncConfig,
  bridgeInboundSyncDeleteRule,
  bridgeInboundSyncDigest,
  bridgeInboundSyncInbox,
  bridgeInboundSyncPoll,
  bridgeInboundSyncReject,
  bridgeInboundSyncRules,
  bridgeInboundSyncSaveRule,
  bridgeInboundSyncShortcut,
  bridgeInboundSyncStatus,
  bridgeLimitsIntersect,
  bridgeMaterialArchive,
  bridgeMaterialDelete,
  bridgeMaterialPickOptimal,
  bridgeMaterialRecordUse,
  bridgeMaterialSave,
  bridgeMaterialsList,
  bridgeMediaLibraryAdd,
  bridgeMediaLibraryDelete,
  bridgeMediaLibraryList,
  bridgeMediaLibraryTransfer,
  bridgeMediaLibraryUpdate,
  bridgeOfficialApiDeleteConfig,
  bridgeOfficialApiGetConfig,
  bridgeOfficialApiHealth,
  bridgeOfficialApiSaveConfig,
  bridgePlatformOptionCreate,
  bridgePlatformOptionSources,
  bridgePlatformOptionValues,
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
  bridgeQueueRecoverablePaused,
  bridgeQueueReplaceAttachments,
  bridgeQueueReschedule,
  bridgeQueueSetMode,
  bridgeQueueStatus,
  bridgeQueueUpdate,
  bridgeQueueUpdatePublished,
  bridgeRateLimits,
  bridgeRecipes,
  bridgeResidentialSlotCreate,
  bridgeResidentialSlotsList,
  bridgeRoutingPreview,
  bridgeStyleMemoryAdd,
  bridgeStyleMemoryDelete,
  bridgeStyleMemoryDistill,
  bridgeStyleMemoryUpdate,
  bridgeSyncRecipes,
  bridgeTask,
  bridgeWeComMomentsListStaff,
  bridgeWeComMomentsPublish,
} from "../bridge/client.js";
import {
  CloudPullClient,
  type CloudResidentialProxyProvider,
  type CloudResidentialSlotRegion,
  getCloudRunnerConfigSummary,
  readCloudRunnerConfig,
  resolveCloudControlOrigin,
} from "../bridge/cloud-pull-client.js";
import { lint } from "../core/adapt.js";
import {
  type CoverResolutionTier,
  type MediaConstraintMeta,
  type RepurposeMode,
  calcEffectiveLimitsDetailed,
  generateSrtSubtitles,
  repurposeWithAI,
} from "../core/ai-repurpose.js";
import {
  type StyleMemoryCategory,
  createStyleMemoryRule,
  deleteStyleMemoryRule,
  deleteVoicePreset,
  distillStyleMemory,
  listStyleMemoryRules,
  listVoicePresets,
  toggleStyleMemoryRule,
  upsertVoicePreset,
} from "../core/brand-voice.js";
import { getAccountMetricsSummary, getWorkMetricsSummary } from "../core/calendar-analytics.js";
import type {
  InboundCaptureWebhookPayload,
  InboundDeliveryMode,
  InboundSourceKind,
  InboundVisibility,
  SyncInboxItemStatus,
  SyncRule,
} from "../core/inbound-sync-types.js";
import { InboundSyncOrchestrator, clearInboundSyncCache, loadInboundSyncStore } from "../core/inbound-sync.js";
import {
  type MaterialContentType,
  type MediaAssetKind,
  addMediaAsset,
  createMaterialPack,
  deleteMaterialPack,
  deleteMediaAssetsByFilter,
  listMaterialPacks,
  listMediaAssets,
  pickOptimalMaterial,
  recordMaterialUse,
  transferMediaAssets,
  updateMaterialPack,
  updateMediaAsset,
} from "../core/material-library.js";
import {
  createDynamicOptionValue,
  getDynamicOptionValues,
  getPlatformIntegrationSettings,
  listDynamicOptionSources,
  listPlatformIntegrationSettings,
  triggerPlatformIntegrationTool,
} from "../core/platform-settings.js";
import { getProfile, listPlatforms } from "../core/profiles.js";
import {
  type ExecutionPreference,
  isLongTailEnabled,
  isPlatformAllowed,
  listCoreChannelIds,
  resolveCoreChannelId,
} from "../core/top18-channels.js";
import { type XUrlLinkMode, routePublishExecution } from "../engines/hybrid-router.js";
import { checkOfficialApiHealth, getLocalOfficialApiConfigSummary } from "../engines/official-apis.js";
import { getLocalWeChatMpConfigSummary } from "../engines/wechat-mp.js";
import { normalizeWebhookCapturePayload } from "../ingest/official-rss-sources.js";

const A2A_PORT = Number(process.env.POSTPILOT_A2A_PORT || 8796);

function readPackageVersion(fallback = "1.1.0"): string {
  try {
    const pkg = JSON.parse(readFileSync(resolve(__dirname, "..", "..", "..", "package.json"), "utf8")) as {
      version?: unknown;
    };
    return typeof pkg.version === "string" && pkg.version.trim() ? pkg.version.trim() : fallback;
  } catch {
    return fallback;
  }
}

const SERVICE_VERSION = readPackageVersion("1.1.0");

const AGENT_CARD = {
  name: "PostPilot Agent",
  description: "PostPilot v1.1 多渠道适配、Ed25519 云端签名 DOM Recipes 热更新、静默排期发布与 CDP/biliup 双引擎调度",
  version: SERVICE_VERSION,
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
      description:
        "读取/保存/删除 8 大海外官方 API（YouTube/LinkedIn/X/TikTok/Instagram/Threads/Pinterest/Facebook）凭据（受限时自动回退本地浏览器）",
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
    {
      id: "material-and-media-library",
      name: "素材草稿包与本地媒体库",
      description: "管理可复用发布素材包与 SHA-256 去重媒体库，支持最少使用优先智能选包与达上限自动归档",
    },
    {
      id: "brand-voice-and-style-memory",
      name: "品牌人设与 90 天风格记忆",
      description: "按品牌分组管理口吻人设模板与可编辑 90 天风格规则，自动提炼历史风格并剥离促销价与日期",
    },
    {
      id: "ai-repurpose-and-subtitles",
      name: "AI 一稿多发改写与字幕提取",
      description: "执行多平台改写、钩子生成、多语翻译、最严交集限流测算与本地 ffmpeg+LLM SRT 字幕提取",
    },
    {
      id: "visual-calendar-and-reschedule",
      name: "可视化发布日历与安全改期",
      description: "构建月/2 小时槽周发布日历（含二十四节气与国内外营销节点），支持安全拖拽改期与发后元数据更新",
    },
    {
      id: "performance-analytics-and-official-health",
      name: "时序效果分析与官方令牌巡检",
      description: "查询账号与作品时序快照趋势（3h 缓存），执行防并发去重与 1h 冷却保护的指标刷新及 OAuth 令牌巡检",
    },
    {
      id: "dynamic-platform-options",
      name: "动态平台选项源与创建",
      description: "查询 B 站分区树、YouTube 分类、Pinterest 画板、Threads 地点并支持即时新建画板",
    },
    {
      id: "hybrid-cloud-residential-routing",
      name: "三层混合路由与云端 24/7 住宅 IP 容器",
      description:
        "预览三层混合发布路由（官方 API A / 本地浏览器 B / 24/7 云端静态住宅 IP 容器 C）、查询云端拉取器状态及管理住宅 IP 槽位（含 LinkedIn 防封锁、X 外链省 $0.20 与离线自动切换）",
    },
    {
      id: "wecom-moments-publish",
      name: "企业微信官方客户朋友圈发布",
      description: "通过企业微信官方 API 向全部或指定员工推送客户朋友圈图文/短视频任务（零模拟个人微信）",
    },
    {
      id: "inbound-auto-sync",
      name: "源端感知与跨平台自动同步",
      description:
        "感知微信朋友圈、企业微信、公众号、RSS/Substack/YouTube、Bluesky/Threads、Webhook/iOS 快捷指令与浏览器被动捕获，经 Fail-Closed 隐私门禁与 3 层防回声防火墙，按三通道（即时随手发/黄金时段/素材沉淀）自动编排并跨平台同步",
    },
  ],
};

const send = (res: any, code: number, body: any) => {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

const bridgeError = (error: unknown) => ({
  error: {
    code: error instanceof Error ? error.message : "BRIDGE_ERROR",
    message: error instanceof Error ? error.message : String(error),
  },
});

function hasLocalBridgeConfig(): boolean {
  const baseDir = process.env.POSTPILOT_HOME?.trim() || join(homedir(), ".postpilot");
  return existsSync(join(baseDir, "local-api.json"));
}

const VALID_INBOUND_VISIBILITIES = new Set<InboundVisibility>(["public", "private", "group_restricted", "unknown"]);
const DEFAULT_LOCAL_AUTO_RULE_TARGETS = [
  "DYNAMIC_WEIBO",
  "DYNAMIC_ZHIHU",
  "DYNAMIC_REDNOTE",
  "DYNAMIC_BILIBILI",
] as const;
const LOCAL_SOURCE_KIND_OWN_CHANNELS: Partial<Record<InboundSourceKind, string[]>> = {
  wechat_mp: ["weixin", "ARTICLE_WEIXIN"],
  youtube_rss: ["youtube", "VIDEO_YOUTUBE"],
  substack_rss: ["substack", "ARTICLE_SUBSTACK"],
  bluesky: ["bluesky", "DYNAMIC_BLUESKY"],
  threads_api: ["threads", "DYNAMIC_THREADS"],
};

function sanitizeInboundVisibilityInput(raw: unknown): InboundVisibility | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") return "unknown";
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return undefined;
  return VALID_INBOUND_VISIBILITIES.has(trimmed as InboundVisibility) ? (trimmed as InboundVisibility) : "unknown";
}

function defaultTargetsForSourceKind(sourceKind: InboundSourceKind, sourcePlatform?: string): string[] {
  const excludedCores = new Set<string>();
  const excludedUpper = new Set<string>();
  for (const own of LOCAL_SOURCE_KIND_OWN_CHANNELS[sourceKind] ?? []) {
    excludedUpper.add(own.toUpperCase());
    const core = resolveCoreChannelId(own);
    if (core) excludedCores.add(core);
  }
  if (sourcePlatform?.trim()) {
    excludedUpper.add(sourcePlatform.trim().toUpperCase());
    const core = resolveCoreChannelId(sourcePlatform);
    if (core) excludedCores.add(core);
  }
  return DEFAULT_LOCAL_AUTO_RULE_TARGETS.filter((platform) => {
    if (excludedUpper.has(platform.toUpperCase())) return false;
    const core = resolveCoreChannelId(platform);
    if (core && excludedCores.has(core)) return false;
    return true;
  });
}

function createLocalInboundOrchestrator(): InboundSyncOrchestrator {
  return new InboundSyncOrchestrator({
    getOfficialApiConfiguredPlatforms: async () => {
      const summary = await getLocalOfficialApiConfigSummary().catch(() => ({
        configured: false,
        connectors: [],
        byProvider: {},
      }));
      const configured = new Set<string>();
      for (const connector of summary.connectors ?? []) {
        if (connector.enabled && connector.configured) {
          configured.add(connector.provider);
        }
      }
      return [...configured];
    },
    getWeChatMpConfigured: async () => {
      const summary = await getLocalWeChatMpConfigSummary().catch(() => ({ configured: false, accounts: [] }));
      return Boolean(summary.configured);
    },
  });
}

function applyLocalInboundSyncConfig(body: Record<string, unknown>): Record<string, unknown> {
  clearInboundSyncCache();
  const orchestrator = createLocalInboundOrchestrator();
  if (typeof body.globalEnabled === "boolean" || typeof body.passiveBrowserCaptureEnabled === "boolean") {
    orchestrator.updateConfig({
      ...(typeof body.globalEnabled === "boolean" ? { globalEnabled: body.globalEnabled } : {}),
      ...(typeof body.passiveBrowserCaptureEnabled === "boolean"
        ? { passiveBrowserCaptureEnabled: body.passiveBrowserCaptureEnabled }
        : {}),
    });
  }
  let updatedRule: SyncRule | undefined;
  const updatedRules: SyncRule[] = [];
  if (typeof body.sourceKind === "string" && body.sourceKind.trim()) {
    const sourceKind = body.sourceKind.trim() as InboundSourceKind;
    const matchingRules = orchestrator.listRules().filter((r) => r.sourceKind === sourceKind);
    const explicitEnabled = typeof body.enabled === "boolean" ? body.enabled : undefined;
    const explicitTargets = Array.isArray(body.targetPlatforms)
      ? body.targetPlatforms.map((p) => String(p).trim()).filter(Boolean)
      : undefined;
    const sourcePlatform =
      typeof body.sourcePlatform === "string" && body.sourcePlatform.trim() ? body.sourcePlatform.trim() : undefined;
    const cfgPatch = {
      ...(typeof body.folderPath === "string" ? { folderPath: body.folderPath.trim() } : {}),
      ...(typeof body.feedUrl === "string" ? { feedUrl: body.feedUrl.trim() } : {}),
      ...(typeof body.channelId === "string" ? { channelId: body.channelId.trim() } : {}),
      ...(typeof body.blueskyActor === "string" ? { blueskyActor: body.blueskyActor.trim() } : {}),
      ...(typeof body.ownerWxid === "string" ? { ownerWxid: body.ownerWxid.trim() } : {}),
      ...(typeof body.decryptedVaultDir === "string" ? { decryptedVaultDir: body.decryptedVaultDir.trim() } : {}),
      ...(typeof body.wechatMpAccountId === "string" ? { wechatMpAccountId: body.wechatMpAccountId.trim() } : {}),
      ...(typeof body.wecomCreator === "string" ? { wecomCreator: body.wecomCreator.trim() } : {}),
      ...(body.wecomFilterType === 0 || body.wecomFilterType === 1 || body.wecomFilterType === 2
        ? { wecomFilterType: body.wecomFilterType as 0 | 1 | 2 }
        : {}),
      ...(typeof body.pollIntervalMinutes === "number" && Number.isFinite(body.pollIntervalMinutes)
        ? { pollIntervalMinutes: body.pollIntervalMinutes }
        : {}),
    };
    if (matchingRules.length > 0) {
      for (const existing of matchingRules) {
        const nextRule = orchestrator.upsertRule({
          ...existing,
          sourceKind,
          ...(explicitEnabled !== undefined ? { enabled: explicitEnabled } : {}),
          ...(typeof body.name === "string" && body.name.trim() && matchingRules.length === 1
            ? { name: body.name.trim() }
            : {}),
          ...(explicitTargets ? { targetPlatforms: explicitTargets } : {}),
          sourceConfig: { ...(existing.sourceConfig ?? {}), ...cfgPatch },
        });
        updatedRules.push(nextRule);
        orchestrator.updateSourceState(`rule:${nextRule.id}`, { sourceKind, enabled: nextRule.enabled });
      }
      updatedRule = updatedRules[0];
    } else {
      const seededTargets =
        explicitTargets && explicitTargets.length > 0
          ? explicitTargets
          : defaultTargetsForSourceKind(sourceKind, sourcePlatform);
      updatedRule = orchestrator.upsertRule({
        sourceKind,
        ...(sourcePlatform ? { sourcePlatform } : {}),
        enabled: explicitEnabled ?? true,
        name: typeof body.name === "string" && body.name.trim() ? body.name.trim() : `Auto-Sync (${sourceKind})`,
        targetPlatforms: seededTargets,
        sourceConfig: cfgPatch,
      });
      updatedRules.push(updatedRule);
      orchestrator.updateSourceState(`rule:${updatedRule.id}`, { sourceKind, enabled: updatedRule.enabled });
    }
    if (explicitEnabled !== undefined) {
      const currentStates = orchestrator.getStatus().sourceStates;
      for (const [key, st] of Object.entries(currentStates)) {
        if (st.sourceKind === sourceKind && st.enabled !== explicitEnabled) {
          orchestrator.updateSourceState(key, { sourceKind, enabled: explicitEnabled });
        }
      }
    }
  }
  return {
    store: loadInboundSyncStore(),
    status: orchestrator.getStatus(),
    ...(updatedRule ? { rule: updatedRule } : {}),
    ...(updatedRules.length > 0 ? { rules: updatedRules } : {}),
  };
}

async function captureInboundLocally(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  clearInboundSyncCache();
  const orchestrator = createLocalInboundOrchestrator();
  const captureBody: Record<string, unknown> = { ...body };
  if (body.visibility !== undefined) {
    captureBody.visibility = sanitizeInboundVisibilityInput(body.visibility) ?? "unknown";
  }
  const normalized = await normalizeWebhookCapturePayload(captureBody as unknown as InboundCaptureWebhookPayload, {
    allowLocalFilePaths: false,
  });
  const explicitRuleId = typeof body.ruleId === "string" && body.ruleId.trim() ? body.ruleId.trim() : undefined;
  const forceBypassDisabled = body.force === true;
  const useAi = typeof body.useAi === "boolean" ? body.useAi : undefined;
  const ruleOverride: Partial<
    Pick<
      SyncRule,
      | "targetPlatforms"
      | "deliveryMode"
      | "verbatimDefault"
      | "triggerTags"
      | "stripTriggerTags"
      | "digestPlatforms"
      | "draftOnlyPlatforms"
    >
  > = {
    ...(normalized.overrideTargets?.length ? { targetPlatforms: normalized.overrideTargets } : {}),
    ...(normalized.overrideDeliveryMode
      ? { deliveryMode: normalized.overrideDeliveryMode as InboundDeliveryMode }
      : {}),
    ...(typeof normalized.overrideVerbatim === "boolean" ? { verbatimDefault: normalized.overrideVerbatim } : {}),
  };

  return (await orchestrator.ingestPost(normalized.post, {
    ruleId: explicitRuleId,
    ...(Object.keys(ruleOverride).length > 0 ? { ruleOverride } : {}),
    forceBypassDisabled,
    useAi,
  })) as unknown as Record<string, unknown>;
}

async function handleTask(task: any): Promise<any> {
  const message = task.message?.parts?.[0]?.text || "";
  const data = task.data || {};

  // Route based on message content or explicit skill
  const skill = task.skill || detectSkill(message);

  switch (skill) {
    case "adapt-content": {
      const { title, content, tags, platforms, useAI, groupId, voicePresetId, disableMemory } = data;
      return await repurposeWithAI({
        mode: "adapt",
        title: typeof title === "string" ? title : "",
        content: typeof content === "string" ? content : "",
        tags: Array.isArray(tags) ? tags.map(String) : undefined,
        platforms: Array.isArray(platforms) ? platforms.map(String) : [],
        groupId: typeof groupId === "string" ? groupId : undefined,
        voicePresetId: typeof voicePresetId === "string" ? voicePresetId : undefined,
        disableMemory: disableMemory === true,
        ...(useAI === false ? { llmConfigOverride: null } : {}),
      });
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
      const longTailEnabled = isLongTailEnabled();
      const coreChannels = listCoreChannelIds();
      const profiles = listPlatforms()
        .filter((key) => isPlatformAllowed(key))
        .map((key) => ({ key, ...getProfile(key) }));
      try {
        const platforms = await bridgePlatforms();
        return {
          source: "extension",
          coreChannelCount: coreChannels.length,
          coreChannels,
          longTailEnabled,
          platforms,
          profiles,
        };
      } catch (error) {
        return {
          source: "local-profiles",
          coreChannelCount: coreChannels.length,
          coreChannels,
          longTailEnabled,
          platforms: profiles,
          bridgeError: bridgeError(error),
        };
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

    case "wecom-moments-publish": {
      try {
        if (data.action === "staff") {
          return await bridgeWeComMomentsListStaff();
        }
        if (typeof data.text !== "string" || !data.text.trim()) {
          return { error: "text is required" };
        }
        return await bridgeWeComMomentsPublish(data);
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
            optimal: data.optimal === true,
            contentType: typeof data.contentType === "string" ? data.contentType : undefined,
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

    case "material-and-media-library": {
      try {
        const op = typeof data.action === "string" ? data.action : "list_materials";
        if (op === "save_material") {
          const { action: _act, ...payload } = data;
          try {
            return await bridgeMaterialSave(payload);
          } catch {
            return createMaterialPack({
              groupId: typeof data.groupId === "string" ? data.groupId : undefined,
              title: typeof data.title === "string" ? data.title : "",
              content: typeof data.content === "string" ? data.content : "",
              tags: Array.isArray(data.tags) ? data.tags.map(String) : undefined,
              contentType:
                data.contentType === "dynamic" ||
                data.contentType === "article" ||
                data.contentType === "video" ||
                data.contentType === "podcast"
                  ? (data.contentType as MaterialContentType)
                  : undefined,
              targetPlatforms: Array.isArray(data.targetPlatforms) ? data.targetPlatforms.map(String) : undefined,
              maxUseCount: typeof data.maxUseCount === "number" ? data.maxUseCount : undefined,
            });
          }
        }
        if (op === "delete_material" && typeof data.id === "string") {
          try {
            return await bridgeMaterialDelete(data.id);
          } catch {
            return deleteMaterialPack(data.id);
          }
        }
        if (op === "archive_material" && typeof data.id === "string") {
          const nextStatus = data.status === "active" ? "active" : "archived";
          try {
            return await bridgeMaterialArchive(data.id, nextStatus);
          } catch {
            return updateMaterialPack(data.id, { status: nextStatus });
          }
        }
        if (op === "record_use" && typeof data.id === "string") {
          try {
            return await bridgeMaterialRecordUse(data.id);
          } catch {
            return recordMaterialUse(data.id);
          }
        }
        if (op === "pick_optimal") {
          const payload = {
            groupId: typeof data.groupId === "string" ? data.groupId : undefined,
            platform: typeof data.platform === "string" && data.platform.trim() ? data.platform.trim() : "DYNAMIC_X",
            contentType:
              data.contentType === "dynamic" ||
              data.contentType === "article" ||
              data.contentType === "video" ||
              data.contentType === "podcast"
                ? (data.contentType as MaterialContentType)
                : undefined,
            excludeMaterialIds: Array.isArray(data.excludeMaterialIds)
              ? data.excludeMaterialIds.map(String)
              : undefined,
          };
          try {
            return await bridgeMaterialPickOptimal(payload);
          } catch {
            return pickOptimalMaterial(payload);
          }
        }
        if (op === "list_media") {
          const kind =
            data.kind === "image" || data.kind === "video" || data.kind === "audio"
              ? (data.kind as MediaAssetKind)
              : undefined;
          const filter = {
            groupId: typeof data.groupId === "string" ? data.groupId : undefined,
            kind,
            favorite: typeof data.favorite === "boolean" ? data.favorite : undefined,
          };
          try {
            return await bridgeMediaLibraryList(filter);
          } catch {
            return { items: listMediaAssets(filter) };
          }
        }
        if (op === "add_media" && typeof data.filePath === "string") {
          try {
            return await bridgeMediaLibraryAdd(data);
          } catch {
            return await addMediaAsset({
              filePath: data.filePath,
              groupId: typeof data.groupId === "string" ? data.groupId : undefined,
              title: typeof data.title === "string" ? data.title : undefined,
              tags: Array.isArray(data.tags) ? data.tags.map(String) : undefined,
              favorite: typeof data.favorite === "boolean" ? data.favorite : undefined,
            });
          }
        }
        if (op === "update_media" && typeof data.id === "string") {
          const patch = {
            ...(typeof data.title === "string" ? { title: data.title } : {}),
            ...(typeof data.favorite === "boolean" ? { favorite: data.favorite } : {}),
            ...(Array.isArray(data.tags) ? { tags: data.tags.map(String) } : {}),
          };
          try {
            return await bridgeMediaLibraryUpdate(data.id, patch);
          } catch {
            return updateMediaAsset(data.id, patch);
          }
        }
        if (op === "delete_media" && typeof data.id === "string") {
          try {
            return await bridgeMediaLibraryDelete(data.id);
          } catch {
            return deleteMediaAssetsByFilter({ ids: [data.id] });
          }
        }
        if (op === "transfer_media" && Array.isArray(data.assetIds) && typeof data.targetGroupId === "string") {
          const payload = {
            assetIds: data.assetIds.map(String),
            targetGroupId: data.targetGroupId,
            mode: data.mode === "copy" ? ("copy" as const) : ("move" as const),
          };
          try {
            return await bridgeMediaLibraryTransfer(payload);
          } catch {
            return transferMediaAssets(payload);
          }
        }
        const filter = {
          groupId: typeof data.groupId === "string" ? data.groupId : undefined,
          status: data.status === "active" || data.status === "archived" ? data.status : undefined,
          platform: typeof data.platform === "string" ? data.platform : undefined,
        };
        try {
          return await bridgeMaterialsList(filter);
        } catch {
          return { items: listMaterialPacks(filter) };
        }
      } catch (error) {
        return bridgeError(error);
      }
    }

    case "brand-voice-and-style-memory": {
      try {
        const op = typeof data.action === "string" ? data.action : "get";
        if (op === "save_preset") {
          const { action: _act, ...payload } = data;
          try {
            return await bridgeBrandVoiceSavePreset(payload);
          } catch {
            return upsertVoicePreset({
              id: typeof data.id === "string" ? data.id : undefined,
              name: typeof data.name === "string" ? data.name : "",
              groupId: typeof data.groupId === "string" ? data.groupId : undefined,
              persona: typeof data.persona === "string" ? data.persona : undefined,
              tone: typeof data.tone === "string" ? data.tone : undefined,
              audience: typeof data.audience === "string" ? data.audience : undefined,
              forbiddenWords: Array.isArray(data.forbiddenWords) ? data.forbiddenWords.map(String) : undefined,
              defaultCta: typeof data.defaultCta === "string" ? data.defaultCta : undefined,
              defaultSignature: typeof data.defaultSignature === "string" ? data.defaultSignature : undefined,
              defaultFirstComment: typeof data.defaultFirstComment === "string" ? data.defaultFirstComment : undefined,
            });
          }
        }
        if (op === "delete_preset" && typeof data.id === "string") {
          try {
            return await bridgeBrandVoiceDeletePreset(data.id);
          } catch {
            return deleteVoicePreset(data.id);
          }
        }
        if (op === "add_rule" && typeof data.rule === "string") {
          const category: StyleMemoryCategory =
            data.category === "tone" ||
            data.category === "structure" ||
            data.category === "visual" ||
            data.category === "cta" ||
            data.category === "formatting"
              ? data.category
              : "tone";
          const payload = {
            groupId: typeof data.groupId === "string" ? data.groupId : undefined,
            category,
            rule: data.rule,
          };
          try {
            return await bridgeStyleMemoryAdd(payload);
          } catch {
            return createStyleMemoryRule(payload);
          }
        }
        if (op === "toggle_rule" && typeof data.id === "string") {
          try {
            return await bridgeStyleMemoryUpdate(data.id, { enabled: data.enabled !== false });
          } catch {
            return toggleStyleMemoryRule(data.id, typeof data.enabled === "boolean" ? data.enabled : undefined);
          }
        }
        if (op === "delete_rule" && typeof data.id === "string") {
          try {
            return await bridgeStyleMemoryDelete(data.id);
          } catch {
            return deleteStyleMemoryRule(data.id);
          }
        }
        if (op === "distill") {
          try {
            return await bridgeStyleMemoryDistill(data);
          } catch {
            return await distillStyleMemory(Array.isArray(data.samples) ? data.samples : [], {
              groupId: typeof data.groupId === "string" ? data.groupId : undefined,
            });
          }
        }
        const groupId = typeof data.groupId === "string" ? data.groupId : undefined;
        try {
          return await bridgeBrandVoiceGet(groupId);
        } catch {
          const presets = listVoicePresets(groupId ? { groupId } : undefined);
          const rules = listStyleMemoryRules({ groupId, includeGlobal: true });
          return { presets, styleMemory: rules, rules };
        }
      } catch (error) {
        return bridgeError(error);
      }
    }

    case "ai-repurpose-and-subtitles": {
      try {
        const op = typeof data.action === "string" ? data.action : "repurpose";
        if (op === "subtitles") {
          if (typeof data.mediaPath !== "string" || !data.mediaPath.trim()) {
            return { error: "mediaPath is required" };
          }
          try {
            return await bridgeAiSubtitles(data);
          } catch {
            return await generateSrtSubtitles(data.mediaPath, {
              language: typeof data.language === "string" ? data.language : undefined,
              outputSrtPath: typeof data.outputSrtPath === "string" ? data.outputSrtPath : undefined,
            });
          }
        }
        if (op === "limits") {
          const platforms = Array.isArray(data.platforms) ? data.platforms.map(String) : [];
          const mediaMeta =
            data.mediaMeta && typeof data.mediaMeta === "object" ? (data.mediaMeta as MediaConstraintMeta) : undefined;
          try {
            return await bridgeLimitsIntersect({
              platforms,
              ...(mediaMeta ? { mediaMeta: mediaMeta as Record<string, unknown> } : {}),
            });
          } catch {
            return calcEffectiveLimitsDetailed(platforms, mediaMeta);
          }
        }
        const mode: RepurposeMode =
          data.mode === "adapt" ||
          data.mode === "repurpose" ||
          data.mode === "hooks" ||
          data.mode === "translate" ||
          data.mode === "plan_draft"
            ? data.mode
            : "repurpose";
        const payload = {
          mode,
          title: typeof data.title === "string" ? data.title : undefined,
          content: typeof data.content === "string" ? data.content : "",
          tags: Array.isArray(data.tags) ? data.tags.map(String) : undefined,
          platforms: Array.isArray(data.platforms) ? data.platforms.map(String) : undefined,
          targetLang: data.targetLang === "en" || data.targetLang === "zh" ? data.targetLang : undefined,
          groupId: typeof data.groupId === "string" ? data.groupId : undefined,
          voicePresetId: typeof data.voicePresetId === "string" ? data.voicePresetId : undefined,
          disableMemory: data.disableMemory === true,
          rawPrompt: typeof data.rawPrompt === "string" ? data.rawPrompt : undefined,
          coverAspectRatio: typeof data.coverAspectRatio === "string" ? data.coverAspectRatio : undefined,
          coverTier:
            data.coverTier === "1K" || data.coverTier === "2K" || data.coverTier === "4K"
              ? (data.coverTier as CoverResolutionTier)
              : undefined,
          mediaMeta:
            data.mediaMeta && typeof data.mediaMeta === "object" ? (data.mediaMeta as MediaConstraintMeta) : undefined,
          sourceUrl: typeof data.sourceUrl === "string" ? data.sourceUrl : undefined,
          mediaPath: typeof data.mediaPath === "string" ? data.mediaPath : undefined,
          extractThumbnail: typeof data.extractThumbnail === "boolean" ? data.extractThumbnail : undefined,
        };
        try {
          return await bridgeAiRepurpose(payload);
        } catch {
          return await repurposeWithAI(payload);
        }
      } catch (error) {
        return bridgeError(error);
      }
    }

    case "visual-calendar-and-reschedule": {
      try {
        const op = typeof data.action === "string" ? data.action : "calendar";
        if (op === "reschedule") {
          if (typeof data.jobId !== "string" || data.scheduledAt === undefined) {
            return { error: "jobId and scheduledAt are required" };
          }
          return await bridgeQueueReschedule({
            jobId: data.jobId,
            scheduledAt: data.scheduledAt as string | number,
            preserveTimeOfDay: data.preserveTimeOfDay === true,
          });
        }
        if (op === "update_published") {
          if (typeof data.jobId !== "string") return { error: "jobId is required" };
          return await bridgeQueueUpdatePublished({
            jobId: data.jobId,
            ...(typeof data.title === "string" ? { title: data.title } : {}),
            ...(typeof data.content === "string" ? { content: data.content } : {}),
            ...(typeof data.description === "string" ? { description: data.description } : {}),
            ...(Array.isArray(data.tags) ? { tags: data.tags.map(String) } : {}),
            ...(data.privacyStatus === "public" || data.privacyStatus === "unlisted" || data.privacyStatus === "private"
              ? { privacyStatus: data.privacyStatus }
              : {}),
          });
        }
        if (op === "recoverable_paused") {
          return await bridgeQueueRecoverablePaused();
        }
        return await bridgeCalendarView({
          startDate: typeof data.startDate === "string" ? data.startDate : undefined,
          endDate: typeof data.endDate === "string" ? data.endDate : undefined,
          view: data.view === "week" ? "week" : "month",
          groupId: typeof data.groupId === "string" ? data.groupId : undefined,
          platform: typeof data.platform === "string" ? data.platform : undefined,
        });
      } catch (error) {
        return bridgeError(error);
      }
    }

    case "performance-analytics-and-official-health": {
      try {
        const op = typeof data.action === "string" ? data.action : "snapshots";
        if (op === "health") {
          const params = {
            provider: typeof data.provider === "string" ? data.provider : undefined,
            accountId: typeof data.accountId === "string" ? data.accountId : undefined,
            probeRemote: data.probeRemote === true,
          };
          try {
            return await bridgeOfficialApiHealth(params);
          } catch {
            return await checkOfficialApiHealth(params);
          }
        }
        if (op === "refresh") {
          if (typeof data.platform !== "string" || !data.platform.trim()) {
            return { error: "platform is required" };
          }
          return await bridgeAnalyticsRefresh({
            platform: data.platform.trim(),
            accountId: typeof data.accountId === "string" ? data.accountId : undefined,
            workId: typeof data.workId === "string" ? data.workId : undefined,
            jobId: typeof data.jobId === "string" ? data.jobId : undefined,
            groupId: typeof data.groupId === "string" ? data.groupId : undefined,
            force: data.force === true,
          });
        }
        const params = {
          platform: typeof data.platform === "string" ? data.platform : undefined,
          accountId: typeof data.accountId === "string" ? data.accountId : undefined,
          workId: typeof data.workId === "string" ? data.workId : undefined,
          groupId: typeof data.groupId === "string" ? data.groupId : undefined,
          days: typeof data.days === "number" ? data.days : 30,
        };
        try {
          return await bridgeAnalyticsSnapshots(params);
        } catch {
          return {
            accounts: getAccountMetricsSummary({
              accountKey: params.accountId,
              platform: params.platform,
              groupId: params.groupId,
              days: params.days,
            }),
            works: getWorkMetricsSummary({
              workId: params.workId,
              accountKey: params.accountId,
              platform: params.platform,
              groupId: params.groupId,
              days: params.days,
            }),
          };
        }
      } catch (error) {
        return bridgeError(error);
      }
    }

    case "dynamic-platform-options": {
      try {
        const platform = typeof data.platform === "string" ? data.platform.trim() : "";
        if (!platform) return { error: "platform is required" };
        const op = typeof data.action === "string" ? data.action : "sources";
        if (op === "values") {
          const source = typeof data.source === "string" ? data.source.trim() : "";
          if (!source) return { error: "source is required" };
          const params = {
            platform,
            source,
            query: typeof data.query === "string" ? data.query : undefined,
            regionCode: typeof data.regionCode === "string" ? data.regionCode : undefined,
            accountId: typeof data.accountId === "string" ? data.accountId : undefined,
            live: data.live === true,
          };
          try {
            return await bridgePlatformOptionValues(params);
          } catch {
            return await getDynamicOptionValues(platform, source, params);
          }
        }
        if (op === "create") {
          const source = typeof data.source === "string" ? data.source.trim() : "";
          if (!source) return { error: "source is required" };
          const payload =
            data.payload && typeof data.payload === "object" && !Array.isArray(data.payload)
              ? (data.payload as Record<string, unknown>)
              : {};
          try {
            return await bridgePlatformOptionCreate({
              platform,
              source,
              payload,
              accountId: typeof data.accountId === "string" ? data.accountId : undefined,
            });
          } catch {
            return await createDynamicOptionValue(platform, source, payload, {
              accountId: typeof data.accountId === "string" ? data.accountId : undefined,
            });
          }
        }
        try {
          return await bridgePlatformOptionSources(platform);
        } catch {
          return { platform, sources: listDynamicOptionSources(platform) };
        }
      } catch (error) {
        return bridgeError(error);
      }
    }

    case "hybrid-cloud-residential-routing": {
      try {
        const op =
          typeof data.action === "string"
            ? data.action
            : typeof data.platform === "string" || typeof data.channel === "string"
              ? "preview"
              : "runner_status";
        if (op === "runner_start") {
          return await bridgeCloudRunnerStart();
        }
        if (op === "runner_stop") {
          return await bridgeCloudRunnerStop();
        }
        if (op === "runner_status") {
          try {
            return await bridgeCloudRunnerStatus();
          } catch {
            return { ...(await getCloudRunnerConfigSummary()), running: false };
          }
        }
        if (op === "slots") {
          const filter = {
            ...(typeof data.channel === "string" ? { channel: data.channel } : {}),
            ...(typeof data.status === "string" ? { status: data.status } : {}),
          };
          try {
            return await bridgeResidentialSlotsList(filter);
          } catch {
            const cfg = await readCloudRunnerConfig();
            if (!cfg) {
              return { configured: false, origin: resolveCloudControlOrigin(), slots: [] };
            }
            const client = new CloudPullClient({
              baseUrl: cfg.origin,
              bearerToken: cfg.apiKey,
              runnerId: cfg.runnerId,
              channels: cfg.channels,
            });
            return await client.listCloudResidentialSlots(filter);
          }
        }
        if (op === "slot_create") {
          const channel = typeof data.channel === "string" ? data.channel.trim() : "";
          if (!channel) return { error: "channel is required" };
          const region: CloudResidentialSlotRegion | undefined =
            data.region === "us" ||
            data.region === "cn" ||
            data.region === "eu" ||
            data.region === "sg" ||
            data.region === "jp"
              ? data.region
              : undefined;
          const proxyProvider: CloudResidentialProxyProvider | undefined =
            data.proxyProvider === "brightdata_isp" ||
            data.proxyProvider === "byo_static" ||
            data.proxyProvider === "managed_pool"
              ? data.proxyProvider
              : undefined;
          const payload = {
            channel,
            ...(typeof data.accountLabel === "string" ? { accountLabel: data.accountLabel } : {}),
            ...(region ? { region } : {}),
            ...(proxyProvider ? { proxyProvider } : {}),
            ...(typeof data.proxyHost === "string" ? { proxyHost: data.proxyHost } : {}),
            ...(typeof data.proxyPort === "number" ? { proxyPort: data.proxyPort } : {}),
            ...(typeof data.proxyUsername === "string" ? { proxyUsername: data.proxyUsername } : {}),
            ...(typeof data.proxyPassword === "string" ? { proxyPassword: data.proxyPassword } : {}),
          };
          return await bridgeResidentialSlotCreate(payload);
        }
        const platform =
          typeof data.platform === "string" && data.platform.trim()
            ? data.platform.trim()
            : typeof data.channel === "string" && data.channel.trim()
              ? data.channel.trim()
              : "";
        if (!platform) return { error: "platform is required" };
        const executionPreference: ExecutionPreference | undefined =
          data.executionPreference === "auto" ||
          data.executionPreference === "local_extension" ||
          data.executionPreference === "cloud_residential" ||
          data.executionPreference === "official_api"
            ? data.executionPreference
            : undefined;
        const xUrlMode: XUrlLinkMode | undefined =
          data.xUrlMode === "auto" || data.xUrlMode === "route_browser" || data.xUrlMode === "strip_to_first_comment"
            ? data.xUrlMode
            : undefined;
        const payload = {
          platform,
          ...(typeof data.title === "string" ? { title: data.title } : {}),
          ...(typeof data.content === "string" ? { content: data.content } : {}),
          ...(typeof data.firstComment === "string" ? { firstComment: data.firstComment } : {}),
          ...(typeof data.scheduledAt === "string" ? { scheduledAt: data.scheduledAt } : {}),
          ...(executionPreference ? { executionPreference } : {}),
          ...(xUrlMode ? { xUrlMode } : {}),
          ...(typeof data.hasActiveResidentialSlot === "boolean"
            ? { hasActiveResidentialSlot: data.hasActiveResidentialSlot }
            : {}),
          ...(typeof data.localExtensionOnline === "boolean"
            ? { localExtensionOnline: data.localExtensionOnline }
            : {}),
          ...(typeof data.officialApiConfigured === "boolean"
            ? { officialApiConfigured: data.officialApiConfigured }
            : {}),
          ...(typeof data.wechatMpConfigured === "boolean" ? { wechatMpConfigured: data.wechatMpConfigured } : {}),
          ...(data.useCloud === true ? { useCloud: true } : {}),
        };
        try {
          return await bridgeRoutingPreview(payload);
        } catch {
          return { decision: routePublishExecution(payload) };
        }
      } catch (error) {
        return bridgeError(error);
      }
    }

    case "inbound-auto-sync": {
      try {
        const op =
          typeof data.action === "string" && data.action.trim()
            ? data.action.trim().toLowerCase()
            : typeof data.content === "string" && data.content.trim()
              ? "capture"
              : "status";

        if (op === "status") {
          if (hasLocalBridgeConfig()) {
            try {
              return await bridgeInboundSyncStatus();
            } catch {
              // Fall back to local orchestrator below
            }
          }
          clearInboundSyncCache();
          const orchestrator = new InboundSyncOrchestrator();
          return {
            store: loadInboundSyncStore(),
            status: orchestrator.getStatus(),
            shortcut: orchestrator.buildIosShortcutBlueprint(),
          };
        }

        if (op === "shortcut") {
          if (hasLocalBridgeConfig()) {
            try {
              return await bridgeInboundSyncShortcut();
            } catch {
              // Fall back to local orchestrator below
            }
          }
          clearInboundSyncCache();
          const orchestrator = new InboundSyncOrchestrator();
          return orchestrator.buildIosShortcutBlueprint(
            typeof data.cloudOrigin === "string" && data.cloudOrigin.trim()
              ? { cloudOrigin: data.cloudOrigin.trim() }
              : undefined,
          );
        }

        if (op === "rules") {
          const ruleOp = typeof data.op === "string" ? data.op.trim().toLowerCase() : "";
          const ruleId =
            typeof data.id === "string" && data.id.trim()
              ? data.id.trim()
              : typeof data.ruleId === "string" && data.ruleId.trim()
                ? data.ruleId.trim()
                : undefined;

          if (ruleOp === "delete" || data.delete === true) {
            if (!ruleId) return { error: "rule id is required" };
            if (hasLocalBridgeConfig()) {
              try {
                return await bridgeInboundSyncDeleteRule(ruleId);
              } catch {
                // Fall back to local orchestrator below
              }
            }
            clearInboundSyncCache();
            const orchestrator = new InboundSyncOrchestrator();
            const deleted = orchestrator.deleteRule(ruleId);
            return { ...deleted, rules: orchestrator.listRules() };
          }

          if (
            ruleOp === "config" ||
            typeof data.globalEnabled === "boolean" ||
            typeof data.passiveBrowserCaptureEnabled === "boolean"
          ) {
            const cfgPayload = {
              ...(typeof data.globalEnabled === "boolean" ? { globalEnabled: data.globalEnabled } : {}),
              ...(typeof data.passiveBrowserCaptureEnabled === "boolean"
                ? { passiveBrowserCaptureEnabled: data.passiveBrowserCaptureEnabled }
                : {}),
              ...(typeof data.sourceKind === "string" && data.sourceKind.trim()
                ? { sourceKind: data.sourceKind.trim() }
                : {}),
              ...(typeof data.enabled === "boolean" ? { enabled: data.enabled } : {}),
              ...(typeof data.folderPath === "string" ? { folderPath: data.folderPath } : {}),
              ...(typeof data.feedUrl === "string" ? { feedUrl: data.feedUrl } : {}),
              ...(typeof data.channelId === "string" ? { channelId: data.channelId } : {}),
              ...(typeof data.blueskyActor === "string" ? { blueskyActor: data.blueskyActor } : {}),
              ...(typeof data.ownerWxid === "string" ? { ownerWxid: data.ownerWxid } : {}),
              ...(typeof data.decryptedVaultDir === "string" ? { decryptedVaultDir: data.decryptedVaultDir } : {}),
              ...(typeof data.wechatMpAccountId === "string" ? { wechatMpAccountId: data.wechatMpAccountId } : {}),
              ...(typeof data.wecomCreator === "string" ? { wecomCreator: data.wecomCreator } : {}),
              ...(data.wecomFilterType === 0 || data.wecomFilterType === 1 || data.wecomFilterType === 2
                ? { wecomFilterType: data.wecomFilterType as 0 | 1 | 2 }
                : {}),
              ...(typeof data.pollIntervalMinutes === "number"
                ? { pollIntervalMinutes: data.pollIntervalMinutes }
                : {}),
              ...(typeof data.name === "string" ? { name: data.name } : {}),
              ...(Array.isArray(data.targetPlatforms)
                ? { targetPlatforms: data.targetPlatforms.map((p: unknown) => String(p)).filter(Boolean) }
                : {}),
            };
            if (hasLocalBridgeConfig()) {
              try {
                return await bridgeInboundSyncConfig(cfgPayload);
              } catch {
                // Fall back to local orchestrator below
              }
            }
            return applyLocalInboundSyncConfig(cfgPayload);
          }

          if (
            ruleOp === "upsert" ||
            ruleOp === "save" ||
            (data.rule && typeof data.rule === "object" && !Array.isArray(data.rule)) ||
            Boolean(ruleId) ||
            typeof data.name === "string" ||
            Array.isArray(data.targetPlatforms)
          ) {
            const baseRule =
              data.rule && typeof data.rule === "object" && !Array.isArray(data.rule)
                ? (data.rule as Record<string, unknown>)
                : data;
            const rulePayload: Record<string, unknown> = {
              ...baseRule,
              ...(ruleId ? { id: ruleId } : {}),
            };
            if (hasLocalBridgeConfig()) {
              try {
                return await bridgeInboundSyncSaveRule(rulePayload);
              } catch {
                // Fall back to local orchestrator below
              }
            }
            clearInboundSyncCache();
            const orchestrator = new InboundSyncOrchestrator();
            const rule = orchestrator.upsertRule(rulePayload as Partial<SyncRule> & { id?: string });
            return { rule, rules: orchestrator.listRules() };
          }

          if (hasLocalBridgeConfig()) {
            try {
              return await bridgeInboundSyncRules();
            } catch {
              // Fall back to local orchestrator below
            }
          }
          clearInboundSyncCache();
          const orchestrator = new InboundSyncOrchestrator();
          return { rules: orchestrator.listRules(), status: orchestrator.getStatus() };
        }

        if (op === "poll") {
          const pollPayload = {
            ...(typeof data.sourceKind === "string" && data.sourceKind.trim()
              ? { sourceKind: data.sourceKind.trim() }
              : {}),
            ...(typeof data.ruleId === "string" && data.ruleId.trim() ? { ruleId: data.ruleId.trim() } : {}),
          };
          return await bridgeInboundSyncPoll(pollPayload);
        }

        if (op === "inbox") {
          const statusParam = typeof data.status === "string" && data.status.trim() ? data.status.trim() : undefined;
          const sourceKindParam =
            typeof data.sourceKind === "string" && data.sourceKind.trim() ? data.sourceKind.trim() : undefined;
          const limit = typeof data.limit === "number" && Number.isFinite(data.limit) ? data.limit : undefined;
          if (hasLocalBridgeConfig()) {
            try {
              return await bridgeInboundSyncInbox({ status: statusParam, sourceKind: sourceKindParam, limit });
            } catch {
              // Fall back to local orchestrator below
            }
          }
          clearInboundSyncCache();
          const orchestrator = new InboundSyncOrchestrator();
          return {
            items: orchestrator.listInbox({
              ...(statusParam ? { status: statusParam as SyncInboxItemStatus } : {}),
              ...(sourceKindParam ? { sourceKind: sourceKindParam as InboundSourceKind } : {}),
              ...(limit !== undefined ? { limit } : {}),
            }),
          };
        }

        if (op === "capture") {
          const explicitVisibility =
            data.visibility !== undefined ? (sanitizeInboundVisibilityInput(data.visibility) ?? "unknown") : undefined;
          const capturePayload: Record<string, unknown> = {
            ...(typeof data.originPlatform === "string" ? { originPlatform: data.originPlatform } : {}),
            ...(typeof data.sourceKind === "string" ? { sourceKind: data.sourceKind } : {}),
            ...(typeof data.originNativeId === "string" ? { originNativeId: data.originNativeId } : {}),
            ...(typeof data.title === "string" ? { title: data.title } : {}),
            ...(typeof data.content === "string" ? { content: data.content } : {}),
            ...(explicitVisibility !== undefined ? { visibility: explicitVisibility } : {}),
            ...(Array.isArray(data.tags) ? { tags: data.tags } : {}),
            ...(Array.isArray(data.links) ? { links: data.links } : {}),
            ...(Array.isArray(data.imagePaths) ? { imagePaths: data.imagePaths } : {}),
            ...(Array.isArray(data.imageUrls) ? { imageUrls: data.imageUrls } : {}),
            ...(Array.isArray(data.imagesBase64) ? { imagesBase64: data.imagesBase64 } : {}),
            ...(typeof data.videoPath === "string" ? { videoPath: data.videoPath } : {}),
            ...(typeof data.sourceUrl === "string" ? { sourceUrl: data.sourceUrl } : {}),
            ...(typeof data.createdAt === "string" ? { createdAt: data.createdAt } : {}),
            ...(Array.isArray(data.targetPlatforms) ? { targetPlatforms: data.targetPlatforms } : {}),
            ...(typeof data.deliveryMode === "string" ? { deliveryMode: data.deliveryMode } : {}),
            ...(typeof data.verbatim === "boolean" ? { verbatim: data.verbatim } : {}),
            ...(typeof data.ruleId === "string" && data.ruleId.trim() ? { ruleId: data.ruleId.trim() } : {}),
            ...(typeof data.force === "boolean" ? { force: data.force } : {}),
            ...(typeof data.useAi === "boolean" ? { useAi: data.useAi } : {}),
          };
          if (hasLocalBridgeConfig()) {
            try {
              return await bridgeInboundSyncCapture(capturePayload);
            } catch {
              // Fall back to local orchestrator below
            }
          }
          return await captureInboundLocally(capturePayload);
        }

        if (op === "approve" || op === "digest" || op === "reject" || op === "cancel") {
          const id =
            typeof data.id === "string" && data.id.trim()
              ? data.id.trim()
              : typeof data.itemId === "string" && data.itemId.trim()
                ? data.itemId.trim()
                : "";
          if (!id) return { error: "id is required" };
          const note = typeof data.note === "string" ? data.note : undefined;
          const selectedPlatforms = Array.isArray(data.selectedPlatforms)
            ? data.selectedPlatforms.map((p: unknown) => String(p)).filter(Boolean)
            : undefined;
          const overrides =
            data.overrides && typeof data.overrides === "object" && !Array.isArray(data.overrides)
              ? (data.overrides as Record<string, { title?: string; content?: string; tags?: string[] }>)
              : undefined;

          if (hasLocalBridgeConfig()) {
            try {
              if (op === "approve") return await bridgeInboundSyncApprove(id, { selectedPlatforms, overrides, note });
              if (op === "digest") return await bridgeInboundSyncDigest(id, note ? { note } : undefined);
              if (op === "reject") return await bridgeInboundSyncReject(id, note ? { note } : undefined);
              return await bridgeInboundSyncCancel(id, note ? { note } : undefined);
            } catch {
              // Fall back to local orchestrator below
            }
          }
          clearInboundSyncCache();
          const orchestrator = new InboundSyncOrchestrator();
          if (op === "approve") {
            return await orchestrator.approveInboxItem(id, { selectedPlatforms, overrides, note });
          }
          if (op === "digest") return orchestrator.digestInboxItem(id, note);
          if (op === "reject") return { item: orchestrator.rejectInboxItem(id, note) };
          return { item: orchestrator.cancelGraceItem(id, note) };
        }

        return { error: `Unsupported inbound-auto-sync action: ${op}` };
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
  if (
    lower.includes("echosync") ||
    lower.includes("inbound-sync") ||
    lower.includes("inbound sync") ||
    lower.includes("源端同步") ||
    lower.includes("源端感知") ||
    lower.includes("自动同步") ||
    lower.includes("防回声") ||
    lower.includes("anti-echo") ||
    lower.includes("快捷指令") ||
    lower.includes("ios shortcut") ||
    lower.includes("同步收件箱") ||
    lower.includes("rss 同步") ||
    lower.includes("rss sync")
  )
    return "inbound-auto-sync";
  if (
    lower.includes("住宅 ip") ||
    lower.includes("住宅ip") ||
    lower.includes("residential") ||
    lower.includes("hybrid route") ||
    lower.includes("混合路由") ||
    lower.includes("cloud runner") ||
    lower.includes("channel c")
  )
    return "hybrid-cloud-residential-routing";
  if (
    lower.includes("素材") ||
    lower.includes("媒体库") ||
    lower.includes("material") ||
    lower.includes("media library")
  )
    return "material-and-media-library";
  if (
    lower.includes("人设") ||
    lower.includes("风格记忆") ||
    lower.includes("brand voice") ||
    lower.includes("style memory")
  )
    return "brand-voice-and-style-memory";
  if (
    lower.includes("改写") ||
    lower.includes("钩子") ||
    lower.includes("字幕") ||
    lower.includes("repurpose") ||
    lower.includes("subtitle") ||
    lower.includes("srt")
  )
    return "ai-repurpose-and-subtitles";
  if (lower.includes("日历") || lower.includes("改期") || lower.includes("calendar") || lower.includes("reschedule"))
    return "visual-calendar-and-reschedule";
  if (
    lower.includes("快照") ||
    lower.includes("令牌健康") ||
    lower.includes("token health") ||
    lower.includes("performance")
  )
    return "performance-analytics-and-official-health";
  if (lower.includes("分区") || lower.includes("画板") || lower.includes("platform option") || lower.includes("board"))
    return "dynamic-platform-options";
  if (lower.includes("evergreen") || lower.includes("常青") || lower.includes("分组") || lower.includes("group"))
    return "account-groups-and-evergreen";
  if (lower.includes("analytics") || lower.includes("统计") || lower.includes("release") || lower.includes("missing"))
    return "post-analytics-and-release-link";
  if (lower.includes("settings") || lower.includes("schema") || lower.includes("find-slot") || lower.includes("空槽"))
    return "platform-settings-discovery";
  if (lower.includes("官方 api") || lower.includes("official api") || lower.includes("oauth"))
    return "official-api-management";
  if (lower.includes("企微") || lower.includes("企业微信") || lower.includes("wecom") || lower.includes("朋友圈"))
    return "wecom-moments-publish";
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
