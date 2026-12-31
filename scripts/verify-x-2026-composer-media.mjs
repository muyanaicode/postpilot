// Regression test for X 2026 composer media attachment, pending-upload guard,
// exact Post button matching, and status-toast confirmation inside DynamicX.
// Run: node scripts/verify-x-2026-composer-media.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const repoRoot = path.resolve(import.meta.dirname, "..");
const srcPath = path.join(repoRoot, "src/sync/dynamic/x.ts");
const src = fs.readFileSync(srcPath, "utf8");

// 1. Invariant: chrome.scripting.executeScript({ func: DynamicX }) serializes ONLY DynamicX.
// Zero runtime imports allowed in src/sync/dynamic/x.ts.
const importLines = src.split("\n").filter((line) => /^\s*import\s+/.test(line));
assert.ok(importLines.length >= 1, "expected type-only import line");
for (const line of importLines) {
  assert.match(line, /^\s*import\s+type\s+/, `runtime import disallowed in serialized DynamicX: ${line}`);
}

// 2. Static checks for X 2026 DOM selectors & guards
assert.match(src, /video\[src\^="blob:"\],\s*img\[src\^="blob:"\]/);
assert.match(src, /querySelector\("progress"\)/);
assert.doesNotMatch(src, /querySelector\('progress,\s*\[role="progressbar"\]'\)/);
assert.match(src, /Remove\\s\+\\S\+\|\(\?:移除\|删除\|刪除\|削除\|제거\)/);
assert.match(src, /发帖\|发布\|發佈\|Post/);
assert.match(src, /\[role="status"\],\s*\[role="alert"\]/);
assert.match(src, /postpilotUrl/);
assert.match(src, /hasPendingMediaUpload\(root\)/);

// 3. Extract the inline helper definitions from DynamicX and run them against mock DOM scopes.
const helperStart = src.indexOf("const countAttachedMedia =");
const helperEnd = src.indexOf("if (expectedMedia > 0) {");
assert.ok(helperStart > 0 && helperEnd > helperStart, "inline helpers not found inside DynamicX");
const helperSnippet = src
  .slice(helperStart, helperEnd)
  .replace(/:\s*Document\s*\|\s*Element\s*\|\s*null/g, "")
  .replace(/:\s*number/g, "")
  .replace(/:\s*boolean/g, "")
  .replace(/<HTMLButtonElement>/g, "");

const sandbox = vm.createContext({
  Set,
  Array,
  Math,
  RegExp,
});
vm.runInContext(`${helperSnippet}\nthis.countAttachedMedia = countAttachedMedia;\nthis.hasPendingMediaUpload = hasPendingMediaUpload;`, sandbox);

const { countAttachedMedia, hasPendingMediaUpload } = sandbox;

function makeScope({ legacy = [], blobs = [], removeBtns = [], progress = [], ariaLabels = [] }) {
  return {
    querySelectorAll(sel) {
      if (sel.includes('[data-testid="attachments"]')) return legacy;
      if (sel === 'video[src^="blob:"], img[src^="blob:"]') return blobs;
      if (sel === "button[aria-label]") {
        return removeBtns.map((label) => ({ getAttribute: (k) => (k === "aria-label" ? label : null) }));
      }
      if (sel === "[aria-label]") {
        return ariaLabels.map((label) => ({ getAttribute: (k) => (k === "aria-label" ? label : null) }));
      }
      return [];
    },
    querySelector(sel) {
      if (sel === "progress") return progress[0] ?? null;
      return null;
    },
  };
}

// Case A: Avatar-only composer (no blob, no remove button, no legacy attachment) -> 0
assert.equal(countAttachedMedia(makeScope({})), 0);
assert.equal(hasPendingMediaUpload(makeScope({})), false);

// Case B: X 2026 Chinese locale while video is uploading (blob preview + 移除 button + <progress>)
const uploadingScope = makeScope({
  blobs: [{ id: "v1" }],
  removeBtns: ["移除 pulseagent-demo-15s-1x1.mp4", "添加媒体", "更多"],
  progress: [{ tag: "PROGRESS" }],
  ariaLabels: ["pulseagent-demo-15s-1x1.mp4: 正在上传", "pulseagent-demo-15s-1x1.mp4 的预览"],
});
assert.equal(countAttachedMedia(uploadingScope), 1);
assert.equal(hasPendingMediaUpload(uploadingScope), true);

