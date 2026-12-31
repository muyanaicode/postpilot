import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import {
  CloudPullClient,
  DEFAULT_CLOUD_CONTROL_ORIGIN,
  type SignedRecipeManifestResponse,
  cloudRunnerConfigPath,
  getCloudRunnerConfigSummary,
  readCloudRunnerConfig,
  resolveCloudControlOrigin,
  saveCloudRunnerConfig,
  verifySignedRecipeManifestResponse,
} from "../bridge/cloud-pull-client.js";
import { AutonomousDripScheduler } from "../bridge/scheduler.js";
import {
  TOP_18_CHANNEL_IDS,
  TOP_18_CORE_CHANNELS,
  assertCorePlatformAllowed,
  isCloudResidentialEligible,
  isPlatformAllowed,
  resolveCoreChannelId,
} from "../core/top18-channels.js";
import {
  assertPlatformAllowed,
  banProtectionReason,
  detectExternalUrls,
  isDomInjectionBanProtected,
  isLinkedInDomInjectionBlocked,
  isMetaDomInjectionBlocked,
  routePublishExecution,
  shouldFallbackToBrowserForProvider,
  stripUrlsToFirstComment,
} from "../engines/hybrid-router.js";
import {
  checkOfficialApiHealth,
  classifyPlatformError,
  executeLocalOfficialApiPublish,
  saveLocalOfficialApiConfig,
} from "../engines/official-apis.js";

let tempHome = "";
let sampleCover = "";
const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

before(async () => {
  tempHome = await mkdtemp(join(tmpdir(), "postpilot-hybrid-router-test-"));
  process.env.POSTPILOT_HOME = tempHome;
  sampleCover = join(tempHome, "cover.png");
  await writeFile(sampleCover, tinyPng);
});

after(async () => {
  Reflect.deleteProperty(process.env, "POSTPILOT_ALLOW_UNSAFE_LINKEDIN_DOM");
  Reflect.deleteProperty(process.env, "POSTPILOT_ENABLE_LONG_TAIL");
  if (tempHome) await rm(tempHome, { recursive: true, force: true });
});

describe("Top-18 Core Channels Registry", () => {
  it("contains exactly 8 CN (incl. kuaishou + certified weixin_mp) + 11 Global = 19 channels", () => {
    assert.equal(TOP_18_CORE_CHANNELS.length, 19);
    assert.equal(TOP_18_CHANNEL_IDS.length, 19);
    assert.equal(TOP_18_CORE_CHANNELS.filter((c) => c.region === "cn").length, 8);
    assert.equal(TOP_18_CORE_CHANNELS.filter((c) => c.region === "global").length, 11);
    assert.equal(resolveCoreChannelId("ARTICLE_WEIXIN"), "weixin_mp");
    assert.equal(resolveCoreChannelId("WEIXIN_MP"), "weixin_mp");
    assert.equal(resolveCoreChannelId("xiaohongshu"), "rednote");
    assert.equal(resolveCoreChannelId("twitter"), "x");
    assert.equal(resolveCoreChannelId("DYNAMIC_LINKEDIN"), "linkedin");
    assert.equal(resolveCoreChannelId("VIDEO_WEIXINCHANNEL"), "weixinchannel");
    assert.equal(resolveCoreChannelId("VIDEO_KUAISHOU"), "kuaishou");
  });

  it("blocks unsupported long-tail platforms by default and allows them only via POSTPILOT_ENABLE_LONG_TAIL=1", () => {
    assert.equal(isPlatformAllowed("DYNAMIC_REDNOTE", {}), true);
    assert.equal(isPlatformAllowed("VIDEO_KUAISHOU", {}), true);
    assert.equal(isPlatformAllowed("ARTICLE_CSDN", {}), false);
    assert.throws(() => assertCorePlatformAllowed("ARTICLE_CSDN", {}), /UNSUPPORTED_LONG_TAIL_PLATFORM/);
    assert.equal(isPlatformAllowed("ARTICLE_CSDN", { POSTPILOT_ENABLE_LONG_TAIL: "1" }), true);
  });
});

describe("LinkedIn Ban Protection", () => {
  it("forces DYNAMIC_LINKEDIN to Channel A with fallbackToBrowser=false and DOM blocked by default", () => {
    const decisionConfigured = routePublishExecution({
      platform: "DYNAMIC_LINKEDIN",
      content: "Product update",
      officialApiConfigured: true,
      env: {},
    });
    assert.equal(decisionConfigured.tier, "channel_a_cloud_oauth");
    assert.equal(decisionConfigured.strategy, "official_api");
    assert.equal(decisionConfigured.fallbackToBrowser, false);
    assert.equal(decisionConfigured.allowDomInjection, false);
    assert.equal(decisionConfigured.linkedinProtected, true);

    const decisionUnconfigured = routePublishExecution({
      platform: "DYNAMIC_LINKEDIN",
      content: "Product update",
      officialApiConfigured: false,
      env: {},
    });
    assert.equal(decisionUnconfigured.strategy, "blocked_requires_official_api");
    assert.equal(decisionUnconfigured.allowDomInjection, false);
    assert.equal(decisionUnconfigured.fallbackToBrowser, false);

    assert.equal(shouldFallbackToBrowserForProvider("linkedin", true, {}), false);
    assert.equal(isLinkedInDomInjectionBlocked("DYNAMIC_LINKEDIN", {}), true);
    assert.equal(
      isLinkedInDomInjectionBlocked("DYNAMIC_LINKEDIN", { POSTPILOT_ALLOW_UNSAFE_LINKEDIN_DOM: "1" }),
      false,
    );
    assert.equal(
      shouldFallbackToBrowserForProvider("linkedin", true, { POSTPILOT_ALLOW_UNSAFE_LINKEDIN_DOM: "1" }),
      true,
    );
  });

  it("returns fallbackToBrowser=false from executeLocalOfficialApiPublish for unconfigured LinkedIn", async () => {
    Reflect.deleteProperty(process.env, "POSTPILOT_ALLOW_UNSAFE_LINKEDIN_DOM");
    const receipt = await executeLocalOfficialApiPublish({
      platform: "DYNAMIC_LINKEDIN",
      content: "Safe Official API only",
    });
    assert.equal(receipt.ok, false);
    assert.equal(receipt.provider, "linkedin");
    assert.equal(receipt.fallbackToBrowser, false);
  });

  it("blocks LinkedIn DOM extension dispatch in AutonomousDripScheduler by default", async () => {
    await rm(join(tempHome, "autonomous-queue.json"), { force: true });
    let browserCalls = 0;
    const sched = new AutonomousDripScheduler({
      isExtensionConnected: () => true,
      isWeChatMpConfigured: async () => false,
      isOfficialApiConfigured: async () => false,
      dispatchBrowserPublish: async () => {
        browserCalls += 1;
        return { ok: true, taskId: "should_not_run", targetStatus: "confirmed_published" };
      },
      nowMs: () => Date.parse("2026-12-25T10:00:00Z"),
      pacingMs: 0,
    });
    const enq = await sched.enqueue({
      scheduledPublishTime: Date.parse("2026-12-25T10:00:00Z"),
      platforms: ["DYNAMIC_LINKEDIN"],
      content: "Never inject LinkedIn DOM",
    });
    assert.equal(enq.jobs[0].strategy, "official_api");
    assert.equal(enq.jobs[0].executionTier, "channel_a_cloud_oauth");

    const tickRes = await sched.tick();
    assert.equal(tickRes.status, "paused_human_action");
    assert.equal(tickRes.reason, "linkedin_dom_blocked_ban_protection");
    assert.equal(browserCalls, 0);
  });
});

