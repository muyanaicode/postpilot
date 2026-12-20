import { initDB } from "~drafts/storage";
import type { Draft } from "~drafts/types";
import { uiError } from "~postpilot/i18n";
import {
  type PublicationReference,
  type PublicationState,
  type PublicationTarget,
  type PublicationTask,
  canConfirmPlatformDraft,
  isConfirmed,
  publicationId,
  publicationState,
  publicationUrl,
} from "../../agent/core/publication";

export type { PublicationReference, PublicationState, PublicationTarget, PublicationTask };
export { publicationId, publicationState };
export const PUBLICATIONS_CHANNEL = "postpilot.publications";

function notify(task: PublicationTask) {
  try {
    const channel = new BroadcastChannel(PUBLICATIONS_CHANNEL);
    channel.postMessage({ draftId: task.draftId, taskId: task.id });
    channel.close();
  } catch (error) {
    console.error("PostPilot publication notification failed", error instanceof Error ? error.name : "Error");
  }
}

function writeSummary(store: IDBObjectStore, task: PublicationTask) {
  const read = store.get(task.draftId);
  read.onsuccess = () => {
    const draft = read.result as Draft | undefined;
    if (!draft || (draft.publicationVersion ?? -1) > task.draftVersion) return;
    const state = publicationState(task.targets);
    const status =
      draft.version !== task.draftVersion
        ? "draft"
        : state === "confirmed_published"
          ? "published"
          : state === "confirmed_draft"
            ? "draft"
            : state === "queued" || state === "running"
              ? "publishing"
              : state;
    store.put({
      ...draft,
      status: draft.status === "archived" ? "archived" : status,
      publicationVersion: task.draftVersion,
      publishedAt: state === "confirmed_published" ? task.updatedAt : undefined,
      publishResults: task.targets.map((target) => ({
        taskId: task.id,
        targetId: target.id,
        platform: target.platform,
        status: target.state,
        message: target.message,
        url: target.evidence?.url,
        evidence: target.evidence?.source,
        timestamp: target.updatedAt,
      })),
    } satisfies Draft);
  };
}

export async function listPublications(draftId?: string): Promise<PublicationTask[]> {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const store = db.transaction("publications").objectStore("publications");
    const read = draftId ? store.index("draftId").getAll(draftId) : store.getAll();
    read.onsuccess = () => resolve((read.result as PublicationTask[]).sort((a, b) => b.createdAt - a.createdAt));
    read.onerror = () => reject(read.error);
  });
}

export async function getPublication(id: string): Promise<PublicationTask | undefined> {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const read = db.transaction("publications").objectStore("publications").get(id);
    read.onsuccess = () => resolve(read.result);
    read.onerror = () => reject(read.error);
  });
}

export async function claimPublication(
  reference: PublicationReference,
  targets: { id: string; platform: string; url?: string }[],
  autoPublish: boolean,
): Promise<{ task: PublicationTask; created: boolean }> {
  if (
    typeof reference.id !== "string" ||
    typeof reference.draftId !== "string" ||
    !Number.isSafeInteger(reference.draftVersion) ||
    reference.draftVersion < 0 ||
    reference.id !== publicationId(reference.draftId, reference.draftVersion) ||
    !targets.length ||
    new Set(targets.map((target) => target.id)).size !== targets.length
  )
    throw uiError("wsPublicationInvalid");
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["publications", "drafts"], "readwrite", { durability: "strict" });
    const tasks = tx.objectStore("publications");
    const read = tasks.get(reference.id);
    let result: { task: PublicationTask; created: boolean };
    let error: Error | null = null;
    read.onsuccess = () => {
      const existing = read.result as PublicationTask | undefined;
      const saved = tx.objectStore("drafts").get(reference.draftId);
      saved.onsuccess = () => {
        const draft = saved.result as Draft | undefined;
        if (!draft || draft.version !== reference.draftVersion) {
          error = uiError("wsDraftChanged");
          tx.abort();
          return;
        }
        if (existing) {
          // Tasks created before commit tokens existed get one lazily. They are
          // already claimed; this only restores the auto-publish guard.
          const migrated = existing.commitToken ? existing : { ...existing, commitToken: crypto.randomUUID() };
          if (migrated !== existing) tasks.put(migrated);
          result = { task: migrated, created: false };
          return;
        }
        const now = Date.now();
        const task: PublicationTask = {
          ...reference,
          title: draft.title,
          autoPublish,
          commitToken: crypto.randomUUID(),
          createdAt: now,
          updatedAt: now,
          targets: targets.map((target) => ({
            ...target,
            url: publicationUrl(target.url),
            state: "queued",
            attempts: 0,
            updatedAt: now,
          })),
        };
        tasks.add(task);
        writeSummary(tx.objectStore("drafts"), task);
        result = { task, created: true };
      };
    };
    tx.oncomplete = () => {
      if (result.created) notify(result.task);
      resolve(result);
    };
    tx.onabort = tx.onerror = () => reject(error ?? tx.error ?? uiError("wsPublicationSaveFailed"));
  });
}

