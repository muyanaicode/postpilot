import logo from "data-base64:../../assets/brand/mark.svg";
import { Storage } from "@plasmohq/storage";
import { useStorage } from "@plasmohq/storage/hook";
import {
  BookmarkPlus,
  Bot,
  Calendar,
  Copy,
  Files,
  Grid2X2,
  History,
  ImagePlus,
  Images,
  Layers,
  Monitor,
  Moon,
  PenLine,
  Plus,
  RefreshCw,
  Repeat,
  Search,
  Settings,
  Smartphone,
  Sparkles,
  SquareArrowOutUpRight,
  Sun,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import { type ClipboardEvent as ReactClipboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import AiImageDialog, { type ImageTarget } from "~components/AiImageDialog";
import TabsManager from "~components/Sidepanel/Tabs/TabsManager";
import ExtraInfoConfig from "~components/Sync/ExtraInfoConfig";
import {
  AnimatedCounter,
  AppToaster,
  type CommandAction,
  CommandPalette,
  FloatingHint,
  MediaCarousel,
  MediaDropzone,
  ScheduleDatePicker,
  SortableMediaList,
  notifyUndo,
  toast,
} from "~components/ui";
import { deleteDraftData, getDraft, getVersions, listDrafts, readMedia, storeMedia } from "~drafts/storage";
import type { Draft, DraftVersion } from "~drafts/types";
import { ACTIVE_KEY, JOURNAL_PREFIX, emptyDraft, isFreshStart, useDraft } from "~drafts/useDraft";
import { type Variant, hasPublishableContent, lint } from "~postpilot/adapt";
import { AI_CONFIG_KEY, type AiConfig, aiAdapt, ruleAdaptAll } from "~postpilot/ai";
import { DIRECTORY_CHANNELS } from "~postpilot/channel-directory";
import {
  CONNECTED_ACCOUNTS_STORAGE_KEY,
  CORE_ACCOUNT_KEYS,
  type ConnectedAccountRecord,
  type ConnectedAccountsSnapshot,
  formatPlatformAccountSuffix,
  parseConnectedAccountsSnapshot,
  readStoredConnectedAccountsSnapshot,
  resolveAccountKeyForPlatformName,
  resolveSelectedAccountsForPlatform,
} from "~postpilot/connected-accounts";
import {
  CONSOLE_BRAND_STORAGE_KEY,
  type ConsoleBrandPreference,
  GTM_SUITE_CTA_LABEL,
  resolveConsoleBrand,
  resolveConsoleSuiteUrl,
} from "~postpilot/gtm";
import {
  type Lang,
  errorMessage,
  getLocale,
  setLang,
  t,
  translatePlatformName,
  uiError,
  useLanguage,
} from "~postpilot/i18n";
import {
  type ImportedContent,
  articleHtml,
  articleMarkdown,
  convertFormat,
  importFile,
  importUrl,
  resolveContent,
} from "~postpilot/import-content";
import { decideLanguage, getBrowserLanguage, languageLabel } from "~postpilot/language-policy";
import { parseTags, renderMarkdown } from "~postpilot/markup";
import {
  type TargetValidationIssueInput,
  calcEffectiveLimitsDetailed,
  groupValidationIssuesByTarget,
} from "~postpilot/platform-limits";
import { PROFILES, getProfile } from "~postpilot/profiles";
import { unverifiedAutoPublishPlatforms } from "~postpilot/publish-capabilities";
import { supportsNativeScheduling } from "~postpilot/scheduling";
import { PUBLICATIONS_CHANNEL, listPublications, publicationId } from "~publications/storage";
import { ACCOUNT_INFO_STORAGE_KEY } from "~sync/account";
import { type FileData, type PlatformInfo, type SyncData, getPlatformInfos, getPublishTargets } from "~sync/common";
import { EXTRA_CONFIG_STORAGE_KEY } from "~sync/extraconfig";
import { publicationUrl } from "../../agent/core/publication";
import PlatformLogo from "./PlatformLogo";
import WorkspaceAgents from "./WorkspaceAgents";
import WorkspaceAutoSync from "./WorkspaceAutoSync";
import WorkspaceCalendar, { type CalendarJob } from "./WorkspaceCalendar";
import WorkspaceDetails, { type CoverRole } from "./WorkspaceDetails";
import WorkspaceGuide from "./WorkspaceGuide";
import WorkspaceImages from "./WorkspaceImages";
import WorkspaceLanguages from "./WorkspaceLanguages";
import WorkspaceMaterials, {
  type BrandVoicePreset,
  type MaterialPack,
  type MediaAsset,
  type StyleMemoryCategory,
  type StyleMemoryRule,
} from "./WorkspaceMaterials";
import WorkspacePublications from "./WorkspacePublications";
import WorkspaceSettings from "./WorkspaceSettings";
import WorkspaceStarterGallery, {
  type AppliedStarterPayload,
  ErrorSummaryBanner,
  STARTER_TEMPLATES,
} from "./WorkspaceStarterGallery";
import "./workspace.css";

const MODES = { dynamic: "gDynamic", article: "gArticle", video: "gVideo", podcast: "ppPodcast" } as const;
const MODE_ORDER: readonly Draft["contentType"][] = ["dynamic", "article", "video", "podcast"];
const CORE_KEY_SET = new Set<string>(CORE_ACCOUNT_KEYS);
const THEMES = ["system", "light", "dark"] as const;
const NAV = {
  agents: "wsAgents",
  workbench: "wsWorkbench",
  calendar: "wsCalendarNav",
  materials: "wsMaterialsNav",
  autosync: "wsAutoSyncNav",
  drafts: "wsDrafts",
  channels: "wsChannels",
  images: "wsImages",
  progress: "wsProgress",
  settings: "wsSettings",
} as const;
type Nav = keyof typeof NAV;
type View = "master" | "version" | "diff";
type Notice = { key: string; subs?: (string | number)[] } | null;
const count = (value = "") => [...value].length;
const displayField = (value: string | string[] | undefined) => (Array.isArray(value) ? value.join(", ") : value);
const dateLabel = (timestamp: number) => new Date(timestamp).toLocaleString(getLocale());
const initialNav = (): Nav => {
  const params = new URLSearchParams(location.hash.slice(1));
  const nav = params.get("view");
  if (nav && nav in NAV) return nav as Nav;
  if (params.get("draft")) return "workbench";
  return "agents";
};

const LOCAL_MATERIALS_KEY = "postpilot.materials.local.v1";
const LOCAL_VOICE_KEY = "postpilot.brandVoice.local.v1";
const LOCAL_MEMORY_KEY = "postpilot.styleMemory.local.v1";

function readLocalJson<T>(storageKey: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeLocalJson(storageKey: string, value: unknown): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify(value));
  } catch {
    // Ignore storage quota issues in local fallback
  }
}

function callBridgeProxy<T = Record<string, unknown>>(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<{ ok: boolean; offline?: boolean; status?: number; result?: T; error?: string }> {
  return new Promise((resolve) => {
    if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
      resolve({ ok: false, offline: true, error: "LOCAL_BRIDGE_OFFLINE" });
      return;
    }
    chrome.runtime.sendMessage({ action: "POSTPILOT_BRIDGE_REQUEST", method, path, body }, (resp) => {
      if (chrome.runtime.lastError || !resp) {
        resolve({ ok: false, offline: true, error: "LOCAL_BRIDGE_OFFLINE" });
        return;
      }
      resolve(resp as { ok: boolean; offline?: boolean; status?: number; result?: T; error?: string });
    });
  });
}
const sourceFor = (draft: Draft, platform: string): Variant => ({
  title: draft.title,
  content: draft.content,
  tags: draft.tags,
  description: draft.description,
  ...draft.variants[platform],
});
const domain = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
};

