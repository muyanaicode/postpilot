// PostPilot v1.0 — Local-First Draft & Delivery Ledger Storage (chrome.storage.local + localStorage preview fallback).
import type { ContentKind, EngineMode } from "../recipes/types";

export interface ChannelOverride {
  title?: string;
  content?: string;
  tags?: string[];
  engine?: EngineMode;
  scheduledAt?: string;
}

export interface MasterDraft {
  id: string;
  title: string;
  content: string;
  tags: string[];
  kind: ContentKind;
  mediaUrl: string;
  coverUrl: string;
  selectedPlatforms: string[];
  autoPublish: boolean;
  staggerStartIso: string;
  staggerIntervalMinutes: number;
  overrides: Record<string, ChannelOverride>;
  version: number;
  updatedAt: number;
  createdAt: number;
}

export interface DeliveryTargetReceipt {
  platformId: string;
  displayName: string;
  engineUsed: EngineMode;
  recipeVersion: number;
  status: "queued" | "running" | "confirmed_published" | "saved_draft" | "login_required" | "failed";
  scheduledAt?: string;
  stepReached?: string;
  detail?: string;
  manageUrl?: string;
  updatedAt: number;
}

export interface DeliveryTask {
  id: string;
  draftId: string;
  title: string;
  autoPublish: boolean;
  createdAt: number;
  updatedAt: number;
  status: "running" | "completed" | "partial" | "failed";
  targets: DeliveryTargetReceipt[];
}

const DRAFTS_KEY = "postpilot.v1.drafts";
const TASKS_KEY = "postpilot.v1.tasks";

async function readStore<T>(key: string, fallback: T): Promise<T> {
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    const bag = await chrome.storage.local.get(key);
    return (bag[key] as T) ?? fallback;
  }
  try {
    const raw = globalThis.localStorage?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

async function writeStore(key: string, value: unknown): Promise<void> {
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    await chrome.storage.local.set({ [key]: value });
    return;
  }
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(value));
  } catch {
    // ignore preview quota errors
  }
}

export async function listDrafts(): Promise<MasterDraft[]> {
  return readStore<MasterDraft[]>(DRAFTS_KEY, []);
}

export async function getDraft(id: string): Promise<MasterDraft | null> {
  const drafts = await listDrafts();
  return drafts.find((d) => d.id === id) ?? null;
}

export async function saveDraft(
  draft: Omit<MasterDraft, "id" | "version" | "updatedAt" | "createdAt"> & { id?: string; version?: number },
): Promise<MasterDraft> {
  const drafts = await listDrafts();
  const now = Date.now();
  const id = draft.id || `draft-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const idx = drafts.findIndex((d) => d.id === id);
  if (idx >= 0) {
    const existing = drafts[idx];
    if (draft.version !== undefined && draft.version !== existing.version) {
      throw new Error("DRAFT_CONFLICT");
    }
    const updated: MasterDraft = {
      ...existing,
      ...draft,
      id,
      version: existing.version + 1,
      updatedAt: now,
    };
    drafts[idx] = updated;
    await writeStore(DRAFTS_KEY, drafts);
    return updated;
  }
  const created: MasterDraft = {
    ...draft,
    id,
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
  drafts.unshift(created);
  await writeStore(DRAFTS_KEY, drafts.slice(0, 100));
  return created;
}

export async function deleteDraft(id: string): Promise<{ deleted: boolean; id: string }> {
  const drafts = await listDrafts();
  const next = drafts.filter((d) => d.id !== id);
  await writeStore(DRAFTS_KEY, next);
  return { deleted: next.length !== drafts.length, id };
}

export async function listTasks(): Promise<DeliveryTask[]> {
  return readStore<DeliveryTask[]>(TASKS_KEY, []);
}

export async function getTask(id: string): Promise<DeliveryTask | null> {
  const tasks = await listTasks();
  return tasks.find((t) => t.id === id) ?? null;
}

export async function saveTask(task: DeliveryTask): Promise<DeliveryTask> {
  const tasks = await listTasks();
  const idx = tasks.findIndex((t) => t.id === task.id);
  if (idx >= 0) tasks[idx] = task;
  else tasks.unshift(task);
  await writeStore(TASKS_KEY, tasks.slice(0, 100));
  return task;
}