/**
 * Local API/MCP deliveries have no editor draft. They still get a durable task
 * so every target has the same queued/running/needs_review lifecycle and can
 * be queried by task id.
 */
export async function claimBridgePublication(
  reference: PublicationReference,
  targets: { id: string; platform: string; url?: string }[],
  autoPublish: boolean,
): Promise<{ task: PublicationTask; created: boolean }> {
  if (
    !reference.bridge ||
    !reference.draftId.startsWith("bridge:") ||
    reference.draftVersion !== 0 ||
    typeof reference.id !== "string" ||
    reference.id !== publicationId(reference.draftId, reference.draftVersion) ||
    !targets.length ||
    new Set(targets.map((target) => target.id)).size !== targets.length
  )
    throw uiError("wsPublicationInvalid");
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("publications", "readwrite", { durability: "strict" });
    const tasks = tx.objectStore("publications");
    const read = tasks.get(reference.id);
    let result: { task: PublicationTask; created: boolean };
    read.onsuccess = () => {
      const existing = read.result as PublicationTask | undefined;
      if (existing) {
        result = { task: existing, created: false };
        return;
      }
      const now = Date.now();
      const task: PublicationTask = {
        id: reference.id,
        draftId: reference.draftId,
        draftVersion: 0,
        title: reference.title || "PostPilot API delivery",
        autoPublish,
        commitToken: crypto.randomUUID(),
        createdAt: now,
        updatedAt: now,
        targets: targets.map((target) => ({
          ...target,
          url: publicationUrl(target.url),
          state: "queued",
          attempts: 0,
          updatedAt: now,
        })),
      };
      tasks.add(task);
      result = { task, created: true };
    };
    tx.oncomplete = () => {
      if (result.created) notify(result.task);
      resolve(result);
    };
    tx.onabort = tx.onerror = () => reject(tx.error ?? uiError("wsPublicationSaveFailed"));
  });
}

async function changeTarget(
  id: string,
  targetId: string,
  change: (target: PublicationTarget) => PublicationTarget | null,
): Promise<boolean> {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["publications", "drafts"], "readwrite", { durability: "strict" });
    const store = tx.objectStore("publications");
    const read = store.get(id);
    let changed: PublicationTask | undefined;
    read.onsuccess = () => {
      const task = read.result as PublicationTask | undefined;
      const target = task?.targets.find((item) => item.id === targetId);
      if (!task || !target) return;
      const next = change(target);
      if (!next) return;
      changed = {
        ...task,
        updatedAt: Date.now(),
        targets: task.targets.map((item) => (item.id === targetId ? next : item)),
      };
      store.put(changed);
      writeSummary(tx.objectStore("drafts"), changed);
    };
    tx.oncomplete = () => {
      if (changed) notify(changed);
      resolve(Boolean(changed));
    };
    tx.onabort = tx.onerror = () => reject(tx.error ?? uiError("wsPublicationSaveFailed"));
  });
}

export function startPublicationTarget(id: string, targetId: string, retryFailed = false): Promise<boolean> {
  return changeTarget(id, targetId, (target) =>
    target.state === "queued" || (retryFailed && target.state === "failed")
      ? { ...target, state: "running", attempts: target.attempts + 1, message: undefined, updatedAt: Date.now() }
      : null,
  );
}

export function recordPublicationTarget(
  id: string,
  targetId: string,
  state: "needs_review" | "failed",
  message: string,
  tabId?: number,
  reason?: string,
): Promise<boolean> {
  return changeTarget(id, targetId, (target) =>
    target.state !== "running"
      ? null
      : {
          ...target,
          state,
          message,
          ...(reason ? { reason } : {}),
          ...(tabId === undefined ? {} : { tabId }),
          updatedAt: Date.now(),
        },
  );
}

/**
 * Records the adapter's own publish outcome. A positive signal may promote the
 * target without a URL; without a positive signal it must stay in review, even
 * when auto-publish was requested.
 */
