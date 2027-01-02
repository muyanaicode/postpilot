import {
  AlertCircle,
  BookmarkPlus,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  FileText,
  FolderOpen,
  Globe,
  Inbox,
  Pencil,
  Plus,
  RefreshCw,
  Rss,
  Send,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getLocale } from "~postpilot/i18n";
import "./workspace-autosync.css";

export interface WorkspaceAutoSyncProps {
  isEn?: boolean;
  bridgeRequest: <T = unknown>(path: string, init?: { method?: string; body?: unknown }) => Promise<T>;
  availablePlatforms?: Array<{ key: string; label: string }>;
  onCountChange?: (pendingCount: number) => void;
}

type InboundSourceKind =
  | "wechat_moments"
  | "wechat_filehelper"
  | "wechat_favorite"
  | "wecom_moments"
  | "wechat_mp"
  | "rss_feed"
  | "youtube_rss"
  | "substack_rss"
  | "bluesky"
  | "threads_api"
  | "browser_passive"
  | "webhook_push"
  | "local_folder";

type InboundDeliveryMode = "inbox_review" | "grace_auto" | "tag_triggered";
type SyncLane = "impromptu_fast" | "optimal_slot" | "digest_material" | "draft_only";
type SyncInboxItemStatus =
  | "pending_review"
  | "grace_waiting"
  | "queued"
  | "digested"
  | "rejected"
  | "cancelled"
  | "suppressed";

interface PreparedTargetDispatch {
  platform: string;
  lane: SyncLane;
  title: string;
  content: string;
  tags: string[];
  complianceVerdict: "pass" | "warn" | "block";
  complianceFindings: string[];
  recommendedMode: "publish" | "draft_first" | "digest_material";
  scheduledAt?: string;
  blockedReason?: string;
  selected: boolean;
}

interface SyncInboxItem {
  id: string;
  canonicalId: string;
  ruleId: string;
  ruleName: string;
  status: SyncInboxItemStatus;
  originPlatform: string;
  sourceKind: InboundSourceKind;
  createdAt: string;
  capturedAt: string;
  graceReleaseAt?: string;
  title: string;
  content: string;
  cleanContent: string;
  verbatim: boolean;
  privacyVerdict: "allow" | "block";
  privacyReasons: string[];
  targets: PreparedTargetDispatch[];
}

interface SyncRule {
  id: string;
  name: string;
  enabled: boolean;
  sourceKind: InboundSourceKind;
  targetPlatforms: string[];
  deliveryMode: InboundDeliveryMode;
  triggerTags: string[];
  stripTriggerTags: boolean;
  verbatimTags: string[];
  verbatimDefault: boolean;
  graceWindowMinutes: number;
  minGapMinutes: number;
  digestPlatforms: string[];
  draftOnlyPlatforms: string[];
  excludeKeywords: string[];
  allowMediaPassThrough: boolean;
}

interface InboundSourceState {
  sourceKind: InboundSourceKind;
  sourceKey: string;
  enabled: boolean;
  lastSuccessAt?: string;
  lastError?: string;
  itemsCaptured: number;
}

interface InboundAuditEntry {
  id: string;
  at: string;
  action:
    | "captured"
    | "suppressed_echo"
    | "blocked_privacy"
    | "ignored_no_tag"
    | "approved"
    | "grace_released"
    | "digested"
    | "rejected"
    | "cancelled"
    | "source_deleted_cancel";
  sourceKind: InboundSourceKind;
  originPlatform: string;
  summary: string;
}

interface InboundSyncStats {
  captured: number;
  suppressedEcho: number;
  blockedPrivacy: number;
  ignoredNoTag: number;
  dispatched: number;
  digested: number;
  cancelled: number;
}

interface InboundSyncSnapshot {
  globalEnabled: boolean;
  passiveBrowserCaptureEnabled: boolean;
  rules: SyncRule[];
  inbox: SyncInboxItem[];
  sourceStates: Record<string, InboundSourceState>;
  audit: InboundAuditEntry[];
  stats: InboundSyncStats;
  shortcutEndpoint?: string;
}

interface RuleFormState {
  id?: string;
  name: string;
  sourceKind: InboundSourceKind;
  deliveryMode: InboundDeliveryMode;
  triggerTag: string;
  verbatimTag: string;
  targetPlatforms: string[];
  digestPlatforms: string[];
  enabled: boolean;
}

interface ConfirmDialogState {
  kind: "reject_inbox" | "delete_rule";
  id: string;
  label: string;
}

const DEFAULT_PLATFORMS_ZH: Array<{ key: string; label: string }> = [
  { key: "DYNAMIC_REDNOTE", label: "小红书" },
  { key: "DYNAMIC_WEIBO", label: "微博" },
  { key: "DYNAMIC_ZHIHU", label: "知乎" },
  { key: "DYNAMIC_X", label: "X" },
  { key: "DYNAMIC_THREADS", label: "Threads" },
  { key: "DYNAMIC_LINKEDIN", label: "LinkedIn" },
  { key: "ARTICLE_WEIXIN", label: "微信公众号" },
  { key: "DYNAMIC_DOUYIN", label: "抖音" },
];

const DEFAULT_PLATFORMS_EN: Array<{ key: string; label: string }> = [
  { key: "DYNAMIC_REDNOTE", label: "RedNote" },
  { key: "DYNAMIC_WEIBO", label: "Weibo" },
  { key: "DYNAMIC_ZHIHU", label: "Zhihu" },
  { key: "DYNAMIC_X", label: "X" },
  { key: "DYNAMIC_THREADS", label: "Threads" },
  { key: "DYNAMIC_LINKEDIN", label: "LinkedIn" },
  { key: "ARTICLE_WEIXIN", label: "WeChat MP" },
  { key: "DYNAMIC_DOUYIN", label: "Douyin" },
];

const SOURCE_OPTIONS: Array<{ kind: InboundSourceKind; zh: string; en: string }> = [
  { kind: "wechat_moments", zh: "微信朋友圈", en: "WeChat Moments" },
  { kind: "wechat_filehelper", zh: "微信文件助手", en: "WeChat FileHelper" },
  { kind: "wecom_moments", zh: "企微朋友圈", en: "WeCom Moments" },
  { kind: "wechat_mp", zh: "公众号", en: "WeChat Official Account" },
  { kind: "rss_feed", zh: "订阅源", en: "Content Feed" },
  { kind: "youtube_rss", zh: "YouTube 频道", en: "YouTube Channel" },
  { kind: "substack_rss", zh: "Substack 专栏", en: "Substack" },
  { kind: "webhook_push", zh: "手机快捷指令", en: "iPhone Shortcut" },
  { kind: "browser_passive", zh: "网页发帖", en: "Web Publish" },
  { kind: "local_folder", zh: "本地笔记", en: "Local Notes" },
];

const SWITCH_PROPS = { switch: "" } as Record<string, string>;
const DEFAULT_SHORTCUT_ENDPOINT = "/v1/ingest/capture";

const FEED_SOURCE_KINDS: ReadonlySet<InboundSourceKind> = new Set([
  "rss_feed",
  "youtube_rss",
  "substack_rss",
  "wechat_mp",
  "bluesky",
  "threads_api",
]);

const QUICK_CAPTURE_SUCCESS_OUTCOMES = new Set(["enqueued_inbox", "scheduled_grace", "dispatched_immediately"]);

interface QuickCaptureOutcomeResponse {
  outcome?: string;
  reason?: string;
}

function localizeReasonSegmentZh(segment: string): string {
  const s = segment.trim();
  if (!s) return "";

  const visMatch = s.match(/Fail-closed privacy gate:\s*visibility\s+"([^"]+)"\s+is not public\.?/i);
  if (visMatch) {
    const vis = visMatch[1].toLowerCase();
    if (vis === "private") return "可见范围为「仅自己可见」，已按隐私规则拦截";
    if (vis === "group_restricted") return "可见范围为「分组可见」，已按隐私规则拦截";
    if (vis === "unknown") return "未能确认内容为公开可见，已默认拦截保护隐私";
    return "非公开内容，已按隐私保护规则拦截";
  }

  if (/Blocked PII:\s*detected raw Chinese mobile phone number/i.test(s)) {
    return "检测到未脱敏手机号，已自动拦截保护隐私";
  }

  if (/Blocked secret material:\s*matched\s+.+?\s+pattern/i.test(s)) {
    return "检测到疑似密钥或登录口令，已自动拦截防泄露";
  }

  const kwMatch = s.match(/Blocked by excludeKeyword:\s*"([^"]+)"\.?/i);
  if (kwMatch) {
    return `命中排除关键词「${kwMatch[1]}」，已自动拦截`;
  }

  const echoMatch = s.match(/Suppressed echo\s*\(([^)]+)\)\.?/i);
  if (echoMatch) {
    const code = echoMatch[1].trim().toLowerCase();
    if (code === "max_hop_exceeded") return "已拦截二次转发回声，防止多平台无限循环发布";
    if (code === "echo_native_work_id_match") return "已拦截同原帖编号的回声内容，避免重复发布";
    if (code === "echo_source_hash_match") return "已拦截正文一致的重复内容，避免重复发布";
    if (code === "echo_variant_hash_match") return "已拦截改写版本回流内容，避免跨平台循环发布";
    if (code === "echo_media_hash_match") return "已拦截相同图片或视频素材的回声，避免重复发布";
    return "已自动拦截重复回声内容，避免多平台重复发布";
  }

  if (s === "max_hop_exceeded") return "已拦截二次转发回声，防止多平台无限循环发布";
  if (s === "echo_native_work_id_match") return "已拦截同原帖编号的回声内容，避免重复发布";
  if (s === "echo_source_hash_match") return "已拦截正文一致的重复内容，避免重复发布";
  if (s === "echo_variant_hash_match") return "已拦截改写版本回流内容，避免跨平台循环发布";
  if (s === "echo_media_hash_match") return "已拦截相同图片或视频素材的回声，避免重复发布";

  const noTagMatch = s.match(/Ignored post without required trigger tags\s*\(([^)]*)\)\.?/i);
  if (noTagMatch) {
    return noTagMatch[1].trim()
      ? `未包含触发暗号（${noTagMatch[1].trim()}），已自动忽略`
      : "未包含触发暗号，已自动忽略";
  }

  if (/Post did not contain any required trigger tag/i.test(s)) {
    return "正文未包含触发暗号，已自动忽略";
  }

  if (/Inbound auto-sync is globally disabled/i.test(s)) {
    return "自动同步总开关当前未开启";
  }

  if (/No enabled sync rule matches sourceKind/i.test(s)) {
    return "当前来源暂无已启用的同步规则";
  }

  const capturedMatch = s.match(/^Captured via "([^"]+)"\s*\(([^,]+),\s*(\d+)\s*targets?\)\.?$/i);
  if (capturedMatch) {
    const [, ruleName, rawMode, count] = capturedMatch;
    const modeLabel =
      rawMode.trim() === "grace_auto"
        ? "15 分钟冷静期自动发"
        : rawMode.trim() === "tag_triggered"
          ? "带暗号触发"
          : "先放收件箱确认";
    return `已通过规则「${ruleName}」整理待同步内容（${modeLabel}，${count} 个目标平台）`;
  }

  const dispatchedMatch = s.match(/^Dispatched\s+(\d+)\s+target\(s\)(\s*\+\s*digested into\s+\S+)?\.?$/i);
  if (dispatchedMatch) {
    const count = dispatchedMatch[1];
    const hasDigest = Boolean(dispatchedMatch[2]);
    return hasDigest ? `已安排同步到 ${count} 个平台，并同步沉淀到素材库` : `已安排同步到 ${count} 个平台`;
  }

  if (/^Saved inbox item to Material Library pack\s+\S+\.?$/i.test(s)) {
    return "已存入素材库，随时可以整理成长文";
  }

  if (/^Rejected by user\.?$/i.test(s)) {
    return "已由你手动忽略，不会同步到其他平台";
  }

  const rejectedNoteMatch = s.match(/^Rejected:\s*(.+)$/i);
  if (rejectedNoteMatch) {
    const note = rejectedNoteMatch[1].trim();
    return /[\u4e00-\u9fff]/.test(note) ? `已忽略：${note}` : "已手动忽略该条内容，不会同步到其他平台";
  }

  if (/^Cancelled during grace window\.?$/i.test(s)) {
    return "已在冷静期内取消自动同步";
  }

  const cancelledNoteMatch = s.match(/^Cancelled grace item:\s*(.+)$/i);
  if (cancelledNoteMatch) {
    const note = cancelledNoteMatch[1].trim();
    return /[\u4e00-\u9fff]/.test(note) ? `已取消冷静期自动同步：${note}` : "已取消本次冷静期自动同步";
  }

  if (/^Auto-cancelled pending\/grace item after source post deletion\.?$/i.test(s)) {
    return "检测到原帖已删除，已自动撤回待同步任务";
  }

  return s;
}

