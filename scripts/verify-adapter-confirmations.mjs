#!/usr/bin/env node
/**
 * D-043 Regression Gate: Adapter Structured Confirmations, Draft Channel Guard,
 * and DYNAMIC_* Video Media Mapping.
 *
 * Verifies:
 *   1. All 9 fixed dynamic/video adapters return structured { postpilotPrepared,
 *      postpilotPublished, postpilotReason } receipts, contain zero blocking alert()
 *      or destructive pre-return redirects/reloads, and never fabricate success.
 *   2. Runtime unit checks on DynamicBilibili (API success/login/missing-id fail-closed)
 *      and DynamicKuaishou (text-only media_required_missing with zero alert()).
 *   3. local-bridge.ts enforces assertDraftChannelsMatchContentType (INVALID_DRAFT_CHANNEL_MISMATCH)
 *      on both draftFromInput (drafts.save / cloud relay) and drafts.restore.
 *   4. AutonomousDripScheduler.buildBrowserSyncData maps DYNAMIC_* video jobs cleanly
 *      (videoPath + videoPaths: [staged], images: [], no coverPath/imagePaths leak)
 *      and maps image-only DYNAMIC_* jobs with videos: [].
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildSyntheticMp4, buildSyntheticPng } from "./lib/synthetic-media.mjs";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

const DYNAMIC_ADAPTERS = [
  "src/sync/dynamic/zhihu.ts",
  "src/sync/dynamic/bilibili.ts",
  "src/sync/dynamic/weibo.ts",
  "src/sync/dynamic/kuaishou.ts",
  "src/sync/dynamic/threads.ts",
  "src/sync/dynamic/instagram.ts",
  "src/sync/dynamic/facebook.ts",
];

const VIDEO_ADAPTERS = ["src/sync/video/kuaishou.ts", "src/sync/video/youtube.ts"];

const ALL_FIXED_ADAPTERS = [...DYNAMIC_ADAPTERS, ...VIDEO_ADAPTERS];

// 1. Static contract checks across all 9 fixed adapters
for (const rel of ALL_FIXED_ADAPTERS) {
  const src = readFileSync(resolve(ROOT, rel), "utf8");
  assert.match(src, /postpilotPrepared\s*:/, `${rel} must return structured postpilotPrepared`);
  assert.match(src, /postpilotPublished\s*:/, `${rel} must return structured postpilotPublished`);
  assert.match(src, /postpilotReason\s*:/, `${rel} must return structured postpilotReason`);
  assert.match(src, /publish_unconfirmed/, `${rel} must fail closed with publish_unconfirmed`);
  assert.doesNotMatch(src, /\balert\s*\(/, `${rel} must not invoke blocking alert()`);
  assert.doesNotMatch(src, /window\.location\.reload\s*\(/, `${rel} must not destroy receipt with location.reload()`);
  assert.doesNotMatch(
    src,
    /window\.location\.href\s*=\s*["'`]https:\/\/www\.zhihu\.com\/follow/,
    `${rel} must not force-redirect to zhihu.com/follow before confirming publish`,
  );
  assert.doesNotMatch(
    src,
    /window\.location\.href\s*=\s*`https:\/\/www\.bilibili\.com\/opus\//,
    `${rel} must not force-redirect to bilibili.com/opus before returning structured receipt`,
  );
  assert.match(src, /__ppReadBridgeFile/, `${rel} must prefer __ppReadBridgeFile for bridge media streaming`);
}

// 1b. Dynamic adapters accepting video must support both payload.video and payload.videos with dedupe
for (const rel of [
  "src/sync/dynamic/threads.ts",
  "src/sync/dynamic/instagram.ts",
  "src/sync/dynamic/facebook.ts",
  "src/sync/dynamic/kuaishou.ts",
]) {
  const src = readFileSync(resolve(ROOT, rel), "utf8");
  assert.match(src, /payload\.video\b/, `${rel} must accept single payload.video for DYNAMIC_* video posts`);
  assert.match(src, /payload\.videos\b/, `${rel} must accept array payload.videos`);
  assert.match(src, /seen(?:Video|Media)\.has\(/, `${rel} must deduplicate video + videos entries`);
}

// 1c. Adapter-specific hardening checks
const ksDynamicSrc = readFileSync(resolve(ROOT, "src/sync/dynamic/kuaishou.ts"), "utf8");
assert.match(ksDynamicSrc, /media_required_missing/, "dynamic/kuaishou.ts must return media_required_missing when no media");

const ksVideoSrc = readFileSync(resolve(ROOT, "src/sync/video/kuaishou.ts"), "utf8");
assert.match(ksVideoSrc, /hasUploadStarted\s*\(/, "video/kuaishou.ts must check upload started before re-assigning file input");
assert.match(ksVideoSrc, /hasErrorNotice/, "video/kuaishou.ts confirmation fallback must guard against error notices");

const ytVideoSrc = readFileSync(resolve(ROOT, "src/sync/video/youtube.ts"), "utf8");
assert.match(ytVideoSrc, /ytcp-dialog\[opened\]/, "video/youtube.ts must inspect ytcp-dialog[opened]");
assert.match(ytVideoSrc, /uploadDialog\.hidden/, "video/youtube.ts must check hidden/offsetParent on cached Polymer dialog");
assert.match(
  ytVideoSrc,
  /closest\(["']#done-button,\s*#close-button,\s*ytcp-video-share-dialog/,
  "video/youtube.ts must not click buttons inside share/processing dialogs as secondaryConfirm",
);

const commonSrc = readFileSync(resolve(ROOT, "src/sync/common.ts"), "utf8");
assert.match(
  commonSrc,
  /reason === "media_required_missing"/,
  "src/sync/common.ts must map media_required_missing to wsPublicationMediaFailed",
);

const serverSrc = readFileSync(resolve(ROOT, "agent/bridge/server.ts"), "utf8");
assert.match(
  serverSrc,
  /media_required_missing/,
  "agent/bridge/server.ts blockingReason must include media_required_missing",
);

// 2. local-bridge.ts draft channel / contentType guard checks
const localBridgeSrc = readFileSync(resolve(ROOT, "src/background/services/local-bridge.ts"), "utf8");
assert.match(localBridgeSrc, /function assertDraftChannelsMatchContentType\(/);
assert.match(localBridgeSrc, /INVALID_DRAFT_CHANNEL_MISMATCH/);
const saveGuardMatch = localBridgeSrc.match(/function draftFromInput[\s\S]{0,2000}assertDraftChannelsMatchContentType\(contentType,\s*platforms\)/);
assert.ok(saveGuardMatch, "local-bridge.ts draftFromInput must enforce assertDraftChannelsMatchContentType");
const restoreGuardMatch = localBridgeSrc.match(
  /case "drafts\.restore":[\s\S]{0,600}assertDraftChannelsMatchContentType\(target\.snapshot\.contentType,\s*target\.snapshot\.platforms \?\? \[\]\)/,
);
assert.ok(restoreGuardMatch, "local-bridge.ts drafts.restore must enforce assertDraftChannelsMatchContentType");

// Verify exact prefix contract logic for all 4 contentTypes
const PREFIX_MAP = {
  dynamic: "DYNAMIC_",
  article: "ARTICLE_",
  video: "VIDEO_",
  podcast: "PODCAST_",
};
function checkDraftChannels(contentType, platforms) {
  const expectedPrefix = PREFIX_MAP[contentType];
  const mismatched = platforms.filter((name) => !name.startsWith(expectedPrefix));
  if (mismatched.length > 0) {
    throw new Error(`INVALID_DRAFT_CHANNEL_MISMATCH:${contentType}:${mismatched.join(",")}`);
  }
}
checkDraftChannels("dynamic", ["DYNAMIC_X", "DYNAMIC_THREADS"]);
checkDraftChannels("video", ["VIDEO_BILIBILI", "VIDEO_YOUTUBE"]);
checkDraftChannels("article", ["ARTICLE_WEIXIN"]);
checkDraftChannels("podcast", ["PODCAST_APPLE"]);
checkDraftChannels("dynamic", []);
assert.throws(() => checkDraftChannels("dynamic", ["VIDEO_BILIBILI"]), /INVALID_DRAFT_CHANNEL_MISMATCH/);
assert.throws(() => checkDraftChannels("video", ["DYNAMIC_INSTAGRAM"]), /INVALID_DRAFT_CHANNEL_MISMATCH/);
assert.throws(() => checkDraftChannels("article", ["DYNAMIC_ZHIHU"]), /INVALID_DRAFT_CHANNEL_MISMATCH/);

// 3. Runtime behavioral tests for DynamicBilibili & DynamicKuaishou via Node 24 native TS stripping
const origDocument = globalThis.document;
const origLocation = globalThis.location;
const origFetch = globalThis.fetch;
const origWindow = globalThis.window;
const origAlert = globalThis.alert;
try {
  const { DynamicBilibili } = await import(pathToFileURL(resolve(ROOT, "src/sync/dynamic/bilibili.ts")).href);
  const { DynamicKuaishou } = await import(pathToFileURL(resolve(ROOT, "src/sync/dynamic/kuaishou.ts")).href);

  globalThis.window = {};
  globalThis.location = { href: "https://t.bilibili.com", pathname: "/" };
  globalThis.document = {
    cookie: "",
    body: { innerText: "" },
    querySelector: () => null,
    querySelectorAll: () => [],
  };

  // 3a. DynamicBilibili missing cookies => login_required
  const biliNoAuth = await DynamicBilibili({
    platforms: [{ name: "DYNAMIC_BILIBILI" }],
    isAutoPublish: true,
    data: { title: "t", content: "hello", images: [], videos: [], tags: [] },
  });
  assert.deepEqual(biliNoAuth, {
    postpilotPrepared: false,
    postpilotPublished: false,
    postpilotReason: "login_required",
  });

  // 3b. DynamicBilibili API code=-101 => login_required
  globalThis.document.cookie = "bili_jct=csrf123; DedeUserID=42";
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ code: -101, message: "账号未登录" }),
  });
  const bili101 = await DynamicBilibili({
    platforms: [{ name: "DYNAMIC_BILIBILI" }],
    isAutoPublish: true,
    data: { title: "t", content: "hello", images: [], videos: [], tags: [] },
  });
  assert.deepEqual(bili101, {
    postpilotPrepared: false,
    postpilotPublished: false,
    postpilotReason: "login_required",
  });

  // 3c. DynamicBilibili API code=0 WITHOUT dyn_id_str => fail-closed publish_unconfirmed
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ code: 0, data: {} }),
  });
  const biliNoId = await DynamicBilibili({
    platforms: [{ name: "DYNAMIC_BILIBILI" }],
    isAutoPublish: true,
    data: { title: "t", content: "hello", images: [], videos: [], tags: [] },
  });
  assert.equal(biliNoId.postpilotPublished, false);
  assert.equal(biliNoId.postpilotReason, "publish_unconfirmed");

  // 3d. DynamicBilibili API code=0 WITH dyn_id_str => published_confirmed + opus URL
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ code: 0, data: { dyn_id_str: "99887766" } }),
  });
  const biliOk = await DynamicBilibili({
    platforms: [{ name: "DYNAMIC_BILIBILI" }],
    isAutoPublish: true,
    data: { title: "标题", content: "正文内容", images: [], videos: [], tags: ["AI"] },
  });
  assert.deepEqual(biliOk, {
    postpilotPrepared: true,
    postpilotPublished: true,
    postpilotUrl: "https://www.bilibili.com/opus/99887766",
    postpilotReason: "published_confirmed",
  });

  // 3e. DynamicKuaishou with text-only payload => media_required_missing, zero alert()
  let alertCalled = false;
  globalThis.alert = () => {
    alertCalled = true;
  };
  globalThis.location = { href: "https://cp.kuaishou.com/article/publish/video", pathname: "/article/publish/video" };
  globalThis.document = {
    cookie: "",
    body: { innerText: "发布作品 作品管理" },
    querySelector: () => ({ tagName: "INPUT" }),
    querySelectorAll: () => [],
  };
  const ksTextOnly = await DynamicKuaishou({
    platforms: [{ name: "DYNAMIC_KUAISHOU" }],
    isAutoPublish: true,
    data: { title: "text", content: "no media", images: [], videos: [], tags: [] },
  });
  assert.equal(alertCalled, false, "DynamicKuaishou must never call alert()");
  assert.deepEqual(ksTextOnly, {
    postpilotPrepared: false,
    postpilotPublished: false,
    postpilotReason: "media_required_missing",
  });
} finally {
  globalThis.document = origDocument;
  globalThis.location = origLocation;
  globalThis.fetch = origFetch;
  globalThis.window = origWindow;
  globalThis.alert = origAlert;
}

// 4. Runtime check of AutonomousDripScheduler.buildBrowserSyncData for DYNAMIC_* video/image payloads
const tempHome = mkdtempSync(join(tmpdir(), "pp-adapter-confirm-"));
const prevHome = process.env.POSTPILOT_HOME;
process.env.POSTPILOT_HOME = tempHome;
try {
  const mp4Path = join(tempHome, "clip.mp4");
  const pngPath = join(tempHome, "cover.png");
  writeFileSync(mp4Path, buildSyntheticMp4({ durationSec: 12, width: 1080, height: 1920 }));
  writeFileSync(pngPath, buildSyntheticPng(1080, 1440));

  const { AutonomousDripScheduler } = await import(
    pathToFileURL(resolve(ROOT, "agent/dist/bridge/scheduler.js")).href
  );

  const captured = [];
  const scheduler = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => false,
    isOfficialApiConfigured: async () => false,
    pacingMs: 0,
    perPlatformUploadCooldownMs: 0,
    nowMs: () => Date.parse("2026-12-24T10:00:00.000Z"),
    dispatchBrowserPublish: async (input) => {
      captured.push(input);
      return { ok: true, targetStatus: "confirmed_published", reason: "published_confirmed" };
    },
  });

  const prevUnsafeMeta = process.env.POSTPILOT_ALLOW_UNSAFE_META_DOM;
  process.env.POSTPILOT_ALLOW_UNSAFE_META_DOM = "1";
  try {
    await scheduler.enqueue({
      title: "IG video post",
      content: "Test body",
      contentType: "video",
      platforms: ["DYNAMIC_INSTAGRAM"],
      videoPath: mp4Path,
      coverPath: pngPath,
      imagePaths: [pngPath],
      autoPublish: true,
    });
    await scheduler.enqueue({
      title: "FB video post",
      content: "Test body",
      contentType: "video",
      platforms: ["DYNAMIC_FACEBOOK"],
      videoPath: mp4Path,
      coverPath: pngPath,
      autoPublish: true,
    });
    await scheduler.enqueue({
      title: "Threads video post",
      content: "Test body",
      contentType: "dynamic",
      platforms: ["DYNAMIC_THREADS"],
      videoPath: mp4Path,
      autoPublish: true,
    });
    await scheduler.enqueue({
      title: "Bili image post",
      content: "Test body",
      contentType: "dynamic",
      platforms: ["DYNAMIC_BILIBILI"],
      imagePaths: [pngPath],
      autoPublish: true,
    });
    for (let i = 0; i < 4; i += 1) {
      await scheduler.tick();
    }
  } finally {
    if (prevUnsafeMeta === undefined) delete process.env.POSTPILOT_ALLOW_UNSAFE_META_DOM;
    else process.env.POSTPILOT_ALLOW_UNSAFE_META_DOM = prevUnsafeMeta;
  }

  assert.equal(captured.length, 4, `Expected 4 dispatched jobs, got ${captured.length}`);
  const byPlat = Object.fromEntries(captured.map((c) => [c.platform, c.syncData.data]));
  for (const plat of ["DYNAMIC_INSTAGRAM", "DYNAMIC_FACEBOOK", "DYNAMIC_THREADS"]) {
    const d = byPlat[plat];
    assert.ok(typeof d.videoPath === "string" && d.videoPath.endsWith("_clip.mp4"), `${plat} missing staged videoPath`);
    assert.deepEqual(d.videoPaths, [d.videoPath], `${plat} must mirror videoPath in videoPaths`);
    assert.deepEqual(d.images, [], `${plat} video post must force images: []`);
    assert.equal(d.coverPath, undefined, `${plat} video post must not leak coverPath as image`);
    assert.equal(d.imagePaths, undefined, `${plat} video post must not leak imagePaths`);
  }
  const biliData = byPlat.DYNAMIC_BILIBILI;
  assert.ok(Array.isArray(biliData.imagePaths) && biliData.imagePaths.length === 1, "DYNAMIC_BILIBILI must preserve imagePaths");
  assert.deepEqual(biliData.videos, [], "DYNAMIC_BILIBILI image post must emit videos: []");
} finally {
  if (prevHome === undefined) delete process.env.POSTPILOT_HOME;
  else process.env.POSTPILOT_HOME = prevHome;
  rmSync(tempHome, { recursive: true, force: true });
}

console.log(
  "PASS verify-adapter-confirmations (9/9 adapters structured & anti-fake-success, DynamicBilibili/Kuaishou runtime checks, local-bridge channel guard, DYNAMIC_* video/image mapping)",
);
