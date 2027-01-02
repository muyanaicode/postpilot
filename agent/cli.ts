import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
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
  bridgeCloudRunnerSaveConfig,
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
  bridgeHealth,
  bridgeInboundSyncApprove,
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
  bridgeLlmGetConfig,
  bridgeLlmSaveConfig,
  bridgeMaterialArchive,
  bridgeMaterialDelete,
  bridgeMaterialPickOptimal,
  bridgeMaterialSave,
  bridgeMaterialsList,
  bridgeMediaLibraryAdd,
  bridgeMediaLibraryDelete,
  bridgeMediaLibraryList,
  bridgeOfficialApiDeleteConfig,
  bridgeOfficialApiGetConfig,
  bridgeOfficialApiPublish,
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
  bridgeQueueRecoverablePaused,
  bridgeQueueReplaceAttachments,
  bridgeQueueReschedule,
  bridgeQueueResume,
  bridgeQueueSetMode,
  bridgeQueueStatus,
  bridgeQueueTick,
  bridgeQueueUpdate,
  bridgeQueueUpdatePublished,
  bridgeRateLimits,
  bridgeRecipes,
  bridgeReloadExtension,
  bridgeRemoveConnectedAccount,
  bridgeResidentialSlotCreate,
  bridgeResidentialSlotsList,
  bridgeRoutingPreview,
  bridgeStageDurableUpload,
  bridgeStyleMemoryAdd,
  bridgeStyleMemoryDelete,
  bridgeStyleMemoryDistill,
  bridgeStyleMemoryUpdate,
  bridgeSyncRecipes,
  bridgeTask,
  bridgeUpdateConnectedAccount,
  bridgeWeChatMpDeleteConfig,
  bridgeWeChatMpGetConfig,
  bridgeWeChatMpPublish,
  bridgeWeChatMpSaveConfig,
  bridgeWeComMomentsDeleteConfig,
  bridgeWeComMomentsGetConfig,
  bridgeWeComMomentsListStaff,
  bridgeWeComMomentsPublish,
  bridgeWeComMomentsSaveConfig,
  bridgeWorkspaceUi,
} from "./bridge/client.js";
import {
  CloudPullClient,
  type CloudResidentialProxyProvider,
  type CloudResidentialSlotRegion,
  type RunnerExecutionResult,
  type RunnerJobLease,
  getCloudRunnerConfigSummary,
  readCloudRunnerConfig,
  resolveCloudControlOrigin,
  saveCloudRunnerConfig,
} from "./bridge/cloud-pull-client.js";
import { type ContentMedia, lint } from "./core/adapt.js";
import {
  type CoverResolutionTier,
  type MediaConstraintMeta,
  type RepurposeMode,
  calcEffectiveLimitsDetailed,
  generateSrtSubtitles,
  repurposeWithAI,
} from "./core/ai-repurpose.js";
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
} from "./core/brand-voice.js";
import { getAccountMetricsSummary, getWorkMetricsSummary } from "./core/calendar-analytics.js";
import type {
  InboundCaptureWebhookPayload,
  InboundDeliveryMode,
  InboundSourceKind,
  InboundVisibility,
  SyncInboxItemStatus,
  SyncRule,
} from "./core/inbound-sync-types.js";
import { InboundSyncOrchestrator, clearInboundSyncCache, loadInboundSyncStore } from "./core/inbound-sync.js";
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
  updateMaterialPack,
} from "./core/material-library.js";
import {
  checkEvergreenEligibility,
  createDynamicOptionValue,
  getDynamicOptionValues,
  getPlatformIntegrationSettings,
  listDynamicOptionSources,
  listPlatformIntegrationSettings,
  recordEvergreenDispatch,
  triggerPlatformIntegrationTool,
} from "./core/platform-settings.js";
import { getProfile, listPlatforms } from "./core/profiles.js";
import {
  type CoreChannelId,
  type ExecutionPreference,
  isCoreChannel,
  isLongTailEnabled,
  isPlatformAllowed,
  listCoreChannelIds,
  resolveCoreChannelId,
} from "./core/top18-channels.js";
import { type XUrlLinkMode, routePublishExecution } from "./engines/hybrid-router.js";
import { checkOfficialApiHealth, getLocalOfficialApiConfigSummary } from "./engines/official-apis.js";
import { getLocalWeChatMpConfigSummary } from "./engines/wechat-mp.js";
import { normalizeWebhookCapturePayload } from "./ingest/official-rss-sources.js";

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

let cliOutputFormat: "json" | "yaml" = "json";

function fail(code: string): never {
  throw new Error(code);
}
const number = (value: unknown) =>
  value === undefined
    ? 0
    : typeof value === "number" && Number.isSafeInteger(value) && value >= 0
      ? value
      : fail("INVALID_INPUT");

async function readInput(values: { input?: string }): Promise<Record<string, unknown>> {
  if (!values.input && process.stdin.isTTY) fail("INVALID_INPUT");
  const raw = values.input
    ? await readFile(values.input, "utf8")
    : await new Promise<string>((resolve, reject) => {
        let text = "";
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", (chunk: string) => {
          text += chunk;
        });
        process.stdin.on("end", () => resolve(text));
        process.stdin.on("error", reject);
      });
  if (!raw.trim()) fail("INVALID_INPUT");
  const data = JSON.parse(raw);
  if (!data || typeof data !== "object" || Array.isArray(data)) fail("INVALID_INPUT");
  return data as Record<string, unknown>;
}

async function readOptionalInput(values: { input?: string }): Promise<Record<string, unknown>> {
  if (!values.input && process.stdin.isTTY) return {};
  const raw = values.input
    ? await readFile(values.input, "utf8")
    : await new Promise<string>((resolve, reject) => {
        let text = "";
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", (chunk: string) => {
          text += chunk;
        });
        process.stdin.on("end", () => resolve(text));
        process.stdin.on("error", reject);
      });
  if (!raw.trim()) return {};
  const data = JSON.parse(raw);
  if (!data || typeof data !== "object" || Array.isArray(data)) fail("INVALID_INPUT");
  return data as Record<string, unknown>;
}

function parseMediaCsvList(raw?: string): string[] {
  if (!raw || !raw.trim()) return [];
  return raw
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => (/^(?:https?:\/\/|file:\/\/|data:|blob:)/i.test(p) ? p : resolve(p)));
}

function splitMediaPathsToPayload(paths: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const imagePaths: string[] = [];
  for (const p of paths) {
    if (/\.(?:mp4|mov|m4v|webm|mkv)(?:$|\?)/i.test(p)) {
      if (!out.videoPath) out.videoPath = p;
    } else if (/\.(?:mp3|m4a|wav|ogg|aac|flac)(?:$|\?)/i.test(p)) {
      if (!out.audioPath) out.audioPath = p;
    } else {
      imagePaths.push(p);
    }
  }
  if (imagePaths.length > 0) out.imagePaths = imagePaths;
  return out;
}

function resolveTargetDescriptor(rawTarget: string): { platform: string; accountId?: string } {
  const trimmed = rawTarget.trim();
  const schema = getPlatformIntegrationSettings(trimmed);
  if (trimmed.includes(":")) {
    return { platform: schema.canonicalPlatformId, accountId: trimmed };
  }
  const upper = trimmed.toUpperCase();
  if (/^(?:VIDEO|DYNAMIC|ARTICLE|PODCAST)_/.test(upper)) {
    return { platform: upper };
  }
  return { platform: schema.canonicalPlatformId };
}

