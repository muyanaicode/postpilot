// Draft Manager — Auto-save, Version History, Crash Recovery

import {
  clearRecovery,
  deleteDraft,
  getDraft,
  getRecovery,
  getVersions,
  listDrafts,
  saveDraft,
  saveRecovery,
  saveVersion,
} from "./storage";
import type { Draft, DraftVersion, RecoveryState } from "./types";

const AUTOSAVE_DELAY = 500; // ms
const MAX_VERSIONS = 50;

let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
let currentDraft: Draft | null = null;

function generateId(): string {
  return crypto.randomUUID();
}

export async function createDraft(
  title: string,
  content: string,
  contentType: "dynamic" | "article" | "video" | "podcast" = "dynamic",
  platforms: string[] = [],
): Promise<Draft> {
  const now = Date.now();
  const draft: Draft = {
    id: generateId(),
    title,
    content,
    contentType,
    platforms,
    variants: {},
    status: "draft",
    createdAt: now,
    updatedAt: now,
    version: 1,
    autoSave: true,
  };
  await saveDraft(draft);
  currentDraft = draft;
  return draft;
}

export async function updateDraft(id: string, updates: Partial<Draft>, changeSummary?: string): Promise<Draft> {
  const draft = await getDraft(id);
  if (!draft) throw new Error(`Draft not found: ${id}`);

  const oldContent = draft.content;
  const oldTitle = draft.title;
  Object.assign(draft, updates, { updatedAt: Date.now() });

  // Save version if content changed
  if (
    (updates.content !== undefined && updates.content !== oldContent) ||
    (updates.title !== undefined && updates.title !== oldTitle)
  ) {
    const versions = await getVersions(id);
    if (versions.length >= MAX_VERSIONS) {
      // Keep only latest MAX_VERSIONS - 1
    }
    await saveVersion({
      draftId: id,
      version: draft.version,
      title: draft.title,
      content: draft.content,
      tags: draft.tags,
      variants: draft.variants,
      createdAt: Date.now(),
      changeSummary: changeSummary || "Auto-save",
    });
    draft.version++;
  }

  await saveDraft(draft);
  currentDraft = draft;

  // Save recovery state
  await saveRecovery({
    id: "last-edit",
    draftId: id,
    content: draft.content,
    cursor: 0,
    timestamp: Date.now(),
  });

  return draft;
}

export function scheduleAutoSave(id: string, updates: Partial<Draft>, changeSummary?: string): void {
  if (autoSaveTimer) clearTimeout(autoSaveTimer);
  autoSaveTimer = setTimeout(() => {
    updateDraft(id, updates, changeSummary).catch(console.error);
  }, AUTOSAVE_DELAY);
}

export async function getDraftById(id: string): Promise<Draft | undefined> {
  return getDraft(id);
}

export async function getAllDrafts(status?: string): Promise<Draft[]> {
  return listDrafts(status);
}

export async function removeDraft(id: string): Promise<void> {
  await deleteDraft(id);
  if (currentDraft?.id === id) currentDraft = null;
}

export async function getDraftVersions(id: string): Promise<DraftVersion[]> {
  return getVersions(id);
}

export async function restoreVersion(draftId: string, version: number): Promise<Draft> {
  const versions = await getVersions(draftId);
  const v = versions.find((ver) => ver.version === version);
  if (!v) throw new Error(`Version ${version} not found for draft ${draftId}`);
  return updateDraft(
    draftId,
    {
      title: v.title,
      content: v.content,
      tags: v.tags,
      variants: v.variants,
    },
    `Restored from version ${version}`,
  );
}

export async function checkRecovery(): Promise<RecoveryState | undefined> {
  return getRecovery();
}

export async function clearRecoveryState(): Promise<void> {
  await clearRecovery();
}

export function getCurrentDraft(): Draft | null {
  return currentDraft;
}

export async function archiveOldDrafts(daysOld = 30): Promise<number> {
  const drafts = await listDrafts();
  const cutoff = Date.now() - daysOld * 24 * 60 * 60 * 1000;
  let archived = 0;
  for (const draft of drafts) {
    if (draft.status !== "archived" && draft.updatedAt < cutoff) {
      await updateDraft(draft.id, { status: "archived" }, "Auto-archived (30 days inactive)");
      archived++;
    }
  }
  return archived;
}

// Export for Agent layer
export async function listDraftsForAgent(): Promise<Draft[]> {
  return listDrafts();
}

export async function getDraftForAgent(id: string): Promise<Draft | undefined> {
  return getDraft(id);
}
