// PostPilot MCP Server
// 将 Chrome 扩展的发布能力暴露为 MCP 工具，供 AI Agent 调用

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  bridgeAccountGroups,
  bridgeAccounts,
  bridgeAnalyticsPlatform,
  bridgeAnalyticsPost,
  bridgeAnalyticsRefresh,
  bridgeAnalyticsSnapshots,
  bridgeAssignAccountGroup,
  bridgeBrandVoiceDeletePreset,
  bridgeBrandVoiceGet,
  bridgeBrandVoiceSavePreset,
  bridgeCalendarView,
  bridgeCapabilities,
  bridgeCloudRunnerStatus,
  bridgeDraft,
  bridgeDraftDelete,
  bridgeDraftRestore,
  bridgeDraftSave,
  bridgeDraftVersions,
  bridgeDrafts,
  bridgeEngineExecute,
  bridgeEvergreenCheck,
  bridgeEvergreenHistory,
  bridgeEvergreenRecord,
  bridgeInboundSyncApprove,
  bridgeInboundSyncAudit,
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
  bridgeInboundSyncStatus,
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
  bridgeOfficialApiSaveConfig,
  bridgeOpenAccountProfile,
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
  bridgeQueueReschedule,
  bridgeQueueResume,
  bridgeQueueSetMode,
  bridgeQueueStatus,
  bridgeQueueUpdate,
  bridgeQueueUpdatePublished,
  bridgeRateLimits,
  bridgeRecipes,
  bridgeRemoveConnectedAccount,
  bridgeResidentialSlotCreate,
  bridgeResidentialSlotsList,
  bridgeRoutingPreview,
  bridgeStyleMemoryAdd,
  bridgeStyleMemoryDelete,
  bridgeStyleMemoryDistill,
  bridgeStyleMemoryUpdate,
  bridgeSyncRecipes,
  bridgeTask,
  bridgeUpdateConnectedAccount,
  bridgeWeChatMpPublish,
  bridgeWeComMomentsDeleteConfig,
  bridgeWeComMomentsGetConfig,
  bridgeWeComMomentsListStaff,
  bridgeWeComMomentsPublish,
  bridgeWeComMomentsSaveConfig,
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
  checkEvergreenEligibility,
  createDynamicOptionValue,
  getDynamicOptionValues,
  getPlatformIntegrationSettings,
  listDynamicOptionSources,
  listEvergreenHistory,
  listPlatformIntegrationSettings,
  recordEvergreenDispatch,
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

