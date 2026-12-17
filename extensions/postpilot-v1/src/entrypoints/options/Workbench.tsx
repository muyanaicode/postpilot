// PostPilot v1.0 — Clean-Room Multi-Channel Publishing Workbench.
// Direction: Linear-inspired | Primary: --accent | Single Focus: Master Draft & 3-Tier Channel Matrix.
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { BrandMark } from "../../components/BrandMark";
import { adaptForPlatform, buildStaggeredSchedule } from "../../core/adapt";
import { UI_COPY, type UiLang, detectInitialLang } from "../../core/i18n";
import { type StoredLocalMediaRef, putLocalMediaFile } from "../../core/media";
import {
  type BillingReadinessSnapshot,
  type PlgLocalState,
  type PlgOffersSnapshot,
  activateLifetimeLicense,
  buildOfflineOffersSnapshot,
  buildReferralCode,
  emitPlgEvent,
  evaluateDeliveryGate,
  fetchBillingReadiness,
  fetchPlgOffers,
  getTodayUsageCount,
  loadPlgState,
  recordDeliveryUsage,
  setEfficiencySignature,
} from "../../core/plg";
import {
  type ChannelOverride,
  type DeliveryTask,
  type MasterDraft,
  listDrafts,
  listTasks,
  saveDraft,
  saveTask,
} from "../../core/storage";
import { type VocCategory, installGlobalErrorReporter, submitVocFeedback } from "../../core/telemetry";
import {
  type ActiveRecipeState,
  DEFAULT_RECIPE_CLOUD_URL,
  getActiveRecipeState,
  syncRecipesFromCloud,
} from "../../recipes/store";
import type { ContentKind, EngineMode, PlatformDomRecipe } from "../../recipes/types";

const ENGINE_LABELS: Record<UiLang, Record<EngineMode, string>> = {
  zh: {
    "dom-recipe": "DOM 配方引擎",
    biliup: "Biliup 协议引擎",
    cdp: "CDP 授信引擎",
  },
  en: {
    "dom-recipe": "DOM Recipe Engine",
    biliup: "Biliup Protocol Engine",
    cdp: "CDP Trusted Engine",
  },
};

const STATUS_LABELS: Record<UiLang, Record<string, string>> = {
  zh: {
    queued: "排队中",
    running: "静默执行中",
    confirmed_published: "已排期确认",
    saved_draft: "已安全存草稿",
    login_required: "需重新扫码登录",
    failed: "执行中断",
    completed: "已完成",
    partial: "部分完成",
  },
  en: {
    queued: "Queued",
    running: "Running Silently",
    confirmed_published: "Scheduled",
    saved_draft: "Saved Draft",
    login_required: "Login Required",
    failed: "Interrupted",
    completed: "Completed",
    partial: "Partial",
  },
};

