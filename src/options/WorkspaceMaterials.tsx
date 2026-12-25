import {
  Archive,
  BookmarkPlus,
  CheckCircle2,
  Film,
  Image as ImageIcon,
  Layers,
  Mic,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Star,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { getLocale } from "~postpilot/i18n";

export interface MaterialGroupOption {
  id: string;
  name: string;
}

export interface MaterialPack {
  id: string;
  groupId?: string;
  title: string;
  content: string;
  tags: string[];
  mediaIds?: string[];
  mediaPaths?: string[];
  coverUrl?: string;
  coverPath?: string;
  targetPlatforms?: string[];
  firstComment?: string;
  voicePresetId?: string;
  useCount: number;
  maxUseCount?: number;
  status: "active" | "archived";
  updatedAt?: string | number;
}

export interface MediaAsset {
  id: string;
  groupId?: string;
  name?: string;
  title?: string;
  fileName?: string;
  kind: "image" | "video" | "audio";
  url?: string;
  thumbnailUrl?: string;
  path?: string;
  stagedPath?: string;
  sourcePath?: string;
  coverPath?: string;
  tags: string[];
  favorite?: boolean;
  useCount: number;
  width?: number;
  height?: number;
  durationSec?: number;
  createdAt?: string | number;
}

export interface BrandVoicePromptPreset {
  id?: string;
  name: string;
  purpose?: string;
  instruction: string;
}

export interface BrandVoicePreset {
  id: string;
  name: string;
  groupId?: string;
  persona?: string;
  tone: string;
  audience: string;
  forbiddenWords: string[];
  defaultCta?: string;
  defaultSignature?: string;
  defaultFirstComment?: string;
  hookTemplates?: string[];
  promptPresets?: Array<string | BrandVoicePromptPreset>;
  updatedAt?: string | number;
}

export type StyleMemoryCategory = "tone" | "structure" | "visual" | "cta" | "formatting";

export interface StyleMemoryRule {
  id: string;
  rule: string;
  category: StyleMemoryCategory;
  enabled: boolean;
  source: "manual" | "distilled";
  createdAt?: string | number;
  expiresAt?: string | number;
}

export interface WorkspaceMaterialsProps {
  isEn?: boolean;
  loading?: boolean;
  groups: MaterialGroupOption[];
  materials: MaterialPack[];
  mediaAssets: MediaAsset[];
  voicePresets: BrandVoicePreset[];
  styleMemory: StyleMemoryRule[];
  canSaveCurrentDraft?: boolean;
  onRefresh?: () => Promise<void> | void;
  onUseMaterial: (pack: MaterialPack) => Promise<void> | void;
  onPickOptimal: (opts: {
    groupId?: string;
    platform?: string;
  }) => Promise<MaterialPack | null | undefined> | Promise<void> | void;
  onSaveCurrentAsPack: (meta: {
    title?: string;
    groupId?: string;
    maxUseCount?: number;
    tags?: string[];
  }) => Promise<void> | void;
  onDeleteMaterial: (id: string) => Promise<void> | void;
  onArchiveMaterial?: (id: string, status: "active" | "archived") => Promise<void> | void;
  onUseMediaAsset?: (asset: MediaAsset) => Promise<void> | void;
  onToggleMediaFavorite?: (assetId: string, favorite: boolean) => Promise<void> | void;
  onDeleteMediaAsset?: (assetId: string) => Promise<void> | void;
  onSaveVoicePreset: (preset: Omit<BrandVoicePreset, "id" | "updatedAt"> & { id?: string }) => Promise<void> | void;
  onDeleteVoicePreset: (id: string) => Promise<void> | void;
  onToggleStyleRule: (id: string, enabled: boolean) => Promise<void> | void;
  onAddStyleRule: (rule: { rule: string; category: StyleMemoryCategory }) => Promise<void> | void;
  onDeleteStyleRule: (id: string) => Promise<void> | void;
  onDistillStyleMemory: () => Promise<void> | void;
}

const STYLE_CATEGORIES: ReadonlyArray<{ id: StyleMemoryCategory; zh: string; en: string }> = [
  { id: "tone", zh: "语气口吻", en: "Tone" },
  { id: "structure", zh: "段落结构", en: "Structure" },
  { id: "visual", zh: "视觉配图", en: "Visual" },
  { id: "cta", zh: "互动引导", en: "CTA" },
  { id: "formatting", zh: "排版格式", en: "Formatting" },
];

const MAX_STYLE_RULE_CHARS = 120;

function useLightDismissFallback(dialogRef: React.RefObject<HTMLDialogElement | null>) {
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || typeof HTMLDialogElement === "undefined") return;
    if ("closedBy" in HTMLDialogElement.prototype) return;

    let pressedOutside = false;
    const isOutside = (event: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };
    const onPointerDown = (event: PointerEvent) => {
      pressedOutside = isOutside(event);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (pressedOutside && isOutside(event)) dialog.close();
      pressedOutside = false;
    };
    dialog.addEventListener("pointerdown", onPointerDown);
    dialog.addEventListener("pointerup", onPointerUp);
    return () => {
      dialog.removeEventListener("pointerdown", onPointerDown);
      dialog.removeEventListener("pointerup", onPointerUp);
    };
  }, [dialogRef]);
}

