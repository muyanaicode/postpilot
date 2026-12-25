#!/usr/bin/env node
/**
 * Isolated end-to-end verification gate for PostPilot × AiToEarn Clean-Room Upgrades (D-037 / D-043 / D-044).
 * Uses an isolated temp POSTPILOT_HOME in os.tmpdir() — NEVER touches live ~/.postpilot/.
 *
 * Covers 8 deterministic suites:
 *   1. Clean-Room & License Hygiene Gate (zero scraped URLs, zero proprietary markers, zero TSX hex, zero secrets, zero EN CJK)
 *   2. Material & Media Library (SHA-256 dedup, 0600 perms, move/copy/filter-delete, maxUseCount auto-archive, pickOptimalMaterial)
 *   3. Brand Voice & 90-Day Style Memory (group presets, 20-rule cap, <=120 char limit, promo stripping, disableMemory)
 *   4. AI Repurpose, Limits & Cover Solver (strictest intersection, prompt decoupling, 16px cover solver, 5 modes, SRT)
 *   5. Calendar & Performance Analytics (2025-2027 solar terms & festivals, Month+2h Week, 3h cache TTL, 1h cooldown, 3x Promise dedup)
 *   6. Official APIs (8 global), Media Preflight & Dynamic Options (0600 redaction, error classifier + IG 2207069, resolveMediaRules,
 *      bilingual PublishValidationIssue, MediaAdaptationCache, UTF-16 topic offsets, Bilibili/YouTube/Pinterest/Threads options)
 *   7. At-Most-Once Checkpointing & Calendar Reschedule (checkpointWorkId finalize-only, reapStaleRunningJobs, rescheduleJob,
 *      updatePublishedJob, getRecoverablePausedSummary excluding publish_outcome_uncertain)
 *   8. 4-Entrypoint Contract Checks (A2A agent-card parity, Bridge HTTP routes, MCP tool registrations, CLI verbs)
 *
 * Pass `--core-only` to run Sections 1–7 while Wave 2 hub wiring is in flight; default runs all 8 strictly.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync } from "node:fs";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AutonomousDripScheduler, computeFileMd5Hex } from "../agent/dist/bridge/scheduler.js";
import {
  calcEffectiveLimitsDetailed,
  entriesToSrt,
  formatSrtTimestamp,
  repurposeWithAI,
  solveCoverDimensions,
  splitVisualAndCaptionPrompts,
  validateDecoupledPrompts,
} from "../agent/dist/core/ai-repurpose.js";
import {
  STYLE_MEMORY_MAX_ACTIVE_RULES,
  buildVoiceSystemAddendum,
  containsEphemeralPromoNoise,
  createStyleMemoryRule,
  createVoicePreset,
  distillStyleMemory,
  getBrandVoicePath,
  resolveVoicePresetForGroup,
  toggleStyleMemoryRule,
} from "../agent/dist/core/brand-voice.js";
import {
  ANALYTICS_CACHE_TTL_MS,
  ANALYTICS_REFRESH_COOLDOWN_MS,
  buildCalendarView,
  clearAnalyticsMemoryCache,
  getAccountMetricsSummary,
  getAnalyticsSnapshotsPath,
  getMarketingFestivals,
  getWorkMetricsSummary,
  recordAccountSnapshot,
  recordWorkSnapshot,
  runDedupedRefresh,
} from "../agent/dist/core/calendar-analytics.js";
import {
  addMediaAsset,
  createMaterialPack,
  createMediaGroup,
  deleteMediaAssetsByFilter,
  getMaterialLibraryPath,
  pickOptimalMaterial,
  recordMaterialUse,
  transferMediaAssets,
} from "../agent/dist/core/material-library.js";
import {
  MediaAdaptationCache,
  adaptMediaForPlatform,
  resolveMediaRules,
  validateJobMediaPreflight,
} from "../agent/dist/core/media-preflight.js";
import {
  createDynamicOptionValue,
  getDynamicOptionValues,
  listDynamicOptionSources,
  parseTopicInsertionsFromBody,
  validateAndMergePlatformSettings,
} from "../agent/dist/core/platform-settings.js";
import {
  checkOfficialApiHealth,
  classifyPlatformError,
  clearLocalOfficialApiTokenCache,
  createPinterestBoard,
  executeLocalOfficialApiPublish,
  fetchLinkedInWorkMetrics,
  fetchOfficialMetrics,
  getLocalOfficialApiConfigSummary,
  getTikTokCreatorInfo,
  listPinterestBoards,
  listYouTubeAssignableCategories,
  saveLocalOfficialApiConfig,
  searchThreadsLocations,
  updatePinterestPin,
  updateYouTubeVideoMetadata,
} from "../agent/dist/engines/official-apis.js";
import { buildSyntheticJpeg, buildSyntheticMp4 } from "./lib/synthetic-media.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const CORE_ONLY = process.argv.includes("--core-only");

const tempHome = mkdtempSync(join(tmpdir(), "postpilot-aitoearn-verify-"));
const prevHome = process.env.POSTPILOT_HOME;
const prevLlmBase = process.env.POSTPILOT_LLM_BASE_URL;
const prevLlmKey = process.env.POSTPILOT_LLM_API_KEY;
const prevLlmModel = process.env.POSTPILOT_LLM_MODEL;

process.env.POSTPILOT_HOME = tempHome;
delete process.env.POSTPILOT_LLM_BASE_URL;
delete process.env.POSTPILOT_LLM_API_KEY;
delete process.env.POSTPILOT_LLM_MODEL;

const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const samplePng = join(tempHome, "sample.png");
const wideJpg = join(tempHome, "wide.jpg");
const goodJpg = join(tempHome, "good.jpg");
const sampleMp4 = join(tempHome, "clip.mp4");
const shortMp4 = join(tempHome, "short.mp4");

await writeFile(samplePng, tinyPng);
await writeFile(wideJpg, buildSyntheticJpeg(2400, 600));
await writeFile(goodJpg, buildSyntheticJpeg(1080, 1350));
await writeFile(sampleMp4, buildSyntheticMp4({ durationSec: 15, width: 1080, height: 1920 }));
await writeFile(shortMp4, buildSyntheticMp4({ durationSec: 1.5, width: 1080, height: 1920 }));

const jsonRes = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const passed = [];
const runSection = async (name, fn) => {
  await fn();
  passed.push(name);
};

try {
  // ---- Section 1: Clean-Room & License Hygiene Gate ----
  await runSection("1_clean_room_and_license_hygiene", async () => {
    const cleanRoomTargets = [
      "agent/core/material-library.ts",
      "agent/core/brand-voice.ts",
      "agent/core/ai-repurpose.ts",
      "agent/core/calendar-analytics.ts",
      "agent/core/media-preflight.ts",
      "agent/core/platform-settings.ts",
      "agent/engines/official-apis.ts",
      "agent/bridge/scheduler.ts",
      "src/postpilot/cover-design.ts",
      "src/postpilot/platform-limits.ts",
      "src/options/WorkspaceCalendar.tsx",
      "src/options/WorkspaceMaterials.tsx",
      "src/options/WorkspaceStarterGallery.tsx",
    ];
    const forbiddenCleanRoomPatterns = [
      /wannianrili\.bmcx\.com/i,
      /claude-plugin-aitoearn/i,
      /codex-plugin-aitoearn/i,
      /aitoearn-sdk/i,
      /api\.aitoearn\./i,
      /\byikart\b/i,
    ];
    const secretPatterns = [
      /\bsk-[A-Za-z0-9]{20,}\b/,
      /\bghp_[A-Za-z0-9]{20,}\b/,
      /\bpb_agt_[A-Za-z0-9]{10,}\b/,
      /\blic_[A-Za-z0-9]{12,}\b/,
    ];
    const hexColorRe = /#[0-9a-fA-F]{3,8}\b/;

    for (const rel of cleanRoomTargets) {
      const abs = join(REPO_ROOT, rel);
      if (!existsSync(abs)) continue;
      const src = await readFile(abs, "utf8");
      for (const re of forbiddenCleanRoomPatterns) {
        assert.equal(re.test(src), false, `Forbidden clean-room marker ${re} found in ${rel}`);
      }
      for (const re of secretPatterns) {
        assert.equal(re.test(src), false, `Secret-like literal ${re} found in ${rel}`);
      }
      if (rel.startsWith("src/options/") && rel.endsWith(".tsx")) {
        assert.equal(hexColorRe.test(src), false, `Hardcoded hex color found in ${rel}`);
      }
    }

    const enLocalePath = join(REPO_ROOT, "locales/en/messages.json");
    if (existsSync(enLocalePath)) {
      const enRaw = await readFile(enLocalePath, "utf8");
      assert.equal(/[\u4e00-\u9fff]/.test(enRaw), false, "locales/en/messages.json must contain zero CJK characters");
    }
  });

  // ---- Section 2: Material & Media Library (material-library.ts) ----
  await runSection("2_material_and_media_library", async () => {
    const added1 = await addMediaAsset({ filePath: samplePng, title: "Hero PNG", tags: ["launch", "cover"] });
    assert.equal(added1.deduplicated, false);
    assert.ok(added1.asset.sha256.length === 64);
    assert.ok(existsSync(added1.asset.stagedPath));

    const libStat = await stat(getMaterialLibraryPath());
    assert.equal(libStat.mode & 0o777, 0o600, "material-library.json must be strictly 0600");

    // SHA-256 dedup inside same group
    const dup1 = await addMediaAsset({ filePath: samplePng, tags: ["extra"] });
    assert.equal(dup1.deduplicated, true);
    assert.equal(dup1.asset.id, added1.asset.id);
    assert.ok(dup1.asset.tags.includes("extra"));

    // Move & Copy across media groups + filter-delete
    const grpB = createMediaGroup({ name: "Campaign B", kind: "image" });
    const grpC = createMediaGroup({ name: "Archive C", kind: "image" });
    const copied = transferMediaAssets({ assetIds: [added1.asset.id], targetGroupId: grpB.id, mode: "copy" });
    assert.equal(copied.transferred.length, 1);
    const copiedId = copied.transferred[0].id;
    assert.notEqual(copiedId, added1.asset.id);

    const moved = transferMediaAssets({ assetIds: [copiedId], targetGroupId: grpC.id, mode: "move" });
    assert.equal(moved.transferred.length, 1);
    assert.equal(moved.transferred[0].groupId, grpC.id);

    assert.throws(() => deleteMediaAssetsByFilter({}), /DELETE_FILTER_REQUIRED/);
    const delMoved = deleteMediaAssetsByFilter({ groupId: grpC.id });
    assert.equal(delMoved.deletedCount, 1);
    assert.equal(
      existsSync(added1.asset.stagedPath),
      true,
      "Ref-counted staged file must survive while original remains",
    );

    // Tier-2 Material Packs: pickOptimalMaterial + maxUseCount auto-archive
    const packA = createMaterialPack({
      title: "Pack A",
      content: "Launch post A",
      tags: ["ai"],
      mediaIds: [added1.asset.id],
      targetPlatforms: ["DYNAMIC_X", "DYNAMIC_REDNOTE"],
      maxUseCount: 2,
    });
    const packB = createMaterialPack({
      title: "Pack B",
      content: "Launch post B",
      tags: ["ai"],
      mediaIds: [added1.asset.id],
      targetPlatforms: ["DYNAMIC_X"],
      maxUseCount: 2,
    });
    const packVideoOnly = createMaterialPack({
      title: "Pack Video",
      content: "Video only",
      contentType: "video",
      mediaPaths: [sampleMp4],
      targetPlatforms: ["VIDEO_YOUTUBE"],
      maxUseCount: 3,
    });

    const pick1 = pickOptimalMaterial({ platform: "DYNAMIC_X" });
    assert.equal(pick1.found, true);
    assert.equal(pick1.material?.id, packA.id);
    assert.ok(
      pick1.skippedReasons.some((s) => s.materialId === packVideoOnly.id),
      "Incompatible platform pack must be skipped",
    );

    const useA1 = recordMaterialUse(packA.id);
    assert.equal(useA1.autoArchived, false);
    assert.equal(useA1.material.useCount, 1);

    // Next optimal pick must choose least-used packB (useCount 0 < 1)
    const pick2 = pickOptimalMaterial({ platform: "DYNAMIC_X" });
    assert.equal(pick2.material?.id, packB.id);

    // Second use of packA hits maxUseCount=2 -> auto-archived!
    const useA2 = recordMaterialUse(packA.id);
    assert.equal(useA2.autoArchived, true);
    assert.equal(useA2.material.status, "archived");
  });

  // ---- Section 3: Brand Voice & 90-Day Style Memory (brand-voice.ts) ----
  await runSection("3_brand_voice_and_style_memory", async () => {
    const globalPreset = createVoicePreset({
      name: "Global Default Voice",
      isDefault: true,
      persona: "Pragmatic engineer",
      tone: "Clear and grounded",
      audience: "Builders",
      forbiddenWords: ["爆火", "震惊"],
      defaultCta: "欢迎评论区交流",
    });
    const alphaPreset = createVoicePreset({
      name: "Brand Alpha Voice",
      groupId: "brand-alpha",
      isDefault: true,
      persona: "Indie SaaS founder",
      tone: "Concise, zero fluff",
      audience: "Developers",
      forbiddenWords: ["guaranteed"],
      defaultFirstComment: "Docs in comment",
    });

    const bvStat = await stat(getBrandVoicePath());
    assert.equal(bvStat.mode & 0o777, 0o600, "brand-voice.json must be strictly 0600");
    assert.equal(resolveVoicePresetForGroup("brand-alpha")?.id, alphaPreset.id);
    assert.equal(resolveVoicePresetForGroup("unmapped-group")?.id, globalPreset.id);

    // Reject >120 chars
    assert.throws(
      () => createStyleMemoryRule({ category: "tone", rule: "a".repeat(121) }),
      /STYLE_MEMORY_RULE_TOO_LONG/,
    );

    // Enforce 20-rule active cap
    const createdRuleIds = [];
    for (let i = 0; i < STYLE_MEMORY_MAX_ACTIVE_RULES; i += 1) {
      const r = createStyleMemoryRule({
        groupId: "brand-alpha",
        category: "formatting",
        rule: `Reusable formatting habit #${i + 1} for clean mobile readability.`,
      });
      createdRuleIds.push(r.id);
    }
    assert.throws(
      () => createStyleMemoryRule({ category: "tone", rule: "Rule #21 must be blocked by 20-rule cap" }),
      /STYLE_MEMORY_ACTIVE_LIMIT_REACHED/,
    );

    // Disable 1 rule -> allows adding 1 more active rule
    toggleStyleMemoryRule(createdRuleIds[0], false);
    const rule21 = createStyleMemoryRule({
      groupId: "brand-alpha",
      category: "cta",
      rule: "Close every walkthrough with one concrete question.",
    });
    assert.equal(rule21.enabled, true);

    // Distill style memory strips ephemeral promos/prices/dates/URLs
    const distilled = await distillStyleMemory(
      [
        {
          title: "为什么本地优先更稳定？限时特惠 ¥99 双11 2026-11-11",
          content:
            "1. 先检查素材格式\n2. 50% off promo code SAVE50 https://promo.example/buy\n3. 关注收藏备用，欢迎评论区交流？",
          firstComment: "完整文档见评论区 $49",
        },
        {
          title: "别再盲目重试！满100减20 仅限今日",
          content: "1. 做好幂等检查\n2. 分时段错峰发布\n3. 你的工作流怎么安排？",
        },
      ],
      { groupId: "brand-alpha", persist: false, useLlm: false },
    );
    assert.ok(distilled.strippedEphemeralCount >= 5, "Must strip prices, promos, dates, and URLs");
    assert.ok(distilled.rules.length >= 2);
    for (const r of distilled.rules) {
      assert.equal(containsEphemeralPromoNoise(r.rule), false, `Distilled rule leaked promo noise: ${r.rule}`);
      assert.ok([...r.rule].length <= 120);
    }

    const withMemory = buildVoiceSystemAddendum({ groupId: "brand-alpha", disableMemory: false });
    const withoutMemory = buildVoiceSystemAddendum({ groupId: "brand-alpha", disableMemory: true });
    assert.ok(withMemory.includes("[Brand Voice: Brand Alpha Voice]"));
    assert.ok(withMemory.includes("[90-Day Style Memory Rules]"));
    assert.ok(withoutMemory.includes("[Brand Voice: Brand Alpha Voice]"));
    assert.equal(withoutMemory.includes("[90-Day Style Memory Rules]"), false);
  });

  // ---- Section 4: AI Repurpose, Limits & Cover Solver (ai-repurpose.ts) ----
  await runSection("4_ai_repurpose_limits_and_cover_solver", async () => {
    const limits = calcEffectiveLimitsDetailed(["DYNAMIC_REDNOTE", "DYNAMIC_X", "VIDEO_YOUTUBE"], {
      count: 5,
      isVideo: false,
    });
    assert.equal(limits.bodyMax, 280);
    assert.equal(limits.limitedBy.body, "DYNAMIC_X");
    assert.equal(limits.titleMax, 20);
    assert.equal(limits.limitedBy.title, "DYNAMIC_REDNOTE");
    assert.equal(limits.tagMax, 2);
    assert.ok(limits.incompatibilities.some((i) => i.platform === "DYNAMIC_X" && i.code === "image_count_exceeded"));
    assert.ok(
      limits.incompatibilities.some((i) => i.platform === "VIDEO_YOUTUBE" && i.code === "images_not_supported"),
    );
    for (const inc of limits.incompatibilities) {
      assert.ok(inc.reasonZh && inc.reasonEn && inc.fixHintZh && inc.fixHintEn);
    }

    const split = splitVisualAndCaptionPrompts(
      "Product launch overview.\nVisual: cinematic lighting minimalist poster --ar 16:9 no watermark. Negative prompt: blurry text.\nCaption: keep under 200 chars, add #PostPilot hashtags, link in bio.",
    );
    assert.equal(
      split.validation.valid,
      true,
      `Decoupled prompts must have zero leaks: ${JSON.stringify(split.validation)}`,
    );
    assert.ok(split.negativePrompt.toLowerCase().includes("blurry"));
    const leaky = validateDecoupledPrompts(
      "minimalist cover #hashtag link in bio",
      "hello world --ar 16:9 no watermark",
    );
    assert.equal(leaky.valid, false);
    assert.ok(leaky.captionLeaksInVisual.length >= 1);
    assert.ok(leaky.visualLeaksInCaption.length >= 1);

    for (const ratio of ["16:9", "9:16", "1:1", "3:4", "4:3"]) {
      for (const tier of ["1K", "2K", "4K"]) {
        const sol = solveCoverDimensions(ratio, tier);
        assert.equal(sol.width % 16, 0, `${ratio}@${tier} width ${sol.width} not 16px aligned`);
        assert.equal(sol.height % 16, 0, `${ratio}@${tier} height ${sol.height} not 16px aligned`);
        assert.equal(sol.exactRatio, true, `${ratio}@${tier} must maintain exact aspect ratio`);
      }
    }

    for (const mode of ["adapt", "repurpose", "hooks", "translate", "plan_draft"]) {
      const res = await repurposeWithAI({
        mode,
        title: "PostPilot Clean-Room Upgrade",
        content: "1. Local-first multi-platform publishing.\n2. At-Most-Once safety guard.\n3. Zero server cost.",
        tags: ["PostPilot", "CreatorTools"],
        platforms: ["DYNAMIC_REDNOTE", "DYNAMIC_X"],
        targetLang: "en",
        groupId: "brand-alpha",
        llmConfigOverride: null,
      });
      assert.equal(res.ok, true);
      assert.equal(res.executionMode, "rule_fallback");
      assert.equal(JSON.stringify(res).includes("CAPABILITY_NOT_CONNECTED"), false);
      assert.ok(res.variants.DYNAMIC_REDNOTE && res.variants.DYNAMIC_X);
      if (mode === "hooks") assert.ok((res.hooks?.length ?? 0) >= 3);
      if (mode === "plan_draft") assert.ok(res.plan?.sections.length);
    }

    // Enriched plan_draft with sourceUrl + mediaPath (metadata via preflightMediaFile + optional 2s ffmpeg thumbnail)
    const planRich = await repurposeWithAI({
      mode: "plan_draft",
      sourceUrl: "https://docs.example.com/guides/agent-automation-playbook-2026",
      mediaPath: sampleMp4,
      platforms: ["VIDEO_YOUTUBE", "VIDEO_DOUYIN", "DYNAMIC_REDNOTE", "ARTICLE_WEIXIN"],
      targetLang: "en",
      llmConfigOverride: null,
    });
    assert.equal(planRich.ok, true);
    assert.ok(planRich.plan, "plan_draft must emit plan object");
    assert.equal(planRich.plan.sourceUrlMeta?.hostname, "docs.example.com");
    assert.ok(
      planRich.plan.title.toLowerCase().includes("agent automation"),
      `Expected URL title, got: ${planRich.plan.title}`,
    );
    assert.ok(planRich.plan.body.length > 0);
    assert.ok(planRich.plan.tags.length >= 2);
    assert.ok(planRich.plan.firstComment.includes("https://docs.example.com/guides/agent-automation-playbook-2026"));
    assert.equal(planRich.plan.mediaMetadata?.ok, true);
    assert.equal(planRich.plan.mediaMetadata?.width, 1080);
    assert.equal(planRich.plan.mediaMetadata?.height, 1920);
    assert.equal(Math.round(planRich.plan.mediaMetadata?.durationSec ?? 0), 15);
    assert.deepEqual(
      planRich.plan.compatiblePlatforms.slice().sort(),
      ["DYNAMIC_REDNOTE", "VIDEO_DOUYIN", "VIDEO_YOUTUBE"].sort(),
      "Video mediaPath must keep video-capable channels and exclude ARTICLE_WEIXIN (supportsVideo: false)",
    );
    for (const p of ["VIDEO_YOUTUBE", "VIDEO_DOUYIN", "DYNAMIC_REDNOTE", "ARTICLE_WEIXIN"]) {
      const dim = planRich.plan.coverDimensions[p];
      assert.ok(dim, `Missing coverDimensions for ${p}`);
      assert.equal(dim.width % 16, 0);
      assert.equal(dim.height % 16, 0);
      assert.equal(dim.exactRatio, true);
    }
    assert.equal(planRich.prompts.validation.valid, true, "plan_draft prompts must remain strictly decoupled");
    assert.equal(planRich.plan.visualPrompt, planRich.prompts.visualPrompt);
    assert.equal(planRich.plan.captionPrompt, planRich.prompts.captionPrompt);

    // Optional 2s ffmpeg thumbnail extraction check on a real tiny clip when ffmpeg is installed
    let ffmpegInstalled = false;
    try {
      execFileSync("ffmpeg", ["-version"], { stdio: "ignore", timeout: 3000 });
      ffmpegInstalled = true;
    } catch {
      ffmpegInstalled = false;
    }
    if (ffmpegInstalled) {
      const realClip = join(tempHome, "real-3s.mp4");
      execFileSync(
        "ffmpeg",
        ["-y", "-f", "lavfi", "-i", "color=c=0x1e293b:s=320x240:d=3", "-c:v", "libx264", "-pix_fmt", "yuv420p", realClip],
        { stdio: "ignore", timeout: 15_000 },
      );
      const thumbPlan = await repurposeWithAI({
        mode: "plan_draft",
        mediaPath: realClip,
        platforms: ["VIDEO_YOUTUBE", "VIDEO_BILIBILI"],
        llmConfigOverride: null,
      });
      assert.equal(thumbPlan.plan?.mediaMetadata?.thumbnailStatus, "extracted");
      assert.ok(thumbPlan.plan?.mediaMetadata?.thumbnailPath && existsSync(thumbPlan.plan.mediaMetadata.thumbnailPath));
      assert.equal(thumbPlan.plan?.mediaMetadata?.thumbnailSeekSec, 2);
    }

    assert.equal(formatSrtTimestamp(3661.25), "01:01:01,250");
    const srt = entriesToSrt([
      { startSec: 0, endSec: 2.5, text: "Hello PostPilot" },
      { startSec: 2.5, endSec: 5, text: "Clean-room subtitles" },
    ]);
    assert.ok(srt.includes("00:00:00,000 --> 00:00:02,500"));
    assert.ok(srt.includes("2\n00:00:02,500 --> 00:00:05,000\nClean-room subtitles"));
  });

  // ---- Section 5: Calendar & Performance Analytics (calendar-analytics.ts) ----
  await runSection("5_calendar_and_performance_analytics", async () => {
    clearAnalyticsMemoryCache();
    const fest2527 = getMarketingFestivals("2025-01-01", "2027-12-31");
    const solarTerms = fest2527.filter((f) => f.category === "solar_term");
    assert.equal(solarTerms.length, 72, "24 solar terms x 3 years = 72");
    assert.ok(fest2527.some((f) => f.date === "2026-02-17" && f.key === "spring_festival"));
    assert.ok(fest2527.some((f) => f.date === "2026-10-24" && f.key === "programmers_day"));
    assert.ok(fest2527.some((f) => f.date === "2026-11-11" && f.key === "singles_day_1111"));

    const calWeek = buildCalendarView(
      [
        { id: "c1", title: "Early", platform: "DYNAMIC_X", status: "pending", scheduledAt: "2026-10-24T01:30:00.000Z" },
        {
          id: "c2",
          title: "Afternoon",
          platform: "VIDEO_YOUTUBE",
          status: "completed",
          scheduledAt: "2026-10-24T14:15:00.000Z",
        },
        {
          id: "c3",
          title: "Late",
          platform: "DYNAMIC_REDNOTE",
          status: "draft",
          scheduledAt: "2026-10-24T23:45:00.000Z",
        },
      ],
      { startDate: "2026-10-19", endDate: "2026-10-25", view: "week", timezoneOffsetMinutes: 0 },
    );
    assert.equal(calWeek.days.length, 7);
    assert.equal(calWeek.weekSlots.length, 12);
    assert.equal(calWeek.weekSlots[0].byDate["2026-10-24"].length, 1);
    assert.equal(calWeek.weekSlots[7].byDate["2026-10-24"].length, 1); // 14:00 slot
    assert.equal(calWeek.weekSlots[11].byDate["2026-10-24"].length, 1); // 22:00 slot
    const day24 = calWeek.days.find((d) => d.date === "2026-10-24");
    assert.ok(day24?.festivals.some((f) => f.key === "programmers_day"));

    const t0 = Date.parse("2026-12-20T08:00:00.000Z");
    recordAccountSnapshot({
      accountKey: "yt:main",
      platform: "VIDEO_YOUTUBE",
      followers: 1000,
      totalViews: 50000,
      capturedAtMs: t0 - 86_400_000,
    });
    recordAccountSnapshot({
      accountKey: "yt:main",
      platform: "VIDEO_YOUTUBE",
      followers: 1120,
      totalViews: 54000,
      capturedAtMs: t0,
    });
    recordWorkSnapshot({
      workId: "vid_1",
      accountKey: "yt:main",
      platform: "VIDEO_YOUTUBE",
      views: 500,
      likes: 30,
      comments: 5,
      shares: 2,
      capturedAtMs: t0 - 3600_000,
    });
    recordWorkSnapshot({
      workId: "vid_1",
      accountKey: "yt:main",
      platform: "VIDEO_YOUTUBE",
      views: 850,
      likes: 55,
      comments: 8,
      shares: 4,
      capturedAtMs: t0,
    });

    const snapStat = await stat(getAnalyticsSnapshotsPath());
    assert.equal(snapStat.mode & 0o777, 0o600, "analytics-snapshots.json must be strictly 0600");

    // 3h read cache TTL
    const s1 = getAccountMetricsSummary({ accountKey: "yt:main", nowMs: t0 });
    assert.equal(s1.cacheHit, false);
    assert.equal(s1.accounts[0].delta.followers, 120);
    const s2 = getAccountMetricsSummary({ accountKey: "yt:main", nowMs: t0 + 60_000 });
    assert.equal(s2.cacheHit, true);
    const s3 = getAccountMetricsSummary({ accountKey: "yt:main", nowMs: t0 + ANALYTICS_CACHE_TTL_MS + 1000 });
    assert.equal(s3.cacheHit, false);

    const w1 = getWorkMetricsSummary({ workId: "vid_1", nowMs: t0 });
    assert.equal(w1.works[0].delta.views, 350);

    // 3x concurrent Promise dedup + 1h cooldown
    let fetchHits = 0;
    const slowFetch = async () => {
      fetchHits += 1;
      await new Promise((r) => setTimeout(r, 25));
      return { ok: true, seq: fetchHits };
    };
    const [r1, r2, r3] = await Promise.all([
      runDedupedRefresh("acct:yt:main", slowFetch, { accountKey: "yt:main", nowMs: t0 }),
      runDedupedRefresh("acct:yt:main", slowFetch, { accountKey: "yt:main", nowMs: t0 }),
      runDedupedRefresh("acct:yt:main", slowFetch, { accountKey: "yt:main", nowMs: t0 }),
    ]);
    assert.equal(fetchHits, 1, "3 concurrent refreshes must share 1 in-flight Promise");
    assert.equal([r1, r2, r3].filter((r) => r.deduped).length, 2);

    const blockedCooldown = await runDedupedRefresh("acct:yt:main", slowFetch, {
      accountKey: "yt:main",
      nowMs: t0 + 10 * 60_000,
    });
    assert.equal(blockedCooldown.skippedByCooldown, true);
    assert.equal(fetchHits, 1);

    const afterCooldown = await runDedupedRefresh("acct:yt:main", slowFetch, {
      accountKey: "yt:main",
      nowMs: t0 + ANALYTICS_REFRESH_COOLDOWN_MS + 1000,
    });
    assert.equal(afterCooldown.ok, true);
    assert.equal(fetchHits, 2);
  });

  // ---- Section 6: Official APIs (8 global), Media Preflight & Dynamic Options ----
  await runSection("6_official_apis_preflight_and_dynamic_options", async () => {
    assert.equal(classifyPlatformError(401, { error: "invalid_token" }).category, "auth");
    assert.equal(
      classifyPlatformError(400, { error: { code: 4, error_subcode: 2207069, message: "limit" } }).category,
      "quota",
    );
    assert.equal(classifyPlatformError(429, "Too Many Requests").category, "rate_limit");
    assert.equal(classifyPlatformError(400, { error: { code: "invalid_param" } }).category, "validation");
    assert.equal(classifyPlatformError(503, "Service Unavailable").category, "transient");
    assert.equal(classifyPlatformError(403, "violates policy").category, "platform_policy");
    assert.equal(classifyPlatformError(418, "teapot").category, "unknown");

    let yt401Once = true;
    let igQuotaUsage = 2;
    const mockFetch = async (url, init = {}) => {
      const u = new URL(String(url));
      const method = (init.method || "GET").toUpperCase();
      const body = typeof init.body === "string" && init.body.trim().startsWith("{") ? JSON.parse(init.body) : null;
      if (u.pathname.includes("/oauth") || u.pathname.includes("token")) {
        return jsonRes({ access_token: "ya29_refreshed_tok", expires_in: 3600 });
      }
      if (u.pathname === "/youtube/v3/channels") {
        if (yt401Once) {
          yt401Once = false;
          return jsonRes({ error: { message: "Invalid Credentials" } }, 401);
        }
        return jsonRes({
          items: [
            {
              id: "UC1",
              snippet: { title: "Demo YT" },
              statistics: { subscriberCount: "500", videoCount: "10", viewCount: "8000" },
            },
          ],
        });
      }
      if (u.pathname === "/youtube/v3/videos" && method === "GET") {
        return jsonRes({
          items: [
            {
              id: "yt123",
              snippet: { title: "Old", description: "D", categoryId: "28" },
              status: { privacyStatus: "public" },
              statistics: { viewCount: "100", likeCount: "9", commentCount: "1" },
            },
          ],
        });
      }
      if (u.pathname === "/youtube/v3/videos" && method === "PUT") return jsonRes({ id: "yt123" });
      if (u.pathname === "/youtube/v3/videoCategories")
        return jsonRes({ items: [{ id: "28", snippet: { title: "Science & Tech", assignable: true } }] });
      if (u.pathname === "/2/users/me")
        return jsonRes({ data: { id: "x1", username: "pilot", public_metrics: { followers_count: 50 } } });
      if (u.pathname === "/2/tweets" && method === "POST") return jsonRes({ data: { id: "999001" } }, 201);
      if (u.pathname.startsWith("/2/tweets/"))
        return jsonRes({ data: { id: "999001", public_metrics: { impression_count: 200, like_count: 10 } } });
      if (u.pathname === "/v2/userinfo") return jsonRes({ sub: "li1", name: "Founder" });
      if (u.pathname.startsWith("/v2/socialActions/"))
        return jsonRes({ likesSummary: { totalLikes: 12 }, commentsSummary: { totalFirstLevelComments: 2 } });
      if (u.pathname === "/v2/user/info/")
        return jsonRes({ data: { user: { open_id: "tt1", username: "tt_pilot", follower_count: 120 } } });
      if (u.pathname === "/v2/post/publish/creator_info/query/") {
        return jsonRes({
          data: {
            creator_username: "tt_pilot",
            privacy_level_options: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
            max_video_post_duration_sec: 180,
            comment_disabled: false,
            duet_disabled: true,
            stitch_disabled: false,
          },
        });
      }
      if (u.pathname === "/v2/post/publish/video/init/")
        return jsonRes({ data: { publish_id: "tt_p1", upload_url: "https://mock.local/tt-up" } });
      if (u.pathname === "/tt-up" && method === "PUT") return new Response("", { status: 201 });
      if (u.pathname === "/v2/post/publish/status/fetch/")
        return jsonRes({ data: { status: "PUBLISH_COMPLETE", publicaly_available_post_id: ["777888"] } });
      if (u.pathname === "/v2/video/query/")
        return jsonRes({ data: { videos: [{ id: "777888", view_count: 400, like_count: 20 }] } });
      if (u.pathname.endsWith("/content_publishing_limit"))
        return jsonRes({ data: [{ quota_usage: igQuotaUsage, config: { quota_total: 25 } }] });
      if (u.pathname === "/v21.0/ig_100" && method === "GET")
        return jsonRes({ id: "ig_100", username: "ig_pilot", followers_count: 300 });
      if (u.pathname === "/v21.0/ig_100/media" && method === "POST") return jsonRes({ id: "ig_c1" });
      if (u.pathname === "/v21.0/ig_c1" && method === "GET") return jsonRes({ status_code: "FINISHED" });
      if (u.pathname === "/v21.0/ig_100/media_publish" && method === "POST") return jsonRes({ id: "ig_p1" });
      if (u.pathname === "/v21.0/ig_p1" && method === "GET")
        return jsonRes({ id: "ig_p1", like_count: 15, comments_count: 2 });
      if (u.pathname === "/v21.0/ig_p1/insights")
        return jsonRes({ data: [{ name: "reach", values: [{ value: 110 }] }] });
      if (u.pathname === "/v1.0/me") return jsonRes({ id: "th_1", username: "th_pilot" });
      if (u.pathname === "/v1.0/location_search")
        return jsonRes({ data: [{ id: "loc_1", name: "Shanghai", city: "Shanghai", country: "CN" }] });
      if (u.pathname === "/v1.0/th_1/threads" && method === "POST") return jsonRes({ id: "th_c1" });
      if (u.pathname === "/v1.0/th_1/threads_publish" && method === "POST") return jsonRes({ id: "th_p1" });
      if (u.pathname === "/v1.0/th_1/threads_insights")
        return jsonRes({ data: [{ name: "followers_count", total_value: { value: 90 } }] });
      if (u.pathname === "/v1.0/th_p1/insights") return jsonRes({ data: [{ name: "views", values: [{ value: 88 }] }] });
      if (u.pathname === "/v5/user_account") return jsonRes({ id: "pin_u", username: "pin_pilot", follower_count: 40 });
      if (u.pathname === "/v5/boards" && method === "GET")
        return jsonRes({ items: [{ id: "b_1", name: "Boards", privacy: "PUBLIC" }] });
      if (u.pathname === "/v5/boards" && method === "POST")
        return jsonRes({ id: "b_new", name: body?.name || "New", privacy: body?.privacy || "PUBLIC" });
      if (u.pathname === "/v5/pins" && method === "POST") return jsonRes({ id: "pin_1" }, 201);
      if (u.pathname === "/v5/pins/pin_1" && method === "PATCH") return jsonRes({ id: "pin_1" });
      if (u.pathname === "/v5/pins/pin_1/analytics")
        return jsonRes({ all: { summary_metrics: { IMPRESSION: 120, SAVE: 5 } } });
      if (u.pathname === "/v21.0/fb_p1" && method === "GET")
        return jsonRes({ id: "fb_p1", name: "Page", followers_count: 250 });
      if (u.pathname === "/v21.0/fb_p1/feed" && method === "POST") return jsonRes({ id: "fb_p1_99" });
      if (u.pathname === "/v21.0/fb_p1_99" && method === "GET")
        return jsonRes({ id: "fb_p1_99", shares: { count: 2 }, likes: { summary: { total_count: 9 } } });
      return jsonRes({ error: "not_found", path: u.pathname }, 404);
    };

    clearLocalOfficialApiTokenCache();
    await saveLocalOfficialApiConfig({
      provider: "youtube",
      accessToken: "yt_tok_supersecret",
      refreshToken: "yt_ref_supersecret",
      clientId: "yt_cid",
      tokenExpiresAtMs: Date.now() + 2 * 60_000,
      apiBaseUrl: "https://mock.local",
      tokenUrl: "https://mock.local/oauth/token",
      fetchFn: mockFetch,
    });
    await saveLocalOfficialApiConfig({
      provider: "linkedin",
      accessToken: "li_tok_supersecret",
      apiBaseUrl: "https://mock.local",
      fetchFn: mockFetch,
    });
    await saveLocalOfficialApiConfig({
      provider: "x",
      accessToken: "x_tok_supersecret",
      apiBaseUrl: "https://mock.local",
      fetchFn: mockFetch,
    });
    await saveLocalOfficialApiConfig({
      provider: "tiktok",
      accessToken: "tt_tok_supersecret",
      apiBaseUrl: "https://mock.local",
      fetchFn: mockFetch,
    });
    await saveLocalOfficialApiConfig({
      provider: "instagram",
      accessToken: "ig_tok_supersecret",
      igUserId: "ig_100",
      apiBaseUrl: "https://mock.local",
      fetchFn: mockFetch,
    });
    await saveLocalOfficialApiConfig({
      provider: "threads",
      accessToken: "th_tok_supersecret",
      apiBaseUrl: "https://mock.local",
      fetchFn: mockFetch,
    });
    await saveLocalOfficialApiConfig({
      provider: "pinterest",
      accessToken: "pin_tok_supersecret",
      defaultBoardId: "b_1",
      apiBaseUrl: "https://mock.local",
      fetchFn: mockFetch,
    });
    await saveLocalOfficialApiConfig({
      provider: "facebook",
      accessToken: "fb_tok_supersecret",
      pageId: "fb_p1",
      apiBaseUrl: "https://mock.local",
      fetchFn: mockFetch,
    });

    const apiStat = await stat(join(tempHome, "official-apis.json"));
    assert.equal(apiStat.mode & 0o777, 0o600, "official-apis.json must be strictly 0600");
    const summary = await getLocalOfficialApiConfigSummary();
    assert.equal(summary.connectors.length, 8);
    assert.equal(JSON.stringify(summary).includes("supersecret"), false, "Must never echo raw tokens");

    const health = await checkOfficialApiHealth({ fetchFn: mockFetch });
    assert.equal(health.ok, true);
    assert.equal(health.refreshedCount, 1);

    assert.equal((await updateYouTubeVideoMetadata("yt123", { title: "Updated YT" }, { fetchFn: mockFetch })).ok, true);
    assert.equal((await listYouTubeAssignableCategories("US", { fetchFn: mockFetch })).categories.length, 1);
    assert.equal((await getTikTokCreatorInfo({ fetchFn: mockFetch })).duetDisabled, true);
    assert.equal(
      (
        await executeLocalOfficialApiPublish({
          platform: "VIDEO_TIKTOK",
          title: "TT",
          videoPath: sampleMp4,
          pollIntervalMs: 0,
          fetchFn: mockFetch,
        })
      ).ok,
      true,
    );
    assert.equal(
      (
        await executeLocalOfficialApiPublish({
          platform: "DYNAMIC_INSTAGRAM",
          content: "IG",
          mediaUrls: ["https://cdn.example/1.jpg"],
          pollIntervalMs: 0,
          fetchFn: mockFetch,
        })
      ).ok,
      true,
    );
    igQuotaUsage = 25;
    const igBlocked = await executeLocalOfficialApiPublish({
      platform: "DYNAMIC_INSTAGRAM",
      content: "IG",
      mediaUrls: ["https://cdn.example/1.jpg"],
      fetchFn: mockFetch,
    });
    assert.equal(igBlocked.ok, false);
    assert.equal(igBlocked.errorCategory, "quota");
    igQuotaUsage = 2;
    assert.equal((await searchThreadsLocations("Shanghai", { fetchFn: mockFetch })).locations.length, 1);
    assert.equal(
      (
        await executeLocalOfficialApiPublish({
          platform: "DYNAMIC_THREADS",
          content: "TH",
          replyControl: "followers_only",
          pollIntervalMs: 0,
          fetchFn: mockFetch,
        })
      ).ok,
      true,
    );
    assert.equal((await listPinterestBoards({ fetchFn: mockFetch })).boards.length, 1);
    assert.equal((await createPinterestBoard("Ideas", "PUBLIC", { fetchFn: mockFetch })).board?.id, "b_new");
    assert.equal(
      (
        await executeLocalOfficialApiPublish({
          platform: "DYNAMIC_PINTEREST",
          title: "Pin",
          imagePaths: [goodJpg],
          fetchFn: mockFetch,
        })
      ).ok,
      true,
    );
    assert.equal((await updatePinterestPin("pin_1", { title: "Pin 2" }, { fetchFn: mockFetch })).ok, true);
    assert.equal(
      (await executeLocalOfficialApiPublish({ platform: "DYNAMIC_FACEBOOK", content: "FB", fetchFn: mockFetch })).ok,
      true,
    );
    assert.equal((await fetchLinkedInWorkMetrics("urn:li:share:1", { fetchFn: mockFetch })).likes, 12);
    assert.equal(
      (await fetchOfficialMetrics({ platform: "VIDEO_YOUTUBE", workId: "yt123", fetchFn: mockFetch })).ok,
      true,
    );

    // Media preflight + local adaptation cache
    assert.equal(resolveMediaRules("DYNAMIC_INSTAGRAM", "CAROUSEL").requiresJpegImages, true);
    assert.equal(resolveMediaRules("VIDEO_INSTAGRAM", "REELS").maxVideoDurationSec, 900);
    assert.equal(resolveMediaRules("DYNAMIC_INSTAGRAM", "STORIES").maxVideoDurationSec, 60);
    assert.equal(resolveMediaRules("DYNAMIC_TIKTOK", "PHOTO").maxImages, 35);
    const badAspect = await validateJobMediaPreflight({
      platform: "DYNAMIC_INSTAGRAM",
      mediaMode: "IMAGE",
      media: { imagePaths: [wideJpg] },
      options: { probeFfprobe: false },
    });
    assert.equal(badAspect.ok, false);
    assert.ok(badAspect.issues.some((i) => i.code === "media_aspect_ratio_out_of_range" && i.messageZh && i.messageEn));
    const badReels = await validateJobMediaPreflight({
      platform: "VIDEO_INSTAGRAM",
      contentType: "video",
      mediaMode: "REELS",
      media: { videoPath: shortMp4 },
      options: { probeFfprobe: false },
    });
    assert.equal(badReels.ok, false);

    const cache = new MediaAdaptationCache();
    const ad1 = await adaptMediaForPlatform(samplePng, "DYNAMIC_INSTAGRAM", {
      mediaMode: "IMAGE",
      cache,
      workDir: join(tempHome, "adapt"),
    });
    assert.equal(ad1.ok, true);
    assert.equal(ad1.converted, true);
    assert.equal(ad1.targetMime, "image/jpeg");
    const ad2 = await adaptMediaForPlatform(samplePng, "DYNAMIC_INSTAGRAM", {
      mediaMode: "CAROUSEL",
      cache,
      workDir: join(tempHome, "adapt"),
    });
    assert.equal(ad2.cacheHit, true);
    assert.equal(cache.stats().hits, 1);

    // Platform settings quirks, UTF-16 topic offsets & dynamic options
    assert.equal(
      validateAndMergePlatformSettings("DYNAMIC_X", undefined, {
        poll: { options: ["A", "B"], durationMinutes: 60 },
        made_with_ai: true,
      }).valid,
      true,
    );
    assert.equal(
      validateAndMergePlatformSettings(
        "VIDEO_TIKTOK",
        undefined,
        { photo_cover_index: 1 },
        { hasVideo: true, hasImages: false },
      ).valid,
      false,
    );
    const parsed = parseTopicInsertionsFromBody("🚀 链接 https://x.com/a#frag #AI工具 和 #PostPilot#");
    assert.deepEqual(parsed.topics, ["AI工具", "PostPilot"]);
    assert.equal(parsed.rawBody.slice(parsed.insertions[0].startOffset, parsed.insertions[0].endOffset), "#AI工具");
    assert.equal(listDynamicOptionSources("VIDEO_BILIBILI")[0]?.source, "partitions");
    assert.ok(
      (await getDynamicOptionValues("VIDEO_BILIBILI", "partitions", { query: "计算机" })).options.some(
        (o) => o.value === "231",
      ),
    );
    assert.equal(
      (await getDynamicOptionValues("DYNAMIC_PINTEREST", "boards", { fetchFn: mockFetch })).options[0]?.value,
      "b_1",
    );
    assert.equal(
      (await createDynamicOptionValue("DYNAMIC_PINTEREST", "boards", { name: "NewBoard" }, { fetchFn: mockFetch }))
        .created?.value,
      "b_new",
    );
    assert.equal(
      (await getDynamicOptionValues("DYNAMIC_THREADS", "locations", { query: "Shanghai", fetchFn: mockFetch }))
        .options[0]?.value,
      "loc_1",
    );
  });

  // ---- Section 7: At-Most-Once Checkpointing & Calendar Reschedule (scheduler.ts) ----
  await runSection("7_scheduler_checkpoint_reap_reschedule_and_recovery", async () => {
    const nowMs = Date.parse("2026-12-25T10:00:00.000Z");
    let dispatchCount = 0;
    const sched = new AutonomousDripScheduler({
      isExtensionConnected: () => true,
      isWeChatMpConfigured: async () => false,
      isOfficialApiConfigured: async () => false,
      nowMs: () => nowMs,
      pacingMs: 0,
      dispatchBrowserPublish: async () => {
        dispatchCount += 1;
        return { ok: true, taskId: `t_${dispatchCount}`, targetStatus: "confirmed_published" };
      },
      updateOfficialPublishedWork: async ({ workId }) => ({
        ok: true,
        updatedFields: ["title"],
        url: `https://youtu.be/${workId}`,
      }),
    });

    const enq = await sched.enqueue({
      items: [
        {
          title: "Checkpointed YT",
          content: "Body",
          contentType: "video",
          platforms: ["VIDEO_YOUTUBE"],
          videoPath: sampleMp4,
          scheduledPublishTime: nowMs + 4 * 3600_000,
          materialId: "mat_x",
          voicePresetId: "vp_x",
        },
        {
          title: "Reschedule DY",
          content: "Body",
          contentType: "video",
          platforms: ["VIDEO_DOUYIN"],
          videoPath: sampleMp4,
          scheduledPublishTime: nowMs + 5 * 3600_000,
        },
      ],
    });
    const [jYt, jDy] = enq.jobs;
    assert.equal((await sched.checkpointWorkId(jYt.id, "yt_cp_1", { url: "https://youtu.be/yt_cp_1" })).ok, true);
    const tickRes = await sched.tick();
    assert.equal(tickRes.reason, "checkpoint_work_id_finalized");
    assert.equal(dispatchCount, 0, "Checkpointed job must NEVER re-upload or double-publish");

    // Post-publish metadata update
    assert.equal((await sched.updatePublishedJob(jYt.id, { title: "Updated Title" })).ok, true);
    assert.equal((await sched.updatePublishedJob(jDy.id, { title: "Nope" })).error, "JOB_NOT_COMPLETED");

    // Reschedule guards
    assert.equal((await sched.rescheduleJob(jDy.id, nowMs - 1000)).error, "SCHEDULE_TIME_IN_PAST");
    assert.equal((await sched.rescheduleJob(jDy.id, nowMs + 30 * 60_000)).error, "LEAD_TIME_NOT_MET");
    const keepTime = await sched.rescheduleJob(jDy.id, "2026-12-28", { preserveTimeOfDay: true });
    assert.equal(keepTime.updated, true);
    assert.equal(new Date(keepTime.job.scheduledAtMs).getHours(), new Date(nowMs + 5 * 3600_000).getHours());
    assert.equal((await sched.rescheduleJob(jYt.id, nowMs + 10 * 3600_000)).error, "ALREADY_PUBLISHED_IMMUTABLE");

    // Stale running reaper + recoverable paused summary
    const queuePath = join(tempHome, "autonomous-queue.json");
    const raw = JSON.parse(await readFile(queuePath, "utf8"));
    const staleIso = new Date(nowMs - 45 * 60_000).toISOString();
    raw.jobs.push(
      {
        id: "paused_wx",
        seriesId: "s",
        platform: "VIDEO_WEIXINCHANNEL",
        contentType: "video",
        strategy: "native_schedule",
        status: "paused_human_action",
        humanActionReason: "login_required",
        scheduledAt: staleIso,
        scheduledAtMs: nowMs,
        nextAttemptAtMs: nowMs,
        attempts: 1,
        maxAttempts: 3,
        title: "WX",
        content: "B",
        tags: [],
        autoPublish: true,
        sourceClient: "test",
        createdAt: staleIso,
        updatedAt: staleIso,
        lastUpdatedAt: staleIso,
      },
      {
        id: "paused_bili",
        seriesId: "s",
        platform: "VIDEO_BILIBILI",
        contentType: "video",
        strategy: "native_schedule",
        status: "paused_human_action",
        humanActionReason: "login_required",
        scheduledAt: staleIso,
        scheduledAtMs: nowMs,
        nextAttemptAtMs: nowMs,
        attempts: 1,
        maxAttempts: 3,
        title: "Bili",
        content: "B",
        tags: [],
        autoPublish: true,
        sourceClient: "test",
        createdAt: staleIso,
        updatedAt: staleIso,
        lastUpdatedAt: staleIso,
      },
    );
    await writeFile(queuePath, JSON.stringify(raw, null, 2), { mode: 0o600 });

    const sched2 = new AutonomousDripScheduler({
      isExtensionConnected: () => true,
      isWeChatMpConfigured: async () => false,
      isOfficialApiConfigured: async () => false,
      nowMs: () => nowMs,
      pacingMs: 0,
      dispatchBrowserPublish: async () => ({ ok: true }),
    });
    const list2 = await sched2.listJobs();
    const targetYt = list2.find((j) => j.id === jYt.id);
    const targetDy = list2.find((j) => j.id === jDy.id);
    targetYt.status = "running";
    targetYt.lastUpdatedAt = staleIso;
    targetDy.status = "running";
    targetDy.lastUpdatedAt = staleIso;
    const reaped = await sched2.reapStaleRunningJobs(30 * 60_000);
    assert.equal(reaped.finalizedCount, 1);
    assert.equal(reaped.pausedUncertainCount, 1);
    assert.deepEqual(reaped.finalizedIds, [jYt.id]);
    assert.deepEqual(reaped.pausedUncertainIds, [jDy.id]);

    const rec = await sched2.getRecoverablePausedSummary(["weixinchannel", "douyin"]);
    assert.equal(rec.recoverableTotal, 1);
    assert.equal(rec.excludedUncertainCount, 1, "publish_outcome_uncertain job must NEVER be auto-recoverable");
    assert.equal(rec.stillOfflinePausedCount, 1);
    assert.equal(rec.platforms[0]?.platform, "VIDEO_WEIXINCHANNEL");

    // Deterministic computeFileMd5Hex + VIDEO_WEIXINCHANNEL pending linkMeta (mediaMd5sum + scheduledTime)
    const expectedMd5 = createHash("md5").update(await readFile(sampleMp4)).digest("hex");
    const computedMd5 = await computeFileMd5Hex(sampleMp4);
    assert.equal(computedMd5, expectedMd5, "computeFileMd5Hex must match deterministic MD5 hex");
    assert.match(computedMd5, /^[0-9a-f]{32}$/);

    const wxSched = new AutonomousDripScheduler({
      isExtensionConnected: () => true,
      isWeChatMpConfigured: async () => false,
      isOfficialApiConfigured: async () => false,
      nowMs: () => nowMs,
      pacingMs: 0,
      dispatchBrowserPublish: async () => ({
        ok: true,
        taskId: "t_wx_async",
        targetStatus: "scheduled_confirmed",
        reason: "native_scheduled_no_permalink",
      }),
    });
    const wxEnq = await wxSched.enqueue({
      items: [
        {
          title: "视频号异步对账测试",
          content: "Body",
          contentType: "video",
          platforms: ["VIDEO_WEIXINCHANNEL"],
          videoPath: sampleMp4,
          scheduledPublishTime: nowMs + 4 * 3600_000,
        },
      ],
    });
    const wxJob = wxEnq.jobs[0];
    assert.equal(wxJob.linkStatus, "pending", "VIDEO_WEIXINCHANNEL staged job must start with linkStatus=pending");
    assert.equal(wxJob.linkMeta?.mediaMd5sum, expectedMd5);
    assert.equal(wxJob.linkMeta?.scheduledTime, wxJob.scheduledAt);

    // Rescheduling updates linkMeta.scheduledTime while preserving mediaMd5sum
    const wxResched = await wxSched.rescheduleJob(wxJob.id, nowMs + 6 * 3600_000);
    assert.equal(wxResched.updated, true);
    assert.equal(wxResched.job?.linkStatus, "pending");
    assert.equal(wxResched.job?.linkMeta?.mediaMd5sum, expectedMd5);
    assert.equal(wxResched.job?.linkMeta?.scheduledTime, wxResched.job?.scheduledAt);

    // Submitting without immediate permalink keeps linkStatus=pending + mediaMd5sum + scheduledTime after cleanup
    const wxTick = await wxSched.tick();
    assert.equal(wxTick.processed, 1);
    const wxAfter = (await wxSched.listJobs()).find((j) => j.id === wxJob.id);
    assert.equal(wxAfter?.status, "completed");
    assert.equal(wxAfter?.linkStatus, "pending");
    assert.equal(wxAfter?.linkMeta?.mediaMd5sum, expectedMd5);
    assert.equal(wxAfter?.linkMeta?.scheduledTime, wxAfter?.scheduledAt);
    assert.equal(wxAfter?.platformWorkId, undefined, "Link reconciliation metadata must never forge platformWorkId");
  });

  // ---- Section 8: 4-Entrypoint Contract Checks (A2A Parity + Bridge Routes + MCP Tools + CLI Verbs) ----
  if (!CORE_ONLY) {
    await runSection("8_four_entrypoint_contract_parity", async () => {
      const cardRaw = JSON.parse(await readFile(join(REPO_ROOT, "agent/a2a/agent-card.json"), "utf8"));
      const a2aSrc = await readFile(join(REPO_ROOT, "agent/a2a/server.ts"), "utf8");
      const bridgeSrc = await readFile(join(REPO_ROOT, "agent/bridge/server.ts"), "utf8");
      const mcpSrc = await readFile(join(REPO_ROOT, "agent/mcp/server.ts"), "utf8");
      const cliSrc = await readFile(join(REPO_ROOT, "agent/cli.ts"), "utf8");

      // A2A agent-card.json skill IDs must exactly match agent/a2a/server.ts AGENT_CARD.skills
      const cardSkillIds = (cardRaw.skills || []).map((s) => s.id).sort();
      const serverSkillsBlock = a2aSrc.match(/const AGENT_CARD\s*=\s*\{[\s\S]*?skills:\s*\[([\s\S]*?)\]\s*,?\s*\};/);
      assert.ok(serverSkillsBlock, "Could not locate AGENT_CARD.skills in agent/a2a/server.ts");
      const serverSkillIds = [...serverSkillsBlock[1].matchAll(/id:\s*"([^"]+)"/g)].map((m) => m[1]).sort();
      assert.deepEqual(
        cardSkillIds,
        serverSkillIds,
        "agent-card.json skills must match agent/a2a/server.ts with zero drift",
      );
      assert.ok(cardSkillIds.length >= 24, `Expected >=24 A2A skills after upgrade (got ${cardSkillIds.length})`);

      // Bridge health version must be read dynamically from package.json (never hardcoded 1.0.1)
      assert.equal(
        /version:\s*"1\.0\.1"/.test(bridgeSrc),
        false,
        "agent/bridge/server.ts must not hardcode version 1.0.1",
      );

      // Canonical Bridge HTTP endpoints
      const requiredRoutes = [
        "/v1/materials",
        "/v1/media-library",
        "/v1/brand-voice",
        "/v1/style-memory",
        "/v1/ai/repurpose",
        "/v1/limits/intersect",
        "/v1/calendar",
        "/v1/queue/reschedule",
        "/v1/queue/update-published",
        "/v1/queue/recoverable-paused",
        "/v1/analytics/snapshots",
        "/v1/analytics/refresh",
        "/v1/official-apis/health",
        "/v1/platform-options/sources",
        "/v1/platform-options/values",
        "/v1/platform-options/create",
      ];
      for (const route of requiredRoutes) {
        assert.ok(bridgeSrc.includes(route), `Missing canonical Bridge HTTP route: ${route}`);
      }

      // Required MCP tools
      const requiredMcpTools = [
        "postpilot_materials",
        "postpilot_media_library",
        "postpilot_brand_voice",
        "postpilot_repurpose",
        "postpilot_subtitles",
        "postpilot_effective_limits",
        "postpilot_calendar",
        "postpilot_reschedule_job",
        "postpilot_update_published",
        "postpilot_performance_analytics",
        "postpilot_official_api_health",
        "postpilot_platform_options",
      ];
      for (const tool of requiredMcpTools) {
        assert.ok(mcpSrc.includes(tool), `Missing MCP tool registration: ${tool}`);
      }
      assert.ok(mcpSrc.includes("readOnlyHint"), "MCP tools must expose safety annotations (readOnlyHint)");

      // Required CLI commands
      for (const cmd of [
        "materials:list",
        "repurpose",
        "calendar",
        "official-api:health",
        "platform-options:sources",
      ]) {
        assert.ok(cliSrc.includes(cmd), `Missing CLI command: ${cmd}`);
      }
    });
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        mode: CORE_ONLY ? "core_only_1_to_7" : "full_1_to_8",
        passed: passed.length,
        total: CORE_ONLY ? 7 : 8,
        checks: passed,
      },
      null,
      2,
    ),
  );
} finally {
  if (prevHome === undefined) delete process.env.POSTPILOT_HOME;
  else process.env.POSTPILOT_HOME = prevHome;
  if (prevLlmBase !== undefined) process.env.POSTPILOT_LLM_BASE_URL = prevLlmBase;
  if (prevLlmKey !== undefined) process.env.POSTPILOT_LLM_API_KEY = prevLlmKey;
  if (prevLlmModel !== undefined) process.env.POSTPILOT_LLM_MODEL = prevLlmModel;
  await rm(tempHome, { recursive: true, force: true });
}
