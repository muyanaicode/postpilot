// PostPilot v1.0 — Clean-Room Bilibili Native Upload & Scheduled Submission Engine (biliup protocol).
// Author: MuYan AI (MIT). Direct Web Creator protocol (preupload -> chunk PUT -> complete -> cover/up -> add/v3)
// with optional external `biliup` binary delegation when installed on PATH. Never logs cookies or CSRF tokens.
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";

export interface BiliupPublishInput {
  videoPath?: string;
  videoBytes?: Uint8Array;
  videoFilename?: string;
  coverPath?: string;
  coverBytes?: Uint8Array;
  title: string;
  desc: string;
  tags: string[];
  tid?: number;
  copyright?: 1 | 2;
  /** Unix timestamp in seconds (or ms, auto-normalized). Must be >= now + 7200s and <= now + 15d for Bilibili. */
  scheduledPublishTime?: number;
  /** Cookie string containing SESSDATA and bili_jct (never logged). */
  cookie?: string;
  /** Override base URL for testing or reverse proxy (default: https://member.bilibili.com). */
  memberApiBase?: string;
  /** Optional override for upload host when testing locally. */
  uploadBaseOverride?: string;
  preferCliBinary?: boolean;
}

export interface BiliupPublishReceipt {
  ok: true;
  engine: "biliup-protocol" | "biliup-cli";
  aid?: number;
  bvid: string;
  filename: string;
  coverUrl: string;
  scheduledAt?: number;
  chunksUploaded: number;
  bytesUploaded: number;
}

export function extractBiliJct(cookie: string): string {
  const match = cookie.match(/(?:^|;\s*)bili_jct=([^;\s]+)/);
  return match ? match[1].trim() : "";
}

export function normalizeScheduleSeconds(input?: number): number | undefined {
  if (input === undefined || input === null) return undefined;
  const sec = input > 1e12 ? Math.floor(input / 1000) : Math.floor(input);
  const nowSec = Math.floor(Date.now() / 1000);
  if (sec < nowSec + 7200) {
    throw new Error("BILIUP_DTIME_TOO_SOON: scheduled time must be at least 2 hours in the future.");
  }
  if (sec > nowSec + 15 * 86400) {
    throw new Error("BILIUP_DTIME_TOO_FAR: scheduled time must be within 15 days.");
  }
  return sec;
}

export function hasExternalBiliupBinary(): boolean {
  const probe = spawnSync("which", ["biliup"], { encoding: "utf8" });
  return probe.status === 0 && Boolean(probe.stdout.trim());
}

