#!/usr/bin/env node
/**
 * Isolated verification gate for PostPilot 3-Tier Hybrid Engine & Channel C
 * (Channel A Official Cloud API + Channel B Local Browser Extension Pull-Worker +
 *  Channel C 24/7 Cloud Static Residential IP Container) + MCP Registry manifests.
 *
 * Uses an isolated temporary POSTPILOT_HOME in os.tmpdir() — NEVER touches live ~/.postpilot/.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdtempSync } from "node:fs";
import { readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  CloudPullClient,
  cloudRunnerConfigPath,
  getCloudRunnerConfigSummary,
  saveCloudRunnerConfig,
  verifySignedRecipeManifestResponse,
} from "../agent/dist/bridge/cloud-pull-client.js";
import {
  CLOUD_RESIDENTIAL_PREFERRED_CHANNEL_IDS,
  TOP_18_CHANNEL_IDS,
  isCloudResidentialEligible,
} from "../agent/dist/core/top18-channels.js";
import {
  isLinkedInDomInjectionBlocked,
  routePublishExecution,
} from "../agent/dist/engines/hybrid-router.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const tempHome = mkdtempSync(join(tmpdir(), "postpilot-hybrid-cloud-verify-"));
const prevHome = process.env.POSTPILOT_HOME;
process.env.POSTPILOT_HOME = tempHome;

const passed = [];
const runSection = async (name, fn) => {
  await fn();
  passed.push(name);
};

try {
  // 1. 3-Tier Hybrid Routing (Channel A / Channel B / Channel C + LinkedIn lock + X $0.20 savings + Offline Failover)
  await runSection("1_three_tier_routing_and_invariants", async () => {
    assert.equal(TOP_18_CHANNEL_IDS.length, 19);
    assert.equal(isCloudResidentialEligible("linkedin"), false);
    assert.equal(isCloudResidentialEligible("youtube"), false);
    assert.equal(isCloudResidentialEligible("instagram"), false);
    assert.equal(isCloudResidentialEligible("weixin_mp"), false);
    assert.equal(isCloudResidentialEligible("rednote"), true);
    assert.equal(isCloudResidentialEligible("kuaishou"), true);
    assert.equal(isCloudResidentialEligible("reddit"), true);
    assert.equal(isCloudResidentialEligible("substack"), true);
    assert.equal(isCloudResidentialEligible("x"), true);
    for (const id of ["rednote", "weixinchannel", "douyin", "bilibili", "zhihu", "weibo", "reddit", "substack", "x"]) {
      assert.equal(CLOUD_RESIDENTIAL_PREFERRED_CHANNEL_IDS.has(id), true, `Expected ${id} in residential preferred set`);
    }

    // Channel A: LinkedIn ban protection locked across ALL preferences & failover states
    for (const pref of ["auto", "local_extension", "cloud_residential", "official_api"]) {
      const liUnconfigured = routePublishExecution({
        platform: "DYNAMIC_LINKEDIN",
        content: "B2B insight",
        executionPreference: pref,
        hasActiveResidentialSlot: true,
        localExtensionOnline: false,
        officialApiConfigured: false,
        env: {},
      });
      assert.equal(liUnconfigured.tier, "channel_a_cloud_oauth");
      assert.equal(liUnconfigured.strategy, "blocked_requires_official_api");
      assert.equal(liUnconfigured.allowDomInjection, false);
      assert.equal(liUnconfigured.fallbackToBrowser, false);
      assert.equal(liUnconfigured.linkedinProtected, true);

      const liConfigured = routePublishExecution({
        platform: "DYNAMIC_LINKEDIN",
        content: "B2B insight",
        executionPreference: pref,
        hasActiveResidentialSlot: true,
        localExtensionOnline: false,
        officialApiConfigured: true,
        env: {},
      });
      assert.equal(liConfigured.tier, "channel_a_cloud_oauth");
      assert.equal(liConfigured.strategy, "official_api");
      assert.equal(liConfigured.allowDomInjection, false);
    }
    assert.equal(isLinkedInDomInjectionBlocked("DYNAMIC_LINKEDIN", {}), true);
    assert.equal(
      isLinkedInDomInjectionBlocked("DYNAMIC_LINKEDIN", { POSTPILOT_ALLOW_UNSAFE_LINKEDIN_DOM: "1" }),
      false,
    );

    // X URL link-tax dodger saves $0.20/post across first_comment_cta, Channel B, AND Channel C
    const xFirstComment = routePublishExecution({
      platform: "DYNAMIC_X",
      content: "Release notes: https://pulseagent.io/changelog",
      xUrlMode: "strip_to_first_comment",
      officialApiConfigured: true,
    });
    assert.equal(xFirstComment.tier, "channel_a_cloud_oauth");
    assert.equal(xFirstComment.linkHandlingMode, "first_comment_cta");
    assert.equal(xFirstComment.estimatedTaxSavedUsd, 0.2);

    const xLocalExt = routePublishExecution({
      platform: "DYNAMIC_X",
      content: "Release notes: https://pulseagent.io/changelog",
      executionPreference: "auto",
      hasActiveResidentialSlot: true,
      localExtensionOnline: true,
      officialApiConfigured: true,
    });
    assert.equal(xLocalExt.tier, "channel_b_local_extension");
    assert.equal(xLocalExt.linkHandlingMode, "route_local_extension");
    assert.equal(xLocalExt.estimatedTaxSavedUsd, 0.2);

    const xCloudResExplicit = routePublishExecution({
      platform: "DYNAMIC_X",
      content: "Release notes: https://pulseagent.io/changelog",
      executionPreference: "cloud_residential",
      officialApiConfigured: true,
    });
    assert.equal(xCloudResExplicit.tier, "channel_c_cloud_residential");
    assert.equal(xCloudResExplicit.linkHandlingMode, "route_cloud_residential");
    assert.equal(xCloudResExplicit.estimatedTaxSavedUsd, 0.2);

    const xCloudResDefaultOff = routePublishExecution({
      platform: "DYNAMIC_X",
      content: "3 AM launch https://cast.pulseagent.io",
      executionPreference: "auto",
      hasActiveResidentialSlot: true,
      localExtensionOnline: false,
      officialApiConfigured: true,
      env: {},
    });
    assert.equal(xCloudResDefaultOff.tier, "channel_b_local_extension");
    assert.equal(Boolean(xCloudResDefaultOff.offlineFailoverUsed), false);

    const xCloudResFailover = routePublishExecution({
      platform: "DYNAMIC_X",
      content: "3 AM launch https://cast.pulseagent.io",
      executionPreference: "auto",
      hasActiveResidentialSlot: true,
      localExtensionOnline: false,
      officialApiConfigured: true,
      env: { POSTPILOT_ALLOW_AUTO_OFFLINE_CLOUD_FAILOVER: "1" },
    });
    assert.equal(xCloudResFailover.tier, "channel_c_cloud_residential");
    assert.equal(xCloudResFailover.linkHandlingMode, "route_cloud_residential");
    assert.equal(xCloudResFailover.estimatedTaxSavedUsd, 0.2);
    assert.equal(xCloudResFailover.offlineFailoverUsed, true);

    // CN 6 + Reddit + Substack route to Channel C when requested OR on explicit opt-in offline failover
    const nowMs = Date.parse("2026-12-25T10:00:00Z");
    const laterMs = nowMs + 3 * 3600_000;
    for (const plat of [
      "VIDEO_REDNOTE",
      "VIDEO_WEIXINCHANNEL",
      "VIDEO_DOUYIN",
      "VIDEO_BILIBILI",
      "VIDEO_ZHIHU",
      "VIDEO_WEIBO",
      "DYNAMIC_REDDIT",
      "DYNAMIC_SUBSTACK",
    ]) {
      const requested = routePublishExecution({
        platform: plat,
        content: "24/7 scheduled post",
        scheduledAtMs: laterMs,
        nowMs,
        executionPreference: "cloud_residential",
      });
      assert.equal(requested.tier, "channel_c_cloud_residential", `${plat} requested Channel C`);

      const defaultOff = routePublishExecution({
        platform: plat,
        content: "3 AM unattended post",
        scheduledAtMs: laterMs,
        nowMs,
        executionPreference: "auto",
        hasActiveResidentialSlot: true,
        localExtensionOnline: false,
        env: {},
      });
      assert.equal(defaultOff.tier, "channel_b_local_extension", `${plat} keeps Channel B by default when offline`);

      const failover = routePublishExecution({
        platform: plat,
        content: "3 AM unattended post",
        scheduledAtMs: laterMs,
        nowMs,
        executionPreference: "auto",
        hasActiveResidentialSlot: true,
        localExtensionOnline: false,
        env: { POSTPILOT_ALLOW_AUTO_OFFLINE_CLOUD_FAILOVER: "1" },
      });
      assert.equal(failover.tier, "channel_c_cloud_residential", `${plat} offline auto-failover`);
      assert.equal(failover.offlineFailoverUsed, true);

      const onlineB = routePublishExecution({
        platform: plat,
        content: "Daytime local post",
        scheduledAtMs: laterMs,
        nowMs,
        executionPreference: "auto",
        hasActiveResidentialSlot: true,
        localExtensionOnline: true,
      });
      assert.equal(onlineB.tier, "channel_b_local_extension", `${plat} stays Channel B when online`);
    }
  });

  // 2. CloudPullClient lease/heartbeat/report + Ed25519 recipes + Residential Slot & Routing Preview APIs
  await runSection("2_cloud_pull_client_and_slot_apis", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const spkiBase64 = publicKey.export({ type: "spki", format: "der" }).toString("base64");
    const keyId = "verify-hybrid-ed25519-01";
    const manifest = {
      schemaVersion: "1.0",
      channels: [
        {
          channel: "rednote",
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
    const payloadJson = JSON.stringify(manifest);
    const signature = sign(null, Buffer.from(payloadJson, "utf8"), privateKey).toString("base64");
    const rawBearer = "cwn_verify_bearer_secret_918273";
    const rawProxyPw = "isp_proxy_secret_pw_445566";
    const authHeaders = [];
    const seenBodies = {};

    const mockFetch = async (input, init = {}) => {
      const u = new URL(typeof input === "string" ? input : input.url);
      const h = new Headers(init.headers);
      authHeaders.push(h.get("authorization"));
      if (typeof init.body === "string" && init.body.trim()) {
        seenBodies[`${init.method || "GET"} ${u.pathname}`] = JSON.parse(init.body);
      }
      if (u.pathname === "/api/v1/recipes/signed") {
        return new Response(
          JSON.stringify({
            ok: true,
            algorithm: "Ed25519",
            keyId,
            publicKeySpkiBase64: spkiBase64,
            issuedAt: "2026-12-25T10:00:00Z",
            expiresAt: "2030-01-01T00:00:00Z",
            manifest,
            payloadJson,
            signature,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (u.pathname === "/api/v1/runner/jobs/next") {
        return new Response(
          JSON.stringify({
            ok: true,
            serverTime: "2026-12-25T10:00:00Z",
            pollAfterMs: 1000,
            job: {
              id: "job_cloud_01",
              channel: "rednote",
              legacyPlatformKey: "VIDEO_REDNOTE",
              executionTier: "channel_b_local_extension",
              contentFormat: "video",
              title: "Hybrid Test",
              content: "Hello",
              tags: ["ai"],
              mediaUrls: [],
              firstComment: null,
              scheduledAt: "2026-12-25T14:00:00Z",
              preferNativeSchedule: true,
              estimatedTaxSavedUsd: 0,
              leaseToken: "lease_verify_01",
              leaseExpiresAt: "2026-12-25T10:03:00Z",
              attempts: 1,
              metadata: {},
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (u.pathname.endsWith("/heartbeat")) {
        return new Response(JSON.stringify({ ok: true, leaseExpiresAt: "2026-12-25T10:06:00Z" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (u.pathname.endsWith("/report")) {
        return new Response(JSON.stringify({ ok: true, idempotent: false, job: { id: "job_cloud_01", status: "native_scheduled" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (u.pathname === "/api/v1/residential-slots" && (init.method || "GET") === "GET") {
        return new Response(
          JSON.stringify({
            ok: true,
            slots: [
              {
                id: "slot_01",
                channel: "rednote",
                accountLabel: "CN Main",
                region: "cn",
                proxyProvider: "brightdata_isp",
                proxyPassword: rawProxyPw,
                proxy_host_enc: "encrypted_host_blob",
                storage_state_enc: "encrypted_cookie_blob",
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
      if (u.pathname === "/api/v1/residential-slots" && init.method === "POST") {
        return new Response(
          JSON.stringify({
            ok: true,
            slot: {
              id: "slot_02",
              channel: "reddit",
              accountLabel: "US Main",
              region: "us",
              proxyProvider: "byo_static",
              proxyPassword: rawProxyPw,
              proxy_auth_enc: "encrypted_auth_blob",
              sessionStatus: "unpaired",
              status: "active",
            },
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }
      if (u.pathname === "/api/v1/routing/preview" && init.method === "POST") {
        return new Response(
          JSON.stringify({
            ok: true,
            decision: { tier: "channel_c_cloud_residential", estimatedTaxSavedUsd: 0.2 },
            apiKey: rawBearer,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    };

    const client = new CloudPullClient({
      baseUrl: "https://cast.pulseagent.io",
      bearerToken: rawBearer,
      runnerId: "verify-runner-01",
      channels: ["rednote", "x"],
      trustedRecipePublicKeys: { [keyId]: spkiBase64 },
      fetchFn: mockFetch,
      sleepFn: async () => {},
      executeJob: async () => ({ outcome: "native_scheduled", remoteId: "xhs_1", nativeScheduledFor: "2026-12-25T14:00:00Z" }),
    });

    const recipes = await client.fetchSignedRecipes();
    assert.equal(recipes.keyId, keyId);
    assert.equal(verifySignedRecipeManifestResponse({ ...recipes, signature: "bad" }, { [keyId]: spkiBase64 }).ok, false);

    const runRes = await client.runOnce();
    assert.equal(runRes.processed, true);
    assert.equal(runRes.outcome, "native_scheduled");
    assert.equal((await client.heartbeatJob("job_cloud_01", "lease_verify_01", 180)).ok, true);

    const slots = await client.listCloudResidentialSlots();
    assert.equal(slots.slots.length, 1);
    assert.equal(slots.slots[0].hasProxyAuth, true);
    assert.equal(slots.slots[0].hasStorageState, true);
    assert.equal(slots.slots[0].hasCustomProxy, false);
    assert.equal(JSON.stringify(slots).includes(rawProxyPw), false);
    assert.equal(JSON.stringify(slots).includes("encrypted_host_blob"), false);
    assert.equal(JSON.stringify(slots).includes("encrypted_cookie_blob"), false);

    const created = await client.provisionCloudResidentialSlot({
      channel: "reddit",
      region: "us",
      proxyProvider: "byo_static",
      proxyProtocol: "socks5",
      proxyHost: "isp.example.net",
      proxyPort: 8000,
      proxyUsername: "u1",
      proxyPassword: rawProxyPw,
    });
    assert.equal(created.slot?.id, "slot_02");
    assert.equal(seenBodies["POST /api/v1/residential-slots"]?.accountLabel, "reddit-residential-slot");
    assert.equal(seenBodies["POST /api/v1/residential-slots"]?.proxyProtocol, "socks5");
    assert.equal(JSON.stringify(created).includes(rawProxyPw), false);
    assert.equal(JSON.stringify(created).includes("encrypted_auth_blob"), false);

    await assert.rejects(
      () => client.provisionCloudResidentialSlot({ channel: "linkedin", accountLabel: "Blocked" }),
      /LINKEDIN_DOM_BLOCKED_BAN_PROTECTION/,
    );

    const preview = await client.previewCloudHybridRouting({
      platform: "DYNAMIC_X",
      content: "Check https://pulseagent.io",
      scheduledAtMs: Date.parse("2026-12-26T03:00:00.000Z"),
      executionPreference: "cloud_residential",
      xUrlMode: "strip_to_first_comment",
      hasActiveResidentialSlot: true,
      localExtensionOnline: false,
    });
    assert.equal(preview.ok, true);
    assert.equal(seenBodies["POST /api/v1/routing/preview"]?.localCompanionOnline, false);
    assert.equal(seenBodies["POST /api/v1/routing/preview"]?.xLinkMode, "first_comment_cta");
    assert.equal(seenBodies["POST /api/v1/routing/preview"]?.scheduledAt, "2026-12-26T03:00:00.000Z");
    assert.equal(JSON.stringify(preview).includes(rawBearer), false);
    assert.ok(authHeaders.every((a) => a === `Bearer ${rawBearer}`));

    const saved = await saveCloudRunnerConfig({ apiKey: rawBearer, runnerId: "verify-runner-01" });
    assert.equal(saved.configured, true);
    assert.equal(JSON.stringify(saved).includes(rawBearer), false);
    assert.equal((await stat(cloudRunnerConfigPath())).mode & 0o777, 0o600);
    assert.equal(JSON.stringify(await getCloudRunnerConfigSummary()).includes(rawBearer), false);
  });

  // 3. Live Bridge HTTP Routes & CloudPullClient Lifecycle on Ephemeral Port + Mock Cloud Control Plane
  await runSection("3_bridge_http_routes_and_cloud_runner_lifecycle", async () => {
    const rawCloudKey = "cwn_live_bridge_secret_776655";
    const rawProxyPw = "bridge_proxy_pw_332211";
    const mockCloud = createServer(async (req, res) => {
      const u = new URL(req.url || "/", "http://127.0.0.1");
      if (req.headers.authorization !== `Bearer ${rawCloudKey}`) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "unauthorized" }));
        return;
      }
      if (req.method === "GET" && u.pathname === "/api/v1/runner/jobs/next") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, job: null, serverTime: new Date().toISOString(), pollAfterMs: 60000 }));
        return;
      }
      if (req.method === "GET" && u.pathname === "/api/v1/residential-slots") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            slots: [
              {
                id: "slot_live_01",
                channel: "rednote",
                accountLabel: "Demo XHS",
                region: "cn",
                proxyProvider: "brightdata_isp",
                proxyPassword: rawProxyPw,
                sessionStatus: "connected",
                status: "active",
                monthlyUsd: 9,
              },
            ],
          }),
        );
        return;
      }
      if (req.method === "POST" && u.pathname === "/api/v1/residential-slots") {
        res.writeHead(201, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            slot: {
              id: "slot_live_02",
              channel: "substack",
              accountLabel: "Newsletter",
              region: "us",
              proxyProvider: "byo_static",
              proxyPassword: rawProxyPw,
              sessionStatus: "unpaired",
              status: "active",
            },
          }),
        );
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "not_found" }));
    });
    await new Promise((r) => mockCloud.listen(0, "127.0.0.1", r));
    const cloudAddr = mockCloud.address();
    const cloudOrigin = `http://127.0.0.1:${cloudAddr.port}`;
    const bridgePort = 18800 + Math.floor(Math.random() * 900);
    const bridgeHome = mkdtempSync(join(tmpdir(), "postpilot-hybrid-bridge-"));
    const child = spawn(process.execPath, [resolve(REPO_ROOT, "agent/dist/bridge/server.js")], {
      env: {
        ...process.env,
        POSTPILOT_HOME: bridgeHome,
        POSTPILOT_BRIDGE_PORT: String(bridgePort),
        POSTPILOT_ALLOW_AUTO_OFFLINE_CLOUD_FAILOVER: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    try {
      const deadline = Date.now() + 10_000;
      let token = "";
      while (Date.now() < deadline) {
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
      assert.ok(token.length >= 32, "Bridge failed to start in isolated home");

      // Unauthenticated caller must get 401
      const unauth = await fetch(`http://127.0.0.1:${bridgePort}/v1/cloud-runner/status`);
      assert.equal(unauth.status, 401);

      const authFetch = (path, init = {}) =>
        fetch(`http://127.0.0.1:${bridgePort}${path}`, {
          ...init,
          headers: {
            authorization: `Bearer ${token}`,
            ...(init.body ? { "content-type": "application/json" } : {}),
            ...(init.headers || {}),
          },
        });

      // Pair & auto-start
      const pairRes = await authFetch("/v1/cloud-runner/config", {
        method: "POST",
        body: JSON.stringify({ apiKey: rawCloudKey, origin: cloudOrigin, runnerId: "bridge-test-runner", autoStart: true }),
      });
      assert.equal(pairRes.status, 200);
      const pairText = await pairRes.text();
      assert.equal(pairText.includes(rawCloudKey), false, "Bridge /v1/cloud-runner/config must never echo API key");
      const pairJson = JSON.parse(pairText);
      assert.equal(pairJson.result.status.configured, true);
      assert.equal(pairJson.result.status.running, true);

      // Status, Stop, Start
      const stopRes = await authFetch("/v1/cloud-runner/stop", { method: "POST", body: "{}" });
      assert.equal((await stopRes.json()).result.status.running, false);

      const startRes = await authFetch("/v1/cloud-runner/start", { method: "POST", body: "{}" });
      assert.equal((await startRes.json()).result.status.running, true);

      // List & provision residential slots (zero secret echo)
      const listText = await (await authFetch("/v1/residential-slots")).text();
      assert.equal(listText.includes(rawProxyPw), false);
      assert.equal(listText.includes(rawCloudKey), false);
      assert.equal(JSON.parse(listText).result.slots.length, 1);

      const createText = await (
        await authFetch("/v1/residential-slots", {
          method: "POST",
          body: JSON.stringify({
            channel: "substack",
            accountLabel: "Newsletter",
            region: "us",
            proxyProvider: "byo_static",
            proxyPassword: rawProxyPw,
          }),
        })
      ).text();
      assert.equal(createText.includes(rawProxyPw), false);
      assert.equal(JSON.parse(createText).result.slot.id, "slot_live_02");

      // LinkedIn residential slot creation must be blocked 400
      const liBlock = await authFetch("/v1/residential-slots", {
        method: "POST",
        body: JSON.stringify({ channel: "linkedin", accountLabel: "Forbidden" }),
      });
      assert.equal(liBlock.status, 400);

      // Routing preview via Bridge
      const previewJson = await (
        await authFetch("/v1/routing/preview", {
          method: "POST",
          body: JSON.stringify({
            platform: "DYNAMIC_X",
            content: "Hello https://pulseagent.io",
            hasActiveResidentialSlot: true,
            localExtensionOnline: false,
          }),
        })
      ).json();
      assert.equal(previewJson.result.decision.tier, "channel_c_cloud_residential");
      assert.equal(previewJson.result.decision.estimatedTaxSavedUsd, 0.2);

      // Clean stop
      await authFetch("/v1/cloud-runner/stop", { method: "POST", body: "{}" });
    } finally {
      child.kill("SIGTERM");
      await new Promise((r) => mockCloud.close(r));
      await rm(bridgeHome, { recursive: true, force: true });
    }
  });

  // 4. 61 Annotated MCP Tools + 27/27 A2A Parity + CLI Colon Commands + Skill Manifest
  await runSection("4_mcp_61_tools_a2a_27_parity_and_cli", async () => {
    const mcpSrc = await readFile(join(REPO_ROOT, "agent/mcp/server.ts"), "utf8");
    const toolNames = [...mcpSrc.matchAll(/name:\s*"(postpilot_[^"]+)"/g)].map((m) => m[1]);
    assert.equal(toolNames.length, 61, `Expected exactly 61 MCP tools, got ${toolNames.length}`);
    for (const expected of [
      "postpilot_hybrid_route_preview",
      "postpilot_cloud_runner_status",
      "postpilot_cloud_residential_slots",
      "postpilot_inbound_sync_status",
    ]) {
      assert.ok(toolNames.includes(expected), `Missing required MCP tool: ${expected}`);
    }
    assert.ok(mcpSrc.includes("readOnlyHint"));
    assert.ok(mcpSrc.includes("destructiveHint"));
    assert.ok(mcpSrc.includes("idempotentHint"));

    // Live MCP stdio tools/list check confirming all 61 tools carry safety annotations
    const mcpProc = spawn(process.execPath, [resolve(REPO_ROOT, "agent/dist/mcp/server.js")], {
      env: { ...process.env, POSTPILOT_HOME: tempHome, POSTPILOT_ALLOW_AUTO_OFFLINE_CLOUD_FAILOVER: "1" },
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
        const dl = Date.now() + 8000;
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

      mcpProc.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "postpilot_hybrid_route_preview",
            arguments: {
              platform: "DYNAMIC_X",
              content: "Try https://pulseagent.io",
              hasActiveResidentialSlot: true,
              localExtensionOnline: false,
            },
          },
        })}\n`,
      );
      const previewResp = await waitForId(3);
      const parsedPreview = JSON.parse(previewResp.result.content[0].text);
      assert.equal(parsedPreview.decision.tier, "channel_c_cloud_residential");
      assert.equal(parsedPreview.decision.estimatedTaxSavedUsd, 0.2);
    } finally {
      mcpProc.kill("SIGTERM");
    }

    // 27/27 A2A parity
    const cardRaw = JSON.parse(await readFile(join(REPO_ROOT, "agent/a2a/agent-card.json"), "utf8"));
    const a2aSrc = await readFile(join(REPO_ROOT, "agent/a2a/server.ts"), "utf8");
    const cardIds = cardRaw.skills.map((s) => s.id).sort();
    const serverSkillsBlock = a2aSrc.match(/const AGENT_CARD\s*=\s*\{[\s\S]*?skills:\s*\[([\s\S]*?)\]\s*,?\s*\};/);
    assert.ok(serverSkillsBlock, "Missing AGENT_CARD.skills in agent/a2a/server.ts");
    const serverIds = [...serverSkillsBlock[1].matchAll(/id:\s*"([^"]+)"/g)].map((m) => m[1]).sort();
    assert.deepEqual(cardIds, serverIds, "A2A agent-card.json and server.ts skills must match 1:1");
    assert.equal(cardIds.length, 27, `Expected 27 A2A skills, got ${cardIds.length}`);
    assert.ok(cardIds.includes("hybrid-cloud-residential-routing"));
    assert.ok(cardIds.includes("inbound-auto-sync"));

    // CLI routing:preview & cloud:status smoke
    const cliJs = resolve(REPO_ROOT, "agent/dist/cli.js");
    const routeCli = spawnSync(
      process.execPath,
      [cliJs, "routing:preview", "VIDEO_REDNOTE", "-c", "Night post", "--has-residential-slot", "--offline"],
      {
        env: { ...process.env, POSTPILOT_HOME: tempHome, POSTPILOT_ALLOW_AUTO_OFFLINE_CLOUD_FAILOVER: "1" },
        encoding: "utf8",
      },
    );
    assert.equal(routeCli.status, 0, routeCli.stderr || routeCli.stdout);
    const routeOut = JSON.parse(routeCli.stdout);
    assert.equal(routeOut.ok, true);
    assert.equal(routeOut.result.decision.tier, "channel_c_cloud_residential");
    assert.equal(routeOut.result.decision.offlineFailoverUsed, true);

    const statusCli = spawnSync(process.execPath, [cliJs, "cloud:status"], {
      env: { ...process.env, POSTPILOT_HOME: tempHome },
      encoding: "utf8",
    });
    assert.equal(statusCli.status, 0, statusCli.stderr || statusCli.stdout);
    assert.equal(JSON.parse(statusCli.stdout).ok, true);
  });

  // 5. Official MCP Registry Manifests (server.json + glama.json + smithery.yaml)
  await runSection("5_mcp_registry_manifests_and_schema", async () => {
    const serverJsonPath = join(REPO_ROOT, "server.json");
    const glamaJsonPath = join(REPO_ROOT, "glama.json");
    const smitheryYamlPath = join(REPO_ROOT, "smithery.yaml");
    assert.ok(existsSync(serverJsonPath), "server.json missing");
    assert.ok(existsSync(glamaJsonPath), "glama.json missing");
    assert.ok(existsSync(smitheryYamlPath), "smithery.yaml missing");

    const serverJson = JSON.parse(await readFile(serverJsonPath, "utf8"));
    assert.equal(serverJson.$schema, "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json");
    assert.equal(serverJson.name, "io.github.muyanaicode/postpilot");
    assert.equal(typeof serverJson.version, "string");
    assert.ok(typeof serverJson.description === "string" && serverJson.description.length > 10 && serverJson.description.length <= 100);
    assert.equal(serverJson.repository?.url, "https://github.com/muyanaicode/postpilot");
    assert.equal(serverJson.repository?.source, "github");
    assert.ok(
      Array.isArray(serverJson.packages) &&
        serverJson.packages.some((p) => p.registryType === "npm" && p.transport?.type === "stdio"),
      "server.json must include stdio/local package transport",
    );
    assert.ok(
      Array.isArray(serverJson.remotes) &&
        serverJson.remotes.some(
          (r) => r.type === "streamable-http" && r.url === "https://cast.pulseagent.io/mcp",
        ),
      "server.json must include remote https://cast.pulseagent.io/mcp",
    );

    const glamaJson = JSON.parse(await readFile(glamaJsonPath, "utf8"));
    assert.equal(glamaJson.$schema, "https://glama.ai/mcp/schemas/server.json");
    assert.ok(Array.isArray(glamaJson.maintainers) && glamaJson.maintainers.includes("muyanaicode"));

    const smitheryYaml = await readFile(smitheryYamlPath, "utf8");
    assert.ok(smitheryYaml.includes("agent/dist/mcp/server.js"));
    assert.ok(smitheryYaml.includes("https://cast.pulseagent.io"));

    const mcpPublisher = join(homedir(), ".local", "bin", "mcp-publisher");
    if (existsSync(mcpPublisher)) {
      const val = spawnSync(mcpPublisher, ["validate", serverJsonPath], { cwd: REPO_ROOT, encoding: "utf8" });
      const combined = `${val.stdout}\n${val.stderr}`;
      const offlineNetErr = /error sending request|dial tcp|no such host|x509|tls:/i.test(combined);
      if (val.status !== 0 && !offlineNetErr) {
        assert.fail(`mcp-publisher validate failed:\n${combined}`);
      }
    }
  });

  console.log(
    JSON.stringify(
      {
        ok: true,
        passed: passed.length,
        total: 5,
        checks: passed,
      },
      null,
      2,
    ),
  );
} finally {
  if (prevHome === undefined) delete process.env.POSTPILOT_HOME;
  else process.env.POSTPILOT_HOME = prevHome;
  await rm(tempHome, { recursive: true, force: true });
}
