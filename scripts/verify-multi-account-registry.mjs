#!/usr/bin/env node
/**
 * Deterministic verification gate for PostPilot Multi-Account Registry, Multi-Profile Bridge
 * sessions, Multi-WeChat Official API accounts, and Per-Account Quota Isolation.
 * Runs in an isolated temp POSTPILOT_HOME so live ~/.postpilot state is never touched.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tempHome = mkdtempSync(join(tmpdir(), "postpilot-multi-account-"));
process.env.POSTPILOT_HOME = tempHome;

const { ConnectedAccountsRegistry } = await import("../agent/dist/bridge/accounts-registry.js");
const { AutonomousDripScheduler } = await import("../agent/dist/bridge/scheduler.js");
const {
  getLocalWeChatMpConfigSummary,
  saveLocalWeChatMpConfig,
  deleteLocalWeChatMpConfig,
  readLocalWeChatMpConfig,
} = await import("../agent/dist/engines/wechat-mp.js");

try {
  // 1) Multiple browser profile spaces with identical extensionId holding 2 distinct Bilibili accounts simultaneously
  const registry = new ConnectedAccountsRegistry();
  await registry.syncProfileProbedAccounts({
    profileId: "profile-default",
    profileLabel: "默认空间",
    probedAccounts: {
      bilibili: { accountId: "10001", username: "沐言AI", profileUrl: "https://space.bilibili.com/10001" },
      douyin: { accountId: "dy_main", username: "沐言AI抖音" },
    },
  });
  await registry.syncProfileProbedAccounts({
    profileId: "slot-2",
    profileLabel: "矩阵二号",
    probedAccounts: {
      bilibili: { accountId: "20002", username: "大勇出海号", profileUrl: "https://space.bilibili.com/20002" },
    },
  });

  // 2) Multiple WeChat Official API accounts saved without overwriting each other
  const wx1 = await saveLocalWeChatMpConfig({
    mode: "console_proxy",
    label: "沐言AI服务号",
    appId: "wx1111111111111111",
    consoleOrigin: "https://console.paibaowork.com",
    pairKey: `pp_pair_${"a".repeat(48)}`,
    verify: false,
  });
  const wx2 = await saveLocalWeChatMpConfig({
    mode: "console_proxy",
    label: "派宝出海订阅号",
    appId: "wx2222222222222222",
    consoleOrigin: "https://console.paibaowork.com",
    pairKey: `pp_pair_${"a".repeat(48)}`,
    verify: false,
  });
  assert.equal(wx1.ok, true);
  assert.equal(wx2.ok, true);
  const wxSummary = await getLocalWeChatMpConfigSummary();
  assert.equal(wxSummary.configured, true);
  assert.equal(wxSummary.accounts?.length, 2, "must retain both WeChat Official API accounts");
  const resolvedWx2 = await readLocalWeChatMpConfig("weixin:api:wx2222222222222222");
  assert.equal(resolvedWx2?.label, "派宝出海订阅号");

  // 3) Snapshot merges all profiles + multi-WeChat API + standby state when slot-2 is closed
  const snapOnline = await registry.buildSnapshot({
    activeSessions: [
      { profileId: "profile-default", profileLabel: "默认空间", extensionId: "lllajmogfgmcijonekdncpcklfoamcig", lastContact: Date.now() },
      { profileId: "slot-2", profileLabel: "矩阵二号", extensionId: "lllajmogfgmcijonekdncpcklfoamcig", lastContact: Date.now() },
    ],
    wechatAccounts: wxSummary.accounts ?? [],
  });
  const biliGroup = snapOnline.connectedPlatforms.find((g) => g.accountKey === "bilibili");
  assert.equal(biliGroup?.accounts.length, 2, "Bilibili must expose both connected accounts");
  assert.deepEqual(
    biliGroup?.accounts.map((a) => a.username),
    ["沐言AI", "大勇出海号"],
  );
  assert.equal(biliGroup?.accounts.every((a) => a.state === "connected"), true);

  const wxGroup = snapOnline.connectedPlatforms.find((g) => g.accountKey === "weixin");
  assert.equal(wxGroup?.accounts.length, 2, "WeChat must expose both official API accounts");

  // When slot-2 window closes, its account transitions to standby (auto-wake) while primary stays connected
  const snapStandby = await registry.buildSnapshot({
    activeSessions: [
      { profileId: "profile-default", profileLabel: "默认空间", extensionId: "lllajmogfgmcijonekdncpcklfoamcig", lastContact: Date.now() },
    ],
    wechatAccounts: wxSummary.accounts ?? [],
  });
  const biliStandby = snapStandby.connectedPlatforms.find((g) => g.accountKey === "bilibili");
  assert.equal(biliStandby?.accounts.find((a) => a.profileId === "profile-default")?.state, "connected");
  assert.equal(biliStandby?.accounts.find((a) => a.profileId === "slot-2")?.state, "standby");

  // 4) Independent per-account quota isolation in AutonomousDripScheduler (Bilibili 7-slot cap + profileId routing)
  const dispatched = [];
  let fakeNow = Date.parse("2026-12-20T00:00:00.000Z");
  const scheduler = new AutonomousDripScheduler({
    nowMs: () => fakeNow,
    pacingMs: 0,
    bilibiliMaxActive: 1, // tighten cap to 1 per account for deterministic verification
    isExtensionConnected: () => true,
    dispatchBrowserPublish: async (input) => {
      dispatched.push({ platform: input.platform, accountId: input.accountId, profileId: input.profileId });
      return { ok: true, taskId: `t_${dispatched.length}`, targetStatus: "confirmed_published" };
    },
  });

  // Enqueue 2 videos targeting BOTH Bilibili accounts simultaneously via platformAccounts
  const enq = await scheduler.enqueue({
    title: "Multi-Account Bilibili Test",
    content: "Testing per-account independent 7-slot quota and profile routing.",
    contentType: "video",
    platforms: ["VIDEO_BILIBILI"],
    platformAccounts: {
      VIDEO_BILIBILI: [
        { accountId: "bilibili:profile-default:10001", accountName: "沐言AI", profileId: "profile-default" },
        { accountId: "bilibili:slot-2:20002", accountName: "大勇出海号", profileId: "slot-2" },
      ],
    },
    items: [
      { title: "Clip 1", scheduledPublishTime: "2026-12-20T04:00:00.000Z" },
      { title: "Clip 2", scheduledPublishTime: "2026-12-20T06:00:00.000Z" },
    ],
  });
  assert.equal(enq.jobs.length, 4, "2 clips x 2 accounts must enqueue 4 independent jobs");

  // Tick 1: dispatches Clip 1 to Account 1 (profile-default)
  const r1 = await scheduler.tick();
  assert.equal(r1.status, "completed");
  // Tick 2: Account 1 now hit cap (1), BUT Account 2 (slot-2) has its OWN independent quota so Clip 1 for Account 2 MUST dispatch immediately!
  const r2 = await scheduler.tick();
  assert.equal(r2.status, "completed");
  assert.deepEqual(
    dispatched.map((d) => d.profileId),
    ["profile-default", "slot-2"],
    "Account 1 quota cap must NOT block Account 2 on the same platform, and each must route to its own profileId",
  );
  // Tick 3: Now BOTH accounts have hit their per-account cap of 1, so remaining 2 clips enter waiting_quota_window
  const r3 = await scheduler.tick();
  assert.equal(r3.processed, 0);
  const summary = scheduler.getSummary();
  assert.equal(summary.completed, 2);
  assert.equal(summary.waitingQuota, 2);
  assert.equal(summary.byAccount?.["bilibili:profile-default:10001"]?.publishedCount, 1);
  assert.equal(summary.byAccount?.["bilibili:slot-2:20002"]?.publishedCount, 1);

  // 5) Deleting one WeChat Official API account preserves the remaining account
  const deletedOne = await deleteLocalWeChatMpConfig("weixin:api:wx1111111111111111");
  assert.equal(deletedOne, true);
  const afterDel = await getLocalWeChatMpConfigSummary();
  assert.equal(afterDel.accounts?.length, 1);
  assert.equal(afterDel.accounts?.[0]?.label, "派宝出海订阅号");

  console.log("PASS verify-multi-account-registry (5/5 multi-account scenarios verified in isolated POSTPILOT_HOME)");
} finally {
  rmSync(tempHome, { recursive: true, force: true });
}
