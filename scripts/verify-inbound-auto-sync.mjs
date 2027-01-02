#!/usr/bin/env node
/**
 * Isolated regression verification gate for PostPilot Inbound Auto-Sync ("EchoSync").
 *
 * Covers 8 end-to-end invariant areas:
 *   1. Fail-closed privacy & PII/secret gate (WeChat Moments XML + phone + tokens + encrypted media)
 *   2. 3-layer echo & infinite-loop firewall (origin exclusion, hop>=1, self-publish echo, CN->EN variant bounce-back)
 *   3. 3-lane target planner coexistence & delivery modes (inbox_review, grace_auto, tag_triggered, Meta/LinkedIn lock)
 *   4. Read-only WeChat Moments sns.db (macOS 4-hex wxid suffix stripping) & WeCom Customer Moments sources
 *   5. Official RSS/Atom (YouTube/Substack/304), WeChat MP, Bluesky, Threads, Local Markdown symlink guard & Webhook
 *   6. Passive browser capture anti-ban policy (Meta/LinkedIn hard-deny + secret stripping + content script matches)
 *   7. Live Bridge HTTP routes (401 unauth + zero secret echo), CLI, live MCP 61 tools & A2A 27 skills 1:1 parity
 *   8. Cloud Studio IngestStore (capture, idempotent dedup, non-public block, redaction, tenant A/B isolation, ack)
 *
 * Uses isolated temporary directories in os.tmpdir() — NEVER touches live ~/.postpilot/.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  InboundSyncOrchestrator,
  checkEchoSuppression,
  clearInboundSyncCache,
  computeTextHash,
  evaluateInboundPrivacy,
  loadInboundSyncStore,
  prepareTargetsForPost,
} from "../agent/dist/core/inbound-sync.js";
import { routePublishExecution } from "../agent/dist/engines/hybrid-router.js";
import {
  buildYouTubeRssUrl,
  normalizeWebhookCapturePayload,
  pollBlueskyAuthorFeed,
  pollRssAtomFeed,
  pollThreadsOwnPosts,
  pollWeChatMpPublished,
  scanLocalMarkdownFolder,
} from "../agent/dist/ingest/official-rss-sources.js";
import {
  parseWeChatMomentXml,
  pollWeChatMomentsSource,
  pollWeComCustomerMoments,
} from "../agent/dist/ingest/wechat-sources.js";
import { IngestStore } from "../apps/studio/src/ingest_store.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const tempHome = mkdtempSync(join(tmpdir(), "postpilot-inbound-sync-verify-"));
const extraTempDirs = [];
const prevHome = process.env.POSTPILOT_HOME;
process.env.POSTPILOT_HOME = tempHome;

const passed = [];
const runSection = async (name, fn) => {
  await fn();
  passed.push(name);
};

const makeTempDir = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  extraTempDirs.push(dir);
  return dir;
};

const buildMomentXml = ({
  username = "wxid_owner",
  createTime = 1766000100,
  privateXml = "<private>0</private>",
  extraTimelineXml = "",
  contentDesc = "Public update from WeChat Moments",
  mediaXml = "",
} = {}) => `<TimelineObject>
  <username>${username}</username>
  <nickname>Owner</nickname>
  <createTime>${createTime}</createTime>
  ${privateXml}
  ${extraTimelineXml}
  <contentDesc>${contentDesc}</contentDesc>
  <ContentObject>
    <contentStyle>1</contentStyle>
    <mediaList>${mediaXml}</mediaList>
  </ContentObject>
</TimelineObject>`;

const makeRule = (overrides = {}) => ({
  id: "rule_verify_default",
  name: "Verify Rule",
  enabled: true,
  sourceKind: "wechat_moments",
  targetPlatforms: ["DYNAMIC_X", "DYNAMIC_REDNOTE"],
  deliveryMode: "inbox_review",
  triggerTags: ["#同步", "#sync"],
  stripTriggerTags: true,
  verbatimTags: ["#原文", "#verbatim"],
  verbatimDefault: false,
  graceWindowMinutes: 15,
  minGapMinutes: 10,
  digestPlatforms: [],
  draftOnlyPlatforms: [],
  excludeKeywords: ["内部保密", "confidential"],
  allowMediaPassThrough: true,
  createdAt: "2026-12-26T00:00:00.000Z",
  updatedAt: "2026-12-26T00:00:00.000Z",
  ...overrides,
});

try {
  // 1. Fail-Closed Privacy & PII/Secret Gate
  await runSection("1_privacy_fail_closed_gate", async () => {
    const rule = makeRule();

    const privatePost = parseWeChatMomentXml(
      buildMomentXml({ privateXml: "<private>1</private>", contentDesc: "仅自己可见笔记" }),
      "tid_priv_1",
      "wxid_owner",
    );
    assert.equal(privatePost.visibility, "private");
    assert.equal(evaluateInboundPrivacy(privatePost, rule).allowed, false);

    const groupPost = parseWeChatMomentXml(
      buildMomentXml({
        privateXml: "<private>0</private>",
        extraTimelineXml: "<groupUser><username>wxid_friend_1</username></groupUser>",
        contentDesc: "分组可见动态",
      }),
      "tid_group_1",
      "wxid_owner",
    );
    assert.equal(groupPost.visibility, "group_restricted");
    assert.equal(evaluateInboundPrivacy(groupPost, rule).allowed, false);

    const blackListPost = parseWeChatMomentXml(
      buildMomentXml({
        privateXml: "<private>0</private>",
        extraTimelineXml: "<blackList><username>wxid_blocked_1</username></blackList>",
        contentDesc: "不给谁看动态",
      }),
      "tid_black_1",
      "wxid_owner",
    );
    assert.equal(blackListPost.visibility, "group_restricted");
    assert.equal(evaluateInboundPrivacy(blackListPost, rule).allowed, false);

    const missingPrivatePost = parseWeChatMomentXml(
      buildMomentXml({
        privateXml: "",
        contentDesc: "No privacy tag &lt;private&gt;0&lt;/private&gt; spoofed in prose",
      }),
      "tid_unknown_1",
      "wxid_owner",
    );
    assert.equal(missingPrivatePost.visibility, "unknown");
    assert.equal(evaluateInboundPrivacy(missingPrivatePost, rule).allowed, false);

    const publicPost = parseWeChatMomentXml(
      buildMomentXml({
        privateXml: "<private>0</private>",
        contentDesc: "正常公开分享：PostPilot 本地优先同步测试。",
        mediaXml: `<media>
          <type>2</type>
          <url type="1" md5="aabbccddeeff0011" enc_idx="1">https://mmsns.qpic.cn/mmsns/sample_enc</url>
          <thumb type="1">https://mmsns.qpic.cn/mmsns/sample_thumb</thumb>
        </media>`,
      }),
      "tid_pub_1",
      "wxid_owner",
    );
    assert.equal(publicPost.visibility, "public");
    assert.equal(evaluateInboundPrivacy(publicPost, rule).allowed, true);
    assert.equal(publicPost.media.length, 1);
    assert.equal(publicPost.media[0].encrypted, true);
    assert.equal(publicPost.media[0].encryptedHint, "wechat_sns_cdn_encrypted");
    assert.equal(publicPost.media[0].md5, "aabbccddeeff0011");

    // Raw CN mobile number blocked
    const mobilePost = { ...publicPost, originNativeId: "tid_mobile_1", content: "联系我 13800138000 聊聊合作" };
    const mobileEval = evaluateInboundPrivacy(mobilePost, rule);
    assert.equal(mobileEval.allowed, false);
    assert.ok(mobileEval.reasons.some((r) => /mobile/i.test(r)));

    // Secret tokens (sk-, Bearer, lic_) blocked
    for (const secretSample of [
      "API key sk-demo-fake-key-12345678 leaked",
      "Header Authorization: Bearer fake_token_demo_998877",
      "License lic_test_token_001.sig_fake_999 attached",
    ]) {
      const secretEval = evaluateInboundPrivacy({ ...publicPost, content: secretSample }, rule);
      assert.equal(secretEval.allowed, false, `Expected secret blocked: ${secretSample}`);
      assert.ok(secretEval.reasons.some((r) => /secret/i.test(r)));
    }
  });

  // 2. 3-Layer Echo & Infinite-Loop Firewall
  await runSection("2_three_layer_echo_and_loop_firewall", async () => {
    clearInboundSyncCache();
    const enqueued = [];
    const orch = new InboundSyncOrchestrator({
      enqueueFn: (input) => {
        enqueued.push(input);
        return { jobId: `echo_job_${enqueued.length}` };
      },
      nowFn: () => Date.parse("2026-12-26T04:00:00.000Z"),
    });
    orch.updateConfig({ globalEnabled: true });

    // 2a. Origin platform excluded by target planner
    const xOriginPost = {
      originPlatform: "DYNAMIC_X",
      sourceKind: "browser_passive",
      originNativeId: "x_orig_001",
      content: "Origin post on X should never loop back to X.",
      links: [],
      media: [],
      visibility: "public",
      createdAt: "2026-12-26T04:00:00.000Z",
      capturedAt: "2026-12-26T04:00:00.000Z",
    };
    const prepared = await prepareTargetsForPost(
      xOriginPost,
      xOriginPost.content,
      "short_note",
      false,
      makeRule({ sourceKind: "browser_passive", targetPlatforms: ["DYNAMIC_X", "DYNAMIC_REDNOTE", "DYNAMIC_BLUESKY"] }),
      { useAi: false, nowMs: Date.parse("2026-12-26T04:00:00.000Z") },
    );
    assert.equal(
      prepared.some((t) => t.platform === "DYNAMIC_X"),
      false,
      "Origin platform DYNAMIC_X must be excluded",
    );
    assert.deepEqual(
      prepared.map((t) => t.platform),
      ["DYNAMIC_REDNOTE", "DYNAMIC_BLUESKY"],
    );

    const passiveRule = orch.upsertRule({
      id: "rule_echo_passive",
      name: "Echo Firewall Passive Rule",
      enabled: true,
      sourceKind: "browser_passive",
      targetPlatforms: ["DYNAMIC_X", "DYNAMIC_REDNOTE", "DYNAMIC_WEIBO"],
      deliveryMode: "inbox_review",
    });
    const momentsRule = orch.upsertRule({
      id: "rule_echo_moments",
      name: "Echo Firewall Moments Rule",
      enabled: true,
      sourceKind: "wechat_moments",
      targetPlatforms: ["DYNAMIC_X", "DYNAMIC_REDNOTE"],
      deliveryMode: "inbox_review",
    });

    // 2b. hop >= 1 suppressed
    const hop1Check = checkEchoSuppression(loadInboundSyncStore(), {
      ...xOriginPost,
      originNativeId: "x_hop1_check",
      metadata: { syncHop: 1 },
    });
    assert.equal(hop1Check.suppressed, true);
    assert.equal(hop1Check.reason, "max_hop_exceeded");

    const hop1Ingest = await orch.ingestPost(
      { ...xOriginPost, originNativeId: "x_hop1_ingest", metadata: { syncHop: 1 } },
      { ruleId: passiveRule.id, useAi: false },
    );
    assert.equal(hop1Ingest.outcome, "suppressed_echo");
    assert.equal(hop1Ingest.reason, "max_hop_exceeded");

    // 2c. PostPilot self-publish echo via recordExternalPublishEcho (nativeWorkId, sourceHash, mediaHashes)
    const selfText = "今天上线了 PostPilot 本地自动化同步引擎，零重复发布。";
    const selfEntry = orch.recordExternalPublishEcho({
      platform: "DYNAMIC_REDNOTE",
      nativeWorkId: "xhs_self_pub_7788",
      sourceText: selfText,
      mediaHashes: ["deadbeef11223344"],
      sourceClient: "postpilot_scheduler",
    });

    const nativeIdEcho = await orch.ingestPost(
      {
        originPlatform: "DYNAMIC_REDNOTE",
        sourceKind: "browser_passive",
        originNativeId: "xhs_self_pub_7788",
        content: "Completely edited caption after publish",
        links: [],
        media: [],
        visibility: "public",
        createdAt: "2026-12-26T04:01:00.000Z",
        capturedAt: "2026-12-26T04:01:00.000Z",
      },
      { ruleId: passiveRule.id, useAi: false },
    );
    assert.equal(nativeIdEcho.outcome, "suppressed_echo");
    assert.equal(nativeIdEcho.reason, "echo_native_work_id_match");
    assert.equal(nativeIdEcho.canonicalId, selfEntry.canonicalId);

    const textHashEcho = await orch.ingestPost(
      {
        originPlatform: "DYNAMIC_WEIBO",
        sourceKind: "browser_passive",
        originNativeId: "wb_echo_9001",
        content: `  ${selfText}\u200B  `,
        links: [],
        media: [],
        visibility: "public",
        createdAt: "2026-12-26T04:02:00.000Z",
        capturedAt: "2026-12-26T04:02:00.000Z",
      },
      { ruleId: passiveRule.id, useAi: false },
    );
    assert.equal(textHashEcho.outcome, "suppressed_echo");
    assert.equal(textHashEcho.reason, "echo_source_hash_match");

    const mediaHashEcho = await orch.ingestPost(
      {
        originPlatform: "DYNAMIC_WEIBO",
        sourceKind: "browser_passive",
        originNativeId: "wb_media_echo_9002",
        content: "Brand new caption but same staged image md5",
        links: [],
        media: [{ kind: "image", md5: "DEADBEEF11223344" }],
        visibility: "public",
        createdAt: "2026-12-26T04:03:00.000Z",
        capturedAt: "2026-12-26T04:03:00.000Z",
      },
      { ruleId: passiveRule.id, useAi: false },
    );
    assert.equal(mediaHashEcho.outcome, "suppressed_echo");
    assert.equal(mediaHashEcho.reason, "echo_media_hash_match");

    // 2d. Cross-language CN -> EN adapted variant hash (variantHashes[]) suppresses bounce-back when seen on X
    const cnMomentsPost = {
      originPlatform: "WECHAT_MOMENTS",
      sourceKind: "wechat_moments",
      originNativeId: "mom_cn_to_en_01",
      content: "今天完成了 PostPilot 源端自动同步，中文发朋友圈自动改写为英文推文同步到 X！",
      links: [],
      media: [],
      visibility: "public",
      createdAt: "2026-12-26T04:05:00.000Z",
      capturedAt: "2026-12-26T04:05:00.000Z",
    };
    const enAdaptedTweet =
      "Shipped PostPilot EchoSync today: write once in Chinese on WeChat Moments, auto-adapt to English for X!";

    const capturedCn = await orch.ingestPost(cnMomentsPost, { ruleId: momentsRule.id, useAi: false });
    assert.equal(capturedCn.outcome, "enqueued_inbox");
    assert.ok(capturedCn.item?.id);

    const approvedCn = await orch.approveInboxItem(capturedCn.item.id, {
      selectedPlatforms: ["DYNAMIC_X"],
      overrides: { DYNAMIC_X: { title: "", content: enAdaptedTweet } },
    });
    assert.equal(approvedCn.queuedJobIds.length, 1);

    const ledgerWithVariant = loadInboundSyncStore().echoLedger.find(
      (e) => e.canonicalId === capturedCn.canonicalId && e.hop === 1 && e.platform === "DYNAMIC_X",
    );
    assert.ok(ledgerWithVariant, "Approved X target must record hop:1 echo ledger entry");
    assert.ok(
      ledgerWithVariant.variantHashes.includes(computeTextHash(enAdaptedTweet)),
      "Echo ledger must store adapted English variantHash",
    );

    const bounceBackOnX = await orch.ingestPost(
      {
        originPlatform: "DYNAMIC_X",
        sourceKind: "browser_passive",
        originNativeId: "x_tweet_bounce_555",
        content: enAdaptedTweet,
        links: [],
        media: [],
        visibility: "public",
        createdAt: "2026-12-26T04:06:00.000Z",
        capturedAt: "2026-12-26T04:06:00.000Z",
      },
      { ruleId: passiveRule.id, useAi: false },
    );
    assert.equal(bounceBackOnX.outcome, "suppressed_echo");
    assert.equal(bounceBackOnX.reason, "echo_variant_hash_match");
    assert.equal(bounceBackOnX.canonicalId, capturedCn.canonicalId);
  });

  // 3. 3-Lane Coexistence, Delivery Modes & Meta/LinkedIn OAuth Gate
  await runSection("3_three_lane_coexistence_and_modes", async () => {
    clearInboundSyncCache();
    let fakeNowMs = Date.parse("2026-12-26T02:00:00.000Z");
    const enqueuedJobs = [];
    const orch = new InboundSyncOrchestrator({
      enqueueFn: (input) => {
        enqueuedJobs.push(input);
        return { jobId: `lane_job_${enqueuedJobs.length}` };
      },
      nowFn: () => fakeNowMs,
      officialApiConfiguredPlatforms: [],
    });
    orch.updateConfig({ globalEnabled: true });

    // 3a. inbox_review + 3 lanes + Meta/LinkedIn blocked without official OAuth
    const multiLaneRule = orch.upsertRule({
      id: "rule_three_lanes",
      name: "Three Lane Coexistence",
      enabled: true,
      sourceKind: "webhook_push",
      deliveryMode: "inbox_review",
      targetPlatforms: [
        "DYNAMIC_X",
        "DYNAMIC_REDNOTE",
        "ARTICLE_WEIXIN",
        "ARTICLE_SUBSTACK",
        "DYNAMIC_REDDIT",
        "DYNAMIC_LINKEDIN",
        "DYNAMIC_INSTAGRAM",
        "DYNAMIC_FACEBOOK",
        "DYNAMIC_THREADS",
      ],
    });

    const shortNote = {
      originPlatform: "WEBHOOK_PUSH",
      sourceKind: "webhook_push",
      originNativeId: "short_note_3lane_01",
      content: "本地优先的 EchoSync 三通道编排上线，随手发与长文沉淀互不打架。",
      links: [],
      media: [],
      visibility: "public",
      createdAt: new Date(fakeNowMs).toISOString(),
      capturedAt: new Date(fakeNowMs).toISOString(),
    };
    const resInbox = await orch.ingestPost(shortNote, { ruleId: multiLaneRule.id, useAi: false });
    assert.equal(resInbox.outcome, "enqueued_inbox");
    assert.equal(resInbox.item?.status, "pending_review");
    assert.equal(resInbox.item?.contentShape, "short_note");

    const byPlat = Object.fromEntries(resInbox.item.targets.map((t) => [t.platform, t]));
    assert.equal(byPlat.DYNAMIC_X.lane, "impromptu_fast");
    assert.equal(byPlat.DYNAMIC_REDNOTE.lane, "optimal_slot");
    assert.ok(byPlat.DYNAMIC_REDNOTE.scheduledAt);
    assert.equal(byPlat.ARTICLE_WEIXIN.lane, "digest_material");
    assert.equal(byPlat.ARTICLE_SUBSTACK.lane, "digest_material");
    assert.equal(byPlat.DYNAMIC_REDDIT.lane, "digest_material");

    for (const guardedPlat of ["DYNAMIC_LINKEDIN", "DYNAMIC_INSTAGRAM", "DYNAMIC_FACEBOOK", "DYNAMIC_THREADS"]) {
      assert.ok(byPlat[guardedPlat].blockedReason, `${guardedPlat} must carry blockedReason without OAuth`);
      assert.equal(byPlat[guardedPlat].selected, false, `${guardedPlat} must be deselected without OAuth`);
      const decision = routePublishExecution({
        platform: guardedPlat,
        content: shortNote.content,
        officialApiConfigured: false,
        env: {},
      });
      assert.equal(decision.allowDomInjection, false, `${guardedPlat} must have allowDomInjection=false`);
      assert.equal(decision.strategy, "blocked_requires_official_api");
    }

    const approved = await orch.approveInboxItem(resInbox.item.id);
    assert.equal(approved.queuedJobIds.length, 2, "Only DYNAMIC_X and DYNAMIC_REDNOTE should enqueue");
    assert.ok(approved.materialPackId, "Short note digest targets must create a material-library pack");
    const matLib = JSON.parse(await readFile(join(tempHome, "material-library.json"), "utf8"));
    const digestPack = matLib.materials.find((p) => p.id === approved.materialPackId);
    assert.ok(digestPack, "Material pack must be persisted in isolated POSTPILOT_HOME/material-library.json");
    assert.deepEqual([...digestPack.targetPlatforms].sort(), ["ARTICLE_SUBSTACK", "ARTICLE_WEIXIN", "DYNAMIC_REDDIT"]);

    assert.equal(enqueuedJobs.length, 2);
    for (const job of enqueuedJobs) {
      assert.equal(job.priority, "impromptu");
      assert.equal(job.syncLineage.hop, 1);
      assert.equal(job.syncLineage.canonicalId, resInbox.canonicalId);
      assert.equal(job.syncLineage.inboxItemId, resInbox.item.id);
      assert.equal(
        ["DYNAMIC_LINKEDIN", "DYNAMIC_INSTAGRAM", "DYNAMIC_FACEBOOK", "DYNAMIC_THREADS"].includes(job.platform),
        false,
      );
    }

    // 3b. grace_auto release & cancelByOriginNativeId
    const graceRule = orch.upsertRule({
      id: "rule_grace_mode",
      name: "Grace Window Rule",
      enabled: true,
      sourceKind: "rss_feed",
      deliveryMode: "grace_auto",
      graceWindowMinutes: 15,
      targetPlatforms: ["DYNAMIC_X"],
    });

    const graceRelease = await orch.ingestPost(
      {
        originPlatform: "RSS_FEED",
        sourceKind: "rss_feed",
        originNativeId: "rss_grace_release_1",
        content: "Grace window release check post.",
        links: [],
        media: [],
        visibility: "public",
        createdAt: new Date(fakeNowMs).toISOString(),
        capturedAt: new Date(fakeNowMs).toISOString(),
      },
      { ruleId: graceRule.id, useAi: false },
    );
    assert.equal(graceRelease.outcome, "scheduled_grace");
    assert.equal(graceRelease.item?.status, "grace_waiting");

    const graceCancel = await orch.ingestPost(
      {
        originPlatform: "RSS_FEED",
        sourceKind: "rss_feed",
        originNativeId: "rss_grace_cancel_2",
        content: "Grace window cancel-on-delete check post.",
        links: [],
        media: [],
        visibility: "public",
        createdAt: new Date(fakeNowMs).toISOString(),
        capturedAt: new Date(fakeNowMs).toISOString(),
      },
      { ruleId: graceRule.id, useAi: false },
    );
    assert.equal(graceCancel.outcome, "scheduled_grace");

    // Still inside grace window -> nothing released
    const earlyTick = await orch.tickGraceItems(fakeNowMs + 5 * 60_000);
    assert.equal(earlyTick.count, 0);

    // Source deletion cancels pending grace item
    const cancelRes = orch.cancelByOriginNativeId("RSS_FEED", "rss_grace_cancel_2");
    assert.equal(cancelRes.count, 1);
    assert.deepEqual(cancelRes.cancelledIds, [graceCancel.item.id]);
    assert.equal(orch.getInboxItem(graceCancel.item.id)?.status, "cancelled");

    // Advance past 15-minute grace window -> only surviving item releases
    fakeNowMs += 16 * 60_000;
    const dueTick = await orch.tickGraceItems(fakeNowMs);
    assert.equal(dueTick.count, 1);
    assert.deepEqual(dueTick.releasedIds, [graceRelease.item.id]);
    assert.equal(orch.getInboxItem(graceRelease.item.id)?.status, "queued");
    assert.equal(enqueuedJobs[enqueuedJobs.length - 1].syncLineage.hop, 1);

    // 3c. tag_triggered (#同步 stripped, #原文 verbatim preserved)
    const tagRule = orch.upsertRule({
      id: "rule_tag_mode",
      name: "Tag Triggered Verbatim Rule",
      enabled: true,
      sourceKind: "wechat_filehelper",
      deliveryMode: "tag_triggered",
      triggerTags: ["#同步"],
      stripTriggerTags: true,
      verbatimTags: ["#原文"],
      targetPlatforms: ["DYNAMIC_X", "DYNAMIC_BLUESKY"],
    });

    const ignoredNoTag = await orch.ingestPost(
      {
        originPlatform: "WECHAT_FILEHELPER",
        sourceKind: "wechat_filehelper",
        originNativeId: "fh_notag_1",
        content: "普通备忘录，没有触发标签。",
        links: [],
        media: [],
        visibility: "public",
        createdAt: new Date(fakeNowMs).toISOString(),
        capturedAt: new Date(fakeNowMs).toISOString(),
      },
      { ruleId: tagRule.id, useAi: false },
    );
    assert.equal(ignoredNoTag.outcome, "ignored_no_trigger_tag");

    const verbatimBody = `${"Verbatim sentence preserved character-for-character without truncation. ".repeat(5)}END_MARKER`;
    const taggedRes = await orch.ingestPost(
      {
        originPlatform: "WECHAT_FILEHELPER",
        sourceKind: "wechat_filehelper",
        originNativeId: "fh_tag_verbatim_2",
        content: `${verbatimBody} #同步 #原文`,
        links: [],
        media: [],
        visibility: "public",
        createdAt: new Date(fakeNowMs).toISOString(),
        capturedAt: new Date(fakeNowMs).toISOString(),
      },
      { ruleId: tagRule.id, useAi: false },
    );
    assert.equal(taggedRes.outcome, "dispatched_immediately");
    assert.equal(taggedRes.item?.verbatim, true);
    assert.equal(taggedRes.item?.triggerTagMatched, "#同步");
    assert.equal(taggedRes.item?.cleanContent.includes("#同步"), false);
    assert.equal(taggedRes.item?.cleanContent.includes("#原文"), false);
    assert.equal(taggedRes.item?.cleanContent, verbatimBody);
    for (const t of taggedRes.item.targets) {
      assert.equal(t.content, verbatimBody, `Target ${t.platform} must preserve verbatim content`);
    }
  });

  // 4. WeChat Moments SQLite sns.db (macOS 4-hex wxid suffix stripping) & WeCom Customer Moments
  await runSection("4_wechat_and_wecom_sources", async () => {
    const vaultDir = makeTempDir("postpilot-sns-vault-");
    const snsDbPath = join(vaultDir, "sns.db");

    const pubXml = buildMomentXml({
      username: "wxid_owner",
      createTime: 1766000100,
      privateXml: "<private>0</private>",
      contentDesc: "公开朋友圈：今天发版成功 #同步",
    }).replace(/'/g, "''");
    const privXml = buildMomentXml({
      username: "wxid_owner",
      createTime: 1766000200,
      privateXml: "<private>1</private>",
      contentDesc: "私密朋友圈：不对外公开",
    }).replace(/'/g, "''");
    const otherUserXml = buildMomentXml({
      username: "wxid_other_contact",
      createTime: 1766000300,
      privateXml: "<private>0</private>",
      contentDesc: "好友的朋友圈：绝不应采集",
    }).replace(/'/g, "''");

    const initSql = `
CREATE TABLE SnsTimeLine (
  tid TEXT PRIMARY KEY,
  user_name TEXT NOT NULL,
  create_time INTEGER NOT NULL,
  content TEXT NOT NULL
);
INSERT INTO SnsTimeLine (tid, user_name, create_time, content) VALUES
  ('10001', 'wxid_owner', 1766000100, '${pubXml}'),
  ('10002', 'wxid_owner', 1766000200, '${privXml}'),
  ('10003', 'wxid_other_contact', 1766000300, '${otherUserXml}');
`;
    const sqliteRes = spawnSync("sqlite3", [snsDbPath], { input: initSql, encoding: "utf8" });
    assert.equal(sqliteRes.status, 0, sqliteRes.stderr || "Failed to initialize temporary sns.db");

    // Config passes macOS 4-hex suffixed wxid (`wxid_owner_a1b2`) matching bare `wxid_owner` in SnsTimeLine
    const snsPoll = await pollWeChatMomentsSource({
      decryptedVaultDir: vaultDir,
      ownerWxid: "wxid_owner_a1b2",
    });
    assert.equal(snsPoll.ok, true, snsPoll.error);
    assert.equal(snsPoll.inspectedCount, 2, "Must match only owner rows after stripping _a1b2 suffix");
    assert.equal(snsPoll.posts.length, 2);
    assert.equal(snsPoll.posts[0].originNativeId, "10001");
    assert.equal(snsPoll.posts[0].visibility, "public");
    assert.equal(snsPoll.posts[1].originNativeId, "10002");
    assert.equal(snsPoll.posts[1].visibility, "private");
    assert.ok(snsPoll.nextCursor);

    const rule = makeRule();
    assert.equal(evaluateInboundPrivacy(snsPoll.posts[0], rule).allowed, true);
    assert.equal(evaluateInboundPrivacy(snsPoll.posts[1], rule).allowed, false);

    // Cursor advances monotonically
    const snsPoll2 = await pollWeChatMomentsSource({
      decryptedVaultDir: vaultDir,
      ownerWxid: "wxid_owner_a1b2",
      cursor: snsPoll.nextCursor,
    });
    assert.equal(snsPoll2.ok, true);
    assert.equal(snsPoll2.posts.length, 0);

    // Official WeCom Customer Moments (get_moment_list mock)
    let wecomUrl = "";
    let wecomReqBody = null;
    const wecomPoll = await pollWeComCustomerMoments({
      accessToken: "wecom_demo_token_001",
      apiBaseUrl: "https://qyapi.weixin.qq.com",
      filterType: 1,
      fetchFn: async (input, init = {}) => {
        wecomUrl = typeof input === "string" ? input : input.url;
        wecomReqBody = JSON.parse(String(init.body || "{}"));
        return new Response(
          JSON.stringify({
            errcode: 0,
            errmsg: "ok",
            next_cursor: "wecom_next_cur_2",
            moment_list: [
              {
                moment_id: "mom_wecom_001",
                creator: "owner_staff",
                create_time: 1766001000,
                create_type: 0,
                visible_type: 1,
                text: { content: "企业微信客户朋友圈官方发布 #同步" },
                image: [{ media_id: "img_mid_01", url: "https://cdn.example.com/wecom-1.jpg" }],
                link: { title: "产品动态", url: "https://pulseagent.io/release" },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    assert.equal(wecomPoll.ok, true, wecomPoll.error);
    assert.ok(wecomUrl.includes("/cgi-bin/externalcontact/get_moment_list"));
    assert.equal(wecomReqBody.filter_type, 1);
    assert.ok(wecomReqBody.end_time - wecomReqBody.start_time <= 29 * 86_400);
    assert.equal(wecomPoll.nextCursor, "wecom_next_cur_2");
    assert.equal(wecomPoll.posts.length, 1);
    assert.equal(wecomPoll.posts[0].originPlatform, "WECOM_MOMENTS");
    assert.equal(wecomPoll.posts[0].sourceKind, "wecom_moments");
    assert.equal(wecomPoll.posts[0].originNativeId, "mom_wecom_001");
    assert.equal(wecomPoll.posts[0].visibility, "public");
    assert.equal(wecomPoll.posts[0].media.length, 1);
  });

  // 5. Official RSS/Atom (YouTube/Substack/304), WeChat MP, Bluesky, Threads, Local Folder & Webhook
  await runSection("5_official_rss_bluesky_threads_folder_webhook", async () => {
    // 5a. YouTube Atom + 304 Not Modified
    const ytFeedUrl = buildYouTubeRssUrl("UC_postpilot_test_01");
    const ytAtomXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
  <title>PostPilot Channel</title>
  <entry>
    <id>yt:video:vidDemo123</id>
    <yt:videoId>vidDemo123</yt:videoId>
    <yt:channelId>UC_postpilot_test_01</yt:channelId>
    <title>EchoSync Demo Video</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=vidDemo123"/>
    <author><name>PostPilot</name></author>
    <published>2026-12-26T01:00:00Z</published>
    <media:group>
      <media:description>Watch how EchoSync automates cross-posting safely.</media:description>
      <media:thumbnail url="https://i.ytimg.com/vi/vidDemo123/hqdefault.jpg"/>
    </media:group>
  </entry>
</feed>`;
    const ytRes = await pollRssAtomFeed({
      feedUrl: ytFeedUrl,
      fetchFn: async () =>
        new Response(ytAtomXml, {
          status: 200,
          headers: { etag: '"yt-etag-v1"', "last-modified": "Sat, 26 Dec 2026 01:00:00 GMT" },
        }),
    });
    assert.equal(ytRes.ok, true);
    assert.equal(ytRes.notModified, false);
    assert.equal(ytRes.etag, '"yt-etag-v1"');
    assert.equal(ytRes.posts.length, 1);
    assert.equal(ytRes.posts[0].originPlatform, "VIDEO_YOUTUBE");
    assert.equal(ytRes.posts[0].sourceKind, "youtube_rss");
    assert.equal(ytRes.posts[0].originNativeId, "vidDemo123");
    assert.equal(ytRes.posts[0].sourceUrl, "https://www.youtube.com/watch?v=vidDemo123");

    let seenIfNoneMatch = null;
    const yt304 = await pollRssAtomFeed({
      feedUrl: ytFeedUrl,
      etag: ytRes.etag,
      cursor: ytRes.nextCursor,
      fetchFn: async (_url, init = {}) => {
        seenIfNoneMatch = new Headers(init.headers).get("if-none-match");
        return new Response(null, { status: 304, headers: { etag: '"yt-etag-v1"' } });
      },
    });
    assert.equal(seenIfNoneMatch, '"yt-etag-v1"');
    assert.equal(yt304.ok, true);
    assert.equal(yt304.notModified, true);
    assert.equal(yt304.posts.length, 0);
    assert.equal(yt304.nextCursor, ytRes.nextCursor);

    // 5b. Substack RSS
    const substackXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>Founder Notes</title>
    <item>
      <title>Issue #42: Local-First Sync</title>
      <link>https://founder.substack.com/p/issue-42</link>
      <guid>sub-guid-42</guid>
      <pubDate>Sat, 26 Dec 2026 02:00:00 GMT</pubDate>
      <content:encoded><![CDATA[<p>Hello <b>readers</b>, read the full guide.</p><img src="https://substackcdn.com/cover42.jpg"/>]]></content:encoded>
    </item>
  </channel>
</rss>`;
    const subRes = await pollRssAtomFeed({
      feedUrl: "https://founder.substack.com/feed",
      fetchFn: async () => new Response(substackXml, { status: 200 }),
    });
    assert.equal(subRes.ok, true);
    assert.equal(subRes.posts.length, 1);
    assert.equal(subRes.posts[0].originPlatform, "ARTICLE_SUBSTACK");
    assert.equal(subRes.posts[0].sourceKind, "substack_rss");
    assert.ok(subRes.posts[0].content.includes("Hello readers"));
    assert.equal(subRes.posts[0].media.length, 1);

    // 5c. WeChat MP freepublish/batchget mock
    const mpRes = await pollWeChatMpPublished({
      accessToken: "mp_demo_token_001",
      fetchFn: async (input) => {
        const u = typeof input === "string" ? input : input.url;
        assert.ok(u.includes("/cgi-bin/freepublish/batchget"));
        return new Response(
          JSON.stringify({
            errcode: 0,
            total_count: 1,
            item_count: 1,
            item: [
              {
                article_id: "mp_art_9001",
                update_time: 1766002000,
                content: {
                  news_item: [
                    {
                      title: "公众号深度复盘",
                      author: "PostPilot",
                      digest: "文章摘要",
                      content: '<p>完整正文内容</p><img data-src="https://mmbiz.qpic.cn/pic1.jpg"/>',
                      url: "https://mp.weixin.qq.com/s/demo9001",
                      thumb_url: "https://mmbiz.qpic.cn/thumb9001.jpg",
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    assert.equal(mpRes.ok, true);
    assert.equal(mpRes.totalCount, 1);
    assert.equal(mpRes.posts.length, 1);
    assert.equal(mpRes.posts[0].originPlatform, "ARTICLE_WEIXIN");
    assert.equal(mpRes.posts[0].sourceKind, "wechat_mp");
    assert.equal(mpRes.posts[0].originNativeId, "mp_art_9001:0");
    assert.equal(mpRes.posts[0].media.length, 2);

    // 5d. Bluesky ATProto author feed (skips reposts)
    const bskyRes = await pollBlueskyAuthorFeed({
      actor: "postpilot.bsky.social",
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            feed: [
              {
                post: {
                  uri: "at://did:plc:abc123/app.bsky.feed.post/3korig1",
                  cid: "bafyreiorig1",
                  author: { did: "did:plc:abc123", handle: "postpilot.bsky.social", displayName: "PostPilot" },
                  record: {
                    text: "Original Bluesky post with #buildinpublic",
                    createdAt: "2026-12-26T03:00:00Z",
                    facets: [{ features: [{ $type: "app.bsky.richtext.facet#tag", tag: "buildinpublic" }] }],
                  },
                },
              },
              {
                reason: { $type: "app.bsky.feed.defs#reasonRepost" },
                post: {
                  uri: "at://did:plc:someone/app.bsky.feed.post/3krepost2",
                  cid: "bafyreirepost2",
                  record: { text: "Reposted content must be skipped", createdAt: "2026-12-26T03:05:00Z" },
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });
    assert.equal(bskyRes.ok, true);
    assert.equal(bskyRes.posts.length, 1, "Bluesky poller must skip repost entries");
    assert.equal(bskyRes.posts[0].originPlatform, "DYNAMIC_BLUESKY");
    assert.equal(bskyRes.posts[0].originNativeId, "at://did:plc:abc123/app.bsky.feed.post/3korig1");

    // 5e. Threads official own-posts API mock
    const threadsRes = await pollThreadsOwnPosts({
      accessToken: "threads_demo_token_001",
      fetchFn: async (_url, init = {}) => {
        assert.equal(new Headers(init.headers).get("authorization"), "Bearer threads_demo_token_001");
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "thr_9001",
                text: "Official Threads API post",
                media_type: "TEXT_POST",
                permalink: "https://www.threads.net/@postpilot/post/thr_9001",
                timestamp: "2026-12-26T03:10:00Z",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    assert.equal(threadsRes.ok, true);
    assert.equal(threadsRes.posts.length, 1);
    assert.equal(threadsRes.posts[0].originPlatform, "DYNAMIC_THREADS");
    assert.equal(threadsRes.posts[0].sourceKind, "threads_api");

    // 5f. Local Markdown / Obsidian folder scanner (frontmatter + symlink traversal guard)
    const mdVaultDir = makeTempDir("postpilot-md-vault-");
    const outsideDir = makeTempDir("postpilot-md-outside-");
    await writeFile(
      join(outsideDir, "outside-secret.md"),
      "---\ntitle: Escaped\nsync: true\n---\nOUTSIDE_SYMLINK_SECRET",
      "utf8",
    );
    await writeFile(join(outsideDir, "outside.png"), Buffer.from("fake-outside-png"));
    await writeFile(join(mdVaultDir, "cover.png"), Buffer.from("fake-inside-png"));
    await writeFile(
      join(mdVaultDir, "published-note.md"),
      "---\ntitle: Obsidian Sync Note\nsync: true\ntags: [ai, echoes]\ncover: cover.png\n---\nBody with ![bad](../outside.png)",
      "utf8",
    );
    await writeFile(join(mdVaultDir, "private-draft.md"), "# Private Draft\nNo sync flag here.", "utf8");
    await symlink(join(outsideDir, "outside-secret.md"), join(mdVaultDir, "escape-link.md"));

    const folderRes = await scanLocalMarkdownFolder({ folderPath: mdVaultDir });
    assert.equal(folderRes.ok, true);
    assert.equal(folderRes.posts.length, 2, "Symlink pointing outside folderPath must be skipped");
    assert.equal(
      folderRes.posts.some((p) => p.content.includes("OUTSIDE_SYMLINK_SECRET")),
      false,
      "Symlink escape target must never be read",
    );
    const pubMd = folderRes.posts.find((p) => p.title === "Obsidian Sync Note");
    const privMd = folderRes.posts.find((p) => p.title === "Private Draft");
    assert.ok(pubMd);
    assert.equal(pubMd.visibility, "public");
    assert.equal(pubMd.media.length, 1, "Only in-vault cover.png allowed; ../outside.png traversal blocked");
    assert.ok(pubMd.media[0].localPath?.endsWith("cover.png"));
    assert.ok(privMd);
    assert.equal(privMd.visibility, "private");

    // 5g. Universal webhook capture payload normalizer (fail-closed visibility, local path strip, base64 0600 staging)
    const omittedVis = await normalizeWebhookCapturePayload(
      { originPlatform: "WECHAT_MOMENTS", content: "Missing visibility must fail closed" },
      { postPilotHome: tempHome },
    );
    assert.equal(omittedVis.post.visibility, "unknown");
    const bogusVis = await normalizeWebhookCapturePayload(
      {
        originPlatform: "WECHAT_MOMENTS",
        content: "Non-canonical visibility must fail closed",
        visibility: "friends_only",
        imagePaths: ["/etc/passwd"],
      },
      { postPilotHome: tempHome },
    );
    assert.equal(bogusVis.post.visibility, "unknown");
    assert.equal(bogusVis.post.media.length, 0, "Local imagePaths must be dropped unless allowLocalFilePaths=true");

    const tinyPngB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const webhookRes = await normalizeWebhookCapturePayload(
      {
        originPlatform: "WECHAT_MOMENTS",
        content: "iOS 快捷指令随手发测试 #同步",
        visibility: "public",
        tags: ["#同步"],
        imagesBase64: [{ name: "shot.png", mimeType: "image/png", data: `data:image/png;base64,${tinyPngB64}` }],
      },
      { postPilotHome: tempHome },
    );
    assert.equal(webhookRes.post.visibility, "public");
    assert.equal(webhookRes.post.media.length, 1);
    const stagedPath = webhookRes.post.media[0].localPath;
    assert.ok(stagedPath?.startsWith(join(tempHome, "inbound-media")));
    assert.equal((await stat(stagedPath)).mode & 0o777, 0o600, "Staged webhook image must have 0600 permissions");

    // 5h. SSRF guard blocks loopback & cloud metadata feeds
    for (const ssrfUrl of ["http://127.0.0.1:8797/feed.xml", "http://169.254.169.254/latest/meta-data", "http://localhost/rss"]) {
      const blockedFeed = await pollRssAtomFeed({
        feedUrl: ssrfUrl,
        originPlatform: "RSS",
        sourceKind: "rss_feed",
        fetchFn: async () => {
          throw new Error(`SSRF URL should never be fetched: ${ssrfUrl}`);
        },
      });
      assert.equal(blockedFeed.ok, false, `SSRF feed URL must be rejected: ${ssrfUrl}`);
    }
  });

  // 6. Passive Browser Capture Policy & Anti-Ban Matches Guard
  await runSection("6_passive_browser_capture_policy", async () => {
    const policySrc = await readFile(join(REPO_ROOT, "src/postpilot/passive-capture-policy.ts"), "utf8");
    const observerSrc = await readFile(join(REPO_ROOT, "src/contents/passive-publish-observer.ts"), "utf8");

    const deniedHosts = [
      "facebook.com",
      "fb.com",
      "instagram.com",
      "instagr.am",
      "threads.com",
      "threads.net",
      "linkedin.com",
      "lnkd.in",
    ];
    for (const host of deniedHosts) {
      assert.ok(policySrc.includes(`"${host}"`), `Static PASSIVE_CAPTURE_DENY_HOSTS missing ${host}`);
    }

    const matchesBlock = observerSrc.match(/matches:\s*\[([\s\S]*?)\]/);
    assert.ok(matchesBlock, "passive-publish-observer.ts must export PlasmoCSConfig matches array");
    const matchesEntries = [...matchesBlock[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    assert.ok(matchesEntries.length >= 1);
    for (const pattern of matchesEntries) {
      assert.equal(
        /facebook|instagram|threads|linkedin|<all_urls>|\*:\/\/\*/i.test(pattern),
        false,
        `Forbidden match pattern: ${pattern}`,
      );
    }

    // Runtime check importing src/postpilot/passive-capture-policy.ts
    const policy = await import(new URL("../src/postpilot/passive-capture-policy.ts", import.meta.url).href);
    for (const host of deniedHosts) {
      for (const testUrl of [`https://${host}/compose`, `https://www.${host}/feed`]) {
        assert.equal(policy.isPassiveCaptureHostDenied(testUrl), true, `Must deny ${testUrl}`);
        assert.equal(policy.resolvePassiveCapturePlatform(testUrl), null, `Must resolve null for ${testUrl}`);
        assert.equal(
          policy.buildPassiveCapturePayload({
            sourceUrl: testUrl,
            content: "Attempted capture on hard-denied social network",
          }),
          null,
          `Must block payload on ${testUrl}`,
        );
      }
    }

    const allowedCases = [
      ["https://x.com/postpilot/status/123456789", "DYNAMIC_X"],
      ["https://twitter.com/compose/post", "DYNAMIC_X"],
      ["https://creator.xiaohongshu.com/publish/publish", "DYNAMIC_REDNOTE"],
      ["https://zhuanlan.zhihu.com/p/998877", "ARTICLE_ZHIHU"],
      ["https://www.zhihu.com/pin", "DYNAMIC_ZHIHU"],
      ["https://weibo.com/u/123", "DYNAMIC_WEIBO"],
      ["https://mp.weixin.qq.com/cgi-bin/appmsg", "ARTICLE_WEIXIN"],
      ["https://web.okjike.com/originalPost/abc123", "DYNAMIC_OKJIKE"],
    ];
    for (const [url, expectedPlatform] of allowedCases) {
      assert.equal(
        policy.resolvePassiveCapturePlatform(url),
        expectedPlatform,
        `Expected ${expectedPlatform} for ${url}`,
      );
    }

    const stripped = policy.stripPassiveCaptureSecrets(
      "Secret Bearer fake_token_demo_998877 and sk-demo-fake-key-12345678 and lic_test_token_001.sig_fake_999 and SESSDATA=abc123xyz",
    );
    assert.equal(stripped.includes("fake_token_demo_998877"), false);
    assert.equal(stripped.includes("sk-demo-fake-key-12345678"), false);
    assert.equal(stripped.includes("lic_test_token_001.sig_fake_999"), false);
    assert.equal(stripped.includes("abc123xyz"), false);
    assert.ok(stripped.includes("[REDACTED]"));

    const payload = policy.buildPassiveCapturePayload({
      sourceUrl: "https://x.com/postpilot/status/987654321?token=secret999&keep=1#frag",
      content: "Published update with Bearer fake_token_demo_998877 inside text!",
    });
    assert.ok(payload);
    assert.equal(payload.originPlatform, "DYNAMIC_X");
    assert.equal(payload.originNativeId, "987654321");
    assert.equal(payload.content.includes("fake_token_demo_998877"), false);
    assert.equal(payload.sourceUrl.includes("secret999"), false);
    assert.ok(payload.sourceUrl.includes("keep=1"));
  });

  // 7. Live Bridge HTTP Routes, CLI, MCP 61 Tools & A2A 27 Skills 1:1 Parity
  await runSection("7_live_bridge_http_and_cli_mcp_a2a", async () => {
    const bridgePort = 19100 + Math.floor(Math.random() * 700);
    const bridgeHome = makeTempDir("postpilot-inbound-bridge-");
    let bridgeStderr = "";
    const child = spawn(process.execPath, [resolve(REPO_ROOT, "agent/dist/bridge/server.js")], {
      env: {
        ...process.env,
        POSTPILOT_HOME: bridgeHome,
        POSTPILOT_BRIDGE_PORT: String(bridgePort),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      bridgeStderr += chunk;
    });

    try {
      const deadline = Date.now() + 10_000;
      let token = "";
      while (Date.now() < deadline) {
        if (child.exitCode !== null) {
          throw new Error(`Bridge exited early (code=${child.exitCode}): ${bridgeStderr.trim()}`);
        }
        try {
          const h = await fetch(`http://127.0.0.1:${bridgePort}/v1/health`);
          if (h.ok) {
            const cfg = JSON.parse(await readFile(join(bridgeHome, "local-api.json"), "utf8"));
            token = cfg.token;
            break;
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 150));
      }
      assert.ok(token.length >= 32, `Bridge failed to start in isolated home: ${bridgeStderr.trim()}`);

      // Unauthenticated requests must be rejected with 401
      assert.equal((await fetch(`http://127.0.0.1:${bridgePort}/v1/inbound-sync/status`)).status, 401);
      assert.equal(
        (
          await fetch(`http://127.0.0.1:${bridgePort}/v1/ingest/capture`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ content: "Unauth capture" }),
          })
        ).status,
        401,
      );

      const authFetchText = async (path, init = {}) => {
        const res = await fetch(`http://127.0.0.1:${bridgePort}${path}`, {
          ...init,
          headers: {
            authorization: `Bearer ${token}`,
            ...(init.body ? { "content-type": "application/json" } : {}),
            ...(init.headers || {}),
          },
        });
        const text = await res.text();
        assert.equal(text.includes(token), false, `Bridge response for ${path} must never echo bearer token`);
        return { status: res.status, text, json: JSON.parse(text) };
      };

      const statusRes = await authFetchText("/v1/inbound-sync/status");
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.json.ok, true);
      assert.equal(statusRes.json.result.status.globalEnabled, false);
      assert.equal(statusRes.json.result.shortcut.schema, "postpilot.ios-shortcut/v1");

      const configRes = await authFetchText("/v1/inbound-sync/config", {
        method: "POST",
        body: JSON.stringify({ globalEnabled: true, passiveBrowserCaptureEnabled: false }),
      });
      assert.equal(configRes.status, 200);
      assert.equal(configRes.json.result.status.globalEnabled, true);

      const listRulesRes = await authFetchText("/v1/inbound-sync/rules");
      assert.equal(listRulesRes.status, 200);
      assert.ok(listRulesRes.json.result.rules.length >= 3);

      const upsertRuleRes = await authFetchText("/v1/inbound-sync/rules", {
        method: "POST",
        body: JSON.stringify({
          id: "rule_live_bridge_verify",
          name: "Live Bridge Capture Rule",
          enabled: true,
          sourceKind: "webhook_push",
          deliveryMode: "inbox_review",
          targetPlatforms: ["DYNAMIC_X", "ARTICLE_WEIXIN"],
        }),
      });
      assert.equal(upsertRuleRes.status, 200);
      assert.equal(upsertRuleRes.json.result.rule.id, "rule_live_bridge_verify");

      const captureRes = await authFetchText("/v1/ingest/capture", {
        method: "POST",
        body: JSON.stringify({
          originPlatform: "WECHAT_MOMENTS",
          sourceKind: "webhook_push",
          originNativeId: "live_bridge_cap_01",
          content: "Bridge HTTP 实时捕获验证：公开随手发进入收件箱。",
          visibility: "public",
          ruleId: "rule_live_bridge_verify",
          useAi: false,
        }),
      });
      assert.equal(captureRes.status, 200);
      assert.equal(captureRes.json.result.outcome, "enqueued_inbox");
      const inboxId = captureRes.json.result.item.id;
      assert.ok(inboxId);

      const inboxRes = await authFetchText("/v1/inbound-sync/inbox?status=pending_review");
      assert.equal(inboxRes.status, 200);
      assert.ok(inboxRes.json.result.items.some((i) => i.id === inboxId));

      const approveRes = await authFetchText(`/v1/inbound-sync/inbox/${encodeURIComponent(inboxId)}/approve`, {
        method: "POST",
        body: JSON.stringify({ note: "Approved in isolated verification gate" }),
      });
      assert.equal(approveRes.status, 200);
      assert.equal(approveRes.json.result.item.status, "queued");
      assert.ok(
        Array.isArray(approveRes.json.result.queuedJobIds) && approveRes.json.result.queuedJobIds.length >= 1,
        "Approve must populate queuedJobIds from scheduler enqueue result",
      );
      assert.ok(approveRes.json.result.materialPackId);

      // Re-approving an already queued item must be idempotent and MUST NOT double-enqueue
      const reApproveRes = await authFetchText(`/v1/inbound-sync/inbox/${encodeURIComponent(inboxId)}/approve`, {
        method: "POST",
        body: JSON.stringify({ note: "Duplicate approve retry" }),
      });
      assert.equal(reApproveRes.status, 200);
      assert.deepEqual(reApproveRes.json.result.queuedJobIds, approveRes.json.result.queuedJobIds);

      const queueRes = await authFetchText("/v1/queue");
      assert.equal(queueRes.status, 200);
      const syncedJobs = queueRes.json.result.jobs.filter(
        (j) => j.platform === "DYNAMIC_X" && j.syncLineage?.inboxItemId === inboxId,
      );
      assert.equal(syncedJobs.length, 1, "Approved inbox item must enqueue exactly 1 live scheduler job for DYNAMIC_X");
      const syncedJob = syncedJobs[0];
      assert.equal(syncedJob.priority, "impromptu");
      assert.equal(syncedJob.syncLineage?.hop, 1);

      const auditRes = await authFetchText("/v1/inbound-sync/audit?limit=20");
      assert.equal(auditRes.status, 200);
      const actions = auditRes.json.result.entries.map((e) => e.action);
      assert.ok(actions.includes("captured"));
      assert.ok(actions.includes("approved"));

      const shortcutRes = await authFetchText("/v1/inbound-sync/shortcut-blueprint");
      assert.equal(shortcutRes.status, 200);
      assert.equal(shortcutRes.json.result.schema, "postpilot.ios-shortcut/v1");
      assert.ok(shortcutRes.json.result.localEndpointUrl.endsWith("/v1/ingest/capture"));
      assert.ok(shortcutRes.json.result.cloudEndpointUrl.endsWith("/v1/ingest/capture"));
      assert.equal(shortcutRes.json.result.authHeader, "Authorization: Bearer <YOUR_POSTPILOT_TOKEN>");
    } finally {
      child.kill("SIGTERM");
    }

    // CLI sync:status & sync:shortcut
    const cliJs = resolve(REPO_ROOT, "agent/dist/cli.js");
    const cliStatus = spawnSync(process.execPath, [cliJs, "sync:status"], {
      env: { ...process.env, POSTPILOT_HOME: tempHome },
      encoding: "utf8",
    });
    assert.equal(cliStatus.status, 0, cliStatus.stderr || cliStatus.stdout);
    const cliStatusJson = JSON.parse(cliStatus.stdout);
    assert.equal(cliStatusJson.ok, true);
    assert.equal(cliStatusJson.result.shortcut.schema, "postpilot.ios-shortcut/v1");

    const cliShortcut = spawnSync(process.execPath, [cliJs, "sync:shortcut"], {
      env: { ...process.env, POSTPILOT_HOME: tempHome },
      encoding: "utf8",
    });
    assert.equal(cliShortcut.status, 0, cliShortcut.stderr || cliShortcut.stdout);
    const cliShortcutJson = JSON.parse(cliShortcut.stdout);
    assert.equal(cliShortcutJson.ok, true);
    assert.equal(cliShortcutJson.result.schema, "postpilot.ios-shortcut/v1");

    // Live MCP stdio: 61 tools with boolean annotations + postpilot_inbound_sync_status call
    const mcpProc = spawn(process.execPath, [resolve(REPO_ROOT, "agent/dist/mcp/server.js")], {
      env: { ...process.env, POSTPILOT_HOME: tempHome },
      stdio: ["pipe", "pipe", "pipe"],
    });
    try {
      const lines = [];
      let buf = "";
      mcpProc.stdout.setEncoding("utf8");
      mcpProc.stdout.on("data", (chunk) => {
        buf += chunk;
        let idx = buf.indexOf("\n");
        while (idx >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line) lines.push(JSON.parse(line));
          idx = buf.indexOf("\n");
        }
      });
      const waitForId = async (id) => {
        const dl = Date.now() + 8_000;
        while (Date.now() < dl) {
          const found = lines.find((m) => m.id === id);
          if (found) return found;
          await new Promise((r) => setTimeout(r, 50));
        }
        throw new Error(`Timed out waiting for MCP response id=${id}`);
      };

      mcpProc.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "verify", version: "1.0" } },
        })}\n`,
      );
      await waitForId(1);

      mcpProc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`);
      const listResp = await waitForId(2);
      const liveTools = listResp.result.tools;
      assert.equal(liveTools.length, 61, `Expected 61 live MCP tools, got ${liveTools.length}`);
      for (const t of liveTools) {
        assert.equal(typeof t.annotations?.readOnlyHint, "boolean", `Tool ${t.name} missing readOnlyHint`);
        assert.equal(typeof t.annotations?.destructiveHint, "boolean", `Tool ${t.name} missing destructiveHint`);
        assert.equal(typeof t.annotations?.idempotentHint, "boolean", `Tool ${t.name} missing idempotentHint`);
      }
      for (const expectedTool of [
        "postpilot_inbound_sync_status",
        "postpilot_inbound_sync_rules",
        "postpilot_inbound_sync_capture",
        "postpilot_inbound_sync_decide",
      ]) {
        assert.ok(
          liveTools.some((t) => t.name === expectedTool),
          `Missing MCP tool: ${expectedTool}`,
        );
      }

      mcpProc.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "postpilot_inbound_sync_status",
            arguments: { includeInbox: true, includeAudit: true },
          },
        })}\n`,
      );
      const callResp = await waitForId(3);
      const parsedStatus = JSON.parse(callResp.result.content[0].text);
      assert.equal(parsedStatus.shortcut.schema, "postpilot.ios-shortcut/v1");
      assert.ok(Array.isArray(parsedStatus.inbox?.items));
      assert.ok(Array.isArray(parsedStatus.audit?.entries));
    } finally {
      mcpProc.kill("SIGTERM");
    }

    // A2A 27 skills 1:1 parity
    const cardRaw = JSON.parse(await readFile(join(REPO_ROOT, "agent/a2a/agent-card.json"), "utf8"));
    const a2aSrc = await readFile(join(REPO_ROOT, "agent/a2a/server.ts"), "utf8");
    const cardIds = cardRaw.skills.map((s) => s.id).sort();
    const serverSkillsBlock = a2aSrc.match(/const AGENT_CARD\s*=\s*\{[\s\S]*?skills:\s*\[([\s\S]*?)\]\s*,?\s*\};/);
    assert.ok(serverSkillsBlock, "Missing AGENT_CARD.skills in agent/a2a/server.ts");
    const serverIds = [...serverSkillsBlock[1].matchAll(/id:\s*"([^"]+)"/g)].map((m) => m[1]).sort();
    assert.deepEqual(cardIds, serverIds, "A2A agent-card.json and server.ts skills must match 1:1");
    assert.equal(cardIds.length, 27, `Expected 27 A2A skills, got ${cardIds.length}`);
    assert.ok(cardIds.includes("inbound-auto-sync"));
  });

  // 8. Cloud Studio IngestStore (capture, dedup, visibility block, redaction, tenant A/B isolation, ack)
  await runSection("8_cloud_studio_ingest_store", async () => {
    const store = new IngestStore();

    const secretPayload = {
      originPlatform: "WECHAT_MOMENTS",
      sourceKind: "webhook_push",
      originNativeId: "cloud_cap_001",
      content:
        "Cloud relay note with Bearer fake_token_demo_998877 and sk-demo-fake-key-12345678 and lic_test_token_001.sig_fake_999",
      visibility: "public",
    };

    const capA1 = await store.capture("tenant_alpha", secretPayload);
    assert.equal(capA1.ok, true);
    assert.equal(capA1.idempotent, false);
    assert.equal(capA1.item.tenantId, "tenant_alpha");
    assert.equal(capA1.item.status, "pending");
    assert.equal(capA1.item.payload.content.includes("fake_token_demo_998877"), false);
    assert.equal(capA1.item.payload.content.includes("sk-demo-fake-key-12345678"), false);
    assert.equal(capA1.item.payload.content.includes("lic_test_token_001.sig_fake_999"), false);
    assert.ok(capA1.item.payload.content.includes("[REDACTED]"));

    // Idempotent deduplication within same tenant
    const capA1Dup = await store.capture("tenant_alpha", { ...secretPayload });
    assert.equal(capA1Dup.ok, true);
    assert.equal(capA1Dup.idempotent, true);
    assert.equal(capA1Dup.item.id, capA1.item.id);

    // Non-public or omitted visibility blocked (fail-closed)
    for (const vis of [undefined, null, "", "private", "group_restricted", "unknown"]) {
      const blocked = await store.capture("tenant_alpha", {
        originPlatform: "WECHAT_MOMENTS",
        sourceKind: "wechat_moments",
        content: "Private item must never enter cloud relay",
        ...(vis !== undefined ? { visibility: vis } : {}),
      });
      assert.equal(blocked.ok, false);
      assert.equal(blocked.status, 400);
      assert.equal(blocked.error, "NON_PUBLIC_VISIBILITY_BLOCKED");
    }

    // Strict tenant A / B isolation
    const capB1 = await store.capture("tenant_beta", { ...secretPayload });
    assert.equal(capB1.ok, true);
    assert.equal(capB1.idempotent, false);
    assert.notEqual(capB1.item.id, capA1.item.id);

    const pendingA = await store.listPending("tenant_alpha");
    const pendingB = await store.listPending("tenant_beta");
    assert.equal(pendingA.length, 1);
    assert.equal(pendingA[0].id, capA1.item.id);
    assert.equal(pendingB.length, 1);
    assert.equal(pendingB[0].id, capB1.item.id);

    // Cross-tenant ack must update 0 rows
    const crossAck = await store.ack("tenant_beta", [capA1.item.id], "pulled");
    assert.equal(crossAck.ok, true);
    assert.equal(crossAck.updatedCount, 0);
    assert.equal((await store.listPending("tenant_alpha")).length, 1);

    // Same-tenant ack removes item from pending queue without affecting tenant B
    const ownAck = await store.ack("tenant_alpha", [capA1.item.id], "dispatched");
    assert.equal(ownAck.ok, true);
    assert.equal(ownAck.updatedCount, 1);
    assert.equal((await store.listPending("tenant_alpha")).length, 0);
    assert.equal((await store.listPending("tenant_beta")).length, 1);

    // Invalid ack status rejected
    const badAck = await store.ack("tenant_beta", [capB1.item.id], "unknown_status");
    assert.equal(badAck.ok, false);
    assert.equal(badAck.status, 400);
    assert.equal(badAck.error, "INVALID_ACK_STATUS");
  });

  console.log(
    JSON.stringify(
      {
        ok: true,
        passed: passed.length,
        total: 8,
        checks: passed,
      },
      null,
      2,
    ),
  );
} finally {
  if (prevHome === undefined) Reflect.deleteProperty(process.env, "POSTPILOT_HOME");
  else process.env.POSTPILOT_HOME = prevHome;
  await rm(tempHome, { recursive: true, force: true });
  for (const dir of extraTempDirs) {
    await rm(dir, { recursive: true, force: true });
  }
}