describe("Meta Family Ban Protection", () => {
  it("forces Instagram, Facebook, and Threads to Channel A with fallbackToBrowser=false and DOM blocked by default", () => {
    for (const plat of ["DYNAMIC_INSTAGRAM", "DYNAMIC_FACEBOOK", "DYNAMIC_THREADS"]) {
      const configured = routePublishExecution({
        platform: plat,
        content: "Meta product update",
        officialApiConfigured: true,
        env: {},
      });
      assert.equal(configured.tier, "channel_a_cloud_oauth");
      assert.equal(configured.strategy, "official_api");
      assert.equal(configured.allowDomInjection, false);
      assert.equal(configured.fallbackToBrowser, false);
      assert.equal(configured.metaProtected, true);
      assert.equal(configured.reason, "meta_forced_official_api");

      const unconfigured = routePublishExecution({
        platform: plat,
        content: "Meta product update",
        officialApiConfigured: false,
        env: {},
      });
      assert.equal(unconfigured.strategy, "blocked_requires_official_api");
      assert.equal(unconfigured.allowDomInjection, false);
      assert.equal(unconfigured.fallbackToBrowser, false);
      assert.equal(unconfigured.reason, "meta_dom_blocked_ban_protection");
      assert.equal(isMetaDomInjectionBlocked(plat, {}), true);
      assert.equal(isDomInjectionBanProtected(plat, {}), true);
      assert.equal(banProtectionReason(plat, {}), "meta_dom_blocked_ban_protection");
      assert.equal(isMetaDomInjectionBlocked(plat, { POSTPILOT_ALLOW_UNSAFE_META_DOM: "1" }), false);
    }

    for (const prov of ["instagram", "facebook", "threads"]) {
      assert.equal(shouldFallbackToBrowserForProvider(prov, true, {}), false);
      assert.equal(shouldFallbackToBrowserForProvider(prov, true, { POSTPILOT_ALLOW_UNSAFE_META_DOM: "1" }), true);
    }
  });

  it("blocks Meta DOM extension dispatch in AutonomousDripScheduler by default", async () => {
    await rm(join(tempHome, "autonomous-queue.json"), { force: true });
    Reflect.deleteProperty(process.env, "POSTPILOT_ALLOW_UNSAFE_META_DOM");
    let browserCalls = 0;
    const sched = new AutonomousDripScheduler({
      isExtensionConnected: () => true,
      isWeChatMpConfigured: async () => false,
      isOfficialApiConfigured: async () => false,
      dispatchBrowserPublish: async () => {
        browserCalls += 1;
        return { ok: true, taskId: "should_not_run_meta", targetStatus: "confirmed_published" };
      },
      nowMs: () => Date.parse("2026-12-25T10:00:00Z"),
      pacingMs: 0,
    });
    await sched.enqueue({
      scheduledPublishTime: Date.parse("2026-12-25T10:00:00Z"),
      platforms: ["DYNAMIC_INSTAGRAM", "DYNAMIC_FACEBOOK", "DYNAMIC_THREADS"],
      content: "Never inject Meta DOM by default",
    });

    const r1 = await sched.tick();
    const r2 = await sched.tick();
    const r3 = await sched.tick();
    for (const res of [r1, r2, r3]) {
      assert.equal(res.status, "paused_human_action");
      assert.equal(res.reason, "meta_dom_blocked_ban_protection");
    }
    assert.equal(browserCalls, 0);
  });
});

