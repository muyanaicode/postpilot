// PostPilot v1.0 — Memory-Safe Media Loader & Smart Aspect-Ratio Cover Padder (FM-080 Immune).
// Always uses response.arrayBuffer() + new Blob([ab], { type }) instead of stream Blob paging,
// deduplicates per-delivery URLs, and guarantees URL.revokeObjectURL cleanup.

export interface LoadedMediaAsset {
  url: string;
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface StoredLocalMediaRef {
  uri: string;
  name: string;
  sizeBytes: number;
  mimeType: string;
}

const LOCAL_MEDIA_PREFIX = "idb://local-media/";
const IDB_NAME = "postpilot_v1_media";
const IDB_STORE = "files";

interface StoredLocalMediaRecord {
  id: string;
  name: string;
  mimeType: string;
  bytes: ArrayBuffer;
  createdAt: number;
}

function openLocalMediaDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("INDEXEDDB_UNAVAILABLE"));
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("INDEXEDDB_OPEN_FAILED"));
  });
}

export async function putLocalMediaFile(file: File): Promise<StoredLocalMediaRef> {
  const bytes = await file.arrayBuffer();
  const id = `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const mimeType = file.type || "application/octet-stream";
  const db = await openLocalMediaDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      const rec: StoredLocalMediaRecord = {
        id,
        name: file.name,
        mimeType,
        bytes,
        createdAt: Date.now(),
      };
      tx.objectStore(IDB_STORE).put(rec);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("INDEXEDDB_WRITE_FAILED"));
    });
  } finally {
    db.close();
  }
  return {
    uri: `${LOCAL_MEDIA_PREFIX}${id}/${encodeURIComponent(file.name)}`,
    name: file.name,
    sizeBytes: bytes.byteLength,
    mimeType,
  };
}

export async function getLocalMediaAsset(uri: string): Promise<LoadedMediaAsset> {
  if (!uri.startsWith(LOCAL_MEDIA_PREFIX)) {
    throw new Error("INVALID_LOCAL_MEDIA_URI");
  }
  const rest = uri.slice(LOCAL_MEDIA_PREFIX.length);
  const id = rest.split("/")[0];
  const db = await openLocalMediaDb();
  try {
    const rec = await new Promise<StoredLocalMediaRecord | undefined>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(id);
      req.onsuccess = () => resolve(req.result as StoredLocalMediaRecord | undefined);
      req.onerror = () => reject(req.error || new Error("INDEXEDDB_READ_FAILED"));
    });
    if (!rec) throw new Error("LOCAL_MEDIA_NOT_FOUND");
    return {
      url: uri,
      filename: rec.name,
      mimeType: rec.mimeType || "application/octet-stream",
      bytes: new Uint8Array(rec.bytes),
    };
  } finally {
    db.close();
  }
}

export class DeliveryMediaSession {
  private readonly cache = new Map<string, Promise<LoadedMediaAsset>>();
  private readonly objectUrls = new Set<string>();

  fetchAsset(
    url: string,
    fallbackName = "asset.bin",
    fallbackMime = "application/octet-stream",
  ): Promise<LoadedMediaAsset> {
    const existing = this.cache.get(url);
    if (existing) return existing;
    const task = (async () => {
      if (url.startsWith(LOCAL_MEDIA_PREFIX)) {
        return getLocalMediaAsset(url);
      }
      const res = await fetch(url);
      if (!res.ok) throw new Error(`MEDIA_FETCH_HTTP_${res.status}`);
      const buffer = await res.arrayBuffer();
      const mimeType = res.headers.get("content-type")?.split(";")[0]?.trim() || fallbackMime;
      const pathname = (() => {
        try {
          return new URL(url).pathname;
        } catch {
          return "";
        }
      })();
      const rawName = decodeURIComponent(pathname.split("/").pop() || "") || fallbackName;
      return {
        url,
        filename: rawName,
        mimeType,
        bytes: new Uint8Array(buffer),
      };
    })();
    this.cache.set(url, task);
    return task;
  }

  createTrackedObjectUrl(asset: LoadedMediaAsset): string {
    const copy = new Uint8Array(asset.bytes.byteLength);
    copy.set(asset.bytes);
    const blob = new Blob([copy], { type: asset.mimeType });
    const objectUrl = URL.createObjectURL(blob);
    this.objectUrls.add(objectUrl);
    return objectUrl;
  }

  dispose(): void {
    for (const url of this.objectUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore revocation errors
      }
    }
    this.objectUrls.clear();
    this.cache.clear();
  }
}

export async function padCoverToSlot(
  sourceImage: Blob,
  targetWidth: number,
  targetHeight: number,
  padColor = "#061836",
): Promise<Uint8Array> {
  const bitmap = await createImageBitmap(sourceImage);
  try {
    const canvas = new OffscreenCanvas(targetWidth, targetHeight);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("CANVAS_2D_UNAVAILABLE");
    ctx.fillStyle = padColor;
    ctx.fillRect(0, 0, targetWidth, targetHeight);
    const scale = Math.min(targetWidth / bitmap.width, targetHeight / bitmap.height);
    const drawW = Math.round(bitmap.width * scale);
    const drawH = Math.round(bitmap.height * scale);
    const offsetX = Math.round((targetWidth - drawW) / 2);
    const offsetY = Math.round((targetHeight - drawH) / 2);
    ctx.drawImage(bitmap, offsetX, offsetY, drawW, drawH);
    const outBlob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 });
    return new Uint8Array(await outBlob.arrayBuffer());
  } finally {
    bitmap.close();
  }
}
