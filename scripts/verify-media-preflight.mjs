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
  detectMimeFromHeader,
  formatMediaPreflightError,
  parseImageDimensions,
  preflightMediaFile,
  validateJobMediaPreflight,
} from "../agent/dist/core/media-preflight.js";

function makeBox(type, payload) {
  const buf = Buffer.alloc(8 + payload.length);
  buf.writeUInt32BE(buf.length, 0);
  buf.write(type, 4, 4, "ascii");
  payload.copy(buf, 8);
  return buf;
}

function buildSyntheticMp4({ durationSec = 12.5, timescale = 1000, width = 1080, height = 1920 } = {}) {
  const ftypPayload = Buffer.alloc(12);
  ftypPayload.write("isom", 0, 4, "ascii");
  ftypPayload.writeUInt32BE(0x200, 4);
  ftypPayload.write("isom", 8, 4, "ascii");
  const ftyp = makeBox("ftyp", ftypPayload);

  const mvhdPayload = Buffer.alloc(100);
  mvhdPayload[0] = 0; // version 0
  mvhdPayload.writeUInt32BE(timescale, 12);
  mvhdPayload.writeUInt32BE(Math.round(durationSec * timescale), 16);
  const mvhd = makeBox("mvhd", mvhdPayload);

  const tkhdPayload = Buffer.alloc(84);
  tkhdPayload[0] = 0; // version 0
  tkhdPayload.writeUInt32BE(width * 65536, 76);
  tkhdPayload.writeUInt32BE(height * 65536, 80);
  const tkhd = makeBox("tkhd", tkhdPayload);
  const trak = makeBox("trak", tkhd);

  const moov = makeBox("moov", Buffer.concat([mvhd, trak]));
  return Buffer.concat([ftyp, moov]);
}

function buildPngWithDimensions(width, height) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrPayload = Buffer.alloc(13);
  ihdrPayload.writeUInt32BE(width, 0);
  ihdrPayload.writeUInt32BE(height, 4);
  ihdrPayload[8] = 8; // bit depth
  ihdrPayload[9] = 6; // RGBA
  const ihdr = makeBox("IHDR", ihdrPayload);
  const iend = makeBox("IEND", Buffer.alloc(0));
  return Buffer.concat([sig, ihdr, iend]);
}

function buildJpegWithDimensions(width, height) {
  // SOI + SOF0 (length 11) + EOI
  const buf = Buffer.from([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9,
  ]);
  return buf;
}

function buildWebpVp8x(width, height) {
  const buf = Buffer.alloc(30);
  buf.write("RIFF", 0, 4, "ascii");
  buf.writeUInt32LE(22, 4);
  buf.write("WEBP", 8, 4, "ascii");
  buf.write("VP8X", 12, 4, "ascii");
  buf.writeUInt32LE(10, 16);
  const wm1 = width - 1;
  const hm1 = height - 1;
  buf[24] = wm1 & 0xff;
  buf[25] = (wm1 >> 8) & 0xff;
  buf[26] = (wm1 >> 16) & 0xff;
  buf[27] = hm1 & 0xff;
  buf[28] = (hm1 >> 8) & 0xff;
  buf[29] = (hm1 >> 16) & 0xff;
  return buf;
}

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
  const unreadablePngPath = join(tempHome, "unreadable.png");

  const validPngBuf = buildPngWithDimensions(640, 480);
  await writeFile(validPngPath, validPngBuf);
  await writeFile(validJpgPath, buildJpegWithDimensions(1280, 720));
  await writeFile(validWebpPath, buildWebpVp8x(1080, 1440));
  await writeFile(validMp4Path, buildSyntheticMp4({ durationSec: 12.5, width: 1080, height: 1920 }));
  await writeFile(emptyMp4Path, Buffer.alloc(0));
  await writeFile(corruptMp4Path, Buffer.from("<html>502 Bad Gateway</html>"));
  await writeFile(disguisedPngAsMp4, validPngBuf);
  await writeFile(unsupportedExtPath, validPngBuf);
  await writeFile(zeroDimPngPath, buildPngWithDimensions(0, 480));
  await writeFile(zeroDurMp4Path, buildSyntheticMp4({ durationSec: 0, width: 1080, height: 1920 }));
  await writeFile(unreadablePngPath, validPngBuf);

  // Create sparse file > 500 MiB (takes ~0 disk blocks and < 1ms) with valid MP4 header
  const sparseFh = await open(hugeSparseMp4Path, "w");
  const mp4Hdr = buildSyntheticMp4({ durationSec: 30, width: 1080, height: 1920 });
  await sparseFh.write(mp4Hdr, 0, mp4Hdr.length, 0);
  await sparseFh.truncate(520 * 1024 * 1024);
  await sparseFh.close();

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
