#!/usr/bin/env node
/**
 * D-043 Regression Gate for PostPilot v1.1.4:
 *   1. WeChat Channels (src/sync/video/weixinchannel.ts): upload + cover complete BEFORE setScheduledPublishTime(),
 *      explicit schedule_picker_failed on far-future Vue picker rejection (zero 510s deadlock).
 *   2. Hybrid Router & Scheduler (agent/engines/hybrid-router.ts + agent/bridge/scheduler.ts):
 *      - Near-term/immediate (<=2h) CN VIDEO_* routes to due_time_direct (never forced native_schedule +2h roll).
 *      - Far (>2h) CN VIDEO_* keeps native_schedule unless explicit preferNativeSchedule: false.
 *      - scheduler.enqueue() and scheduler.updateJob() both honor preferNativeSchedule: false.
 *   3. Bridge Lease Stability (src/background/services/local-bridge.ts + agent/bridge/server.ts):
 *      - Profile-scoped instanceId persisted in chrome.storage.local (survives MV3 SW restart / reload).
 *      - Same-extension same-secret idle reload preempts cleanly without 409 blackout, while active competing
 *        holders STILL return 409 INSTANCE_CONFLICT (retryAfterMs=30_000).
 *   4. First-Comment Platform Gate & X Video Support (local-bridge.ts + src/sync/first-comment.ts):
 *      - comment.post blocks ONLY Meta (facebook/instagram/threads) + linkedin DOM (PLATFORM_DOM_BLOCKED),
 *        checks getPlatformRiskCooldown on strict-probe platforms, and unblocks VIDEO_X / DYNAMIC_X / YouTube / CN.
 *      - first-comment.ts supports VIDEO_X in IN_PLACE_FEED_HOST_RE and 2026 no-data-testid X reply fallbacks.
 *   5. Live Account Reauth Freshness (agent/bridge/server.ts):
 *      - POST /v1/extension/dom-sentinel with outcome.reason="login_required" immediately transitions a stale
 *        "connected" account in connected-accounts.json to "needs_reauth".
 *   6. Adapter Hardening & Universal Zero-Runtime-Import Invariant:
 *      - YouTube deep Shadow DOM confirmation text + dropdown time picker + inner paper-dialog check.
 *      - Kuaishou queryDeepAll + broadened editor selectors + verified upload-started check.
 *      - Zero runtime imports across ALL src/sync/{video,article,dynamic}/*.ts adapters (including substack.ts!).
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

// 1. WeChat Channels schedule-after-upload + fail-fast schedule_picker_failed
const wxSrc = readFileSync(resolve(ROOT, "src/sync/video/weixinchannel.ts"), "utf8");
const preCoverIdx = wxSrc.indexOf("const preCoverUploadStatus = await waitForUploadComplete(getRoot())");
const uploadCoverIdx = wxSrc.indexOf("await uploadCover(mainCover");
const scheduleCallIdx = wxSrc.indexOf("await setScheduledPublishTime(targetScheduleMs");
assert.ok(preCoverIdx > 0 && uploadCoverIdx > preCoverIdx, "waitForUploadComplete must precede uploadCover");
assert.ok(
  scheduleCallIdx > uploadCoverIdx,
  "setScheduledPublishTime must run AFTER upload + cover completion to prevent 510s deadlock",
);
assert.match(wxSrc, /isScheduleCommitReady/, "weixinchannel.ts must verify Vue date-picker commit and 定时发表 enabled");
assert.match(wxSrc, /schedule_picker_failed/, "weixinchannel.ts must return schedule_picker_failed on far-future picker failure");

// 2. Hybrid Router & Scheduler near-term due_time_direct + explicit preferNativeSchedule=false
const { routePublishExecution } = await import(resolve(ROOT, "agent/dist/engines/hybrid-router.js"));
const nowMs = Date.parse("2027-01-02T11:00:00Z"); // 19:00 CST
const nearMs = nowMs + 15 * 60_000; // 15 min ahead (<=2h)
const farMs = nowMs + 4 * 3600_000; // 4h ahead (>2h)

for (const plat of ["VIDEO_WEIXINCHANNEL", "VIDEO_DOUYIN", "VIDEO_BILIBILI", "VIDEO_REDNOTE", "VIDEO_KUAISHOU"]) {
  const near = routePublishExecution({ platform: plat, scheduledAtMs: nearMs, nowMs });
  assert.equal(near.strategy, "due_time_direct", `${plat} <=2h must route to due_time_direct (no forced +2h roll)`);
  assert.equal(near.preferNativeSchedule, false, `${plat} <=2h must set preferNativeSchedule=false`);
  assert.equal(near.reason, "cn_local_extension_near_term");

  const far = routePublishExecution({ platform: plat, scheduledAtMs: farMs, nowMs });
  assert.equal(far.strategy, "native_schedule", `${plat} >2h must default to native_schedule`);
  assert.equal(far.preferNativeSchedule, true);

  const optedOut = routePublishExecution({
    platform: plat,
    scheduledAtMs: farMs,
    nowMs,
    preferNativeSchedule: false,
  });
  assert.equal(optedOut.strategy, "due_time_direct", `${plat} with preferNativeSchedule=false must use due_time_direct`);
  assert.equal(optedOut.preferNativeSchedule, false);
  assert.equal(optedOut.reason, "native_schedule_disabled_by_request");
}

const ytOptOut = routePublishExecution({
  platform: "VIDEO_YOUTUBE",
  scheduledAtMs: farMs,
  nowMs,
  preferNativeSchedule: false,
});
assert.equal(ytOptOut.strategy, "due_time_direct", "VIDEO_YOUTUBE preferNativeSchedule=false must use due_time_direct");
assert.equal(ytOptOut.reason, "native_schedule_disabled_by_request");

// 3 & 4. Static checks on local-bridge.ts and first-comment.ts
const localBridgeSrc = readFileSync(resolve(ROOT, "src/background/services/local-bridge.ts"), "utf8");
assert.match(localBridgeSrc, /INSTANCE_ID_LOCAL_KEY/, "local-bridge.ts must persist instanceId in chrome.storage.local");
assert.match(localBridgeSrc, /chrome\.storage\?\.local\?\.get/, "local-bridge.ts must read instanceId from chrome.storage.local");
assert.match(localBridgeSrc, /DOM_BLOCKED_COMMENT_PLATFORMS/, "local-bridge.ts must scope comment.post DOM block to Meta + LinkedIn");
assert.match(localBridgeSrc, /isDomCommentBlocked\(platform\)/, "comment.post must guard via isDomCommentBlocked");
assert.match(localBridgeSrc, /getPlatformRiskCooldown/, "comment.post must respect active platform risk cooldowns");

const firstCommentSrc = readFileSync(resolve(ROOT, "src/sync/first-comment.ts"), "utf8");
assert.match(firstCommentSrc, /VIDEO_X:\s*\/\^https\?:\\\/\\\//, "first-comment.ts must allow VIDEO_X in IN_PLACE_FEED_HOST_RE");
assert.match(
  firstCommentSrc,
  /platformName === "DYNAMIC_X" \|\| platformName === "VIDEO_X"/,
  "first-comment.ts must handle VIDEO_X replies",
);
assert.match(firstCommentSrc, /div\[role="textbox"\]\[contenteditable="true"\]/, "first-comment.ts must include 2026 no-data-testid X fallback");

// 6. Adapter hardening + universal zero-runtime-import invariant across ALL src/sync/{video,article,dynamic}/*.ts
const ytSrc = readFileSync(resolve(ROOT, "src/sync/video/youtube.ts"), "utf8");
assert.match(ytSrc, /function collectDeepText\(/, "youtube.ts must collect deep Shadow DOM confirmation text");
assert.match(ytSrc, /视频已安排|Video will be made public/, "youtube.ts must recognize 2026 zh/en schedule confirmations");
assert.match(ytSrc, /innerUploadPaperDialog/, "youtube.ts must check inner tp-yt-paper-dialog closed state");

const ksSrc = readFileSync(resolve(ROOT, "src/sync/video/kuaishou.ts"), "utf8");
assert.match(ksSrc, /function queryDeepAll</, "kuaishou.ts must traverse shadowRoots/same-origin iframes");
assert.match(ksSrc, /\[data-slate-editor="true"\]/, "kuaishou.ts must support Slate/Quill/textbox editors");
assert.match(ksSrc, /after 3 injection strategies/, "kuaishou.ts must return false when upload fails to start");

const { TOP_18_CORE_CHANNELS } = await import(resolve(ROOT, "agent/dist/core/top18-channels.js"));
const checkedAdapters = new Set();
for (const ch of TOP_18_CORE_CHANNELS) {
  for (const rel of ch.adapterFiles ?? []) {
    if (!rel.endsWith(".ts") || checkedAdapters.has(rel)) continue;
    checkedAdapters.add(rel);
    const src = readFileSync(resolve(ROOT, rel), "utf8");
    for (const line of src.split("\n").filter((l) => /^\s*import\s+/.test(l))) {
      assert.match(line, /^\s*import\s+type\s+/, `${rel} must have zero runtime imports: ${line}`);
    }
  }
}
assert.ok(checkedAdapters.has("src/sync/article/substack.ts"), "Core adapter sweep must include substack.ts");

// 3b & 5. Live isolated Bridge + Scheduler checks (lease reload preemption, active 409 conflict, dom-sentinel login_required -> needs_reauth)
const tempHome = mkdtempSync(join(tmpdir(), "pp-v114-verify-"));
const prevHome = process.env.POSTPILOT_HOME;
const prevPort = process.env.POSTPILOT_BRIDGE_PORT;
const prevDisableHealth = process.env.POSTPILOT_DISABLE_OFFICIAL_API_HEALTH_TIMER;
const prevDisableCloud = process.env.POSTPILOT_DISABLE_CLOUD_RUNNER_AUTOSTART;
process.env.POSTPILOT_HOME = tempHome;
process.env.POSTPILOT_BRIDGE_PORT = "18899";
process.env.POSTPILOT_DISABLE_OFFICIAL_API_HEALTH_TIMER = "1";
process.env.POSTPILOT_DISABLE_CLOUD_RUNNER_AUTOSTART = "1";

try {
  const { AutonomousDripScheduler } = await import(resolve(ROOT, "agent/dist/bridge/scheduler.js"));
  const sched = new AutonomousDripScheduler({
    isExtensionConnected: () => true,
    isWeChatMpConfigured: async () => false,
    nowMs: () => nowMs,
    pacingMs: 0,
  });

  const enqImmediate = await sched.enqueue({
    platforms: ["VIDEO_WEIXINCHANNEL"],
    title: "Immediate Test",
    content: "Test body",
    contentType: "video",
    startAt: nowMs + 60_000,
    preferNativeSchedule: false,
  });
  assert.equal(enqImmediate.jobs[0].strategy, "due_time_direct", "enqueue preferNativeSchedule=false must stay due_time_direct");

  const enqNative = await sched.enqueue({
    platforms: ["VIDEO_WEIXINCHANNEL"],
    title: "Native Test",
    content: "Test body",
    contentType: "video",
    startAt: farMs,
    forceDuplicate: true,
  });
  assert.equal(enqNative.jobs[0].strategy, "native_schedule");
  const patched = await sched.updateJob(enqNative.jobs[0].id, { preferNativeSchedule: false });
  assert.equal(patched.updated, true);
  assert.equal(patched.job?.strategy, "due_time_direct", "updateJob preferNativeSchedule=false must flip strategy to due_time_direct");

  const { startBridge } = await import(resolve(ROOT, "agent/dist/bridge/server.js"));
  const started = await startBridge();
  const baseUrl = `http://127.0.0.1:${started.port}`;

  // Seed initial extension session with secret keyA
  const hello1 = await fetch(`${baseUrl}/v1/extension/hello`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      key: "secret-profile-main-1",
      extensionId: "lllajmogfgmcijonekdncpcklfoamcig",
      instanceId: "lllajmogfgmcijonekdncpcklfoamcig:inst-a",
      profileId: "profile-default",
      version: "1.1.4",
    }),
  });
  assert.equal(hello1.status, 200);

  // Competing different-secret intruder while lease is active MUST still return 409 with retryAfterMs=30000
  const conflictRes = await fetch(`${baseUrl}/v1/extension/hello`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      key: "secret-different-intruder",
      extensionId: "lllajmogfgmcijonekdncpcklfoamcig",
      instanceId: "lllajmogfgmcijonekdncpcklfoamcig:inst-intruder",
      profileId: "profile-default",
      version: "1.1.4",
    }),
  });
  assert.equal(conflictRes.status, 409, "competing different-secret instance must still get 409 INSTANCE_CONFLICT");
  const conflictJson = await conflictRes.json();
  assert.equal(conflictJson.error?.code, "INSTANCE_CONFLICT");
  assert.equal(conflictJson.error?.retryAfterMs, 30_000, "409 retryAfterMs must be 30_000 (not 300_000 blackout)");

  // Same-profile same-secret idle reload with a new instanceId MUST preempt cleanly (200) instead of 409 blackout
  const reloadRes = await fetch(`${baseUrl}/v1/extension/hello`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      key: "secret-profile-main-1",
      extensionId: "lllajmogfgmcijonekdncpcklfoamcig",
      instanceId: "lllajmogfgmcijonekdncpcklfoamcig:inst-b-reloaded",
      profileId: "profile-default",
      version: "1.1.4",
    }),
  });
  assert.equal(reloadRes.status, 200, "same-profile same-secret idle reload must preempt cleanly without 409");

  // Seed a connected weixinchannel account via extension accounts-sync
  const syncRes = await fetch(`${baseUrl}/v1/extension/accounts-sync`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      key: "secret-profile-main-1",
      profileId: "profile-default",
      probedAccounts: {
        weixinchannel: {
          accountId: "wx-test-1",
          username: "沐言AI",
          loggedIn: true,
        },
      },
    }),
  });
  assert.equal(syncRes.status, 200);

  // Report login_required via dom-sentinel -> account must IMMEDIATELY transition to needs_reauth
  const sentRes = await fetch(`${baseUrl}/v1/extension/dom-sentinel`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      key: "secret-profile-main-1",
      snapshot: {
        platform: "VIDEO_WEIXINCHANNEL",
        capturedAt: new Date().toISOString(),
        urlOriginPath: "https://channels.weixin.qq.com/login.html",
        outcome: { prepared: false, published: false, reason: "login_required" },
        autoPublish: true,
        customElements: [],
        fileInputs: [],
        editors: [],
        submitButtons: [],
        dialogCount: 0,
      },
    }),
  });
  assert.equal(sentRes.status, 200);

  const persistedRegistry = JSON.parse(readFileSync(join(tempHome, "connected-accounts.json"), "utf8"));
  const wxAcct = (persistedRegistry.accounts ?? []).find((a) => a.accountKey === "weixinchannel" || a.platform === "weixinchannel");
  assert.ok(wxAcct, "weixinchannel account must exist in connected-accounts.json");
  assert.equal(wxAcct.state, "needs_reauth", "dom-sentinel login_required must immediately flip state to needs_reauth");

  console.log(JSON.stringify({ ok: true, checks: 6, version: "1.1.4" }));
  process.exit(0);
} finally {
  if (prevHome === undefined) delete process.env.POSTPILOT_HOME;
  else process.env.POSTPILOT_HOME = prevHome;
  if (prevPort === undefined) delete process.env.POSTPILOT_BRIDGE_PORT;
  else process.env.POSTPILOT_BRIDGE_PORT = prevPort;
  if (prevDisableHealth === undefined) delete process.env.POSTPILOT_DISABLE_OFFICIAL_API_HEALTH_TIMER;
  else process.env.POSTPILOT_DISABLE_OFFICIAL_API_HEALTH_TIMER = prevDisableHealth;
  if (prevDisableCloud === undefined) delete process.env.POSTPILOT_DISABLE_CLOUD_RUNNER_AUTOSTART;
  else process.env.POSTPILOT_DISABLE_CLOUD_RUNNER_AUTOSTART = prevDisableCloud;
  rmSync(tempHome, { recursive: true, force: true });
}
