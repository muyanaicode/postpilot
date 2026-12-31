#!/usr/bin/env node
/**
 * D-043 Regression Gate for PostPilot v1.1.2:
 *   1. src/tabs/publish.tsx processArticle handles inline data: URIs without fetch("data:") or giant RegExp.
 *   2. hybrid-router.ts routes CN ARTICLE_* / DYNAMIC_* (>2h) to due_time_direct (never native_schedule),
 *      while keeping VIDEO_* CN (>2h) on native_schedule.
 *   3. src/sync/video/youtube.ts scopes shareLinkEl strictly to upload/share dialogs, enforces uploadedVideoId match,
 *      checks PUBLIC radio before #done-button, and has zero runtime imports.
 *   4. src/sync/article.ts + src/sync/article/bilibili.ts target https://member.bilibili.com/york/read-editor,
 *      zero alert(), zero runtime imports, structured receipt.
 *   5. src/sync/article/{xarticle,douyin,zhihu}.ts return structured receipts with zero runtime imports
 *      and cover upload in xarticle.ts.
 *   6. agent/core/optimal-publish-windows.ts + AutonomousDripScheduler select future peak windows
 *      in target audience timezones without colliding with occupied slots.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

// 1. Inline data: URI handling in processArticle
const publishSrc = readFileSync(resolve(ROOT, "src/tabs/publish.tsx"), "utf8");
assert.match(publishSrc, /if\s*\(\s*originalUrl\.startsWith\("data:"\)\s*\)/, "processArticle must short-circuit data: URIs");
assert.match(publishSrc, /originalUrl\.length\s*>\s*2048/, "processArticle must avoid giant RegExp on long image URLs");

// 2. CN native_schedule limited to VIDEO_* only
const { routePublishExecution } = await import(resolve(ROOT, "agent/dist/engines/hybrid-router.js"));
const nowMs = Date.parse("2026-12-30T15:00:00Z"); // 23:00 CST
const laterMs = nowMs + 13 * 3600_000; // >2h ahead
for (const nonVideo of [
  "ARTICLE_DOUYIN",
  "ARTICLE_BILIBILI",
  "DYNAMIC_DOUYIN",
  "DYNAMIC_BILIBILI",
  "DYNAMIC_REDNOTE",
  "DYNAMIC_WEIXINCHANNEL",
]) {
  const dec = routePublishExecution({ platform: nonVideo, scheduledAtMs: laterMs, nowMs });
  assert.equal(dec.strategy, "due_time_direct", `${nonVideo} >2h must use due_time_direct`);
  assert.equal(dec.preferNativeSchedule, false, `${nonVideo} >2h must have preferNativeSchedule=false`);
}
for (const video of ["VIDEO_DOUYIN", "VIDEO_BILIBILI", "VIDEO_REDNOTE", "VIDEO_WEIXINCHANNEL"]) {
  const dec = routePublishExecution({ platform: video, scheduledAtMs: laterMs, nowMs });
  assert.equal(dec.strategy, "native_schedule", `${video} >2h must keep native_schedule`);
  assert.equal(dec.preferNativeSchedule, true, `${video} >2h must keep preferNativeSchedule=true`);
}

// 3. YouTube scoped URL extraction & Draft guard + zero runtime imports
const ytSrc = readFileSync(resolve(ROOT, "src/sync/video/youtube.ts"), "utf8");
for (const line of ytSrc.split("\n").filter((l) => /^\s*import\s+/.test(l))) {
  assert.match(line, /^\s*import\s+type\s+/, `YouTube adapter must have zero runtime imports: ${line}`);
}
assert.match(ytSrc, /function extractYouTubeVideoId\(/, "YouTube must extract 11-char video ID");
assert.match(ytSrc, /function findScopedUploadedVideoLink\(/, "YouTube must scope link extraction to upload/share dialogs");
assert.doesNotMatch(
  ytSrc,
  /ytcp-uploads-still-processing-dialog a\[href\*="youtube\.com\/watch"\],\s*a\[href\*="youtu\.be\/"\]/,
  "YouTube must never fall back to bare global a[href*='youtu.be/']",
);
assert.match(ytSrc, /publicRadio\.getAttribute\("aria-checked"\)\s*!==\s*"true"/, "YouTube must verify PUBLIC radio before clicking done");

assert.match(ytSrc, /VIDEO_HAS_ALTERED_CONTENT_YES/, "YouTube must support alteredContent=true disclosure");
assert.match(ytSrc, /containsSyntheticMedia/, "YouTube must also honor platformSettings.containsSyntheticMedia");

// 3b. EP.01 regression guards: WeChat Channels wait-before-cover, Kuaishou core channel, server INSTANCE_CONFLICT rate-limit + semver preemption
const wxVideoSrc = readFileSync(resolve(ROOT, "src/sync/video/weixinchannel.ts"), "utf8");
const preCoverIdx = wxVideoSrc.indexOf("const preCoverUploadStatus = await waitForUploadComplete(getRoot())");
const uploadCoverCallIdx = wxVideoSrc.indexOf("await uploadCover(mainCover");
assert.ok(preCoverIdx > 0 && uploadCoverCallIdx > preCoverIdx, "WeChat Channels must wait for upload complete BEFORE uploadCover");
const { isPlatformAllowed } = await import(resolve(ROOT, "agent/dist/core/top18-channels.js"));
assert.equal(isPlatformAllowed("VIDEO_KUAISHOU", {}), true, "VIDEO_KUAISHOU must be enabled in core channels by default");
const bridgeServerSrc = readFileSync(resolve(ROOT, "agent/bridge/server.ts"), "utf8");
assert.match(bridgeServerSrc, /conflictLogCooldown/, "server.ts must rate-limit INSTANCE_CONFLICT alerts");
assert.match(bridgeServerSrc, /compareSemver/, "server.ts must allow newer extension version to preempt stale lease");

// 4. Bilibili new york/read-editor migration & zero alert()/runtime imports
const articleMapSrc = readFileSync(resolve(ROOT, "src/sync/article.ts"), "utf8");
assert.match(articleMapSrc, /https:\/\/member\.bilibili\.com\/york\/read-editor/, "ARTICLE_BILIBILI must target new york/read-editor");
const biliArtSrc = readFileSync(resolve(ROOT, "src/sync/article/bilibili.ts"), "utf8");
for (const line of biliArtSrc.split("\n").filter((l) => /^\s*import\s+/.test(l))) {
  assert.match(line, /^\s*import\s+type\s+/, `Bilibili article adapter must have zero runtime imports: ${line}`);
}
assert.doesNotMatch(biliArtSrc, /\balert\s*\(/, "Bilibili article adapter must not call alert()");
assert.match(biliArtSrc, /dataUrlToBlob/, "Bilibili article adapter must upload inline data: URIs");
assert.match(biliArtSrc, /postpilotPublished/, "Bilibili article adapter must return structured receipt");

// 5. XArticle / Douyin / Zhihu article structured receipts & zero runtime imports
for (const rel of [
  "src/sync/article/xarticle.ts",
  "src/sync/article/douyin.ts",
  "src/sync/article/zhihu.ts",
]) {
  const src = readFileSync(resolve(ROOT, rel), "utf8");
  for (const line of src.split("\n").filter((l) => /^\s*import\s+/.test(l))) {
    assert.match(line, /^\s*import\s+type\s+/, `${rel} must have zero runtime imports: ${line}`);
  }
  assert.match(src, /postpilotPrepared:/, `${rel} must return postpilotPrepared`);
  assert.match(src, /postpilotPublished:/, `${rel} must return postpilotPublished`);
  assert.match(src, /postpilotReason:/, `${rel} must return postpilotReason`);
}
const xArtSrc = readFileSync(resolve(ROOT, "src/sync/article/xarticle.ts"), "utf8");
assert.match(xArtSrc, /tryUploadCover/, "XArticle adapter must support cover upload");
assert.match(xArtSrc, /发布文章/, "XArticle adapter must handle 2-step confirmation dialog");

// 6. Optimal Publish-Time Matrix + Scheduler integration
const {
  findNextOptimalWindowMs,
  listOptimalScheduleMatrix,
} = await import(resolve(ROOT, "agent/dist/core/optimal-publish-windows.js"));
const matrix = listOptimalScheduleMatrix();
assert.ok(matrix.length >= 19, `Expected >=19 optimal schedule profiles (Top-18 + kuaishou), got ${matrix.length}`);

// At 2026-12-30 23:00 CST (15:00Z), Zhihu next optimal window must skip dead zone and hit 2026-12-31 08:30 CST (00:30Z)
const zhNext = findNextOptimalWindowMs({ platform: "ARTICLE_ZHIHU", fromMs: nowMs });
assert.equal(zhNext.audienceTimezone, "Asia/Shanghai");
assert.ok(zhNext.timestampMs > nowMs + 8 * 3600_000, `Zhihu should jump past late-night dead zone, got ${zhNext.date}`);

// At 2026-12-30 23:00 CST (15:00Z = 10:00 EST), X is INSIDE US morning peak (08:30-10:30 EST)
const xNext = findNextOptimalWindowMs({ platform: "ARTICLE_XARTICLE", fromMs: nowMs });
assert.equal(xNext.audienceTimezone, "America/New_York");
assert.equal(xNext.timestampMs, nowMs, `X should publish immediately inside US morning peak, got ${xNext.date}`);

// Scheduler collision avoidance + useOptimalWindow
const tempHome = mkdtempSync(join(tmpdir(), "pp-v112-verify-"));
const prevHome = process.env.POSTPILOT_HOME;
process.env.POSTPILOT_HOME = tempHome;
try {
  const { AutonomousDripScheduler } = await import(resolve(ROOT, "agent/dist/bridge/scheduler.js"));
  const sched = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => false,
    nowMs: () => nowMs,
    pacingMs: 0,
  });
  const enq1 = await sched.enqueue({
    platforms: ["ARTICLE_ZHIHU"],
    title: "Optimal Window Test 1",
    content: "Body",
    contentType: "article",
    useOptimalWindow: true,
    intervalMinutes: 60,
  });
  assert.equal(enq1.jobs[0].strategy, "due_time_direct");
  assert.ok(enq1.jobs[0].scheduledAtMs > nowMs + 8 * 3600_000);

  const slot2 = await sched.findNextFreeSlot("ARTICLE_ZHIHU", undefined, 60, {
    useOptimalWindow: true,
    contentType: "article",
  });
  assert.equal(slot2.optimalWindow.applied, true);
  assert.ok(Math.abs(slot2.timestampMs - enq1.jobs[0].scheduledAtMs) >= 60 * 60_000, "Slot 2 must not collide with Slot 1");
} finally {
  if (prevHome === undefined) delete process.env.POSTPILOT_HOME;
  else process.env.POSTPILOT_HOME = prevHome;
  rmSync(tempHome, { recursive: true, force: true });
}

// 7. v1.1.3 adapter hardening: YouTube angled-bracket sanitize, Kuaishou <=450 fit + wait-before-cover, Zhihu wait-before-cover
assert.match(ytSrc, /function sanitizeYouTubeText\(/, "YouTube must define sanitizeYouTubeText");
assert.match(ytSrc, /sanitizeYouTubeText\(\(videoData\.title/, "YouTube must sanitize title before filling");
assert.match(ytSrc, /sanitizeYouTubeText\(\[baseDesc/, "YouTube must sanitize description before filling");
assert.match(ytSrc, /validation_error/, "YouTube must distinguish [invalid] validation errors");
const ksSrc = readFileSync(resolve(ROOT, "src/sync/video/kuaishou.ts"), "utf8");
for (const line of ksSrc.split("\n").filter((l) => /^\s*import\s+/.test(l))) {
  assert.match(line, /^\s*import\s+type\s+/, `Kuaishou adapter must have zero runtime imports: ${line}`);
}
assert.match(ksSrc, /function fitKuaishouContent\(/, "Kuaishou must define fitKuaishouContent");
assert.match(ksSrc, /fitKuaishouContent\(cleanTitle, rawBody, limitedTags, 450\)/, "Kuaishou must enforce <=450 char cap");
assert.match(ksSrc, /作品描述超过字数限制/, "Kuaishou must explicitly detect description length error");
const ksWaitIdx = ksSrc.indexOf("const uploadState = await waitForUploadComplete(");
const ksCoverIdx = ksSrc.indexOf("await uploadCover()");
assert.ok(ksWaitIdx > 0 && ksCoverIdx > ksWaitIdx, "Kuaishou must wait for upload complete BEFORE uploadCover");
const zhVideoSrc = readFileSync(resolve(ROOT, "src/sync/video/zhihu.ts"), "utf8");
for (const line of zhVideoSrc.split("\n").filter((l) => /^\s*import\s+/.test(l))) {
  assert.match(line, /^\s*import\s+type\s+/, `Zhihu video adapter must have zero runtime imports: ${line}`);
}
const zhWaitIdx = zhVideoSrc.indexOf("const uploadDone = await waitForUploadComplete();");
const zhCoverIdx = zhVideoSrc.indexOf("await uploadCover(cover)");
assert.ok(zhWaitIdx > 0 && zhCoverIdx > zhWaitIdx, "Zhihu video must wait for upload complete BEFORE uploadCover");

console.log(JSON.stringify({ ok: true, checks: 7, version: "1.1.3" }));