function formatYamlScalar(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  const str = String(value);
  if (
    str === "" ||
    /^[\s#&*!|>'"%@`?,-]|[\s:]$|[:\n\r\t]|^(?:true|false|null|yes|no|on|off|~|\d+(?:\.\d+)?)$/i.test(str)
  ) {
    return JSON.stringify(str);
  }
  return str;
}

function toCompactYaml(value: unknown, indent = 0): string {
  const pad = "  ".repeat(indent);
  if (value === null || value === undefined || typeof value !== "object") {
    return formatYamlScalar(value);
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return value
      .map((item) => {
        if (item === null || item === undefined || typeof item !== "object") {
          return `${pad}- ${formatYamlScalar(item)}`;
        }
        const nested = toCompactYaml(item, indent + 1);
        const lines = nested.split("\n");
        const first = lines[0]?.trimStart() ?? "";
        const rest = lines.slice(1).join("\n");
        return rest ? `${pad}- ${first}\n${rest}` : `${pad}- ${first}`;
      })
      .join("\n");
  }
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return "{}";
  return entries
    .map(([k, v]) => {
      const safeKey = /^[A-Za-z0-9_.-]+$/.test(k) ? k : JSON.stringify(k);
      if (v === null || v === undefined || typeof v !== "object") {
        return `${pad}${safeKey}: ${formatYamlScalar(v)}`;
      }
      if (Array.isArray(v) && v.length === 0) return `${pad}${safeKey}: []`;
      if (!Array.isArray(v) && Object.keys(v as Record<string, unknown>).length === 0) return `${pad}${safeKey}: {}`;
      return `${pad}${safeKey}:\n${toCompactYaml(v, indent + 1)}`;
    })
    .join("\n");
}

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
const server = new Server({ name: "postpilot", version: SERVICE_VERSION }, { capabilities: { tools: {} } });

const TOOLS = [
  {
    name: "postpilot_list_platforms",
    description: "列出当前已配置的内容画像，不代表已接通真实发布",
    inputSchema: { type: "object" as const, properties: {} },
  },
  {
    name: "postpilot_adapt_content",
    description:
      "按平台画像、品牌人设与 90 天风格记忆执行多平台适配（已配置 LLM 时自动 AI 改写，未配置时无损降级为确定性规则适配，绝不报错未接通）。Side Effect: no.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object" as const,
      properties: {
        title: { type: "string", description: "母稿标题" },
        content: { type: "string", description: "母稿正文" },
        tags: { type: "array", items: { type: "string" }, description: "标签" },
        platforms: { type: "array", items: { type: "string" }, description: "目标平台 key 列表" },
        useAI: { type: "boolean", default: true, description: "是否优先使用 AI 适配（自动规则兜底）" },
        groupId: { type: "string", description: "可选：品牌分组 ID（自动匹配对应人设与风格记忆）" },
        voicePresetId: { type: "string", description: "可选：显式指定品牌人设 ID" },
        disableMemory: { type: "boolean", default: false, description: "可选：是否跳过 90 天风格记忆" },
        format: { type: "string", enum: ["json", "yaml"], default: "json", description: "输出格式（yaml 更省 token）" },
      },
      required: ["title", "content", "platforms"],
    },
  },
  {
    name: "postpilot_publish",
    description:
      "通过本机 bridge 在扩展中创建一次投递。返回 taskId；用 postpilot_task_status 查询结果。autoPublish 只对已验收渠道生效，其余会自动降级为只填充。",
    inputSchema: {
      type: "object" as const,
      properties: {
        contentType: { type: "string", enum: ["dynamic", "article", "video", "podcast"], default: "dynamic" },
        title: { type: "string" },
        content: { type: "string" },
        description: { type: "string", description: "可选：视频/图文简介" },
        tags: { type: "array", items: { type: "string" } },
        category: { type: "string", description: "可选：平台分区，如 知识 -> 商业财经" },
        original: { type: "boolean", description: "可选：是否声明自制/原创" },
        firstComment: {
          type: "string",
          description: "可选：主帖发布成功后自动发表的第一条评论 CTA（外链放评论区防降权）",
        },
        scheduledPublishTime: {
          oneOf: [{ type: "number" }, { type: "string" }],
          description: "可选：定时发布时间戳（毫秒）或 ISO 8601 字符串，如 2026-12-17T01:00:00+08:00",
        },
        videoPath: {
          type: "string",
          description: "可选：本地视频绝对路径或 file:// URL（PostPilot 自动安全流式投递）",
        },
        coverPath: { type: "string", description: "可选：本地封面绝对路径或 file:// URL" },
        verticalCoverPath: { type: "string", description: "可选：本地竖版封面绝对路径" },
        horizontalCoverPath: { type: "string", description: "可选：本地横版封面绝对路径" },
        imagePaths: { type: "array", items: { type: "string" }, description: "可选：本地配图绝对路径列表" },
        audioPath: { type: "string", description: "可选：本地音频绝对路径" },
        variants: {
          type: "object",
          additionalProperties: true,
          description: "可选：按平台 ID 定制标题/正文/标签/封面/视频/排期覆盖",
        },
        platforms: {
          type: "array",
          items: { type: "string" },
          description: "平台 ID，例如 DYNAMIC_X / VIDEO_KUAISHOU / VIDEO_BILIBILI / ARTICLE_WEIXIN",
        },
        accountId: { type: "string", description: "可选：指定已连接账号 ID（同平台多账号时使用）" },
        profileId: { type: "string", description: "可选：指定目标独立浏览器账号空间 ID（如 slot-2）" },
        autoPublish: { type: "boolean", default: false },
        sourceWindowId: { type: "integer", description: "可选：目标窗口 ID；省略时用最后聚焦窗口" },
        data: {
          type: "object",
          additionalProperties: true,
          description: "可选：完整 SyncData.data（支持本地路径 videoPath/coverPath、媒体、封面、排期等）",
        },
      },
      required: ["platforms"],
    },
  },
  {
    name: "postpilot_lint",
    description: "按已配置画像检查字数、标签、风险词与媒体数量；不检测完整图片尺寸/比例",
    inputSchema: {
      type: "object" as const,
      properties: {
        platform: { type: "string", description: "平台 key" },
        title: { type: "string" },
        content: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        imageCount: { type: "integer", minimum: 0, default: 0 },
        videoCount: { type: "integer", minimum: 0, default: 0 },
        audioCount: { type: "integer", minimum: 0, default: 0 },
        kind: { type: "string", enum: ["dynamic", "article", "video", "podcast"] },
      },
      required: ["platform", "title", "content"],
    },
  },
  {
    name: "postpilot_task_status",
    description: "读取本机发布任务台账（目标状态、是否需要人工核对、错误信息）。",
    inputSchema: {
      type: "object" as const,
      properties: {
        taskId: { type: "string", description: "postpilot_publish 返回的 taskId" },
      },
      required: ["taskId"],
    },
  },
  {
    name: "postpilot_auto_publish_matrix",
    description: "读取自动发布/填充验收矩阵：哪些入口已自动发布验收、哪些只验证了填充、哪些需要登录。",
    inputSchema: { type: "object" as const, properties: {} },
  },
  {
    name: "postpilot_check_accounts",
    description:
      "通过本机 bridge 读取所有已连接平台与各平台下的多个账号（含在线态、独立账号空间、品牌分组、主页与按号统计）。",
    inputSchema: {
      type: "object" as const,
      properties: {
        group: { type: "string", description: "可选：按客户/品牌分组 ID 或名称过滤" },
      },
    },
  },
  {
    name: "postpilot_connect_account",
    description: "为指定平台拉起独立隔离浏览器账号空间窗口，支持同平台连接第 2、第 N 个账号而不挤掉主账号登录态。",
    inputSchema: {
      type: "object" as const,
      properties: {
        platform: {
          type: "string",
          description: "平台 key，例如 bilibili / douyin / rednote / weixinchannel / youtube / x",
        },
        profileLabel: { type: "string", description: "可选：独立账号空间备注名，如「矩阵二号」「英文出海号」" },
        profileId: { type: "string", description: "可选：复用已有账号空间 ID" },
      },
      required: ["platform"],
    },
  },
  {
    name: "postpilot_update_account",
    description:
      "更新已连接账号配置：切换某平台的默认主号（isDefaultForPlatform）或重命名隔离浏览器账号空间标签（profileLabel）。",
    inputSchema: {
      type: "object" as const,
      properties: {
        accountId: { type: "string", description: "账号 ID（设为默认主号或定位其所属空间）" },
        profileId: { type: "string", description: "可选：要重命名的空间 ID" },
        profileLabel: { type: "string", description: "可选：新的空间备注名称（最多 40 字）" },
        isDefaultForPlatform: { type: "boolean", description: "传 true 将 accountId 设为该平台默认主号" },
      },
    },
  },
  {
    name: "postpilot_remove_account",
    description: "从本地多账号注册表中移除指定账号槽位。",
    inputSchema: {
      type: "object" as const,
      properties: {
        accountId: { type: "string", description: "由 postpilot_check_accounts 返回的账号 ID" },
      },
      required: ["accountId"],
    },
  },
  {
    name: "postpilot_get_profile",
    description: "获取平台画像（字数限制、标签数、调性等）",
    inputSchema: {
      type: "object" as const,
      properties: {
        platform: { type: "string", description: "平台 key" },
      },
      required: ["platform"],
    },
  },
  {
    name: "postpilot_save_draft",
    description: "新建或更新扩展内的草稿；更新时传 id 与 version 防止覆盖并发修改。",
    inputSchema: {
      type: "object" as const,
      properties: {
        id: { type: "string", description: "草稿 ID（新建时留空）" },
        version: { type: "number", description: "更新时的当前版本；不一致会返回 DRAFT_CONFLICT" },
        title: { type: "string" },
        content: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        contentType: { type: "string", enum: ["dynamic", "article", "video", "podcast"] },
        platforms: { type: "array", items: { type: "string" } },
        autoPublish: { type: "boolean" },
        firstComment: { type: "string", description: "可选：自动首评 CTA 文案" },
        variants: { type: "object", additionalProperties: true },
        draft: { type: "object", additionalProperties: true, description: "可选：完整 Draft 对象" },
      },
      required: ["title", "content"],
    },
  },
  {
    name: "postpilot_list_drafts",
    description: "列出扩展内的草稿摘要（不含版本快照）。",
    inputSchema: {
      type: "object" as const,
      properties: {
        status: { type: "string", description: "状态过滤: draft/adapted/linted/publishing/published/failed/archived" },
      },
    },
  },
  {
    name: "postpilot_get_draft",
    description: "读取扩展内的单个草稿。",
    inputSchema: {
      type: "object" as const,
      properties: {
        id: { type: "string", description: "草稿 ID" },
      },
      required: ["id"],
    },
  },
  {
    name: "postpilot_list_draft_versions",
    description: "列出草稿版本元数据（不返回版本快照）。",
    inputSchema: {
      type: "object" as const,
      properties: {
        id: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    name: "postpilot_restore_version",
    description: "把草稿恢复到指定版本（会生成一个新版本）。",
    inputSchema: {
      type: "object" as const,
      properties: {
        draftId: { type: "string" },
        version: { type: "number" },
      },
      required: ["draftId", "version"],
    },
  },
  {
    name: "postpilot_delete_draft",
    description: "删除草稿及其版本、媒体和投递记录；不可恢复。",
    inputSchema: {
      type: "object" as const,
      properties: {
        id: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    name: "postpilot_get_recipes",
    description: "读取当前经 Ed25519 验签的云端声明式 DOM Recipe 配方包与支持引擎列表。",
    inputSchema: { type: "object" as const, properties: {} },
  },
  {
    name: "postpilot_sync_recipes",
    description: "从云端拉取最新签名 JSON DOM Recipes，执行 Ed25519 签名与防回滚校验并热推至扩展。",
    inputSchema: {
      type: "object" as const,
      properties: {
        sourceUrl: { type: "string", description: "可选：自定义配方端点（默认云端 /v1/dom-recipes）" },
        allowSameVersion: { type: "boolean", default: true },
      },
    },
  },
  {
    name: "postpilot_dual_engine_publish",
    description: "调用 PostPilot v1.0 双引擎（biliup 协议直传或无焦点 CDP 授信注入）执行投递。",
    inputSchema: {
      type: "object" as const,
      properties: {
        engine: { type: "string", enum: ["biliup", "cdp"], description: "执行引擎类型" },
        params: { type: "object", additionalProperties: true, description: "引擎执行参数" },
      },
      required: ["engine", "params"],
    },
  },
  {
    name: "postpilot_schedule_queue",
    description:
      "将单条或多条视频/图文系列加入本机 24/7 自主排期队列（自动错峰、B站 7 槽位/快手日限额自动排队重试、知乎/微博到点直发、登录过期自动暂停等待恢复）。",
    inputSchema: {
      type: "object" as const,
      properties: {
        seriesId: { type: "string" },
        startAt: { oneOf: [{ type: "string" }, { type: "number" }] },
        intervalMinutes: { type: "number", default: 120 },
        platforms: { type: "array", items: { type: "string" } },
        autoPublish: { type: "boolean", default: true },
        items: { type: "array", items: { type: "object", additionalProperties: true } },
        title: { type: "string" },
        content: { type: "string" },
        videoPath: { type: "string" },
        coverPath: { type: "string" },
        firstComment: { type: "string", description: "可选：发布成功后自动发送的第一条评论 CTA（可含外链）" },
        comments: {
          type: "array",
          description: "可选：多条延迟评论/线程链 [{ content, mediaPaths?, delayMinutes? }]",
          items: { type: "object", additionalProperties: true },
        },
        commentDelayMinutes: { type: "number", description: "可选：评论链默认间隔分钟数" },
        settings: {
          type: "object",
          additionalProperties: true,
          description: "可选：平台专属设置（严格校验，拒绝非法字段或媒体不兼容组合）",
        },
        groupId: { type: "string", description: "可选：归属客户/品牌分组 ID" },
        scheduleMode: {
          type: "string",
          enum: ["schedule", "draft"],
          default: "schedule",
          description: "可选：入队为正式排期(schedule)或暂存草稿(draft)",
        },
        useOptimalWindow: {
          type: "boolean",
          description: "可选：按受众时区自动对齐各平台最佳发布时间窗口（CN: UTC+8，Global: EST）",
        },
        variants: { type: "object", additionalProperties: true },
      },
    },
  },
  {
    name: "postpilot_queue_status",
    description: "查看本机 24/7 自主排期队列状态、待发布数、草稿数、限额等待中、需人工登录恢复项及详细任务清单。",
    inputSchema: {
      type: "object" as const,
      properties: {
        status: { type: "string" },
        platform: { type: "string" },
        group: { type: "string", description: "可选：按客户/品牌分组过滤" },
        startDate: { type: "string", description: "可选：ISO 起始时间" },
        endDate: { type: "string", description: "可选：ISO 截止时间" },
      },
    },
  },
  {
    name: "postpilot_queue_resume",
    description: "在用户完成平台登录或验证码校验后，一键恢复已暂停或等待重试的自主排期任务。",
    inputSchema: {
      type: "object" as const,
      properties: {
        jobId: { type: "string" },
        platform: { type: "string" },
      },
    },
  },
  {
    name: "postpilot_update_queue_job",
    description:
      "修改在途自主排期任务的标题、文案、描述、标签、排期时间、目标账号或替换视频/封面路径（运行中与已完成任务不可修改）。",
    inputSchema: {
      type: "object" as const,
      properties: {
        jobId: { type: "string", description: "要修改的排期任务 ID" },
        title: { type: "string" },
        content: { type: "string" },
        description: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        category: { type: "string" },
        firstComment: { type: "string", description: "可选：更新自动首评 CTA 文案（传空字符串可清除）" },
        scheduledPublishTime: { type: ["string", "number"], description: "新的排期 ISO 时间或毫秒时间戳" },
        accountId: { type: "string" },
        accountName: { type: "string" },
        profileId: { type: "string" },
        videoPath: { type: "string" },
        coverPath: { type: "string" },
        verticalCoverPath: { type: "string" },
        horizontalCoverPath: { type: "string" },
      },
      required: ["jobId"],
    },
  },
  {
    name: "postpilot_heal_queue",
    description:
      "核验 Chrome 实时登录态后一键自愈所有已登录渠道的暂停、失败与上传超时顺延任务，未登录渠道自动保持安全挂起。",
    inputSchema: {
      type: "object" as const,
      properties: {
        intervalMinutes: { type: "number", description: "恢复后同平台错峰间隔分钟数，默认 60" },
      },
    },
  },
  {
    name: "postpilot_queue_cancel",
    description:
      "按单条 jobId，或按 platform / seriesId / status / jobIds 批量取消在途自主排期任务并回收无用暂存媒体。",
    inputSchema: {
      type: "object" as const,
      properties: {
        jobId: { type: "string" },
        jobIds: { type: "array", items: { type: "string" } },
        platform: { type: "string" },
        seriesId: { type: "string" },
        status: {
          type: "string",
          enum: ["pending", "waiting_quota_window", "paused_human_action", "failed", "all_active"],
        },
      },
    },
  },
  {
    name: "postpilot_purge_queue_history",
    description:
      "硬删除已完成或已取消（及可选失败）的历史队列记录，并自动清理不再被引用的暂存媒体副本；不会删除在途活跃任务。",
    inputSchema: {
      type: "object" as const,
      properties: {
        statuses: {
          type: "array",
          items: { type: "string", enum: ["completed", "cancelled", "failed"] },
          description: "默认 ['completed', 'cancelled']",
        },
        platform: { type: "string" },
        seriesId: { type: "string" },
        jobId: { type: "string" },
      },
    },
  },
  {
    name: "postpilot_rate_limits",
    description: "查询 15 大平台发布频率与单账号 24 小时防限流安全上限策略（每平台每小时 1 条并行 + 单日安全上限）。",
    inputSchema: { type: "object" as const, properties: {} },
  },
  {
    name: "postpilot_rebalance_queue",
    description: "按各平台每小时 1 条公平轮转与 24 小时防限流安全上限重新排布当前在途自主队列。",
    inputSchema: {
      type: "object" as const,
      properties: {
        intervalMinutes: { type: "number", description: "同平台相邻槽位最小间隔分钟数，默认 60" },
      },
    },
  },
  {
    name: "postpilot_wechat_mp_publish",
    description: "通过微信公众号官方 API（直连或云端固定 IP 代理）自动投递草稿或免扫码发表（freepublish/submit）。",
    inputSchema: {
      type: "object" as const,
      properties: {
        title: { type: "string" },
        contentHtml: { type: "string" },
        author: { type: "string" },
        digest: { type: "string" },
        coverPath: { type: "string" },
        coverImageUrl: { type: "string" },
        coverThumbMediaId: { type: "string" },
        publishMode: { type: "string", enum: ["freepublish", "draft_only"] },
      },
      required: ["title", "contentHtml"],
    },
  },
  {
    name: "postpilot_wecom_moments_config",
    description:
      "读取、保存或删除企业微信官方「客户朋友圈」连接配置（支持 direct / proxy / ssh_bridge 三模式；0600 存储，绝不回显 Secret）。Side Effect: yes.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["get", "save", "delete", "staff"], default: "get" },
        mode: { type: "string", enum: ["direct", "proxy", "ssh_bridge"] },
        label: { type: "string" },
        corpId: { type: "string" },
        customerContactSecret: { type: "string" },
        proxyBaseUrl: { type: "string" },
        proxyToken: { type: "string" },
        sshHost: { type: "string" },
        publisherScriptPath: { type: "string" },
        defaultSenderMode: { type: "string", enum: ["all", "list"] },
        defaultUserList: { type: "array", items: { type: "string" } },
      },
    },
  },
  {
    name: "postpilot_wecom_moments_publish",
    description:
      "通过企业微信官方 API 推送图文/短视频到全部或指定已开通客户联系的员工企业微信客户朋友圈（支持 dryRun 预览）。Side Effect: yes.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: "object" as const,
      properties: {
        text: { type: "string", description: "朋友圈文案（<=2000 字，禁止明文手机号）" },
        senderMode: { type: "string", enum: ["all", "list"], default: "all" },
        userList: { type: "array", items: { type: "string" } },
        mediaType: { type: "string", enum: ["video", "image", "text"], default: "video" },
        videoPath: { type: "string" },
        imagePaths: { type: "array", items: { type: "string" } },
        dryRun: { type: "boolean", default: false },
      },
      required: ["text"],
    },
  },
  {
    name: "postpilot_official_api_config",
    description:
      "读取、保存或删除 8 大海外官方 API（YouTube / LinkedIn / X / TikTok / Instagram / Threads / Pinterest / Facebook）本地凭据（0600 存储，绝不回显明文；受限时自动回退本地浏览器）。Side Effect: yes.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["get", "save", "delete"], default: "get" },
        id: { type: "string", description: "可选：连接器 ID" },
        provider: {
          type: "string",
          enum: ["youtube", "linkedin", "x", "tiktok", "instagram", "threads", "pinterest", "facebook"],
          description: "官方 API 平台",
        },
        label: { type: "string" },
        enabled: { type: "boolean", default: true },
        fallbackToBrowser: { type: "boolean", default: true },
        clientId: { type: "string" },
        clientSecret: { type: "string" },
        accessToken: { type: "string" },
        refreshToken: { type: "string" },
        authorUrn: { type: "string", description: "可选：LinkedIn urn:li:person:... 或 urn:li:organization:..." },
        openId: { type: "string", description: "可选：TikTok open_id" },
        igUserId: { type: "string", description: "可选：Instagram Business/Creator User ID" },
        threadsUserId: { type: "string", description: "可选：Threads User ID" },
        pageId: { type: "string", description: "可选：Facebook Page ID" },
        defaultBoardId: { type: "string", description: "可选：Pinterest 默认 Board ID" },
        privacyStatus: { type: "string", enum: ["public", "unlisted", "private"] },
        verify: { type: "boolean", default: true },
      },
    },
  },
  {
    name: "postpilot_post_comment",
    description:
      "在已发布的帖子/视频下自动追加第一条评论 CTA（优先走官方 API，未配置或受限时自动使用本地登录浏览器）。",
    inputSchema: {
      type: "object" as const,
      properties: {
        platform: {
          type: "string",
          description: "平台 ID，如 VIDEO_YOUTUBE / DYNAMIC_X / DYNAMIC_LINKEDIN / VIDEO_BILIBILI",
        },
        url: { type: "string", description: "帖子或视频公开链接" },
        remoteId: { type: "string", description: "可选：官方 API 返回的远端 ID（视频 ID / Tweet ID / URN）" },
        comment: { type: "string", description: "第一条评论正文" },
        accountId: { type: "string" },
        profileId: { type: "string" },
      },
      required: ["platform", "comment"],
    },
  },
  {
    name: "postpilot_platform_settings",
    description:
      "发现指定平台或账号的动态配置 Schema、字数与媒体硬规则、防坑指南及可调用本地发现工具（发布前先查再配，杜绝静默丢弃）。",
    inputSchema: {
      type: "object" as const,
      properties: {
        id: {
          type: "string",
          description: "可选：平台 ID（如 VIDEO_TIKTOK / VIDEO_WEIXINCHANNEL）或已连接账号 ID；留空返回全平台 Schema",
        },
      },
    },
  },
  {
    name: "postpilot_platform_trigger",
    description:
      "触发平台发现工具（如 getRateLimits / getNextFreeSlot / getCategories / sanitizeShortTitle / checkEvergreen）。",
    inputSchema: {
      type: "object" as const,
      properties: {
        id: { type: "string", description: "平台 ID 或已连接账号 ID" },
        method: { type: "string", description: "工具方法名" },
        data: { type: "object", additionalProperties: true, description: "可选：传给工具的 JSON 参数" },
      },
      required: ["id", "method"],
    },
  },
  {
    name: "postpilot_account_groups",
    description: "管理多品牌/代运营客户分组（list 列出分组；assign 将账号绑定或解绑到指定分组）。",
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["list", "assign"], default: "list" },
        accountId: { type: "string", description: "action=assign 时必填：账号 ID" },
        groupId: { type: ["string", "null"], description: "分组 ID；传 null 或空串可移除分组" },
        groupName: { type: "string", description: "可选：分组展示名称" },
      },
    },
  },
  {
    name: "postpilot_queue_set_mode",
    description: "在未发布任务上原子切换 draft（草稿暂存，暂停调度）与 schedule（正式排期入队），不丢失已暂存媒体。",
    inputSchema: {
      type: "object" as const,
      properties: {
        jobId: { type: "string", description: "队列任务 ID" },
        status: { type: "string", enum: ["draft", "schedule"], description: "目标状态" },
      },
      required: ["jobId", "status"],
    },
  },
  {
    name: "postpilot_queue_patch_settings",
    description:
      "对未发布任务局部合并平台专属 settings（自动剥离 __type，显式拒绝非法字段/媒体冲突），或替换未发布任务附件（mediaPaths）及查询下一可用空槽（findSlot）。",
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["settings", "attachments", "find_slot"], default: "settings" },
        jobId: { type: "string", description: "action=settings|attachments 时必填" },
        settings: { type: "object", additionalProperties: true, description: "局部更新的平台设置" },
        mediaPaths: { type: "array", items: { type: "string" }, description: "替换主帖附件的本地路径列表" },
        platform: { type: "string", description: "action=find_slot 时必填" },
        accountId: { type: "string" },
        intervalMinutes: { type: "number" },
        optimal: { type: "boolean", description: "action=find_slot 时可选：是否对齐该平台黄金发布窗口" },
        contentType: { type: "string", description: "action=find_slot 时可选：video | article | dynamic" },
      },
    },
  },
  {
    name: "postpilot_reconcile_release",
    description:
      "查询缺失远端发布 ID/直链的已完成任务（action=missing），或将外部发布 ID/公开链接补挂回任务并自动重武装待发引流评论（action=connect）。",
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["missing", "connect"], default: "missing" },
        jobId: { type: "string" },
        releaseId: { type: "string", description: "action=connect 时必填：平台内容 ID" },
        url: { type: "string", description: "可选：帖子公开直链" },
      },
    },
  },
  {
    name: "postpilot_analytics",
    description:
      "查询平台或单帖本地交付统计与 24h 配额余量；若已完成单帖缺少 releaseId/直链，将明确返回 { missing: true } 提示补挂。",
    inputSchema: {
      type: "object" as const,
      properties: {
        scope: { type: "string", enum: ["platform", "post"], default: "platform" },
        id: { type: "string", description: "platform 名称/账号 ID 或单帖 jobId" },
        days: { type: "number", default: 7 },
      },
      required: ["id"],
    },
  },
  {
    name: "postpilot_evergreen_guard",
    description:
      "常青内容 30 天防刷屏循环台账：检查某篇内容在指定平台是否已过冷却期（check）、登记一次已发记录（record）或查看历史（history）。Side Effect: yes.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["check", "record", "history"], default: "check" },
        contentKey: { type: "string", description: "内容唯一标识（如文章 slug 或视频 ID）" },
        platform: { type: "string", description: "平台 ID 或 key" },
        minCooldownDays: { type: "number", default: 30 },
        jobId: { type: "string" },
        url: { type: "string" },
        title: { type: "string" },
      },
    },
  },
  {
    name: "postpilot_materials",
    description:
      "管理可复用发布素材草稿包（list / save / delete / archive / pick_optimal / record_use），支持最少使用优先智能挑选与达上限自动归档。Side Effect: yes.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: "object" as const,
      properties: {
        action: {
          type: "string",
          enum: ["list", "save", "delete", "archive", "pick_optimal", "record_use"],
          default: "list",
        },
        id: { type: "string", description: "素材包 ID" },
        groupId: { type: "string" },
        title: { type: "string" },
        content: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        contentType: { type: "string", enum: ["dynamic", "article", "video", "podcast"] },
        mediaIds: { type: "array", items: { type: "string" } },
        mediaPaths: { type: "array", items: { type: "string" } },
        coverPath: { type: "string" },
        targetPlatforms: { type: "array", items: { type: "string" } },
        platform: { type: "string", description: "pick_optimal 或 list 过滤目标平台" },
        firstComment: { type: "string" },
        maxUseCount: { type: "integer", minimum: 0 },
        status: { type: "string", enum: ["active", "archived"] },
        excludeMaterialIds: { type: "array", items: { type: "string" } },
        format: { type: "string", enum: ["json", "yaml"], default: "json" },
      },
    },
  },
  {
    name: "postpilot_media_library",
    description:
      "管理本地可复用图片/视频/音频媒体库（list / add / update / delete / transfer），支持 SHA-256 去重、APFS CoW 暂存与视频 2 秒自动抽帧封面。Side Effect: yes.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["list", "add", "update", "delete", "transfer"], default: "list" },
        id: { type: "string" },
        assetIds: { type: "array", items: { type: "string" } },
        filePath: { type: "string", description: "action=add 时本地绝对路径" },
        groupId: { type: "string" },
        targetGroupId: { type: "string", description: "action=transfer 目标分组 ID" },
        mode: { type: "string", enum: ["move", "copy"], default: "move" },
        kind: { type: "string", enum: ["image", "video", "audio"] },
        title: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        favorite: { type: "boolean" },
        search: { type: "string" },
        format: { type: "string", enum: ["json", "yaml"], default: "json" },
      },
    },
  },
  {
    name: "postpilot_brand_voice",
    description:
      "管理按品牌分组隔离的品牌人设模板与可编辑 90 天风格记忆（get / save_preset / delete_preset / add_rule / toggle_rule / delete_rule / distill），自动剥离临时促销价与日期。Side Effect: yes.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: "object" as const,
      properties: {
        action: {
          type: "string",
          enum: ["get", "save_preset", "delete_preset", "add_rule", "toggle_rule", "delete_rule", "distill"],
          default: "get",
        },
        id: { type: "string" },
        groupId: { type: "string" },
        name: { type: "string" },
        persona: { type: "string" },
        tone: { type: "string" },
        audience: { type: "string" },
        forbiddenWords: { type: "array", items: { type: "string" } },
        defaultCta: { type: "string" },
        defaultSignature: { type: "string" },
        defaultFirstComment: { type: "string" },
        hookTemplates: { type: "array", items: { type: "string" } },
        category: { type: "string", enum: ["tone", "structure", "visual", "cta", "formatting"] },
        rule: { type: "string", description: "<= 120 字风格规则" },
        enabled: { type: "boolean" },
        samples: { type: "array", items: { type: "object", additionalProperties: true } },
        format: { type: "string", enum: ["json", "yaml"], default: "json" },
      },
    },
  },
  {
    name: "postpilot_repurpose",
    description:
      "AI 一稿多发改写、钩子生成、多语翻译与内容企划（adapt / repurpose / hooks / translate / plan_draft），自动注入品牌人设与最严交集限制，并严格解耦视觉封面提示词与正文文案提示词。Side Effect: no.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object" as const,
      properties: {
        mode: {
          type: "string",
          enum: ["adapt", "repurpose", "hooks", "translate", "plan_draft"],
          default: "repurpose",
        },
        title: { type: "string" },
        content: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        platforms: { type: "array", items: { type: "string" } },
        kind: { type: "string", enum: ["dynamic", "article", "video", "podcast"] },
        targetLang: { type: "string", enum: ["zh", "en"] },
        groupId: { type: "string" },
        voicePresetId: { type: "string" },
        disableMemory: { type: "boolean", default: false },
        rawPrompt: { type: "string" },
        coverAspectRatio: { type: "string", default: "16:9" },
        coverTier: { type: "string", enum: ["1K", "2K", "4K"], default: "1K" },
        mediaMeta: { type: "object", additionalProperties: true },
        sourceUrl: { type: "string", description: "可选：plan_draft 参考来源 URL（自动提取结构化企划与首评链接）" },
        mediaPath: {
          type: "string",
          description: "可选：plan_draft 本地音视频/图片路径（自动读取元数据与 2 秒缩略图）",
        },
        extractThumbnail: {
          type: "boolean",
          default: true,
          description: "可选：plan_draft 是否尝试用 ffmpeg 抽取 2 秒封面图",
        },
        hookCount: { type: "integer", minimum: 1, maximum: 10 },
        format: { type: "string", enum: ["json", "yaml"], default: "json" },
      },
      required: ["content"],
    },
  },
  {
    name: "postpilot_subtitles",
    description:
      "从本地音视频安全提取单声道 AAC 并生成标准 SRT 字幕（未安装 ffmpeg 或未配置多模态 LLM 时返回诚实结构化原因）。Side Effect: yes.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object" as const,
      properties: {
        mediaPath: { type: "string", description: "本地视频或音频文件路径" },
        language: { type: "string" },
        outputSrtPath: { type: "string", description: "可选：保存 .srt 文件的本地路径" },
        format: { type: "string", enum: ["json", "yaml"], default: "json" },
      },
      required: ["mediaPath"],
    },
  },
  {
    name: "postpilot_effective_limits",
    description:
      "计算多平台联合发布的最严交集限制（titleMax / bodyMax / tagMax / imageMax / videoMaxSec / limitedBy）及不兼容渠道修复建议。Side Effect: no.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object" as const,
      properties: {
        platforms: { type: "array", items: { type: "string" } },
        mediaMeta: {
          type: "object",
          properties: {
            count: { type: "integer", minimum: 0 },
            isVideo: { type: "boolean" },
            aspectRatio: { type: "number" },
            durationSec: { type: "number" },
          },
        },
        format: { type: "string", enum: ["json", "yaml"], default: "json" },
      },
      required: ["platforms"],
    },
  },
  {
    name: "postpilot_calendar",
    description:
      "构建可视化发布日历（月视图 / 2 小时槽周视图），叠加洁净室天文二十四节气与 2025–2027 国内外创作者营销节点。Side Effect: no.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object" as const,
      properties: {
        startDate: { type: "string", description: "YYYY-MM-DD" },
        endDate: { type: "string", description: "YYYY-MM-DD" },
        view: { type: "string", enum: ["month", "week"], default: "month" },
        groupId: { type: "string" },
        platform: { type: "string" },
        timezoneOffsetMinutes: { type: "integer" },
        format: { type: "string", enum: ["json", "yaml"], default: "json" },
      },
    },
  },
  {
    name: "postpilot_reschedule_job",
    description:
      "拖拽式安全改期未发布队列任务（自动拦截过去时间与平台原生定时前置窗口，可选保留原时刻 HH:mm）。Side Effect: yes.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object" as const,
      properties: {
        jobId: { type: "string" },
        scheduledAt: {
          oneOf: [{ type: "string" }, { type: "number" }],
          description: "新发布时间（ISO 8601 或毫秒时间戳）",
        },
        preserveTimeOfDay: { type: "boolean", default: false },
        format: { type: "string", enum: ["json", "yaml"], default: "json" },
      },
      required: ["jobId", "scheduledAt"],
    },
  },
  {
    name: "postpilot_update_published",
    description:
      "对已发布的 YouTube / Pinterest 作品通过官方 API 执行发后元数据更新（标题/正文/标签/隐私状态/链接/画板），不支持平台返回明确说明。Side Effect: yes.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object" as const,
      properties: {
        jobId: { type: "string" },
        title: { type: "string" },
        content: { type: "string" },
        description: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        categoryId: { type: "string" },
        privacyStatus: { type: "string", enum: ["public", "unlisted", "private"] },
        boardId: { type: "string" },
        link: { type: "string" },
        altText: { type: "string" },
        format: { type: "string", enum: ["json", "yaml"], default: "json" },
      },
      required: ["jobId"],
    },
  },
  {
    name: "postpilot_performance_analytics",
    description:
      "查询账号与作品时序效果快照与增量趋势（3 小时读缓存），或触发防并发重复且带 1 小时冷却保护的官方指标刷新。Side Effect: yes.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["snapshots", "refresh"], default: "snapshots" },
        platform: { type: "string" },
        accountId: { type: "string" },
        workId: { type: "string" },
        jobId: { type: "string" },
        groupId: { type: "string" },
        days: { type: "number", default: 30 },
        force: { type: "boolean", default: false },
        format: { type: "string", enum: ["json", "yaml"], default: "json" },
      },
    },
  },
  {
    name: "postpilot_official_api_health",
    description:
      "主动巡检 8 大海外官方 API 令牌健康状态（10 分钟临期预刷新 + 401 单次重试诊断），零明文密钥回显。Side Effect: no.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object" as const,
      properties: {
        provider: {
          type: "string",
          enum: ["youtube", "linkedin", "x", "tiktok", "instagram", "threads", "pinterest", "facebook"],
        },
        accountId: { type: "string" },
        probeRemote: { type: "boolean", default: false },
        format: { type: "string", enum: ["json", "yaml"], default: "json" },
      },
    },
  },
  {
    name: "postpilot_platform_options",
    description:
      "查询或动态创建平台选项源（B 站分区树 tid / YouTube 可选分类 / Pinterest 画板 / Threads 地点搜索）。Side Effect: yes.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["sources", "values", "create"], default: "sources" },
        platform: { type: "string" },
        source: { type: "string", description: "选项源名称，如 partitions / categories / boards / locations" },
        query: { type: "string" },
        regionCode: { type: "string" },
        accountId: { type: "string" },
        live: { type: "boolean", default: false },
        payload: {
          type: "object",
          additionalProperties: true,
          description: "action=create 时传入参数，如 {name, privacy}",
        },
        format: { type: "string", enum: ["json", "yaml"], default: "json" },
      },
      required: ["platform"],
    },
  },
  {
    name: "postpilot_hybrid_route_preview",
    description:
      "预览三层混合发布执行路由（Channel A 官方云端 API / Channel B 本机浏览器拉取器 / Channel C 24/7 云端静态住宅 IP 容器），含 LinkedIn 防封锁拦截、X 外链省 $0.20/条策略与离线自动切换。Side Effect: no.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object" as const,
      properties: {
        platform: {
          type: "string",
          description: "目标平台 ID 或核心渠道名，如 VIDEO_REDNOTE / DYNAMIC_X / DYNAMIC_LINKEDIN / reddit",
        },
        title: { type: "string" },
        content: { type: "string" },
        description: { type: "string" },
        firstComment: { type: "string" },
        scheduledAt: { type: "string", description: "可选：ISO 8601 排期时间" },
        executionPreference: {
          type: "string",
          enum: ["auto", "local_extension", "cloud_residential", "official_api"],
          default: "auto",
          description: "执行层偏好",
        },
        xUrlMode: {
          type: "string",
          enum: ["auto", "route_browser", "strip_to_first_comment"],
          default: "auto",
        },
        hasActiveResidentialSlot: { type: "boolean", description: "是否已开通 24/7 静态住宅 IP 容器槽位" },
        localExtensionOnline: { type: "boolean", description: "可选：本机扩展是否在线（省略时自动探测）" },
        officialApiConfigured: { type: "boolean" },
        wechatMpConfigured: { type: "boolean" },
        useCloud: { type: "boolean", default: false, description: "可选：同时请求 cast.pulseagent.io 云端路由预览" },
        format: { type: "string", enum: ["json", "yaml"], default: "json" },
      },
      required: ["platform"],
    },
  },
  {
    name: "postpilot_cloud_runner_status",
    description:
      "查询本机云端混合控制面（cast.pulseagent.io）配对状态、Channel B 本地拉取守护运行态与在线扩展状态（永不回显明文密钥）。Side Effect: no.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object" as const,
      properties: {
        format: { type: "string", enum: ["json", "yaml"], default: "json" },
      },
    },
  },
  {
    name: "postpilot_cloud_residential_slots",
    description:
      "查询或开通 Channel C 24/7 云端静态住宅 IP 容器槽位（cast.pulseagent.io），支持 CN 6 + Reddit + Substack + X 外链免税发布，严格拦截 LinkedIn DOM 且零明文代理密码回显。Side Effect: yes.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["list", "provision"], default: "list" },
        channel: {
          type: "string",
          description:
            "渠道名（如 rednote / weixinchannel / douyin / bilibili / reddit / substack / x；禁止 linkedin）",
        },
        status: { type: "string", description: "action=list 可选状态过滤" },
        accountLabel: { type: "string", description: "action=provision 账号备注名" },
        region: { type: "string", enum: ["us", "cn", "eu", "sg", "jp"], description: "静态住宅 IP 区域" },
        proxyProvider: {
          type: "string",
          enum: ["brightdata_isp", "byo_static", "managed_pool"],
          description: "代理提供商",
        },
        proxyHost: { type: "string" },
        proxyPort: { type: "integer" },
        proxyUsername: { type: "string" },
        proxyPassword: { type: "string" },
        format: { type: "string", enum: ["json", "yaml"], default: "json" },
      },
    },
  },
  {
    name: "postpilot_inbound_sync_status",
    description:
      "查询 EchoSync 源端感知与跨平台自动同步状态、统计计数、源状态、规则列表及 iOS 快捷指令配置蓝图（离线自动回退本地存储）。Side Effect: no.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object" as const,
      properties: {
        includeInbox: { type: "boolean", default: false, description: "是否附带收件箱条目列表" },
        inboxStatus: {
          type: "string",
          enum: ["pending_review", "grace_waiting", "queued", "digested", "rejected", "cancelled", "suppressed"],
          description: "可选：按收件箱条目状态过滤",
        },
        sourceKind: { type: "string", description: "可选：按源类型过滤收件箱" },
        includeAudit: { type: "boolean", default: false, description: "是否附带最近审计日志" },
        limit: { type: "integer", description: "可选：收件箱/审计日志返回上限" },
        format: { type: "string", enum: ["json", "yaml"], default: "json" },
      },
    },
  },
  {
    name: "postpilot_inbound_sync_rules",
    description:
      "查看或管理 EchoSync 源端自动同步总开关（globalEnabled / passiveBrowserCaptureEnabled）、源配置与同步规则（list / upsert / delete / config；离线自动回退本地存储）。Side Effect: yes.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object" as const,
      properties: {
        action: {
          type: "string",
          enum: ["list", "upsert", "delete", "config"],
          default: "list",
          description: "list=列出规则；upsert=新增或更新规则；delete=删除规则；config=修改全局开关或源端配置",
        },
        id: { type: "string", description: "规则 ID（upsert 更新或 delete 删除时使用）" },
        ruleId: { type: "string", description: "id 别名" },
        rule: { type: "object", description: "upsert 时可传入规则对象（也可直接在顶层传参）" },
        globalEnabled: { type: "boolean", description: "全局源端同步总开关（fail-closed 默认关闭）" },
        passiveBrowserCaptureEnabled: { type: "boolean", description: "浏览器被动捕获总开关（默认关闭）" },
        name: { type: "string", description: "规则名称" },
        enabled: { type: "boolean", description: "是否启用该规则" },
        sourceKind: {
          type: "string",
          description:
            "源类型（wechat_moments / wecom_moments / wechat_mp / rss_feed / youtube_rss / substack_rss / bluesky / threads_api / browser_passive / webhook_push / local_folder）",
        },
        sourcePlatform: { type: "string", description: "可选：限定来源平台标识" },
        sourceConfig: { type: "object", description: "可选：源配置对象（feedUrl/folderPath/channelId 等）" },
        targetPlatforms: { type: "array", items: { type: "string" }, description: "目标同步平台数组" },
        deliveryMode: { type: "string", enum: ["inbox_review", "grace_auto", "tag_triggered"] },
        triggerTags: { type: "array", items: { type: "string" } },
        stripTriggerTags: { type: "boolean" },
        verbatimTags: { type: "array", items: { type: "string" } },
        verbatimDefault: { type: "boolean" },
        graceWindowMinutes: { type: "number" },
        minGapMinutes: { type: "number" },
        digestPlatforms: { type: "array", items: { type: "string" } },
        draftOnlyPlatforms: { type: "array", items: { type: "string" } },
        excludeKeywords: { type: "array", items: { type: "string" } },
        brandVoiceGroupId: { type: "string" },
        allowMediaPassThrough: { type: "boolean" },
        folderPath: { type: "string" },
        feedUrl: { type: "string" },
        channelId: { type: "string" },
        blueskyActor: { type: "string" },
        ownerWxid: { type: "string" },
        decryptedVaultDir: { type: "string" },
        wechatMpAccountId: { type: "string" },
        wecomCreator: { type: "string" },
        wecomFilterType: { type: "integer", enum: [0, 1, 2] },
        pollIntervalMinutes: { type: "number" },
        format: { type: "string", enum: ["json", "yaml"], default: "json" },
      },
    },
  },
  {
    name: "postpilot_inbound_sync_capture",
    description:
      "捕获随手发内容并经 Fail-Closed 隐私/PII 门禁与 3 层防回声防火墙进入三通道编排（action=capture，离线自动回退本地编排器），或立即轮询已启用外部源（action=poll，经本机 Bridge）。Side Effect: yes.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: "object" as const,
      properties: {
        action: {
          type: "string",
          enum: ["capture", "poll"],
          default: "capture",
          description: "capture=捕获单条内容进入同步编排；poll=触发已启用源轮询",
        },
        sourceKind: { type: "string", description: "源类型（capture 默认 webhook_push；poll 可按源类型过滤）" },
        ruleId: { type: "string", description: "可选：指定同步规则 ID" },
        originPlatform: { type: "string", description: "来源平台（如 wechat_moments / WEBHOOK_PUSH）" },
        originNativeId: { type: "string", description: "来源原生帖子 ID（用于防回声与去重）" },
        title: { type: "string", description: "可选：标题" },
        content: { type: "string", description: "正文内容（capture 时与媒体至少提供一项）" },
        visibility: {
          type: "string",
          enum: ["public", "private", "group_restricted", "unknown"],
          description: "可见性（Fail-Closed 门禁仅允许 public）",
        },
        tags: { type: "array", items: { type: "string" } },
        links: { type: "array", items: { type: "string" } },
        imagePaths: { type: "array", items: { type: "string" } },
        imageUrls: { type: "array", items: { type: "string" } },
        videoPath: { type: "string" },
        sourceUrl: { type: "string" },
        createdAt: { type: "string" },
        targetPlatforms: { type: "array", items: { type: "string" }, description: "可选：临时覆盖目标平台" },
        deliveryMode: {
          type: "string",
          enum: ["inbox_review", "grace_auto", "tag_triggered"],
          description: "可选：临时覆盖投递模式",
        },
        verbatim: { type: "boolean", description: "可选：是否原文直发" },
        force: { type: "boolean", description: "可选：显式绕过全局关闭开关" },
        useAi: { type: "boolean", description: "可选：是否使用 AI 改写" },
        format: { type: "string", enum: ["json", "yaml"], default: "json" },
      },
    },
  },
  {
    name: "postpilot_inbound_sync_decide",
    description:
      "对 EchoSync 收件箱或冷静期条目执行审批放行（approve）、沉淀为素材包（digest）、拒绝（reject）或冷静期撤回（cancel）。Side Effect: yes.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: "object" as const,
      properties: {
        id: { type: "string", description: "收件箱/冷静期条目 ID（inb_...）" },
        action: {
          type: "string",
          enum: ["approve", "digest", "reject", "cancel"],
          description: "approve=放行入队；digest=沉淀素材库；reject=拒绝；cancel=冷静期撤回",
        },
        selectedPlatforms: {
          type: "array",
          items: { type: "string" },
          description: "approve 时可选：仅放行指定平台",
        },
        overrides: {
          type: "object",
          description: "approve 时可选：按平台覆盖 title/content/tags",
        },
        note: { type: "string", description: "可选：审批或拒绝备注" },
        format: { type: "string", enum: ["json", "yaml"], default: "json" },
      },
      required: ["id", "action"],
    },
  },
];