function splitListInput(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[,，、\n]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

function formatDurationShort(sec?: number): string {
  if (!sec || !Number.isFinite(sec)) return "";
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function resolveAssetDisplayName(asset: MediaAsset): string {
  return asset.name || asset.title || asset.fileName || "";
}

export default function WorkspaceMaterials({
  isEn: isEnProp,
  loading = false,
  groups,
  materials,
  mediaAssets,
  voicePresets,
  styleMemory,
  canSaveCurrentDraft = true,
  onRefresh,
  onUseMaterial,
  onPickOptimal,
  onSaveCurrentAsPack,
  onDeleteMaterial,
  onArchiveMaterial,
  onUseMediaAsset,
  onToggleMediaFavorite,
  onDeleteMediaAsset,
  onSaveVoicePreset,
  onDeleteVoicePreset,
  onToggleStyleRule,
  onAddStyleRule,
  onDeleteStyleRule,
  onDistillStyleMemory,
}: WorkspaceMaterialsProps) {
  const isEn = isEnProp ?? !getLocale().toLowerCase().startsWith("zh");
  const [activeTab, setActiveTab] = useState<"library" | "voice">("library");
  const [searchQuery, setSearchQuery] = useState("");
  const [groupFilter, setGroupFilter] = useState("all");
  const [packStatusFilter, setPackStatusFilter] = useState<"active" | "archived" | "all">("active");
  const [mediaKindFilter, setMediaKindFilter] = useState<"all" | "image" | "video" | "favorite">("all");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: "info" | "error"; text: string; pickedPack?: MaterialPack } | null>(
    null,
  );
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Dialog 1: Save Current Draft as Material Pack
  const savePackDialogRef = useRef<HTMLDialogElement | null>(null);
  const [savePackOpen, setSavePackOpen] = useState(false);
  const [packTitle, setPackTitle] = useState("");
  const [packGroupId, setPackGroupId] = useState("");
  const [packMaxUse, setPackMaxUse] = useState("0");
  const [packTagsInput, setPackTagsInput] = useState("");

  // Dialog 2: Create / Edit Brand Voice Preset
  const voiceDialogRef = useRef<HTMLDialogElement | null>(null);
  const [voiceDialogOpen, setVoiceDialogOpen] = useState(false);
  const [editingVoiceId, setEditingVoiceId] = useState<string | undefined>(undefined);
  const [voiceName, setVoiceName] = useState("");
  const [voiceGroupId, setVoiceGroupId] = useState("");
  const [voiceTone, setVoiceTone] = useState("");
  const [voiceAudience, setVoiceAudience] = useState("");
  const [voiceForbidden, setVoiceForbidden] = useState("");
  const [voicePersona, setVoicePersona] = useState("");
  const [voiceDefaultCta, setVoiceDefaultCta] = useState("");
  const [voiceDefaultSignature, setVoiceDefaultSignature] = useState("");
  const [voiceDefaultFirstComment, setVoiceDefaultFirstComment] = useState("");
  const [voiceHooksInput, setVoiceHooksInput] = useState("");

  // Dialog 3: Add Manual Style Memory Rule
  const ruleDialogRef = useRef<HTMLDialogElement | null>(null);
  const [ruleDialogOpen, setRuleDialogOpen] = useState(false);
  const [ruleText, setRuleText] = useState("");
  const [ruleCategory, setRuleCategory] = useState<StyleMemoryCategory>("tone");

  useLightDismissFallback(savePackDialogRef);
  useLightDismissFallback(voiceDialogRef);
  useLightDismissFallback(ruleDialogRef);

  useEffect(() => {
    const el = savePackDialogRef.current;
    if (!el) return;
    if (savePackOpen && !el.open) el.showModal();
    if (!savePackOpen && el.open) el.close();
  }, [savePackOpen]);

  useEffect(() => {
    const el = voiceDialogRef.current;
    if (!el) return;
    if (voiceDialogOpen && !el.open) el.showModal();
    if (!voiceDialogOpen && el.open) el.close();
  }, [voiceDialogOpen]);

  useEffect(() => {
    const el = ruleDialogRef.current;
    if (!el) return;
    if (ruleDialogOpen && !el.open) el.showModal();
    if (!ruleDialogOpen && el.open) el.close();
  }, [ruleDialogOpen]);

  const groupNameMap = useMemo(() => new Map(groups.map((group) => [group.id, group.name])), [groups]);

  const queryLower = searchQuery.trim().toLowerCase();

  const filteredMaterials = useMemo(() => {
    return materials.filter((pack) => {
      if (packStatusFilter !== "all" && pack.status !== packStatusFilter) return false;
      if (groupFilter !== "all" && (pack.groupId ?? "") !== groupFilter) return false;
      if (!queryLower) return true;
      return (
        (pack.title ?? "").toLowerCase().includes(queryLower) ||
        (pack.content ?? "").toLowerCase().includes(queryLower) ||
        (pack.tags ?? []).some((tag) => String(tag).toLowerCase().includes(queryLower))
      );
    });
  }, [materials, packStatusFilter, groupFilter, queryLower]);

  const filteredAssets = useMemo(() => {
    return mediaAssets.filter((asset) => {
      if (groupFilter !== "all" && (asset.groupId ?? "") !== groupFilter) return false;
      if (mediaKindFilter === "favorite" && !asset.favorite) return false;
      if ((mediaKindFilter === "image" || mediaKindFilter === "video") && asset.kind !== mediaKindFilter) return false;
      if (!queryLower) return true;
      return (
        resolveAssetDisplayName(asset).toLowerCase().includes(queryLower) ||
        (asset.tags ?? []).some((tag) => String(tag).toLowerCase().includes(queryLower))
      );
    });
  }, [mediaAssets, groupFilter, mediaKindFilter, queryLower]);

  const activeRuleCount = useMemo(() => styleMemory.filter((item) => item.enabled).length, [styleMemory]);

  const openNewVoiceDialog = () => {
    setEditingVoiceId(undefined);
    setVoiceName("");
    setVoiceGroupId(groupFilter !== "all" ? groupFilter : "");
    setVoiceTone("");
    setVoiceAudience("");
    setVoiceForbidden("");
    setVoicePersona("");
    setVoiceDefaultCta("");
    setVoiceDefaultSignature("");
    setVoiceDefaultFirstComment("");
    setVoiceHooksInput("");
    setVoiceDialogOpen(true);
  };

  const openEditVoiceDialog = (preset: BrandVoicePreset) => {
    setEditingVoiceId(preset.id);
    setVoiceName(preset.name);
    setVoiceGroupId(preset.groupId ?? "");
    setVoiceTone(preset.tone);
    setVoiceAudience(preset.audience);
    setVoiceForbidden(preset.forbiddenWords.join(", "));
    setVoicePersona(preset.persona ?? "");
    setVoiceDefaultCta(preset.defaultCta ?? "");
    setVoiceDefaultSignature(preset.defaultSignature ?? "");
    setVoiceDefaultFirstComment(preset.defaultFirstComment ?? "");
    setVoiceHooksInput((preset.hookTemplates ?? []).join("\n"));
    setVoiceDialogOpen(true);
  };

  const handleSavePackSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setBusyAction("save-pack");
    setBanner(null);
    try {
      const parsedMax = Math.max(0, Number.parseInt(packMaxUse, 10) || 0);
      await onSaveCurrentAsPack({
        title: packTitle.trim() || undefined,
        groupId: packGroupId || undefined,
        maxUseCount: parsedMax,
        tags: splitListInput(packTagsInput),
      });
      setSavePackOpen(false);
      setPackTitle("");
      setPackTagsInput("");
      setPackMaxUse("0");
      setBanner({
        kind: "info",
        text: isEn ? "Saved current draft as a reusable material pack." : "已将当前草稿保存为可复用素材包。",
      });
    } catch (cause) {
      setBanner({
        kind: "error",
        text:
          cause instanceof Error && cause.message
            ? cause.message
            : isEn
              ? "Failed to save material pack."
              : "保存素材包失败，请确认创作台已有内容后重试。",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handlePickBest = async () => {
    setBusyAction("pick-optimal");
    setBanner(null);
    try {
      const picked = await onPickOptimal({ groupId: groupFilter !== "all" ? groupFilter : undefined });
      if (picked) {
        setBanner({
          kind: "info",
          text: isEn
            ? `Recommended freshest pack: "${picked.title}" (used ${picked.useCount} time${picked.useCount === 1 ? "" : "s"}).`
            : `已为你挑出使用次数最少、最合适的素材包：「${picked.title}」（已用 ${picked.useCount} 次）。`,
          pickedPack: picked,
        });
      } else {
        setBanner({
          kind: "info",
          text: isEn
            ? "No active material packs matched this filter yet."
            : "当前分组下还没有可用素材包，先从创作台存一个吧。",
        });
      }
    } catch (cause) {
      setBanner({
        kind: "error",
        text:
          cause instanceof Error && cause.message
            ? cause.message
            : isEn
              ? "Could not pick optimal pack."
              : "智能挑选失败，请稍后重试。",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveVoiceSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!voiceName.trim()) return;
    setBusyAction("save-voice");
    setBanner(null);
    try {
      await onSaveVoicePreset({
        id: editingVoiceId,
        name: voiceName.trim(),
        groupId: voiceGroupId || undefined,
        tone: voiceTone.trim(),
        audience: voiceAudience.trim(),
        forbiddenWords: splitListInput(voiceForbidden),
        persona: voicePersona.trim() || undefined,
        defaultCta: voiceDefaultCta.trim() || undefined,
        defaultSignature: voiceDefaultSignature.trim() || undefined,
        defaultFirstComment: voiceDefaultFirstComment.trim() || undefined,
        hookTemplates: voiceHooksInput
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean),
      });
      setVoiceDialogOpen(false);
      setBanner({
        kind: "info",
        text: isEn ? "Brand voice preset saved." : "品牌人设已保存，后续写稿可直接套用。",
      });
    } catch (cause) {
      setBanner({
        kind: "error",
        text:
          cause instanceof Error && cause.message
            ? cause.message
            : isEn
              ? "Could not save brand voice preset."
              : "保存品牌人设失败，请稍后重试。",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleAddRuleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const clean = ruleText.trim();
    if (!clean || clean.length > MAX_STYLE_RULE_CHARS) return;
    setBusyAction("add-rule");
    setBanner(null);
    try {
      await onAddStyleRule({ rule: clean, category: ruleCategory });
      setRuleText("");
      setRuleDialogOpen(false);
      setBanner({
        kind: "info",
        text: isEn ? "Added style memory rule." : "已新增一条写作风格记忆。",
      });
    } catch (cause) {
      setBanner({
        kind: "error",
        text:
          cause instanceof Error && cause.message
            ? cause.message
            : isEn
              ? "Could not add style rule."
              : "添加风格规则失败，请稍后重试。",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDistill = async () => {
    setBusyAction("distill");
    setBanner(null);
    try {
      await onDistillStyleMemory();
      setBanner({
        kind: "info",
        text: isEn
          ? "Updated style memory from your recent posts."
          : "已从历史作品中提炼常用写作风格，你可以随时开关或微调。",
      });
    } catch (cause) {
      setBanner({
        kind: "error",
        text:
          cause instanceof Error && cause.message
            ? cause.message
            : isEn
              ? "Could not analyze past posts right now."
              : "暂时无法提炼历史风格，请先积累几篇已发内容后再试。",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const categoryLabel = (cat: StyleMemoryCategory) => {
    const found = STYLE_CATEGORIES.find((item) => item.id === cat);
    return found ? (isEn ? found.en : found.zh) : cat;
  };

  return (
    <section className="pp-materials" data-view="materials" aria-labelledby="pp-materials-heading">
      <div className="pp-heading" style={{ flexWrap: "wrap", gap: 14, marginBottom: 14 }}>
        <div style={{ minWidth: 0 }}>
          <h1 id="pp-materials-heading" style={{ display: "flex", alignItems: "center", gap: 8, margin: 0 }}>
            <Layers size={20} aria-hidden="true" style={{ color: "var(--accent)" }} />
            <span>{isEn ? "Material Library & Brand Voice" : "素材库与品牌风格"}</span>
          </h1>
          <p style={{ marginTop: 4 }}>
            {isEn
              ? "Store reusable draft packs, media assets, brand personas, and 90-day style rules in one place."
              : "把常用草稿包、图片视频素材、品牌口吻和写作习惯集中存好，随时一键套用。"}
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          {onRefresh && (
            <button
              type="button"
              data-action="materials-refresh"
              disabled={loading}
              onClick={() => void onRefresh()}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                padding: "8px 11px",
                borderRadius: 7,
                border: "1px solid var(--line)",
                background: "var(--paper)",
                color: "var(--ink)",
                fontSize: 12,
                cursor: "pointer",
              }}>
              <RefreshCw size={13} aria-hidden="true" />
              <span>{loading ? (isEn ? "Refreshing…" : "刷新中…") : isEn ? "Refresh" : "刷新"}</span>
            </button>
          )}

          {activeTab === "library" ? (
            <button
              type="button"
              className="pp-primary"
              data-action="save-current-as-pack"
              disabled={!canSaveCurrentDraft || busyAction !== null}
              onClick={() => {
                setPackGroupId(groupFilter !== "all" ? groupFilter : "");
                setSavePackOpen(true);
              }}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                padding: "9px 14px",
                borderRadius: "var(--radius-sm)",
                fontWeight: 600,
                fontSize: 13,
                cursor: "pointer",
              }}>
              <BookmarkPlus size={15} aria-hidden="true" />
              <span>{isEn ? "Save Current Draft as Pack" : "当前草稿存为素材包"}</span>
            </button>
          ) : (
            <button
              type="button"
              className="pp-primary"
              data-action="new-brand-voice"
              disabled={busyAction !== null}
              onClick={openNewVoiceDialog}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                padding: "9px 14px",
                borderRadius: "var(--radius-sm)",
                fontWeight: 600,
                fontSize: 13,
                cursor: "pointer",
              }}>
              <Plus size={15} aria-hidden="true" />
              <span>{isEn ? "New Brand Voice" : "新建品牌人设"}</span>
            </button>
          )}
        </div>
      </div>

      {/* Feedback Banner */}
      {banner && (
        <div
          role={banner.kind === "error" ? "alert" : "status"}
          className={banner.kind === "error" ? "pp-error" : "pp-notice"}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 10,
            marginBottom: 14,
          }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
            {banner.kind === "info" && (
              <CheckCircle2 size={15} aria-hidden="true" style={{ color: "var(--success)" }} />
            )}
            <span>{banner.text}</span>
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {banner.pickedPack && (
              <button
                type="button"
                className="pp-primary"
                onClick={() => {
                  const pack = banner.pickedPack;
                  if (pack) void onUseMaterial(pack);
                }}
                style={{
                  padding: "5px 10px",
                  borderRadius: 6,
                  fontSize: 12,
                  fontWeight: 600,
                  margin: 0,
                  cursor: "pointer",
                }}>
                {isEn ? "Use in Workbench" : "立即套用"}
              </button>
            )}
            <button
              type="button"
              aria-label={isEn ? "Dismiss message" : "关闭提示"}
              onClick={() => setBanner(null)}
              style={{ border: 0, background: "transparent", cursor: "pointer", color: "inherit", margin: 0 }}>
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Main 2-Tab Panel */}
      <div className="pp-panel">
        <div className="pp-panel-head" role="tablist" aria-label={isEn ? "Library sections" : "素材库分类"}>
          <button
            type="button"
            role="tab"
            id="pp-tab-materials-library"
            aria-selected={activeTab === "library"}
            aria-controls="pp-tabpanel-materials-library"
            onClick={() => setActiveTab("library")}>
            {isEn
              ? `Material Packs & Media (${materials.length + mediaAssets.length})`
              : `素材与草稿包（${materials.length + mediaAssets.length}）`}
          </button>
          <button
            type="button"
            role="tab"
            id="pp-tab-materials-voice"
            aria-selected={activeTab === "voice"}
            aria-controls="pp-tabpanel-materials-voice"
            onClick={() => setActiveTab("voice")}>
            {isEn
              ? `Brand Voice & 90-Day Memory (${voicePresets.length} / ${activeRuleCount})`
              : `品牌人设与风格记忆（${voicePresets.length} / ${activeRuleCount}）`}
          </button>
        </div>

        {/* TAB 1: Material Packs & Reusable Media Library */}
        {activeTab === "library" && (
          <div
            id="pp-tabpanel-materials-library"
            role="tabpanel"
            aria-labelledby="pp-tab-materials-library"
            style={{ padding: "16px 20px 20px", display: "grid", gap: 18 }}>
            {/* Native <search> bar */}
            <search
              aria-label={isEn ? "Search materials and media" : "搜索素材包与媒体"}
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 9,
              }}>
              <input
                type="search"
                data-field="materials-search"
                aria-label={isEn ? "Search by title, text, or tag" : "按标题、正文或标签搜索"}
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder={isEn ? "Search title, copy, or tag…" : "搜索素材标题、正文或标签…"}
                style={{
                  flex: "1 1 200px",
                  minWidth: 0,
                  padding: "7px 10px",
                  border: "1px solid var(--line)",
                  borderRadius: 7,
                  background: "var(--paper)",
                  color: "var(--ink)",
                  fontSize: 13,
                }}
              />

              <select
                data-field="materials-group-filter"
                aria-label={isEn ? "Filter by brand group" : "按品牌分组筛选"}
                value={groupFilter}
                onChange={(event) => setGroupFilter(event.target.value)}
                style={{
                  padding: "7px 9px",
                  border: "1px solid var(--line)",
                  borderRadius: 7,
                  background: "var(--paper)",
                  color: "var(--ink)",
                  fontSize: 13,
                }}>
                <option value="all">{isEn ? "All Groups" : "全部分组"}</option>
                {groups.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
              </select>

              <select
                data-field="materials-status-filter"
                aria-label={isEn ? "Filter pack status" : "按素材包状态筛选"}
                value={packStatusFilter}
                onChange={(event) => setPackStatusFilter(event.target.value as "active" | "archived" | "all")}
                style={{
                  padding: "7px 9px",
                  border: "1px solid var(--line)",
                  borderRadius: 7,
                  background: "var(--paper)",
                  color: "var(--ink)",
                  fontSize: 13,
                }}>
                <option value="active">{isEn ? "Active Packs" : "可用素材包"}</option>
                <option value="archived">{isEn ? "Archived" : "已归档"}</option>
                <option value="all">{isEn ? "All Statuses" : "全部状态"}</option>
              </select>

              <button
                type="button"
                data-action="pick-optimal-pack"
                disabled={busyAction !== null || materials.length === 0}
                onClick={() => void handlePickBest()}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "7px 12px",
                  borderRadius: 7,
                  border: "1px solid var(--accent)",
                  background: "var(--accent-soft)",
                  color: "var(--accent-ink)",
                  fontWeight: 600,
                  fontSize: 12,
                  cursor: "pointer",
                }}>
                <Sparkles size={14} aria-hidden="true" />
                <span>{isEn ? "Pick Best Pack" : "智能挑选最优包"}</span>
              </button>
            </search>

            {/* Sub-section 1A: Material Packs */}
            <div>
              <h2 style={{ margin: "0 0 10px", fontSize: 14, fontWeight: 650, color: "var(--ink)" }}>
                {isEn
                  ? `Draft Material Packs (${filteredMaterials.length})`
                  : `可复用草稿素材包（${filteredMaterials.length}）`}
              </h2>

              {filteredMaterials.length === 0 ? (
                <p className="pp-empty" style={{ margin: 0, fontSize: 13 }}>
                  {isEn
                    ? "No material packs here yet. Click 'Save Current Draft as Pack' above to store a reusable post."
                    : "暂无符合条件的草稿素材包。点击上方「当前草稿存为素材包」即可沉淀复用。"}
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {filteredMaterials.map((pack) => {
                    const groupName = pack.groupId ? groupNameMap.get(pack.groupId) : undefined;
                    const usageLabel =
                      pack.maxUseCount && pack.maxUseCount > 0
                        ? `${pack.useCount} / ${pack.maxUseCount}`
                        : isEn
                          ? `Used ${pack.useCount}×`
                          : `已用 ${pack.useCount} 次`;
                    const isConfirming = confirmDeleteId === `pack:${pack.id}`;

                    return (
                      <article
                        key={pack.id}
                        data-material-pack={pack.id}
                        style={{
                          border: "1px solid var(--line)",
                          borderRadius: "var(--radius-sm)",
                          background: "var(--canvas)",
                          padding: "13px 14px",
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                          minWidth: 0,
                        }}>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "flex-start",
                            justifyContent: "space-between",
                            gap: 8,
                          }}>
                          <h3
                            style={{
                              margin: 0,
                              fontSize: 14,
                              fontWeight: 650,
                              color: "var(--ink)",
                              overflowWrap: "anywhere",
                            }}>
                            {pack.title || (isEn ? "(Untitled Pack)" : "（未命名素材包）")}
                          </h3>
                          <span
                            style={{
                              fontSize: 11,
                              padding: "2px 7px",
                              borderRadius: 999,
                              flex: "none",
                              fontWeight: 600,
                              background:
                                pack.status === "active"
                                  ? "color-mix(in oklch, var(--success) 14%, var(--paper))"
                                  : "var(--tile-bg)",
                              color: pack.status === "active" ? "var(--success)" : "var(--muted)",
                            }}>
                            {pack.status === "active" ? (isEn ? "Active" : "可用") : isEn ? "Archived" : "已归档"}
                          </span>
                        </div>

                        <p
                          className="pp-muted"
                          style={{
                            margin: 0,
                            fontSize: 12,
                            lineHeight: 1.5,
                            display: "-webkit-box",
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: "vertical",
                            overflow: "hidden",
                          }}>
                          {pack.content || (isEn ? "No preview copy yet." : "暂无正文预览")}
                        </p>

                        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, fontSize: 11 }}>
                          {groupName && (
                            <span
                              style={{
                                padding: "2px 7px",
                                borderRadius: 6,
                                background: "var(--accent-soft)",
                                color: "var(--accent-ink)",
                                fontWeight: 600,
                              }}>
                              {groupName}
                            </span>
                          )}
                          <span
                            style={{
                              padding: "2px 7px",
                              borderRadius: 6,
                              background: "var(--paper)",
                              border: "1px solid var(--line)",
                              color: "var(--muted)",
                            }}>
                            {isEn ? `Usage: ${usageLabel}` : `复用：${usageLabel}`}
                          </span>
                          {pack.tags.slice(0, 4).map((tag) => (
                            <span key={tag} className="pp-muted">
                              {tag}
                            </span>
                          ))}
                        </div>

                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            marginTop: "auto",
                            paddingTop: 6,
                            borderTop: "1px solid var(--line)",
                            flexWrap: "wrap",
                          }}>
                          <button
                            type="button"
                            data-action={`use-material-${pack.id}`}
                            onClick={() => void onUseMaterial(pack)}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 5,
                              padding: "6px 11px",
                              borderRadius: 6,
                              border: "1px solid var(--accent)",
                              background: "var(--paper)",
                              color: "var(--accent-ink)",
                              fontSize: 12,
                              fontWeight: 600,
                              cursor: "pointer",
                            }}>
                            <Send size={12} aria-hidden="true" />
                            <span>{isEn ? "Use in Workbench" : "套用至创作台"}</span>
                          </button>

                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            {onArchiveMaterial && (
                              <button
                                type="button"
                                data-action={`archive-material-${pack.id}`}
                                onClick={() =>
                                  void onArchiveMaterial(pack.id, pack.status === "active" ? "archived" : "active")
                                }
                                style={{
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: 4,
                                  padding: "5px 8px",
                                  borderRadius: 6,
                                  border: "1px solid var(--line)",
                                  background: "var(--paper)",
                                  color: "var(--muted)",
                                  fontSize: 11,
                                  cursor: "pointer",
                                }}>
                                <Archive size={12} aria-hidden="true" />
                                <span>
                                  {pack.status === "active" ? (isEn ? "Archive" : "归档") : isEn ? "Restore" : "恢复"}
                                </span>
                              </button>
                            )}

                            <button
                              type="button"
                              data-action={`delete-material-${pack.id}`}
                              onClick={() => {
                                if (!isConfirming) {
                                  setConfirmDeleteId(`pack:${pack.id}`);
                                  return;
                                }
                                setConfirmDeleteId(null);
                                void onDeleteMaterial(pack.id);
                              }}
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                                padding: "5px 8px",
                                borderRadius: 6,
                                border: `1px solid ${isConfirming ? "var(--danger)" : "var(--line)"}`,
                                background: "var(--paper)",
                                color: isConfirming ? "var(--danger)" : "var(--muted)",
                                fontSize: 11,
                                cursor: "pointer",
                              }}>
                              <Trash2 size={12} aria-hidden="true" />
                              <span>{isConfirming ? (isEn ? "Confirm?" : "确认删除") : isEn ? "Delete" : "删除"}</span>
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Sub-section 1B: Reusable Media Assets */}
            <div style={{ paddingTop: 14, borderTop: "1px solid var(--line)" }}>
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  marginBottom: 10,
                }}>
                <h2 style={{ margin: 0, fontSize: 14, fontWeight: 650, color: "var(--ink)" }}>
                  {isEn
                    ? `Reusable Media Assets (${filteredAssets.length})`
                    : `可复用图片与视频素材（${filteredAssets.length}）`}
                </h2>
                <fieldset
                  className="pp-modes"
                  style={{ margin: 0 }}
                  aria-label={isEn ? "Media type filter" : "媒体类型筛选"}>
                  {(
                    [
                      ["all", isEn ? "All" : "全部"],
                      ["image", isEn ? "Images" : "图片"],
                      ["video", isEn ? "Videos" : "视频"],
                      ["favorite", isEn ? "Starred" : "收藏"],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      aria-pressed={mediaKindFilter === val}
                      onClick={() => setMediaKindFilter(val)}>
                      {label}
                    </button>
                  ))}
                </fieldset>
              </div>

              {filteredAssets.length === 0 ? (
                <p className="pp-empty" style={{ margin: 0, fontSize: 13 }}>
                  {isEn
                    ? "No saved media assets match this filter yet."
                    : "暂无可复用媒体素材，发过的图片与视频沉淀后会自动出现在这里。"}
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {filteredAssets.map((asset) => {
                    const displayName =
                      resolveAssetDisplayName(asset) || (isEn ? "(Untitled Media)" : "（未命名素材）");
                    const thumb = asset.thumbnailUrl || (asset.kind === "image" ? asset.url : undefined);
                    const isConfirming = confirmDeleteId === `asset:${asset.id}`;
                    return (
                      <article
                        key={asset.id}
                        data-media-asset={asset.id}
                        style={{
                          border: "1px solid var(--line)",
                          borderRadius: "var(--radius-sm)",
                          background: "var(--canvas)",
                          overflow: "hidden",
                          display: "flex",
                          flexDirection: "column",
                          minWidth: 0,
                        }}>
                        <div
                          style={{
                            height: 112,
                            background: "var(--tile-bg)",
                            display: "grid",
                            placeItems: "center",
                            position: "relative",
                            overflow: "hidden",
                          }}>
                          {thumb ? (
                            <img
                              src={thumb}
                              alt={displayName}
                              width={240}
                              height={112}
                              loading="lazy"
                              style={{ width: "100%", height: "100%", objectFit: "cover" }}
                            />
                          ) : asset.kind === "video" ? (
                            <Film size={28} aria-hidden="true" style={{ color: "var(--muted)" }} />
                          ) : asset.kind === "audio" ? (
                            <Mic size={28} aria-hidden="true" style={{ color: "var(--muted)" }} />
                          ) : (
                            <ImageIcon size={28} aria-hidden="true" style={{ color: "var(--muted)" }} />
                          )}
                          {onToggleMediaFavorite && (
                            <button
                              type="button"
                              aria-label={
                                asset.favorite ? (isEn ? "Unstar media" : "取消收藏") : isEn ? "Star media" : "收藏素材"
                              }
                              aria-pressed={Boolean(asset.favorite)}
                              onClick={() => void onToggleMediaFavorite(asset.id, !asset.favorite)}
                              style={{
                                position: "absolute",
                                top: 6,
                                right: 6,
                                width: 28,
                                height: 28,
                                borderRadius: 999,
                                border: "1px solid var(--line)",
                                background: "var(--paper)",
                                color: asset.favorite ? "var(--amber)" : "var(--muted)",
                                display: "grid",
                                placeItems: "center",
                                cursor: "pointer",
                              }}>
                              <Star size={14} aria-hidden="true" fill={asset.favorite ? "currentColor" : "none"} />
                            </button>
                          )}
                        </div>

                        <div style={{ padding: "9px 10px", display: "grid", gap: 5 }}>
                          <strong
                            style={{
                              fontSize: 12,
                              color: "var(--ink)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}>
                            {displayName}
                          </strong>
                          <span className="pp-muted" style={{ fontSize: 11 }}>
                            {asset.width && asset.height ? `${asset.width}×${asset.height} · ` : ""}
                            {asset.durationSec ? `${formatDurationShort(asset.durationSec)} · ` : ""}
                            {isEn ? `Used ${asset.useCount}×` : `已用 ${asset.useCount} 次`}
                          </span>
                          {(asset.tags ?? []).length > 0 && (
                            <span className="pp-muted" style={{ fontSize: 11 }}>
                              {(asset.tags ?? []).slice(0, 3).join(" · ")}
                            </span>
                          )}
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 6,
                              marginTop: 2,
                            }}>
                            {onUseMediaAsset && (
                              <button
                                type="button"
                                onClick={() => void onUseMediaAsset(asset)}
                                style={{
                                  padding: "4px 9px",
                                  borderRadius: 6,
                                  border: "1px solid var(--line-strong)",
                                  background: "var(--paper)",
                                  color: "var(--ink)",
                                  fontSize: 11,
                                  fontWeight: 600,
                                  cursor: "pointer",
                                }}>
                                {isEn ? "Add to Draft" : "加入创作台"}
                              </button>
                            )}
                            {onDeleteMediaAsset && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (!isConfirming) {
                                    setConfirmDeleteId(`asset:${asset.id}`);
                                    return;
                                  }
                                  setConfirmDeleteId(null);
                                  void onDeleteMediaAsset(asset.id);
                                }}
                                style={{
                                  padding: "4px 7px",
                                  borderRadius: 6,
                                  border: "1px solid var(--line)",
                                  background: "var(--paper)",
                                  color: isConfirming ? "var(--danger)" : "var(--muted)",
                                  fontSize: 11,
                                  cursor: "pointer",
                                }}>
                                {isConfirming ? (isEn ? "Confirm?" : "确认删") : isEn ? "Remove" : "移除"}
                              </button>
                            )}
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: Brand Voice & 90-Day Style Memory */}
        {activeTab === "voice" && (
          <div
            id="pp-tabpanel-materials-voice"
            role="tabpanel"
            aria-labelledby="pp-tab-materials-voice"
            style={{ padding: "16px 20px 20px", display: "grid", gap: 20 }}>
            {/* Sub-section 2A: Brand Voice Presets */}
            <div>
              <div style={{ marginBottom: 10 }}>
                <h2 style={{ margin: 0, fontSize: 14, fontWeight: 650, color: "var(--ink)" }}>
                  {isEn ? `Brand Voice Presets (${voicePresets.length})` : `品牌人设预设（${voicePresets.length}）`}
                </h2>
                <p className="pp-muted" style={{ margin: "3px 0 0", fontSize: 12 }}>
                  {isEn
                    ? "Bind a tone, target audience, forbidden words, and default first-comment CTA to each brand group."
                    : "给不同业务线或账号分组设定固定语气、受众、禁用词与默认首评，写稿改写不再跑偏。"}
                </p>
              </div>

              {voicePresets.length === 0 ? (
                <p className="pp-empty" style={{ margin: 0, fontSize: 13 }}>
                  {isEn
                    ? "No brand voice presets yet. Click 'New Brand Voice' above to create your first one."
                    : "还没有品牌人设。点击右上角「新建品牌人设」，1 分钟定好品牌语气。"}
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {voicePresets.map((preset) => {
                    const linkedGroup = preset.groupId ? groupNameMap.get(preset.groupId) : undefined;
                    const isConfirming = confirmDeleteId === `voice:${preset.id}`;
                    return (
                      <article
                        key={preset.id}
                        data-voice-preset={preset.id}
                        style={{
                          border: "1px solid var(--line)",
                          borderRadius: "var(--radius-sm)",
                          background: "var(--canvas)",
                          padding: "13px 14px",
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                        }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                          <strong style={{ fontSize: 14, color: "var(--ink)" }}>{preset.name}</strong>
                          <span
                            style={{
                              fontSize: 11,
                              padding: "2px 8px",
                              borderRadius: 999,
                              background: "var(--accent-soft)",
                              color: "var(--accent-ink)",
                              fontWeight: 600,
                            }}>
                            {linkedGroup || (isEn ? "Default Voice" : "全局默认")}
                          </span>
                        </div>

                        <div style={{ display: "grid", gap: 4, fontSize: 12 }}>
                          <div>
                            <span className="pp-muted">{isEn ? "Tone: " : "语气："}</span>
                            <span style={{ color: "var(--ink)" }}>{preset.tone || "—"}</span>
                          </div>
                          <div>
                            <span className="pp-muted">{isEn ? "Audience: " : "受众："}</span>
                            <span style={{ color: "var(--ink)" }}>{preset.audience || "—"}</span>
                          </div>
                          {preset.forbiddenWords.length > 0 && (
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center" }}>
                              <span className="pp-muted">{isEn ? "Avoid: " : "禁用词："}</span>
                              {preset.forbiddenWords.slice(0, 6).map((word) => (
                                <span
                                  key={word}
                                  style={{
                                    fontSize: 11,
                                    padding: "1px 6px",
                                    borderRadius: 5,
                                    background: "color-mix(in oklch, var(--danger) 10%, var(--paper))",
                                    color: "var(--danger)",
                                  }}>
                                  {word}
                                </span>
                              ))}
                            </div>
                          )}
                          {preset.defaultFirstComment && (
                            <div className="pp-muted" style={{ fontSize: 11 }}>
                              {isEn ? "Default First Comment: " : "默认首评："}
                              {preset.defaultFirstComment}
                            </div>
                          )}
                        </div>

                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "flex-end",
                            gap: 8,
                            marginTop: "auto",
                            paddingTop: 6,
                            borderTop: "1px solid var(--line)",
                          }}>
                          <button
                            type="button"
                            data-action={`edit-voice-${preset.id}`}
                            onClick={() => openEditVoiceDialog(preset)}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 4,
                              padding: "5px 9px",
                              borderRadius: 6,
                              border: "1px solid var(--line-strong)",
                              background: "var(--paper)",
                              color: "var(--ink)",
                              fontSize: 12,
                              cursor: "pointer",
                            }}>
                            <Pencil size={12} aria-hidden="true" />
                            <span>{isEn ? "Edit" : "编辑"}</span>
                          </button>

                          <button
                            type="button"
                            data-action={`delete-voice-${preset.id}`}
                            onClick={() => {
                              if (!isConfirming) {
                                setConfirmDeleteId(`voice:${preset.id}`);
                                return;
                              }
                              setConfirmDeleteId(null);
                              void onDeleteVoicePreset(preset.id);
                            }}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 4,
                              padding: "5px 9px",
                              borderRadius: 6,
                              border: `1px solid ${isConfirming ? "var(--danger)" : "var(--line)"}`,
                              background: "var(--paper)",
                              color: isConfirming ? "var(--danger)" : "var(--muted)",
                              fontSize: 12,
                              cursor: "pointer",
                            }}>
                            <Trash2 size={12} aria-hidden="true" />
                            <span>{isConfirming ? (isEn ? "Confirm?" : "确认删除") : isEn ? "Delete" : "删除"}</span>
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Sub-section 2B: Editable 90-Day Style Memory */}
            <div style={{ paddingTop: 16, borderTop: "1px solid var(--line)" }}>
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  marginBottom: 12,
                }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: 14, fontWeight: 650, color: "var(--ink)" }}>
                    {isEn
                      ? `90-Day Style Memory (${activeRuleCount} / 20 active)`
                      : `90 天写作风格记忆（已启用 ${activeRuleCount} / 20 条）`}
                  </h2>
                  <p className="pp-muted" style={{ margin: "3px 0 0", fontSize: 12 }}>
                    {isEn
                      ? "Remembers recurring tone & formatting preferences for 90 days. Toggle off or delete any rule anytime."
                      : "只记住你长期偏好的口吻和排版习惯（每条不超过 120 字），随时可以关闭或删除。"}
                  </p>
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  <button
                    type="button"
                    data-action="distill-style-memory"
                    disabled={busyAction !== null}
                    onClick={() => void handleDistill()}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                      padding: "7px 11px",
                      borderRadius: 7,
                      border: "1px solid var(--accent)",
                      background: "var(--accent-soft)",
                      color: "var(--accent-ink)",
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: "pointer",
                    }}>
                    <Wand2 size={13} aria-hidden="true" />
                    <span>
                      {busyAction === "distill"
                        ? isEn
                          ? "Learning…"
                          : "正在提炼…"
                        : isEn
                          ? "Learn from Past Posts"
                          : "从历史作品提炼风格"}
                    </span>
                  </button>

                  <button
                    type="button"
                    data-action="add-style-rule"
                    disabled={busyAction !== null}
                    onClick={() => setRuleDialogOpen(true)}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                      padding: "7px 11px",
                      borderRadius: 7,
                      border: "1px solid var(--line-strong)",
                      background: "var(--paper)",
                      color: "var(--ink)",
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: "pointer",
                    }}>
                    <Plus size={13} aria-hidden="true" />
                    <span>{isEn ? "Add Rule" : "手动加一条"}</span>
                  </button>
                </div>
              </div>

              {styleMemory.length === 0 ? (
                <p className="pp-empty" style={{ margin: 0, fontSize: 13 }}>
                  {isEn
                    ? "No style rules saved yet. Click 'Learn from Past Posts' or add a short rule manually."
                    : "还没有风格记忆。点击「从历史作品提炼风格」自动总结，或手动记下一条偏好。"}
                </p>
              ) : (
                <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }}>
                  {styleMemory.map((item) => (
                    <li
                      key={item.id}
                      data-style-rule={item.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        padding: "10px 12px",
                        border: "1px solid var(--line)",
                        borderRadius: 8,
                        background: item.enabled ? "var(--paper)" : "var(--canvas)",
                        opacity: item.enabled ? 1 : 0.65,
                      }}>
                      <label
                        style={{
                          display: "flex",
                          alignItems: "flex-start",
                          gap: 9,
                          flex: 1,
                          minWidth: 0,
                          cursor: "pointer",
                        }}>
                        <input
                          type="checkbox"
                          checked={item.enabled}
                          onChange={(event) => void onToggleStyleRule(item.id, event.target.checked)}
                          style={{ accentColor: "var(--accent)", marginTop: 3 }}
                        />
                        <span style={{ minWidth: 0 }}>
                          <span style={{ display: "block", fontSize: 13, color: "var(--ink)" }}>{item.rule}</span>
                          <span
                            className="pp-muted"
                            style={{ display: "inline-flex", flexWrap: "wrap", gap: 6, fontSize: 11, marginTop: 3 }}>
                            <span>{categoryLabel(item.category)}</span>
                            <span>·</span>
                            <span>
                              {item.source === "distilled"
                                ? isEn
                                  ? "Auto-learned"
                                  : "自动提炼"
                                : isEn
                                  ? "Manual"
                                  : "手动添加"}
                            </span>
                          </span>
                        </span>
                      </label>

                      <button
                        type="button"
                        aria-label={isEn ? "Delete style rule" : "删除风格规则"}
                        onClick={() => void onDeleteStyleRule(item.id)}
                        style={{
                          border: "1px solid var(--line)",
                          borderRadius: 6,
                          padding: "5px 7px",
                          background: "var(--paper)",
                          color: "var(--muted)",
                          cursor: "pointer",
                          flex: "none",
                        }}>
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Native <dialog> 1: Save Current Draft as Material Pack */}
      <dialog
        ref={savePackDialogRef}
        className="pp-dialog"
        data-dialog="save-material-pack"
        aria-labelledby="pp-save-pack-title"
        {...({ closedby: "any" } as Record<string, string>)}
        onClose={() => {
          if (savePackDialogRef.current) savePackDialogRef.current.returnValue = "";
          setSavePackOpen(false);
        }}>
        {savePackOpen && (
          <form onSubmit={(event) => void handleSavePackSubmit(event)}>
            <div className="pp-dialog-head">
              <div>
                <h2 id="pp-save-pack-title">{isEn ? "Save Current Draft as Material Pack" : "把当前草稿存为素材包"}</h2>
                <p>
                  {isEn
                    ? "Reuse this copy, media, and tags across future campaigns without retyping."
                    : "存成素材包后，以后随时可一键套用到创作台或参与智能轮换排期。"}
                </p>
              </div>
              <button
                type="button"
                aria-label={isEn ? "Close dialog" : "关闭弹窗"}
                onClick={() => savePackDialogRef.current?.close()}>
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <div className="pp-dialog-body pp-settings-fields" style={{ display: "grid", gap: 12 }}>
              <label className="pp-field">
                <span>
                  {isEn ? "Pack Title (optional, defaults to draft title)" : "素材包名称（留空则沿用草稿标题）"}
                </span>
                <input
                  type="text"
                  value={packTitle}
                  onChange={(event) => setPackTitle(event.target.value)}
                  placeholder={isEn ? "e.g., Spring Feature Intro" : "例如：春季上新通用介绍"}
                  style={{
                    marginTop: 5,
                    padding: "8px 10px",
                    border: "1px solid var(--line)",
                    borderRadius: 7,
                    background: "var(--paper)",
                    fontSize: 14,
                  }}
                />
              </label>

              <label className="pp-field">
                <span>{isEn ? "Brand Group" : "归属品牌分组"}</span>
                <select
                  value={packGroupId}
                  onChange={(event) => setPackGroupId(event.target.value)}
                  style={{
                    marginTop: 5,
                    padding: "8px 10px",
                    border: "1px solid var(--line)",
                    borderRadius: 7,
                    background: "var(--paper)",
                    fontSize: 14,
                  }}>
                  <option value="">{isEn ? "General / Unassigned" : "通用（不限分组）"}</option>
                  {groups.map((group) => (
                    <option key={group.id} value={group.id}>
                      {group.name}
                    </option>
                  ))}
                </select>
              </label>

              <details style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }}>
                <summary style={{ cursor: "pointer", fontSize: 12, fontWeight: 600, color: "var(--ink)" }}>
                  {isEn ? "More options (tags & reuse limit)" : "更多选项（标签与复用次数上限）"}
                </summary>
                <div style={{ display: "grid", gap: 10, marginTop: 10 }}>
                  <label className="pp-field">
                    <span>{isEn ? "Extra Tags (comma-separated)" : "补充标签（逗号分隔）"}</span>
                    <input
                      type="text"
                      value={packTagsInput}
                      onChange={(event) => setPackTagsInput(event.target.value)}
                      placeholder={isEn ? "launch, tutorial" : "新品, 教程"}
                      style={{
                        marginTop: 5,
                        padding: "7px 10px",
                        border: "1px solid var(--line)",
                        borderRadius: 7,
                        background: "var(--paper)",
                        fontSize: 14,
                      }}
                    />
                  </label>
                  <label className="pp-field">
                    <span>
                      {isEn
                        ? "Max Reuse Count (0 = unlimited, auto-archives when reached)"
                        : "最大复用次数（填 0 表示不限，用满后自动归档）"}
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={999}
                      value={packMaxUse}
                      onChange={(event) => setPackMaxUse(event.target.value)}
                      style={{
                        marginTop: 5,
                        padding: "7px 10px",
                        border: "1px solid var(--line)",
                        borderRadius: 7,
                        background: "var(--paper)",
                        fontSize: 14,
                      }}
                    />
                  </label>
                </div>
              </details>
            </div>

            <div className="pp-dialog-foot">
              <button type="button" onClick={() => savePackDialogRef.current?.close()}>
                {isEn ? "Cancel" : "取消"}
              </button>
              <button
                type="submit"
                className="pp-primary"
                disabled={busyAction === "save-pack"}
                style={{ padding: "8px 15px", borderRadius: 7, fontWeight: 600, cursor: "pointer" }}>
                {busyAction === "save-pack" ? (isEn ? "Saving…" : "保存中…") : isEn ? "Save Pack" : "保存素材包"}
              </button>
            </div>
          </form>
        )}
      </dialog>

      {/* Native <dialog> 2: Create / Edit Brand Voice Preset */}
      <dialog
        ref={voiceDialogRef}
        className="pp-dialog"
        data-dialog="brand-voice-editor"
        aria-labelledby="pp-voice-dialog-title"
        {...({ closedby: "any" } as Record<string, string>)}
        onClose={() => {
          if (voiceDialogRef.current) voiceDialogRef.current.returnValue = "";
          setVoiceDialogOpen(false);
        }}>
        {voiceDialogOpen && (
          <form onSubmit={(event) => void handleSaveVoiceSubmit(event)}>
            <div className="pp-dialog-head">
              <div>
                <h2 id="pp-voice-dialog-title">
                  {editingVoiceId
                    ? isEn
                      ? "Edit Brand Voice Preset"
                      : "编辑品牌人设"
                    : isEn
                      ? "Create Brand Voice Preset"
                      : "新建品牌人设"}
                </h2>
                <p>
                  {isEn
                    ? "Define how your brand sounds so every adapted post stays on-brand."
                    : "设定你的品牌表达风格、受众和禁用词，一键改写更贴合你的声音。"}
                </p>
              </div>
              <button
                type="button"
                aria-label={isEn ? "Close dialog" : "关闭弹窗"}
                onClick={() => voiceDialogRef.current?.close()}>
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <div className="pp-dialog-body pp-settings-fields" style={{ display: "grid", gap: 11 }}>
              <label className="pp-field">
                <span>{isEn ? "Preset Name *" : "人设名称 *"}</span>
                <input
                  type="text"
                  required
                  value={voiceName}
                  onChange={(event) => setVoiceName(event.target.value)}
                  placeholder={isEn ? "e.g., Founder Weekly Note" : "例如：创始人干货口吻"}
                  style={{
                    marginTop: 4,
                    padding: "8px 10px",
                    border: "1px solid var(--line)",
                    borderRadius: 7,
                    background: "var(--paper)",
                    fontSize: 14,
                  }}
                />
              </label>

              <label className="pp-field">
                <span>{isEn ? "Linked Brand Group" : "关联品牌分组"}</span>
                <select
                  value={voiceGroupId}
                  onChange={(event) => setVoiceGroupId(event.target.value)}
                  style={{
                    marginTop: 4,
                    padding: "8px 10px",
                    border: "1px solid var(--line)",
                    borderRadius: 7,
                    background: "var(--paper)",
                    fontSize: 14,
                  }}>
                  <option value="">{isEn ? "Default for all groups" : "全局默认（所有分组可用）"}</option>
                  {groups.map((group) => (
                    <option key={group.id} value={group.id}>
                      {group.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="pp-field">
                <span>{isEn ? "Tone & Voice" : "语气风格"}</span>
                <input
                  type="text"
                  value={voiceTone}
                  onChange={(event) => setVoiceTone(event.target.value)}
                  placeholder={isEn ? "Clear, warm, practical, zero hype" : "真诚清晰、重实用细节、不夸大"}
                  style={{
                    marginTop: 4,
                    padding: "8px 10px",
                    border: "1px solid var(--line)",
                    borderRadius: 7,
                    background: "var(--paper)",
                    fontSize: 14,
                  }}
                />
              </label>

              <label className="pp-field">
                <span>{isEn ? "Target Audience" : "目标读者"}</span>
                <input
                  type="text"
                  value={voiceAudience}
                  onChange={(event) => setVoiceAudience(event.target.value)}
                  placeholder={isEn ? "Solo creators and small product teams" : "自媒体创作者、中小商家与独立开发者"}
                  style={{
                    marginTop: 4,
                    padding: "8px 10px",
                    border: "1px solid var(--line)",
                    borderRadius: 7,
                    background: "var(--paper)",
                    fontSize: 14,
                  }}
                />
              </label>

              <label className="pp-field">
                <span>{isEn ? "Forbidden Words (comma-separated)" : "禁用词（逗号分隔）"}</span>
                <input
                  type="text"
                  value={voiceForbidden}
                  onChange={(event) => setVoiceForbidden(event.target.value)}
                  placeholder={isEn ? "guaranteed, #1, buy now" : "绝对第一, 全网最低, 稳赚"}
                  style={{
                    marginTop: 4,
                    padding: "8px 10px",
                    border: "1px solid var(--line)",
                    borderRadius: 7,
                    background: "var(--paper)",
                    fontSize: 14,
                  }}
                />
              </label>

              <details style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }}>
                <summary style={{ cursor: "pointer", fontSize: 12, fontWeight: 600, color: "var(--ink)" }}>
                  {isEn
                    ? "Advanced defaults (CTA, first comment, signature, hooks)"
                    : "进阶默认项（互动结尾、默认首评、签名与开头钩子）"}
                </summary>
                <div style={{ display: "grid", gap: 10, marginTop: 10 }}>
                  <label className="pp-field">
                    <span>{isEn ? "Persona Background" : "人设身份说明"}</span>
                    <input
                      type="text"
                      value={voicePersona}
                      onChange={(event) => setVoicePersona(event.target.value)}
                      placeholder={
                        isEn ? "10-year product maker sharing real numbers" : "一线产品经理，擅长用真实案例拆解"
                      }
                      style={{
                        marginTop: 4,
                        padding: "7px 10px",
                        border: "1px solid var(--line)",
                        borderRadius: 7,
                        background: "var(--paper)",
                        fontSize: 14,
                      }}
                    />
                  </label>
                  <label className="pp-field">
                    <span>{isEn ? "Default Call-to-Action" : "默认结尾引导"}</span>
                    <input
                      type="text"
                      value={voiceDefaultCta}
                      onChange={(event) => setVoiceDefaultCta(event.target.value)}
                      placeholder={isEn ? "Comment with your biggest workflow question" : "欢迎在评论区聊聊你的做法"}
                      style={{
                        marginTop: 4,
                        padding: "7px 10px",
                        border: "1px solid var(--line)",
                        borderRadius: 7,
                        background: "var(--paper)",
                        fontSize: 14,
                      }}
                    />
                  </label>
                  <label className="pp-field">
                    <span>{isEn ? "Default First Comment" : "默认首评引流语"}</span>
                    <textarea
                      rows={2}
                      value={voiceDefaultFirstComment}
                      onChange={(event) => setVoiceDefaultFirstComment(event.target.value)}
                      placeholder={
                        isEn ? "Full resource checklist is pinned here." : "完整工具清单和示例模板放在评论区置顶。"
                      }
                      style={{
                        marginTop: 4,
                        padding: "7px 10px",
                        border: "1px solid var(--line)",
                        borderRadius: 7,
                        background: "var(--paper)",
                        fontSize: 14,
                      }}
                    />
                  </label>
                  <label className="pp-field">
                    <span>{isEn ? "Default Signature Footer" : "默认签名尾注"}</span>
                    <input
                      type="text"
                      value={voiceDefaultSignature}
                      onChange={(event) => setVoiceDefaultSignature(event.target.value)}
                      style={{
                        marginTop: 4,
                        padding: "7px 10px",
                        border: "1px solid var(--line)",
                        borderRadius: 7,
                        background: "var(--paper)",
                        fontSize: 14,
                      }}
                    />
                  </label>
                  <label className="pp-field">
                    <span>{isEn ? "Favorite Opening Hooks (one per line)" : "常用开头句式（每行一条）"}</span>
                    <textarea
                      rows={3}
                      value={voiceHooksInput}
                      onChange={(event) => setVoiceHooksInput(event.target.value)}
                      style={{
                        marginTop: 4,
                        padding: "7px 10px",
                        border: "1px solid var(--line)",
                        borderRadius: 7,
                        background: "var(--paper)",
                        fontSize: 14,
                      }}
                    />
                  </label>
                </div>
              </details>
            </div>

            <div className="pp-dialog-foot">
              <button type="button" onClick={() => voiceDialogRef.current?.close()}>
                {isEn ? "Cancel" : "取消"}
              </button>
              <button
                type="submit"
                className="pp-primary"
                disabled={busyAction === "save-voice" || !voiceName.trim()}
                style={{ padding: "8px 15px", borderRadius: 7, fontWeight: 600, cursor: "pointer" }}>
                {busyAction === "save-voice" ? (isEn ? "Saving…" : "保存中…") : isEn ? "Save Voice" : "保存人设"}
              </button>
            </div>
          </form>
        )}
      </dialog>

      {/* Native <dialog> 3: Add Manual 90-Day Style Memory Rule */}
      <dialog
        ref={ruleDialogRef}
        className="pp-dialog"
        data-dialog="add-style-rule"
        aria-labelledby="pp-rule-dialog-title"
        {...({ closedby: "any" } as Record<string, string>)}
        onClose={() => {
          if (ruleDialogRef.current) ruleDialogRef.current.returnValue = "";
          setRuleDialogOpen(false);
        }}>
        {ruleDialogOpen && (
          <form onSubmit={(event) => void handleAddRuleSubmit(event)}>
            <div className="pp-dialog-head">
              <div>
                <h2 id="pp-rule-dialog-title">{isEn ? "Add Style Memory Rule" : "添加一条写作风格记忆"}</h2>
                <p>
                  {isEn
                    ? "Keep it short (up to 120 characters) and focused on lasting style preferences, not one-off promos."
                    : "用一句简短的话记下长期习惯（最多 120 字），避免写一次性促销或价格。"}
                </p>
              </div>
              <button
                type="button"
                aria-label={isEn ? "Close dialog" : "关闭弹窗"}
                onClick={() => ruleDialogRef.current?.close()}>
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <div className="pp-dialog-body pp-settings-fields" style={{ display: "grid", gap: 12 }}>
              <label className="pp-field">
                <span>{isEn ? "Category" : "规则分类"}</span>
                <select
                  value={ruleCategory}
                  onChange={(event) => setRuleCategory(event.target.value as StyleMemoryCategory)}
                  style={{
                    marginTop: 4,
                    padding: "8px 10px",
                    border: "1px solid var(--line)",
                    borderRadius: 7,
                    background: "var(--paper)",
                    fontSize: 14,
                  }}>
                  {STYLE_CATEGORIES.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {isEn ? cat.en : cat.zh}
                    </option>
                  ))}
                </select>
              </label>

              <label className="pp-field">
                <span>
                  {isEn
                    ? `Rule (${ruleText.trim().length} / ${MAX_STYLE_RULE_CHARS})`
                    : `风格规则（${ruleText.trim().length} / ${MAX_STYLE_RULE_CHARS} 字）`}
                </span>
                <textarea
                  rows={3}
                  maxLength={MAX_STYLE_RULE_CHARS}
                  required
                  value={ruleText}
                  onChange={(event) => setRuleText(event.target.value)}
                  placeholder={
                    isEn
                      ? "e.g., Open with a concrete number or real user pain point; avoid exclamation marks."
                      : "例如：开头先用真实场景提问，正文分 3 条写清楚，少用感叹号。"
                  }
                  style={{
                    marginTop: 4,
                    padding: "8px 10px",
                    border: "1px solid var(--line)",
                    borderRadius: 7,
                    background: "var(--paper)",
                    fontSize: 14,
                  }}
                />
              </label>
            </div>

            <div className="pp-dialog-foot">
              <button type="button" onClick={() => ruleDialogRef.current?.close()}>
                {isEn ? "Cancel" : "取消"}
              </button>
              <button
                type="submit"
                className="pp-primary"
                disabled={
                  busyAction === "add-rule" || !ruleText.trim() || ruleText.trim().length > MAX_STYLE_RULE_CHARS
                }
                style={{ padding: "8px 15px", borderRadius: 7, fontWeight: 600, cursor: "pointer" }}>
                {busyAction === "add-rule" ? (isEn ? "Adding…" : "添加中…") : isEn ? "Save Rule" : "保存规则"}
              </button>
            </div>
          </form>
        )}
      </dialog>
    </section>
  );
}
