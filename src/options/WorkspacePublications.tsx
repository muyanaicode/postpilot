import { useEffect, useState } from "react";
import { errorMessage, getLocale, t, uiError } from "~postpilot/i18n";
import {
  PUBLICATIONS_CHANNEL,
  type PublicationTask,
  clearPublications,
  confirmPublicationTarget,
  deletePublication,
  listPublications,
  publicationState,
} from "~publications/storage";
import { canConfirmPlatformDraft } from "../../agent/core/publication";

export default function WorkspacePublications({
  draftId,
  currentVersion,
  names,
  compact = false,
}: {
  draftId?: string;
  currentVersion?: number;
  names: Record<string, string>;
  compact?: boolean;
}) {
  const [tasks, setTasks] = useState<PublicationTask[]>([]);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let active = true;
    const refresh = () => {
      listPublications(draftId)
        .then((value) => {
          if (active) setTasks(value);
        })
        .catch((cause) => {
          console.error("PostPilot publication history read failed", cause instanceof Error ? cause.name : "Error");
          if (active) setError(cause);
        });
    };
    const channel = new BroadcastChannel(PUBLICATIONS_CHANNEL);
    channel.onmessage = (event) => {
      if (!draftId || event.data?.draftId === draftId || event.data?.draftId === "*") refresh();
    };
    window.addEventListener("focus", refresh);
    refresh();
    return () => {
      active = false;
      channel.close();
      window.removeEventListener("focus", refresh);
    };
  }, [draftId]);
  async function confirm(taskId: string, targetId: string, published: boolean) {
    if (!window.confirm(t("wsPublicationManualConfirm"))) return;
    const url = window.prompt(t(published ? "wsPublicationPublishedUrl" : "wsPublicationDraftUrl"), "");
    if (url === null) return;
    try {
      const changed = await confirmPublicationTarget(
        taskId,
        targetId,
        published ? "confirmed_published" : "confirmed_draft",
        url.trim(),
      );
      if (!changed) throw uiError("wsPublicationChanged");
      setError(null);
    } catch (cause) {
      console.error("PostPilot publication confirmation failed", cause instanceof Error ? cause.name : "Error");
      setError(cause);
    }
  }
  async function openAll(task: PublicationTask) {
    const urls = [
      ...new Set(
        task.targets.map((target) => target.evidence?.url || target.url).filter((url): url is string => Boolean(url)),
      ),
    ];
    for (const [index, url] of urls.entries()) {
      await chrome.tabs.create({ url, active: index === 0 });
    }
  }
  const isFinishedTask = (task: PublicationTask) =>
    !task.targets.some((target) => target.state === "queued" || target.state === "running");
  const finishedCount = tasks.filter(isFinishedTask).length;
  async function handleDeleteTask(task: PublicationTask) {
    if (!isFinishedTask(task)) return;
    if (!window.confirm(t("wsPublicationDeleteConfirm"))) return;
    try {
      const removed = await deletePublication(task.id);
      if (removed) {
        setTasks((prev) => prev.filter((item) => item.id !== task.id));
        setError(null);
      }
    } catch (cause) {
      console.error("PostPilot publication delete failed", cause instanceof Error ? cause.name : "Error");
      setError(cause);
    }
  }
  async function handleClearFinished() {
    if (finishedCount === 0) return;
    if (!window.confirm(t("wsPublicationClearConfirm", finishedCount))) return;
    try {
      const deleted = await clearPublications(draftId);
      if (deleted > 0) {
        setTasks((prev) => prev.filter((item) => !isFinishedTask(item)));
        setError(null);
      }
    } catch (cause) {
      console.error("PostPilot publication clear failed", cause instanceof Error ? cause.name : "Error");
      setError(cause);
    }
  }
  if (compact && !tasks.length && !error) return null;
  return (
    <section className="pp-publications" aria-label={t("wsPublicationHistory")}>
      <div className="pp-publications-head">
        {compact ? <h2>{t("wsPublicationHistory")}</h2> : <h1>{t("wsPublicationHistory")}</h1>}
        {!compact && finishedCount > 0 && (
          <button type="button" data-action="clear-publications" onClick={() => void handleClearFinished()}>
            {t("wsPublicationClearFinished")} ({finishedCount})
          </button>
        )}
      </div>
      <p className="pp-muted">{t("wsPublicationBoundary")}</p>
      {Boolean(error) && <p role="alert">{errorMessage(error)}</p>}
      {!tasks.length && <p className="pp-muted">{t("wsPublicationEmpty")}</p>}
      {(compact ? tasks.slice(0, 1) : tasks).map((task) => {
        const openable = [
          ...new Set(
            task.targets
              .map((target) => target.evidence?.url || target.url)
              .filter((url): url is string => Boolean(url)),
          ),
        ];
        const canDelete = isFinishedTask(task);
        return (
          <article className="pp-publication-task" key={task.id} data-publication-id={task.id}>
            <header>
              <strong>{task.title || t("wsUntitled")}</strong>
              <span>{t(`wsPublicationState_${publicationState(task.targets)}`)}</span>
              {openable.length > 0 && (
                <button type="button" data-action="open-all-targets" onClick={() => void openAll(task)}>
                  {t("wsPublicationOpenAll", openable.length)}
                </button>
              )}
              {canDelete && (
                <button type="button" data-action="delete-publication" onClick={() => void handleDeleteTask(task)}>
                  {t("wsPublicationDelete")}
                </button>
              )}
            </header>
            <p className="pp-muted">
              {t("wsPublicationVersion", task.draftVersion)} · {new Date(task.createdAt).toLocaleString(getLocale())}
            </p>
            {currentVersion !== undefined && currentVersion !== task.draftVersion && (
              <p className="pp-muted">{t("wsPublicationOldVersion")}</p>
            )}
            <ul>
              {task.targets.map((target) => (
                <li key={target.id} data-publication-target={target.id} data-publication-state={target.state}>
                  <div>
                    <strong>{names[target.platform] ?? t("wsPublicationChannel")}</strong>
                    <span>{t(`wsPublicationState_${target.state}`)}</span>
                  </div>
                  {target.message && <p className="pp-muted">{t(target.message)}</p>}
                  {target.evidence && <p className="pp-muted">{t("wsPublicationUserEvidence")}</p>}
                  {(target.evidence?.url || target.url) && (
                    <a href={target.evidence?.url || target.url} target="_blank" rel="noreferrer noopener">
                      {t("wsPublicationOpenTarget")}
                    </a>
                  )}
                  {target.state === "needs_review" && (
                    <div className="pp-publication-actions">
                      {canConfirmPlatformDraft(target.platform) && (
                        <button
                          type="button"
                          data-confirm-draft={target.id}
                          onClick={() => void confirm(task.id, target.id, false)}>
                          {t("wsPublicationConfirmDraft")}
                        </button>
                      )}
                      <button
                        type="button"
                        data-confirm-published={target.id}
                        onClick={() => void confirm(task.id, target.id, true)}>
                        {t("wsPublicationConfirmPublished")}
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </article>
        );
      })}
    </section>
  );
}
