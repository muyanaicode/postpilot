#!/usr/bin/env node
/**
 * Isolated verification suite for PostPilot 24/7 Autonomous Drip Scheduler & Official WeChat MP Engine.
 * Uses a temporary POSTPILOT_HOME in /tmp — never touches the user's real ~/.postpilot directory.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm, stat, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AutonomousDripScheduler } from "../agent/dist/bridge/scheduler.js";
import { isSelfProfileForwardLoop } from "../agent/dist/bridge/server.js";
import {
  clearLocalOfficialApiTokenCache,
  deleteLocalOfficialApiConfig,
  executeLocalOfficialApiPublish,
  getLocalOfficialApiConfigSummary,
  saveLocalOfficialApiConfig,
} from "../agent/dist/engines/official-apis.js";
import {
  clearLocalWeChatTokenCache,
  executeLocalWeChatMpPublish,
  getLocalWeChatMpConfigSummary,
  saveLocalWeChatMpConfig,
} from "../agent/dist/engines/wechat-mp.js";
import { buildSyntheticMp4 } from "./lib/synthetic-media.mjs";

const tempHome = await mkdtemp(join(tmpdir(), "postpilot-auto-sched-"));
process.env.POSTPILOT_HOME = tempHome;

const sampleVideo = join(tempHome, "clip_source.mp4");
const sampleCover = join(tempHome, "cover_source.png");
const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
await writeFile(sampleVideo, buildSyntheticMp4({ durationSec: 12.5, width: 1080, height: 1920 }));
await writeFile(sampleCover, tinyPng);

let mockWeChatMode = "ok";
let stableTokenHits = 0;
let lastDraftContent = "";
let mockServer;
let mockOfficialServer;

try {
  // ---- Scenario 1: 2-hour series fan-out + durable media staging + persistence reload ----
  let clockMs = Date.parse("2026-12-16T23:30:00+08:00");
  const dispatched = [];
  const sched1 = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => false,
    nowMs: () => clockMs,
    pacingMs: 0,
    dispatchBrowserPublish: async (input) => {
      dispatched.push(input);
      return { ok: true, taskId: `task_${dispatched.length}`, targetStatus: "confirmed_published", reason: "scheduled_confirmed" };
    },
  });

  const enqueued = await sched1.enqueue({
    startAt: "2026-12-17T01:00:00+08:00",
    intervalMinutes: 120,
    platforms: ["VIDEO_DOUYIN", "VIDEO_BILIBILI"],
    items: [
      { clipId: "S03", title: "Clip S03", content: "Body S03", contentType: "video", videoPath: sampleVideo, coverPath: sampleCover },
      { clipId: "S05", title: "Clip S05", content: "Body S05", contentType: "video", videoPath: sampleVideo, coverPath: sampleCover },
      { clipId: "S06", title: "Clip S06", content: "Body S06", contentType: "video", videoPath: sampleVideo, coverPath: sampleCover },
    ],
  });
  assert.equal(enqueued.jobs.length, 6, "3 clips x 2 platforms = 6 fanned-out jobs");
  const douyinJobs = enqueued.jobs.filter((j) => j.platform === "VIDEO_DOUYIN");
  assert.equal(douyinJobs[1].scheduledAtMs - douyinJobs[0].scheduledAtMs, 120 * 60_000);
  assert.equal(douyinJobs[2].scheduledAtMs - douyinJobs[1].scheduledAtMs, 120 * 60_000);
  const stagedDir = join(tempHome, "autonomous-media");
  const stagedFilesBefore = await readdir(stagedDir);
  assert.ok(stagedFilesBefore.length >= 2, "media must be durably cloned into autonomous-media/");
  assert.ok(existsSync(douyinJobs[0].media.videoPath));

  // Verify persistence reload from disk
  const reloaded = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => false,
    nowMs: () => clockMs,
    pacingMs: 0,
    dispatchBrowserPublish: async () => ({ ok: true, taskId: "t_reload", targetStatus: "confirmed_published" }),
  });
  const reloadedJobs = await reloaded.listJobs();
  assert.equal(reloadedJobs.length, 6, "persisted queue must survive restart");

  // Clean queue file for isolated scenarios 2..4
  await rm(join(tempHome, "autonomous-queue.json"), { force: true });

  // ---- Scenario 2: B站 7-slot native schedule cap -> waiting_quota_window -> auto-resume when slot releases ----
  clockMs = Date.parse("2026-12-17T00:00:00+08:00");
  const slotRelease = Date.parse("2026-12-17T02:00:00+08:00");
  const biliSeeds = [0, 1, 2, 3, 4, 5, 6].map((idx) => slotRelease + idx * 120 * 60_000);
  const s2Dispatches = [];
  const sched2 = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => false,
    nowMs: () => clockMs,
    pacingMs: 0,
    dispatchBrowserPublish: async (input) => {
      s2Dispatches.push(input.platform);
      return { ok: true, taskId: `t_s2_${s2Dispatches.length}`, targetStatus: "confirmed_published" };
    },
  });
  await sched2.enqueue({
    startAt: "2026-12-17T18:00:00+08:00",
    platforms: ["VIDEO_BILIBILI", "VIDEO_DOUYIN"],
    title: "Bilibili 8th Slot Test",
    content: "Body",
    contentType: "video",
    videoPath: sampleVideo,
    seedBilibiliActiveSlots: biliSeeds,
  });
  const t2a = await sched2.tick();
  assert.equal(t2a.processed, 1);
  assert.equal(t2a.platform, "VIDEO_DOUYIN", "Douyin must still dispatch while Bilibili waits on 7-slot cap");
  const biliAfterFirstTick = (await sched2.listJobs({ platform: "VIDEO_BILIBILI" }))[0];
  assert.equal(biliAfterFirstTick.status, "waiting_quota_window");
  assert.equal(biliAfterFirstTick.lastReason, "bilibili_schedule_cap_7");

  // Advance clock past earliest B站 scheduled slot (02:00 + 2m) -> 7 slots drop to 6 -> auto-dispatch!
  clockMs = slotRelease + 2 * 60_000;
  const t2b = await sched2.tick();
  assert.equal(t2b.processed, 1);
  assert.equal(t2b.platform, "VIDEO_BILIBILI");
  assert.equal(t2b.status, "completed");

  await rm(join(tempHome, "autonomous-queue.json"), { force: true });

  // ---- Scenario 3: 视频号 human-gate auto-pause on login_required + 1-click resume ----
  clockMs = Date.parse("2026-12-17T00:00:00+08:00");
  let failWeixinLogin = true;
  const sched3 = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => false,
    nowMs: () => clockMs,
    pacingMs: 0,
    dispatchBrowserPublish: async () => {
      if (failWeixinLogin) {
        return { ok: false, reason: "login_required", error: "Session expired" };
      }
      return { ok: true, taskId: "t_wx_ok", targetStatus: "confirmed_published" };
    },
  });
  await sched3.enqueue({
    startAt: "2026-12-17T03:00:00+08:00",
    intervalMinutes: 120,
    platforms: ["VIDEO_WEIXINCHANNEL"],
    items: [
      { title: "WX Clip 1", content: "Body 1", contentType: "video", videoPath: sampleVideo },
      { title: "WX Clip 2", content: "Body 2", contentType: "video", videoPath: sampleVideo },
    ],
  });
  const t3a = await sched3.tick();
  assert.equal(t3a.status, "paused_human_action");
  const wxSummaryPaused = sched3.getSummary();
  assert.equal(wxSummaryPaused.pausedHuman, 2, "Both sibling WeChat Channels jobs must pause together on login_required");
  assert.deepEqual(wxSummaryPaused.pausedPlatforms, ["VIDEO_WEIXINCHANNEL"]);

  // Human scans QR -> resumes queue -> both jobs complete cleanly
  failWeixinLogin = false;
  const resumed = await sched3.resumeJobs({ platform: "VIDEO_WEIXINCHANNEL" });
  assert.equal(resumed.resumed, 2);
  assert.equal((await sched3.tick()).status, "completed");
  assert.equal((await sched3.tick()).status, "completed");
  assert.equal(sched3.getSummary().completed, 2);

  await rm(join(tempHome, "autonomous-queue.json"), { force: true });

  // ---- Scenario 4: 知乎 due_time_direct waits until scheduledAtMs then dispatches live WITHOUT scheduledPublishTime ----
  clockMs = Date.parse("2026-12-17T00:00:00+08:00");
  const dueMs = Date.parse("2026-12-17T02:00:00+08:00");
  let zhihuPayload = null;
  const sched4 = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => false,
    nowMs: () => clockMs,
    pacingMs: 0,
    dispatchBrowserPublish: async (input) => {
      zhihuPayload = input.syncData;
      return { ok: true, taskId: "t_zhihu_live", targetStatus: "confirmed_published" };
    },
  });
  await sched4.enqueue({
    scheduledPublishTime: dueMs,
    platforms: ["VIDEO_ZHIHU"],
    title: "Zhihu Due-Time Live Test",
    content: "Body",
    contentType: "video",
    videoPath: sampleVideo,
  });
  const beforeDue = await sched4.tick();
  assert.equal(beforeDue.processed, 0, "due_time_direct must NOT fire before scheduledAtMs");

  clockMs = dueMs + 1000;
  const atDue = await sched4.tick();
  assert.equal(atDue.processed, 1);
  assert.equal(atDue.status, "completed");
  assert.equal(zhihuPayload?.data?.scheduledPublishTime, undefined, "due_time_direct omits scheduledPublishTime for live publish");

  await rm(join(tempHome, "autonomous-queue.json"), { force: true });

  // ---- Scenario 5: Official WeChat MP API mock server (freepublish + 40164 + 48001 scheduler fallback) ----
  mockServer = createServer(async (req, res) => {
    const reqUrl = req.url || "";
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const bodyText = Buffer.concat(chunks).toString("utf8");

    if (reqUrl.startsWith("/inline.png")) {
      res.writeHead(200, { "content-type": "image/png" });
      res.end(tinyPng);
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    if (reqUrl.startsWith("/cgi-bin/stable_token")) {
      stableTokenHits += 1;
      if (mockWeChatMode === "40164") {
        res.end(JSON.stringify({ errcode: 40164, errmsg: "invalid ip 43.135.88.19 ipv6 ::ffff:43.135.88.19, not in whitelist" }));
        return;
      }
      res.end(JSON.stringify({ access_token: "mock-token-aaaa", expires_in: 7200 }));
      return;
    }
    if (reqUrl.startsWith("/cgi-bin/material/add_material")) {
      res.end(JSON.stringify({ media_id: "wx_thumb_001", url: "https://mmbiz.qpic.cn/cover.png" }));
      return;
    }
    if (reqUrl.startsWith("/cgi-bin/media/uploadimg")) {
      res.end(JSON.stringify({ url: "https://mmbiz.qpic.cn/rewritten_inline.png" }));
      return;
    }
    if (reqUrl.startsWith("/cgi-bin/draft/add")) {
      const parsed = JSON.parse(bodyText);
      lastDraftContent = parsed.articles?.[0]?.content || "";
      res.end(JSON.stringify({ media_id: "wx_draft_001" }));
      return;
    }
    if (reqUrl.startsWith("/cgi-bin/freepublish/submit")) {
      if (mockWeChatMode === "48001") {
        res.end(JSON.stringify({ errcode: 48001, errmsg: "api unauthorized rid: 999" }));
        return;
      }
      res.end(JSON.stringify({ errcode: 0, errmsg: "ok", publish_id: "70001", msg_data_id: "80001" }));
      return;
    }
    res.writeHead(404);
    res.end("{}");
  });
  await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
  const addr = mockServer.address();
  const mockBase = `http://127.0.0.1:${addr.port}`;

  clearLocalWeChatTokenCache();
  const savedCfg = await saveLocalWeChatMpConfig({
    mode: "direct",
    appId: "wx1234567890abcdef",
    appSecret: "test_secret_00000000",
    accountType: "subscription_verified",
    defaultPublishMode: "freepublish",
    apiBaseUrl: mockBase,
  });
  assert.equal(savedCfg.ok, true);
  const summaryJson = JSON.stringify(await getLocalWeChatMpConfigSummary());
  assert.equal(summaryJson.includes("test_secret_00000000"), false, "summary must never echo appSecret");

  const wxPub = await executeLocalWeChatMpPublish({
    title: "公众号全自动发表测试",
    contentHtml: `<p>段落</p><img src="${mockBase}/inline.png" />`,
    coverPath: sampleCover,
    apiBaseUrl: mockBase,
  });
  assert.equal(wxPub.ok, true);
  assert.equal(wxPub.mode, "freepublish");
  assert.equal(wxPub.publishId, "70001");
  assert.equal(wxPub.rewrittenImageCount, 1);
  assert.match(lastDraftContent, /mmbiz\.qpic\.cn\/rewritten_inline\.png/);
  assert.equal(stableTokenHits, 1, "token from save verification should be reused from cache");

  // 40164 IP whitelist error extraction
  clearLocalWeChatTokenCache();
  mockWeChatMode = "40164";
  const wxIpErr = await executeLocalWeChatMpPublish({
    title: "IP Check",
    contentHtml: "<p>Body</p>",
    coverPath: sampleCover,
    apiBaseUrl: mockBase,
  });
  assert.equal(wxIpErr.ok, false);
  assert.equal(wxIpErr.code, "WECHAT_IP_NOT_WHITELISTED");
  assert.equal(wxIpErr.egressIp, "43.135.88.19");

  // 48001 personal account fallback inside AutonomousDripScheduler
  clearLocalWeChatTokenCache();
  mockWeChatMode = "48001";
  const sched5 = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => true,
    nowMs: () => clockMs,
    pacingMs: 0,
    executeWeChatMp: (p) => executeLocalWeChatMpPublish({ ...p, apiBaseUrl: mockBase }),
    dispatchBrowserPublish: async () => ({ ok: true, taskId: "t_wx_browser_draft", targetStatus: "confirmed_draft" }),
  });
  await sched5.enqueue({
    platforms: ["ARTICLE_WEIXIN"],
    title: "Personal Account Fallback Article",
    content: "<p>Body</p>",
    contentType: "article",
    coverPath: sampleCover,
  });
  const t5a = await sched5.tick();
  assert.equal(t5a.reason, "wechat_api_fallback_browser_draft");
  const wxJobAfterFallback = (await sched5.listJobs())[0];
  assert.equal(wxJobAfterFallback.strategy, "due_time_direct");
  assert.equal(wxJobAfterFallback.autoPublish, false);
  const t5b = await sched5.tick();
  assert.equal(t5b.status, "completed");

  await rm(join(tempHome, "autonomous-queue.json"), { force: true });

  // ---- Scenario 6: Cross-platform head-of-line fairness + At-Most-Once pause on uncertain outcomes ----
  clockMs = Date.parse("2026-12-17T00:00:00+08:00");
  let wxAttempt = 0;
  const s6Order = [];
  const sched6 = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => false,
    nowMs: () => clockMs,
    pacingMs: 0,
    dispatchBrowserPublish: async (input) => {
      s6Order.push(input.platform);
      if (input.platform === "VIDEO_KUAISHOU") {
        return { ok: false, reason: "upload_timeout", error: "wsPublicationMediaFailed" };
      }
      if (input.platform === "VIDEO_WEIXINCHANNEL") {
        wxAttempt += 1;
        if (wxAttempt === 1) {
          return { ok: false, reason: "needs_review", error: "wsPublicationInterrupted" };
        }
        return { ok: false, reason: "publish_unconfirmed", error: "wsAutoPublishUnconfirmed" };
      }
      return { ok: true, taskId: `t_s6_${s6Order.length}`, targetStatus: "confirmed_published" };
    },
  });
  await sched6.enqueue({
    startAt: "2026-12-17T03:00:00+08:00",
    intervalMinutes: 120,
    items: [
      { clipId: "K1", title: "KS 1", content: "Body", contentType: "video", platforms: ["VIDEO_KUAISHOU"], videoPath: sampleVideo },
      { clipId: "K2", title: "KS 2", content: "Body", contentType: "video", platforms: ["VIDEO_KUAISHOU"], videoPath: sampleVideo },
      { clipId: "W1", title: "WX 1", content: "Body", contentType: "video", platforms: ["VIDEO_WEIXINCHANNEL"], videoPath: sampleVideo },
      { clipId: "W2", title: "WX 2", content: "Body", contentType: "video", platforms: ["VIDEO_WEIXINCHANNEL"], videoPath: sampleVideo },
      { clipId: "B1", title: "BILI 1", content: "Body", contentType: "video", platforms: ["VIDEO_BILIBILI"], videoPath: sampleVideo },
    ],
  });
  // Tick 1: K1 hits upload_timeout -> ONLY K1 pauses (publish_outcome_uncertain); sibling K2 stays pending
  const t6a = await sched6.tick();
  assert.equal(t6a.platform, "VIDEO_KUAISHOU");
  assert.equal(t6a.status, "paused_human_action");
  assert.equal(t6a.reason, "publish_outcome_uncertain");
  const ksAfterT1 = await sched6.listJobs({ platform: "VIDEO_KUAISHOU" });
  const k1AfterT1 = ksAfterT1.find((j) => j.clipId === "K1");
  const k2AfterT1 = ksAfterT1.find((j) => j.clipId === "K2");
  assert.equal(k1AfterT1.status, "paused_human_action");
  assert.equal(k1AfterT1.humanActionReason, "publish_outcome_uncertain");
  assert.equal(k1AfterT1.attempts, 1, "upload_timeout must not decrement retry attempts");
  assert.equal(k2AfterT1.status, "pending", "clean sibling Kuaishou job must stay pending");

  // Tick 2: K2 runs independently (never pushed to waiting_quota_window by K1) and pauses on its own upload_timeout
  const t6b = await sched6.tick();
  assert.equal(t6b.platform, "VIDEO_KUAISHOU");
  assert.equal(t6b.status, "paused_human_action");
  assert.equal(t6b.reason, "publish_outcome_uncertain");

  // Tick 3: W1 hits wsPublicationInterrupted -> ONLY W1 pauses; attempts stays 1 (NEVER decremented/requeued in 10s)
  const t6c = await sched6.tick();
  assert.equal(t6c.platform, "VIDEO_WEIXINCHANNEL");
  assert.equal(t6c.status, "paused_human_action");
  assert.equal(t6c.reason, "publish_outcome_uncertain");
  const wxAfterInterrupt = await sched6.listJobs({ platform: "VIDEO_WEIXINCHANNEL" });
  const w1AfterInterrupt = wxAfterInterrupt.find((j) => j.clipId === "W1");
  const w2AfterInterrupt = wxAfterInterrupt.find((j) => j.clipId === "W2");
  assert.equal(w1AfterInterrupt.attempts, 1, "wsPublicationInterrupted must not decrement retry attempts");
  assert.ok(w1AfterInterrupt.nextAttemptAtMs > clockMs + 365 * 24 * 3600_000, "uncertain job must not requeue in 10s");
  assert.equal(w2AfterInterrupt.status, "pending", "clean sibling WeixinChannel job must stay pending");

  // Tick 4: W2 hits wsAutoPublishUnconfirmed -> pauses as publish_outcome_uncertain (attempts=1)
  const t6d = await sched6.tick();
  assert.equal(t6d.platform, "VIDEO_WEIXINCHANNEL");
  assert.equal(t6d.status, "paused_human_action");
  assert.equal(t6d.reason, "publish_outcome_uncertain");
  assert.equal(wxAttempt, 2);

  // Tick 5: B1 (healthy platform!) runs and completes cleanly, never blocked by paused K1/K2/W1/W2
  const t6e = await sched6.tick();
  assert.equal(t6e.platform, "VIDEO_BILIBILI");
  assert.equal(t6e.status, "completed");
  const s6All = await sched6.listJobs();
  assert.equal(
    s6All.filter((j) => j.platform !== "VIDEO_BILIBILI").every((j) => j.status === "paused_human_action" && j.attempts === 1),
    true,
    "all uncertain outcomes must stay paused_human_action with attempts=1",
  );

  await rm(join(tempHome, "autonomous-queue.json"), { force: true });

  // ---- Scenario 7: Preserve failed media, auto-restage from sourceMedia, 1h staggered resume & waiting_quota_window cooldown ----
  clockMs = Date.parse("2026-12-17T06:00:00+08:00");
  let s7Mode = "fail";
  const sched7 = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => false,
    nowMs: () => clockMs,
    pacingMs: 0,
    quotaRetryDelayMs: 10 * 60_000,
    uploadTimeoutRetryMs: 10 * 60_000,
    dispatchBrowserPublish: async (input) => {
      if (input.platform === "VIDEO_YOUTUBE" && s7Mode === "quota_limit") {
        return { ok: false, reason: "quota_window_full", error: "quota_window_full" };
      }
      if (input.platform === "VIDEO_YOUTUBE" && s7Mode === "fail") {
        return { ok: false, reason: "composer_not_found", error: "wsPublicationNotStarted" };
      }
      return { ok: true, taskId: `t_s7_${Date.now()}`, targetStatus: "confirmed_published" };
    },
  });

  await sched7.enqueue({
    startAt: "2026-12-17T02:00:00+08:00", // Intentionally in the past relative to 06:00
    intervalMinutes: 60,
    items: [
      {
        clipId: "Y1",
        title: "YT Expired 1",
        content: "Body 1",
        contentType: "video",
        platforms: ["VIDEO_YOUTUBE"],
        videoPath: sampleVideo,
        coverPath: sampleCover,
      },
      {
        clipId: "Y2",
        title: "YT Expired 2",
        content: "Body 2",
        contentType: "video",
        platforms: ["VIDEO_YOUTUBE"],
        videoPath: sampleVideo,
        coverPath: sampleCover,
      },
      {
        clipId: "DOU1",
        title: "Douyin Cancel Target",
        content: "Body D",
        contentType: "video",
        platforms: ["VIDEO_DOUYIN"],
        videoPath: sampleVideo,
      },
    ],
  });

  // Force Y1 & Y2 to exhaust all 3 attempts (DOU1 takes 1 tick; Y1+Y2 take 6 ticks),
  // then cancel DOU1 -> triggers cleanupUnusedMedia()
  const dyCancelJob = (await sched7.listJobs({ platform: "VIDEO_DOUYIN" }))[0];
  assert.ok(dyCancelJob);
  for (let round = 0; round < 8; round++) {
    clockMs += 20 * 60_000;
    await sched7.tick();
  }
  await sched7.cancelJob(dyCancelJob.id);

  const ytFailed = await sched7.listJobs({ platform: "VIDEO_YOUTUBE" });
  assert.equal(
    ytFailed.every((j) => j.status === "failed"),
    true,
    "Both YT jobs must reach failed after 3 attempts",
  );
  assert.equal(
    ytFailed.every((j) => Boolean(j.sourceMedia?.videoPath) && existsSync(j.media.videoPath)),
    true,
    "cleanupUnusedMedia() must preserve staged media of failed jobs and keep sourceMedia",
  );

  // Delete one staged video on disk to simulate legacy bug, then resume with 1h stagger
  await unlink(ytFailed[0].media.videoPath);
  assert.equal(existsSync(ytFailed[0].media.videoPath), false);

  const resumedFailed = await sched7.resumeJobs({ status: "failed", intervalMinutes: 60 });
  assert.equal(resumedFailed.resumed, 2, "resumeJobs({ status: 'failed' }) must re-queue both failed jobs");
  assert.ok(resumedFailed.restaged >= 1, "Missing staged media must auto-restage from sourceMedia");
  assert.equal(resumedFailed.mediaErrors, 0);

  const ytResumed = await sched7.listJobs({ platform: "VIDEO_YOUTUBE" });
  assert.equal(existsSync(ytResumed[0].media.videoPath), true, "Re-staged video file must exist on disk");
  assert.equal(
    ytResumed[0].scheduledAtMs >= clockMs + 125 * 60_000,
    true,
    "Expired native_schedule slot must roll forward >= now + 2h5m",
  );
  assert.equal(
    ytResumed[1].scheduledAtMs - ytResumed[0].scheduledAtMs >= 60 * 60_000,
    true,
    "Resumed failed jobs must stay staggered >= 60m apart",
  );

  // Verify waiting_quota_window siblings also receive 3m cooldown when upstream sibling fails transiently (pre-submit)
  s7Mode = "quota_limit";
  const t7a = await sched7.tick();
  assert.equal(t7a.status, "waiting_quota_window");
  clockMs += 10 * 60_000 + 1000;
  s7Mode = "fail";
  const t7b = await sched7.tick();
  assert.equal(t7b.jobId, ytResumed[0].id);
  const ytAfterCooldown = await sched7.listJobs({ platform: "VIDEO_YOUTUBE" });
  assert.equal(ytAfterCooldown[1].status, "waiting_quota_window");
  assert.equal(
    ytAfterCooldown[1].nextAttemptAtMs >= clockMs + 180_000,
    true,
    "waiting_quota_window sibling must also defer 3m on upstream transient failure",
  );

  await rm(join(tempHome, "autonomous-queue.json"), { force: true });

  // ---- Scenario 8: autoStagger across multiple batches enforces strict >= 60m per-platform slots ----
  clockMs = Date.parse("2026-12-17T10:00:00+08:00");
  const sched8 = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => false,
    nowMs: () => clockMs,
    pacingMs: 0,
    dispatchBrowserPublish: async () => ({ ok: true, taskId: "t_s8", targetStatus: "confirmed_published" }),
  });
  await sched8.enqueue({
    intervalMinutes: 60,
    autoStagger: true,
    platforms: ["VIDEO_WEIXINCHANNEL", "VIDEO_ZHIHU"],
    items: [
      { clipId: "B1_1", title: "Batch 1 Item 1", content: "Body", contentType: "video", videoPath: sampleVideo },
      { clipId: "B1_2", title: "Batch 1 Item 2", content: "Body", contentType: "video", videoPath: sampleVideo },
    ],
  });
  await sched8.enqueue({
    intervalMinutes: 60,
    autoStagger: true,
    platforms: ["VIDEO_WEIXINCHANNEL", "VIDEO_ZHIHU"],
    items: [
      { clipId: "B2_1", title: "Batch 2 Item 1", content: "Body", contentType: "video", videoPath: sampleVideo },
      { clipId: "B2_2", title: "Batch 2 Item 2", content: "Body", contentType: "video", videoPath: sampleVideo },
    ],
  });
  const s8Wx = (await sched8.listJobs({ platform: "VIDEO_WEIXINCHANNEL" })).sort(
    (a, b) => a.scheduledAtMs - b.scheduledAtMs,
  );
  const s8Zh = (await sched8.listJobs({ platform: "VIDEO_ZHIHU" })).sort((a, b) => a.scheduledAtMs - b.scheduledAtMs);
  assert.equal(s8Wx.length, 4);
  assert.equal(s8Zh.length, 4);
  assert.equal(s8Wx[0].scheduledAtMs >= clockMs + 125 * 60_000, true, "autoStagger native first slot >= now+2h5m");
  for (let i = 1; i < 4; i++) {
    assert.equal(
      s8Wx[i].scheduledAtMs - s8Wx[i - 1].scheduledAtMs >= 60 * 60_000,
      true,
      "autoStagger native batches must keep >= 60m gap across batches",
    );
    assert.equal(
      s8Zh[i].scheduledAtMs - s8Zh[i - 1].scheduledAtMs >= 60 * 60_000,
      true,
      "autoStagger due_time_direct batches must keep >= 60m gap across batches",
    );
  }

  await rm(join(tempHome, "autonomous-queue.json"), { force: true });

  // ---- Scenario 9: Smart healReadyJobs (connected-only resume/retry, park unsigned-in failed, non-fatal EXTENSION_NOT_CONNECTED) ----
  clockMs = Date.parse("2026-12-17T23:00:00+08:00");
  let s9Behavior = "timeout_and_gates";
  const sched9 = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => false,
    nowMs: () => clockMs,
    pacingMs: 0,
    dispatchBrowserPublish: async (input) => {
      if (s9Behavior === "timeout_and_gates") {
        if (input.platform === "VIDEO_KUAISHOU" || input.platform === "VIDEO_WEIXINCHANNEL") {
          return { ok: false, reason: "login_required", error: "wsAutoPublishLoginRequiredNote" };
        }
        if (input.platform === "DYNAMIC_X") {
          return { ok: false, reason: "bridge_dispatch_error", error: "EXTENSION_NOT_CONNECTED" };
        }
        if (input.platform === "DYNAMIC_THREADS") {
          return { ok: false, reason: "composer_not_found", error: "composer_not_found" };
        }
      }
      return { ok: true, taskId: `t_s9_${input.platform}`, targetStatus: "confirmed_published" };
    },
  });
  await sched9.enqueue({
    startAt: "2026-12-17T23:00:00+08:00",
    intervalMinutes: 60,
    items: [
      {
        clipId: "KS1",
        title: "Kuaishou Signed In Later",
        content: "Body",
        contentType: "video",
        platforms: ["VIDEO_KUAISHOU"],
        scheduledPublishTime: "2026-12-17T23:00:00+08:00",
        videoPath: sampleVideo,
      },
      {
        clipId: "WX1",
        title: "WeChat Still Signed Out",
        content: "Body",
        contentType: "video",
        platforms: ["VIDEO_WEIXINCHANNEL"],
        scheduledPublishTime: "2026-12-17T23:00:00+08:00",
        videoPath: sampleVideo,
      },
      {
        clipId: "X1",
        title: "X Transient Timeout",
        content: "Body",
        contentType: "dynamic",
        platforms: ["DYNAMIC_X"],
        scheduledPublishTime: "2026-12-17T23:00:00+08:00",
        videoPath: sampleVideo,
      },
      {
        clipId: "TH1",
        title: "Threads Unsigned Fail",
        content: "Body",
        contentType: "dynamic",
        platforms: ["DYNAMIC_THREADS"],
        scheduledPublishTime: "2026-12-17T23:00:00+08:00",
        videoPath: sampleVideo,
      },
    ],
  });
  // Run ticks (explicitly opting into unsafe Meta DOM solely to exercise Threads retry/heal mechanics):
  const prevUnsafeMetaS9 = process.env.POSTPILOT_ALLOW_UNSAFE_META_DOM;
  process.env.POSTPILOT_ALLOW_UNSAFE_META_DOM = "1";
  try {
    for (let i = 0; i < 9; i++) {
      await sched9.tick();
      clockMs += 20 * 60_000;
    }
  } finally {
    if (prevUnsafeMetaS9 === undefined) delete process.env.POSTPILOT_ALLOW_UNSAFE_META_DOM;
    else process.env.POSTPILOT_ALLOW_UNSAFE_META_DOM = prevUnsafeMetaS9;
  }
  const s9X = (await sched9.listJobs({ platform: "DYNAMIC_X" }))[0];
  assert.equal(s9X.status, "pending", "Transient EXTENSION_NOT_CONNECTED must stay pending without burning content attempts");
  assert.equal(s9X.attempts, 0, "Transient EXTENSION_NOT_CONNECTED must keep attempts at 0");
  assert.ok((s9X.transportRetries ?? 0) >= 1, "transportRetries should increment on EXTENSION_NOT_CONNECTED");
  const s9Th = (await sched9.listJobs({ platform: "DYNAMIC_THREADS" }))[0];
  assert.equal(s9Th.status, "failed", "Threads non-transport error must reach failed after 3 attempts");

  // Now run smart heal with Chrome connected to kuaishou + x (but NOT weixinchannel or threads)
  const healRes = await sched9.healReadyJobs({
    connectedPlatformKeys: new Set(["kuaishou", "x"]),
    intervalMinutes: 60,
  });
  assert.equal(healRes.resumed, 1, "Only connected paused platform (kuaishou) must resume");
  assert.equal(healRes.movedFailedToPaused, 1, "Unsigned-in failed core platform (threads) must park in paused_human_action");
  assert.equal(healRes.keptPausedPlatforms.includes("VIDEO_WEIXINCHANNEL"), true);
  assert.equal(healRes.keptPausedPlatforms.includes("DYNAMIC_THREADS"), true);
  const s9KsAfter = (await sched9.listJobs({ platform: "VIDEO_KUAISHOU" }))[0];
  const s9WxAfter = (await sched9.listJobs({ platform: "VIDEO_WEIXINCHANNEL" }))[0];
  const s9ThAfter = (await sched9.listJobs({ platform: "DYNAMIC_THREADS" }))[0];
  assert.equal(s9KsAfter.status, "pending");
  assert.equal(s9WxAfter.status, "paused_human_action");
  assert.equal(s9ThAfter.status, "paused_human_action");

  // Subsequent ticks with healthy dispatch complete kuaishou and x immediately
  s9Behavior = "ok";
  const t9a = await sched9.tick();
  const t9b = await sched9.tick();
  assert.equal(t9a.status, "completed");
  assert.equal(t9b.status, "completed");

  await rm(join(tempHome, "autonomous-queue.json"), { force: true });

  // ---- Scenario 10: healReadyJobs refuses uncertain upload_timeout jobs & leaves clean siblings untouched ----
  clockMs = Date.parse("2026-12-19T10:00:00+08:00");
  let s10Mode = "timeout";
  const sched10 = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => false,
    nowMs: () => clockMs,
    pacingMs: 0,
    dispatchBrowserPublish: async (input) => {
      if (s10Mode === "timeout") {
        return { ok: false, reason: "upload_timeout", error: "wsPublicationMediaFailed" };
      }
      return { ok: true, taskId: `t_s10_${input.platform}`, targetStatus: "confirmed_published" };
    },
  });
  await sched10.enqueue({
    startAt: "2026-12-19T10:00:00+08:00",
    intervalMinutes: 60,
    items: [
      {
        clipId: "ZH_A",
        title: "Zhihu Timeout A",
        content: "Body A",
        contentType: "video",
        platforms: ["VIDEO_ZHIHU"],
        scheduledPublishTime: "2026-12-19T10:00:00+08:00",
        videoPath: sampleVideo,
      },
      {
        clipId: "ZH_B",
        title: "Zhihu Timeout Sibling B",
        content: "Body B",
        contentType: "video",
        platforms: ["VIDEO_ZHIHU"],
        scheduledPublishTime: "2026-12-19T11:00:00+08:00",
        videoPath: sampleVideo,
      },
    ],
  });
  const t10Timeout = await sched10.tick();
  assert.equal(t10Timeout.status, "paused_human_action");
  assert.equal(t10Timeout.reason, "publish_outcome_uncertain");
  const zhBeforeHeal = await sched10.listJobs({ platform: "VIDEO_ZHIHU" });
  const zhA = zhBeforeHeal.find((j) => j.clipId === "ZH_A");
  const zhB = zhBeforeHeal.find((j) => j.clipId === "ZH_B");
  assert.equal(zhA.status, "paused_human_action");
  assert.equal(zhA.humanActionReason, "publish_outcome_uncertain");
  assert.equal(zhA.attempts, 1);
  assert.equal(zhB.status, "pending", "clean sibling must NOT be parked on upload_timeout");

  const heal10 = await sched10.healReadyJobs({
    connectedPlatformKeys: new Set(["zhihu"]),
    intervalMinutes: 60,
  });
  assert.equal(heal10.resumed, 0, "healReadyJobs must refuse to auto-resume upload_timeout uncertain jobs");
  assert.equal(heal10.keptPausedPlatforms.includes("VIDEO_ZHIHU"), true);
  const zhAfterHeal = await sched10.listJobs({ platform: "VIDEO_ZHIHU" });
  assert.equal(zhAfterHeal.find((j) => j.clipId === "ZH_A").status, "paused_human_action");
  assert.equal(zhAfterHeal.find((j) => j.clipId === "ZH_A").attempts, 1);
  assert.equal(zhAfterHeal.find((j) => j.clipId === "ZH_B").status, "pending");
  s10Mode = "ok";
  clockMs += 60 * 60_000;
  const t10Done = await sched10.tick();
  assert.equal(t10Done.jobId, zhB.id);
  assert.equal(t10Done.status, "completed");
  assert.equal(
    (await sched10.listJobs({ platform: "VIDEO_ZHIHU" })).find((j) => j.clipId === "ZH_A").status,
    "paused_human_action",
  );

  // ---- Scenario 11: updateJob edits queued title/tags/schedule/account & sanitizes WeixinChannel short title ----
  await rm(join(tempHome, "autonomous-queue.json"), { force: true });
  clockMs = Date.parse("2026-12-19T12:00:00+08:00");
  const sched11 = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => false,
    nowMs: () => clockMs,
    pacingMs: 0,
    dispatchBrowserPublish: async () => ({ ok: true, taskId: "t_s11", targetStatus: "confirmed_published" }),
  });
  const enq11 = await sched11.enqueue({
    seriesId: "series-crud-11",
    startAt: "2026-12-19T15:00:00+08:00",
    intervalMinutes: 60,
    items: [
      {
        clipId: "W1",
        title: "初始标题测试",
        content: "原始内容",
        contentType: "video",
        platforms: ["VIDEO_WEIXINCHANNEL", "VIDEO_ZHIHU"],
        videoPath: sampleVideo,
      },
    ],
  });
  const wxJob11 = enq11.jobs.find((j) => j.platform === "VIDEO_WEIXINCHANNEL");
  const zhJob11 = enq11.jobs.find((j) => j.platform === "VIDEO_ZHIHU");
  assert.ok(wxJob11 && zhJob11);

  const updWx = await sched11.updateJob(wxJob11.id, {
    title: "净利率 50.7%！软硬一体",
    tags: ["#出海#", "SaaS"],
    accountId: "weixinchannel:slot-2:acct2",
    accountName: "矩阵二号",
    profileId: "slot-2",
    scheduledPublishTime: "2026-12-19T18:30:00+08:00",
  });
  assert.equal(updWx.updated, true);
  assert.equal(/[%！!]/.test(updWx.job.title), false, "WeixinChannel edited short title must stay punctuation-free");
  assert.deepEqual(updWx.job.tags, ["出海", "SaaS"]);
  assert.equal(updWx.job.accountId, "weixinchannel:slot-2:acct2");
  assert.equal(updWx.job.profileId, "slot-2");
  assert.equal(updWx.job.scheduledAtMs, Date.parse("2026-12-19T18:30:00+08:00"));

  // Complete zhJob11 then verify completed job cannot be edited
  const updZhDue = await sched11.updateJob(zhJob11.id, {
    title: "知乎改后标题",
    scheduledPublishTime: clockMs,
  });
  assert.equal(updZhDue.updated, true);
  assert.equal(updZhDue.job.status, "pending");
  const t11 = await sched11.tick();
  assert.equal(t11.status, "completed");
  const completedJob11 = (await sched11.listJobs({ status: "completed" }))[0];
  const editDone = await sched11.updateJob(completedJob11.id, { title: "Should Fail" });
  assert.equal(editDone.updated, false);
  assert.equal(editDone.error, "JOB_NOT_EDITABLE");

  // ---- Scenario 12: cancelJobs batch by platform/seriesId & purgeHistoryJobs keeps active jobs intact ----
  await sched11.enqueue({
    seriesId: "series-batch-12",
    startAt: "2026-12-20T10:00:00+08:00",
    intervalMinutes: 60,
    items: [
      { clipId: "K1", title: "KS 1", content: "B1", contentType: "video", platforms: ["VIDEO_KUAISHOU"], videoPath: sampleVideo },
      { clipId: "K2", title: "KS 2", content: "B2", contentType: "video", platforms: ["VIDEO_KUAISHOU"], videoPath: sampleVideo },
      { clipId: "B1", title: "Bili Keep", content: "B3", contentType: "video", platforms: ["VIDEO_BILIBILI"], videoPath: sampleVideo },
    ],
  });
  const batchCancelled = await sched11.cancelJobs({ platform: "VIDEO_KUAISHOU", seriesId: "series-batch-12" });
  assert.equal(batchCancelled.cancelled, true);
  assert.equal(batchCancelled.cancelledCount, 2, "Must cancel both matching Kuaishou jobs in batch");
  const purged = await sched11.purgeHistoryJobs({ statuses: ["completed", "cancelled"] });
  assert.equal(purged.purgedCount, 3, "Must purge 1 completed + 2 cancelled jobs");
  const remaining12 = await sched11.listJobs();
  assert.equal(
    remaining12.every((j) => j.status !== "completed" && j.status !== "cancelled"),
    true,
    "Purge must remove only terminal jobs while preserving active Bilibili/WeixinChannel jobs",
  );
  assert.equal(remaining12.some((j) => j.platform === "VIDEO_BILIBILI"), true);

  // ---- Scenario 13: Moat 1 — Zero Profile Self-Forwarding Loop Guard ----
  assert.equal(
    isSelfProfileForwardLoop("browser-e576621e", "browser-e576621e", false),
    true,
    "Same caller & target profile must be detected as a self-forwarding loop",
  );
  assert.equal(
    isSelfProfileForwardLoop("browser-e576621e", "slot-2", true),
    true,
    "Already-forwarded command must be blocked at max hop count 1",
  );
  assert.equal(
    isSelfProfileForwardLoop("browser-e576621e", "slot-2", false),
    false,
    "Distinct target profile on first hop must be allowed",
  );
  assert.equal(
    isSelfProfileForwardLoop("browser-e576621e", "", false),
    true,
    "Empty target profile must be rejected",
  );

  // ---- Scenario 14: Moat 3 — Global Official API Engine (YouTube/LinkedIn/X + 0600 + Masked Summary) ----
  clearLocalOfficialApiTokenCache();
  let ytUploadPutHit = false;
  let ytThumbHit = false;
  let ytCommentText = "";
  let liCommentText = "";
  let xReplyParentId = "";
  mockOfficialServer = createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString("utf8");
    const addr = mockOfficialServer.address();
    const base = `http://127.0.0.1:${addr.port}`;

    if (req.method === "POST" && reqUrl.pathname === "/oauth2/token") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ access_token: "ya29_refreshed_mock_token", expires_in: 3600 }));
      return;
    }
    if (req.method === "GET" && reqUrl.pathname === "/youtube/v3/channels") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ items: [{ id: "UC_MOCK", snippet: { title: "PostPilot Official" } }] }));
      return;
    }
    if (req.method === "POST" && reqUrl.pathname === "/upload/youtube/v3/videos") {
      res.writeHead(200, {
        location: `${base}/upload/session/yt_1`,
        "content-type": "application/json",
      });
      res.end("{}");
      return;
    }
    if (req.method === "PUT" && reqUrl.pathname === "/upload/session/yt_1") {
      ytUploadPutHit = true;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "ytVid999" }));
      return;
    }
    if (req.method === "POST" && reqUrl.pathname === "/upload/youtube/v3/thumbnails/set") {
      ytThumbHit = true;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ items: [{ default: { url: "https://i.ytimg.com/vi/ytVid999/default.jpg" } }] }));
      return;
    }
    if (req.method === "POST" && reqUrl.pathname === "/youtube/v3/commentThreads") {
      const parsed = JSON.parse(rawBody || "{}");
      ytCommentText = parsed?.snippet?.topLevelComment?.snippet?.textOriginal || "";
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "ytComment1" }));
      return;
    }
    if (req.method === "GET" && reqUrl.pathname === "/v2/userinfo") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ sub: "member_abc", name: "Clark" }));
      return;
    }
    if (req.method === "POST" && reqUrl.pathname === "/v2/ugcPosts") {
      res.writeHead(201, { "content-type": "application/json", "x-restli-id": "urn:li:share:777" });
      res.end(JSON.stringify({ id: "urn:li:share:777" }));
      return;
    }
    if (req.method === "POST" && reqUrl.pathname.startsWith("/v2/socialActions/") && reqUrl.pathname.endsWith("/comments")) {
      const parsed = JSON.parse(rawBody || "{}");
      liCommentText = parsed?.message?.text || "";
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "liComment1" }));
      return;
    }
    if (req.method === "GET" && reqUrl.pathname === "/2/users/me") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: { id: "x_user_1", username: "postpilot_ai" } }));
      return;
    }
    if (req.method === "POST" && reqUrl.pathname === "/2/tweets") {
      const parsed = JSON.parse(rawBody || "{}");
      if (parsed?.reply?.in_reply_to_tweet_id) {
        xReplyParentId = parsed.reply.in_reply_to_tweet_id;
        res.writeHead(201, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: { id: "1900000000000000101", text: parsed.text } }));
        return;
      }
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: { id: "1900000000000000100", text: parsed.text } }));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not_found", path: reqUrl.pathname }));
  });
  await new Promise((resolve) => mockOfficialServer.listen(0, "127.0.0.1", resolve));
  const officialPort = mockOfficialServer.address().port;
  const officialBase = `http://127.0.0.1:${officialPort}`;

  const savedYt = await saveLocalOfficialApiConfig({
    provider: "youtube",
    label: "YT Main",
    clientId: "yt_client_secret_id_12345",
    clientSecret: "yt_client_secret_value_67890",
    refreshToken: "yt_refresh_super_secret_token",
    apiBaseUrl: officialBase,
    uploadBaseUrl: officialBase,
    tokenUrl: `${officialBase}/oauth2/token`,
    verify: true,
  });
  assert.equal(savedYt.verified, true, "YouTube OAuth refresh + channels verify must succeed");

  const savedLi = await saveLocalOfficialApiConfig({
    provider: "linkedin",
    label: "LI Founder",
    accessToken: "li_access_super_secret_token",
    apiBaseUrl: officialBase,
    verify: true,
  });
  assert.equal(savedLi.verified, true, "LinkedIn userinfo verify must succeed");

  const savedX = await saveLocalOfficialApiConfig({
    provider: "x",
    label: "X Official",
    accessToken: "x_access_super_secret_token",
    apiBaseUrl: officialBase,
    verify: true,
  });
  assert.equal(savedX.verified, true, "X /2/users/me verify must succeed");

  const officialFileStat = await stat(join(tempHome, "official-apis.json"));
  assert.equal(officialFileStat.mode & 0o777, 0o600, "official-apis.json must be strictly 0600");
  const officialSummary = await getLocalOfficialApiConfigSummary();
  const officialSummaryJson = JSON.stringify(officialSummary);
  assert.equal(officialSummaryJson.includes("yt_refresh_super_secret_token"), false, "Must never echo raw refreshToken");
  assert.equal(officialSummaryJson.includes("li_access_super_secret_token"), false, "Must never echo raw LinkedIn token");
  assert.equal(officialSummaryJson.includes("x_access_super_secret_token"), false, "Must never echo raw X token");
  assert.equal(officialSummary.connectors.length, 3);

  const ytRes = await executeLocalOfficialApiPublish({
    platform: "VIDEO_YOUTUBE",
    title: "PostPilot Launch",
    content: "Open-source multi-platform publishing",
    videoPath: sampleVideo,
    coverPath: sampleCover,
    firstComment: "GitHub: https://github.com/postpilot/postpilot",
  });
  assert.equal(ytRes.ok, true);
  assert.equal(ytRes.remoteId, "ytVid999");
  assert.equal(ytRes.url, "https://youtu.be/ytVid999");
  assert.equal(ytRes.firstCommentId, "ytComment1");
  assert.equal(ytUploadPutHit, true);
  assert.equal(ytThumbHit, true);
  assert.equal(ytCommentText, "GitHub: https://github.com/postpilot/postpilot");

  const liRes = await executeLocalOfficialApiPublish({
    platform: "DYNAMIC_LINKEDIN",
    content: "PostPilot ships local-first multi-channel publishing.",
    firstComment: "Try it free: https://github.com/postpilot/postpilot",
  });
  assert.equal(liRes.ok, true);
  assert.equal(liRes.remoteId, "urn:li:share:777");
  assert.equal(liRes.firstCommentId, "liComment1");
  assert.equal(liCommentText, "Try it free: https://github.com/postpilot/postpilot");

  const xRes = await executeLocalOfficialApiPublish({
    platform: "DYNAMIC_X",
    content: "PostPilot 60s launch demo",
    firstComment: "Repo link in thread: https://github.com/postpilot/postpilot",
  });
  assert.equal(xRes.ok, true);
  assert.equal(xRes.remoteId, "1900000000000000100");
  assert.equal(xRes.firstCommentId, "1900000000000000101");
  assert.equal(xReplyParentId, "1900000000000000100");

  await deleteLocalOfficialApiConfig();

  // ---- Scenario 15: Moat 3 — Seamless Dual-Track Fallback (YouTube Daily Quota + X Media -> Local Browser) ----
  await rm(join(tempHome, "autonomous-queue.json"), { force: true });
  clockMs = Date.parse("2026-12-20T10:00:00+08:00");
  const fallbackBrowserHits = [];
  const sched15 = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => false,
    isOfficialApiConfigured: async (plat) => plat === "VIDEO_YOUTUBE" || plat === "DYNAMIC_X",
    executeOfficialApi: async (params) => {
      if (params.platform === "VIDEO_YOUTUBE") {
        return {
          ok: false,
          provider: "youtube",
          code: "QUOTA_EXCEEDED",
          errmsg: "quotaExceeded",
          fallbackToBrowser: true,
        };
      }
      return {
        ok: false,
        provider: "x",
        code: "X_MEDIA_BROWSER_FALLBACK",
        errmsg: "Media posts use local browser",
        fallbackToBrowser: true,
      };
    },
    dispatchBrowserPublish: async (input) => {
      fallbackBrowserHits.push(input.platform);
      return {
        ok: true,
        taskId: `t_fb_${input.platform}`,
        targetStatus: "confirmed_published",
        url:
          input.platform === "VIDEO_YOUTUBE"
            ? "https://youtu.be/fbVideo01"
            : "https://x.com/postpilot/status/999000111",
      };
    },
    nowMs: () => clockMs,
    pacingMs: 0,
  });
  const enq15 = await sched15.enqueue({
    startAt: "2026-12-20T10:00:00+08:00",
    items: [
      {
        title: "YT Quota Fallback",
        content: "Demo",
        contentType: "video",
        platforms: ["VIDEO_YOUTUBE"],
        videoPath: sampleVideo,
      },
      {
        title: "X Media Fallback",
        content: "Demo with image",
        contentType: "dynamic",
        platforms: ["DYNAMIC_X"],
        imagePaths: [sampleCover],
      },
    ],
  });
  assert.equal(enq15.jobs.every((j) => j.strategy === "official_api"), true, "Both must start on official_api");

  const fbTick1 = await sched15.tick();
  assert.equal(fbTick1.reason, "official_api_fallback_browser");
  const ytAfterFb = (await sched15.listJobs({ platform: "VIDEO_YOUTUBE" }))[0];
  assert.equal(ytAfterFb.strategy, "native_schedule");
  assert.equal(ytAfterFb.attempts, 0, "Zero attempt penalty on YouTube official API fallback");
  assert.equal(ytAfterFb.status, "pending");

  const fbTick2 = await sched15.tick();
  assert.equal(fbTick2.status, "completed");

  const fbBeforeDue = await sched15.tick();
  assert.equal(fbBeforeDue.processed, 0, "Non-YouTube official_api job must wait until scheduledAtMs");
  clockMs += 60 * 60_000;

  const fbTick3 = await sched15.tick();
  assert.equal(fbTick3.reason, "official_api_fallback_browser");
  const xAfterFb = (await sched15.listJobs({ platform: "DYNAMIC_X" }))[0];
  assert.equal(xAfterFb.strategy, "due_time_direct");
  assert.equal(xAfterFb.attempts, 0, "Zero attempt penalty on X official API fallback");
  assert.equal(xAfterFb.status, "pending");

  const fbTick4 = await sched15.tick();
  assert.equal(fbTick4.status, "completed");
  assert.deepEqual([...fallbackBrowserHits].sort(), ["DYNAMIC_X", "VIDEO_YOUTUBE"]);

  // ---- Scenario 16: Moat 2 — Auto First-Comment CTA (In-Tab Immediate, Deferred Follow-Up, Non-Fatal Failure) ----
  await rm(join(tempHome, "autonomous-queue.json"), { force: true });
  clockMs = Date.parse("2026-12-20T12:00:00+08:00");
  const dispatchedComments = [];
  let commentMode = "ok";
  const sched16 = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => false,
    isOfficialApiConfigured: async () => false,
    dispatchBrowserPublish: async (input) => {
      if (input.platform === "DYNAMIC_X") {
        // Extension already posted first comment inline!
        return {
          ok: true,
          taskId: "t_fc_x",
          targetStatus: "confirmed_published",
          url: "https://x.com/postpilot/status/1234567890",
          firstCommentStatus: "posted",
          firstCommentReason: "x_first_comment_posted",
        };
      }
      if (input.platform === "VIDEO_BILIBILI") {
        return {
          ok: true,
          taskId: "t_fc_bili",
          targetStatus: "confirmed_published",
          url: "https://www.bilibili.com/video/BV1postpilot99",
        };
      }
      return {
        ok: true,
        taskId: "t_fc_li",
        targetStatus: "confirmed_published",
        url: "https://www.linkedin.com/feed/update/urn:li:activity:8888",
      };
    },
    dispatchFirstComment: async (input) => {
      dispatchedComments.push(input);
      if (commentMode === "throw") {
        throw new Error("comment_box_timeout");
      }
      return { ok: true, status: "posted", commentId: `fc_${dispatchedComments.length}`, reason: "posted" };
    },
    nowMs: () => clockMs,
    pacingMs: 0,
  });

  const prevUnsafeMetaS16 = process.env.POSTPILOT_ALLOW_UNSAFE_META_DOM;
  process.env.POSTPILOT_ALLOW_UNSAFE_META_DOM = "1";
  try {
    await sched16.enqueue({
      items: [
        {
          title: "X Inline Comment",
          content: "Check link below",
          contentType: "dynamic",
          platforms: ["DYNAMIC_X"],
          scheduledPublishTime: clockMs,
          firstComment: "Repo: https://github.com/postpilot/postpilot",
        },
        {
          title: "Bili Scheduled Follow-Up",
          content: "Scheduled 3h later",
          contentType: "video",
          platforms: ["VIDEO_BILIBILI"],
          scheduledPublishTime: clockMs + 3 * 60 * 60_000,
          videoPath: sampleVideo,
          firstComment: "Bili CTA: https://github.com/postpilot/postpilot",
        },
        {
          title: "Threads Non-Fatal Comment Error",
          content: "Main post must survive comment error",
          contentType: "dynamic",
          platforms: ["DYNAMIC_THREADS"],
          scheduledPublishTime: clockMs,
          firstComment: "Threads CTA: https://github.com/postpilot/postpilot",
        },
        {
          title: "LI Ban Protection Block",
          content: "Must never inject LinkedIn DOM without official API",
          contentType: "dynamic",
          platforms: ["DYNAMIC_LINKEDIN"],
          scheduledPublishTime: clockMs,
        },
      ],
    });

    // Tick 1: X (in-tab posted -> must NOT double-call dispatchFirstComment)
    // Tick 2: Bilibili (future scheduled with direct URL -> scheduled_followup)
    // Tick 3: Threads (explicit unsafe opt-in solely to test non-fatal comment error)
    // Tick 4: LinkedIn (without Official API -> blocked from browser DOM injection, paused_human_action)
    commentMode = "throw";
    await sched16.tick();
    await sched16.tick();
    await sched16.tick();
    await sched16.tick();
  } finally {
    if (prevUnsafeMetaS16 === undefined) delete process.env.POSTPILOT_ALLOW_UNSAFE_META_DOM;
    else process.env.POSTPILOT_ALLOW_UNSAFE_META_DOM = prevUnsafeMetaS16;
  }

  const jobs16 = await sched16.listJobs();
  const xJob16 = jobs16.find((j) => j.platform === "DYNAMIC_X");
  const biliJob16 = jobs16.find((j) => j.platform === "VIDEO_BILIBILI");
  const threadsJob16 = jobs16.find((j) => j.platform === "DYNAMIC_THREADS");
  const liJob16 = jobs16.find((j) => j.platform === "DYNAMIC_LINKEDIN");

  assert.equal(xJob16?.status, "completed");
  assert.equal(xJob16?.firstCommentStatus, "posted");
  assert.equal(
    dispatchedComments.some((c) => c.platform === "DYNAMIC_X"),
    false,
    "In-tab posted first comment must not be duplicated",
  );

  assert.equal(biliJob16?.status, "completed");
  assert.equal(biliJob16?.firstCommentStatus, "scheduled_followup");
  assert.equal(biliJob16?.firstCommentDueAtMs, biliJob16.scheduledAtMs + 2 * 60_000);

  assert.equal(threadsJob16?.status, "completed", "Comment failure must NEVER fail an already-published main post");
  assert.equal(threadsJob16?.firstCommentStatus, "failed");
  assert.match(threadsJob16?.firstCommentError || "", /comment_box_timeout/);

  assert.equal(liJob16?.status, "paused_human_action", "LinkedIn without Official API must be blocked from browser DOM injection");
  assert.equal(liJob16?.lastReason, "linkedin_dom_blocked_ban_protection");

  // Advance clock past Bilibili scheduled publish time + 2 min -> sweep must fire follow-up comment!
  commentMode = "ok";
  clockMs = biliJob16.firstCommentDueAtMs + 1000;
  const followupTick = await sched16.tick();
  assert.equal(followupTick.processed, 1);
  assert.equal(followupTick.reason, "first_comment_posted");
  const biliAfter = (await sched16.listJobs({ platform: "VIDEO_BILIBILI" }))[0];
  assert.equal(biliAfter.firstCommentStatus, "posted");
  assert.equal(biliAfter.firstCommentId, "fc_2");

  // Default Meta Ban Protection check (no unsafe env flag): IG/FB/Threads must pause with meta_dom_blocked_ban_protection
  await rm(join(tempHome, "autonomous-queue.json"), { force: true });
  delete process.env.POSTPILOT_ALLOW_UNSAFE_META_DOM;
  let metaDomDispatched = 0;
  const schedMetaGuard = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => false,
    isOfficialApiConfigured: async () => false,
    dispatchBrowserPublish: async () => {
      metaDomDispatched += 1;
      return { ok: true, taskId: "must_not_run", targetStatus: "confirmed_published" };
    },
    nowMs: () => clockMs,
    pacingMs: 0,
  });
  await schedMetaGuard.enqueue({
    items: [
      { title: "IG guard", content: "x", contentType: "dynamic", platforms: ["DYNAMIC_INSTAGRAM"], scheduledPublishTime: clockMs },
      { title: "FB guard", content: "x", contentType: "dynamic", platforms: ["DYNAMIC_FACEBOOK"], scheduledPublishTime: clockMs },
      { title: "TH guard", content: "x", contentType: "dynamic", platforms: ["DYNAMIC_THREADS"], scheduledPublishTime: clockMs },
    ],
  });
  for (let i = 0; i < 3; i++) {
    const res = await schedMetaGuard.tick();
    assert.equal(res.status, "paused_human_action");
    assert.equal(res.reason, "meta_dom_blocked_ban_protection");
  }
  assert.equal(metaDomDispatched, 0, "Meta channels must never fall back to DOM injection by default");

  console.log("PASS verify-autonomous-scheduler (16/16 scenarios verified in isolated POSTPILOT_HOME)");
} finally {
  if (mockOfficialServer) await new Promise((resolve) => mockOfficialServer.close(resolve));
  if (mockServer) await new Promise((resolve) => mockServer.close(resolve));
  await rm(tempHome, { recursive: true, force: true });
}