function defaultScheduleIso(): string {
  const d = new Date(Date.now() + 3 * 3600 * 1000);
  d.setMinutes(0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readUrlParams(): { q: string; engine: string; view: "compose" | "ledger" } {
  const params = new URLSearchParams(window.location.search);
  const view = params.get("view") === "ledger" ? "ledger" : "compose";
  return {
    q: params.get("q") || "",
    engine: params.get("engine") || "all",
    view,
  };
}

export function Workbench(): React.JSX.Element {
  const initialUrl = useMemo(() => readUrlParams(), []);

  const [lang, setLang] = useState<UiLang>(detectInitialLang);
  const t = UI_COPY[lang];

  const [loading, setLoading] = useState(true);
  const [recipeState, setRecipeState] = useState<ActiveRecipeState | null>(null);
  const [plgState, setPlgState] = useState<PlgLocalState | null>(null);
  const [plgOffers, setPlgOffers] = useState<PlgOffersSnapshot>(() => buildOfflineOffersSnapshot(detectInitialLang()));
  const [tasks, setTasks] = useState<DeliveryTask[]>([]);
  const [savedDraftCount, setSavedDraftCount] = useState(0);

  // Composer state (never cleared on validation error)
  const [startedDraft, setStartedDraft] = useState(true);
  const [kind, setKind] = useState<ContentKind>("video");
  const [title, setTitle] = useState("中国 SaaS 十年复盘：产品化与交付边界");
  const [content, setContent] = useState(
    "一份母稿按全球与国内渠道字数、标签与封面比例自动收敛，在后台静默窗口错峰排期发布，帮助创作者持续触达客户并放大推荐增长。",
  );
  const [tagsText, setTagsText] = useState("SaaS复盘, 效率工具, 内容增长");
  const [mediaUrl, setMediaUrl] = useState("");
  const [coverUrl, setCoverUrl] = useState("");
  const [localMedia, setLocalMedia] = useState<StoredLocalMediaRef | null>(null);
  const [localCover, setLocalCover] = useState<StoredLocalMediaRef | null>(null);
  const [selectedPlatforms, setSelectedPlatforms] = useState<string[]>([
    "VIDEO_DOUYIN",
    "VIDEO_REDNOTE",
    "VIDEO_BILIBILI",
  ]);
  const [autoPublish, setAutoPublish] = useState(false);
  const [staggerStart, setStaggerStart] = useState(defaultScheduleIso);
  const [staggerMinutes, setStaggerMinutes] = useState(25);
  const [overrides, setOverrides] = useState<Record<string, ChannelOverride>>({});
  const [activeOverridePlatform, setActiveOverridePlatform] = useState<string>("");

  // Filter & view state (URL synced)
  const [searchQuery, setSearchQuery] = useState(initialUrl.q);
  const [engineFilter, setEngineFilter] = useState(initialUrl.engine);
  const [activeView, setActiveView] = useState<"compose" | "ledger">(initialUrl.view);
  const [theme, setTheme] = useState<"system" | "light" | "dark">("system");

  // Pending, error, feedback & 5s Undo state
  const [syncingRecipes, setSyncingRecipes] = useState(false);
  const [delivering, setDelivering] = useState(false);
  const [banner, setBanner] = useState<{ tone: "ok" | "warn" | "danger"; text: string } | null>(null);
  const [undoSnapshot, setUndoSnapshot] = useState<{
    title: string;
    content: string;
    tagsText: string;
    mediaUrl: string;
    coverUrl: string;
    selectedPlatforms: string[];
  } | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");

  // PLG Buyout & License activation state
  const [buyoutReason, setBuyoutReason] = useState<string>("");
  const [billingReadiness, setBillingReadiness] = useState<BillingReadinessSnapshot | null>(null);
  const [licenseKeyInput, setLicenseKeyInput] = useState("");
  const [refCodeInput, setRefCodeInput] = useState("");
  const [activatingLicense, setActivatingLicense] = useState(false);
  const [licenseFeedback, setLicenseFeedback] = useState<{ tone: "ok" | "danger"; text: string } | null>(null);

  // VOC feedback dialog state
  const [vocCategory, setVocCategory] = useState<VocCategory>("bug");
  const [vocPlatform, setVocPlatform] = useState<string>("VIDEO_REDNOTE");
  const [vocMessage, setVocMessage] = useState<string>("");
  const [submittingVoc, setSubmittingVoc] = useState(false);
  const [vocFeedback, setVocFeedback] = useState<{ tone: "ok" | "danger"; text: string } | null>(null);

  // Refs for native <dialog>, forms & local file pickers
  const formRef = useRef<HTMLFormElement | null>(null);
  const licenseFormRef = useRef<HTMLFormElement | null>(null);
  const vocFormRef = useRef<HTMLFormElement | null>(null);
  const videoFileInputRef = useRef<HTMLInputElement | null>(null);
  const coverFileInputRef = useRef<HTMLInputElement | null>(null);
  const publishDialogRef = useRef<HTMLDialogElement | null>(null);
  const clearDialogRef = useRef<HTMLDialogElement | null>(null);
  const buyoutDialogRef = useRef<HTMLDialogElement | null>(null);
  const vocDialogRef = useRef<HTMLDialogElement | null>(null);
  const undoTimerRef = useRef<number | null>(null);
  const recipeVersionRef = useRef<number>(0);

  // Sync URL query params for filter/view/lang state
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (searchQuery) params.set("q", searchQuery);
    else params.delete("q");
    if (engineFilter !== "all") params.set("engine", engineFilter);
    else params.delete("engine");
    if (activeView !== "compose") params.set("view", activeView);
    else params.delete("view");
    params.set("lang", lang);
    const nextSearch = params.toString();
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}`;
    window.history.replaceState(null, "", nextUrl);
    try {
      globalThis.localStorage?.setItem("postpilot.v1.lang", lang);
    } catch {
      // ignore
    }
  }, [searchQuery, engineFilter, activeView, lang]);

  // Apply explicit theme override when chosen
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", theme);
  }, [theme]);

  // Install global anonymized runtime error reporter
  useEffect(() => {
    return installGlobalErrorReporter(() => ({ recipeVersion: recipeVersionRef.current }));
  }, []);

  // Refresh dynamic PLG offers whenever language switches
  useEffect(() => {
    let active = true;
    void fetchPlgOffers(lang).then((snap) => {
      if (active) setPlgOffers(snap);
    });
    return () => {
      active = false;
    };
  }, [lang]);

  // Initial load of verified Ed25519 recipes + local drafts + ledger + PLG state (strictly local-first, zero network block)
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [recipes, drafts, existingTasks, plg] = await Promise.all([
          getActiveRecipeState(),
          listDrafts(),
          listTasks(),
          loadPlgState(),
        ]);
        if (!active) return;
        setRecipeState(recipes);
        recipeVersionRef.current = recipes.envelope.version;
        setSavedDraftCount(drafts.length);
        setTasks(existingTasks);
        setPlgState(plg);
        if (drafts.length > 0 && new URLSearchParams(window.location.search).get("empty") !== "1") {
          const latest = drafts[0];
          setTitle(latest.title);
          setContent(latest.content);
          setTagsText(latest.tags.join(", "));
          setKind(latest.kind);
          setMediaUrl(latest.mediaUrl.startsWith("idb://") ? "" : latest.mediaUrl);
          setCoverUrl(latest.coverUrl.startsWith("idb://") ? "" : latest.coverUrl);
          if (latest.selectedPlatforms.length > 0) setSelectedPlatforms(latest.selectedPlatforms);
          setOverrides(latest.overrides || {});
        } else if (new URLSearchParams(window.location.search).get("empty") === "1") {
          setStartedDraft(false);
          setTitle("");
          setContent("");
          setTagsText("");
          setSelectedPlatforms([]);
        }
      } catch (err) {
        if (!active) return;
        setBanner({
          tone: "danger",
          text:
            lang === "zh"
              ? `配方验签初始化失败：${err instanceof Error ? err.message : String(err)}。请检查云端配方或重试热更新。`
              : `Recipe verification failed: ${err instanceof Error ? err.message : String(err)}. Retry cloud sync.`,
        });
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // Sync ARIA aria-invalid & aria-describedby with :user-invalid (validate-input-after-interaction)
  const syncFieldAria = (el: HTMLInputElement | HTMLTextAreaElement, announce: boolean) => {
    const isInvalid = !el.validity.valid;
    const errorId = el.dataset.error || "";
    const existingIds = (el.getAttribute("aria-describedby") || "").split(/\s+/).filter((id) => id && id !== errorId);
    if (isInvalid) {
      el.classList.add("user-invalid-fallback");
      el.setAttribute("aria-invalid", "true");
      if (errorId) existingIds.push(errorId);
      if (announce && errorId) {
        const errNode = document.getElementById(errorId);
        if (errNode) setLiveAnnouncement(errNode.textContent || "");
      }
    } else {
      el.classList.remove("user-invalid-fallback");
      el.setAttribute("aria-invalid", "false");
    }
    if (existingIds.length) el.setAttribute("aria-describedby", existingIds.join(" "));
    else el.removeAttribute("aria-describedby");
  };

  const platforms = recipeState?.envelope.payload.platforms ?? [];
  const isPaidPlan = plgState ? plgState.license.planId !== "free" : false;
  const usedToday = plgState ? getTodayUsageCount(plgState) : 0;
  const remainingToday = Math.max(0, plgOffers.free.dailyDeliveries - usedToday);
  const referralCode = plgState ? buildReferralCode(plgState.installId) : "ref_postpilot";

  const filteredPlatforms = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return platforms.filter((p) => {
      const engineOk =
        engineFilter === "all" || p.preferredEngine === engineFilter || p.fallbackEngine === engineFilter;
      if (!engineOk) return false;
      if (!q) return true;
      return p.displayName.toLowerCase().includes(q) || p.platformId.toLowerCase().includes(q);
    });
  }, [platforms, searchQuery, engineFilter]);

  const tagsList = useMemo(
    () =>
      tagsText
        .split(/[,，\s]+/)
        .map((tag) => tag.replace(/^#/, "").trim())
        .filter(Boolean),
    [tagsText],
  );

  const scheduleMap = useMemo(
    () => buildStaggeredSchedule(selectedPlatforms, staggerStart, staggerMinutes),
    [selectedPlatforms, staggerStart, staggerMinutes],
  );

  const openBuyoutModal = (reasonText = "", triggerEvent = false) => {
    setBuyoutReason(reasonText);
    setLicenseFeedback(null);
    void fetchBillingReadiness().then((rd) => {
      if (rd) setBillingReadiness(rd);
    });
    if (triggerEvent) {
      void emitPlgEvent("quota_wall_shown", { reason: reasonText.slice(0, 80) });
    }
    buyoutDialogRef.current?.showModal();
  };

  const openVocModal = (presetCategory: VocCategory = "bug", presetPlatform = "", presetMsg = "") => {
    setVocCategory(presetCategory);
    if (presetPlatform) setVocPlatform(presetPlatform);
    if (presetMsg) setVocMessage(presetMsg);
    setVocFeedback(null);
    vocDialogRef.current?.showModal();
  };

  const togglePlatform = (platformId: string) => {
    const alreadySelected = selectedPlatforms.includes(platformId);
    if (alreadySelected) {
      setSelectedPlatforms((prev) => prev.filter((id) => id !== platformId));
      return;
    }
    const nextCount = selectedPlatforms.length + 1;
    if (!isPaidPlan && nextCount > plgOffers.free.maxPlatformsPerDelivery) {
      openBuyoutModal(
        lang === "zh"
          ? `免费版单次支持 ${plgOffers.free.maxPlatformsPerDelivery} 个渠道；一次买断解锁全部 ${platforms.length} 个全球与国内渠道矩阵同步及自动排期。`
          : `Free tier supports up to ${plgOffers.free.maxPlatformsPerDelivery} channels per delivery. Unlock all ${platforms.length} global & domestic channels with a one-time buyout.`,
        true,
      );
      return;
    }
    setSelectedPlatforms((prev) => [...prev, platformId]);
  };

  const handleToggleAutoPublish = () => {
    if (!autoPublish && !isPaidPlan && !plgOffers.free.scheduleEnabled) {
      openBuyoutModal(
        lang === "zh"
          ? "免费版默认安全填充草稿；解锁终身买断版即可开启已验真平台的静默错峰排期与 AI 助手自动调用。"
          : "Free tier runs in safe draft-fill mode. Unlock Lifetime Buyout to enable silent staggered scheduling and AI assistant automation.",
        true,
      );
      return;
    }
    setAutoPublish((prev) => !prev);
  };

  const handlePickLocalFile = async (slot: "video" | "cover", file: File | null | undefined) => {
    if (!file) return;
    try {
      const ref = await putLocalMediaFile(file);
      if (slot === "video") {
        setLocalMedia(ref);
      } else {
        setLocalCover(ref);
      }
      setBanner({
        tone: "ok",
        text:
          lang === "zh"
            ? `已载入本地${slot === "video" ? "视频" : "封面"}：${ref.name}（${formatBytes(ref.sizeBytes)}），投递时自动通过同源安全存储上传。`
            : `Loaded local ${slot}: ${ref.name} (${formatBytes(ref.sizeBytes)}). Ready for silent background upload.`,
      });
    } catch (err) {
      setBanner({
        tone: "danger",
        text:
          lang === "zh"
            ? `读取本地文件失败：${err instanceof Error ? err.message : String(err)}`
            : `Failed to load local file: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };

  const handleLoadSample = () => {
    setStartedDraft(true);
    setKind("video");
    if (lang === "zh") {
      setTitle("为什么我们用一次性买断替代按月订阅的社媒排期工具");
      setContent(
        "创作者每周在 8 个平台重复上传、改封面、调字数要花掉 4 小时。写一次母稿，自动适配全球与国内平台字数与封面比例，静默后台完成草稿与排期，把时间留给赢得客户与增长。",
      );
      setTagsText("创作者工具, 内容增长, 效率复盘");
    } else {
      setTitle("Why We Replaced $432/yr Social Schedulers With a One-Time Buyout");
      setContent(
        "Stop paying recurring subscriptions and link taxes just to cross-post your own content. Write once, adapt length and cover aspect ratios per channel, and deliver silently in the background to grow customers and inbound leads.",
      );
      setTagsText("CreatorTools, Growth, IndieHackers");
    }
    setSelectedPlatforms(["VIDEO_DOUYIN", "VIDEO_REDNOTE", "DYNAMIC_X"]);
    void emitPlgEvent("first_draft_adapted", { source: "sample_button" });
    setBanner({
      tone: "ok",
      text:
        lang === "zh"
          ? "已载入示例母稿与 3 个渠道，右侧已实时完成字数与标签适配。可直接点击复制或静默投递体验。"
          : "Loaded sample draft across 3 channels with instant adaptation preview on the right.",
    });
  };

  const handleCopyPlatformAdapted = async (platform: PlatformDomRecipe) => {
    const adapted = adaptForPlatform({ title, content, tags: tagsList }, platform, overrides[platform.platformId]);
    const tagLine = adapted.tags.length > 0 ? `\n${adapted.tags.map((tg) => `#${tg}`).join(" ")}` : "";
    const text = adapted.title
      ? `${adapted.title}\n\n${adapted.content}${tagLine}`.trim()
      : `${adapted.content}${tagLine}`.trim();
    try {
      await navigator.clipboard.writeText(text);
      setBanner({
        tone: "ok",
        text:
          lang === "zh"
            ? `已复制「${platform.displayName}」合规适配文案（${text.length} 字），可直接前往后台粘贴发布。`
            : `Copied adapted copy for ${platform.displayName} (${text.length} chars).`,
      });
    } catch {
      setBanner({
        tone: "warn",
        text: lang === "zh" ? "剪贴板权限受限，请手动选中复制。" : "Clipboard access denied; copy manually.",
      });
    }
  };

  const handleCopyTimeSavedReceipt = async (task: DeliveryTask) => {
    const savedMins = Math.max(8, task.targets.length * 8);
    const names = task.targets.map((tg) => tg.displayName).join(" / ");
    const msg =
      lang === "zh"
        ? `刚刚用 PostPilot 在无焦点后台一次把《${task.title}》同步适配到 ${names} 共 ${task.targets.length} 个平台，省下约 ${savedMins} 分钟机械搬运，告别按月订阅费。用我的邀请码 ${referralCode} 激活双方各得 ${plgOffers.referral.inviteeBonusCredits} 生图积分。`
        : `Just synced "${task.title}" across ${task.targets.length} channels (${names}) silently in the background with PostPilot — saved ~${savedMins} min with zero monthly SaaS subscription. Use invite code ${referralCode} for ${plgOffers.referral.inviteeBonusCredits} bonus cover credits.`;
    try {
      await navigator.clipboard.writeText(msg);
      void emitPlgEvent("referral_copied", { source: "time_saved_receipt", channels: task.targets.length });
      setBanner({
        tone: "ok",
        text:
          lang === "zh"
            ? `已复制省时战报（约省 ${savedMins} 分钟，含您的邀请码 ${referralCode}），欢迎分享到 X / 小红书 / 朋友圈。`
            : `Copied time-saved receipt (~${savedMins} min saved, invite code ${referralCode}).`,
      });
    } catch {
      setBanner({
        tone: "warn",
        text: lang === "zh" ? "剪贴板不可用，请稍后重试。" : "Clipboard unavailable.",
      });
    }
  };

  const handleSyncCloudRecipes = async () => {
    setSyncingRecipes(true);
    setBanner(null);
    try {
      let updated: ActiveRecipeState;
      if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
        const res = (await chrome.runtime.sendMessage({
          type: "PPV1_SYNC_RECIPES",
          payload: { endpoint: DEFAULT_RECIPE_CLOUD_URL },
        })) as { ok?: boolean; recipes?: ActiveRecipeState; error?: string };
        if (!res?.ok || !res.recipes) throw new Error(res?.error || "云端配方响应异常");
        updated = res.recipes;
      } else {
        updated = await syncRecipesFromCloud(DEFAULT_RECIPE_CLOUD_URL);
      }
      setRecipeState(updated);
      recipeVersionRef.current = updated.envelope.version;
      setBanner({
        tone: "ok",
        text:
          lang === "zh"
            ? `已热更新并完成 Ed25519 验签（版本 ${updated.envelope.version}，覆盖 ${updated.envelope.payload.platforms.length} 个全球与国内渠道）。`
            : `Cloud recipes verified via Ed25519 (v${updated.envelope.version}, ${updated.envelope.payload.platforms.length} channels).`,
      });
    } catch (err) {
      setBanner({
        tone: "danger",
        text:
          lang === "zh"
            ? `云端配方同步未完成（${err instanceof Error ? err.message : String(err)}）。当前继续使用本地已验签基线配方。`
            : `Cloud recipe sync skipped (${err instanceof Error ? err.message : String(err)}). Using verified local baseline.`,
      });
    } finally {
      setSyncingRecipes(false);
    }
  };

  const handleSaveDraft = async () => {
    const form = formRef.current;
    if (form && !form.checkValidity()) {
      const firstInvalid = form.querySelector<HTMLInputElement | HTMLTextAreaElement>(":invalid");
      if (firstInvalid) {
        syncFieldAria(firstInvalid, true);
        firstInvalid.focus();
      }
      setBanner({
        tone: "danger",
        text:
          lang === "zh"
            ? "请先补全标红的必填字段；已输入的草稿内容已完整保留。"
            : "Please fix highlighted required fields; your draft content is preserved.",
      });
      return;
    }
    const saved: MasterDraft = await saveDraft({
      title,
      content,
      tags: tagsList,
      kind,
      mediaUrl: localMedia?.uri || mediaUrl,
      coverUrl: localCover?.uri || coverUrl,
      selectedPlatforms,
      autoPublish,
      staggerStartIso: staggerStart,
      staggerIntervalMinutes: staggerMinutes,
      overrides,
    });
    const all = await listDrafts();
    setSavedDraftCount(all.length);
    setBanner({
      tone: "ok",
      text:
        lang === "zh"
          ? `母稿已保存至本机（版本 v${saved.version}，已选 ${selectedPlatforms.length} 个分发渠道）。`
          : `Master draft saved locally (v${saved.version}, ${selectedPlatforms.length} channels selected).`,
    });
  };

  const openPublishConfirm = () => {
    const form = formRef.current;
    if (form && !form.checkValidity()) {
      const firstInvalid = form.querySelector<HTMLInputElement | HTMLTextAreaElement>(":invalid");
      if (firstInvalid) {
        syncFieldAria(firstInvalid, true);
        firstInvalid.focus();
      }
      setBanner({
        tone: "danger",
        text:
          lang === "zh"
            ? "请先完善标题与正文，再发起多平台投递；当前输入未丢失。"
            : "Please fill required title and body first; your input is intact.",
      });
      return;
    }
    if (selectedPlatforms.length === 0) {
      setBanner({
        tone: "warn",
        text:
          lang === "zh"
            ? "请至少勾选 1 个目标渠道，再发起静默后台投递。"
            : "Select at least 1 target channel before delivering.",
      });
      return;
    }
    if (plgState) {
      const gate = evaluateDeliveryGate(plgState, plgOffers, {
        platformCount: selectedPlatforms.length,
        autoPublish,
      });
      if (!gate.allowed) {
        const msg =
          gate.reason === "DAILY_QUOTA_REACHED"
            ? lang === "zh"
              ? `今日免费体验额度（${plgOffers.free.dailyDeliveries} 次/天）已用完。一次买断即可不限次静默投递，永久免月费。`
              : `Daily free quota (${plgOffers.free.dailyDeliveries}/day) reached. Unlock unlimited deliveries with a one-time buyout.`
            : gate.reason === "MAX_PLATFORMS_EXCEEDED"
              ? lang === "zh"
                ? `免费版单次支持最多 ${plgOffers.free.maxPlatformsPerDelivery} 个渠道；解锁终身买断版即可全渠道一键分发。`
                : `Free tier supports up to ${plgOffers.free.maxPlatformsPerDelivery} channels per batch. Upgrade to unlock all channels.`
              : lang === "zh"
                ? "免费版默认安全落草稿；解锁终身买断版即可开启已验真平台的静默错峰排期。"
                : "Silent scheduled auto-publish requires Lifetime Buyout; Free tier stays draft-safe.";
        openBuyoutModal(msg, true);
        return;
      }
    }
    publishDialogRef.current?.showModal();
  };

  const executeDelivery = async () => {
    setDelivering(true);
    setBanner(null);
    try {
      const sigTail =
        plgState?.efficiencySignatureEnabled === true
          ? lang === "zh"
            ? `\n\n— 由 PostPilot 静默同步（邀请码 ${referralCode}）`
            : `\n\n— Synced silently with PostPilot (Invite ${referralCode})`
          : "";
      const outboundContent = `${content}${sigTail}`.trim();
      const effectiveMediaUrl = localMedia?.uri || mediaUrl;
      const effectiveCoverUrl = localCover?.uri || coverUrl;
      const payload = {
        platforms: selectedPlatforms.map((name) => ({ name })),
        isAutoPublish: autoPublish,
        data: {
          title,
          content: outboundContent,
          tags: tagsList,
          mediaUrl: effectiveMediaUrl,
          coverUrl: effectiveCoverUrl,
          scheduledAt: scheduleMap[selectedPlatforms[0]],
        },
      };
      let task: DeliveryTask;
      if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
        const res = (await chrome.runtime.sendMessage({ type: "PPV1_PUBLISH", payload })) as {
          ok?: boolean;
          task?: DeliveryTask;
          error?: string;
        };
        if (!res?.ok || !res.task) throw new Error(res?.error || "后台工作窗投递创建失败");
        task = res.task;
      } else {
        const version = recipeState?.envelope.version ?? 0;
        task = await saveTask({
          id: `ppv1-preview-${Date.now().toString(36)}`,
          draftId: "local-preview",
          title,
          autoPublish,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          status: "completed",
          targets: selectedPlatforms.map((pid) => {
            const p = platforms.find((item) => item.platformId === pid);
            const willPublish = autoPublish && Boolean(p?.verifiedPublish);
            return {
              platformId: pid,
              displayName: p?.displayName || pid,
              engineUsed: overrides[pid]?.engine || p?.preferredEngine || "dom-recipe",
              recipeVersion: version,
              status: willPublish ? "confirmed_published" : "saved_draft",
              scheduledAt: p?.supportsNativeSchedule ? scheduleMap[pid] : undefined,
              detail: willPublish ? "已按静默排期配方入队" : "安全草稿护栏生效：已适配并预填草稿，请人工核对后发出",
              manageUrl: p?.manageUrl,
              updatedAt: Date.now(),
            };
          }),
        });
      }
      const nextPlg = await recordDeliveryUsage();
      setPlgState(nextPlg);
      setTasks((prev) => [task, ...prev.filter((item) => item.id !== task.id)]);
      setActiveView("ledger");
      setBanner({
        tone: "ok",
        text:
          lang === "zh"
            ? `已启动静默后台投递（共 ${task.targets.length} 个渠道），窗口不抢占前台焦点。任一渠道均可随时点击兜底复制。`
            : `Started silent background delivery across ${task.targets.length} channels without stealing screen focus.`,
      });
    } catch (err) {
      setBanner({
        tone: "danger",
        text:
          lang === "zh"
            ? `投递启动失败：${err instanceof Error ? err.message : String(err)}。母稿内容完整保留，可修正后重试。`
            : `Delivery failed: ${err instanceof Error ? err.message : String(err)}. Your draft is preserved.`,
      });
    } finally {
      setDelivering(false);
    }
  };

  const handleActivateLicense = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = licenseFormRef.current;
    if (form && !form.checkValidity()) {
      const firstInvalid = form.querySelector<HTMLInputElement>(":invalid");
      if (firstInvalid) {
        syncFieldAria(firstInvalid, true);
        firstInvalid.focus();
      }
      return;
    }
    setActivatingLicense(true);
    setLicenseFeedback(null);
    const res = await activateLifetimeLicense(licenseKeyInput, refCodeInput);
    setActivatingLicense(false);
    if (!res.ok || !res.state) {
      setLicenseFeedback({ tone: "danger", text: res.error || "授权激活失败" });
      return;
    }
    setPlgState(res.state);
    setLicenseKeyInput("");
    setRefCodeInput("");
    const bonusNote =
      res.bonusCreditsGranted && res.bonusCreditsGranted > 0
        ? `，已到账 ${res.bonusCreditsGranted + (res.referralBonusGranted || 0)} AI 封面积分`
        : "";
    const msg =
      lang === "zh"
        ? `激活成功！已解锁 ${res.state.license.planNameZh}（设备 ${res.state.license.usedDevices}/${res.state.license.maxDevices}）${bonusNote}。`
        : `Activated ${res.state.license.planNameEn} (Device ${res.state.license.usedDevices}/${res.state.license.maxDevices}).`;
    setLicenseFeedback({ tone: "ok", text: msg });
    setBanner({ tone: "ok", text: msg });
    setLiveAnnouncement(msg);
  };

  const handleSubmitVoc = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = vocFormRef.current;
    if (form && !form.checkValidity()) {
      const firstInvalid = form.querySelector<HTMLTextAreaElement | HTMLInputElement>(":invalid");
      if (firstInvalid) {
        syncFieldAria(firstInvalid, true);
        firstInvalid.focus();
      }
      return;
    }
    setSubmittingVoc(true);
    setVocFeedback(null);
    const lastFailed = tasks[0]?.targets.find((item) => item.status === "failed");
    const res = await submitVocFeedback({
      category: vocCategory,
      title: vocCategory === "new_platform" ? `申请接入新平台：${vocPlatform}` : `${vocCategory}:${vocPlatform}`,
      message: vocMessage,
      platformId: vocPlatform,
      requestedPlatform: vocCategory === "new_platform" ? vocPlatform : undefined,
      recipeVersion: recipeState?.envelope.version ?? 0,
      lastFailedStep: lastFailed?.stepReached,
    });
    setSubmittingVoc(false);
    if (!res.ok) {
      setVocFeedback({
        tone: "danger",
        text:
          lang === "zh"
            ? `提交未完成（${res.error}），您的反馈文字已完整保留，可稍后重试。`
            : `Submission failed (${res.error}). Your text is preserved.`,
      });
      return;
    }
    const okMsg =
      lang === "zh"
        ? `已收到反馈（单号 ${res.ticketId}），已自动脱敏并进入智能分诊队列。`
        : `Feedback received (Ticket ${res.ticketId}) and queued for automated triage.`;
    setVocMessage("");
    setBanner({ tone: "ok", text: okMsg });
    setLiveAnnouncement(okMsg);
    vocDialogRef.current?.close("submitted");
  };

  const handlePublishDialogClose = (event: React.SyntheticEvent<HTMLDialogElement>) => {
    const dialog = event.currentTarget;
    const choice = dialog.returnValue;
    dialog.returnValue = "";
    if (choice === "confirm-deliver") {
      void executeDelivery();
    }
  };

  const handleClearDialogClose = (event: React.SyntheticEvent<HTMLDialogElement>) => {
    const dialog = event.currentTarget;
    const choice = dialog.returnValue;
    dialog.returnValue = "";
    if (choice === "confirm-clear") {
      const snap = { title, content, tagsText, mediaUrl, coverUrl, selectedPlatforms: [...selectedPlatforms] };
      setUndoSnapshot(snap);
      setTitle("");
      setContent("");
      setTagsText("");
      setMediaUrl("");
      setCoverUrl("");
      setLocalMedia(null);
      setLocalCover(null);
      setSelectedPlatforms([]);
      setOverrides({});
      setStartedDraft(false);
      if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = window.setTimeout(() => setUndoSnapshot(null), 5000);
    }
  };

  const handleSimpleDialogClose = (event: React.SyntheticEvent<HTMLDialogElement>) => {
    event.currentTarget.returnValue = "";
  };

  const handleUndoClear = () => {
    if (!undoSnapshot) return;
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    setTitle(undoSnapshot.title);
    setContent(undoSnapshot.content);
    setTagsText(undoSnapshot.tagsText);
    setMediaUrl(undoSnapshot.mediaUrl);
    setCoverUrl(undoSnapshot.coverUrl);
    setSelectedPlatforms(undoSnapshot.selectedPlatforms);
    setStartedDraft(true);
    setUndoSnapshot(null);
    setBanner({
      tone: "ok",
      text:
        lang === "zh" ? "已撤销清空操作，母稿内容与渠道勾选已恢复。" : "Restored cleared draft and channel selection.",
    });
  };

  const updateOverride = (platformId: string, patch: Partial<ChannelOverride>) => {
    setOverrides((prev) => ({
      ...prev,
      [platformId]: { ...prev[platformId], ...patch },
    }));
  };

  return (
    <div className="pp-shell">
      <div className="visually-hidden" aria-live="polite">
        {liveAnnouncement}
      </div>

      <header className="pp-header">
        <div className="pp-header-inner">
          <div className="pp-brand">
            <BrandMark size={32} />
            <div>
              <h1>{t.brandTitle}</h1>
              <p className="pp-brand-sub">{t.brandSub}</p>
            </div>
          </div>

          <div className="pp-status-bar">
            {recipeState ? (
              <span className="pp-badge pp-badge-ok">
                {t.recipeVerified} <span className="pp-num">v{recipeState.envelope.version}</span> ·{" "}
                <span className="pp-num">{platforms.length}</span>
              </span>
            ) : (
              <span className="pp-badge">{t.recipeChecking}</span>
            )}
            <span className={`pp-badge ${isPaidPlan ? "pp-badge-ok" : ""}`}>
              {isPaidPlan && plgState
                ? `${lang === "zh" ? plgState.license.planNameZh : plgState.license.planNameEn} (${plgState.license.usedDevices}/${plgState.license.maxDevices})`
                : lang === "zh"
                  ? `免费版 · 今日余 ${remainingToday}/${plgOffers.free.dailyDeliveries} 次`
                  : `Free · ${remainingToday}/${plgOffers.free.dailyDeliveries} left today`}
            </span>
            <span className="pp-badge">
              {t.savedDrafts} <span className="pp-num">{savedDraftCount}</span>
            </span>
            <button
              type="button"
              className={isPaidPlan ? "pp-btn" : "pp-btn pp-btn-primary"}
              onClick={() => openBuyoutModal("", false)}>
              {isPaidPlan ? t.licenseBtn : t.upgradeBtn}
            </button>
            <button type="button" className="pp-btn" onClick={() => openVocModal("bug", selectedPlatforms[0] || "")}>
              {t.vocBtn}
            </button>
            <button type="button" className="pp-btn" onClick={handleSyncCloudRecipes} disabled={syncingRecipes}>
              {syncingRecipes ? t.syncingRecipes : t.syncRecipes}
            </button>
            <button type="button" className="pp-btn" onClick={() => setLang((prev) => (prev === "zh" ? "en" : "zh"))}>
              {lang === "zh" ? "EN" : "中文"}
            </button>
            <button
              type="button"
              className="pp-btn"
              onClick={() => setTheme((prev) => (prev === "system" ? "dark" : prev === "dark" ? "light" : "system"))}>
              {t.themeLabel}：{theme === "system" ? t.themeSystem : theme === "dark" ? t.themeDark : t.themeLight}
            </button>
          </div>
        </div>
      </header>

      <main className="pp-main">
        {/* Left Column: Master Draft Composer */}
        <section className="pp-panel" aria-labelledby="composer-heading">
          <div className="pp-panel-head">
            <div>
              <h2 id="composer-heading" className="pp-panel-title">
                {t.composerTitle}
              </h2>
              <p className="pp-panel-desc">{t.composerDesc}</p>
            </div>
            <div className="pp-status-bar">
              <button type="button" className="pp-btn" onClick={handleLoadSample}>
                {t.loadSample}
              </button>
              <div className="pp-tabs" role="tablist" aria-label={lang === "zh" ? "内容形态" : "Content type"}>
                {(
                  [
                    ["video", t.kindVideo],
                    ["article", t.kindArticle],
                    ["dynamic", t.kindDynamic],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    role="tab"
                    className="pp-tab"
                    aria-selected={kind === value}
                    onClick={() => setKind(value)}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {banner && (
            <output className={`pp-banner pp-banner-${banner.tone}`}>
              <span>{banner.text}</span>
              <button type="button" className="pp-btn" onClick={() => setBanner(null)}>
                {lang === "zh" ? "关闭提示" : "Dismiss"}
              </button>
            </output>
          )}

          {undoSnapshot && (
            <output className="pp-banner pp-banner-warn">
              <span>
                {lang === "zh"
                  ? "已清空当前母稿，5 秒内可一键撤销恢复。"
                  : "Draft cleared. Undo within 5 seconds to restore."}
              </span>
              <button type="button" className="pp-btn pp-btn-primary" onClick={handleUndoClear}>
                {lang === "zh" ? "撤销清空" : "Undo Clear"}
              </button>
            </output>
          )}

          {!startedDraft ? (
            <div className="pp-empty">
              <p>{t.emptyTitle}</p>
              <div className="pp-actions" style={{ justifyContent: "center" }}>
                <button
                  type="button"
                  className="pp-btn pp-btn-primary"
                  onClick={() => {
                    setStartedDraft(true);
                    setSelectedPlatforms(["VIDEO_DOUYIN", "VIDEO_REDNOTE", "VIDEO_BILIBILI"]);
                  }}>
                  {t.createFirstDraft}
                </button>
                <button type="button" className="pp-btn" onClick={handleLoadSample}>
                  {t.loadSample}
                </button>
              </div>
            </div>
          ) : (
            <form ref={formRef} noValidate onSubmit={(e) => e.preventDefault()}>
              <div className="pp-field">
                <label className="pp-label" htmlFor="pp-title">
                  <span>{t.titleLabel}</span>
                  <span className="pp-num">{title.length}</span>
                </label>
                <span id="pp-title-hint" className="pp-hint">
                  {t.titleHint}
                </span>
                <input
                  id="pp-title"
                  className="pp-input"
                  type="text"
                  required
                  minLength={2}
                  value={title}
                  aria-invalid="false"
                  aria-describedby="pp-title-hint"
                  data-error="pp-title-error"
                  onChange={(e) => {
                    setTitle(e.target.value);
                    if (e.target.getAttribute("aria-invalid") === "true") syncFieldAria(e.target, false);
                  }}
                  onBlur={(e) => syncFieldAria(e.target, true)}
                />
                <div id="pp-title-error" className="pp-field-error">
                  {t.titleError}
                </div>
              </div>

              <div className="pp-field">
                <label className="pp-label" htmlFor="pp-content">
                  <span>{t.contentLabel}</span>
                  <span className="pp-num">{content.length}</span>
                </label>
                <span id="pp-content-hint" className="pp-hint">
                  {t.contentHint}
                </span>
                <textarea
                  id="pp-content"
                  className="pp-textarea"
                  required
                  minLength={4}
                  value={content}
                  aria-invalid="false"
                  aria-describedby="pp-content-hint"
                  data-error="pp-content-error"
                  onChange={(e) => {
                    setContent(e.target.value);
                    if (e.target.getAttribute("aria-invalid") === "true") syncFieldAria(e.target, false);
                  }}
                  onBlur={(e) => syncFieldAria(e.target, true)}
                />
                <div id="pp-content-error" className="pp-field-error">
                  {t.contentError}
                </div>
              </div>

              <div className="pp-field">
                <label className="pp-label" htmlFor="pp-tags">
                  <span>{t.tagsLabel}</span>
                  <span className="pp-num">{tagsList.length}</span>
                </label>
                <span id="pp-tags-hint" className="pp-hint">
                  {t.tagsHint}
                </span>
                <input
                  id="pp-tags"
                  className="pp-input"
                  type="text"
                  value={tagsText}
                  aria-describedby="pp-tags-hint"
                  onChange={(e) => setTagsText(e.target.value)}
                />
              </div>

              <div className="pp-row">
                <div className="pp-field">
                  <label className="pp-label" htmlFor="pp-media-url">
                    <span>{t.mediaLabel}</span>
                  </label>
                  <span id="pp-media-hint" className="pp-hint">
                    {t.mediaHint}
                  </span>
                  <div className="pp-file-bar">
                    <input
                      ref={videoFileInputRef}
                      type="file"
                      accept="video/*"
                      className="pp-file-input-hidden"
                      aria-label={t.pickVideoBtn}
                      onChange={(e) => void handlePickLocalFile("video", e.target.files?.[0])}
                    />
                    <button type="button" className="pp-btn" onClick={() => videoFileInputRef.current?.click()}>
                      {t.pickVideoBtn}
                    </button>
                    {localMedia && (
                      <>
                        <span className="pp-badge pp-badge-ok">
                          {localMedia.name} ({formatBytes(localMedia.sizeBytes)})
                        </span>
                        <button type="button" className="pp-btn" onClick={() => setLocalMedia(null)}>
                          {t.clearFileBtn}
                        </button>
                      </>
                    )}
                  </div>
                  <input
                    id="pp-media-url"
                    className="pp-input"
                    type="url"
                    value={mediaUrl}
                    placeholder="https://... / http://127.0.0.1:8898/clip.mp4"
                    aria-invalid="false"
                    aria-describedby="pp-media-hint"
                    data-error="pp-media-error"
                    onChange={(e) => {
                      setMediaUrl(e.target.value);
                      if (e.target.getAttribute("aria-invalid") === "true") syncFieldAria(e.target, false);
                    }}
                    onBlur={(e) => syncFieldAria(e.target, true)}
                  />
                  <div id="pp-media-error" className="pp-field-error">
                    {t.mediaError}
                  </div>
                </div>

                <div className="pp-field">
                  <label className="pp-label" htmlFor="pp-cover-url">
                    <span>{t.coverLabel}</span>
                  </label>
                  <span id="pp-cover-hint" className="pp-hint">
                    {t.coverHint}
                  </span>
                  <div className="pp-file-bar">
                    <input
                      ref={coverFileInputRef}
                      type="file"
                      accept="image/*"
                      className="pp-file-input-hidden"
                      aria-label={t.pickCoverBtn}
                      onChange={(e) => void handlePickLocalFile("cover", e.target.files?.[0])}
                    />
                    <button type="button" className="pp-btn" onClick={() => coverFileInputRef.current?.click()}>
                      {t.pickCoverBtn}
                    </button>
                    {localCover && (
                      <>
                        <span className="pp-badge pp-badge-ok">
                          {localCover.name} ({formatBytes(localCover.sizeBytes)})
                        </span>
                        <button type="button" className="pp-btn" onClick={() => setLocalCover(null)}>
                          {t.clearFileBtn}
                        </button>
                      </>
                    )}
                  </div>
                  <input
                    id="pp-cover-url"
                    className="pp-input"
                    type="url"
                    value={coverUrl}
                    placeholder="https://... / http://127.0.0.1:8898/cover.jpg"
                    aria-invalid="false"
                    aria-describedby="pp-cover-hint"
                    data-error="pp-cover-error"
                    onChange={(e) => {
                      setCoverUrl(e.target.value);
                      if (e.target.getAttribute("aria-invalid") === "true") syncFieldAria(e.target, false);
                    }}
                    onBlur={(e) => syncFieldAria(e.target, true)}
                  />
                  <div id="pp-cover-error" className="pp-field-error">
                    {t.coverError}
                  </div>
                </div>
              </div>

              <div className="pp-row">
                <div className="pp-field">
                  <label className="pp-label" htmlFor="pp-schedule-start">
                    <span>{t.scheduleLabel}</span>
                  </label>
                  <span id="pp-schedule-hint" className="pp-hint">
                    {t.scheduleHint}
                  </span>
                  <input
                    id="pp-schedule-start"
                    className="pp-input pp-num"
                    type="datetime-local"
                    value={staggerStart}
                    aria-describedby="pp-schedule-hint"
                    onChange={(e) => setStaggerStart(e.target.value)}
                  />
                </div>

                <div className="pp-field">
                  <label className="pp-label" htmlFor="pp-stagger-min">
                    <span>{t.staggerLabel}</span>
                  </label>
                  <span id="pp-stagger-hint" className="pp-hint">
                    {t.staggerHint}
                  </span>
                  <input
                    id="pp-stagger-min"
                    className="pp-input pp-num"
                    type="number"
                    min={5}
                    max={1440}
                    value={staggerMinutes}
                    aria-describedby="pp-stagger-hint"
                    onChange={(e) => setStaggerMinutes(Math.max(5, Number(e.target.value) || 20))}
                  />
                </div>
              </div>

              <div className="pp-field">
                <button
                  id="pp-auto-publish"
                  type="button"
                  aria-pressed={autoPublish}
                  aria-label={t.autoPublishLabel}
                  className="pp-channel-check"
                  onClick={handleToggleAutoPublish}>
                  <span className="pp-check-box" aria-hidden="true">
                    {autoPublish ? "✓" : ""}
                  </span>
                  <span>{t.autoPublishLabel}</span>
                </button>
              </div>

              <div className="pp-field">
                <button
                  id="pp-efficiency-sig"
                  type="button"
                  aria-pressed={Boolean(plgState?.efficiencySignatureEnabled)}
                  aria-label={
                    lang === "zh"
                      ? "附带 PostPilot 效率署名与邀请码"
                      : "Attach optional PostPilot efficiency signature and invite code"
                  }
                  className="pp-channel-check"
                  onClick={() => {
                    const nextVal = !plgState?.efficiencySignatureEnabled;
                    void setEfficiencySignature(nextVal).then(setPlgState);
                  }}>
                  <span className="pp-check-box" aria-hidden="true">
                    {plgState?.efficiencySignatureEnabled ? "✓" : ""}
                  </span>
                  <span>
                    {lang === "zh"
                      ? `附带 PostPilot 效率署名（好友通过邀请码 ${referralCode} 激活，双方各赠 ${plgOffers.referral.inviteeBonusCredits} 生图积分）`
                      : `Attach optional PostPilot signature (invite ${referralCode} grants ${plgOffers.referral.inviteeBonusCredits} bonus cover credits to both)`}
                  </span>
                </button>
              </div>

              <div className="pp-actions">
                <button
                  type="button"
                  className="pp-btn pp-btn-primary"
                  onClick={openPublishConfirm}
                  disabled={delivering}>
                  {delivering ? t.deliveringBtn(selectedPlatforms.length) : t.deliverBtn(selectedPlatforms.length)}
                </button>
                <button type="button" className="pp-btn" onClick={handleSaveDraft}>
                  {t.saveDraftBtn}
                </button>
                <button
                  type="button"
                  className="pp-btn pp-btn-danger"
                  onClick={() => clearDialogRef.current?.showModal()}>
                  {t.clearDraftBtn}
                </button>
              </div>
            </form>
          )}
        </section>

        {/* Right Column: 3-Tier Channel Adaptation Matrix & Delivery Ledger */}
        <section className="pp-panel" aria-labelledby="matrix-heading">
          <div className="pp-panel-head">
            <div>
              <h2 id="matrix-heading" className="pp-panel-title">
                {activeView === "compose" ? t.matrixTitle : t.ledgerTitle}
              </h2>
              <p className="pp-panel-desc">{activeView === "compose" ? t.matrixDesc : t.ledgerDesc}</p>
            </div>
            <div className="pp-tabs" role="tablist" aria-label={lang === "zh" ? "右侧视图切换" : "Right view"}>
              <button
                type="button"
                role="tab"
                className="pp-tab"
                aria-selected={activeView === "compose"}
                onClick={() => setActiveView("compose")}>
                {t.tabMatrix} (<span className="pp-num">{selectedPlatforms.length}</span>)
              </button>
              <button
                type="button"
                role="tab"
                className="pp-tab"
                aria-selected={activeView === "ledger"}
                onClick={() => setActiveView("ledger")}>
                {t.tabLedger} (<span className="pp-num">{tasks.length}</span>)
              </button>
            </div>
          </div>

          {activeView === "compose" ? (
            <>
              <div className="pp-filter-row">
                <input
                  type="search"
                  className="pp-input"
                  aria-label={lang === "zh" ? "筛选分发渠道" : "Filter channels"}
                  placeholder={t.searchPlaceholder}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                <select
                  className="pp-select"
                  aria-label={lang === "zh" ? "按执行引擎筛选" : "Filter by engine"}
                  value={engineFilter}
                  onChange={(e) => setEngineFilter(e.target.value)}>
                  <option value="all">{t.allEngines}</option>
                  <option value="dom-recipe">{ENGINE_LABELS[lang]["dom-recipe"]}</option>
                  <option value="biliup">{ENGINE_LABELS[lang].biliup}</option>
                  <option value="cdp">{ENGINE_LABELS[lang].cdp}</option>
                </select>
              </div>

              {loading ? (
                <div className="pp-channel-list" aria-busy="true">
                  <div className="pp-skeleton" />
                  <div className="pp-skeleton" />
                  <div className="pp-skeleton" />
                </div>
              ) : filteredPlatforms.length === 0 ? (
                <div className="pp-empty">
                  <p>
                    {t.noMatchPrefix}
                    <strong>{searchQuery || ENGINE_LABELS[lang][engineFilter as EngineMode] || engineFilter}</strong>
                  </p>
                  <div className="pp-actions" style={{ justifyContent: "center" }}>
                    {searchQuery.trim() && (
                      <button
                        type="button"
                        className="pp-btn pp-btn-primary"
                        onClick={() =>
                          openVocModal(
                            "new_platform",
                            searchQuery.trim(),
                            lang === "zh"
                              ? `希望接入新渠道「${searchQuery.trim()}」支持母稿自动适配与草稿预填。`
                              : `Please add support for "${searchQuery.trim()}" with automated draft adaptation.`,
                          )
                        }>
                        {t.requestMissingChannel(searchQuery.trim())}
                      </button>
                    )}
                    <button
                      type="button"
                      className="pp-btn"
                      onClick={() => {
                        setSearchQuery("");
                        setEngineFilter("all");
                      }}>
                      {t.clearFilters}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="pp-channel-list">
                  {filteredPlatforms.map((platform) => {
                    const isSelected = selectedPlatforms.includes(platform.platformId);
                    const override = overrides[platform.platformId];
                    const adapted = adaptForPlatform(
                      { title, content, tags: tagsList },
                      platform,
                      override,
                      scheduleMap[platform.platformId],
                    );
                    const activeEngine = override?.engine || platform.preferredEngine;
                    const editingOverride = activeOverridePlatform === platform.platformId;

                    return (
                      <article
                        key={platform.platformId}
                        className="pp-channel-card"
                        data-selected={isSelected ? "true" : "false"}>
                        <div className="pp-channel-top">
                          <button
                            type="button"
                            aria-pressed={isSelected}
                            aria-label={`${lang === "zh" ? "选择分发渠道" : "Select channel"} ${platform.displayName}`}
                            className="pp-channel-check"
                            onClick={() => togglePlatform(platform.platformId)}>
                            <span className="pp-check-box" aria-hidden="true">
                              {isSelected ? "✓" : ""}
                            </span>
                            <span>{platform.displayName}</span>
                          </button>
                          <div className="pp-status-bar">
                            <span className="pp-badge">{ENGINE_LABELS[lang][activeEngine]}</span>
                            <span className={`pp-badge ${platform.verifiedPublish ? "pp-badge-ok" : "pp-badge-warn"}`}>
                              {platform.verifiedPublish ? t.tierVerified : t.tierDraftSafe}
                            </span>
                            <button
                              type="button"
                              className="pp-btn"
                              onClick={() => void handleCopyPlatformAdapted(platform)}>
                              {t.copyAdapted}
                            </button>
                            <a
                              className="pp-btn pp-link-btn"
                              href={platform.studioUrl}
                              target="_blank"
                              rel="noopener noreferrer">
                              {t.openStudio}
                            </a>
                            <button
                              type="button"
                              className="pp-btn"
                              onClick={() =>
                                setActiveOverridePlatform((prev) =>
                                  prev === platform.platformId ? "" : platform.platformId,
                                )
                              }>
                              {editingOverride ? t.collapseOverride : t.overrideBtn}
                            </button>
                          </div>
                        </div>

                        <div className="pp-channel-meta">
                          <span>
                            {lang === "zh" ? "标题" : "Title"}{" "}
                            <span className="pp-num">
                              {adapted.title.length}/{platform.limits.maxTitleChars}
                            </span>
                          </span>
                          <span>
                            {lang === "zh" ? "正文" : "Body"}{" "}
                            <span className="pp-num">
                              {adapted.content.length}/{platform.limits.maxContentChars}
                            </span>
                          </span>
                          <span>
                            {lang === "zh" ? "标签" : "Tags"}{" "}
                            <span className="pp-num">
                              {adapted.tags.length}/{platform.limits.maxTags}
                            </span>
                          </span>
                          <span>
                            {lang === "zh" ? "封面" : "Cover"}{" "}
                            {platform.coverSlots.map((s) => `${s.ratio}(${s.width}×${s.height})`).join(" / ")}
                          </span>
                        </div>

                        {adapted.issues.length > 0 && (
                          <p className="pp-channel-preview">{adapted.issues.map((i) => i.message).join("；")}</p>
                        )}

                        {editingOverride && (
                          <div style={{ marginTop: 10 }}>
                            <div className="pp-field">
                              <label className="pp-label" htmlFor={`ov-engine-${platform.platformId}`}>
                                <span>{lang === "zh" ? "本渠道执行引擎" : "Channel Engine"}</span>
                              </label>
                              <select
                                id={`ov-engine-${platform.platformId}`}
                                className="pp-select"
                                value={activeEngine}
                                onChange={(e) =>
                                  updateOverride(platform.platformId, { engine: e.target.value as EngineMode })
                                }>
                                <option value="dom-recipe">{ENGINE_LABELS[lang]["dom-recipe"]}</option>
                                {platform.platformId === "VIDEO_BILIBILI" && (
                                  <option value="biliup">{ENGINE_LABELS[lang].biliup}</option>
                                )}
                                <option value="cdp">{ENGINE_LABELS[lang].cdp}</option>
                              </select>
                            </div>
                            <div className="pp-field">
                              <label className="pp-label" htmlFor={`ov-title-${platform.platformId}`}>
                                <span>{lang === "zh" ? "单独覆写标题" : "Custom Title Override"}</span>
                              </label>
                              <input
                                id={`ov-title-${platform.platformId}`}
                                className="pp-input"
                                type="text"
                                value={override?.title ?? title}
                                onChange={(e) => updateOverride(platform.platformId, { title: e.target.value })}
                              />
                            </div>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </>
          ) : tasks.length === 0 ? (
            <div className="pp-empty">
              <p>{t.emptyLedger}</p>
              <button type="button" className="pp-btn pp-btn-primary" onClick={() => setActiveView("compose")}>
                {t.backToCompose}
              </button>
            </div>
          ) : (
            <div>
              {tasks.map((task) => (
                <article key={task.id} className="pp-ledger-item">
                  <div className="pp-channel-top">
                    <strong>{task.title}</strong>
                    <div className="pp-status-bar">
                      <span className="pp-badge">{STATUS_LABELS[lang][task.status] || task.status}</span>
                      <button type="button" className="pp-btn" onClick={() => void handleCopyTimeSavedReceipt(task)}>
                        {t.copyReceiptBtn}
                      </button>
                    </div>
                  </div>
                  <div className="pp-ledger-targets">
                    {task.targets.map((target) => {
                      const plat = platforms.find((item) => item.platformId === target.platformId);
                      return (
                        <div key={`${task.id}-${target.platformId}`} className="pp-ledger-row">
                          <span>
                            <strong>{target.displayName}</strong> · {ENGINE_LABELS[lang][target.engineUsed]} ·{" "}
                            <span className="pp-num">v{target.recipeVersion}</span>
                          </span>
                          <div className="pp-status-bar">
                            <span
                              className={`pp-badge ${
                                target.status === "confirmed_published" || target.status === "saved_draft"
                                  ? "pp-badge-ok"
                                  : target.status === "failed"
                                    ? "pp-badge-danger"
                                    : "pp-badge-warn"
                              }`}>
                              {STATUS_LABELS[lang][target.status] || target.status}
                            </span>
                            {plat && (
                              <button
                                type="button"
                                className="pp-btn"
                                onClick={() => void handleCopyPlatformAdapted(plat)}>
                                {t.copyAdapted}
                              </button>
                            )}
                            {target.manageUrl && (
                              <a
                                className="pp-btn pp-link-btn"
                                href={target.manageUrl}
                                target="_blank"
                                rel="noopener noreferrer">
                                {t.openStudio}
                              </a>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </main>

      {/* Native modal confirmation dialog #1: Delivery confirm */}
      <dialog
        ref={publishDialogRef}
        className="pp-dialog"
        aria-labelledby="confirm-publish-title"
        onClose={handlePublishDialogClose}>
        <h2 id="confirm-publish-title" className="pp-dialog-title">
          {lang === "zh" ? "确认发起静默后台投递" : "Confirm Silent Background Delivery"}
        </h2>
        <p className="pp-dialog-body">
          {lang === "zh"
            ? `即将把《${title || "未命名母稿"}》分发至 ${selectedPlatforms.length} 个平台，全程在无焦点后台窗口执行，不会抢占当前工作屏幕。${
                autoPublish
                  ? "已实机验真平台将按错峰时间定时发布，其余海外或草稿渠道强制仅预填草稿，绝不误发。"
                  : "当前处于安全模式，所有平台仅填充并保存草稿。"
              }`
            : `Delivering "${title || "Untitled"}" to ${selectedPlatforms.length} channels in an unfocused background window. ${
                autoPublish
                  ? "Verified Tier-1 channels will schedule automatically; Tier-2 channels remain strictly draft-safe."
                  : "Safe Draft Mode is active for all channels."
              }`}
        </p>
        <form method="dialog" className="pp-dialog-actions">
          {/* biome-ignore lint/a11y/noAutofocus: Native modal dialog focuses safe cancel control per modern-web-guidance */}
          <button type="submit" value="cancel" className="pp-btn" autoFocus>
            {lang === "zh" ? "取消返回" : "Cancel"}
          </button>
          <button type="submit" value="confirm-deliver" className="pp-btn pp-btn-primary">
            {autoPublish
              ? lang === "zh"
                ? "确认静默排期投递"
                : "Confirm Silent Schedule"
              : lang === "zh"
                ? "确认仅填充平台草稿"
                : "Confirm Draft Pre-Fill"}
          </button>
        </form>
      </dialog>

      {/* Native modal confirmation dialog #2: Destructive clear */}
      <dialog
        ref={clearDialogRef}
        className="pp-dialog"
        aria-labelledby="confirm-clear-title"
        onClose={handleClearDialogClose}>
        <h2 id="confirm-clear-title" className="pp-dialog-title">
          {lang === "zh" ? "确认清空当前母稿编辑区？" : "Clear Current Composer Draft?"}
        </h2>
        <p className="pp-dialog-body">
          {lang === "zh"
            ? "清空后会移除当前输入的标题、正文、媒体文件与单渠道覆写，并在顶部提供 5 秒一键撤销恢复窗口。"
            : "This clears current title, body, local media, and channel overrides with a 5-second undo window."}
        </p>
        <form method="dialog" className="pp-dialog-actions">
          {/* biome-ignore lint/a11y/noAutofocus: Destructive dialog focuses safe cancel control per modern-web-guidance */}
          <button type="submit" value="cancel" className="pp-btn" autoFocus>
            {lang === "zh" ? "保留当前母稿" : "Keep Draft"}
          </button>
          <button type="submit" value="confirm-clear" className="pp-btn pp-btn-danger">
            {lang === "zh" ? "确认清空母稿" : "Clear Draft"}
          </button>
        </form>
      </dialog>

      {/* Native modal dialog #3: Dynamic PLG Lifetime Buyout & Instant License Activation */}
      <dialog
        ref={buyoutDialogRef}
        className="pp-dialog pp-dialog-wide"
        aria-labelledby="buyout-dialog-title"
        onClose={handleSimpleDialogClose}>
        <h2 id="buyout-dialog-title" className="pp-dialog-title">
          {t.buyoutTitle}
        </h2>
        <p className="pp-dialog-body">{t.buyoutDesc}</p>

        {buyoutReason && (
          <output className="pp-banner pp-banner-warn" style={{ marginBottom: 0 }}>
            <span>{buyoutReason}</span>
          </output>
        )}

        {billingReadiness && !billingReadiness.configured && (
          <output className="pp-banner pp-banner-warn" style={{ marginBottom: 0 }}>
            <span>
              {lang === "zh"
                ? "当前在线收单网关待开通生产商户密钥（不会产生任何扣款）；支持下方直接粘贴已有 lic_... 授权码立即激活。"
                : "Online payment gateway secrets are not yet active (no charges will occur). Paste an existing lic_... key below to activate."}
            </span>
          </output>
        )}

        <div className="pp-plan-grid">
          {plgOffers.plans.map((plan) => {
            const checkoutHref = billingReadiness?.studioBaseUrl
              ? `${billingReadiness.studioBaseUrl}/checkout?plan=${encodeURIComponent(plan.id)}&phase=${encodeURIComponent(plan.activePhase)}&lang=${lang}`
              : `${plan.checkoutUrl}${plan.checkoutUrl.includes("?") ? "&" : "?"}lang=${lang}`;
            return (
              <article
                key={plan.id}
                className={`pp-plan-card ${plan.id === "pro_lifetime" ? "pp-plan-card-featured" : ""}`}>
                <div className="pp-channel-top">
                  <strong>{plan.name}</strong>
                  <span className="pp-badge pp-badge-ok">{plan.phaseLabel}</span>
                </div>
                <div className="pp-plan-price pp-num">
                  ¥{plan.priceCny} / ${plan.priceUsd}
                </div>
                <p className="pp-plan-meta">
                  {lang === "zh"
                    ? `一次买断永久有效 · 最多绑定 ${plan.maxDevices} 台设备 · 赠 ${plan.bonusCredits} AI 封面积分`
                    : `One-time payment · Up to ${plan.maxDevices} devices · ${plan.bonusCredits} bonus AI cover credits`}
                </p>
                <p className="pp-plan-meta">
                  {lang === "zh"
                    ? "解锁全部全球与国内渠道、无焦点自动排期、云端配方热更新与日常 AI 助手自动化调用。"
                    : "Unlocks all global & domestic channels, silent scheduling, cloud recipe hot-updates, and AI assistant automation."}
                </p>
                {plan.remainingSeats !== null && (
                  <span className="pp-badge">
                    {lang === "zh" ? `当前阶梯剩余席位 ${plan.remainingSeats}` : `${plan.remainingSeats} seats left`}
                  </span>
                )}
                <a
                  className="pp-btn pp-btn-primary pp-link-btn"
                  href={checkoutHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => void emitPlgEvent("buyout_checkout_clicked", { planId: plan.id })}>
                  {lang === "zh" ? "前往自助收银台获取授权码" : "Open Lifetime Checkout"}
                </a>
              </article>
            );
          })}
        </div>

        <hr className="pp-divider" />

        <form ref={licenseFormRef} noValidate onSubmit={handleActivateLicense}>
          <div className="pp-field">
            <label className="pp-label" htmlFor="pp-license-key">
              <span>{t.activateTitle}</span>
            </label>
            <span id="pp-license-hint" className="pp-hint">
              {t.licenseHint}
            </span>
            <input
              id="pp-license-key"
              className="pp-input"
              type="text"
              required
              minLength={16}
              pattern="lic_.*"
              placeholder="lic_..."
              value={licenseKeyInput}
              aria-invalid="false"
              aria-describedby="pp-license-hint"
              data-error="pp-license-error"
              onChange={(e) => {
                setLicenseKeyInput(e.target.value);
                if (e.target.getAttribute("aria-invalid") === "true") syncFieldAria(e.target, false);
              }}
              onBlur={(e) => syncFieldAria(e.target, true)}
            />
            <div id="pp-license-error" className="pp-field-error">
              {t.licenseError}
            </div>
          </div>

          <div className="pp-field">
            <label className="pp-label" htmlFor="pp-ref-code">
              <span>{lang === "zh" ? "好友邀请码（选填）" : "Referral Code (Optional)"}</span>
            </label>
            <span id="pp-ref-hint" className="pp-hint">
              {t.refHint}
            </span>
            <input
              id="pp-ref-code"
              className="pp-input"
              type="text"
              placeholder="ref_..."
              value={refCodeInput}
              aria-describedby="pp-ref-hint"
              onChange={(e) => setRefCodeInput(e.target.value)}
            />
          </div>

          {licenseFeedback && (
            <output className={`pp-banner pp-banner-${licenseFeedback.tone}`}>
              <span>{licenseFeedback.text}</span>
            </output>
          )}

          <div className="pp-actions">
            <button type="submit" className="pp-btn pp-btn-primary" disabled={activatingLicense}>
              {activatingLicense ? t.activatingBtn : t.activateBtn}
            </button>
            <button
              type="button"
              className="pp-btn"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(referralCode);
                  void emitPlgEvent("referral_copied", { source: "buyout_dialog" });
                  setLicenseFeedback({
                    tone: "ok",
                    text:
                      lang === "zh"
                        ? `已复制您的专属邀请码：${referralCode}`
                        : `Copied your invite code: ${referralCode}`,
                  });
                } catch {
                  setLicenseFeedback({ tone: "danger", text: "Clipboard unavailable" });
                }
              }}>
              {t.copyRefBtn} ({referralCode})
            </button>
          </div>
        </form>

        <form method="dialog" className="pp-dialog-actions">
          {/* biome-ignore lint/a11y/noAutofocus: Native modal dialog focuses safe cancel control per modern-web-guidance */}
          <button type="submit" value="cancel" className="pp-btn" autoFocus>
            {t.closeBtn}
          </button>
        </form>
      </dialog>

      {/* Native modal dialog #4: 1-Click VOC Feedback & New Platform Request */}
      <dialog
        ref={vocDialogRef}
        className="pp-dialog"
        aria-labelledby="voc-dialog-title"
        onClose={handleSimpleDialogClose}>
        <h2 id="voc-dialog-title" className="pp-dialog-title">
          {t.vocTitle}
        </h2>
        <p className="pp-dialog-body">{t.vocDesc}</p>

        <form ref={vocFormRef} noValidate onSubmit={handleSubmitVoc}>
          <div className="pp-row">
            <div className="pp-field">
              <label className="pp-label" htmlFor="pp-voc-cat">
                <span>{t.vocCatLabel}</span>
              </label>
              <select
                id="pp-voc-cat"
                className="pp-select"
                value={vocCategory}
                onChange={(e) => setVocCategory(e.target.value as VocCategory)}>
                <option value="bug">{lang === "zh" ? "平台失效报修" : "Selector / Publish Bug"}</option>
                <option value="new_platform">{lang === "zh" ? "申请支持新平台" : "Request New Channel"}</option>
                <option value="feature">{lang === "zh" ? "产品功能建议" : "Feature Idea"}</option>
                <option value="how_to">{lang === "zh" ? "使用问题咨询" : "How-to Question"}</option>
              </select>
            </div>

            <div className="pp-field">
              <label className="pp-label" htmlFor="pp-voc-plat">
                <span>{t.vocPlatLabel}</span>
              </label>
              <select
                id="pp-voc-plat"
                className="pp-select"
                value={vocPlatform}
                onChange={(e) => setVocPlatform(e.target.value)}>
                {platforms.map((p) => (
                  <option key={p.platformId} value={p.platformId}>
                    {p.displayName}
                  </option>
                ))}
                <option value="OTHER_NEW_PLATFORM">
                  {lang === "zh"
                    ? "其他新平台（Threads / Instagram / 公众号等）"
                    : "Other (Threads / Instagram / Substack)"}
                </option>
              </select>
            </div>
          </div>

          <div className="pp-field">
            <label className="pp-label" htmlFor="pp-voc-msg">
              <span>{t.vocMsgLabel}</span>
            </label>
            <span id="pp-voc-hint" className="pp-hint">
              {t.vocHint}
            </span>
            <textarea
              id="pp-voc-msg"
              className="pp-textarea"
              required
              minLength={4}
              value={vocMessage}
              aria-invalid="false"
              aria-describedby="pp-voc-hint"
              data-error="pp-voc-error"
              onChange={(e) => {
                setVocMessage(e.target.value);
                if (e.target.getAttribute("aria-invalid") === "true") syncFieldAria(e.target, false);
              }}
              onBlur={(e) => syncFieldAria(e.target, true)}
            />
            <div id="pp-voc-error" className="pp-field-error">
              {t.vocError}
            </div>
          </div>

          {vocFeedback && (
            <output className={`pp-banner pp-banner-${vocFeedback.tone}`}>
              <span>{vocFeedback.text}</span>
            </output>
          )}

          <div className="pp-actions">
            <button type="submit" className="pp-btn pp-btn-primary" disabled={submittingVoc}>
              {submittingVoc ? t.vocSubmittingBtn : t.vocSubmitBtn}
            </button>
          </div>
        </form>

        <form method="dialog" className="pp-dialog-actions">
          {/* biome-ignore lint/a11y/noAutofocus: Native modal dialog focuses safe cancel control per modern-web-guidance */}
          <button type="submit" value="cancel" className="pp-btn" autoFocus>
            {t.closeBtn}
          </button>
        </form>
      </dialog>
    </div>
  );
}