// Case C: X 2026 Chinese locale once processing completes (<progress> removed)
const readyScope = makeScope({
  blobs: [{ id: "v1" }],
  removeBtns: ["移除 pulseagent-demo-15s-1x1.mp4", "添加媒体", "编辑 pulseagent-demo-15s-1x1.mp4"],
  progress: [],
  ariaLabels: ["pulseagent-demo-15s-1x1.mp4 的预览", "移除 pulseagent-demo-15s-1x1.mp4"],
});
assert.equal(countAttachedMedia(readyScope), 1);
assert.equal(hasPendingMediaUpload(readyScope), false);

// Case D: Processing aria-label without <progress> tag still blocks premature click
const processingAriaScope = makeScope({
  blobs: [{ id: "v1" }],
  removeBtns: ["Remove demo.mp4"],
  ariaLabels: ["demo.mp4: Processing media"],
});
assert.equal(countAttachedMedia(processingAriaScope), 1);
assert.equal(hasPendingMediaUpload(processingAriaScope), true);

// Case E: Two attached images counted as 2
const twoImagesScope = makeScope({
  blobs: [{ id: "i1" }, { id: "i2" }],
  removeBtns: ["Remove image 1", "Remove image 2"],
});
assert.equal(countAttachedMedia(twoImagesScope), 2);

// Case F: Legacy [data-testid="attachments"] still counted
const legacyScope = makeScope({ legacy: [{ id: "l1" }] });
assert.equal(countAttachedMedia(legacyScope), 1);

// Case G: X 2026 character-count ring ([role="progressbar"]) does NOT block Post button
const charCounterScope = {
  querySelectorAll(sel) {
    if (sel === 'video[src^="blob:"], img[src^="blob:"]') return [{ id: "v1" }];
    if (sel === "button[aria-label]") {
      return [{ getAttribute: (k) => (k === "aria-label" ? "移除 demo.mp4" : null) }];
    }
    if (sel === "[aria-label]") {
      return [{ getAttribute: (k) => (k === "aria-label" ? "demo.mp4 的预览" : null) }];
    }
    return [];
  },
  querySelector(sel) {
    if (sel === '[role="progressbar"]') return { role: "progressbar" };
    return null;
  },
};
assert.equal(countAttachedMedia(charCounterScope), 1);
assert.equal(hasPendingMediaUpload(charCounterScope), false);

// Case H: X 2026 SVG upload ring with stroke-dashoffset > 0 blocks premature click
const svgUploadingScope = {
  querySelectorAll(sel) {
    if (sel === 'svg circle[stroke-dasharray="100"]') {
      return [{ closest: () => null, getAttribute: (k) => (k === "stroke-dashoffset" ? "44" : null) }];
    }
    return [];
  },
  querySelector() {
    return null;
  },
};
assert.equal(hasPendingMediaUpload(svgUploadingScope), true);

// Case I: X 2026 SVG upload ring at stroke-dashoffset = 0 allows click
const svgDoneScope = {
  querySelectorAll(sel) {
    if (sel === 'svg circle[stroke-dasharray="100"]') {
      return [{ closest: () => null, getAttribute: (k) => (k === "stroke-dashoffset" ? "0" : null) }];
    }
    return [];
  },
  querySelector() {
    return null;
  },
};
assert.equal(hasPendingMediaUpload(svgDoneScope), false);

// Case J: X 2026 CJK remove button without whitespace ("移除媒体") and video source[src^="blob:"]
const cjkNoSpaceScope = {
  querySelectorAll(sel) {
    if (sel === 'video source[src^="blob:"], video[poster^="blob:"]') return [{ id: "vs1" }];
    if (sel === "button[aria-label]") {
      return [{ getAttribute: (k) => (k === "aria-label" ? "移除媒体" : null) }];
    }
    return [];
  },
  querySelector() {
    return null;
  },
};
assert.equal(countAttachedMedia(cjkNoSpaceScope), 1);

console.log(JSON.stringify({ ok: true, cases: 10, invariant: "zero_runtime_imports" }));
