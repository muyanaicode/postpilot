#!/usr/bin/env node
/**
 * Isolated verification suite for Option A:
 * 1) 15-platform rate-limit SSOT completeness
 * 2) Cross-platform fair Round-Robin + 60m per-platform upload cooldown (eliminates burst uploads)
 * 3) Per-(platform, accountId) 24h rolling anti-shadowban daily safety cap isolation
 * 4) Multi-day rebalanceQueue() spacing across 24h safety windows
 */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AutonomousDripScheduler } from "../agent/dist/bridge/scheduler.js";
import { getPlatformRateLimitPolicy, listPlatformRateLimits } from "../agent/dist/core/rate-limits.js";
import { buildSyntheticMp4 } from "./lib/synthetic-media.mjs";

const tempHome = await mkdtemp(join(tmpdir(), "postpilot-rate-limits-"));
process.env.POSTPILOT_HOME = tempHome;
const sampleVideo = join(tempHome, "clip.mp4");
await writeFile(sampleVideo, buildSyntheticMp4({ durationSec: 12.5, width: 1080, height: 1920 }));

try {
  // ---- Scenario 1: 15-platform SSOT completeness ----
  const policies = listPlatformRateLimits();
  assert.equal(policies.length, 15, "Must define all 15 core platforms");
  for (const p of policies) {
    assert.ok(p.safeDailyMax >= 1, `${p.accountKey} safeDailyMax >= 1`);
    assert.equal(p.minIntervalMinutes, 60, `${p.accountKey} minIntervalMinutes === 60`);
    assert.ok(p.nameZh && p.nameEn && p.noteZh && p.noteEn);
  }
  assert.equal(getPlatformRateLimitPolicy("VIDEO_ZHIHU").safeDailyMax, 3);
  assert.equal(getPlatformRateLimitPolicy("VIDEO_REDNOTE").safeDailyMax, 3);
  assert.equal(getPlatformRateLimitPolicy("VIDEO_WEIXINCHANNEL").safeDailyMax, 5);
  assert.equal(getPlatformRateLimitPolicy("VIDEO_BILIBILI").maxActiveNativeSchedules, 7);
  assert.equal(getPlatformRateLimitPolicy("VIDEO_KUAISHOU").safeDailyMax, 4);
  assert.equal(getPlatformRateLimitPolicy("VIDEO_WEIBO").safeDailyMax, 15);
  assert.equal(getPlatformRateLimitPolicy("DYNAMIC_X").safeDailyMax, 15);

  // ---- Scenario 2: Cross-platform fair Round-Robin + 60m per-platform upload cooldown ----
  let clockMs = Date.parse("2026-12-17T10:00:00+08:00");
  const dispatchedOrder = [];
  const sched2 = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => false,
    nowMs: () => clockMs,
    pacingMs: 0,
    perPlatformUploadCooldownMs: 60 * 60_000,
    dispatchBrowserPublish: async (input) => {
      dispatchedOrder.push({ at: clockMs, platform: input.platform });
      return { ok: true, taskId: `t_${dispatchedOrder.length}`, targetStatus: "confirmed_published" };
    },
  });

  await sched2.enqueue({
    startAt: "2026-12-17T13:00:00+08:00",
    intervalMinutes: 60,
    platforms: ["VIDEO_DOUYIN", "VIDEO_WEIXINCHANNEL", "VIDEO_YOUTUBE"],
    items: [
      { clipId: "C1", title: "测试短标题一二三", content: "Body 1", contentType: "video", videoPath: sampleVideo },
      { clipId: "C2", title: "测试短标题四五六", content: "Body 2", contentType: "video", videoPath: sampleVideo },
    ],
  });

  // At T=10:00, each of the 3 platforms should dispatch exactly 1 item in Round-Robin order
  const r1 = await sched2.tick();
  const r2 = await sched2.tick();
  const r3 = await sched2.tick();
  const r4 = await sched2.tick();
  assert.equal(r1.processed, 1);
  assert.equal(r2.processed, 1);
  assert.equal(r3.processed, 1);
  assert.equal(
    new Set([r1.platform, r2.platform, r3.platform]).size,
    3,
    "All 3 platforms must each get 1 slot before any platform gets a 2nd slot",
  );
  assert.equal(r4.processed, 0, "4th immediate tick must wait on 60m per-platform upload cooldown");

  // Advance clock +61m -> all 3 platforms dispatch their 2nd item
  clockMs += 61 * 60_000;
  const r5 = await sched2.tick();
  const r6 = await sched2.tick();
  const r7 = await sched2.tick();
  assert.equal(new Set([r5.platform, r6.platform, r7.platform]).size, 3);
  assert.equal(sched2.getSummary().completed, 6);

  await rm(join(tempHome, "autonomous-queue.json"), { force: true });

  // ---- Scenario 3: Per-account 24h rolling safeDailyMax isolation (Zhihu cap = 3/day) ----
  clockMs = Date.parse("2026-12-17T10:00:00+08:00");
  const zhDispatches = [];
  const sched3 = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => false,
    nowMs: () => clockMs,
    pacingMs: 0,
    perPlatformUploadCooldownMs: 60 * 60_000,
    dispatchBrowserPublish: async (input) => {
      zhDispatches.push({ at: clockMs, accountId: input.accountId });
      return { ok: true, taskId: `zh_${zhDispatches.length}`, targetStatus: "confirmed_published" };
    },
  });

  await sched3.enqueue({
    startAt: "2026-12-17T10:00:00+08:00",
    intervalMinutes: 60,
    platforms: ["VIDEO_ZHIHU"],
    platformAccounts: { VIDEO_ZHIHU: [{ accountId: "zh:acctA", accountName: "知乎主号" }] },
    items: [
      { clipId: "Z1", title: "Z1", content: "B1", contentType: "video", videoPath: sampleVideo },
      { clipId: "Z2", title: "Z2", content: "B2", contentType: "video", videoPath: sampleVideo },
      { clipId: "Z3", title: "Z3", content: "B3", contentType: "video", videoPath: sampleVideo },
      { clipId: "Z4", title: "Z4", content: "B4", contentType: "video", videoPath: sampleVideo },
    ],
  });
  await sched3.enqueue({
    startAt: "2026-12-17T13:00:00+08:00",
    intervalMinutes: 60,
    platforms: ["VIDEO_ZHIHU"],
    platformAccounts: { VIDEO_ZHIHU: [{ accountId: "zh:acctB", accountName: "知乎二号" }] },
    items: [{ clipId: "ZB1", title: "ZB1", content: "BB1", contentType: "video", videoPath: sampleVideo }],
  });

  // 10:00, 11:00, 12:00 -> acctA completes 3/3 safe daily cap
  assert.equal((await sched3.tick()).status, "completed");
  clockMs += 60 * 60_000;
  assert.equal((await sched3.tick()).status, "completed");
  clockMs += 60 * 60_000;
  assert.equal((await sched3.tick()).status, "completed");

  // 13:00 -> acctA's 4th post hits daily_safety_cap_3, while acctB's 1st post dispatches immediately!
  clockMs += 60 * 60_000;
  const tAt13 = await sched3.tick();
  assert.equal(tAt13.processed, 1);
  assert.equal(zhDispatches.at(-1)?.accountId, "zh:acctB", "Second account must not be blocked by first account's 24h cap");
  const tAfterB = await sched3.tick();
  assert.equal(tAfterB.processed, 0, "acctA 4th post must wait until 24h window reopens");
  const z4 = (await sched3.listJobs({ platform: "VIDEO_ZHIHU" })).find((j) => j.clipId === "Z4");
  assert.equal(z4?.status, "waiting_quota_window");
  assert.equal(z4?.lastReason, "daily_safety_cap_3");

  // Next day 10:02 (24h + 2m after 10:00) -> acctA 4th post succeeds!
  clockMs = Date.parse("2026-12-18T10:02:00+08:00");
  const tNextDay = await sched3.tick();
  assert.equal(tNextDay.processed, 1);
  assert.equal(tNextDay.status, "completed");

  await rm(join(tempHome, "autonomous-queue.json"), { force: true });

  // ---- Scenario 4: rebalanceQueue() multi-day 1h spacing across safeDailyMax ----
  clockMs = Date.parse("2026-12-17T14:00:00+08:00");
  const sched4 = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => false,
    nowMs: () => clockMs,
    pacingMs: 0,
    perPlatformUploadCooldownMs: 60 * 60_000,
    dispatchBrowserPublish: async () => ({ ok: true, taskId: "t_s4", targetStatus: "confirmed_published" }),
  });

  await sched4.enqueue({
    startAt: "2026-12-17T14:00:00+08:00",
    intervalMinutes: 60,
    platforms: ["VIDEO_WEIXINCHANNEL", "VIDEO_REDNOTE"],
    items: Array.from({ length: 7 }, (_, idx) => ({
      clipId: `R${idx + 1}`,
      title: `合规视频标题第${idx + 1}条`,
      content: `Body ${idx + 1}`,
      contentType: "video",
      videoPath: sampleVideo,
    })),
  });

  const rebalanced = await sched4.rebalanceQueue({ intervalMinutes: 60 });
  assert.equal(rebalanced.rebalanced, 14);
  const wxJobs = (await sched4.listJobs({ platform: "VIDEO_WEIXINCHANNEL" })).sort(
    (a, b) => a.nextAttemptAtMs - b.nextAttemptAtMs,
  );
  const redJobs = (await sched4.listJobs({ platform: "VIDEO_REDNOTE" })).sort(
    (a, b) => a.nextAttemptAtMs - b.nextAttemptAtMs,
  );
  // WeChat Channels safeDailyMax = 5 -> jobs[0..4] on Day 1 (1h apart), jobs[5..6] >= Day 1[0] + 24h
  assert.equal(wxJobs[0].status, "pending");
  assert.equal(wxJobs[1].nextAttemptAtMs - wxJobs[0].nextAttemptAtMs, 60 * 60_000);
  assert.equal(wxJobs[4].nextAttemptAtMs - wxJobs[0].nextAttemptAtMs, 4 * 60 * 60_000);
  assert.ok(wxJobs[5].nextAttemptAtMs >= wxJobs[0].nextAttemptAtMs + 24 * 60 * 60_000, "6th WX job must roll to Day 2");
  // RedNote safeDailyMax = 3 -> jobs[0..2] on Day 1, jobs[3..5] on Day 2, job[6] on Day 3
  assert.equal(redJobs[0].status, "pending");
  assert.ok(redJobs[3].nextAttemptAtMs >= redJobs[0].nextAttemptAtMs + 24 * 60 * 60_000, "4th RedNote job must roll to Day 2");
  assert.ok(redJobs[6].nextAttemptAtMs >= redJobs[3].nextAttemptAtMs + 24 * 60 * 60_000, "7th RedNote job must roll to Day 3");

  console.log("PASS verify-platform-rate-limits (4/4 Option A scenarios verified in isolated POSTPILOT_HOME)");
} finally {
  await rm(tempHome, { recursive: true, force: true });
}