const READ_ONLY_TOOLS = new Set([
  "postpilot_list_platforms",
  "postpilot_adapt_content",
  "postpilot_lint",
  "postpilot_task_status",
  "postpilot_auto_publish_matrix",
  "postpilot_check_accounts",
  "postpilot_get_profile",
  "postpilot_list_drafts",
  "postpilot_get_draft",
  "postpilot_list_draft_versions",
  "postpilot_get_recipes",
  "postpilot_queue_status",
  "postpilot_rate_limits",
  "postpilot_platform_settings",
  "postpilot_analytics",
  "postpilot_repurpose",
  "postpilot_effective_limits",
  "postpilot_calendar",
  "postpilot_official_api_health",
  "postpilot_hybrid_route_preview",
  "postpilot_cloud_runner_status",
  "postpilot_inbound_sync_status",
]);

const DESTRUCTIVE_TOOLS = new Set([
  "postpilot_remove_account",
  "postpilot_delete_draft",
  "postpilot_queue_cancel",
  "postpilot_purge_queue_history",
]);

const IDEMPOTENT_TOOLS = new Set([
  ...READ_ONLY_TOOLS,
  "postpilot_update_account",
  "postpilot_sync_recipes",
  "postpilot_rebalance_queue",
  "postpilot_official_api_config",
  "postpilot_queue_set_mode",
  "postpilot_queue_patch_settings",
  "postpilot_reschedule_job",
  "postpilot_update_published",
  "postpilot_subtitles",
  "postpilot_inbound_sync_rules",
]);

