// Draft Storage — IndexedDB (local-first, crash-resistant)

import { uiError } from "~postpilot/i18n";
import type { Draft, DraftVersion, RecoveryState } from "./types";

const DB_NAME = "postpilot-drafts";
const DB_VERSION = 3;

let db: IDBDatabase | null = null;
let opening: Promise<IDBDatabase> | null = null;

export async function initDB(): Promise<IDBDatabase> {
  if (db) return db;
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const database = (e.target as IDBOpenDBRequest).result;
      // drafts store
      if (!database.objectStoreNames.contains("drafts")) {
        const store = database.createObjectStore("drafts", { keyPath: "id" });
        store.createIndex("status", "status", { unique: false });
        store.createIndex("updatedAt", "updatedAt", { unique: false });
        store.createIndex("contentType", "contentType", { unique: false });
      }
      // versions store
      if (!database.objectStoreNames.contains("versions")) {
        const store = database.createObjectStore("versions", { keyPath: "id", autoIncrement: true });
        store.createIndex("draftId", "draftId", { unique: false });
        store.createIndex("version", "version", { unique: false });
      }
      // recovery store
      if (!database.objectStoreNames.contains("recovery")) {
        database.createObjectStore("recovery", { keyPath: "id" });
      }
      if (!database.objectStoreNames.contains("media")) {
        database.createObjectStore("media", { keyPath: "id" });
      }
      if (!database.objectStoreNames.contains("publications")) {
        const store = database.createObjectStore("publications", { keyPath: "id" });
        store.createIndex("draftId", "draftId", { unique: false });
      }
    };
    req.onsuccess = (e) => {
      db = (e.target as IDBOpenDBRequest).result;
      db.onversionchange = () => {
        db?.close();
        db = null;
        opening = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      opening = null;
      reject(req.error);
    };
    req.onblocked = () => {
      console.error("PostPilot drafts: another page is blocking the database upgrade");
    };
  });
  return opening;
}

export async function commitDraft(next: Draft, expectedVersion: number): Promise<Draft> {
  const database = await initDB();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(["drafts", "versions", "recovery"], "readwrite", { durability: "strict" });
    const drafts = tx.objectStore("drafts");
    const request = drafts.get(next.id);
    let failure: Error | null = null;
    let committed: Draft;
    request.onsuccess = () => {
      const previous = request.result as Draft | undefined;
      if ((previous?.version ?? 0) !== expectedVersion) {
        failure = uiError("wsConflict");
        tx.abort();
        return;
      }
      committed = {
        ...next,
        publishResults: previous?.publishResults,
        publishedAt: previous?.publishedAt,
        publicationVersion: previous?.publicationVersion,
        ...(previous?.publicationVersion === undefined
          ? {}
          : {
              status: next.status === "archived" ? "archived" : "draft",
            }),
        createdAt: previous?.createdAt ?? next.createdAt,
        updatedAt: Date.now(),
        version: expectedVersion + 1,
      };
      drafts.put(committed);
      tx.objectStore("versions").add({
        draftId: committed.id,
        version: committed.version,
        title: committed.title,
        content: committed.content,
        tags: committed.tags,
        variants: committed.variants,
        createdAt: committed.updatedAt,
        changeSummary: previous ? "编辑保存" : "新建草稿",
        snapshot: committed,
      } satisfies DraftVersion);
      tx.objectStore("recovery").put({
        id: "last-edit",
        draftId: committed.id,
        content: committed.content,
        cursor: 0,
        timestamp: committed.updatedAt,
        snapshot: committed,
      });
    };
    tx.oncomplete = () => resolve(committed);
    tx.onabort = () => reject(failure ?? tx.error ?? uiError("wsTransactionFailed"));
    tx.onerror = () => reject(tx.error ?? uiError("wsSaveFailed"));
  });
}

export async function storeMedia(file: File): Promise<string> {
  const database = await initDB();
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const tx = database.transaction("media", "readwrite", { durability: "strict" });
    tx.objectStore("media").put({ id, file });
    tx.oncomplete = () => resolve(`postpilot-media:${id}`);
    tx.onabort = tx.onerror = () => reject(tx.error ?? uiError("wsMediaSaveFailed"));
  });
}

export async function readMedia(url: string): Promise<Blob | undefined> {
  if (!url.startsWith("postpilot-media:")) return undefined;
  const database = await initDB();
  return new Promise((resolve, reject) => {
    const request = database.transaction("media").objectStore("media").get(url.slice("postpilot-media:".length));
    request.onsuccess = () => resolve(request.result?.file);
    request.onerror = () => reject(request.error);
  });
}

