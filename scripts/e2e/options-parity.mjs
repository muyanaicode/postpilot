// End-to-end check for the PostPilot options page.
//
// Loads the built extension into a throwaway Chrome profile, drives the real UI
// over CDP, and asserts the options page keeps at least the capabilities of the
// reference extension (爱贝壳内容同步助手, jejejajkcbhejfiocemmddgbkdlhhngm).
//
// Usage:
//   pnpm build && pnpm e2e:options
//   CHROME_BIN="/path/to/chrome" REF_EXT_DIR="/path/to/reference/ext" node scripts/e2e/options-parity.mjs
//
// The reference extension is optional. Without it the PostPilot suite still
// runs; only the side-by-side comparison is skipped.

import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const PP_EXT = new URL("../../build/chrome-mv3-prod", import.meta.url).pathname;
const REF_ID = "jejejajkcbhejfiocemmddgbkdlhhngm";
const PP_ID = "lllajmogfgmcijonekdncpcklfoamcig";
const PHONE_URL = "https://filehelper.weixin.qq.com/";
const CN_CONSOLE_SOCIAL_URL = "https://console.paibaowork.com/social";
const GLOBAL_CONSOLE_SOCIAL_URL = "https://console.pulseagent.io/social";
const GTM_LANDING_OVERRIDE = (process.env.PLASMO_PUBLIC_GTM_LANDING_URL || "").trim();
const MODES = ["dynamic", "article", "video", "podcast"];

const results = [];
let failures = 0;
const check = (name, condition, detail) => {
  const ok = Boolean(condition);
  if (!ok) failures += 1;
  results.push({ ok, name, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
};

function resolveChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const cache = join(homedir(), "Library/Caches/ms-playwright");
  const candidates = [];
  if (existsSync(cache)) {
    // Newest Playwright Chromium first; Chrome refuses --load-extension paths that contain spaces.
    const builds = readdirSync(cache)
      .filter((name) => name.startsWith("chromium-"))
      .sort()
      .reverse();
    for (const entry of builds) {
      candidates.push(join(cache, entry, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"));
    }
  }
  candidates.push(
    "/Applications/ego lite.app/Contents/MacOS/ego lite",
    "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  );
  const found = candidates.find((path) => existsSync(path));
  if (!found) throw new Error("No Chrome found. Set CHROME_BIN.");
  return found;
}

function resolveReference() {
  if (process.env.REF_EXT_DIR) return existsSync(process.env.REF_EXT_DIR) ? process.env.REF_EXT_DIR : null;
  const root = join(homedir(), "Library/Application Support/Google/Chrome");
  for (const profile of ["Default", "Profile 8", "Profile 1"]) {
    const dir = join(root, profile, "Extensions", REF_ID, "1.7.3_0");
    if (existsSync(dir)) return dir;
  }
  return null;
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  let id = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id !== undefined) {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      if (message.error) entry.reject(new Error(message.error.message));
      else entry.resolve(message.result);
      return;
    }
    for (const listener of listeners) listener(message);
  });
  return {
    send(method, params = {}, sessionId) {
      const messageId = ++id;
      return new Promise((resolve, reject) => {
        pending.set(messageId, { resolve, reject });
        ws.send(JSON.stringify({ id: messageId, method, params, ...(sessionId ? { sessionId } : {}) }));
      });
    },
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      ws.close();
    },
  };
}