function convertPostizCampaignJsonToEnqueueRequest(raw: Record<string, unknown>): Record<string, unknown> {
  if (Array.isArray(raw.items) || Array.isArray(raw.platforms)) {
    return raw;
  }
  const scheduleMode = raw.type === "draft" ? "draft" : "schedule";
  const baseDate = typeof raw.date === "string" ? raw.date : undefined;
  const rawPosts = Array.isArray(raw.posts) ? raw.posts : [];
  const items: Record<string, unknown>[] = [];
  for (const entry of rawPosts) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    const targetRef =
      typeof (rec.integration as { id?: unknown } | undefined)?.id === "string"
        ? String((rec.integration as { id: string }).id)
        : typeof rec.provider === "string"
          ? rec.provider
          : typeof rec.platform === "string"
            ? rec.platform
            : "";
    if (!targetRef) continue;
    const target = resolveTargetDescriptor(targetRef);
    const segments = Array.isArray(rec.value) ? rec.value : Array.isArray(rec.post) ? rec.post : [];
    const firstSeg = (segments[0] && typeof segments[0] === "object" ? segments[0] : {}) as Record<string, unknown>;
    const extractSegMedia = (seg: Record<string, unknown>): string[] => {
      const imgs = Array.isArray(seg.image) ? seg.image : Array.isArray(seg.media) ? seg.media : [];
      return imgs
        .map((m) =>
          typeof m === "string" ? m : m && typeof m === "object" ? String((m as { path?: unknown }).path ?? "") : "",
        )
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => (/^(?:https?:\/\/|file:\/\/|data:|blob:)/i.test(p) ? p : resolve(p)));
    };
    const mainMedia = splitMediaPathsToPayload(extractSegMedia(firstSeg));
    const comments = segments.slice(1).flatMap((segRaw) => {
      if (!segRaw || typeof segRaw !== "object") return [];
      const seg = segRaw as Record<string, unknown>;
      const content = typeof seg.content === "string" ? seg.content.trim() : "";
      if (!content) return [];
      const mediaPaths = extractSegMedia(seg);
      const delay =
        typeof seg.delay === "number" && Number.isFinite(seg.delay) ? Math.max(0, Math.floor(seg.delay)) : 0;
      return [{ content, ...(mediaPaths.length ? { mediaPaths } : {}), delayMinutes: delay }];
    });
    const settingsObj =
      rec.settings && typeof rec.settings === "object" && !Array.isArray(rec.settings)
        ? (rec.settings as Record<string, unknown>)
        : undefined;
    const explicitTitle =
      typeof rec.title === "string" ? rec.title : typeof settingsObj?.title === "string" ? settingsObj.title : "";
    items.push({
      platforms: [target.platform],
      ...(target.accountId ? { accountId: target.accountId } : {}),
      ...(typeof rec.group === "string"
        ? { groupId: rec.group }
        : typeof raw.group === "string"
          ? { groupId: raw.group }
          : {}),
      title: explicitTitle,
      content: typeof firstSeg.content === "string" ? firstSeg.content : "",
      ...(baseDate ? { scheduledPublishTime: baseDate } : {}),
      scheduleMode,
      ...(settingsObj ? { settings: settingsObj } : {}),
      ...(comments.length > 0 ? { comments } : {}),
      ...mainMedia,
    });
  }
  if (!items.length) fail("INVALID_INPUT");
  return {
    ...(typeof raw.seriesId === "string" ? { seriesId: raw.seriesId } : {}),
    scheduleMode,
    items,
  };
}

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
    allowLocalFilePaths: true,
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

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      input: { type: "string" },
      brand: { type: "string" },
      platform: { type: "string" },
      label: { type: "string" },
      profile: { type: "string" },
      id: { type: "string" },
      "account-id": { type: "string" },
      "profile-id": { type: "string" },
      default: { type: "boolean" },
      title: { type: "string" },
      content: { type: "string", short: "c", multiple: true },
      media: { type: "string", short: "m", multiple: true },
      alt: { type: "string", multiple: true },
      date: { type: "string", short: "s" },
      type: { type: "string", short: "t" },
      integrations: { type: "string", short: "i" },
      delay: { type: "string", short: "d" },
      days: { type: "string" },
      data: { type: "string" },
      json: { type: "string", short: "j" },
      settings: { type: "string" },
      status: { type: "string" },
      group: { type: "string" },
      customer: { type: "string" },
      startDate: { type: "string" },
      endDate: { type: "string" },
      "release-id": { type: "string" },
      "content-key": { type: "string" },
      "cooldown-days": { type: "string" },
      shortLink: { type: "boolean" },
      tags: { type: "string" },
      schedule: { type: "string" },
      statuses: { type: "string" },
      hash: { type: "string" },
      "ui-action": { type: "string" },
      "job-id": { type: "string" },
      "first-comment": { type: "string" },
      provider: { type: "string" },
      url: { type: "string" },
      comment: { type: "string" },
      format: { type: "string" },
      mode: { type: "string" },
      "target-lang": { type: "string" },
      "voice-preset": { type: "string" },
      "disable-memory": { type: "boolean" },
      "aspect-ratio": { type: "string" },
      tier: { type: "string" },
      file: { type: "string" },
      output: { type: "string" },
      category: { type: "string" },
      rule: { type: "string" },
      enabled: { type: "string" },
      favorite: { type: "boolean" },
      "max-use-count": { type: "string" },
      "preserve-time": { type: "boolean" },
      view: { type: "string" },
      force: { type: "boolean" },
      optimal: { type: "boolean" },
      source: { type: "string" },
      query: { type: "string" },
      region: { type: "string" },
      "work-id": { type: "string" },
      privacy: { type: "string" },
      "raw-prompt": { type: "string" },
      "hook-count": { type: "string" },
      "api-key": { type: "string" },
      origin: { type: "string" },
      "runner-id": { type: "string" },
      channels: { type: "string" },
      "lease-seconds": { type: "string" },
      channel: { type: "string" },
      preference: { type: "string" },
      "execution-preference": { type: "string" },
      "x-url-mode": { type: "string" },
      "has-residential-slot": { type: "boolean" },
      offline: { type: "boolean" },
      "official-api": { type: "boolean" },
      "wechat-mp": { type: "boolean" },
      "proxy-provider": { type: "string" },
      "proxy-host": { type: "string" },
      "proxy-port": { type: "string" },
      "proxy-user": { type: "string" },
      "proxy-pass": { type: "string" },
      cloud: { type: "boolean" },
      "no-start": { type: "boolean" },
      delete: { type: "boolean" },
      "source-kind": { type: "string" },
      visibility: { type: "string" },
      platforms: { type: "string" },
      verbatim: { type: "boolean" },
      enable: { type: "boolean" },
      disable: { type: "boolean" },
      note: { type: "string" },
      passive: { type: "boolean" },
      "rule-id": { type: "string" },
      limit: { type: "string" },
      folder: { type: "string" },
      "feed-url": { type: "string" },
      name: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.format === "yaml") cliOutputFormat = "yaml";
  const [command] = positionals;
  if (values.help || !command)
    return {
      commands: [
        "init",
        "daemon-status",
        "login",
        "whoami",
        "cloud pair",
        "cloud status",
        "cloud pull-once",
        "cloud pull-start",
        "cloud:pair",
        "cloud:status",
        "cloud:slots",
        "cloud:slot-create",
        "routing:preview",
        "platforms",
        "accounts",
        "account-connect",
        "account-update",
        "account-remove",
        "matrix",
        "rate-limits",
        "drafts",
        "draft",
        "draft-save",
        "draft-restore",
        "draft-delete",
        "publish",
        "status",
        "queue",
        "queue-enqueue",
        "queue-update",
        "queue-resume",
        "queue-heal",
        "queue-cancel",
        "queue-purge",
        "queue-rebalance",
        "queue-tick",
        "queue:reschedule",
        "queue:recoverable-paused",
        "workspace-ui",
        "extension-reload",
        "wechat-mp-config",
        "wechat-mp-publish",
        "wecom-moments-config",
        "wecom-moments-staff",
        "wecom-moments-publish",
        "official-api-config",
        "official-api-publish",
        "official-api:health",
        "post-comment",
        "recipes",
        "recipes-sync",
        "engine-publish",
        "adapt",
        "repurpose",
        "hooks",
        "translate",
        "subtitles",
        "limits",
        "lint",
        "calendar",
        "materials:list",
        "materials:save",
        "materials:delete",
        "materials:archive",
        "materials:pick",
        "media:list",
        "media:add",
        "media:delete",
        "voice:list",
        "voice:save",
        "voice:delete",
        "memory:list",
        "memory:add",
        "memory:toggle",
        "memory:delete",
        "memory:distill",
        "llm:config",
        "auth:status",
        "integrations:list",
        "integrations:groups",
        "integrations:group-assign",
        "integrations:settings",
        "integrations:trigger",
        "integrations:find-slot",
        "platform-options:sources",
        "platform-options:values",
        "platform-options:create",
        "upload",
        "posts:create",
        "posts:list",
        "posts:status",
        "posts:settings",
        "posts:attachments",
        "posts:update",
        "posts:delete",
        "posts:missing",
        "posts:connect",
        "analytics:platform",
        "analytics:post",
        "analytics:snapshots",
        "analytics:refresh",
        "evergreen:check",
        "evergreen:record",
        "sync:status",
        "sync:rules",
        "sync:capture",
        "sync:poll",
        "sync:inbox",
        "sync:approve",
        "sync:digest",
        "sync:reject",
        "sync:shortcut",
      ],
      input: "JSON via stdin or --input <file>; supports --format json|yaml",
      capabilities: {
        rules: true,
        ai: "local-byok-or-rule-fallback",
        iam: "rfc8628-device-flow",
        recipes: "ed25519-cloud",
        engines: ["dom-recipe", "biliup", "cdp", "wechat-mp-api", "wecom-moments-api", "official-apis-8"],
        inboundSync: "echosync-local-or-bridge",
        drafts: "bridge",
        publish: "bridge",
        accounts: "bridge",
        status: "bridge",
      },
    };
  if (command === "init" || command === "daemon-status") {
    const baseDir = typeof __dirname === "string" ? __dirname : process.cwd();
    const candidateRoot = resolve(baseDir, "..", "..");
    const repoRoot = existsSync(join(candidateRoot, "scripts", "agent-daemon.mjs"))
      ? candidateRoot
      : resolve(baseDir, "..");
    const daemonScript = join(repoRoot, "scripts", "agent-daemon.mjs");
    const sub = command === "init" ? "init" : "status";
    const run = spawnSync(process.execPath, [daemonScript, sub], { cwd: repoRoot, encoding: "utf8" });
    if (run.status !== 0) {
      throw new Error((run.stderr || run.stdout || `DAEMON_${sub.toUpperCase()}_FAILED`).trim());
    }
    try {
      return JSON.parse(run.stdout);
    } catch {
      return { output: run.stdout.trim() };
    }
  }
  const sessionPath = join(homedir(), ".postpilot", "cloud-session.json");
  if (command === "login") {
    const brand = values.brand === "pulseagent" ? "pulseagent" : "paibaowork";
    const origin = brand === "pulseagent" ? "https://console.pulseagent.io" : "https://console.paibaowork.com";
    const startRes = await fetch(`${origin}/api/agent/device/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "PostPilot CLI", requested_scopes: ["*"] }),
      signal: AbortSignal.timeout(10_000),
    });
    const started = (await startRes.json().catch(() => ({}))) as {
      ok?: boolean;
      device_code?: string;
      user_code?: string;
      verification_uri_complete?: string;
      interval?: number;
      expires_in?: number;
      error?: string;
    };
    if (!startRes.ok || !started.ok || !started.device_code || !started.verification_uri_complete) {
      throw new Error(started.error || `DEVICE_AUTH_START_FAILED_${startRes.status}`);
    }
    console.error(
      `Open ${started.verification_uri_complete} and approve code ${started.user_code} (expires in ${started.expires_in ?? 600}s)...`,
    );
    const pollMs = Math.max(3000, (started.interval ?? 5) * 1000);
    const deadline = Date.now() + Math.min(started.expires_in ?? 600, 600) * 1000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, pollMs));
      const pollRes = await fetch(`${origin}/api/agent/device/poll`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ device_code: started.device_code }),
        signal: AbortSignal.timeout(10_000),
      });
      const polled = (await pollRes.json().catch(() => ({}))) as {
        status?: string;
        access_token?: string;
        expires_at?: string;
        tenant_name?: string | null;
        error?: string;
      };
      if (polled.status === "approved" && polled.access_token) {
        await mkdir(dirname(sessionPath), { recursive: true, mode: 0o700 });
        await writeFile(
          sessionPath,
          JSON.stringify(
            {
              brand,
              origin,
              accessToken: polled.access_token,
              tenantName: polled.tenant_name ?? null,
              expiresAt: polled.expires_at ?? null,
              savedAt: new Date().toISOString(),
            },
            null,
            2,
          ),
          { mode: 0o600 },
        );
        return {
          loggedIn: true,
          brand,
          origin,
          tenantName: polled.tenant_name ?? null,
          expiresAt: polled.expires_at ?? null,
          sessionFile: sessionPath,
        };
      }
      if (polled.status === "access_denied" || polled.status === "expired_token") {
        throw new Error(polled.status.toUpperCase());
      }
    }
    throw new Error("DEVICE_AUTH_TIMEOUT");
  }
  if (command === "whoami") {
    let stored: { brand?: string; origin?: string; accessToken?: string; tenantName?: string | null } | null = null;
    try {
      stored = JSON.parse(await readFile(sessionPath, "utf8")) as {
        brand?: string;
        origin?: string;
        accessToken?: string;
        tenantName?: string | null;
      };
    } catch {
      return { loggedIn: false, mode: "community_local", hint: "Run `postpilot login` to connect Cloud Managed AI." };
    }
    if (!stored?.origin || !stored?.accessToken) {
      return { loggedIn: false, mode: "community_local" };
    }
    const meRes = await fetch(`${stored.origin.replace(/\/+$/, "")}/api/postpilot/v1/me`, {
      headers: { authorization: `Bearer ${stored.accessToken}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!meRes.ok) {
      return { loggedIn: false, origin: stored.origin, status: meRes.status };
    }
    return { loggedIn: true, profile: await meRes.json() };
  }
  if (
    command === "sync:status" ||
    command === "sync:rules" ||
    command === "sync:capture" ||
    command === "sync:poll" ||
    command === "sync:inbox" ||
    command === "sync:approve" ||
    command === "sync:digest" ||
    command === "sync:reject" ||
    command === "sync:shortcut"
  ) {
    const parseCsv = (raw?: string): string[] | undefined => {
      if (!raw?.trim()) return undefined;
      const list = raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      return list.length > 0 ? list : undefined;
    };

    if (command === "sync:status") {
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

    if (command === "sync:shortcut") {
      if (hasLocalBridgeConfig()) {
        try {
          return await bridgeInboundSyncShortcut();
        } catch {
          // Fall back to local orchestrator below
        }
      }
      clearInboundSyncCache();
      const orchestrator = new InboundSyncOrchestrator();
      return orchestrator.buildIosShortcutBlueprint(values.origin ? { cloudOrigin: values.origin } : undefined);
    }

    if (command === "sync:rules") {
      const data = await readOptionalInput(values);
      const explicitEnabled =
        values.enable === true
          ? true
          : values.disable === true
            ? false
            : values.enabled === "true"
              ? true
              : values.enabled === "false"
                ? false
                : typeof data.enabled === "boolean"
                  ? data.enabled
                  : undefined;
      const ruleId =
        (
          values.id ||
          values["rule-id"] ||
          (positionals[1] === "delete" ? positionals[2] : undefined) ||
          (typeof data.id === "string" ? data.id : "")
        ).trim() || undefined;
      const sourceKind =
        (values["source-kind"] || (typeof data.sourceKind === "string" ? data.sourceKind : "")).trim() || undefined;
      const targetPlatforms =
        parseCsv(values.platforms) ??
        (Array.isArray(data.targetPlatforms) ? data.targetPlatforms.map((p) => String(p)).filter(Boolean) : undefined);

      if (values.delete === true || positionals[1] === "delete") {
        if (!ruleId) fail("INVALID_INPUT");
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

      const hasRuleFields = Boolean(
        ruleId ||
          values.name ||
          targetPlatforms?.length ||
          values.mode ||
          values.verbatim === true ||
          values.tags ||
          (data.rule && typeof data.rule === "object" && !Array.isArray(data.rule)) ||
          typeof data.name === "string" ||
          typeof data.deliveryMode === "string",
      );
      const hasConfigFields =
        typeof data.globalEnabled === "boolean" ||
        typeof data.passiveBrowserCaptureEnabled === "boolean" ||
        values.passive === true ||
        Boolean(
          values.folder ||
            values["feed-url"] ||
            typeof data.folderPath === "string" ||
            typeof data.feedUrl === "string",
        );

      if (hasRuleFields || positionals[1] === "upsert" || positionals[1] === "save") {
        const baseObj =
          data.rule && typeof data.rule === "object" && !Array.isArray(data.rule)
            ? (data.rule as Record<string, unknown>)
            : data;
        const triggerTags = parseCsv(values.tags);
        const rulePatch: Record<string, unknown> = {
          ...baseObj,
          ...(ruleId ? { id: ruleId } : {}),
          ...(values.name ? { name: values.name } : {}),
          ...(sourceKind ? { sourceKind } : {}),
          ...(values.origin ? { sourcePlatform: values.origin } : {}),
          ...(explicitEnabled !== undefined ? { enabled: explicitEnabled } : {}),
          ...(targetPlatforms ? { targetPlatforms } : {}),
          ...(values.mode ? { deliveryMode: values.mode } : {}),
          ...(triggerTags ? { triggerTags } : {}),
          ...(values.verbatim === true ? { verbatimDefault: true } : {}),
          ...(values.folder || values["feed-url"]
            ? {
                sourceConfig: {
                  ...(baseObj.sourceConfig && typeof baseObj.sourceConfig === "object"
                    ? (baseObj.sourceConfig as Record<string, unknown>)
                    : {}),
                  ...(values.folder ? { folderPath: values.folder } : {}),
                  ...(values["feed-url"] ? { feedUrl: values["feed-url"] } : {}),
                },
              }
            : {}),
        };
        if (hasLocalBridgeConfig()) {
          try {
            return await bridgeInboundSyncSaveRule(rulePatch);
          } catch {
            // Fall back to local orchestrator below
          }
        }
        clearInboundSyncCache();
        const orchestrator = new InboundSyncOrchestrator();
        const rule = orchestrator.upsertRule(rulePatch as Partial<SyncRule> & { id?: string });
        return { rule, rules: orchestrator.listRules() };
      }

      if (explicitEnabled !== undefined || hasConfigFields || Boolean(sourceKind)) {
        const cfgPayload: Parameters<typeof bridgeInboundSyncConfig>[0] =
          values.passive === true && explicitEnabled !== undefined
            ? {
                passiveBrowserCaptureEnabled: explicitEnabled,
                ...(typeof data.globalEnabled === "boolean" ? { globalEnabled: data.globalEnabled } : {}),
              }
            : sourceKind
              ? {
                  sourceKind,
                  ...(explicitEnabled !== undefined ? { enabled: explicitEnabled } : {}),
                  ...(values.folder ? { folderPath: values.folder } : {}),
                  ...(values["feed-url"] ? { feedUrl: values["feed-url"] } : {}),
                  ...(typeof data.folderPath === "string" ? { folderPath: data.folderPath } : {}),
                  ...(typeof data.feedUrl === "string" ? { feedUrl: data.feedUrl } : {}),
                  ...(typeof data.globalEnabled === "boolean" ? { globalEnabled: data.globalEnabled } : {}),
                  ...(typeof data.passiveBrowserCaptureEnabled === "boolean"
                    ? { passiveBrowserCaptureEnabled: data.passiveBrowserCaptureEnabled }
                    : {}),
                }
              : {
                  ...(explicitEnabled !== undefined ? { globalEnabled: explicitEnabled } : {}),
                  ...(typeof data.globalEnabled === "boolean" ? { globalEnabled: data.globalEnabled } : {}),
                  ...(typeof data.passiveBrowserCaptureEnabled === "boolean"
                    ? { passiveBrowserCaptureEnabled: data.passiveBrowserCaptureEnabled }
                    : {}),
                };
        if (hasLocalBridgeConfig()) {
          try {
            return await bridgeInboundSyncConfig(cfgPayload);
          } catch {
            // Fall back to local orchestrator below
          }
        }
        return applyLocalInboundSyncConfig(cfgPayload as Record<string, unknown>);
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

    if (command === "sync:capture") {
      const data = await readOptionalInput(values);
      const cliContent = Array.isArray(values.content) && values.content.length > 0 ? values.content.join("\n\n") : "";
      const content = cliContent || (typeof data.content === "string" ? data.content : "");
      const mediaEntries = Array.isArray(values.media) ? values.media.flatMap((entry) => parseMediaCsvList(entry)) : [];
      const cliImageUrls: string[] = [];
      const cliImagePaths: string[] = [];
      let cliVideoPath: string | undefined;
      for (const m of mediaEntries) {
        if (/^https?:\/\//i.test(m)) {
          cliImageUrls.push(m);
        } else if (/\.(?:mp4|mov|webm|m4v)$/i.test(m) && !cliVideoPath) {
          cliVideoPath = m;
        } else {
          cliImagePaths.push(m);
        }
      }

      const tags = parseCsv(values.tags) ?? (Array.isArray(data.tags) ? data.tags : undefined);
      const targetPlatforms =
        parseCsv(values.platforms) ?? (Array.isArray(data.targetPlatforms) ? data.targetPlatforms : undefined);
      const rawVisibility = values.visibility !== undefined ? values.visibility : data.visibility;
      const sanitizedVisibility =
        rawVisibility !== undefined ? (sanitizeInboundVisibilityInput(rawVisibility) ?? "unknown") : undefined;
      const capturePayload: Record<string, unknown> = {
        ...data,
        ...(content ? { content } : {}),
        ...(values.title ? { title: values.title } : {}),
        ...(values.origin || values.platform ? { originPlatform: values.origin || values.platform } : {}),
        ...(values["source-kind"] ? { sourceKind: values["source-kind"] } : {}),
        ...(sanitizedVisibility !== undefined ? { visibility: sanitizedVisibility } : {}),
        ...(tags ? { tags } : {}),
        ...(targetPlatforms ? { targetPlatforms } : {}),
        ...(values.mode ? { deliveryMode: values.mode } : {}),
        ...(values.verbatim === true ? { verbatim: true } : {}),
        ...(values.url ? { sourceUrl: values.url } : {}),
        ...(values["rule-id"] || values.id ? { ruleId: values["rule-id"] || values.id } : {}),
        ...(values.force === true ? { force: true } : {}),
        ...(cliImageUrls.length > 0
          ? { imageUrls: [...(Array.isArray(data.imageUrls) ? data.imageUrls : []), ...cliImageUrls] }
          : {}),
        ...(cliImagePaths.length > 0
          ? { imagePaths: [...(Array.isArray(data.imagePaths) ? data.imagePaths : []), ...cliImagePaths] }
          : {}),
        ...(cliVideoPath ? { videoPath: cliVideoPath } : {}),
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

    if (command === "sync:poll") {
      const data = await readOptionalInput(values);
      const sourceKind =
        values["source-kind"] || positionals[1] || (typeof data.sourceKind === "string" ? data.sourceKind : undefined);
      const ruleId = values["rule-id"] || values.id || (typeof data.ruleId === "string" ? data.ruleId : undefined);
      return await bridgeInboundSyncPoll({
        ...(sourceKind ? { sourceKind } : {}),
        ...(ruleId ? { ruleId } : {}),
      });
    }

    if (command === "sync:inbox") {
      const data = await readOptionalInput(values);
      const statusParam =
        values.status || positionals[1] || (typeof data.status === "string" ? data.status : undefined);
      const sourceKindParam =
        values["source-kind"] || (typeof data.sourceKind === "string" ? data.sourceKind : undefined);
      const limitRaw = values.limit ?? (typeof data.limit === "number" ? String(data.limit) : undefined);
      const limit = limitRaw && Number.isFinite(Number(limitRaw)) ? Number(limitRaw) : undefined;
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

    // sync:approve | sync:digest | sync:reject
    const data = await readOptionalInput(values);
    const id = (values.id || positionals[1] || (typeof data.id === "string" ? data.id : "")).trim();
    if (!id) fail("INVALID_INPUT");
    const note = values.note ?? (typeof data.note === "string" ? data.note : undefined);

    if (command === "sync:approve") {
      const selectedPlatforms =
        parseCsv(values.platforms) ??
        (Array.isArray(data.selectedPlatforms)
          ? data.selectedPlatforms.map((p) => String(p)).filter(Boolean)
          : undefined);
      const overrides =
        data.overrides && typeof data.overrides === "object" && !Array.isArray(data.overrides)
          ? (data.overrides as Record<string, { title?: string; content?: string; tags?: string[] }>)
          : undefined;
      if (hasLocalBridgeConfig()) {
        try {
          return await bridgeInboundSyncApprove(id, { selectedPlatforms, overrides, note });
        } catch {
          // Fall back to local orchestrator below
        }
      }
      clearInboundSyncCache();
      return await new InboundSyncOrchestrator().approveInboxItem(id, { selectedPlatforms, overrides, note });
    }

    if (command === "sync:digest") {
      if (hasLocalBridgeConfig()) {
        try {
          return await bridgeInboundSyncDigest(id, note ? { note } : undefined);
        } catch {
          // Fall back to local orchestrator below
        }
      }
      clearInboundSyncCache();
      return new InboundSyncOrchestrator().digestInboxItem(id, note);
    }

    // sync:reject
    if (hasLocalBridgeConfig()) {
      try {
        return await bridgeInboundSyncReject(id, note ? { note } : undefined);
      } catch {
        // Fall back to local orchestrator below
      }
    }
    clearInboundSyncCache();
    return { item: new InboundSyncOrchestrator().rejectInboxItem(id, note) };
  }
  if (
    command === "cloud" ||
    command === "cloud:pair" ||
    command === "cloud:status" ||
    command === "cloud:slots" ||
    command === "cloud:slot-create" ||
    command === "routing:preview"
  ) {
    const parseChannelsFlag = (raw?: string): CoreChannelId[] | undefined => {
      if (!raw?.trim()) return undefined;
      return raw
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter((s): s is CoreChannelId => isCoreChannel(s) && s !== "linkedin");
    };
    const localBridgeConfigured = () => {
      const baseDir = process.env.POSTPILOT_HOME?.trim() || join(homedir(), ".postpilot");
      return existsSync(join(baseDir, "local-api.json"));
    };

    if (command === "routing:preview") {
      const data = await readOptionalInput(values);
      const platform = (
        positionals[1] ||
        values.platform ||
        values.channel ||
        (typeof data.platform === "string" ? data.platform : "") ||
        (typeof data.channel === "string" ? data.channel : "")
      ).trim();
      if (!platform) fail("INVALID_INPUT");
      const rawPref =
        values["execution-preference"] ||
        values.preference ||
        (typeof data.executionPreference === "string" ? data.executionPreference : undefined);
      const executionPreference: ExecutionPreference | undefined =
        rawPref === "auto" ||
        rawPref === "local_extension" ||
        rawPref === "cloud_residential" ||
        rawPref === "official_api"
          ? rawPref
          : undefined;
      const rawXMode = values["x-url-mode"] || (typeof data.xUrlMode === "string" ? data.xUrlMode : undefined);
      const xUrlMode: XUrlLinkMode | undefined =
        rawXMode === "auto" || rawXMode === "route_browser" || rawXMode === "strip_to_first_comment"
          ? rawXMode
          : undefined;
      const content =
        (Array.isArray(values.content) && values.content.length > 0 ? values.content[0] : undefined) ??
        (typeof data.content === "string" ? data.content : undefined);
      const scheduledAt =
        values.schedule || values.date || (typeof data.scheduledAt === "string" ? data.scheduledAt : undefined);
      const scheduledAtMs =
        typeof data.scheduledAtMs === "number" ? data.scheduledAtMs : scheduledAt ? Date.parse(scheduledAt) : undefined;
      const payload = {
        platform,
        title: values.title || (typeof data.title === "string" ? data.title : undefined),
        content,
        firstComment:
          values["first-comment"] || (typeof data.firstComment === "string" ? data.firstComment : undefined),
        ...(scheduledAt ? { scheduledAt } : {}),
        ...(typeof scheduledAtMs === "number" && Number.isFinite(scheduledAtMs) ? { scheduledAtMs } : {}),
        ...(executionPreference ? { executionPreference } : {}),
        ...(xUrlMode ? { xUrlMode } : {}),
        ...(values["has-residential-slot"] === true || data.hasActiveResidentialSlot === true
          ? { hasActiveResidentialSlot: true }
          : typeof data.hasActiveResidentialSlot === "boolean"
            ? { hasActiveResidentialSlot: data.hasActiveResidentialSlot }
            : {}),
        ...(values.offline === true
          ? { localExtensionOnline: false }
          : typeof data.localExtensionOnline === "boolean"
            ? { localExtensionOnline: data.localExtensionOnline }
            : {}),
        ...(values["official-api"] === true
          ? { officialApiConfigured: true }
          : typeof data.officialApiConfigured === "boolean"
            ? { officialApiConfigured: data.officialApiConfigured }
            : {}),
        ...(values["wechat-mp"] === true
          ? { wechatMpConfigured: true }
          : typeof data.wechatMpConfigured === "boolean"
            ? { wechatMpConfigured: data.wechatMpConfigured }
            : {}),
        ...(values.cloud === true || data.useCloud === true ? { useCloud: true } : {}),
      };
      if (localBridgeConfigured()) {
        try {
          return await bridgeRoutingPreview(payload);
        } catch {
          // Fall back to deterministic local routing below
        }
      }
      const decision = routePublishExecution(payload);
      let cloudPreview: Record<string, unknown> | undefined;
      if (payload.useCloud) {
        const cfg = await readCloudRunnerConfig();
        if (cfg) {
          const client = new CloudPullClient({
            baseUrl: values.origin ? resolveCloudControlOrigin(values.origin) : cfg.origin,
            bearerToken: cfg.apiKey,
            runnerId: cfg.runnerId,
            channels: cfg.channels,
          });
          cloudPreview = await client.previewCloudHybridRouting(payload);
        }
      }
      return {
        decision,
        ...(cloudPreview ? { cloudPreview } : {}),
      };
    }

    const sub =
      command === "cloud:pair"
        ? "pair"
        : command === "cloud:status"
          ? "status"
          : command === "cloud:slots"
            ? "slots"
            : command === "cloud:slot-create"
              ? "slot-create"
              : (positionals[1] || "").trim().toLowerCase();

    const executeCloudJobViaLocalBridge = async (
      job: RunnerJobLease,
      ctx: { signal?: AbortSignal },
    ): Promise<RunnerExecutionResult> => {
      const scheduledMs = job.scheduledAt ? Date.parse(job.scheduledAt) : Number.NaN;
      const syncData: Record<string, unknown> = {
        platforms: [{ name: job.legacyPlatformKey }],
        isAutoPublish: true,
        data: {
          title: job.title,
          content: job.content,
          tags: job.tags,
          ...(job.firstComment ? { firstComment: job.firstComment } : {}),
          ...(Number.isFinite(scheduledMs) && job.preferNativeSchedule ? { scheduledPublishTime: scheduledMs } : {}),
          ...(job.mediaUrls.length > 0 ? { imagePaths: job.mediaUrls } : {}),
        },
      };
      try {
        const res = await bridgePublish(syncData);
        const taskId = res?.taskId;
        if (!taskId) {
          return {
            outcome: "failed",
            errorCode: "LOCAL_BRIDGE_NO_TASK_ID",
            errorMessage: `Local bridge did not return a taskId (failedPlatforms: ${res?.failedPlatforms?.join(",") || "none"}).`,
            retryable: true,
          };
        }
        const deadline = Date.now() + 630_000;
        while (Date.now() < deadline && !ctx.signal?.aborted) {
          const task = (await bridgeTask(taskId)) as {
            targets?: Array<{
              platform?: string;
              state?: string;
              url?: string;
              reason?: string;
              message?: string;
              evidence?: { url?: string };
            }>;
          };
          const target = task.targets?.find((t) => t.platform === job.legacyPlatformKey) ?? task.targets?.[0];
          if (target && target.state !== "queued" && target.state !== "running") {
            const remoteUrl = target.evidence?.url || target.url;
            if (target.state === "confirmed_published") {
              return {
                outcome: job.preferNativeSchedule && job.scheduledAt ? "native_scheduled" : "succeeded",
                remoteId: taskId,
                ...(remoteUrl ? { remoteUrl } : {}),
                ...(job.preferNativeSchedule && job.scheduledAt ? { nativeScheduledFor: job.scheduledAt } : {}),
              };
            }
            return {
              outcome: "failed",
              errorCode: target.reason || target.state || "LOCAL_BRIDGE_FAILED",
              errorMessage: target.message || "Local bridge publish did not confirm success.",
              retryable: target.state !== "needs_review",
            };
          }
          await new Promise((r) => setTimeout(r, 3000));
        }
        return {
          outcome: "failed",
          errorCode: ctx.signal?.aborted ? "RUNNER_ABORTED" : "LOCAL_BRIDGE_TIMEOUT",
          errorMessage: "Timed out waiting for local bridge publication task.",
          retryable: true,
        };
      } catch (err) {
        return {
          outcome: "failed",
          errorCode: "LOCAL_BRIDGE_ERROR",
          errorMessage: err instanceof Error ? err.message : String(err),
          retryable: true,
        };
      }
    };

    if (sub === "pair") {
      const data = await readOptionalInput(values);
      const rawKey =
        (typeof values["api-key"] === "string" && values["api-key"].trim()) ||
        (typeof data.apiKey === "string" && data.apiKey.trim()) ||
        (process.env.CASTWREN_API_KEY || "").trim();
      if (!rawKey) {
        throw new Error("CLOUD_RUNNER_API_KEY_REQUIRED: pass --api-key <key> or set CASTWREN_API_KEY.");
      }
      const origin = values.origin
        ? resolveCloudControlOrigin(values.origin)
        : typeof data.origin === "string" && data.origin.trim()
          ? resolveCloudControlOrigin(data.origin)
          : undefined;
      const runnerId =
        typeof values["runner-id"] === "string" && values["runner-id"].trim()
          ? values["runner-id"].trim()
          : typeof data.runnerId === "string" && data.runnerId.trim()
            ? data.runnerId.trim()
            : undefined;
      const channels =
        parseChannelsFlag(typeof values.channels === "string" ? values.channels : undefined) ??
        (Array.isArray(data.channels)
          ? data.channels
              .map((c) => String(c).trim().toLowerCase())
              .filter((c): c is CoreChannelId => isCoreChannel(c) && c !== "linkedin")
          : undefined);
      const summary = await saveCloudRunnerConfig({
        apiKey: rawKey,
        origin,
        runnerId,
        channels,
      });
      if (localBridgeConfigured() && values["no-start"] !== true) {
        try {
          await bridgeCloudRunnerSaveConfig({
            apiKey: rawKey,
            origin,
            runnerId,
            channels,
            autoStart: true,
          });
        } catch {
          // Local config already saved with 0600 permissions
        }
      }
      return summary;
    }

    if (sub === "status") {
      if (localBridgeConfigured()) {
        try {
          return await bridgeCloudRunnerStatus();
        } catch {
          // Fall back to local summary when bridge daemon is stopped
        }
      }
      return await getCloudRunnerConfigSummary();
    }

    if (sub === "start") {
      return await bridgeCloudRunnerStart();
    }

    if (sub === "stop") {
      return await bridgeCloudRunnerStop();
    }

    if (sub === "slots") {
      const channel =
        (values.channel || values.platform || positionals[command === "cloud" ? 2 : 1] || "").trim() || undefined;
      const status = values.status?.trim() || undefined;
      if (localBridgeConfigured()) {
        try {
          return await bridgeResidentialSlotsList({ channel, status });
        } catch {
          // Fall back to direct CloudPullClient below
        }
      }
      const cfg = await readCloudRunnerConfig();
      if (!cfg) {
        return {
          configured: false,
          origin: resolveCloudControlOrigin(values.origin),
          slots: [],
          hint: "Pair with https://cast.pulseagent.io first via `cloud:pair --api-key <key>`.",
        };
      }
      const client = new CloudPullClient({
        baseUrl: values.origin ? resolveCloudControlOrigin(values.origin) : cfg.origin,
        bearerToken: cfg.apiKey,
        runnerId: cfg.runnerId,
        channels: cfg.channels,
      });
      return await client.listCloudResidentialSlots({ channel, status });
    }

    if (sub === "slot-create") {
      const data = await readOptionalInput(values);
      const channel = (
        values.channel ||
        values.platform ||
        positionals[command === "cloud" ? 2 : 1] ||
        (typeof data.channel === "string" ? data.channel : "") ||
        (typeof data.platform === "string" ? data.platform : "")
      ).trim();
      if (!channel) fail("INVALID_INPUT");
      const rawRegion = values.region || (typeof data.region === "string" ? data.region : undefined);
      const region: CloudResidentialSlotRegion | undefined =
        rawRegion === "us" || rawRegion === "cn" || rawRegion === "eu" || rawRegion === "sg" || rawRegion === "jp"
          ? rawRegion
          : undefined;
      const rawProv =
        values["proxy-provider"] ||
        values.provider ||
        (typeof data.proxyProvider === "string" ? data.proxyProvider : undefined);
      const proxyProvider: CloudResidentialProxyProvider | undefined =
        rawProv === "brightdata_isp" || rawProv === "byo_static" || rawProv === "managed_pool" ? rawProv : undefined;
      const proxyPortRaw = values["proxy-port"] ?? data.proxyPort;
      const proxyPort =
        typeof proxyPortRaw === "number" && Number.isFinite(proxyPortRaw)
          ? Math.floor(proxyPortRaw)
          : typeof proxyPortRaw === "string" && proxyPortRaw.trim() && Number.isFinite(Number(proxyPortRaw))
            ? Math.floor(Number(proxyPortRaw))
            : undefined;
      const payload = {
        channel,
        accountLabel:
          values.label?.trim() || (typeof data.accountLabel === "string" ? data.accountLabel.trim() : undefined),
        region,
        proxyProvider,
        proxyHost:
          values["proxy-host"]?.trim() || (typeof data.proxyHost === "string" ? data.proxyHost.trim() : undefined),
        proxyPort,
        proxyUsername:
          values["proxy-user"]?.trim() ||
          (typeof data.proxyUsername === "string" ? data.proxyUsername.trim() : undefined),
        proxyPassword:
          values["proxy-pass"]?.trim() ||
          (typeof data.proxyPassword === "string" ? data.proxyPassword.trim() : undefined),
      };
      if (localBridgeConfigured()) {
        try {
          return await bridgeResidentialSlotCreate(payload);
        } catch (err) {
          if (err instanceof Error && /LINKEDIN_DOM_BLOCKED|CLOUD_RUNNER_NOT_PAIRED/.test(err.message)) {
            throw err;
          }
        }
      }
      const cfg = await readCloudRunnerConfig();
      if (!cfg) {
        throw new Error(
          "CLOUD_RUNNER_NOT_PAIRED: run `cloud:pair --api-key <key> [--origin https://cast.pulseagent.io]` first.",
        );
      }
      const client = new CloudPullClient({
        baseUrl: values.origin ? resolveCloudControlOrigin(values.origin) : cfg.origin,
        bearerToken: cfg.apiKey,
        runnerId: cfg.runnerId,
        channels: cfg.channels,
      });
      return await client.provisionCloudResidentialSlot(payload);
    }

    if (sub === "pull-once" || sub === "pull-start") {
      const cfg = await readCloudRunnerConfig();
      if (!cfg) {
        throw new Error(
          "CLOUD_RUNNER_NOT_PAIRED: run `cloud pair --api-key <key> [--origin https://cast.pulseagent.io]` first.",
        );
      }
      const leaseSec =
        typeof values["lease-seconds"] === "string" && Number.isFinite(Number(values["lease-seconds"]))
          ? Number(values["lease-seconds"])
          : 180;
      const client = new CloudPullClient({
        baseUrl: values.origin ? resolveCloudControlOrigin(values.origin) : cfg.origin,
        bearerToken: cfg.apiKey,
        runnerId:
          typeof values["runner-id"] === "string" && values["runner-id"].trim()
            ? values["runner-id"].trim()
            : cfg.runnerId,
        channels: parseChannelsFlag(typeof values.channels === "string" ? values.channels : undefined) ?? cfg.channels,
        leaseSeconds: leaseSec,
        executeJob: executeCloudJobViaLocalBridge,
      });

      if (sub === "pull-once") {
        const res = await client.runOnce();
        return {
          origin: values.origin ? resolveCloudControlOrigin(values.origin) : cfg.origin,
          runnerId:
            typeof values["runner-id"] === "string" && values["runner-id"].trim()
              ? values["runner-id"].trim()
              : cfg.runnerId,
          ...res,
        };
      }

      const onSignal = () => client.stop();
      process.once("SIGINT", onSignal);
      process.once("SIGTERM", onSignal);
      try {
        await client.start();
      } finally {
        process.off("SIGINT", onSignal);
        process.off("SIGTERM", onSignal);
      }
      return { stopped: true, origin: cfg.origin, runnerId: cfg.runnerId };
    }

    throw new Error(
      "INVALID_CLOUD_SUBCOMMAND: use `cloud pair | status | slots | slot-create | start | stop | pull-once | pull-start`.",
    );
  }
  if (command === "platforms") {
    const longTailEnabled = isLongTailEnabled();
    const coreChannels = listCoreChannelIds();
    const profiles = listPlatforms()
      .filter((key) => isPlatformAllowed(key))
      .map((key) => ({ key, ...getProfile(key), publishingVerified: false }));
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
        bridgeError: error instanceof Error ? error.message : String(error),
      };
    }
  }
  if (command === "auth:status") {
    let cloudLoggedIn = false;
    let cloudBrand: string | null = null;
    let cloudOrigin: string | null = null;
    try {
      const stored = JSON.parse(await readFile(sessionPath, "utf8")) as {
        brand?: string;
        origin?: string;
        accessToken?: string;
      };
      cloudLoggedIn = Boolean(stored?.origin && stored?.accessToken);
      cloudBrand = stored?.brand ?? null;
      cloudOrigin = stored?.origin ?? null;
    } catch {
      // Community local mode
    }
    const localBridge = await bridgeHealth().catch(() => ({
      ok: false,
      service: "postpilot-local-api",
      extensionConnected: false,
      port: Number(process.env.POSTPILOT_BRIDGE_PORT || 8797),
    }));
    return {
      mode: cloudLoggedIn ? "hybrid_cloud_and_local" : "local_browser_native",
      localBridge,
      cloudSession: { loggedIn: cloudLoggedIn, brand: cloudBrand, origin: cloudOrigin },
    };
  }
  if (command === "integrations:list") {
    const groupFilter = values.group?.trim() || values.customer?.trim() || undefined;
    return await bridgeAccounts(groupFilter);
  }
  if (command === "integrations:groups") {
    return await bridgeAccountGroups();
  }
  if (command === "integrations:group-assign") {
    const data = await readOptionalInput(values);
    const accountId =
      (typeof values["account-id"] === "string" && values["account-id"].trim()) ||
      (typeof values.id === "string" && values.id.trim()) ||
      (typeof positionals[1] === "string" && positionals[1].trim()) ||
      (typeof data.accountId === "string" && data.accountId.trim()) ||
      "";
    if (!accountId) fail("INVALID_INPUT");
    const rawGroup = values.group ?? values.customer ?? (typeof data.groupId === "string" ? data.groupId : null);
    const groupId = rawGroup === null || rawGroup === "" ? null : String(rawGroup).trim();
    const groupName =
      (typeof values.label === "string" && values.label.trim()) ||
      (typeof data.groupName === "string" && data.groupName.trim()) ||
      undefined;
    return await bridgeAssignAccountGroup({ accountId, groupId, groupName });
  }
  if (command === "integrations:settings") {
    const targetId = (positionals[1] || values.id || values.platform || "").trim();
    try {
      return await bridgePlatformSettings(targetId || undefined);
    } catch {
      return targetId ? getPlatformIntegrationSettings(targetId) : { platforms: listPlatformIntegrationSettings() };
    }
  }
  if (command === "integrations:trigger") {
    const targetId = (positionals[1] || values.id || values.platform || "").trim();
    const method = (positionals[2] || "").trim();
    if (!targetId || !method) fail("INVALID_INPUT");
    const rawDataStr = values.data ?? values.delay;
    let payload: Record<string, unknown> = {};
    if (typeof rawDataStr === "string" && rawDataStr.trim()) {
      const parsed = JSON.parse(rawDataStr);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) fail("INVALID_INPUT");
      payload = parsed as Record<string, unknown>;
    }
    try {
      return await bridgePlatformTrigger({ id: targetId, method, data: payload });
    } catch {
      return await triggerPlatformIntegrationTool(targetId, method, payload);
    }
  }
  if (command === "integrations:find-slot" || command === "posts:find-slot") {
    const targetId = (positionals[1] || values.id || values.platform || "").trim();
    if (!targetId) fail("INVALID_INPUT");
    const target = resolveTargetDescriptor(targetId);
    const interval = values.delay ? Number(values.delay) : undefined;
    return await bridgeQueueFindSlot({
      platform: target.platform,
      ...(target.accountId ? { accountId: target.accountId } : {}),
      ...(interval && Number.isFinite(interval) ? { intervalMinutes: interval } : {}),
      ...(values.optimal === true ? { optimal: true } : {}),
      ...(typeof values.type === "string" && values.type.trim() ? { contentType: values.type.trim() } : {}),
    });
  }
  if (command === "upload") {
    const filePath = (positionals[1] || values.input || "").trim();
    if (!filePath) fail("INVALID_INPUT");
    return await bridgeStageDurableUpload(resolve(filePath));
  }
  if (command === "posts:create") {
    if (typeof values.json === "string" && values.json.trim()) {
      const rawJson = JSON.parse(await readFile(resolve(values.json.trim()), "utf8")) as Record<string, unknown>;
      const reqPayload = convertPostizCampaignJsonToEnqueueRequest(rawJson);
      return await bridgeQueueEnqueue(reqPayload);
    }
    const contents = (values.content ?? []).map((c) => String(c));
    if (contents.length === 0) fail("INVALID_INPUT");
    const rawIntegrations = (values.integrations || values.platform || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (rawIntegrations.length === 0) fail("INVALID_INPUT");
    const mediaGroups = (values.media ?? []).map((m) => parseMediaCsvList(String(m)));
    const mainMediaPayload = splitMediaPathsToPayload(mediaGroups[0] ?? []);
    const commentDelay = values.delay ? Math.max(0, Number.parseInt(values.delay, 10) || 0) : 0;
    const comments = contents.slice(1).map((text, idx) => {
      const mPaths = mediaGroups[idx + 1] ?? [];
      return {
        content: text,
        ...(mPaths.length > 0 ? { mediaPaths: mPaths } : {}),
        delayMinutes: commentDelay,
      };
    });
    let parsedSettings: Record<string, unknown> | undefined;
    if (typeof values.settings === "string" && values.settings.trim()) {
      const parsed = JSON.parse(values.settings);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) fail("INVALID_INPUT");
      parsedSettings = parsed as Record<string, unknown>;
    }
    const scheduleMode: "draft" | "schedule" = values.type === "draft" ? "draft" : "schedule";
    const scheduleDate = values.date?.trim() || values.schedule?.trim() || new Date().toISOString();
    const groupId = values.group?.trim() || values.customer?.trim() || undefined;
    const tags =
      typeof values.tags === "string" && values.tags.trim()
        ? values.tags
            .split(/[,，\n]+/)
            .map((t) => t.trim())
            .filter(Boolean)
        : undefined;
    const items = rawIntegrations.map((rawTarget) => {
      const target = resolveTargetDescriptor(rawTarget);
      return {
        platforms: [target.platform],
        ...(target.accountId ? { accountId: target.accountId } : {}),
        ...(groupId ? { groupId } : {}),
        title: values.title ?? (typeof parsedSettings?.title === "string" ? parsedSettings.title : ""),
        content: contents[0] ?? "",
        ...(tags ? { tags } : {}),
        scheduledPublishTime: scheduleDate,
        scheduleMode,
        ...(parsedSettings ? { settings: parsedSettings } : {}),
        ...(comments.length > 0 ? { comments } : {}),
        ...mainMediaPayload,
      };
    });
    return await bridgeQueueEnqueue({ scheduleMode, items });
  }
  if (command === "posts:list") {
    return await bridgeQueueStatus({
      status: values.status?.trim() || undefined,
      platform: values.platform?.trim() || undefined,
      group: values.group?.trim() || values.customer?.trim() || undefined,
      startDate: values.startDate?.trim() || undefined,
      endDate: values.endDate?.trim() || undefined,
    });
  }
  if (command === "posts:status") {
    const jobId = (positionals[1] || values["job-id"] || values.id || "").trim();
    const nextStatus = values.status === "draft" || values.status === "schedule" ? values.status : null;
    if (!jobId || !nextStatus) fail("INVALID_INPUT");
    return await bridgeQueueSetMode(jobId, nextStatus);
  }
  if (command === "posts:settings") {
    const jobId = (positionals[1] || values["job-id"] || values.id || "").trim();
    if (!jobId || typeof values.settings !== "string" || !values.settings.trim()) fail("INVALID_INPUT");
    const parsed = JSON.parse(values.settings);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) fail("INVALID_INPUT");
    return await bridgeQueuePatchSettings(jobId, parsed as Record<string, unknown>);
  }
  if (command === "posts:attachments") {
    const jobId = (positionals[1] || values["job-id"] || values.id || "").trim();
    if (!jobId || !values.media) fail("INVALID_INPUT");
    const allPaths = values.media.flatMap((m) => parseMediaCsvList(String(m)));
    return await bridgeQueueReplaceAttachments(jobId, allPaths);
  }
  if (command === "posts:delete") {
    const jobId = (positionals[1] || values["job-id"] || values.id || "").trim();
    if (!jobId) fail("INVALID_INPUT");
    return await bridgeQueueCancel({ jobId });
  }
  if (command === "posts:missing") {
    const jobId = (positionals[1] || values["job-id"] || values.id || "").trim() || undefined;
    return await bridgeQueueMissing(jobId);
  }
  if (command === "posts:connect") {
    const jobId = (positionals[1] || values["job-id"] || values.id || "").trim();
    const releaseId = (values["release-id"] || "").trim();
    if (!jobId || !releaseId) fail("INVALID_INPUT");
    return await bridgeQueueConnectRelease(jobId, {
      releaseId,
      ...(values.url?.trim() ? { url: values.url.trim() } : {}),
    });
  }
  if (command === "analytics:platform") {
    const targetId = (positionals[1] || values.id || values.platform || "").trim();
    if (!targetId) fail("INVALID_INPUT");
    const days = Number(values.days || values.delay || 7);
    return await bridgeAnalyticsPlatform(targetId, Number.isFinite(days) && days >= 1 ? days : 7);
  }
  if (command === "analytics:post") {
    const jobId = (positionals[1] || values["job-id"] || values.id || "").trim();
    if (!jobId) fail("INVALID_INPUT");
    const days = Number(values.days || values.delay || 7);
    return await bridgeAnalyticsPost(jobId, Number.isFinite(days) && days >= 1 ? days : 7);
  }
  if (command === "evergreen:check") {
    const data = await readOptionalInput(values);
    const contentKey = (values["content-key"] || positionals[1] || String(data.contentKey || "")).trim();
    const platform = (values.platform || positionals[2] || String(data.platform || "")).trim();
    if (!contentKey || !platform) fail("INVALID_INPUT");
    const minCooldownDays = Number(values["cooldown-days"] || data.minCooldownDays || 30);
    try {
      return await bridgeEvergreenCheck({ contentKey, platform, minCooldownDays });
    } catch {
      return await checkEvergreenEligibility({ contentKey, platform, minCooldownDays });
    }
  }
  if (command === "evergreen:record") {
    const data = await readOptionalInput(values);
    const contentKey = (values["content-key"] || positionals[1] || String(data.contentKey || "")).trim();
    const platform = (values.platform || positionals[2] || String(data.platform || "")).trim();
    if (!contentKey || !platform) fail("INVALID_INPUT");
    const payload = {
      contentKey,
      platform,
      jobId: values["job-id"]?.trim() || (typeof data.jobId === "string" ? data.jobId : undefined),
      url: values.url?.trim() || (typeof data.url === "string" ? data.url : undefined),
      title: values.title?.trim() || (typeof data.title === "string" ? data.title : undefined),
    };
    try {
      return await bridgeEvergreenRecord(payload);
    } catch {
      return await recordEvergreenDispatch(payload);
    }
  }
  if (command === "evergreen:history") {
    return await bridgeEvergreenHistory({
      platform: values.platform?.trim() || undefined,
      contentKey: values["content-key"]?.trim() || undefined,
    });
  }

  // ---- Wave 2 Clean-Room Creator Studio CLI Commands ----
  if (command === "materials:list") {
    const status: "active" | "archived" | undefined =
      values.status === "active" || values.status === "archived" ? values.status : undefined;
    const filter = {
      groupId: values.group?.trim() || undefined,
      status,
      platform: values.platform?.trim() || undefined,
    };
    try {
      return await bridgeMaterialsList(filter);
    } catch {
      const items = listMaterialPacks(filter);
      return { items, packs: items };
    }
  }
  if (command === "materials:save") {
    const data = await readOptionalInput(values);
    const payload: Record<string, unknown> = {
      ...data,
      ...(values.id ? { id: values.id } : {}),
      ...(values.group ? { groupId: values.group } : {}),
      ...(values.title ? { title: values.title } : {}),
      ...(Array.isArray(values.content) && values.content.length > 0 ? { content: values.content[0] } : {}),
      ...(values.tags
        ? {
            tags: values.tags
              .split(/[,，\n]+/)
              .map((t) => t.trim())
              .filter(Boolean),
          }
        : {}),
      ...(values.integrations
        ? {
            targetPlatforms: values.integrations
              .split(",")
              .map((p) => p.trim())
              .filter(Boolean),
          }
        : {}),
      ...(values["max-use-count"] ? { maxUseCount: Number(values["max-use-count"]) } : {}),
      ...(values["first-comment"] ? { firstComment: values["first-comment"] } : {}),
    };
    try {
      return await bridgeMaterialSave(payload);
    } catch {
      return createMaterialPack({
        groupId: typeof payload.groupId === "string" ? payload.groupId : undefined,
        title: typeof payload.title === "string" ? payload.title : "",
        content: typeof payload.content === "string" ? payload.content : "",
        tags: Array.isArray(payload.tags) ? payload.tags.map(String) : undefined,
        contentType:
          payload.contentType === "dynamic" ||
          payload.contentType === "article" ||
          payload.contentType === "video" ||
          payload.contentType === "podcast"
            ? (payload.contentType as MaterialContentType)
            : undefined,
        targetPlatforms: Array.isArray(payload.targetPlatforms) ? payload.targetPlatforms.map(String) : undefined,
        firstComment: typeof payload.firstComment === "string" ? payload.firstComment : undefined,
        maxUseCount: typeof payload.maxUseCount === "number" ? payload.maxUseCount : undefined,
      });
    }
  }
  if (command === "materials:delete") {
    const id = (positionals[1] || values.id || "").trim();
    if (!id) fail("INVALID_INPUT");
    try {
      return await bridgeMaterialDelete(id);
    } catch {
      return deleteMaterialPack(id);
    }
  }
  if (command === "materials:archive") {
    const id = (positionals[1] || values.id || "").trim();
    if (!id) fail("INVALID_INPUT");
    const status = values.status === "active" ? "active" : "archived";
    try {
      return await bridgeMaterialArchive(id, status);
    } catch {
      return updateMaterialPack(id, { status });
    }
  }
  if (command === "materials:pick") {
    const platform = (positionals[1] || values.platform || "DYNAMIC_X").trim();
    const contentType =
      values.type === "dynamic" || values.type === "article" || values.type === "video" || values.type === "podcast"
        ? (values.type as MaterialContentType)
        : undefined;
    const payload = {
      groupId: values.group?.trim() || undefined,
      platform,
      ...(contentType ? { contentType } : {}),
    };
    try {
      return await bridgeMaterialPickOptimal(payload);
    } catch {
      return pickOptimalMaterial(payload);
    }
  }
  if (command === "media:list") {
    const kind =
      values.type === "image" || values.type === "video" || values.type === "audio"
        ? (values.type as MediaAssetKind)
        : undefined;
    const filter = {
      groupId: values.group?.trim() || undefined,
      kind,
      ...(values.favorite ? { favorite: true } : {}),
    };
    try {
      return await bridgeMediaLibraryList(filter);
    } catch {
      const items = listMediaAssets(filter);
      return { items, assets: items };
    }
  }
  if (command === "media:add") {
    const data = await readOptionalInput(values);
    const filePath = (positionals[1] || values.file || String(data.filePath || "")).trim();
    if (!filePath) fail("INVALID_INPUT");
    const payload: Record<string, unknown> = {
      ...data,
      filePath: resolve(filePath),
      ...(values.group ? { groupId: values.group } : {}),
      ...(values.title ? { title: values.title } : {}),
      ...(values.tags
        ? {
            tags: values.tags
              .split(/[,，\n]+/)
              .map((t) => t.trim())
              .filter(Boolean),
          }
        : {}),
      ...(values.favorite ? { favorite: true } : {}),
    };
    try {
      return await bridgeMediaLibraryAdd(payload);
    } catch {
      return await addMediaAsset({
        filePath: String(payload.filePath),
        groupId: typeof payload.groupId === "string" ? payload.groupId : undefined,
        title: typeof payload.title === "string" ? payload.title : undefined,
        tags: Array.isArray(payload.tags) ? payload.tags.map(String) : undefined,
        favorite: payload.favorite === true,
      });
    }
  }
  if (command === "media:delete") {
    const id = (positionals[1] || values.id || "").trim();
    if (!id) fail("INVALID_INPUT");
    try {
      return await bridgeMediaLibraryDelete(id);
    } catch {
      return deleteMediaAssetsByFilter({ ids: [id] });
    }
  }
  if (command === "voice:list") {
    const groupId = values.group?.trim() || undefined;
    try {
      return await bridgeBrandVoiceGet(groupId);
    } catch {
      const presets = listVoicePresets(groupId ? { groupId } : undefined);
      const rules = listStyleMemoryRules({ groupId, includeGlobal: true });
      return { presets, styleMemory: rules, rules };
    }
  }
  if (command === "voice:save") {
    const data = await readOptionalInput(values);
    const payload: Record<string, unknown> = {
      ...data,
      ...(values.id ? { id: values.id } : {}),
      ...(values.label ? { name: values.label } : {}),
      ...(values.group ? { groupId: values.group } : {}),
    };
    try {
      return await bridgeBrandVoiceSavePreset(payload);
    } catch {
      return upsertVoicePreset({
        id: typeof payload.id === "string" ? payload.id : undefined,
        name: typeof payload.name === "string" ? payload.name : "",
        groupId: typeof payload.groupId === "string" ? payload.groupId : undefined,
        persona: typeof payload.persona === "string" ? payload.persona : undefined,
        tone: typeof payload.tone === "string" ? payload.tone : undefined,
        audience: typeof payload.audience === "string" ? payload.audience : undefined,
        forbiddenWords: Array.isArray(payload.forbiddenWords) ? payload.forbiddenWords.map(String) : undefined,
        defaultCta: typeof payload.defaultCta === "string" ? payload.defaultCta : undefined,
        defaultSignature: typeof payload.defaultSignature === "string" ? payload.defaultSignature : undefined,
        defaultFirstComment: typeof payload.defaultFirstComment === "string" ? payload.defaultFirstComment : undefined,
      });
    }
  }
  if (command === "voice:delete") {
    const id = (positionals[1] || values.id || "").trim();
    if (!id) fail("INVALID_INPUT");
    try {
      return await bridgeBrandVoiceDeletePreset(id);
    } catch {
      return deleteVoicePreset(id);
    }
  }
  if (command === "memory:list") {
    const groupId = values.group?.trim() || undefined;
    try {
      const data = await bridgeBrandVoiceGet(groupId);
      return { rules: data.rules ?? data.styleMemory ?? [] };
    } catch {
      return { rules: listStyleMemoryRules({ groupId, includeGlobal: true }) };
    }
  }
  if (command === "memory:add") {
    const data = await readOptionalInput(values);
    const rule = (values.rule || positionals[1] || String(data.rule || "")).trim();
    const rawCat = values.category || String(data.category || "tone");
    const category: StyleMemoryCategory =
      rawCat === "tone" || rawCat === "structure" || rawCat === "visual" || rawCat === "cta" || rawCat === "formatting"
        ? rawCat
        : "tone";
    if (!rule) fail("INVALID_INPUT");
    const payload = { groupId: values.group?.trim() || undefined, category, rule };
    try {
      return await bridgeStyleMemoryAdd(payload);
    } catch {
      return createStyleMemoryRule(payload);
    }
  }
  if (command === "memory:toggle") {
    const id = (positionals[1] || values.id || "").trim();
    if (!id) fail("INVALID_INPUT");
    const enabled = values.enabled === "false" ? false : values.enabled === "true" ? true : undefined;
    try {
      return await bridgeStyleMemoryUpdate(id, { enabled: enabled ?? true });
    } catch {
      return toggleStyleMemoryRule(id, enabled);
    }
  }
  if (command === "memory:delete") {
    const id = (positionals[1] || values.id || "").trim();
    if (!id) fail("INVALID_INPUT");
    try {
      return await bridgeStyleMemoryDelete(id);
    } catch {
      return deleteStyleMemoryRule(id);
    }
  }
  if (command === "memory:distill") {
    const data = await readOptionalInput(values);
    const payload: Record<string, unknown> = {
      ...data,
      ...(values.group ? { groupId: values.group } : {}),
    };
    try {
      return await bridgeStyleMemoryDistill(payload);
    } catch {
      const samples = Array.isArray(payload.samples) ? (payload.samples as Array<string | { content: string }>) : [];
      return await distillStyleMemory(samples, { groupId: values.group?.trim() || undefined });
    }
  }
  if (command === "repurpose" || command === "hooks" || command === "translate") {
    const data = await readOptionalInput(values);
    const defaultMode: RepurposeMode =
      command === "hooks" ? "hooks" : command === "translate" ? "translate" : "repurpose";
    const mode: RepurposeMode =
      values.mode === "adapt" ||
      values.mode === "repurpose" ||
      values.mode === "hooks" ||
      values.mode === "translate" ||
      values.mode === "plan_draft"
        ? values.mode
        : typeof data.mode === "string" &&
            ["adapt", "repurpose", "hooks", "translate", "plan_draft"].includes(data.mode)
          ? (data.mode as RepurposeMode)
          : defaultMode;
    const platforms = values.integrations
      ? values.integrations
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean)
      : values.platform
        ? [values.platform.trim()]
        : Array.isArray(data.platforms)
          ? data.platforms.map(String)
          : ["DYNAMIC_REDNOTE", "DYNAMIC_X"];
    const content =
      (Array.isArray(values.content) && values.content.length > 0 ? values.content[0] : "") ||
      String(data.content || "");
    const title = values.title || (typeof data.title === "string" ? data.title : undefined);
    const sourceUrl = values.url?.trim() || (typeof data.sourceUrl === "string" ? data.sourceUrl : undefined);
    const mediaPath = values.file?.trim() || (typeof data.mediaPath === "string" ? data.mediaPath : undefined);
    if (!content && !title && !(mode === "plan_draft" && (sourceUrl || mediaPath))) fail("INVALID_INPUT");
    const targetLang: "zh" | "en" | undefined =
      values["target-lang"] === "en" || values["target-lang"] === "zh"
        ? values["target-lang"]
        : data.targetLang === "en" || data.targetLang === "zh"
          ? data.targetLang
          : undefined;
    const payload = {
      mode,
      title,
      content,
      tags: values.tags
        ? values.tags
            .split(/[,，\n]+/)
            .map((t) => t.trim())
            .filter(Boolean)
        : Array.isArray(data.tags)
          ? data.tags.map(String)
          : undefined,
      platforms,
      targetLang,
      groupId: values.group?.trim() || (typeof data.groupId === "string" ? data.groupId : undefined),
      voicePresetId:
        values["voice-preset"]?.trim() || (typeof data.voicePresetId === "string" ? data.voicePresetId : undefined),
      disableMemory: values["disable-memory"] === true || data.disableMemory === true,
      rawPrompt: values["raw-prompt"] || (typeof data.rawPrompt === "string" ? data.rawPrompt : undefined),
      coverAspectRatio:
        values["aspect-ratio"] || (typeof data.coverAspectRatio === "string" ? data.coverAspectRatio : undefined),
      coverTier:
        values.tier === "1K" || values.tier === "2K" || values.tier === "4K"
          ? (values.tier as CoverResolutionTier)
          : undefined,
      sourceUrl,
      mediaPath: mediaPath ? resolve(mediaPath) : undefined,
      hookCount: values["hook-count"] ? Number(values["hook-count"]) : undefined,
    };
    return await repurposeWithAI(payload);
  }
  if (command === "subtitles") {
    const data = await readOptionalInput(values);
    const mediaPath = (positionals[1] || values.file || String(data.mediaPath || "")).trim();
    if (!mediaPath) fail("INVALID_INPUT");
    const payload = {
      mediaPath: resolve(mediaPath),
      language: values["target-lang"] || (typeof data.language === "string" ? data.language : undefined),
      outputSrtPath: values.output ? resolve(values.output) : undefined,
    };
    return await generateSrtSubtitles(payload.mediaPath, {
      language: payload.language,
      outputSrtPath: payload.outputSrtPath,
    });
  }
  if (command === "limits") {
    const data = await readOptionalInput(values);
    const platforms = values.integrations
      ? values.integrations
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean)
      : positionals.slice(1).length > 0
        ? positionals.slice(1)
        : Array.isArray(data.platforms)
          ? data.platforms.map(String)
          : [];
    if (platforms.length === 0) fail("INVALID_INPUT");
    const mediaMeta =
      data.mediaMeta && typeof data.mediaMeta === "object" && !Array.isArray(data.mediaMeta)
        ? (data.mediaMeta as MediaConstraintMeta)
        : undefined;
    return calcEffectiveLimitsDetailed(platforms, mediaMeta);
  }
  if (command === "llm:config") {
    const data = await readOptionalInput(values);
    if (Object.keys(data).length === 0 && !values.delete) {
      return await bridgeLlmGetConfig();
    }
    return await bridgeLlmSaveConfig({ ...data, ...(values.delete ? { delete: true } : {}) });
  }
  if (command === "calendar") {
    return await bridgeCalendarView({
      startDate: values.startDate?.trim() || undefined,
      endDate: values.endDate?.trim() || undefined,
      view: values.view === "week" ? "week" : "month",
      groupId: values.group?.trim() || undefined,
      platform: values.platform?.trim() || undefined,
    });
  }
  if (command === "queue:reschedule") {
    const jobId = (positionals[1] || values["job-id"] || values.id || "").trim();
    const scheduledAt = (values.schedule || values.date || positionals[2] || "").trim();
    if (!jobId || !scheduledAt) fail("INVALID_INPUT");
    return await bridgeQueueReschedule({
      jobId,
      scheduledAt,
      preserveTimeOfDay: values["preserve-time"] === true,
    });
  }
  if (command === "queue:recoverable-paused") {
    return await bridgeQueueRecoverablePaused();
  }
  if (command === "posts:update") {
    const data = await readOptionalInput(values);
    const jobId = (positionals[1] || values["job-id"] || values.id || String(data.jobId || "")).trim();
    if (!jobId) fail("INVALID_INPUT");
    return await bridgeQueueUpdatePublished({
      jobId,
      ...(values.title ? { title: values.title } : typeof data.title === "string" ? { title: data.title } : {}),
      ...(Array.isArray(values.content) && values.content.length > 0
        ? { content: values.content[0] }
        : typeof data.content === "string"
          ? { content: data.content }
          : {}),
      ...(values.tags
        ? {
            tags: values.tags
              .split(/[,，\n]+/)
              .map((t) => t.trim())
              .filter(Boolean),
          }
        : Array.isArray(data.tags)
          ? { tags: data.tags.map(String) }
          : {}),
      ...(values.privacy === "public" || values.privacy === "unlisted" || values.privacy === "private"
        ? { privacyStatus: values.privacy }
        : {}),
      ...(values.url ? { link: values.url } : {}),
    });
  }
  if (command === "analytics:snapshots") {
    const params = {
      platform: values.platform?.trim() || undefined,
      accountId: values["account-id"]?.trim() || undefined,
      workId: values["work-id"]?.trim() || undefined,
      jobId: values["job-id"]?.trim() || undefined,
      groupId: values.group?.trim() || undefined,
      days: values.days ? Number(values.days) : 30,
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
          jobId: params.jobId,
          accountKey: params.accountId,
          platform: params.platform,
          groupId: params.groupId,
          days: params.days,
        }),
      };
    }
  }
  if (command === "analytics:refresh") {
    const platform = (positionals[1] || values.platform || "").trim();
    if (!platform) fail("INVALID_INPUT");
    return await bridgeAnalyticsRefresh({
      platform,
      accountId: values["account-id"]?.trim() || undefined,
      workId: values["work-id"]?.trim() || undefined,
      jobId: values["job-id"]?.trim() || undefined,
      groupId: values.group?.trim() || undefined,
      force: values.force === true,
    });
  }
  if (command === "official-api:health") {
    const params = {
      provider: values.provider?.trim() || undefined,
      accountId: values["account-id"]?.trim() || undefined,
      probeRemote: values.force === true,
    };
    return await checkOfficialApiHealth(params);
  }
  if (command === "platform-options:sources") {
    const platform = (positionals[1] || values.platform || "").trim();
    if (!platform) fail("INVALID_INPUT");
    return { platform, sources: listDynamicOptionSources(platform) };
  }
  if (command === "platform-options:values") {
    const platform = (positionals[1] || values.platform || "").trim();
    const source = (positionals[2] || values.source || "").trim();
    if (!platform || !source) fail("INVALID_INPUT");
    const params = {
      platform,
      source,
      query: values.query?.trim() || undefined,
      regionCode: values.region?.trim() || undefined,
      accountId: values["account-id"]?.trim() || undefined,
      live: values.force === true,
    };
    return await getDynamicOptionValues(platform, source, params);
  }
  if (command === "platform-options:create") {
    const data = await readOptionalInput(values);
    const platform = (positionals[1] || values.platform || String(data.platform || "")).trim();
    const source = (positionals[2] || values.source || String(data.source || "")).trim();
    if (!platform || !source) fail("INVALID_INPUT");
    const payload =
      data.payload && typeof data.payload === "object" && !Array.isArray(data.payload)
        ? (data.payload as Record<string, unknown>)
        : {
            ...data,
            ...(values.label ? { name: values.label } : {}),
            ...(values.privacy ? { privacy: values.privacy } : {}),
          };
    return await createDynamicOptionValue(platform, source, payload, {
      accountId: values["account-id"]?.trim() || undefined,
    });
  }
  if (command === "accounts") return await bridgeAccounts(values.group?.trim() || values.customer?.trim() || undefined);
  if (command === "account-connect") {
    const data = await readOptionalInput(values);
    const accountKey =
      (typeof values.platform === "string" && values.platform.trim()) ||
      (typeof data.platform === "string" && data.platform.trim()) ||
      (typeof data.accountKey === "string" && data.accountKey.trim()) ||
      "";
    if (!accountKey) fail("INVALID_INPUT");
    return await bridgeOpenAccountProfile({
      accountKey,
      ...(values.label || typeof data.profileLabel === "string"
        ? { profileLabel: String(values.label || data.profileLabel).trim() }
        : {}),
      ...(values.profile || typeof data.profileId === "string"
        ? { profileId: String(values.profile || data.profileId).trim() }
        : {}),
    });
  }
  if (command === "account-update") {
    const data = await readOptionalInput(values);
    const accountId =
      (typeof values["account-id"] === "string" && values["account-id"].trim()) ||
      (typeof values.id === "string" && values.id.trim()) ||
      (typeof data.accountId === "string" && data.accountId.trim()) ||
      undefined;
    const profileId =
      (typeof values["profile-id"] === "string" && values["profile-id"].trim()) ||
      (typeof values.profile === "string" && values.profile.trim()) ||
      (typeof data.profileId === "string" && data.profileId.trim()) ||
      undefined;
    const profileLabel =
      (typeof values.label === "string" && values.label.trim()) ||
      (typeof data.profileLabel === "string" && data.profileLabel.trim()) ||
      undefined;
    const isDefaultForPlatform = values.default === true || data.isDefaultForPlatform === true || data.default === true;
    if (!accountId && !profileId) fail("INVALID_INPUT");
    if (!isDefaultForPlatform && !profileLabel) fail("INVALID_INPUT");
    return await bridgeUpdateConnectedAccount({
      ...(accountId ? { accountId } : {}),
      ...(profileId ? { profileId } : {}),
      ...(profileLabel ? { profileLabel } : {}),
      ...(isDefaultForPlatform ? { isDefaultForPlatform: true } : {}),
    });
  }
  if (command === "account-remove") {
    const data = await readOptionalInput(values);
    const accountId =
      (typeof values.id === "string" && values.id.trim()) ||
      (typeof data.accountId === "string" && data.accountId.trim()) ||
      "";
    if (!accountId) fail("INVALID_INPUT");
    return await bridgeRemoveConnectedAccount(accountId);
  }
  if (command === "matrix") return { capabilities: await bridgeCapabilities() };
  if (command === "rate-limits") return await bridgeRateLimits();
  if (command === "queue") {
    const filter = await readOptionalInput(values);
    return await bridgeQueueStatus({
      status: typeof filter.status === "string" ? filter.status : undefined,
      platform: typeof filter.platform === "string" ? filter.platform : undefined,
    });
  }
  if (command === "queue-enqueue") {
    const data = await readInput(values);
    if (typeof values["first-comment"] === "string" && values["first-comment"].trim()) {
      data.firstComment = values["first-comment"].trim();
    }
    if (values.optimal === true) {
      data.useOptimalWindow = true;
    }
    return await bridgeQueueEnqueue(data);
  }
  if (command === "queue-resume") {
    const data = await readOptionalInput(values);
    return await bridgeQueueResume({
      jobId: typeof data.jobId === "string" ? data.jobId : undefined,
      platform: typeof data.platform === "string" ? data.platform : undefined,
      status:
        data.status === "paused_human_action" ||
        data.status === "failed" ||
        data.status === "waiting_quota_window" ||
        data.status === "all"
          ? data.status
          : undefined,
      intervalMinutes: typeof data.intervalMinutes === "number" ? data.intervalMinutes : undefined,
    });
  }
  if (command === "queue-update") {
    const data = await readOptionalInput(values);
    const jobId =
      (typeof values["job-id"] === "string" && values["job-id"].trim()) ||
      (typeof data.jobId === "string" && data.jobId.trim()) ||
      "";
    if (!jobId) fail("INVALID_INPUT");
    const basePatch =
      data.patch && typeof data.patch === "object" && !Array.isArray(data.patch)
        ? { ...(data.patch as Record<string, unknown>) }
        : { ...data };
    if (typeof values.title === "string") basePatch.title = values.title;
    if (Array.isArray(values.content) && values.content.length > 0) {
      basePatch.content = values.content[values.content.length - 1];
    }
    if (typeof values.tags === "string") {
      basePatch.tags = values.tags
        .split(/[,，\n]+/)
        .map((t) => t.trim())
        .filter(Boolean);
    }
    if (typeof values.schedule === "string" && values.schedule.trim()) {
      basePatch.scheduledPublishTime = values.schedule.trim();
    }
    if (typeof values["account-id"] === "string" && values["account-id"].trim()) {
      basePatch.accountId = values["account-id"].trim();
    }
    if (typeof values["first-comment"] === "string") {
      basePatch.firstComment = values["first-comment"];
    }
    return await bridgeQueueUpdate(jobId, basePatch);
  }
  if (command === "queue-cancel") {
    const data = await readOptionalInput(values);
    const jobId =
      (typeof values["job-id"] === "string" && values["job-id"].trim()) ||
      (typeof data.jobId === "string" && data.jobId.trim()) ||
      undefined;
    const platform =
      (typeof values.platform === "string" && values.platform.trim()) ||
      (typeof data.platform === "string" && data.platform.trim()) ||
      undefined;
    const seriesId = typeof data.seriesId === "string" && data.seriesId.trim() ? data.seriesId.trim() : undefined;
    const jobIds = Array.isArray(data.jobIds)
      ? data.jobIds.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      : undefined;
    const status =
      data.status === "pending" ||
      data.status === "waiting_quota_window" ||
      data.status === "paused_human_action" ||
      data.status === "failed" ||
      data.status === "all_active"
        ? data.status
        : undefined;
    if (!jobId && !jobIds?.length && !platform && !seriesId && !status) fail("INVALID_INPUT");
    return await bridgeQueueCancel({
      ...(jobId ? { jobId } : {}),
      ...(jobIds?.length ? { jobIds } : {}),
      ...(platform ? { platform } : {}),
      ...(seriesId ? { seriesId } : {}),
      ...(status ? { status } : {}),
    });
  }
  if (command === "queue-purge") {
    const data = await readOptionalInput(values);
    const rawStatuses =
      typeof values.statuses === "string" && values.statuses.trim()
        ? values.statuses
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : Array.isArray(data.statuses)
          ? data.statuses
          : undefined;
    return await bridgeQueuePurge({
      ...(rawStatuses
        ? {
            statuses: rawStatuses.filter(
              (s): s is "completed" | "cancelled" | "failed" =>
                s === "completed" || s === "cancelled" || s === "failed",
            ),
          }
        : {}),
      ...(typeof values.platform === "string" && values.platform.trim()
        ? { platform: values.platform.trim() }
        : typeof data.platform === "string" && data.platform.trim()
          ? { platform: data.platform.trim() }
          : {}),
      ...(typeof data.seriesId === "string" && data.seriesId.trim() ? { seriesId: data.seriesId.trim() } : {}),
      ...(typeof values["job-id"] === "string" && values["job-id"].trim()
        ? { jobId: values["job-id"].trim() }
        : typeof data.jobId === "string" && data.jobId.trim()
          ? { jobId: data.jobId.trim() }
          : {}),
    });
  }
  if (command === "queue-rebalance") {
    const data = await readOptionalInput(values);
    return await bridgeQueueRebalance({
      intervalMinutes: typeof data.intervalMinutes === "number" ? data.intervalMinutes : undefined,
    });
  }
  if (command === "queue-heal") {
    const data = await readOptionalInput(values);
    return await bridgeQueueHeal({
      intervalMinutes: typeof data.intervalMinutes === "number" ? data.intervalMinutes : undefined,
    });
  }
  if (command === "workspace-ui") {
    const data = await readOptionalInput(values);
    const rawSub = positionals[1] ?? (typeof data.subAction === "string" ? data.subAction : "inspect");
    const subAction: "open" | "inspect" | "trigger" =
      rawSub === "open" || rawSub === "inspect" || rawSub === "trigger" ? rawSub : "inspect";
    const uiActionRaw = values["ui-action"] ?? (typeof data.uiAction === "string" ? data.uiAction : undefined);
    const uiAction =
      uiActionRaw === "heal" ||
      uiActionRaw === "probe-accounts" ||
      uiActionRaw === "resume" ||
      uiActionRaw === "retry-failed" ||
      uiActionRaw === "reload-extension"
        ? uiActionRaw
        : undefined;
    return await bridgeWorkspaceUi({
      subAction,
      hash: values.hash ?? (typeof data.hash === "string" ? data.hash : undefined),
      active: typeof data.active === "boolean" ? data.active : undefined,
      uiAction,
      platform: values.platform ?? (typeof data.platform === "string" ? data.platform : undefined),
      jobId: values["job-id"] ?? (typeof data.jobId === "string" ? data.jobId : undefined),
    });
  }
  if (command === "queue-tick") {
    return await bridgeQueueTick();
  }
  if (command === "extension-reload") {
    return await bridgeReloadExtension();
  }
  if (command === "wechat-mp-config") {
    const data = await readOptionalInput(values);
    if (Object.keys(data).length === 0) {
      return await bridgeWeChatMpGetConfig();
    }
    if (data.delete === true) {
      return await bridgeWeChatMpDeleteConfig(
        typeof data.accountId === "string" ? data.accountId : typeof data.appId === "string" ? data.appId : undefined,
      );
    }
    return await bridgeWeChatMpSaveConfig(data);
  }
  if (command === "wechat-mp-publish") {
    const data = await readInput(values);
    return await bridgeWeChatMpPublish(data);
  }
  if (command === "wecom-moments-config") {
    const data = await readOptionalInput(values);
    if (Object.keys(data).length === 0) {
      return await bridgeWeComMomentsGetConfig();
    }
    if (data.delete === true) {
      return await bridgeWeComMomentsDeleteConfig();
    }
    return await bridgeWeComMomentsSaveConfig(data);
  }
  if (command === "wecom-moments-staff") {
    return await bridgeWeComMomentsListStaff();
  }
  if (command === "wecom-moments-publish") {
    const data = await readInput(values);
    return await bridgeWeComMomentsPublish(data);
  }
  if (command === "official-api-config") {
    const data = await readOptionalInput(values);
    const shouldDelete = values.delete === true || data.delete === true;
    const providerKey =
      (typeof values.provider === "string" && values.provider.trim()) ||
      (typeof values.id === "string" && values.id.trim()) ||
      (typeof data.id === "string" && data.id.trim()) ||
      (typeof data.provider === "string" && data.provider.trim()) ||
      undefined;
    if (shouldDelete) {
      return await bridgeOfficialApiDeleteConfig(providerKey);
    }
    if (Object.keys(data).length === 0 && !values.provider) {
      return await bridgeOfficialApiGetConfig();
    }
    return await bridgeOfficialApiSaveConfig({
      ...data,
      ...(values.provider ? { provider: values.provider } : {}),
      ...(values.label ? { label: values.label } : {}),
    });
  }
  if (command === "official-api-publish") {
    const data = await readInput(values);
    if (typeof values.platform === "string" && values.platform.trim()) {
      data.platform = values.platform.trim();
    }
    if (typeof values["first-comment"] === "string" && values["first-comment"].trim()) {
      data.firstComment = values["first-comment"].trim();
    }
    return await bridgeOfficialApiPublish(data);
  }
  if (command === "post-comment") {
    const data = await readOptionalInput(values);
    const platform =
      (typeof values.platform === "string" && values.platform.trim()) ||
      (typeof data.platform === "string" && data.platform.trim()) ||
      "";
    const comment =
      (typeof values.comment === "string" && values.comment.trim()) ||
      (typeof values["first-comment"] === "string" && values["first-comment"].trim()) ||
      (typeof data.comment === "string" && data.comment.trim()) ||
      "";
    const postUrl =
      (typeof values.url === "string" && values.url.trim()) ||
      (typeof data.url === "string" && data.url.trim()) ||
      undefined;
    const remoteId = typeof data.remoteId === "string" && data.remoteId.trim() ? data.remoteId.trim() : undefined;
    if (!platform || !comment || (!postUrl && !remoteId)) fail("INVALID_INPUT");
    return await bridgePostComment({
      platform,
      comment,
      ...(postUrl ? { url: postUrl } : {}),
      ...(remoteId ? { remoteId } : {}),
      ...(typeof values["account-id"] === "string" && values["account-id"].trim()
        ? { accountId: values["account-id"].trim() }
        : typeof data.accountId === "string"
          ? { accountId: data.accountId }
          : {}),
      ...(typeof values["profile-id"] === "string" && values["profile-id"].trim()
        ? { profileId: values["profile-id"].trim() }
        : typeof data.profileId === "string"
          ? { profileId: data.profileId }
          : {}),
    });
  }
  if (command === "recipes") return await bridgeRecipes();
  if (command === "recipes-sync") {
    const data = await readOptionalInput(values);
    return await bridgeSyncRecipes({
      ...(typeof data.sourceUrl === "string" && data.sourceUrl ? { sourceUrl: data.sourceUrl } : {}),
      ...(typeof data.allowSameVersion === "boolean" ? { allowSameVersion: data.allowSameVersion } : {}),
    });
  }
  if (command === "engine-publish") {
    const data = await readInput(values);
    if ((data.engine !== "biliup" && data.engine !== "cdp") || !data.params || typeof data.params !== "object") {
      fail("INVALID_INPUT");
    }
    return await bridgeEngineExecute({
      engine: data.engine,
      params: data.params as Record<string, unknown>,
    });
  }
  if (command === "drafts") {
    const data = await readOptionalInput(values);
    const status = typeof data.status === "string" ? data.status : undefined;
    return { drafts: await bridgeDrafts(status) };
  }
  if (command === "draft") {
    const data = await readInput(values);
    if (typeof data.id !== "string" || !data.id) fail("INVALID_INPUT");
    return { draft: await bridgeDraft(data.id) };
  }
  if (command === "draft-save") {
    const data = await readInput(values);
    const draft =
      data.draft && typeof data.draft === "object" && !Array.isArray(data.draft)
        ? (data.draft as Record<string, unknown>)
        : data;
    return {
      draft: await bridgeDraftSave(draft, typeof data.id === "string" ? data.id : undefined),
    };
  }
  if (command === "draft-restore") {
    const data = await readInput(values);
    if (typeof data.draftId !== "string" || typeof data.version !== "number" || !Number.isInteger(data.version))
      fail("INVALID_INPUT");
    return { draft: await bridgeDraftRestore(data.draftId, data.version) };
  }
  if (command === "draft-delete") {
    const data = await readInput(values);
    if (typeof data.id !== "string" || !data.id) fail("INVALID_INPUT");
    return await bridgeDraftDelete(data.id);
  }
  if (command === "publish" || command === "status") {
    const data = await readInput(values);
    if (command === "status") {
      if (typeof data.taskId !== "string" || !data.taskId) fail("INVALID_INPUT");
      return { task: await bridgeTask(data.taskId) };
    }
    const platforms = Array.isArray(data.platforms)
      ? data.platforms.filter((name): name is string => typeof name === "string" && name.length > 0)
      : [];
    if (!platforms.length) fail("INVALID_INPUT");
    const contentType =
      typeof data.contentType === "string" && ["dynamic", "article", "video", "podcast"].includes(data.contentType)
        ? data.contentType
        : "dynamic";
    const payload =
      data.data && typeof data.data === "object" && !Array.isArray(data.data)
        ? data.data
        : {
            title: typeof data.title === "string" ? data.title : "",
            content: typeof data.content === "string" ? data.content : "",
            ...(typeof data.description === "string" ? { description: data.description } : {}),
            ...(typeof data.digest === "string" ? { digest: data.digest } : {}),
            ...(typeof data.htmlContent === "string" ? { htmlContent: data.htmlContent } : {}),
            ...(typeof data.markdownContent === "string" ? { markdownContent: data.markdownContent } : {}),
            tags: Array.isArray(data.tags) ? data.tags : [],
            ...(typeof data.category === "string" ? { category: data.category } : {}),
            ...(typeof data.original === "boolean" ? { original: data.original } : {}),
            ...(typeof values["first-comment"] === "string" && values["first-comment"].trim()
              ? { firstComment: values["first-comment"].trim() }
              : typeof data.firstComment === "string" && data.firstComment.trim()
                ? { firstComment: data.firstComment.trim() }
                : {}),
            ...(data.scheduledPublishTime !== undefined ? { scheduledPublishTime: data.scheduledPublishTime } : {}),
            ...(typeof data.videoPath === "string" ? { videoPath: data.videoPath } : {}),
            ...(typeof data.coverPath === "string" ? { coverPath: data.coverPath } : {}),
            ...(typeof data.verticalCoverPath === "string" ? { verticalCoverPath: data.verticalCoverPath } : {}),
            ...(typeof data.horizontalCoverPath === "string" ? { horizontalCoverPath: data.horizontalCoverPath } : {}),
            ...(Array.isArray(data.imagePaths) ? { imagePaths: data.imagePaths } : {}),
            ...(typeof data.audioPath === "string" ? { audioPath: data.audioPath } : {}),
            ...(contentType === "dynamic" && !Array.isArray(data.imagePaths) ? { images: [], videos: [] } : {}),
          };
    const variants =
      data.variants && typeof data.variants === "object" && !Array.isArray(data.variants) ? data.variants : undefined;
    const syncData =
      data.syncData && typeof data.syncData === "object"
        ? data.syncData
        : {
            platforms: platforms.map((name) => ({ name })),
            isAutoPublish: data.autoPublish === true,
            data: payload,
            ...(variants ? { variants } : {}),
          };
    return {
      delivery: await bridgePublish(
        syncData,
        typeof data.sourceWindowId === "number" && Number.isInteger(data.sourceWindowId)
          ? data.sourceWindowId
          : undefined,
      ),
    };
  }
  if (command !== "adapt" && command !== "lint") fail("CAPABILITY_NOT_CONNECTED");
  const data = await readInput(values);
  if (
    (data.title !== undefined && typeof data.title !== "string") ||
    (data.content !== undefined && typeof data.content !== "string") ||
    (data.tags !== undefined &&
      (!Array.isArray(data.tags) || !data.tags.every((tag: unknown) => typeof tag === "string")))
  )
    fail("INVALID_INPUT");
  const master = {
    title: typeof data.title === "string" ? data.title : "",
    content: typeof data.content === "string" ? data.content : "",
    tags: data.tags as string[] | undefined,
  };
  if (command === "adapt") {
    const platformKeys = Array.isArray(data.platforms)
      ? data.platforms.filter((key): key is string => typeof key === "string")
      : [];
    if (!platformKeys.length || !platformKeys.every((key) => getProfile(key))) fail("UNKNOWN_PLATFORM");
    const adapted = await repurposeWithAI({
      mode: "adapt",
      title: master.title,
      content: master.content,
      tags: master.tags,
      platforms: platformKeys,
      groupId: typeof data.groupId === "string" ? data.groupId : undefined,
      voicePresetId: typeof data.voicePresetId === "string" ? data.voicePresetId : undefined,
      disableMemory: data.disableMemory === true,
    });
    return {
      ...adapted,
      mode: adapted.executionMode === "ai" ? "ai" : "rules",
    };
  }
  const profile = typeof data.platform === "string" ? getProfile(data.platform) : undefined;
  if (!profile) fail("UNKNOWN_PLATFORM");
  const kind =
    typeof data.kind === "string" && ["dynamic", "article", "video", "podcast"].includes(data.kind)
      ? (data.kind as ContentMedia["kind"])
      : undefined;
  if (data.kind !== undefined && !kind) fail("INVALID_INPUT");
  const media: ContentMedia = {
    kind,
    videoCount: number(data.videoCount),
    audioCount: number(data.audioCount),
  };
  const issues = lint(master, profile, number(data.imageCount), media);
  return { issues, pass: !issues.some((issue) => issue.level === "error") };
}

