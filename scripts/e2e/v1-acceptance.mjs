#!/usr/bin/env node
/**
 * PostPilot v1.0 Full End-to-End Acceptance Harness.
 * Verifies:
 *  A) Cloud signed DOM Recipes hot-pull & drift telemetry on apps/studio
 *  B) BiliupEngine native protocol (preupload -> chunked PUT -> complete -> cover/up -> add/v3 + dtime/CSRF)
 *  C) CdpEngine unfocused trusted upload & text input in real Chromium
 *  D) Real WXT MV3 extension loaded via --load-extension -> Bridge pairing -> Silent unfocused worker window
 *     -> Declarative DOM Recipe execution (including closed Shadow Root button + arrayBuffer file upload + schedule)
 *  E) Four-Entry Agent Parity (CLI, MCP stdio JSON-RPC, A2A HTTP, Skill manifest)
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..", "..");
const V1_EXT_DIR = join(ROOT, "extensions", "postpilot-v1", "build", "chrome-mv3");
const V1_EXT_ID = "kendjggjoodbkaogcikpljmajoneilpa";

let passed = 0;
let failed = 0;

function check(name, cond, detail = "") {
  if (cond) {
    passed += 1;
    console.log(`PASS  ${name}`);
  } else {
    failed += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function resolveChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const cache = join(homedir(), "Library/Caches/ms-playwright");
  const candidates = [];
  if (existsSync(cache)) {
    const builds = readdirSync(cache).filter((n) => n.startsWith("chromium-")).sort().reverse();
    for (const entry of builds) {
      candidates.push(
        join(cache, entry, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
      );
    }
  }
  candidates.push(
    "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/ego lite.app/Contents/MacOS/ego lite",
  );
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error("No Chromium binary found. Set CHROME_BIN.");
  return found;
}

async function waitForHttp(url, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (res.ok) return res;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function runCli(args, env = {}, stdinText = "") {
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, [join(ROOT, "agent", "dist", "cli.js"), ...args], {
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += String(d);
    });
    child.stderr.on("data", (d) => {
      stderr += String(d);
    });
    if (stdinText) child.stdin.write(stdinText);
    child.stdin.end();
    child.on("close", (code) => {
      let json = null;
      try {
        json = JSON.parse(stdout.trim());
      } catch {
        // raw stdout
      }
      resolvePromise({ code, stdout, stderr, json });
    });
  });
}

async function main() {
  const workTmp = await mkdtemp(join(tmpdir(), "ppv1-e2e-"));
  const cleanups = [];

  try {
    // ------------------------------------------------------------------
    // A. Start isolated apps/studio dev-server for signed /v1/dom-recipes
    // ------------------------------------------------------------------
    const studioMod = await import(`file://${join(ROOT, "apps", "studio", "src", "dev-server.mjs")}`);
    const studioAdminToken = `e2e-adm-${Date.now().toString(36)}`;
    const studioDeps = studioMod.buildService({
      env: { ACCESS_MODE: "", LICENSE_SECRET: "ppv1-test", ADMIN_TOKEN: studioAdminToken, TRIAL_ENABLED: "false" },
      storeDir: workTmp,
    });
    const studioServer = studioMod.createServer(studioDeps);
    await new Promise((r) => studioServer.listen(0, "127.0.0.1", r));
    const studioPort = studioServer.address().port;
    cleanups.push(() => new Promise((r) => studioServer.close(r)));

    const recRes = await fetch(`http://127.0.0.1:${studioPort}/v1/dom-recipes`);
    const recJson = await recRes.json();
    check(
      "A1. studio GET /v1/dom-recipes returns 12-platform signed envelope (even fail-closed)",
      recRes.status === 200 && recJson.schema === "postpilot.dom-recipes/v1" && recJson.payload?.platforms?.length >= 12,
      `platforms=${recJson.payload?.platforms?.length}`,
    );

    const telRes = await fetch(`http://127.0.0.1:${studioPort}/v1/dom-recipes/telemetry`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ platformId: "VIDEO_REDNOTE", recipeVersion: recJson.version, stepId: "submit_shadow_btn", failedSelectors: [".old"] }),
    });
    check("A2. studio POST /v1/dom-recipes/telemetry accepts anonymized drift", telRes.status === 202);

    // ------------------------------------------------------------------
    // B. BiliupEngine Native Protocol E2E against local mock Bilibili API
    // ------------------------------------------------------------------
    const biliLog = { chunks: 0, bytes: 0, coverCalled: false, submitted: null, csrfSeen: "" };
    const mockBili = createServer(async (req, res) => {
      const u = new URL(req.url || "/", "http://127.0.0.1");
      const bufs = [];
      for await (const c of req) bufs.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      const raw = Buffer.concat(bufs);
      res.setHeader("content-type", "application/json");
      if (u.pathname === "/preupload") {
        res.end(
          JSON.stringify({
            OK: 1,
            upos_uri: "upos://ugc/demo-clip-001.mp4",
            endpoint: `http://127.0.0.1:${mockBili.address().port}`,
            auth: "mock-upos-auth",
            biz_id: 4242,
            chunk_size: 262144,
          }),
        );
        return;
      }
      if (u.pathname === "/ugc/demo-clip-001.mp4" && req.method === "POST" && u.searchParams.has("uploads")) {
        res.end(JSON.stringify({ upload_id: "upl-001", key: "/demo-clip-001.mp4" }));
        return;
      }
      if (u.pathname === "/ugc/demo-clip-001.mp4" && req.method === "PUT") {
        biliLog.chunks += 1;
        biliLog.bytes += raw.byteLength;
        res.setHeader("etag", `"etag-${biliLog.chunks}"`);
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (u.pathname === "/ugc/demo-clip-001.mp4" && req.method === "POST") {
        res.end(JSON.stringify({ OK: 1 }));
        return;
      }
      if (u.pathname === "/x/vu/web/cover/up") {
        biliLog.coverCalled = true;
        res.end(JSON.stringify({ code: 0, data: { url: "https://i0.hdslb.com/mock-cover.jpg" } }));
        return;
      }
      if (u.pathname === "/x/vu/web/add/v3") {
        biliLog.csrfSeen = u.searchParams.get("csrf") || "";
        biliLog.submitted = JSON.parse(raw.toString("utf8"));
        res.end(JSON.stringify({ code: 0, data: { aid: 998877, bvid: "BV1PostPilotV1" } }));
        return;
      }
      res.writeHead(404);
      res.end(JSON.stringify({ code: -404 }));
    });
    await new Promise((r) => mockBili.listen(0, "127.0.0.1", r));
    const biliPort = mockBili.address().port;
    cleanups.push(() => new Promise((r) => mockBili.close(r)));

    const { executeBiliupPublish } = await import(`file://${join(ROOT, "agent", "dist", "engines", "biliup.js")}`);
    const dummyVideo = Buffer.alloc(300 * 1024, 0x42);
    const dummyCover = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const scheduleSec = Math.floor(Date.now() / 1000) + 4 * 3600;
    const biliReceipt = await executeBiliupPublish({
      videoBytes: dummyVideo,
      videoFilename: "saas-clip.mp4",
      coverBytes: dummyCover,
      title: "中国 SaaS 十年真相（协议直传测试）",
      desc: "Biliup 协议引擎直传与定时排期验证",
      tags: ["SaaS", "创业", "复盘"],
      scheduledPublishTime: scheduleSec,
      cookie: "SESSDATA=mock_sess; bili_jct=csrf_token_xyz",
      memberApiBase: `http://127.0.0.1:${biliPort}`,
      uploadBaseOverride: `http://127.0.0.1:${biliPort}`,
    });
    check("B1. BiliupEngine returns bvid receipt", biliReceipt.ok && biliReceipt.bvid === "BV1PostPilotV1");
    check("B2. BiliupEngine uploaded all chunks & cover", biliLog.chunks === 2 && biliLog.bytes === dummyVideo.byteLength && biliLog.coverCalled);
    check("B3. BiliupEngine sent bili_jct CSRF & dtime schedule", biliLog.csrfSeen === "csrf_token_xyz" && biliLog.submitted?.dtime === scheduleSec);

    // ------------------------------------------------------------------
    // C + D. Start isolated Bridge + Mock Creator Studio + Real Chromium with PostPilot v1.0 MV3
    // ------------------------------------------------------------------
    const bridgePort = 18797;
    const bridgeProc = spawn(process.execPath, [join(ROOT, "agent", "dist", "bridge", "server.js")], {
      env: { ...process.env, POSTPILOT_BRIDGE_PORT: String(bridgePort) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    cleanups.push(() => {
      bridgeProc.kill("SIGTERM");
    });
    await waitForHttp(`http://127.0.0.1:${bridgePort}/v1/health`);
    const bridgeConfig = JSON.parse(readFileSync(join(homedir(), ".postpilot", "local-api.json"), "utf8"));
    const bridgeHeaders = { authorization: `Bearer ${bridgeConfig.token}`, "content-type": "application/json" };

    // Verify Bridge recipe sync against our local studio server
    const syncRes = await fetch(`http://127.0.0.1:${bridgePort}/v1/recipes/sync`, {
      method: "POST",
      headers: bridgeHeaders,
      body: JSON.stringify({ sourceUrl: `http://127.0.0.1:${studioPort}/v1/dom-recipes`, allowSameVersion: true }),
    });
    const syncBody = await syncRes.json();
    check("C0. Bridge POST /v1/recipes/sync verifies Ed25519 from studio", syncRes.status === 200 && syncBody.result?.verified === true);

    // Mock Creator Studio page with closed Shadow Root <xhs-publish-btn> + arrayBuffer video endpoint
    const mockStudio = createServer((req, res) => {
      res.setHeader("Access-Control-Allow-Origin", "*");
      if (req.url === "/video.mp4") {
        res.writeHead(200, { "content-type": "video/mp4" });
        res.end(Buffer.alloc(16 * 1024, 0x55));
        return;
      }
      if (req.url === "/cdp-test") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><html><body>
          <input id="cdp-file" type="file" />
          <input id="cdp-title" type="text" />
          <button id="cdp-submit" type="button" onclick="window.__cdpTrusted = event.isTrusted; document.body.dataset.cdpDone='1';">Submit</button>
        </body></html>`);
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><body>
        <h1>Mock Rednote Studio</h1>
        <input class="upload-input" type="file" accept="video/*" />
        <input class="d-text" placeholder="填写标题" />
        <div class="tiptap ProseMirror" contenteditable="true"></div>
        <input type="radio" value="schedule" />
        <input placeholder="选择日期和时间" />
        <xhs-publish-btn></xhs-publish-btn>
        <div id="result-toast"></div>
        <script>
          const host = document.querySelector("xhs-publish-btn");
          const sr = host.attachShadow({ mode: "closed" });
          const btn = document.createElement("button");
          btn.textContent = "定时发布";
          btn.addEventListener("click", () => {
            const fileInput = document.querySelector("input.upload-input");
            const titleInput = document.querySelector("input.d-text");
            const schedInput = document.querySelector('input[placeholder*="选择日期和时间"]');
            if (fileInput.files.length === 1 && fileInput.files[0].size === 16384 && titleInput.value.length > 0 && schedInput.value.length > 0) {
              document.getElementById("result-toast").textContent = "定时发布成功";
            }
          });
          sr.appendChild(btn);
        </script>
      </body></html>`);
    });
    await new Promise((r) => mockStudio.listen(0, "127.0.0.1", r));
    const mockStudioPort = mockStudio.address().port;
    cleanups.push(() => new Promise((r) => mockStudio.close(r)));

    // Launch real Chromium with PostPilot v1.0 unpacked MV3 extension
    const chromeBin = resolveChrome();
    const userDataDir = join(workTmp, "chrome-profile");
    const cdpPort = 19222;
    const chromeProc = spawn(
      chromeBin,
      [
        `--user-data-dir=${userDataDir}`,
        `--load-extension=${V1_EXT_DIR}`,
        `--disable-extensions-except=${V1_EXT_DIR}`,
        `--remote-debugging-port=${cdpPort}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--headless=new",
        `http://127.0.0.1:${mockStudioPort}/cdp-test`,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    cleanups.push(() => {
      chromeProc.kill("SIGTERM");
    });

    await waitForHttp(`http://127.0.0.1:${cdpPort}/json/version`, 20_000);

    // C. Test CdpEngine directly on the unfocused /cdp-test page
    const testUploadPath = join(workTmp, "cdp-sample.mp4");
    writeFileSync(testUploadPath, Buffer.alloc(4096, 0x77));
    const { executeCdpActions } = await import(`file://${join(ROOT, "agent", "dist", "engines", "cdp.js")}`);
    const cdpReport = await executeCdpActions({
      debugPort: cdpPort,
      urlContains: "/cdp-test",
      actions: [
        { op: "upload_file", selectors: ["#cdp-file"], filePaths: [testUploadPath] },
        { op: "insert_text", selectors: ["#cdp-title"], text: "CDP 授信标题写入" },
        { op: "click_trusted", selectors: ["#cdp-submit"] },
        {
          op: "evaluate_check",
          expression: `({ fileCount: document.querySelector("#cdp-file").files.length, title: document.querySelector("#cdp-title").value, trusted: window.__cdpTrusted, done: document.body.dataset.cdpDone })`,
        },
      ],
    });
    const cdpEval = cdpReport.details.find((d) => d.op === "evaluate_check")?.result;
    check(
      "C1. CdpEngine sets file input, inserts trusted text & dispatches isTrusted click without focus stealing",
      cdpReport.ok && cdpEval?.fileCount === 1 && cdpEval?.title === "CDP 授信标题写入" && cdpEval?.trusted === true && cdpEval?.done === "1",
      JSON.stringify(cdpEval),
    );

    // D. Pair real MV3 PostPilot v1.0 extension to our isolated test Bridge port (via chrome.storage.local in options page)
    const { CdpSession } = await import(`file://${join(ROOT, "agent", "dist", "engines", "cdp.js")}`);
    const openExtRes = await fetch(`http://127.0.0.1:${cdpPort}/json/new?chrome-extension://${V1_EXT_ID}/options.html`, {
      method: "PUT",
    });
    const extTarget = await openExtRes.json();
    const extCdp = await CdpSession.connect(extTarget.webSocketDebuggerUrl);
    await new Promise((r) => setTimeout(r, 1500));

    // Check Workbench UI rendered cleanly with Ed25519 verified badge + point poller to test bridgePort
    const uiBoot = await extCdp.evaluate(`(async () => {
      await chrome.storage.local.set({ "postpilot.v1.bridgeUrl": "http://127.0.0.1:${bridgePort}" });
      return {
        title: document.title,
        text: (document.body.innerText || "").slice(0, 300),
        extId: chrome.runtime.id,
      };
    })()`);
    check(
      "D1. Real MV3 PostPilot v1.0 loads with pinned ID & Ed25519 badge",
      uiBoot?.extId === V1_EXT_ID && (uiBoot?.text || "").includes("Ed25519 已验签"),
      JSON.stringify(uiBoot),
    );

    // Wait for v1.0 extension to pair with test bridgePort (max 10s)
    let pairedV1 = false;
    const pairDeadline = Date.now() + 12_000;
    while (Date.now() < pairDeadline) {
      const h = await (await fetch(`http://127.0.0.1:${bridgePort}/v1/health`)).json();
      if (h.connectedExtensions?.some((e) => e.extensionId === V1_EXT_ID && e.version === "1.0.0")) {
        pairedV1 = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    check("D2. PostPilot v1.0 pairs with multi-extension Bridge (version 1.0.0)", pairedV1);

    // Also test side-by-side coexistence: simulate v0.3.0 hello on the SAME Bridge without 409 conflict!
    const v03Hello = await fetch(`http://127.0.0.1:${bridgePort}/v1/extension/hello`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "legacy-v03-pairing-key-1234567890", extensionId: "lllajmogfgmcijonekdncpcklfoamcig", version: "0.3.0" }),
    });
    const healthBoth = await (await fetch(`http://127.0.0.1:${bridgePort}/v1/health`)).json();
    check(
      "D3. v0.3.0 & v1.0 coexist simultaneously on Bridge without 409 KEY_MISMATCH (v1.0 preferred)",
      v03Hello.status === 200 && healthBoth.connectedExtensions?.length === 2 && healthBoth.extensionId === V1_EXT_ID,
      JSON.stringify(healthBoth.connectedExtensions),
    );

    // Execute real Declarative DOM Recipe delivery (including closed Shadow Root <xhs-publish-btn> & arrayBuffer video upload!)
    const pubRes = await fetch(`http://127.0.0.1:${bridgePort}/v1/publish`, {
      method: "POST",
      headers: bridgeHeaders,
      body: JSON.stringify({
        extensionId: V1_EXT_ID,
        data: {
          platforms: [{ name: "VIDEO_REDNOTE" }],
          isAutoPublish: true,
          data: {
            title: "小红书闭影子 DOM 配方实测",
            content: "通过纯声明式 JSON 配方 + arrayBuffer 内存管线完成静默排期投递",
            tags: ["PostPilot", "SaaS"],
            mediaUrl: `http://127.0.0.1:${mockStudioPort}/video.mp4`,
            scheduledAt: new Date(Date.now() + 3 * 3600 * 1000).toISOString(),
            overrideStudioUrl: `http://127.0.0.1:${mockStudioPort}/studio`,
          },
        },
      }),
    });
    const pubJson = await pubRes.json();
    const taskId = pubJson.result?.taskId;
    check("D4. Bridge /v1/publish starts silent v1.0 delivery task", pubRes.status === 200 && Boolean(taskId), JSON.stringify(pubJson));

    let finalTask = null;
    const taskDeadline = Date.now() + 20_000;
    while (Date.now() < taskDeadline && taskId) {
      const st = await (await fetch(`http://127.0.0.1:${bridgePort}/v1/tasks/${encodeURIComponent(taskId)}`, { headers: bridgeHeaders })).json();
      if (st.result && st.result.status !== "running") {
        finalTask = st.result;
        break;
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    const targetReceipt = finalTask?.targets?.[0];
    check(
      "D5. Declarative DOM Recipe completes arrayBuffer upload + closed Shadow DOM click + receipt confirm",
      finalTask?.status === "completed" && targetReceipt?.status === "confirmed_published",
      JSON.stringify(finalTask),
    );
    extCdp.close();

    // ------------------------------------------------------------------
    // E. Four-Entry Agent Parity (CLI, MCP, A2A, Skill)
    // ------------------------------------------------------------------
    const cliEnv = { POSTPILOT_BRIDGE_PORT: String(bridgePort) };
    const cliRecipes = await runCli(["recipes"], cliEnv);
    check("E1. CLI `recipes` returns verified signed bundle", cliRecipes.code === 0 && cliRecipes.json?.result?.verified === true);

    const cliEngine = await runCli(
      ["engine-publish"],
      cliEnv,
      JSON.stringify({
        engine: "biliup",
        params: {
          videoBase64: Buffer.alloc(8192, 0x33).toString("base64"),
          title: "CLI 双引擎测试",
          desc: "CLI 调 Bridge biliup 引擎",
          tags: ["PostPilot"],
          cookie: "SESSDATA=s; bili_jct=cli_csrf",
          memberApiBase: `http://127.0.0.1:${biliPort}`,
          uploadBaseOverride: `http://127.0.0.1:${biliPort}`,
        },
      }),
    );
    check("E2. CLI `engine-publish` executes biliup engine via Bridge", cliEngine.code === 0 && cliEngine.json?.result?.bvid === "BV1PostPilotV1");

    // E3. MCP stdio JSON-RPC probe
    const mcpRes = await new Promise((resolvePromise, reject) => {
      const mcp = spawn(process.execPath, [join(ROOT, "agent", "dist", "mcp", "server.js")], {
        env: { ...process.env, POSTPILOT_BRIDGE_PORT: String(bridgePort) },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let buf = "";
      const replies = [];
      const timer = setTimeout(() => {
        mcp.kill("SIGTERM");
        reject(new Error("MCP_TIMEOUT"));
      }, 10_000);
      mcp.stdout.on("data", (chunk) => {
        buf += String(chunk);
        const lines = buf.split("\n");
        buf = lines.pop() || "";
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            replies.push(JSON.parse(line));
          } catch {
            // ignore
          }
        }
        if (replies.length >= 3) {
          clearTimeout(timer);
          mcp.kill("SIGTERM");
          resolvePromise(replies);
        }
      });
      mcp.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "e2e", version: "1.0" } } })}\n`,
      );
      mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`);
      mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "postpilot_get_recipes", arguments: {} } })}\n`);
    });
    const mcpTools = mcpRes.find((m) => m.id === 2)?.result?.tools || [];
    const mcpCallText = mcpRes.find((m) => m.id === 3)?.result?.content?.[0]?.text || "";
    check(
      "E3. MCP server exposes & executes v1.0 recipe/dual-engine tools",
      mcpTools.some((t) => t.name === "postpilot_sync_recipes") &&
        mcpTools.some((t) => t.name === "postpilot_dual_engine_publish") &&
        mcpCallText.includes('"verified":true'),
      mcpCallText.slice(0, 140),
    );

    // E4. A2A HTTP server probe on ephemeral port
    const a2aPort = 18796;
    const a2aProc = spawn(process.execPath, [join(ROOT, "agent", "dist", "a2a", "server.js")], {
      env: { ...process.env, POSTPILOT_A2A_PORT: String(a2aPort), POSTPILOT_BRIDGE_PORT: String(bridgePort) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    cleanups.push(() => a2aProc.kill("SIGTERM"));
    await waitForHttp(`http://127.0.0.1:${a2aPort}/.well-known/agent.json`);
    const card = await (await fetch(`http://127.0.0.1:${a2aPort}/.well-known/agent.json`)).json();
    const a2aTask = await (
      await fetch(`http://127.0.0.1:${a2aPort}/tasks/send`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ skill: "get-recipes", data: {} }),
      })
    ).json();
    check(
      "E4. A2A Agent Card v1.0.0 & /tasks/send get-recipes execute cleanly",
      card.version === "1.0.0" && a2aTask.status?.state === "completed" && (a2aTask.artifacts?.[0]?.parts?.[0]?.text || "").includes('"verified":true'),
    );

    // E5. Skill JSON schema check
    const skill = JSON.parse(readFileSync(join(ROOT, "agent", "skills", "publish-skill.json"), "utf8"));
    check(
      "E5. Skill manifest v1.0.0 declares syncRecipes & dualEnginePublish",
      skill.version === "1.0.0" &&
        skill.capabilities?.some((c) => c.name === "syncRecipes") &&
        skill.capabilities?.some((c) => c.name === "dualEnginePublish"),
    );

    // ------------------------------------------------------------------
    // F. AI-Native Operations E2E (PLG Offers, License Activation, VOC Redaction, Dogfood Marketing)
    // ------------------------------------------------------------------
    const offersRes = await fetch(`http://127.0.0.1:${studioPort}/v1/plg/offers?lang=en`);
    const offersJson = await offersRes.json();
    check(
      "F1. GET /v1/plg/offers returns dynamic free quota & Pro/Studio lifetime offers",
      offersRes.status === 200 && offersJson.schema === "postpilot.plg-offers/v1" && offersJson.plans?.length >= 2,
      JSON.stringify(offersJson.free),
    );

    const { signLicense } = await import(`file://${join(ROOT, "apps", "studio", "src", "license.mjs")}`);
    const proLic = await signLicense(
      { tenantId: "e2e_buyer", region: "overseas", entrypoint: "extension", plan: "pro_lifetime" },
      "ppv1-test",
    );
    const act1 = await (
      await fetch(`http://127.0.0.1:${studioPort}/v1/licenses/activate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: proLic, deviceFp: "e2e-dev-1", refCode: "ref_e2e_referrer" }),
      })
    ).json();
    const act2 = await fetch(`http://127.0.0.1:${studioPort}/v1/licenses/activate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: proLic, deviceFp: "e2e-dev-2" }),
    });
    const act3 = await fetch(`http://127.0.0.1:${studioPort}/v1/licenses/activate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: proLic, deviceFp: "e2e-dev-3" }),
    });
    check(
      "F2. Lifetime license binds up to 2 devices, grants 50+20 bonus credits, and blocks 3rd device (403)",
      act1.ok === true && act1.balance === 70 && act2.status === 200 && act3.status === 403,
      JSON.stringify({ act1: act1.balance, act2: act2.status, act3: act3.status }),
    );

    const vocRes = await fetch(`http://127.0.0.1:${studioPort}/v1/voc/intake`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        category: "new_platform",
        title: "Add Threads",
        message: "Support Threads with Bearer sk-e2eSecretToken99999999",
        requestedPlatform: "Threads",
        recipeVersion: recJson.version,
      }),
    });
    const vocJson = await vocRes.json();
    const opsPullRes = await fetch(`http://127.0.0.1:${studioPort}/v1/ops/pull`, {
      headers: { authorization: `Bearer ${studioAdminToken}` },
    });
    const opsPullJson = await opsPullRes.json();
    check(
      "F3. VOC intake redacts credentials and feeds GET /v1/ops/pull",
      vocRes.status === 201 &&
        vocJson.summary?.includes("[REDACTED]") &&
        !vocJson.summary?.includes("sk-e2eSecretToken99999999") &&
        opsPullRes.status === 200 &&
        opsPullJson.vocEvents?.length >= 1,
      JSON.stringify({ status: vocRes.status, summary: vocJson.summary }),
    );

    // F4. Dogfood PostPilot Content Marketing -> stages verified bilingual campaign into live MV3 extension via Bridge!
    const mktOutDir = join(workTmp, "mkt-campaign");
    const mktRes = await new Promise((resolvePromise) => {
      const child = spawn(
        "python3",
        [
          join(ROOT, "scripts", "ops", "postpilot-content-marketing.py"),
          "--out-dir",
          mktOutDir,
          "--stage-postpilot-draft",
        ],
        {
          env: { ...process.env, POSTPILOT_BRIDGE_PORT: String(bridgePort) },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => {
        stdout += String(d);
      });
      child.stderr.on("data", (d) => {
        stderr += String(d);
      });
      child.on("close", (code) => {
        let json = null;
        try {
          json = JSON.parse(stdout.trim());
        } catch {
          // ignore
        }
        resolvePromise({ code, stdout, stderr, json });
      });
    });
    check(
      "F4. Dogfood marketing engine passes 8/8 gates & stages draft into live MV3 extension (outbound_publish_actions=0)",
      mktRes.code === 0 &&
        mktRes.json?.outbound_publish_actions === 0 &&
        mktRes.json?.buyer_value_copy_pass === true &&
        mktRes.json?.staged_postpilot_draft?.ok === true,
      JSON.stringify(mktRes.json?.staged_postpilot_draft || mktRes.stderr.slice(0, 200)),
    );
  } finally {
    for (const fn of cleanups.reverse()) {
      try {
        await fn();
      } catch {
        // ignore cleanup errors
      }
    }
    await rm(workTmp, { recursive: true, force: true }).catch(() => {});
  }

  console.log(`\nPostPilot v1.0 E2E summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