async function launchChrome(binary, userDataDir, port, extensions) {
  const args = [
    `--user-data-dir=${userDataDir}`,
    "--headless=new",
    `--remote-debugging-port=${port}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "--disable-search-engine-choice-screen",
    `--disable-extensions-except=${extensions.join(",")}`,
    `--load-extension=${extensions.join(",")}`,
    "about:blank",
  ];
  const child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  let exit = null;
  child.stdout.on("data", (chunk) => (log += chunk));
  child.stderr.on("data", (chunk) => (log += chunk));
  child.on("error", (error) => (exit = `spawn: ${error.message}`));
  child.on("exit", (code, signal) => (exit = `exit ${code} ${signal}`));
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) {
        const info = await response.json();
        return { child, webSocketDebuggerUrl: info.webSocketDebuggerUrl };
      }
    } catch {}
    if (exit) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  child.kill("SIGKILL");
  throw new Error(
    `Chrome did not start (${exit ?? "no exit"}).\n${binary}\n${args.join("\n")}\n${log}`,
  );
}

async function main() {
  if (!existsSync(join(PP_EXT, "manifest.json"))) {
    throw new Error(`Missing build at ${PP_EXT}. Run "pnpm build" first.`);
  }
  const binary = resolveChrome();
  const reference = resolveReference();
  const userDataDir = await mkdtemp(join(tmpdir(), "postpilot-e2e-"));
  const port = 9400 + Math.floor(Math.random() * 200);
  // The PostPilot id is derived from its build path, so it must load in place.
  // The reference has a manifest key and can be staged; Chrome mishandles
  // --load-extension paths that contain spaces.
  const extensions = [PP_EXT];
  if (reference) {
    const staged = join(userDataDir, "reference-ext");
    await cp(reference, staged, { recursive: true });
    extensions.push(staged);
  }
  let child;
  let cdp;
  try {
    const launched = await launchChrome(binary, userDataDir, port, extensions);
    child = launched.child;
    cdp = await connect(launched.webSocketDebuggerUrl);
  } catch (error) {
    await rm(userDataDir, { recursive: true, force: true });
    throw error;
  }
  const consoleErrors = [];
  let failAi = false;
  const aiMock = createServer(async (req, res) => {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "content-type,authorization");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    if (failAi) {
      failAi = false;
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "planned outage" }));
      return;
    }
    try {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const request = JSON.parse(raw);
      const input = JSON.parse(request.messages?.at(-1)?.content ?? "{}");
      const variants = Object.fromEntries(
        input.platforms.map(({ key }, index) => [
          key,
          {
            title: `AI title ${index + 1}`,
            content: `AI body for ${key}`,
            tags: ["spec"],
            description: `AI description for ${key}`,
            keywords: ["postpilot", "spec"],
          },
        ]),
      );
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ variants }) } }] }));
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "bad request" }));
    }
  });
  await new Promise((resolve) => aiMock.listen(0, "127.0.0.1", resolve));
  const aiAddress = aiMock.address();
  if (!aiAddress || typeof aiAddress === "string") throw new Error("AI mock did not bind a TCP port");
  const aiBase = `http://127.0.0.1:${aiAddress.port}/v1`;

  const attachPage = async (url, label) => {
    const targets = (await cdp.send("Target.getTargets")).targetInfos;
    let target = targets.find((item) => item.url === url);
    if (!target) {
      const created = await cdp.send("Target.createTarget", { url });
      target = { targetId: created.targetId };
    }
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
    await cdp.send("Runtime.enable", {}, sessionId);
    await cdp.send("Log.enable", {}, sessionId);
    await cdp.send("Page.enable", {}, sessionId);
    cdp.on((message) => {
      if (message.sessionId !== sessionId) return;
      if (message.method === "Page.javascriptDialogOpening") {
        cdp.send("Page.handleJavaScriptDialog", { accept: true }, sessionId).catch(() => undefined);
        return;
      }
      if (label !== "postpilot") return;
      if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
        consoleErrors.push(message.params.args.map((arg) => arg.value ?? arg.description ?? "").join(" ").slice(0, 300));
      }
      if (message.method === "Log.entryAdded" && message.params.entry.level === "error") {
        consoleErrors.push(`${message.params.entry.text} ${message.params.entry.url ?? ""}`.slice(0, 300));
      }
    });
    const evaluate = async (expression) => {
      const result = await cdp.send(
        "Runtime.evaluate",
        { expression, awaitPromise: true, returnByValue: true, userGesture: true },
        sessionId,
      );
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      }
      return result.result.value;
    };
    return {
      sessionId,
      evaluate,
      waitFor: async (expression, timeout = 15_000) => {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
          try {
            if (await evaluate(expression)) return true;
          } catch {}
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
        const state = await evaluate(`({
          url: location.href,
          title: document.title,
          body: document.body?.innerText.slice(0, 500),
          html: document.body?.innerHTML.slice(0, 500),
          saveState: document.querySelector(".pp-save-state")?.outerHTML,
        })`).catch((error) => ({ diagnosticError: error.message }));
        const targets = await cdp.send("Target.getTargets");
        throw new Error(
          `Timed out waiting for: ${expression}\n${JSON.stringify({ state, consoleErrors, targets: targets.targetInfos.map(({ type, url }) => ({ type, url })) }, null, 2)}`,
        );
      },
      clickAt: async (selector, index = 0) => {
        const box = await evaluate(`(() => {
          const element = [...document.querySelectorAll(${JSON.stringify(selector)})][${index}];
          if (!element) return null;
          element.scrollIntoView({ block: "center" });
          const rect = element.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        })()`);
        if (!box) throw new Error(`Missing element: ${selector}[${index}]`);
        for (const type of ["mousePressed", "mouseReleased"]) {
          await cdp.send("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 }, sessionId);
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      },
    };
  };

  try {
    const pp = await attachPage(`chrome-extension://${PP_ID}/options.html`, "postpilot");
    await pp.waitFor(`document.querySelector('[data-workspace="postpilot"]') !== null`);
    await pp.evaluate(`(async () => {
      await chrome.storage.local.set({
        "postpilot.ai": JSON.stringify({ mode: "byok", byokBase: ${JSON.stringify(aiBase)}, byokModel: "spec-mock" }),
      });
    })()`);
    await cdp.send("Page.reload", { ignoreCache: true }, pp.sessionId);
    await pp.waitFor(`document.querySelector('[data-workspace="postpilot"]') !== null`);
    await pp.waitFor(`document.querySelector('[data-view="agents"]') !== null`);

    // ---- Agent-First landing, ultra-simple 2-button Cloud MCP hero & zero internal jargon ----
    const agentFirstCheck = await pp.evaluate(`(() => {
      const firstNav = document.querySelector('.pp-rail nav button[data-nav]')?.getAttribute('data-nav') ?? '';
      const hasAgentsView = document.querySelector('[data-view="agents"]') !== null;
      const hasCloudLogin = document.querySelector('[data-action="cloud-device-login"]') !== null;
      const hasReviewQueue = document.querySelector('[data-panel="agent-review-queue"]') !== null;
      const hero = document.querySelector('[data-panel="agent-connect-hero"]');
      const heroPreCount = hero ? hero.querySelectorAll('pre').length : -1;
      const heroDetailsCount = hero ? hero.querySelectorAll('details').length : -1;
      const heroButtons = hero ? [...hero.querySelectorAll('button')].map((b) => b.getAttribute('data-action') || '') : [];
      const h2 = hero?.querySelector('h2');
      const h2Svg = h2?.querySelector('svg');
      const h2Rect = h2?.getBoundingClientRect();
      const svgRect = h2Svg?.getBoundingClientRect();
      const svgInlineWithHeading = Boolean(
        h2Rect && svgRect && Math.abs(svgRect.top - h2Rect.top) < h2Rect.height && svgRect.left < (h2Rect.left + h2Rect.width / 2),
      );
      const text = document.body?.innerText ?? '';
      const leaked = /Ed25519|Biliup|:8797|:8796|去痕|CleanTrace|价格册|分诊队列|生产商户密钥|MultiPost-Extension|mcpServers|\\/Users\\//.test(text);
      return {
        firstNav,
        hasAgentsView,
        hasCloudLogin,
        hasReviewQueue,
        heroPreCount,
        heroDetailsCount,
        heroButtons,
        svgInlineWithHeading,
        leaked,
      };
    })()`);
    check(
      "Agent-First default landing has clean 2-button Cloud MCP hero, inline heading SVG, zero code clutter, and zero internal jargon",
      agentFirstCheck.firstNav === "agents" &&
        agentFirstCheck.hasAgentsView &&
        agentFirstCheck.hasCloudLogin &&
        agentFirstCheck.hasReviewQueue &&
        agentFirstCheck.heroPreCount === 0 &&
        agentFirstCheck.heroDetailsCount === 0 &&
        agentFirstCheck.heroButtons.length === 2 &&
        agentFirstCheck.heroButtons.includes("copy-agent-prompt") &&
        agentFirstCheck.heroButtons.includes("agent-selftest") &&
        agentFirstCheck.svgInlineWithHeading &&
        !agentFirstCheck.leaked,
      JSON.stringify(agentFirstCheck),
    );
    const autonomousUiCheck = await pp.evaluate(`(() => {
      const toggle = document.querySelector('[data-action="toggle-autonomous-publish"]');
      const reviewPanel = document.querySelector('[data-panel="agent-review-queue"]');
      const reviewText = reviewPanel?.innerText ?? '';
      const wechatPanel = document.querySelector('[data-panel="wechat-official-api"]');
      const appIdInput = wechatPanel?.querySelector('[data-field="wechat-mp-appid"]');
      const secretInput = wechatPanel?.querySelector('[data-field="wechat-mp-secret"]');
      const modeSelect = wechatPanel?.querySelector('[data-field="wechat-mp-publish-mode"]');
      const globalApiPanel = document.querySelector('[data-panel="global-official-apis"]');
      const globalProvider = globalApiPanel?.querySelector('[data-field="official-api-provider"]');
      const globalToken = globalApiPanel?.querySelector('[data-field="official-api-access-token"]');
      const globalFallback = globalApiPanel?.querySelector('[data-field="official-api-fallback"]');
      const leakedInternal = /\\b(?:VIDEO|DYNAMIC|ARTICLE)_[A-Z]+\\b|wsAutoPublish|wsPublication/.test(reviewText);
      return {
        hasToggle: Boolean(toggle),
        toggleDefaultChecked: Boolean(toggle?.checked),
        hasWeChatPanel: Boolean(wechatPanel),
        hasWeChatFields: Boolean(appIdInput && secretInput && secretInput.type === "password" && modeSelect),
        hasGlobalApiPanel: Boolean(globalApiPanel),
        hasGlobalApiFields: Boolean(
          globalProvider &&
            globalToken &&
            globalToken.type === "password" &&
            globalFallback &&
            globalFallback.checked === true,
        ),
        leakedInternal,
      };
    })()`);
    check(
      "Agent Hub exposes 24/7 autonomous publish toggle (default on), WeChat + Global Official API cards, and zero internal enum/error jargon",
      autonomousUiCheck.hasToggle &&
        autonomousUiCheck.toggleDefaultChecked &&
        autonomousUiCheck.hasWeChatPanel &&
        autonomousUiCheck.hasWeChatFields &&
        autonomousUiCheck.hasGlobalApiPanel &&
        autonomousUiCheck.hasGlobalApiFields &&
        !autonomousUiCheck.leakedInternal,
      JSON.stringify(autonomousUiCheck),
    );
    const enAutonomousCheck = await pp.evaluate(`(async () => {
      const sel = document.querySelector('select[data-field="language"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
      setter.call(sel, "en");
      sel.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 300));
      const reviewText = document.querySelector('[data-panel="agent-review-queue"]')?.innerText ?? "";
      const wechatText = document.querySelector('[data-panel="wechat-official-api"]')?.innerText ?? "";
      const globalApiText = document.querySelector('[data-panel="global-official-apis"]')?.innerText ?? "";
      const hasCjk = /[\\u4e00-\\u9fff]/.test(reviewText + " " + wechatText + " " + globalApiText);
      const leakedInternal = /\\b(?:VIDEO|DYNAMIC|ARTICLE)_[A-Z]+\\b|wsAutoPublish|wsPublication/.test(reviewText);
      setter.call(sel, "auto");
      sel.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 250));
      return {
        hasCjk,
        leakedInternal,
        reviewLen: reviewText.length,
        wechatLen: wechatText.length,
        globalApiLen: globalApiText.length,
      };
    })()`);
    check(
      "Autonomous Queue, WeChat Official API, and Global Official API panels render clean English with zero CJK or internal jargon in EN locale",
      !enAutonomousCheck.hasCjk &&
        !enAutonomousCheck.leakedInternal &&
        enAutonomousCheck.reviewLen > 40 &&
        enAutonomousCheck.wechatLen > 40 &&
        enAutonomousCheck.globalApiLen > 40,
      JSON.stringify(enAutonomousCheck),
    );
    await pp.evaluate(`document.querySelector('button[data-nav="workbench"]').click()`);
    await pp.waitFor(`document.querySelectorAll('button[data-kind]').length === ${MODES.length}`);
    const firstCommentUi = await pp.evaluate(`(() => {
      const disclosure = document.querySelector('[data-first-comment-disclosure]');
      const field = document.querySelector('textarea[data-field="firstComment"]');
      return {
        hasDisclosure: Boolean(disclosure),
        hasField: Boolean(field),
        nameAttr: field?.getAttribute("name") || "",
      };
    })()`);
    check(
      "Compose Workbench exposes collapsible Auto First-Comment CTA textarea with semantic name attribute",
      firstCommentUi.hasDisclosure && firstCommentUi.hasField && firstCommentUi.nameAttr === "firstComment",
      JSON.stringify(firstCommentUi),
    );

    // ---- capability surface -------------------------------------------------
    check("options page loads", await pp.evaluate(`document.title.length > 0`), await pp.evaluate("document.title"));
    const gtmLink = await pp.evaluate(`(() => {
      const link = document.querySelector('a[data-action="gtm-landing"]');
      if (!link) return null;
      return { text: link.textContent.trim(), href: link.href, target: link.target, rel: link.rel };
    })()`);
    const allowedInitialHrefs = GTM_LANDING_OVERRIDE
      ? [new URL(GTM_LANDING_OVERRIDE).href]
      : [new URL(CN_CONSOLE_SOCIAL_URL).href, new URL(GLOBAL_CONSOLE_SOCIAL_URL).href];
    check(
      "Agentic MarTech CTA points to first-party dual-brand console (zero paibao.ai) in a safe new tab",
      gtmLink?.text === "Agentic MarTech →" &&
        !gtmLink.href.includes("paibao.ai") &&
        allowedInitialHrefs.includes(gtmLink.href) &&
        gtmLink.target === "_blank" &&
        gtmLink.rel.split(" ").includes("noopener") &&
        gtmLink.rel.split(" ").includes("noreferrer"),
      gtmLink ? `${gtmLink.text} -> ${gtmLink.href}` : "missing",
    );
    if (!GTM_LANDING_OVERRIDE) {
      const switchAndReadSuiteHref = async (langCode) => {
        await pp.evaluate(`(() => {
          const sel = document.querySelector('select[data-field="language"]');
          const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
          setter.call(sel, ${JSON.stringify(langCode)});
          sel.dispatchEvent(new Event("change", { bubbles: true }));
        })()`);
        await new Promise((resolve) => setTimeout(resolve, 250));
        return pp.evaluate(`document.querySelector('a[data-action="gtm-landing"]')?.href ?? ""`);
      };
      const zhHref = await switchAndReadSuiteHref("zh_CN");
      const enHref = await switchAndReadSuiteHref("en");
      await switchAndReadSuiteHref("auto");
      check(
        "dual-brand console routing switches between console.paibaowork.com (zh) and console.pulseagent.io (en)",
        zhHref === new URL(CN_CONSOLE_SOCIAL_URL).href && enHref === new URL(GLOBAL_CONSOLE_SOCIAL_URL).href,
        `zh=${zhHref} en=${enHref}`,
      );
    }
    for (const width of [1440, 390]) {
      await cdp.send(
        "Emulation.setDeviceMetricsOverride",
        { width, height: 900, deviceScaleFactor: 1, mobile: false },
        pp.sessionId,
      );
      check(
        `GTM CTA is visible without horizontal overflow at ${width}px`,
        await pp.evaluate(`(() => {
          const link = document.querySelector('a[data-action="gtm-landing"]');
          if (!link) return false;
          const rect = link.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= innerWidth &&
            rect.top >= 0 && rect.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth;
        })()`),
      );
    }
    await cdp.send("Emulation.clearDeviceMetricsOverride", {}, pp.sessionId);
    check(
      "four content modes",
      (await pp.evaluate(`[...document.querySelectorAll('button[data-kind]')].map((b) => b.dataset.kind).join(",")`)) ===
        MODES.join(","),
    );
    check(
      "import URL + Word/Markdown/HTML file",
      await pp.evaluate(`Boolean(
        document.querySelector('input[data-field="import-url"]') &&
        /docx/.test(document.querySelector('input[data-field="import-file"]').accept)
      )`),
    );
    const mediaAccept = await pp.evaluate(`document.querySelector('input[data-field="media"]').accept`);
    check(
      "media input accepts image/video/audio",
      /image/.test(mediaAccept) && /video/.test(mediaAccept) && /audio/.test(mediaAccept),
      mediaAccept,
    );
    check("phone handoff entry", await pp.evaluate(`document.querySelector('[data-action="phone-upload"]') !== null`));
    check(
      "auto-publish defaults off",
      await pp.evaluate(`document.querySelector('.pp-auto input[type="checkbox"]').checked === false`),
    );
    check(
      "theme toggle in header",
      await pp.evaluate(`Boolean(document.querySelector('[data-action="theme-toggle"]')?.getAttribute("aria-label"))`),
    );

    // ---- per-mode fields ----------------------------------------------------
    const modeFields = async (kind) => {
      await pp.evaluate(`[...document.querySelectorAll('button[data-kind]')].find((b) => b.dataset.kind === "${kind}").click()`);
      await new Promise((resolve) => setTimeout(resolve, 700));
      return pp.evaluate(`(() => ({
        covers: [...document.querySelectorAll('[data-cover-drop]')].map((node) => node.dataset.coverDrop),
        format: Boolean(document.querySelector('select[data-field="format"]')),
        author: Boolean(document.querySelector('input[data-field="author"]')),
        summary: Boolean(document.querySelector('textarea[data-field="description"]')),
        tags: Boolean(document.querySelector('input[data-field="tags"]')),
        schedule: Boolean(document.querySelector('input[type="datetime-local"]')),
        title: Boolean(document.querySelector('textarea[data-field="title"]')),
        body: Boolean(document.querySelector('textarea[data-field="content"]')),
      }))()`);
    };
    const dynamicFields = await modeFields("dynamic");
    const articleFields = await modeFields("article");
    const videoFields = await modeFields("video");

    // cover captured from a real video frame
    await cdp.send("Page.bringToFront", {}, pp.sessionId);
    await pp.evaluate(`(() => {
      const bytes = Uint8Array.from(atob("AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAANWbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAABLAAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAoB0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAABLAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAUAAAAC0AAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAASwAAAAAAABAAAAAAH4bWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAoAAAAMABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABo21pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAWNzdGJsAAAAu3N0c2QAAAAAAAAAAQAAAKthdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAUAAtABIAAAASAAAAAAAAAABFUxhdmM2Mi4yOC4xMDIgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAAMWF2Y0MBQsAL/+EAGWdCwAvZAUGfnwEQAAADABAAAAMBQPFCpIABAAVoy4PLIAAAABBwYXNwAAAAAQAAAAEAAAAUYnRydAAAAAAAAB16AAAAAAAAABhzdHRzAAAAAAAAAAEAAAAMAAAEAAAAABRzdHNzAAAAAAAAAAEAAAABAAAAHHN0c2MAAAAAAAAAAQAAAAEAAAAMAAAAAQAAAERzdHN6AAAAAAAAAAAAAAAMAAAD8wAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAAFHN0Y28AAAAAAAAAAQAAA4YAAABidWR0YQAAAFptZXRhAAAAAAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAAAAAAAAAAAC1pbHN0AAAAJal0b28AAAAdZGF0YQAAAAEAAAAATGF2ZjYyLjEyLjEwMgAAAAhmcmVlAAAEdG1kYXQAAAJxBgX//23cRem95tlIt5Ys2CDZI+7veDI2NCAtIGNvcmUgMTY1IHIzMjIyIGIzNTYwNWEgLSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0gQ29weWxlZnQgMjAwMy0yMDI1IC0gaHR0cDovL3d3dy52aWRlb2xhbi5vcmcveDI2NC5odG1sIC0gb3B0aW9uczogY2FiYWM9MCByZWY9MyBkZWJsb2NrPTE6MDowIGFuYWx5c2U9MHgxOjB4MTExIG1lPWhleCBzdWJtZT03IHBzeT0xIHBzeV9yZD0xLjAwOjAuMDAgbWl4ZWRfcmVmPTEgbWVfcmFuZ2U9MTYgY2hyb21hX21lPTEgdHJlbGxpcz0xIDh4OGRjdD0wIGNxbT0wIGRlYWR6b25lPTIxLDExIGZhc3RfcHNraXA9MSBjaHJvbWFfcXBfb2Zmc2V0PS0yIHRocmVhZHM9NiBsb29rYWhlYWRfdGhyZWFkcz0xIHNsaWNlZF90aHJlYWRzPTAgbnI9MCBkZWNpbWF0ZT0xIGludGVybGFjZWQ9MCBibHVyYXlfY29tcGF0PTAgY29uc3RyYWluZWRfaW50cmE9MCBiZnJhbWVzPTAgd2VpZ2h0cD0wIGtleWludD0yNTAga2V5aW50X21pbj0xMCBzY2VuZWN1dD00MCBpbnRyYV9yZWZyZXNoPTAgcmNfbG9va2FoZWFkPTQwIHJjPWNyZiBtYnRyZWU9MSBjcmY9MjMuMCBxY29tcD0wLjYwIHFwbWluPTAgcXBtYXg9NjkgcXBzdGVwPTQgaXBfcmF0aW89MS40MCBhcT0xOjEuMDAAgAAAAXpliIQP8RigACe/HAAEaaOAAImcnJycnJycnJycnJycnJycnJycnX/jh/BWHOKAAUhAIGFAqEAEAcPAWAFSRmAYQg21FgCAIZLAEARjAFAXZgYSybaiwAIAHMlgAQAOxtbW1tfEP/2CqEBIBxYQAIocWAFBMyAIISbavLAIArEAVCzODiWDbV5YACABmKh2uuuuuuuuuuuuunrrrrp66666666666666+H/DAGCoOBAQOkUEACAMwPwBQTIgCClm2osAgCmcAVCzuDiGDbUWAAgAYy1tbW14f4/YKoQCUhAgAiNbgCpIjAMKUbavwBQF3YGEMm2r1DtdddddddddddddLS0tLS11111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111114AAAAAHQZo4H+A8YAAAAAdBmlQH+A8YAAAAB0GaYD/AeMAAAAAHQZqAP8B4wAAAAAdBmqA/wHjAAAAAB0GawD/AeMAAAAAHQZrgP8B4wAAAAAdBmwA/wHjAAAAAB0GbID/AeMAAAAAHQZtAO8B4wAAAAAdBm2A3wHjA"), (c) => c.charCodeAt(0));
      const file = new File([bytes], "e2e-cover-source.mp4", { type: "video/mp4" });
      const data = new DataTransfer();
      data.items.add(file);
      const input = document.querySelector('input[data-field="media"]');
      input.files = data.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    })()`);
    await pp.waitFor(
      `[...document.querySelectorAll(".pp-media-item span")].some((node) => node.innerText.includes("e2e-cover-source.mp4"))`,
      20_000,
    );
    await pp.waitFor(`document.querySelector(".pp-save-state")?.className.includes("pp-save-saved")`, 20_000);
    await pp.waitFor(
      `(() => { const button = document.querySelector('[data-action="cover-from-video"]'); return Boolean(button && !button.disabled); })()`,
      15_000,
    );
    await pp.evaluate(`document.querySelector('[data-action="cover-from-video"]').click()`);
    await pp.waitFor(`document.querySelector('dialog[open] video[data-cover-video]') !== null`);
    await pp.waitFor(
      `(() => { const video = document.querySelector("video[data-cover-video]"); return Boolean(video && video.readyState >= 2); })()`,
      20_000,
    );
    await pp.evaluate(`(() => {
      const video = document.querySelector("video[data-cover-video]");
      video.currentTime = 0.6;
    })()`);
    await pp.waitFor(
      `(() => { const video = document.querySelector("video[data-cover-video]"); return Boolean(video && video.readyState >= 2 && Math.abs(video.currentTime - 0.6) < 0.2); })()`,
      15_000,
    );
    await pp.evaluate(`document.querySelector('[data-action="set-horizontal-cover"]').click()`);
    await pp.waitFor(`document.querySelector('[data-cover-drop="horizontalCover"] img') !== null`, 15_000);
    const horizontalCover = await pp.evaluate(`(() => {
      const image = document.querySelector('[data-cover-drop="horizontalCover"] img');
      return { alt: image.alt, width: image.naturalWidth, height: image.naturalHeight };
    })()`);
    check(
      "cover can be captured from a real video frame",
      horizontalCover.width === 1280 && horizontalCover.height === 720 && /landscape/.test(horizontalCover.alt),
      `${horizontalCover.width}x${horizontalCover.height} ${horizontalCover.alt}`,
    );
    await pp.waitFor(
      `(() => { const button = document.querySelector('[data-action="cover-from-video"]'); return Boolean(button && !button.disabled); })()`,
      15_000,
    );
    await pp.evaluate(`document.querySelector('[data-action="cover-from-video"]').click()`);
    await pp.waitFor(`document.querySelector('dialog[open] video[data-cover-video]') !== null`);
    await pp.waitFor(
      `(() => { const video = document.querySelector("video[data-cover-video]"); return Boolean(video && video.readyState >= 2); })()`,
      20_000,
    );
    await pp.evaluate(`document.querySelector('[data-action="set-vertical-cover"]').click()`);
    await pp.waitFor(`document.querySelector('[data-cover-drop="cover"] img') !== null`, 15_000);
    const verticalCover = await pp.evaluate(`(() => {
      const image = document.querySelector('[data-cover-drop="cover"] img');
      return { alt: image.alt, width: image.naturalWidth, height: image.naturalHeight };
    })()`);
    check(
      "portrait cover is center-cropped from the frame",
      verticalCover.width === 720 && verticalCover.height === 1280 && /portrait/.test(verticalCover.alt),
      `${verticalCover.width}x${verticalCover.height} ${verticalCover.alt}`,
    );
    // designed cover: video frame + headline + style preset
    await pp.waitFor(
      `(() => { const button = document.querySelector('[data-action="cover-from-video"]'); return Boolean(button && !button.disabled); })()`,
      15_000,
    );
    await pp.evaluate(`document.querySelector('[data-action="cover-from-video"]').click()`);
    await pp.waitFor(`document.querySelector('dialog[open] video[data-cover-video]') !== null`);
    await pp.waitFor(
      `(() => { const video = document.querySelector("video[data-cover-video]"); return Boolean(video && video.readyState >= 2); })()`,
      20_000,
    );
    await pp.evaluate(`(() => {
      const input = document.querySelector('input[data-field="cover-title"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "静态住宅 IP 一次过");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    })()`);
    await new Promise((resolve) => setTimeout(resolve, 250));
    await pp.evaluate(`document.querySelector('[data-cover-style="banner"]').click()`);
    await new Promise((resolve) => setTimeout(resolve, 250));
    await pp.evaluate(`document.querySelector('[data-action="generate-horizontal-cover"]').click()`);
    await pp.waitFor(
      `(() => { const image = document.querySelector('[data-cover-drop="horizontalCover"] img'); return Boolean(image && /generated-banner-landscape/.test(image.alt)); })()`,
      20_000,
    );
    const generatedLandscape = await pp.evaluate(`(() => {
      const image = document.querySelector('[data-cover-drop="horizontalCover"] img');
      return { alt: image.alt, width: image.naturalWidth, height: image.naturalHeight };
    })()`);
    check(
      "generated cover uses the video frame with a headline",
      generatedLandscape.width === 1280 && generatedLandscape.height === 720,
      `${generatedLandscape.width}x${generatedLandscape.height} ${generatedLandscape.alt}`,
    );
    await pp.waitFor(
      `(() => { const button = document.querySelector('[data-action="cover-from-video"]'); return Boolean(button && !button.disabled); })()`,
      15_000,
    );
    await pp.evaluate(`document.querySelector('[data-action="cover-from-video"]').click()`);
    await pp.waitFor(`document.querySelector('dialog[open] video[data-cover-video]') !== null`);
    await pp.waitFor(
      `(() => { const video = document.querySelector("video[data-cover-video]"); return Boolean(video && video.readyState >= 2); })()`,
      20_000,
    );
    await pp.evaluate(`(() => {
      const input = document.querySelector('input[data-field="cover-title"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "静态住宅 IP");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    })()`);
    await new Promise((resolve) => setTimeout(resolve, 250));
    await pp.evaluate(`document.querySelector('[data-cover-style="impact"]').click()`);
    await new Promise((resolve) => setTimeout(resolve, 250));
    await pp.evaluate(`document.querySelector('[data-action="generate-vertical-cover"]').click()`);
    await pp.waitFor(
      `(() => { const image = document.querySelector('[data-cover-drop="cover"] img'); return Boolean(image && /generated-impact-portrait/.test(image.alt) && image.complete && image.naturalWidth > 0); })()`,
      20_000,
    );
    const generatedPortrait = await pp.evaluate(`(() => {
      const image = document.querySelector('[data-cover-drop="cover"] img');
      return { alt: image.alt, width: image.naturalWidth, height: image.naturalHeight };
    })()`);
    check(
      "portrait generated cover keeps 9:16",
      generatedPortrait.width === 720 && generatedPortrait.height === 1280,
      `${generatedPortrait.width}x${generatedPortrait.height} ${generatedPortrait.alt}`,
    );
    await pp.evaluate(`(() => {
      const item = [...document.querySelectorAll(".pp-media-item")].find((node) => node.innerText.includes("e2e-cover-source.mp4"));
      const remove = item ? [...item.querySelectorAll("button")].find((button) => /Remove|移除|删除/i.test(button.getAttribute("aria-label") ?? "")) : null;
      remove?.click();
      return Boolean(remove);
    })()`);
    await new Promise((resolve) => setTimeout(resolve, 500));

    const podcastFields = await modeFields("podcast");
    check("dynamic: title + body", dynamicFields.title && dynamicFields.body);
    check(
      "article: format + author + summary + cover",
      articleFields.format && articleFields.author && articleFields.summary && articleFields.covers.includes("cover"),
    );
    check(
      "video: both covers + tags + schedule",
      videoFields.covers.includes("cover") && videoFields.covers.includes("horizontalCover") && videoFields.tags && videoFields.schedule,
    );
    check(
      "podcast: title + body",
      podcastFields.title && podcastFields.body,
    );
    check("article: native schedule field", articleFields.schedule);
    check("dynamic and podcast: no schedule field", !dynamicFields.schedule && !podcastFields.schedule);

    // ---- channel catalog ----------------------------------------------------
    await pp.evaluate(`[...document.querySelectorAll('button[data-kind]')].find((b) => b.dataset.kind === "dynamic").click()`);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await pp.waitFor(`document.querySelector('[data-action="open-catalog"]') !== null`);
    await pp.evaluate(`document.querySelector('[data-action="open-catalog"]').click()`);
    await pp.waitFor(`document.querySelector('dialog[open] [data-action="select-all"]') !== null`);
    const catalog = await pp.evaluate(`(() => {
      const dialog = document.querySelector("dialog[open]");
      const links = [...dialog.querySelectorAll("[data-open-platform]")];
      return {
        clear: dialog.querySelector('[data-action="clear-selection"]') !== null,
        openLinks: links.length,
        httpsLinks: links.every((link) => link.href.startsWith("https:")),
        adapters: dialog.querySelectorAll(".pp-channel:not(.pp-directory-entry)").length,
      };
    })()`);
    check("catalog: clear-selection control", catalog.clear);
    check(
      "catalog: open-platform link on every adapter with a web page",
      catalog.openLinks >= catalog.adapters - 1 && catalog.openLinks > 0 && catalog.httpsLinks,
      `${catalog.openLinks}/${catalog.adapters}`,
    );
    await pp.evaluate(`document.querySelector('dialog[open] [data-action="select-all"]').click()`);
    await pp.waitFor(
      `(() => {
        const dialog = document.querySelector("dialog[open]");
        const adapters = dialog.querySelectorAll(".pp-channel:not(.pp-directory-entry) input[type=checkbox]");
        return adapters.length > 0 && [...adapters].every((box) => box.checked || box.disabled);
      })()`,
    );
    const selectedCount = await pp.evaluate(`(() => {
      const dialog = document.querySelector("dialog[open]");
      return [...dialog.querySelectorAll(".pp-channel:not(.pp-directory-entry) input[type=checkbox]")].filter((box) => box.checked).length;
    })()`);
    check("select all selects every matching adapter", selectedCount >= catalog.adapters - 1, `${selectedCount} selected`);
    await pp.evaluate(`document.querySelector('dialog[open] [data-action="clear-selection"]').click()`);
    await pp.waitFor(
      `[...document.querySelectorAll("dialog[open] .pp-channel:not(.pp-directory-entry) input[type=checkbox]")].every((box) => !box.checked)`,
    );
    check("clear selection empties targets", true);
    await pp.evaluate(`document.querySelector('dialog[open]').close()`);

    // configuration controls live on the channels page and the selected list
    await pp.evaluate(`document.querySelector('button[data-nav="channels"]').click()`);
    await pp.waitFor(`document.querySelectorAll(".pp-channel-actions > *:not(a)").length > 0`);
    const configCount = await pp.evaluate(
      `document.querySelectorAll(".pp-channel:not(.pp-directory-entry) .pp-channel-actions > *:not(a)").length`,
    );
    check("channels page exposes per-platform configuration", configCount > 0, `${configCount} controls`);
    await pp.evaluate(`(() => {
      const select = [...document.querySelectorAll("select")].find((node) => [...node.options].some((option) => option.value === "podcast"));
      select.value = "podcast";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    })()`);
    await new Promise((resolve) => setTimeout(resolve, 700));
    const podcastConfigs = await pp.evaluate(
      `document.querySelectorAll(".pp-channel:not(.pp-directory-entry) .pp-channel-actions > *:not(a)").length`,
    );
    check("podcast publish targets are configurable", podcastConfigs >= 7, `${podcastConfigs} controls`);
    await pp.evaluate(`document.querySelector('button[data-nav="workbench"]').click()`);
    await new Promise((resolve) => setTimeout(resolve, 400));

    // switch to article and keep two compatible channels for the review flow
    await pp.evaluate(`[...document.querySelectorAll('button[data-kind]')].find((b) => b.dataset.kind === "article").click()`);
    await new Promise((resolve) => setTimeout(resolve, 700));
    await pp.waitFor(`document.querySelector('[data-action="open-catalog"]') !== null`);
    await pp.evaluate(`document.querySelector('[data-action="open-catalog"]').click()`);
    try {
      await pp.waitFor(`document.querySelector('dialog[open]') !== null`);
    } catch (cause) {
      const state = await pp.evaluate(`({
        dialog: Boolean(document.querySelector("dialog")),
        open: document.querySelector("dialog")?.open ?? null,
        hash: location.hash,
        catalogButton: Boolean(document.querySelector('[data-action="open-catalog"]')),
        active: document.activeElement?.outerHTML.slice(0, 120),
      })`);
      throw new Error(`${cause.message} :: ${JSON.stringify(state)}`);
    }
    await pp.evaluate(`(() => {
      const boxes = [...document.querySelectorAll("dialog[open] .pp-channel:not(.pp-directory-entry) input[type=checkbox]")].filter((box) => !box.disabled);
      boxes[0].click();
      boxes[1].click();
    })()`);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await pp.evaluate(`document.querySelector('dialog[open]').close()`);
    await pp.waitFor(`document.querySelectorAll("aside.pp-channels .pp-channel-list .pp-channel").length === 2`);
    check("selected channels stay in the targets list", true);

    const recipients = await pp.evaluate(`({
      rows: document.querySelectorAll("[data-recipient]").length,
      add: Boolean(document.querySelector('.pp-recipient-add[data-action="open-catalog"]')),
      versionLabel: document.querySelector('[data-editor-view="version"]')?.innerText ?? "",
      collapsible: Boolean(document.querySelector("aside.pp-channels details.pp-channel-details")),
    })`);
    check("recipient row lists selected channels", recipients.rows === 2 && recipients.add, `${recipients.rows} recipients`);
    check(
      "edit modes name the channel explicitly",
      /Customize|单独修改/.test(recipients.versionLabel),
      recipients.versionLabel,
    );
    check("channel accounts are collapsible", recipients.collapsible);
    await pp.evaluate(`document.querySelector("[data-recipient]").click()`);
    await pp.waitFor(`document.querySelector('[data-editor-view="version"]')?.getAttribute("aria-selected") === "true"`);
    const customise = await pp.evaluate(`({
      back: Boolean(document.querySelector('[data-action="back-to-global"]')),
      heading: document.querySelector(".pp-channel-editor-head")?.innerText ?? "",
    })`);
    check(
      "customise mode offers a way back",
      customise.back && /Customizing|正在单独修改/.test(customise.heading),
      customise.heading.replace(/\n/g, " "),
    );
    await pp.evaluate(`document.querySelector('[data-action="back-to-global"]').click()`);
    await pp.waitFor(`document.querySelector('[data-editor-view="master"]')?.getAttribute("aria-selected") === "true"`);
    check("back to unified content", true);

    // article scheduling reuses the platform composer control
    await pp.evaluate(`(() => {
      const input = document.querySelector('input[data-field="scheduledPublishTime"]');
      const value = new Date(Date.now() + 86_400_000).toISOString().slice(0, 16);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return value;
    })()`);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const schedule = await pp.evaluate(`({
      value: document.querySelector('input[data-field="scheduledPublishTime"]')?.value ?? "",
      warning: document.querySelector(".pp-draft-options .pp-check-error")?.innerText ?? "",
    })`);
    check(
      "article schedule blocks channels without native scheduling",
      schedule.value.length > 0 && /scheduling|未接入/i.test(schedule.warning),
      schedule.warning,
    );
    await pp.evaluate(`(() => {
      const input = document.querySelector('input[data-field="scheduledPublishTime"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);

    // ---- theme toggle -------------------------------------------------------
    const themeBefore = await pp.evaluate(`localStorage.getItem("postpilot.theme")`);
    await pp.evaluate(`document.querySelector('[data-action="theme-toggle"]').click()`);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const themeAfter = await pp.evaluate(`localStorage.getItem("postpilot.theme")`);
    check("theme toggle changes and persists", themeBefore !== themeAfter, `${themeBefore} -> ${themeAfter}`);

    // ---- phone handoff ------------------------------------------------------
    await pp.evaluate(`document.querySelector('[data-action="phone-upload"]').click()`);
    let phoneTabs = [];
    for (let attempt = 0; attempt < 20 && phoneTabs.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      phoneTabs = (await cdp.send("Target.getTargets")).targetInfos.filter((target) => target.url.startsWith(PHONE_URL));
    }
    check("phone handoff opens the transfer page", phoneTabs.length >= 1, PHONE_URL);
    for (const tab of phoneTabs) await cdp.send("Target.closeTarget", { targetId: tab.targetId });

    // ---- media + cover ------------------------------------------------------
    const png = await pp.evaluate(`(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 12; canvas.height = 12;
      canvas.getContext("2d").fillRect(0, 0, 12, 12);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      return btoa(String.fromCharCode(...bytes));
    })()`);
    await pp.evaluate(`(() => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(png)}), (c) => c.charCodeAt(0));
      const file = new File([bytes], "e2e-media.png", { type: "image/png" });
      const data = new DataTransfer();
      data.items.add(file);
      const input = document.querySelector('input[data-field="media"]');
      input.files = data.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    })()`);
    await pp.waitFor(`document.querySelectorAll(".pp-media-item").length >= 1`);
    check("media upload stores an image", true, await pp.evaluate(`document.querySelector(".pp-media-item span").innerText`));

    await pp.evaluate(`(() => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(png)}), (c) => c.charCodeAt(0));
      const file = new File([bytes], "e2e-cover.png", { type: "image/png" });
      const data = new DataTransfer();
      data.items.add(file);
      const target = document.querySelector('[data-cover-drop="cover"]');
      target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: data }));
      target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }));
      return true;
    })()`);
    await pp.waitFor(`document.querySelector('[data-cover-drop="cover"] img') !== null`);
    check("cover accepts drag and drop", true, await pp.evaluate(`document.querySelector('[data-cover-drop="cover"] img').alt`));

    // ---- draft persistence --------------------------------------------------
    const setValue = (selector, value) =>
      pp.evaluate(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, "value").set.call(element, ${JSON.stringify(value)});
        element.dispatchEvent(new Event("input", { bubbles: true }));
        return true;
      })()`);
    await setValue('textarea[data-field="title"]', "Options parity draft");
    await setValue('textarea[data-field="content"]', "Body written by the end-to-end parity check.");
    await pp.waitFor(`document.querySelector(".pp-save-state")?.className.includes("pp-save-saved")`, 20_000);
    await pp.evaluate(`window.__ppReloadMarker = 1`);
    await cdp.send("Page.reload", { ignoreCache: true }, pp.sessionId);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await pp.waitFor(`document.querySelector('textarea[data-field="title"]') !== null`, 20_000);
    const freshBoot = await pp.evaluate(`({
      marker: window.__ppReloadMarker ?? null,
      title: document.querySelector('textarea[data-field="title"]').value,
      body: document.querySelector('textarea[data-field="content"]').value,
      channels: document.querySelectorAll("aside.pp-channels .pp-channel-list .pp-channel").length,
    })`);
    check(
      "fresh boot opens a blank draft",
      freshBoot.marker === null && freshBoot.title === "" && freshBoot.body === "" && freshBoot.channels === 0,
      `${freshBoot.title || "(empty)"} / ${freshBoot.channels} channels`,
    );
    await pp.evaluate(`document.querySelector('button[data-nav="drafts"]').click()`);
    await pp.waitFor(
      `[...document.querySelectorAll(".pp-draft-row")].some((row) => row.innerText.includes("Options parity draft"))`,
      15_000,
    );
    await pp.evaluate(`(() => {
      const row = [...document.querySelectorAll(".pp-draft-row")].find((item) => item.innerText.includes("Options parity draft"));
      const button = row ? [...row.querySelectorAll("button")].find((node) => /继续|Continue/.test(node.innerText)) : null;
      button?.click();
      return Boolean(button);
    })()`);
    await pp.waitFor(`document.querySelector('textarea[data-field="title"]')?.value === "Options parity draft"`, 15_000);
    const restored = await pp.evaluate(`({
      title: document.querySelector('textarea[data-field="title"]').value,
      body: document.querySelector('textarea[data-field="content"]').value,
      channels: document.querySelectorAll("aside.pp-channels .pp-channel-list .pp-channel").length,
      media: document.querySelectorAll(".pp-media-item").length,
      theme: localStorage.getItem("postpilot.theme"),
    })`);
    check("saved draft can be reopened from local drafts", restored.title === "Options parity draft" && restored.body.length > 10);
    check("selected channels survive in the saved draft", restored.channels === 2, `${restored.channels} channels`);
    check("media survives in the saved draft", restored.media >= 1, `${restored.media} files`);
    check("theme survives reload", restored.theme === themeAfter);

    // ---- PRD P0: AI variants, per-channel edits and outage fallback ---------
    const selectedKeys = await pp.evaluate(
      `[...document.querySelectorAll("[data-recipient]")].map((node) => node.dataset.recipient)`,
    );
    await pp.evaluate(`(() => {
      document.querySelector(".pp-adapt-details").open = true;
      document.querySelector('[data-action="ai-adapt"]').click();
    })()`);
    await pp.waitFor(`document.querySelector('[data-editor-view="version"]')?.getAttribute("aria-selected") === "true"`);
    await pp.waitFor(`document.querySelector('textarea[data-field="title"]')?.value === "AI title 1"`);
    const aiRows = [];
    for (const [index, key] of selectedKeys.entries()) {
      await pp.evaluate(`document.querySelector('[data-recipient="${key}"]').click()`);
      await pp.waitFor(`document.querySelector('[data-recipient="${key}"]').getAttribute("aria-pressed") === "true"`);
      aiRows.push(
        await pp.evaluate(`({
          key: ${JSON.stringify(key)},
          title: document.querySelector('textarea[data-field="title"]').value,
          body: document.querySelector('textarea[data-field="content"]').value,
        })`),
      );
      check(`AI adaptation creates an independent version for ${key}`, aiRows.at(-1).title === `AI title ${index + 1}` && aiRows.at(-1).body.includes(key));
    }
    check("AI adaptation covers every selected channel", aiRows.length === 2 && new Set(aiRows.map((row) => row.body)).size === 2);
    await pp.evaluate(`document.querySelector('[data-recipient="${selectedKeys[0]}"]').click()`);
    await setValue('textarea[data-field="title"]', "Manual platform edit");
    await pp.waitFor(`document.querySelector(".pp-save-state")?.className.includes("pp-save-saved")`, 20_000);
    await pp.evaluate(`document.querySelector('[data-recipient="${selectedKeys[1]}"]').click()`);
    check(
      "editing one channel does not overwrite another",
      await pp.evaluate(`document.querySelector('textarea[data-field="title"]').value === "AI title 2"`),
    );

    failAi = true;
    await pp.evaluate(`document.querySelector('[data-action="ai-adapt"]').click()`);
    await pp.waitFor(
      `[...document.querySelectorAll(".pp-notice")].some((node) => /AI|规则|rule/i.test(node.innerText) && /unavailable|不可用|规则|rule/i.test(node.innerText))`,
      15_000,
    );
    check(
      "AI outage falls back to the original content through rules",
      await pp.evaluate(`document.querySelector('textarea[data-field="title"]').value === "Options parity draft" && document.querySelector('textarea[data-field="content"]').value === "Body written by the end-to-end parity check."`),
    );
    await pp.evaluate(`document.querySelector('[data-editor-view="master"]').click()`);

    await pp.evaluate(`window.scrollTo(0, 0)`);
    await pp.waitFor(`document.querySelector(".pp-quick-actions") !== null`, 5000);
    check(
      "quick actions stay reachable when the footer is off-screen",
      await pp.evaluate(`document.querySelectorAll(".pp-quick-actions button").length === 2`),
    );

    // ---- review dialog ------------------------------------------------------
    await pp.evaluate(`document.querySelector('[data-action="check-draft"]').click()`);
    await pp.waitFor(`document.querySelectorAll("[data-check-channel]").length === 2`);
    const chip = await pp.evaluate(`(() => {
      const button = document.querySelector("[data-check-channel]");
      const key = button.dataset.checkChannel;
      button.click();
      return key;
    })()`);
    await pp.waitFor(`document.querySelector("[data-check-for]") !== null`);
    const nativeCheck = await pp.evaluate(`(() => ({
      for: document.querySelector("[data-check-for]").dataset.checkFor,
      heading: document.querySelector(".pp-channel-check-head").innerText,
      counters: document.querySelectorAll(".pp-limit").length,
      counterText: [...document.querySelectorAll(".pp-limit")].map((node) => node.innerText),
      chips: document.querySelectorAll("[data-check-channel]").length,
      pillDots: document.querySelectorAll(".pp-recipient .pp-dot").length,
    }))()`);
    check("check result renders inside the channel editor", nativeCheck.for === chip, nativeCheck.heading.replace(/\n/g, " "));
    check("recipient chips carry check status", nativeCheck.pillDots === 2, `${nativeCheck.pillDots} dots`);
    check(
      "channel limits render as native counters",
      nativeCheck.counters >= 2 && nativeCheck.counterText.every((text) => /^\d+(\/\d+)?$/.test(text)),
      nativeCheck.counterText.join(" "),
    );
    check("check summary uses compact channel chips", nativeCheck.chips === 2);
    await pp.evaluate(`document.querySelector('[data-action="review-delivery"]').click()`);
    await pp.waitFor(`document.querySelector("dialog[open]") !== null`);
    const review = await pp.evaluate(`(() => {
      const dialog = document.querySelector("dialog[open]");
      return {
        channels: dialog.querySelectorAll(".pp-channel-list .pp-channel").length,
        manual: /automatic|manual|自动|手动/i.test(dialog.innerText),
      };
    })()`);
    check("review dialog lists the selected channels", review.channels === 2, `${review.channels} channels`);
    check("review dialog keeps manual publishing explicit", review.manual);
    const targetsBefore = (await cdp.send("Target.getTargets")).targetInfos.length;
    await pp.evaluate(`document.querySelector('dialog[open] [data-action="cancel-delivery"]').click()`);
    await new Promise((resolve) => setTimeout(resolve, 700));
    const targetsAfter = (await cdp.send("Target.getTargets")).targetInfos.length;
    check("cancelling review opens no platform tabs", targetsAfter <= targetsBefore, `${targetsBefore} -> ${targetsAfter}`);

    // ---- help, contact, version --------------------------------------------
    await pp.evaluate(`document.querySelector('button[data-nav="settings"]').click()`);
    await pp.waitFor(`document.querySelectorAll(".pp-help details").length === 4`);
    const help = await pp.evaluate(`(() => ({
      faqs: document.querySelectorAll(".pp-help details").length,
      hasSessionFaq: Boolean(document.querySelector('.pp-help details[data-faq="wsHelpSession"]')),
      version: document.querySelector('[data-about="version"]').innerText,
      contact: document.querySelector('[data-action="contact"]')?.href,
    }))()`);
    check("help answers the four reference and session persistence questions", help.faqs === 4 && help.hasSessionFaq);
    check(
      "contact entry points to first-party console help (zero MultiPost-Extension leak)",
      /^https:\/\/console\.(paibaowork\.com|pulseagent\.io)\/help/.test(help.contact ?? "") &&
        !(help.contact ?? "").includes("MultiPost-Extension"),
      help.contact,
    );
    const manifestVersion = await pp.evaluate(`chrome.runtime.getManifest().version`);
    check("version matches the manifest (1.1.4)", manifestVersion === "1.1.4" && help.version.includes(manifestVersion), `${manifestVersion} / ${help.version}`);
    await pp.evaluate(`document.querySelector(".pp-help details summary").click()`);
    await new Promise((resolve) => setTimeout(resolve, 300));
    check(
      "help answers expand with text",
      await pp.evaluate(
        `document.querySelector(".pp-help details").open && document.querySelector(".pp-help details p").innerText.length > 20`,
      ),
    );
    check(
      "fresh start is on by default",
      await pp.evaluate(`document.querySelector('input[data-field="fresh-start"]')?.checked === true`),
    );
    check(
      "clear draft and cache action exists",
      await pp.evaluate(`document.querySelector('[data-action="clear-draft"]') !== null`),
    );

    // ---- CRUD Closure: Trusted Domains Read & Revoke in Settings ----
    await pp.evaluate(`new Promise((resolve) => {
      chrome.storage.local.set({
        trustedDomains: JSON.stringify([{ id: "td-e2e-1", domain: "demo-cms.example.com" }]),
      }, resolve);
    })`);
    await pp.evaluate(`document.querySelector('button[data-nav="agents"]').click()`);
    await pp.waitFor(`document.querySelector('[data-view="agents"]') !== null`, 5_000);
    await pp.evaluate(`document.querySelector('button[data-nav="settings"]').click()`);
    await pp.waitFor(`document.querySelector('[data-panel="trusted-domains"] [data-trusted-domain-id="td-e2e-1"]') !== null`, 5_000);
    const trustedRevokeResult = await pp.evaluate(`(async () => {
      const prevConfirm = window.confirm;
      window.confirm = () => true;
      const before = document.querySelector('[data-trusted-domain-id="td-e2e-1"]')?.innerText ?? "";
      document.querySelector('[data-action="revoke-trusted-domain"][data-domain-id="td-e2e-1"]')?.click();
      await new Promise((r) => setTimeout(r, 350));
      const hasEmpty = document.querySelector('[data-trusted-domains-empty]') !== null;
      const stillPresent = document.querySelector('[data-trusted-domain-id="td-e2e-1"]') !== null;
      window.confirm = prevConfirm;
      return { before, hasEmpty, stillPresent };
    })()`);
    check(
      "Settings trusted-domains panel lists and revokes trusted domains cleanly",
      trustedRevokeResult.before.includes("demo-cms.example.com") &&
        trustedRevokeResult.hasEmpty &&
        !trustedRevokeResult.stillPresent,
      JSON.stringify(trustedRevokeResult),
    );

    // ---- CRUD Closure: Publications Delete & Clear (protects in-flight tasks) ----
    await pp.evaluate(`new Promise((resolve, reject) => {
      const req = indexedDB.open("postpilot-drafts");
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction("publications", "readwrite");
        const store = tx.objectStore("publications");
        const now = Date.now();
        store.put({
          id: "pub-e2e-done:1",
          draftId: "pub-e2e-done",
          draftVersion: 1,
          title: "E2E Finished Delivery",
          autoPublish: false,
          commitToken: "tok-done",
          createdAt: now - 5000,
          updatedAt: now - 1000,
          targets: [{ id: "t1", platform: "DYNAMIC_ZHIHU", state: "confirmed_published", attempts: 1, updatedAt: now - 1000 }],
        });
        store.put({
          id: "pub-e2e-running:1",
          draftId: "pub-e2e-running",
          draftVersion: 1,
          title: "E2E Active Delivery",
          autoPublish: false,
          commitToken: "tok-run",
          createdAt: now,
          updatedAt: now,
          targets: [{ id: "t2", platform: "DYNAMIC_ZHIHU", state: "running", attempts: 1, updatedAt: now }],
        });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      };
    })`);
    await pp.evaluate(`document.querySelector('button[data-nav="progress"]').click()`);
    await pp.waitFor(`document.querySelector('[data-publication-id="pub-e2e-done:1"]') !== null`, 5_000);
    const pubDeleteResult = await pp.evaluate(`(async () => {
      const prevConfirm = window.confirm;
      window.confirm = () => true;
      const doneCard = document.querySelector('[data-publication-id="pub-e2e-done:1"]');
      const runCard = document.querySelector('[data-publication-id="pub-e2e-running:1"]');
      const hasClearBtn = document.querySelector('[data-action="clear-publications"]') !== null;
      const doneHasDelete = Boolean(doneCard?.querySelector('[data-action="delete-publication"]'));
      const runHasDelete = Boolean(runCard?.querySelector('[data-action="delete-publication"]'));
      doneCard?.querySelector('[data-action="delete-publication"]')?.click();
      await new Promise((r) => setTimeout(r, 350));
      const doneAfter = document.querySelector('[data-publication-id="pub-e2e-done:1"]') !== null;
      const runAfter = document.querySelector('[data-publication-id="pub-e2e-running:1"]') !== null;
      window.confirm = prevConfirm;
      await new Promise((resolve) => {
        const req = indexedDB.open("postpilot-drafts");
        req.onsuccess = () => {
          const tx = req.result.transaction("publications", "readwrite");
          tx.objectStore("publications").delete("pub-e2e-running:1");
          tx.oncomplete = () => resolve(true);
        };
      });
      return { hasClearBtn, doneHasDelete, runHasDelete, doneAfter, runAfter };
    })()`);
    check(
      "Publications view deletes finished delivery records while protecting running tasks",
      pubDeleteResult.hasClearBtn &&
        pubDeleteResult.doneHasDelete &&
        !pubDeleteResult.runHasDelete &&
        !pubDeleteResult.doneAfter &&
        pubDeleteResult.runAfter,
      JSON.stringify(pubDeleteResult),
    );

    const unexpectedConsoleErrors = consoleErrors.filter(
      (error) => !(error.includes("status of 503") && error.includes(`${aiBase}/chat/completions`)),
    );
    check("no console errors on the options page", unexpectedConsoleErrors.length === 0, unexpectedConsoleErrors.slice(0, 3).join(" | "));

    // ---- reference comparison ----------------------------------------------
    if (!reference) {
      console.log("\nSKIP  reference extension not found; set REF_EXT_DIR to compare side by side.");
    } else {
      const ref = await attachPage(`chrome-extension://${REF_ID}/options.html`, "reference");
      await ref.waitFor(`document.querySelector('[role="tablist"]') !== null`, 20_000);
      const referenceTabs = await ref.evaluate(`[...document.querySelectorAll('[role="tab"]')].map((tab) => tab.innerText.trim())`);
      check("reference exposes four content tabs", referenceTabs.length === 4, referenceTabs.join(","));
      const refPanels = [];
      for (let index = 0; index < 4; index += 1) {
        await ref.clickAt('[role="tab"]', index);
        refPanels.push(
          await ref.evaluate(`(() => {
            const panel = document.querySelector('[role="tabpanel"][data-state="active"]');
            const inputs = [...panel.querySelectorAll("input,textarea")].map((element) => ({
              type: element.type, placeholder: element.placeholder ?? "",
            }));
            const buttons = [...panel.querySelectorAll("button")]
              .map((button) => (button.innerText || button.getAttribute("aria-label") || "").trim())
              .filter(Boolean);
            return {
              inputs,
              buttons,
              fileInputs: inputs.filter((input) => input.type === "file").length,
              openLinks: panel.querySelectorAll('a[target="_blank"]').length,
              selectAll: panel.querySelector('[id^="select-all-"]') !== null,
              configure: (panel.innerText.match(/配置/g) ?? []).length,
            };
          })()`),
        );
      }
      const [refDynamic, refArticle, refVideo, refPodcast] = refPanels;
      check(
        "reference: image + video upload in dynamic",
        refDynamic.buttons.includes("Upload image") && refDynamic.buttons.includes("Upload video"),
      );
      check("reference: article import + cover + copy", refArticle.fileInputs >= 2 && refArticle.buttons.includes("复制内容"));
      check(
        "reference: video covers + tags + schedule",
        refVideo.fileInputs >= 3 &&
          refVideo.inputs.some((input) => /定时发布/.test(input.placeholder)) &&
          refVideo.inputs.some((input) => /标签/.test(input.placeholder)),
      );
      check("reference: podcast per-platform configuration", refPodcast.configure >= 7, `${refPodcast.configure} rows`);
      check(
        "reference: select-all in every mode",
        refPanels.every((panel) => panel.selectAll),
      );
      check(
        "reference: open links in dynamic/article/video",
        refDynamic.openLinks > 0 && refArticle.openLinks > 0 && refVideo.openLinks > 0,
      );

      const ppSurface = async (kind) => {
        await pp.evaluate(`document.querySelector('button[data-nav="channels"]').click()`);
        await new Promise((resolve) => setTimeout(resolve, 400));
        await pp.evaluate(`(() => {
          const select = [...document.querySelectorAll("select")].find((node) => [...node.options].some((option) => option.value === "${kind}"));
          select.value = "${kind}";
          select.dispatchEvent(new Event("change", { bubbles: true }));
          return true;
        })()`);
        await new Promise((resolve) => setTimeout(resolve, 700));
        return pp.evaluate(`(() => ({
          selectAll: document.querySelector('[data-action="select-all"]') !== null,
          openLinks: document.querySelectorAll("[data-open-platform]").length,
          configure: document.querySelectorAll(".pp-channel:not(.pp-directory-entry) .pp-channel-actions > *:not(a)").length,
        }))()`);
      };
      const surfaces = {};
      for (const kind of MODES) surfaces[kind] = await ppSurface(kind);
      check(
        "postpilot keeps select-all in every mode",
        Object.values(surfaces).every((surface) => surface.selectAll),
      );
      check(
        "postpilot keeps an open-platform link in every mode",
        Object.values(surfaces).every((surface) => surface.openLinks > 0),
        Object.entries(surfaces)
          .map(([kind, surface]) => `${kind}:${surface.openLinks}`)
          .join(" "),
      );
      check(
        "postpilot configures at least as many podcast targets",
        surfaces.podcast.configure >= refPodcast.configure,
        `${surfaces.podcast.configure} vs ${refPodcast.configure}`,
      );
    }
    // ---- clear draft and cache ---------------------------------------------
    await pp.evaluate(`document.querySelector('button[data-nav="settings"]').click()`);
    await pp.waitFor(`document.querySelector('[data-action="clear-draft"]') !== null`);
    await pp.evaluate(`document.querySelector('[data-action="clear-draft"]').click()`);
    await new Promise((resolve) => setTimeout(resolve, 2200));
    await pp.waitFor(`document.querySelector('[data-workspace="postpilot"]') !== null`, 20_000);
    await pp.evaluate(`document.querySelector('button[data-nav="workbench"]').click()`);
    await pp.waitFor(`document.querySelector('textarea[data-field="title"]') !== null`, 20_000);
    const cleared = await pp.evaluate(`({
      title: document.querySelector('textarea[data-field="title"]').value,
      channels: document.querySelectorAll("aside.pp-channels .pp-channel-list .pp-channel").length,
    })`);
    check("clear draft returns to a blank page", cleared.title === "" && cleared.channels === 0);
    await pp.evaluate(`document.querySelector('button[data-nav="drafts"]').click()`);
    await new Promise((resolve) => setTimeout(resolve, 700));
    check(
      "cleared draft is removed from local drafts",
      await pp.evaluate(`![...document.querySelectorAll(".pp-draft-row")].some((row) => row.innerText.includes("Options parity draft"))`),
    );
    await pp.evaluate(`document.querySelector('button[data-nav="workbench"]').click()`);
    await pp.waitFor(`document.querySelector('[data-action="new-blank-draft"]') !== null`, 10_000);
    await pp.evaluate(`document.querySelector('[data-action="new-blank-draft"]').click()`);
    await new Promise((resolve) => setTimeout(resolve, 500));
    check(
      "new blank draft action starts empty",
      await pp.evaluate(`document.querySelector('textarea[data-field="title"]').value === "" && document.querySelectorAll("[data-recipient]").length === 0`),
    );

    // ---- Console <-> PostPilot MULTIPOST_EXTENSION_STAGE_DRAFT handoff ----
    const stageResp = await pp.evaluate(`new Promise((resolve) => {
      chrome.runtime.sendMessage(
        {
          action: "MULTIPOST_EXTENSION_STAGE_DRAFT",
          data: {
            title: "Console Handoff Verification Draft",
            content: "Draft staged from dual-brand MarTech Console.",
            firstComment: "GitHub 开源免费体验：https://github.com/muyanaicode/postpilot",
            contentType: "dynamic",
            openWorkspace: false,
          },
        },
        resolve,
      );
    })`);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const stagedState = await pp.evaluate(`({
      title: document.querySelector('textarea[data-field="title"]')?.value ?? "",
      firstComment: document.querySelector('textarea[data-field="firstComment"]')?.value ?? "",
      autoPublish: document.querySelector('.pp-auto input[type="checkbox"]')?.checked ?? true,
    })`);
    check(
      "MULTIPOST_EXTENSION_STAGE_DRAFT loads staged Console draft into workbench with auto-publish off",
      Boolean(stageResp?.ok && stageResp?.draftId) &&
        stagedState.title === "Console Handoff Verification Draft" &&
        stagedState.firstComment === "GitHub 开源免费体验：https://github.com/muyanaicode/postpilot" &&
        stagedState.autoPublish === false,
      JSON.stringify({ stageResp, stagedState }),
    );

    // ---- Connected Platforms & Multi-Account Matrix UI verification ----
    await pp.evaluate(`new Promise((resolve) => {
      chrome.storage.local.set({
        "postpilot.connected_accounts.v1": {
          revision: 3,
          updatedAt: Date.now(),
          profiles: [
            { profileId: "profile-default", profileLabel: "默认空间", online: true, isDefault: true },
            { profileId: "slot-2", profileLabel: "矩阵二号", online: true, isDefault: false },
          ],
          records: [
            {
              id: "bilibili:profile-default:1001",
              accountKey: "bilibili",
              providerAccountId: "1001",
              username: "沐言AI主号",
              profileUrl: "https://space.bilibili.com/1001",
              source: "browser_profile",
              profileId: "profile-default",
              profileLabel: "默认空间",
              state: "connected",
              isDefaultForPlatform: true,
              lastVerifiedAt: Date.now(),
              stats: { publishedCount: 4, queuedCount: 1 },
            },
            {
              id: "bilibili:slot-2:2002",
              accountKey: "bilibili",
              providerAccountId: "2002",
              username: "大勇出海号",
              profileUrl: "https://space.bilibili.com/2002",
              source: "browser_profile",
              profileId: "slot-2",
              profileLabel: "矩阵二号",
              state: "standby",
              isDefaultForPlatform: false,
              lastVerifiedAt: Date.now(),
              stats: { publishedCount: 2, queuedCount: 0 },
            },
          ],
          connectedPlatforms: [
            {
              accountKey: "bilibili",
              platformNameZh: "哔哩哔哩",
              platformNameEn: "Bilibili",
              homeUrl: "https://member.bilibili.com/platform/home",
              iconPlatformId: "VIDEO_BILIBILI",
              accounts: [
                {
                  id: "bilibili:profile-default:1001",
                  accountKey: "bilibili",
                  providerAccountId: "1001",
                  username: "沐言AI主号",
                  profileUrl: "https://space.bilibili.com/1001",
                  source: "browser_profile",
                  profileId: "profile-default",
                  profileLabel: "默认空间",
                  state: "connected",
                  isDefaultForPlatform: true,
                  lastVerifiedAt: Date.now(),
                  stats: { publishedCount: 4, queuedCount: 1 },
                },
                {
                  id: "bilibili:slot-2:2002",
                  accountKey: "bilibili",
                  providerAccountId: "2002",
                  username: "大勇出海号",
                  profileUrl: "https://space.bilibili.com/2002",
                  source: "browser_profile",
                  profileId: "slot-2",
                  profileLabel: "矩阵二号",
                  state: "standby",
                  isDefaultForPlatform: false,
                  lastVerifiedAt: Date.now(),
                  stats: { publishedCount: 2, queuedCount: 0 },
                },
              ],
            },
          ],
        },
      }, resolve);
    })`);
    await pp.evaluate(`document.querySelector('button[data-nav="agents"]').click()`);
    await pp.waitFor(`document.querySelector('[data-panel="connected-accounts-matrix"]') !== null`, 10_000);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const matrixState = await pp.evaluate(`(() => {
      const panel = document.querySelector('[data-panel="connected-accounts-matrix"]');
      const summary = panel?.querySelector('[data-connected-accounts-summary]')?.textContent?.trim() ?? "";
      const biliRow = panel?.querySelector('[data-connected-platform="bilibili"]');
      const chips = biliRow ? [...biliRow.querySelectorAll('[data-connected-account]')].map((el) => el.textContent?.trim() ?? "") : [];
      return {
        hasPanel: Boolean(panel),
        summary,
        chipCount: chips.length,
        hasMain: chips.some((c) => c.includes("沐言AI主号")),
        hasSecond: chips.some((c) => c.includes("大勇出海号")),
        hasAddBtn: Boolean(biliRow?.querySelector('[data-action="add-platform-account"]')),
      };
    })()`);
    check(
      "Agent Hub connected-accounts-matrix displays connected platform followed by multiple account names and add-account CTA",
      matrixState.hasPanel &&
        matrixState.chipCount === 2 &&
        matrixState.hasMain &&
        matrixState.hasSecond &&
        matrixState.hasAddBtn,
      JSON.stringify(matrixState),
    );
    await pp.evaluate(`document.querySelector('[data-action="open-add-account-dialog"]').click()`);
    await pp.waitFor(`document.querySelector('dialog[data-dialog="add-connected-account"][open]') !== null`, 5_000);
    const addDialogOk = await pp.evaluate(`(() => {
      const dlg = document.querySelector('dialog[data-dialog="add-connected-account"][open]');
      const ok = Boolean(dlg && dlg.querySelector('[data-field="add-account-platform"]') && dlg.querySelector('[data-action="confirm-open-account-profile"]'));
      dlg?.close();
      return ok;
    })()`);
    check("add-connected-account native modal dialog opens cleanly", addDialogOk);

    const accountCrudUi = await pp.evaluate(`(async () => {
      const biliRow = document.querySelector('[data-connected-platform="bilibili"]');
      const hasDefaultBadge = Boolean(biliRow?.querySelector('[data-account-default-badge]'));
      const hasSetDefaultBtn = Boolean(biliRow?.querySelector('[data-action="set-default-account"]'));
      const renameBtn = biliRow?.querySelector('[data-action="rename-account-space"]');
      renameBtn?.click();
      await new Promise((r) => setTimeout(r, 150));
      const dlg = document.querySelector('dialog[data-dialog="rename-profile-space"][open]');
      const noRole = dlg ? !dlg.hasAttribute("role") && !dlg.hasAttribute("aria-modal") : false;
      const hasInput = Boolean(dlg?.querySelector('[data-field="rename-profile-label"]'));
      dlg?.close();
      return { hasDefaultBadge, hasSetDefaultBtn, hasRenameBtn: Boolean(renameBtn), opened: Boolean(dlg), noRole, hasInput };
    })()`);
    check(
      "Multi-account matrix exposes default-account switcher and native rename-profile-space modal without ARIA anti-patterns",
      accountCrudUi.hasDefaultBadge &&
        accountCrudUi.hasSetDefaultBtn &&
        accountCrudUi.hasRenameBtn &&
        accountCrudUi.opened &&
        accountCrudUi.noRole &&
        accountCrudUi.hasInput,
      JSON.stringify(accountCrudUi),
    );

    await pp.evaluate(`document.querySelector('button[data-nav="channels"]').click()`);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const channelMulti = await pp.evaluate(`(() => {
      const text = document.querySelector('[data-channel-connected-accounts="DYNAMIC_BILIBILI"]')?.textContent ?? "";
      const toggles = document.querySelectorAll('[data-channel-account-option^="bilibili:"]').length;
      return { text, toggles };
    })()`);
    check(
      "Channels view shows connected account names after platform and renders multi-account checkboxes",
      channelMulti.text.includes("沐言AI主号") && channelMulti.toggles >= 2,
      JSON.stringify(channelMulti),
    );

    // ---- UX Overhaul Verification (Checks #84-#87): pinned rail, channel dedup, filter reset, 4-viewport responsive ----
    const channelDedup = await pp.evaluate(`(() => {
      const cards = [...document.querySelectorAll('.pp-catalog-grid .pp-channel:not(.pp-directory-entry)')];
      const titles = cards.map((el) => (el.getAttribute('data-platform-title') || '').trim().toLowerCase()).filter(Boolean);
      const uniqueTitles = new Set(titles);
      const biliCard = document.querySelector('[data-platform-card="DYNAMIC_BILIBILI"]');
      const biliFormats = (biliCard?.querySelector('[data-platform-formats]')?.getAttribute('data-platform-formats') || '')
        .split(',')
        .filter(Boolean);
      const crumbText = document.querySelector('.pp-crumb')?.textContent?.trim() ?? '';
      return {
        cardCount: cards.length,
        uniqueCount: uniqueTitles.size,
        duplicates: titles.length - uniqueTitles.size,
        biliFormats,
        crumbHasUntitled: /无标题|untitled/i.test(crumbText),
      };
    })()`);
    check(
      "Channels matrix deduplicates platforms when showing all formats and displays format capability badges",
      channelDedup.cardCount > 0 &&
        channelDedup.duplicates === 0 &&
        channelDedup.biliFormats.length >= 2 &&
        !channelDedup.crumbHasUntitled,
      JSON.stringify(channelDedup),
    );

    await setValue('.pp-dialog-tools input[type="search"]', "__no_such_channel_xyz__");
    await pp.waitFor(`document.querySelector('[data-action="clear-channel-filters"]') !== null`, 5_000);
    await pp.evaluate(`document.querySelector('[data-action="clear-channel-filters"]').click()`);
    await pp.waitFor(`document.querySelectorAll('.pp-catalog-grid .pp-channel:not(.pp-directory-entry)').length > 10`, 5_000);
    const filterResetOk = await pp.evaluate(
      `document.querySelector('.pp-dialog-tools input[type="search"]').value === "" && document.querySelectorAll('.pp-catalog-grid .pp-channel:not(.pp-directory-entry)').length > 10`,
    );
    check("Channels empty filtered state provides 1-click filter reset recovery", filterResetOk);

    // Pinned left rail stays fixed at top=0 while right workspace scrolls vertically
    await pp.evaluate(`document.querySelector('button[data-nav="agents"]').click()`);
    await pp.waitFor(`document.querySelector('[data-view="agents"]') !== null`, 5_000);
    await pp.evaluate(`window.scrollTo(0, 600)`);
    await new Promise((resolve) => setTimeout(resolve, 250));
    const pinnedRail = await pp.evaluate(`(() => {
      const rail = document.querySelector('.pp-rail');
      const style = rail ? getComputedStyle(rail) : null;
      const rect = rail ? rail.getBoundingClientRect() : null;
      return {
        position: style?.position ?? "",
        scrollY: window.scrollY,
        railTop: rect ? Math.round(rect.top) : -999,
      };
    })()`);
    check(
      "Left navigation rail stays sticky at top=0 while scrolling the right workspace",
      pinnedRail.position === "sticky" && pinnedRail.scrollY > 100 && Math.abs(pinnedRail.railTop) <= 2,
      JSON.stringify(pinnedRail),
    );

    // Four-viewport zero horizontal overflow sweep across primary views
    const viewports = [
      { width: 1440, height: 900 },
      { width: 1280, height: 800 },
      { width: 768, height: 1024 },
      { width: 375, height: 812 },
    ];
    const overflowViolations = [];
    for (const vp of viewports) {
      await cdp.send(
        "Emulation.setDeviceMetricsOverride",
        { width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: vp.width <= 480 },
        pp.sessionId,
      );
      for (const navId of ["agents", "channels", "workbench", "settings"]) {
        await pp.evaluate(`document.querySelector('button[data-nav="${navId}"]').click()`);
        await new Promise((resolve) => setTimeout(resolve, 220));
        const metrics = await pp.evaluate(`({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        })`);
        if (metrics.scrollWidth > metrics.innerWidth + 1) {
          overflowViolations.push(`${vp.width}x${vp.height}:${navId}(${metrics.scrollWidth}>${metrics.innerWidth})`);
        }
      }
    }
    await cdp.send("Emulation.clearDeviceMetricsOverride", {}, pp.sessionId);
    check(
      "Four viewports (1440/1280/768/375) keep zero horizontal overflow across agents, channels, workbench, and settings",
      overflowViolations.length === 0,
      overflowViolations.join(", ") || "0 overflows",
    );

  } finally {
    cdp.close();
    child.kill("SIGKILL");
    await new Promise((resolve) => setTimeout(resolve, 800));
    await rm(userDataDir, { recursive: true, force: true });
    await new Promise((resolve) => aiMock.close(resolve));
  }

  const passed = results.length - failures;
  console.log(`\n${passed}/${results.length} checks passed.`);
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