export async function saveDraft(draft: Draft): Promise<void> {
  const database = await initDB();
  return new Promise((resolve, reject) => {
    const tx = database.transaction("drafts", "readwrite");
    const store = tx.objectStore("drafts");
    store.put(draft);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getDraft(id: string): Promise<Draft | undefined> {
  const database = await initDB();
  return new Promise((resolve, reject) => {
    const tx = database.transaction("drafts", "readonly");
    const store = tx.objectStore("drafts");
    const req = store.get(id);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function listDrafts(status?: string): Promise<Draft[]> {
  const database = await initDB();
  return new Promise((resolve, reject) => {
    const tx = database.transaction("drafts", "readonly");
    const store = tx.objectStore("drafts");
    let req: IDBRequest;
    if (status) {
      const index = store.index("status");
      req = index.getAll(status);
    } else {
      req = store.getAll();
    }
    req.onsuccess = () => {
      const drafts = (req.result as Draft[]).sort((a, b) => b.updatedAt - a.updatedAt);
      resolve(drafts);
    };
    req.onerror = () => reject(req.error);
  });
}

export function draftMediaUrls(draft: Draft): string[] {
  return [draft.media ?? [], [draft.cover, draft.horizontalCover, draft.sourceFile].filter(Boolean)]
    .flat()
    .map((file) => file?.url)
    .filter((url): url is string => Boolean(url?.startsWith("postpilot-media:")))
    .map((url) => url.slice("postpilot-media:".length));
}

// Remove one draft together with its versions, media, recovery pointer and
// delivery records. Used by the explicit "clear draft and cache" action.
export async function deleteDraftData(draft: Draft): Promise<void> {
  const database = await initDB();
  const mediaIds = draftMediaUrls(draft);
  await new Promise<void>((resolve, reject) => {
    const tx = database.transaction(["drafts", "versions", "recovery", "media", "publications"], "readwrite");
    tx.objectStore("drafts").delete(draft.id);
    const versions = tx.objectStore("versions");
    const versionCursor = versions.index("draftId").openKeyCursor(IDBKeyRange.only(draft.id));
    versionCursor.onsuccess = () => {
      const cursor = versionCursor.result;
      if (!cursor) return;
      versions.delete(cursor.primaryKey);
      cursor.continue();
    };
    const recovery = tx.objectStore("recovery").get("last-edit");
    recovery.onsuccess = () => {
      const value = recovery.result as { draftId?: string } | undefined;
      if (value?.draftId === draft.id) tx.objectStore("recovery").delete("last-edit");
    };
    const publications = tx.objectStore("publications");
    const publicationCursor = publications.index("draftId").openKeyCursor(IDBKeyRange.only(draft.id));
    publicationCursor.onsuccess = () => {
      const cursor = publicationCursor.result;
      if (!cursor) return;
      publications.delete(cursor.primaryKey);
      cursor.continue();
    };
    for (const id of mediaIds) tx.objectStore("media").delete(id);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? uiError("wsTransactionFailed"));
    tx.onerror = () => reject(tx.error ?? uiError("wsSaveFailed"));
  });
}

export async function deleteDraft(id: string): Promise<void> {
  const database = await initDB();
  return new Promise((resolve, reject) => {
    const tx = database.transaction("drafts", "readwrite");
    const store = tx.objectStore("drafts");
    store.delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveVersion(version: DraftVersion): Promise<void> {
  const database = await initDB();
  return new Promise((resolve, reject) => {
    const tx = database.transaction("versions", "readwrite");
    const store = tx.objectStore("versions");
    store.add(version);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getVersions(draftId: string): Promise<DraftVersion[]> {
  const database = await initDB();
  return new Promise((resolve, reject) => {
    const tx = database.transaction("versions", "readonly");
    const store = tx.objectStore("versions");
    const index = store.index("draftId");
    const req = index.getAll(draftId);
    req.onsuccess = () => {
      const versions = (req.result as DraftVersion[]).sort((a, b) => b.version - a.version);
      resolve(versions);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveRecovery(state: RecoveryState): Promise<void> {
  const database = await initDB();
  return new Promise((resolve, reject) => {
    const tx = database.transaction("recovery", "readwrite");
    const store = tx.objectStore("recovery");
    store.put({ ...state, id: "last-edit" });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getRecovery(): Promise<RecoveryState | undefined> {
  const database = await initDB();
  return new Promise((resolve, reject) => {
    const tx = database.transaction("recovery", "readonly");
    const store = tx.objectStore("recovery");
    const req = store.get("last-edit");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function clearRecovery(): Promise<void> {
  const database = await initDB();
  return new Promise((resolve, reject) => {
    const tx = database.transaction("recovery", "readwrite");
    const store = tx.objectStore("recovery");
    store.delete("last-edit");
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
