import { ImagePlus, SlidersHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { readMedia } from "~drafts/storage";
import type { Draft } from "~drafts/types";
import {
  type CoverAspectRatio,
  type CoverStyle,
  type CoverWatermarkPosition,
  composeCoverImage,
  coverFileFromVideo,
  extractVideoFrameAtTime,
  formatScrubTimestamp,
  shortenCoverTitle,
  solveCoverPixelSize,
} from "~postpilot/cover-design";
import { getLocale, t } from "~postpilot/i18n";
import { localDateTime, supportsNativeScheduling } from "~postpilot/scheduling";
import { frameFileFromVideo } from "~postpilot/video-cover";

export type CoverRole = "cover" | "horizontalCover";
interface Props {
  draft: Draft;
  urls: Record<string, string>;
  busy: boolean;
  nativeScheduleLabels: string[];
  onChange: (patch: Partial<Draft>) => void;
  onCover: (file: File, role: CoverRole) => void;
  onFormat: (format: "html" | "markdown") => void;
}

export default function WorkspaceDetails({
  draft,
  urls,
  busy,
  nativeScheduleLabels,
  onChange,
  onCover,
  onFormat,
}: Props) {
  const scheduled = Boolean(draft.scheduledPublishTime);
  const schedulable = draft.contentType === "video" || draft.contentType === "article";
  const unsupported = scheduled && (!schedulable || draft.platforms.some((id) => !supportsNativeScheduling(id)));
  const videoFile =
    draft.contentType === "video" ? draft.media?.find((file) => file.type?.startsWith("video/")) : undefined;
  const isEn = !getLocale().toLowerCase().startsWith("zh");
  const [frameOpen, setFrameOpen] = useState(false);
  const [frameUrl, setFrameUrl] = useState<string | null>(null);
  const [coverTitle, setCoverTitle] = useState("");
  const [coverStyle, setCoverStyle] = useState<CoverStyle>("impact");
  const coverTitleTouched = useRef(false);
  const [frameBusy, setFrameBusy] = useState(false);
  const [frameError, setFrameError] = useState(false);
  const [videoDuration, setVideoDuration] = useState(0);
  const [scrubSec, setScrubSec] = useState(0);
  const [composeAspect, setComposeAspect] = useState<CoverAspectRatio>("16:9");
  const [wmText, setWmText] = useState("");
  const [wmPosition, setWmPosition] = useState<CoverWatermarkPosition>("br");
  const [wmOpacity, setWmOpacity] = useState(0.9);
  const [wmLogoDataUrl, setWmLogoDataUrl] = useState("");
  const [wmQrDataUrl, setWmQrDataUrl] = useState("");
  const [coverSubtitle, setCoverSubtitle] = useState("");
  const frameDialog = useRef<HTMLDialogElement>(null);
  const frameVideo = useRef<HTMLVideoElement>(null);
  const bindFrameDialog = (node: HTMLDialogElement | null) => {
    frameDialog.current = node;
    if (node && frameOpen && !node.open) node.showModal();
  };
  useEffect(() => {
    if (frameOpen && !coverTitleTouched.current) setCoverTitle(shortenCoverTitle(draft.title));
  }, [frameOpen, draft.title]);
  useEffect(() => {
    if (!frameOpen || !videoFile) {
      setFrameUrl(null);
      return;
    }
    let active = true;
    let created: string | null = null;
    readMedia(videoFile.url)
      .then((blob) => {
        if (!active) return;
        created = blob ? URL.createObjectURL(blob) : null;
        setFrameUrl(created ?? urls[videoFile.url] ?? null);
      })
      .catch(() => {
        if (active) setFrameUrl(urls[videoFile.url] ?? null);
      });
    return () => {
      active = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [frameOpen, videoFile?.url]);
  const generateCover = async (role: CoverRole) => {
    const video = frameVideo.current;
    if (!video || !video.videoWidth) {
      setFrameError(true);
      return;
    }
    setFrameBusy(true);
    setFrameError(false);
    try {
      const file = await coverFileFromVideo(
        video,
        role === "cover" ? "9:16" : "16:9",
        coverTitle || draft.title,
        coverStyle,
      );
      onCover(file, role);
      setFrameOpen(false);
    } catch {
      setFrameError(true);
    } finally {
      setFrameBusy(false);
    }
  };
  const useFrame = async (role: CoverRole) => {
    const video = frameVideo.current;
    if (!video || !video.videoWidth) {
      setFrameError(true);
      return;
    }
    setFrameBusy(true);
    setFrameError(false);
    try {
      const seconds = Math.round(video.currentTime * 10) / 10;
      const file = await frameFileFromVideo(
        video,
        role === "cover" ? "9:16" : "16:9",
        `cover-${seconds}s-${role === "cover" ? "portrait" : "landscape"}.jpg`,
      );
      onCover(file, role);
      setFrameOpen(false);
    } catch {
      setFrameError(true);
    } finally {
      setFrameBusy(false);
    }
  };
  const readFileAsDataUrl = (file: File) =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ""));
      reader.onerror = () => reject(new Error("File read failed"));
      reader.readAsDataURL(file);
    });
  const composeCustomCover = async (role: CoverRole) => {
    if (!frameUrl) {
      setFrameError(true);
      return;
    }
    setFrameBusy(true);
    setFrameError(false);
    try {
      const targetSec = frameVideo.current ? frameVideo.current.currentTime : scrubSec;
      const frame = await extractVideoFrameAtTime(frameUrl, targetSec);
      const hasWatermark = Boolean(wmText.trim() || wmLogoDataUrl || wmQrDataUrl);
      const result = await composeCoverImage(frame.dataUrl, {
        aspectRatio: composeAspect,
        tier: "1K",
        titleOverlay:
          coverTitle.trim() || coverSubtitle.trim()
            ? {
                title: coverTitle.trim() || draft.title,
                subtitle: coverSubtitle.trim() || undefined,
                style: coverStyle,
              }
            : undefined,
        watermark: hasWatermark
          ? {
              text: wmText.trim() || undefined,
              logoDataUrl: wmLogoDataUrl || undefined,
              qrDataUrl: wmQrDataUrl || undefined,
              position: wmPosition,
              opacity: wmOpacity,
            }
          : undefined,
      });
      const blob = await (await fetch(result.dataUrl)).blob();
      const ratioTag = composeAspect.replace(":", "x");
      const file = new File([blob], `cover-composed-${ratioTag}-${role}.jpg`, { type: result.mimeType });
      onCover(file, role);
      setFrameOpen(false);
    } catch {
      setFrameError(true);
    } finally {
      setFrameBusy(false);
    }
  };
  const solvedComposeSize = solveCoverPixelSize(composeAspect, "1K");
  return (
    <div className="pp-draft-options">
      <details className="pp-panel pp-settings-panel">
        <summary>{t("wsDetails")}</summary>
        <div className="pp-details-fields">
          {draft.contentType === "article" && (
            <>
              <label className="pp-field">
                {t("wsArticleFormat")}
                <select
                  data-field="format"
                  value={draft.format ?? "markdown"}
                  disabled={busy}
                  onChange={(event) => onFormat(event.target.value as "html" | "markdown")}>
                  <option value="markdown">Markdown</option>
                  <option value="html">HTML</option>
                </select>
              </label>
              <label className="pp-field">
                {t("ppArticleAuthor")}
                <input
                  data-field="author"
                  value={draft.author ?? ""}
                  onChange={(event) => onChange({ author: event.target.value })}
                />
              </label>
            </>
          )}
          {["article", "video"].includes(draft.contentType) && (
            <>
              <label className="pp-field">
                {t("wsSummary")}
                <textarea
                  data-field="description"
                  rows={3}
                  value={draft.description ?? ""}
                  onChange={(event) => onChange({ description: event.target.value })}
                />
              </label>
              <label className="pp-field">
                {t("wsCategory")}
                <input
                  data-field="category"
                  value={draft.category ?? ""}
                  onChange={(event) => onChange({ category: event.target.value })}
                />
              </label>
              <label className="pp-check-label">
                <input
                  type="checkbox"
                  data-field="original"
                  checked={draft.original ?? true}
                  onChange={(event) => onChange({ original: event.target.checked })}
                />
                {t("wsOriginal")}
              </label>
            </>
          )}
          {draft.contentType === "article" && (
            <label className="pp-check-label">
              <input
                type="checkbox"
                checked={draft.allowComment ?? true}
                onChange={(event) => onChange({ allowComment: event.target.checked })}
              />
              {t("wsAllowComments")}
            </label>
          )}
          {draft.contentType === "video" && (
            <label className="pp-field">
              {t("wsCollection")}
              <input
                value={draft.collectionId ?? ""}
                onChange={(event) => onChange({ collectionId: event.target.value })}
              />
            </label>
          )}
          {draft.contentType !== "dynamic" && (
            <div className="pp-cover-grid">
              {(["cover", ...(draft.contentType === "video" ? ["horizontalCover"] : [])] as CoverRole[]).map((role) => (
                <div
                  key={role}
                  className="pp-cover-slot"
                  data-cover-drop={role}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => {
                    event.preventDefault();
                    const file = [...event.dataTransfer.files].find((item) => item.type.startsWith("image/"));
                    if (file) onCover(file, role);
                  }}>
                  <label className="pp-field">
                    {t(role === "cover" ? "wsCover" : "wsCoverLandscape")}
                    <input
                      data-cover-role={role}
                      type="file"
                      accept="image/*"
                      disabled={busy}
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) onCover(file, role);
                        event.target.value = "";
                      }}
                    />
                  </label>
                  <small className="pp-muted">{t("wsCoverDropHint")}</small>
                  {draft[role] && (
                    <>
                      <img src={urls[draft[role]!.url]} alt={draft[role]!.name} />
                      <button type="button" onClick={() => onChange({ [role]: undefined })}>
                        {t("ppClear")}
                      </button>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
          {draft.contentType === "video" && (
            <div className="pp-platform-cover-note">
              <strong>{t("wsPlatformCoverAuto")}</strong>
              <p className="pp-muted">{t("wsPlatformCoverAutoHint")}</p>
              <p className="pp-muted">
                {draft.cover && draft.horizontalCover
                  ? t("wsPlatformCoverAutoStatus", String(draft.platforms.length))
                  : t("wsPlatformCoverAutoMissing")}
              </p>
            </div>
          )}
          {draft.contentType === "video" && videoFile && (
            <div className="pp-cover-frame-entry">
              <button
                type="button"
                data-action="cover-from-video"
                disabled={busy}
                onClick={() => {
                  setFrameError(false);
                  setFrameOpen(true);
                }}>
                <ImagePlus size={14} />
                {t("wsCoverFromVideo")}
              </button>
              <small className="pp-muted">{t("wsCoverFrameShortHint")}</small>
            </div>
          )}
          {draft.sourceFile && <p className="pp-muted">{t("wsImportSource", draft.sourceFile.name)}</p>}
        </div>
      </details>
      <details className="pp-panel pp-settings-panel" open={scheduled || undefined}>
        <summary>{t("wsScheduleHeading")}</summary>
        <p>{t("wsScheduleHelp")}</p>
        <p className="pp-muted">{t("wsScheduleSupport", nativeScheduleLabels.join(" / "))}</p>
        {schedulable && (
          <label className="pp-field">
            {t("ppSchedule")}
            <input
              data-field="scheduledPublishTime"
              type="datetime-local"
              value={localDateTime(draft.scheduledPublishTime)}
              onChange={(event) =>
                onChange({
                  scheduledPublishTime: event.target.value ? new Date(event.target.value).getTime() : undefined,
                })
              }
            />
          </label>
        )}
        <p className="pp-muted">{t("wsScheduleZone", Intl.DateTimeFormat().resolvedOptions().timeZone)}</p>
        {scheduled && (
          <p className={unsupported ? "pp-check-error" : "pp-notice"}>
            {t(unsupported ? "wsScheduleUnavailable" : "wsScheduleNeedsConfirmation")}
          </p>
        )}
        <p className="pp-muted">{t("wsSchedulePlatformAccepted")}</p>
        <strong className="pp-muted">{t("wsSchedulingNotCloud")}</strong>
      </details>
      {frameOpen && (
        <dialog
          className="pp-dialog pp-cover-dialog"
          aria-label={t("wsCoverFrameTitle")}
          ref={bindFrameDialog}
          onCancel={() => setFrameOpen(false)}>
          <div className="pp-dialog-head">
            <h2>{t("wsCoverFrameTitle")}</h2>
            <button type="button" aria-label={t("wsClose")} onClick={() => frameDialog.current?.close()}>
              ×
            </button>
          </div>
          <div className="pp-dialog-body">
            {frameOpen && frameUrl && (
              // biome-ignore lint/a11y/useMediaCaption: The source video is a local draft without a caption track.
              <video
                key={frameUrl}
                ref={frameVideo}
                src={frameUrl}
                controls
                playsInline
                preload="auto"
                data-cover-video
                onLoadedMetadata={(event) => {
                  const dur = event.currentTarget.duration;
                  if (Number.isFinite(dur) && dur > 0) setVideoDuration(dur);
                }}
                onTimeUpdate={(event) => {
                  setScrubSec(event.currentTarget.currentTime);
                }}
              />
            )}
            {videoDuration > 0 && (
              <div className="pp-cover-scrubber">
                <label className="pp-field">
                  <span>
                    {isEn
                      ? `Frame Scrubber · ${formatScrubTimestamp(scrubSec)} / ${formatScrubTimestamp(videoDuration)}`
                      : `精细选帧 · ${formatScrubTimestamp(scrubSec)} / ${formatScrubTimestamp(videoDuration)}`}
                  </span>
                  <input
                    type="range"
                    data-field="cover-frame-scrubber"
                    min={0}
                    max={videoDuration}
                    step={0.1}
                    value={Math.min(scrubSec, videoDuration)}
                    onChange={(event) => {
                      const nextSec = Number(event.target.value);
                      setScrubSec(nextSec);
                      if (frameVideo.current) frameVideo.current.currentTime = nextSec;
                    }}
                  />
                </label>
              </div>
            )}
            <p className="pp-muted">{t("wsCoverFrameHint")}</p>
            <div className="pp-cover-compose">
              <label className="pp-field">
                {t("wsCoverComposeTitle")}
                <input
                  data-field="cover-title"
                  value={coverTitle}
                  maxLength={40}
                  onChange={(event) => {
                    coverTitleTouched.current = true;
                    setCoverTitle(event.target.value);
                  }}
                />
              </label>
              <fieldset className="pp-cover-styles" aria-label={t("wsCoverStyle")}>
                {(["impact", "banner", "minimal"] as const).map((style) => (
                  <button
                    type="button"
                    key={style}
                    data-cover-style={style}
                    aria-pressed={coverStyle === style}
                    onClick={() => setCoverStyle(style)}>
                    {t(
                      style === "impact"
                        ? "wsCoverStyleImpact"
                        : style === "banner"
                          ? "wsCoverStyleBanner"
                          : "wsCoverStyleMinimal",
                    )}
                  </button>
                ))}
              </fieldset>
              <p className="pp-muted">{t("wsCoverComposeHint")}</p>
              <div className="pp-cover-raw">
                <span>{t("wsCoverUseRaw")}</span>
                <button
                  type="button"
                  data-action="set-horizontal-cover"
                  disabled={frameBusy}
                  onClick={() => void useFrame("horizontalCover")}>
                  {t("wsCoverRawHorizontal")}
                </button>
                <button
                  type="button"
                  data-action="set-vertical-cover"
                  disabled={frameBusy}
                  onClick={() => void useFrame("cover")}>
                  {t("wsCoverRawVertical")}
                </button>
              </div>
              <details className="pp-cover-studio-drawer" data-cover-studio-advanced>
                <summary>
                  <SlidersHorizontal size={13} aria-hidden="true" />
                  <span>
                    {isEn
                      ? "Custom Aspect Ratio & Brand Watermark (Local)"
                      : "自定义比例与品牌水印 / 二维码叠加（本机合成）"}
                  </span>
                </summary>
                <div className="pp-cover-watermark-grid">
                  <label className="pp-field">
                    <span>
                      {isEn
                        ? `Aspect Ratio (${solvedComposeSize.width}×${solvedComposeSize.height})`
                        : `输出比例（${solvedComposeSize.width}×${solvedComposeSize.height}）`}
                    </span>
                    <select
                      data-field="cover-aspect-ratio"
                      value={composeAspect}
                      onChange={(event) => setComposeAspect(event.target.value as CoverAspectRatio)}>
                      <option value="16:9">16:9 ({isEn ? "Landscape" : "横版"})</option>
                      <option value="9:16">9:16 ({isEn ? "Shorts / Reels" : "竖版全屏"})</option>
                      <option value="3:4">3:4 ({isEn ? "Feed Portrait" : "小红书 / 抖音竖图"})</option>
                      <option value="1:1">1:1 ({isEn ? "Square" : "方图"})</option>
                    </select>
                  </label>
                  <label className="pp-field">
                    <span>{isEn ? "Subtitle (Optional)" : "副标题（选填）"}</span>
                    <input
                      type="text"
                      data-field="cover-subtitle"
                      maxLength={40}
                      value={coverSubtitle}
                      onChange={(event) => setCoverSubtitle(event.target.value)}
                      placeholder={isEn ? "Short takeaway line" : "一句补充亮点"}
                    />
                  </label>
                  <label className="pp-field">
                    <span>{isEn ? "Watermark Text (Optional)" : "品牌文字角标（选填）"}</span>
                    <input
                      type="text"
                      data-field="cover-watermark-text"
                      maxLength={32}
                      value={wmText}
                      onChange={(event) => setWmText(event.target.value)}
                      placeholder={isEn ? "@YourBrand" : "例如：@品牌名"}
                    />
                  </label>
                  <label className="pp-field">
                    <span>{isEn ? "Corner Position" : "水印角落"}</span>
                    <select
                      data-field="cover-watermark-position"
                      value={wmPosition}
                      onChange={(event) => setWmPosition(event.target.value as CoverWatermarkPosition)}>
                      <option value="br">{isEn ? "Bottom Right" : "右下角"}</option>
                      <option value="bl">{isEn ? "Bottom Left" : "左下角"}</option>
                      <option value="tr">{isEn ? "Top Right" : "右上角"}</option>
                      <option value="tl">{isEn ? "Top Left" : "左上角"}</option>
                    </select>
                  </label>
                  <label className="pp-field">
                    <span>{isEn ? "Brand Logo Image (Optional)" : "上传品牌 Logo（选填）"}</span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (!file) {
                          setWmLogoDataUrl("");
                          return;
                        }
                        void readFileAsDataUrl(file)
                          .then(setWmLogoDataUrl)
                          .catch(() => setWmLogoDataUrl(""));
                      }}
                    />
                  </label>
                  <label className="pp-field">
                    <span>{isEn ? "QR Code Image (Optional)" : "上传二维码图片（选填）"}</span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (!file) {
                          setWmQrDataUrl("");
                          return;
                        }
                        void readFileAsDataUrl(file)
                          .then(setWmQrDataUrl)
                          .catch(() => setWmQrDataUrl(""));
                      }}
                    />
                  </label>
                  <label className="pp-field">
                    <span>
                      {isEn
                        ? `Watermark Opacity (${Math.round(wmOpacity * 100)}%)`
                        : `水印透明度（${Math.round(wmOpacity * 100)}%）`}
                    </span>
                    <input
                      type="range"
                      min={0.3}
                      max={1}
                      step={0.05}
                      value={wmOpacity}
                      onChange={(event) => setWmOpacity(Number(event.target.value))}
                    />
                  </label>
                </div>
                <div className="pp-cover-raw" style={{ marginTop: 8 }}>
                  <button
                    type="button"
                    data-action="compose-custom-vertical"
                    disabled={frameBusy}
                    onClick={() => void composeCustomCover("cover")}>
                    {isEn ? "Apply as Portrait Cover" : "合成并设为竖版封面"}
                  </button>
                  <button
                    type="button"
                    data-action="compose-custom-horizontal"
                    disabled={frameBusy}
                    onClick={() => void composeCustomCover("horizontalCover")}>
                    {isEn ? "Apply as Landscape Cover" : "合成并设为横版封面"}
                  </button>
                </div>
              </details>
            </div>
            {frameError && <p className="pp-check-error">{t("wsCoverFrameFailed")}</p>}
          </div>
          <div className="pp-dialog-foot">
            <button type="button" onClick={() => frameDialog.current?.close()}>
              {t("wsClose")}
            </button>
            <button
              type="button"
              data-action="generate-vertical-cover"
              disabled={frameBusy}
              onClick={() => void generateCover("cover")}>
              {t("wsCoverGenerateVertical")}
            </button>
            <button
              type="button"
              className="pp-primary"
              data-action="generate-horizontal-cover"
              disabled={frameBusy}
              onClick={() => generateCover("horizontalCover")}>
              {t("wsCoverGenerateHorizontal")}
            </button>
          </div>
        </dialog>
      )}
    </div>
  );
}
