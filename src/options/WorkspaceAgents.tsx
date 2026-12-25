import {
  Bot,
  Calendar,
  Check,
  Cloud,
  Copy,
  ExternalLink,
  FileCheck2,
  Globe,
  Link2,
  List,
  LogOut,
  MessageSquarePlus,
  Pencil,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { deleteDraftData, listDrafts } from "~drafts/storage";
import type { Draft } from "~drafts/types";
import {
  CLOUD_SESSION_STORAGE_KEY,
  type CloudAccountProfile,
  type CloudSessionState,
  type CommercialCatalog,
  buildCloudAgentOnboardingPrompt,
  clearCloudSession,
  fallbackCommercialCatalog,
  fetchCommercialCatalog,
  fetchConsoleCloudProfile,
  persistCloudSession,
  pollConsoleDeviceLogin,
  startConsoleDeviceLogin,
} from "~postpilot/commercial-catalog";
import { COMPANION_INSTALL_CMD } from "~postpilot/companion-install";
import {
  CONNECTED_ACCOUNTS_STORAGE_KEY,
  CORE_ACCOUNT_PLATFORMS,
  type ConnectedAccountRecord,
  type ConnectedAccountsSnapshot,
  formatPlatformAccountSuffix,
  parseConnectedAccountsSnapshot,
  readStoredConnectedAccountsSnapshot,
  resolveAccountKeyForPlatformName,
} from "~postpilot/connected-accounts";
import {
  CONSOLE_BRAND_STORAGE_KEY,
  CONSOLE_TOKEN_STORAGE_KEY,
  type ConsoleBrandPreference,
  resolveConsoleBrand,
  resolveConsoleOrigin,
  resolveConsoleSuiteUrl,
} from "~postpilot/gtm";
import { getLocale } from "~postpilot/i18n";
import { getImageConfig } from "~postpilot/image";
import { getPlatformRateLimitPolicy } from "../../agent/core/rate-limits";
import PlatformLogo from "./PlatformLogo";
import WorkspaceCalendar, { type CalendarJob } from "./WorkspaceCalendar";

const DEFAULT_STUDIO_ENDPOINT = "https://studio.pulseagent.io";
const DEFAULT_HYBRID_CLOUD_ORIGIN = "https://cast.pulseagent.io";

interface CloudRunnerStatusView {
  configured: boolean;
  running: boolean;
  origin: string;
  runnerId: string | null;
  apiKeyMasked: string | null;
  channels: string[];
  localExtensionOnline: boolean;
  lastError: string | null;
}

interface CloudResidentialSlotView {
  id: string;
  channel: string;
  accountLabel: string;
  region: string;
  proxyProvider: string;
  exitIpObserved?: string | null;
  sessionStatus: string;
  status: string;
  monthlyUsd?: number;
}

interface AgentAuditEntry {
  id: string;
  action: string;
  at: number;
  ok: boolean;
  summary: string;
}

interface ExtensionAgentStatus {
  ok: boolean;
  extensionId?: string;
  version?: string;
  paired?: boolean;
  audit?: AgentAuditEntry[];
  cachedRecipeVersion?: number | null;
}

interface CloudRelayStatus {
  connected: boolean;
  agentClientName: string | null;
  agentLastSeenAt: string | null;
  checkedAt: number;
  origin: string;
}

interface CloudRelayResponse {
  ok: boolean;
  pairKey?: string;
  relayState?: CloudRelayStatus | null;
  deliveredCount?: number;
  autonomousForwardedCount?: number;
  error?: string;
}

interface AutonomousPlatformSummary {
  platform: string;
  pending: number;
  running: number;
  waitingQuota: number;
  pausedHuman: number;
  completed: number;
  failed: number;
  cancelled: number;
}

interface AutonomousQueueSummary {
  total: number;
  pending: number;
  waitingQuota: number;
  pausedHuman: number;
  running: number;
  completed: number;
  failed: number;
  nextRunAt: string | null;
  updatedAt: string | null;
  pausedPlatforms?: string[];
  byPlatform?: AutonomousPlatformSummary[];
}

const PLAIN_PLATFORM_NAMES: Record<string, { zh: string; en: string }> = {
  VIDEO_DOUYIN: { zh: "抖音", en: "Douyin" },
  VIDEO_REDNOTE: { zh: "小红书", en: "RedNote" },
  VIDEO_BILIBILI: { zh: "B站", en: "Bilibili" },
  VIDEO_WEIXINCHANNEL: { zh: "视频号", en: "WeChat Channels" },
  VIDEO_KUAISHOU: { zh: "快手", en: "Kuaishou" },
  VIDEO_ZHIHU: { zh: "知乎", en: "Zhihu" },
  VIDEO_WEIBO: { zh: "微博", en: "Weibo" },
  VIDEO_YOUTUBE: { zh: "YouTube", en: "YouTube" },
  VIDEO_TIKTOK: { zh: "TikTok", en: "TikTok" },
  VIDEO_X: { zh: "X", en: "X" },
  VIDEO_WEIXIN: { zh: "微信公众号", en: "WeChat MP" },
  ARTICLE_WEIXIN: { zh: "微信公众号", en: "WeChat MP" },
  ARTICLE_BAIJIAHAO: { zh: "百家号", en: "Baijiahao" },
  ARTICLE_CSDN: { zh: "CSDN", en: "CSDN" },
  VIDEO_BAIJIAHAO: { zh: "百家号", en: "Baijiahao" },
  DYNAMIC_WEIXIN: { zh: "微信公众号", en: "WeChat MP" },
  DYNAMIC_X: { zh: "X", en: "X" },
  DYNAMIC_LINKEDIN: { zh: "LinkedIn", en: "LinkedIn" },
  DYNAMIC_THREADS: { zh: "Threads", en: "Threads" },
  DYNAMIC_FACEBOOK: { zh: "Facebook", en: "Facebook" },
  DYNAMIC_INSTAGRAM: { zh: "Instagram", en: "Instagram" },
  DYNAMIC_WEIBO: { zh: "微博", en: "Weibo" },
  DYNAMIC_ZHIHU: { zh: "知乎", en: "Zhihu" },
  DYNAMIC_REDNOTE: { zh: "小红书", en: "RedNote" },
  DYNAMIC_DOUYIN: { zh: "抖音", en: "Douyin" },
  DYNAMIC_BILIBILI: { zh: "B站", en: "Bilibili" },
  DYNAMIC_WEIXINCHANNEL: { zh: "视频号", en: "WeChat Channels" },
  DYNAMIC_KUAISHOU: { zh: "快手", en: "Kuaishou" },
};

function getPlainPlatformName(platform: string, isZh: boolean): string {
  const mapped = PLAIN_PLATFORM_NAMES[platform];
  if (mapped) return isZh ? mapped.zh : mapped.en;
  return isZh ? "发布渠道" : "Channel";
}

function getPlatformLoginHref(platform: string): string {
  const accountKey = resolveAccountKeyForPlatformName(platform);
  const core = CORE_ACCOUNT_PLATFORMS.find((item) => item.accountKey === accountKey);
  if (core?.homeUrl) return core.homeUrl;
  if (/BAIJIAHAO/i.test(platform)) return "https://baijiahao.baidu.com/";
  if (/CSDN/i.test(platform)) return "https://mp.csdn.net/";
  return "https://www.google.com/";
}

interface AutonomousJobItem {
  id: string;
  seriesId?: string;
  platform: string;
  title: string;
  content?: string;
  description?: string;
  tags?: string[];
  category?: string;
  status: string;
  strategy?: string;
  scheduledAt: string;
  scheduledAtMs?: number;
  nextAttemptAtMs?: number;
  accountId?: string;
  accountName?: string;
  profileId?: string;
  groupId?: string;
  contentType?: "dynamic" | "article" | "video" | "podcast";
  resultUrl?: string;
  settings?: Record<string, unknown>;
  humanActionReason?: string;
  lastReason?: string;
  lastError?: string;
  firstComment?: string;
  firstCommentStatus?: "pending" | "posted" | "scheduled_followup" | "skipped" | "failed";
  firstCommentError?: string;
}

type OfficialApiProviderId =
  | "youtube"
  | "linkedin"
  | "x"
  | "tiktok"
  | "instagram"
  | "threads"
  | "pinterest"
  | "facebook";

interface OfficialApiConnectorSummaryItem {
  id: string;
  provider: OfficialApiProviderId;
  label: string;
  enabled: boolean;
  fallbackToBrowser: boolean;
  configured: boolean;
  tokenMasked?: string;
  clientIdMasked?: string;
  hasRefreshToken: boolean;
  authorUrn?: string;
  channelTitle?: string;
  username?: string;
  privacyStatus?: "public" | "unlisted" | "private";
  pageId?: string;
  igUserId?: string;
  threadsUserId?: string;
  boardId?: string;
  defaultBoardId?: string;
  openId?: string;
  verifiedAt: string | null;
  lastError: string | null;
  updatedAt: string;
}

interface OfficialApiHealthItem {
  id?: string;
  provider: string;
  status?: "healthy" | "expiring_soon" | "needs_reauth" | "unconfigured" | string;
  healthy?: boolean;
  needsReauth?: boolean;
  message?: string;
}

interface OfficialApiConfigResponse {
  ok?: boolean;
  configured?: boolean;
  connectors?: OfficialApiConnectorSummaryItem[];
  error?: string;
}

const UNCERTAIN_PUBLISH_RE =
  /publish_outcome_uncertain|wsAutoPublishUnconfirmed|wsPublicationInterrupted|upload_timeout/i;

function isUncertainPublishJob(job: AutonomousJobItem): boolean {
  const signal = `${job.humanActionReason || ""} ${job.lastReason || ""} ${job.lastError || ""}`;
  return UNCERTAIN_PUBLISH_RE.test(signal);
}

function parseRecoverablePausedPayload(raw: unknown): { count: number; platforms: string[] } | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as {
    recoverableTotal?: unknown;
    totalRecoverable?: unknown;
    platforms?: Array<{ platform?: string; count?: number } | string>;
    byPlatform?: Array<{ platform?: string; count?: number }>;
  };
  const count =
    typeof rec.recoverableTotal === "number"
      ? rec.recoverableTotal
      : typeof rec.totalRecoverable === "number"
        ? rec.totalRecoverable
        : null;
  if (count === null) return null;
  const platformSource = Array.isArray(rec.platforms)
    ? rec.platforms
    : Array.isArray(rec.byPlatform)
      ? rec.byPlatform
      : [];
  const platforms = platformSource
    .map((item) => (typeof item === "string" ? item : typeof item?.platform === "string" ? item.platform : ""))
    .filter(Boolean);
  return { count, platforms };
}

function toLocalDatetimeInput(value?: string | number): string {
  if (value === undefined || value === null || value === "") return "";
  const date = typeof value === "number" ? new Date(value) : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function humanizeExceptionReason(job: AutonomousJobItem, isZh: boolean): string {
  const signal = `${job.humanActionReason || ""} ${job.lastReason || ""} ${job.lastError || ""}`;
  if (/captcha/i.test(signal)) {
    return isZh
      ? "平台触发安全验证，请在浏览器完成验证后恢复"
      : "Platform security check required — verify in Chrome then resume";
  }
  if (/qr/i.test(signal)) {
    return isZh
      ? "需要扫码确认登录，完成后点击恢复即可续传"
      : "QR login confirmation required — scan in Chrome then resume";
  }
  if (/sms/i.test(signal)) {
    return isZh ? "需要短信验证身份，完成后可一键恢复" : "SMS verification required — complete in Chrome then resume";
  }
  if (/account_restricted/i.test(signal)) {
    return isZh
      ? "平台账号处于受限状态，请先在创作者后台确认状态"
      : "Account restricted by platform — check creator studio";
  }
  if (/login_required|未检测到该平台登录态/i.test(signal)) {
    return isZh
      ? "当前浏览器登录态已过期或未登录，登录后可一键恢复"
      : "Session expired or not signed in on Chrome — sign in then resume";
  }
  if (/local_media_missing/i.test(signal)) {
    return isZh
      ? "原视频或封面文件未找到，请确认外接硬盘或源文件已就位"
      : "Source media file missing — check disk path before retrying";
  }
  if (/upload_timeout|TIMEOUT|bridge_dispatch_error|extension_offline/i.test(signal)) {
    return isZh ? "此前浏览器响应超时，现已支持自动错峰重试" : "Browser response timed out previously — ready to retry";
  }
  if (/composer_not_found/i.test(signal)) {
    return isZh
      ? "创作者发布页加载不完整或未登录，重试或重新登录后可恢复"
      : "Creator composer did not finish loading — retry or sign in";
  }
  if (/publish_unconfirmed|needs_review|wsAutoPublishUnconfirmed/i.test(signal)) {
    return isZh
      ? "内容已送达编辑器但未收到发布回执，请重试或核对草稿箱"
      : "Submitted to editor without publish receipt — retry or check drafts";
  }
  if (/upload_failed/i.test(signal)) {
    return isZh ? "媒体上传中断，点击重试会自动重新提交" : "Media upload interrupted — click retry to re-upload";
  }
  return job.status === "paused_human_action"
    ? isZh
      ? "等待在浏览器确认登录或安全校验"
      : "Waiting for browser sign-in or verification"
    : isZh
      ? "此前投递未完成，点击重试即可按 1 小时节奏续传"
      : "Previous delivery did not complete — retry on 1h pacing";
}

interface AutonomousStatusResponse {
  ok: boolean;
  autonomousEnabled?: boolean;
  bridgePaired?: boolean;
  summary?: AutonomousQueueSummary | null;
  jobs?: AutonomousJobItem[];
}

interface WeChatMpAccountItem {
  id: string;
  label: string;
  appIdMasked?: string;
  accountType?: "service" | "subscription_verified" | "subscription_personal";
  defaultPublishMode?: "freepublish" | "draft_only";
  verifiedAt?: string | null;
  lastError?: string | null;
}

interface WeChatMpConfigResponse {
  ok: boolean;
  configured?: boolean;
  saved?: boolean;
  verified?: boolean;
  appIdMasked?: string;
  accountType?: "service" | "subscription_verified" | "subscription_personal";
  defaultPublishMode?: "freepublish" | "draft_only";
  verifiedAt?: string | null;
  lastError?: string | null;
  code?: string;
  egressIp?: string;
  errmsg?: string;
  message?: string;
  accounts?: WeChatMpAccountItem[];
}

function sendRuntimeMessage<T>(payload: Record<string, unknown>): Promise<T | null> {
  return new Promise((resolve) => {
    if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
      resolve(null);
      return;
    }
    chrome.runtime.sendMessage(payload, (resp) => {
      if (chrome.runtime.lastError) {
        resolve(null);
        return;
      }
      resolve((resp as T) ?? null);
    });
  });
}