const ANNOTATED_TOOLS = TOOLS.map((tool) => {
  const existingAnnotations = "annotations" in tool ? tool.annotations : undefined;
  const readOnlyHint = existingAnnotations?.readOnlyHint ?? READ_ONLY_TOOLS.has(tool.name);
  const destructiveHint = existingAnnotations?.destructiveHint ?? DESTRUCTIVE_TOOLS.has(tool.name);
  const idempotentHint = existingAnnotations?.idempotentHint ?? IDEMPOTENT_TOOLS.has(tool.name);
  const sideEffectTag = readOnlyHint ? "Side Effect: no." : "Side Effect: yes.";
  const description = /Side Effect:\s*(?:yes|no)\./i.test(tool.description)
    ? tool.description
    : `${tool.description} ${sideEffectTag}`;
  return {
    ...tool,
    description,
    annotations: { readOnlyHint, destructiveHint, idempotentHint },
  };
});

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: ANNOTATED_TOOLS }));

const jsonResult = (value: unknown, format?: unknown) => ({
  content: [{ type: "text" as const, text: format === "yaml" ? toCompactYaml(value) : JSON.stringify(value) }],
});

const bridgeFailure = (error: unknown) => {
  const code = error instanceof Error ? error.message : "BRIDGE_ERROR";
  const messages: Record<string, string> = {
    EXTENSION_NOT_CONNECTED: "扩展尚未连接本机 bridge；确认扩展已加载并打开过一次 PostPilot。",
    BRIDGE_UNAVAILABLE: "本机 bridge 未启动；检查 127.0.0.1:8797。",
    TASK_NOT_FOUND: "没有找到该发布任务。",
    EXTENSION_TIMEOUT: "扩展在超时前没有返回结果；任务可能仍在执行。",
    DRAFT_NOT_FOUND: "没有找到该草稿。",
    VERSION_NOT_FOUND: "没有找到该草稿版本。",
    DRAFT_CONFLICT: "草稿已被修改；先重新读取再保存。",
  };
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({
          error: {
            code,
            message: messages[code] ?? (error instanceof Error ? error.message : String(error)),
          },
        }),
      },
    ],
  };
};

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

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  const a = (args || {}) as Record<string, any>;

  switch (name) {
    case "postpilot_list_platforms": {
      const longTailEnabled = isLongTailEnabled();
      const coreChannels = listCoreChannelIds();
      const profiles = listPlatforms()
        .filter((key) => isPlatformAllowed(key))
        .map((key) => {
          const p = getProfile(key)!;
          return { key, titleMax: p.titleMax, bodyMax: p.bodyMax, tagMax: p.tagMax, tone: p.tone, lang: p.lang };
        });
      try {
        const platforms = await bridgePlatforms();
        return jsonResult({
          source: "extension",
          coreChannelCount: coreChannels.length,
          coreChannels,
          longTailEnabled,
          platforms,
          count: platforms.length,
          profiles,
        });
      } catch (error) {
        return jsonResult({
          source: "local-profiles",
          coreChannelCount: coreChannels.length,
          coreChannels,
          longTailEnabled,
          platforms: profiles,
          count: profiles.length,
          bridgeError: error instanceof Error ? error.message : String(error),
        });
      }
    }

    case "postpilot_adapt_content": {
      const platformKeys = Array.isArray(a.platforms) ? a.platforms.map(String) : [];
      const adapted = await repurposeWithAI({
        mode: "adapt",
        title: typeof a.title === "string" ? a.title : "",
        content: typeof a.content === "string" ? a.content : "",
        tags: Array.isArray(a.tags) ? a.tags.map(String) : undefined,
        platforms: platformKeys,
        groupId: typeof a.groupId === "string" ? a.groupId : undefined,
        voicePresetId: typeof a.voicePresetId === "string" ? a.voicePresetId : undefined,
        disableMemory: a.disableMemory === true,
        ...(a.useAI === false ? { llmConfigOverride: null } : {}),
      });
      return jsonResult({ ...adapted, count: Object.keys(adapted.variants).length }, a.format);
    }

    case "postpilot_publish": {
      const platformIds = Array.isArray(a.platforms)
        ? a.platforms.filter((value: unknown): value is string => typeof value === "string" && value.length > 0)
        : [];
      if (!platformIds.length) return bridgeFailure(new Error("INVALID_INPUT"));
      const contentType = ["dynamic", "article", "video", "podcast"].includes(a.contentType)
        ? a.contentType
        : "dynamic";
      const data =
        a.data && typeof a.data === "object" && !Array.isArray(a.data)
          ? a.data
          : {
              title: typeof a.title === "string" ? a.title : "",
              content: typeof a.content === "string" ? a.content : "",
              ...(typeof a.description === "string" ? { description: a.description } : {}),
              tags: Array.isArray(a.tags) ? a.tags.filter((tag: unknown) => typeof tag === "string") : [],
              ...(typeof a.category === "string" ? { category: a.category } : {}),
              ...(typeof a.original === "boolean" ? { original: a.original } : {}),
              ...(typeof a.firstComment === "string" && a.firstComment.trim()
                ? { firstComment: a.firstComment.trim() }
                : {}),
              ...(a.scheduledPublishTime !== undefined ? { scheduledPublishTime: a.scheduledPublishTime } : {}),
              ...(typeof a.videoPath === "string" ? { videoPath: a.videoPath } : {}),
              ...(typeof a.coverPath === "string" ? { coverPath: a.coverPath } : {}),
              ...(typeof a.verticalCoverPath === "string" ? { verticalCoverPath: a.verticalCoverPath } : {}),
              ...(typeof a.horizontalCoverPath === "string" ? { horizontalCoverPath: a.horizontalCoverPath } : {}),
              ...(Array.isArray(a.imagePaths) ? { imagePaths: a.imagePaths } : {}),
              ...(typeof a.audioPath === "string" ? { audioPath: a.audioPath } : {}),
              ...(contentType === "dynamic" && !Array.isArray(a.imagePaths) ? { images: [], videos: [] } : {}),
            };
      if (!a.data && !(typeof data.title === "string" && (data.title || data.content || a.videoPath))) {
        return bridgeFailure(new Error("INVALID_INPUT"));
      }
      const variants =
        a.variants && typeof a.variants === "object" && !Array.isArray(a.variants) ? a.variants : undefined;
      try {
        const result = await bridgePublish(
          {
            platforms: platformIds.map((name) => ({
              name,
              ...(typeof a.accountId === "string" && a.accountId ? { accountId: a.accountId } : {}),
              ...(typeof a.profileId === "string" && a.profileId ? { profileId: a.profileId } : {}),
            })),
            isAutoPublish: a.autoPublish === true,
            data,
            ...(variants ? { variants } : {}),
          },
          Number.isInteger(a.sourceWindowId) ? a.sourceWindowId : undefined,
          typeof a.profileId === "string" && a.profileId ? a.profileId : undefined,
        );
        return jsonResult({
          ...result,
          note: "Delivery started in the extension. Poll postpilot_task_status; auto-publish only runs on verified channels.",
        });
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_task_status": {
      if (typeof a.taskId !== "string" || !a.taskId) return bridgeFailure(new Error("INVALID_INPUT"));
      try {
        return jsonResult(await bridgeTask(a.taskId));
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_lint": {
      const { platform, title, content, tags, imageCount, videoCount, audioCount, kind } = a;
      const profile = getProfile(platform);
      if (!profile) return { content: [{ type: "text", text: JSON.stringify({ error: "Unknown platform" }) }] };
      const variant = { title, content, tags };
      const issues = lint(variant, profile, imageCount || 0, { kind, videoCount, audioCount });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ issues, pass: issues.filter((i) => i.level === "error").length === 0 }),
          },
        ],
      };
    }

    case "postpilot_auto_publish_matrix": {
      try {
        return jsonResult(await bridgeCapabilities());
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_check_accounts": {
      try {
        return jsonResult(await bridgeAccounts(typeof a.group === "string" ? a.group : undefined));
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_connect_account": {
      if (typeof a.platform !== "string" || !a.platform.trim()) return bridgeFailure(new Error("INVALID_INPUT"));
      try {
        return jsonResult(
          await bridgeOpenAccountProfile({
            accountKey: a.platform.trim(),
            ...(typeof a.profileLabel === "string" && a.profileLabel.trim()
              ? { profileLabel: a.profileLabel.trim() }
              : {}),
            ...(typeof a.profileId === "string" && a.profileId.trim() ? { profileId: a.profileId.trim() } : {}),
          }),
        );
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_update_account": {
      const accountId = typeof a.accountId === "string" && a.accountId.trim() ? a.accountId.trim() : undefined;
      const profileId = typeof a.profileId === "string" && a.profileId.trim() ? a.profileId.trim() : undefined;
      const profileLabel =
        typeof a.profileLabel === "string" && a.profileLabel.trim() ? a.profileLabel.trim() : undefined;
      const isDefaultForPlatform = a.isDefaultForPlatform === true;
      if ((!accountId && !profileId) || (!isDefaultForPlatform && !profileLabel)) {
        return bridgeFailure(new Error("INVALID_INPUT"));
      }
      try {
        return jsonResult(
          await bridgeUpdateConnectedAccount({
            ...(accountId ? { accountId } : {}),
            ...(profileId ? { profileId } : {}),
            ...(profileLabel ? { profileLabel } : {}),
            ...(isDefaultForPlatform ? { isDefaultForPlatform: true } : {}),
          }),
        );
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_remove_account": {
      if (typeof a.accountId !== "string" || !a.accountId.trim()) return bridgeFailure(new Error("INVALID_INPUT"));
      try {
        return jsonResult(await bridgeRemoveConnectedAccount(a.accountId.trim()));
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_get_profile": {
      const profile = getProfile(a.platform);
      if (!profile) return { content: [{ type: "text", text: JSON.stringify({ error: "Unknown platform" }) }] };
      return { content: [{ type: "text", text: JSON.stringify({ platform: a.platform, ...profile }) }] };
    }

    case "postpilot_save_draft": {
      const draft =
        a.draft && typeof a.draft === "object" && !Array.isArray(a.draft)
          ? { ...a.draft }
          : {
              title: a.title ?? "",
              content: a.content ?? "",
              tags: Array.isArray(a.tags) ? a.tags : [],
              contentType: a.contentType ?? "dynamic",
              platforms: Array.isArray(a.platforms) ? a.platforms : [],
              autoPublish: a.autoPublish === true,
              ...(typeof a.firstComment === "string" ? { firstComment: a.firstComment } : {}),
              variants: a.variants && typeof a.variants === "object" ? a.variants : {},
            };
      if (Number.isInteger(a.version)) draft.version = a.version;
      try {
        return jsonResult(await bridgeDraftSave(draft, typeof a.id === "string" ? a.id : undefined));
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_list_drafts": {
      try {
        return jsonResult(await bridgeDrafts(typeof a.status === "string" ? a.status : undefined));
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_get_draft": {
      if (typeof a.id !== "string" || !a.id) return bridgeFailure(new Error("INVALID_INPUT"));
      try {
        return jsonResult(await bridgeDraft(a.id));
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_list_draft_versions": {
      if (typeof a.id !== "string" || !a.id) return bridgeFailure(new Error("INVALID_INPUT"));
      try {
        return jsonResult(await bridgeDraftVersions(a.id));
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_restore_version": {
      if (typeof a.draftId !== "string" || !Number.isInteger(a.version))
        return bridgeFailure(new Error("INVALID_INPUT"));
      try {
        return jsonResult(await bridgeDraftRestore(a.draftId, a.version));
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_delete_draft": {
      if (typeof a.id !== "string" || !a.id) return bridgeFailure(new Error("INVALID_INPUT"));
      try {
        return jsonResult(await bridgeDraftDelete(a.id));
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_get_recipes": {
      try {
        return jsonResult(await bridgeRecipes());
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_sync_recipes": {
      try {
        return jsonResult(
          await bridgeSyncRecipes({
            ...(typeof a.sourceUrl === "string" && a.sourceUrl ? { sourceUrl: a.sourceUrl } : {}),
            ...(typeof a.allowSameVersion === "boolean" ? { allowSameVersion: a.allowSameVersion } : {}),
          }),
        );
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_dual_engine_publish": {
      if ((a.engine !== "biliup" && a.engine !== "cdp") || !a.params || typeof a.params !== "object") {
        return bridgeFailure(new Error("INVALID_INPUT"));
      }
      try {
        return jsonResult(await bridgeEngineExecute({ engine: a.engine, params: a.params }));
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_schedule_queue": {
      try {
        return jsonResult(await bridgeQueueEnqueue(a));
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_queue_status": {
      try {
        return jsonResult(
          await bridgeQueueStatus({
            status: typeof a.status === "string" ? a.status : undefined,
            platform: typeof a.platform === "string" ? a.platform : undefined,
            group: typeof a.group === "string" ? a.group : undefined,
            startDate: typeof a.startDate === "string" ? a.startDate : undefined,
            endDate: typeof a.endDate === "string" ? a.endDate : undefined,
          }),
        );
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_queue_resume": {
      try {
        return jsonResult(
          await bridgeQueueResume({
            jobId: typeof a.jobId === "string" ? a.jobId : undefined,
            platform: typeof a.platform === "string" ? a.platform : undefined,
          }),
        );
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_update_queue_job": {
      if (typeof a.jobId !== "string" || !a.jobId.trim()) return bridgeFailure(new Error("INVALID_INPUT"));
      const { jobId, ...patch } = a;
      try {
        return jsonResult(await bridgeQueueUpdate(jobId.trim(), patch));
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_heal_queue": {
      try {
        return jsonResult(
          await bridgeQueueHeal({
            intervalMinutes: typeof a.intervalMinutes === "number" ? a.intervalMinutes : undefined,
          }),
        );
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_queue_cancel": {
      const hasAny =
        (typeof a.jobId === "string" && a.jobId.trim().length > 0) ||
        (Array.isArray(a.jobIds) && a.jobIds.length > 0) ||
        (typeof a.platform === "string" && a.platform.trim().length > 0) ||
        (typeof a.seriesId === "string" && a.seriesId.trim().length > 0) ||
        typeof a.status === "string";
      if (!hasAny) return bridgeFailure(new Error("INVALID_INPUT"));
      try {
        return jsonResult(
          await bridgeQueueCancel({
            ...(typeof a.jobId === "string" && a.jobId.trim() ? { jobId: a.jobId.trim() } : {}),
            ...(Array.isArray(a.jobIds) ? { jobIds: a.jobIds.map(String) } : {}),
            ...(typeof a.platform === "string" && a.platform.trim() ? { platform: a.platform.trim() } : {}),
            ...(typeof a.seriesId === "string" && a.seriesId.trim() ? { seriesId: a.seriesId.trim() } : {}),
            ...(a.status === "pending" ||
            a.status === "waiting_quota_window" ||
            a.status === "paused_human_action" ||
            a.status === "failed" ||
            a.status === "all_active"
              ? { status: a.status }
              : {}),
          }),
        );
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_purge_queue_history": {
      try {
        return jsonResult(
          await bridgeQueuePurge({
            ...(Array.isArray(a.statuses)
              ? {
                  statuses: a.statuses.filter(
                    (s: unknown): s is "completed" | "cancelled" | "failed" =>
                      s === "completed" || s === "cancelled" || s === "failed",
                  ),
                }
              : {}),
            ...(typeof a.platform === "string" && a.platform.trim() ? { platform: a.platform.trim() } : {}),
            ...(typeof a.seriesId === "string" && a.seriesId.trim() ? { seriesId: a.seriesId.trim() } : {}),
            ...(typeof a.jobId === "string" && a.jobId.trim() ? { jobId: a.jobId.trim() } : {}),
          }),
        );
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_rate_limits": {
      try {
        return jsonResult(await bridgeRateLimits());
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_rebalance_queue": {
      try {
        return jsonResult(
          await bridgeQueueRebalance({
            intervalMinutes: typeof a.intervalMinutes === "number" ? a.intervalMinutes : undefined,
          }),
        );
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_wechat_mp_publish": {
      if (typeof a.title !== "string" || typeof a.contentHtml !== "string") {
        return bridgeFailure(new Error("INVALID_INPUT"));
      }
      try {
        return jsonResult(await bridgeWeChatMpPublish(a));
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_wecom_moments_config": {
      const op = a.action === "save" || a.action === "delete" || a.action === "staff" ? a.action : "get";
      try {
        if (op === "get") return jsonResult(await bridgeWeComMomentsGetConfig());
        if (op === "delete") return jsonResult(await bridgeWeComMomentsDeleteConfig());
        if (op === "staff") return jsonResult(await bridgeWeComMomentsListStaff());
        const { action: _action, ...payload } = a;
        return jsonResult(await bridgeWeComMomentsSaveConfig(payload));
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_wecom_moments_publish": {
      if (typeof a.text !== "string") {
        return bridgeFailure(new Error("INVALID_INPUT"));
      }
      try {
        return jsonResult(await bridgeWeComMomentsPublish(a));
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_official_api_config": {
      const op = a.action === "save" || a.action === "delete" ? a.action : "get";
      try {
        if (op === "get") {
          return jsonResult(await bridgeOfficialApiGetConfig());
        }
        if (op === "delete") {
          const key = typeof a.id === "string" ? a.id : typeof a.provider === "string" ? a.provider : undefined;
          return jsonResult(await bridgeOfficialApiDeleteConfig(key));
        }
        const { action: _action, ...payload } = a;
        return jsonResult(await bridgeOfficialApiSaveConfig(payload));
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_post_comment": {
      const platform = typeof a.platform === "string" ? a.platform.trim() : "";
      const comment = typeof a.comment === "string" ? a.comment.trim() : "";
      const postUrl = typeof a.url === "string" && a.url.trim() ? a.url.trim() : undefined;
      const remoteId = typeof a.remoteId === "string" && a.remoteId.trim() ? a.remoteId.trim() : undefined;
      if (!platform || !comment || (!postUrl && !remoteId)) {
        return bridgeFailure(new Error("INVALID_INPUT"));
      }
      try {
        return jsonResult(
          await bridgePostComment({
            platform,
            comment,
            ...(postUrl ? { url: postUrl } : {}),
            ...(remoteId ? { remoteId } : {}),
            ...(typeof a.accountId === "string" && a.accountId.trim() ? { accountId: a.accountId.trim() } : {}),
            ...(typeof a.profileId === "string" && a.profileId.trim() ? { profileId: a.profileId.trim() } : {}),
          }),
        );
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_platform_settings": {
      const targetId = typeof a.id === "string" && a.id.trim() ? a.id.trim() : undefined;
      try {
        return jsonResult(await bridgePlatformSettings(targetId));
      } catch {
        return jsonResult(
          targetId ? getPlatformIntegrationSettings(targetId) : { platforms: listPlatformIntegrationSettings() },
        );
      }
    }

    case "postpilot_platform_trigger": {
      const targetId = typeof a.id === "string" ? a.id.trim() : "";
      const method = typeof a.method === "string" ? a.method.trim() : "";
      const data = a.data && typeof a.data === "object" && !Array.isArray(a.data) ? a.data : {};
      if (!targetId || !method) return bridgeFailure(new Error("INVALID_INPUT"));
      try {
        return jsonResult(await bridgePlatformTrigger({ id: targetId, method, data }));
      } catch {
        try {
          return jsonResult(await triggerPlatformIntegrationTool(targetId, method, data));
        } catch (err) {
          return bridgeFailure(err);
        }
      }
    }

    case "postpilot_account_groups": {
      try {
        if (a.action === "assign") {
          if (typeof a.accountId !== "string" || !a.accountId.trim()) return bridgeFailure(new Error("INVALID_INPUT"));
          return jsonResult(
            await bridgeAssignAccountGroup({
              accountId: a.accountId.trim(),
              groupId: a.groupId === null ? null : typeof a.groupId === "string" ? a.groupId : null,
              ...(typeof a.groupName === "string" ? { groupName: a.groupName } : {}),
            }),
          );
        }
        return jsonResult(await bridgeAccountGroups());
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_queue_set_mode": {
      const jobId = typeof a.jobId === "string" ? a.jobId.trim() : "";
      const status = a.status === "draft" || a.status === "schedule" ? a.status : null;
      if (!jobId || !status) return bridgeFailure(new Error("INVALID_INPUT"));
      try {
        return jsonResult(await bridgeQueueSetMode(jobId, status));
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_queue_patch_settings": {
      try {
        if (a.action === "find_slot") {
          if (typeof a.platform !== "string" || !a.platform.trim()) return bridgeFailure(new Error("INVALID_INPUT"));
          return jsonResult(
            await bridgeQueueFindSlot({
              platform: a.platform.trim(),
              ...(typeof a.accountId === "string" ? { accountId: a.accountId } : {}),
              ...(typeof a.intervalMinutes === "number" ? { intervalMinutes: a.intervalMinutes } : {}),
              ...(a.optimal === true ? { optimal: true } : {}),
              ...(typeof a.contentType === "string" ? { contentType: a.contentType } : {}),
            }),
          );
        }
        const jobId = typeof a.jobId === "string" ? a.jobId.trim() : "";
        if (!jobId) return bridgeFailure(new Error("INVALID_INPUT"));
        if (a.action === "attachments") {
          if (!Array.isArray(a.mediaPaths)) return bridgeFailure(new Error("INVALID_INPUT"));
          return jsonResult(await bridgeQueueReplaceAttachments(jobId, a.mediaPaths.map(String)));
        }
        if (!a.settings || typeof a.settings !== "object" || Array.isArray(a.settings)) {
          return bridgeFailure(new Error("INVALID_INPUT"));
        }
        return jsonResult(await bridgeQueuePatchSettings(jobId, a.settings));
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_reconcile_release": {
      try {
        if (a.action === "connect") {
          const jobId = typeof a.jobId === "string" ? a.jobId.trim() : "";
          const releaseId = typeof a.releaseId === "string" ? a.releaseId.trim() : "";
          if (!jobId || !releaseId) return bridgeFailure(new Error("INVALID_INPUT"));
          return jsonResult(
            await bridgeQueueConnectRelease(jobId, {
              releaseId,
              ...(typeof a.url === "string" && a.url.trim() ? { url: a.url.trim() } : {}),
            }),
          );
        }
        return jsonResult(await bridgeQueueMissing(typeof a.jobId === "string" ? a.jobId : undefined));
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_analytics": {
      const id = typeof a.id === "string" ? a.id.trim() : "";
      if (!id) return bridgeFailure(new Error("INVALID_INPUT"));
      const days = typeof a.days === "number" && Number.isFinite(a.days) ? a.days : 7;
      try {
        if (a.scope === "post") {
          return jsonResult(await bridgeAnalyticsPost(id, days));
        }
        return jsonResult(await bridgeAnalyticsPlatform(id, days));
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_evergreen_guard": {
      const op = a.action === "record" || a.action === "history" ? a.action : "check";
      if (op === "history") {
        const filter = {
          ...(typeof a.platform === "string" ? { platform: a.platform } : {}),
          ...(typeof a.contentKey === "string" ? { contentKey: a.contentKey } : {}),
        };
        try {
          return jsonResult(await bridgeEvergreenHistory(filter));
        } catch {
          const entries = await listEvergreenHistory(filter);
          return jsonResult({ entries, count: entries.length });
        }
      }
      const contentKey = typeof a.contentKey === "string" ? a.contentKey.trim() : "";
      const platform = typeof a.platform === "string" ? a.platform.trim() : "";
      if (!contentKey || !platform) return bridgeFailure(new Error("INVALID_INPUT"));
      if (op === "record") {
        const payload = {
          contentKey,
          platform,
          ...(typeof a.jobId === "string" ? { jobId: a.jobId } : {}),
          ...(typeof a.url === "string" ? { url: a.url } : {}),
          ...(typeof a.title === "string" ? { title: a.title } : {}),
        };
        try {
          return jsonResult(await bridgeEvergreenRecord(payload));
        } catch {
          return jsonResult(await recordEvergreenDispatch(payload));
        }
      }
      const minCooldownDays = typeof a.minCooldownDays === "number" ? a.minCooldownDays : 30;
      try {
        return jsonResult(await bridgeEvergreenCheck({ contentKey, platform, minCooldownDays }));
      } catch {
        return jsonResult(await checkEvergreenEligibility({ contentKey, platform, minCooldownDays }));
      }
    }

    case "postpilot_materials": {
      const op = typeof a.action === "string" ? a.action : "list";
      try {
        if (op === "save") {
          const { action: _act, format: _fmt, ...payload } = a;
          try {
            return jsonResult(await bridgeMaterialSave(payload), a.format);
          } catch {
            return jsonResult(
              createMaterialPack({
                groupId: typeof a.groupId === "string" ? a.groupId : undefined,
                title: typeof a.title === "string" ? a.title : "",
                content: typeof a.content === "string" ? a.content : "",
                tags: Array.isArray(a.tags) ? a.tags.map(String) : undefined,
                contentType:
                  a.contentType === "dynamic" ||
                  a.contentType === "article" ||
                  a.contentType === "video" ||
                  a.contentType === "podcast"
                    ? (a.contentType as MaterialContentType)
                    : undefined,
                mediaIds: Array.isArray(a.mediaIds) ? a.mediaIds.map(String) : undefined,
                mediaPaths: Array.isArray(a.mediaPaths) ? a.mediaPaths.map(String) : undefined,
                coverPath: typeof a.coverPath === "string" ? a.coverPath : undefined,
                targetPlatforms: Array.isArray(a.targetPlatforms) ? a.targetPlatforms.map(String) : undefined,
                firstComment: typeof a.firstComment === "string" ? a.firstComment : undefined,
                maxUseCount: typeof a.maxUseCount === "number" ? a.maxUseCount : undefined,
              }),
              a.format,
            );
          }
        }
        if (op === "delete") {
          if (typeof a.id !== "string" || !a.id.trim()) return bridgeFailure(new Error("INVALID_INPUT"));
          try {
            return jsonResult(await bridgeMaterialDelete(a.id.trim()), a.format);
          } catch {
            return jsonResult(deleteMaterialPack(a.id.trim()), a.format);
          }
        }
        if (op === "archive") {
          if (typeof a.id !== "string" || !a.id.trim()) return bridgeFailure(new Error("INVALID_INPUT"));
          const nextStatus = a.status === "active" ? "active" : "archived";
          try {
            return jsonResult(await bridgeMaterialArchive(a.id.trim(), nextStatus), a.format);
          } catch {
            return jsonResult(updateMaterialPack(a.id.trim(), { status: nextStatus }), a.format);
          }
        }
        if (op === "record_use") {
          if (typeof a.id !== "string" || !a.id.trim()) return bridgeFailure(new Error("INVALID_INPUT"));
          try {
            return jsonResult(await bridgeMaterialRecordUse(a.id.trim()), a.format);
          } catch {
            return jsonResult(recordMaterialUse(a.id.trim()), a.format);
          }
        }
        if (op === "pick_optimal") {
          const payload = {
            groupId: typeof a.groupId === "string" ? a.groupId : undefined,
            platform: typeof a.platform === "string" && a.platform.trim() ? a.platform.trim() : "DYNAMIC_X",
            contentType:
              a.contentType === "dynamic" ||
              a.contentType === "article" ||
              a.contentType === "video" ||
              a.contentType === "podcast"
                ? (a.contentType as MaterialContentType)
                : undefined,
            excludeMaterialIds: Array.isArray(a.excludeMaterialIds) ? a.excludeMaterialIds.map(String) : undefined,
          };
          try {
            return jsonResult(await bridgeMaterialPickOptimal(payload), a.format);
          } catch {
            return jsonResult(pickOptimalMaterial(payload), a.format);
          }
        }
        const filter = {
          groupId: typeof a.groupId === "string" ? a.groupId : undefined,
          status: a.status === "active" || a.status === "archived" ? a.status : undefined,
          platform: typeof a.platform === "string" ? a.platform : undefined,
        };
        try {
          return jsonResult(await bridgeMaterialsList(filter), a.format);
        } catch {
          const items = listMaterialPacks(filter);
          return jsonResult({ items, packs: items }, a.format);
        }
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_media_library": {
      const op = typeof a.action === "string" ? a.action : "list";
      try {
        if (op === "add") {
          if (typeof a.filePath !== "string" || !a.filePath.trim()) return bridgeFailure(new Error("INVALID_INPUT"));
          const { action: _act, format: _fmt, ...payload } = a;
          try {
            return jsonResult(await bridgeMediaLibraryAdd(payload), a.format);
          } catch {
            return jsonResult(
              await addMediaAsset({
                filePath: a.filePath.trim(),
                groupId: typeof a.groupId === "string" ? a.groupId : undefined,
                title: typeof a.title === "string" ? a.title : undefined,
                tags: Array.isArray(a.tags) ? a.tags.map(String) : undefined,
                favorite: typeof a.favorite === "boolean" ? a.favorite : undefined,
              }),
              a.format,
            );
          }
        }
        if (op === "update") {
          if (typeof a.id !== "string" || !a.id.trim()) return bridgeFailure(new Error("INVALID_INPUT"));
          const patch = {
            ...(typeof a.title === "string" ? { title: a.title } : {}),
            ...(typeof a.groupId === "string" ? { groupId: a.groupId } : {}),
            ...(Array.isArray(a.tags) ? { tags: a.tags.map(String) } : {}),
            ...(typeof a.favorite === "boolean" ? { favorite: a.favorite } : {}),
          };
          try {
            return jsonResult(await bridgeMediaLibraryUpdate(a.id.trim(), patch), a.format);
          } catch {
            return jsonResult(updateMediaAsset(a.id.trim(), patch), a.format);
          }
        }
        if (op === "delete") {
          if (typeof a.id !== "string" || !a.id.trim()) return bridgeFailure(new Error("INVALID_INPUT"));
          try {
            return jsonResult(await bridgeMediaLibraryDelete(a.id.trim()), a.format);
          } catch {
            return jsonResult(deleteMediaAssetsByFilter({ ids: [a.id.trim()] }), a.format);
          }
        }
        if (op === "transfer") {
          if (!Array.isArray(a.assetIds) || typeof a.targetGroupId !== "string") {
            return bridgeFailure(new Error("INVALID_INPUT"));
          }
          const payload = {
            assetIds: a.assetIds.map(String),
            targetGroupId: a.targetGroupId.trim(),
            mode: a.mode === "copy" ? ("copy" as const) : ("move" as const),
          };
          try {
            return jsonResult(await bridgeMediaLibraryTransfer(payload), a.format);
          } catch {
            return jsonResult(transferMediaAssets(payload), a.format);
          }
        }
        const kind =
          a.kind === "image" || a.kind === "video" || a.kind === "audio" ? (a.kind as MediaAssetKind) : undefined;
        const filter = {
          groupId: typeof a.groupId === "string" ? a.groupId : undefined,
          kind,
          favorite: typeof a.favorite === "boolean" ? a.favorite : undefined,
          search: typeof a.search === "string" ? a.search : undefined,
        };
        try {
          return jsonResult(await bridgeMediaLibraryList(filter), a.format);
        } catch {
          const items = listMediaAssets(filter);
          return jsonResult({ items, assets: items }, a.format);
        }
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_brand_voice": {
      const op = typeof a.action === "string" ? a.action : "get";
      try {
        if (op === "save_preset") {
          const { action: _act, format: _fmt, ...payload } = a;
          try {
            return jsonResult(await bridgeBrandVoiceSavePreset(payload), a.format);
          } catch {
            return jsonResult(
              upsertVoicePreset({
                id: typeof a.id === "string" ? a.id : undefined,
                name: typeof a.name === "string" ? a.name : "",
                groupId: typeof a.groupId === "string" ? a.groupId : undefined,
                persona: typeof a.persona === "string" ? a.persona : undefined,
                tone: typeof a.tone === "string" ? a.tone : undefined,
                audience: typeof a.audience === "string" ? a.audience : undefined,
                forbiddenWords: Array.isArray(a.forbiddenWords) ? a.forbiddenWords.map(String) : undefined,
                defaultCta: typeof a.defaultCta === "string" ? a.defaultCta : undefined,
                defaultSignature: typeof a.defaultSignature === "string" ? a.defaultSignature : undefined,
                defaultFirstComment: typeof a.defaultFirstComment === "string" ? a.defaultFirstComment : undefined,
                hookTemplates: Array.isArray(a.hookTemplates) ? a.hookTemplates.map(String) : undefined,
              }),
              a.format,
            );
          }
        }
        if (op === "delete_preset") {
          if (typeof a.id !== "string" || !a.id.trim()) return bridgeFailure(new Error("INVALID_INPUT"));
          try {
            return jsonResult(await bridgeBrandVoiceDeletePreset(a.id.trim()), a.format);
          } catch {
            return jsonResult(deleteVoicePreset(a.id.trim()), a.format);
          }
        }
        if (op === "add_rule") {
          const rule = typeof a.rule === "string" ? a.rule.trim() : "";
          const category: StyleMemoryCategory =
            a.category === "tone" ||
            a.category === "structure" ||
            a.category === "visual" ||
            a.category === "cta" ||
            a.category === "formatting"
              ? a.category
              : "tone";
          if (!rule) return bridgeFailure(new Error("INVALID_INPUT"));
          const payload = {
            groupId: typeof a.groupId === "string" ? a.groupId : undefined,
            category,
            rule,
            enabled: typeof a.enabled === "boolean" ? a.enabled : true,
          };
          try {
            return jsonResult(await bridgeStyleMemoryAdd(payload), a.format);
          } catch {
            return jsonResult(createStyleMemoryRule(payload), a.format);
          }
        }
        if (op === "toggle_rule") {
          if (typeof a.id !== "string" || !a.id.trim()) return bridgeFailure(new Error("INVALID_INPUT"));
          const enabled = typeof a.enabled === "boolean" ? a.enabled : undefined;
          try {
            return jsonResult(await bridgeStyleMemoryUpdate(a.id.trim(), { enabled: enabled ?? true }), a.format);
          } catch {
            return jsonResult(toggleStyleMemoryRule(a.id.trim(), enabled), a.format);
          }
        }
        if (op === "delete_rule") {
          if (typeof a.id !== "string" || !a.id.trim()) return bridgeFailure(new Error("INVALID_INPUT"));
          try {
            return jsonResult(await bridgeStyleMemoryDelete(a.id.trim()), a.format);
          } catch {
            return jsonResult(deleteStyleMemoryRule(a.id.trim()), a.format);
          }
        }
        if (op === "distill") {
          const payload = {
            groupId: typeof a.groupId === "string" ? a.groupId : undefined,
            samples: Array.isArray(a.samples) ? a.samples : undefined,
          };
          try {
            return jsonResult(await bridgeStyleMemoryDistill(payload), a.format);
          } catch {
            return jsonResult(
              await distillStyleMemory(Array.isArray(a.samples) ? a.samples : [], {
                groupId: typeof a.groupId === "string" ? a.groupId : undefined,
              }),
              a.format,
            );
          }
        }
        const groupId = typeof a.groupId === "string" ? a.groupId : undefined;
        try {
          return jsonResult(await bridgeBrandVoiceGet(groupId), a.format);
        } catch {
          const presets = listVoicePresets(groupId ? { groupId } : undefined);
          const rules = listStyleMemoryRules({ groupId, includeGlobal: true });
          return jsonResult({ presets, styleMemory: rules, rules }, a.format);
        }
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_repurpose": {
      const mode: RepurposeMode =
        a.mode === "adapt" ||
        a.mode === "repurpose" ||
        a.mode === "hooks" ||
        a.mode === "translate" ||
        a.mode === "plan_draft"
          ? a.mode
          : "repurpose";
      const hasContent = typeof a.content === "string" && a.content.trim().length > 0;
      const hasPlanSeed =
        mode === "plan_draft" &&
        ((typeof a.sourceUrl === "string" && a.sourceUrl.trim().length > 0) ||
          (typeof a.mediaPath === "string" && a.mediaPath.trim().length > 0));
      if (!hasContent && !hasPlanSeed) return bridgeFailure(new Error("INVALID_INPUT"));
      const payload = {
        mode,
        title: typeof a.title === "string" ? a.title : undefined,
        content: typeof a.content === "string" ? a.content : "",
        tags: Array.isArray(a.tags) ? a.tags.map(String) : undefined,
        platforms: Array.isArray(a.platforms) ? a.platforms.map(String) : undefined,
        kind:
          a.kind === "dynamic" || a.kind === "article" || a.kind === "video" || a.kind === "podcast"
            ? a.kind
            : undefined,
        targetLang: a.targetLang === "en" || a.targetLang === "zh" ? a.targetLang : undefined,
        groupId: typeof a.groupId === "string" ? a.groupId : undefined,
        voicePresetId: typeof a.voicePresetId === "string" ? a.voicePresetId : undefined,
        disableMemory: a.disableMemory === true,
        rawPrompt: typeof a.rawPrompt === "string" ? a.rawPrompt : undefined,
        coverAspectRatio: typeof a.coverAspectRatio === "string" ? a.coverAspectRatio : undefined,
        coverTier:
          a.coverTier === "1K" || a.coverTier === "2K" || a.coverTier === "4K"
            ? (a.coverTier as CoverResolutionTier)
            : undefined,
        mediaMeta:
          a.mediaMeta && typeof a.mediaMeta === "object" && !Array.isArray(a.mediaMeta)
            ? (a.mediaMeta as MediaConstraintMeta)
            : undefined,
        sourceUrl: typeof a.sourceUrl === "string" ? a.sourceUrl : undefined,
        mediaPath: typeof a.mediaPath === "string" ? a.mediaPath : undefined,
        extractThumbnail: typeof a.extractThumbnail === "boolean" ? a.extractThumbnail : undefined,
        hookCount: typeof a.hookCount === "number" ? a.hookCount : undefined,
      };
      return jsonResult(await repurposeWithAI(payload), a.format);
    }

    case "postpilot_subtitles": {
      if (typeof a.mediaPath !== "string" || !a.mediaPath.trim()) return bridgeFailure(new Error("INVALID_INPUT"));
      const payload = {
        mediaPath: a.mediaPath.trim(),
        language: typeof a.language === "string" ? a.language : undefined,
        outputSrtPath: typeof a.outputSrtPath === "string" ? a.outputSrtPath : undefined,
      };
      return jsonResult(await generateSrtSubtitles(payload.mediaPath, payload), a.format);
    }

    case "postpilot_effective_limits": {
      if (!Array.isArray(a.platforms) || a.platforms.length === 0) return bridgeFailure(new Error("INVALID_INPUT"));
      const platforms = a.platforms.map(String);
      const mediaMeta =
        a.mediaMeta && typeof a.mediaMeta === "object" && !Array.isArray(a.mediaMeta)
          ? (a.mediaMeta as MediaConstraintMeta)
          : undefined;
      return jsonResult(calcEffectiveLimitsDetailed(platforms, mediaMeta), a.format);
    }

    case "postpilot_calendar": {
      try {
        return jsonResult(
          await bridgeCalendarView({
            startDate: typeof a.startDate === "string" ? a.startDate : undefined,
            endDate: typeof a.endDate === "string" ? a.endDate : undefined,
            view: a.view === "week" ? "week" : "month",
            groupId: typeof a.groupId === "string" ? a.groupId : undefined,
            platform: typeof a.platform === "string" ? a.platform : undefined,
            timezoneOffsetMinutes: typeof a.timezoneOffsetMinutes === "number" ? a.timezoneOffsetMinutes : undefined,
          }),
          a.format,
        );
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_reschedule_job": {
      if (typeof a.jobId !== "string" || !a.jobId.trim() || a.scheduledAt === undefined) {
        return bridgeFailure(new Error("INVALID_INPUT"));
      }
      try {
        return jsonResult(
          await bridgeQueueReschedule({
            jobId: a.jobId.trim(),
            scheduledAt: a.scheduledAt as string | number,
            preserveTimeOfDay: a.preserveTimeOfDay === true,
          }),
          a.format,
        );
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_update_published": {
      if (typeof a.jobId !== "string" || !a.jobId.trim()) return bridgeFailure(new Error("INVALID_INPUT"));
      try {
        return jsonResult(
          await bridgeQueueUpdatePublished({
            jobId: a.jobId.trim(),
            ...(typeof a.title === "string" ? { title: a.title } : {}),
            ...(typeof a.content === "string" ? { content: a.content } : {}),
            ...(typeof a.description === "string" ? { description: a.description } : {}),
            ...(Array.isArray(a.tags) ? { tags: a.tags.map(String) } : {}),
            ...(typeof a.categoryId === "string" ? { categoryId: a.categoryId } : {}),
            ...(a.privacyStatus === "public" || a.privacyStatus === "unlisted" || a.privacyStatus === "private"
              ? { privacyStatus: a.privacyStatus }
              : {}),
            ...(typeof a.boardId === "string" ? { boardId: a.boardId } : {}),
            ...(typeof a.link === "string" ? { link: a.link } : {}),
            ...(typeof a.altText === "string" ? { altText: a.altText } : {}),
          }),
          a.format,
        );
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_performance_analytics": {
      const op = a.action === "refresh" ? "refresh" : "snapshots";
      try {
        if (op === "refresh") {
          if (typeof a.platform !== "string" || !a.platform.trim()) return bridgeFailure(new Error("INVALID_INPUT"));
          return jsonResult(
            await bridgeAnalyticsRefresh({
              platform: a.platform.trim(),
              accountId: typeof a.accountId === "string" ? a.accountId : undefined,
              workId: typeof a.workId === "string" ? a.workId : undefined,
              jobId: typeof a.jobId === "string" ? a.jobId : undefined,
              groupId: typeof a.groupId === "string" ? a.groupId : undefined,
              force: a.force === true,
            }),
            a.format,
          );
        }
        const params = {
          platform: typeof a.platform === "string" ? a.platform : undefined,
          accountId: typeof a.accountId === "string" ? a.accountId : undefined,
          workId: typeof a.workId === "string" ? a.workId : undefined,
          jobId: typeof a.jobId === "string" ? a.jobId : undefined,
          groupId: typeof a.groupId === "string" ? a.groupId : undefined,
          days: typeof a.days === "number" ? a.days : 30,
        };
        try {
          return jsonResult(await bridgeAnalyticsSnapshots(params), a.format);
        } catch {
          return jsonResult(
            {
              accounts: getAccountMetricsSummary({
                accountKey: params.accountId,
                platform: params.platform,
                groupId: params.groupId,
                days: params.days,
              }),
              works: getWorkMetricsSummary({
                workId: params.workId,
                jobId: params.jobId,
                accountKey: params.accountId,
                platform: params.platform,
                groupId: params.groupId,
                days: params.days,
              }),
            },
            a.format,
          );
        }
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_official_api_health": {
      const params = {
        provider: typeof a.provider === "string" ? a.provider : undefined,
        accountId: typeof a.accountId === "string" ? a.accountId : undefined,
        probeRemote: a.probeRemote === true,
      };
      return jsonResult(await checkOfficialApiHealth(params), a.format);
    }

    case "postpilot_platform_options": {
      const platform = typeof a.platform === "string" ? a.platform.trim() : "";
      if (!platform) return bridgeFailure(new Error("INVALID_INPUT"));
      const op = a.action === "values" || a.action === "create" ? a.action : "sources";
      try {
        if (op === "sources") {
          return jsonResult({ platform, sources: listDynamicOptionSources(platform) }, a.format);
        }
        const source = typeof a.source === "string" ? a.source.trim() : "";
        if (!source) return bridgeFailure(new Error("INVALID_INPUT"));
        if (op === "create") {
          const payload =
            a.payload && typeof a.payload === "object" && !Array.isArray(a.payload)
              ? (a.payload as Record<string, unknown>)
              : {};
          return jsonResult(
            await createDynamicOptionValue(platform, source, payload, {
              accountId: typeof a.accountId === "string" ? a.accountId : undefined,
            }),
            a.format,
          );
        }
        const params = {
          platform,
          source,
          query: typeof a.query === "string" ? a.query : undefined,
          regionCode: typeof a.regionCode === "string" ? a.regionCode : undefined,
          accountId: typeof a.accountId === "string" ? a.accountId : undefined,
          live: a.live === true,
        };
        return jsonResult(await getDynamicOptionValues(platform, source, params), a.format);
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_hybrid_route_preview": {
      const platform = typeof a.platform === "string" ? a.platform.trim() : "";
      if (!platform) return bridgeFailure(new Error("INVALID_INPUT"));
      const executionPreference: ExecutionPreference | undefined =
        a.executionPreference === "auto" ||
        a.executionPreference === "local_extension" ||
        a.executionPreference === "cloud_residential" ||
        a.executionPreference === "official_api"
          ? a.executionPreference
          : undefined;
      const xUrlMode: XUrlLinkMode | undefined =
        a.xUrlMode === "auto" || a.xUrlMode === "route_browser" || a.xUrlMode === "strip_to_first_comment"
          ? a.xUrlMode
          : undefined;
      const payload = {
        platform,
        ...(typeof a.title === "string" ? { title: a.title } : {}),
        ...(typeof a.content === "string" ? { content: a.content } : {}),
        ...(typeof a.description === "string" ? { description: a.description } : {}),
        ...(typeof a.firstComment === "string" ? { firstComment: a.firstComment } : {}),
        ...(typeof a.scheduledAt === "string" ? { scheduledAt: a.scheduledAt } : {}),
        ...(executionPreference ? { executionPreference } : {}),
        ...(xUrlMode ? { xUrlMode } : {}),
        ...(typeof a.hasActiveResidentialSlot === "boolean"
          ? { hasActiveResidentialSlot: a.hasActiveResidentialSlot }
          : {}),
        ...(typeof a.localExtensionOnline === "boolean" ? { localExtensionOnline: a.localExtensionOnline } : {}),
        ...(typeof a.officialApiConfigured === "boolean" ? { officialApiConfigured: a.officialApiConfigured } : {}),
        ...(typeof a.wechatMpConfigured === "boolean" ? { wechatMpConfigured: a.wechatMpConfigured } : {}),
        ...(a.useCloud === true ? { useCloud: true } : {}),
      };
      try {
        return jsonResult(await bridgeRoutingPreview(payload), a.format);
      } catch {
        const scheduledAtMs = typeof a.scheduledAt === "string" ? Date.parse(a.scheduledAt) : undefined;
        return jsonResult(
          {
            decision: routePublishExecution({
              ...payload,
              ...(typeof scheduledAtMs === "number" && Number.isFinite(scheduledAtMs) ? { scheduledAtMs } : {}),
            }),
          },
          a.format,
        );
      }
    }

    case "postpilot_cloud_runner_status": {
      try {
        return jsonResult(await bridgeCloudRunnerStatus(), a.format);
      } catch {
        return jsonResult(
          {
            ...(await getCloudRunnerConfigSummary()),
            running: false,
            localExtensionOnline: false,
          },
          a.format,
        );
      }
    }

    case "postpilot_cloud_residential_slots": {
      const op = a.action === "provision" ? "provision" : "list";
      try {
        if (op === "provision") {
          const channel = typeof a.channel === "string" ? a.channel.trim() : "";
          if (!channel) return bridgeFailure(new Error("INVALID_INPUT"));
          const region: CloudResidentialSlotRegion | undefined =
            a.region === "us" || a.region === "cn" || a.region === "eu" || a.region === "sg" || a.region === "jp"
              ? a.region
              : undefined;
          const proxyProvider: CloudResidentialProxyProvider | undefined =
            a.proxyProvider === "brightdata_isp" ||
            a.proxyProvider === "byo_static" ||
            a.proxyProvider === "managed_pool"
              ? a.proxyProvider
              : undefined;
          const payload = {
            channel,
            ...(typeof a.accountLabel === "string" ? { accountLabel: a.accountLabel } : {}),
            ...(region ? { region } : {}),
            ...(proxyProvider ? { proxyProvider } : {}),
            ...(typeof a.proxyHost === "string" ? { proxyHost: a.proxyHost } : {}),
            ...(typeof a.proxyPort === "number" ? { proxyPort: a.proxyPort } : {}),
            ...(typeof a.proxyUsername === "string" ? { proxyUsername: a.proxyUsername } : {}),
            ...(typeof a.proxyPassword === "string" ? { proxyPassword: a.proxyPassword } : {}),
          };
          try {
            return jsonResult(await bridgeResidentialSlotCreate(payload), a.format);
          } catch (bridgeErr) {
            const cfg = await readCloudRunnerConfig();
            if (!cfg) return bridgeFailure(bridgeErr);
            const client = new CloudPullClient({
              baseUrl: cfg.origin,
              bearerToken: cfg.apiKey,
              runnerId: cfg.runnerId,
              channels: cfg.channels,
            });
            return jsonResult(await client.provisionCloudResidentialSlot(payload), a.format);
          }
        }
        const filter = {
          ...(typeof a.channel === "string" && a.channel.trim() ? { channel: a.channel.trim() } : {}),
          ...(typeof a.status === "string" && a.status.trim() ? { status: a.status.trim() } : {}),
        };
        try {
          return jsonResult(await bridgeResidentialSlotsList(filter), a.format);
        } catch {
          const cfg = await readCloudRunnerConfig();
          if (!cfg) {
            return jsonResult(
              {
                configured: false,
                origin: resolveCloudControlOrigin(),
                slots: [],
                hint: "Pair with https://cast.pulseagent.io via `postpilot cloud:pair` or Agent Hub Panel 3d.",
              },
              a.format,
            );
          }
          const client = new CloudPullClient({
            baseUrl: cfg.origin,
            bearerToken: cfg.apiKey,
            runnerId: cfg.runnerId,
            channels: cfg.channels,
          });
          return jsonResult(await client.listCloudResidentialSlots(filter), a.format);
        }
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_inbound_sync_status": {
      const wantInbox =
        a.includeInbox === true ||
        (typeof a.inboxStatus === "string" && a.inboxStatus.trim().length > 0) ||
        (typeof a.sourceKind === "string" && a.sourceKind.trim().length > 0);
      const wantAudit = a.includeAudit === true;
      const inboxStatus = typeof a.inboxStatus === "string" && a.inboxStatus.trim() ? a.inboxStatus.trim() : undefined;
      const sourceKind = typeof a.sourceKind === "string" && a.sourceKind.trim() ? a.sourceKind.trim() : undefined;
      const limit = typeof a.limit === "number" && Number.isFinite(a.limit) ? a.limit : undefined;

      if (hasLocalBridgeConfig()) {
        try {
          const base = await bridgeInboundSyncStatus();
          const out: Record<string, unknown> = { ...base };
          if (wantInbox) {
            out.inbox = await bridgeInboundSyncInbox({ status: inboxStatus, sourceKind, limit });
          }
          if (wantAudit) {
            out.audit = await bridgeInboundSyncAudit(limit);
          }
          return jsonResult(out, a.format);
        } catch {
          // Fall back to local orchestrator below
        }
      }

      clearInboundSyncCache();
      const orchestrator = new InboundSyncOrchestrator();
      const out: Record<string, unknown> = {
        store: loadInboundSyncStore(),
        status: orchestrator.getStatus(),
        shortcut: orchestrator.buildIosShortcutBlueprint(),
      };
      if (wantInbox) {
        out.inbox = {
          items: orchestrator.listInbox({
            ...(inboxStatus ? { status: inboxStatus as SyncInboxItemStatus } : {}),
            ...(sourceKind ? { sourceKind: sourceKind as InboundSourceKind } : {}),
            ...(limit !== undefined ? { limit } : {}),
          }),
        };
      }
      if (wantAudit) {
        out.audit = { entries: orchestrator.listAudit(limit ?? 100) };
      }
      return jsonResult(out, a.format);
    }

    case "postpilot_inbound_sync_rules": {
      const action =
        a.action === "upsert" || a.action === "delete" || a.action === "config" || a.action === "list"
          ? a.action
          : "list";
      try {
        if (action === "list") {
          if (hasLocalBridgeConfig()) {
            try {
              return jsonResult(await bridgeInboundSyncRules(), a.format);
            } catch {
              // Fall back to local orchestrator below
            }
          }
          clearInboundSyncCache();
          const orchestrator = new InboundSyncOrchestrator();
          return jsonResult({ rules: orchestrator.listRules(), status: orchestrator.getStatus() }, a.format);
        }

        if (action === "config") {
          const cfgPayload = {
            ...(typeof a.globalEnabled === "boolean" ? { globalEnabled: a.globalEnabled } : {}),
            ...(typeof a.passiveBrowserCaptureEnabled === "boolean"
              ? { passiveBrowserCaptureEnabled: a.passiveBrowserCaptureEnabled }
              : {}),
            ...(typeof a.sourceKind === "string" && a.sourceKind.trim() ? { sourceKind: a.sourceKind.trim() } : {}),
            ...(typeof a.enabled === "boolean" ? { enabled: a.enabled } : {}),
            ...(typeof a.folderPath === "string" ? { folderPath: a.folderPath } : {}),
            ...(typeof a.feedUrl === "string" ? { feedUrl: a.feedUrl } : {}),
            ...(typeof a.channelId === "string" ? { channelId: a.channelId } : {}),
            ...(typeof a.blueskyActor === "string" ? { blueskyActor: a.blueskyActor } : {}),
            ...(typeof a.ownerWxid === "string" ? { ownerWxid: a.ownerWxid } : {}),
            ...(typeof a.decryptedVaultDir === "string" ? { decryptedVaultDir: a.decryptedVaultDir } : {}),
            ...(typeof a.wechatMpAccountId === "string" ? { wechatMpAccountId: a.wechatMpAccountId } : {}),
            ...(typeof a.wecomCreator === "string" ? { wecomCreator: a.wecomCreator } : {}),
            ...(a.wecomFilterType === 0 || a.wecomFilterType === 1 || a.wecomFilterType === 2
              ? { wecomFilterType: a.wecomFilterType as 0 | 1 | 2 }
              : {}),
            ...(typeof a.pollIntervalMinutes === "number" ? { pollIntervalMinutes: a.pollIntervalMinutes } : {}),
            ...(typeof a.name === "string" ? { name: a.name } : {}),
            ...(Array.isArray(a.targetPlatforms)
              ? { targetPlatforms: a.targetPlatforms.map((p: unknown) => String(p)).filter(Boolean) }
              : {}),
          };
          if (hasLocalBridgeConfig()) {
            try {
              return jsonResult(await bridgeInboundSyncConfig(cfgPayload), a.format);
            } catch {
              // Fall back to local orchestrator below
            }
          }
          return jsonResult(applyLocalInboundSyncConfig(cfgPayload), a.format);
        }

        if (action === "delete") {
          const ruleId =
            typeof a.id === "string" && a.id.trim()
              ? a.id.trim()
              : typeof a.ruleId === "string" && a.ruleId.trim()
                ? a.ruleId.trim()
                : "";
          if (!ruleId) return bridgeFailure(new Error("INVALID_INPUT"));
          if (hasLocalBridgeConfig()) {
            try {
              return jsonResult(await bridgeInboundSyncDeleteRule(ruleId), a.format);
            } catch {
              // Fall back to local orchestrator below
            }
          }
          clearInboundSyncCache();
          const orchestrator = new InboundSyncOrchestrator();
          const deleted = orchestrator.deleteRule(ruleId);
          return jsonResult({ ...deleted, rules: orchestrator.listRules() }, a.format);
        }

        // action === "upsert"
        const baseRule =
          a.rule && typeof a.rule === "object" && !Array.isArray(a.rule) ? (a.rule as Record<string, unknown>) : {};
        const ruleId =
          typeof a.id === "string" && a.id.trim()
            ? a.id.trim()
            : typeof a.ruleId === "string" && a.ruleId.trim()
              ? a.ruleId.trim()
              : typeof baseRule.id === "string" && baseRule.id.trim()
                ? baseRule.id.trim()
                : undefined;
        const rulePayload: Record<string, unknown> = {
          ...baseRule,
          ...(ruleId ? { id: ruleId } : {}),
          ...(typeof a.name === "string" ? { name: a.name } : {}),
          ...(typeof a.enabled === "boolean" ? { enabled: a.enabled } : {}),
          ...(typeof a.sourceKind === "string" ? { sourceKind: a.sourceKind } : {}),
          ...(typeof a.sourcePlatform === "string" ? { sourcePlatform: a.sourcePlatform } : {}),
          ...(a.sourceConfig && typeof a.sourceConfig === "object" && !Array.isArray(a.sourceConfig)
            ? { sourceConfig: a.sourceConfig }
            : {}),
          ...(Array.isArray(a.targetPlatforms) ? { targetPlatforms: a.targetPlatforms } : {}),
          ...(typeof a.deliveryMode === "string" ? { deliveryMode: a.deliveryMode } : {}),
          ...(Array.isArray(a.triggerTags) ? { triggerTags: a.triggerTags } : {}),
          ...(typeof a.stripTriggerTags === "boolean" ? { stripTriggerTags: a.stripTriggerTags } : {}),
          ...(Array.isArray(a.verbatimTags) ? { verbatimTags: a.verbatimTags } : {}),
          ...(typeof a.verbatimDefault === "boolean" ? { verbatimDefault: a.verbatimDefault } : {}),
          ...(typeof a.graceWindowMinutes === "number" ? { graceWindowMinutes: a.graceWindowMinutes } : {}),
          ...(typeof a.minGapMinutes === "number" ? { minGapMinutes: a.minGapMinutes } : {}),
          ...(Array.isArray(a.digestPlatforms) ? { digestPlatforms: a.digestPlatforms } : {}),
          ...(Array.isArray(a.draftOnlyPlatforms) ? { draftOnlyPlatforms: a.draftOnlyPlatforms } : {}),
          ...(Array.isArray(a.excludeKeywords) ? { excludeKeywords: a.excludeKeywords } : {}),
          ...(typeof a.brandVoiceGroupId === "string" ? { brandVoiceGroupId: a.brandVoiceGroupId } : {}),
          ...(typeof a.allowMediaPassThrough === "boolean" ? { allowMediaPassThrough: a.allowMediaPassThrough } : {}),
        };
        if (hasLocalBridgeConfig()) {
          try {
            return jsonResult(await bridgeInboundSyncSaveRule(rulePayload), a.format);
          } catch {
            // Fall back to local orchestrator below
          }
        }
        clearInboundSyncCache();
        const orchestrator = new InboundSyncOrchestrator();
        const rule = orchestrator.upsertRule(rulePayload as Partial<SyncRule> & { id?: string });
        return jsonResult({ rule, rules: orchestrator.listRules() }, a.format);
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_inbound_sync_capture": {
      const action = a.action === "poll" ? "poll" : "capture";
      try {
        if (action === "poll") {
          const pollPayload = {
            ...(typeof a.sourceKind === "string" && a.sourceKind.trim() ? { sourceKind: a.sourceKind.trim() } : {}),
            ...(typeof a.ruleId === "string" && a.ruleId.trim() ? { ruleId: a.ruleId.trim() } : {}),
          };
          return jsonResult(await bridgeInboundSyncPoll(pollPayload), a.format);
        }

        const explicitVisibility =
          a.visibility !== undefined ? (sanitizeInboundVisibilityInput(a.visibility) ?? "unknown") : undefined;
        const capturePayload: Record<string, unknown> = {
          ...(typeof a.originPlatform === "string" ? { originPlatform: a.originPlatform } : {}),
          ...(typeof a.sourceKind === "string" ? { sourceKind: a.sourceKind } : {}),
          ...(typeof a.originNativeId === "string" ? { originNativeId: a.originNativeId } : {}),
          ...(typeof a.title === "string" ? { title: a.title } : {}),
          ...(typeof a.content === "string" ? { content: a.content } : {}),
          ...(explicitVisibility !== undefined ? { visibility: explicitVisibility } : {}),
          ...(Array.isArray(a.tags) ? { tags: a.tags } : {}),
          ...(Array.isArray(a.links) ? { links: a.links } : {}),
          ...(Array.isArray(a.imagePaths) ? { imagePaths: a.imagePaths } : {}),
          ...(Array.isArray(a.imageUrls) ? { imageUrls: a.imageUrls } : {}),
          ...(typeof a.videoPath === "string" ? { videoPath: a.videoPath } : {}),
          ...(typeof a.sourceUrl === "string" ? { sourceUrl: a.sourceUrl } : {}),
          ...(typeof a.createdAt === "string" ? { createdAt: a.createdAt } : {}),
          ...(Array.isArray(a.targetPlatforms) ? { targetPlatforms: a.targetPlatforms } : {}),
          ...(typeof a.deliveryMode === "string" ? { deliveryMode: a.deliveryMode } : {}),
          ...(typeof a.verbatim === "boolean" ? { verbatim: a.verbatim } : {}),
          ...(typeof a.ruleId === "string" && a.ruleId.trim() ? { ruleId: a.ruleId.trim() } : {}),
          ...(typeof a.force === "boolean" ? { force: a.force } : {}),
          ...(typeof a.useAi === "boolean" ? { useAi: a.useAi } : {}),
        };
        if (hasLocalBridgeConfig()) {
          try {
            return jsonResult(await bridgeInboundSyncCapture(capturePayload), a.format);
          } catch {
            // Fall back to local orchestrator below
          }
        }
        return jsonResult(await captureInboundLocally(capturePayload), a.format);
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    case "postpilot_inbound_sync_decide": {
      const id = typeof a.id === "string" ? a.id.trim() : "";
      const action =
        a.action === "approve" || a.action === "digest" || a.action === "reject" || a.action === "cancel"
          ? a.action
          : "";
      if (!id || !action) return bridgeFailure(new Error("INVALID_INPUT"));
      const note = typeof a.note === "string" ? a.note : undefined;
      const selectedPlatforms = Array.isArray(a.selectedPlatforms)
        ? a.selectedPlatforms.map((p: unknown) => String(p)).filter(Boolean)
        : undefined;
      const overrides =
        a.overrides && typeof a.overrides === "object" && !Array.isArray(a.overrides)
          ? (a.overrides as Record<string, { title?: string; content?: string; tags?: string[] }>)
          : undefined;
      try {
        if (hasLocalBridgeConfig()) {
          try {
            if (action === "approve") {
              return jsonResult(await bridgeInboundSyncApprove(id, { selectedPlatforms, overrides, note }), a.format);
            }
            if (action === "digest") {
              return jsonResult(await bridgeInboundSyncDigest(id, note ? { note } : undefined), a.format);
            }
            if (action === "reject") {
              return jsonResult(await bridgeInboundSyncReject(id, note ? { note } : undefined), a.format);
            }
            return jsonResult(await bridgeInboundSyncCancel(id, note ? { note } : undefined), a.format);
          } catch {
            // Fall back to local orchestrator below
          }
        }
        clearInboundSyncCache();
        const orchestrator = new InboundSyncOrchestrator();
        if (action === "approve") {
          return jsonResult(await orchestrator.approveInboxItem(id, { selectedPlatforms, overrides, note }), a.format);
        }
        if (action === "digest") {
          return jsonResult(orchestrator.digestInboxItem(id, note), a.format);
        }
        if (action === "reject") {
          return jsonResult({ item: orchestrator.rejectInboxItem(id, note) }, a.format);
        }
        return jsonResult({ item: orchestrator.cancelGraceItem(id, note) }, a.format);
      } catch (error) {
        return bridgeFailure(error);
      }
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
});

const transport = new StdioServerTransport();
server.connect(transport).then(() => {
  console.error("PostPilot MCP Server started");
});