export function recordPublicationAutoResult(
  id: string,
  targetId: string,
  published: boolean,
  message?: string,
  url?: string,
  reason?: string,
  tabId?: number,
  firstComment?: { status?: PublicationTarget["firstCommentStatus"]; reason?: string },
): Promise<boolean> {
  return changeTarget(id, targetId, (target) => {
    if (target.state !== "running") return null;
    if (published) {
      return {
        ...target,
        state: "confirmed_published",
        message: undefined,
        ...(reason ? { reason } : {}),
        ...(tabId === undefined ? {} : { tabId }),
        ...(firstComment?.status ? { firstCommentStatus: firstComment.status } : {}),
        ...(firstComment?.reason ? { firstCommentReason: firstComment.reason } : {}),
        evidence: { source: "extension", url: publicationUrl(url), timestamp: Date.now() },
        updatedAt: Date.now(),
      };
    }
    return {
      ...target,
      state: "needs_review",
      message,
      ...(reason ? { reason } : {}),
      ...(tabId === undefined ? {} : { tabId }),
      ...(firstComment?.status ? { firstCommentStatus: firstComment.status } : {}),
      ...(firstComment?.reason ? { firstCommentReason: firstComment.reason } : {}),
      updatedAt: Date.now(),
    };
  });
}

export function confirmPublicationTarget(
  id: string,
  targetId: string,
  state: "confirmed_draft" | "confirmed_published",
  url?: string,
): Promise<boolean> {
  const safeUrl = publicationUrl(url);
  if (state === "confirmed_published" && !safeUrl) return Promise.reject(uiError("wsPublicationUrlRequired"));
  return changeTarget(id, targetId, (target) =>
    (state === "confirmed_draft" && !canConfirmPlatformDraft(target.platform)) ||
    (target.state !== "needs_review" && !isConfirmed(target.state))
      ? null
      : {
          ...target,
          state,
          message: undefined,
          evidence: { source: "user", url: safeUrl, timestamp: Date.now() },
          updatedAt: Date.now(),
        },
  );
}

export async function failQueuedPublication(id: string, message: string): Promise<void> {
  const task = await getPublication(id);
  for (const target of task?.targets ?? []) {
    await changeTarget(id, target.id, (current) =>
      current.state === "queued" ? { ...current, state: "failed", message, updatedAt: Date.now() } : null,
    );
  }
}

export async function recoverInterruptedPublications(before: number): Promise<void> {
  for (const task of await listPublications()) {
    if (task.createdAt >= before) continue;
    await failQueuedPublication(task.id, "wsPublicationNotStarted");
    for (const target of task.targets) {
      if (target.state !== "running") continue;
      await recordPublicationTarget(task.id, target.id, "needs_review", "wsPublicationInterrupted", target.tabId);
    }
  }
}

function isTaskInFlight(task: PublicationTask): boolean {
  return task.targets.some((target) => target.state === "queued" || target.state === "running");
}

function notifyCleared(draftId?: string): void {
  try {
    const channel = new BroadcastChannel(PUBLICATIONS_CHANNEL);
    channel.postMessage({ draftId: draftId ?? "*", cleared: true });
    channel.close();
  } catch (error) {
    console.error("PostPilot publication clear notification failed", error instanceof Error ? error.name : "Error");
  }
}

export async function deletePublication(id: string): Promise<boolean> {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("publications", "readwrite", { durability: "strict" });
    const store = tx.objectStore("publications");
    const read = store.get(id);
    let removedTask: PublicationTask | undefined;
    read.onsuccess = () => {
      const task = read.result as PublicationTask | undefined;
      if (!task || isTaskInFlight(task)) return;
      store.delete(id);
      removedTask = task;
    };
    tx.oncomplete = () => {
      if (removedTask) notify(removedTask);
      resolve(Boolean(removedTask));
    };
    tx.onabort = tx.onerror = () => reject(tx.error ?? uiError("wsPublicationSaveFailed"));
  });
}

export async function clearPublications(draftId?: string): Promise<number> {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("publications", "readwrite", { durability: "strict" });
    const store = tx.objectStore("publications");
    const read = draftId ? store.index("draftId").getAll(draftId) : store.getAll();
    let deleted = 0;
    read.onsuccess = () => {
      const items = (read.result as PublicationTask[]) ?? [];
      for (const task of items) {
        if (isTaskInFlight(task)) continue;
        store.delete(task.id);
        deleted += 1;
      }
    };
    tx.oncomplete = () => {
      if (deleted > 0) notifyCleared(draftId);
      resolve(deleted);
    };
    tx.onabort = tx.onerror = () => reject(tx.error ?? uiError("wsPublicationSaveFailed"));
  });
}