describe("X URL Link-Tax Dodger", () => {
  it("detects external URLs accurately without false positives on emails, versions, or filenames", () => {
    const urls = detectExternalUrls(
      "Launch v1.1.0! Check https://relaydeck.app/docs and www.github.com/org/repo plus example.io/demo. Email hi@example.com about clip.mp4 or router.ts.",
    );
    assert.deepEqual(urls, ["https://relaydeck.app/docs", "www.github.com/org/repo", "example.io/demo"]);
  });

  it("routes URL-bearing X posts to Channel B by default saving $0.20", () => {
    const decision = routePublishExecution({
      platform: "DYNAMIC_X",
      content: "Read our new guide: https://relaydeck.app/guide",
      officialApiConfigured: true,
      xUrlMode: "auto",
    });
    assert.equal(decision.tier, "channel_b_local_extension");
    assert.equal(decision.strategy, "due_time_direct");
    assert.equal(decision.linkDetected, true);
    assert.equal(decision.linkHandlingMode, "route_local_extension");
    assert.equal(decision.estimatedTaxSavedUsd, 0.2);
  });

  it("supports strip_to_first_comment mode keeping Channel A eligibility and saving $0.20", () => {
    const stripped = stripUrlsToFirstComment({
      content: "Big release today: https://relaydeck.app/launch",
    });
    assert.equal(stripped.content.includes("https://"), false);
    assert.match(stripped.firstComment, /https:\/\/relaydeck\.app\/launch/);

    const decision = routePublishExecution({
      platform: "DYNAMIC_X",
      content: "Big release today: https://relaydeck.app/launch",
      officialApiConfigured: true,
      xUrlMode: "strip_to_first_comment",
    });
    assert.equal(decision.tier, "channel_a_cloud_oauth");
    assert.equal(decision.strategy, "official_api");
    assert.equal(decision.linkHandlingMode, "first_comment_cta");
    assert.equal(decision.estimatedTaxSavedUsd, 0.2);
    assert.equal(decision.transformedContent?.includes("https://"), false);
    assert.match(decision.transformedFirstComment || "", /https:\/\/relaydeck\.app\/launch/);
  });

  it("routes clean X posts (no URL) to Official API with $0 tax savings needed", () => {
    const decision = routePublishExecution({
      platform: "DYNAMIC_X",
      content: "Zero-link update shipping across 18 core channels today.",
      officialApiConfigured: true,
    });
    assert.equal(decision.tier, "channel_a_cloud_oauth");
    assert.equal(decision.strategy, "official_api");
    assert.equal(decision.linkDetected, false);
    assert.equal(decision.estimatedTaxSavedUsd, 0);
  });

  it("guards direct executeLocalOfficialApiPublish X calls carrying URLs", async () => {
    const receipt = await executeLocalOfficialApiPublish(
      {
        platform: "DYNAMIC_X",
        content: "Direct URL post https://relaydeck.app/foo",
      },
      {
        id: "x:api:test",
        provider: "x",
        label: "Test X",
        enabled: true,
        fallbackToBrowser: false,
        accessToken: "fake_token_never_used",
        updatedAt: new Date().toISOString(),
      },
    );
    assert.equal(receipt.ok, false);
    assert.equal(receipt.code, "X_URL_LINK_TAX_FALLBACK_BROWSER");
    assert.equal(receipt.fallbackToBrowser, true);
  });
});

describe("CN Native-Schedule Preference", () => {
  it("prefers native server-side scheduled publish on weixinchannel, bilibili, rednote, douyin when >2h out", () => {
    const nowMs = Date.parse("2026-12-25T10:00:00Z");
    const overTwoHours = nowMs + 2 * 60 * 60_000 + 60_000;
    const underTwoHours = nowMs + 90 * 60_000;

    for (const plat of ["VIDEO_WEIXINCHANNEL", "VIDEO_BILIBILI", "VIDEO_REDNOTE", "VIDEO_DOUYIN", "VIDEO_KUAISHOU"]) {
      const far = routePublishExecution({ platform: plat, scheduledAtMs: overTwoHours, nowMs });
      assert.equal(far.preferNativeSchedule, true, `${plat} >2h must prefer native schedule`);
      assert.equal(far.strategy, "native_schedule");
      assert.equal(far.reason, "cn_native_schedule_preferred");

      const near = routePublishExecution({ platform: plat, scheduledAtMs: underTwoHours, nowMs });
      assert.equal(near.preferNativeSchedule, false, `${plat} <=2h must not claim >2h native preference`);
    }

    // Only VIDEO_* adapters implement scheduledPublishTime; ARTICLE_* and DYNAMIC_* must stay due_time_direct
    for (const nonVideo of [
      "ARTICLE_DOUYIN",
      "ARTICLE_BILIBILI",
      "DYNAMIC_DOUYIN",
      "DYNAMIC_BILIBILI",
      "DYNAMIC_REDNOTE",
      "DYNAMIC_WEIXINCHANNEL",
    ]) {
      const far = routePublishExecution({ platform: nonVideo, scheduledAtMs: overTwoHours, nowMs });
      assert.equal(far.preferNativeSchedule, false, `${nonVideo} >2h must not use native schedule`);
      assert.equal(far.strategy, "due_time_direct", `${nonVideo} >2h must stay due_time_direct`);
    }
  });
});

