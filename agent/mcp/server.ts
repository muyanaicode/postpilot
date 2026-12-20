// PostPilot MCP Server
// 将 Chrome 扩展的发布能力暴露为 MCP 工具，供 AI Agent 调用

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  bridgeAccountGroups,
  bridgeAccounts,
  bridgeAnalyticsPlatform,
  bridgeAnalyticsPost,
  bridgeAssignAccountGroup,
  bridgeCapabilities,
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
  bridgeQueueResume,
  bridgeQueueSetMode,
  bridgeQueueStatus,
  bridgeQueueUpdate,
  bridgeRateLimits,
  bridgeRecipes,
  bridgeRemoveConnectedAccount,
  bridgeSyncRecipes,
  bridgeTask,
  bridgeUpdateConnectedAccount,
  bridgeWeChatMpPublish,
} from "../bridge/client.js";
import { lint, ruleAdapt } from "../core/adapt.js";
import {
  checkEvergreenEligibility,
  getPlatformIntegrationSettings,
  listEvergreenHistory,
  listPlatformIntegrationSettings,
  recordEvergreenDispatch,
  triggerPlatformIntegrationTool,
} from "../core/platform-settings.js";
import { getProfile, listPlatforms } from "../core/profiles.js";

const server = new Server({ name: "postpilot", version: "1.0.0" }, { capabilities: { tools: {} } });

const TOOLS = [
  {
    name: "postpilot_list_platforms",
    description: "列出当前已配置的内容画像，不代表已接通真实发布",
    inputSchema: { type: "object" as const, properties: {} },
  },
  {
    name: "postpilot_adapt_content",
    description: "按当前画像进行规则适配；AI 连接尚未接通",
    inputSchema: {
      type: "object" as const,
      properties: {
        title: { type: "string", description: "母稿标题" },
        content: { type: "string", description: "母稿正文" },
        tags: { type: "array", items: { type: "string" }, description: "标签" },
        platforms: { type: "array", items: { type: "string" }, description: "目标平台 key 列表" },
        useAI: { type: "boolean", default: false, description: "是否使用 AI 适配" },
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
    name: "postpilot_official_api_config",
    description:
      "读取、保存或删除海外官方 API（YouTube Data API v3 / LinkedIn Posts API v2 / X API v2）本地凭据（0600 存储，绝不回显明文；默认开启配额/限流自动回退本地浏览器）。",
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["get", "save", "delete"], default: "get" },
        id: { type: "string", description: "可选：连接器 ID" },
        provider: { type: "string", enum: ["youtube", "linkedin", "x"], description: "官方 API 平台" },
        label: { type: "string" },
        enabled: { type: "boolean", default: true },
        fallbackToBrowser: { type: "boolean", default: true },
        clientId: { type: "string" },
        clientSecret: { type: "string" },
        accessToken: { type: "string" },
        refreshToken: { type: "string" },
        authorUrn: { type: "string", description: "可选：LinkedIn urn:li:person:... 或 urn:li:organization:..." },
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
      "常青内容 30 天防刷屏循环台账：检查某篇内容在指定平台是否已过冷却期（check）、登记一次已发记录（record）或查看历史（history）。",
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
];

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

const unavailable = (operation: string) => ({
  isError: true,
  content: [
    {
      type: "text" as const,
      text: JSON.stringify({
        error: { code: "CAPABILITY_NOT_CONNECTED", message: `${operation}尚未接通，本次未执行。` },
      }),
    },
  ],
});

const jsonResult = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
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

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  const a = (args || {}) as Record<string, any>;

  switch (name) {
    case "postpilot_list_platforms": {
      const profiles = listPlatforms().map((key) => {
        const p = getProfile(key)!;
        return { key, titleMax: p.titleMax, bodyMax: p.bodyMax, tagMax: p.tagMax, tone: p.tone, lang: p.lang };
      });
      try {
        const platforms = await bridgePlatforms();
        return jsonResult({ source: "extension", platforms, count: platforms.length, profiles });
      } catch (error) {
        return jsonResult({
          source: "local-profiles",
          platforms: profiles,
          count: profiles.length,
          bridgeError: error instanceof Error ? error.message : String(error),
        });
      }
    }

    case "postpilot_adapt_content": {
      const { title, content, tags, platforms: platformKeys, useAI } = a;
      if (useAI) return unavailable("AI 适配");
      const master = { title, content, tags };
      const variants: Record<string, any> = {};

      // Rule-based adaptation
      for (const key of platformKeys) {
        const profile = getProfile(key);
        if (profile) {
          variants[key] = ruleAdapt(master, profile);
        }
      }

      return { content: [{ type: "text", text: JSON.stringify({ variants, count: Object.keys(variants).length }) }] };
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

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
});

const transport = new StdioServerTransport();
server.connect(transport).then(() => {
  console.error("PostPilot MCP Server started");
});
