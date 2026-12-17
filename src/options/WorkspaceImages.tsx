import { ImagePlus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { Draft } from "~drafts/types";
import { t } from "~postpilot/i18n";
import {
  type ImageConfig,
  type PriceSnapshot,
  base64ToBytes,
  estimateRetailCny,
  getImageConfig,
  getPricing,
  imageTierName,
  isImageConfigured,
} from "~postpilot/image";
import {
  type ImageSource,
  getByokConfig,
  getCliConfig,
  getPreferredSource,
  isByokReady,
  isCliReady,
  savePreferredSource,
} from "~postpilot/image-source";

interface Props {
  draft: Draft;
  busy: boolean;
  urls: Record<string, string>;
  onAdd: (file: File) => void | Promise<void>;
  onSetCover: (file: File, role: "cover" | "horizontalCover") => void | Promise<void>;
  onReport?: (cause: unknown) => void;
}

interface BatchItem {
  key: string;
  prompt: string;
  status: "pending" | "done" | "error";
  url?: string;
  message?: string;
}

const SIZES = ["1024x1024", "1536x1024"];

function sendGenerate(data: Record<string, unknown>): Promise<any> {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ action: "MULTIPOST_EXTENSION_GENERATE_IMAGE", data }, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: { code: "MESSAGE_FAILED", message: chrome.runtime.lastError.message } });
        return;
      }
      resolve(response);
    });
  });
}

