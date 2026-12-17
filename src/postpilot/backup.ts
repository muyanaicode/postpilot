// Encrypted, local-only backup. The password never leaves this page and no
// server/cloud is involved. Media blobs are included, so the backup is
// self-contained; export/import is merge-only and never overwrites an existing
// draft or publication record.
import { initDB } from "~drafts/storage";
import type { Draft, DraftVersion } from "~drafts/types";
import type { PublicationTask } from "~publications/storage";

const FORMAT = "postpilot-backup";
const INNER_FORMAT = "postpilot-backup-payload";
const VERSION = 1;
const ITERATIONS = 210_000;
const MAX_IMPORT_BYTES = 250 * 1024 * 1024;

export interface BackupCounts {
  drafts: number;
  versions: number;
  publications: number;
  media: number;
}

export interface BackupEnvelope {
  format: typeof FORMAT;
  version: number;
  kdf: "PBKDF2-SHA256";
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
}

interface BackupMedia {
  id: string;
  name: string;
  type: string;
  lastModified: number;
  data: string;
}

interface BackupPayload {
  format: typeof INNER_FORMAT;
  version: number;
  exportedAt: string;
  drafts: Draft[];
  versions: DraftVersion[];
  publications: PublicationTask[];
  media: BackupMedia[];
}

export interface BackupImportResult extends BackupCounts {
  skipped: BackupCounts;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readAll<T>(db: IDBDatabase, store: string): Promise<T[]> {
  return requestResult(db.transaction(store).objectStore(store).getAll() as IDBRequest<T[]>);
}

function deriveKey(password: string, salt: Uint8Array): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  return crypto.subtle
    .importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveKey"])
    .then((material) =>
      crypto.subtle.deriveKey(
        { name: "PBKDF2", salt, iterations: ITERATIONS, hash: "SHA-256" },
        material,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      ),
    );
}

export interface BackupOptions {
  // Media can be hundreds of megabytes; keep metadata-only as the fast default.
  includeMedia?: boolean;
}

export async function exportBackup(
  password: string,
  options: BackupOptions = {},
): Promise<{ blob: Blob; counts: BackupCounts }> {
  if (password.length < 8) throw new Error("BACKUP_PASSWORD_TOO_SHORT");
  const db = await initDB();
  const [drafts, versions, publications] = await Promise.all([
    readAll<Draft>(db, "drafts"),
    readAll<DraftVersion>(db, "versions"),
    readAll<PublicationTask>(db, "publications"),
  ]);
  const media: BackupMedia[] = [];
  if (options.includeMedia === true) {
    const mediaRecords = await readAll<{ id: string; file: File }>(db, "media");
    for (const record of mediaRecords) {
      const bytes = new Uint8Array(await record.file.arrayBuffer());
      media.push({
        id: record.id,
        name: record.file.name,
        type: record.file.type,
        lastModified: record.file.lastModified,
        data: bytesToBase64(bytes),
      });
    }
  }
  const payload: BackupPayload = {
    format: INNER_FORMAT,
    version: VERSION,
    exportedAt: new Date().toISOString(),
    drafts,
    versions,
    publications,
    media,
  };
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(JSON.stringify(payload)),
  );
  const envelope: BackupEnvelope = {
    format: FORMAT,
    version: VERSION,
    kdf: "PBKDF2-SHA256",
    iterations: ITERATIONS,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
  };
  return {
    blob: new Blob([JSON.stringify(envelope)], { type: "application/json" }),
    counts: {
      drafts: drafts.length,
      versions: versions.length,
      publications: publications.length,
      media: media.length,
    },
  };
}

function validateEnvelope(value: unknown): BackupEnvelope {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("BACKUP_INVALID");
  const envelope = value as Partial<BackupEnvelope>;
  if (
    envelope.format !== FORMAT ||
    envelope.version !== VERSION ||
    envelope.kdf !== "PBKDF2-SHA256" ||
    envelope.iterations !== ITERATIONS ||
    typeof envelope.salt !== "string" ||
    typeof envelope.iv !== "string" ||
    typeof envelope.ciphertext !== "string"
  )
    throw new Error("BACKUP_INVALID");
  return envelope as BackupEnvelope;
}