main()
  .then((result) => {
    const envelope = { ok: true, result };
    console.log(cliOutputFormat === "yaml" ? toCompactYaml(envelope) : JSON.stringify(envelope));
  })
  .catch((error: unknown) => {
    const messages: Record<string, string> = {
      INVALID_INPUT: "Provide valid JSON and supported options.",
      UNKNOWN_PLATFORM: "A requested platform has no configured profile.",
      CAPABILITY_NOT_CONNECTED: "This command is not connected. No operation was performed.",
      EXTENSION_NOT_CONNECTED: "The extension is not connected to the local bridge yet.",
      BRIDGE_UNAVAILABLE: "The local bridge could not start on 127.0.0.1:8797.",
      TASK_NOT_FOUND: "No publication task with that id.",
      EXTENSION_TIMEOUT: "The extension did not answer in time; the task may still be running.",
      DRAFT_NOT_FOUND: "No draft with that id.",
      VERSION_NOT_FOUND: "No draft version with that number.",
      DRAFT_CONFLICT: "The draft changed; read it again before saving.",
    };
    const raw = error instanceof Error ? error.message : String(error);
    const code = raw in messages ? raw : "BRIDGE_ERROR";
    const errEnvelope = { ok: false, error: { code, message: code === "BRIDGE_ERROR" ? raw : messages[code] } };
    console.log(cliOutputFormat === "yaml" ? toCompactYaml(errEnvelope) : JSON.stringify(errEnvelope));
    process.exitCode = 1;
  });