export default function WorkspaceAgents({
  onOpenWorkbench,
  onOpenDraft,
  onCreateForDate,
}: {
  onOpenWorkbench?: () => void;
  onOpenDraft?: (draft: Draft) => void;
  onCreateForDate?: (dateIso: string) => void;
}) {
  const locale = getLocale();
  const isZh = locale.toLowerCase().startsWith("zh");
  const lang: "zh" | "en" = isZh ? "zh" : "en";

  const [consoleBrand, setConsoleBrand] = useState<ConsoleBrandPreference>("auto");
  const activeBrand = resolveConsoleBrand(consoleBrand, locale);
  const activeOrigin = resolveConsoleOrigin(activeBrand);

  const [cloudSession, setCloudSession] = useState<CloudSessionState | null>(null);
  const [cloudProfile, setCloudProfile] = useState<CloudAccountProfile | null>(null);
  const [deviceAuthPending, setDeviceAuthPending] = useState<{
    userCode: string;
    verifyUrl: string;
  } | null>(null);
  const [cloudNotice, setCloudNotice] = useState<{ ok: boolean; text: string; drafted?: boolean } | null>(null);
  const [kbQuery, setKbQuery] = useState("");
  const [pullingKb, setPullingKb] = useState(false);

  const [cloudRelayKey, setCloudRelayKey] = useState<string>("");
  const [cloudRelay, setCloudRelay] = useState<CloudRelayStatus | null>(null);
  const [extStatus, setExtStatus] = useState<ExtensionAgentStatus | null>(null);
  const [studioUrl, setStudioUrl] = useState<string>(DEFAULT_STUDIO_ENDPOINT);
  const [catalog, setCatalog] = useState<CommercialCatalog>(() => fallbackCommercialCatalog(activeBrand, lang));
  const [pendingDrafts, setPendingDrafts] = useState<Draft[]>([]);
  const [deletingDraftId, setDeletingDraftId] = useState<string | null>(null);

  const [checking, setChecking] = useState(false);
  const [statusNotice, setStatusNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [copiedCompanionCmd, setCopiedCompanionCmd] = useState(false);

  const [vocCategory, setVocCategory] = useState("bug");
  const [vocPlatform, setVocPlatform] = useState("VIDEO_WEIXINCHANNEL");
  const [vocMessage, setVocMessage] = useState("");
  const [sendingVoc, setSendingVoc] = useState(false);
  const [vocMsg, setVocMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [autonomousEnabled, setAutonomousEnabled] = useState<boolean>(true);
  const [autonomousSummary, setAutonomousSummary] = useState<AutonomousQueueSummary | null>(null);
  const [autonomousJobs, setAutonomousJobs] = useState<AutonomousJobItem[]>([]);
  const [queueViewMode, setQueueViewMode] = useState<"list" | "calendar">("list");
  const [recoverableSummaryLoaded, setRecoverableSummaryLoaded] = useState<boolean>(false);
  const [recoverablePausedCount, setRecoverablePausedCount] = useState<number>(0);
  const [recoverablePlatforms, setRecoverablePlatforms] = useState<string[]>([]);
  const [autonomousNotice, setAutonomousNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [healingQueue, setHealingQueue] = useState(false);
  const [resumingQueue, setResumingQueue] = useState(false);
  const [retryingFailed, setRetryingFailed] = useState(false);
  const [busyPlatformAction, setBusyPlatformAction] = useState<string | null>(null);
  const [queuePlatformFilter, setQueuePlatformFilter] = useState<string>("all");
  const [queueSearchQuery, setQueueSearchQuery] = useState<string>("");
  const [purgingHistory, setPurgingHistory] = useState(false);
  const [editingJob, setEditingJob] = useState<AutonomousJobItem | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editContent, setEditContent] = useState("");
  const [editTags, setEditTags] = useState("");
  const [editFirstComment, setEditFirstComment] = useState("");
  const [editScheduledAt, setEditScheduledAt] = useState("");
  const [editAccountId, setEditAccountId] = useState("");
  const [editErrors, setEditErrors] = useState<{ title?: string; scheduledAt?: string; form?: string }>({});
  const [editTouched, setEditTouched] = useState<{ title?: boolean; scheduledAt?: boolean }>({});
  const [savingJobEdit, setSavingJobEdit] = useState(false);
  const editJobDialogRef = useRef<HTMLDialogElement | null>(null);
  const editTitleInputRef = useRef<HTMLInputElement | null>(null);
  const editScheduledInputRef = useRef<HTMLInputElement | null>(null);

  const [wechatConfig, setWechatConfig] = useState<WeChatMpConfigResponse | null>(null);
  const [wechatLabel, setWechatLabel] = useState("");
  const [wechatAppId, setWechatAppId] = useState("");
  const [wechatAppSecret, setWechatAppSecret] = useState("");
  const [wechatAccountType, setWechatAccountType] = useState<
    "service" | "subscription_verified" | "subscription_personal"
  >("subscription_verified");
  const [wechatPublishMode, setWechatPublishMode] = useState<"freepublish" | "draft_only">("freepublish");
  const [savingWechat, setSavingWechat] = useState(false);
  const [wechatNotice, setWechatNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const [officialApiConfig, setOfficialApiConfig] = useState<OfficialApiConfigResponse | null>(null);
  const [officialHealthMap, setOfficialHealthMap] = useState<Record<string, OfficialApiHealthItem>>({});
  const [checkingOfficialHealth, setCheckingOfficialHealth] = useState(false);
  const [officialProvider, setOfficialProvider] = useState<OfficialApiProviderId>("youtube");
  const [officialLabel, setOfficialLabel] = useState("");
  const [officialAccessToken, setOfficialAccessToken] = useState("");
  const [officialRefreshToken, setOfficialRefreshToken] = useState("");
  const [officialClientId, setOfficialClientId] = useState("");
  const [officialClientSecret, setOfficialClientSecret] = useState("");
  const [officialAuthorUrn, setOfficialAuthorUrn] = useState("");
  const [officialPrivacy, setOfficialPrivacy] = useState<"public" | "unlisted" | "private">("public");
  const [officialExtraId, setOfficialExtraId] = useState("");
  const [officialFallback, setOfficialFallback] = useState(true);
  const [officialErrors, setOfficialErrors] = useState<{
    token?: string;
    refreshPair?: string;
    authorUrn?: string;
    form?: string;
  }>({});
  const [officialTouched, setOfficialTouched] = useState<{
    token?: boolean;
    refreshPair?: boolean;
    authorUrn?: boolean;
  }>({});
  const [savingOfficialApi, setSavingOfficialApi] = useState(false);
  const [officialNotice, setOfficialNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const officialTokenInputRef = useRef<HTMLInputElement | null>(null);
  const officialClientIdInputRef = useRef<HTMLInputElement | null>(null);
  const officialAuthorUrnInputRef = useRef<HTMLInputElement | null>(null);

  const [cloudRunnerStatus, setCloudRunnerStatus] = useState<CloudRunnerStatusView | null>(null);
  const [cloudResidentialSlots, setCloudResidentialSlots] = useState<CloudResidentialSlotView[]>([]);
  const [cloudPairOrigin, setCloudPairOrigin] = useState<string>(DEFAULT_HYBRID_CLOUD_ORIGIN);
  const [cloudPairKeyInput, setCloudPairKeyInput] = useState<string>("");
  const [cloudPairKeyError, setCloudPairKeyError] = useState<string>("");
  const [cloudPairKeyTouched, setCloudPairKeyTouched] = useState<boolean>(false);
  const [savingCloudRunner, setSavingCloudRunner] = useState<boolean>(false);
  const [loadingCloudSlots, setLoadingCloudSlots] = useState<boolean>(false);
  const [cloudRunnerNotice, setCloudRunnerNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const cloudPairKeyInputRef = useRef<HTMLInputElement | null>(null);

  const [accountsSnapshot, setAccountsSnapshot] = useState<ConnectedAccountsSnapshot | null>(null);
  const [probingAccounts, setProbingAccounts] = useState(false);
  const [accountFilter, setAccountFilter] = useState<"connected" | "needs_reauth" | "all">("connected");
  const [accountsNotice, setAccountsNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [addAccountOpen, setAddAccountOpen] = useState(false);
  const [addPlatformKey, setAddPlatformKey] = useState("bilibili");
  const [addProfileMode, setAddProfileMode] = useState<"new" | string>("new");
  const [addProfileLabel, setAddProfileLabel] = useState("");
  const [openingProfile, setOpeningProfile] = useState(false);
  const addDialogRef = useRef<HTMLDialogElement | null>(null);
  const [busyAccountUpdate, setBusyAccountUpdate] = useState<string | null>(null);
  const [renameProfileTarget, setRenameProfileTarget] = useState<{
    profileId: string;
    currentLabel: string;
  } | null>(null);
  const [renameProfileInput, setRenameProfileInput] = useState("");
  const [renameProfileError, setRenameProfileError] = useState("");
  const [renameProfileTouched, setRenameProfileTouched] = useState(false);
  const [savingProfileRename, setSavingProfileRename] = useState(false);
  const renameDialogRef = useRef<HTMLDialogElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  const pollTimerRef = useRef<number | null>(null);

  function stopDevicePolling() {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }

  async function loadDraftQueue() {
    try {
      const items = await listDrafts();
      setPendingDrafts(
        items
          .filter(
            (d) => d.status !== "archived" && d.status !== "published" && Boolean(d.title.trim() || d.content.trim()),
          )
          .slice(0, 30),
      );
    } catch {
      setPendingDrafts([]);
    }
  }

  async function handleDeletePendingDraft(item: Draft) {
    if (deletingDraftId) return;
    setDeletingDraftId(item.id);
    try {
      await deleteDraftData(item);
      setPendingDrafts((prev) => prev.filter((d) => d.id !== item.id));
    } catch {
      await loadDraftQueue();
    } finally {
      setDeletingDraftId(null);
    }
  }

  async function refreshAll() {
    try {
      const imgCfg = await getImageConfig().catch(() => ({ url: "", token: "" }));
      const base = imgCfg.url?.trim() ? imgCfg.url.trim().replace(/\/+$/, "") : DEFAULT_STUDIO_ENDPOINT;
      setStudioUrl(base);

      const [extRes, relayInfo, nextCatalog, autoStatus, wxCfg, officialCfg, acctRes, recRes, runnerRes] =
        await Promise.all([
          sendRuntimeMessage<ExtensionAgentStatus>({ action: "POSTPILOT_AGENT_STATUS" }),
          sendRuntimeMessage<CloudRelayResponse>({ action: "POSTPILOT_CLOUD_AGENT_INFO" }),
          fetchCommercialCatalog(activeBrand, lang),
          sendRuntimeMessage<AutonomousStatusResponse>({ action: "POSTPILOT_AUTONOMOUS_STATUS" }),
          sendRuntimeMessage<WeChatMpConfigResponse>({
            action: "POSTPILOT_WECHAT_MP_GET_CONFIG",
            preferredOrigin: activeOrigin,
          }),
          sendRuntimeMessage<OfficialApiConfigResponse>({ action: "POSTPILOT_OFFICIAL_API_GET_CONFIG" }),
          sendRuntimeMessage<{ ok?: boolean; snapshot?: ConnectedAccountsSnapshot }>({
            action: "POSTPILOT_GET_CONNECTED_ACCOUNTS",
          }),
          sendRuntimeMessage<{ ok?: boolean; offline?: boolean; result?: unknown }>({
            action: "POSTPILOT_BRIDGE_REQUEST",
            method: "GET",
            path: "/v1/queue/recoverable-paused",
          }),
          sendRuntimeMessage<{ ok?: boolean; offline?: boolean; result?: CloudRunnerStatusView }>({
            action: "POSTPILOT_BRIDGE_REQUEST",
            method: "GET",
            path: "/v1/cloud-runner/status",
          }),
        ]);

      setExtStatus(extRes);
      if (relayInfo?.pairKey) setCloudRelayKey(relayInfo.pairKey);
      if (relayInfo?.relayState) setCloudRelay(relayInfo.relayState);
      if (autoStatus?.ok) {
        if (typeof autoStatus.autonomousEnabled === "boolean") setAutonomousEnabled(autoStatus.autonomousEnabled);
        setAutonomousSummary(autoStatus.summary ?? null);
        setAutonomousJobs(Array.isArray(autoStatus.jobs) ? autoStatus.jobs : []);
      }
      if (wxCfg?.ok || wxCfg?.configured) {
        setWechatConfig(wxCfg);
        if (wxCfg.accountType) setWechatAccountType(wxCfg.accountType);
        if (wxCfg.defaultPublishMode) setWechatPublishMode(wxCfg.defaultPublishMode);
      }
      if (officialCfg?.ok) {
        setOfficialApiConfig(officialCfg);
      }
      if (acctRes?.ok && acctRes.snapshot) {
        setAccountsSnapshot(acctRes.snapshot);
      }
      if (runnerRes?.ok && runnerRes.result) {
        setCloudRunnerStatus(runnerRes.result);
        if (runnerRes.result.origin) setCloudPairOrigin(runnerRes.result.origin);
        if (runnerRes.result.configured) {
          const slotsRes = await sendRuntimeMessage<{
            ok?: boolean;
            result?: { slots?: CloudResidentialSlotView[] };
          }>({
            action: "POSTPILOT_BRIDGE_REQUEST",
            method: "GET",
            path: "/v1/residential-slots",
          });
          if (slotsRes?.ok && Array.isArray(slotsRes.result?.slots)) {
            setCloudResidentialSlots(slotsRes.result.slots);
          }
        } else {
          setCloudResidentialSlots([]);
        }
      }
      const parsedRecoverable = recRes?.ok ? parseRecoverablePausedPayload(recRes.result) : null;
      if (parsedRecoverable) {
        setRecoverableSummaryLoaded(true);
        setRecoverablePausedCount(parsedRecoverable.count);
        setRecoverablePlatforms(parsedRecoverable.platforms);
      } else {
        setRecoverableSummaryLoaded(false);
      }
      setCatalog(nextCatalog);
      await loadDraftQueue();
    } catch {
      // Non-fatal initial load failure
    }
  }

  useEffect(() => {
    void refreshAll();
    return () => stopDevicePolling();
  }, [activeBrand, lang]);

  useEffect(() => {
    if (typeof chrome === "undefined" || !chrome.storage?.local) return;
    let active = true;
    void chrome.storage.local
      .get([CONSOLE_BRAND_STORAGE_KEY, CLOUD_SESSION_STORAGE_KEY, CONSOLE_TOKEN_STORAGE_KEY])
      .then(async (bag) => {
        if (!active) return;
        const savedBrand = bag?.[CONSOLE_BRAND_STORAGE_KEY];
        if (savedBrand === "auto" || savedBrand === "paibaowork" || savedBrand === "pulseagent") {
          setConsoleBrand(savedBrand);
        }
        const savedSession = bag?.[CLOUD_SESSION_STORAGE_KEY] as CloudSessionState | undefined;
        const fallbackToken =
          typeof bag?.[CONSOLE_TOKEN_STORAGE_KEY] === "string" ? bag[CONSOLE_TOKEN_STORAGE_KEY] : "";
        if (savedSession?.accessToken) {
          setCloudSession(savedSession);
          const profile = await fetchConsoleCloudProfile(savedSession.origin, savedSession.accessToken, lang);
          if (active) setCloudProfile(profile);
        } else if (fallbackToken) {
          const origin = resolveConsoleOrigin(resolveConsoleBrand(savedBrand, locale));
          const profile = await fetchConsoleCloudProfile(origin, fallbackToken, lang);
          if (active && profile?.authenticated) {
            setCloudSession({
              brand: resolveConsoleBrand(savedBrand, locale),
              origin,
              accessToken: fallbackToken,
              tenantName: profile.tenantName ?? null,
              expiresAt: null,
              connectedAt: Date.now(),
            });
            setCloudProfile(profile);
          }
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [lang, locale]);

  async function handleCopyCloudPrompt() {
    const targetOrigin = cloudSession?.origin || activeOrigin;
    let pairKey = cloudRelayKey;
    if (!pairKey) {
      const info = await sendRuntimeMessage<CloudRelayResponse>({ action: "POSTPILOT_CLOUD_AGENT_INFO" });
      pairKey = info?.pairKey ?? "";
      if (pairKey) setCloudRelayKey(pairKey);
    }
    if (!pairKey) {
      setStatusNotice({
        ok: false,
        text: isZh
          ? "正在初始化云端配对通道，请稍后再点一次复制。"
          : "Initializing cloud pairing key — please click Copy again.",
      });
      return;
    }
    const prompt = buildCloudAgentOnboardingPrompt(targetOrigin, pairKey, lang);
    try {
      await navigator.clipboard.writeText(prompt);
      setCopiedPrompt(true);
      setTimeout(() => setCopiedPrompt(false), 2500);
      setStatusNotice({
        ok: true,
        text: isZh
          ? "已复制接入指令！直接粘贴发给你的 AI 助手，等对方回复连接完成后点「检测连接」。"
          : 'Setup prompt copied! Paste it to your AI assistant, then click "Check Connection" once it confirms.',
      });
    } catch {
      setStatusNotice({
        ok: false,
        text: isZh
          ? "当前页面无法访问剪贴板，请允许剪贴板权限后重试。"
          : "Clipboard permission was blocked. Please retry.",
      });
    }
    // Pre-warm the cloud relay channel in background so the agent sees our signed-in channels immediately
    void sendRuntimeMessage<CloudRelayResponse>({
      action: "POSTPILOT_CLOUD_AGENT_ACTIVATE",
      preferredOrigin: targetOrigin,
    }).then((res) => {
      if (res?.relayState) setCloudRelay(res.relayState);
    });
  }

  async function handleCheckConnection() {
    setChecking(true);
    const targetOrigin = cloudSession?.origin || activeOrigin;
    try {
      const [relayRes, extRes, refreshedProfile, bridgeToolsRes] = await Promise.all([
        sendRuntimeMessage<CloudRelayResponse>({
          action: "POSTPILOT_CLOUD_AGENT_CHECK",
          preferredOrigin: targetOrigin,
        }),
        sendRuntimeMessage<ExtensionAgentStatus>({ action: "POSTPILOT_AGENT_STATUS" }),
        cloudSession?.accessToken
          ? fetchConsoleCloudProfile(cloudSession.origin, cloudSession.accessToken, lang)
          : Promise.resolve(null),
        sendRuntimeMessage<{ ok?: boolean; offline?: boolean; result?: Record<string, unknown> }>({
          action: "POSTPILOT_BRIDGE_REQUEST",
          method: "GET",
          path: "/v1/queue/recoverable-paused",
        }),
      ]);
      if (relayRes?.pairKey) setCloudRelayKey(relayRes.pairKey);
      if (relayRes?.relayState) setCloudRelay(relayRes.relayState);
      if (extRes) setExtStatus(extRes);
      if (refreshedProfile) setCloudProfile(refreshedProfile);
      if (bridgeToolsRes?.ok) {
        const parsedRecoverable = parseRecoverablePausedPayload(bridgeToolsRes.result);
        if (parsedRecoverable) {
          setRecoverableSummaryLoaded(true);
          setRecoverablePausedCount(parsedRecoverable.count);
          setRecoverablePlatforms(parsedRecoverable.platforms);
        }
      }
      await loadDraftQueue();

      const relayConnected = Boolean(relayRes?.ok && relayRes.relayState?.connected);
      const workspaceAgentCount = refreshedProfile?.connectedAgents?.count ?? 0;
      const localToolsReady = Boolean(extRes?.paired && bridgeToolsRes?.ok);
      const localPairedButDegraded = Boolean(extRes?.paired && !bridgeToolsRes?.ok);
      const agentName =
        relayRes?.relayState?.agentClientName ||
        refreshedProfile?.connectedAgents?.latestClientName ||
        (localToolsReady
          ? isZh
            ? "本机智能体伴侣"
            : "Local Assistant Hub"
          : isZh
            ? "你的 AI 助手"
            : "your AI assistant");

      if (relayConnected || workspaceAgentCount > 0 || localToolsReady) {
        const syncedExtra =
          relayRes?.deliveredCount && relayRes.deliveredCount > 0
            ? isZh
              ? `，并已同步 ${relayRes.deliveredCount} 篇新草稿到下方待确认队列`
              : ` and synced ${relayRes.deliveredCount} new draft(s) into your Review Queue`
            : "";
        const toolsDetail = localToolsReady
          ? isZh
            ? "；排期队列与发布工具检测正常"
            : "; scheduling & publishing tools verified ready"
          : localPairedButDegraded
            ? isZh
              ? "；本机排期工具暂未响应，建议刷新后再试"
              : "; local scheduling tools did not respond yet — retry in a moment"
            : "";
        setStatusNotice({
          ok: true,
          text: isZh
            ? `连接成功：已连通 ${agentName}${syncedExtra}${toolsDetail}。现在可以直接在对话里让它生成并推送多平台草稿。`
            : `Connected to ${agentName}${syncedExtra}${toolsDetail}. You can now ask your assistant to stage multi-channel drafts.`,
        });
      } else if (localPairedButDegraded) {
        setStatusNotice({
          ok: false,
          text: isZh
            ? "已检测到本机配对，但排期与发布工具暂未就绪，请稍候片刻再点「检测连接」。"
            : 'Local pairing detected, but scheduling tools are not responding yet. Please click "Check Connection" again shortly.',
        });
      } else if (relayRes && !relayRes.ok) {
        setStatusNotice({
          ok: false,
          text: isZh
            ? "云端连接检测暂时超时，请确认网络畅通后重试。"
            : "Could not reach the cloud service right now. Please check your connection and try again.",
        });
      } else {
        setStatusNotice({
          ok: false,
          text: isZh
            ? "尚未检测到连接：请先点「复制接入指令」发给你的 AI 助手，等对方回复完成后再点一次「检测连接」。"
            : 'Not connected yet: click "Copy Setup Prompt", send it to your AI assistant, and click "Check Connection" once it confirms.',
        });
      }
    } finally {
      setChecking(false);
    }
  }

  async function handleBrandChange(next: ConsoleBrandPreference) {
    setConsoleBrand(next);
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      await chrome.storage.local.set({ [CONSOLE_BRAND_STORAGE_KEY]: next }).catch(() => undefined);
    }
  }

  async function handleStartCloudDeviceLogin() {
    stopDevicePolling();
    setCloudNotice(null);
    try {
      const started = await startConsoleDeviceLogin(activeOrigin, "PostPilot Extension");
      if (!started.ok || !started.device_code || !started.user_code || !started.verification_uri_complete) {
        setCloudNotice({
          ok: false,
          text:
            started.hint ||
            started.error ||
            (isZh ? "暂时无法发起云端免密登录，请稍后重试。" : "Could not start cloud sign-in. Please retry."),
        });
        return;
      }
      setDeviceAuthPending({
        userCode: started.user_code,
        verifyUrl: started.verification_uri_complete,
      });
      if (typeof chrome !== "undefined" && chrome.tabs?.create) {
        await chrome.tabs.create({ url: started.verification_uri_complete, active: true }).catch(() => undefined);
      } else {
        window.open(started.verification_uri_complete, "_blank", "noopener,noreferrer");
      }

      const deviceCode = started.device_code;
      const pollEveryMs = Math.max(3000, (started.interval ?? 5) * 1000);
      const deadline = Date.now() + Math.min(started.expires_in ?? 600, 600) * 1000;

      pollTimerRef.current = window.setInterval(() => {
        if (Date.now() > deadline) {
          stopDevicePolling();
          setDeviceAuthPending(null);
          setCloudNotice({
            ok: false,
            text: isZh ? "授权已超时，请重新点击连接。" : "Sign-in request expired. Please click Connect again.",
          });
          return;
        }
        void pollConsoleDeviceLogin(activeOrigin, deviceCode).then(async (polled) => {
          if (polled.status === "approved" && polled.access_token) {
            stopDevicePolling();
            const nextSession: CloudSessionState = {
              brand: activeBrand,
              origin: activeOrigin,
              accessToken: polled.access_token,
              tenantName: polled.tenant_name ?? null,
              expiresAt: polled.expires_at ?? null,
              connectedAt: Date.now(),
            };
            await persistCloudSession(nextSession);
            setCloudSession(nextSession);
            setDeviceAuthPending(null);
            const profile = await fetchConsoleCloudProfile(activeOrigin, polled.access_token, lang);
            setCloudProfile(profile);
            setCloudNotice({
              ok: true,
              text: isZh
                ? `已免密连接至 ${polled.tenant_name || activeOrigin}：云端 AI 文案改写、封面生成与企业知识库已自动就绪。`
                : `Connected to ${polled.tenant_name || activeOrigin}: hosted AI rewriting, cover visuals, and Knowledge Vault are now active.`,
            });
          } else if (polled.status === "access_denied" || polled.status === "expired_token") {
            stopDevicePolling();
            setDeviceAuthPending(null);
            setCloudNotice({
              ok: false,
              text: isZh ? "本次连接已取消或过期。" : "Sign-in was cancelled or expired.",
            });
          }
        });
      }, pollEveryMs);
    } catch (err) {
      setCloudNotice({
        ok: false,
        text: err instanceof Error ? err.message : isZh ? "连接云端工作台失败" : "Failed to reach Cloud Console",
      });
    }
  }

  async function handleDisconnectCloud() {
    stopDevicePolling();
    await clearCloudSession();
    setCloudSession(null);
    setCloudProfile(null);
    setDeviceAuthPending(null);
    setCloudNotice({
      ok: true,
      text: isZh
        ? "已断开云端连接，当前继续以本地开源免费版运行。"
        : "Disconnected from Cloud Workspace. Continuing in free Community Local mode.",
    });
  }

  async function handlePullCloudKnowledge(event: React.FormEvent) {
    event.preventDefault();
    const token = cloudSession?.accessToken?.trim() || "";
    const targetOrigin = cloudSession?.origin || activeOrigin;
    if (!token) {
      setCloudNotice({
        ok: false,
        text: isZh
          ? "请先点击上方「一键免密连接云端工作台」登录后，再拉取企业知识库。"
          : 'Click "Connect Cloud Workspace" above first to pull from your Knowledge Vault.',
      });
      return;
    }
    setPullingKb(true);
    setCloudNotice(null);
    const topic = kbQuery.trim() || (isZh ? "核心产品卖点与买家常见问答" : "core product value and buyer FAQ");
    const callMcp = async (toolName: string, args: Record<string, unknown>) => {
      const resp = await fetch(`${targetOrigin}/api/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: `pp_${Date.now()}`,
          method: "tools/call",
          params: { name: toolName, arguments: args },
        }),
        signal: AbortSignal.timeout(10_000),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        result?: { isError?: boolean; content?: Array<{ text?: string }> };
        error?: { message?: string };
      };
      if (!resp.ok || json.error || json.result?.isError) {
        throw new Error(json.error?.message || json.result?.content?.[0]?.text || `HTTP ${resp.status}`);
      }
      return JSON.parse(json.result?.content?.[0]?.text || "{}") as Record<string, unknown>;
    };

    try {
      let data: Record<string, unknown> = {};
      try {
        data = await callMcp("kb.search_docs", { query: topic, top_k: 3 });
      } catch {
        data = await callMcp("ontology.snapshot", {});
      }
      const items = Array.isArray(data.results)
        ? data.results
        : Array.isArray(data.documents)
          ? data.documents
          : Array.isArray(data.items)
            ? data.items
            : [];
      const excerpts = items
        .slice(0, 5)
        .map((entry, idx) => {
          const rec = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
          const head = String(rec.title || rec.name || rec.sourceTitle || `#${idx + 1}`).trim();
          const body = String(rec.snippet || rec.content || rec.summary || rec.description || "")
            .trim()
            .slice(0, 500);
          return body ? `### ${head}\n${body}` : `### ${head}`;
        })
        .filter(Boolean);
      const formattedBody = excerpts.length > 0 ? excerpts.join("\n\n") : JSON.stringify(data, null, 2).slice(0, 2400);
      const staged = await sendRuntimeMessage<{ ok?: boolean; draftId?: string; error?: string }>({
        action: "MULTIPOST_EXTENSION_STAGE_DRAFT",
        data: {
          title: topic,
          content: formattedBody,
          contentType: "article",
          openWorkspace: false,
        },
      });
      if (!staged?.ok) {
        setCloudNotice({
          ok: false,
          text: staged?.error || (isZh ? "创建本地草稿失败，请重试。" : "Failed to stage draft locally."),
        });
        return;
      }
      await loadDraftQueue();
      setCloudNotice({
        ok: true,
        drafted: true,
        text: isZh
          ? "已从企业知识库拉取素材并加入待审阅队列，点击下方按钮即可预览并多渠道分发。"
          : "Pulled facts from your Knowledge Vault into the Review Queue ready for 18 core channels.",
      });
    } catch (err) {
      setCloudNotice({
        ok: false,
        text: err instanceof Error ? err.message : isZh ? "拉取企业知识库失败" : "Failed to query Knowledge Vault",
      });
    } finally {
      setPullingKb(false);
    }
  }

  async function handleCopyCompanionInit() {
    const cmd = COMPANION_INSTALL_CMD;
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCompanionCmd(true);
      setAutonomousNotice({
        ok: true,
        text: isZh
          ? "已复制后台排期组件安装命令，粘贴到电脑终端运行后刷新本页即可。"
          : "Copied background scheduler setup command — run it in your terminal, then refresh this page.",
      });
      setTimeout(() => setCopiedCompanionCmd(false), 3000);
    } catch {
      setAutonomousNotice({
        ok: false,
        text: isZh ? `自动复制受限，请手动在终端运行：${cmd}` : `Clipboard unavailable. Run in your terminal: ${cmd}`,
      });
    }
  }

  async function handleToggleAutonomousMode(next: boolean) {
    setAutonomousEnabled(next);
    setAutonomousNotice(null);
    const resp = await sendRuntimeMessage<{ ok?: boolean; autonomousEnabled?: boolean }>({
      action: "POSTPILOT_SET_AUTONOMOUS_MODE",
      enabled: next,
    });
    if (resp?.ok) {
      setAutonomousNotice({
        ok: true,
        text: next
          ? isZh
            ? "已开启 24/7 自主投递模式：已验证渠道将自动后台排期、遵守平台限额并到点执行。"
            : "24/7 Autonomous Publishing enabled: verified channels will auto-schedule, respect quota windows, and execute at due time."
          : isZh
            ? "已切换为草稿优先模式：AI 助手推送的内容将先停留在待确认队列由你手动核对。"
            : "Switched to Draft-First mode: incoming AI assistant items will wait in the Review Queue.",
      });
    }
  }

  async function reloadAutonomousSnapshot() {
    const autoStatus = await sendRuntimeMessage<AutonomousStatusResponse>({ action: "POSTPILOT_AUTONOMOUS_STATUS" });
    if (autoStatus?.ok) {
      if (typeof autoStatus.autonomousEnabled === "boolean") setAutonomousEnabled(autoStatus.autonomousEnabled);
      setAutonomousSummary(autoStatus.summary ?? null);
      setAutonomousJobs(Array.isArray(autoStatus.jobs) ? autoStatus.jobs : []);
    }
    return autoStatus;
  }

  async function handleHealAndPublishAutonomousQueue() {
    setHealingQueue(true);
    setAutonomousNotice(null);
    try {
      const resp = await sendRuntimeMessage<{
        ok?: boolean;
        result?: {
          resumed?: number;
          retried?: number;
          movedFailedToPaused?: number;
          restaged?: number;
          mediaErrors?: number;
          keptPausedPlatforms?: string[];
          connectedPlatforms?: string[];
          summary?: AutonomousQueueSummary;
          accountsSnapshot?: ConnectedAccountsSnapshot;
        };
        error?: string;
      }>({
        action: "POSTPILOT_AUTONOMOUS_QUEUE_ACTION",
        queueAction: "heal",
        intervalMinutes: 60,
      });
      if (resp?.ok && resp.result) {
        if (resp.result.summary) setAutonomousSummary(resp.result.summary);
        if (resp.result.accountsSnapshot) setAccountsSnapshot(resp.result.accountsSnapshot);
        await reloadAutonomousSnapshot();
        const resumed = resp.result.resumed ?? 0;
        const retried = resp.result.retried ?? 0;
        const movedPaused = resp.result.movedFailedToPaused ?? 0;
        const keptNames = (resp.result.keptPausedPlatforms ?? [])
          .map((p) => getPlainPlatformName(p, isZh))
          .filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx);
        const mediaErrors = resp.result.mediaErrors ?? 0;
        setAutonomousNotice({
          ok: mediaErrors === 0,
          text: isZh
            ? `已完成 Chrome 登录态核验并启动修复：恢复 ${resumed} 条已登录渠道任务、重排 ${retried} 条失败任务${movedPaused > 0 ? `、将 ${movedPaused} 条未登录失败任务转为安全挂起` : ""}${keptNames.length ? `；仍需在 Chrome 登录的平台：${keptNames.join("、")}` : "，所有已登录渠道正在按 1 小时防限流节奏自动发布"}。`
            : `Checked Chrome sessions & healed queue: resumed ${resumed} signed-in job(s), retried ${retried} failed job(s)${movedPaused > 0 ? `, parked ${movedPaused} unsigned-in job(s) safely` : ""}${keptNames.length ? `; still awaiting Chrome sign-in: ${keptNames.join(", ")}` : "; signed-in channels are now publishing on 1h pacing"}.`,
        });
        return { ok: true, result: resp.result };
      }
      setAutonomousNotice({
        ok: false,
        text: isZh
          ? "未连接到本地 24/7 后台调度服务，请确认 PostPilot 后台守护已运行。"
          : "Local 24/7 background scheduler is not reachable right now.",
      });
      return { ok: false, error: resp?.error || "LOCAL_BRIDGE_OFFLINE" };
    } finally {
      setHealingQueue(false);
    }
  }

  async function handleResumeAutonomousQueue(platform?: string) {
    if (platform) setBusyPlatformAction(`resume:${platform}`);
    else setResumingQueue(true);
    setAutonomousNotice(null);
    try {
      const resp = await sendRuntimeMessage<{
        ok?: boolean;
        result?: { resumed?: number; restaged?: number; mediaErrors?: number; summary?: AutonomousQueueSummary };
        error?: string;
      }>({
        action: "POSTPILOT_AUTONOMOUS_QUEUE_ACTION",
        queueAction: "resume",
        ...(platform ? { platform } : {}),
        status: "paused_human_action",
        intervalMinutes: 60,
      });
      if (resp?.ok && resp.result) {
        if (resp.result.summary) setAutonomousSummary(resp.result.summary);
        await reloadAutonomousSnapshot();
        const resumed = resp.result.resumed ?? 0;
        const pausedNames = platform
          ? [getPlainPlatformName(platform, isZh)]
          : (autonomousSummary?.pausedPlatforms || []).map((p) => getPlainPlatformName(p, isZh)).filter(Boolean);
        setAutonomousNotice({
          ok: true,
          text: isZh
            ? `已恢复${pausedNames.length ? ` ${pausedNames.join("、")} 的` : ""} ${resumed} 条任务（过期排期已自动按 1 小时 1 条错峰顺延），后台调度器正在继续执行。`
            : `Resumed ${resumed} paused job(s) with 1h staggered rescheduling; background scheduler is running.`,
        });
        return { ok: true, result: resp.result };
      }
      setAutonomousNotice({
        ok: false,
        text: isZh
          ? "未连接到本地 24/7 后台调度服务，请确认 PostPilot 后台守护已运行。"
          : "Local 24/7 background scheduler is not reachable right now.",
      });
      return { ok: false, error: resp?.error || "LOCAL_BRIDGE_OFFLINE" };
    } finally {
      if (platform) setBusyPlatformAction(null);
      else setResumingQueue(false);
    }
  }

  async function handleRetryFailedAutonomousQueue(platform?: string, jobId?: string) {
    if (jobId) setBusyPlatformAction(`retry:${jobId}`);
    else if (platform) setBusyPlatformAction(`retry:${platform}`);
    else setRetryingFailed(true);
    setAutonomousNotice(null);
    try {
      const resp = await sendRuntimeMessage<{
        ok?: boolean;
        result?: { resumed?: number; restaged?: number; mediaErrors?: number; summary?: AutonomousQueueSummary };
        error?: string;
      }>({
        action: "POSTPILOT_AUTONOMOUS_QUEUE_ACTION",
        queueAction: jobId ? "resume" : "retry-failed",
        ...(platform ? { platform } : {}),
        ...(jobId ? { jobId } : {}),
        status: jobId ? "all" : "failed",
        intervalMinutes: 60,
      });
      if (resp?.ok && resp.result) {
        if (resp.result.summary) setAutonomousSummary(resp.result.summary);
        await reloadAutonomousSnapshot();
        const resumed = resp.result.resumed ?? 0;
        const restaged = resp.result.restaged ?? 0;
        const mediaErrors = resp.result.mediaErrors ?? 0;
        setAutonomousNotice({
          ok: mediaErrors === 0,
          text: isZh
            ? `已将 ${resumed} 条任务按 1 小时 1 条错峰顺延重新入队${restaged > 0 ? `（已自动备妥 ${restaged} 组本地素材）` : ""}${mediaErrors > 0 ? `；另有 ${mediaErrors} 条找不到原视频或封面，请检查源文件` : "，后台调度器正在继续执行。"}`
            : `Re-queued ${resumed} job(s) at 1h intervals${restaged > 0 ? ` (${restaged} local media bundle(s) re-staged)` : ""}${mediaErrors > 0 ? `; ${mediaErrors} missing source files need attention.` : "; background scheduler is running."}`,
        });
        return { ok: true, result: resp.result };
      }
      setAutonomousNotice({
        ok: false,
        text: isZh
          ? "未连接到本地 24/7 后台调度服务，请确认 PostPilot 后台守护已运行。"
          : "Local 24/7 background scheduler is not reachable right now.",
      });
      return { ok: false, error: resp?.error || "LOCAL_BRIDGE_OFFLINE" };
    } finally {
      if (jobId || platform) setBusyPlatformAction(null);
      else setRetryingFailed(false);
    }
  }

  async function handleCancelAutonomousJob(jobId: string) {
    setBusyPlatformAction(`cancel:${jobId}`);
    setAutonomousNotice(null);
    try {
      const resp = await sendRuntimeMessage<{
        ok?: boolean;
        result?: { cancelled?: boolean; summary?: AutonomousQueueSummary };
      }>({
        action: "POSTPILOT_AUTONOMOUS_QUEUE_ACTION",
        queueAction: "cancel",
        jobId,
      });
      if (resp?.ok && resp.result) {
        if (resp.result.summary) setAutonomousSummary(resp.result.summary);
        await reloadAutonomousSnapshot();
        setAutonomousNotice({
          ok: true,
          text: isZh ? "已取消该条排期任务。" : "Cancelled scheduled job.",
        });
      }
    } finally {
      setBusyPlatformAction(null);
    }
  }

  async function handleCancelPlatformQueue(platform: string, count: number) {
    const platName = getPlainPlatformName(platform, isZh);
    if (
      !window.confirm(
        isZh
          ? `确认取消「${platName}」的 ${count} 条待发任务？正在执行中的任务不受影响。`
          : `Cancel ${count} queued job(s) on ${platName}? Any currently running job will remain unaffected.`,
      )
    ) {
      return;
    }
    setBusyPlatformAction(`cancel-platform:${platform}`);
    setAutonomousNotice(null);
    try {
      const resp = await sendRuntimeMessage<{
        ok?: boolean;
        result?: { cancelledCount?: number; summary?: AutonomousQueueSummary };
      }>({
        action: "POSTPILOT_AUTONOMOUS_QUEUE_ACTION",
        queueAction: "cancel-batch",
        platform,
        status: "all_active",
      });
      if (resp?.ok && resp.result) {
        if (resp.result.summary) setAutonomousSummary(resp.result.summary);
        await reloadAutonomousSnapshot();
        setAutonomousNotice({
          ok: true,
          text: isZh
            ? `已取消「${platName}」的 ${resp.result.cancelledCount ?? 0} 条待发任务。`
            : `Cancelled ${resp.result.cancelledCount ?? 0} queued job(s) on ${platName}.`,
        });
      }
    } finally {
      setBusyPlatformAction(null);
    }
  }

  async function handlePurgeAutonomousHistory() {
    if (
      !window.confirm(
        isZh
          ? "确认清理所有已完成与已取消的队列历史记录，并回收未被引用的暂存媒体副本？平台上已发布的内容不受影响。"
          : "Clear all completed and cancelled queue records and reclaim unused staged media clones? Published content on platforms is untouched.",
      )
    ) {
      return;
    }
    setPurgingHistory(true);
    setAutonomousNotice(null);
    try {
      const resp = await sendRuntimeMessage<{
        ok?: boolean;
        result?: { purgedCount?: number; summary?: AutonomousQueueSummary };
      }>({
        action: "POSTPILOT_AUTONOMOUS_QUEUE_ACTION",
        queueAction: "purge-history",
        statuses: ["completed", "cancelled"],
      });
      if (resp?.ok && resp.result) {
        if (resp.result.summary) setAutonomousSummary(resp.result.summary);
        await reloadAutonomousSnapshot();
        setAutonomousNotice({
          ok: true,
          text: isZh
            ? `已清理 ${resp.result.purgedCount ?? 0} 条已完成与已取消的队列历史记录。`
            : `Cleared ${resp.result.purgedCount ?? 0} completed and cancelled queue record(s).`,
        });
      } else {
        setAutonomousNotice({
          ok: false,
          text: isZh
            ? "未连接到本地 24/7 后台调度服务，请确认后台守护已运行。"
            : "Local 24/7 background scheduler is unreachable right now.",
        });
      }
    } finally {
      setPurgingHistory(false);
    }
  }

  function validateEditJobFields(titleVal: string, scheduledVal: string): { title?: string; scheduledAt?: string } {
    const next: { title?: string; scheduledAt?: string } = {};
    if (!titleVal.trim()) {
      next.title = isZh ? "请填写任务标题。" : "Enter a job title.";
    }
    if (scheduledVal.trim()) {
      const ms = new Date(scheduledVal).getTime();
      if (!Number.isFinite(ms)) {
        next.scheduledAt = isZh ? "请选择有效的排期时间。" : "Choose a valid scheduled time.";
      }
    }
    return next;
  }

  function openEditJobModal(job: AutonomousJobItem) {
    setEditingJob(job);
    setEditTitle(job.title || "");
    setEditContent(job.content || "");
    setEditTags(Array.isArray(job.tags) ? job.tags.join(", ") : "");
    setEditFirstComment(job.firstComment || "");
    setEditScheduledAt(toLocalDatetimeInput(job.scheduledAt || job.scheduledAtMs));
    setEditAccountId(job.accountId || "");
    setEditErrors({});
    setEditTouched({});
    requestAnimationFrame(() => {
      if (editJobDialogRef.current && !editJobDialogRef.current.open) {
        editJobDialogRef.current.showModal();
      }
    });
  }

  async function handleSubmitEditJob(event: React.FormEvent) {
    event.preventDefault();
    if (!editingJob) return;
    const errs = validateEditJobFields(editTitle, editScheduledAt);
    if (errs.title || errs.scheduledAt) {
      setEditErrors(errs);
      setEditTouched({ title: true, scheduledAt: true });
      if (errs.title) {
        editTitleInputRef.current?.focus();
      } else if (errs.scheduledAt) {
        editScheduledInputRef.current?.focus();
      }
      return;
    }
    setSavingJobEdit(true);
    setEditErrors({});
    try {
      const parsedTags = editTags
        .split(/[,，\n]+/)
        .map((item) => item.replace(/^#+|#+$/g, "").trim())
        .filter(Boolean)
        .slice(0, 20);
      const patch: Record<string, unknown> = {
        title: editTitle.trim(),
        content: editContent,
        tags: parsedTags,
        firstComment: editFirstComment.trim(),
      };
      if (editScheduledAt.trim()) {
        const parsedMs = new Date(editScheduledAt).getTime();
        if (Number.isFinite(parsedMs)) {
          patch.scheduledPublishTime = new Date(parsedMs).toISOString();
        }
      }
      const platformAccountKey = resolveAccountKeyForPlatformName(editingJob.platform);
      const candidates = accountsByKey.get(platformAccountKey) ?? [];
      if (candidates.length >= 2 && editAccountId) {
        const selectedAccount = candidates.find((a) => a.id === editAccountId);
        if (selectedAccount) {
          patch.accountId = selectedAccount.id;
          patch.accountName = selectedAccount.username;
          patch.profileId = selectedAccount.profileId;
        }
      }
      const resp = await sendRuntimeMessage<{
        ok?: boolean;
        result?: { updated?: boolean; error?: string; summary?: AutonomousQueueSummary };
        error?: string;
      }>({
        action: "POSTPILOT_AUTONOMOUS_QUEUE_ACTION",
        queueAction: "update",
        jobId: editingJob.id,
        patch,
      });
      if (resp?.ok && resp.result?.updated) {
        if (resp.result.summary) setAutonomousSummary(resp.result.summary);
        editJobDialogRef.current?.close();
        setEditingJob(null);
        await reloadAutonomousSnapshot();
        setAutonomousNotice({
          ok: true,
          text: isZh ? "已保存排期任务修改。" : "Saved scheduled job updates.",
        });
      } else {
        const code = resp?.result?.error || resp?.error || "";
        setEditErrors({
          form:
            code === "JOB_NOT_EDITABLE"
              ? isZh
                ? "该任务已在执行或已结束，无法修改。"
                : "This job is already running or finished and cannot be edited."
              : isZh
                ? "保存修改失败，当前输入已保留，请确认本地后台服务在线后重试。"
                : "Could not save changes. Your edits are preserved — verify the local companion is running and retry.",
        });
      }
    } finally {
      setSavingJobEdit(false);
    }
  }

  useEffect(() => {
    if (typeof chrome === "undefined" || !chrome.storage?.local) return;
    let active = true;
    void readStoredConnectedAccountsSnapshot().then((snap) => {
      if (active && snap) setAccountsSnapshot(snap);
    });
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName !== "local") return;
      if (!Object.prototype.hasOwnProperty.call(changes, CONNECTED_ACCOUNTS_STORAGE_KEY)) return;
      const nextSnap = parseConnectedAccountsSnapshot(changes[CONNECTED_ACCOUNTS_STORAGE_KEY]?.newValue);
      if (nextSnap) {
        setAccountsSnapshot(nextSnap);
      }
    };
    chrome.storage.onChanged?.addListener(onChanged);
    return () => {
      active = false;
      chrome.storage.onChanged?.removeListener(onChanged);
    };
  }, []);

  async function handleProbeConnectedAccounts() {
    setProbingAccounts(true);
    setAccountsNotice(null);
    try {
      const resp = await sendRuntimeMessage<{
        ok?: boolean;
        snapshot?: ConnectedAccountsSnapshot;
        indeterminateKeys?: string[];
        error?: string;
      }>({ action: "POSTPILOT_PROBE_CONNECTED_ACCOUNTS" });
      if (resp?.ok && resp.snapshot) {
        setAccountsSnapshot(resp.snapshot);
        const liveCount = resp.snapshot.records.filter((r) => r.state !== "needs_reauth").length;
        const platCount = resp.snapshot.connectedPlatforms.filter((g) =>
          g.accounts.some((a) => a.state !== "needs_reauth"),
        ).length;
        const slowCount = Array.isArray(resp.indeterminateKeys) ? resp.indeterminateKeys.length : 0;
        setAccountsNotice({
          ok: true,
          text: isZh
            ? `连接态核验完成：当前已连接 ${platCount} 个平台、共 ${liveCount} 个可用账号${slowCount > 0 ? `（另有 ${slowCount} 个平台响应较慢，已保留原状态）` : ""}。`
            : `Account check finished: ${liveCount} active account(s) across ${platCount} platform(s)${slowCount > 0 ? ` (${slowCount} slow platform(s) kept previous state)` : ""}.`,
        });
        return { ok: true, snapshot: resp.snapshot };
      }
      setAccountsNotice({
        ok: false,
        text: isZh
          ? "未能完成全平台检测，请确认浏览器网络连接正常后重试。"
          : "Could not complete account scan. Check browser network and retry.",
      });
      return { ok: false, error: resp?.error || "PROBE_FAILED" };
    } finally {
      setProbingAccounts(false);
    }
  }

  const uiBridgeHandlersRef = useRef({
    inspect: () => ({
      href: typeof window !== "undefined" ? window.location.href : "",
      bridgePaired: Boolean(extStatus?.paired),
      autonomousEnabled,
      summary: autonomousSummary,
      exceptionCount: autonomousJobs.filter((j) => j.status === "failed" || j.status === "paused_human_action").length,
      onlineConnectedPlatforms: (accountsSnapshot?.connectedPlatforms ?? [])
        .filter((g) => g.accounts.some((a) => a.state === "connected"))
        .map((g) => ({
          accountKey: g.accountKey,
          name: g.platformNameZh,
          accounts: g.accounts.filter((a) => a.state === "connected").map((a) => a.username),
        })),
      hasHealButton: Boolean(autonomousSummary && (autonomousSummary.pausedHuman > 0 || autonomousSummary.failed > 0)),
    }),
    heal: () => handleHealAndPublishAutonomousQueue(),
    probeAccounts: () => handleProbeConnectedAccounts(),
    resume: (platform?: string) => handleResumeAutonomousQueue(platform),
    retryFailed: (platform?: string, jobId?: string) => handleRetryFailedAutonomousQueue(platform, jobId),
  });
  uiBridgeHandlersRef.current = {
    inspect: () => ({
      href: typeof window !== "undefined" ? window.location.href : "",
      bridgePaired: Boolean(extStatus?.paired),
      autonomousEnabled,
      summary: autonomousSummary,
      exceptionCount: autonomousJobs.filter((j) => j.status === "failed" || j.status === "paused_human_action").length,
      onlineConnectedPlatforms: (accountsSnapshot?.connectedPlatforms ?? [])
        .filter((g) => g.accounts.some((a) => a.state === "connected"))
        .map((g) => ({
          accountKey: g.accountKey,
          name: g.platformNameZh,
          accounts: g.accounts.filter((a) => a.state === "connected").map((a) => a.username),
        })),
      hasHealButton: Boolean(autonomousSummary && (autonomousSummary.pausedHuman > 0 || autonomousSummary.failed > 0)),
    }),
    heal: () => handleHealAndPublishAutonomousQueue(),
    probeAccounts: () => handleProbeConnectedAccounts(),
    resume: (platform?: string) => handleResumeAutonomousQueue(platform),
    retryFailed: (platform?: string, jobId?: string) => handleRetryFailedAutonomousQueue(platform, jobId),
  };

  useEffect(() => {
    if (typeof chrome === "undefined" || !chrome.runtime?.onMessage) return;
    const listener = (
      message: unknown,
      sender: chrome.runtime.MessageSender,
      sendResponse: (resp: unknown) => void,
    ) => {
      if (sender.id !== chrome.runtime.id) return false;
      const req = message as {
        action?: string;
        subAction?: "inspect" | "trigger";
        uiAction?: "heal" | "probe-accounts" | "resume" | "retry-failed" | "reload-extension";
        platform?: string;
        jobId?: string;
      };
      if (req?.action !== "POSTPILOT_WORKSPACE_UI_BRIDGE") return false;
      if (req.subAction === "inspect") {
        sendResponse({ ok: true, state: uiBridgeHandlersRef.current.inspect() });
        return false;
      }
      if (req.subAction === "trigger") {
        void (async () => {
          let actionResult: unknown;
          if (req.uiAction === "reload-extension") {
            setTimeout(() => {
              try {
                chrome.runtime.reload();
              } catch {
                // Ignore reload error
              }
            }, 150);
            return { ok: true, actionResult: { reloading: true }, state: uiBridgeHandlersRef.current.inspect() };
          }
          if (req.uiAction === "heal") {
            actionResult = await uiBridgeHandlersRef.current.heal();
          } else if (req.uiAction === "probe-accounts") {
            actionResult = await uiBridgeHandlersRef.current.probeAccounts();
          } else if (req.uiAction === "resume") {
            actionResult = await uiBridgeHandlersRef.current.resume(req.platform);
          } else if (req.uiAction === "retry-failed") {
            actionResult = await uiBridgeHandlersRef.current.retryFailed(req.platform, req.jobId);
          } else {
            return { ok: false, error: "UNSUPPORTED_UI_ACTION" };
          }
          return { ok: true, actionResult, state: uiBridgeHandlersRef.current.inspect() };
        })()
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        return true;
      }
      return false;
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => {
      chrome.runtime.onMessage.removeListener(listener);
    };
  }, []);

  function openAddAccountModal(platformKey = "bilibili", existingProfileId?: string) {
    setAddPlatformKey(platformKey);
    setAddProfileMode(existingProfileId || "new");
    setAddProfileLabel("");
    setAccountsNotice(null);
    setAddAccountOpen(true);
    requestAnimationFrame(() => {
      if (addDialogRef.current && !addDialogRef.current.open) {
        addDialogRef.current.showModal();
      }
    });
  }

  async function openUrlInCurrentBrowser(url: string) {
    if (!url) return;
    if (typeof chrome !== "undefined" && chrome.tabs?.create) {
      try {
        await chrome.tabs.create({ url, active: true });
        return;
      } catch {
        // Fall through to window.open
      }
    }
    window.open(url, "_blank", "noopener,noreferrer");
  }

  async function handleLaunchAccountProfile(
    event?: React.FormEvent,
    directOverride?: {
      accountKey: string;
      profileId?: string;
      profileLabel?: string;
      mode?: "reauth" | "isolated";
    },
  ) {
    if (event) event.preventDefault();
    const accountKey = directOverride?.accountKey || addPlatformKey;
    const isReauth = directOverride?.mode === "reauth";
    const profileId = directOverride?.profileId ?? (addProfileMode !== "new" ? addProfileMode : undefined);
    const profileLabel =
      directOverride?.profileLabel ?? (addProfileMode === "new" ? addProfileLabel.trim() || undefined : undefined);
    const meta = CORE_ACCOUNT_PLATFORMS.find((p) => p.accountKey === accountKey);
    const defaultLoginUrl = meta?.homeUrl || getPlatformLoginHref(accountKey);

    // Never launch a blank isolated Chrome profile when re-authenticating the default Chrome browser space.
    if (profileId === "profile-default" || (isReauth && !profileId)) {
      await openUrlInCurrentBrowser(defaultLoginUrl);
      setAccountsNotice({
        ok: true,
        text: isZh
          ? "已在当前 Chrome 打开登录页，确认登录后点「刷新连接状态」即可同步。"
          : 'Opened the sign-in page in your current Chrome. Confirm sign-in and click "Refresh Connections" to sync.',
      });
      return;
    }

    setOpeningProfile(true);
    setAccountsNotice(null);
    try {
      const resp = await sendRuntimeMessage<{
        ok?: boolean;
        result?: {
          ok?: boolean;
          mode?: "isolated_profile" | "current_browser_tab";
          profileId?: string;
          profileLabel?: string;
          targetUrl?: string;
        };
        error?: string;
      }>({
        action: "POSTPILOT_OPEN_ACCOUNT_PROFILE_LOGIN",
        accountKey,
        mode: isReauth ? "reauth" : "isolated",
        ...(profileId ? { profileId } : {}),
        ...(profileLabel ? { profileLabel } : {}),
      });
      if (resp?.ok) {
        addDialogRef.current?.close();
        setAddAccountOpen(false);
        if (resp.result?.mode === "current_browser_tab") {
          await openUrlInCurrentBrowser(resp.result.targetUrl || defaultLoginUrl);
          setAccountsNotice({
            ok: true,
            text: isZh
              ? "已在当前 Chrome 打开登录页，确认登录后点「刷新连接状态」即可同步。"
              : 'Opened the sign-in page in your current Chrome. Confirm sign-in and click "Refresh Connections" to sync.',
          });
          return;
        }
        const label = resp.result?.profileLabel || profileLabel || (isZh ? "独立账号空间" : "Isolated Account Space");
        setAccountsNotice({
          ok: true,
          text: isZh
            ? `已打开「${label}」独立浏览器窗口。在该窗口完成登录后，点「刷新连接状态」即可在对应平台后看到新账号名。`
            : `Opened isolated browser window "${label}". Sign in there and click "Refresh Connections" to see the new account listed under the platform.`,
        });
      } else {
        if (defaultLoginUrl) {
          await openUrlInCurrentBrowser(defaultLoginUrl);
        }
        setAccountsNotice({
          ok: false,
          text: isZh
            ? "未连接到本地多账号守护服务，已为你直接打开平台登录页（需多号并存时请先确保后台守护服务运行）。"
            : "Local multi-account companion is offline; opened the platform login page directly.",
        });
      }
    } finally {
      setOpeningProfile(false);
    }
  }

  async function handleSetDefaultAccount(acct: ConnectedAccountRecord) {
    setBusyAccountUpdate(acct.id);
    setAccountsNotice(null);
    try {
      const resp = await sendRuntimeMessage<{
        ok?: boolean;
        snapshot?: ConnectedAccountsSnapshot;
      }>({
        action: "POSTPILOT_UPDATE_CONNECTED_ACCOUNT",
        accountId: acct.id,
        isDefaultForPlatform: true,
      });
      if (resp?.ok && resp.snapshot) {
        setAccountsSnapshot(resp.snapshot);
        setAccountsNotice({
          ok: true,
          text: isZh
            ? `已将「${acct.username}」设为该平台默认发布账号。`
            : `Set "${acct.username}" as default account.`,
        });
      } else {
        setAccountsNotice({
          ok: false,
          text: isZh
            ? "设为默认账号失败，请确认后台服务在线后重试。"
            : "Failed to update default account. Please retry.",
        });
      }
    } finally {
      setBusyAccountUpdate(null);
    }
  }

  function openRenameProfileModal(profileId: string, currentLabel: string) {
    setRenameProfileTarget({ profileId, currentLabel });
    setRenameProfileInput(currentLabel);
    setRenameProfileError("");
    setRenameProfileTouched(false);
    requestAnimationFrame(() => {
      if (renameDialogRef.current && !renameDialogRef.current.open) {
        renameDialogRef.current.showModal();
      }
    });
  }

  async function handleSubmitRenameProfile(event: React.FormEvent) {
    event.preventDefault();
    if (!renameProfileTarget) return;
    const trimmed = renameProfileInput.trim();
    if (!trimmed) {
      setRenameProfileError(isZh ? "请输入账号空间名称。" : "Enter a space name.");
      setRenameProfileTouched(true);
      renameInputRef.current?.focus();
      return;
    }
    if (trimmed.length > 40) {
      setRenameProfileError(isZh ? "空间名称请控制在 40 字以内。" : "Keep the space name within 40 characters.");
      setRenameProfileTouched(true);
      renameInputRef.current?.focus();
      return;
    }
    setSavingProfileRename(true);
    setRenameProfileError("");
    try {
      const resp = await sendRuntimeMessage<{
        ok?: boolean;
        snapshot?: ConnectedAccountsSnapshot;
      }>({
        action: "POSTPILOT_UPDATE_CONNECTED_ACCOUNT",
        profileId: renameProfileTarget.profileId,
        profileLabel: trimmed,
      });
      if (resp?.ok && resp.snapshot) {
        setAccountsSnapshot(resp.snapshot);
        renameDialogRef.current?.close();
        setRenameProfileTarget(null);
        setAccountsNotice({
          ok: true,
          text: isZh ? `已将账号空间重命名为「${trimmed}」。` : `Renamed account space to "${trimmed}".`,
        });
      } else {
        setRenameProfileError(
          isZh
            ? "重命名失败，输入内容已保留，请确认本地后台服务在线后重试。"
            : "Could not rename space. Your input is preserved — verify the companion is running and retry.",
        );
      }
    } finally {
      setSavingProfileRename(false);
    }
  }

  async function handleRemoveAccountRecord(accountId: string, username: string) {
    if (
      !window.confirm(
        isZh
          ? `确认从已连接列表中移除账号「${username}」？这不会注销你浏览器里已登录的平台网站。`
          : `Remove "${username}" from the connected account list? This does not sign out your browser session.`,
      )
    ) {
      return;
    }
    const resp = await sendRuntimeMessage<{
      ok?: boolean;
      snapshot?: ConnectedAccountsSnapshot;
    }>({
      action: "POSTPILOT_REMOVE_CONNECTED_ACCOUNT",
      accountId,
    });
    if (resp?.ok && resp.snapshot) {
      setAccountsSnapshot(resp.snapshot);
      setAccountsNotice({
        ok: true,
        text: isZh ? `已移除账号「${username}」。` : `Removed "${username}".`,
      });
    }
  }

  async function handleSaveWeChatMpConfig(event: React.FormEvent) {
    event.preventDefault();
    if (!wechatAppId.trim() || !wechatAppSecret.trim()) {
      setWechatNotice({
        ok: false,
        text: isZh
          ? "请填写微信公众号 AppID（wx 开头）与 AppSecret。"
          : "Enter both WeChat AppID (starts with wx) and AppSecret.",
      });
      return;
    }
    setSavingWechat(true);
    setWechatNotice(null);
    const targetOrigin = cloudSession?.origin || activeOrigin;
    try {
      const resp = await sendRuntimeMessage<WeChatMpConfigResponse>({
        action: "POSTPILOT_WECHAT_MP_SAVE_CONFIG",
        preferredOrigin: targetOrigin,
        label: wechatLabel.trim() || undefined,
        appId: wechatAppId.trim(),
        appSecret: wechatAppSecret.trim(),
        accountType: wechatAccountType,
        defaultPublishMode: wechatPublishMode,
        verify: true,
      });
      setWechatAppSecret("");
      if (!resp) {
        setWechatNotice({
          ok: false,
          text: isZh ? "保存失败，请检查网络连接后重试。" : "Failed to save WeChat configuration. Check your network.",
        });
        return;
      }
      if (resp.ok) {
        setWechatConfig((prev) => ({
          ...prev,
          ...resp,
          configured: true,
          accounts: resp.accounts ?? prev?.accounts,
        }));
        setWechatLabel("");
        setWechatAppId("");
        setWechatNotice({
          ok: true,
          text: isZh
            ? `公众号官方 API 已验证并加密保存（${resp.appIdMasked || "已绑定"}）。${wechatPublishMode === "freepublish" ? "已认证公众号可直接免扫码发表。" : "文章将自动直达草稿箱。"}`
            : `WeChat Official Account API verified and saved (${resp.appIdMasked || "bound"}).`,
        });
      } else if (resp.code === "WECHAT_IP_NOT_WHITELISTED") {
        setWechatConfig((prev) => ({
          ...prev,
          ...resp,
          configured: Boolean(resp.saved),
          accounts: resp.accounts ?? prev?.accounts,
        }));
        setWechatNotice({
          ok: false,
          text: isZh
            ? `凭据已加密保存，但需在微信公众平台 → 设置与开发 → 基本配置 → IP 白名单添加云端固定出口 IP：${resp.egressIp || "（请查看微信返回提示）"}，添加后再点一次验证即可。`
            : `Credentials saved, but add this fixed server IP to your WeChat MP IP whitelist first: ${resp.egressIp || resp.errmsg || "check WeChat settings"}, then click Save & Verify again.`,
        });
      } else {
        setWechatNotice({
          ok: false,
          text:
            resp.errmsg ||
            resp.message ||
            (isZh ? "AppID 或 AppSecret 验证未通过，请核对后重试。" : "WeChat credential verification failed."),
        });
      }
    } finally {
      setSavingWechat(false);
    }
  }

  async function handleDeleteWeChatMpConfig(accountId?: string) {
    setSavingWechat(true);
    setWechatNotice(null);
    const targetOrigin = cloudSession?.origin || activeOrigin;
    try {
      await sendRuntimeMessage({
        action: "POSTPILOT_WECHAT_MP_DELETE_CONFIG",
        preferredOrigin: targetOrigin,
        ...(accountId ? { accountId } : {}),
      });
      if (accountId) {
        setWechatConfig((prev) => {
          const remaining = (prev?.accounts ?? []).filter((a) => a.id !== accountId);
          return {
            ...(prev ?? {}),
            ok: true,
            configured: remaining.length > 0,
            accounts: remaining,
          };
        });
      } else {
        setWechatConfig({ ok: true, configured: false, accounts: [] });
      }
      setWechatLabel("");
      setWechatAppId("");
      setWechatAppSecret("");
      setWechatNotice({
        ok: true,
        text: isZh
          ? "已移除微信公众号 API 凭据，公众号渠道已恢复为浏览器草稿模式。"
          : "Removed WeChat Official Account credentials.",
      });
    } finally {
      setSavingWechat(false);
    }
  }

  async function handleCheckOfficialApiHealth() {
    setCheckingOfficialHealth(true);
    try {
      const resp = await sendRuntimeMessage<{
        ok?: boolean;
        offline?: boolean;
        result?: { items?: OfficialApiHealthItem[]; connectors?: OfficialApiHealthItem[] } | OfficialApiHealthItem[];
      }>({
        action: "POSTPILOT_BRIDGE_REQUEST",
        method: "GET",
        path: "/v1/official-apis/health",
      });
      if (resp?.ok && resp.result) {
        const list = Array.isArray(resp.result)
          ? resp.result
          : Array.isArray(resp.result.items)
            ? resp.result.items
            : Array.isArray(resp.result.connectors)
              ? resp.result.connectors
              : [];
        const nextMap: Record<string, OfficialApiHealthItem> = {};
        for (const item of list) {
          if (item.id) nextMap[item.id] = item;
          if (item.provider) nextMap[item.provider] = item;
        }
        setOfficialHealthMap(nextMap);
        setOfficialNotice({
          ok: true,
          text: isZh
            ? `已完成授权健康检测（${list.length} 个连接器）。`
            : `Checked authorization health (${list.length} connector(s)).`,
        });
      } else {
        setOfficialNotice({
          ok: false,
          text: isZh
            ? "未连接到本机发布服务，当前默认走本地浏览器直连发布。"
            : "Local service offline — browser direct publishing remains active.",
        });
      }
    } finally {
      setCheckingOfficialHealth(false);
    }
  }

  async function handleCalendarReschedule(jobId: string, newScheduledAtIso: string, keepTime: boolean) {
    const res = await sendRuntimeMessage<{ ok?: boolean; error?: string; status?: number }>({
      action: "POSTPILOT_BRIDGE_REQUEST",
      method: "POST",
      path: "/v1/queue/reschedule",
      body: { jobId, scheduledAt: newScheduledAtIso, preserveTimeOfDay: keepTime },
    });
    if (res?.ok) {
      await refreshAll();
      return;
    }
    const fallback = await sendRuntimeMessage<{ ok?: boolean; error?: string }>({
      action: "POSTPILOT_AUTONOMOUS_QUEUE_ACTION",
      queueAction: "update",
      jobId,
      patch: { scheduledAt: newScheduledAtIso },
    });
    if (!fallback?.ok) {
      throw new Error(fallback?.error || res?.error || (isZh ? "调整排期失败" : "Failed to reschedule"));
    }
    await refreshAll();
  }

  async function handleCalendarToggleMode(jobId: string, mode: "draft" | "schedule") {
    const res = await sendRuntimeMessage<{ ok?: boolean; error?: string }>({
      action: "POSTPILOT_BRIDGE_REQUEST",
      method: "POST",
      path: "/v1/queue/status-mode",
      body: { jobId, mode },
    });
    if (!res?.ok) {
      throw new Error(res?.error || (isZh ? "切换状态失败" : "Failed to update mode"));
    }
    await refreshAll();
  }

  function validateOfficialApiFields(
    provider: OfficialApiProviderId,
    accessToken: string,
    refreshToken: string,
    clientId: string,
    authorUrn: string,
  ): { token?: string; refreshPair?: string; authorUrn?: string } {
    const next: { token?: string; refreshPair?: string; authorUrn?: string } = {};
    if (!accessToken.trim() && !refreshToken.trim()) {
      next.token = isZh ? "请至少填写 Access Token 或 Refresh Token。" : "Provide an Access Token or Refresh Token.";
    }
    if (refreshToken.trim() && !clientId.trim()) {
      next.refreshPair = isZh
        ? "使用 Refresh Token 自动续期时请填写 Client ID。"
        : "Client ID is required when using a Refresh Token.";
    }
    if (provider === "linkedin" && authorUrn.trim() && !authorUrn.trim().startsWith("urn:li:")) {
      next.authorUrn = isZh
        ? "LinkedIn 作者标识需以 urn:li: 开头（例如 urn:li:person:...）。"
        : "LinkedIn Author URN must start with urn:li: (e.g. urn:li:person:...).";
    }
    return next;
  }

  async function handleSaveOfficialApiConfig(event: React.FormEvent) {
    event.preventDefault();
    const errs = validateOfficialApiFields(
      officialProvider,
      officialAccessToken,
      officialRefreshToken,
      officialClientId,
      officialAuthorUrn,
    );
    if (errs.token || errs.refreshPair || errs.authorUrn) {
      setOfficialErrors(errs);
      setOfficialTouched({ token: true, refreshPair: true, authorUrn: true });
      if (errs.token) {
        officialTokenInputRef.current?.focus();
      } else if (errs.refreshPair) {
        officialClientIdInputRef.current?.focus();
      } else if (errs.authorUrn) {
        officialAuthorUrnInputRef.current?.focus();
      }
      return;
    }
    setSavingOfficialApi(true);
    setOfficialErrors({});
    setOfficialNotice(null);
    try {
      const resp = await sendRuntimeMessage<{
        ok?: boolean;
        saved?: boolean;
        verified?: boolean;
        summary?: OfficialApiConfigResponse;
        error?: string;
        verifyError?: string | { code?: string; errmsg?: string };
      }>({
        action: "POSTPILOT_OFFICIAL_API_SAVE_CONFIG",
        provider: officialProvider,
        label: officialLabel.trim() || undefined,
        enabled: true,
        fallbackToBrowser: officialFallback,
        accessToken: officialAccessToken.trim() || undefined,
        refreshToken: officialRefreshToken.trim() || undefined,
        clientId: officialClientId.trim() || undefined,
        clientSecret: officialClientSecret.trim() || undefined,
        authorUrn: officialProvider === "linkedin" ? officialAuthorUrn.trim() || undefined : undefined,
        privacyStatus: officialProvider === "youtube" ? officialPrivacy : undefined,
        pageId: officialProvider === "facebook" ? officialExtraId.trim() || undefined : undefined,
        igUserId: officialProvider === "instagram" ? officialExtraId.trim() || undefined : undefined,
        threadsUserId: officialProvider === "threads" ? officialExtraId.trim() || undefined : undefined,
        boardId: officialProvider === "pinterest" ? officialExtraId.trim() || undefined : undefined,
        openId: officialProvider === "tiktok" ? officialExtraId.trim() || undefined : undefined,
        verify: true,
      });
      if (resp?.ok || resp?.saved) {
        if (resp.summary) {
          setOfficialApiConfig({ ok: true, ...resp.summary });
        } else {
          const refreshed = await sendRuntimeMessage<OfficialApiConfigResponse>({
            action: "POSTPILOT_OFFICIAL_API_GET_CONFIG",
          });
          if (refreshed?.ok) setOfficialApiConfig(refreshed);
        }
        setOfficialAccessToken("");
        setOfficialRefreshToken("");
        setOfficialClientSecret("");
        setOfficialExtraId("");
        setOfficialTouched({});
        const verifyErrText = typeof resp.verifyError === "string" ? resp.verifyError : resp.verifyError?.errmsg || "";
        setOfficialNotice({
          ok: true,
          text:
            resp.verified === false
              ? isZh
                ? `已本地保存凭据，但在线校验未通过（${verifyErrText || "请核对权限或 Token"}）；若开启自动回退仍可经浏览器发布。`
                : `Saved locally, but verification failed (${verifyErrText || "check scopes/token"}); browser fallback stays active.`
              : isZh
                ? "已保存并验证官方 API 凭据（仅存于本机私密配置，绝不回显明文）。"
                : "Saved and verified Official API credentials locally (never echoed in plaintext).",
        });
      } else {
        setOfficialErrors({
          form:
            resp?.error ||
            (isZh
              ? "保存失败，请确认本机发布服务在线后重试。"
              : "Failed to save credentials. Make sure the local service is online."),
        });
      }
    } finally {
      setSavingOfficialApi(false);
    }
  }

  async function handleDeleteOfficialApiConfig(idOrProvider: string) {
    setSavingOfficialApi(true);
    setOfficialNotice(null);
    try {
      const resp = await sendRuntimeMessage<{
        ok?: boolean;
        deleted?: boolean;
        summary?: OfficialApiConfigResponse;
      }>({
        action: "POSTPILOT_OFFICIAL_API_SAVE_CONFIG",
        delete: true,
        id: idOrProvider,
        provider: idOrProvider,
      });
      if (resp?.summary) {
        setOfficialApiConfig({ ok: true, ...resp.summary });
      } else {
        const refreshed = await sendRuntimeMessage<OfficialApiConfigResponse>({
          action: "POSTPILOT_OFFICIAL_API_GET_CONFIG",
        });
        if (refreshed?.ok) setOfficialApiConfig(refreshed);
      }
      setOfficialNotice({
        ok: true,
        text: isZh
          ? "已移除该官方 API 连接器，该渠道已恢复为本地浏览器直连发布。"
          : "Disconnected Official API connector; channel reverted to local browser delivery.",
      });
    } finally {
      setSavingOfficialApi(false);
    }
  }

  async function handleRefreshCloudResidentialSlots() {
    setLoadingCloudSlots(true);
    setCloudRunnerNotice(null);
    try {
      const [statusRes, slotsRes] = await Promise.all([
        sendRuntimeMessage<{ ok?: boolean; offline?: boolean; result?: CloudRunnerStatusView }>({
          action: "POSTPILOT_BRIDGE_REQUEST",
          method: "GET",
          path: "/v1/cloud-runner/status",
        }),
        sendRuntimeMessage<{
          ok?: boolean;
          offline?: boolean;
          error?: string;
          result?: { slots?: CloudResidentialSlotView[]; configured?: boolean };
        }>({
          action: "POSTPILOT_BRIDGE_REQUEST",
          method: "GET",
          path: "/v1/residential-slots",
        }),
      ]);
      if (statusRes?.ok && statusRes.result) {
        setCloudRunnerStatus(statusRes.result);
      }
      if (slotsRes?.ok && Array.isArray(slotsRes.result?.slots)) {
        setCloudResidentialSlots(slotsRes.result.slots);
        setCloudRunnerNotice({
          ok: true,
          text: isZh
            ? `已同步云端混合排期与 ${slotsRes.result.slots.length} 个静态住宅 IP 槽位状态。`
            : `Synced hybrid cloud control & ${slotsRes.result.slots.length} static residential IP slot(s).`,
        });
      } else if (statusRes?.offline || slotsRes?.offline) {
        setCloudRunnerNotice({
          ok: false,
          text: isZh
            ? "未检测到本机后台排期服务，请确认后台守护已启动后重试。"
            : "Local background service is offline. Start the local companion and retry.",
        });
      } else {
        setCloudRunnerNotice({
          ok: false,
          text:
            slotsRes?.error ||
            (isZh
              ? "暂时无法获取云端静态 IP 槽位，请确认配对密钥有效后重试。"
              : "Could not load cloud slots. Check your pairing key and retry."),
        });
      }
    } finally {
      setLoadingCloudSlots(false);
    }
  }

  async function handleSaveCloudRunnerPairing(event: React.FormEvent) {
    event.preventDefault();
    const trimmedKey = cloudPairKeyInput.trim();
    if (!trimmedKey) {
      setCloudPairKeyTouched(true);
      setCloudPairKeyError(
        isZh ? "请先粘贴云端配对密钥（保存后加密存储且永不回显）。" : "Enter your cloud pairing key before saving.",
      );
      cloudPairKeyInputRef.current?.focus();
      return;
    }
    setSavingCloudRunner(true);
    setCloudPairKeyError("");
    setCloudRunnerNotice(null);
    try {
      const resp = await sendRuntimeMessage<{
        ok?: boolean;
        offline?: boolean;
        error?: string;
        result?: { status?: CloudRunnerStatusView };
      }>({
        action: "POSTPILOT_BRIDGE_REQUEST",
        method: "POST",
        path: "/v1/cloud-runner/config",
        body: {
          apiKey: trimmedKey,
          origin: cloudPairOrigin.trim() || DEFAULT_HYBRID_CLOUD_ORIGIN,
          autoStart: true,
        },
      });
      if (resp?.ok) {
        setCloudPairKeyInput("");
        setCloudPairKeyTouched(false);
        if (resp.result?.status) setCloudRunnerStatus(resp.result.status);
        setCloudRunnerNotice({
          ok: true,
          text: isZh
            ? "已完成云端混合排期配对并启动后台同步（密钥仅存本机，绝不回显明文）。"
            : "Paired with Hybrid Cloud Control and started background sync (key stays local and is never echoed).",
        });
        const slotsRes = await sendRuntimeMessage<{
          ok?: boolean;
          result?: { slots?: CloudResidentialSlotView[] };
        }>({
          action: "POSTPILOT_BRIDGE_REQUEST",
          method: "GET",
          path: "/v1/residential-slots",
        });
        if (slotsRes?.ok && Array.isArray(slotsRes.result?.slots)) {
          setCloudResidentialSlots(slotsRes.result.slots);
        }
      } else {
        setCloudRunnerNotice({
          ok: false,
          text: resp?.offline
            ? isZh
              ? "未检测到本机后台排期服务，请先确认后台守护已启动再重试。"
              : "Local background service is offline. Start the local companion and retry."
            : resp?.error ||
              (isZh ? "配对失败，请检查密钥与地址后重试。" : "Pairing failed. Verify the key and URL, then retry."),
        });
      }
    } finally {
      setSavingCloudRunner(false);
    }
  }

  async function handleToggleCloudRunnerDaemon(nextRunning: boolean) {
    setSavingCloudRunner(true);
    setCloudRunnerNotice(null);
    try {
      const resp = await sendRuntimeMessage<{
        ok?: boolean;
        error?: string;
        result?: { status?: CloudRunnerStatusView };
      }>({
        action: "POSTPILOT_BRIDGE_REQUEST",
        method: "POST",
        path: nextRunning ? "/v1/cloud-runner/start" : "/v1/cloud-runner/stop",
        body: {},
      });
      if (resp?.ok && resp.result?.status) {
        setCloudRunnerStatus(resp.result.status);
        setCloudRunnerNotice({
          ok: true,
          text: nextRunning
            ? isZh
              ? "已启动云端任务协同拉取。"
              : "Started cloud task sync."
            : isZh
              ? "已暂停云端任务协同拉取。"
              : "Paused cloud task sync.",
        });
      } else {
        setCloudRunnerNotice({
          ok: false,
          text: resp?.error || (isZh ? "切换运行状态失败，请重试。" : "Could not update sync status. Please retry."),
        });
      }
    } finally {
      setSavingCloudRunner(false);
    }
  }

  async function handleUnpairCloudRunner() {
    setSavingCloudRunner(true);
    setCloudRunnerNotice(null);
    try {
      const resp = await sendRuntimeMessage<{
        ok?: boolean;
        result?: { status?: CloudRunnerStatusView };
      }>({
        action: "POSTPILOT_BRIDGE_REQUEST",
        method: "POST",
        path: "/v1/cloud-runner/config",
        body: { delete: true },
      });
      if (resp?.ok) {
        if (resp.result?.status) setCloudRunnerStatus(resp.result.status);
        setCloudResidentialSlots([]);
        setCloudPairKeyInput("");
        setCloudRunnerNotice({
          ok: true,
          text: isZh ? "已解除云端混合排期配对。" : "Unpaired from Hybrid Cloud Control.",
        });
      }
    } finally {
      setSavingCloudRunner(false);
    }
  }

  async function handleSubmitVoc(event: React.FormEvent) {
    event.preventDefault();
    if (vocMessage.trim().length < 4) {
      setVocMsg({
        ok: false,
        text: isZh ? "请至少输入 4 个字说明您的需求或遇到的渠道问题。" : "Please enter at least 4 characters.",
      });
      return;
    }
    setSendingVoc(true);
    setVocMsg(null);
    try {
      const resp = await fetch(`${studioUrl}/v1/voc/intake`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          category: vocCategory,
          title: `${vocCategory}:${vocPlatform}`,
          message: vocMessage.trim(),
          platformId: vocPlatform,
          recipeVersion: extStatus?.cachedRecipeVersion ?? 0,
        }),
        signal: AbortSignal.timeout(6000),
      });
      const data = (await resp.json().catch(() => ({}))) as { ok?: boolean; ticketId?: string; message?: string };
      if (!resp.ok || !data.ok) {
        setVocMsg({ ok: false, text: data.message || `HTTP ${resp.status}` });
        return;
      }
      setVocMessage("");
      setVocMsg({
        ok: true,
        text: isZh
          ? `感谢反馈！已登记编号 ${data.ticketId}，我们将尽快跟进渠道适配升级。`
          : `Thank you! Logged under #${data.ticketId} for channel compatibility review.`,
      });
    } catch (err) {
      setVocMsg({
        ok: false,
        text:
          err instanceof Error ? err.message : isZh ? "网络异常，您的文字已保留。" : "Network error; text preserved.",
      });
    } finally {
      setSendingVoc(false);
    }
  }

  const auditList = extStatus?.audit ?? [];
  const connectedAgentName = cloudRelay?.agentClientName || cloudProfile?.connectedAgents?.latestClientName || null;
  const agentConnected = Boolean(cloudRelay?.connected || (cloudProfile?.connectedAgents?.count ?? 0) > 0);
  const connectedGroups = accountsSnapshot?.connectedPlatforms ?? [];
  const allConnectedRecords = accountsSnapshot?.records ?? [];
  const activeConnectedRecords = allConnectedRecords.filter((r) => r.state !== "needs_reauth");
  const needsReauthRecords = allConnectedRecords.filter((r) => r.state === "needs_reauth");
  const activeConnectedPlatformCount = connectedGroups.filter((g) =>
    g.accounts.some((a) => a.state !== "needs_reauth"),
  ).length;
  const accountsByKey = new Map<string, ConnectedAccountRecord[]>();
  for (const group of connectedGroups) {
    accountsByKey.set(group.accountKey, group.accounts);
  }
  const visibleGroups = connectedGroups.filter((g) => {
    if (accountFilter === "connected") return g.accounts.some((a) => a.state !== "needs_reauth");
    if (accountFilter === "needs_reauth") return g.accounts.some((a) => a.state === "needs_reauth");
    return true;
  });
  const connectedKeysSet = new Set(connectedGroups.map((g) => g.accountKey));
  const unconnectedCorePlatforms = CORE_ACCOUNT_PLATFORMS.filter((p) => !connectedKeysSet.has(p.accountKey));
  const secondaryProfiles = (accountsSnapshot?.profiles ?? []).filter((p) => !p.isDefault);

  return (
    <section className="pp-settings" data-view="agents">
      <div className="pp-heading">
        <div>
          <h1>{isZh ? "智能体发布中心" : "Agent Publishing Hub"}</h1>
          <p>
            {isZh
              ? "把你已登录的社交平台连上常用 AI 助手（如 Claude、豆包、Kimi）；AI 帮你写好各平台内容，你点一下确认就能发。"
              : "Link your signed-in social channels to Claude, ChatGPT, or other AI assistants — AI drafts the posts, you review and publish."}
          </p>
        </div>
      </div>

      {/* Panel 1: Zero-Code Cloud Agent Onboarding (Strictly 2 Actions: Copy + Check) */}
      <div className="pp-panel pp-settings-panel" data-panel="agent-connect-hero">
        <div className="pp-agent-hero-head">
          <h2>
            <Bot size={16} aria-hidden="true" />
            <span>{isZh ? "第一步：连接你的 AI 助手" : "Step 1: Connect Your AI Assistant"}</span>
          </h2>
          <span className={`pp-pill-badge ${agentConnected ? "pp-pill-ok" : "pp-pill-warn"}`}>
            {agentConnected
              ? isZh
                ? `已连接 · ${connectedAgentName || "AI 助手"}`
                : `Connected · ${connectedAgentName || "AI Assistant"}`
              : isZh
                ? "未连接"
                : "Not Connected"}
          </span>
        </div>

        <p className="pp-muted">
          {isZh
            ? "点击「复制接入指令」发送给 Claude、Cursor、豆包、Kimi 或任意 AI 助手即可完成云端接入，无需敲代码或启动本地服务；对方回复完成后点击「检测连接」确认。"
            : 'Click "Copy Setup Prompt" and send it to Claude, Cursor, ChatGPT, or any AI assistant to connect via the cloud — no code or local setup required. Then click "Check Connection".'}
        </p>

        <div className="pp-backup-actions">
          <button
            type="button"
            className="pp-primary"
            data-action="copy-agent-prompt"
            onClick={() => void handleCopyCloudPrompt()}>
            {copiedPrompt ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
            {copiedPrompt
              ? isZh
                ? "已复制，发给你的 AI 助手即可"
                : "Copied — Send to Your AI Assistant"
              : isZh
                ? "复制接入指令"
                : "Copy Setup Prompt"}
          </button>
          <button
            type="button"
            data-variant="secondary"
            data-action="agent-selftest"
            disabled={checking}
            onClick={() => void handleCheckConnection()}>
            <RefreshCw size={14} aria-hidden="true" />
            {checking ? (isZh ? "正在检测…" : "Checking…") : isZh ? "检测连接" : "Check Connection"}
          </button>
        </div>

        {statusNotice && (
          <output className={statusNotice.ok ? "pp-check-ok" : "pp-muted"} data-agent-selftest-result>
            {statusNotice.text}
          </output>
        )}
      </div>

      {/* Connected Platforms & Multi-Account Matrix */}
      <div className="pp-panel pp-settings-panel" data-panel="connected-accounts-matrix">
        <div className="pp-agent-hero-head">
          <h2>
            <Link2 size={16} aria-hidden="true" />
            <span>{isZh ? "已连接平台与多账号矩阵" : "Connected Platforms & Accounts"}</span>
          </h2>
          <span
            className={`pp-pill-badge ${activeConnectedRecords.length > 0 ? "pp-pill-ok" : "pp-pill-warn"}`}
            style={{ fontVariantNumeric: "tabular-nums" }}
            data-connected-accounts-summary>
            {isZh
              ? `已连接 ${activeConnectedPlatformCount} 个平台 · ${activeConnectedRecords.length} 个账号`
              : `${activeConnectedPlatformCount} Platform(s) · ${activeConnectedRecords.length} Account(s) Connected`}
          </span>
        </div>

        <p className="pp-muted">
          {isZh
            ? "实时展示当前保持连接态的平台与全部账号名。每个平台均可通过独立浏览器账号空间或官方 API 同时连接多个账号，互不挤下线，排期限额按单账号独立计算。"
            : "Live view of every connected platform and its signed-in account name(s). Connect multiple accounts per platform in isolated browser profile spaces or via official APIs without kicking out your primary session."}
        </p>

        <div className="pp-connected-toolbar">
          <fieldset className="pp-connected-filters" aria-label={isZh ? "筛选连接状态" : "Filter connection state"}>
            <button
              type="button"
              aria-pressed={accountFilter === "connected"}
              onClick={() => setAccountFilter("connected")}>
              {isZh ? `已连接 (${activeConnectedPlatformCount})` : `Connected (${activeConnectedPlatformCount})`}
            </button>
            <button
              type="button"
              aria-pressed={accountFilter === "needs_reauth"}
              onClick={() => setAccountFilter("needs_reauth")}>
              {isZh ? `需重登 (${needsReauthRecords.length})` : `Needs Login (${needsReauthRecords.length})`}
            </button>
            <button type="button" aria-pressed={accountFilter === "all"} onClick={() => setAccountFilter("all")}>
              {isZh ? `全部记录 (${connectedGroups.length})` : `All (${connectedGroups.length})`}
            </button>
          </fieldset>
          <div className="pp-backup-actions" style={{ gap: 8 }}>
            <button
              type="button"
              data-variant="secondary"
              data-action="probe-connected-accounts"
              disabled={probingAccounts}
              onClick={() => void handleProbeConnectedAccounts()}>
              <RefreshCw size={14} aria-hidden="true" />
              {probingAccounts
                ? isZh
                  ? "刷新连接状态…"
                  : "Refreshing…"
                : isZh
                  ? "刷新连接状态"
                  : "Refresh Connections"}
            </button>
            <button
              type="button"
              data-variant="secondary"
              data-action="open-add-account-dialog"
              onClick={() => openAddAccountModal("bilibili")}>
              <Plus size={14} aria-hidden="true" />
              {isZh ? "添加账号" : "Add Account"}
            </button>
          </div>
        </div>

        {accountsNotice && (
          <output className={accountsNotice.ok ? "pp-check-ok" : "pp-check-error"} style={{ marginBottom: 10 }}>
            {accountsNotice.text}
          </output>
        )}

        {connectedGroups.length === 0 ? (
          <div className="pp-connected-empty" data-connected-accounts-empty="initial">
            <p>
              {isZh
                ? "尚未扫描到已登录的创作者账号。点右侧按钮立即检测当前浏览器已登录的 15 个核心平台。"
                : "No connected creator accounts detected yet. Scan your signed-in browser sessions across 15 core platforms."}
            </p>
            <button
              type="button"
              data-variant="secondary"
              disabled={probingAccounts}
              onClick={() => void handleProbeConnectedAccounts()}>
              {isZh ? "立即扫描当前浏览器已登录账号" : "Scan Signed-In Browser Accounts"}
            </button>
          </div>
        ) : visibleGroups.length === 0 ? (
          <div className="pp-connected-empty" data-connected-accounts-empty="filtered">
            <p>{isZh ? "当前筛选条件下暂无平台记录。" : "No platforms match the selected connection filter."}</p>
            <button type="button" onClick={() => setAccountFilter("all")}>
              {isZh ? "清除筛选条件" : "Clear Filter"}
            </button>
          </div>
        ) : (
          <ul className="pp-connected-list" data-connected-accounts-list>
            {visibleGroups.map((group) => {
              const platName = isZh ? group.platformNameZh : group.platformNameEn;
              const filteredAccounts =
                accountFilter === "needs_reauth"
                  ? group.accounts.filter((a) => a.state === "needs_reauth")
                  : accountFilter === "connected"
                    ? group.accounts.filter((a) => a.state !== "needs_reauth")
                    : group.accounts;
              return (
                <li className="pp-connected-row" key={group.accountKey} data-connected-platform={group.accountKey}>
                  <div className="pp-connected-row-main">
                    <span className="pp-connected-platform-title">
                      <PlatformLogo id={group.iconPlatformId} name={platName} />
                      <span>{platName}</span>
                    </span>
                    <div className="pp-account-chips">
                      {filteredAccounts.map((acct) => {
                        const dotClass =
                          acct.state === "connected"
                            ? "pp-dot-ok"
                            : acct.state === "standby"
                              ? "pp-dot-warn"
                              : "pp-dot-error";
                        const stateTitle =
                          acct.state === "connected"
                            ? isZh
                              ? "在线已连接"
                              : "Connected"
                            : acct.state === "standby"
                              ? isZh
                                ? "已绑定 · 后台自动唤醒"
                                : "Bound · Auto-Wake"
                              : isZh
                                ? "会话已过期，需重新登录"
                                : "Session Expired";
                        const showSpaceBadge =
                          acct.source === "official_api" ||
                          group.accounts.length > 1 ||
                          acct.profileId !== "profile-default";
                        const statText =
                          acct.stats && (acct.stats.publishedCount > 0 || acct.stats.queuedCount > 0)
                            ? isZh
                              ? `已发 ${acct.stats.publishedCount} · 待发 ${acct.stats.queuedCount}`
                              : `${acct.stats.publishedCount} sent · ${acct.stats.queuedCount} queued`
                            : "";
                        return (
                          <span
                            key={acct.id}
                            className={`pp-account-chip ${acct.state === "needs_reauth" ? "pp-account-chip-warn" : ""}`}
                            data-connected-account={acct.id}
                            title={`${platName} · ${acct.username} (${stateTitle})`}>
                            <span className={`pp-dot ${dotClass}`} aria-hidden="true" />
                            {acct.avatarUrl ? (
                              <img
                                className="pp-account-avatar"
                                src={acct.avatarUrl}
                                alt=""
                                referrerPolicy="no-referrer"
                              />
                            ) : (
                              <span className="pp-account-initial" aria-hidden="true">
                                {acct.username.slice(0, 1).toUpperCase()}
                              </span>
                            )}
                            <span className="pp-account-name">{acct.username}</span>
                            {group.accounts.length > 1 && acct.isDefaultForPlatform && (
                              <span className="pp-account-meta" data-account-default-badge>
                                {isZh ? "默认" : "Default"}
                              </span>
                            )}
                            {showSpaceBadge && <span className="pp-account-meta">{acct.profileLabel}</span>}
                            {statText && <span className="pp-account-meta">{statText}</span>}
                            {group.accounts.length > 1 &&
                              acct.source === "browser_profile" &&
                              !acct.isDefaultForPlatform && (
                                <button
                                  type="button"
                                  className="pp-account-chip-action"
                                  data-action="set-default-account"
                                  data-account-id={acct.id}
                                  disabled={busyAccountUpdate !== null}
                                  onClick={() => void handleSetDefaultAccount(acct)}>
                                  {isZh ? "设为默认" : "Set Default"}
                                </button>
                              )}
                            {acct.source === "browser_profile" && (showSpaceBadge || group.accounts.length > 1) && (
                              <button
                                type="button"
                                className="pp-account-chip-action"
                                data-action="rename-account-space"
                                data-profile-id={acct.profileId}
                                aria-label={
                                  isZh
                                    ? `重命名账号空间 ${acct.profileLabel}`
                                    : `Rename account space ${acct.profileLabel}`
                                }
                                onClick={() => openRenameProfileModal(acct.profileId, acct.profileLabel)}>
                                <Pencil size={12} aria-hidden="true" />
                              </button>
                            )}
                            {acct.state === "needs_reauth" ? (
                              <button
                                type="button"
                                className="pp-account-chip-action"
                                onClick={() =>
                                  void handleLaunchAccountProfile(undefined, {
                                    accountKey: group.accountKey,
                                    profileId: acct.profileId,
                                    profileLabel: acct.profileLabel,
                                    mode: "reauth",
                                  })
                                }>
                                {isZh ? "去重登 ↗" : "Sign In ↗"}
                              </button>
                            ) : acct.profileUrl ? (
                              <a
                                className="pp-account-link"
                                href={acct.profileUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label={isZh ? `打开 ${acct.username} 主页` : `Open ${acct.username} profile`}>
                                <ExternalLink size={12} aria-hidden="true" />
                              </a>
                            ) : null}
                            <button
                              type="button"
                              className="pp-account-chip-action"
                              aria-label={isZh ? `移除账号 ${acct.username}` : `Remove account ${acct.username}`}
                              onClick={() => void handleRemoveAccountRecord(acct.id, acct.username)}>
                              <Trash2 size={12} aria-hidden="true" />
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  </div>
                  <button
                    type="button"
                    data-action="add-platform-account"
                    data-platform-key={group.accountKey}
                    aria-label={isZh ? `为 ${platName} 添加另一个账号` : `Add another ${platName} account`}
                    onClick={() => openAddAccountModal(group.accountKey)}>
                    <Plus size={13} aria-hidden="true" />
                    {isZh ? "添加账号" : "Add"}
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {unconnectedCorePlatforms.length > 0 && (
          <details className="pp-quick-connect-bar">
            <summary>
              {isZh
                ? `尚未连接的核心平台（${unconnectedCorePlatforms.length} 个）· 点击一键打开登录`
                : `Unconnected Core Platforms (${unconnectedCorePlatforms.length}) · Quick Connect`}
            </summary>
            <div className="pp-quick-connect-chips">
              {unconnectedCorePlatforms.map((meta) => {
                const name = isZh ? meta.platformNameZh : meta.platformNameEn;
                return (
                  <button key={meta.accountKey} type="button" onClick={() => openAddAccountModal(meta.accountKey)}>
                    <Plus size={12} aria-hidden="true" />
                    <span>{name}</span>
                  </button>
                );
              })}
            </div>
          </details>
        )}
      </div>

      {/* Native <dialog> for adding a 2nd/Nth account in an isolated browser profile space */}
      <dialog
        ref={addDialogRef}
        className="pp-dialog"
        data-dialog="add-connected-account"
        aria-labelledby="pp-add-account-title"
        onClose={() => setAddAccountOpen(false)}>
        {addAccountOpen && (
          <form onSubmit={(e) => void handleLaunchAccountProfile(e)}>
            <div className="pp-dialog-head">
              <div>
                <h2 id="pp-add-account-title">
                  {isZh ? "添加平台账号（支持同平台多账号并存）" : "Connect Additional Platform Account"}
                </h2>
                <p>
                  {isZh
                    ? "系统将打开一个独立的隔离浏览器账号空间窗口供你登录新账号，与主浏览器登录态完全隔离、互不挤下线。"
                    : "Launches an isolated browser profile window so your additional account stays signed in alongside your primary account without session conflicts."}
                </p>
              </div>
              <button
                type="button"
                aria-label={isZh ? "关闭弹窗" : "Close dialog"}
                onClick={() => addDialogRef.current?.close()}>
                <X size={16} aria-hidden="true" />
              </button>
            </div>
            <div className="pp-dialog-body pp-settings-fields">
              <div className="pp-field">
                <label htmlFor="pp-add-account-platform">{isZh ? "目标平台" : "Platform"}</label>
                <select
                  id="pp-add-account-platform"
                  data-field="add-account-platform"
                  style={{ fontSize: 16 }}
                  value={addPlatformKey}
                  onChange={(e) => setAddPlatformKey(e.target.value)}>
                  {CORE_ACCOUNT_PLATFORMS.map((meta) => (
                    <option key={meta.accountKey} value={meta.accountKey}>
                      {isZh ? meta.platformNameZh : meta.platformNameEn}
                    </option>
                  ))}
                </select>
              </div>

              <div className="pp-field">
                <label htmlFor="pp-add-account-profile-mode">
                  {isZh ? "浏览器账号空间" : "Isolated Browser Space"}
                </label>
                <select
                  id="pp-add-account-profile-mode"
                  data-field="add-account-profile-mode"
                  style={{ fontSize: 16 }}
                  value={addProfileMode}
                  onChange={(e) => setAddProfileMode(e.target.value)}>
                  <option value="new">
                    {isZh
                      ? "新建独立浏览器账号空间（推荐，完全隔离防互踢）"
                      : "Create New Isolated Profile Space (Recommended)"}
                  </option>
                  {secondaryProfiles.map((slot) => (
                    <option key={slot.profileId} value={slot.profileId}>
                      {isZh ? `复用已有空间：${slot.profileLabel}` : `Reuse Space: ${slot.profileLabel}`}
                    </option>
                  ))}
                </select>
              </div>

              {addProfileMode === "new" && (
                <div className="pp-field">
                  <label htmlFor="pp-add-account-profile-label">
                    {isZh ? "空间备注名称（可选，便于区分主号与矩阵号）" : "Space Label (Optional)"}
                  </label>
                  <input
                    id="pp-add-account-profile-label"
                    type="text"
                    data-field="add-account-profile-label"
                    style={{ fontSize: 16 }}
                    value={addProfileLabel}
                    onChange={(e) => setAddProfileLabel(e.target.value)}
                    placeholder={isZh ? "例如：矩阵二号 / 英文出海号" : "e.g. Brand Account 2 / Global Channel"}
                  />
                </div>
              )}

              {addPlatformKey === "weixin" && (
                <p className="pp-muted">
                  {isZh
                    ? "提示：微信公众号也可以在下方「开发者高级模式」中绑定已认证公众号，实现长期免扫码发稿。"
                    : "Tip: Certified WeChat Official Accounts can also be linked under Developer Advanced Mode below for QR-free publishing."}
                </p>
              )}
            </div>
            <div className="pp-dialog-foot">
              <button type="button" onClick={() => addDialogRef.current?.close()}>
                {isZh ? "取消" : "Cancel"}
              </button>
              <button
                type="submit"
                className="pp-primary"
                disabled={openingProfile}
                data-action="confirm-open-account-profile">
                {openingProfile
                  ? isZh
                    ? "正在打开独立登录窗口…"
                    : "Opening Login Window…"
                  : isZh
                    ? "打开独立登录窗口"
                    : "Open Isolated Login Window"}
              </button>
            </div>
          </form>
        )}
      </dialog>

      {/* Native <dialog> for renaming a browser profile space */}
      <dialog
        ref={renameDialogRef}
        className="pp-dialog"
        data-dialog="rename-profile-space"
        aria-labelledby="pp-rename-space-title"
        onClose={() => setRenameProfileTarget(null)}>
        {renameProfileTarget && (
          <form noValidate onSubmit={(e) => void handleSubmitRenameProfile(e)}>
            <div className="pp-dialog-head">
              <div>
                <h2 id="pp-rename-space-title">{isZh ? "重命名浏览器账号空间" : "Rename Browser Profile Space"}</h2>
                <p>
                  {isZh
                    ? "更新后的备注名会同步显示在该空间关联的所有平台账号标签上。"
                    : "The updated label appears on every platform account linked to this browser profile space."}
                </p>
              </div>
              <button
                type="button"
                aria-label={isZh ? "关闭弹窗" : "Close dialog"}
                onClick={() => renameDialogRef.current?.close()}>
                <X size={16} aria-hidden="true" />
              </button>
            </div>
            <div className="pp-dialog-body pp-settings-fields">
              <div className="pp-field">
                <label htmlFor="pp-rename-space-input">{isZh ? "空间备注名称" : "Space Label"}</label>
                <input
                  ref={renameInputRef}
                  id="pp-rename-space-input"
                  type="text"
                  data-field="rename-profile-label"
                  style={{ fontSize: 16 }}
                  value={renameProfileInput}
                  aria-invalid={Boolean(renameProfileError)}
                  aria-describedby={renameProfileError ? "pp-rename-space-error" : undefined}
                  onBlur={() => {
                    setRenameProfileTouched(true);
                    if (!renameProfileInput.trim()) {
                      setRenameProfileError(isZh ? "请输入账号空间名称。" : "Enter a space name.");
                    } else if (renameProfileInput.trim().length > 40) {
                      setRenameProfileError(
                        isZh ? "空间名称请控制在 40 字以内。" : "Keep the space name within 40 characters.",
                      );
                    }
                  }}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setRenameProfileInput(nextVal);
                    if (renameProfileTouched && nextVal.trim() && nextVal.trim().length <= 40) {
                      setRenameProfileError("");
                    }
                  }}
                  placeholder={isZh ? "例如：矩阵二号 / 英文出海号" : "e.g. Brand Account 2 / Global Channel"}
                />
                {renameProfileError && (
                  <p id="pp-rename-space-error" className="pp-field-error" role="alert">
                    {renameProfileError}
                  </p>
                )}
              </div>
            </div>
            <div className="pp-dialog-foot">
              <button type="button" onClick={() => renameDialogRef.current?.close()}>
                {isZh ? "取消" : "Cancel"}
              </button>
              <button
                type="submit"
                className="pp-primary"
                disabled={savingProfileRename}
                data-action="confirm-rename-profile-space">
                {savingProfileRename ? (isZh ? "正在保存…" : "Saving…") : isZh ? "保存空间名称" : "Save Space Name"}
              </button>
            </div>
          </form>
        )}
      </dialog>

      {/* Panel 2: 24/7 Autonomous Drip Queue + Human-in-the-Loop Review Queue */}
      <div className="pp-panel pp-settings-panel" data-panel="agent-review-queue">
        <h2>
          <FileCheck2 size={16} aria-hidden="true" />
          <span>{isZh ? "第二步：自动排期与待你确认的内容" : "Step 2: Scheduled Posts & Review Queue"}</span>
        </h2>
        <p className="pp-muted">
          {isZh
            ? "开启自动发送后，AI 准备好的内容会按时间自动错峰发出；遇到登录过期、需要扫码或安全验证时，会自动停下来提醒你处理。"
            : "When auto-posting is enabled, posts prepared by your AI assistant go out on a steady schedule and pause only when sign-in or verification needs you."}
        </p>

        {extStatus !== null && !extStatus.paired && (
          <div className="pp-connected-empty" data-companion-onboarding style={{ marginBottom: 12 }}>
            <p>
              {isZh
                ? "浏览器直连模式已就绪：创作、AI 改写与 18 个核心平台一键填充无需安装任何组件。"
                : "Browser Direct Mode is ready: writing drafts, AI channel adaptation, cloud AI assistant staging, and 1-click filling across 18 core platforms work immediately with zero local install."}
            </p>
            <details data-companion-cli-disclosure style={{ marginTop: 8 }}>
              <summary style={{ cursor: "pointer", fontWeight: 500 }}>
                {isZh
                  ? "开发者高级模式：启用后台自动排期组件（普通用户无需安装）"
                  : "Developer Advanced Mode: Optional 24/7 Background Scheduler"}
              </summary>
              <p className="pp-muted" style={{ margin: "8px 0" }}>
                {isZh
                  ? "如需无人值守的后台错峰排期或同平台多账号隔离窗口，可复制下方安装命令并在电脑终端运行。"
                  : "Need unattended background scheduling or isolated multi-account windows? Copy and run the optional installer in your terminal."}
              </p>
              <div className="pp-backup-actions" style={{ flexWrap: "wrap", gap: 8 }}>
                <button
                  type="button"
                  className="pp-primary"
                  data-action="copy-companion-init"
                  onClick={() => void handleCopyCompanionInit()}>
                  {copiedCompanionCmd ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                  {copiedCompanionCmd
                    ? isZh
                      ? "已复制安装命令"
                      : "Installer Command Copied"
                    : isZh
                      ? "复制 24/7 后台伴侣安装命令"
                      : "Copy 1-Command 24/7 Companion Installer"}
                </button>
                <button type="button" disabled={checking} onClick={() => void handleCheckConnection()}>
                  <RefreshCw size={14} aria-hidden="true" />
                  {isZh ? "重新检测伴侣状态" : "Re-check Companion"}
                </button>
              </div>
            </details>
          </div>
        )}

        <div
          className="pp-backup-actions"
          style={{ flexWrap: "wrap", gap: 10, alignItems: "center", marginBottom: 10 }}>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 8, cursor: "pointer", fontWeight: 500 }}>
            <input
              type="checkbox"
              data-action="toggle-autonomous-publish"
              aria-label={
                isZh
                  ? "允许 AI 助手直接按排期自动投递（已验证渠道 0 点击）"
                  : "Allow AI assistant to auto-schedule & publish verified channels"
              }
              checked={autonomousEnabled}
              onChange={(e) => void handleToggleAutonomousMode(e.target.checked)}
            />
            <span>
              {isZh
                ? "允许 AI 助手直接按排期自动投递（已验证渠道 0 点击）"
                : "Allow AI assistant to auto-schedule & publish verified channels"}
            </span>
          </label>
          {autonomousSummary && (
            <div
              data-autonomous-summary-bar
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 8,
                alignItems: "center",
                fontVariantNumeric: "tabular-nums",
              }}>
              <span className="pp-pill-badge pp-pill-ok">
                {isZh
                  ? `待发 ${autonomousSummary.pending + autonomousSummary.running}`
                  : `Queued ${autonomousSummary.pending + autonomousSummary.running}`}
              </span>
              <span className="pp-pill-badge pp-pill-ok">
                {isZh ? `已完成 ${autonomousSummary.completed}` : `Done ${autonomousSummary.completed}`}
              </span>
              {autonomousSummary.waitingQuota > 0 && (
                <span className="pp-pill-badge pp-pill-warn">
                  {isZh ? `等限额 ${autonomousSummary.waitingQuota}` : `Quota Wait ${autonomousSummary.waitingQuota}`}
                </span>
              )}
              {autonomousSummary.pausedHuman > 0 && (
                <span className="pp-pill-badge pp-pill-warn">
                  {isZh ? `需扫码暂停 ${autonomousSummary.pausedHuman}` : `Needs Scan ${autonomousSummary.pausedHuman}`}
                </span>
              )}
              {autonomousSummary.failed > 0 && (
                <span className="pp-pill-badge pp-pill-error">
                  {isZh ? `失败 ${autonomousSummary.failed}` : `Failed ${autonomousSummary.failed}`}
                </span>
              )}
              {(autonomousSummary.pausedHuman > 0 || autonomousSummary.failed > 0) && (
                <button
                  type="button"
                  className="pp-primary"
                  data-action="heal-and-publish-autonomous-queue"
                  disabled={healingQueue || resumingQueue || retryingFailed || busyPlatformAction !== null}
                  onClick={() => void handleHealAndPublishAutonomousQueue()}>
                  <Sparkles size={14} aria-hidden="true" />
                  {healingQueue
                    ? isZh
                      ? "正在诊断并修复已登录渠道…"
                      : "Healing signed-in channels…"
                    : isZh
                      ? "一键诊断修复并发布所有已登录渠道"
                      : "Auto-heal & publish all signed-in channels"}
                </button>
              )}
              {autonomousSummary.pausedHuman > 0 && (
                <button
                  type="button"
                  data-action="resume-autonomous-queue"
                  disabled={healingQueue || resumingQueue || retryingFailed || busyPlatformAction !== null}
                  onClick={() => void handleResumeAutonomousQueue()}>
                  {resumingQueue
                    ? isZh
                      ? "正在恢复…"
                      : "Resuming…"
                    : isZh
                      ? `恢复全部暂停 (${autonomousSummary.pausedHuman})`
                      : `Resume All Paused (${autonomousSummary.pausedHuman})`}
                </button>
              )}
              {autonomousSummary.failed > 0 && (
                <button
                  type="button"
                  data-action="retry-failed-autonomous-queue"
                  disabled={healingQueue || retryingFailed || resumingQueue || busyPlatformAction !== null}
                  onClick={() => void handleRetryFailedAutonomousQueue()}>
                  {retryingFailed
                    ? isZh
                      ? "正在重新排期…"
                      : "Re-queuing…"
                    : isZh
                      ? `一键重试失败任务（${autonomousSummary.failed} 条，按 1h 错峰顺延）`
                      : `Retry Failed Jobs (${autonomousSummary.failed}, 1h Staggered)`}
                </button>
              )}
              {(autonomousSummary.completed > 0 ||
                autonomousJobs.some((j) => j.status === "completed" || j.status === "cancelled")) && (
                <button
                  type="button"
                  data-action="purge-autonomous-history"
                  disabled={
                    purgingHistory || healingQueue || retryingFailed || resumingQueue || busyPlatformAction !== null
                  }
                  onClick={() => void handlePurgeAutonomousHistory()}>
                  {purgingHistory
                    ? isZh
                      ? "正在清理历史…"
                      : "Clearing History…"
                    : isZh
                      ? "清理已完成与已取消记录"
                      : "Clear Finished & Cancelled History"}
                </button>
              )}
            </div>
          )}
        </div>

        {autonomousNotice && (
          <output
            data-autonomous-heal-banner
            className={autonomousNotice.ok ? "pp-check-ok" : "pp-check-error"}
            style={{ marginBottom: 8 }}>
            {autonomousNotice.text}
          </output>
        )}

        {/* Pause-to-Fix Auto-Resume Banner (strictly excludes publish_outcome_uncertain jobs per At-Most-Once) */}
        {(() => {
          let totalReady = 0;
          let platformNames: string[] = [];
          if (recoverableSummaryLoaded) {
            totalReady = recoverablePausedCount;
            platformNames = recoverablePlatforms.map((plat) => getPlainPlatformName(plat, isZh));
          } else {
            const safeRecoverableJobs = autonomousJobs.filter((job) => {
              if (job.status !== "paused_human_action" || isUncertainPublishJob(job)) return false;
              const acctKey = resolveAccountKeyForPlatformName(job.platform);
              const accts = accountsByKey.get(acctKey) ?? [];
              return accts.some((a) => a.state === "connected");
            });
            totalReady = safeRecoverableJobs.length;
            platformNames = [...new Set(safeRecoverableJobs.map((job) => getPlainPlatformName(job.platform, isZh)))];
          }
          if (totalReady <= 0) return null;
          const names = platformNames.join(isZh ? "、" : ", ");
          return (
            <div className="pp-recoverable-banner" data-recoverable-paused-banner>
              <span>
                {isZh
                  ? `检测到${names ? ` ${names} ` : "渠道"}已恢复登录，有 ${totalReady} 条暂停内容可立即续传。`
                  : `${names ? `${names} ` : "Channel "}session is back online — ${totalReady} paused post(s) can resume now.`}
              </span>
              <button
                type="button"
                className="pp-primary"
                data-action="auto-resume-recovered-paused"
                disabled={healingQueue || resumingQueue || busyPlatformAction !== null}
                onClick={() => void handleHealAndPublishAutonomousQueue()}>
                {healingQueue
                  ? isZh
                    ? "正在恢复续传…"
                    : "Resuming…"
                  : isZh
                    ? `一键恢复这 ${totalReady} 条`
                    : `Resume ${totalReady} Post(s)`}
              </button>
            </div>
          );
        })()}

        {/* Queue View Toggle: List vs Visual Publishing Calendar */}
        {(extStatus?.paired || autonomousJobs.length > 0) && (
          <div className="pp-subtabs" role="tablist" aria-label={isZh ? "排期展示方式" : "Schedule display mode"}>
            <button
              type="button"
              role="tab"
              data-action="queue-view-list"
              aria-selected={queueViewMode === "list"}
              onClick={() => setQueueViewMode("list")}>
              <List size={13} aria-hidden="true" style={{ display: "inline", marginRight: 5 }} />
              {isZh ? "列表与状态总览" : "Queue List"}
            </button>
            <button
              type="button"
              role="tab"
              data-action="queue-view-calendar"
              aria-selected={queueViewMode === "calendar"}
              onClick={() => setQueueViewMode("calendar")}>
              <Calendar size={13} aria-hidden="true" style={{ display: "inline", marginRight: 5 }} />
              {isZh ? "可视化发布日历" : "Visual Calendar"}
            </button>
          </div>
        )}

        {queueViewMode === "calendar" && (
          <div style={{ marginBottom: 14 }}>
            <WorkspaceCalendar
              jobs={autonomousJobs.map(
                (job): CalendarJob => ({
                  id: job.id,
                  platform: job.platform,
                  title: job.title,
                  content: job.content,
                  accountName: job.accountName,
                  groupId: job.groupId,
                  status: job.status,
                  scheduledAt: job.scheduledAt,
                  contentType: job.contentType,
                  resultUrl: job.resultUrl,
                  humanActionReason: job.humanActionReason,
                  lastError: job.lastError,
                }),
              )}
              groups={(
                (
                  accountsSnapshot as
                    | (ConnectedAccountsSnapshot & {
                        groups?: Array<{ id: string; name: string; accountCount?: number; platforms?: string[] }>;
                      })
                    | null
                )?.groups ?? []
              ).map((g) => ({
                id: g.id,
                name: g.name,
                accountCount: g.accountCount,
                platforms: g.platforms,
              }))}
              isEn={!isZh}
              loading={healingQueue || resumingQueue}
              onReschedule={handleCalendarReschedule}
              onToggleMode={handleCalendarToggleMode}
              onEditJob={(calJob) => {
                const match = autonomousJobs.find((j) => j.id === calJob.id);
                if (match) openEditJobModal(match);
              }}
              onCancelJob={handleCancelAutonomousJob}
              onRefresh={refreshAll}
              onCreateForDate={(dateIso) => {
                if (onCreateForDate) {
                  onCreateForDate(dateIso);
                } else {
                  onOpenWorkbench?.();
                }
              }}
            />
          </div>
        )}

        {autonomousSummary?.byPlatform?.some(
          (row) => row.pending + row.running + row.waitingQuota + row.pausedHuman + row.completed + row.failed > 0,
        ) && (
          <ul
            className="pp-auto-matrix"
            data-autonomous-platform-breakdown
            style={{ marginBottom: 12, fontVariantNumeric: "tabular-nums" }}>
            {autonomousSummary.byPlatform
              .filter(
                (row) =>
                  row.pending + row.running + row.waitingQuota + row.pausedHuman + row.completed + row.failed > 0,
              )
              .map((row) => {
                const queuedCount = row.pending + row.running;
                const rowAccountKey = resolveAccountKeyForPlatformName(row.platform);
                const rowAccounts = accountsByKey.get(rowAccountKey) ?? [];
                const isOnlineConnected = rowAccounts.some((a) => a.state === "connected");
                const loginHref = getPlatformLoginHref(row.platform);
                const accountSuffix = formatPlatformAccountSuffix(rowAccounts, 2);
                const ratePolicy = getPlatformRateLimitPolicy(row.platform);
                const rateHint = isZh
                  ? `每小时 1 条 · 单日上限 ${ratePolicy.safeDailyMax} 条`
                  : `1/hr · Safe cap ${ratePolicy.safeDailyMax}/day`;
                const rowBusy = busyPlatformAction !== null || healingQueue || resumingQueue || retryingFailed;
                return (
                  <li key={row.platform} data-queue-platform-row={row.platform}>
                    <div style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                      <strong>{getPlainPlatformName(row.platform, isZh)}</strong>
                      {accountSuffix && (
                        <span className="pp-account-meta" data-queue-platform-accounts={row.platform}>
                          · {accountSuffix}
                        </span>
                      )}
                      <span className="pp-account-meta" data-queue-platform-rate-limit={row.platform}>
                        ({rateHint})
                      </span>
                    </div>
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: 6,
                        alignItems: "center",
                        justifyContent: "flex-end",
                      }}>
                      {queuedCount > 0 && (
                        <span className="pp-pill-badge pp-pill-ok">
                          {isZh ? `待发 ${queuedCount}` : `Queued ${queuedCount}`}
                        </span>
                      )}
                      {row.completed > 0 && (
                        <span className="pp-pill-badge pp-pill-ok">
                          {isZh ? `已完成 ${row.completed}` : `Done ${row.completed}`}
                        </span>
                      )}
                      {row.waitingQuota > 0 && (
                        <span className="pp-pill-badge pp-pill-warn">
                          {isZh ? `等限额 ${row.waitingQuota}` : `Quota Wait ${row.waitingQuota}`}
                        </span>
                      )}
                      {row.pausedHuman > 0 && (
                        <span className="pp-pill-badge pp-pill-warn">
                          {isZh ? `需扫码暂停 ${row.pausedHuman}` : `Needs Scan ${row.pausedHuman}`}
                        </span>
                      )}
                      {row.failed > 0 && (
                        <span className="pp-pill-badge pp-pill-error">
                          {isZh ? `失败 ${row.failed}` : `Failed ${row.failed}`}
                        </span>
                      )}
                      {row.pausedHuman > 0 && isOnlineConnected && (
                        <button
                          type="button"
                          data-action="resume-platform-queue"
                          data-platform={row.platform}
                          disabled={rowBusy}
                          onClick={() => void handleResumeAutonomousQueue(row.platform)}>
                          {busyPlatformAction === `resume:${row.platform}`
                            ? isZh
                              ? "恢复中…"
                              : "Resuming…"
                            : isZh
                              ? `已登录 · 恢复 ${row.pausedHuman} 条`
                              : `Signed in · Resume ${row.pausedHuman}`}
                        </button>
                      )}
                      {row.pausedHuman > 0 && !isOnlineConnected && (
                        <>
                          <a
                            href={loginHref}
                            target="_blank"
                            rel="noreferrer"
                            className="pp-link-button"
                            data-action="open-platform-login"
                            data-platform={row.platform}>
                            {isZh ? "在 Chrome 登录" : "Sign in in Chrome"}
                            <ExternalLink size={12} aria-hidden="true" />
                          </a>
                          <button
                            type="button"
                            data-action="resume-platform-queue"
                            data-platform={row.platform}
                            disabled={rowBusy}
                            onClick={() => void handleResumeAutonomousQueue(row.platform)}>
                            {isZh ? "登录后恢复" : "Resume"}
                          </button>
                        </>
                      )}
                      {row.failed > 0 && (
                        <button
                          type="button"
                          data-action="retry-platform-failed"
                          data-platform={row.platform}
                          disabled={rowBusy}
                          onClick={() => void handleRetryFailedAutonomousQueue(row.platform)}>
                          {busyPlatformAction === `retry:${row.platform}`
                            ? isZh
                              ? "重排中…"
                              : "Retrying…"
                            : isZh
                              ? `重试 ${row.failed} 条`
                              : `Retry ${row.failed}`}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
          </ul>
        )}

        {(() => {
          const upcomingJobs = autonomousJobs.filter(
            (job) => job.status === "pending" || job.status === "running" || job.status === "waiting_quota_window",
          );
          if (upcomingJobs.length === 0) return null;
          const uniquePlatforms = [...new Set(upcomingJobs.map((job) => job.platform))];
          const activePlatformFilter =
            queuePlatformFilter !== "all" && !uniquePlatforms.includes(queuePlatformFilter)
              ? "all"
              : queuePlatformFilter;
          const queryLower = queueSearchQuery.trim().toLowerCase();
          const filteredUpcoming = upcomingJobs.filter((job) => {
            if (activePlatformFilter !== "all" && job.platform !== activePlatformFilter) return false;
            if (!queryLower) return true;
            const hay =
              `${job.title || ""} ${job.content || ""} ${getPlainPlatformName(job.platform, isZh)} ${job.accountName || ""}`.toLowerCase();
            return hay.includes(queryLower);
          });
          const cancellableInSelectedPlatform =
            activePlatformFilter !== "all"
              ? upcomingJobs.filter((job) => job.platform === activePlatformFilter && job.status !== "running").length
              : 0;
          const rowBusy = busyPlatformAction !== null || healingQueue || resumingQueue || retryingFailed;
          return (
            <details data-autonomous-upcoming-ledger style={{ marginBottom: 12 }}>
              <summary style={{ cursor: "pointer", fontWeight: 500 }}>
                {isZh
                  ? `待发与排期明细（${upcomingJobs.length} 条）· 点击筛选、编辑或取消`
                  : `Upcoming Scheduled Jobs (${upcomingJobs.length}) · Filter, Edit or Cancel`}
              </summary>
              <search
                className="pp-queue-search"
                aria-label={isZh ? "筛选待发排期队列" : "Filter upcoming scheduled jobs"}>
                <select
                  data-field="queue-filter-platform"
                  aria-label={isZh ? "按平台筛选待发任务" : "Filter upcoming jobs by platform"}
                  style={{ fontSize: 16 }}
                  value={activePlatformFilter}
                  onChange={(e) => setQueuePlatformFilter(e.target.value)}>
                  <option value="all">
                    {isZh ? `全部平台 (${upcomingJobs.length})` : `All Platforms (${upcomingJobs.length})`}
                  </option>
                  {uniquePlatforms.map((plat) => {
                    const count = upcomingJobs.filter((j) => j.platform === plat).length;
                    return (
                      <option key={plat} value={plat}>
                        {getPlainPlatformName(plat, isZh)} ({count})
                      </option>
                    );
                  })}
                </select>
                <input
                  type="search"
                  data-field="queue-filter-query"
                  aria-label={isZh ? "按标题或账号搜索待发任务" : "Search upcoming jobs by title or account"}
                  style={{ fontSize: 16 }}
                  value={queueSearchQuery}
                  onChange={(e) => setQueueSearchQuery(e.target.value)}
                  placeholder={isZh ? "搜索标题、文案或账号…" : "Search title, copy, or account…"}
                />
                {activePlatformFilter !== "all" && cancellableInSelectedPlatform > 0 && (
                  <button
                    type="button"
                    data-action="cancel-platform-queue"
                    data-platform={activePlatformFilter}
                    disabled={rowBusy}
                    onClick={() => void handleCancelPlatformQueue(activePlatformFilter, cancellableInSelectedPlatform)}>
                    {isZh
                      ? `取消该平台待发 (${cancellableInSelectedPlatform})`
                      : `Cancel Platform Queue (${cancellableInSelectedPlatform})`}
                  </button>
                )}
              </search>
              {filteredUpcoming.length === 0 ? (
                <div className="pp-connected-empty" style={{ marginTop: 8 }}>
                  <p>{isZh ? "当前筛选条件下没有匹配的待发任务。" : "No upcoming jobs match your current filters."}</p>
                  <button
                    type="button"
                    data-action="clear-queue-filters"
                    onClick={() => {
                      setQueuePlatformFilter("all");
                      setQueueSearchQuery("");
                    }}>
                    {isZh ? "清除筛选条件" : "Clear Filters"}
                  </button>
                </div>
              ) : (
                <ul className="pp-auto-matrix" style={{ marginTop: 8, fontVariantNumeric: "tabular-nums" }}>
                  {filteredUpcoming.slice(0, 60).map((job) => {
                    const schedText = job.scheduledAt ? new Date(job.scheduledAt).toLocaleString(locale) : "";
                    const isRunning = job.status === "running";
                    const badgeClass =
                      job.status === "waiting_quota_window" ? "pp-pill-badge pp-pill-warn" : "pp-pill-badge pp-pill-ok";
                    const statusLabel = isRunning
                      ? isZh
                        ? "执行中"
                        : "Running"
                      : job.status === "waiting_quota_window"
                        ? isZh
                          ? "等限额"
                          : "Quota Wait"
                        : isZh
                          ? "待发"
                          : "Queued";
                    return (
                      <li key={job.id} data-upcoming-job-id={job.id}>
                        <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                            <strong>{getPlainPlatformName(job.platform, isZh)}</strong>
                            <span className={badgeClass}>{statusLabel}</span>
                            {job.firstComment?.trim() && (
                              <span className="pp-pill-badge pp-pill-ok" data-first-comment-badge>
                                {isZh ? "首评 CTA" : "1st Comment"}
                              </span>
                            )}
                            {job.groupId && (
                              <span className="pp-pill-badge pp-pill-ok" data-group-badge>
                                {(
                                  (
                                    accountsSnapshot as
                                      | (ConnectedAccountsSnapshot & {
                                          groups?: Array<{ id: string; name: string }>;
                                        })
                                      | null
                                  )?.groups ?? []
                                ).find((g) => g.id === job.groupId)?.name ?? (isZh ? "品牌分组" : "Brand Group")}
                              </span>
                            )}
                            {Boolean(
                              job.settings && (job.settings.evergreen || job.settings.evergreenCooldownDays),
                            ) && (
                              <span className="pp-pill-badge pp-pill-warn" data-evergreen-badge>
                                {isZh ? "常青防重" : "Evergreen"}
                              </span>
                            )}
                            <span style={{ fontWeight: 500 }}>{job.title || (isZh ? "未命名内容" : "Untitled")}</span>
                          </div>
                          <small className="pp-muted">
                            {job.accountName ? `${job.accountName} · ` : ""}
                            {schedText ? `${isZh ? "计划时间" : "Scheduled"}: ${schedText}` : ""}
                          </small>
                        </div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                          <button
                            type="button"
                            data-action="edit-single-job"
                            disabled={rowBusy || isRunning}
                            onClick={() => openEditJobModal(job)}>
                            {isZh ? "编辑" : "Edit"}
                          </button>
                          <button
                            type="button"
                            data-action="cancel-single-job"
                            disabled={rowBusy || isRunning}
                            onClick={() => void handleCancelAutonomousJob(job.id)}>
                            {isZh ? "取消" : "Cancel"}
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </details>
          );
        })()}

        {(() => {
          const exceptionJobs = autonomousJobs.filter(
            (job) => job.status === "failed" || job.status === "paused_human_action",
          );
          if (exceptionJobs.length === 0) return null;
          return (
            <details data-autonomous-exception-ledger style={{ marginBottom: 12 }}>
              <summary style={{ cursor: "pointer", fontWeight: 500 }}>
                {isZh
                  ? `失败与暂停任务明细（${exceptionJobs.length} 条）· 点击查看原因并逐条处理`
                  : `Failed & Paused Jobs (${exceptionJobs.length}) · Inspect & Fix Individually`}
              </summary>
              <ul className="pp-auto-matrix" style={{ marginTop: 8, fontVariantNumeric: "tabular-nums" }}>
                {exceptionJobs.slice(0, 40).map((job) => {
                  const rowBusy = busyPlatformAction !== null || healingQueue || resumingQueue || retryingFailed;
                  const schedText = job.scheduledAt ? new Date(job.scheduledAt).toLocaleString(locale) : "";
                  return (
                    <li key={job.id} data-exception-job-id={job.id}>
                      <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                          <strong>{getPlainPlatformName(job.platform, isZh)}</strong>
                          <span
                            className={
                              job.status === "failed" ? "pp-pill-badge pp-pill-error" : "pp-pill-badge pp-pill-warn"
                            }>
                            {job.status === "failed"
                              ? isZh
                                ? "发送失败"
                                : "Failed"
                              : isZh
                                ? "等待人工登录"
                                : "Needs Login"}
                          </span>
                          <span style={{ fontWeight: 500 }}>{job.title || (isZh ? "未命名内容" : "Untitled")}</span>
                        </div>
                        <small className="pp-muted">
                          {humanizeExceptionReason(job, isZh)}
                          {schedText ? ` · ${isZh ? "计划时间" : "Scheduled"}: ${schedText}` : ""}
                        </small>
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                        <button
                          type="button"
                          data-action="edit-single-job"
                          disabled={rowBusy}
                          onClick={() => openEditJobModal(job)}>
                          {isZh ? "编辑" : "Edit"}
                        </button>
                        <button
                          type="button"
                          data-action="retry-single-job"
                          disabled={rowBusy}
                          onClick={() => void handleRetryFailedAutonomousQueue(job.platform, job.id)}>
                          {isZh ? "立即重试" : "Retry Now"}
                        </button>
                        <button
                          type="button"
                          data-action="cancel-single-job"
                          disabled={rowBusy}
                          onClick={() => void handleCancelAutonomousJob(job.id)}>
                          {isZh ? "跳过" : "Skip"}
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </details>
          );
        })()}

        <ul className="pp-auto-matrix" style={{ marginBottom: 12 }}>
          <li>
            <strong>{isZh ? "官方直连自动发稿（免扫码）" : "Direct Official Auto-Publish (No QR Scan)"}</strong>
            <span className="pp-pill-badge pp-pill-ok">{isZh ? "全自动" : "Autonomous"}</span>
            <small>
              {isZh
                ? "已认证微信公众号及可选海外渠道可在下方「开发者高级模式」绑定后免扫码直发。"
                : "Certified WeChat Official Accounts and supported global channels can be linked under Developer Advanced Mode."}
            </small>
          </li>
          <li>
            <strong>{isZh ? "浏览器自动排期（登录有效即自动发）" : "Browser Auto-Schedule (Hands-Free)"}</strong>
            <span className="pp-pill-badge pp-pill-ok">{isZh ? "自动错峰" : "Auto-Drip"}</span>
            <small>
              {isZh
                ? "抖音、小红书、B站、视频号、快手、YouTube 自动排队错峰发出，到点无需手动重复操作。"
                : "Douyin, RedNote, Bilibili, WeChat Channels, Kuaishou, and YouTube queue and publish automatically while signed in."}
            </small>
          </li>
          <li>
            <strong>{isZh ? "安全暂停与人工确认" : "Safe Pause & Human Confirmation"}</strong>
            <span className="pp-pill-badge pp-pill-warn">{isZh ? "安全暂停" : "Safe Pause"}</span>
            <small>
              {isZh
                ? "仅在平台会话过期、扫码/短信/滑块验证、或个人未认证公众号发稿确认时自动暂停并通知你，绝不绕过平台安全校验。"
                : "Automatically pauses and notifies you only for expired sessions, QR/SMS/verification checks, or uncertified WeChat personal accounts."}
            </small>
          </li>
        </ul>
        <section
          aria-labelledby="pp-pending-drafts-heading"
          data-pending-drafts-section
          style={{ marginTop: 14, paddingTop: 12, borderTop: "1px solid var(--line)" }}>
          <h3 id="pp-pending-drafts-heading" style={{ margin: "0 0 4px", fontSize: 14, fontWeight: 600 }}>
            {isZh
              ? `待人工确认的智能体草稿（${pendingDrafts.length} 条）`
              : `Agent Drafts Awaiting Review (${pendingDrafts.length})`}
          </h3>
          <p className="pp-muted" style={{ margin: "0 0 10px", fontSize: 12 }}>
            {isZh
              ? "以下为常规待审阅草稿（并非登录过期或验证码拦截），可直接进入编辑器确认投递或一键删除。"
              : "Normal drafts waiting for your review (not login or CAPTCHA pauses). Open to confirm delivery or dismiss in one click."}
          </p>
          {pendingDrafts.length === 0 ? (
            <div className="pp-backup-actions" style={{ flexWrap: "wrap", gap: 8 }}>
              <span className="pp-muted">
                {isZh ? "当前队列暂无待确认稿件。" : "No drafts waiting in your review queue yet."}
              </span>
              {onOpenWorkbench && (
                <button
                  type="button"
                  data-variant="secondary"
                  data-action="open-studio-manual"
                  onClick={onOpenWorkbench}>
                  {isZh ? "进入创作与预览台手动起稿 →" : "Open Studio Editor Manually →"}
                </button>
              )}
            </div>
          ) : (
            <ul className="pp-auto-matrix">
              {pendingDrafts.map((item) => {
                const draftTitle = item.title || (isZh ? "无标题草稿" : "Untitled draft");
                const isDeleting = deletingDraftId === item.id;
                return (
                  <li key={item.id} data-pending-draft-id={item.id}>
                    <strong>{draftTitle}</strong>
                    <span className="pp-pill-badge pp-pill-ok">
                      {isZh ? `${item.platforms.length} 个目标渠道` : `${item.platforms.length} channels`}
                    </span>
                    <small>
                      {item.scheduledPublishTime && Number.isFinite(item.scheduledPublishTime)
                        ? `${isZh ? "排期" : "Scheduled"}: ${new Date(item.scheduledPublishTime).toLocaleString(locale)} · `
                        : ""}
                      {new Date(item.updatedAt).toLocaleString(locale)} · {item.content.slice(0, 60)}
                    </small>
                    <div
                      style={{
                        gridColumn: "1 / -1",
                        display: "flex",
                        flexWrap: "wrap",
                        gap: 8,
                        alignItems: "center",
                        marginTop: 4,
                      }}>
                      {onOpenDraft && (
                        <button
                          type="button"
                          data-variant="secondary"
                          style={{ minHeight: 44 }}
                          onClick={() => onOpenDraft(item)}>
                          {isZh ? "审阅预览并确认投递 →" : "Review & Confirm →"}
                        </button>
                      )}
                      <button
                        type="button"
                        data-variant="secondary"
                        data-action="delete-pending-draft"
                        data-draft-id={item.id}
                        disabled={isDeleting}
                        aria-label={isZh ? `删除草稿：${draftTitle}` : `Delete draft: ${draftTitle}`}
                        style={{ minHeight: 44, display: "inline-flex", alignItems: "center", gap: 6 }}
                        onClick={() => void handleDeletePendingDraft(item)}>
                        <Trash2 size={14} aria-hidden="true" />
                        <span>{isDeleting ? (isZh ? "删除中…" : "Deleting…") : isZh ? "删除" : "Delete"}</span>
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        {auditList.length > 0 && (
          <details style={{ marginTop: 8 }}>
            <summary>
              {isZh ? `最近智能体协同记录（${auditList.length} 条）` : `Recent Agent Activity (${auditList.length})`}
            </summary>
            <ul className="pp-auto-matrix" style={{ marginTop: 8 }}>
              {auditList.map((entry) => (
                <li key={`${entry.id}-${entry.at}`}>
                  <strong>{entry.action}</strong>
                  <span className={`pp-pill-badge ${entry.ok ? "pp-pill-ok" : "pp-pill-error"}`}>
                    {entry.ok ? "OK" : "ERROR"}
                  </span>
                  <small>
                    {new Date(entry.at).toLocaleString(locale)} · {entry.summary}
                  </small>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>

      {/* Native <dialog> for editing an autonomous scheduled queue job */}
      <dialog
        ref={editJobDialogRef}
        className="pp-dialog"
        data-dialog="edit-autonomous-job"
        aria-labelledby="pp-edit-job-title"
        onClose={() => setEditingJob(null)}>
        {editingJob && (
          <form noValidate onSubmit={(e) => void handleSubmitEditJob(e)}>
            <div className="pp-dialog-head">
              <div>
                <h2 id="pp-edit-job-title">
                  {isZh
                    ? `编辑排期任务 · ${getPlainPlatformName(editingJob.platform, isZh)}`
                    : `Edit Scheduled Job · ${getPlainPlatformName(editingJob.platform, isZh)}`}
                </h2>
                <p>
                  {isZh
                    ? "修改标题、文案、话题或排期时间后，后台调度器会按最新内容与时间自动投递。"
                    : "Update title, copy, tags, or schedule time. The background scheduler will deliver the updated job automatically."}
                </p>
              </div>
              <button
                type="button"
                aria-label={isZh ? "关闭弹窗" : "Close dialog"}
                onClick={() => editJobDialogRef.current?.close()}>
                <X size={16} aria-hidden="true" />
              </button>
            </div>
            <div className="pp-dialog-body pp-settings-fields">
              <div className="pp-field">
                <label htmlFor="pp-edit-job-title-input">{isZh ? "标题" : "Title"}</label>
                <input
                  ref={editTitleInputRef}
                  id="pp-edit-job-title-input"
                  type="text"
                  data-field="edit-job-title"
                  style={{ fontSize: 16 }}
                  value={editTitle}
                  aria-invalid={Boolean(editErrors.title)}
                  aria-describedby={editErrors.title ? "pp-edit-job-title-error" : undefined}
                  onBlur={() => {
                    setEditTouched((prev) => ({ ...prev, title: true }));
                    const nextErr = validateEditJobFields(editTitle, editScheduledAt);
                    setEditErrors((prev) => ({ ...prev, title: nextErr.title }));
                  }}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setEditTitle(nextVal);
                    if (editTouched.title && nextVal.trim()) {
                      setEditErrors((prev) => ({ ...prev, title: undefined }));
                    }
                  }}
                />
                {editErrors.title && (
                  <p id="pp-edit-job-title-error" className="pp-field-error" role="alert">
                    {editErrors.title}
                  </p>
                )}
              </div>

              <div className="pp-field">
                <label htmlFor="pp-edit-job-content-input">{isZh ? "正文 / 简介" : "Body / Description"}</label>
                <textarea
                  id="pp-edit-job-content-input"
                  rows={4}
                  data-field="edit-job-content"
                  style={{ fontSize: 16 }}
                  value={editContent}
                  onChange={(e) => setEditContent(e.target.value)}
                />
              </div>

              <div className="pp-field">
                <label htmlFor="pp-edit-job-tags-input">
                  {isZh ? "话题标签（逗号分隔）" : "Tags (comma-separated)"}
                </label>
                <input
                  id="pp-edit-job-tags-input"
                  name="tags"
                  type="text"
                  data-field="edit-job-tags"
                  style={{ fontSize: 16 }}
                  value={editTags}
                  onChange={(e) => setEditTags(e.target.value)}
                  placeholder={
                    isZh ? "例如：AI工具, 跨境运营, 内容增长" : "e.g. AI tools, creator workflow, publishing"
                  }
                />
              </div>

              <div className="pp-field">
                <label htmlFor="pp-edit-job-first-comment-input">
                  {isZh ? "自动首评 CTA（可选 · 外链放评论区防降权）" : "Auto First-Comment CTA (Optional)"}
                </label>
                <textarea
                  id="pp-edit-job-first-comment-input"
                  name="firstComment"
                  rows={2}
                  maxLength={1000}
                  data-field="edit-job-first-comment"
                  style={{ fontSize: 16 }}
                  value={editFirstComment}
                  onChange={(e) => setEditFirstComment(e.target.value)}
                  placeholder={
                    isZh
                      ? "主帖发布后自动追加的第一条评论（留空则不发首评）"
                      : "Posted automatically as the first comment after publishing (leave blank to disable)"
                  }
                />
              </div>

              <div className="pp-field">
                <label htmlFor="pp-edit-job-scheduled-input">{isZh ? "计划发布时间" : "Scheduled Publish Time"}</label>
                <input
                  ref={editScheduledInputRef}
                  id="pp-edit-job-scheduled-input"
                  type="datetime-local"
                  data-field="edit-job-scheduled-at"
                  style={{ fontSize: 16 }}
                  value={editScheduledAt}
                  aria-invalid={Boolean(editErrors.scheduledAt)}
                  aria-describedby={editErrors.scheduledAt ? "pp-edit-job-scheduled-error" : undefined}
                  onBlur={() => {
                    setEditTouched((prev) => ({ ...prev, scheduledAt: true }));
                    const nextErr = validateEditJobFields(editTitle, editScheduledAt);
                    setEditErrors((prev) => ({ ...prev, scheduledAt: nextErr.scheduledAt }));
                  }}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setEditScheduledAt(nextVal);
                    if (editTouched.scheduledAt && (!nextVal.trim() || Number.isFinite(new Date(nextVal).getTime()))) {
                      setEditErrors((prev) => ({ ...prev, scheduledAt: undefined }));
                    }
                  }}
                />
                {editErrors.scheduledAt && (
                  <p id="pp-edit-job-scheduled-error" className="pp-field-error" role="alert">
                    {editErrors.scheduledAt}
                  </p>
                )}
              </div>

              {(() => {
                const key = resolveAccountKeyForPlatformName(editingJob.platform);
                const candidates = accountsByKey.get(key) ?? [];
                if (candidates.length < 2) return null;
                return (
                  <div className="pp-field">
                    <label htmlFor="pp-edit-job-account-select">{isZh ? "目标发布账号" : "Target Account"}</label>
                    <select
                      id="pp-edit-job-account-select"
                      data-field="edit-job-account"
                      style={{ fontSize: 16 }}
                      value={editAccountId}
                      onChange={(e) => setEditAccountId(e.target.value)}>
                      <option value="">{isZh ? "使用该平台默认账号" : "Use platform default account"}</option>
                      {candidates.map((acct) => (
                        <option key={acct.id} value={acct.id}>
                          {acct.username} ({acct.profileLabel})
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })()}

              {editErrors.form && (
                <p className="pp-check-error" role="alert">
                  {editErrors.form}
                </p>
              )}
            </div>
            <div className="pp-dialog-foot">
              <button type="button" onClick={() => editJobDialogRef.current?.close()}>
                {isZh ? "取消" : "Cancel"}
              </button>
              <button
                type="submit"
                className="pp-primary"
                disabled={savingJobEdit}
                data-action="confirm-edit-autonomous-job">
                {savingJobEdit ? (isZh ? "正在保存…" : "Saving…") : isZh ? "保存排期修改" : "Save Job Changes"}
              </button>
            </div>
          </form>
        )}
      </dialog>

      {/* Panel 3: Unified Cloud Managed Account (Passwordless RFC 8628 Login + Knowledge Vault) */}
      <div className="pp-panel pp-settings-panel" data-panel="console-martech-bridge">
        <h2>
          <Cloud size={16} aria-hidden="true" />
          <span>
            {isZh
              ? "云端托管工作台与统一 AI 算力（PaibaoWork / PulseAgent）"
              : "Cloud Managed Workspace & Hosted AI (PulseAgent / PaibaoWork)"}
          </span>
        </h2>
        <p className="pp-muted">
          {cloudSession
            ? isZh
              ? `已连接云端工作台：${cloudProfile?.tenantName || cloudSession.tenantName || cloudSession.origin} · 云端 AI 改写、封面生成与企业知识库已自动开通。`
              : `Connected to ${cloudProfile?.tenantName || cloudSession.tenantName || cloudSession.origin} — hosted AI rewriting, covers, and Knowledge Vault are active.`
            : isZh
              ? "当前处于本地开源免费模式（自带 API 密钥永久 $0）。想免配密钥直接享受云端 AI 多平台改写、高点击封面生成与企业知识库联动？一键免密连接云端工作台即可升级。"
              : "Currently in free Community Local mode ($0 forever with your own keys). Sign in with one click for hosted multi-channel AI rewriting, AI covers, and Knowledge Vault."}
        </p>

        <div className="pp-settings-fields">
          <div className="pp-field">
            <label htmlFor="pp-console-brand-select">{isZh ? "选择云端工作台区域" : "Cloud Workspace Region"}</label>
            <select
              id="pp-console-brand-select"
              data-field="console-brand"
              style={{ fontSize: 16 }}
              value={consoleBrand}
              onChange={(e) => void handleBrandChange(e.target.value as ConsoleBrandPreference)}>
              <option value="auto">
                {isZh
                  ? "自动跟随语言（中文 → console.paibaowork.com / EN → console.pulseagent.io）"
                  : "Auto by language (EN → console.pulseagent.io / ZH → console.paibaowork.com)"}
              </option>
              <option value="paibaowork">PaibaoWork · console.paibaowork.com</option>
              <option value="pulseagent">PulseAgent · console.pulseagent.io</option>
            </select>
          </div>

          {cloudSession ? (
            <div className="pp-backup-actions" style={{ flexWrap: "wrap", gap: 8 }}>
              <span className="pp-pill-badge pp-pill-ok">
                {isZh
                  ? `云端 AI 剩余额度：$${(cloudProfile?.quota?.remainingUsd ?? 0).toFixed(2)}`
                  : `Cloud AI Balance: $${(cloudProfile?.quota?.remainingUsd ?? 0).toFixed(2)}`}
              </span>
              <a
                className="pp-primary"
                href={cloudProfile?.upgradeUrl || catalog.upgradeUrl}
                target="_blank"
                rel="noopener noreferrer">
                {isZh ? "充值算力 / 升级套餐 ↗" : "Top Up / Upgrade Plan ↗"}
              </a>
              <button type="button" onClick={() => void handleDisconnectCloud()}>
                <LogOut size={14} aria-hidden="true" />
                {isZh ? "退出云端账号" : "Sign Out"}
              </button>
            </div>
          ) : (
            <div className="pp-backup-actions" style={{ flexWrap: "wrap", gap: 8 }}>
              <button
                type="button"
                data-variant="secondary"
                data-action="cloud-device-login"
                onClick={() => void handleStartCloudDeviceLogin()}>
                <Sparkles size={14} aria-hidden="true" />
                {isZh ? "一键免密连接云端工作台" : "Connect Cloud Workspace (1-Click)"}
              </button>
              <a
                href={resolveConsoleSuiteUrl({ preferredBrand: consoleBrand, lang: locale, surface: "social" })}
                target="_blank"
                rel="noopener noreferrer">
                <Globe size={14} aria-hidden="true" />
                {isZh ? "打开云端社媒矩阵 (/social) ↗" : "Open Cloud Social Matrix ↗"}
              </a>
              <a
                href={resolveConsoleSuiteUrl({ preferredBrand: consoleBrand, lang: locale, surface: "geo-operator" })}
                target="_blank"
                rel="noopener noreferrer">
                {isZh ? "打开 GEO 内容运营官 ↗" : "Open GEO Content Operator ↗"}
              </a>
            </div>
          )}

          {deviceAuthPending && (
            <output className="pp-check-ok" data-device-auth-pending>
              {isZh
                ? `请在刚刚打开的浏览器页面确认 8 位核对码「${deviceAuthPending.userCode}」，确认后此处将自动完成连接。`
                : `Approve verification code "${deviceAuthPending.userCode}" in the opened console tab — connection will complete automatically.`}
            </output>
          )}
        </div>

        {cloudSession && (
          <form
            onSubmit={(e) => void handlePullCloudKnowledge(e)}
            className="pp-settings-fields"
            style={{ marginTop: 10 }}>
            <label className="pp-field">
              {isZh ? "从企业知识库一键检索主题生成多平台母稿" : "Generate Master Draft from Cloud Knowledge Vault"}
              <input
                type="text"
                data-field="console-kb-query"
                placeholder={
                  isZh
                    ? "例如：核心产品优势、客户真实案例、买家采购避坑清单"
                    : "e.g. product differentiators, customer proof, buyer FAQ"
                }
                style={{ fontSize: 16 }}
                value={kbQuery}
                onChange={(e) => setKbQuery(e.target.value)}
              />
            </label>
            <div className="pp-backup-actions">
              <button type="submit" disabled={pullingKb} data-action="pull-console-kb">
                {pullingKb
                  ? isZh
                    ? "正在生成知识库母稿…"
                    : "Pulling Vault…"
                  : isZh
                    ? "拉取企业知识库素材入队列"
                    : "Pull Knowledge Vault into Queue"}
              </button>
              {cloudNotice?.drafted && onOpenWorkbench && (
                <button type="button" className="pp-primary" onClick={onOpenWorkbench}>
                  {isZh ? "去创作台预览分发 →" : "Review Draft in Studio →"}
                </button>
              )}
            </div>
          </form>
        )}

        {cloudNotice && (
          <output className={cloudNotice.ok ? "pp-check-ok" : "pp-check-error"}>{cloudNotice.text}</output>
        )}
      </div>

      {/* Developer Advanced Mode: Official Direct Connectors */}
      <details className="pp-panel pp-settings-panel" data-panel="developer-advanced-mode" open>
        <summary style={{ cursor: "pointer", fontWeight: 600 }}>
          {isZh
            ? "开发者高级模式：公众号 / 海外平台官方直连接口（普通用户无需设置）"
            : "Developer Advanced Mode: Official Direct Connectors (Optional)"}
        </summary>
        <p className="pp-muted" style={{ marginTop: 8 }}>
          {isZh
            ? "普通用户只需在浏览器登录账号即可使用全部功能；仅当你希望为已认证公众号或海外账号绑定官方密钥实现免扫码直发时，再展开配置。"
            : "Most users do not need anything here — signing in through your browser works out of the box. Configure official platform credentials below only for direct background publishing."}
        </p>

        {/* Panel 3b: Official WeChat Account Direct Connector */}
        <div className="pp-panel pp-settings-panel" data-panel="wechat-official-api" style={{ marginTop: 12 }}>
          <div className="pp-agent-hero-head">
            <h2>
              <Globe size={16} aria-hidden="true" />
              <span>{isZh ? "微信公众号官方直连（免扫码自动发表）" : "WeChat Official Account Direct Publish"}</span>
            </h2>
            <span
              className={`pp-pill-badge ${wechatConfig?.configured && wechatConfig.verified ? "pp-pill-ok" : "pp-pill-warn"}`}>
              {wechatConfig?.configured
                ? wechatConfig.verified
                  ? isZh
                    ? `已验证 · ${wechatConfig.appIdMasked || "已绑定"}`
                    : `Verified · ${wechatConfig.appIdMasked || "Connected"}`
                  : isZh
                    ? "已保存 · 待配白名单 IP"
                    : "Saved · Whitelist IP Needed"
                : isZh
                  ? "未配置（当前走浏览器草稿）"
                  : "Not Configured"}
            </span>
          </div>
          <p className="pp-muted">
            {isZh
              ? "填入公众号 AppID 与 AppSecret 后，文章将通过云端固定出口 IP 加密直连微信官方接口：支持同时绑定多个公众号，已认证订阅号/服务号支持 0 扫码自动发表，个人未认证号自动降级至草稿箱。密钥全程加密存储，保存后永不回显。"
              : "Connect one or more WeChat Official Accounts via AppID and AppSecret through our fixed-IP cloud gateway. Certified accounts support zero-QR auto-publish; uncertified accounts automatically fall back to drafts. Secrets are encrypted at rest and never echoed back."}
          </p>
          {Array.isArray(wechatConfig?.accounts) && wechatConfig.accounts.length > 0 && (
            <ul className="pp-auto-matrix" style={{ marginBottom: 12 }} data-wechat-mp-account-list>
              {wechatConfig.accounts.map((wx) => (
                <li key={wx.id}>
                  <div style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                    <span className={`pp-dot ${wx.lastError ? "pp-dot-warn" : "pp-dot-ok"}`} aria-hidden="true" />
                    <strong>{wx.label}</strong>
                    {wx.appIdMasked && <span className="pp-account-meta">{wx.appIdMasked}</span>}
                  </div>
                  <button type="button" disabled={savingWechat} onClick={() => void handleDeleteWeChatMpConfig(wx.id)}>
                    {isZh ? "解绑" : "Disconnect"}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form onSubmit={(e) => void handleSaveWeChatMpConfig(e)} className="pp-settings-fields">
            <div className="pp-field">
              <label htmlFor="pp-wechat-mp-label">
                {isZh ? "公众号名称 / 备注（多号区分用，可选）" : "Official Account Name / Label (Optional)"}
              </label>
              <input
                id="pp-wechat-mp-label"
                type="text"
                data-field="wechat-mp-label"
                style={{ fontSize: 16 }}
                value={wechatLabel}
                onChange={(e) => setWechatLabel(e.target.value)}
                placeholder={isZh ? "例如：沐言 AI 主号" : "e.g. Main Official Account"}
              />
            </div>
            <div className="pp-field">
              <label htmlFor="pp-wechat-mp-appid">{isZh ? "公众号 AppID" : "WeChat AppID"}</label>
              <input
                id="pp-wechat-mp-appid"
                type="text"
                data-field="wechat-mp-appid"
                style={{ fontSize: 16 }}
                value={wechatAppId}
                onChange={(e) => setWechatAppId(e.target.value)}
                placeholder={wechatConfig?.appIdMasked || "wx1234567890abcdef"}
              />
            </div>
            <div className="pp-field">
              <label htmlFor="pp-wechat-mp-secret">
                {isZh ? "公众号 AppSecret（加密保存，不回显）" : "WeChat AppSecret (Encrypted, Never Echoed)"}
              </label>
              <input
                id="pp-wechat-mp-secret"
                type="password"
                autoComplete="current-password"
                data-field="wechat-mp-secret"
                style={{ fontSize: 16 }}
                value={wechatAppSecret}
                onChange={(e) => setWechatAppSecret(e.target.value)}
                placeholder={wechatConfig?.configured ? "••••••••••••••••" : "Enter AppSecret"}
              />
            </div>
            <label className="pp-field">
              {isZh ? "账号认证类型" : "Account Verification Type"}
              <select
                data-field="wechat-mp-account-type"
                style={{ fontSize: 16 }}
                value={wechatAccountType}
                onChange={(e) =>
                  setWechatAccountType(e.target.value as "service" | "subscription_verified" | "subscription_personal")
                }>
                <option value="subscription_verified">
                  {isZh ? "已认证订阅号（支持免扫码发表）" : "Certified Subscription Account (Auto-Publish)"}
                </option>
                <option value="service">
                  {isZh ? "已认证服务号（支持免扫码发表）" : "Certified Service Account (Auto-Publish)"}
                </option>
                <option value="subscription_personal">
                  {isZh ? "个人未认证订阅号（仅草稿箱）" : "Personal Uncertified Account (Draft Only)"}
                </option>
              </select>
            </label>
            <label className="pp-field">
              {isZh ? "默认投递模式" : "Default Publish Mode"}
              <select
                data-field="wechat-mp-publish-mode"
                style={{ fontSize: 16 }}
                value={wechatPublishMode}
                onChange={(e) => setWechatPublishMode(e.target.value as "freepublish" | "draft_only")}>
                <option value="freepublish">
                  {isZh
                    ? "直达草稿箱并自动发表（免扫码，不占群发次数）"
                    : "Draft + Auto-Publish (Zero-QR Free Publish)"}
                </option>
                <option value="draft_only">
                  {isZh ? "仅写入公众号草稿箱（由人工群发确认）" : "Save to WeChat Draft Box Only"}
                </option>
              </select>
            </label>
            <div className="pp-backup-actions" style={{ flexWrap: "wrap", gap: 8 }}>
              <button type="submit" className="pp-primary" data-action="save-wechat-mp-config" disabled={savingWechat}>
                {savingWechat
                  ? isZh
                    ? "正在加密保存并校验…"
                    : "Saving & Verifying…"
                  : isZh
                    ? "加密保存并校验连接"
                    : "Save & Verify Connection"}
              </button>
              {wechatConfig?.configured && (
                <button
                  type="button"
                  data-action="delete-wechat-mp-config"
                  disabled={savingWechat}
                  onClick={() => void handleDeleteWeChatMpConfig()}>
                  {isZh ? "解绑公众号 API" : "Disconnect WeChat API"}
                </button>
              )}
            </div>
            {wechatNotice && (
              <output className={wechatNotice.ok ? "pp-check-ok" : "pp-check-error"} data-wechat-mp-notice>
                {wechatNotice.text}
              </output>
            )}
          </form>
        </div>

        {/* Panel 3c: Global Official API Hybrid Connectors (8 Platforms with Seamless Browser Fallback) */}
        <div className="pp-panel pp-settings-panel" data-panel="global-official-apis">
          <div className="pp-agent-hero-head">
            <h2>
              <Globe size={16} aria-hidden="true" />
              <span>
                {isZh ? "海外官方 API 混合直连（8 大平台）" : "Global Official API Hybrid Connectors (8 Platforms)"}
              </span>
            </h2>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span className={`pp-pill-badge ${officialApiConfig?.configured ? "pp-pill-ok" : "pp-pill-warn"}`}>
                {officialApiConfig?.configured
                  ? isZh
                    ? `已配置 ${officialApiConfig.connectors?.length ?? 0} 个`
                    : `${officialApiConfig.connectors?.length ?? 0} Configured`
                  : isZh
                    ? "未配置（默认走本地浏览器）"
                    : "Browser Mode (Default)"}
              </span>
              <button
                type="button"
                data-action="check-official-api-health"
                disabled={checkingOfficialHealth}
                onClick={() => void handleCheckOfficialApiHealth()}>
                <RefreshCw size={12} aria-hidden="true" />
                {checkingOfficialHealth ? (isZh ? "检测中…" : "Checking…") : isZh ? "检测授权健康" : "Check Health"}
              </button>
            </div>
          </div>
          <p className="pp-muted">
            {isZh
              ? "支持 YouTube、LinkedIn、X、TikTok、Instagram、Threads、Pinterest 与 Facebook Pages 官方直连；若遇到配额耗尽、权限受限或媒体限制，调度器将自动无损回退至本地已登录 Chrome 完成投递。所有凭据仅存于本机且保存后永不回显。"
              : "Connect official authorization credentials for YouTube, LinkedIn, X, TikTok, Instagram, Threads, Pinterest, or Facebook Pages. Whenever quotas, permissions, or media tiers block delivery, PostPilot seamlessly falls back to your signed-in local Chrome with zero retry loss. Credentials stay local and are never echoed back."}
          </p>
          {Array.isArray(officialApiConfig?.connectors) && officialApiConfig.connectors.length > 0 && (
            <ul className="pp-auto-matrix" style={{ marginBottom: 12 }} data-official-api-list>
              {officialApiConfig.connectors.map((conn) => {
                const health = officialHealthMap[conn.id] ?? officialHealthMap[conn.provider];
                const needsReauth = Boolean(health?.needsReauth || health?.status === "needs_reauth" || conn.lastError);
                const expiringSoon = health?.status === "expiring_soon";
                return (
                  <li key={conn.id}>
                    <div style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                      <span
                        className={`pp-dot ${needsReauth ? "pp-dot-error" : expiringSoon ? "pp-dot-warn" : "pp-dot-ok"}`}
                        aria-hidden="true"
                      />
                      <strong>{conn.label}</strong>
                      <span className="pp-account-meta">{conn.provider.toUpperCase()}</span>
                      {conn.tokenMasked && <span className="pp-account-meta">{conn.tokenMasked}</span>}
                      {health && (
                        <span
                          className={`pp-pill-badge ${needsReauth ? "pp-pill-error" : expiringSoon ? "pp-pill-warn" : "pp-pill-ok"}`}>
                          {needsReauth
                            ? isZh
                              ? "需重新授权"
                              : "Needs Re-auth"
                            : expiringSoon
                              ? isZh
                                ? "即将过期"
                                : "Expiring Soon"
                              : isZh
                                ? "授权健康"
                                : "Healthy"}
                        </span>
                      )}
                      {conn.fallbackToBrowser && (
                        <span className="pp-pill-badge pp-pill-ok">{isZh ? "自动回退浏览器" : "Browser Fallback"}</span>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={savingOfficialApi}
                      onClick={() => void handleDeleteOfficialApiConfig(conn.id)}>
                      {isZh ? "解绑" : "Disconnect"}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <details data-official-api-form-disclosure>
            <summary style={{ cursor: "pointer", fontWeight: 500 }}>
              {isZh ? "添加或更新官方 API 连接器" : "Add or Update Official API Connector"}
            </summary>
            <form
              noValidate
              onSubmit={(e) => void handleSaveOfficialApiConfig(e)}
              className="pp-settings-fields"
              style={{ marginTop: 10 }}>
              <div className="pp-field">
                <label htmlFor="pp-official-api-provider">{isZh ? "目标平台" : "Platform Provider"}</label>
                <select
                  id="pp-official-api-provider"
                  name="provider"
                  data-field="official-api-provider"
                  style={{ fontSize: 16 }}
                  value={officialProvider}
                  onChange={(e) => {
                    const nextProv = e.target.value as OfficialApiProviderId;
                    setOfficialProvider(nextProv);
                    setOfficialExtraId("");
                    setOfficialErrors({});
                  }}>
                  <option value="youtube">YouTube Data API v3</option>
                  <option value="linkedin">LinkedIn Posts API v2</option>
                  <option value="x">X API v2</option>
                  <option value="tiktok">TikTok Content Posting API v2</option>
                  <option value="instagram">Instagram Graph API</option>
                  <option value="threads">Threads Official API</option>
                  <option value="pinterest">Pinterest API v5</option>
                  <option value="facebook">Facebook Pages Graph API</option>
                </select>
              </div>
              <div className="pp-field">
                <label htmlFor="pp-official-api-label">
                  {isZh ? "连接器备注名称（可选）" : "Connector Label (Optional)"}
                </label>
                <input
                  id="pp-official-api-label"
                  name="label"
                  type="text"
                  data-field="official-api-label"
                  style={{ fontSize: 16 }}
                  value={officialLabel}
                  onChange={(e) => setOfficialLabel(e.target.value)}
                  placeholder={isZh ? "例如：YouTube 主频道" : "e.g. Main YouTube Channel"}
                />
              </div>
              <div className="pp-field">
                <label htmlFor="pp-official-api-access-token">
                  {isZh ? "Access Token（仅存本机，不回显）" : "Access Token (Local Only, Never Echoed)"}
                </label>
                <input
                  ref={officialTokenInputRef}
                  id="pp-official-api-access-token"
                  name="accessToken"
                  type="password"
                  className="pp-secret-input"
                  autoComplete="new-password"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  data-field="official-api-access-token"
                  style={{ fontSize: 16 }}
                  value={officialAccessToken}
                  aria-invalid={Boolean(officialErrors.token)}
                  aria-describedby={officialErrors.token ? "pp-official-api-token-error" : undefined}
                  onBlur={() => {
                    setOfficialTouched((prev) => ({ ...prev, token: true }));
                    const nextErr = validateOfficialApiFields(
                      officialProvider,
                      officialAccessToken,
                      officialRefreshToken,
                      officialClientId,
                      officialAuthorUrn,
                    );
                    setOfficialErrors((prev) => ({ ...prev, token: nextErr.token }));
                  }}
                  onChange={(e) => {
                    const val = e.target.value;
                    setOfficialAccessToken(val);
                    if (officialTouched.token && (val.trim() || officialRefreshToken.trim())) {
                      setOfficialErrors((prev) => ({ ...prev, token: undefined }));
                    }
                  }}
                  placeholder="OAuth 2.0 Access Token"
                />
                {officialErrors.token && (
                  <p id="pp-official-api-token-error" className="pp-field-error" role="alert">
                    {officialErrors.token}
                  </p>
                )}
              </div>
              <div className="pp-field">
                <label htmlFor="pp-official-api-refresh-token">
                  {isZh ? "Refresh Token（可选 · 自动续期）" : "Refresh Token (Optional · Auto-Refresh)"}
                </label>
                <input
                  id="pp-official-api-refresh-token"
                  name="refreshToken"
                  type="text"
                  className="pp-secret-input"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  data-field="official-api-refresh-token"
                  style={{ fontSize: 16 }}
                  value={officialRefreshToken}
                  onChange={(e) => {
                    const val = e.target.value;
                    setOfficialRefreshToken(val);
                    if (officialTouched.token && (val.trim() || officialAccessToken.trim())) {
                      setOfficialErrors((prev) => ({ ...prev, token: undefined }));
                    }
                  }}
                  placeholder="OAuth 2.0 Refresh Token"
                />
              </div>
              <div className="pp-field">
                <label htmlFor="pp-official-api-client-id">
                  {isZh ? "OAuth Client ID（配合 Refresh Token 续期）" : "OAuth Client ID (For Refresh Token)"}
                </label>
                <input
                  ref={officialClientIdInputRef}
                  id="pp-official-api-client-id"
                  name="clientId"
                  type="text"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  data-field="official-api-client-id"
                  style={{ fontSize: 16 }}
                  value={officialClientId}
                  aria-invalid={Boolean(officialErrors.refreshPair)}
                  aria-describedby={officialErrors.refreshPair ? "pp-official-api-client-error" : undefined}
                  onBlur={() => {
                    setOfficialTouched((prev) => ({ ...prev, refreshPair: true }));
                    const nextErr = validateOfficialApiFields(
                      officialProvider,
                      officialAccessToken,
                      officialRefreshToken,
                      officialClientId,
                      officialAuthorUrn,
                    );
                    setOfficialErrors((prev) => ({ ...prev, refreshPair: nextErr.refreshPair }));
                  }}
                  onChange={(e) => {
                    const val = e.target.value;
                    setOfficialClientId(val);
                    if (officialTouched.refreshPair && (val.trim() || !officialRefreshToken.trim())) {
                      setOfficialErrors((prev) => ({ ...prev, refreshPair: undefined }));
                    }
                  }}
                  placeholder="Client ID"
                />
                {officialErrors.refreshPair && (
                  <p id="pp-official-api-client-error" className="pp-field-error" role="alert">
                    {officialErrors.refreshPair}
                  </p>
                )}
              </div>
              <div className="pp-field">
                <label htmlFor="pp-official-api-client-secret">
                  {isZh ? "OAuth Client Secret（可选）" : "OAuth Client Secret (Optional)"}
                </label>
                <input
                  id="pp-official-api-client-secret"
                  name="clientSecret"
                  type="text"
                  className="pp-secret-input"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  data-field="official-api-client-secret"
                  style={{ fontSize: 16 }}
                  value={officialClientSecret}
                  onChange={(e) => setOfficialClientSecret(e.target.value)}
                  placeholder="Client Secret"
                />
              </div>
              {officialProvider === "linkedin" && (
                <div className="pp-field">
                  <label htmlFor="pp-official-api-author-urn">
                    {isZh ? "LinkedIn 作者 URN（留空则自动识别）" : "LinkedIn Author URN (Auto-detected if blank)"}
                  </label>
                  <input
                    ref={officialAuthorUrnInputRef}
                    id="pp-official-api-author-urn"
                    name="authorUrn"
                    type="text"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    data-field="official-api-author-urn"
                    style={{ fontSize: 16 }}
                    value={officialAuthorUrn}
                    aria-invalid={Boolean(officialErrors.authorUrn)}
                    aria-describedby={officialErrors.authorUrn ? "pp-official-api-urn-error" : undefined}
                    onBlur={() => {
                      setOfficialTouched((prev) => ({ ...prev, authorUrn: true }));
                      const nextErr = validateOfficialApiFields(
                        officialProvider,
                        officialAccessToken,
                        officialRefreshToken,
                        officialClientId,
                        officialAuthorUrn,
                      );
                      setOfficialErrors((prev) => ({ ...prev, authorUrn: nextErr.authorUrn }));
                    }}
                    onChange={(e) => {
                      const val = e.target.value;
                      setOfficialAuthorUrn(val);
                      if (officialTouched.authorUrn && (!val.trim() || val.trim().startsWith("urn:li:"))) {
                        setOfficialErrors((prev) => ({ ...prev, authorUrn: undefined }));
                      }
                    }}
                    placeholder="urn:li:person:..."
                  />
                  {officialErrors.authorUrn && (
                    <p id="pp-official-api-urn-error" className="pp-field-error" role="alert">
                      {officialErrors.authorUrn}
                    </p>
                  )}
                </div>
              )}
              {officialProvider === "youtube" && (
                <div className="pp-field">
                  <label htmlFor="pp-official-api-privacy">
                    {isZh ? "YouTube 默认可见性" : "YouTube Default Visibility"}
                  </label>
                  <select
                    id="pp-official-api-privacy"
                    name="privacyStatus"
                    data-field="official-api-privacy"
                    style={{ fontSize: 16 }}
                    value={officialPrivacy}
                    onChange={(e) => setOfficialPrivacy(e.target.value as "public" | "unlisted" | "private")}>
                    <option value="public">{isZh ? "公开（Public）" : "Public"}</option>
                    <option value="unlisted">{isZh ? "不公开列出（Unlisted）" : "Unlisted"}</option>
                    <option value="private">{isZh ? "私享（Private）" : "Private"}</option>
                  </select>
                </div>
              )}
              {(officialProvider === "facebook" ||
                officialProvider === "instagram" ||
                officialProvider === "threads" ||
                officialProvider === "pinterest" ||
                officialProvider === "tiktok") && (
                <div className="pp-field">
                  <label htmlFor="pp-official-api-extra-id">
                    {officialProvider === "facebook"
                      ? isZh
                        ? "Facebook 公共主页 ID（Page ID）"
                        : "Facebook Page ID"
                      : officialProvider === "instagram"
                        ? isZh
                          ? "Instagram 专业账号 ID（可选）"
                          : "Instagram Business Account ID (Optional)"
                        : officialProvider === "threads"
                          ? isZh
                            ? "Threads 用户 ID（可选）"
                            : "Threads User ID (Optional)"
                          : officialProvider === "pinterest"
                            ? isZh
                              ? "默认画板 ID（Board ID，可选）"
                              : "Default Board ID (Optional)"
                            : isZh
                              ? "TikTok Open ID（可选）"
                              : "TikTok Open ID (Optional)"}
                  </label>
                  <input
                    id="pp-official-api-extra-id"
                    name="extraPlatformId"
                    type="text"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    data-field="official-api-extra-id"
                    style={{ fontSize: 16 }}
                    value={officialExtraId}
                    onChange={(e) => setOfficialExtraId(e.target.value)}
                    placeholder={
                      officialProvider === "facebook"
                        ? "1029384756..."
                        : officialProvider === "pinterest"
                          ? isZh
                            ? "留空则自动拉取默认画板"
                            : "Auto-selects default board if blank"
                          : isZh
                            ? "留空自动识别"
                            : "Auto-detected if blank"
                    }
                  />
                </div>
              )}
              <label className="pp-auto" htmlFor="pp-official-api-fallback">
                <input
                  id="pp-official-api-fallback"
                  type="checkbox"
                  name="fallbackToBrowser"
                  data-field="official-api-fallback"
                  aria-label={
                    isZh
                      ? "API 配额耗尽或受限时自动无损回退至本地浏览器发布（推荐）"
                      : "Automatically fall back to signed-in Chrome when API quota/tier blocks (Recommended)"
                  }
                  checked={officialFallback}
                  onChange={(e) => setOfficialFallback(e.target.checked)}
                />
                {isZh
                  ? "API 配额耗尽或受限时自动无损回退至本地浏览器发布（推荐）"
                  : "Automatically fall back to signed-in Chrome when API quota/tier blocks (Recommended)"}
              </label>
              {officialErrors.form && (
                <p className="pp-check-error" role="alert">
                  {officialErrors.form}
                </p>
              )}
              <div className="pp-backup-actions" style={{ flexWrap: "wrap", gap: 8 }}>
                <button
                  type="submit"
                  className="pp-primary"
                  data-action="save-official-api-config"
                  disabled={savingOfficialApi}>
                  {savingOfficialApi
                    ? isZh
                      ? "正在保存并校验…"
                      : "Saving & Verifying…"
                    : isZh
                      ? "保存并验证官方 API"
                      : "Save & Verify Official API"}
                </button>
              </div>
              {officialNotice && (
                <output className={officialNotice.ok ? "pp-check-ok" : "pp-check-error"} data-official-api-notice>
                  {officialNotice.text}
                </output>
              )}
            </form>
          </details>
        </div>

        {/* Panel 3d: Hybrid Cloud Control & 24/7 Static Residential IP Container */}
        <details className="pp-panel pp-settings-panel" data-panel="hybrid-cloud-residential" style={{ marginTop: 12 }}>
          <summary style={{ cursor: "pointer", fontWeight: 600 }}>
            <span>{isZh ? "云端混合排期与 24/7 静态住宅 IP 容器" : "Hybrid Cloud Control & 24/7 Static IP"}</span>{" "}
            <span
              className={`pp-pill-badge ${
                cloudRunnerStatus?.configured && cloudRunnerStatus.running
                  ? "pp-pill-ok"
                  : cloudRunnerStatus?.configured
                    ? "pp-pill-warn"
                    : "pp-pill-warn"
              }`}>
              {cloudRunnerStatus?.configured
                ? cloudRunnerStatus.running
                  ? isZh
                    ? `已配对 · 运行中${cloudRunnerStatus.apiKeyMasked ? ` (${cloudRunnerStatus.apiKeyMasked})` : ""}`
                    : `Paired · Running${cloudRunnerStatus.apiKeyMasked ? ` (${cloudRunnerStatus.apiKeyMasked})` : ""}`
                  : isZh
                    ? "已配对 · 已暂停"
                    : "Paired · Paused"
                : isZh
                  ? "未配对（可选 24/7 托管）"
                  : "Not Paired (Optional 24/7)"}
            </span>
          </summary>

          <p className="pp-muted" style={{ marginTop: 10 }}>
            {isZh
              ? "按渠道自动选择三层执行通道：官方直连优先、电脑开机免费走本机浏览器，合盖离线时自动由 24/7 云端静态住宅 IP 接管排期。"
              : "Routes each channel across 3 tiers: Cloud OAuth A first, free Local Browser B while online, and 24/7 Cloud Static IP C failover while asleep."}
          </p>

          <ul className="pp-auto-matrix" style={{ marginBottom: 12 }} data-hybrid-tier-status>
            <li>
              <div style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                <span
                  className={`pp-dot ${officialApiConfig?.configured || wechatConfig?.configured ? "pp-dot-ok" : "pp-dot-warn"}`}
                  aria-hidden="true"
                />
                <strong>{isZh ? "通道 A · 云端官方直连（Cloud OAuth A）" : "Tier A · Cloud OAuth A"}</strong>
              </div>
              <span className="pp-account-meta">
                {officialApiConfig?.configured || wechatConfig?.configured
                  ? isZh
                    ? `已接入 ${(officialApiConfig?.connectors?.length ?? 0) + (wechatConfig?.configured ? 1 : 0)} 个官方渠道（LinkedIn 强制安全直连）`
                    : `${(officialApiConfig?.connectors?.length ?? 0) + (wechatConfig?.configured ? 1 : 0)} connected (LinkedIn always protected)`
                  : isZh
                    ? "可按需在上方开启"
                    : "Optional above"}
              </span>
            </li>
            <li>
              <div style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                <span className={`pp-dot ${extStatus?.paired ? "pp-dot-ok" : "pp-dot-warn"}`} aria-hidden="true" />
                <strong>{isZh ? "通道 B · 本机浏览器（Local Browser B）" : "Tier B · Local Browser B"}</strong>
              </div>
              <span className="pp-account-meta">
                {extStatus?.paired
                  ? isZh
                    ? "本机在线 · 免费执行"
                    : "Online · Free execution"
                  : isZh
                    ? "待连接本机排期服务"
                    : "Standby"}
              </span>
            </li>
            <li>
              <div style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                <span
                  className={`pp-dot ${cloudResidentialSlots.some((s) => s.status === "active") ? "pp-dot-ok" : "pp-dot-warn"}`}
                  aria-hidden="true"
                />
                <strong>
                  {isZh ? "通道 C · 24/7 云端静态住宅 IP（24/7 Cloud Static IP C）" : "Tier C · 24/7 Cloud Static IP C"}
                </strong>
              </div>
              <span className="pp-account-meta">
                {cloudResidentialSlots.length > 0
                  ? isZh
                    ? `已开通 ${cloudResidentialSlots.filter((s) => s.status === "active").length}/${cloudResidentialSlots.length} 个住宅 IP 槽位`
                    : `${cloudResidentialSlots.filter((s) => s.status === "active").length}/${cloudResidentialSlots.length} active slot(s)`
                  : cloudRunnerStatus?.configured
                    ? isZh
                      ? "已配对 · 暂无开通槽位"
                      : "Paired · 0 slots provisioned"
                    : isZh
                      ? "未配对 · 支持小红书/视频号/抖音/B站/Reddit/X 外链"
                      : "Not paired · CN 6, Reddit, Substack & X links"}
              </span>
            </li>
          </ul>

          <h3 id="pp-hybrid-cloud-pair-heading" style={{ fontSize: 14, fontWeight: 600, marginBottom: 6 }}>
            {isZh ? "一键配对云端混合控制中心（cast.pulseagent.io）" : "1-Click Pair with cast.pulseagent.io"}
          </h3>

          <form
            aria-labelledby="pp-hybrid-cloud-pair-heading"
            noValidate
            onSubmit={(e) => void handleSaveCloudRunnerPairing(e)}
            className="pp-settings-fields">
            <div className="pp-field">
              <label htmlFor="pp-cloud-runner-origin">{isZh ? "云端控制中心地址" : "Cloud Control URL"}</label>
              <input
                id="pp-cloud-runner-origin"
                name="cloudOrigin"
                type="url"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                data-field="cloud-runner-origin"
                style={{ fontSize: 16 }}
                value={cloudPairOrigin}
                onChange={(e) => setCloudPairOrigin(e.target.value)}
                placeholder={DEFAULT_HYBRID_CLOUD_ORIGIN}
              />
            </div>
            <div className="pp-field">
              <label htmlFor="pp-cloud-runner-api-key">
                {isZh
                  ? "云端配对密钥（掩码输入，仅存本机不回显）"
                  : "Cloud Pairing Key (Masked, Local Only, Never Echoed)"}
              </label>
              <span id="pp-cloud-runner-key-hint" className="pp-muted" style={{ fontSize: 12 }}>
                {cloudRunnerStatus?.apiKeyMasked
                  ? isZh
                    ? `当前已保存：${cloudRunnerStatus.apiKeyMasked}；粘贴新密钥即可覆盖更新。`
                    : `Saved key: ${cloudRunnerStatus.apiKeyMasked}. Paste a new key to rotate.`
                  : isZh
                    ? "在 cast.pulseagent.io 控制台生成后粘贴于此。"
                    : "Generate a workspace key in cast.pulseagent.io and paste it here."}
              </span>
              <input
                ref={cloudPairKeyInputRef}
                id="pp-cloud-runner-api-key"
                name="cloudApiKey"
                type="text"
                className="pp-secret-input"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                data-field="cloud-runner-api-key"
                style={{ fontSize: 16 }}
                value={cloudPairKeyInput}
                aria-invalid={Boolean(cloudPairKeyError)}
                aria-describedby={
                  cloudPairKeyError ? "pp-cloud-runner-key-hint pp-cloud-runner-key-error" : "pp-cloud-runner-key-hint"
                }
                onBlur={() => {
                  if (cloudPairKeyTouched && !cloudPairKeyInput.trim()) {
                    setCloudPairKeyError(isZh ? "请先粘贴云端配对密钥。" : "Enter your cloud pairing key.");
                  }
                }}
                onChange={(e) => {
                  const val = e.target.value;
                  setCloudPairKeyInput(val);
                  setCloudPairKeyTouched(true);
                  if (val.trim()) setCloudPairKeyError("");
                }}
                placeholder={cloudRunnerStatus?.configured ? "••••••••••••••••" : "Paste workspace pairing key"}
              />
              {cloudPairKeyError && (
                <p id="pp-cloud-runner-key-error" className="pp-field-error" role="alert">
                  {cloudPairKeyError}
                </p>
              )}
            </div>
            <div className="pp-backup-actions" style={{ flexWrap: "wrap", gap: 8 }}>
              <button
                type="submit"
                className="pp-primary"
                data-action="save-cloud-runner-pairing"
                disabled={savingCloudRunner}>
                {savingCloudRunner
                  ? isZh
                    ? "正在配对并启动…"
                    : "Pairing…"
                  : isZh
                    ? "一键配对并启动协同"
                    : "Pair & Start Sync"}
              </button>
              {cloudRunnerStatus?.configured && (
                <button
                  type="button"
                  data-action="toggle-cloud-runner-daemon"
                  disabled={savingCloudRunner}
                  onClick={() => void handleToggleCloudRunnerDaemon(!cloudRunnerStatus.running)}>
                  {cloudRunnerStatus.running
                    ? isZh
                      ? "暂停云端同步"
                      : "Pause Sync"
                    : isZh
                      ? "启动云端同步"
                      : "Start Sync"}
                </button>
              )}
              <button
                type="button"
                data-action="refresh-cloud-residential-slots"
                disabled={loadingCloudSlots}
                onClick={() => void handleRefreshCloudResidentialSlots()}>
                <RefreshCw size={12} aria-hidden="true" />
                {loadingCloudSlots ? (isZh ? "刷新中…" : "Refreshing…") : isZh ? "刷新住宅 IP 槽位" : "Refresh Slots"}
              </button>
              {cloudRunnerStatus?.configured && (
                <button
                  type="button"
                  data-action="unpair-cloud-runner"
                  disabled={savingCloudRunner}
                  onClick={() => void handleUnpairCloudRunner()}>
                  {isZh ? "解绑" : "Unpair"}
                </button>
              )}
              <a
                href={cloudPairOrigin.startsWith("https://") ? cloudPairOrigin : DEFAULT_HYBRID_CLOUD_ORIGIN}
                target="_blank"
                rel="noopener noreferrer"
                data-action="open-hybrid-cloud-console">
                <ExternalLink size={12} aria-hidden="true" />
                {isZh ? "管理 24/7 静态住宅 IP 槽位 ↗" : "Manage 24/7 Static IP Slots ↗"}
              </a>
            </div>
            {cloudRunnerNotice && (
              <output className={cloudRunnerNotice.ok ? "pp-check-ok" : "pp-check-error"} data-cloud-runner-notice>
                {cloudRunnerNotice.text}
              </output>
            )}
          </form>

          {cloudResidentialSlots.length > 0 && (
            <ul className="pp-auto-matrix" style={{ marginTop: 12 }} data-cloud-residential-slots>
              {cloudResidentialSlots.map((slot) => (
                <li key={slot.id}>
                  <div style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                    <span
                      className={`pp-dot ${slot.sessionStatus === "connected" ? "pp-dot-ok" : "pp-dot-warn"}`}
                      aria-hidden="true"
                    />
                    <strong>{slot.accountLabel || slot.channel}</strong>
                    <span className="pp-account-meta">{slot.channel}</span>
                    <span className="pp-account-meta">{slot.region.toUpperCase()}</span>
                    {slot.exitIpObserved && <span className="pp-account-meta">{slot.exitIpObserved}</span>}
                  </div>
                  <span
                    className={`pp-pill-badge ${slot.sessionStatus === "connected" ? "pp-pill-ok" : "pp-pill-warn"}`}>
                    {slot.sessionStatus === "connected"
                      ? isZh
                        ? "已连线 24/7"
                        : "Connected 24/7"
                      : slot.sessionStatus === "qr_pending"
                        ? isZh
                          ? "待扫码"
                          : "QR Pending"
                        : slot.sessionStatus === "needs_reauth"
                          ? isZh
                            ? "需重登"
                            : "Needs Re-auth"
                          : isZh
                            ? "待绑定"
                            : "Unpaired"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </details>
      </details>

      {/* Panel 4: Open-Core Local Free vs Cloud Managed Plans (Dynamic Single-Source Catalog) */}
      <div className="pp-panel pp-settings-panel" data-panel="commercial-tiers">
        <h2>
          <Sparkles size={16} aria-hidden="true" />
          <span>{isZh ? "开源本地版 vs 云端托管版方案" : "Community Local vs Cloud Managed Plans"}</span>
        </h2>
        <ul className="pp-auto-matrix">
          {catalog.tiers.map((tier) => (
            <li key={tier.id}>
              <strong>
                {tier.name} · {tier.priceLabel}
                {tier.yearlyLabel ? ` (${tier.yearlyLabel})` : ""}
              </strong>
              <span className="pp-pill-badge pp-pill-ok">{tier.badge}</span>
              <small>{tier.summary}</small>
              <ul className="pp-tier-highlights">
                {tier.highlights.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              {tier.id !== "community_local" && (
                <a href={tier.ctaUrl} target="_blank" rel="noopener noreferrer">
                  {tier.ctaLabel} ↗
                </a>
              )}
            </li>
          ))}
          <li>
            <strong>
              {catalog.foundersPass.name} · {catalog.foundersPass.priceLabel}
            </strong>
            <span className="pp-pill-badge pp-pill-ok">{catalog.foundersPass.topupPackLabel}</span>
            <small>{catalog.foundersPass.summary}</small>
            <a href={catalog.foundersPass.ctaUrl} target="_blank" rel="noopener noreferrer">
              {catalog.foundersPass.ctaLabel} ↗
            </a>
          </li>
        </ul>
      </div>

      {/* Panel 5: Channel Compatibility Feedback / Request New Platform */}
      <div className="pp-panel pp-settings-panel">
        <h2>
          <MessageSquarePlus size={16} aria-hidden="true" />
          <span>{isZh ? "渠道适配反馈与新平台许愿" : "Request a Channel or Report an Issue"}</span>
        </h2>
        <p className="pp-muted">
          {isZh
            ? "如果某个平台页面改版导致填表异常，或希望优先支持新的海内外发布渠道，欢迎在此提交反馈。"
            : "Let us know if a platform composer changed or if you want us to prioritize a new publishing channel."}
        </p>
        <form onSubmit={(e) => void handleSubmitVoc(e)} className="pp-settings-fields">
          <div className="pp-field">
            <label htmlFor="pp-voc-category">{isZh ? "反馈类型" : "Category"}</label>
            <select
              id="pp-voc-category"
              style={{ fontSize: 16 }}
              value={vocCategory}
              onChange={(e) => setVocCategory(e.target.value)}>
              <option value="bug">{isZh ? "平台页面改版 / 适配异常" : "Platform Compatibility Issue"}</option>
              <option value="new_platform">{isZh ? "许愿新增发布渠道" : "Request New Channel"}</option>
              <option value="feature">{isZh ? "产品体验建议" : "Product Suggestion"}</option>
            </select>
          </div>
          <div className="pp-field">
            <label htmlFor="pp-voc-platform">{isZh ? "涉及渠道名称" : "Platform Name"}</label>
            <input
              id="pp-voc-platform"
              type="text"
              style={{ fontSize: 16 }}
              value={vocPlatform}
              onChange={(e) => setVocPlatform(e.target.value)}
              placeholder={isZh ? "微信视频号 / 小红书 / YouTube / Threads" : "YouTube / X / LinkedIn / Threads"}
            />
          </div>
          <div className="pp-field">
            <label htmlFor="pp-voc-message">{isZh ? "具体情况描述" : "Details"}</label>
            <textarea
              id="pp-voc-message"
              rows={3}
              style={{ fontSize: 16 }}
              value={vocMessage}
              onChange={(e) => setVocMessage(e.target.value)}
              placeholder={
                isZh
                  ? "例如：微信视频号封面设置按钮位置有变化，或希望新增 Threads 原生排期"
                  : "Describe what changed or which platform you need next"
              }
            />
          </div>
          <div className="pp-backup-actions">
            <button type="submit" data-variant="secondary" disabled={sendingVoc}>
              {sendingVoc ? (isZh ? "正在提交…" : "Submitting…") : isZh ? "提交反馈" : "Submit Feedback"}
            </button>
          </div>
          {vocMsg && <output className={vocMsg.ok ? "pp-check-ok" : "pp-check-error"}>{vocMsg.text}</output>}
        </form>
      </div>
    </section>
  );
}