export default function WorkspaceImages({ draft, busy, urls, onAdd, onSetCover, onReport }: Props) {
  const [config, setConfig] = useState<ImageConfig | null>(null);
  const [pricing, setPricing] = useState<PriceSnapshot | null>(null);
  const [tier, setTier] = useState("entry");
  const [size, setSize] = useState("1024x1024");
  const [prompts, setPrompts] = useState("");
  const [running, setRunning] = useState(false);
  const [source, setSource] = useState<ImageSource>("subscription");
  const [byokReady, setByokReady] = useState(false);
  const [cliReady, setCliReady] = useState(false);
  const [items, setItems] = useState<BatchItem[]>([]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const cfg = await getImageConfig();
        if (!active) return;
        setConfig(cfg);
        getPreferredSource()
          .then((v) => active && setSource(v))
          .catch(() => undefined);
        getByokConfig()
          .then((c) => active && setByokReady(isByokReady(c)))
          .catch(() => undefined);
        getCliConfig()
          .then((c) => active && setCliReady(isCliReady(c)))
          .catch(() => undefined);
        const snapshot = await getPricing(cfg, { refresh: true });
        if (!active) return;
        setPricing(snapshot);
        if (snapshot?.tiers?.standard) setTier("standard");
      } catch (cause) {
        onReport?.(cause);
      }
    })();
    return () => {
      active = false;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const configured = isImageConfigured(config);
  const free = source !== "subscription";
  const readyBySource = source === "byok" ? byokReady : source === "cli" ? cliReady : configured;
  const anySourceReady = configured || byokReady || cliReady;
  const cost = estimateRetailCny(pricing, tier);
  const tierEntries = pricing ? Object.entries(pricing.tiers) : [];
  const promptLines = prompts
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const gallery = (draft.media ?? []).filter((file) => file.type?.startsWith("image/"));

  const runBatch = async () => {
    if (running || promptLines.length === 0 || !readyBySource || (!free && cost == null)) return;
    const total = free ? t("wsImageFreeHint") : cost != null ? `¥${(cost * promptLines.length).toFixed(2)}` : "—";
    const ok = window.confirm(t("wsImageBatchConfirm", String(promptLines.length), total));
    if (!ok) return;
    setRunning(true);
    const seed: BatchItem[] = promptLines.map((prompt, index) => ({
      key: `${index}-${prompt}`,
      prompt,
      status: "pending",
    }));
    setItems(seed);
    for (let i = 0; i < promptLines.length; i += 1) {
      const prompt = promptLines[i];
      try {
        const response = await sendGenerate({ prompt, tier, size, quality: "low", source, draftId: draft.id });
        if (!response?.ok) {
          setItems((prev) =>
            prev.map((it, idx) => (idx === i ? { ...it, status: "error", message: response?.error?.code } : it)),
          );
          continue;
        }
        const r = response.result;
        const bytes = base64ToBytes(r.bytesBase64);
        const blob = new Blob([bytes], { type: r.mime || "image/png" });
        const url = URL.createObjectURL(blob);
        await onAdd(
          new File([bytes], `ai-image-${Date.now()}-${i}.${(r.mime || "image/png").split("/")[1] || "png"}`, {
            type: r.mime || "image/png",
          }),
        );
        setItems((prev) => prev.map((it, idx) => (idx === i ? { ...it, status: "done", url } : it)));
      } catch (cause) {
        onReport?.(cause);
        setItems((prev) => prev.map((it, idx) => (idx === i ? { ...it, status: "error", message: "GEN_FAILED" } : it)));
      }
    }
    setRunning(false);
  };

  const coverTargets = useMemo(
    () =>
      draft.contentType === "article" || draft.contentType === "video" ? (["cover", "horizontalCover"] as const) : [],
    [draft.contentType],
  );

  return (
    <section className="pp-images" data-view="images">
      <div className="pp-heading">
        <div>
          <h1>{t("wsImagesTitle")}</h1>
          <p>{t("wsImagesSubtitle")}</p>
        </div>
      </div>

      <div className="pp-panel pp-settings-panel">
        <h2>{t("wsImageBatchHeading")}</h2>
        {!anySourceReady ? (
          <p className="pp-check-error" data-image-status="not-configured">
            {t("wsImageNotConfigured")}
          </p>
        ) : (
          <>
            <label className="pp-field">
              {t("wsImageBatchPrompts")}
              <textarea
                data-field="ai-image-batch-prompts"
                rows={5}
                value={prompts}
                placeholder={t("wsImageBatchPromptsPlaceholder")}
                onChange={(event) => setPrompts(event.target.value)}
              />
            </label>
            <div className="pp-image-controls">
              <label className="pp-field">
                {t("wsImageSourceLabel")}
                <select
                  data-field="ai-image-batch-source"
                  value={source}
                  onChange={(event) => {
                    const v = event.target.value as ImageSource;
                    setSource(v);
                    void savePreferredSource(v);
                  }}>
                  <option value="subscription">{t("wsImageSourceSubscription")}</option>
                  <option value="byok">{t("wsImageSourceByok")}</option>
                  <option value="cli">{t("wsImageSourceCli")}</option>
                </select>
              </label>
              <label className="pp-field">
                {t("wsImageTier")}
                <select data-field="ai-image-batch-tier" value={tier} onChange={(event) => setTier(event.target.value)}>
                  {tierEntries.length === 0 && <option value={tier}>—</option>}
                  {tierEntries.map(([id, value]) => (
                    <option key={id} value={id}>
                      {imageTierName(id, value.name)} · ¥{Number(value.retail_cny).toFixed(2)}/{t("wsImagePerImage")}
                    </option>
                  ))}
                </select>
              </label>
              <label className="pp-field">
                {t("wsImageSize")}
                <select data-field="ai-image-batch-size" value={size} onChange={(event) => setSize(event.target.value)}>
                  {SIZES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className="pp-muted" data-image-estimate>
              {t("wsImageEstimate", cost == null ? "—" : `¥${cost.toFixed(2)}`)} ·{" "}
              {t("wsImageBatchCount", String(promptLines.length))}
            </p>
            <p className="pp-muted">{t("wsImageAutoSaveNeverCharges")}</p>
            <button
              type="button"
              className="pp-primary"
              data-action="ai-image-batch-generate"
              disabled={running || busy || !readyBySource || promptLines.length === 0}
              onClick={() => void runBatch()}>
              {running ? t("wsImageGenerating") : t("wsImageBatchGenerate")}
            </button>
          </>
        )}
      </div>

      {items.length > 0 && (
        <div className="pp-panel pp-settings-panel">
          <h2>{t("wsImageBatchResults")}</h2>
          <ul className="pp-image-batch-list">
            {items.map((item) => (
              <li key={item.key} data-batch-status={item.status}>
                {item.url ? (
                  <img src={item.url} alt={item.prompt} width={72} height={72} />
                ) : (
                  <span className="pp-image-ph">…</span>
                )}
                <span>{item.prompt}</span>
                <small>
                  {item.status === "done"
                    ? t("wsImageBatchAdded")
                    : item.status === "error"
                      ? (item.message ?? t("wsImageGenFailed"))
                      : "…"}
                </small>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="pp-panel pp-settings-panel">
        <h2>{t("wsImageGalleryHeading")}</h2>
        {gallery.length === 0 ? (
          <p className="pp-muted">{t("wsImageGalleryEmpty")}</p>
        ) : (
          <ul className="pp-image-gallery">
            {gallery.map((file) => (
              <li key={file.url} data-gallery-item>
                <img src={urls[file.url] ?? file.url} alt={file.name} width={96} height={96} />
                <small>{file.name}</small>
                {coverTargets.length > 0 && (
                  <span className="pp-image-gallery-actions">
                    {coverTargets.map((role) => (
                      <button
                        key={role}
                        type="button"
                        data-action={`set-cover-${role}`}
                        onClick={async () => {
                          const blob = await (await fetch(urls[file.url] ?? file.url)).blob();
                          await onSetCover(new File([blob], file.name, { type: file.type || blob.type }), role);
                        }}>
                        {t(role === "cover" ? "wsImageTargetCover" : "wsImageTargetCoverLandscape")}
                      </button>
                    ))}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <p className="pp-muted">
        <ImagePlus size={12} /> {t("wsImagesFootnote")}
      </p>
    </section>
  );
}
