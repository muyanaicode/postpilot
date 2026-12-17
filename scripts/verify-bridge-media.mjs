#!/usr/bin/env node
/**
 * Regression test for PostPilot Agent Bridge native local media capability URLs,
 * image data-URL normalization, variants preservation, and ISO schedule parsing.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  normalizeSyncDataForLocalMedia,
  parseScheduledPublishTimeMs,
  registerLocalMediaPath,
} from "../agent/dist/bridge/server.js";

const dir = await mkdtemp(join(tmpdir(), "postpilot-media-test-"));
try {
  const pngPath = join(dir, "cover 封面.png");
  const mp4Path = join(dir, "clip 切片.mp4");
  const fakePng = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const fakeMp4 = Buffer.from("00000018667479706d703432", "hex");
  await writeFile(pngPath, fakePng);
  await writeFile(mp4Path, fakeMp4);

  const imgReg = await registerLocalMediaPath(pngPath);
  assert.equal(imgReg.type, "image/png");
  assert.ok(imgReg.url.startsWith("data:image/png;base64,"), "small image must inline as data URL");
  assert.match(imgReg.originUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1\/media\/[a-f0-9]{64}\//);

  const vidReg = await registerLocalMediaPath(pathToFileURL(mp4Path).href);
  assert.equal(vidReg.type, "video/mp4");
  assert.match(vidReg.url, /^http:\/\/127\.0\.0\.1:\d+\/v1\/media\/[a-f0-9]{64}\//);
  assert.equal(vidReg.url, vidReg.originUrl);

  const isoMs = parseScheduledPublishTimeMs("2026-12-17T01:00:00+08:00");
  assert.equal(isoMs, Date.parse("2026-12-17T01:00:00+08:00"));

  const normalized = await normalizeSyncDataForLocalMedia({
    platforms: [{ name: "VIDEO_KUAISHOU" }],
    isAutoPublish: true,
    data: {
      title: "Test",
      videoPath: mp4Path,
      coverPath: pngPath,
      scheduledPublishTime: "2026-12-17T01:00:00+08:00",
    },
    variants: {
      VIDEO_KUAISHOU: {
        title: "KS Variant",
        coverPath: pngPath,
        scheduledPublishTime: "2026-12-17T03:00:00+08:00",
      },
    },
  });

  const dataObj = normalized.data;
  assert.equal(dataObj.videoPath, undefined);
  assert.equal(dataObj.coverPath, undefined);
  assert.equal(dataObj.video.type, "video/mp4");
  assert.ok(dataObj.cover.url.startsWith("data:image/png;base64,"));
  assert.equal(dataObj.scheduledPublishTime, Date.parse("2026-12-17T01:00:00+08:00"));
  assert.equal(
    normalized.variants.VIDEO_KUAISHOU.scheduledPublishTime,
    Date.parse("2026-12-17T03:00:00+08:00"),
  );
  assert.ok(normalized.variants.VIDEO_KUAISHOU.cover.url.startsWith("data:image/png;base64,"));

  await assert.rejects(() => registerLocalMediaPath(join(dir, "does-not-exist.mp4")), /LOCAL_MEDIA_NOT_FOUND/);
  console.log("PASS verify-bridge-media (local media capability URLs, image data URL, variants, ISO schedule)");
} finally {
  await rm(dir, { recursive: true, force: true });
}
