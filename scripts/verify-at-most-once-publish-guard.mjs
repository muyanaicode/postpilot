#!/usr/bin/env node
/**
 * D-043 regression gate for PostPilot's At-Most-Once Auto-Publish Invariant.
 * Runs exclusively against an isolated temp POSTPILOT_HOME — ZERO mutations to ~/.postpilot/.
 *
 * Proves all 6 invariants on compiled agent/dist/bridge/scheduler.js:
 * 1. wsAutoPublishUnconfirmed -> paused_human_action (publish_outcome_uncertain), attempts NOT decremented, NEVER pending.
 * 2. wsPublicationInterrupted -> paused_human_action (publish_outcome_uncertain), attempts NOT decremented, NEVER requeued in 10s.
 * 3. "Timed out waiting for extension publication task completion." -> paused_human_action (publish_outcome_uncertain), NEVER pending.
 * 4. upload_timeout -> paused_human_action (publish_outcome_uncertain), NEVER waiting_quota_window, siblings untouched.
 * 5. healReadyJobs() and bulk resumeJobs() refuse to auto-resume publish_outcome_uncertain jobs (and preserve attempts).
 * 6. Duplicate (platform, accountId, title, content/videoPath) enqueue() is deduplicated within 24h unless forceDuplicate: true,
 *    while proven pre-dispatch outcomes (wsAutoPublishLoginRequiredNote / wsPublicationNotStarted) still behave properly.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AutonomousDripScheduler, isUncertainPublishOutcome } from "../agent/dist/bridge/scheduler.js";
import { buildSyntheticMp4 } from "./lib/synthetic-media.mjs";

const tempHome = await mkdtemp(join(tmpdir(), "postpilot-at-most-once-"));
const prevHome = process.env.POSTPILOT_HOME;
process.env.POSTPILOT_HOME = tempHome;

const sampleVideo = join(tempHome, "clip.mp4");
await writeFile(sampleVideo, buildSyntheticMp4({ durationSec: 12.5, width: 1080, height: 1920 }));

const passed = [];
const resetQueue = async () => {
  await rm(join(tempHome, "autonomous-queue.json"), { force: true });
};

try {
  // Direct predicate sanity checks
  assert.equal(isUncertainPublishOutcome({ error: "wsAutoPublishUnconfirmed" }), true);
  assert.equal(isUncertainPublishOutcome({ error: "wsPublicationInterrupted" }), true);
  assert.equal(isUncertainPublishOutcome({ reason: "needs_review" }), true);
  assert.equal(isUncertainPublishOutcome({ reason: "upload_timeout" }), true);
  assert.equal(
    isUncertainPublishOutcome({ error: "Timed out waiting for extension publication task completion." }),
    true,
  );
  assert.equal(
    isUncertainPublishOutcome({ reason: "bridge_dispatch_error", error: "EXTENSION_TIMEOUT" }),
    true,
  );
  assert.equal(isUncertainPublishOutcome({ humanActionReason: "publish_outcome_uncertain" }), true);
  assert.equal(
    isUncertainPublishOutcome({
      targetStatus: "needs_review",
      reason: "login_required",
      error: "wsAutoPublishLoginRequiredNote",
    }),
    false,
  );
  assert.equal(
    isUncertainPublishOutcome({ reason: "composer_not_found", error: "wsPublicationNotStarted" }),
    false,
  );

  // 1) wsAutoPublishUnconfirmed -> paused_human_action (publish_outcome_uncertain), attempts NOT decremented, NEVER pending
  {
    await resetQueue();
    const baseMs = Date.parse("2026-12-24T10:00:00.000Z");
    const sched = new AutonomousDripScheduler({
      isExtensionConnected: () => true,
      isWeChatMpConfigured: async () => false,
      nowMs: () => baseMs,
      pacingMs: 0,
      dispatchBrowserPublish: async () => ({
        ok: false,
        reason: "publish_unconfirmed",
        error: "wsAutoPublishUnconfirmed",
      }),
    });
    const enq = await sched.enqueue({
      platforms: ["DYNAMIC_X"],
      title: "Unconfirmed Test",
      content: "Body for unconfirmed test",
      scheduledPublishTime: baseMs - 1000,
    });
    const res = await sched.tick();
    assert.equal(res.status, "paused_human_action");
    assert.equal(res.reason, "publish_outcome_uncertain");
    const job = (await sched.listJobs()).find((j) => j.id === enq.jobs[0].id);
    assert.equal(job.status, "paused_human_action");
    assert.equal(job.humanActionReason, "publish_outcome_uncertain");
    assert.equal(job.lastReason, "publish_outcome_uncertain");
    assert.equal(job.attempts, 1, "attempts must NOT be decremented");
    assert.ok(job.lastError.includes("已提交到平台但未确认结果"));
    assert.ok(job.lastError.includes("wsAutoPublishUnconfirmed"));
    passed.push("1_wsAutoPublishUnconfirmed_paused");
  }

  // 2) wsPublicationInterrupted -> paused_human_action (publish_outcome_uncertain), attempts NOT decremented, NEVER requeued in 10s
  {
    await resetQueue();
    const baseMs = Date.parse("2026-12-24T10:00:00.000Z");
    let dispatchCount = 0;
    const sched = new AutonomousDripScheduler({
      isExtensionConnected: () => true,
      isWeChatMpConfigured: async () => false,
      nowMs: () => baseMs + 60_000,
      pacingMs: 0,
      dispatchBrowserPublish: async () => {
        dispatchCount += 1;
        return {
          ok: false,
          reason: "needs_review",
          error: "wsPublicationInterrupted",
        };
      },
    });
    const enq = await sched.enqueue({
      platforms: ["VIDEO_WEIXINCHANNEL"],
      items: [
        {
          title: "Interrupted Job",
          content: "Body A",
          contentType: "video",
          videoPath: sampleVideo,
          scheduledPublishTime: baseMs + 4 * 3600_000,
        },
        {
          title: "Unrelated Sibling Job",
          content: "Body B",
          contentType: "video",
          videoPath: sampleVideo,
          scheduledPublishTime: baseMs + 6 * 3600_000,
        },
      ],
    });
    const res = await sched.tick();
    assert.equal(res.status, "paused_human_action");
    assert.equal(res.reason, "publish_outcome_uncertain");
    assert.equal(dispatchCount, 1);
    const jobs = await sched.listJobs();
    const hit = jobs.find((j) => j.id === enq.jobs[0].id);
    const sibling = jobs.find((j) => j.id === enq.jobs[1].id);
    assert.equal(hit.status, "paused_human_action");
    assert.equal(hit.humanActionReason, "publish_outcome_uncertain");
    assert.equal(hit.attempts, 1, "wsPublicationInterrupted must NOT decrement attempts");
    assert.ok(hit.nextAttemptAtMs > baseMs + 365 * 24 * 3600_000, "must NOT requeue in 10s");
    assert.equal(sibling.status, "pending", "unrelated sibling must remain pending");
    assert.equal(sibling.lastReason, undefined, "unrelated sibling must not be stamped");
    passed.push("2_wsPublicationInterrupted_paused_no_sibling_damage");
  }

  // 3) "Timed out waiting for extension publication task completion." -> paused_human_action, NEVER pending
  {
    await resetQueue();
    const baseMs = Date.parse("2026-12-24T10:00:00.000Z");
    const sched = new AutonomousDripScheduler({
      isExtensionConnected: () => true,
      isWeChatMpConfigured: async () => false,
      nowMs: () => baseMs,
      pacingMs: 0,
      dispatchBrowserPublish: async () => ({
        ok: false,
        reason: "extension_timeout",
        error: "Timed out waiting for extension publication task completion.",
      }),
    });
    const enq = await sched.enqueue({
      platforms: ["VIDEO_YOUTUBE"],
      title: "Post-dispatch timeout",
      content: "Body",
      contentType: "video",
      videoPath: sampleVideo,
      scheduledPublishTime: baseMs + 4 * 3600_000,
    });
    const res = await sched.tick();
    assert.equal(res.status, "paused_human_action");
    assert.equal(res.reason, "publish_outcome_uncertain");
    const job = (await sched.listJobs()).find((j) => j.id === enq.jobs[0].id);
    assert.equal(job.status, "paused_human_action");
    assert.equal(job.attempts, 1);
    assert.ok(job.lastError.includes("Timed out waiting for extension publication task completion."));
    passed.push("3_post_dispatch_timeout_paused");
  }

  // 4) upload_timeout -> paused_human_action (publish_outcome_uncertain), NEVER waiting_quota_window
  {
    await resetQueue();
    const baseMs = Date.parse("2026-12-24T10:00:00.000Z");
    const sched = new AutonomousDripScheduler({
      isExtensionConnected: () => true,
      isWeChatMpConfigured: async () => false,
      nowMs: () => baseMs,
      pacingMs: 0,
      dispatchBrowserPublish: async () => ({
        ok: false,
        reason: "upload_timeout",
        error: "wsPublicationMediaFailed",
      }),
    });
    const enq = await sched.enqueue({
      platforms: ["VIDEO_KUAISHOU"],
      items: [
        {
          title: "Kuaishou Upload Timeout",
          content: "Body 1",
          contentType: "video",
          videoPath: sampleVideo,
          scheduledPublishTime: baseMs + 4 * 3600_000,
        },
        {
          title: "Kuaishou Clean Sibling",
          content: "Body 2",
          contentType: "video",
          videoPath: sampleVideo,
          scheduledPublishTime: baseMs + 6 * 3600_000,
        },
      ],
    });
    const res = await sched.tick();
    assert.equal(res.status, "paused_human_action");
    assert.equal(res.reason, "publish_outcome_uncertain");
    const jobs = await sched.listJobs();
    const hit = jobs.find((j) => j.id === enq.jobs[0].id);
    const sibling = jobs.find((j) => j.id === enq.jobs[1].id);
    assert.equal(hit.status, "paused_human_action");
    assert.equal(hit.humanActionReason, "publish_outcome_uncertain");
    assert.equal(hit.attempts, 1);
    assert.equal(sibling.status, "pending", "clean sibling must NOT be moved to waiting_quota_window");
    assert.equal(sibling.lastReason, undefined, "clean sibling must NOT inherit upload_timeout");
    passed.push("4_upload_timeout_paused_no_waiting_quota");
  }

  // 5) healReadyJobs() and bulk resumeJobs() refuse to auto-resume publish_outcome_uncertain jobs
  {
    await resetQueue();
    const baseMs = Date.parse("2026-12-24T10:00:00.000Z");
    const queuePath = join(tempHome, "autonomous-queue.json");
    await writeFile(
      queuePath,
      JSON.stringify(
        {
          schema: "postpilot.autonomous-queue/v1",
          updatedAt: new Date(baseMs).toISOString(),
          platformActiveSlots: {},
          platformRecentDispatches: {},
          jobs: [
            {
              id: "job_uncertain_1",
              seriesId: "ser_1",
              platform: "VIDEO_KUAISHOU",
              contentType: "video",
              strategy: "native_schedule",
              status: "paused_human_action",
              scheduledAt: new Date(baseMs + 4 * 3600_000).toISOString(),
              scheduledAtMs: baseMs + 4 * 3600_000,
              nextAttemptAtMs: Date.parse("2099-01-01T00:00:00.000Z"),
              attempts: 1,
              maxAttempts: 3,
              title: "Uncertain 1",
              content: "Body 1",
              tags: [],
              autoPublish: true,
              sourceClient: "test",
              humanActionReason: "publish_outcome_uncertain",
              lastReason: "publish_outcome_uncertain",
              lastError: "已提交到平台但未确认结果 (wsAutoPublishUnconfirmed)",
              createdAt: new Date(baseMs).toISOString(),
              updatedAt: new Date(baseMs).toISOString(),
            },
            {
              id: "job_legacy_timeout",
              seriesId: "ser_1",
              platform: "VIDEO_KUAISHOU",
              contentType: "video",
              strategy: "native_schedule",
              status: "waiting_quota_window",
              scheduledAt: new Date(baseMs + 5 * 3600_000).toISOString(),
              scheduledAtMs: baseMs + 5 * 3600_000,
              nextAttemptAtMs: baseMs,
              attempts: 1,
              maxAttempts: 3,
              title: "Legacy Upload Timeout",
              content: "Body 2",
              tags: [],
              autoPublish: true,
              sourceClient: "test",
              lastReason: "upload_timeout",
              lastError: "Timed out waiting for extension publication task completion.",
              createdAt: new Date(baseMs).toISOString(),
              updatedAt: new Date(baseMs).toISOString(),
            },
            {
              id: "job_crash_running",
              seriesId: "ser_1",
              platform: "VIDEO_YOUTUBE",
              contentType: "video",
              strategy: "native_schedule",
              status: "running",
              scheduledAt: new Date(baseMs + 5 * 3600_000).toISOString(),
              scheduledAtMs: baseMs + 5 * 3600_000,
              nextAttemptAtMs: baseMs,
              attempts: 1,
              maxAttempts: 3,
              title: "Crash During Running",
              content: "Body 3",
              tags: [],
              autoPublish: true,
              sourceClient: "test",
              createdAt: new Date(baseMs).toISOString(),
              updatedAt: new Date(baseMs).toISOString(),
            },
          ],
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );

    const sched = new AutonomousDripScheduler({
      isExtensionConnected: () => true,
      isWeChatMpConfigured: async () => false,
      nowMs: () => baseMs,
      pacingMs: 0,
      dispatchBrowserPublish: async () => ({ ok: true }),
    });

    // On load(), crash-interrupted "running" job MUST become paused_human_action (publish_outcome_uncertain), NOT pending
    const loaded = await sched.listJobs();
    const crashed = loaded.find((j) => j.id === "job_crash_running");
    assert.equal(crashed.status, "paused_human_action");
    assert.equal(crashed.humanActionReason, "publish_outcome_uncertain");
    assert.equal(crashed.attempts, 1);

    const heal = await sched.healReadyJobs({
      connectedPlatformKeys: new Set(["kuaishou", "youtube"]),
    });
    assert.equal(heal.resumed, 0, "healReadyJobs must NOT auto-resume uncertain jobs");
    assert.equal(heal.retried, 0);

    const bulkResume = await sched.resumeJobs({ status: "all" });
    assert.equal(bulkResume.resumed, 0, "bulk resumeJobs must refuse uncertain jobs");
    assert.equal(bulkResume.skippedUncertain, 3);

    const afterBulk = await sched.listJobs();
    assert.equal(afterBulk.find((j) => j.id === "job_uncertain_1").attempts, 1);
    assert.equal(afterBulk.find((j) => j.id === "job_uncertain_1").status, "paused_human_action");
    assert.equal(afterBulk.find((j) => j.id === "job_legacy_timeout").status, "waiting_quota_window");
    assert.equal(afterBulk.find((j) => j.id === "job_legacy_timeout").attempts, 1);

    // Explicit single jobId retry IS allowed when operator manually confirms
    const explicitSingle = await sched.resumeJobs({
      jobId: "job_uncertain_1",
      restagedMedia: { job_uncertain_1: { videoPath: sampleVideo } },
    });
    assert.equal(explicitSingle.resumed, 1);

    // Confirm persisted queue file mode/content stays intact and clean
    const persistedRaw = JSON.parse(await readFile(queuePath, "utf8"));
    assert.equal(persistedRaw.jobs.find((j) => j.id === "job_crash_running").status, "paused_human_action");
    passed.push("5_heal_and_bulk_resume_refuse_uncertain_plus_crash_running_safe");
  }

  // 6) Duplicate enqueue() dedup within 24h + forceDuplicate override + pre-dispatch login/not-started preserved
  {
    await resetQueue();
    let mode = "login";
    const baseMs = Date.parse("2026-12-24T10:00:00.000Z");
    const sched = new AutonomousDripScheduler({
      isExtensionConnected: () => true,
      isWeChatMpConfigured: async () => false,
      nowMs: () => baseMs,
      pacingMs: 0,
      dispatchBrowserPublish: async () => {
        if (mode === "login") {
          return {
            ok: false,
            targetStatus: "needs_review",
            reason: "login_required",
            error: "wsAutoPublishLoginRequiredNote",
          };
        }
        return {
          ok: false,
          reason: "composer_not_found",
          error: "wsPublicationNotStarted",
        };
      },
    });

    const first = await sched.enqueue({
      platforms: ["VIDEO_YOUTUBE"],
      accountId: "youtube:profile-default:acc1",
      title: "  Dedup   Title ",
      content: "Same body text",
      contentType: "video",
      videoPath: sampleVideo,
      scheduledPublishTime: baseMs - 1000,
    });
    assert.equal(first.jobs.length, 1);

    const dup = await sched.enqueue({
      platforms: ["VIDEO_YOUTUBE"],
      accountId: "youtube:profile-default:acc1",
      title: "dedup title",
      content: "same   body text",
      contentType: "video",
      videoPath: sampleVideo,
      scheduledPublishTime: baseMs - 1000,
    });
    assert.equal(dup.jobs.length, 0, "duplicate enqueue within 24h must be skipped");
    assert.equal(dup.skippedDuplicates?.length, 1);
    assert.equal(dup.skippedDuplicates?.[0]?.existingJobId, first.jobs[0].id);

    // Proven pre-dispatch login_required stays login_required (NOT publish_outcome_uncertain)
    const loginTick = await sched.tick();
    assert.equal(loginTick.status, "paused_human_action");
    assert.equal(loginTick.reason, "login_required");

    // healReadyJobs STILL recovers login_required (non-uncertain) jobs cleanly
    const loginHeal = await sched.healReadyJobs({ connectedPlatformKeys: new Set(["youtube"]) });
    assert.equal(loginHeal.resumed, 1);

    // Proven pre-dispatch wsPublicationNotStarted still retries normally (not publish_outcome_uncertain)
    mode = "not_started";
    const notStartedTick = await sched.tick();
    assert.equal(notStartedTick.status, "pending");
    assert.equal(notStartedTick.reason, "composer_not_found");

    // forceDuplicate: true bypasses dedup intentionally
    const forced = await sched.enqueue({
      platforms: ["VIDEO_YOUTUBE"],
      accountId: "youtube:profile-default:acc1",
      title: "dedup title",
      content: "same body text",
      contentType: "video",
      videoPath: sampleVideo,
      forceDuplicate: true,
    });
    assert.equal(forced.jobs.length, 1);
    passed.push("6_enqueue_dedup_and_pre_dispatch_behaviors_preserved");
  }

  console.log(JSON.stringify({ ok: true, passed: passed.length, total: 6, checks: passed }, null, 2));
} finally {
  if (prevHome === undefined) {
    delete process.env.POSTPILOT_HOME;
  } else {
    process.env.POSTPILOT_HOME = prevHome;
  }
  await rm(tempHome, { recursive: true, force: true });
}
