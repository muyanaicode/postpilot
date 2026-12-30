import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  clearLocalWeComMomentsTokenCache,
  deleteLocalWeComMomentsConfig,
  executeLocalWeComMomentsPublish,
  getLocalWeComMomentsConfigSummary,
  saveLocalWeComMomentsConfig,
  validateWeComMomentText,
} from "../engines/wecom-moments.js";

test("wecom-moments config stores 0600 and never echoes secret", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pp-wecom-cfg-"));
  const prev = process.env.POSTPILOT_HOME;
  process.env.POSTPILOT_HOME = dir;
  try {
    const saved = await saveLocalWeComMomentsConfig({
      mode: "direct",
      corpId: "ww1234567890abcdef",
      customerContactSecret: "super-secret-value-never-echo",
      defaultSenderMode: "all",
    });
    assert.equal(saved.configured, true);
    assert.equal(saved.corpIdMasked, "ww12****cdef");
    assert.equal(JSON.stringify(saved).includes("super-secret-value-never-echo"), false);
    const st = await stat(join(dir, "wecom-moments.json"));
    assert.equal(st.mode & 0o777, 0o600);
    const summary = await getLocalWeComMomentsConfigSummary();
    assert.equal(summary.configured, true);
    assert.equal(await deleteLocalWeComMomentsConfig(), true);
  } finally {
    clearLocalWeComMomentsTokenCache();
    process.env.POSTPILOT_HOME = prev;
    await rm(dir, { recursive: true, force: true });
  }
});

test("wecom-moments text guards block >2000 chars, pulseagent.io, and raw CN mobile", () => {
  assert.throws(() => validateWeComMomentText(""));
  assert.throws(() => validateWeComMomentText("a".repeat(2001)));
  assert.throws(() => validateWeComMomentText("visit pulseagent.io now"));
  assert.throws(() => validateWeComMomentText("联系 13800138001"));
  assert.equal(validateWeComMomentText("今日实测 300 家官网"), "今日实测 300 家官网");
});

test("wecom-moments all-staff video publish + dryRun + 60020 classification", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pp-wecom-pub-"));
  const prev = process.env.POSTPILOT_HOME;
  process.env.POSTPILOT_HOME = dir;
  const videoFile = join(dir, "demo.mp4");
  await writeFile(videoFile, Buffer.alloc(1024, 1));
  try {
    await saveLocalWeComMomentsConfig({
      mode: "direct",
      corpId: "ww1111222233334444",
      customerContactSecret: "sec-test",
      defaultSenderMode: "all",
    });

    // dryRun makes zero network calls
    let called = 0;
    const dry = await executeLocalWeComMomentsPublish({
      text: "实测分享",
      mediaType: "video",
      videoPath: videoFile,
      dryRun: true,
      fetchFn: (async () => {
        called += 1;
        throw new Error("should_not_call_fetch");
      }) as typeof fetch,
    });
    assert.equal(dry.ok, true);
    if (dry.ok) assert.equal(dry.dryRun, true);
    assert.equal(called, 0);

    // full mock publish flow
    const seenPaths: string[] = [];
    const mockFetch = (async (input: string | URL | Request) => {
      const u = String(input);
      seenPaths.push(u.split("?")[0]);
      if (u.includes("/gettoken")) {
        return new Response(JSON.stringify({ errcode: 0, errmsg: "ok", access_token: "tok-1", expires_in: 7200 }));
      }
      if (u.includes("/get_follow_user_list")) {
        return new Response(JSON.stringify({ errcode: 0, errmsg: "ok", follow_user: ["FanDaYong", "DianDian"] }));
      }
      if (u.includes("/upload_attachment")) {
        return new Response(JSON.stringify({ errcode: 0, errmsg: "ok", media_id: "vid_mock_01" }));
      }
      if (u.includes("/add_moment_task")) {
        return new Response(JSON.stringify({ errcode: 0, errmsg: "ok", jobid: "job_01" }));
      }
      if (u.includes("/get_moment_task_result")) {
        return new Response(JSON.stringify({ errcode: 0, status: 3, result: { moment_id: "mom_01" } }));
      }
      throw new Error(`unexpected_url:${u}`);
    }) as typeof fetch;

    const okRes = await executeLocalWeComMomentsPublish({
      text: "300 家官网 AI 实测分享",
      senderMode: "all",
      mediaType: "video",
      videoPath: videoFile,
      fetchFn: mockFetch,
      maxPollAttempts: 2,
      pollIntervalMs: 0,
    });
    assert.equal(okRes.ok, true);
    if (okRes.ok) {
      assert.equal(okRes.senderCount, 2);
      assert.equal(okRes.jobId, "job_01");
      assert.equal(okRes.momentId, "mom_01");
      assert.deepEqual(okRes.mediaIds, ["vid_mock_01"]);
    }
    assert.equal(
      seenPaths.some((p) => p.endsWith("/add_moment_task")),
      true,
    );

    // 60020 IP whitelist classification
    clearLocalWeComMomentsTokenCache();
    const ipErr = await executeLocalWeComMomentsPublish({
      text: "IP 拦截测试",
      senderMode: "list",
      userList: ["FanDaYong"],
      mediaType: "text",
      fetchFn: (async () =>
        new Response(JSON.stringify({ errcode: 60020, errmsg: "not allow to access from your ip" }))) as typeof fetch,
    });
    assert.equal(ipErr.ok, false);
    if (!ipErr.ok) assert.equal(ipErr.code, "WECOM_IP_NOT_WHITELISTED");
  } finally {
    clearLocalWeComMomentsTokenCache();
    process.env.POSTPILOT_HOME = prev;
    await rm(dir, { recursive: true, force: true });
  }
});