export default function Workspace() {
  const language = useLanguage();
  const locale = getLocale();
  const [browserLanguage, setBrowserLanguage] = useState(getBrowserLanguage);
  const editor = useDraft();
  const { draft } = editor;
  const [nav, setNav] = useState<Nav>(initialNav);
  const [view, setView] = useState<View>("master");
  const [adaptScope, setAdaptScope] = useState<"all" | "current">("all");
  const [platforms, setPlatforms] = useState<PlatformInfo[]>([]);
  const [target, setTarget] = useState("");
  const [query, setQuery] = useState("");
  const [draftQuery, setDraftQuery] = useState("");
  const [region, setRegion] = useState("all");
  const [catalogKind, setCatalogKind] = useState("all");
  const [availability, setAvailability] = useState("all");
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [draftsSubTab, setDraftsSubTab] = useState<"drafts" | "materials" | "calendar">("drafts");
  const [materialsList, setMaterialsList] = useState<MaterialPack[]>(() =>
    readLocalJson<MaterialPack[]>(LOCAL_MATERIALS_KEY, []),
  );
  const [materialGroups, setMaterialGroups] = useState<Array<{ id: string; name: string }>>([]);
  const [mediaLibraryAssets, setMediaLibraryAssets] = useState<MediaAsset[]>([]);
  const [voicePresets, setVoicePresets] = useState<BrandVoicePreset[]>(() =>
    readLocalJson<BrandVoicePreset[]>(LOCAL_VOICE_KEY, []),
  );
  const [styleMemoryRules, setStyleMemoryRules] = useState<StyleMemoryRule[]>(() =>
    readLocalJson<StyleMemoryRule[]>(LOCAL_MEMORY_KEY, []),
  );
  const [selectedVoiceId, setSelectedVoiceId] = useState<string>("");
  const [repurposeBusy, setRepurposeBusy] = useState(false);
  const [repurposePreview, setRepurposePreview] = useState<string>("");
  const [calendarJobs, setCalendarJobs] = useState<CalendarJob[]>([]);
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [materialsLoading, setMaterialsLoading] = useState(false);
  const [autoSyncPendingCount, setAutoSyncPendingCount] = useState(0);
  const [followUpComments, setFollowUpComments] = useState<
    Array<{ id: string; content: string; delayMinutes: number }>
  >([]);
  const [platformOptionSources, setPlatformOptionSources] = useState<string[]>([]);
  const [versions, setVersions] = useState<DraftVersion[] | null>(null);
  const [publication, setPublication] = useState<{
    request: SyncData;
    draftId: string;
    version: number;
    title: string;
    targets: { platform: string; url?: string }[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [error, setError] = useState<unknown>(null);
  const [blockedIssues, setBlockedIssues] = useState<
    Array<{ key: string; name: string; reasons: string[]; missingMedia: boolean }>
  >([]);
  const [mediaUrls, setMediaUrls] = useState<Record<string, string>>({});
  const [checked, setChecked] = useState(false);
  const [tagsInput, setTagsInput] = useState("");
  const [importAddress, setImportAddress] = useState("");
  const [theme, setTheme] = useState(() => localStorage.getItem("postpilot.theme") || "system");
  const dialog = useRef<HTMLDialogElement>(null);
  const historyDialog = useRef<HTMLDialogElement>(null);
  const publishDialog = useRef<HTMLDialogElement>(null);
  const footerRef = useRef<HTMLElement>(null);
  const [quickActions, setQuickActions] = useState(false);
  const [imageOpen, setImageOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandDrafts, setCommandDrafts] = useState<Draft[]>([]);
  const titleInput = useRef<HTMLTextAreaElement>(null);
  const modeApplied = useRef(false);
  const storage = useMemo(() => new Storage({ area: "local" }), []);
  const [accountCache] = useStorage({ key: ACCOUNT_INFO_STORAGE_KEY, instance: storage });
  const [connectedSnapshot, setConnectedSnapshot] = useState<ConnectedAccountsSnapshot | null>(null);
  const [refreshingAccounts, setRefreshingAccounts] = useState(false);
  const autoProbedEmptyRef = useRef(false);
  const [extraConfigCache] = useStorage({ key: EXTRA_CONFIG_STORAGE_KEY, instance: storage });
  useEffect(() => {
    if (typeof chrome === "undefined" || !chrome.storage?.local) return;
    let active = true;
    void readStoredConnectedAccountsSnapshot().then((snap) => {
      if (active && snap) setConnectedSnapshot(snap);
    });
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName !== "local") return;
      if (!Object.prototype.hasOwnProperty.call(changes, CONNECTED_ACCOUNTS_STORAGE_KEY)) return;
      const nextSnap = parseConnectedAccountsSnapshot(changes[CONNECTED_ACCOUNTS_STORAGE_KEY]?.newValue);
      if (nextSnap) setConnectedSnapshot(nextSnap);
    };
    chrome.storage.onChanged?.addListener(onChanged);
    return () => {
      active = false;
      chrome.storage.onChanged?.removeListener(onChanged);
    };
  }, []);
  const [aiConfig, setAiConfig] = useState<AiConfig>({ url: "", token: "" });
  const [aiConfigReady, setAiConfigReady] = useState(false);
  const [bridgeOnline, setBridgeOnline] = useState(false);
  const [consoleBrand, setConsoleBrand] = useState<ConsoleBrandPreference>("auto");
  useEffect(() => {
    if (typeof chrome === "undefined" || !chrome.storage?.local) return;
    let active = true;
    void chrome.storage.local
      .get(CONSOLE_BRAND_STORAGE_KEY)
      .then((bag) => {
        const saved = bag?.[CONSOLE_BRAND_STORAGE_KEY];
        if (active && (saved === "auto" || saved === "paibaowork" || saved === "pulseagent")) {
          setConsoleBrand(saved);
        }
      })
      .catch(() => undefined);
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName !== "local") return;
      const next = changes[CONSOLE_BRAND_STORAGE_KEY]?.newValue;
      if (next === "auto" || next === "paibaowork" || next === "pulseagent") {
        setConsoleBrand(next);
      }
    };
    chrome.storage.onChanged?.addListener(onChanged);
    return () => {
      active = false;
      chrome.storage.onChanged?.removeListener(onChanged);
    };
  }, []);
  const activeConsoleBrand = resolveConsoleBrand(consoleBrand, locale);
  const gtmSuiteHref = resolveConsoleSuiteUrl({
    preferredBrand: consoleBrand,
    lang: locale,
    surface: "social",
  });
  useEffect(() => {
    let active = true;
    const probe = () => {
      void fetch("http://127.0.0.1:8797/v1/health", { signal: AbortSignal.timeout(1500) })
        .then((r) => (r.ok ? r.json() : null))
        .then((h) => {
          if (active) setBridgeOnline(Boolean(h?.ok));
        })
        .catch(() => {
          if (active) setBridgeOnline(false);
        });
    };
    probe();
    const timer = window.setInterval(probe, 12_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    if (!bridgeOnline || typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return;
    if (nav !== "channels" && nav !== "agents" && nav !== "workbench") return;
    let active = true;
    void chrome.runtime
      .sendMessage({ action: "POSTPILOT_GET_CONNECTED_ACCOUNTS" })
      .then((res) => {
        if (!active || !res?.ok || !res.snapshot) return;
        const snap = parseConnectedAccountsSnapshot(res.snapshot);
        if (!snap) return;
        setConnectedSnapshot(snap);
        if (
          nav === "channels" &&
          snap.records.length === 0 &&
          !autoProbedEmptyRef.current &&
          !/HeadlessChrome/i.test(navigator.userAgent || "")
        ) {
          autoProbedEmptyRef.current = true;
          void chrome.runtime
            .sendMessage({ action: "POSTPILOT_PROBE_CONNECTED_ACCOUNTS" })
            .then((probeRes) => {
              if (!active || !probeRes?.ok || !probeRes.snapshot) return;
              const nextSnap = parseConnectedAccountsSnapshot(probeRes.snapshot);
              if (nextSnap) setConnectedSnapshot(nextSnap);
            })
            .catch(() => undefined);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [nav, bridgeOnline]);
  const report = (cause: unknown) => {
    console.error("PostPilot workbench operation failed", cause instanceof Error ? cause.name : "Error");
    setError(cause);
  };
  const applyTheme = (value: string) => {
    setTheme(value);
    localStorage.setItem("postpilot.theme", value);
  };
  const themeName = t(theme === "dark" ? "ppThemeDark" : theme === "light" ? "ppThemeLight" : "ppThemeSystem");
  const cycleTheme = () => {
    const index = THEMES.indexOf(theme as (typeof THEMES)[number]);
    applyTheme(THEMES[(index + 1) % THEMES.length]);
  };
  useEffect(() => {
    const update = () => setBrowserLanguage(getBrowserLanguage());
    window.addEventListener("languagechange", update);
    return () => window.removeEventListener("languagechange", update);
  }, []);

  useEffect(() => {
    getPlatformInfos().then(setPlatforms).catch(report);
  }, [accountCache, connectedSnapshot, extraConfigCache]);
  useEffect(() => {
    if (!commandOpen) return;
    let active = true;
    void listDrafts()
      .then((items) => {
        if (active) setCommandDrafts(items.slice(0, 12));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [commandOpen]);
  useEffect(() => {
    if (nav !== "drafts") return;
    let active = true;
    const refresh = () =>
      listDrafts()
        .then((items) => {
          if (active) setDrafts(items);
        })
        .catch(report);
    const channel = new BroadcastChannel(PUBLICATIONS_CHANNEL);
    channel.onmessage = refresh;
    window.addEventListener("focus", refresh);
    void refresh();
    return () => {
      active = false;
      channel.close();
      window.removeEventListener("focus", refresh);
    };
  }, [nav]);
  useEffect(() => {
    let active = true;
    storage
      .get<AiConfig>(AI_CONFIG_KEY)
      .then((value) => {
        if (active) {
          setAiConfig(value ?? { url: "", token: "" });
          setAiConfigReady(true);
        }
      })
      .catch((cause) => {
        if (active) report(cause);
      });
    return () => {
      active = false;
    };
  }, [nav, storage]);
  useEffect(() => {
    document.title = `${draft?.title || t("wsWorkbench")} · PostPilot`;
  }, [draft?.title, locale]);
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = theme === "dark" || (theme === "system" && media.matches);
      document.documentElement.classList.toggle("dark", dark);
      let meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
      if (!meta) {
        meta = document.createElement("meta");
        meta.name = "color-scheme";
        document.head.append(meta);
      }
      meta.content = theme === "system" ? "light dark" : dark ? "dark" : "light";
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);
  useEffect(() => {
    const node = footerRef.current;
    if (!node || nav !== "workbench") {
      setQuickActions(false);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => setQuickActions(!entry.isIntersecting), {
      threshold: 0.2,
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [nav, draft?.id]);
  useEffect(() => {
    if (!draft || modeApplied.current) return;
    modeApplied.current = true;
    if (isFreshStart()) return;
    const mode = new URLSearchParams(location.hash.slice(1)).get("tab");
    if (mode && mode in MODES && mode !== draft.contentType)
      void editor.changeKind(mode as Draft["contentType"]).catch(report);
  }, [draft, editor.changeKind]);
  useEffect(() => {
    const syncNavFromHash = () => {
      const params = new URLSearchParams(location.hash.slice(1));
      const nextNav = params.get("view");
      if (nextNav && nextNav in NAV) setNav(nextNav as Nav);
    };
    window.addEventListener("hashchange", syncNavFromHash);
    return () => window.removeEventListener("hashchange", syncNavFromHash);
  }, []);
  useEffect(() => {
    if (draft) window.history.replaceState(null, "", `#view=${nav}&tab=${draft.contentType}`);
  }, [nav, draft?.contentType]);
  const bindCatalog = (node: HTMLDialogElement | null) => {
    dialog.current = node;
    if (node && catalogOpen && !node.open) node.showModal();
  };
  const bindHistory = (node: HTMLDialogElement | null) => {
    historyDialog.current = node;
    if (node && versions && !node.open) node.showModal();
  };
  const bindPublish = (node: HTMLDialogElement | null) => {
    publishDialog.current = node;
    if (node && publication && !node.open) node.showModal();
  };

  const assets = useMemo(
    () => [
      ...new Map(
        [...(draft?.media ?? []), draft?.cover, draft?.horizontalCover, draft?.sourceFile]
          .filter((file): file is FileData => Boolean(file))
          .map((file) => [file.url, file]),
      ).values(),
    ],
    [draft?.media, draft?.cover, draft?.horizontalCover, draft?.sourceFile],
  );
  useEffect(() => {
    let active = true;
    const created: string[] = [];
    Promise.all(
      assets.map(async (file) => {
        const blob = await readMedia(file.url);
        if (!blob && file.url.startsWith("postpilot-media:")) throw uiError("wsMediaMissing", file.name);
        const url = blob ? URL.createObjectURL(blob) : file.url;
        if (blob) created.push(url);
        return [file.url, url] as const;
      }),
    )
      .then((entries) => {
        if (active) setMediaUrls(Object.fromEntries(entries));
        else for (const url of created) URL.revokeObjectURL(url);
      })
      .catch((cause) => {
        for (const url of created) URL.revokeObjectURL(url);
        if (active) report(cause);
      });
    return () => {
      active = false;
      for (const url of created) URL.revokeObjectURL(url);
    };
  }, [assets]);

  const localized = useMemo(
    () => platforms.map((platform) => ({ ...platform, platformName: translatePlatformName(platform.platformName) })),
    [platforms, locale],
  );
  const autoSyncPlatforms = useMemo(
    () => localized.map((platform) => ({ key: platform.name, label: platform.platformName })),
    [localized],
  );
  const autoSyncBridgeRequest = useCallback(
    async <T = unknown>(path: string, init?: { method?: string; body?: unknown }): Promise<T> => {
      const rawMethod = (init?.method ?? "GET").toUpperCase();
      const method: "GET" | "POST" | "PATCH" | "DELETE" =
        rawMethod === "POST" || rawMethod === "PATCH" || rawMethod === "DELETE" ? rawMethod : "GET";
      const res = await callBridgeProxy<T>(method, path, init?.body);
      if (!res.ok) {
        throw new Error(res.error || (res.offline ? "LOCAL_BRIDGE_OFFLINE" : "BRIDGE_REQUEST_FAILED"));
      }
      return res.result as T;
    },
    [],
  );
  const byId = useMemo(() => new Map(localized.map((platform) => [platform.name, platform])), [localized]);
  const selected = draft?.platforms ?? [];
  const unverifiedAutoTargets = draft?.autoPublish ? unverifiedAutoPublishPlatforms(selected) : [];
  const targetId = selected.includes(target) ? target : (selected[0] ?? "");
  const targetInfo = byId.get(targetId);
  const aiConfigured =
    aiConfig.mode === "byok"
      ? Boolean(aiConfig.byokBase && aiConfig.byokModel)
      : Boolean(aiConfig.url && aiConfig.token);
  const aiName = t(aiConfig.mode === "byok" ? "wsByok" : "wsGateway");
  const variant = draft ? sourceFor(draft, targetId) : {};
  const tagsValue = (view === "master" ? draft?.tags : variant.tags)?.join(", ") ?? "";
  useEffect(() => {
    setTagsInput(tagsValue);
  }, [draft?.id, targetId, view, tagsValue]);
  const media = draft?.media ?? [];
  const isEmpty =
    Boolean(draft) && !draft?.title.trim() && !draft?.content.trim() && media.length === 0 && selected.length === 0;
  const imageCount = media.filter((file) => file.type?.startsWith("image/")).length;
  const videoCount = media.filter((file) => file.type?.startsWith("video/")).length;
  const audioCount = media.filter((file) => file.type?.startsWith("audio/")).length;
  const contentMedia = { kind: draft?.contentType, videoCount, audioCount };
  const publishable = draft ? hasPublishableContent(draft, imageCount, contentMedia) : false;
  const issues = useMemo(
    () =>
      draft
        ? selected.map((key) => ({
            key,
            items: lint(sourceFor(draft, key), getProfile(key), imageCount, {
              kind: draft.contentType,
              videoCount,
              audioCount,
            }),
            known: Boolean(PROFILES[key]),
          }))
        : [],
    [draft, imageCount, videoCount, audioCount],
  );
  type CheckEntry = (typeof issues)[number];
  const checkLevel = (entry?: CheckEntry) => {
    if (!entry) return "idle" as const;
    if (entry.items.some((issue) => issue.level === "error")) return "error" as const;
    if (entry.items.length || !entry.known) return "warn" as const;
    return "ok" as const;
  };
  const checkBadge = (entry?: CheckEntry) => {
    if (!entry) return "";
    if (entry.items.length) return t("wsCheckPending", entry.items.length);
    return entry.known ? "" : t("wsCheckUnknownShort");
  };
  const pendingChecks = issues.reduce((sum, entry) => sum + entry.items.length, 0);
  const unknownChecks = issues.filter((entry) => !entry.known).length;
  const activeCheck = issues.find((entry) => entry.key === targetId);
  const knownProfile = targetId ? PROFILES[targetId] : undefined;
  const titleCount = count(view === "master" ? draft?.title : variant.title);
  const bodyCount = count(view === "master" ? draft?.content : variant.content);
  const currentTags = (view === "master" ? draft?.tags : variant.tags) ?? [];
  const titleLimit = view === "version" ? knownProfile?.titleMax : undefined;
  const bodyLimit =
    view === "version" && knownProfile?.bodyMax
      ? Math.max(0, knownProfile.bodyMax - currentTags.reduce((sum, tag) => sum + [...tag].length + 2, 0))
      : undefined;
  const tagLimit = view === "version" ? knownProfile?.tagMax : undefined;
  const isEnUi = !locale.toLowerCase().startsWith("zh");
  const effectiveLimits = useMemo(
    () =>
      calcEffectiveLimitsDetailed(selected, {
        count: imageCount,
        isVideo: videoCount > 0,
      }),
    [selected, imageCount, videoCount],
  );
  const errorSummaryGroups = useMemo(() => {
    if (!checked && blockedIssues.length === 0) return [];
    const rawIssues: TargetValidationIssueInput[] = [];
    if (checked) {
      for (const entry of issues) {
        const label = byId.get(entry.key)?.platformName ?? entry.key;
        for (const item of entry.items) {
          rawIssues.push({
            targetKey: entry.key,
            platform: entry.key,
            label,
            level: item.level,
            key: item.key,
            subs: item.subs,
            message: t(item.key, ...(item.subs ?? [])),
          });
        }
      }
      for (const incompat of effectiveLimits.incompatibilities) {
        rawIssues.push({
          targetKey: incompat.platform,
          platform: incompat.platform,
          label: byId.get(incompat.platform)?.platformName ?? (isEnUi ? incompat.labelEn : incompat.labelZh),
          level: "warn",
          field: "media",
          messageZh: incompat.reasonZh,
          messageEn: incompat.reasonEn,
          fixHintZh: incompat.fixHintZh,
          fixHintEn: incompat.fixHintEn,
        });
      }
    }
    for (const blocked of blockedIssues) {
      for (const reason of blocked.reasons) {
        rawIssues.push({
          targetKey: blocked.key,
          platform: blocked.key,
          label: blocked.name,
          level: "error",
          field: blocked.missingMedia ? "media" : "content",
          message: reason,
        });
      }
    }
    return groupValidationIssuesByTarget(rawIssues, { isEn: isEnUi });
  }, [checked, blockedIssues, issues, effectiveLimits.incompatibilities, byId, isEnUi]);

  const snapshotGroups =
    (
      connectedSnapshot as
        | (ConnectedAccountsSnapshot & {
            groups?: Array<{ id: string; name: string; accountCount?: number; platforms?: string[] }>;
          })
        | null
    )?.groups ?? [];

  const mergedMaterialGroups = useMemo(() => {
    const byGroupId = new Map<string, { id: string; name: string }>();
    for (const g of snapshotGroups) {
      if (g.id) byGroupId.set(g.id, { id: g.id, name: g.name });
    }
    for (const g of materialGroups) {
      if (g.id && !byGroupId.has(g.id)) byGroupId.set(g.id, { id: g.id, name: g.name });
    }
    return [...byGroupId.values()];
  }, [snapshotGroups, materialGroups]);

  const refreshMaterialsAndVoice = async () => {
    setMaterialsLoading(true);
    try {
      const [matRes, assetRes, voiceRes] = await Promise.all([
        callBridgeProxy<
          | { items?: MaterialPack[]; packs?: MaterialPack[]; groups?: Array<{ id: string; name: string }> }
          | MaterialPack[]
        >("GET", "/v1/materials"),
        callBridgeProxy<
          | { items?: Array<Record<string, unknown>>; assets?: Array<Record<string, unknown>> }
          | Array<Record<string, unknown>>
        >("GET", "/v1/media-library"),
        callBridgeProxy<{ presets?: BrandVoicePreset[]; styleMemory?: StyleMemoryRule[]; rules?: StyleMemoryRule[] }>(
          "GET",
          "/v1/brand-voice",
        ),
      ]);
      if (matRes.ok && matRes.result) {
        const list = Array.isArray(matRes.result) ? matRes.result : (matRes.result.items ?? matRes.result.packs ?? []);
        setMaterialsList(list);
        writeLocalJson(LOCAL_MATERIALS_KEY, list);
        if (!Array.isArray(matRes.result) && Array.isArray(matRes.result.groups)) {
          setMaterialGroups(
            matRes.result.groups
              .filter((g) => Boolean(g && typeof g.id === "string" && typeof g.name === "string"))
              .map((g) => ({ id: g.id, name: g.name })),
          );
        }
      }
      if (assetRes.ok && assetRes.result) {
        const rawList = Array.isArray(assetRes.result)
          ? assetRes.result
          : (assetRes.result.items ?? assetRes.result.assets ?? []);
        const normalized: MediaAsset[] = rawList.map((item) => {
          const rec = item as Partial<MediaAsset>;
          const kind = rec.kind === "video" || rec.kind === "audio" ? rec.kind : "image";
          return {
            id: String(rec.id ?? ""),
            groupId: typeof rec.groupId === "string" ? rec.groupId : undefined,
            name: String(rec.name || rec.title || rec.fileName || ""),
            title: typeof rec.title === "string" ? rec.title : undefined,
            fileName: typeof rec.fileName === "string" ? rec.fileName : undefined,
            kind,
            url: typeof rec.url === "string" ? rec.url : undefined,
            thumbnailUrl: typeof rec.thumbnailUrl === "string" ? rec.thumbnailUrl : undefined,
            path:
              typeof rec.path === "string"
                ? rec.path
                : typeof rec.stagedPath === "string"
                  ? rec.stagedPath
                  : typeof rec.sourcePath === "string"
                    ? rec.sourcePath
                    : undefined,
            stagedPath: typeof rec.stagedPath === "string" ? rec.stagedPath : undefined,
            sourcePath: typeof rec.sourcePath === "string" ? rec.sourcePath : undefined,
            coverPath: typeof rec.coverPath === "string" ? rec.coverPath : undefined,
            tags: Array.isArray(rec.tags) ? rec.tags.map(String) : [],
            favorite: Boolean(rec.favorite),
            useCount: typeof rec.useCount === "number" && Number.isFinite(rec.useCount) ? rec.useCount : 0,
            width: typeof rec.width === "number" ? rec.width : undefined,
            height: typeof rec.height === "number" ? rec.height : undefined,
            durationSec: typeof rec.durationSec === "number" ? rec.durationSec : undefined,
            createdAt: rec.createdAt,
          };
        });
        setMediaLibraryAssets(normalized.filter((asset) => Boolean(asset.id)));
      }
      if (voiceRes.ok && voiceRes.result) {
        if (Array.isArray(voiceRes.result.presets)) {
          setVoicePresets(voiceRes.result.presets);
          writeLocalJson(LOCAL_VOICE_KEY, voiceRes.result.presets);
        }
        const rules = voiceRes.result.styleMemory ?? voiceRes.result.rules;
        if (Array.isArray(rules)) {
          setStyleMemoryRules(rules);
          writeLocalJson(LOCAL_MEMORY_KEY, rules);
        }
      }
    } finally {
      setMaterialsLoading(false);
    }
  };

  const refreshCalendarJobs = async () => {
    setCalendarLoading(true);
    try {
      const autoResp = await new Promise<{ ok?: boolean; jobs?: CalendarJob[] } | null>((resolve) => {
        if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
          resolve(null);
          return;
        }
        chrome.runtime.sendMessage({ action: "POSTPILOT_AUTONOMOUS_STATUS" }, (resp) => {
          if (chrome.runtime.lastError) resolve(null);
          else resolve((resp as { ok?: boolean; jobs?: CalendarJob[] }) ?? null);
        });
      });
      if (autoResp?.ok && Array.isArray(autoResp.jobs)) {
        setCalendarJobs(autoResp.jobs);
      } else {
        const localDrafts = await listDrafts().catch(() => []);
        const localCalJobs: CalendarJob[] = localDrafts
          .filter((item) => Boolean(item.scheduledPublishTime))
          .map((item) => ({
            id: item.id,
            platform: item.platforms[0] ?? "DYNAMIC_REDNOTE",
            title: item.title || (isEnUi ? "(Untitled draft)" : "（未命名草稿）"),
            content: item.content,
            status: "draft",
            scheduledAt: new Date(item.scheduledPublishTime as number).toISOString(),
            contentType: item.contentType,
          }));
        setCalendarJobs(localCalJobs);
      }
    } finally {
      setCalendarLoading(false);
    }
  };

  useEffect(() => {
    if (nav === "materials" || (nav === "drafts" && draftsSubTab === "materials")) {
      void refreshMaterialsAndVoice();
    } else if (nav === "calendar" || (nav === "drafts" && draftsSubTab === "calendar")) {
      void refreshCalendarJobs();
    }
  }, [nav, draftsSubTab]);

  useEffect(() => {
    if (!bridgeOnline) return;
    void refreshCalendarJobs();
    void refreshMaterialsAndVoice();
    let active = true;
    void callBridgeProxy<{
      store?: { inbox?: Array<{ status?: string }> };
      status?: { inbox?: Array<{ status?: string }> };
      inbox?: Array<{ status?: string }>;
    }>("GET", "/v1/inbound-sync/status").then((res) => {
      if (!active || !res.ok || !res.result) return;
      const inbox = res.result.store?.inbox ?? res.result.status?.inbox ?? res.result.inbox;
      if (Array.isArray(inbox)) {
        setAutoSyncPendingCount(
          inbox.filter((item) => item?.status === "pending_review" || item?.status === "grace_waiting").length,
        );
      }
    });
    return () => {
      active = false;
    };
  }, [bridgeOnline]);

  useEffect(() => {
    if (!targetId || nav !== "workbench") {
      setPlatformOptionSources([]);
      return;
    }
    let active = true;
    void callBridgeProxy<{
      sources?: Array<{ id?: string; name?: string; source?: string; labelZh?: string; labelEn?: string } | string>;
    }>("GET", `/v1/platform-options/sources?platform=${encodeURIComponent(targetId)}`).then((res) => {
      if (!active) return;
      if (res.ok && res.result && Array.isArray(res.result.sources)) {
        setPlatformOptionSources(
          res.result.sources
            .map((src) =>
              typeof src === "string"
                ? src
                : (isEnUi ? src.labelEn || src.labelZh : src.labelZh || src.labelEn) ||
                  src.name ||
                  src.source ||
                  src.id ||
                  "",
            )
            .filter(Boolean),
        );
      } else {
        setPlatformOptionSources([]);
      }
    });
    return () => {
      active = false;
    };
  }, [targetId, nav, isEnUi]);

  const handleJumpToField = (fieldId: string, jumpTargetKey?: string) => {
    if (jumpTargetKey && selected.includes(jumpTargetKey)) {
      setTarget(jumpTargetKey);
      setView("version");
    }
    requestAnimationFrame(() => {
      const selectorMap: Record<string, string> = {
        "pp-field-title": 'textarea[data-field="title"]',
        "pp-field-content": 'textarea[data-field="content"]',
        "pp-field-tags": 'input[data-field="tags"]',
        "pp-field-media": 'input[data-field="media"]',
        "pp-field-first-comment": 'textarea[data-field="firstComment"]',
        "pp-field-schedule": 'input[data-field="scheduledPublishTime"]',
      };
      if (fieldId === "pp-field-first-comment") {
        const disc = document.querySelector<HTMLDetailsElement>("[data-first-comment-disclosure]");
        if (disc) disc.open = true;
      }
      const selector = selectorMap[fieldId] ?? 'textarea[data-field="content"]';
      const el = document.querySelector<HTMLElement>(selector);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.focus();
      }
    });
  };

  const handleApplyStarter = (starter: AppliedStarterPayload) => {
    const matchingPlatforms = starter.recommendedPlatforms.filter((id) => byId.has(id)).slice(0, 3);
    const applyPatch = () => {
      editor.update({
        title: starter.title,
        content: starter.content,
        tags: starter.tags,
        firstComment: starter.firstComment,
        ...(matchingPlatforms.length > 0 ? { platforms: matchingPlatforms } : {}),
      });
      setTagsInput(starter.tags.join(", "));
      setView("master");
      setChecked(false);
    };
    if (draft && draft.contentType !== starter.contentType) {
      void editor.changeKind(starter.contentType).then(applyPatch).catch(report);
    } else {
      applyPatch();
    }
  };

  const handleTrySamplePost = () => {
    const sample = STARTER_TEMPLATES[0];
    handleApplyStarter({
      id: sample.id,
      contentType: sample.contentType,
      title: isEnUi ? sample.titleEn : sample.titleZh,
      content: isEnUi ? sample.contentEn : sample.contentZh,
      tags: isEnUi ? [...sample.tagsEn] : [...sample.tagsZh],
      firstComment: isEnUi ? sample.firstCommentEn : sample.firstCommentZh,
      recommendedPlatforms: [...sample.recommendedPlatforms],
    });
    setChecked(true);
    toast.success(
      isEnUi
        ? "Sample post loaded! Preview each channel or click Publish when ready."
        : "已载入示例内容！你可以直接看右侧预览与字数检查，确认前不会真的发出去。",
    );
  };

  const handleCreatePostForDate = (dateIso: string) => {
    const ts = Date.parse(dateIso);
    const nextKind: Draft["contentType"] = "video";
    const fresh = emptyDraft(nextKind);
    if (Number.isFinite(ts)) {
      fresh.scheduledPublishTime = ts;
    }
    void editor
      .open(fresh)
      .then(() => {
        setView("master");
        setChecked(false);
        return navigate("workbench");
      })
      .catch(report);
  };

  const handleSaveCurrentDraftAsPack = async (meta: {
    title?: string;
    groupId?: string;
    maxUseCount?: number;
    tags?: string[];
  }) => {
    if (!draft) return;
    const title = meta.title?.trim() || draft.title.trim() || (isEnUi ? "Untitled Pack" : "未命名素材包");
    const tags = [...new Set([...(draft.tags ?? []), ...(meta.tags ?? [])])];
    const payload = {
      title,
      content: draft.content,
      contentType: draft.contentType,
      tags,
      groupId: meta.groupId,
      targetPlatforms: draft.platforms,
      firstComment: draft.firstComment,
      voicePresetId: selectedVoiceId || undefined,
      maxUseCount: meta.maxUseCount ?? 0,
      comments: followUpComments.map((c) => ({ content: c.content, delayMinutes: c.delayMinutes })),
    };
    const res = await callBridgeProxy<MaterialPack>("POST", "/v1/materials", payload);
    if (res.ok && res.result?.id) {
      const next = [res.result, ...materialsList.filter((item) => item.id !== res.result?.id)];
      setMaterialsList(next);
      writeLocalJson(LOCAL_MATERIALS_KEY, next);
      return;
    }
    const localPack: MaterialPack = {
      id: `local-pack-${crypto.randomUUID().slice(0, 8)}`,
      groupId: meta.groupId,
      title,
      content: draft.content,
      tags,
      targetPlatforms: [...draft.platforms],
      firstComment: draft.firstComment,
      voicePresetId: selectedVoiceId || undefined,
      useCount: 0,
      maxUseCount: meta.maxUseCount ?? 0,
      status: "active",
      updatedAt: Date.now(),
    };
    const next = [localPack, ...materialsList];
    setMaterialsList(next);
    writeLocalJson(LOCAL_MATERIALS_KEY, next);
  };

  const handleRunRepurpose = async (mode: "hooks" | "repurpose" | "translate") => {
    if (!draft || (!draft.title.trim() && !draft.content.trim())) return;
    setRepurposeBusy(true);
    setRepurposePreview("");
    try {
      const targetLang = /[\u3400-\u9fff]/.test(`${draft.title}${draft.content}`) ? "en" : "zh";
      const res = await callBridgeProxy<{
        variants?: Record<
          string,
          { title?: string; content?: string; tags?: string[]; description?: string; keywords?: string[] }
        >;
        hooks?: string[];
        title?: string;
        content?: string;
        executionMode?: string;
      }>("POST", "/v1/ai/repurpose", {
        mode,
        title: draft.title,
        content: draft.content,
        tags: draft.tags ?? [],
        platforms: selected.length > 0 ? selected : ["DYNAMIC_REDNOTE"],
        targetLang: mode === "translate" ? targetLang : undefined,
        presetId: selectedVoiceId || undefined,
      });

      if (res.ok && res.result) {
        if (mode === "hooks" && Array.isArray(res.result.hooks) && res.result.hooks.length > 0) {
          setRepurposePreview(res.result.hooks.map((h, i) => `${i + 1}. ${h}`).join("\n"));
          return;
        }
        if (res.result.variants && Object.keys(res.result.variants).length > 0) {
          const merged = { ...draft.variants };
          for (const [k, v] of Object.entries(res.result.variants)) {
            if (!v || typeof v !== "object") continue;
            const cleanVariant: Partial<Variant> = {};
            if (typeof v.title === "string") cleanVariant.title = v.title;
            if (typeof v.content === "string") cleanVariant.content = v.content;
            if (Array.isArray(v.tags)) cleanVariant.tags = v.tags.map(String);
            if (typeof v.description === "string") cleanVariant.description = v.description;
            if (Array.isArray(v.keywords)) cleanVariant.keywords = v.keywords.map(String);
            merged[k] = { ...merged[k], ...cleanVariant };
          }
          editor.update({ variants: merged });
          if (selected[0]) {
            setTarget(selected[0]);
            setView("version");
          }
          if (mode === "translate" && res.result.executionMode === "rule_fallback") {
            toast(
              isEnUi
                ? "AI translation model is not configured yet — applied local formatting fallback. Add a model in Settings for full translation."
                : "尚未配置 AI 翻译模型，已按本机规则整理字数和格式；在设置页接入模型即可启用整段双语翻译。",
            );
          } else {
            toast.success(isEnUi ? "Generated adapted channel copy." : "已生成改写版本，可在单渠道标签查看。");
          }
          return;
        }
        if (res.result.content) {
          setRepurposePreview(res.result.content);
          return;
        }
      }

      // Clean local deterministic fallback when Bridge is offline
      if (mode === "hooks") {
        const core = (draft.title || draft.content.split(/\r?\n/)[0] || "").trim().slice(0, 26);
        const localHooks = isEnUi
          ? [
              `1. Most people miss this one detail about ${core || "this workflow"}:`,
              `2. What changed after we simplified ${core || "our setup"} in 3 steps:`,
              `3. Save this checklist before trying ${core || "your next launch"}:`,
            ]
          : [
              `1. 为什么很多人做「${core || "这件事"}」总多花一半时间？`,
              `2. 实测 3 步优化「${core || "日常流程"}」，效果直接拉开差距：`,
              `3. 建议收藏！发「${core || "内容"}」前先对照这 3 条检查：`,
            ];
        setRepurposePreview(localHooks.join("\n"));
      } else {
        await adapt(false);
        toast(
          isEnUi
            ? "Applied instant local rule adaptation across selected channels."
            : "已通过本机规则一键整理为各平台适配版本。",
        );
      }
    } finally {
      setRepurposeBusy(false);
    }
  };
  const allConnectedRecords: ConnectedAccountRecord[] = connectedSnapshot?.records ?? [];
  const connectedRecordsForPlatform = (platform: PlatformInfo | undefined): ConnectedAccountRecord[] => {
    if (!platform) return [];
    if (Array.isArray(platform.connectedAccounts) && platform.connectedAccounts.length > 0) {
      return platform.connectedAccounts;
    }
    const key = resolveAccountKeyForPlatformName(platform.accountKey || platform.name);
    const matched = allConnectedRecords.filter((r) => resolveAccountKeyForPlatformName(r.accountKey) === key);
    if (matched.length > 0) return matched;
    if (platform.accountInfo?.username) {
      return [
        {
          id: `${key}:profile-default:${String(platform.accountInfo.accountId || platform.accountInfo.username)}`,
          accountKey: key,
          providerAccountId: String(platform.accountInfo.accountId || platform.accountInfo.username),
          username: platform.accountInfo.username,
          avatarUrl: platform.accountInfo.avatarUrl,
          profileUrl: platform.accountInfo.profileUrl,
          source: "browser_profile",
          profileId: "profile-default",
          profileLabel: locale.toLowerCase().startsWith("zh") ? "默认空间" : "Default",
          state: "connected",
          isDefaultForPlatform: true,
          lastVerifiedAt: Date.now(),
        },
      ];
    }
    return [];
  };
  const togglePlatformAccount = (platformName: string, accountId: string, allForPlatform: ConnectedAccountRecord[]) => {
    if (!draft) return;
    const current = draft.platformAccounts?.[platformName];
    const currentIds =
      Array.isArray(current) && current.length > 0
        ? current
        : [(allForPlatform.find((a) => a.state === "connected") ?? allForPlatform[0])?.id].filter((x): x is string =>
            Boolean(x),
          );
    const exists = currentIds.includes(accountId);
    const nextIds = exists ? currentIds.filter((id) => id !== accountId) : [...currentIds, accountId];
    const nextMap = { ...(draft.platformAccounts ?? {}) };
    if (nextIds.length > 0) {
      nextMap[platformName] = nextIds;
    } else {
      delete nextMap[platformName];
    }
    const nextPlatforms =
      nextIds.length > 0 && !selected.includes(platformName) ? [...selected, platformName] : selected;
    editor.update({ platforms: nextPlatforms, platformAccounts: nextMap });
    setChecked(false);
  };
  const normalizedQuery = query.trim().toLowerCase();
  const matchingAdapters = localized.filter(
    (platform) =>
      availability !== "directory" &&
      (availability !== "connected" || connectedRecordsForPlatform(platform).some((a) => a.state !== "needs_reauth")) &&
      (catalogKind === "all" || platform.type.toLowerCase() === catalogKind) &&
      (region === "all" || (region === "cn") === Boolean(platform.tags?.includes("CN"))) &&
      `${platform.platformName} ${platform.homeUrl} ${connectedRecordsForPlatform(platform)
        .map((a) => a.username)
        .join(" ")}`
        .toLowerCase()
        .includes(normalizedQuery),
  );
  const displayAdapterEntries = useMemo(() => {
    if (catalogKind !== "all") {
      return matchingAdapters.map((platform) => ({
        primary: platform,
        supportedKinds: [platform.type.toLowerCase() as Draft["contentType"]],
      }));
    }
    const groups = new Map<string, PlatformInfo[]>();
    for (const platform of matchingAdapters) {
      const normalizedKey = resolveAccountKeyForPlatformName(platform.accountKey || platform.name);
      const groupKey = CORE_KEY_SET.has(normalizedKey)
        ? `core:${normalizedKey}`
        : `name:${platform.platformName.trim().toLowerCase() || normalizedKey || platform.name}`;
      const list = groups.get(groupKey);
      if (list) list.push(platform);
      else groups.set(groupKey, [platform]);
    }
    const preferredKind = draft?.contentType;
    return Array.from(groups.values(), (group) => {
      const primary = group.find((p) => p.type.toLowerCase() === preferredKind) ?? group[0];
      const kindSet = new Set(group.map((p) => p.type.toLowerCase() as Draft["contentType"]));
      const supportedKinds = MODE_ORDER.filter((k) => kindSet.has(k));
      return { primary, supportedKinds };
    });
  }, [matchingAdapters, catalogKind, draft?.contentType]);
  const displayAdapters = displayAdapterEntries.map((entry) => entry.primary);
  const uniquePlatformTotal = useMemo(() => {
    const keys = new Set<string>();
    for (const platform of localized) {
      const normalizedKey = resolveAccountKeyForPlatformName(platform.accountKey || platform.name);
      keys.add(
        CORE_KEY_SET.has(normalizedKey)
          ? `core:${normalizedKey}`
          : `name:${platform.platformName.trim().toLowerCase() || normalizedKey || platform.name}`,
      );
    }
    return keys.size;
  }, [localized]);
  const liveConnectedRecords = allConnectedRecords.filter((r) => r.state !== "needs_reauth");
  const liveConnectedPlatformCount = new Set(
    liveConnectedRecords.map((r) => resolveAccountKeyForPlatformName(r.accountKey)),
  ).size;
  const matchingDirectory = DIRECTORY_CHANNELS.filter(
    (channel) =>
      availability !== "adapter" &&
      availability !== "connected" &&
      region !== "cn" &&
      (catalogKind === "all" || channel.kinds.includes(catalogKind as Draft["contentType"])) &&
      `${channel.name} ${channel.homeUrl}`.toLowerCase().includes(normalizedQuery),
  );
  const selectable = displayAdapters.filter((platform) => platform.type.toLowerCase() === draft?.contentType);
  const selectableIds = selectable.map((platform) => platform.name);
  const chosenMatches = selectableIds.filter((id) => selected.includes(id));
  const allMatchesSelected = selectableIds.length > 0 && chosenMatches.length === selectableIds.length;
  const toggleSelectAll = () => {
    if (!selectableIds.length) return;
    editor.update({
      platforms: allMatchesSelected
        ? selected.filter((id) => !selectableIds.includes(id))
        : [...selected, ...selectableIds.filter((id) => !selected.includes(id))],
    });
    setChecked(false);
  };
  const clearSelection = () => {
    editor.update({ platforms: [] });
    setChecked(false);
  };

  async function navigate(next: Nav) {
    try {
      await editor.flush();
      if (next === "drafts") {
        setDraftsSubTab("drafts");
        if (nav === "drafts") setDrafts(await listDrafts());
      }
      setNav(next);
      if (typeof history !== "undefined") {
        history.replaceState(null, "", `#view=${next}`);
      }
      setError(null);
      if (next === "channels") setCatalogKind("all");
      if (typeof window !== "undefined") window.scrollTo(0, 0);
    } catch (cause) {
      report(cause);
    }
  }
  const openCatalog = () => {
    setCatalogKind(draft?.contentType ?? "all");
    setQuery("");
    setCatalogOpen(true);
  };
  function selectPlatform(key: string) {
    const removing = selected.includes(key);
    const prevPlatforms = selected;
    const prevIndex = prevPlatforms.indexOf(key);
    const nextPlatforms = removing ? prevPlatforms.filter((item) => item !== key) : [...prevPlatforms, key];
    editor.update({ platforms: nextPlatforms });
    setChecked(false);
    if (removing && prevIndex >= 0) {
      const name = byId.get(key)?.platformName ?? key;
      const isZhNow = locale.toLowerCase().startsWith("zh");
      notifyUndo(isZhNow ? `已移除渠道「${name}」` : `Removed channel "${name}"`, isZhNow ? "撤销" : "Undo", () => {
        const latest = editor.current.current;
        if (!latest || latest.platforms.includes(key)) return;
        const restored = [...latest.platforms];
        restored.splice(Math.min(prevIndex, restored.length), 0, key);
        editor.update({ platforms: restored });
        setChecked(false);
      });
    }
  }
  function removeMediaWithUndo(url: string) {
    const current = editor.current.current;
    if (!current) return;
    const list = current.media ?? [];
    const index = list.findIndex((item) => item.url === url);
    if (index < 0) return;
    const removed = list[index];
    editor.update({ media: list.filter((item) => item.url !== url) });
    const isZhNow = locale.toLowerCase().startsWith("zh");
    notifyUndo(
      isZhNow ? `已移除素材「${removed.name}」` : `Removed "${removed.name}"`,
      isZhNow ? "撤销" : "Undo",
      () => {
        const latest = editor.current.current;
        if (!latest || latest.id !== current.id) return;
        const currentMedia = latest.media ?? [];
        if (currentMedia.some((item) => item.url === removed.url)) return;
        const restored = [...currentMedia];
        restored.splice(Math.min(index, restored.length), 0, removed);
        editor.update({ media: restored });
      },
    );
  }
  function patchVariant(patch: Partial<Variant>) {
    if (draft && targetId)
      editor.update({ variants: { ...draft.variants, [targetId]: { ...draft.variants[targetId], ...patch } } });
    setChecked(false);
  }
  function resetField(field?: keyof Variant) {
    if (!draft || !targetId) return;
    if (!field && !window.confirm(t("wsResetConfirm"))) return;
    const previousVariant = draft.variants[targetId] ? { ...draft.variants[targetId] } : undefined;
    const variants = { ...draft.variants };
    if (field) {
      const value = { ...variants[targetId] };
      delete value[field];
      if (Object.keys(value).length) variants[targetId] = value;
      else delete variants[targetId];
    } else delete variants[targetId];
    editor.update({ variants });
    setChecked(false);
    if (field && previousVariant && previousVariant[field] !== undefined) {
      const isZhNow = locale.toLowerCase().startsWith("zh");
      notifyUndo(isZhNow ? "已恢复跟随统一内容" : "Reset field to unified content", isZhNow ? "撤销" : "Undo", () => {
        const latest = editor.current.current;
        if (!latest || latest.id !== draft.id) return;
        editor.update({
          variants: {
            ...latest.variants,
            [targetId]: { ...latest.variants[targetId], [field]: previousVariant[field] },
          },
        });
        setChecked(false);
      });
    }
  }
  async function adapt(useAI: boolean) {
    if (!draft || !selected.length) return;
    const requested = adaptScope === "current" ? [targetId] : [...selected];
    if (!requested.length || requested.some((id) => !selected.includes(id))) return;
    const languagePlan = Object.fromEntries(
      requested.map((id) => [
        id,
        decideLanguage({
          text: `${draft.title}\n${draft.content}`,
          sourceLanguage: draft.sourceLanguage,
          targetLanguage: draft.targetLanguages?.[id],
          browserLanguage,
          chineseChannel: byId.get(id)?.tags?.includes("CN") ?? false,
        }),
      ]),
    );
    const replacing = requested.some((id) => draft.variants[id]);
    if (useAI) {
      const summary = requested
        .map((id) => {
          const decision = languagePlan[id];
          const language =
            decision.target === "source" ? t("wsLanguageKeepOriginal") : languageLabel(decision.target, getLocale());
          return `${byId.get(id)?.platformName ?? id}: ${language} · ${t({ keep: "wsLanguageKeep", translate: "wsLanguageTranslate", review: "wsLanguageReview" }[decision.action])}`;
        })
        .join("\n");
      if (!window.confirm(t("wsLanguageAdaptConfirm", summary, replacing ? t("wsLanguageReplaceWarning") : ""))) return;
    } else if (
      replacing &&
      !window.confirm(t("wsAdaptConfirm", requested.map((id) => byId.get(id)?.platformName ?? id).join(" / ")))
    )
      return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await editor.flush();
      const snapshot = editor.current.current;
      if (!snapshot || snapshot.id !== draft.id) throw uiError("wsDraftChanged");
      if (
        snapshot.title !== draft.title ||
        snapshot.content !== draft.content ||
        snapshot.sourceLanguage !== draft.sourceLanguage ||
        JSON.stringify(snapshot.targetLanguages) !== JSON.stringify(draft.targetLanguages)
      )
        throw uiError("wsDraftChanged");
      if (requested.some((id) => !snapshot.platforms.includes(id))) throw uiError("wsDraftChanged");
      if (useAI && snapshot.contentType === "podcast") throw uiError("wsAIPodcastUnavailable");
      const master = {
        title: snapshot.title,
        content: snapshot.contentType === "article" ? articleMarkdown(snapshot, mediaUrls) : snapshot.content,
        tags: snapshot.tags,
      };
      let usedRules = false;
      const variants = useAI
        ? await aiAdapt(
            master,
            snapshot.contentType as "dynamic" | "article" | "video",
            requested,
            Object.fromEntries(requested.map((id) => [id, languagePlan[id].target])),
          ).catch((cause: unknown) => {
            console.warn("PostPilot AI unavailable; using rules", cause instanceof Error ? cause.name : "Error");
            usedRules = true;
            return ruleAdaptAll(master, requested);
          })
        : ruleAdaptAll(master, requested);
      if (editor.current.current !== snapshot) throw uiError("wsDraftChanged");
      for (const value of Object.values(variants)) {
        if (snapshot.contentType === "article" && snapshot.format === "html" && value.content !== undefined)
          value.content = renderMarkdown(value.content);
        if (value.content)
          for (const [reference, url] of Object.entries(mediaUrls))
            value.content = value.content.replaceAll(url, reference);
      }
      editor.update({ variants: { ...snapshot.variants, ...variants } });
      setView("version");
      setChecked(true);
      if (usedRules) setNotice({ key: "wsAIUnavailableUsedRules" });
    } catch (cause) {
      report(cause);
    } finally {
      setBusy(false);
    }
  }
  async function addFiles(files: File[], role?: CoverRole): Promise<FileData[]> {
    if (!draft) return [];
    setBusy(true);
    const id = draft.id;
    try {
      const accepted = files.filter((file) =>
        role ? file.type.startsWith("image/") : /^(image|video|audio)\//.test(file.type),
      );
      if (!accepted.length) throw uiError("wsMediaRequired");
      const stored = await Promise.all(
        accepted.map(async (file) => ({
          name: file.name,
          type: file.type,
          size: file.size,
          url: await storeMedia(file),
        })),
      );
      if (editor.current.current?.id !== id) throw uiError("wsDraftChanged");
      editor.update(role ? { [role]: stored[0] } : { media: [...(editor.current.current.media ?? []), ...stored] });
      await editor.flush();
      return stored;
    } catch (cause) {
      report(cause);
      return [];
    } finally {
      setBusy(false);
    }
  }
  function handlePaste(event: ReactClipboardEvent<HTMLElement>) {
    if (!draft) return;
    const items = [...event.clipboardData.items]
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter((file): file is File => Boolean(file));
    const files = items.length
      ? items
      : [...event.clipboardData.files].filter((file) => file.type.startsWith("image/"));
    if (!files.length) return;
    if (!event.clipboardData.getData("text/plain")) event.preventDefault();
    const input =
      event.target instanceof HTMLTextAreaElement && event.target.dataset.field === "content" ? event.target : null;
    const origin = {
      draftId: draft.id,
      channel: view === "master" ? null : targetId,
      selection:
        draft.contentType === "article" && input
          ? { text: input.value, start: input.selectionStart, end: input.selectionEnd }
          : null,
    };
    setError(null);
    setNotice(null);
    void (async () => {
      const added = await addFiles(files);
      if (!added.length) return;
      const current = editor.current.current;
      if (!current || current.id !== origin.draftId) throw uiError("wsDraftChanged");
      if (origin.selection) {
        const previous = origin.channel === null ? current.content : (sourceFor(current, origin.channel).content ?? "");
        const images = added
          .map((file) => {
            if (current.format === "html") {
              const image = document.createElement("img");
              image.src = file.url;
              image.alt = file.name;
              return `<p>${image.outerHTML}</p>`;
            }
            const name = file.name
              .replace(/\\/g, "\\\\")
              .replace(/[\[\]]/g, "\\$&")
              .replace(/[\r\n]/g, " ");
            return `![${name}](${file.url})`;
          })
          .join("\n\n");
        const content =
          previous === origin.selection.text
            ? `${previous.slice(0, origin.selection.start)}\n\n${images}\n\n${previous.slice(origin.selection.end)}`
            : `${previous}\n\n${images}\n\n`;
        if (origin.channel === null) editor.update({ content });
        else
          editor.update({
            variants: { ...current.variants, [origin.channel]: { ...current.variants[origin.channel], content } },
          });
        await editor.flush();
      }
      setNotice({ key: "wsPastedImages", subs: [added.length] });
    })().catch(report);
  }
  async function runImport(load: () => Promise<ImportedContent>) {
    setBusy(true);
    setError(null);
    try {
      await editor.flush();
      const content = await load();
      const next = { ...emptyDraft("article"), ...content };
      await editor.open(next);
      editor.save(next);
      await editor.flush();
      setView("master");
      setNav("workbench");
      setNotice({ key: "wsImportComplete" });
    } catch (cause) {
      report(cause);
    } finally {
      setBusy(false);
    }
  }
  function resolveFile(file: FileData): FileData {
    const url = mediaUrls[file.url] ?? file.url;
    if (!url || url.startsWith("postpilot-media:")) throw uiError("wsMediaLoading");
    return { ...file, url };
  }
  function moveMedia(from: string, to?: string) {
    if (!to) return;
    const current = editor.current.current;
    if (!current || current.id !== draft?.id) return;
    const next = [...(current.media ?? [])];
    const source = next.findIndex((file) => file.url === from);
    const destination = next.findIndex((file) => file.url === to);
    if (source < 0 || destination < 0 || source === destination) return;
    const [file] = next.splice(source, 1);
    next.splice(destination, 0, file);
    editor.update({ media: next });
  }
  async function copyArticle() {
    if (!draft || draft.contentType !== "article") return;
    const current = view === "master" ? draft : { ...draft, ...sourceFor(draft, targetId) };
    try {
      const html = articleHtml(current, mediaUrls);
      const rich = (async () => {
        const document = new DOMParser().parseFromString(html, "text/html");
        for (const image of document.querySelectorAll("img")) {
          if (!image.src.startsWith("blob:")) continue;
          const file = assets.find((asset) => mediaUrls[asset.url] === image.src);
          const blob = file ? await readMedia(file.url) : undefined;
          if (!blob || !/^image\/(png|jpeg|gif|webp)$/.test(blob.type)) {
            image.replaceWith(document.createTextNode(image.alt));
            continue;
          }
          image.src = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(uiError("wsCopyFailed"));
            reader.readAsDataURL(blob);
          });
        }
        return new Blob([document.body.innerHTML], { type: "text/html" });
      })();
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": rich,
          "text/plain": new Blob([articleMarkdown(current, mediaUrls)], { type: "text/plain" }),
        }),
      ]);
      setNotice({ key: "wsArticleCopied" });
    } catch (cause) {
      report(cause);
    }
  }
  async function preparePublish() {
    if (!draft) return;
    setError(null);
    setBlockedIssues([]);
    setNotice(null);
    setChecked(true);
    setBusy(true);
    try {
      await editor.flush();
      const snapshot = editor.current.current;
      if (!snapshot || snapshot.id !== draft.id) throw uiError("wsDraftChanged");
      if (!snapshot.platforms.length) throw uiError("wsChooseFirst");
      const mediaCounts = {
        kind: snapshot.contentType,
        videoCount: (snapshot.media ?? []).filter((file) => file.type?.startsWith("video/")).length,
        audioCount: (snapshot.media ?? []).filter((file) => file.type?.startsWith("audio/")).length,
      };
      const imgCount = (snapshot.media ?? []).filter((file) => file.type?.startsWith("image/")).length;
      const failing = snapshot.platforms
        .map((key) => {
          const errs = lint(sourceFor(snapshot, key), getProfile(key), imgCount, mediaCounts).filter(
            (issue) => issue.level === "error",
          );
          if (errs.length === 0) return null;
          return {
            key,
            name: byId.get(key)?.platformName ?? key,
            reasons: errs.map((issue) => t(issue.key, ...(issue.subs ?? []))),
            missingMedia: errs.some((issue) =>
              ["ppLintImagesMin", "wsVideoRequired", "wsAudioRequired", "ppLintEmpty"].includes(issue.key),
            ),
          };
        })
        .filter(
          (item): item is { key: string; name: string; reasons: string[]; missingMedia: boolean } => item !== null,
        );
      if (failing.length > 0) {
        setBlockedIssues(failing);
        const summary = failing.map((item) => `${item.name}（${item.reasons.join("；")}）`).join("、");
        throw uiError("wsBlocked", summary);
      }
      if (snapshot.scheduledPublishTime) {
        if (!Number.isFinite(snapshot.scheduledPublishTime) || snapshot.scheduledPublishTime <= Date.now())
          throw uiError("ppScheduleFuture");
        if (
          !["video", "article"].includes(snapshot.contentType) ||
          snapshot.platforms.some((key) => !supportsNativeScheduling(key))
        )
          throw uiError("wsScheduleUnavailable");
      }
      const files = (snapshot.media ?? []).map(resolveFile);
      const images = files.filter((file) => file.type?.startsWith("image/"));
      const videos = files.filter((file) => file.type?.startsWith("video/"));
      const audios = files.filter((file) => file.type?.startsWith("audio/"));
      const cover = snapshot.cover ? resolveFile(snapshot.cover) : images[0];
      const firstComment = snapshot.firstComment?.trim() || undefined;
      const base = {
        title: snapshot.title,
        content: snapshot.content,
        tags: snapshot.tags,
        ...(firstComment ? { firstComment } : {}),
      };
      let data: SyncData["data"];
      switch (snapshot.contentType) {
        case "article":
          data = {
            title: snapshot.title,
            digest: snapshot.description ?? "",
            author: snapshot.author,
            category: snapshot.category,
            original: snapshot.original ?? true,
            allowComment: snapshot.allowComment ?? true,
            htmlContent: articleHtml(snapshot, mediaUrls),
            markdownContent: articleMarkdown(snapshot, mediaUrls),
            cover,
            images,
            tags: snapshot.tags,
            wordFileData: snapshot.sourceFile ? resolveFile(snapshot.sourceFile) : undefined,
            scheduledPublishTime: snapshot.scheduledPublishTime,
            ...(firstComment ? { firstComment } : {}),
          };
          break;
        case "video":
          if (videos.length !== 1) throw uiError("wsVideoRequired");
          data = {
            ...base,
            video: videos[0],
            cover,
            verticalCover: cover,
            horizontalCover: snapshot.horizontalCover ? resolveFile(snapshot.horizontalCover) : cover,
            description: snapshot.description,
            category: snapshot.category,
            original: snapshot.original,
            collectionId: snapshot.collectionId,
            scheduledPublishTime: snapshot.scheduledPublishTime,
          };
          break;
        case "podcast":
          if (audios.length !== 1) throw uiError("wsAudioRequired");
          data = { title: snapshot.title, description: snapshot.content, audio: audios[0], cover, tags: snapshot.tags };
          break;
        default:
          data = { ...base, images, videos };
      }
      const targets = await getPlatformInfos();
      const variants = Object.fromEntries(
        Object.entries(snapshot.variants).map(([id, value]) => [
          id,
          {
            ...value,
            ...(value.content === undefined
              ? {}
              : {
                  content:
                    snapshot.contentType === "article"
                      ? articleMarkdown({ content: value.content, format: snapshot.format }, mediaUrls)
                      : resolveContent(value.content, mediaUrls),
                }),
          },
        ]),
      );
      const expandedPlatforms = snapshot.platforms.flatMap((id) => {
        const platform = targets.find((item) => item.name === id);
        if (!platform || platform.type.toLowerCase() !== snapshot.contentType) throw uiError("wsWrongChannel");
        const chosenAccounts = resolveSelectedAccountsForPlatform(id, snapshot.platformAccounts, allConnectedRecords);
        if (chosenAccounts.length > 0) {
          return chosenAccounts.map((acct) => ({
            name: id,
            accountId: acct.id,
            accountName: acct.username,
            profileId: acct.profileId,
            injectUrl: platform.injectUrl,
            extraConfig: platform.extraConfig,
          }));
        }
        return [{ name: id, injectUrl: platform.injectUrl, extraConfig: platform.extraConfig }];
      });
      const request: SyncData = {
        data,
        variants,
        isAutoPublish: snapshot.autoPublish ?? false,
        platforms: expandedPlatforms,
      };
      const destinations = getPublishTargets(request).map(({ platform, url }) => ({
        platform,
        url: publicationUrl(url),
      }));
      setPublication({
        request,
        targets: destinations,
        draftId: snapshot.id,
        version: snapshot.version,
        title: snapshot.title,
      });
    } catch (cause) {
      report(cause);
    } finally {
      setBusy(false);
    }
  }
  async function confirmPublish() {
    if (!publication || busy) return;
    setBusy(true);
    try {
      await editor.flush();
      const current = editor.current.current;
      const saved = await getDraft(publication.draftId);
      if (
        !current ||
        current.id !== publication.draftId ||
        current.version !== publication.version ||
        saved?.version !== publication.version
      )
        throw uiError("wsDraftChanged");
      if (current.scheduledPublishTime && current.scheduledPublishTime <= Date.now()) throw uiError("ppScheduleFuture");
      const priorTasks = await listPublications(current.id);
      if (
        priorTasks.some(
          (task) =>
            task.draftVersion !== publication.version &&
            task.targets.some((target) => target.state === "running" || target.state === "needs_review"),
        ) &&
        !window.confirm(t("wsPublicationPriorUncertain"))
      )
        return;
      const request: SyncData = {
        ...publication.request,
        publication: {
          id: publicationId(publication.draftId, publication.version),
          draftId: publication.draftId,
          draftVersion: publication.version,
        },
      };
      const sourceWindowId = (await chrome.windows.getCurrent()).id;
      let response = await chrome.runtime.sendMessage({
        action: "MULTIPOST_EXTENSION_PUBLISH",
        data: request,
        sourceWindowId,
      });
      if (response?.status === "existing") {
        const failed = response.failedPlatforms as string[] | undefined;
        if (
          failed?.length &&
          window.confirm(
            t(
              "wsPublicationRetryFailedConfirm",
              [...new Set(failed)].map((key) => byId.get(key)?.platformName ?? key).join(" / "),
            ),
          )
        ) {
          response = await chrome.runtime.sendMessage({
            action: "MULTIPOST_EXTENSION_PUBLISH",
            data: { ...request, publication: { ...request.publication, retryFailed: true } },
            sourceWindowId,
          });
        } else {
          setNotice({ key: "wsPublicationExisting" });
          setNav("progress");
          return;
        }
      }
      if (response?.errorKey) throw uiError(response.errorKey);
      if (response?.status !== "received") throw uiError("wsPublishNotReceived");
      setNotice({ key: "wsPublishStarted" });
    } catch (cause) {
      report(cause);
    } finally {
      setBusy(false);
      setPublication(null);
    }
  }
  async function showHistory() {
    if (!draft) return;
    try {
      await editor.flush();
      setVersions(await getVersions(draft.id));
    } catch (cause) {
      report(cause);
    }
  }
  async function restore(version: DraftVersion) {
    if (!draft) return;
    try {
      await editor.flush();
      const snapshot = version.snapshot ?? {
        ...draft,
        title: version.title,
        content: version.content,
        tags: version.tags,
        variants: version.variants,
      };
      editor.update({
        ...snapshot,
        id: draft.id,
        sourceLanguage: snapshot.sourceLanguage,
        targetLanguages: snapshot.targetLanguages,
        version: editor.current.current?.version ?? draft.version,
        autoPublish: false,
      });
      await editor.flush();
      setVersions(null);
      setNav("workbench");
      setNotice({ key: "wsRestored", subs: [version.version] });
    } catch (cause) {
      report(cause);
    }
  }
  async function exportDraft() {
    if (!draft) return;
    try {
      await editor.flush();
      const url = URL.createObjectURL(
        new Blob([JSON.stringify({ draft: editor.current.current, versions: await getVersions(draft.id) }, null, 2)], {
          type: "application/json",
        }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = `postpilot-${draft.id}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice({ key: "wsExported" });
    } catch (cause) {
      report(cause);
    }
  }
  async function clearDraftAndCache() {
    if (!draft) return;
    if (!window.confirm(t("wsClearDraftConfirm", draft.title || t("wsUntitled")))) return;
    setBusy(true);
    try {
      await editor.flush().catch(() => undefined);
      await deleteDraftData(draft);
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(JOURNAL_PREFIX)) continue;
        try {
          const value = JSON.parse(localStorage.getItem(key) ?? "null") as { id?: string } | null;
          if (value?.id === draft.id) localStorage.removeItem(key);
        } catch {
          // Ignore malformed recovery journals; they are not this draft's cache.
        }
      }
      localStorage.removeItem(ACTIVE_KEY);
      sessionStorage.removeItem(ACTIVE_KEY);
      window.location.reload();
    } catch (cause) {
      report(cause);
      setBusy(false);
    }
  }
  async function deleteDraftFromList(item: Draft) {
    try {
      await deleteDraftData(item);
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(JOURNAL_PREFIX)) continue;
        try {
          const value = JSON.parse(localStorage.getItem(key) ?? "null") as { id?: string } | null;
          if (value?.id === item.id) localStorage.removeItem(key);
        } catch {
          // Ignore malformed recovery journals.
        }
      }
      setDrafts((prev) => prev.filter((entry) => entry.id !== item.id));
      if (draft?.id === item.id) {
        const remaining = drafts.filter((entry) => entry.id !== item.id);
        const nextDraft = remaining[0] ?? emptyDraft(item.contentType);
        await editor.open(nextDraft);
        setView("master");
        setChecked(false);
        setBlockedIssues([]);
      }
      toast.success(t("wsDraftDeleted", item.title || t("wsUntitled")));
    } catch (cause) {
      report(cause);
    }
  }
  async function newBlankDraft() {
    if (!draft) return;
    try {
      await editor.open(emptyDraft(draft.contentType));
      setView("master");
      setChecked(false);
      setNotice({ key: "wsNewBlankReady" });
    } catch (cause) {
      report(cause);
    }
  }
  function guideStep(step: number) {
    if (step === 2 || (step === 3 && !selected.length)) {
      openCatalog();
      return;
    }
    if (step === 4) {
      setChecked(true);
      document.querySelector(".pp-readiness")?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    setView(step === 1 ? "master" : "version");
    titleInput.current?.focus();
  }
  async function refreshChannelAccounts() {
    if (refreshingAccounts) return;
    setRefreshingAccounts(true);
    setError(null);
    try {
      const res = await chrome.runtime.sendMessage({ action: "POSTPILOT_PROBE_CONNECTED_ACCOUNTS" });
      if (!res?.ok) {
        await chrome.runtime.sendMessage({
          action: "MULTIPOST_EXTENSION_REFRESH_ACCOUNT_INFOS",
          data: { isFocused: true },
        });
      } else if (res.snapshot) {
        const snap = parseConnectedAccountsSnapshot(res.snapshot);
        if (snap) {
          setConnectedSnapshot(snap);
          const liveRecs = snap.records.filter((r) => r.state !== "needs_reauth");
          const livePlats = new Set(liveRecs.map((r) => resolveAccountKeyForPlatformName(r.accountKey))).size;
          setNotice({ key: "wsAccountsRefreshed", subs: [livePlats, liveRecs.length] });
        }
      }
      setPlatforms(await getPlatformInfos());
    } catch (cause) {
      report(cause);
    } finally {
      setRefreshingAccounts(false);
    }
  }
  function platformRow(platform: PlatformInfo, configurable = true, supportedKinds?: Draft["contentType"][]) {
    const compatible = platform.type.toLowerCase() === draft?.contentType;
    const openUrl = [platform.injectUrl, platform.homeUrl].find((url) => /^https?:\/\//.test(url ?? ""));
    const platAccounts = connectedRecordsForPlatform(platform);
    const activePlatAccounts = platAccounts.filter((a) => a.state !== "needs_reauth");
    const chosenIds = resolveSelectedAccountsForPlatform(platform.name, draft?.platformAccounts, platAccounts).map(
      (a) => a.id,
    );
    const accountSummary = formatPlatformAccountSuffix(activePlatAccounts, 2);
    return (
      <div
        className="pp-channel"
        key={platform.name}
        data-platform-card={platform.name}
        data-platform-title={platform.platformName}>
        <label className="pp-channel-select">
          <input
            type="checkbox"
            checked={selected.includes(platform.name)}
            disabled={!compatible}
            onChange={() => selectPlatform(platform.name)}
            aria-label={t("wsSelectChannel", platform.platformName)}
          />
          <PlatformLogo id={platform.name} name={platform.platformName} />
          <span className="pp-channel-copy">
            <strong style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
              <span>{platform.platformName}</span>
              {activePlatAccounts.length > 0 && <span className="pp-dot pp-dot-ok" aria-hidden="true" />}
              {accountSummary && (
                <span className="pp-account-meta" data-channel-connected-accounts={platform.name}>
                  {accountSummary}
                </span>
              )}
            </strong>
            <small>{domain(platform.homeUrl)}</small>
            {catalogKind === "all" && supportedKinds && supportedKinds.length > 0 && (
              <span className="pp-format-badges" data-platform-formats={supportedKinds.join(",")}>
                {supportedKinds.map((kind) => (
                  <span className="pp-format-badge" key={kind}>
                    {t(MODES[kind])}
                  </span>
                ))}
              </span>
            )}
            <small>
              {activePlatAccounts.length > 0
                ? t("wsCachedAccount", accountSummary)
                : platAccounts.length > 0
                  ? locale.toLowerCase().startsWith("zh")
                    ? `需重新登录 · ${platAccounts[0].username}`
                    : `Needs login · ${platAccounts[0].username}`
                  : t("wsAccountUnknown")}
            </small>
            {platAccounts.length > 1 && compatible && (
              <div
                className="pp-channel-multi-accounts"
                onClick={(event) => event.stopPropagation()}
                onKeyDown={(event) => event.stopPropagation()}>
                {platAccounts.map((acct) => {
                  const checkedAcct = chosenIds.includes(acct.id);
                  return (
                    <label key={acct.id} className="pp-channel-account-toggle" data-channel-account-option={acct.id}>
                      <input
                        type="checkbox"
                        aria-label={`${platform.platformName} · ${acct.username}`}
                        checked={checkedAcct}
                        onChange={() => togglePlatformAccount(platform.name, acct.id, platAccounts)}
                      />
                      <span
                        className={`pp-dot ${acct.state === "connected" ? "pp-dot-ok" : acct.state === "standby" ? "pp-dot-warn" : "pp-dot-error"}`}
                        aria-hidden="true"
                      />
                      <span>{acct.username}</span>
                      <span className="pp-account-meta">{acct.profileLabel}</span>
                    </label>
                  );
                })}
              </div>
            )}
            {!compatible && catalogKind !== "all" && <small>{t("wsWrongChannel")}</small>}
          </span>
        </label>
        <span className="pp-channel-actions">
          <button
            type="button"
            data-action="channel-add-account"
            data-platform-key={resolveAccountKeyForPlatformName(platform.accountKey || platform.name)}
            onClick={() => {
              void chrome.runtime
                .sendMessage({
                  action: "POSTPILOT_OPEN_ACCOUNT_PROFILE_LOGIN",
                  accountKey: resolveAccountKeyForPlatformName(platform.accountKey || platform.name),
                  targetUrl: openUrl,
                })
                .then((res) => {
                  if (!res?.ok && openUrl) window.open(openUrl, "_blank", "noopener,noreferrer");
                })
                .catch(() => {
                  if (openUrl) window.open(openUrl, "_blank", "noopener,noreferrer");
                });
            }}>
            <Plus size={12} aria-hidden="true" />
            {t("wsAddAccount")}
          </button>
          {openUrl && (
            <a
              className="pp-channel-open"
              data-open-platform={platform.name}
              href={openUrl}
              target="_blank"
              rel="noreferrer">
              {t("wsOpenPlatform")} ↗
            </a>
          )}
          {configurable && <ExtraInfoConfig platformInfo={platform} />}
        </span>
      </div>
    );
  }
  function catalog(configurable: boolean) {
    return (
      <>
        <div className="pp-dialog-tools">
          <label className="pp-search-label">
            <Search size={16} />
            <input
              type="search"
              aria-label={t("wsSearchChannels")}
              placeholder={t("wsSearchChannels")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <select aria-label={t("wsRegion")} value={region} onChange={(event) => setRegion(event.target.value)}>
            <option value="all">{t("wsAllRegions")}</option>
            <option value="cn">{t("wsChina")}</option>
            <option value="global">{t("wsGlobal")}</option>
          </select>
          <select aria-label={t("wsKind")} value={catalogKind} onChange={(event) => setCatalogKind(event.target.value)}>
            <option value="all">{t("wsAllFormats")}</option>
            {Object.entries(MODES).map(([id, key]) => (
              <option key={id} value={id}>
                {t(key)}
              </option>
            ))}
          </select>
          <select
            aria-label={t("wsAvailability")}
            value={availability}
            onChange={(event) => setAvailability(event.target.value)}>
            <option value="all">{t("wsAllAvailability")}</option>
            <option value="connected">{t("wsConnectedOnly")}</option>
            <option value="adapter">{t("wsAdapterOnly")}</option>
            <option value="directory">{t("wsDirectoryOnly")}</option>
          </select>
        </div>
        <div className="pp-catalog-selection">
          <label className="pp-check-label">
            <input
              type="checkbox"
              data-action="select-all"
              aria-label={t("wsSelectAll")}
              checked={allMatchesSelected}
              disabled={!selectableIds.length}
              ref={(node) => {
                if (node) node.indeterminate = chosenMatches.length > 0 && !allMatchesSelected;
              }}
              onChange={toggleSelectAll}
            />
            {t("wsSelectAll")}
          </label>
          <button type="button" data-action="clear-selection" disabled={!selected.length} onClick={clearSelection}>
            {t("wsClearSelection")}
          </button>
          <span className="pp-muted">{t("wsSelectionCount", selected.length, selectableIds.length)}</span>
        </div>
        <div className="pp-catalog-grid">
          {displayAdapterEntries.map(({ primary, supportedKinds }) =>
            platformRow(primary, configurable, supportedKinds),
          )}
          {matchingDirectory.map((channel) => (
            <div className="pp-channel pp-directory-entry" key={channel.id}>
              <PlatformLogo id={channel.id} name={channel.name} />
              <span className="pp-channel-copy">
                <strong>{channel.name}</strong>
                <small>{domain(channel.homeUrl)}</small>
                <small>{channel.kinds.map((kind) => t(MODES[kind])).join(" · ")}</small>
                <strong className="pp-directory-badge">{t("wsDirectoryOnly")}</strong>
                <small>{t("wsDirectoryHelp")}</small>
              </span>
              <a href={channel.homeUrl} target="_blank" rel="noreferrer">
                {t("wsOfficialSite")} ↗
              </a>
            </div>
          ))}
          {!displayAdapterEntries.length && !matchingDirectory.length && (
            <div className="pp-empty pp-catalog-empty">
              <p>{t("wsNoMatches")}</p>
              {(Boolean(query) ||
                region !== "all" ||
                availability !== "all" ||
                (configurable && catalogKind !== "all")) && (
                <button
                  type="button"
                  data-action="clear-channel-filters"
                  onClick={() => {
                    setQuery("");
                    setRegion("all");
                    setAvailability("all");
                    if (configurable) setCatalogKind("all");
                  }}>
                  {t("wsClearFilters")}
                </button>
              )}
            </div>
          )}
        </div>
      </>
    );
  }
  const navItems = [
    ["agents", Bot],
    ["workbench", PenLine],
    ["calendar", Calendar],
    ["materials", Layers],
    ["autosync", Repeat],
    ["channels", Grid2X2],
    ["drafts", Files],
    ["images", Images],
    ["progress", History],
    ["settings", Settings],
  ] as const;
  const activeScheduledCount = useMemo(
    () => calendarJobs.filter((job) => job.status !== "cancelled" && job.status !== "completed").length,
    [calendarJobs],
  );
  const libraryItemCount = materialsList.length + voicePresets.length;
  const isCalendarActive = nav === "calendar" || (nav === "drafts" && draftsSubTab === "calendar");
  const isMaterialsActive = nav === "materials" || (nav === "drafts" && draftsSubTab === "materials");
  const isZhLocale = locale.toLowerCase().startsWith("zh");
  const lintFixTips = (entry: CheckEntry): string[] => {
    const tips = entry.items.map((issue) => {
      const base = t(issue.key, ...(issue.subs ?? []));
      const fixMap: Record<string, string> = {
        ppLintTitle: isZhLocale ? "删减标题字数后再检查。" : "Shorten the title and re-check.",
        ppLintTitleMin: isZhLocale ? "补充完整标题，至少满足最小字数。" : "Lengthen the title to meet the minimum.",
        ppLintTitleNoPunct: isZhLocale
          ? "去掉标题中的标点或符号，仅保留文字、数字与空格。"
          : "Remove punctuation and symbols from the title.",
        ppLintBody: isZhLocale ? "精简正文或减少话题标签，留出足够字数空间。" : "Trim body text or reduce topic tags.",
        ppLintTags: isZhLocale ? "减少话题标签数量后再试。" : "Remove extra topic tags.",
        ppLintImages: isZhLocale ? "移除超出上限的图片附件。" : "Remove extra image attachments.",
        ppLintImagesMin: isZhLocale
          ? "该平台至少需要 1 张图片，请先添加图片素材后再发布。"
          : "This platform requires at least 1 image. Add an image first.",
        ppLintEmpty: isZhLocale
          ? "请先填写标题、正文或添加对应媒体素材。"
          : "Add a title, body, or supported media first.",
        wsUnsupportedMediaType: isZhLocale
          ? "当前内容形式不支持该媒体格式，请移除不匹配的文件。"
          : "Remove media files that do not match this content format.",
        ppLintLink: isZhLocale
          ? "建议把链接放到「自动首评 CTA」，正文只保留观点。"
          : "Move external links to the optional first comment.",
        ppLintRisky: isZhLocale
          ? "建议替换为客观克制的表达，降低被平台折叠的概率。"
          : "Replace absolute or promotional wording with neutral phrasing.",
      };
      const fix = fixMap[issue.key];
      return fix ? `${base} — ${fix}` : base;
    });
    if (!entry.known) {
      tips.push(t("wsLimitsUnknown"));
    }
    return tips.length ? tips : [t("wsNoKnownErrors")];
  };
  const commandActions = useMemo<CommandAction[]>(() => {
    const navGroup = isZhLocale ? "页面跳转" : "Navigation";
    const actionGroup = isZhLocale ? "常用操作" : "Quick Actions";
    const channelGroup = isZhLocale ? "当前已选渠道" : "Selected Channels";
    const draftGroup = isZhLocale ? "最近草稿" : "Recent Drafts";
    const items: CommandAction[] = [
      ...navItems.map(([id]) => ({
        id: `nav:${id}`,
        group: navGroup,
        label: t(NAV[id]),
        meta: nav === id ? (isZhLocale ? "当前" : "Current") : undefined,
        keywords:
          id === "calendar"
            ? [id, t(NAV[id]), "calendar", "schedule", "日历", "排期", "节气"]
            : id === "materials"
              ? [id, t(NAV[id]), "materials", "voice", "memory", "素材库", "品牌人设", "风格记忆"]
              : id === "autosync"
                ? [id, t(NAV[id]), "autosync", "同步", "朋友圈", "echo", "inbound", "rss"]
                : [id, t(NAV[id])],
        onSelect: () => void navigate(id),
      })),
      {
        id: "action:new-draft",
        group: actionGroup,
        label: t("wsNewBlank"),
        subtitle: isZhLocale ? "新建空白草稿并回到创作台" : "Start a blank draft in the editor",
        onSelect: () => {
          void newBlankDraft().then(() => setNav("workbench"));
        },
      },
      {
        id: "action:choose-channels",
        group: actionGroup,
        label: t("wsChooseChannels"),
        subtitle: isZhLocale ? "打开渠道矩阵弹窗添加发布平台" : "Open channel picker dialog",
        onSelect: () => {
          void navigate("workbench").then(() => openCatalog());
        },
      },
      {
        id: "action:check-draft",
        group: actionGroup,
        label: t("wsCheck"),
        subtitle: isZhLocale ? "检查当前各渠道字数、素材与合规提示" : "Check channel limits and hints",
        onSelect: () => {
          setNav("workbench");
          setChecked(true);
          toast.info(isZhLocale ? "已更新本机内容检查结果" : "Local content checks updated");
        },
      },
      {
        id: "action:ai-image",
        group: actionGroup,
        label: t("wsImageOpen"),
        subtitle: isZhLocale ? "打开配图与封面生成工具" : "Open cover and image dialog",
        onSelect: () => setImageOpen(true),
      },
      {
        id: "action:theme",
        group: actionGroup,
        label: t("wsThemeSwitch", themeName),
        subtitle: isZhLocale ? "循环切换浅色、深色或跟随系统" : "Cycle light, dark, or system theme",
        onSelect: () => cycleTheme(),
      },
      ...selected.map((id) => {
        const name = byId.get(id)?.platformName ?? id;
        return {
          id: `channel:${id}`,
          group: channelGroup,
          label: name,
          subtitle: isZhLocale ? "切换到该渠道独立编辑" : "Edit this channel's version",
          onSelect: () => {
            setNav("workbench");
            setTarget(id);
            setView("version");
          },
        };
      }),
      ...commandDrafts.map((item) => ({
        id: `draft:${item.id}`,
        group: draftGroup,
        label: item.title || t("wsUntitled"),
        subtitle: t(MODES[item.contentType]),
        meta: `v${item.version}`,
        onSelect: () => {
          void editor
            .open(item)
            .then(() => {
              setView("master");
              setNav("workbench");
              setChecked(false);
            })
            .catch(report);
        },
      })),
    ];
    return items;
  }, [byId, commandDrafts, isZhLocale, nav, selected, themeName]);
  const mediaCarouselItems = useMemo(
    () =>
      media
        .filter(
          (file) =>
            draft?.contentType !== "article" &&
            Boolean(mediaUrls[file.url] || !file.url.startsWith("postpilot-media:")),
        )
        .map((file) => ({
          id: file.url,
          src: mediaUrls[file.url] ?? file.url,
          name: file.name,
          type: file.type,
        })),
    [draft?.contentType, media, mediaUrls],
  );
  const fieldKey = (field: string) => (field === "title" ? "ppTitle" : field === "content" ? "ppBody" : "wsTags");
  function inheritance(field: keyof Variant) {
    return (
      view === "version" && (
        <span className="pp-inheritance">
          {draft?.variants[targetId]?.[field] !== undefined ? (
            <>
              <strong>{t("wsIndependent")}</strong>
              <button type="button" onClick={() => resetField(field)}>
                {t("wsResetField")}
              </button>
            </>
          ) : (
            t("wsInherited")
          )}
        </span>
      )
    );
  }

  const renderMaterialsPanel = () => (
    <WorkspaceMaterials
      isEn={!isZhLocale}
      loading={materialsLoading}
      groups={mergedMaterialGroups}
      materials={materialsList}
      mediaAssets={mediaLibraryAssets}
      voicePresets={voicePresets}
      styleMemory={styleMemoryRules}
      canSaveCurrentDraft={Boolean(draft && (draft.title.trim() || draft.content.trim()))}
      onRefresh={refreshMaterialsAndVoice}
      onUseMaterial={async (pack) => {
        editor.update({
          title: pack.title,
          content: pack.content,
          tags: pack.tags,
          firstComment: pack.firstComment ?? draft?.firstComment,
          ...(pack.targetPlatforms?.length ? { platforms: pack.targetPlatforms.filter((p) => byId.has(p)) } : {}),
        });
        setTagsInput(pack.tags.join(", "));
        setView("master");
        await navigate("workbench");
        toast.success(isZhLocale ? "已套用素材包到创作台" : "Applied material pack to Workbench");
      }}
      onPickOptimal={async ({ groupId, platform }) => {
        const effectivePlatform = platform || selected[0] || "DYNAMIC_X";
        const res = await callBridgeProxy<{ material?: MaterialPack; pack?: MaterialPack } | MaterialPack>(
          "POST",
          "/v1/materials/pick-optimal",
          {
            groupId,
            platform: effectivePlatform,
            contentType: draft?.contentType ?? "dynamic",
          },
        );
        if (res.ok && res.result) {
          const picked = "id" in res.result ? res.result : (res.result.material ?? res.result.pack ?? null);
          if (picked) return picked;
        }
        const candidates = materialsList
          .filter((p) => p.status === "active")
          .filter((p) => !groupId || p.groupId === groupId)
          .filter((p) => !p.maxUseCount || p.useCount < p.maxUseCount)
          .sort((a, b) => a.useCount - b.useCount);
        return candidates[0] ?? null;
      }}
      onSaveCurrentAsPack={handleSaveCurrentDraftAsPack}
      onDeleteMaterial={async (id) => {
        await callBridgeProxy("DELETE", `/v1/materials/${encodeURIComponent(id)}`);
        const next = materialsList.filter((item) => item.id !== id);
        setMaterialsList(next);
        writeLocalJson(LOCAL_MATERIALS_KEY, next);
      }}
      onArchiveMaterial={async (id, status) => {
        await callBridgeProxy("POST", `/v1/materials/${encodeURIComponent(id)}/archive`, { status });
        const next = materialsList.map((item) => (item.id === id ? { ...item, status } : item));
        setMaterialsList(next);
        writeLocalJson(LOCAL_MATERIALS_KEY, next);
      }}
      onToggleMediaFavorite={async (assetId, favorite) => {
        await callBridgeProxy("PATCH", `/v1/media-library/${encodeURIComponent(assetId)}`, {
          favorite,
        });
        setMediaLibraryAssets((prev) => prev.map((item) => (item.id === assetId ? { ...item, favorite } : item)));
      }}
      onDeleteMediaAsset={async (assetId) => {
        await callBridgeProxy("DELETE", `/v1/media-library/${encodeURIComponent(assetId)}`);
        setMediaLibraryAssets((prev) => prev.filter((item) => item.id !== assetId));
      }}
      onSaveVoicePreset={async (preset) => {
        const res = await callBridgeProxy<BrandVoicePreset>("POST", "/v1/brand-voice/presets", preset);
        const saved: BrandVoicePreset =
          res.ok && res.result?.id
            ? res.result
            : {
                ...preset,
                id: preset.id || `local-voice-${crypto.randomUUID().slice(0, 8)}`,
                updatedAt: Date.now(),
              };
        const next = [saved, ...voicePresets.filter((item) => item.id !== saved.id)];
        setVoicePresets(next);
        writeLocalJson(LOCAL_VOICE_KEY, next);
      }}
      onDeleteVoicePreset={async (id) => {
        await callBridgeProxy("DELETE", `/v1/brand-voice/presets/${encodeURIComponent(id)}`);
        const next = voicePresets.filter((item) => item.id !== id);
        setVoicePresets(next);
        writeLocalJson(LOCAL_VOICE_KEY, next);
      }}
      onToggleStyleRule={async (id, enabled) => {
        await callBridgeProxy("PATCH", `/v1/style-memory/${encodeURIComponent(id)}`, { enabled });
        const next = styleMemoryRules.map((item) => (item.id === id ? { ...item, enabled } : item));
        setStyleMemoryRules(next);
        writeLocalJson(LOCAL_MEMORY_KEY, next);
      }}
      onAddStyleRule={async ({ rule, category }: { rule: string; category: StyleMemoryCategory }) => {
        const res = await callBridgeProxy<StyleMemoryRule>("POST", "/v1/style-memory", {
          rule,
          category,
        });
        const created: StyleMemoryRule =
          res.ok && res.result?.id
            ? res.result
            : {
                id: `local-rule-${crypto.randomUUID().slice(0, 8)}`,
                rule,
                category,
                enabled: true,
                source: "manual",
                createdAt: Date.now(),
              };
        const next = [created, ...styleMemoryRules];
        setStyleMemoryRules(next);
        writeLocalJson(LOCAL_MEMORY_KEY, next);
      }}
      onDeleteStyleRule={async (id) => {
        await callBridgeProxy("DELETE", `/v1/style-memory/${encodeURIComponent(id)}`);
        const next = styleMemoryRules.filter((item) => item.id !== id);
        setStyleMemoryRules(next);
        writeLocalJson(LOCAL_MEMORY_KEY, next);
      }}
      onDistillStyleMemory={async () => {
        const res = await callBridgeProxy<{ rules?: StyleMemoryRule[] }>("POST", "/v1/style-memory/distill", {});
        if (res.ok) {
          if (res.result && Array.isArray(res.result.rules) && res.result.rules.length > 0) {
            const byRuleId = new Map(styleMemoryRules.map((item) => [item.id, item]));
            for (const added of res.result.rules) {
              byRuleId.set(added.id, added);
            }
            const mergedRules = [...byRuleId.values()];
            setStyleMemoryRules(mergedRules);
            writeLocalJson(LOCAL_MEMORY_KEY, mergedRules);
          }
          await refreshMaterialsAndVoice();
          return;
        }
        const fallbackRule: StyleMemoryRule = {
          id: `local-distilled-${Date.now()}`,
          rule: isZhLocale
            ? "开头先亮出核心收获，正文分条说明并保留清晰互动提问。"
            : "Lead with one clear outcome, use numbered takeaways, and end with one reader question.",
          category: "structure",
          enabled: true,
          source: "distilled",
          createdAt: Date.now(),
        };
        const next = [fallbackRule, ...styleMemoryRules].slice(0, 20);
        setStyleMemoryRules(next);
        writeLocalJson(LOCAL_MEMORY_KEY, next);
      }}
    />
  );

  const renderCalendarPanel = () => (
    <WorkspaceCalendar
      jobs={calendarJobs}
      groups={snapshotGroups.map((g) => ({
        id: g.id,
        name: g.name,
        accountCount: g.accountCount,
        platforms: g.platforms,
      }))}
      isEn={!isZhLocale}
      loading={calendarLoading}
      onReschedule={async (jobId, newScheduledAtIso, keepTime) => {
        const res = await callBridgeProxy("POST", "/v1/queue/reschedule", {
          jobId,
          scheduledAt: newScheduledAtIso,
          preserveTimeOfDay: keepTime,
        });
        if (!res.ok) {
          const localMatch = drafts.find((d) => d.id === jobId);
          if (localMatch) {
            setCalendarJobs((prev) => prev.map((j) => (j.id === jobId ? { ...j, scheduledAt: newScheduledAtIso } : j)));
            return;
          }
          throw new Error(res.error || (isZhLocale ? "本地排期服务未在线" : "Local scheduler offline"));
        }
        await refreshCalendarJobs();
      }}
      onToggleMode={async (jobId, mode) => {
        const res = await callBridgeProxy("POST", "/v1/queue/status-mode", { jobId, mode });
        if (!res.ok) {
          throw new Error(res.error || (isZhLocale ? "切换状态失败" : "Failed to switch mode"));
        }
        await refreshCalendarJobs();
      }}
      onEditJob={(job) => {
        const match = drafts.find((d) => d.id === job.id);
        if (match) {
          void editor
            .open(match)
            .then(() => navigate("workbench"))
            .catch(report);
        } else {
          void navigate("agents");
        }
      }}
      onCancelJob={async (jobId) => {
        await new Promise((resolve) => {
          chrome.runtime.sendMessage(
            { action: "POSTPILOT_AUTONOMOUS_QUEUE_ACTION", queueAction: "cancel", jobId },
            resolve,
          );
        });
        await refreshCalendarJobs();
      }}
      onRefresh={refreshCalendarJobs}
      onCreateForDate={handleCreatePostForDate}
    />
  );

  return (
    <>
      <AppToaster theme={theme} />
      <CommandPalette
        open={commandOpen}
        onOpenChange={setCommandOpen}
        onToggle={() => setCommandOpen((prev) => !prev)}
        actions={commandActions}
        title={isZhLocale ? "快速跳转" : "Quick jump"}
        placeholder={isZhLocale ? "搜索草稿、渠道或常用操作…" : "Search drafts, channels, or actions…"}
        emptyLabel={isZhLocale ? "没有找到匹配项" : "No matching commands"}
        hintLabel={isZhLocale ? "输入关键词直达页面、草稿或渠道" : "Type to jump to any draft, channel, or view"}
        closeLabel={t("wsClose")}
      />
      <div className="pp-workbench" data-workspace="postpilot">
        <aside className="pp-rail">
          <div className="pp-brand">
            <img src={logo} width={30} height={30} alt="" />
            PostPilot
          </div>
          <nav aria-label={t("wsNavigation")}>
            {navItems.map(([id, Icon]) => {
              const badgeCount =
                id === "calendar"
                  ? activeScheduledCount
                  : id === "materials"
                    ? libraryItemCount
                    : id === "autosync"
                      ? autoSyncPendingCount
                      : 0;
              return (
                <button
                  type="button"
                  data-nav={id}
                  key={id}
                  aria-current={nav === id ? "page" : undefined}
                  aria-label={t(NAV[id])}
                  onClick={() => void navigate(id)}>
                  <Icon size={18} aria-hidden="true" />
                  <span className="pp-nav-label">{t(NAV[id])}</span>
                  {badgeCount > 0 && <span className="pp-nav-count">{badgeCount}</span>}
                </button>
              );
            })}
          </nav>
          <button
            type="button"
            data-variant="secondary"
            className="pp-rail-agent-status"
            data-action="rail-agent-status"
            onClick={() => void navigate("agents")}>
            <span className={`pp-dot ${bridgeOnline ? "pp-dot-ok" : "pp-dot-warn"}`} />
            <span>
              {bridgeOnline
                ? locale.toLowerCase().startsWith("zh")
                  ? "智能体协同就绪"
                  : "Agent Runtime Ready"
                : locale.toLowerCase().startsWith("zh")
                  ? "连接智能体"
                  : "Connect Agent"}
            </span>
          </button>
          <p className="pp-rail-note">{t("wsRailNote")}</p>
        </aside>
        <main className="pp-workspace pp-main">
          <header className="pp-topbar">
            <div className="pp-crumb">
              {nav === "workbench" || nav === "images" ? (
                <>
                  <span>{t(NAV[nav])} /</span>
                  <strong>{draft?.title || t("wsUntitled")}</strong>
                </>
              ) : (
                <strong>{t(NAV[nav])}</strong>
              )}
            </div>
            <div className="pp-topbar-tools">
              <a
                className="pp-gtm-link"
                data-variant="secondary"
                data-action="gtm-landing"
                href={gtmSuiteHref}
                title={
                  activeConsoleBrand === "pulseagent"
                    ? "Open PulseAgent MarTech Console (console.pulseagent.io)"
                    : "打开 PaibaoWork 智能体营销工作台 (console.paibaowork.com)"
                }
                target="_blank"
                rel="noopener noreferrer">
                {GTM_SUITE_CTA_LABEL}
              </a>
              <label className="pp-language">
                <span>{t("wsLanguage")}</span>
                <select
                  data-field="language"
                  aria-label={t("wsLanguage")}
                  value={language}
                  onChange={(event) => {
                    const next = event.target.value as Lang;
                    void editor
                      .flush()
                      .then(() => setLang(next))
                      .catch(report);
                  }}>
                  <option value="zh_CN">中文</option>
                  <option value="en">English</option>
                  <option value="auto">{t("ppLangAuto")}</option>
                </select>
              </label>
              <output
                className={`pp-save-state pp-save-${editor.state}`}
                hidden={nav !== "workbench" && nav !== "images"}>
                {busy
                  ? t("wsProcessing")
                  : t(
                      {
                        loading: "wsLoading",
                        ready: "wsReady",
                        saving: "wsSaving",
                        saved: "wsSaved",
                        error: "wsSaveError",
                      }[editor.state],
                    )}
              </output>
              <button
                type="button"
                data-variant="secondary"
                className="pp-theme-toggle"
                data-action="theme-toggle"
                aria-label={t("wsThemeSwitch", themeName)}
                title={t("wsThemeSwitch", themeName)}
                onClick={cycleTheme}>
                {theme === "dark" ? <Moon size={16} /> : theme === "light" ? <Sun size={16} /> : <Monitor size={16} />}
                <span>{themeName}</span>
              </button>
            </div>
          </header>
          <div className="pp-content">
            <section className="pp-studio-bar" data-studio-bar aria-label={t("wsStudioBarLabel")}>
              <button
                type="button"
                data-variant="secondary"
                className="pp-cmdk-trigger pp-studio-search-pill"
                data-action="open-command-palette"
                aria-label={t("wsQuickJumpAria")}
                onClick={() => setCommandOpen(true)}>
                <span className="pp-studio-search-copy">
                  <Search size={15} aria-hidden="true" />
                  <span>{t("wsQuickJumpPill")}</span>
                </span>
                <kbd>⌘K</kbd>
              </button>
              <nav className="pp-studio-switcher" data-studio-switcher aria-label={t("wsStudioSwitcherLabel")}>
                <button
                  type="button"
                  className="pp-studio-switcher-btn"
                  data-studio-jump="workbench"
                  aria-current={nav === "workbench" ? "page" : undefined}
                  onClick={() => void navigate("workbench")}>
                  <PenLine size={14} aria-hidden="true" />
                  <span>{t("wsStudioWorkbenchShort")}</span>
                </button>
                <button
                  type="button"
                  className="pp-studio-switcher-btn"
                  data-studio-jump="calendar"
                  aria-current={isCalendarActive ? "page" : undefined}
                  onClick={() => void navigate("calendar")}>
                  <Calendar size={14} aria-hidden="true" />
                  <span>{t("wsStudioCalendarShort")}</span>
                  {activeScheduledCount > 0 && <span className="pp-studio-badge">{activeScheduledCount}</span>}
                </button>
                <button
                  type="button"
                  className="pp-studio-switcher-btn"
                  data-studio-jump="materials"
                  aria-current={isMaterialsActive ? "page" : undefined}
                  onClick={() => void navigate("materials")}>
                  <Layers size={14} aria-hidden="true" />
                  <span>{t("wsStudioMaterialsShort")}</span>
                  {libraryItemCount > 0 && <span className="pp-studio-badge">{libraryItemCount}</span>}
                </button>
              </nav>
              <button
                type="button"
                className="pp-studio-status-pill"
                data-action="studio-connected-status"
                onClick={() => void navigate("channels")}>
                <span
                  className={`pp-dot ${liveConnectedPlatformCount > 0 ? "pp-dot-ok" : "pp-dot-warn"}`}
                  aria-hidden="true"
                />
                <span>
                  {liveConnectedPlatformCount > 0
                    ? t("wsStudioConnectedPill", liveConnectedPlatformCount)
                    : t("wsStudioConnectNow")}
                </span>
              </button>
            </section>
            {Boolean(error || editor.error) && (
              <div className="pp-error" role="alert">
                <p style={{ margin: 0 }}>{errorMessage(error || editor.error)}</p>
                <div className="pp-blocked-actions">
                  {blockedIssues.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      data-action="jump-blocked-channel"
                      data-platform={item.key}
                      onClick={() => {
                        setError(null);
                        setBlockedIssues([]);
                        setTarget(item.key);
                        setView("version");
                        requestAnimationFrame(() => {
                          document
                            .querySelector(".pp-channel-editor-switch")
                            ?.scrollIntoView({ behavior: "smooth", block: "center" });
                        });
                      }}>
                      {t("wsJumpToChannel", item.name)}
                    </button>
                  ))}
                  {blockedIssues.some((item) => item.missingMedia) && (
                    <button
                      type="button"
                      className="pp-primary"
                      data-action="jump-blocked-media"
                      onClick={() => {
                        setError(null);
                        setBlockedIssues([]);
                        requestAnimationFrame(() => {
                          document
                            .querySelector(".pp-dropzone")
                            ?.scrollIntoView({ behavior: "smooth", block: "center" });
                        });
                      }}>
                      {t("wsJumpToMedia")}
                    </button>
                  )}
                  {blockedIssues.length === 0 && (
                    <button type="button" onClick={() => void editor.fork().catch(report)}>
                      {t("wsFork")}
                    </button>
                  )}
                </div>
              </div>
            )}
            {notice && <output className="pp-notice">{t(notice.key, ...(notice.subs ?? []))}</output>}
            {editor.recoveries.length > 0 && (
              <section className="pp-notice">
                <strong>{t("wsRecoveryFound")}</strong>
                {editor.recoveries.map((item) => (
                  <button type="button" key={item.key} onClick={() => void editor.recover(item).catch(report)}>
                    {t("wsRecoverCopy", item.draft.title || t("wsUntitled"))}
                  </button>
                ))}
              </section>
            )}
            {!draft ? (
              <p>{t("wsLoading")}</p>
            ) : (
              <>
                {nav === "workbench" && (
                  <>
                    <div className="pp-heading">
                      <div>
                        <h1>{t("wsNewContent", t(MODES[draft.contentType]))}</h1>
                        <p>{t("wsSubtitle")}</p>
                      </div>
                      <div className="pp-heading-tools">
                        <button
                          type="button"
                          data-variant="secondary"
                          data-action="new-blank-draft"
                          onClick={() => void newBlankDraft()}>
                          <Plus size={14} />
                          {t("wsNewBlank")}
                        </button>
                        <fieldset className="pp-modes" aria-label={t("wsKind")}>
                          {Object.entries(MODES).map(([id, key]) => (
                            <button
                              type="button"
                              key={id}
                              data-kind={id}
                              aria-pressed={draft.contentType === id}
                              disabled={busy}
                              onClick={() => {
                                void editor.changeKind(id as Draft["contentType"]).catch(report);
                                setChecked(false);
                                setView("master");
                              }}>
                              {t(key)}
                            </button>
                          ))}
                        </fieldset>
                      </div>
                    </div>
                    {isEmpty && <WorkspaceGuide onStep={guideStep} />}
                    {isEmpty && (
                      <WorkspaceStarterGallery
                        isEn={!isZhLocale}
                        onApplyStarter={handleApplyStarter}
                        onTrySample={handleTrySamplePost}
                      />
                    )}
                    <details className="pp-import pp-panel" open={isEmpty || undefined}>
                      <summary>{t("wsImport")}</summary>
                      <div className="pp-import-heading">
                        <p className="pp-muted">{t("wsImportHelp")}</p>
                      </div>
                      <div className="pp-import-row">
                        <input
                          type="url"
                          data-field="import-url"
                          aria-label={t("wsImportUrl")}
                          placeholder="https://"
                          value={importAddress}
                          onChange={(event) => setImportAddress(event.target.value)}
                        />
                        <button
                          type="button"
                          data-variant="secondary"
                          disabled={busy || !importAddress.trim()}
                          onClick={() => void runImport(() => importUrl(importAddress))}>
                          {t("wsImportFromUrl")}
                        </button>
                        <label className="pp-import-file">
                          {t("wsChooseFile")}
                          <input
                            className="sr-only"
                            type="file"
                            data-field="import-file"
                            aria-label={t("wsImportFile")}
                            accept=".md,.markdown,.txt,.html,.htm,.docx"
                            disabled={busy}
                            onChange={(event) => {
                              const file = event.target.files?.[0];
                              if (file) void runImport(() => importFile(file));
                              event.target.value = "";
                            }}
                          />
                        </label>
                        <small className="pp-muted">MD · HTML · TXT · DOCX</small>
                      </div>
                    </details>
                    <div className={`pp-editor-grid ${isEmpty ? "is-empty" : ""}`}>
                      <section className="pp-editor-col" onPaste={handlePaste}>
                        <section className="pp-recipients" aria-label={t("wsSendTo")}>
                          <div className="pp-recipients-head">
                            <strong>{t("wsSendTo")}</strong>
                            <span className="pp-muted">
                              {isZhLocale ? (
                                <>
                                  已选 <AnimatedCounter value={selected.length} /> 个入口
                                </>
                              ) : (
                                <>
                                  <AnimatedCounter value={selected.length} /> selected
                                </>
                              )}
                            </span>
                          </div>
                          <div className="pp-recipient-row">
                            {selected.map((id) => {
                              const platform = byId.get(id);
                              const entry = issues.find((item) => item.key === id);
                              const active = view !== "master" && targetId === id;
                              const chosenAccts = resolveSelectedAccountsForPlatform(
                                id,
                                draft?.platformAccounts,
                                connectedRecordsForPlatform(platform),
                              );
                              const recipientAcctLabel = formatPlatformAccountSuffix(chosenAccts, 1);
                              const hasLiveAccount = chosenAccts.some((a) => a.state !== "needs_reauth");
                              return (
                                <div className={`pp-recipient ${active ? "is-active" : ""}`} key={id}>
                                  <button
                                    type="button"
                                    className="pp-recipient-main"
                                    data-recipient={id}
                                    aria-pressed={active}
                                    aria-label={t("wsEditChannelNamed", platform?.platformName ?? id)}
                                    onClick={() => {
                                      setTarget(id);
                                      setView("version");
                                    }}>
                                    <PlatformLogo id={id} name={platform?.platformName ?? id} />
                                    <span>{platform?.platformName ?? id}</span>
                                    {recipientAcctLabel && (
                                      <>
                                        <span
                                          className={`pp-account-dot ${hasLiveAccount ? "pp-account-dot-ok" : "pp-account-dot-warn"}`}
                                          aria-hidden="true"
                                        />
                                        <span className="pp-recipient-account" data-recipient-account={id}>
                                          {recipientAcctLabel}
                                        </span>
                                      </>
                                    )}
                                    {checked && <span className={`pp-dot pp-dot-${checkLevel(entry)}`} />}
                                  </button>
                                  <button
                                    type="button"
                                    className="pp-recipient-remove"
                                    aria-label={t("wsRemoveChannel", platform?.platformName ?? id)}
                                    onClick={() => selectPlatform(id)}>
                                    <X size={12} />
                                  </button>
                                </div>
                              );
                            })}
                            <button
                              type="button"
                              data-variant="secondary"
                              className="pp-recipient-add"
                              data-action="open-catalog"
                              aria-label={t("wsChooseChannels")}
                              onClick={openCatalog}>
                              <Plus size={14} />
                              {!selected.length && <span>{t("wsChooseChannels")}</span>}
                            </button>
                          </div>
                        </section>
                        {selected.length > 0 && (
                          <section
                            className="pp-effective-limits-bar"
                            data-effective-limits-bar
                            aria-label={t("wsEffectiveLimitsHeading")}>
                            <div className="pp-effective-limits-chips">
                              <strong style={{ fontSize: 12 }}>{isZhLocale ? "共同限制：" : "Shared limits:"}</strong>
                              {effectiveLimits.titleMax !== null && (
                                <span className="pp-effective-limit">
                                  <span>
                                    {isZhLocale
                                      ? `标题 ≤ ${effectiveLimits.titleMax}`
                                      : `Title ≤ ${effectiveLimits.titleMax}`}
                                  </span>
                                  {effectiveLimits.limitedBy.title && (
                                    <small>
                                      (
                                      {isZhLocale
                                        ? effectiveLimits.limitedBy.title.labelZh
                                        : effectiveLimits.limitedBy.title.labelEn}
                                      )
                                    </small>
                                  )}
                                </span>
                              )}
                              {effectiveLimits.bodyMax !== null && (
                                <span className="pp-effective-limit">
                                  <span>
                                    {isZhLocale
                                      ? `正文 ≤ ${effectiveLimits.bodyMax}`
                                      : `Body ≤ ${effectiveLimits.bodyMax}`}
                                  </span>
                                  {effectiveLimits.limitedBy.body && (
                                    <small>
                                      (
                                      {isZhLocale
                                        ? effectiveLimits.limitedBy.body.labelZh
                                        : effectiveLimits.limitedBy.body.labelEn}
                                      )
                                    </small>
                                  )}
                                </span>
                              )}
                              {effectiveLimits.tagMax !== null && (
                                <span className="pp-effective-limit">
                                  <span>
                                    {isZhLocale
                                      ? `标签 ≤ ${effectiveLimits.tagMax}`
                                      : `Tags ≤ ${effectiveLimits.tagMax}`}
                                  </span>
                                  {effectiveLimits.limitedBy.tags && (
                                    <small>
                                      (
                                      {isZhLocale
                                        ? effectiveLimits.limitedBy.tags.labelZh
                                        : effectiveLimits.limitedBy.tags.labelEn}
                                      )
                                    </small>
                                  )}
                                </span>
                              )}
                              {effectiveLimits.imageMax !== null && draft.contentType !== "video" && (
                                <span className="pp-effective-limit">
                                  <span>
                                    {isZhLocale
                                      ? `图片 ≤ ${effectiveLimits.imageMax}`
                                      : `Images ≤ ${effectiveLimits.imageMax}`}
                                  </span>
                                  {effectiveLimits.limitedBy.images && (
                                    <small>
                                      (
                                      {isZhLocale
                                        ? effectiveLimits.limitedBy.images.labelZh
                                        : effectiveLimits.limitedBy.images.labelEn}
                                      )
                                    </small>
                                  )}
                                </span>
                              )}
                            </div>
                            {effectiveLimits.incompatibilities.length > 0 && (
                              <div className="pp-effective-incompat">
                                {effectiveLimits.incompatibilities.map((item) => (
                                  <div className="pp-effective-incompat-row" key={`${item.platform}-${item.reasonEn}`}>
                                    <strong>{isZhLocale ? item.labelZh : item.labelEn}</strong>
                                    <span>{isZhLocale ? item.reasonZh : item.reasonEn}</span>
                                    <small>· {isZhLocale ? item.fixHintZh : item.fixHintEn}</small>
                                  </div>
                                ))}
                              </div>
                            )}
                          </section>
                        )}
                        {errorSummaryGroups.length > 0 && (
                          <ErrorSummaryBanner
                            groups={errorSummaryGroups}
                            isEn={!isZhLocale}
                            onJumpToField={handleJumpToField}
                          />
                        )}
                        <div className="pp-panel">
                          <div className="pp-panel-head pp-edit-modes" role="tablist" aria-label={t("wsEditViews")}>
                            <button
                              type="button"
                              data-editor-view="master"
                              role="tab"
                              aria-selected={view === "master"}
                              onClick={() => setView("master")}>
                              {t("wsEditGlobal")}
                            </button>
                            <button
                              type="button"
                              data-editor-view="version"
                              role="tab"
                              aria-selected={view === "version"}
                              disabled={!selected.length}
                              aria-label={
                                targetId ? t("wsEditChannelNamed", targetInfo?.platformName ?? "") : t("wsEditChannel")
                              }
                              onClick={() => {
                                if (!targetId && selected[0]) setTarget(selected[0]);
                                setView("version");
                              }}>
                              {targetId ? t("wsEditChannelNamed", targetInfo?.platformName ?? "") : t("wsEditChannel")}
                            </button>
                            <button
                              type="button"
                              data-editor-view="diff"
                              role="tab"
                              aria-selected={view === "diff"}
                              disabled={!selected.length || view === "master"}
                              onClick={() => setView("diff")}>
                              {t("wsDiff")}
                            </button>
                          </div>
                          {view !== "master" && (
                            <div className="pp-channel-editor-switch">
                              <div className="pp-channel-editor-head">
                                <strong>{t("wsEditingChannel", targetInfo?.platformName ?? t("wsNoChannel"))}</strong>
                                <button
                                  type="button"
                                  className="pp-link"
                                  data-action="back-to-global"
                                  onClick={() => setView("master")}>
                                  {t("wsBackToGlobal")}
                                </button>
                              </div>
                              {targetId && (
                                <button type="button" onClick={() => resetField()}>
                                  {t("wsResetChannel")}
                                </button>
                              )}
                            </div>
                          )}
                          {view === "version" && checked && targetId && activeCheck && (
                            <section
                              className={`pp-channel-check pp-level-${checkLevel(activeCheck)}`}
                              data-check-for={targetId}
                              aria-live="polite">
                              <div className="pp-channel-check-head">
                                <span className={`pp-dot pp-dot-${checkLevel(activeCheck)}`} />
                                <strong>
                                  {t("wsCheckHeading")} · {targetInfo?.platformName ?? targetId}
                                </strong>
                                {activeCheck.items.length > 0 && (
                                  <span>{t("wsCheckPending", activeCheck.items.length)}</span>
                                )}
                                {!activeCheck.known && <span>{t("wsCheckUnknownShort")}</span>}
                              </div>
                              {activeCheck.items.map((issue, index) => (
                                <p
                                  className={issue.level === "error" ? "pp-check-error" : "pp-muted"}
                                  key={`${issue.key}-${index}`}>
                                  {t(issue.key, ...(issue.subs ?? []))}
                                </p>
                              ))}
                              {!activeCheck.known && <p className="pp-muted">{t("wsLimitsUnknown")}</p>}
                              {activeCheck.known && !activeCheck.items.length && (
                                <p className="pp-check-ok">{t("wsNoKnownErrors")}</p>
                              )}
                            </section>
                          )}
                          <div
                            className="pp-editor-body"
                            role="tabpanel"
                            aria-label={t(
                              view === "master" ? "wsMaster" : view === "version" ? "wsVersion" : "wsDiff",
                            )}>
                            {view !== "master" && !targetId ? (
                              <p>{t("wsChooseFirst")}</p>
                            ) : view === "diff" ? (
                              <div className="pp-diff">
                                {(["title", "content", "tags"] as const).map((field) => (
                                  <section key={field}>
                                    <h3>{t(fieldKey(field))}</h3>
                                    <div>
                                      <div>
                                        <small>{t("wsMaster")}</small>
                                        <pre>{displayField(draft[field])}</pre>
                                      </div>
                                      <div>
                                        <small>{targetInfo?.platformName}</small>
                                        <pre>{displayField(variant[field])}</pre>
                                      </div>
                                    </div>
                                  </section>
                                ))}
                              </div>
                            ) : (
                              <>
                                <label className="pp-field">
                                  <span className="pp-field-head">
                                    <span>{t(view === "master" ? "wsMasterTitle" : "wsVersionTitle")}</span>
                                    {view === "version" && (
                                      <small
                                        className={`pp-limit ${titleLimit !== undefined && titleCount > titleLimit ? "pp-limit-over" : ""}`}
                                        title={
                                          titleLimit !== undefined
                                            ? t("wsLimitHint", t("wsVersionTitle"), titleCount, titleLimit)
                                            : undefined
                                        }>
                                        {titleLimit !== undefined ? `${titleCount}/${titleLimit}` : titleCount}
                                      </small>
                                    )}
                                  </span>
                                  <textarea
                                    ref={titleInput}
                                    data-field="title"
                                    className="pp-title-input"
                                    rows={2}
                                    placeholder={t("wsTitlePlaceholder")}
                                    aria-label={t(view === "master" ? "wsMasterTitle" : "wsVersionTitle")}
                                    value={view === "master" ? draft.title : (variant.title ?? "")}
                                    onChange={(event) => {
                                      view === "master"
                                        ? editor.update({ title: event.target.value })
                                        : patchVariant({ title: event.target.value });
                                      setChecked(false);
                                    }}
                                  />
                                </label>
                                {inheritance("title")}
                                <label className="pp-field">
                                  <span className="pp-field-head">
                                    <span>{t(view === "master" ? "wsMasterBody" : "wsVersionBody")}</span>
                                    {view === "version" && (
                                      <small
                                        className={`pp-limit ${bodyLimit !== undefined && bodyCount > bodyLimit ? "pp-limit-over" : ""}`}
                                        title={
                                          bodyLimit !== undefined
                                            ? t("wsLimitHint", t("wsVersionBody"), bodyCount, bodyLimit)
                                            : undefined
                                        }>
                                        {bodyLimit !== undefined ? `${bodyCount}/${bodyLimit}` : bodyCount}
                                      </small>
                                    )}
                                  </span>
                                  <textarea
                                    data-field="content"
                                    className="pp-body-input"
                                    placeholder={t("wsBodyPlaceholder")}
                                    aria-label={t(view === "master" ? "wsMasterBody" : "wsVersionBody")}
                                    value={view === "master" ? draft.content : (variant.content ?? "")}
                                    onChange={(event) => {
                                      view === "master"
                                        ? editor.update({ content: event.target.value })
                                        : patchVariant({ content: event.target.value });
                                      setChecked(false);
                                    }}
                                  />
                                </label>
                                {inheritance("content")}
                                <label className="pp-field pp-tags-field">
                                  <span className="pp-field-head">
                                    <span>{t("wsTags")}</span>
                                    {view === "version" && (
                                      <small
                                        className={`pp-limit ${tagLimit !== undefined && currentTags.length > tagLimit ? "pp-limit-over" : ""}`}
                                        title={
                                          tagLimit !== undefined
                                            ? t("wsLimitHint", t("wsTags"), currentTags.length, tagLimit)
                                            : undefined
                                        }>
                                        {tagLimit !== undefined
                                          ? `${currentTags.length}/${tagLimit}`
                                          : currentTags.length}
                                      </small>
                                    )}
                                  </span>
                                  <input
                                    data-field="tags"
                                    aria-label={t("wsTags")}
                                    placeholder={t("wsTagsPlaceholder")}
                                    value={tagsInput}
                                    onChange={(event) => {
                                      setTagsInput(event.target.value);
                                      view === "master"
                                        ? editor.update({ tags: parseTags(event.target.value) })
                                        : patchVariant({ tags: parseTags(event.target.value) });
                                    }}
                                  />
                                </label>
                                {inheritance("tags")}
                                {view === "version" && ["article", "video"].includes(draft.contentType) && (
                                  <>
                                    <label className="pp-field pp-tags-field">
                                      {t("wsSummary")}
                                      <textarea
                                        rows={3}
                                        value={variant.description ?? ""}
                                        onChange={(event) => patchVariant({ description: event.target.value })}
                                      />
                                    </label>
                                    {inheritance("description")}
                                  </>
                                )}
                              </>
                            )}
                          </div>
                          <div className="pp-editor-foot">
                            <span>
                              {isZhLocale ? (
                                <>
                                  标题 <AnimatedCounter value={count(draft.title)} /> 字 · 正文{" "}
                                  <AnimatedCounter value={count(draft.content)} /> 字
                                </>
                              ) : (
                                <>
                                  Title <AnimatedCounter value={count(draft.title)} /> · Body{" "}
                                  <AnimatedCounter value={count(draft.content)} />
                                </>
                              )}
                            </span>
                            {draft.contentType === "article" && (
                              <button
                                type="button"
                                data-variant="secondary"
                                data-action="copy-article"
                                onClick={() => void copyArticle()}>
                                <Copy size={14} />
                                {t("wsCopyArticle")}
                              </button>
                            )}
                            {!isEmpty && (
                              <button
                                type="button"
                                data-variant="secondary"
                                data-action="save-draft-as-pack"
                                onClick={() => {
                                  void handleSaveCurrentDraftAsPack({})
                                    .then(() => {
                                      toast.success(
                                        isZhLocale ? "已存入素材库，随时可一键复用" : "Saved to Material Library",
                                      );
                                    })
                                    .catch(report);
                                }}>
                                <BookmarkPlus size={14} aria-hidden="true" />
                                {t("wsSaveAsMaterialPack")}
                              </button>
                            )}
                            <button
                              type="button"
                              data-variant="secondary"
                              data-action="history"
                              onClick={() => void showHistory()}>
                              <History size={14} />
                              {t("wsHistory")}
                              {draft.version ? ` · ${draft.version}` : ""}
                            </button>
                          </div>
                          {!isEmpty && (
                            <details className="pp-adapt-details">
                              <summary>{t("wsAdaptSection")}</summary>
                              <section className="pp-adapt-toolbar" aria-label={t("wsAdaptHeading")}>
                                <div className="pp-adapt-intro">
                                  <Sparkles size={18} aria-hidden="true" />
                                  <div>
                                    <strong>{t("wsAdaptHeading")}</strong>
                                    <p>{t("wsAdaptHelp")}</p>
                                  </div>
                                </div>
                                <div className="pp-adapt-controls">
                                  <select
                                    data-field="adapt-scope"
                                    aria-label={t("wsAdaptScope")}
                                    value={adaptScope}
                                    disabled={busy || !selected.length}
                                    onChange={(event) => setAdaptScope(event.target.value as "all" | "current")}>
                                    <option value="all">{t("wsAdaptAll", selected.length)}</option>
                                    <option value="current" disabled={!targetId}>
                                      {t("wsAdaptCurrent", targetInfo?.platformName ?? t("wsNoChannel"))}
                                    </option>
                                  </select>
                                  <button
                                    className="pp-primary"
                                    type="button"
                                    data-action="ai-adapt"
                                    disabled={
                                      busy ||
                                      !aiConfigReady ||
                                      !selected.length ||
                                      (!draft.title.trim() && !draft.content.trim()) ||
                                      draft.contentType === "podcast"
                                    }
                                    onClick={() => (aiConfigured ? void adapt(true) : void navigate("settings"))}>
                                    <Sparkles size={15} aria-hidden="true" />
                                    {t(
                                      busy
                                        ? "wsAIWorking"
                                        : adaptScope === "current"
                                          ? "wsAIAdaptCurrent"
                                          : "wsAIAdaptAll",
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    data-action="format-cleanup"
                                    disabled={
                                      busy || !selected.length || (!draft.title.trim() && !draft.content.trim())
                                    }
                                    onClick={() => void adapt(false)}>
                                    {t("wsRuleAdapt")}
                                  </button>
                                </div>
                                <div className="pp-ai-connection">
                                  <span>
                                    {aiConfigReady
                                      ? t(aiConfigured ? "wsAIConfigured" : "wsAIUnconfigured", aiName)
                                      : t("wsAIConnectionLoading")}
                                  </span>
                                  <button type="button" onClick={() => void navigate("settings")}>
                                    {t("wsAIConfigure")}
                                  </button>
                                </div>
                                {draft.contentType === "podcast" && (
                                  <p className="pp-muted">{t("wsAIPodcastUnavailable")}</p>
                                )}
                                <div className="pp-ai-repurpose-bar" data-ai-repurpose-bar>
                                  <select
                                    data-field="workbench-voice-preset"
                                    aria-label={isZhLocale ? "选择品牌人设" : "Select brand voice"}
                                    value={selectedVoiceId}
                                    onChange={(event) => {
                                      const nextId = event.target.value;
                                      setSelectedVoiceId(nextId);
                                      const chosen = voicePresets.find((preset) => preset.id === nextId);
                                      if (chosen?.defaultFirstComment && !draft.firstComment?.trim()) {
                                        editor.update({ firstComment: chosen.defaultFirstComment });
                                      }
                                    }}>
                                    <option value="">{isZhLocale ? "默认品牌口吻" : "Default Brand Voice"}</option>
                                    {voicePresets.map((preset) => (
                                      <option key={preset.id} value={preset.id}>
                                        {preset.name}
                                      </option>
                                    ))}
                                  </select>
                                  <button
                                    type="button"
                                    data-action="ai-repurpose-hooks"
                                    disabled={repurposeBusy || (!draft.title.trim() && !draft.content.trim())}
                                    onClick={() => void handleRunRepurpose("hooks")}>
                                    <Wand2 size={13} aria-hidden="true" />
                                    {isZhLocale ? "生成开头钩子" : "Generate Hooks"}
                                  </button>
                                  <button
                                    type="button"
                                    data-action="ai-repurpose-rewrite"
                                    disabled={repurposeBusy || (!draft.title.trim() && !draft.content.trim())}
                                    onClick={() => void handleRunRepurpose("repurpose")}>
                                    {isZhLocale ? "按口吻改写" : "Repurpose"}
                                  </button>
                                  <button
                                    type="button"
                                    data-action="ai-repurpose-translate"
                                    disabled={repurposeBusy || (!draft.title.trim() && !draft.content.trim())}
                                    onClick={() => void handleRunRepurpose("translate")}>
                                    {isZhLocale ? "双语互译" : "Translate"}
                                  </button>
                                </div>
                                {repurposePreview && (
                                  <div className="pp-notice" style={{ whiteSpace: "pre-wrap", marginTop: 8 }}>
                                    <strong>
                                      {isZhLocale ? "建议开头与改写参考：" : "Suggested hooks & rewrite:"}
                                    </strong>
                                    <div style={{ marginTop: 4 }}>{repurposePreview}</div>
                                  </div>
                                )}
                                <WorkspaceLanguages
                                  draft={draft}
                                  platforms={selected
                                    .map((id) => byId.get(id))
                                    .filter((platform): platform is PlatformInfo => Boolean(platform))}
                                  browserLanguage={browserLanguage}
                                  onChange={editor.update}
                                />
                              </section>
                            </details>
                          )}
                        </div>
                        <MediaDropzone
                          disabled={busy}
                          inputAriaLabel={t("wsAddMedia")}
                          rejectMessage={
                            isZhLocale
                              ? "请拖入图片、视频或音频文件，不支持其他格式。"
                              : "Please drop image, video, or audio files only."
                          }
                          onFiles={(files) => {
                            void addFiles(files).then((added) => {
                              if (added.length > 0) {
                                toast.success(
                                  isZhLocale ? `已添加 ${added.length} 个素材` : `Added ${added.length} media file(s)`,
                                );
                              }
                            });
                          }}>
                          {({ open, isDragActive }) => (
                            <>
                              <ImagePlus />
                              <div>
                                <strong>
                                  {isDragActive
                                    ? isZhLocale
                                      ? "松开即可添加素材"
                                      : "Drop files to attach"
                                    : t("wsMediaHeading")}
                                </strong>
                                <p>{t("wsMediaHelp")}</p>
                              </div>
                              <button type="button" data-variant="secondary" disabled={busy} onClick={open}>
                                {t("wsAddMedia")}
                              </button>
                              <button
                                type="button"
                                data-variant="secondary"
                                data-action="phone-upload"
                                title={t("wsPhoneHint")}
                                disabled={busy}
                                onClick={() => window.open("https://filehelper.weixin.qq.com/", "_blank", "noopener")}>
                                <Smartphone size={14} />
                                {t("wsPhoneUpload")}
                              </button>
                              <button
                                type="button"
                                data-variant="secondary"
                                data-action="ai-image-open"
                                title={t("wsImageOpenHint")}
                                disabled={busy}
                                onClick={() => setImageOpen(true)}>
                                <Sparkles size={14} />
                                {t("wsImageOpen")}
                              </button>
                            </>
                          )}
                        </MediaDropzone>
                        <SortableMediaList
                          items={media}
                          onReorder={(fromUrl, toUrl) => moveMedia(fromUrl, toUrl)}
                          onRemove={removeMediaWithUndo}
                          dragLabel={(name) => (isZhLocale ? `拖动调整顺序：${name}` : `Drag to reorder: ${name}`)}
                          moveUpLabel={(name) => t("wsMoveMediaUp", name)}
                          moveDownLabel={(name) => t("wsMoveMediaDown", name)}
                          removeLabel={(name) => t("wsRemoveMedia", name)}
                        />
                        {["video", "article"].includes(draft.contentType) && (
                          <div className="pp-panel pp-settings-panel" style={{ marginTop: 12 }}>
                            <ScheduleDatePicker
                              value={draft.scheduledPublishTime}
                              onChange={(nextTimestamp) => editor.update({ scheduledPublishTime: nextTimestamp })}
                              isZh={isZhLocale}
                              label={isZhLocale ? "日历定时发布" : "Schedule date"}
                              clearLabel={isZhLocale ? "清除时间" : "Clear"}
                              tomorrowLabel={isZhLocale ? "明天 09:00" : "Tomorrow 09:00"}
                              timeLabel={isZhLocale ? "发送时间" : "Publish time"}
                              placeholderLabel={isZhLocale ? "立即或手动发送" : "Not scheduled"}
                              disabled={busy}
                            />
                          </div>
                        )}
                        <WorkspaceDetails
                          draft={draft}
                          urls={mediaUrls}
                          busy={busy}
                          nativeScheduleLabels={localized
                            .filter((platform) => supportsNativeScheduling(platform.name))
                            .map((platform) => platform.platformName)}
                          onChange={editor.update}
                          onCover={(file, role) => void addFiles([file], role)}
                          onFormat={(format) =>
                            editor.update({
                              format,
                              content: convertFormat(draft, format, mediaUrls),
                              variants: Object.fromEntries(
                                Object.entries(draft.variants).map(([id, value]) => [
                                  id,
                                  {
                                    ...value,
                                    ...(value.content === undefined
                                      ? {}
                                      : {
                                          content: convertFormat(
                                            { ...draft, content: value.content },
                                            format,
                                            mediaUrls,
                                          ),
                                        }),
                                  },
                                ]),
                              ),
                            })
                          }
                        />
                        <p className="pp-muted">{t("wsStorageHelp")}</p>
                      </section>
                      <section className="pp-preview-col">
                        <div className="pp-preview-heading">
                          <strong>{t("wsPreview")}</strong>
                          <select
                            aria-label={t("wsPreviewChannel")}
                            value={targetId}
                            onChange={(event) => setTarget(event.target.value)}>
                            <option value="" disabled>
                              {t("wsChooseChannels")}
                            </option>
                            {selected.map((id) => (
                              <option key={id} value={id}>
                                {byId.get(id)?.platformName ?? id}
                              </option>
                            ))}
                          </select>
                        </div>
                        <article className="pp-native-card">
                          {(() => {
                            const previewAccount = targetId
                              ? resolveSelectedAccountsForPlatform(
                                  targetId,
                                  draft.platformAccounts,
                                  connectedRecordsForPlatform(targetInfo),
                                )[0]
                              : undefined;
                            const previewAvatar =
                              previewAccount?.avatarUrl && /^https?:\/\//i.test(previewAccount.avatarUrl)
                                ? previewAccount.avatarUrl
                                : undefined;
                            return (
                              <div className="pp-native-author">
                                <img
                                  src={previewAvatar || logo}
                                  className={previewAvatar ? "pp-native-avatar" : undefined}
                                  width={39}
                                  height={39}
                                  alt=""
                                  referrerPolicy="no-referrer"
                                  onError={(event) => {
                                    if (event.currentTarget.src !== logo) {
                                      event.currentTarget.src = logo;
                                      event.currentTarget.classList.remove("pp-native-avatar");
                                    }
                                  }}
                                />
                                <div>
                                  <strong>
                                    {previewAccount?.username ??
                                      targetInfo?.accountInfo?.username ??
                                      t("wsPreviewAccount")}
                                  </strong>
                                  <small>
                                    {targetInfo?.platformName ?? t("wsNoChannel")} · {t("wsPreviewDisclaimer")}
                                  </small>
                                </div>
                              </div>
                            );
                          })()}
                          <h2>{variant.title || t("wsPreviewTitle")}</h2>
                          {draft.contentType === "article" ? (
                            <div
                              className="pp-native-article"
                              dangerouslySetInnerHTML={{
                                __html: articleHtml(
                                  { content: variant.content ?? "", format: draft.format },
                                  mediaUrls,
                                ),
                              }}
                            />
                          ) : (
                            <p className="pp-native-text">{variant.content || t("wsPreviewEmpty")}</p>
                          )}
                          <p className="pp-native-tags">{(variant.tags ?? []).map((tag) => `#${tag}`).join("　")}</p>
                          <div className="pp-native-media">
                            <MediaCarousel
                              items={mediaCarouselItems}
                              label={isZhLocale ? "多图与媒体预览" : "Post media preview"}
                              prevLabel={isZhLocale ? "上一张" : "Previous media"}
                              nextLabel={isZhLocale ? "下一张" : "Next media"}
                              slideLabel={(index, total) =>
                                isZhLocale ? `第 ${index} 项，共 ${total} 项` : `Item ${index} of ${total}`
                              }
                            />
                          </div>
                        </article>
                        {targetId && (
                          <div className="pp-backup-actions" style={{ marginTop: 10 }}>
                            <button
                              type="button"
                              data-action="copy-channel-adapted"
                              onClick={() => {
                                const tagLine = (variant.tags ?? []).length
                                  ? `\n\n${(variant.tags ?? []).map((tg) => `#${tg}`).join(" ")}`
                                  : "";
                                const combined =
                                  `${variant.title ? `${variant.title}\n\n` : ""}${variant.content ?? ""}${tagLine}`.trim();
                                void navigator.clipboard
                                  .writeText(combined)
                                  .then(() => setNotice({ key: "wsAdaptedChannelCopied" }))
                                  .catch(report);
                              }}>
                              <Copy size={14} aria-hidden="true" />
                              {t("wsCopyAdaptedChannel")}
                            </button>
                            {(() => {
                              const studioHref = [targetInfo?.injectUrl, targetInfo?.homeUrl].find((u) =>
                                /^https?:\/\//.test(u ?? ""),
                              );
                              return studioHref ? (
                                <a
                                  className="pp-channel-open"
                                  data-action="open-target-studio"
                                  href={studioHref}
                                  target="_blank"
                                  rel="noopener noreferrer">
                                  {t("wsOpenCreatorStudio")}
                                </a>
                              ) : null;
                            })()}
                          </div>
                        )}
                      </section>
                      {!isEmpty && (
                        <aside className="pp-channels">
                          <details className="pp-panel pp-settings-panel pp-channel-details">
                            <summary>{t("wsChannelAccounts", selected.length)}</summary>
                            <div className="pp-channel-list">
                              {selected
                                .map((id) => byId.get(id))
                                .filter((platform): platform is PlatformInfo => Boolean(platform))
                                .map((platform) => platformRow(platform))}
                            </div>
                            <button
                              className="pp-catalog-button"
                              type="button"
                              data-action="open-catalog"
                              onClick={openCatalog}>
                              <Plus size={14} />
                              {t("wsChooseChannels")}
                            </button>
                            <p className="pp-muted">
                              {t("wsCatalogSummary", platforms.length, DIRECTORY_CHANNELS.length)}
                            </p>
                          </details>
                          <div className="pp-readiness">
                            <div className="pp-section-heading">
                              <h2>{t("wsCheckHeading")}</h2>
                              {checked && selected.length > 0 && (
                                <span>
                                  {pendingChecks || unknownChecks ? (
                                    <>
                                      {isZhLocale ? "待处理 " : "To fix "}
                                      <AnimatedCounter value={pendingChecks} />
                                      {unknownChecks > 0 && (
                                        <>
                                          {" · "}
                                          {isZhLocale ? "待确认 " : "Unverified "}
                                          <AnimatedCounter value={unknownChecks} />
                                        </>
                                      )}
                                    </>
                                  ) : (
                                    t("wsCheckAllClear", selected.length)
                                  )}
                                </span>
                              )}
                            </div>
                            {!checked ? (
                              <p className="pp-muted">{t("wsCheckHint")}</p>
                            ) : !selected.length ? (
                              <p>{t("wsChooseFirst")}</p>
                            ) : (
                              <div className="pp-check-chips">
                                {issues.map((entry) => {
                                  const name = byId.get(entry.key)?.platformName ?? entry.key;
                                  const level = checkLevel(entry);
                                  const badge = checkBadge(entry);
                                  const jumpToChannel = () => {
                                    setTarget(entry.key);
                                    setView("version");
                                    requestAnimationFrame(() => {
                                      document
                                        .querySelector(".pp-channel-editor-switch")
                                        ?.scrollIntoView({ behavior: "smooth", block: "center" });
                                    });
                                  };
                                  return (
                                    <span
                                      key={entry.key}
                                      style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                                      <button
                                        type="button"
                                        data-check-channel={entry.key}
                                        className={`pp-check-chip pp-check-chip-${level}`}
                                        aria-pressed={targetId === entry.key}
                                        aria-label={t("wsCheckChannel", name)}
                                        onClick={jumpToChannel}>
                                        <span className={`pp-dot pp-dot-${level}`} />
                                        <span>{name}</span>
                                        {badge && <em className={`pp-pill-badge pp-pill-${level}`}>{badge}</em>}
                                      </button>
                                      {level !== "ok" && (
                                        <FloatingHint
                                          triggerLabel={
                                            isZhLocale ? `查看 ${name} 的修改建议` : `Show fix hints for ${name}`
                                          }
                                          triggerText="?"
                                          tone={level === "error" ? "error" : "warn"}
                                          title={isZhLocale ? `${name} · 修改建议` : `${name} · How to fix`}
                                          items={lintFixTips(entry)}
                                          actionLabel={isZhLocale ? "去修改" : "Fix now"}
                                          onAction={jumpToChannel}
                                        />
                                      )}
                                    </span>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                          <WorkspacePublications
                            draftId={draft.id}
                            currentVersion={draft.version}
                            names={Object.fromEntries(
                              localized.map((platform) => [platform.name, platform.platformName]),
                            )}
                            compact
                          />
                        </aside>
                      )}
                    </div>
                    <footer className="pp-bottom" ref={footerRef}>
                      <div>
                        <strong>{t("wsBottomHeading")}</strong>
                        <p>{t("wsBottomHelp")}</p>
                        <label className="pp-auto">
                          <input
                            type="checkbox"
                            name="autoPublish"
                            data-field="autoPublish"
                            aria-label={t("wsAutoPublish")}
                            checked={Boolean(draft.autoPublish)}
                            onChange={(event) => editor.update({ autoPublish: event.target.checked })}
                          />
                          {t("wsAutoPublish")}
                        </label>
                        <details data-first-comment-disclosure style={{ marginTop: 8 }}>
                          <summary style={{ cursor: "pointer", fontSize: 13 }}>
                            {locale.toLowerCase().startsWith("zh")
                              ? `自动首评 CTA（可选 · 外链放评论区防降权）${draft.firstComment?.trim() ? " · 已填写" : ""}`
                              : `Auto First-Comment CTA (Optional · Keep links in comments)${draft.firstComment?.trim() ? " · Set" : ""}`}
                          </summary>
                          <div className="pp-field" style={{ marginTop: 6 }}>
                            <label htmlFor="pp-compose-first-comment">
                              {locale.toLowerCase().startsWith("zh")
                                ? "主帖发布成功后自动追加第一条评论"
                                : "Auto-posted as the first comment right after publishing"}
                            </label>
                            <textarea
                              id="pp-compose-first-comment"
                              name="firstComment"
                              data-field="firstComment"
                              rows={2}
                              maxLength={1000}
                              style={{ fontSize: 16 }}
                              value={draft.firstComment ?? ""}
                              onChange={(event) => editor.update({ firstComment: event.target.value })}
                              placeholder={
                                locale.toLowerCase().startsWith("zh")
                                  ? "例如：项目开源地址与文档见评论区：https://github.com/..."
                                  : "e.g. Open-source repo & docs link: https://github.com/..."
                              }
                            />
                          </div>
                        </details>
                        <details data-advanced-publish-controls style={{ marginTop: 8 }}>
                          <summary style={{ cursor: "pointer", fontSize: 13 }}>
                            {isZhLocale
                              ? `进阶设置：延迟追评链与平台专属选项（${followUpComments.length} 条追评）`
                              : `Advanced: Delayed Follow-Up Comments & Channel Options (${followUpComments.length})`}
                          </summary>
                          <div className="pp-followup-chain">
                            <p className="pp-muted" style={{ margin: 0, fontSize: 12 }}>
                              {isZhLocale
                                ? "可为排期任务追加多条延迟评论（主帖发出后按设定分钟数依次补发）。"
                                : "Attach optional delayed follow-up comments to post minutes after the main publish."}
                            </p>
                            {followUpComments.map((item, idx) => (
                              <div className="pp-followup-row" key={item.id}>
                                <input
                                  type="text"
                                  value={item.content}
                                  placeholder={
                                    isZhLocale ? `第 ${idx + 2} 条追评内容…` : `Follow-up comment #${idx + 2}…`
                                  }
                                  onChange={(event) =>
                                    setFollowUpComments((prev) =>
                                      prev.map((row) =>
                                        row.id === item.id ? { ...row, content: event.target.value } : row,
                                      ),
                                    )
                                  }
                                />
                                <input
                                  type="number"
                                  min={1}
                                  max={1440}
                                  aria-label={isZhLocale ? "延迟分钟数" : "Delay in minutes"}
                                  style={{ width: 84 }}
                                  value={item.delayMinutes}
                                  onChange={(event) =>
                                    setFollowUpComments((prev) =>
                                      prev.map((row) =>
                                        row.id === item.id
                                          ? { ...row, delayMinutes: Math.max(1, Number(event.target.value) || 10) }
                                          : row,
                                      ),
                                    )
                                  }
                                />
                                <button
                                  type="button"
                                  aria-label={isZhLocale ? "删除追评" : "Remove follow-up"}
                                  onClick={() =>
                                    setFollowUpComments((prev) => prev.filter((row) => row.id !== item.id))
                                  }>
                                  <X size={13} aria-hidden="true" />
                                </button>
                              </div>
                            ))}
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                              <button
                                type="button"
                                data-action="add-followup-comment"
                                onClick={() =>
                                  setFollowUpComments((prev) => [
                                    ...prev,
                                    {
                                      id: crypto.randomUUID(),
                                      content: "",
                                      delayMinutes: (prev.length + 1) * 15,
                                    },
                                  ])
                                }>
                                <Plus size={13} aria-hidden="true" />
                                {isZhLocale ? "添加一条延迟追评" : "Add Follow-Up Comment"}
                              </button>
                              {platformOptionSources.length > 0 && (
                                <span className="pp-muted" style={{ fontSize: 11 }}>
                                  {isZhLocale
                                    ? `当前平台可用动态选项：${platformOptionSources.join("、")}`
                                    : `Channel options available: ${platformOptionSources.join(", ")}`}
                                </span>
                              )}
                            </div>
                          </div>
                        </details>
                        {draft.scheduledPublishTime ? (
                          <p className="pp-muted">{t("wsScheduleNeedsConfirmation")}</p>
                        ) : null}
                        {draft.autoPublish ? (
                          <>
                            {unverifiedAutoTargets.length > 0 ? (
                              <p className="pp-check-error" data-auto-publish-state="downgrade">
                                {t("wsAutoPublishDowngrade", unverifiedAutoTargets.length)}
                              </p>
                            ) : selected.length > 0 ? (
                              <p className="pp-notice" data-auto-publish-state="verified">
                                {t("wsAutoPublishVerified")}
                              </p>
                            ) : null}
                            <p className="pp-muted">{t("wsAutoPublishMatrix")}</p>
                          </>
                        ) : null}
                      </div>
                      <div className="pp-bottom-actions">
                        <button
                          type="button"
                          data-variant="secondary"
                          data-action="check-draft"
                          onClick={() => setChecked(true)}>
                          {t("wsCheck")}
                        </button>
                        <button
                          className="pp-primary"
                          data-action="review-delivery"
                          type="button"
                          disabled={busy || !publishable}
                          onClick={() => void preparePublish()}>
                          <SquareArrowOutUpRight size={14} />
                          {t("wsPublishNext")}
                        </button>
                      </div>
                    </footer>
                    {quickActions && !isEmpty && (
                      // biome-ignore lint/a11y/useSemanticElements: the quick-action bar is a styled group, not a form fieldset.
                      <div className="pp-quick-actions" role="group" aria-label={t("wsQuickActions")}>
                        <button type="button" data-action="check-draft" onClick={() => setChecked(true)}>
                          {t("wsCheck")}
                        </button>
                        <button
                          type="button"
                          className="pp-primary"
                          data-action="review-delivery"
                          disabled={busy || !publishable}
                          onClick={() => void preparePublish()}>
                          <SquareArrowOutUpRight size={14} />
                          {t("wsPublishNext")}
                        </button>
                      </div>
                    )}
                  </>
                )}
                {nav === "images" && (
                  <WorkspaceImages
                    draft={draft}
                    busy={busy}
                    urls={mediaUrls}
                    onAdd={async (file) => {
                      await addFiles([file]);
                    }}
                    onSetCover={async (file, role) => {
                      await addFiles([file], role);
                    }}
                    onReport={report}
                  />
                )}
                {nav === "calendar" && renderCalendarPanel()}
                {nav === "materials" && renderMaterialsPanel()}
                {nav === "autosync" && (
                  <WorkspaceAutoSync
                    isEn={!isZhLocale}
                    bridgeRequest={autoSyncBridgeRequest}
                    availablePlatforms={autoSyncPlatforms}
                    onCountChange={setAutoSyncPendingCount}
                  />
                )}
                {nav === "drafts" && (
                  <section>
                    <div className="pp-subtabs" role="tablist" aria-label={isZhLocale ? "内容库视图" : "Library views"}>
                      <button
                        type="button"
                        role="tab"
                        data-action="subtab-drafts"
                        aria-selected={draftsSubTab === "drafts"}
                        onClick={() => setDraftsSubTab("drafts")}>
                        <Files size={13} aria-hidden="true" style={{ display: "inline", marginRight: 5 }} />
                        {t("wsDrafts")} ({drafts.length})
                      </button>
                      <button
                        type="button"
                        role="tab"
                        data-action="subtab-materials"
                        aria-selected={draftsSubTab === "materials"}
                        onClick={() => setDraftsSubTab("materials")}>
                        <Layers size={13} aria-hidden="true" style={{ display: "inline", marginRight: 5 }} />
                        {t("wsMaterialsTab")}
                      </button>
                      <button
                        type="button"
                        role="tab"
                        data-action="subtab-calendar"
                        aria-selected={draftsSubTab === "calendar"}
                        onClick={() => setDraftsSubTab("calendar")}>
                        <Calendar size={13} aria-hidden="true" style={{ display: "inline", marginRight: 5 }} />
                        {t("wsCalendarTab")}
                      </button>
                    </div>

                    {draftsSubTab === "materials" ? (
                      renderMaterialsPanel()
                    ) : draftsSubTab === "calendar" ? (
                      renderCalendarPanel()
                    ) : (
                      <>
                        <div className="pp-heading">
                          <div>
                            <h1>{t("wsDrafts")}</h1>
                            <p>{t("wsDraftsHelp")}</p>
                          </div>
                          <div className="pp-actions">
                            <button
                              type="button"
                              className="pp-primary"
                              onClick={() =>
                                void editor
                                  .open(emptyDraft(draft.contentType))
                                  .then(() => setNav("workbench"))
                                  .catch(report)
                              }>
                              {t("wsNewDraft")}
                            </button>
                            <button type="button" data-variant="secondary" onClick={() => void exportDraft()}>
                              {t("wsExport")}
                            </button>
                          </div>
                        </div>
                        <input
                          type="search"
                          className="pp-search"
                          aria-label={t("wsSearchDrafts")}
                          placeholder={t("wsSearchDrafts")}
                          value={draftQuery}
                          onChange={(event) => setDraftQuery(event.target.value)}
                        />
                        {drafts
                          .filter((item) =>
                            `${item.title} ${item.content}`.toLowerCase().includes(draftQuery.toLowerCase()),
                          )
                          .map((item) => (
                            <div className="pp-draft-row" key={item.id}>
                              <div>
                                <strong>{item.title || t("wsUntitled")}</strong>
                                <p>
                                  {t(
                                    "wsDraftMeta",
                                    t(MODES[item.contentType]),
                                    dateLabel(item.updatedAt),
                                    item.version,
                                    item.platforms.length,
                                  )}
                                </p>
                                {item.publishResults?.length ? (
                                  <p className="pp-muted">
                                    {t("wsPublicationVersion", item.publicationVersion ?? item.version)} ·{" "}
                                    {t("wsPublicationResultsSaved")}
                                  </p>
                                ) : null}
                              </div>
                              <div className="pp-draft-actions">
                                <button
                                  type="button"
                                  data-variant="secondary"
                                  onClick={() =>
                                    void editor
                                      .open(item)
                                      .then(() => {
                                        setView("master");
                                        setNav("workbench");
                                        setChecked(false);
                                      })
                                      .catch(report)
                                  }>
                                  {t("wsContinue")}
                                </button>
                                <button
                                  type="button"
                                  data-variant="secondary"
                                  onClick={() =>
                                    void editor
                                      .open({
                                        ...item,
                                        id: crypto.randomUUID(),
                                        version: 0,
                                        createdAt: Date.now(),
                                        autoPublish: false,
                                        status: "draft",
                                        publicationVersion: undefined,
                                        publishResults: undefined,
                                        publishedAt: undefined,
                                      })
                                      .then(() => {
                                        editor.update({ title: t("wsCopyTitle", item.title) });
                                        setNav("workbench");
                                      })
                                      .catch(report)
                                  }>
                                  {t("wsDuplicate")}
                                </button>
                                <button
                                  type="button"
                                  data-variant="secondary"
                                  className="pp-danger"
                                  data-action="delete-draft"
                                  data-draft-id={item.id}
                                  aria-label={`${t("wsDraftDelete")}：${item.title || t("wsUntitled")}`}
                                  onClick={() => void deleteDraftFromList(item)}>
                                  <Trash2 size={14} aria-hidden="true" />
                                  <span>{t("wsDraftDelete")}</span>
                                </button>
                              </div>
                            </div>
                          ))}
                        {drafts.length > 0 &&
                          drafts.filter((item) =>
                            `${item.title} ${item.content}`.toLowerCase().includes(draftQuery.toLowerCase()),
                          ).length === 0 && (
                            <div className="pp-empty">
                              <p>{t("wsNoDraftMatches")}</p>
                              <button type="button" data-action="clear-draft-search" onClick={() => setDraftQuery("")}>
                                {t("wsClearDraftSearch")}
                              </button>
                            </div>
                          )}
                        {!drafts.length && <p className="pp-empty">{t("wsNoDrafts")}</p>}
                      </>
                    )}
                  </section>
                )}
                {nav === "channels" && (
                  <section>
                    <div className="pp-channels-head">
                      <div>
                        <h1>{t("wsChannels")}</h1>
                        <p className="pp-muted">{t("wsChannelsSubtitle")}</p>
                      </div>
                      <div className="pp-channels-head-actions">
                        <span className="pp-channels-stat" data-channels-connected-summary>
                          <span
                            className={`pp-dot ${liveConnectedPlatformCount > 0 ? "pp-dot-ok" : "pp-dot-warn"}`}
                            aria-hidden="true"
                          />
                          {t("wsConnectedBadge", liveConnectedPlatformCount, liveConnectedRecords.length)}
                        </span>
                        <button
                          type="button"
                          data-action="refresh-accounts"
                          disabled={refreshingAccounts}
                          aria-busy={refreshingAccounts}
                          onClick={() => void refreshChannelAccounts()}>
                          <RefreshCw
                            size={14}
                            className={refreshingAccounts ? "pp-spin" : undefined}
                            aria-hidden="true"
                          />
                          {t("wsRefreshAccounts")}
                        </button>
                      </div>
                    </div>
                    <p className="pp-muted">
                      {catalogKind === "all"
                        ? t("wsCatalogDedupSummary", uniquePlatformTotal, platforms.length, DIRECTORY_CHANNELS.length)
                        : t("wsCatalogSummary", platforms.length, DIRECTORY_CHANNELS.length)}
                    </p>
                    {catalog(true)}
                  </section>
                )}
                {nav === "progress" && (
                  <>
                    <WorkspacePublications
                      names={Object.fromEntries(localized.map((platform) => [platform.name, platform.platformName]))}
                    />
                    <details>
                      <summary>{t("wsPublicationOpenTabs")}</summary>
                      <TabsManager />
                    </details>
                  </>
                )}
                {nav === "agents" && (
                  <WorkspaceAgents
                    onOpenWorkbench={() => void navigate("workbench")}
                    onOpenDraft={(staged) => {
                      void editor
                        .open(staged)
                        .then(() => navigate("workbench"))
                        .catch(report);
                    }}
                    onCreateForDate={handleCreatePostForDate}
                  />
                )}
                {nav === "settings" && (
                  <WorkspaceSettings
                    theme={theme}
                    onTheme={applyTheme}
                    onClearDraft={() => void clearDraftAndCache()}
                  />
                )}
              </>
            )}
          </div>
        </main>
        {catalogOpen && (
          <dialog
            className="pp-dialog"
            ref={bindCatalog}
            aria-label={t("wsChannels")}
            onClose={() => setCatalogOpen(false)}
            onCancel={() => setCatalogOpen(false)}>
            <div className="pp-dialog-head">
              <div>
                <h2>{t("wsChannels")}</h2>
                <p>{t("wsCatalogSummary", platforms.length, DIRECTORY_CHANNELS.length)}</p>
              </div>
              <button type="button" aria-label={t("wsClose")} onClick={() => dialog.current?.close()}>
                <X />
              </button>
            </div>
            <div className="pp-dialog-body">{catalog(false)}</div>
            <div className="pp-dialog-foot">
              <span>{t("wsSelectedCount", selected.length)}</span>
              <button type="button" className="pp-primary" onClick={() => dialog.current?.close()}>
                {t("wsDone")}
              </button>
            </div>
          </dialog>
        )}
        {publication && (
          <dialog
            className="pp-dialog"
            ref={bindPublish}
            aria-label={t("wsPublishHeading")}
            onClose={() => setPublication(null)}
            onCancel={(event) => {
              if (busy) event.preventDefault();
              else setPublication(null);
            }}>
            <div className="pp-dialog-head">
              <div>
                <h2>{t("wsPublishHeading")}</h2>
                <p>{t("wsPublishHelp")}</p>
              </div>
              <button
                type="button"
                aria-label={t("wsClose")}
                disabled={busy}
                onClick={() => publishDialog.current?.close()}>
                <X />
              </button>
            </div>
            <div className="pp-dialog-body">
              <h3>{publication.title || t("wsUntitled")}</h3>
              <p className={publication.request.isAutoPublish ? "pp-check-error" : "pp-muted"}>
                {t(publication.request.isAutoPublish ? "wsAutoWarning" : "wsManualPublish")}
              </p>
              {"scheduledPublishTime" in publication.request.data && publication.request.data.scheduledPublishTime && (
                <div className="pp-notice">
                  <strong>{dateLabel(publication.request.data.scheduledPublishTime)}</strong>
                  <p>{t("wsScheduleNeedsConfirmation")}</p>
                  <p>{t("wsSchedulePlatformAccepted")}</p>
                </div>
              )}
              <div className="pp-channel-list">
                {publication.request.platforms.map((item, idx) => {
                  const targetPlatform = byId.get(item.name);
                  const acctDisplay = item.accountName || targetPlatform?.accountInfo?.username;
                  const matchedAcct = item.accountId
                    ? allConnectedRecords.find((r) => r.id === item.accountId)
                    : undefined;
                  return (
                    <div className="pp-channel" key={`${item.name}-${item.accountId ?? idx}`}>
                      <span className="pp-channel-copy">
                        <strong>
                          {targetPlatform?.platformName ?? item.name}
                          {acctDisplay ? ` · ${acctDisplay}` : ""}
                        </strong>
                        <small>
                          {acctDisplay
                            ? `${t("wsCachedAccount", acctDisplay)}${matchedAcct?.profileLabel ? ` (${matchedAcct.profileLabel})` : ""}`
                            : t("wsAccountUnknown")}
                        </small>
                        {publication.targets
                          .filter((target) => target.platform === item.name && target.url)
                          .map((target) => (
                            <small key={target.url}>{t("wsTargetWillOpen", target.url!)}</small>
                          ))}
                      </span>
                    </div>
                  );
                })}
              </div>
              <p className="pp-muted">{t("wsPublishDisclaimer")}</p>
            </div>
            <div className="pp-dialog-foot">
              <button
                type="button"
                data-action="cancel-delivery"
                disabled={busy}
                onClick={() => publishDialog.current?.close()}>
                {t("wsCancel")}
              </button>
              <button
                type="button"
                className="pp-primary"
                data-action="confirm-delivery"
                disabled={busy}
                onClick={() => void confirmPublish()}>
                {t("wsPublishConfirm")}
              </button>
            </div>
          </dialog>
        )}
        {versions && (
          <dialog
            className="pp-history"
            ref={bindHistory}
            aria-label={t("wsHistory")}
            onClose={() => setVersions(null)}
            onCancel={() => setVersions(null)}>
            <div className="pp-history-panel">
              <div className="pp-dialog-head">
                <h2>{t("wsHistory")}</h2>
                <button type="button" aria-label={t("wsClose")} onClick={() => setVersions(null)}>
                  <X />
                </button>
              </div>
              <p className="pp-muted">{t("wsHistoryHelp")}</p>
              {versions.length ? (
                versions.map((version) => (
                  <section className="pp-history-row" key={version.id}>
                    <div>
                      <strong>{t("wsVersionNumber", version.version)}</strong>
                      <small>{dateLabel(version.createdAt)}</small>
                    </div>
                    <h3>{version.title || t("wsUntitled")}</h3>
                    <pre>{version.content}</pre>
                    <button type="button" onClick={() => void restore(version)}>
                      {t("wsRestore")}
                    </button>
                  </section>
                ))
              ) : (
                <p>{t("wsHistoryEmpty")}</p>
              )}
            </div>
          </dialog>
        )}
        <AiImageDialog
          open={imageOpen}
          onClose={() => setImageOpen(false)}
          draftId={draft?.id ?? ""}
          contentType={draft?.contentType ?? "dynamic"}
          defaultPrompt={draft ? [draft.title, draft.content].filter(Boolean).join(" · ").slice(0, 200) : ""}
          onInsert={async (file, target: ImageTarget) => {
            if (target === "media") await addFiles([file]);
            else await addFiles([file], target as CoverRole);
          }}
          onReport={report}
        />
      </div>
    </>
  );
}
