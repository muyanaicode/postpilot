import type { ColumnDef } from "@tanstack/react-table";
import { useCallback, useEffect, useMemo, useState } from "react";
import { DataTable, type LedgerTableFeatures, toast } from "~components/ui";
import { errorMessage, getLocale, t, uiError } from "~postpilot/i18n";
import {
  PUBLICATIONS_CHANNEL,
  type PublicationState,
  type PublicationTask,
  clearPublications,
  confirmPublicationTarget,
  deletePublication,
  listPublications,
  publicationState,
} from "~publications/storage";
import { canConfirmPlatformDraft } from "../../agent/core/publication";

interface LedgerRow {
  rowId: string;
  task: PublicationTask;
  targetId: string;
  title: string;
  platform: string;
  platformName: string;
  state: PublicationState;
  message?: string;
  url?: string;
  hasUserEvidence: boolean;
  draftVersion: number;
  createdAt: number;
  canDeleteTask: boolean;
}

const isFinishedTask = (task: PublicationTask) =>
  !task.targets.some((target) => target.state === "queued" || target.state === "running");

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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [search, setSearch] = useState("");
  const [stateFilter, setStateFilter] = useState("all");
  const locale = getLocale();
  const isZh = locale.toLowerCase().startsWith("zh");

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const value = await listPublications(draftId);
      setTasks(value);
      setError(null);
    } catch (cause) {
      console.error("PostPilot publication history read failed", cause instanceof Error ? cause.name : "Error");
      setError(cause);
    } finally {
      setLoading(false);
    }
  }, [draftId]);

  useEffect(() => {
    const channel = new BroadcastChannel(PUBLICATIONS_CHANNEL);
    channel.onmessage = (event) => {
      if (!draftId || event.data?.draftId === draftId || event.data?.draftId === "*") void refresh();
    };
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    void refresh();
    return () => {
      channel.close();
      window.removeEventListener("focus", onFocus);
    };
  }, [draftId, refresh]);

  const confirm = useCallback(async (taskId: string, targetId: string, published: boolean) => {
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
      toast.success(t(published ? "wsPublicationState_confirmed_published" : "wsPublicationState_confirmed_draft"));
    } catch (cause) {
      console.error("PostPilot publication confirmation failed", cause instanceof Error ? cause.name : "Error");
      setError(cause);
    }
  }, []);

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

  const finishedCount = tasks.filter(isFinishedTask).length;

  const handleDeleteTask = useCallback(
    async (task: PublicationTask) => {
      if (!isFinishedTask(task)) return;
      if (!window.confirm(t("wsPublicationDeleteConfirm"))) return;
      try {
        const removed = await deletePublication(task.id);
        if (removed) {
          setTasks((prev) => prev.filter((item) => item.id !== task.id));
          setError(null);
          toast(isZh ? "已删除该条投递记录" : "Removed delivery record");
        }
      } catch (cause) {
        console.error("PostPilot publication delete failed", cause instanceof Error ? cause.name : "Error");
        setError(cause);
      }
    },
    [isZh],
  );

  async function handleClearFinished() {
    if (finishedCount === 0) return;
    if (!window.confirm(t("wsPublicationClearConfirm", finishedCount))) return;
    try {
      const deleted = await clearPublications(draftId);
      if (deleted > 0) {
        setTasks((prev) => prev.filter((item) => !isFinishedTask(item)));
        setError(null);
        toast(isZh ? `已清理 ${deleted} 条已完成记录` : `Cleared ${deleted} completed records`);
      }
    } catch (cause) {
      console.error("PostPilot publication clear failed", cause instanceof Error ? cause.name : "Error");
      setError(cause);
    }
  }

  const ledgerRows = useMemo<LedgerRow[]>(() => {
    const rows: LedgerRow[] = [];
    for (const task of tasks) {
      const canDeleteTask = isFinishedTask(task);
      for (const target of task.targets) {
        if (stateFilter !== "all" && target.state !== stateFilter) continue;
        rows.push({
          rowId: `${task.id}:${target.id}`,
          task,
          targetId: target.id,
          title: task.title || t("wsUntitled"),
          platform: target.platform,
          platformName: names[target.platform] ?? t("wsPublicationChannel"),
          state: target.state,
          message: target.message ? t(target.message) : undefined,
          url: target.evidence?.url || target.url,
          hasUserEvidence: Boolean(target.evidence),
          draftVersion: task.draftVersion,
          createdAt: task.createdAt,
          canDeleteTask,
        });
      }
    }
    return rows;
  }, [tasks, names, stateFilter]);

  const columns = useMemo<ColumnDef<LedgerTableFeatures, LedgerRow, any>[]>(
    () => [
      {
        accessorKey: "title",
        header: isZh ? "内容标题" : "Title",
        cell: (info) => {
          const row = info.row.original;
          return (
            <div
              ref={(node) => {
                const tr = node?.closest("tr");
                if (tr) tr.dataset.publicationId = row.task.id;
              }}>
              <strong>{row.title}</strong>
              <div className="pp-muted" style={{ marginTop: 2 }}>
                {t("wsPublicationVersion", row.draftVersion)}
                {currentVersion !== undefined && currentVersion !== row.draftVersion
                  ? ` · ${t("wsPublicationOldVersion")}`
                  : ""}
              </div>
            </div>
          );
        },
      },
      {
        accessorKey: "platformName",
        header: isZh ? "目标渠道" : "Channel",
        cell: (info) => <span>{info.getValue()}</span>,
      },
      {
        accessorKey: "state",
        header: isZh ? "投递状态" : "Status",
        cell: (info) => {
          const row = info.row.original;
          const badgeClass =
            row.state === "confirmed_published" || row.state === "confirmed_draft"
              ? "pp-pill-ok"
              : row.state === "failed"
                ? "pp-pill-error"
                : "pp-pill-warn";
          return (
            <div data-publication-target={row.targetId} data-publication-state={row.state}>
              <span className={`pp-pill-badge ${badgeClass}`}>{t(`wsPublicationState_${row.state}`)}</span>
              {row.message && (
                <p className="pp-muted" style={{ margin: "4px 0 0" }}>
                  {row.message}
                </p>
              )}
              {row.hasUserEvidence && (
                <p className="pp-muted" style={{ margin: "2px 0 0" }}>
                  {t("wsPublicationUserEvidence")}
                </p>
              )}
            </div>
          );
        },
      },
      {
        accessorKey: "createdAt",
        header: isZh ? "时间" : "Created",
        cell: (info) => <span>{new Date(Number(info.getValue())).toLocaleString(locale)}</span>,
      },
      {
        id: "actions",
        header: isZh ? "操作" : "Actions",
        enableSorting: false,
        cell: (info) => {
          const row = info.row.original;
          return (
            <div className="pp-publication-actions" style={{ marginTop: 0 }}>
              {row.url && (
                <a href={row.url} target="_blank" rel="noreferrer noopener">
                  {t("wsPublicationOpenTarget")}
                </a>
              )}
              {row.state === "needs_review" && (
                <>
                  {canConfirmPlatformDraft(row.platform) && (
                    <button
                      type="button"
                      data-confirm-draft={row.targetId}
                      onClick={() => void confirm(row.task.id, row.targetId, false)}>
                      {t("wsPublicationConfirmDraft")}
                    </button>
                  )}
                  <button
                    type="button"
                    data-confirm-published={row.targetId}
                    onClick={() => void confirm(row.task.id, row.targetId, true)}>
                    {t("wsPublicationConfirmPublished")}
                  </button>
                </>
              )}
              {row.canDeleteTask && (
                <button type="button" data-action="delete-publication" onClick={() => void handleDeleteTask(row.task)}>
                  {t("wsPublicationDelete")}
                </button>
              )}
            </div>
          );
        },
      },
    ],
    [confirm, currentVersion, handleDeleteTask, isZh, locale],
  );

  const filterOptions = useMemo(
    () => [
      { value: "all", label: isZh ? "全部" : "All" },
      { value: "needs_review", label: t("wsPublicationState_needs_review") },
      { value: "confirmed_published", label: t("wsPublicationState_confirmed_published") },
      { value: "confirmed_draft", label: t("wsPublicationState_confirmed_draft") },
      { value: "failed", label: t("wsPublicationState_failed") },
      { value: "running", label: t("wsPublicationState_running") },
      { value: "queued", label: t("wsPublicationState_queued") },
    ],
    [isZh],
  );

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
      {compact ? (
        <>
          {Boolean(error) && (
            <div role="alert" className="pp-error">
              <p>{errorMessage(error)}</p>
              <button type="button" onClick={() => void refresh()}>
                {isZh ? "重试读取" : "Retry"}
              </button>
            </div>
          )}
          {tasks.slice(0, 1).map((task) => {
            const openable = [
              ...new Set(
                task.targets
                  .map((target) => target.evidence?.url || target.url)
                  .filter((url): url is string => Boolean(url)),
              ),
            ];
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
                </header>
                <p className="pp-muted">
                  {t("wsPublicationVersion", task.draftVersion)} · {new Date(task.createdAt).toLocaleString(locale)}
                </p>
                {currentVersion !== undefined && currentVersion !== task.draftVersion && (
                  <p className="pp-muted">{t("wsPublicationOldVersion")}</p>
                )}
              </article>
            );
          })}
        </>
      ) : (
        <DataTable
          data={ledgerRows}
          columns={columns}
          searchPlaceholder={isZh ? "搜索标题、渠道或提示信息" : "Search title, channel, or notes"}
          searchValue={search}
          onSearchChange={setSearch}
          filterOptions={filterOptions}
          filterGroupLabel={isZh ? "按投递状态筛选" : "Filter by status"}
          activeFilter={stateFilter}
          onFilterChange={setStateFilter}
          loading={loading && tasks.length === 0}
          loadingText={isZh ? "正在读取投递记录…" : "Loading delivery log…"}
          errorText={error ? errorMessage(error) : undefined}
          retryLabel={isZh ? "重新加载" : "Retry"}
          onRetry={() => void refresh()}
          emptyText={t("wsPublicationEmpty")}
          filterEmptyText={isZh ? "当前筛选条件下没有投递记录。" : "No delivery records match this filter."}
          clearFiltersLabel={t("wsClearFilters")}
          onClearFilters={() => {
            setSearch("");
            setStateFilter("all");
          }}
          caption={t("wsPublicationHistory")}
        />
      )}
    </section>
  );
}
