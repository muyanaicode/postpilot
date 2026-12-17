import { useEffect, useMemo, useState } from "react";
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

export type ImageTarget = "media" | "cover" | "horizontalCover";

interface Props {
  open: boolean;
  onClose: () => void;
  draftId: string;
  contentType: "dynamic" | "article" | "video" | "podcast";
  defaultPrompt?: string;
  onInsert: (file: File, target: ImageTarget) => void | Promise<void>;
  onReport?: (cause: unknown) => void;
}

interface Generated {
  bytes: Uint8Array;
  mime: string;
  url: string;
  meta?: { retailCny?: number; credits?: number; deduped?: boolean; metadataReport?: any };
}

const SIZES = ["1024x1024", "1536x1024"];
const QUALITIES = ["low", "medium"];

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

export default function AiImageDialog({
  open,
  onClose,
  draftId,
  contentType,
  defaultPrompt,
  onInsert,
  onReport,
}: Props) {
  const [config, setConfig] = useState<ImageConfig | null>(null);
  const [pricing, setPricing] = useState<PriceSnapshot | null>(null);
  const [ready, setReady] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [tier, setTier] = useState("entry");
  const [size, setSize] = useState("1024x1024");
  const [quality, setQuality] = useState("low");
  const [target, setTarget] = useState<ImageTarget>("media");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>("");
  const [generated, setGenerated] = useState<Generated | null>(null);
  const [source, setSource] = useState<ImageSource>("subscription");
  const [byokReady, setByokReady] = useState(false);
  const [cliReady, setCliReady] = useState(false);

  const targets = useMemo<ImageTarget[]>(() => {
    const list: ImageTarget[] = ["media"];
    if (contentType === "article" || contentType === "video") list.push("cover", "horizontalCover");
    return list;
  }, [contentType]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setReady(false);
    setError("");
    setGenerated(null);
    setPrompt(defaultPrompt ?? "");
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
        if (snapshot) {
          const firstTier = Object.keys(snapshot.tiers)[0];
          const preferred = snapshot.tiers.standard ? "standard" : firstTier;
          if (preferred) setTier(preferred);
        }
      } catch (cause) {
        onReport?.(cause);
      } finally {
        if (active) setReady(true);
      }
    })();
    return () => {
      active = false;
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const configured = isImageConfigured(config);
  const free = source !== "subscription";
  const readyBySource = source === "byok" ? byokReady : source === "cli" ? cliReady : configured;
  const anySourceReady = configured || byokReady || cliReady;
  const cost = estimateRetailCny(pricing, tier);
  const tierEntries = pricing ? Object.entries(pricing.tiers) : [];

  const errorText = (code: string) => {
    const map: Record<string, string> = {
      IMAGE_NOT_CONFIGURED: "wsImageNotConfigured",
      INSUFFICIENT_CREDIT: "wsImageInsufficient",
      POLICY_VIOLATION: "wsImagePolicyBlocked",
      MODERATION_BLOCK: "wsImageModerationBlocked",
      GEN_FAILED: "wsImageGenFailed",
      GEN_TIMEOUT: "wsImageGenTimeout",
      DOWNLOAD_FAILED: "wsImageGenFailed",
      BYOK_NOT_CONFIGURED: "wsImageByokGuide",
      CLI_NOT_CONFIGURED: "wsImageCliGuide",
    };
    return t(map[code] ?? "wsImageGenFailed");
  };

  const run = async () => {
    if (busy || !prompt.trim() || !readyBySource || (!free && cost == null)) return;
    if (!free) {
      const confirmed = window.confirm(
        t(
          "wsImageCostConfirm",
          `${cost.toFixed(2)}`,
          imageTierName(tier, tierEntries.find(([id]) => id === tier)?.[1]?.name),
        ),
      );
      if (!confirmed) return;
    }
    setBusy(true);
    setError("");
    setGenerated(null);
    try {
      const response = await sendGenerate({
        prompt: prompt.trim(),
        tier,
        size,
        quality,
        source,
        draftId,
        ...(config?.trace?.gifMask ? { levels: ["metadata", "visible"] } : {}),
      });
      if (!response?.ok) {
        setError(errorText(response?.error?.code ?? "GEN_FAILED"));
        return;
      }
      const r = response.result;
      const bytes = base64ToBytes(r.bytesBase64);
      const blob = new Blob([bytes], { type: r.mime || "image/png" });
      const url = URL.createObjectURL(blob);
      setGenerated({
        bytes,
        mime: r.mime || "image/png",
        url,
        meta: {
          retailCny: r.usage?.retailCny,
          credits: r.usage?.credits,
          deduped: r.deduped,
          metadataReport: r.metadataReport,
        },
      });
    } catch (cause) {
      onReport?.(cause);
      setError(t("wsImageGenFailed"));
    } finally {
      setBusy(false);
    }
  };

  const insert = async () => {
    if (!generated) return;
    const ext = (generated.mime.split("/")[1] || "png").replace("jpeg", "jpg");
    const file = new File([generated.bytes], `ai-image-${Date.now()}.${ext}`, { type: generated.mime });
    await onInsert(file, target);
    if (generated.url) URL.revokeObjectURL(generated.url);
    setGenerated(null);
    onClose();
  };

  if (!open) return null;

  return (
    <dialog open className="pp-dialog pp-image-dialog" data-dialog="ai-image" aria-label={t("wsImageTitle")}>
      <div className="pp-dialog-head">
        <h2>{t("wsImageTitle")}</h2>
        <button type="button" aria-label={t("wsClose")} data-action="ai-image-close" onClick={onClose}>
          ×
        </button>
      </div>
      <div className="pp-dialog-body">
        {!ready ? (
          <p className="pp-muted">{t("wsLoading")}</p>
        ) : !anySourceReady ? (
          <p className="pp-check-error" data-image-status="not-configured">
            {t("wsImageNotConfigured")}
          </p>
        ) : (
          <>
            <label className="pp-field">
              {t("wsImagePrompt")}
              <textarea
                data-field="ai-image-prompt"
                rows={3}
                value={prompt}
                placeholder={t("wsImagePromptPlaceholder")}
                onChange={(event) => setPrompt(event.target.value)}
              />
            </label>
            <div className="pp-image-controls">
              <label className="pp-field">
                {t("wsImageSourceLabel")}
                <select
                  data-field="ai-image-source"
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
                <select data-field="ai-image-tier" value={tier} onChange={(event) => setTier(event.target.value)}>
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
                <select data-field="ai-image-size" value={size} onChange={(event) => setSize(event.target.value)}>
                  {SIZES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </label>
              <label className="pp-field">
                {t("wsImageQuality")}
                <select
                  data-field="ai-image-quality"
                  value={quality}
                  onChange={(event) => setQuality(event.target.value)}>
                  {QUALITIES.map((q) => (
                    <option key={q} value={q}>
                      {q}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {targets.length > 1 && (
              <label className="pp-field">
                {t("wsImageTarget")}
                <select
                  data-field="ai-image-target"
                  value={target}
                  onChange={(event) => setTarget(event.target.value as ImageTarget)}>
                  {targets.map((id) => (
                    <option key={id} value={id}>
                      {t(
                        id === "media"
                          ? "wsImageTargetMedia"
                          : id === "cover"
                            ? "wsImageTargetCover"
                            : "wsImageTargetCoverLandscape",
                      )}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <p className="pp-muted" data-image-estimate>
              {free ? t("wsImageFreeHint") : t("wsImageEstimate", cost == null ? "—" : `¥${cost.toFixed(2)}`)}
            </p>
            {free && !readyBySource && (
              <p className="pp-muted">{t(source === "byok" ? "wsImageByokGuide" : "wsImageCliGuide")}</p>
            )}
            <p className="pp-muted">{t("wsImageAutoSaveNeverCharges")}</p>
            {pricing && (
              <p className="pp-muted" style={{ fontSize: 12 }}>
                {t("wsImagePriceSource", pricing.updatedAt || "")}
              </p>
            )}
          </>
        )}
        {error && (
          <p className="pp-check-error" role="alert" data-image-error>
            {error}
          </p>
        )}
        {generated && (
          <div className="pp-image-result" data-image-result>
            <img src={generated.url} alt={t("wsImageTitle")} style={{ maxWidth: "100%", borderRadius: 8 }} />
            <p className="pp-muted">
              {t("wsImageDoneCost", `¥${Number(generated.meta?.retailCny ?? cost ?? 0).toFixed(2)}`)}
              {generated.meta?.deduped ? ` · ${t("wsImageDeduped")}` : ""}
            </p>
            {generated.meta?.metadataReport?.note && (
              <p className="pp-muted" style={{ fontSize: 12 }}>
                {generated.meta.metadataReport.note}
              </p>
            )}
          </div>
        )}
      </div>
      <div className="pp-dialog-foot">
        <button type="button" onClick={onClose}>
          {t("wsClose")}
        </button>
        {generated ? (
          <button type="button" className="pp-primary" data-action="ai-image-insert" onClick={() => void insert()}>
            {t("wsImageInsert")}
          </button>
        ) : (
          <button
            type="button"
            className="pp-primary"
            data-action="ai-image-generate"
            disabled={busy || !prompt.trim() || !readyBySource || (!free && cost == null)}
            onClick={() => void run()}>
            {busy ? t("wsImageGenerating") : t("wsImageGenerate")}
          </button>
        )}
      </div>
    </dialog>
  );
}
