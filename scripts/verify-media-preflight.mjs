#!/usr/bin/env node
/**
 * Isolated unit + negative + scheduler-integration verifier for PostPilot Media Preflight Validator (D-043).
 * Uses a temporary directory in os.tmpdir() — never touches ~/.postpilot or fires any browser/network call.
 */
import assert from "node:assert/strict";
import { chmod, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AutonomousDripScheduler } from "../agent/dist/bridge/scheduler.js";
import {
  PLATFORM_MEDIA_MAX_BYTES,
  PLATFORM_VIDEO_MAX_DURATION_SEC,
  detectMimeFromHeader,
  formatMediaPreflightError,
  parseImageDimensions,
  preflightMediaFile,
  validateJobMediaPreflight,
} from "../agent/dist/core/media-preflight.js";
import {
  buildSyntheticJpeg,
  buildSyntheticMp4,
  buildSyntheticPng,
  buildSyntheticWebp,
} from "./lib/synthetic-media.mjs";

const MIB = 1024 * 1024;

const tempHome = await mkdtemp(join(tmpdir(), "postpilot-media-preflight-"));
process.env.POSTPILOT_HOME = tempHome;

const results = [];
const record = (name, fn) => async () => {
  await fn();
  results.push(name);
};

try {
  const validPngPath = join(tempHome, "valid.png");
  const validJpgPath = join(tempHome, "valid.jpg");
  const validWebpPath = join(tempHome, "valid.webp");
  const validMp4Path = join(tempHome, "valid.mp4");
  const emptyMp4Path = join(tempHome, "empty.mp4");
  const corruptMp4Path = join(tempHome, "corrupt.mp4");
  const disguisedPngAsMp4 = join(tempHome, "fake.mp4");
  const unsupportedExtPath = join(tempHome, "notes.txt");
  const zeroDimPngPath = join(tempHome, "zero.png");
  const zeroDurMp4Path = join(tempHome, "zerodur.mp4");
  const hugeSparseMp4Path = join(tempHome, "huge.mp4");
  const biliLongSparseMp4Path = join(tempHome, "bili-820mib-95min.mp4");
  const unreadablePngPath = join(tempHome, "unreadable.png");

  const validPngBuf = buildSyntheticPng(640, 480);
  await writeFile(validPngPath, validPngBuf);
  await writeFile(validJpgPath, buildSyntheticJpeg(1280, 720));
  await writeFile(validWebpPath, buildSyntheticWebp(1080, 1440));
  await writeFile(validMp4Path, buildSyntheticMp4({ durationSec: 12.5, width: 1080, height: 1920 }));
  await writeFile(emptyMp4Path, Buffer.alloc(0));
  await writeFile(corruptMp4Path, Buffer.from("<html>502 Bad Gateway</html>"));
  await writeFile(disguisedPngAsMp4, validPngBuf);
  await writeFile(unsupportedExtPath, validPngBuf);
  await writeFile(zeroDimPngPath, buildSyntheticPng(0, 480));
  await writeFile(zeroDurMp4Path, buildSyntheticMp4({ durationSec: 0, width: 1080, height: 1920 }));
  await writeFile(unreadablePngPath, validPngBuf);

  // Create sparse file > 500 MiB (takes ~0 disk blocks and < 1ms) with valid MP4 header
  const sparseFh = await open(hugeSparseMp4Path, "w");
  const mp4Hdr = buildSyntheticMp4({ durationSec: 30, width: 1080, height: 1920 });
  await sparseFh.write(mp4Hdr, 0, mp4Hdr.length, 0);
  await sparseFh.truncate(520 * MIB);
  await sparseFh.close();

  // Create sparse 820 MiB / 95-minute MP4 for Bilibili long-video positive control
  const biliSparseFh = await open(biliLongSparseMp4Path, "w");
  const biliMp4Hdr = buildSyntheticMp4({ durationSec: 95 * 60, width: 1920, height: 1080 });
  await biliSparseFh.write(biliMp4Hdr, 0, biliMp4Hdr.length, 0);
  await biliSparseFh.truncate(820 * MIB);
  await biliSparseFh.close();

  const tests = [
    record("valid_png_jpeg_webp_headers", async () => {
      const png = await preflightMediaFile(validPngPath, "image", "coverPath", { probeFfprobe: false });
      assert.equal(png.ok, true);
      assert.equal(png.mimeType, "image/png");
      assert.equal(png.width, 640);
      assert.equal(png.height, 480);

      const jpg = await preflightMediaFile(validJpgPath, "image", "coverPath", { probeFfprobe: false });
      assert.equal(jpg.ok, true);
      assert.equal(jpg.mimeType, "image/jpeg");
      assert.equal(jpg.width, 1280);
      assert.equal(jpg.height, 720);

      const webp = await preflightMediaFile(validWebpPath, "image", "coverPath", { probeFfprobe: false });
      assert.equal(webp.ok, true);
      assert.equal(webp.mimeType, "image/webp");
      assert.equal(webp.width, 1080);
      assert.equal(webp.height, 1440);
      assert.equal(detectMimeFromHeader(Buffer.from("plain text")), null);
      assert.equal(parseImageDimensions(Buffer.alloc(4), "image/png"), null);
    }),
    record("valid_mp4_with_moov_metadata", async () => {
      const res = await validateJobMediaPreflight({
        platform: "VIDEO_KUAISHOU",
        contentType: "video",
        media: { videoPath: validMp4Path, coverPath: validPngPath },
        options: { probeFfprobe: false },
      });
      assert.equal(res.ok, true);
      const vid = res.checkedFiles.find((f) => f.field === "videoPath");
      assert.equal(vid?.mimeType, "video/mp4");
      assert.equal(vid?.width, 1080);
      assert.equal(vid?.height, 1920);
      assert.equal(vid?.durationSec, 12.5);
    }),
    record("reject_missing_file", async () => {
      const res = await validateJobMediaPreflight({
        platform: "VIDEO_ZHIHU",
        contentType: "video",
        media: { videoPath: join(tempHome, "nope.mp4") },
        options: { probeFfprobe: false },
      });
      assert.equal(res.ok, false);
      assert.ok(res.errors.some((e) => e.code === "media_file_missing"));
    }),
    record("reject_empty_zero_byte_file", async () => {
      const res = await preflightMediaFile(emptyMp4Path, "video", "videoPath", { probeFfprobe: false });
      assert.equal(res.ok, false);
      assert.equal(res.errors[0]?.code, "media_empty_file");
    }),
    record("reject_corrupt_header", async () => {
      const res = await preflightMediaFile(corruptMp4Path, "video", "videoPath", { probeFfprobe: false });
      assert.equal(res.ok, false);
      assert.equal(res.errors[0]?.code, "media_corrupt_header");
    }),
    record("reject_mime_mismatch_png_as_mp4", async () => {
      const res = await preflightMediaFile(disguisedPngAsMp4, "video", "videoPath", { probeFfprobe: false });
      assert.equal(res.ok, false);
      assert.ok(res.errors.some((e) => e.code === "media_mime_mismatch"));
    }),
    record("reject_unsupported_extension", async () => {
      const res = await preflightMediaFile(unsupportedExtPath, "image", "coverPath", { probeFfprobe: false });
      assert.equal(res.ok, false);
      assert.ok(res.errors.some((e) => e.code === "media_unsupported_extension"));
    }),
    record("reject_zero_dimension_png", async () => {
      const res = await preflightMediaFile(zeroDimPngPath, "image", "coverPath", { probeFfprobe: false });
      assert.equal(res.ok, false);
      assert.ok(res.errors.some((e) => e.code === "media_zero_dimensions"));
    }),
    record("reject_zero_duration_mp4", async () => {
      const res = await preflightMediaFile(zeroDurMp4Path, "video", "videoPath", { probeFfprobe: false });
      assert.equal(res.ok, false);
      assert.ok(res.errors.some((e) => e.code === "media_invalid_duration"));
    }),
    record("reject_oversized_zhihu_video", async () => {
      const res = await validateJobMediaPreflight({
        platform: "VIDEO_ZHIHU",
        contentType: "video",
        media: { videoPath: hugeSparseMp4Path, coverPath: validPngPath },
        options: { probeFfprobe: false },
      });
      assert.equal(res.ok, false);
      assert.ok(res.errors.some((e) => e.code === "media_payload_too_large"));
      assert.ok(formatMediaPreflightError(res).includes("media_payload_too_large"));
    }),
    record("allow_bilibili_820mib_95min_video", async () => {
      assert.equal(PLATFORM_MEDIA_MAX_BYTES.VIDEO_BILIBILI?.video, 4096 * MIB);
      assert.equal(PLATFORM_VIDEO_MAX_DURATION_SEC.VIDEO_BILIBILI, 10 * 3600);
      assert.equal(PLATFORM_MEDIA_MAX_BYTES.VIDEO_YOUTUBE?.video, 4096 * MIB);
      assert.equal(PLATFORM_VIDEO_MAX_DURATION_SEC.VIDEO_YOUTUBE, 12 * 3600);
      assert.equal(PLATFORM_MEDIA_MAX_BYTES.VIDEO_DOUYIN?.video, 2048 * MIB);
      assert.equal(PLATFORM_MEDIA_MAX_BYTES.VIDEO_WEIXINCHANNEL?.video, 2048 * MIB);
      assert.equal(PLATFORM_MEDIA_MAX_BYTES.VIDEO_REDNOTE?.video, 2048 * MIB);
      assert.equal(PLATFORM_MEDIA_MAX_BYTES.VIDEO_ZHIHU?.video, 500 * MIB);
      assert.equal(PLATFORM_MEDIA_MAX_BYTES.VIDEO_TIKTOK?.video, 287 * MIB);
      assert.equal(PLATFORM_VIDEO_MAX_DURATION_SEC.VIDEO_TIKTOK, 600);
      assert.equal(PLATFORM_MEDIA_MAX_BYTES.VIDEO_X?.video, 512 * MIB);
      assert.equal(PLATFORM_VIDEO_MAX_DURATION_SEC.VIDEO_X, 140);
      assert.equal(PLATFORM_MEDIA_MAX_BYTES.VIDEO_KUAISHOU?.video, 500 * MIB);
      assert.equal(PLATFORM_VIDEO_MAX_DURATION_SEC.VIDEO_KUAISHOU, 900);

      const res = await validateJobMediaPreflight({
        platform: "VIDEO_BILIBILI",
        contentType: "video",
        media: { videoPath: biliLongSparseMp4Path, coverPath: validPngPath },
        options: { probeFfprobe: false },
      });
      assert.equal(res.ok, true, `expected Bilibili 820 MiB / 95 min video to pass: ${res.summary}`);
      const vid = res.checkedFiles.find((f) => f.field === "videoPath");
      assert.equal(vid?.sizeBytes, 820 * MIB);
      assert.equal(vid?.durationSec, 95 * 60);
      assert.equal(vid?.width, 1920);
      assert.equal(vid?.height, 1080);
    }),
    record("reject_duration_exceeded", async () => {
      const res = await validateJobMediaPreflight({
        platform: "VIDEO_X",
        contentType: "video",
        media: { videoPath: validMp4Path },
        options: { maxDurationSec: 10, probeFfprobe: false },
      });
      assert.equal(res.ok, false);
      assert.ok(res.errors.some((e) => e.code === "media_duration_exceeded"));
      assert.ok(res.warnings.some((w) => w.code === "media_missing_recommended_cover"));
    }),
    record("reject_missing_required_media_dynamic_douyin", async () => {
      const res = await validateJobMediaPreflight({
        platform: "DYNAMIC_DOUYIN",
        contentType: "dynamic",
        media: {},
        options: { probeFfprobe: false },
      });
      assert.equal(res.ok, false);
      assert.equal(res.errors[0]?.code, "media_required_missing");
    }),
    record("allow_text_only_dynamic_x", async () => {
      const res = await validateJobMediaPreflight({
        platform: "DYNAMIC_X",
        contentType: "dynamic",
        media: {},
        options: { probeFfprobe: false },
      });
      assert.equal(res.ok, true);
    }),
    record("reject_unreadable_file", async () => {
      if (process.getuid?.() === 0) return;
      await chmod(unreadablePngPath, 0o000);
      try {
        const res = await preflightMediaFile(unreadablePngPath, "image", "coverPath", { probeFfprobe: false });
        assert.equal(res.ok, false);
        assert.equal(res.errors[0]?.code, "media_unreadable");
      } finally {
        await chmod(unreadablePngPath, 0o600);
      }
    }),
    record("scheduler_fail_fast_zero_retries_on_bad_media", async () => {
      const dispatchCalls = [];
      const sched = new AutonomousDripScheduler({
        isExtensionConnected: () => true,
        isWeChatMpConfigured: async () => false,
        nowMs: () => Date.parse("2026-12-24T12:00:00Z"),
        pacingMs: 0,
        perPlatformCooldownMs: 0,
        dispatchBrowserPublish: async (inp) => {
          dispatchCalls.push(inp);
          return { ok: true, taskId: "should_not_run", targetStatus: "confirmed_published" };
        },
      });
      const enq1 = await sched.enqueue({
        seriesId: "preflight-test",
        platforms: ["DYNAMIC_DOUYIN"],
        contentType: "dynamic",
        title: "Missing media Douyin",
        content: "Should fail preflight before dispatch",
        autoPublish: false,
      });
      const enq2 = await sched.enqueue({
        seriesId: "preflight-test",
        platforms: ["VIDEO_KUAISHOU"],
        contentType: "video",
        title: "Empty MP4 Kuaishou",
        content: "Should fail preflight before dispatch",
        videoPath: emptyMp4Path,
        autoPublish: false,
      });
      assert.equal(enq1.jobs.length, 1);
      assert.equal(enq2.jobs.length, 1);
      await sched.tick();
      await sched.tick();
      assert.equal(dispatchCalls.length, 0, "browser dispatch must NOT be called for invalid media");
      const list = await sched.listJobs();
      const j1 = list.find((j) => j.id === enq1.jobs[0].id);
      const j2 = list.find((j) => j.id === enq2.jobs[0].id);
      assert.equal(j1?.status, "failed");
      assert.equal(j1?.lastReason, "media_required_missing");
      assert.equal(j1?.attempts, 0);
      assert.equal(j2?.status, "failed");
      assert.equal(j2?.lastReason, "media_empty_file");
      assert.equal(j2?.attempts, 0);
    }),
  ];

  for (const runTest of tests) {
    await runTest();
  }

  console.log(JSON.stringify({ ok: true, passed: results.length, total: tests.length, checks: results }, null, 2));
} finally {
  await rm(tempHome, { recursive: true, force: true });
}