function localizeInboundReason(raw: string | undefined, isEn: boolean): string {
  const text = String(raw ?? "").trim();
  if (!text) return "";
  if (isEn) return text;
  const parts = text
    .split(/\s*(?:\||;)\s*/)
    .map((part) => localizeReasonSegmentZh(part))
    .filter(Boolean);
  return parts.join("；");
}

function getAuditFallbackSummaryZh(action: InboundAuditEntry["action"]): string {
  switch (action) {
    case "approved":
    case "grace_released":
      return "已按规则安排同步到目标平台";
    case "suppressed_echo":
      return "已自动拦截重复回声内容，避免多平台重复发布";
    case "blocked_privacy":
      return "内容触发隐私与安全保护规则，已自动拦截";
    case "ignored_no_tag":
      return "未检测到触发暗号，已自动忽略";
    case "source_deleted_cancel":
      return "检测到原帖已删除，已自动撤回待同步任务";
    case "digested":
      return "已存入素材库，方便后续整理发布";
    case "rejected":
      return "已手动忽略该条内容，不会同步到其他平台";
    case "cancelled":
      return "已取消本次自动同步";
    case "captured":
      return "已收到新内容并整理进入待同步列表";
  }
}

function localizeAuditSummary(entry: InboundAuditEntry, isEn: boolean): string {
  if (isEn) return entry.summary;
  const localized = localizeInboundReason(entry.summary, false);
  if (localized && /[\u4e00-\u9fff]/.test(localized)) {
    return localized;
  }
  return getAuditFallbackSummaryZh(entry.action);
}

function getSourceLabel(kind: InboundSourceKind, isEn: boolean): string {
  switch (kind) {
    case "wechat_moments":
      return isEn ? "WeChat Moments" : "微信朋友圈";
    case "wechat_filehelper":
    case "wechat_favorite":
      return isEn ? "WeChat FileHelper" : "微信文件助手";
    case "wecom_moments":
      return isEn ? "WeCom Moments" : "企微朋友圈";
    case "wechat_mp":
      return isEn ? "WeChat Official Account" : "公众号";
    case "rss_feed":
    case "youtube_rss":
    case "substack_rss":
    case "bluesky":
    case "threads_api":
      return isEn ? "Subscribed Feed" : "订阅源";
    case "webhook_push":
      return isEn ? "iPhone Shortcut" : "手机快捷指令";
    case "browser_passive":
      return isEn ? "Web Publish" : "网页发帖";
    case "local_folder":
      return isEn ? "Local Notes" : "本地笔记";
    default:
      return isEn ? "Connected Source" : "内容来源";
  }
}

function getLaneMeta(lane: SyncLane, isEn: boolean): { label: string; className: string } {
  switch (lane) {
    case "impromptu_fast":
      return { label: isEn ? "Fast Lane" : "快轨", className: "is-lane-fast" };
    case "optimal_slot":
      return { label: isEn ? "Best Window" : "黄金档", className: "is-lane-slot" };
    case "digest_material":
      return { label: isEn ? "Save to Library" : "沉淀素材", className: "is-lane-digest" };
    case "draft_only":
      return { label: isEn ? "Draft Only" : "仅存草稿", className: "is-muted" };
  }
}

function getDeliveryModeLabel(mode: InboundDeliveryMode, isEn: boolean): string {
  switch (mode) {
    case "inbox_review":
      return isEn ? "Review in Inbox first" : "先放收件箱确认";
    case "grace_auto":
      return isEn ? "Auto-sync after 15m grace window" : "15 分钟冷静期自动发";
    case "tag_triggered":
      return isEn ? "Only sync posts with trigger tag" : "带暗号 #同步 才触发";
  }
}

function getAuditBadge(action: InboundAuditEntry["action"], isEn: boolean): { label: string; className: string } {
  switch (action) {
    case "approved":
    case "grace_released":
      return { label: isEn ? "Synced" : "已同步", className: "is-privacy-ok" };
    case "suppressed_echo":
      return { label: isEn ? "Duplicate echo blocked" : "防重复回声拦截", className: "is-lane-digest" };
    case "blocked_privacy":
      return { label: isEn ? "Blocked for privacy" : "隐私保护拦截", className: "is-danger" };
    case "ignored_no_tag":
      return { label: isEn ? "Skipped (no trigger tag)" : "未带暗号忽略", className: "is-muted" };
    case "source_deleted_cancel":
      return { label: isEn ? "Auto-cancelled (source removed)" : "原帖已删自动撤回", className: "is-lane-digest" };
    case "digested":
      return { label: isEn ? "Saved to library" : "已存素材库", className: "is-lane-slot" };
    case "rejected":
      return { label: isEn ? "Ignored" : "已忽略", className: "is-muted" };
    case "cancelled":
      return { label: isEn ? "Cancelled" : "已取消", className: "is-muted" };
    case "captured":
      return { label: isEn ? "Captured" : "已收到新内容", className: "is-source" };
  }
}