describe("Cloud Control Plane Pull-Worker Client Contract", () => {
  it("matches exact /api/v1/runner/* & /api/v1/recipes/signed contract with Bearer auth, idempotency, backoff & Ed25519 verify", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const spkiBase64 = publicKey.export({ type: "spki", format: "der" }).toString("base64");
    const keyId = "test-cloud-ed25519-01";
    const manifestObj = {
      schemaVersion: "1.0" as const,
      channels: [
        {
          channel: "rednote" as const,
          legacyPlatformKey: "VIDEO_REDNOTE",
          version: "2026.12.25",
          editorUrl: "https://creator.xiaohongshu.com/publish/publish",
          preferNativeSchedule: true,
          selectors: { submit: ["button.publishBtn"] },
          steps: ["upload", "fill", "submit"],
          updatedAt: "2026-12-25T10:00:00Z",
        },
      ],
    };
    const payloadJson = JSON.stringify(manifestObj);
    const signature = sign(null, Buffer.from(payloadJson, "utf8"), privateKey).toString("base64");
    const signedManifest: SignedRecipeManifestResponse = {
      ok: true,
      algorithm: "Ed25519",
      keyId,
      publicKeySpkiBase64: spkiBase64,
      issuedAt: "2026-12-25T10:00:00Z",
      expiresAt: "2030-01-01T00:00:00Z",
      manifest: manifestObj,
      payloadJson,
      signature,
    };

    const requests: Array<{ method: string; url: string; auth?: string; body?: Record<string, unknown> }> = [];
    let reportAttempts = 0;

    const mockFetch: typeof fetch = async (input, init) => {
      const reqUrl = new URL(typeof input === "string" ? input : "href" in input ? input.href : input.url);
      const headers = new Headers(init?.headers);
      const rawBody = typeof init?.body === "string" ? init.body : "";
      const parsedBody = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : undefined;
      requests.push({
        method: init?.method || "GET",
        url: reqUrl.pathname + reqUrl.search,
        auth: headers.get("authorization") ?? undefined,
        body: parsedBody,
      });

      if ((init?.method || "GET") === "GET" && reqUrl.pathname === "/api/v1/recipes/signed") {
        return new Response(JSON.stringify(signedManifest), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if ((init?.method || "GET") === "GET" && reqUrl.pathname === "/api/v1/runner/jobs/next") {
        const leasedChannel = reqUrl.searchParams.get("channels")?.includes("linkedin") ? "linkedin" : "rednote";
        return new Response(
          JSON.stringify({
            ok: true,
            serverTime: "2026-12-25T10:00:00Z",
            pollAfterMs: 2500,
            job: {
              id: leasedChannel === "linkedin" ? "job_li_blocked" : "job_xhs_01",
              channel: leasedChannel,
              legacyPlatformKey: leasedChannel === "linkedin" ? "DYNAMIC_LINKEDIN" : "VIDEO_REDNOTE",
              executionTier: "channel_b_local_extension",
              contentFormat: leasedChannel === "linkedin" ? "dynamic" : "video",
              title: "Test Job",
              content: "Hello Cloud",
              tags: ["ai"],
              mediaUrls: [],
              firstComment: null,
              scheduledAt: "2026-12-25T14:00:00Z",
              preferNativeSchedule: leasedChannel === "rednote",
              estimatedTaxSavedUsd: 0,
              leaseToken: "lease_token_12345678",
              leaseExpiresAt: "2026-12-25T10:03:00Z",
              attempts: 1,
              metadata: {},
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (init?.method === "POST" && reqUrl.pathname.endsWith("/heartbeat")) {
        return new Response(JSON.stringify({ ok: true, leaseExpiresAt: "2026-12-25T10:06:00Z" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (init?.method === "POST" && reqUrl.pathname.endsWith("/report")) {
        reportAttempts += 1;
        if (reportAttempts === 1) {
          return new Response(JSON.stringify({ error: "temporary_unavailable" }), {
            status: 503,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({
            ok: true,
            idempotent: false,
            job: { id: reqUrl.pathname.split("/")[5] ?? "unknown", status: parsedBody?.outcome ?? "succeeded" },
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      }
      return new Response("{}", { status: 404 });
    };

    const client = new CloudPullClient({
      baseUrl: "https://api.castwren.app",
      bearerToken: "tok_runner_secret_01",
      runnerId: "mac-runner-01",
      channels: ["rednote", "x"],
      minBackoffMs: 50,
      maxBackoffMs: 100,
      trustedRecipePublicKeys: { [keyId]: spkiBase64 },
      fetchFn: mockFetch,
      sleepFn: async () => {},
      executeJob: async () => ({
        outcome: "native_scheduled",
        remoteId: "xhs_999",
        remoteUrl: "https://www.xiaohongshu.com/explore/999",
        nativeScheduledFor: "2026-12-25T14:00:00Z",
      }),
    });

    const verified = await client.fetchSignedRecipes();
    assert.equal(verified.keyId, keyId);
    assert.equal(verified.manifest.channels.length, 1);

    const tampered = verifySignedRecipeManifestResponse(
      { ...signedManifest, payloadJson: `${payloadJson} ` },
      { [keyId]: spkiBase64 },
    );
    assert.equal(tampered.ok, false);

    const untrusted = verifySignedRecipeManifestResponse(signedManifest, { other: spkiBase64 });
    assert.equal(untrusted.ok, false);

    const runRes = await client.runOnce();
    assert.equal(runRes.processed, true);
    assert.equal(runRes.jobId, "job_xhs_01");
    assert.equal(runRes.outcome, "native_scheduled");
    assert.equal(reportAttempts, 2, "reportJob must retry transient 503");

    // Idempotent duplicate report must short-circuit locally without duplicate POST
    const dup = await client.reportJob("job_xhs_01", {
      leaseToken: "lease_token_12345678",
      outcome: "native_scheduled",
    });
    assert.equal(dup.ok, true);
    assert.equal(dup.idempotent, true);
    assert.equal(dup.job?.status, "native_scheduled");
    assert.equal(reportAttempts, 2);

    const hb = await client.heartbeatJob("job_xhs_01", "lease_token_12345678", 240);
    assert.equal(hb.ok, true);

    // Verify Bearer header and exact contract URLs
    assert.ok(requests.every((r) => r.auth === "Bearer tok_runner_secret_01"));
    assert.ok(
      requests.some((r) =>
        r.url.startsWith("/api/v1/runner/jobs/next?runnerId=mac-runner-01&channels=rednote%2Cx&leaseSeconds=180"),
      ),
    );
    assert.ok(requests.some((r) => r.url === "/api/v1/runner/jobs/job_xhs_01/heartbeat"));
    assert.ok(requests.some((r) => r.url === "/api/v1/runner/jobs/job_xhs_01/report"));

    // LinkedIn leased to Channel B must be refused & reported as non-retryable failure
    const liClient = new CloudPullClient({
      baseUrl: "https://api.castwren.app",
      bearerToken: "tok_runner_secret_01",
      runnerId: "mac-runner-01",
      channels: ["linkedin"],
      env: {},
      fetchFn: mockFetch,
      sleepFn: async () => {},
      executeJob: async () => {
        throw new Error("MUST_NOT_EXECUTE_LINKEDIN_DOM");
      },
    });
    const liRun = await liClient.runOnce();
    assert.equal(liRun.outcome, "failed");
    const liReport = requests.find((r) => r.url === "/api/v1/runner/jobs/job_li_blocked/report");
    assert.equal(liReport?.body?.errorCode, "LINKEDIN_DOM_BLOCKED_BAN_PROTECTION");
    assert.equal(liReport?.body?.retryable, false);
  });

  it("defaults Cloud Control Plane origin to https://cast.pulseagent.io and honors CASTWREN_CLOUD_ORIGIN / POSTPILOT_CLOUD_ORIGIN overrides", async () => {
    assert.equal(DEFAULT_CLOUD_CONTROL_ORIGIN, "https://cast.pulseagent.io");
    assert.equal(resolveCloudControlOrigin(undefined, {}), "https://cast.pulseagent.io");
    assert.equal(
      resolveCloudControlOrigin(undefined, { POSTPILOT_CLOUD_ORIGIN: "https://legacy.override.example/" }),
      "https://legacy.override.example",
    );
    assert.equal(
      resolveCloudControlOrigin(undefined, {
        CASTWREN_CLOUD_ORIGIN: "https://castwren.override.example/",
        POSTPILOT_CLOUD_ORIGIN: "https://legacy.override.example",
      }),
      "https://castwren.override.example",
    );
    assert.equal(
      resolveCloudControlOrigin("https://explicit.override.example/", {
        CASTWREN_CLOUD_ORIGIN: "https://castwren.override.example",
      }),
      "https://explicit.override.example",
    );

    let capturedUrl = "";
    const defaultOriginClient = new CloudPullClient({
      bearerToken: "tok_default_origin_01",
      runnerId: "default-runner",
      env: {},
      fetchFn: async (input) => {
        capturedUrl = typeof input === "string" ? input : "href" in input ? input.href : input.url;
        return new Response(
          JSON.stringify({ ok: true, job: null, serverTime: "2026-12-25T10:00:00Z", pollAfterMs: 1000 }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    const nextRes = await defaultOriginClient.fetchNextJob();
    assert.equal(nextRes.job, null);
    assert.ok(capturedUrl.startsWith("https://cast.pulseagent.io/api/v1/runner/jobs/next?"));
  });

  it("persists cloud pair config at 0600 without echoing API key and supports CLI cloud pair / status / pull-once guard", async () => {
    const rawSecret = "cwn_live_super_secret_key_987654";
    const cliJs = resolve(__dirname, "..", "cli.js");

    // Unpaired pull-once must fail closed clearly
    const unpairedHome = await mkdtemp(join(tmpdir(), "postpilot-unpaired-"));
    try {
      const unpairedRun = spawnSync(process.execPath, [cliJs, "cloud", "pull-once"], {
        env: { ...process.env, POSTPILOT_HOME: unpairedHome },
        encoding: "utf8",
      });
      assert.equal(unpairedRun.status, 1);
      assert.match(unpairedRun.stdout, /CLOUD_RUNNER_NOT_PAIRED/);
    } finally {
      await rm(unpairedHome, { recursive: true, force: true });
    }

    const saved = await saveCloudRunnerConfig({
      apiKey: rawSecret,
      runnerId: "test-companion-01",
      env: {},
    });
    assert.equal(saved.configured, true);
    assert.equal(saved.origin, "https://cast.pulseagent.io");
    assert.equal(saved.runnerId, "test-companion-01");
    assert.equal(saved.apiKeyMasked, "cwn_****7654");
    assert.equal(JSON.stringify(saved).includes(rawSecret), false);
    assert.equal(saved.channels.includes("linkedin"), false);
    assert.equal(saved.channels.includes("facebook"), false);
    assert.equal(saved.channels.includes("instagram"), false);
    assert.equal(saved.channels.includes("threads"), false);

    const fileStat = await stat(cloudRunnerConfigPath());
    assert.equal(fileStat.mode & 0o777, 0o600, "cloud-runner.json must be strictly 0600");

    const loaded = await readCloudRunnerConfig();
    assert.equal(loaded?.apiKey, rawSecret);
    assert.equal(loaded?.origin, "https://cast.pulseagent.io");

    const summary = await getCloudRunnerConfigSummary({});
    assert.equal(JSON.stringify(summary).includes(rawSecret), false);

    // End-to-end CLI smoke against isolated POSTPILOT_HOME
    const pairRun = spawnSync(
      process.execPath,
      [cliJs, "cloud", "pair", "--api-key", rawSecret, "--runner-id", "cli-runner-01"],
      { env: { ...process.env, POSTPILOT_HOME: tempHome }, encoding: "utf8" },
    );
    assert.equal(pairRun.status, 0, pairRun.stderr || pairRun.stdout);
    assert.equal(pairRun.stdout.includes(rawSecret), false, "CLI cloud pair must never echo raw API key");
    assert.equal(pairRun.stderr.includes(rawSecret), false, "CLI cloud pair stderr must never echo raw API key");
    const pairJson = JSON.parse(pairRun.stdout) as {
      ok: boolean;
      result: { origin: string; runnerId: string; apiKeyMasked: string };
    };
    assert.equal(pairJson.ok, true);
    assert.equal(pairJson.result.origin, "https://cast.pulseagent.io");
    assert.equal(pairJson.result.runnerId, "cli-runner-01");
    assert.equal(pairJson.result.apiKeyMasked, "cwn_****7654");

    const statusRun = spawnSync(process.execPath, [cliJs, "cloud", "status"], {
      env: { ...process.env, POSTPILOT_HOME: tempHome },
      encoding: "utf8",
    });
    assert.equal(statusRun.status, 0, statusRun.stderr || statusRun.stdout);
    assert.equal(statusRun.stdout.includes(rawSecret), false, "CLI cloud status must never echo raw API key");
    const statusJson = JSON.parse(statusRun.stdout) as {
      ok: boolean;
      result: { configured: boolean; origin: string; runnerId: string };
    };
    assert.equal(statusJson.ok, true);
    assert.equal(statusJson.result.configured, true);
    assert.equal(statusJson.result.origin, "https://cast.pulseagent.io");
    assert.equal(statusJson.result.runnerId, "cli-runner-01");

    const cliFileStat = await stat(cloudRunnerConfigPath());
    assert.equal(cliFileStat.mode & 0o777, 0o600, "CLI cloud pair must keep 0600 permissions");
  });
});

describe("3-Tier Hybrid Router & Channel C Cloud Static Residential IP Container", () => {
  it("keeps LinkedIn 100% locked to Channel A even when Channel C cloud_residential is requested or local extension is offline", () => {
    const forcedCloudRes = routePublishExecution({
      platform: "DYNAMIC_LINKEDIN",
      content: "Executive note",
      executionPreference: "cloud_residential",
      hasActiveResidentialSlot: true,
      localExtensionOnline: false,
      officialApiConfigured: false,
      env: {},
    });
    assert.equal(forcedCloudRes.tier, "channel_a_cloud_oauth");
    assert.equal(forcedCloudRes.strategy, "blocked_requires_official_api");
    assert.equal(forcedCloudRes.allowDomInjection, false);
    assert.equal(forcedCloudRes.fallbackToBrowser, false);
    assert.equal(forcedCloudRes.linkedinProtected, true);

    const configuredCloudRes = routePublishExecution({
      platform: "DYNAMIC_LINKEDIN",
      content: "Executive note",
      executionPreference: "cloud_residential",
      hasActiveResidentialSlot: true,
      localExtensionOnline: false,
      officialApiConfigured: true,
      env: {},
    });
    assert.equal(configuredCloudRes.tier, "channel_a_cloud_oauth");
    assert.equal(configuredCloudRes.strategy, "official_api");
    assert.equal(configuredCloudRes.allowDomInjection, false);
  });

  it("saves $0.20/post on X URL posts via Channel B, first_comment_cta, AND Channel C (requested or offline failover)", () => {
    const channelCExplicit = routePublishExecution({
      platform: "DYNAMIC_X",
      content: "Ship faster with https://pulseagent.io/docs",
      executionPreference: "cloud_residential",
      officialApiConfigured: true,
    });
    assert.equal(channelCExplicit.tier, "channel_c_cloud_residential");
    assert.equal(channelCExplicit.strategy, "cloud_residential");
    assert.equal(channelCExplicit.linkHandlingMode, "route_cloud_residential");
    assert.equal(channelCExplicit.estimatedTaxSavedUsd, 0.2);

    const channelCOfflineFailover = routePublishExecution({
      platform: "DYNAMIC_X",
      content: "3 AM launch post https://cast.pulseagent.io",
      executionPreference: "auto",
      hasActiveResidentialSlot: true,
      localExtensionOnline: false,
      officialApiConfigured: true,
      env: { POSTPILOT_ALLOW_AUTO_OFFLINE_CLOUD_FAILOVER: "1" },
    });
    assert.equal(channelCOfflineFailover.tier, "channel_c_cloud_residential");
    assert.equal(channelCOfflineFailover.strategy, "cloud_residential");
    assert.equal(channelCOfflineFailover.linkHandlingMode, "route_cloud_residential");
    assert.equal(channelCOfflineFailover.estimatedTaxSavedUsd, 0.2);
    assert.equal(channelCOfflineFailover.offlineFailoverUsed, true);

    const channelCOfflineBlockedByDefault = routePublishExecution({
      platform: "DYNAMIC_X",
      content: "3 AM launch post https://cast.pulseagent.io",
      executionPreference: "auto",
      hasActiveResidentialSlot: true,
      localExtensionOnline: false,
      officialApiConfigured: true,
      env: {},
    });
    assert.equal(channelCOfflineBlockedByDefault.tier, "channel_b_local_extension");
    assert.equal(channelCOfflineBlockedByDefault.offlineFailoverUsed, undefined);

    const channelBOnline = routePublishExecution({
      platform: "DYNAMIC_X",
      content: "Daytime launch post https://cast.pulseagent.io",
      executionPreference: "auto",
      hasActiveResidentialSlot: true,
      localExtensionOnline: true,
      officialApiConfigured: true,
    });
    assert.equal(channelBOnline.tier, "channel_b_local_extension");
    assert.equal(channelBOnline.linkHandlingMode, "route_local_extension");
    assert.equal(channelBOnline.estimatedTaxSavedUsd, 0.2);
  });

  it("routes CN 6 + Reddit + Substack to Channel C when requested OR automatically on offline failover", () => {
    const nowMs = Date.parse("2026-12-25T10:00:00Z");
    const overTwoHours = nowMs + 3 * 60 * 60_000;
    const targets = [
      "VIDEO_REDNOTE",
      "VIDEO_WEIXINCHANNEL",
      "VIDEO_DOUYIN",
      "VIDEO_BILIBILI",
      "VIDEO_ZHIHU",
      "VIDEO_WEIBO",
      "DYNAMIC_REDDIT",
      "DYNAMIC_SUBSTACK",
    ];
    for (const plat of targets) {
      const explicitC = routePublishExecution({
        platform: plat,
        content: "24/7 static residential post",
        scheduledAtMs: overTwoHours,
        nowMs,
        executionPreference: "cloud_residential",
      });
      assert.equal(explicitC.tier, "channel_c_cloud_residential", `${plat} explicit cloud_residential`);
      assert.equal(explicitC.strategy, "cloud_residential");

      const offlineFailover = routePublishExecution({
        platform: plat,
        content: "3 AM unattended post",
        scheduledAtMs: overTwoHours,
        nowMs,
        executionPreference: "auto",
        hasActiveResidentialSlot: true,
        localExtensionOnline: false,
        env: { POSTPILOT_ALLOW_AUTO_OFFLINE_CLOUD_FAILOVER: "1" },
      });
      assert.equal(offlineFailover.tier, "channel_c_cloud_residential", `${plat} offline failover to Channel C`);
      assert.equal(offlineFailover.offlineFailoverUsed, true);

      const offlineDefaultDisabled = routePublishExecution({
        platform: plat,
        content: "3 AM unattended post",
        scheduledAtMs: overTwoHours,
        nowMs,
        executionPreference: "auto",
        hasActiveResidentialSlot: true,
        localExtensionOnline: false,
        env: {},
      });
      assert.equal(
        offlineDefaultDisabled.tier,
        "channel_b_local_extension",
        `${plat} auto offline failover must default off`,
      );

      const onlineLocal = routePublishExecution({
        platform: plat,
        content: "Local laptop online",
        scheduledAtMs: overTwoHours,
        nowMs,
        executionPreference: "auto",
        hasActiveResidentialSlot: true,
        localExtensionOnline: true,
      });
      assert.equal(onlineLocal.tier, "channel_b_local_extension", `${plat} prefers local extension while online`);

      const forcedLocal = routePublishExecution({
        platform: plat,
        content: "Local only",
        scheduledAtMs: overTwoHours,
        nowMs,
        executionPreference: "local_extension",
        hasActiveResidentialSlot: true,
        localExtensionOnline: false,
      });
      assert.equal(forcedLocal.tier, "channel_b_local_extension", `${plat} honors explicit local_extension`);
    }
  });

  it("calls /api/v1/residential-slots & /api/v1/routing/preview with exact wire contract, zero secret echo, and LinkedIn block", async () => {
    // Channel C eligibility matches cast.pulseagent.io (CN 6 + reddit + substack + x only)
    assert.equal(isCloudResidentialEligible("rednote"), true);
    assert.equal(isCloudResidentialEligible("reddit"), true);
    assert.equal(isCloudResidentialEligible("substack"), true);
    assert.equal(isCloudResidentialEligible("x"), true);
    assert.equal(isCloudResidentialEligible("linkedin"), false);
    assert.equal(isCloudResidentialEligible("youtube"), false);
    assert.equal(isCloudResidentialEligible("instagram"), false);
    assert.equal(isCloudResidentialEligible("weixin_mp"), false);

    const secretPass = "proxy_super_secret_pw_9988";
    const bearerTok = "cwn_live_secret_token_5566";
    const seen: Array<{ method: string; path: string; auth: string | null; body?: Record<string, unknown> }> = [];
    const client = new CloudPullClient({
      baseUrl: "https://cast.pulseagent.io",
      bearerToken: bearerTok,
      runnerId: "runner-slots-test",
      fetchFn: async (input, init) => {
        const u = new URL(typeof input === "string" ? input : "href" in input ? input.href : input.url);
        const h = new Headers(init?.headers);
        const body =
          typeof init?.body === "string" && init.body.trim()
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : undefined;
        seen.push({ method: init?.method || "GET", path: u.pathname + u.search, auth: h.get("authorization"), body });
        if (u.pathname === "/api/v1/residential-slots" && (init?.method || "GET") === "GET") {
          return new Response(
            JSON.stringify({
              ok: true,
              slots: [
                {
                  id: "slot_xhs_01",
                  channel: "rednote",
                  accountLabel: "Brand Main",
                  region: "cn",
                  proxyProvider: "brightdata_isp",
                  proxyPassword: secretPass,
                  proxy_host_enc: "enc_host_hidden",
                  storage_state_enc: "enc_blob_hidden",
                  hasProxyAuth: true,
                  hasStorageState: true,
                  hasCustomProxy: false,
                  sessionStatus: "connected",
                  status: "active",
                  monthlyUsd: 9,
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (u.pathname === "/api/v1/residential-slots" && init?.method === "POST") {
          return new Response(
            JSON.stringify({
              ok: true,
              slot: {
                id: "slot_rd_02",
                channel: "reddit",
                accountLabel: body?.accountLabel ?? "reddit-residential-slot",
                region: "us",
                proxyProvider: "byo_static",
                proxy_host_enc: "enc_host_hidden",
                proxy_auth_enc: "enc_auth_hidden",
                proxyPassword: secretPass,
                hasProxyAuth: true,
                hasCustomProxy: true,
                sessionStatus: "unpaired",
                status: "active",
              },
            }),
            { status: 201, headers: { "content-type": "application/json" } },
          );
        }
        if (u.pathname === "/api/v1/routing/preview" && init?.method === "POST") {
          return new Response(
            JSON.stringify({
              ok: true,
              decision: {
                tier: "channel_c_cloud_residential",
                estimatedTaxSavedUsd: 0.2,
                bearerToken: bearerTok,
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("{}", { status: 404 });
      },
    });

    const listed = await client.listCloudResidentialSlots({ channel: "rednote" });
    assert.equal(listed.ok, true);
    assert.equal(listed.slots.length, 1);
    assert.equal(listed.slots[0]?.hasProxyAuth, true);
    assert.equal(listed.slots[0]?.hasStorageState, true);
    assert.equal(listed.slots[0]?.hasCustomProxy, false);
    assert.equal(JSON.stringify(listed).includes(secretPass), false);
    assert.equal(JSON.stringify(listed).includes("enc_blob_hidden"), false);
    assert.equal(JSON.stringify(listed).includes("enc_host_hidden"), false);

    // Blank accountLabel must default to "<channel>-residential-slot" and forward proxyProtocol
    const created = await client.provisionCloudResidentialSlot({
      channel: "reddit",
      region: "us",
      proxyProvider: "byo_static",
      proxyProtocol: "socks5",
      proxyHost: "isp.example.net",
      proxyPort: 8000,
      proxyUsername: "u1",
      proxyPassword: secretPass,
    });
    assert.equal(created.ok, true);
    assert.equal(created.slot?.id, "slot_rd_02");
    assert.equal(created.slot?.hasProxyAuth, true);
    assert.equal(created.slot?.hasCustomProxy, true);
    assert.equal(JSON.stringify(created).includes(secretPass), false);
    assert.equal(JSON.stringify(created).includes("enc_auth_hidden"), false);
    assert.equal(JSON.stringify(created).includes("enc_host_hidden"), false);
    const slotPost = seen.find((r) => r.method === "POST" && r.path === "/api/v1/residential-slots");
    assert.equal(slotPost?.body?.accountLabel, "reddit-residential-slot");
    assert.equal(slotPost?.body?.proxyProtocol, "socks5");

    await assert.rejects(
      () => client.provisionCloudResidentialSlot({ channel: "linkedin", accountLabel: "Should Fail" }),
      /LINKEDIN_DOM_BLOCKED_BAN_PROTECTION/,
    );

    const scheduledMs = Date.parse("2026-12-26T03:00:00.000Z");
    const preview = await client.previewCloudHybridRouting({
      platform: "DYNAMIC_X",
      content: "Check https://pulseagent.io",
      scheduledAtMs: scheduledMs,
      executionPreference: "cloud_residential",
      xUrlMode: "strip_to_first_comment",
      hasActiveResidentialSlot: true,
      localExtensionOnline: false,
    });
    assert.equal(preview.ok, true);
    assert.equal(JSON.stringify(preview).includes(bearerTok), false);
    const previewPost = seen.find((r) => r.method === "POST" && r.path === "/api/v1/routing/preview");
    assert.equal(previewPost?.body?.localCompanionOnline, false);
    assert.equal(previewPost?.body?.xLinkMode, "first_comment_cta");
    assert.equal(previewPost?.body?.scheduledAt, "2026-12-26T03:00:00.000Z");
    assert.equal("localExtensionOnline" in (previewPost?.body ?? {}), false);
    assert.equal("xUrlMode" in (previewPost?.body ?? {}), false);

    // Also verify route_browser -> route_local_extension mapping
    await client.previewCloudHybridRouting({
      platform: "DYNAMIC_X",
      content: "Check https://pulseagent.io",
      xUrlMode: "route_browser",
      localExtensionOnline: true,
    });
    const previewPosts = seen.filter((r) => r.method === "POST" && r.path === "/api/v1/routing/preview");
    assert.equal(previewPosts[1]?.body?.xLinkMode, "route_local_extension");
    assert.equal(previewPosts[1]?.body?.localCompanionOnline, true);

    assert.ok(seen.every((r) => r.auth === `Bearer ${bearerTok}`));
    assert.ok(seen.some((r) => r.method === "GET" && r.path === "/api/v1/residential-slots?channel=rednote"));
    assert.ok(seen.some((r) => r.method === "POST" && r.path === "/api/v1/residential-slots"));
    assert.ok(seen.some((r) => r.method === "POST" && r.path === "/api/v1/routing/preview"));
  });

  it("enforces assertPlatformAllowed, disables browser fallback on 429/403, and exchanges Meta fb_exchange_token", async () => {
    assert.deepEqual(assertPlatformAllowed("DYNAMIC_LINKEDIN", {}), {
      allowed: false,
      reason: "linkedin_dom_blocked_ban_protection",
    });
    assert.deepEqual(assertPlatformAllowed("DYNAMIC_INSTAGRAM", {}), {
      allowed: false,
      reason: "meta_dom_blocked_ban_protection",
    });
    assert.deepEqual(assertPlatformAllowed("DYNAMIC_FACEBOOK", {}), {
      allowed: false,
      reason: "meta_dom_blocked_ban_protection",
    });
    assert.deepEqual(assertPlatformAllowed("DYNAMIC_THREADS", {}), {
      allowed: false,
      reason: "meta_dom_blocked_ban_protection",
    });
    assert.deepEqual(assertPlatformAllowed("DYNAMIC_X", {}), { allowed: true, reason: null });

    const err429 = classifyPlatformError(429, "Too Many Requests");
    assert.equal(err429.category, "rate_limit");
    assert.equal(err429.fallbackToBrowser, false);

    const err403Policy = classifyPlatformError(403, "violates policy");
    assert.equal(err403Policy.category, "platform_policy");
    assert.equal(err403Policy.fallbackToBrowser, false);

    const err403Plain = classifyPlatformError(403, "Access denied");
    assert.equal(err403Plain.category, "platform_policy");
    assert.equal(err403Plain.fallbackToBrowser, false);

    // fb_exchange_token exchange for expiring Meta token
    let exchangeUrl = "";
    const metaSave = await saveLocalOfficialApiConfig({
      id: "facebook:api:exchange-test",
      provider: "facebook",
      clientId: "meta_app_123",
      clientSecret: "meta_secret_456",
      accessToken: "short_lived_tok_789",
      tokenExpiresAtMs: Date.now() + 60_000,
      pageId: "1234567890",
      verify: false,
    });
    assert.equal(metaSave.saved, true);
    const health = await checkOfficialApiHealth({
      provider: "facebook",
      accountId: "facebook:api:exchange-test",
      fetchFn: async (input) => {
        exchangeUrl = typeof input === "string" ? input : "href" in input ? input.href : input.url;
        return new Response(JSON.stringify({ access_token: "long_lived_meta_tok_999", expires_in: 5184000 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    assert.equal(health.refreshedCount, 1);
    assert.match(exchangeUrl, /grant_type=fb_exchange_token/);
    assert.match(exchangeUrl, /client_id=meta_app_123/);
    assert.match(exchangeUrl, /client_secret=meta_secret_456/);
    assert.match(exchangeUrl, /fb_exchange_token=short_lived_tok_789/);
  });
});