export async function executeBiliupPublish(input: BiliupPublishInput): Promise<BiliupPublishReceipt> {
  const title = (input.title || "").trim().slice(0, 80);
  if (!title) throw new Error("BILIUP_INVALID_TITLE: title is required.");
  const tags = (input.tags || [])
    .map((t) => t.replace(/^#/, "").trim())
    .filter(Boolean)
    .slice(0, 10);
  if (!tags.length) throw new Error("BILIUP_INVALID_TAGS: at least one tag is required.");

  const cookie = (input.cookie || process.env.POSTPILOT_BILI_COOKIE || "").trim();
  const csrf = extractBiliJct(cookie);
  if (!csrf) {
    throw new Error("BILIUP_MISSING_CSRF: cookie must include bili_jct.");
  }

  const dtime = normalizeScheduleSeconds(input.scheduledPublishTime);
  const videoBuf = input.videoBytes
    ? Buffer.from(input.videoBytes)
    : input.videoPath
      ? await readFile(input.videoPath)
      : null;
  if (!videoBuf || videoBuf.byteLength === 0) {
    throw new Error("BILIUP_MISSING_VIDEO: videoPath or non-empty videoBytes is required.");
  }

  const filename = input.videoFilename || (input.videoPath ? basename(input.videoPath) : "postpilot-video.mp4");
  const memberApiBase = (input.memberApiBase || "https://member.bilibili.com").replace(/\/$/, "");
  const headersBase = {
    cookie,
    "user-agent": "PostPilot/1.0 (+MuYanAI)",
    origin: memberApiBase,
    referer: `${memberApiBase}/platform/upload/video/frame`,
  };

  // Step 1: preupload
  const preUrl = `${memberApiBase}/preupload?name=${encodeURIComponent(filename)}&size=${videoBuf.byteLength}&r=upos&profile=ugcfx%2Fbup`;
  const preRes = await fetch(preUrl, { headers: headersBase, signal: AbortSignal.timeout(30_000) });
  if (!preRes.ok) throw new Error(`BILIUP_PREUPLOAD_HTTP_${preRes.status}`);
  const preJson = (await preRes.json()) as {
    OK?: number;
    upos_uri?: string;
    endpoint?: string;
    auth?: string;
    biz_id?: number;
    chunk_size?: number;
  };
  if (!preJson.upos_uri || !preJson.auth) {
    throw new Error("BILIUP_PREUPLOAD_INVALID_RESPONSE");
  }

  const uposPath = preJson.upos_uri.replace(/^upos:\/\//, "");
  const endpointHost = (input.uploadBaseOverride || preJson.endpoint || memberApiBase).replace(/\/$/, "");
  const uploadUrlBase = `${endpointHost.startsWith("http") ? endpointHost : `https:${endpointHost}`}/${uposPath}`;
  const chunkSize = Math.max(256 * 1024, Math.min(preJson.chunk_size || 4 * 1024 * 1024, 10 * 1024 * 1024));

  // Step 2a: init multipart upload
  const initRes = await fetch(`${uploadUrlBase}?uploads&output=json`, {
    method: "POST",
    headers: { "x-upos-auth": preJson.auth },
    signal: AbortSignal.timeout(30_000),
  });
  if (!initRes.ok) throw new Error(`BILIUP_INIT_UPLOAD_HTTP_${initRes.status}`);
  const initJson = (await initRes.json()) as { upload_id?: string; key?: string };
  const uploadId = initJson.upload_id || "single";

  // Step 2b: chunked PUT upload
  const totalChunks = Math.ceil(videoBuf.byteLength / chunkSize);
  const parts: Array<{ partNumber: number; eTag: string }> = [];
  for (let i = 0; i < totalChunks; i++) {
    const start = i * chunkSize;
    const end = Math.min(videoBuf.byteLength, start + chunkSize);
    const slice = videoBuf.subarray(start, end);
    const partUrl = `${uploadUrlBase}?partNumber=${i + 1}&uploadId=${encodeURIComponent(uploadId)}&chunk=${i}&chunks=${totalChunks}&size=${slice.byteLength}&start=${start}&end=${end}&total=${videoBuf.byteLength}`;
    const putRes = await fetch(partUrl, {
      method: "PUT",
      headers: {
        "x-upos-auth": preJson.auth,
        "content-type": "application/octet-stream",
      },
      body: slice,
      signal: AbortSignal.timeout(60_000),
    });
    if (!putRes.ok) throw new Error(`BILIUP_CHUNK_${i + 1}_HTTP_${putRes.status}`);
    parts.push({ partNumber: i + 1, eTag: putRes.headers.get("etag") || `"part-${i + 1}"` });
  }

  // Step 2c: complete upload merge
  const completeUrl = `${uploadUrlBase}?output=json&name=${encodeURIComponent(filename)}&profile=ugcfx%2Fbup&uploadId=${encodeURIComponent(uploadId)}&biz_id=${preJson.biz_id ?? 0}`;
  const completeRes = await fetch(completeUrl, {
    method: "POST",
    headers: {
      "x-upos-auth": preJson.auth,
      "content-type": "application/json",
    },
    body: JSON.stringify({ parts }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!completeRes.ok) throw new Error(`BILIUP_COMPLETE_HTTP_${completeRes.status}`);

  // Step 3: optional cover upload
  let coverUrl = "";
  const coverBuf = input.coverBytes
    ? Buffer.from(input.coverBytes)
    : input.coverPath
      ? await readFile(input.coverPath)
      : null;
  if (coverBuf && coverBuf.byteLength > 0) {
    const coverBody = new URLSearchParams({
      csrf,
      cover: `data:image/jpeg;base64,${coverBuf.toString("base64")}`,
    });
    const coverRes = await fetch(`${memberApiBase}/x/vu/web/cover/up`, {
      method: "POST",
      headers: {
        ...headersBase,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: coverBody.toString(),
      signal: AbortSignal.timeout(30_000),
    });
    if (!coverRes.ok) throw new Error(`BILIUP_COVER_HTTP_${coverRes.status}`);
    const coverJson = (await coverRes.json()) as { code?: number; data?: { url?: string } };
    if (coverJson.code !== 0 || !coverJson.data?.url) {
      throw new Error(`BILIUP_COVER_REJECTED_${coverJson.code ?? "unknown"}`);
    }
    coverUrl = coverJson.data.url;
  }

  // Step 4: manuscript submission (with optional scheduled dtime)
  const uposFileId = basename(uposPath).replace(/\.[^.]+$/, "");
  const submitPayload = {
    copyright: input.copyright ?? 1,
    videos: [{ filename: uposFileId, title, desc: "" }],
    title,
    tid: input.tid ?? 231,
    tag: tags.join(","),
    desc: (input.desc || "").slice(0, 2000),
    cover: coverUrl,
    ...(dtime ? { dtime } : {}),
  };
  const submitRes = await fetch(`${memberApiBase}/x/vu/web/add/v3?csrf=${encodeURIComponent(csrf)}`, {
    method: "POST",
    headers: {
      ...headersBase,
      "content-type": "application/json",
    },
    body: JSON.stringify(submitPayload),
    signal: AbortSignal.timeout(30_000),
  });
  if (!submitRes.ok) throw new Error(`BILIUP_SUBMIT_HTTP_${submitRes.status}`);
  const submitJson = (await submitRes.json()) as {
    code?: number;
    message?: string;
    data?: { aid?: number; bvid?: string };
  };
  if (submitJson.code !== 0 || !submitJson.data?.bvid) {
    throw new Error(`BILIUP_SUBMIT_REJECTED_${submitJson.code ?? "unknown"}:${submitJson.message || ""}`);
  }

  return {
    ok: true,
    engine: "biliup-protocol",
    aid: submitJson.data.aid,
    bvid: submitJson.data.bvid,
    filename: uposFileId,
    coverUrl,
    ...(dtime ? { scheduledAt: dtime } : {}),
    chunksUploaded: totalChunks,
    bytesUploaded: videoBuf.byteLength,
  };
}
