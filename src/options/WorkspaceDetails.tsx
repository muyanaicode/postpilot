import { ImagePlus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { readMedia } from "~drafts/storage";
import type { Draft } from "~drafts/types";
import { type CoverStyle, coverFileFromVideo, shortenCoverTitle } from "~postpilot/cover-design";
import { t } from "~postpilot/i18n";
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
  const [frameOpen, setFrameOpen] = useState(false);
  const [frameUrl, setFrameUrl] = useState<string | null>(null);
  const [coverTitle, setCoverTitle] = useState("");
  const [coverStyle, setCoverStyle] = useState<CoverStyle>("impact");
  const coverTitleTouched = useRef(false);
  const [frameBusy, setFrameBusy] = useState(false);
  const [frameError, setFrameError] = useState(false);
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
              />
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
