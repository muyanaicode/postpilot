#!/usr/bin/env node
/**
 * Isolated verification suite for PostPilot clean-room Apache-2.0 capabilities cherry-picked from
 * Postiz open-source & SaaS functional contracts:
 *   1. Dynamic platform settings discovery + loud fail-fast validator + __type stripping
 *   2. Atomic draft <-> schedule toggle, partial settings merge, immutability guard, attachment replacement & free-slot finder
 *   3. Multi-comment delayed thread chains (comments[] + delayMinutes) + signature auto-append
 *   4. Customer / brand account groups (assignAccountGroup, listAccountGroups, group filtering, sync preservation)
 *   5. Missing release-ID reconciliation ({ missing: true } -> posts:connect -> re-armed comment + analytics)
 *   6. Evergreen 30-day anti-spam cooldown ledger (0600 persistence)
 *   7. End-to-end live local Bridge + drop-in colon CLI commands + campaign JSON mode
 *
 * Uses a temporary POSTPILOT_HOME in /tmp — never touches ~/.postpilot.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ConnectedAccountsRegistry } from "../agent/dist/bridge/accounts-registry.js";
import { AutonomousDripScheduler } from "../agent/dist/bridge/scheduler.js";
import {
  checkEvergreenEligibility,
  getPlatformIntegrationSettings,
  recordEvergreenDispatch,
  triggerPlatformIntegrationTool,
  validateAndMergePlatformSettings,
} from "../agent/dist/core/platform-settings.js";
import { buildSyntheticMp4 } from "./lib/synthetic-media.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const tempHome = await mkdtemp(join(tmpdir(), "postpilot-postiz-cp-"));
process.env.POSTPILOT_HOME = tempHome;

const sampleVideo = join(tempHome, "demo_clip.mp4");
const sampleCover1 = join(tempHome, "cover_1.png");
const sampleCover2 = join(tempHome, "cover_2.png");
const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
await writeFile(sampleVideo, buildSyntheticMp4({ durationSec: 12.5, width: 1080, height: 1920 }));
await writeFile(sampleCover1, tinyPng);
await writeFile(sampleCover2, tinyPng);

async function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolvePort(port));
    });
    srv.on("error", reject);
  });
}

async function waitForHealth(port, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/v1/health`);
      if (res.ok) return await res.json();
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Bridge on port ${port} did not become healthy`);
}

let bridgeChild = null;

try {
  // ---- Scenario 1: Dynamic Platform Settings Schema, Anti-Footgun Validator & Discovery Tools ----
  const tiktokSchema = getPlatformIntegrationSettings("VIDEO_TIKTOK");
  assert.equal(tiktokSchema.platformKey, "tiktok");
  assert.equal(tiktokSchema.mediaRules.requiresMedia, true);
  assert.ok(tiktokSchema.rules.some((r) => /VIDEO-ONLY/i.test(r)));

  const validMerge = validateAndMergePlatformSettings(
    "VIDEO_TIKTOK",
    { privacy_level: "SELF_ONLY", content_posting_method: "UPLOAD" },
    { __type: "tiktok", content_posting_method: "DIRECT_POST", duet: true },
    { hasVideo: true, hasImages: false },
  );
  assert.equal(validMerge.valid, true);
  assert.equal(validMerge.strippedLegacyType, true);
  assert.equal(validMerge.settings.privacy_level, "SELF_ONLY", "partial merge must preserve untouched keys");
  assert.equal(validMerge.settings.content_posting_method, "DIRECT_POST");
  assert.equal("__type" in validMerge.settings, false, "__type must be stripped");

  const invalidEnum = validateAndMergePlatformSettings("VIDEO_TIKTOK", undefined, { privacy_level: "EVERYBODY_NOW" });
  assert.equal(invalidEnum.valid, false, "invalid enum must be rejected loudly");

  const invalidUnknown = validateAndMergePlatformSettings("VIDEO_TIKTOK", undefined, { nonexistent_flag: true });
  assert.equal(invalidUnknown.valid, false, "unknown setting key must be rejected loudly");

  const invalidPhotoVideoClash = validateAndMergePlatformSettings(
    "VIDEO_TIKTOK",
    undefined,
    { duet: true },
    { hasVideo: false, hasImages: true },
  );
  assert.equal(invalidPhotoVideoClash.valid, false, "video-only duet setting must be rejected on photo-only post");

  const invalidVideoPhotoClash = validateAndMergePlatformSettings(
    "VIDEO_TIKTOK",
    undefined,
    { auto_add_music: true },
    { hasVideo: true, hasImages: false },
  );
  assert.equal(invalidVideoPhotoClash.valid, false, "photo-only auto_add_music must be rejected on video post");

  const sanitizedTool = await triggerPlatformIntegrationTool("VIDEO_WEIXINCHANNEL", "sanitizeShortTitle", {
    title: "净利率 50.7%！软硬一体",
  });
  assert.equal(/[%！!]/.test(String(sanitizedTool.output.sanitizedTitle)), false);
  assert.ok(sanitizedTool.output.length >= 6 && sanitizedTool.output.length <= 16);

  // ---- Scenario 2: Draft <-> Schedule Toggle, Partial Settings Patch, Immutability, Attachments & Free Slot ----
  let clockMs = Date.parse("2026-12-21T09:00:00+08:00");
  let capturedSyncData = null;
  const sched2 = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => false,
    isOfficialApiConfigured: async () => false,
    nowMs: () => clockMs,
    pacingMs: 0,
    dispatchBrowserPublish: async (input) => {
      capturedSyncData = input.syncData;
      return {
        ok: true,
        taskId: "t_draft_toggle",
        targetStatus: "confirmed_published",
        url: "https://x.com/postpilot/status/90001",
      };
    },
  });

  const enq2 = await sched2.enqueue({
    scheduleMode: "draft",
    scheduledPublishTime: clockMs,
    platforms: ["VIDEO_TIKTOK"],
    title: "TikTok Draft Test",
    content: "Draft body",
    videoPath: sampleVideo,
    settings: { __type: "tiktok", privacy_level: "SELF_ONLY", content_posting_method: "UPLOAD" },
  });
  const tkJob = enq2.jobs[0];
  assert.equal(tkJob.status, "draft");
  assert.equal(enq2.summary.draft, 1);

  const tickWhileDraft = await sched2.tick();
  assert.equal(tickWhileDraft.processed, 0, "draft job must NEVER be dispatched by tick()");

  const badPatch = await sched2.patchJobSettings(tkJob.id, { auto_add_music: true });
  assert.equal(badPatch.updated, false, "photo-only setting on video job must fail loudly");

  const goodPatch = await sched2.patchJobSettings(tkJob.id, { content_posting_method: "DIRECT_POST" });
  assert.equal(goodPatch.updated, true);
  assert.equal(goodPatch.job.settings.privacy_level, "SELF_ONLY");
  assert.equal(goodPatch.job.settings.content_posting_method, "DIRECT_POST");

  const promoted = await sched2.setJobScheduleMode(tkJob.id, "schedule");
  assert.equal(promoted.updated, true);
  assert.equal(promoted.job.status, "pending");

  const tickAfterPromote = await sched2.tick();
  assert.equal(tickAfterPromote.status, "completed");
  assert.equal(capturedSyncData?.data?.platformSettings?.content_posting_method, "DIRECT_POST");

  const immutablePatch = await sched2.patchJobSettings(tkJob.id, { privacy_level: "PUBLIC_TO_EVERYONE" });
  assert.equal(immutablePatch.updated, false);
  assert.equal(immutablePatch.error, "ALREADY_PUBLISHED_IMMUTABLE");

  const immutableMode = await sched2.setJobScheduleMode(tkJob.id, "draft");
  assert.equal(immutableMode.updated, false);
  assert.equal(immutableMode.error, "ALREADY_PUBLISHED_IMMUTABLE");

  // Attachment replacement & media-required guard on Instagram
  const igEnq = await sched2.enqueue({
    scheduledPublishTime: clockMs + 3600_000,
    platforms: ["DYNAMIC_INSTAGRAM"],
    title: "IG Carousel",
    content: "IG Caption",
    imagePaths: [sampleCover1],
  });
  const igJob = igEnq.jobs[0];
  const emptyIg = await sched2.replaceJobAttachments(igJob.id, []);
  assert.equal(emptyIg.updated, false, "Scheduled Instagram post must refuse empty media removal");
  assert.match(emptyIg.error || "", /MEDIA_REQUIRED_FOR_PLATFORM/);

  const swappedIg = await sched2.replaceJobAttachments(igJob.id, [sampleCover2]);
  assert.equal(swappedIg.updated, true);
  assert.equal(swappedIg.job.media.imagePaths.length, 1);
  assert.ok(existsSync(swappedIg.job.media.imagePaths[0]));

  const nextBiliSlot = await sched2.findNextFreeSlot("VIDEO_BILIBILI");
  assert.equal(nextBiliSlot.dailyCap, 3);
  assert.ok(nextBiliSlot.timestampMs >= clockMs + 125 * 60_000, "Bilibili native free slot respects >= 2h5m lead time");

  // ---- Scenario 3: Multi-Comment Delayed Thread Chain + Signature Auto-Append ----
  await rm(join(tempHome, "autonomous-queue.json"), { force: true });
  clockMs = Date.parse("2026-12-21T12:00:00+08:00");
  const sentComments = [];
  const sched3 = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => false,
    isOfficialApiConfigured: async () => false,
    nowMs: () => clockMs,
    pacingMs: 0,
    dispatchBrowserPublish: async () => ({
      ok: true,
      taskId: "t_thread_x",
      targetStatus: "confirmed_published",
      url: "https://x.com/postpilot/status/7001",
    }),
    dispatchFirstComment: async (input) => {
      sentComments.push({ at: clockMs, comment: input.comment });
      return { ok: true, status: "posted", commentId: `c_${sentComments.length}` };
    },
  });

  const enq3 = await sched3.enqueue({
    scheduledPublishTime: clockMs,
    platforms: ["DYNAMIC_X"],
    content: "Thread 1/4: Local-first publishing",
    settings: { who_can_reply_post: "everyone", signature: "#PostPilot" },
    comments: [
      { content: "Thread 2/4: Zero server cost", delayMinutes: 2 },
      { content: "Thread 3/4: 18 CN + Global core channels", delayMinutes: 5 },
      { content: "Thread 4/4: GitHub link in bio", delayMinutes: 3 },
    ],
  });
  assert.equal(enq3.jobs[0].content.endsWith("\n\n#PostPilot"), true, "signature must be appended cleanly");

  const t3Main = await sched3.tick();
  assert.equal(t3Main.status, "completed");
  assert.equal(sentComments.length, 0, "comment #1 with delayMinutes=2 must wait");

  clockMs += 2 * 60_000 + 1000;
  const t3C1 = await sched3.tick();
  assert.equal(t3C1.reason, "first_comment_posted");
  assert.equal(sentComments.length, 1);

  clockMs += 4 * 60_000; // only 4m elapsed, need 5m
  assert.equal((await sched3.tick()).processed, 0, "comment #2 must wait full 5m delay");

  clockMs += 2 * 60_000;
  const t3C2 = await sched3.tick();
  assert.equal(t3C2.reason, "comment_2_posted");
  assert.equal(sentComments.length, 2);

  clockMs += 3 * 60_000 + 1000;
  const t3C3 = await sched3.tick();
  assert.equal(t3C3.reason, "comment_3_posted");
  assert.equal(sentComments.length, 3);
  assert.deepEqual(
    sentComments.map((c) => c.comment),
    ["Thread 2/4: Zero server cost", "Thread 3/4: 18 CN + Global core channels", "Thread 4/4: GitHub link in bio"],
  );

  // ---- Scenario 4: Customer / Brand Account Groups ----
  const registry = new ConnectedAccountsRegistry();
  await registry.syncProfileProbedAccounts({
    profileId: "profile-default",
    profileLabel: "默认浏览器",
    probedAccounts: {
      bilibili: { accountId: "bili_01", username: "Alpha B站" },
      youtube: { accountId: "yt_01", username: "Beta YouTube" },
    },
  });
  const assignRes = await registry.assignAccountGroup({
    accountId: "bilibili:profile-default:bili_01",
    groupId: "brand-alpha",
    groupName: "Brand Alpha",
  });
  assert.equal(assignRes.updated, true);
  assert.equal(assignRes.groups.length, 1);
  assert.equal(assignRes.groups[0].id, "brand-alpha");

  // Re-sync must preserve groupId / groupName
  await registry.syncProfileProbedAccounts({
    profileId: "profile-default",
    profileLabel: "默认浏览器",
    probedAccounts: {
      bilibili: { accountId: "bili_01", username: "Alpha B站" },
    },
  });
  const filteredSnap = await registry.buildSnapshot({
    activeSessions: [{ profileId: "profile-default", profileLabel: "默认浏览器", extensionId: "ext1", lastContact: Date.now() }],
    groupId: "brand-alpha",
  });
  assert.equal(filteredSnap.records.length, 1);
  assert.equal(filteredSnap.records[0].accountKey, "bilibili");
  assert.equal(filteredSnap.records[0].groupId, "brand-alpha");
  assert.equal(filteredSnap.groups?.length, 1);

  // ---- Scenario 5: Missing Release-ID Reconciliation + Re-Armed Follow-Up Comment + Analytics ----
  await rm(join(tempHome, "autonomous-queue.json"), { force: true });
  clockMs = Date.parse("2026-12-21T15:00:00+08:00");
  let rearmedCommentHit = false;
  const sched5 = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => false,
    isOfficialApiConfigured: async () => false,
    nowMs: () => clockMs,
    pacingMs: 0,
    dispatchBrowserPublish: async () => ({
      ok: true,
      taskId: "t_missing_rel",
      targetStatus: "confirmed_published",
      // Intentionally omit url to simulate platforms that publish without returning a direct URL
    }),
    dispatchFirstComment: async (input) => {
      rearmedCommentHit = input.remoteId === "7321456789012345678";
      return { ok: true, status: "posted", commentId: "fc_rearmed_1" };
    },
  });

  const enq5 = await sched5.enqueue({
    scheduledPublishTime: clockMs,
    platforms: ["VIDEO_TIKTOK"],
    title: "TikTok Async Release",
    content: "Caption",
    videoPath: sampleVideo,
    firstComment: "Full tutorial on GitHub!",
  });
  await sched5.tick();

  const missingAnalytics = await sched5.getPostAnalytics(enq5.jobs[0].id, 7);
  assert.equal(missingAnalytics.missing, true, "completed post without releaseId/direct URL must report missing:true");

  const missingList = await sched5.listMissingReleaseJobs();
  assert.equal(missingList.length, 1);
  assert.equal(missingList[0].jobId, enq5.jobs[0].id);

  const connected = await sched5.connectJobRelease(enq5.jobs[0].id, {
    releaseId: "7321456789012345678",
    url: "https://x.com/postpilot/status/7321456789012345678",
  });
  assert.equal(connected.connected, true);
  assert.equal(connected.rearmedComments, 1, "connecting releaseId must re-arm skipped follow-up comment");

  const resolvedAnalytics = await sched5.getPostAnalytics(enq5.jobs[0].id, 7);
  assert.equal(resolvedAnalytics.missing, false);
  assert.equal(resolvedAnalytics.releaseId, "7321456789012345678");

  const rearmedTick = await sched5.tick();
  assert.equal(rearmedTick.reason, "first_comment_posted");
  assert.equal(rearmedCommentHit, true);

  const platAnalytics = await sched5.getPlatformAnalytics("VIDEO_TIKTOK", 7);
  assert.equal(platAnalytics.totals.published, 1);
  assert.equal(platAnalytics.totals.commentsPosted, 1);
  assert.equal(platAnalytics.series.length, 7);

  // ---- Scenario 6: Evergreen 30-Day Anti-Spam Cooldown Ledger (0600) ----
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  const egBefore = await checkEvergreenEligibility({ contentKey: "blog-launch-01", platform: "DYNAMIC_X", nowMs: t0 });
  assert.equal(egBefore.eligible, true);

  await recordEvergreenDispatch({
    contentKey: "blog-launch-01",
    platform: "DYNAMIC_X",
    url: "https://x.com/postpilot/status/101",
    nowMs: t0,
  });
  const egStat = await stat(join(tempHome, "evergreen-history.json"));
  assert.equal(egStat.mode & 0o777, 0o600, "evergreen-history.json must be strictly 0600");

  const egDay10 = await checkEvergreenEligibility({
    contentKey: "blog-launch-01",
    platform: "DYNAMIC_X",
    nowMs: t0 + 10 * 24 * 60 * 60 * 1000,
  });
  assert.equal(egDay10.eligible, false);
  assert.equal(egDay10.reason, "cooldown_active_30d");

  const egDay31 = await checkEvergreenEligibility({
    contentKey: "blog-launch-01",
    platform: "DYNAMIC_X",
    nowMs: t0 + 31 * 24 * 60 * 60 * 1000,
  });
  assert.equal(egDay31.eligible, true);
  assert.equal(egDay31.reason, "cooldown_elapsed");

  // ---- Scenario 7: End-to-End Local Bridge + Drop-In Colon CLI Commands + Campaign JSON Mode ----
  await rm(join(tempHome, "autonomous-queue.json"), { force: true });
  const testPort = await getFreePort();
  const childEnv = {
    ...process.env,
    POSTPILOT_HOME: tempHome,
    POSTPILOT_BRIDGE_PORT: String(testPort),
  };
  bridgeChild = spawn(process.execPath, [join(REPO_ROOT, "agent/dist/bridge/server.js")], {
    cwd: REPO_ROOT,
    env: childEnv,
    stdio: "ignore",
  });
  await waitForHealth(testPort);

  const runCli = (args) => {
    const out = execFileSync(process.execPath, [join(REPO_ROOT, "agent/dist/cli.js"), ...args], {
      cwd: REPO_ROOT,
      env: childEnv,
      encoding: "utf8",
    });
    return JSON.parse(out);
  };

  const cliAuth = runCli(["auth:status"]);
  assert.equal(cliAuth.ok, true);
  assert.equal(cliAuth.result.localBridge.ok, true);

  const cliSettings = runCli(["integrations:settings", "VIDEO_TIKTOK"]);
  assert.equal(cliSettings.ok, true);
  assert.equal(cliSettings.result.platformKey, "tiktok");

  const cliTrigger = runCli([
    "integrations:trigger",
    "VIDEO_WEIXINCHANNEL",
    "sanitizeShortTitle",
    "-d",
    '{"title":"净利率50.7%！"}',
  ]);
  assert.equal(cliTrigger.ok, true);
  assert.equal(/[%！!]/.test(cliTrigger.result.output.sanitizedTitle), false);

  const cliUpload = runCli(["upload", sampleCover1]);
  assert.equal(cliUpload.ok, true);
  assert.ok(existsSync(cliUpload.result.path));

  const cliCreate = runCli([
    "posts:create",
    "-c",
    "CLI Main Post",
    "-m",
    sampleCover1,
    "-c",
    "CLI Comment 1",
    "-c",
    "CLI Comment 2",
    "-d",
    "5",
    "-t",
    "draft",
    "-i",
    "DYNAMIC_X",
    "--group",
    "brand-alpha",
    "--settings",
    '{"who_can_reply_post":"everyone"}',
  ]);
  assert.equal(cliCreate.ok, true);
  const createdJob = cliCreate.result.jobs[0];
  assert.equal(createdJob.status, "draft");
  assert.equal(createdJob.comments.length, 2);
  assert.equal(createdJob.groupId, "brand-alpha");

  const cliList = runCli(["posts:list", "--status", "draft", "--group", "brand-alpha"]);
  assert.equal(cliList.ok, true);
  assert.equal(cliList.result.jobs.length, 1);

  const cliPatch = runCli([
    "posts:settings",
    createdJob.id,
    "--settings",
    '{"__type":"x","who_can_reply_post":"following"}',
  ]);
  assert.equal(cliPatch.ok, true);
  assert.equal(cliPatch.result.job.settings.who_can_reply_post, "following");

  const cliStatus = runCli(["posts:status", createdJob.id, "--status", "schedule"]);
  assert.equal(cliStatus.ok, true);
  assert.equal(cliStatus.result.job.status, "pending");

  const cliSlot = runCli(["integrations:find-slot", "VIDEO_BILIBILI"]);
  assert.equal(cliSlot.ok, true);
  assert.equal(cliSlot.result.dailyCap, 3);

  const campaignFile = join(tempHome, "postiz-campaign.json");
  await writeFile(
    campaignFile,
    JSON.stringify({
      type: "draft",
      date: "2026-12-25T10:00:00Z",
      posts: [
        {
          integration: { id: "DYNAMIC_LINKEDIN" },
          value: [
            { content: "Campaign Main LinkedIn", image: [{ path: sampleCover2 }] },
            { content: "Campaign First Comment CTA", delay: 3 },
          ],
          settings: { __type: "linkedin", visibility: "PUBLIC" },
        },
      ],
    }),
  );
  const cliCampaign = runCli(["posts:create", "--json", campaignFile]);
  assert.equal(cliCampaign.ok, true);
  assert.equal(cliCampaign.result.jobs[0].platform, "DYNAMIC_LINKEDIN");
  assert.equal(cliCampaign.result.jobs[0].status, "draft");
  assert.equal(cliCampaign.result.jobs[0].comments.length, 1);

  const cliEgCheck = runCli(["evergreen:check", "--content-key", "cli-article-1", "--platform", "DYNAMIC_X"]);
  assert.equal(cliEgCheck.ok, true);
  assert.equal(cliEgCheck.result.eligible, true);

  const cliEgRec = runCli(["evergreen:record", "--content-key", "cli-article-1", "--platform", "DYNAMIC_X"]);
  assert.equal(cliEgRec.ok, true);

  const cliEgCheck2 = runCli(["evergreen:check", "--content-key", "cli-article-1", "--platform", "DYNAMIC_X"]);
  assert.equal(cliEgCheck2.ok, true);
  assert.equal(cliEgCheck2.result.eligible, false);

  console.log("PASS verify-postiz-cherry-pick (7/7 scenarios verified in isolated POSTPILOT_HOME)");
} finally {
  if (bridgeChild) {
    bridgeChild.kill("SIGTERM");
  }
  await rm(tempHome, { recursive: true, force: true });
}
