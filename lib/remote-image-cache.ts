// 远程图片本地缓存：网络图片第一次取到后存进 IndexedDB，之后进入应用直接读本地 blob。
// 优先走后端下载接口（避开跨域 CORS 与图片站防盗链），失败再退回浏览器直连；
// 都失败时返回原地址，让 <img> 照原有方式去加载。

import { openIndexedDbAtLeast } from "./idb-open";

const DB_NAME = "ai_phone_remote_image_cache_v1";
const DB_VERSION = 1;
const STORE = "images";
/** 最多保留多少张缓存图片：超出后按主键顺序清理旧条目。 */
const MAX_ENTRIES = 160;
/** 单张图片缓存上限，超过就只用原地址不落库。 */
const MAX_BYTES = 15 * 1024 * 1024;
const DOWNLOAD_ENDPOINT = "/api/image-generation/download";

type CachedImageRecord = {
  url: string;
  blob: Blob;
  mimeType: string;
  createdAt: number;
};

/** 本次页面会话里已经解析出的本地地址（blob URL），避免重复读 IndexedDB。 */
const sessionUrls = new Map<string, string>();
/** 同一地址并发解析只跑一次。 */
const pending = new Map<string, Promise<string>>();

let dbPromise: Promise<IDBDatabase | null> | null = null;

/** 只有 http(s) 绝对地址才需要缓存；data: / blob: / 本地地址原样返回。 */
export function isRemoteImageUrl(value: string | null | undefined): value is string {
  return typeof value === "string" && /^https?:\/\//i.test(value.trim());
}

/** 同步拿本次会话已经缓存的本地地址，没有返回 undefined。 */
export function peekCachedImageUrl(url: string): string | undefined {
  return sessionUrls.get(url.trim());
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (!dbPromise) {
    dbPromise = openIndexedDbAtLeast(DB_NAME, DB_VERSION, (db) => {
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "url" });
      }
    }).catch(() => null);
  }
  return dbPromise;
}

function readRecord(db: IDBDatabase, url: string): Promise<CachedImageRecord | null> {
  return new Promise((resolve) => {
    try {
      const request = db.transaction(STORE, "readonly").objectStore(STORE).get(url);
      request.onsuccess = () => resolve((request.result as CachedImageRecord | undefined) ?? null);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function writeRecord(db: IDBDatabase, record: CachedImageRecord): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

/** 条目过多时删掉最早写入的一批（用 key cursor，不把 blob 读进内存）。 */
function pruneRecords(db: IDBDatabase, keepUrl: string): void {
  try {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const countReq = store.count();
    countReq.onsuccess = () => {
      let excess = (countReq.result || 0) - MAX_ENTRIES;
      if (excess <= 0) return;
      const cursorReq = store.openKeyCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor || excess <= 0) return;
        if (String(cursor.key) !== keepUrl) {
          store.delete(cursor.key);
          excess -= 1;
        }
        cursor.continue();
      };
    };
  } catch { /* 清理失败不影响缓存本身 */ }
}

function isAcceptableImageBlob(blob: Blob): boolean {
  if (!blob.size || blob.size > MAX_BYTES) return false;
  const type = (blob.type || "").toLowerCase();
  return type.startsWith("image/") || type === "application/octet-stream";
}

async function downloadImageBlob(url: string): Promise<Blob | null> {
  // 1. 后端下载：跨域图片、防盗链图片都能拿到
  try {
    const response = await fetch(DOWNLOAD_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    });
    if (response.ok) {
      const blob = await response.blob();
      if (isAcceptableImageBlob(blob)) return blob;
    }
  } catch { /* 后端不可用或超时，退回浏览器直连 */ }
  // 2. 浏览器直连（需要图片站允许 CORS）
  try {
    const response = await fetch(url, { mode: "cors", credentials: "omit" });
    if (!response.ok) return null;
    const blob = await response.blob();
    if (isAcceptableImageBlob(blob)) return blob;
  } catch { /* CORS / 网络错误 */ }
  return null;
}

/**
 * 把远程图片解析成本地 blob URL：
 * 命中本地缓存直接读；没命中就下载一次并落库，之后不再访问网络。
 * 下载失败时返回原地址作为兜底，不抛异常。
 */
export function resolveCachedImageUrl(rawUrl: string): Promise<string> {
  const url = rawUrl.trim();
  if (!isRemoteImageUrl(url)) return Promise.resolve(rawUrl);
  const cached = sessionUrls.get(url);
  if (cached) return Promise.resolve(cached);
  const inflight = pending.get(url);
  if (inflight) return inflight;

  const task = (async () => {
    const db = await openDb();
    if (db) {
      const record = await readRecord(db, url);
      if (record?.blob && record.blob.size > 0) {
        const local = URL.createObjectURL(record.blob);
        sessionUrls.set(url, local);
        return local;
      }
    }
    const blob = await downloadImageBlob(url);
    if (!blob) return url;
    const local = URL.createObjectURL(blob);
    sessionUrls.set(url, local);
    if (db) {
      await writeRecord(db, {
        url,
        blob,
        mimeType: blob.type || "image/jpeg",
        createdAt: Date.now(),
      });
      pruneRecords(db, url);
    }
    return local;
  })().finally(() => {
    pending.delete(url);
  });

  pending.set(url, task);
  return task;
}