function formatTimeShort(iso: string, isEn: boolean): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(isEn ? "en-US" : "zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function formatCountdown(releaseIso: string | undefined, nowMs: number): string {
  if (!releaseIso) return "00:00";
  const diffSec = Math.max(0, Math.floor((new Date(releaseIso).getTime() - nowMs) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function normalizeSnapshot(raw: unknown): InboundSyncSnapshot {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const inner =
    obj.store && typeof obj.store === "object"
      ? (obj.store as Record<string, unknown>)
      : obj.status && typeof obj.status === "object"
        ? (obj.status as Record<string, unknown>)
        : obj;

  const statsRaw = inner.stats && typeof inner.stats === "object" ? (inner.stats as Partial<InboundSyncStats>) : {};
  const shortcutRaw =
    obj.shortcut && typeof obj.shortcut === "object" ? (obj.shortcut as Record<string, unknown>) : undefined;

  return {
    globalEnabled: Boolean(inner.globalEnabled),
    passiveBrowserCaptureEnabled: Boolean(inner.passiveBrowserCaptureEnabled),
    rules: Array.isArray(inner.rules) ? (inner.rules as SyncRule[]) : [],
    inbox: Array.isArray(inner.inbox) ? (inner.inbox as SyncInboxItem[]) : [],
    sourceStates:
      inner.sourceStates && typeof inner.sourceStates === "object"
        ? (inner.sourceStates as Record<string, InboundSourceState>)
        : {},
    audit: Array.isArray(inner.audit) ? (inner.audit as InboundAuditEntry[]) : [],
    stats: {
      captured: Number(statsRaw.captured ?? 0),
      suppressedEcho: Number(statsRaw.suppressedEcho ?? 0),
      blockedPrivacy: Number(statsRaw.blockedPrivacy ?? 0),
      ignoredNoTag: Number(statsRaw.ignoredNoTag ?? 0),
      dispatched: Number(statsRaw.dispatched ?? 0),
      digested: Number(statsRaw.digested ?? 0),
      cancelled: Number(statsRaw.cancelled ?? 0),
    },
    shortcutEndpoint:
      typeof shortcutRaw?.localEndpointUrl === "string" ? shortcutRaw.localEndpointUrl : DEFAULT_SHORTCUT_ENDPOINT,
  };
}

function createDefaultRuleForm(isEn: boolean, platforms: Array<{ key: string; label: string }>): RuleFormState {
  return {
    name: "",
    sourceKind: "wechat_moments",
    deliveryMode: "inbox_review",
    triggerTag: isEn ? "#sync" : "#同步",
    verbatimTag: isEn ? "#original" : "#原文",
    targetPlatforms: platforms.slice(0, 3).map((p) => p.key),
    digestPlatforms: [],
    enabled: true,
  };
}

export default function WorkspaceAutoSync({
  isEn: isEnProp,
  bridgeRequest,
  availablePlatforms,
  onCountChange,
}: WorkspaceAutoSyncProps) {
  const isEn = isEnProp ?? !getLocale().toLowerCase().startsWith("zh");
  const platforms = useMemo(
    () =>
      availablePlatforms && availablePlatforms.length > 0
        ? availablePlatforms
        : isEn
          ? DEFAULT_PLATFORMS_EN
          : DEFAULT_PLATFORMS_ZH,
    [availablePlatforms, isEn],
  );

  const platformLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of platforms) {
      map.set(p.key, p.label);
    }
    return map;
  }, [platforms]);

  const [activeTab, setActiveTab] = useState<"inbox" | "sources" | "log">("inbox");
  const [snapshot, setSnapshot] = useState<InboundSyncSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [polling, setPolling] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: "info" | "success" | "error"; text: string } | null>(null);
  const [inboxFilter, setInboxFilter] = useState<"all" | "pending_review" | "grace_waiting" | "done">("all");
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const [targetEdits, setTargetEdits] = useState<
    Record<string, Record<string, { selected: boolean; content: string }>>
  >({});
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [quickTitle, setQuickTitle] = useState("");
  const [quickContent, setQuickContent] = useState("");
  const [quickMode, setQuickMode] = useState<InboundDeliveryMode>("inbox_review");
  const [quickVerbatim, setQuickVerbatim] = useState(false);
  const [quickSubmitting, setQuickSubmitting] = useState(false);

  const [ruleFormOpen, setRuleFormOpen] = useState(false);
  const [ruleForm, setRuleForm] = useState<RuleFormState>(() => createDefaultRuleForm(isEn, platforms));
  const [savingRule, setSavingRule] = useState(false);

  const [copyFeedback, setCopyFeedback] = useState<Record<string, { visible: boolean; text: string; count: number }>>(
    {},
  );
  const copyTimersRef = useRef<Record<string, number>>({});

  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null);
  const confirmDialogRef = useRef<HTMLDialogElement | null>(null);
  const confirmCancelRef = useRef<HTMLButtonElement | null>(null);

  const loadSnapshot = useCallback(async () => {
    setLoadError(null);
    try {
      const raw = await bridgeRequest<unknown>("/v1/inbound-sync/status", { method: "GET" });
      const parsed = normalizeSnapshot(raw);
      setSnapshot(parsed);
      const pending = parsed.inbox.filter(
        (item) => item.status === "pending_review" || item.status === "grace_waiting",
      ).length;
      onCountChange?.(pending);
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : isEn
            ? "Could not reach the local sync service. Check that PostPilot is running and try again."
            : "暂时无法连接本地自动同步服务，请确认后台助手已启动后重试。";
      setLoadError(msg);
    } finally {
      setLoading(false);
    }
  }, [bridgeRequest, isEn, onCountChange]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  const hasGraceItems = useMemo(
    () => Boolean(snapshot?.inbox.some((item) => item.status === "grace_waiting")),
    [snapshot],
  );

  useEffect(() => {
    if (!hasGraceItems) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasGraceItems]);

  useEffect(() => {
    const dialog = confirmDialogRef.current;
    if (!dialog) return;
    if (confirmState) {
      if (!dialog.open) {
        dialog.showModal();
        confirmCancelRef.current?.focus();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [confirmState]);

  useEffect(() => {
    return () => {
      for (const timer of Object.values(copyTimersRef.current)) {
        window.clearTimeout(timer);
      }
    };
  }, []);

  const handleCopyValue = async (slotKey: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      const baseText = isEn ? "Copied" : "已复制";
      setCopyFeedback((prev) => {
        const nextCount = (prev[slotKey]?.count ?? 0) + 1;
        const suffix = nextCount % 2 === 0 ? "\u00A0" : "";
        return {
          ...prev,
          [slotKey]: { visible: true, text: `${baseText}${suffix}`, count: nextCount },
        };
      });
      if (copyTimersRef.current[slotKey]) {
        window.clearTimeout(copyTimersRef.current[slotKey]);
      }
      copyTimersRef.current[slotKey] = window.setTimeout(() => {
        setCopyFeedback((prev) =>
          prev[slotKey] ? { ...prev, [slotKey]: { ...prev[slotKey], visible: false } } : prev,
        );
      }, 2200);
    } catch {
      setBanner({
        kind: "error",
        text: isEn ? "Clipboard access was blocked by the browser." : "浏览器拦截了剪贴板权限，请手动复制。",
      });
    }
  };

  const handleToggleGlobal = async (nextEnabled: boolean) => {
    setBusyKey("global");
    setBanner(null);
    setSnapshot((prev) => (prev ? { ...prev, globalEnabled: nextEnabled } : prev));
    try {
      await bridgeRequest("/v1/inbound-sync/config", {
        method: "POST",
        body: { globalEnabled: nextEnabled },
      });
      setBanner({
        kind: "success",
        text: nextEnabled
          ? isEn
            ? "Auto-Sync is now active. New posts from enabled sources will appear here."
            : "已开启自动同步：已启用来源的新内容将自动整理到这里。"
          : isEn
            ? "Auto-Sync paused. Your existing schedules continue running normally."
            : "已暂停自动同步，原有的定时排期不受影响。",
      });
      await loadSnapshot();
    } catch {
      setSnapshot((prev) => (prev ? { ...prev, globalEnabled: !nextEnabled } : prev));
      setBanner({
        kind: "error",
        text: isEn ? "Could not update Auto-Sync status. Please try again." : "切换自动同步开关失败，请稍后重试。",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleCheckNow = async () => {
    setPolling(true);
    setBanner(null);
    try {
      await bridgeRequest("/v1/inbound-sync/poll", { method: "POST", body: {} });
      await loadSnapshot();
      setBanner({
        kind: "success",
        text: isEn ? "Finished checking all enabled sources for new posts." : "已完成一次全来源新内容检查。",
      });
    } catch {
      setBanner({
        kind: "error",
        text: isEn ? "Could not check sources right now. Please try again." : "检查新内容失败，请确认后台服务在线。",
      });
    } finally {
      setPolling(false);
    }
  };

  const handleToggleSource = async (sourceKind: InboundSourceKind, nextEnabled: boolean) => {
    setBusyKey(`source:${sourceKind}`);
    setBanner(null);
    try {
      const body =
        sourceKind === "browser_passive"
          ? { passiveBrowserCaptureEnabled: nextEnabled, sourceKind, enabled: nextEnabled }
          : { sourceKind, enabled: nextEnabled };
      await bridgeRequest("/v1/inbound-sync/config", { method: "POST", body });
      if (!nextEnabled && sourceKind !== "browser_passive") {
        const matchingEnabledRules = (snapshot?.rules ?? []).filter(
          (rule) =>
            rule.enabled &&
            (sourceKind === "rss_feed" ? FEED_SOURCE_KINDS.has(rule.sourceKind) : rule.sourceKind === sourceKind),
        );
        const firstDirectRule = matchingEnabledRules.find((rule) => rule.sourceKind === sourceKind);
        for (const rule of matchingEnabledRules) {
          if (firstDirectRule && rule.id === firstDirectRule.id) continue;
          await bridgeRequest("/v1/inbound-sync/rules", {
            method: "POST",
            body: { ...rule, enabled: false },
          });
        }
      }
      await loadSnapshot();
      setBanner({
        kind: "success",
        text: nextEnabled
          ? isEn
            ? `Enabled ${getSourceLabel(sourceKind, true)}.`
            : `已开启「${getSourceLabel(sourceKind, false)}」同步来源。`
          : isEn
            ? `Paused ${getSourceLabel(sourceKind, true)}.`
            : `已关闭「${getSourceLabel(sourceKind, false)}」同步来源。`,
      });
    } catch {
      setBanner({
        kind: "error",
        text: isEn ? "Could not save source setting. Please retry." : "保存来源开关失败，请稍后重试。",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleQuickCaptureSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!quickContent.trim()) {
      setBanner({
        kind: "error",
        text: isEn ? "Enter a short note or post to test syncing." : "请先粘贴或输入一段内容再测试同步。",
      });
      return;
    }
    setQuickSubmitting(true);
    setBanner(null);
    try {
      const raw = await bridgeRequest<unknown>("/v1/ingest/capture", {
        method: "POST",
        body: {
          title: quickTitle.trim() || undefined,
          content: quickContent.trim(),
          sourceKind: "webhook_push",
          originPlatform: "manual_quick_capture",
          visibility: "public",
          force: true,
          deliveryMode: quickMode,
          verbatim: quickVerbatim,
          targetPlatforms: platforms.slice(0, 4).map((p) => p.key),
        },
      });
      const unwrapped =
        raw &&
        typeof raw === "object" &&
        "result" in raw &&
        (raw as { result?: unknown }).result &&
        typeof (raw as { result?: unknown }).result === "object"
          ? ((raw as { result: QuickCaptureOutcomeResponse }).result as QuickCaptureOutcomeResponse)
          : (raw as QuickCaptureOutcomeResponse | null);
      const outcome = typeof unwrapped?.outcome === "string" ? unwrapped.outcome : "";
      const localizedReason = localizeInboundReason(unwrapped?.reason, isEn);

      if (QUICK_CAPTURE_SUCCESS_OUTCOMES.has(outcome)) {
        setQuickTitle("");
        setQuickContent("");
        setInboxFilter("all");
        await loadSnapshot();
        const successText =
          outcome === "scheduled_grace"
            ? isEn
              ? "Test post scheduled in the 15-minute grace window. You can cancel it below at any time."
              : "已进入 15 分钟冷静期倒计时，你随时可以在下方取消。"
            : outcome === "dispatched_immediately"
              ? isEn
                ? "Trigger tag matched! Your post has been queued for syncing right away."
                : "已命中触发暗号，内容已直接加入各平台同步排期。"
              : isEn
                ? "Test post captured! Review the platform previews below and click Sync."
                : "已生成各平台适配预览，确认下方内容后即可一键同步。";
        setBanner({ kind: "success", text: successText });
      } else {
        await loadSnapshot();
        let warningText: string;
        if (outcome === "blocked_privacy") {
          const detail =
            localizedReason && (isEn || /[\u4e00-\u9fff]/.test(localizedReason))
              ? localizedReason
              : isEn
                ? "Sensitive information (such as phone numbers or tokens) was detected."
                : "检测到手机号、密钥或非公开内容，请删改敏感信息后重试。";
          warningText = isEn
            ? `Blocked by privacy & safety check — your draft was kept intact. ${detail}`
            : `触发隐私与安全拦截，已保留你的草稿：${detail}`;
        } else if (outcome === "suppressed_echo") {
          warningText = isEn
            ? "Skipped as a duplicate post to avoid double-posting. Edit your wording to test again."
            : "检测到这条内容近期已同步过，已自动防重复拦截并保留你的草稿。修改文案后再试即可。";
        } else if (outcome === "ignored_no_trigger_tag") {
          warningText = isEn
            ? 'Skipped because "Only sync with trigger tag" requires #sync in the text. Add #sync or switch sync mode and try again.'
            : "当前选择了「带暗号才触发」，但正文未包含 #同步（或 #sync）。已保留草稿，加上暗号或切换为「先放收件箱确认」后重试。";
        } else if (outcome === "ignored_disabled") {
          warningText = isEn
            ? "Auto-Sync is currently paused. Enable Auto-Sync at the top and try again."
            : "自动同步当前未开启，已保留草稿，请打开顶部开关后重试。";
        } else if (outcome === "ignored_no_rule") {
          warningText = isEn
            ? "No active sync rule matched this post. Enable a rule in Sources & Rules and try again."
            : "暂未找到匹配的同步规则，已保留草稿，请到「来源与规则」开启或新建规则后重试。";
        } else {
          warningText = isEn
            ? localizedReason || "Could not enqueue test post. Your draft was kept intact."
            : localizedReason && /[\u4e00-\u9fff]/.test(localizedReason)
              ? `未能加入同步收件箱，已保留草稿：${localizedReason}`
              : "未能加入同步收件箱，已保留你的草稿，请调整内容后重试。";
        }
        setBanner({ kind: "error", text: warningText });
      }
    } catch {
      setBanner({
        kind: "error",
        text: isEn ? "Could not capture test post. Please retry." : "提交测试内容失败，请确认后台服务在线后重试。",
      });
    } finally {
      setQuickSubmitting(false);
    }
  };

  const getEffectiveTarget = (item: SyncInboxItem, target: PreparedTargetDispatch) => {
    const isBlocked = Boolean(target.blockedReason);
    const edited = targetEdits[item.id]?.[target.platform];
    return {
      selected: isBlocked ? false : edited ? edited.selected : target.selected,
      content: edited ? edited.content : target.content,
    };
  };

  const updateTargetEdit = (
    itemId: string,
    platform: string,
    patch: Partial<{ selected: boolean; content: string }>,
  ) => {
    setTargetEdits((prev) => {
      const itemMap = prev[itemId] ?? {};
      const existing = itemMap[platform];
      const sourceTarget = snapshot?.inbox.find((i) => i.id === itemId)?.targets.find((t) => t.platform === platform);
      const isBlocked = Boolean(sourceTarget?.blockedReason);
      const nextEntry = {
        selected: isBlocked ? false : (patch.selected ?? existing?.selected ?? sourceTarget?.selected ?? true),
        content: patch.content ?? existing?.content ?? sourceTarget?.content ?? "",
      };
      return {
        ...prev,
        [itemId]: {
          ...itemMap,
          [platform]: nextEntry,
        },
      };
    });
  };

  const handleApproveItem = async (item: SyncInboxItem) => {
    const selectedPlatforms: string[] = [];
    const overrides: Record<string, { title: string; content: string }> = {};

    for (const target of item.targets) {
      if (target.blockedReason) continue;
      const eff = getEffectiveTarget(item, target);
      if (!eff.selected) continue;
      selectedPlatforms.push(target.platform);
      if (eff.content !== target.content) {
        overrides[target.platform] = {
          title: target.title,
          content: eff.content,
        };
      }
    }

    if (selectedPlatforms.length === 0) {
      setBanner({
        kind: "error",
        text: isEn ? "Select at least one target platform first." : "请至少勾选一个要同步的目标平台。",
      });
      return;
    }

    setBusyKey(`approve:${item.id}`);
    setBanner(null);
    try {
      await bridgeRequest(`/v1/inbound-sync/inbox/${encodeURIComponent(item.id)}/approve`, {
        method: "POST",
        body: { selectedPlatforms, overrides, note: "" },
      });
      await loadSnapshot();
      setBanner({
        kind: "success",
        text: isEn
          ? `Queued sync to ${selectedPlatforms.length} selected platform(s).`
          : `已安排同步到选中的 ${selectedPlatforms.length} 个平台。`,
      });
    } catch {
      setBanner({
        kind: "error",
        text: isEn ? "Sync request failed. Please try again." : "同步提交失败，请稍后重试。",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDigestItem = async (item: SyncInboxItem) => {
    setBusyKey(`digest:${item.id}`);
    setBanner(null);
    try {
      await bridgeRequest(`/v1/inbound-sync/inbox/${encodeURIComponent(item.id)}/digest`, {
        method: "POST",
        body: {},
      });
      await loadSnapshot();
      setBanner({
        kind: "success",
        text: isEn ? "Saved to your Material Library for later editing." : "已存入素材库，随时可以整理成长文。",
      });
    } catch {
      setBanner({
        kind: "error",
        text: isEn ? "Could not save to Material Library." : "存入素材库失败，请稍后重试。",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleCancelGrace = async (item: SyncInboxItem) => {
    setBusyKey(`cancel:${item.id}`);
    setBanner(null);
    try {
      await bridgeRequest(`/v1/inbound-sync/inbox/${encodeURIComponent(item.id)}/cancel`, {
        method: "POST",
        body: {},
      });
      await loadSnapshot();
      setBanner({
        kind: "info",
        text: isEn ? "Cancelled automatic sync before release." : "已立即取消本次冷静期自动同步。",
      });
    } catch {
      setBanner({
        kind: "error",
        text: isEn ? "Could not cancel countdown." : "取消倒计时失败，请重试。",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfirmDestructive = async () => {
    if (!confirmState) return;
    const { kind, id } = confirmState;
    setBusyKey(`confirm:${id}`);
    setBanner(null);
    try {
      if (kind === "reject_inbox") {
        await bridgeRequest(`/v1/inbound-sync/inbox/${encodeURIComponent(id)}/reject`, {
          method: "POST",
          body: {},
        });
        setBanner({
          kind: "info",
          text: isEn ? "Item ignored and removed from pending inbox." : "已忽略该条内容，不会同步到其他平台。",
        });
      } else {
        await bridgeRequest(`/v1/inbound-sync/rules/${encodeURIComponent(id)}`, {
          method: "DELETE",
        });
        setBanner({
          kind: "info",
          text: isEn ? "Sync rule deleted." : "已删除该条同步规则。",
        });
      }
      confirmDialogRef.current?.close();
      setConfirmState(null);
      await loadSnapshot();
    } catch {
      setBanner({
        kind: "error",
        text: isEn ? "Action could not be completed. Please retry." : "操作失败，请稍后重试。",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const openCreateRuleForm = () => {
    setRuleForm(createDefaultRuleForm(isEn, platforms));
    setRuleFormOpen(true);
  };

  const openEditRuleForm = (rule: SyncRule) => {
    setRuleForm({
      id: rule.id,
      name: rule.name,
      sourceKind: rule.sourceKind,
      deliveryMode: rule.deliveryMode,
      triggerTag: rule.triggerTags[0] || (isEn ? "#sync" : "#同步"),
      verbatimTag: rule.verbatimTags[0] || (isEn ? "#original" : "#原文"),
      targetPlatforms: rule.targetPlatforms,
      digestPlatforms: rule.digestPlatforms,
      enabled: rule.enabled,
    });
    setRuleFormOpen(true);
  };

  const handleToggleRuleEnabled = async (rule: SyncRule, nextEnabled: boolean) => {
    setBusyKey(`rule:${rule.id}`);
    try {
      await bridgeRequest("/v1/inbound-sync/rules", {
        method: "POST",
        body: { ...rule, enabled: nextEnabled },
      });
      await loadSnapshot();
    } catch {
      setBanner({
        kind: "error",
        text: isEn ? "Could not update rule status." : "更新规则开关失败，请稍后重试。",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveRuleForm = async (event: FormEvent) => {
    event.preventDefault();
    if (!ruleForm.name.trim()) {
      setBanner({
        kind: "error",
        text: isEn ? "Please give this rule a clear name." : "请先填写一个好记的规则名称。",
      });
      return;
    }
    if (ruleForm.targetPlatforms.length === 0 && ruleForm.digestPlatforms.length === 0) {
      setBanner({
        kind: "error",
        text: isEn ? "Choose at least one destination platform." : "请至少选择一个目标同步平台或素材沉淀平台。",
      });
      return;
    }
    setSavingRule(true);
    setBanner(null);
    try {
      await bridgeRequest("/v1/inbound-sync/rules", {
        method: "POST",
        body: {
          id: ruleForm.id,
          name: ruleForm.name.trim(),
          enabled: ruleForm.enabled,
          sourceKind: ruleForm.sourceKind,
          deliveryMode: ruleForm.deliveryMode,
          triggerTags: ruleForm.triggerTag.trim() ? [ruleForm.triggerTag.trim()] : [],
          stripTriggerTags: true,
          verbatimTags: ruleForm.verbatimTag.trim() ? [ruleForm.verbatimTag.trim()] : [],
          verbatimDefault: false,
          graceWindowMinutes: 15,
          minGapMinutes: 20,
          targetPlatforms: ruleForm.targetPlatforms,
          digestPlatforms: ruleForm.digestPlatforms,
          draftOnlyPlatforms: [],
          excludeKeywords: [],
          allowMediaPassThrough: true,
        },
      });
      setRuleFormOpen(false);
      await loadSnapshot();
      setBanner({
        kind: "success",
        text: ruleForm.id
          ? isEn
            ? "Sync rule updated."
            : "已保存同步规则修改。"
          : isEn
            ? "New sync rule created."
            : "已新建同步规则。",
      });
    } catch {
      setBanner({
        kind: "error",
        text: isEn ? "Could not save rule. Please try again." : "保存同步规则失败，请稍后重试。",
      });
    } finally {
      setSavingRule(false);
    }
  };

  const toggleRulePlatform = (field: "targetPlatforms" | "digestPlatforms", key: string) => {
    setRuleForm((prev) => {
      const list = prev[field];
      const next = list.includes(key) ? list.filter((item) => item !== key) : [...list, key];
      return { ...prev, [field]: next };
    });
  };

  const pendingCount = useMemo(
    () =>
      (snapshot?.inbox ?? []).filter((item) => item.status === "pending_review" || item.status === "grace_waiting")
        .length,
    [snapshot],
  );
  const syncedCount = snapshot?.stats.dispatched ?? 0;
  const protectedCount =
    (snapshot?.stats.blockedPrivacy ?? 0) + (snapshot?.stats.suppressedEcho ?? 0) + (snapshot?.stats.ignoredNoTag ?? 0);

  const filteredInbox = useMemo(() => {
    const items = snapshot?.inbox ?? [];
    if (inboxFilter === "all") return items;
    if (inboxFilter === "pending_review") return items.filter((item) => item.status === "pending_review");
    if (inboxFilter === "grace_waiting") return items.filter((item) => item.status === "grace_waiting");
    return items.filter(
      (item) =>
        item.status === "queued" ||
        item.status === "digested" ||
        item.status === "rejected" ||
        item.status === "cancelled",
    );
  }, [snapshot, inboxFilter]);

  const isSourceEnabled = (sourceKind: InboundSourceKind): boolean => {
    if (sourceKind === "browser_passive") {
      return Boolean(snapshot?.passiveBrowserCaptureEnabled);
    }
    const rules = snapshot?.rules ?? [];
    if (sourceKind === "rss_feed") {
      return rules.some((rule) => rule.enabled && FEED_SOURCE_KINDS.has(rule.sourceKind));
    }
    return rules.some((rule) => rule.enabled && rule.sourceKind === sourceKind);
  };

  const shortcutEndpoint = snapshot?.shortcutEndpoint || DEFAULT_SHORTCUT_ENDPOINT;
  const shortcutAuthHeader = "Authorization: Bearer <YOUR_POSTPILOT_TOKEN>";
  const defaultTriggerTag = isEn ? "#sync" : "#同步";

  const sourceCards: Array<{
    kind: InboundSourceKind;
    title: string;
    desc: string;
    safetyNote?: string;
    icon: "wechat" | "wecom" | "rss" | "folder" | "browser";
  }> = [
    {
      kind: "wechat_moments",
      title: isEn ? "WeChat Moments & FileHelper" : "微信朋友圈与文件助手",
      desc: isEn
        ? "Automatically pick up public Moments updates or notes you send to FileHelper."
        : "自动收集你公开发布的朋友圈，或随手发给文件传输助手的图文灵感。",
      safetyNote: isEn
        ? "Only public posts sync; private and group-restricted posts are automatically blocked."
        : "仅同步公开动态，仅自己可见与分组可见自动拦截",
      icon: "wechat",
    },
    {
      kind: "wecom_moments",
      title: isEn ? "WeCom Customer Moments" : "企业微信客户朋友圈",
      desc: isEn
        ? "Sync approved customer updates from WeCom directly into your other channels."
        : "把企业微信客户朋友圈的新动态同步整理到其他社交平台。",
      icon: "wecom",
    },
    {
      kind: "rss_feed",
      title: isEn ? "WeChat MP, YouTube & Substack Feeds" : "公众号 / YouTube / Substack 订阅源",
      desc: isEn
        ? "Watch your published articles and videos and prepare tailored summaries automatically."
        : "自动发现你的新文章与新视频，拆解成适配各平台的短动态与推荐文案。",
      icon: "rss",
    },
    {
      kind: "local_folder",
      title: isEn ? "Local Notes Folder" : "本地笔记文件夹",
      desc: isEn
        ? "Drop finished notes into a chosen folder on your computer to stage them for syncing."
        : "把写好的本地笔记放进指定文件夹，自动整理成待确认的多平台动态。",
      icon: "folder",
    },
    {
      kind: "browser_passive",
      title: isEn ? "Browser Manual-Publish Capture" : "网页手动发帖自动捕获",
      desc: isEn
        ? "When you post directly on X, RedNote, Zhihu, or Weibo in your browser, offer 1-click cross-posting."
        : "在网页端手动发布 X、小红书、知乎或微博后，自动提醒并一键同步到其余平台。",
      safetyNote: isEn
        ? "Meta (Facebook, Instagram, Threads) and LinkedIn stay on Official API for account safety."
        : "Meta（Facebook / Instagram / Threads）与 LinkedIn 保持官方安全直连，保障账号安全。",
      icon: "browser",
    },
  ];

  const renderSourceIcon = (icon: "wechat" | "wecom" | "rss" | "folder" | "browser") => {
    switch (icon) {
      case "wechat":
        return <Sparkles size={16} aria-hidden="true" />;
      case "wecom":
        return <Send size={16} aria-hidden="true" />;
      case "rss":
        return <Rss size={16} aria-hidden="true" />;
      case "folder":
        return <FolderOpen size={16} aria-hidden="true" />;
      case "browser":
        return <Globe size={16} aria-hidden="true" />;
    }
  };

  return (
    <section className="pp-as-root" data-view="auto-sync" aria-labelledby="pp-as-heading">
      {/* Header Strip */}
      <header className="pp-as-header">
        <div className="pp-as-header-top">
          <div className="pp-as-title-group">
            <h1 id="pp-as-heading" className="pp-as-title">
              <span className="pp-as-title-icon">
                <Sparkles size={16} aria-hidden="true" />
              </span>
              <span>{isEn ? "Post once, sync everywhere" : "一处发内容，自动同步全平台"}</span>
            </h1>
            <p className="pp-as-subtitle">
              {isEn
                ? "Planned schedules and spontaneous posts work side by side: share once where you like, and sync adapted updates safely."
                : "定时排期与临时随手发和平共存：在一处发完内容，自动改写并错峰同步到其他平台。"}
            </p>
          </div>

          <div className="pp-as-header-actions">
            <label className="pp-as-switch-label" htmlFor="pp-as-global-switch">
              <input
                id="pp-as-global-switch"
                type="checkbox"
                className="pp-as-switch"
                data-action="autosync-global-toggle"
                checked={Boolean(snapshot?.globalEnabled)}
                disabled={loading || busyKey === "global"}
                onChange={(e) => void handleToggleGlobal(e.target.checked)}
                {...SWITCH_PROPS}
              />
              <span>{isEn ? "Enable Auto-Sync" : "开启自动同步"}</span>
            </label>

            <button
              type="button"
              className="pp-primary"
              data-action="autosync-check-now"
              disabled={polling || loading}
              onClick={() => void handleCheckNow()}>
              <RefreshCw size={14} aria-hidden="true" className={polling ? "pp-spin" : undefined} />
              <span>
                {polling ? (isEn ? "Checking…" : "正在检查…") : isEn ? "Check for new posts" : "立即检查新内容"}
              </span>
            </button>
          </div>
        </div>

        <div className="pp-as-stats" aria-label={isEn ? "Auto-Sync overview" : "自动同步概览"}>
          <span className="pp-as-stat-pill is-pending">
            <span>{isEn ? "Pending" : "待确认"}</span>
            <strong>{pendingCount}</strong>
          </span>
          <span className="pp-as-stat-pill is-synced">
            <span>{isEn ? "Synced" : "已同步"}</span>
            <strong>{syncedCount}</strong>
          </span>
          <span className="pp-as-stat-pill is-protected">
            <ShieldCheck size={13} aria-hidden="true" />
            <span>{isEn ? "Protected" : "已拦截保护"}</span>
            <strong>{protectedCount}</strong>
          </span>
        </div>
      </header>

      {/* 3 Clean Sub-tabs */}
      <div className="pp-as-tabs" role="tablist" aria-label={isEn ? "Auto-Sync sections" : "自动同步分区"}>
        <button
          type="button"
          role="tab"
          className="pp-as-tab-btn"
          data-tab="autosync-inbox"
          aria-selected={activeTab === "inbox"}
          onClick={() => setActiveTab("inbox")}>
          <Inbox size={14} aria-hidden="true" />
          <span>{isEn ? "Inbox" : "收件箱"}</span>
          {pendingCount > 0 && <span className="pp-as-tab-count">{pendingCount}</span>}
        </button>

        <button
          type="button"
          role="tab"
          className="pp-as-tab-btn"
          data-tab="autosync-sources"
          aria-selected={activeTab === "sources"}
          onClick={() => setActiveTab("sources")}>
          <Rss size={14} aria-hidden="true" />
          <span>{isEn ? "Sources & Rules" : "来源与规则"}</span>
        </button>

        <button
          type="button"
          role="tab"
          className="pp-as-tab-btn"
          data-tab="autosync-log"
          aria-selected={activeTab === "log"}
          onClick={() => setActiveTab("log")}>
          <ShieldCheck size={14} aria-hidden="true" />
          <span>{isEn ? "Safety Log" : "安全拦截记录"}</span>
        </button>
      </div>

      {/* Feedback Banner */}
      {banner && (
        <div
          role={banner.kind === "error" ? "alert" : "status"}
          className={`pp-as-banner ${banner.kind === "error" ? "is-error" : banner.kind === "success" ? "is-success" : ""}`}>
          <span className="pp-as-banner-copy">
            {banner.kind === "error" ? (
              <AlertCircle size={15} aria-hidden="true" />
            ) : (
              <CheckCircle2 size={15} aria-hidden="true" />
            )}
            <span>{banner.text}</span>
          </span>
          <button
            type="button"
            className="pp-as-banner-dismiss"
            aria-label={isEn ? "Dismiss message" : "关闭提示"}
            onClick={() => setBanner(null)}>
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* TAB 1: SYNC INBOX */}
      {activeTab === "inbox" && (
        <div className="pp-as-section" data-panel="autosync-inbox">
          <details className="pp-as-quick-capture" data-panel="autosync-quick-capture">
            <summary className="pp-as-quick-capture-summary">
              <span className="pp-as-quick-capture-title">
                <Plus size={15} aria-hidden="true" />
                <span>{isEn ? "Paste a quick post to test sync" : "手动贴入一条临时内容测试同步"}</span>
              </span>
              <span className="pp-as-badge is-source">{isEn ? "5-sec test" : "5 秒体验"}</span>
            </summary>

            <form className="pp-as-quick-capture-body" onSubmit={(e) => void handleQuickCaptureSubmit(e)}>
              <div className="pp-as-field">
                <label htmlFor="pp-as-quick-title">{isEn ? "Title (optional)" : "标题（可选）"}</label>
                <input
                  id="pp-as-quick-title"
                  type="text"
                  className="pp-as-input"
                  value={quickTitle}
                  onChange={(e) => setQuickTitle(e.target.value)}
                  placeholder={isEn ? "e.g. Today's product thought" : "例如：今天的一条灵感记录"}
                />
              </div>

              <div className="pp-as-field">
                <label htmlFor="pp-as-quick-content">{isEn ? "Post content" : "正文内容"}</label>
                <textarea
                  id="pp-as-quick-content"
                  className="pp-as-textarea"
                  value={quickContent}
                  onChange={(e) => setQuickContent(e.target.value)}
                  placeholder={
                    isEn
                      ? "Paste a short note, update, or Moments draft to preview multi-platform sync…"
                      : "粘贴一段朋友圈文案、随手记或灵感，立即生成各平台适配预览…"
                  }
                />
              </div>

              <div className="pp-as-form-row">
                <div className="pp-as-field">
                  <label htmlFor="pp-as-quick-mode">{isEn ? "Sync mode" : "同步方式"}</label>
                  <select
                    id="pp-as-quick-mode"
                    className="pp-as-select"
                    value={quickMode}
                    onChange={(e) => setQuickMode(e.target.value as InboundDeliveryMode)}>
                    <option value="inbox_review">{isEn ? "Review in Inbox first" : "先放收件箱确认"}</option>
                    <option value="grace_auto">
                      {isEn ? "Auto-sync after 15m grace window" : "15 分钟冷静期自动发"}
                    </option>
                    <option value="tag_triggered">{isEn ? "Only sync with trigger tag" : "带暗号 #同步 才触发"}</option>
                  </select>
                </div>

                <div className="pp-as-field" style={{ alignContent: "end" }}>
                  <label className="pp-as-switch-inline" htmlFor="pp-as-quick-verbatim">
                    <input
                      id="pp-as-quick-verbatim"
                      type="checkbox"
                      className="pp-as-switch"
                      checked={quickVerbatim}
                      onChange={(e) => setQuickVerbatim(e.target.checked)}
                      {...SWITCH_PROPS}
                    />
                    <span>{isEn ? "Keep original wording (no rewrite)" : "保持原文，不做改写"}</span>
                  </label>
                </div>
              </div>

              <div>
                <button type="submit" className="pp-primary" disabled={quickSubmitting}>
                  <Send size={14} aria-hidden="true" />
                  <span>
                    {quickSubmitting
                      ? isEn
                        ? "Preparing previews…"
                        : "正在生成预览…"
                      : isEn
                        ? "Send to Sync Inbox"
                        : "生成多平台同步预览"}
                  </span>
                </button>
              </div>
            </form>
          </details>

          {snapshot && snapshot.inbox.length > 0 && (
            <div className="pp-as-filter-bar">
              <fieldset className="pp-as-filter-pills" aria-label={isEn ? "Filter inbox items" : "筛选收件箱内容"}>
                <button
                  type="button"
                  className="pp-as-filter-pill"
                  aria-pressed={inboxFilter === "all"}
                  onClick={() => setInboxFilter("all")}>
                  {isEn ? `All (${snapshot.inbox.length})` : `全部 (${snapshot.inbox.length})`}
                </button>
                <button
                  type="button"
                  className="pp-as-filter-pill"
                  aria-pressed={inboxFilter === "pending_review"}
                  onClick={() => setInboxFilter("pending_review")}>
                  {isEn
                    ? `Needs review (${snapshot.inbox.filter((i) => i.status === "pending_review").length})`
                    : `待确认 (${snapshot.inbox.filter((i) => i.status === "pending_review").length})`}
                </button>
                <button
                  type="button"
                  className="pp-as-filter-pill"
                  aria-pressed={inboxFilter === "grace_waiting"}
                  onClick={() => setInboxFilter("grace_waiting")}>
                  {isEn
                    ? `Countdown (${snapshot.inbox.filter((i) => i.status === "grace_waiting").length})`
                    : `冷静期 (${snapshot.inbox.filter((i) => i.status === "grace_waiting").length})`}
                </button>
                <button
                  type="button"
                  className="pp-as-filter-pill"
                  aria-pressed={inboxFilter === "done"}
                  onClick={() => setInboxFilter("done")}>
                  {isEn ? "Handled" : "已处理"}
                </button>
              </fieldset>
            </div>
          )}

          {loading ? (
            <div className="pp-as-state-card" data-state="loading">
              <span className="pp-as-state-icon">
                <RefreshCw size={18} aria-hidden="true" className="pp-spin" />
              </span>
              <h2>{isEn ? "Loading your Sync Inbox…" : "正在加载同步收件箱…"}</h2>
              <p>{isEn ? "Checking recent captured posts and rules." : "正在读取最近捕获的新内容与同步规则。"}</p>
            </div>
          ) : loadError ? (
            <div className="pp-as-state-card" data-state="error" role="alert">
              <span className="pp-as-state-icon is-error">
                <AlertCircle size={18} aria-hidden="true" />
              </span>
              <h2>{isEn ? "Unable to load Auto-Sync right now" : "暂时无法读取自动同步数据"}</h2>
              <p>{loadError}</p>
              <button type="button" className="pp-primary" onClick={() => void loadSnapshot()}>
                <RefreshCw size={14} aria-hidden="true" />
                <span>{isEn ? "Try again" : "重新加载"}</span>
              </button>
            </div>
          ) : (snapshot?.inbox.length ?? 0) === 0 ? (
            <div className="pp-as-state-card" data-state="empty-initial">
              <span className="pp-as-state-icon">
                <Inbox size={18} aria-hidden="true" />
              </span>
              <h2>{isEn ? "No captured posts yet" : "收件箱还没有待同步的内容"}</h2>
              <p>
                {isEn
                  ? "Turn on a content source like WeChat Moments, Feeds, or iPhone Shortcut — or paste a test note above."
                  : "先去开启一个内容来源（如微信朋友圈、订阅源或手机快捷指令），或者直接点上方贴入一条内容马上体验。"}
              </p>
              <button
                type="button"
                className="pp-primary"
                data-action="autosync-go-sources"
                onClick={() => setActiveTab("sources")}>
                <Rss size={14} aria-hidden="true" />
                <span>{isEn ? "Enable a source" : "去开启来源"}</span>
              </button>
            </div>
          ) : filteredInbox.length === 0 ? (
            <div className="pp-as-state-card" data-state="empty-filtered">
              <span className="pp-as-state-icon">
                <FileText size={18} aria-hidden="true" />
              </span>
              <h2>{isEn ? "Nothing matches this filter" : "当前筛选条件下没有内容"}</h2>
              <p>{isEn ? "Switch back to All to see every captured post." : "切换回「全部」即可查看所有同步记录。"}</p>
              <button type="button" onClick={() => setInboxFilter("all")}>
                <span>{isEn ? "Show all" : "显示全部"}</span>
              </button>
            </div>
          ) : (
            <div className="pp-as-inbox-list" data-state="populated">
              {filteredInbox.map((item) => {
                const bodyText = item.cleanContent || item.content;
                const isLong = bodyText.length > 180;
                const isExpanded = Boolean(expandedCards[item.id]);
                const shownBody = isLong && !isExpanded ? `${bodyText.slice(0, 180)}…` : bodyText;
                const distinctLanes = [...new Set(item.targets.map((t) => t.lane))];
                const isActionable = item.status === "pending_review" || item.status === "grace_waiting";
                const itemBusy =
                  busyKey === `approve:${item.id}` ||
                  busyKey === `digest:${item.id}` ||
                  busyKey === `cancel:${item.id}` ||
                  busyKey === `confirm:${item.id}`;

                return (
                  <article key={item.id} className="pp-as-card" data-inbox-item={item.id}>
                    <div className="pp-as-card-head">
                      <div className="pp-as-card-badges">
                        <span className="pp-as-badge is-source">{getSourceLabel(item.sourceKind, isEn)}</span>
                        {item.privacyVerdict === "allow" && (
                          <span className="pp-as-badge is-privacy-ok">
                            <ShieldCheck size={12} aria-hidden="true" />
                            <span>{isEn ? "Privacy check passed" : "已通过隐私检查"}</span>
                          </span>
                        )}
                        {distinctLanes.map((lane) => {
                          const meta = getLaneMeta(lane, isEn);
                          return (
                            <span key={lane} className={`pp-as-badge ${meta.className}`}>
                              {meta.label}
                            </span>
                          );
                        })}
                      </div>
                      <span className="pp-as-card-meta">
                        {item.ruleName ? `${item.ruleName} · ` : ""}
                        {formatTimeShort(item.capturedAt || item.createdAt, isEn)}
                      </span>
                    </div>

                    <div className="pp-as-preview-box">
                      {item.title && <h3 className="pp-as-preview-title">{item.title}</h3>}
                      <p className="pp-as-preview-text">{shownBody}</p>
                      {isLong && (
                        <button
                          type="button"
                          className="pp-as-expand-btn"
                          onClick={() => setExpandedCards((prev) => ({ ...prev, [item.id]: !isExpanded }))}>
                          {isExpanded ? (isEn ? "Show less" : "收起全文") : isEn ? "Read more" : "展开全文"}
                        </button>
                      )}
                    </div>

                    {item.status === "grace_waiting" && (
                      <div className="pp-as-grace-bar" data-grace-countdown={item.id}>
                        <span className="pp-as-grace-copy">
                          <Clock size={14} aria-hidden="true" />
                          <span>
                            {isEn ? "Auto-syncing in" : "冷静期倒计时，将在"}{" "}
                            <span className="pp-as-grace-timer">{formatCountdown(item.graceReleaseAt, nowMs)}</span>{" "}
                            {isEn ? "" : "后自动发出"}
                          </span>
                        </span>
                        <button type="button" disabled={itemBusy} onClick={() => void handleCancelGrace(item)}>
                          <span>{isEn ? "Cancel now" : "立即取消"}</span>
                        </button>
                      </div>
                    )}

                    {item.targets.length > 0 && (
                      <div className="pp-as-targets">
                        {item.targets.map((target) => {
                          const isBlocked = Boolean(target.blockedReason);
                          const eff = getEffectiveTarget(item, target);
                          const platLabel = platformLabelMap.get(target.platform) || target.platform;
                          const laneMeta = getLaneMeta(target.lane, isEn);
                          const checkboxId = `pp-as-target-${item.id}-${target.platform}`;
                          const blockedHint = isEn
                            ? "Connect Official API first — skipped automatically for account safety"
                            : "需先连接官方账号接口，已自动跳过以保护账号安全";
                          return (
                            <div
                              key={target.platform}
                              className={`pp-as-target-row ${eff.selected && !isBlocked ? "is-selected" : ""}`}
                              data-target-blocked={isBlocked ? "true" : undefined}>
                              <div className="pp-as-target-head">
                                <label className="pp-as-target-check" htmlFor={checkboxId}>
                                  <input
                                    id={checkboxId}
                                    type="checkbox"
                                    checked={isBlocked ? false : eff.selected}
                                    disabled={!isActionable || isBlocked}
                                    onChange={(e) => {
                                      if (isBlocked) return;
                                      updateTargetEdit(item.id, target.platform, { selected: e.target.checked });
                                    }}
                                  />
                                  <span>{platLabel}</span>
                                </label>
                                <span className={`pp-as-badge ${isBlocked ? "is-danger" : laneMeta.className}`}>
                                  {isBlocked ? (isEn ? "Official API required" : "需官方接口") : laneMeta.label}
                                </span>
                              </div>
                              {isBlocked && (
                                <p className="pp-as-safety-note" data-target-blocked-hint={target.platform}>
                                  <ShieldCheck size={14} aria-hidden="true" />
                                  <span>{blockedHint}</span>
                                </p>
                              )}
                              <textarea
                                className="pp-as-target-textarea"
                                aria-label={isEn ? `${platLabel} adapted copy` : `${platLabel} 适配文案`}
                                value={eff.content}
                                disabled={!isActionable || isBlocked}
                                onChange={(e) =>
                                  updateTargetEdit(item.id, target.platform, { content: e.target.value })
                                }
                              />
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {isActionable ? (
                      <div className="pp-as-card-actions">
                        <div className="pp-as-card-actions-group">
                          <button
                            type="button"
                            className="pp-primary"
                            data-action="autosync-approve-item"
                            disabled={itemBusy}
                            onClick={() => void handleApproveItem(item)}>
                            <Send size={14} aria-hidden="true" />
                            <span>{isEn ? "Sync to selected platforms" : "一键同步到选中平台"}</span>
                          </button>
                          <button
                            type="button"
                            data-action="autosync-digest-item"
                            disabled={itemBusy}
                            onClick={() => void handleDigestItem(item)}>
                            <BookmarkPlus size={14} aria-hidden="true" />
                            <span>{isEn ? "Save to Library" : "存入素材库"}</span>
                          </button>
                        </div>

                        <button
                          type="button"
                          className="pp-danger"
                          data-action="autosync-reject-item"
                          disabled={itemBusy}
                          onClick={() =>
                            setConfirmState({
                              kind: "reject_inbox",
                              id: item.id,
                              label: item.title || bodyText.slice(0, 32),
                            })
                          }>
                          <Trash2 size={14} aria-hidden="true" />
                          <span>{isEn ? "Ignore" : "忽略"}</span>
                        </button>
                      </div>
                    ) : (
                      <div className="pp-as-card-actions">
                        <span className="pp-as-badge is-muted">
                          {item.status === "queued"
                            ? isEn
                              ? "Synced to queue"
                              : "已加入同步排期"
                            : item.status === "digested"
                              ? isEn
                                ? "Saved to Library"
                                : "已存入素材库"
                              : item.status === "cancelled"
                                ? isEn
                                  ? "Cancelled"
                                  : "已取消"
                                : isEn
                                  ? "Ignored"
                                  : "已忽略"}
                        </span>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: SOURCES & RULES */}
      {activeTab === "sources" && (
        <div className="pp-as-section" data-panel="autosync-sources">
          <div className="pp-as-section-head">
            <div>
              <h2>{isEn ? "Content Sources" : "内容来源开关"}</h2>
              <p>
                {isEn
                  ? "All sources start off by default. Turn on only the places where you post regularly."
                  : "所有来源默认关闭，按需开启你平时最常发内容的地方即可。"}
              </p>
            </div>
          </div>

          <div className="pp-as-source-grid">
            {sourceCards.map((card) => {
              const enabled = isSourceEnabled(card.kind);
              const inputId = `pp-as-source-${card.kind}`;
              return (
                <div key={card.kind} className="pp-as-source-card" data-source-card={card.kind}>
                  <div className="pp-as-source-head">
                    <span className="pp-as-source-title">
                      {renderSourceIcon(card.icon)}
                      <span>{card.title}</span>
                    </span>
                    <label className="pp-as-switch-inline" htmlFor={inputId}>
                      <input
                        id={inputId}
                        type="checkbox"
                        className="pp-as-switch"
                        checked={enabled}
                        disabled={busyKey === `source:${card.kind}`}
                        onChange={(e) => void handleToggleSource(card.kind, e.target.checked)}
                        {...SWITCH_PROPS}
                      />
                      <span className="pp-as-sr-only">{isEn ? `Toggle ${card.title}` : `开关 ${card.title}`}</span>
                    </label>
                  </div>
                  <p className="pp-as-source-desc">{card.desc}</p>
                  {card.safetyNote && (
                    <p className="pp-as-safety-note">
                      <ShieldCheck size={14} aria-hidden="true" />
                      <span>{card.safetyNote}</span>
                    </p>
                  )}
                </div>
              );
            })}
          </div>

          {/* iPhone Shortcut 1-Tap Setup Card */}
          <div className="pp-as-shortcut-card" data-panel="autosync-ios-shortcut">
            <div className="pp-as-section-head">
              <div>
                <h2 style={{ display: "flex", alignItems: "center", gap: 7 }}>
                  <Smartphone size={16} aria-hidden="true" />
                  <span>{isEn ? "iPhone Shortcut 1-Tap Setup" : "iPhone 快捷指令一键配置"}</span>
                </h2>
                <p>
                  {isEn
                    ? "Share photos or text from iPhone Share Sheet straight into your Sync Inbox. Replace the placeholder token with your personal token."
                    : "在手机相册或备忘录点「分享」就能直接发到电脑同步收件箱。请将下方占位口令替换为你自己的专属口令。"}
                </p>
              </div>
            </div>

            <div className="pp-as-copy-row">
              <div className="pp-as-copy-meta">
                <span>{isEn ? "Shortcut Receiver Path" : "快捷指令接收地址"}</span>
                <code>{shortcutEndpoint}</code>
              </div>
              <div className="pp-as-copy-control">
                <button
                  type="button"
                  className="pp-as-copy-btn"
                  data-action="copy-shortcut-endpoint"
                  onClick={() => void handleCopyValue("endpoint", shortcutEndpoint)}>
                  {copyFeedback.endpoint?.visible ? (
                    <Check size={13} aria-hidden="true" />
                  ) : (
                    <Copy size={13} aria-hidden="true" />
                  )}
                  <span>{isEn ? "Copy" : "复制"}</span>
                </button>
                <output className={`pp-as-copy-tip ${copyFeedback.endpoint?.visible ? "is-visible" : ""}`}>
                  {copyFeedback.endpoint?.visible ? copyFeedback.endpoint.text : ""}
                </output>
              </div>
            </div>

            <div className="pp-as-copy-row">
              <div className="pp-as-copy-meta">
                <span>{isEn ? "Authorization Header (Placeholder)" : "身份验证头（示例占位，不含真实密钥）"}</span>
                <code>{shortcutAuthHeader}</code>
              </div>
              <div className="pp-as-copy-control">
                <button
                  type="button"
                  className="pp-as-copy-btn"
                  data-action="copy-shortcut-header"
                  onClick={() => void handleCopyValue("header", shortcutAuthHeader)}>
                  {copyFeedback.header?.visible ? (
                    <Check size={13} aria-hidden="true" />
                  ) : (
                    <Copy size={13} aria-hidden="true" />
                  )}
                  <span>{isEn ? "Copy" : "复制"}</span>
                </button>
                <output className={`pp-as-copy-tip ${copyFeedback.header?.visible ? "is-visible" : ""}`}>
                  {copyFeedback.header?.visible ? copyFeedback.header.text : ""}
                </output>
              </div>
            </div>

            <div className="pp-as-copy-row">
              <div className="pp-as-copy-meta">
                <span>{isEn ? "Default Trigger Tag" : "默认触发暗号标签"}</span>
                <code>{defaultTriggerTag}</code>
              </div>
              <div className="pp-as-copy-control">
                <button
                  type="button"
                  className="pp-as-copy-btn"
                  data-action="copy-trigger-tag"
                  onClick={() => void handleCopyValue("tag", defaultTriggerTag)}>
                  {copyFeedback.tag?.visible ? (
                    <Check size={13} aria-hidden="true" />
                  ) : (
                    <Copy size={13} aria-hidden="true" />
                  )}
                  <span>{isEn ? "Copy" : "复制"}</span>
                </button>
                <output className={`pp-as-copy-tip ${copyFeedback.tag?.visible ? "is-visible" : ""}`}>
                  {copyFeedback.tag?.visible ? copyFeedback.tag.text : ""}
                </output>
              </div>
            </div>
          </div>

          {/* Rules List + Inline Editor */}
          <div className="pp-as-section-head" style={{ marginTop: 6 }}>
            <div>
              <h2>{isEn ? "Sync Rules" : "同步规则"}</h2>
              <p>
                {isEn
                  ? "Decide where each source should sync and whether it waits for your confirmation."
                  : "为每个来源决定要同步到哪些平台，以及是否先放收件箱确认。"}
              </p>
            </div>
            <button type="button" className="pp-primary" data-action="autosync-new-rule" onClick={openCreateRuleForm}>
              <Plus size={14} aria-hidden="true" />
              <span>{isEn ? "New Rule" : "新建规则"}</span>
            </button>
          </div>

          {ruleFormOpen && (
            <form
              className="pp-as-rule-form"
              data-form="autosync-rule-editor"
              onSubmit={(e) => void handleSaveRuleForm(e)}>
              <div className="pp-as-section-head">
                <h2>
                  {ruleForm.id
                    ? isEn
                      ? "Edit Sync Rule"
                      : "编辑同步规则"
                    : isEn
                      ? "Create Sync Rule"
                      : "新建同步规则"}
                </h2>
                <button type="button" onClick={() => setRuleFormOpen(false)}>
                  <X size={14} aria-hidden="true" />
                  <span>{isEn ? "Close" : "收起"}</span>
                </button>
              </div>

              <div className="pp-as-form-row">
                <div className="pp-as-field">
                  <label htmlFor="pp-as-rule-name">{isEn ? "Rule Name" : "规则名称"}</label>
                  <input
                    id="pp-as-rule-name"
                    type="text"
                    className="pp-as-input"
                    value={ruleForm.name}
                    onChange={(e) => setRuleForm((prev) => ({ ...prev, name: e.target.value }))}
                    placeholder={isEn ? "e.g. Moments to RedNote & X" : "例如：朋友圈同步小红书和 X"}
                  />
                </div>

                <div className="pp-as-field">
                  <label htmlFor="pp-as-rule-source">{isEn ? "Source Type" : "内容来源"}</label>
                  <select
                    id="pp-as-rule-source"
                    className="pp-as-select"
                    value={ruleForm.sourceKind}
                    onChange={(e) =>
                      setRuleForm((prev) => ({ ...prev, sourceKind: e.target.value as InboundSourceKind }))
                    }>
                    {SOURCE_OPTIONS.map((opt) => (
                      <option key={opt.kind} value={opt.kind}>
                        {isEn ? opt.en : opt.zh}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="pp-as-form-row">
                <div className="pp-as-field">
                  <label htmlFor="pp-as-rule-delivery">{isEn ? "Delivery Mode" : "同步方式"}</label>
                  <select
                    id="pp-as-rule-delivery"
                    className="pp-as-select"
                    value={ruleForm.deliveryMode}
                    onChange={(e) =>
                      setRuleForm((prev) => ({ ...prev, deliveryMode: e.target.value as InboundDeliveryMode }))
                    }>
                    <option value="inbox_review">{isEn ? "Review in Inbox first" : "先放收件箱确认"}</option>
                    <option value="grace_auto">
                      {isEn ? "Auto-sync after 15m grace window" : "15 分钟冷静期自动发"}
                    </option>
                    <option value="tag_triggered">
                      {isEn ? "Only sync posts with trigger tag" : "带暗号 #同步 才触发"}
                    </option>
                  </select>
                </div>

                <div className="pp-as-field">
                  <label htmlFor="pp-as-rule-trigger">{isEn ? "Trigger Tag" : "触发暗号标签"}</label>
                  <input
                    id="pp-as-rule-trigger"
                    type="text"
                    className="pp-as-input"
                    value={ruleForm.triggerTag}
                    onChange={(e) => setRuleForm((prev) => ({ ...prev, triggerTag: e.target.value }))}
                    placeholder={isEn ? "#sync" : "#同步"}
                  />
                </div>
              </div>

              <div className="pp-as-form-row">
                <div className="pp-as-field">
                  <label htmlFor="pp-as-rule-verbatim">{isEn ? "Keep-Original Tag" : "原样不改写标签"}</label>
                  <input
                    id="pp-as-rule-verbatim"
                    type="text"
                    className="pp-as-input"
                    value={ruleForm.verbatimTag}
                    onChange={(e) => setRuleForm((prev) => ({ ...prev, verbatimTag: e.target.value }))}
                    placeholder={isEn ? "#original" : "#原文"}
                  />
                </div>

                <div className="pp-as-field" style={{ alignContent: "end" }}>
                  <label className="pp-as-switch-inline" htmlFor="pp-as-rule-enabled">
                    <input
                      id="pp-as-rule-enabled"
                      type="checkbox"
                      className="pp-as-switch"
                      checked={ruleForm.enabled}
                      onChange={(e) => setRuleForm((prev) => ({ ...prev, enabled: e.target.checked }))}
                      {...SWITCH_PROPS}
                    />
                    <span>{isEn ? "Rule active immediately" : "保存后立即生效"}</span>
                  </label>
                </div>
              </div>

              <div className="pp-as-field">
                <label>{isEn ? "Target Platforms" : "同步目标平台"}</label>
                <div className="pp-as-platform-grid">
                  {platforms.map((plat) => {
                    const checked = ruleForm.targetPlatforms.includes(plat.key);
                    return (
                      <label key={plat.key} className={`pp-as-platform-chip ${checked ? "is-checked" : ""}`}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleRulePlatform("targetPlatforms", plat.key)}
                        />
                        <span>{plat.label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="pp-as-field">
                <label>{isEn ? "Save to Library Only (Digest Platforms)" : "仅沉淀到素材库的平台"}</label>
                <div className="pp-as-platform-grid">
                  {platforms.map((plat) => {
                    const checked = ruleForm.digestPlatforms.includes(plat.key);
                    return (
                      <label
                        key={`digest-${plat.key}`}
                        className={`pp-as-platform-chip ${checked ? "is-checked" : ""}`}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleRulePlatform("digestPlatforms", plat.key)}
                        />
                        <span>{plat.label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="pp-as-card-actions-group">
                <button type="submit" className="pp-primary" disabled={savingRule}>
                  <Check size={14} aria-hidden="true" />
                  <span>{savingRule ? (isEn ? "Saving…" : "保存中…") : isEn ? "Save Rule" : "保存规则"}</span>
                </button>
                <button type="button" onClick={() => setRuleFormOpen(false)}>
                  <span>{isEn ? "Cancel" : "取消"}</span>
                </button>
              </div>
            </form>
          )}

          {(snapshot?.rules.length ?? 0) === 0 ? (
            <div className="pp-as-state-card">
              <h2>{isEn ? "No sync rules yet" : "还没有配置同步规则"}</h2>
              <p>
                {isEn
                  ? "Create your first rule to choose which platforms receive your updates."
                  : "点右上角「新建规则」，挑好来源和目标平台，以后就能省心自动同步。"}
              </p>
            </div>
          ) : (
            <div className="pp-as-rule-list">
              {(snapshot?.rules ?? []).map((rule) => {
                const toggleId = `pp-as-rule-toggle-${rule.id}`;
                return (
                  <div key={rule.id} className="pp-as-rule-card" data-rule-id={rule.id}>
                    <div className="pp-as-rule-head">
                      <div className="pp-as-card-badges">
                        <strong>{rule.name}</strong>
                        <span className="pp-as-badge is-source">{getSourceLabel(rule.sourceKind, isEn)}</span>
                        <span className="pp-as-badge">{getDeliveryModeLabel(rule.deliveryMode, isEn)}</span>
                      </div>

                      <div className="pp-as-card-actions-group">
                        <label className="pp-as-switch-inline" htmlFor={toggleId}>
                          <input
                            id={toggleId}
                            type="checkbox"
                            className="pp-as-switch"
                            checked={rule.enabled}
                            disabled={busyKey === `rule:${rule.id}`}
                            onChange={(e) => void handleToggleRuleEnabled(rule, e.target.checked)}
                            {...SWITCH_PROPS}
                          />
                          <span className="pp-as-sr-only">
                            {isEn ? `Toggle rule ${rule.name}` : `开关规则 ${rule.name}`}
                          </span>
                        </label>
                        <button type="button" onClick={() => openEditRuleForm(rule)}>
                          <Pencil size={13} aria-hidden="true" />
                          <span>{isEn ? "Edit" : "编辑"}</span>
                        </button>
                        <button
                          type="button"
                          className="pp-danger"
                          onClick={() => setConfirmState({ kind: "delete_rule", id: rule.id, label: rule.name })}>
                          <Trash2 size={13} aria-hidden="true" />
                          <span>{isEn ? "Delete" : "删除"}</span>
                        </button>
                      </div>
                    </div>

                    <div className="pp-as-rule-chips">
                      {rule.targetPlatforms.map((plat) => (
                        <span key={plat} className="pp-as-badge">
                          {platformLabelMap.get(plat) || plat}
                        </span>
                      ))}
                      {rule.digestPlatforms.map((plat) => (
                        <span key={`d-${plat}`} className="pp-as-badge is-lane-digest">
                          {platformLabelMap.get(plat) || plat} · {isEn ? "Library" : "素材库"}
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: SAFETY & ECHO LOG */}
      {activeTab === "log" && (
        <div className="pp-as-section" data-panel="autosync-log">
          <div className="pp-as-section-head">
            <div>
              <h2>{isEn ? "Safety & Duplicate Protection Log" : "安全拦截与防重复记录"}</h2>
              <p>
                {isEn
                  ? "Every privacy block, duplicate echo stop, and automatic cancellation is recorded here transparently."
                  : "所有隐私保护拦截、防重复回声拦截与原帖撤回记录都会清晰留档，让你随时放心核对。"}
              </p>
            </div>
          </div>

          {(snapshot?.audit.length ?? 0) === 0 ? (
            <div className="pp-as-state-card">
              <span className="pp-as-state-icon">
                <ShieldCheck size={18} aria-hidden="true" />
              </span>
              <h2>{isEn ? "No safety events recorded yet" : "暂无安全拦截记录"}</h2>
              <p>
                {isEn
                  ? "Once Auto-Sync starts checking your sources, every sync and safety protection event will show up here."
                  : "开启自动同步后，每一次成功同步、隐私拦截和防重复保护都会显示在这里。"}
              </p>
            </div>
          ) : (
            <div className="pp-as-log-panel">
              <ul className="pp-as-log-list">
                {(snapshot?.audit ?? []).map((entry) => {
                  const badge = getAuditBadge(entry.action, isEn);
                  return (
                    <li key={entry.id} className="pp-as-log-row">
                      <span className="pp-as-log-time">{formatTimeShort(entry.at, isEn)}</span>
                      <span className={`pp-as-badge ${badge.className}`}>{badge.label}</span>
                      <span className="pp-as-log-summary">
                        {localizeAuditSummary(entry, isEn)}
                        <span className="pp-as-log-source">· {getSourceLabel(entry.sourceKind, isEn)}</span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Native <dialog> Confirmation Modal (NO role="dialog" / aria-modal; safe Cancel has autoFocus) */}
      <dialog
        ref={confirmDialogRef}
        className="pp-as-dialog"
        data-dialog="autosync-confirm"
        aria-labelledby="pp-as-confirm-title"
        onClose={() => {
          if (confirmDialogRef.current) {
            confirmDialogRef.current.returnValue = "";
          }
          setConfirmState(null);
        }}>
        {confirmState && (
          <div>
            <div className="pp-as-dialog-head">
              <h2 id="pp-as-confirm-title">
                {confirmState.kind === "reject_inbox"
                  ? isEn
                    ? "Ignore this captured post?"
                    : "确认忽略这条内容？"
                  : isEn
                    ? "Delete this sync rule?"
                    : "确认删除这条同步规则？"}
              </h2>
            </div>
            <div className="pp-as-dialog-body">
              {confirmState.kind === "reject_inbox"
                ? isEn
                  ? `"${confirmState.label}" will not be synced to other platforms. Your original post stays untouched.`
                  : `「${confirmState.label}」将被移出待同步列表，不会发往其他平台，原帖本身不受任何影响。`
                : isEn
                  ? `Deleting "${confirmState.label}" stops future auto-sync from this rule. Existing scheduled posts are unaffected.`
                  : `删除规则「${confirmState.label}」后，该来源将不再按此规则自动同步，已排期内容不受影响。`}
            </div>
            <div className="pp-as-dialog-foot">
              <button
                ref={confirmCancelRef}
                type="button"
                data-action="autosync-confirm-cancel"
                onClick={() => confirmDialogRef.current?.close()}>
                <span>{isEn ? "Cancel" : "取消"}</span>
              </button>
              <button
                type="button"
                className="pp-danger"
                data-action="autosync-confirm-proceed"
                disabled={busyKey === `confirm:${confirmState.id}`}
                onClick={() => void handleConfirmDestructive()}>
                <span>
                  {confirmState.kind === "reject_inbox"
                    ? isEn
                      ? "Yes, ignore"
                      : "确认忽略"
                    : isEn
                      ? "Yes, delete"
                      : "确认删除"}
                </span>
              </button>
            </div>
          </div>
        )}
      </dialog>
    </section>
  );
}