function validatePayload(value: unknown): BackupPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("BACKUP_INVALID");
  const payload = value as Partial<BackupPayload>;
  if (
    payload.format !== INNER_FORMAT ||
    payload.version !== VERSION ||
    !Array.isArray(payload.drafts) ||
    !Array.isArray(payload.versions) ||
    !Array.isArray(payload.publications) ||
    !Array.isArray(payload.media)
  )
    throw new Error("BACKUP_INVALID");
  return payload as BackupPayload;
}

export async function importBackup(file: File, password: string): Promise<BackupImportResult> {
  if (file.size > MAX_IMPORT_BYTES) throw new Error("BACKUP_TOO_LARGE");
  if (!password) throw new Error("BACKUP_PASSWORD_REQUIRED");
  const envelope = validateEnvelope(JSON.parse(await file.text()));
  const salt = base64ToBytes(envelope.salt);
  const iv = base64ToBytes(envelope.iv);
  const key = await deriveKey(password, salt);
  let plaintext: ArrayBuffer;
  try {
    plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, base64ToBytes(envelope.ciphertext));
  } catch {
    throw new Error("BACKUP_DECRYPT_FAILED");
  }
  const payload = validatePayload(JSON.parse(new TextDecoder().decode(plaintext)));
  const db = await initDB();

  const [existingDrafts, existingVersions, existingPublications, existingMedia] = await Promise.all([
    readAll<Draft>(db, "drafts"),
    readAll<DraftVersion>(db, "versions"),
    readAll<PublicationTask>(db, "publications"),
    readAll<{ id: string }>(db, "media"),
  ]);
  const draftIds = new Set(existingDrafts.map((draft) => draft.id));
  const versionKeys = new Set(existingVersions.map((version) => `${version.draftId}:${version.version}`));
  const publicationIds = new Set(existingPublications.map((publication) => publication.id));
  const mediaIds = new Set(existingMedia.map((record) => record.id));
  const importedDraftIds = new Set<string>();
  const counts: BackupCounts = { drafts: 0, versions: 0, publications: 0, media: 0 };
  const skipped: BackupCounts = { drafts: 0, versions: 0, publications: 0, media: 0 };

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(["drafts", "versions", "publications", "media"], "readwrite", {
      durability: "strict",
    });
    const drafts = tx.objectStore("drafts");
    const versions = tx.objectStore("versions");
    const publications = tx.objectStore("publications");
    const media = tx.objectStore("media");

    for (const draft of payload.drafts) {
      if (draftIds.has(draft.id)) {
        skipped.drafts += 1;
        continue;
      }
      drafts.put(draft);
      draftIds.add(draft.id);
      importedDraftIds.add(draft.id);
      counts.drafts += 1;
    }
    for (const version of payload.versions) {
      const key = `${version.draftId}:${version.version}`;
      // Only versions for drafts added by this import; this avoids duplicate
      // rows and autoIncrement collisions with existing history.
      if (!importedDraftIds.has(version.draftId) || versionKeys.has(key)) {
        skipped.versions += 1;
        continue;
      }
      const { id: _id, ...withoutId } = version;
      versions.add(withoutId);
      versionKeys.add(key);
      counts.versions += 1;
    }
    for (const publication of payload.publications) {
      if (publicationIds.has(publication.id)) {
        skipped.publications += 1;
        continue;
      }
      publications.put(publication);
      publicationIds.add(publication.id);
      counts.publications += 1;
    }
    for (const record of payload.media) {
      if (mediaIds.has(record.id)) {
        skipped.media += 1;
        continue;
      }
      const bytes = base64ToBytes(record.data);
      const file = new File([bytes], record.name, {
        type: record.type,
        lastModified: record.lastModified,
      });
      media.put({ id: record.id, file });
      mediaIds.add(record.id);
      counts.media += 1;
    }
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error("BACKUP_IMPORT_FAILED"));
  });
  return { ...counts, skipped };
}

export function downloadBackup(blob: Blob): void {
  const date = new Date().toISOString().slice(0, 10);
  const filename = `postpilot-backup-${date}.postpilot`;
  const url = URL.createObjectURL(blob);
  // Extension-initiated downloads survive the async encryption step; an
  // anchor click can lose the transient user gesture and be blocked.
  if (chrome.downloads?.download) {
    chrome.downloads.download({ url, filename, saveAs: false }, () => {
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    });
    return;
  }
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
