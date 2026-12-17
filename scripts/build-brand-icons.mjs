#!/usr/bin/env node
/**
 * build-brand-icons.mjs — PostPilot AI-Native 品牌图标单源构建器 ("Formation Wing / Prism Pilot").
 *
 * 设计规范（Anti-AI-Slop，对标 Linear / Vercel / Raycast 硅谷几何工业风）：
 *  - 数学连续曲率超椭圆（Superellipse, n=4.6），拒绝生硬 CSS 圆角与紫蓝渐变/四芒星俗套；
 *  - 深邃黑曜石海蓝（#11274B -> #071120）顶光金属底座 + 1px 镜面内高光边，明/暗工具栏均高对比；
 *  - 1->3 编队机翼字母 "P"：左侧纯白主干（1 份母稿）+ 右侧三层前掠机翼（#FFFFFF / #7CC4FF / #2B7FFF）寓意一稿多平台编队静默分发；
 *  - 双光学母版：48/128/512px 使用全细节三翼母版；16/32px 使用加粗双翼微光学母版（brand-mark-micro.svg），在 Chrome 16px 工具栏绝不发糊；
 *  - Chrome Web Store 128x128 资产严格遵守 Google 官方 96x96 居中 + 16px 透明安全留白规范。
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const requireFromStudio = createRequire(path.join(ROOT, "apps", "studio", "package.json"));
const sharp = requireFromStudio("sharp");

/** 生成数学连续曲率超椭圆 SVG 路径（n=4.6，96 采样点） */
function superellipsePath(cx, cy, r, n = 4.6, steps = 96) {
  const pts = [];
  for (let i = 0; i < steps; i += 1) {
    const t = (i / steps) * Math.PI * 2;
    const ct = Math.cos(t);
    const st = Math.sin(t);
    const x = cx + r * Math.sign(ct) * Math.abs(ct) ** (2 / n);
    const y = cy + r * Math.sign(st) * Math.abs(st) ** (2 / n);
    pts.push(`${i === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`);
  }
  return `${pts.join(" ")} Z`;
}

/** 生成全细节三翼母版 SVG（48 / 128 / 512 / Favicon / Web） */
function buildMasterSvg({ padSafe = false } = {}) {
  // padSafe=true 用于 Chrome Web Store 官方规范：128x128 画布内居中 96x96（半径 48）+ 16px 透明留白
  const rOuter = padSafe ? 47 : 58;
  const rRim = padSafe ? 46 : 56.8;
  const scale = padSafe ? 96 / 116 : 1;
  const tx = (64 * (1 - scale)).toFixed(2);
  const ty = (64 * (1 - scale)).toFixed(2);
  const sqPath = superellipsePath(64, 64, rOuter);
  const rimPath = superellipsePath(64, 64, rRim);

  const shadowDef = padSafe
    ? `<filter id="pp-cws-shadow" x="-20%" y="-15%" width="140%" height="145%">
      <feDropShadow dx="0" dy="4" stdDeviation="4" flood-color="#050B16" flood-opacity="0.34"/>
    </filter>`
    : "";
  const shadowAttr = padSafe ? ' filter="url(#pp-cws-shadow)"' : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none">
  <defs>
    <linearGradient id="pp-sq-bg" x1="64" y1="6" x2="64" y2="122" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#11274B"/>
      <stop offset="100%" stop-color="#071120"/>
    </linearGradient>
    <linearGradient id="pp-sq-rim" x1="64" y1="6" x2="64" y2="122" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.22"/>
      <stop offset="55%" stop-color="#7CC4FF" stop-opacity="0.06"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0.28"/>
    </linearGradient>
    ${shadowDef}
  </defs>
  <path d="${sqPath}" fill="url(#pp-sq-bg)"${shadowAttr}/>
  <path d="${rimPath}" stroke="url(#pp-sq-rim)" stroke-width="1.5"/>
  <g transform="translate(${tx} ${ty}) scale(${scale.toFixed(4)})">
    <rect x="33" y="28" width="15" height="72" rx="5.5" fill="#FFFFFF"/>
    <path d="M53 28 H77 C90.5 28 98.5 34.2 96.8 43.2 C95.4 50.2 88.8 52 79.5 52 H53 Z" fill="#FFFFFF"/>
    <path d="M53 57 H83.5 C91 57 93.2 63.6 88.2 69.2 C85.4 72.4 81.2 74 75.5 74 H53 Z" fill="#7CC4FF"/>
    <path d="M53 79 H70.5 C76.2 79 77.8 84.4 73.6 88.8 C71.4 91.1 68.4 92 64.5 92 H53 Z" fill="#2B7FFF"/>
  </g>
</svg>
`;
}

/** 生成 16x16 / 32x32 专属微光学母版 SVG（加粗主干 + 高对比双翼 + 8px 光学防粘连缝隙） */
function buildMicroSvg() {
  const sqPath = superellipsePath(64, 64, 59);
  const rimPath = superellipsePath(64, 64, 57.2);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none">
  <defs>
    <linearGradient id="pp-micro-bg" x1="64" y1="5" x2="64" y2="123" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#132D58"/>
      <stop offset="100%" stop-color="#071120"/>
    </linearGradient>
  </defs>
  <path d="${sqPath}" fill="url(#pp-micro-bg)"/>
  <path d="${rimPath}" stroke="#FFFFFF" stroke-opacity="0.18" stroke-width="2.4"/>
  <rect x="30" y="24" width="19" height="80" rx="6" fill="#FFFFFF"/>
  <path d="M57 24 H79 C94 24 102 32 99.5 44 C97.5 53 90 56 80 56 H57 Z" fill="#FFFFFF"/>
  <path d="M57 64 H80 C88 64 90 73 84 80.5 C80.5 84.5 76 86 70 86 H57 Z" fill="#6BC2FF"/>
</svg>
`;
}

async function renderPng(svgText, size, destPath) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  await sharp(Buffer.from(svgText, "utf8"), { density: Math.max(288, size * 4) })
    .resize(size, size, { kernel: sharp.kernel.lanczos3 })
    .png({ compressionLevel: 9, adaptiveFiltering: true })
    .toFile(destPath);
}

function writeText(destPath, content) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, content, "utf8");
}

async function main() {
  const masterSvg = buildMasterSvg({ padSafe: false });
  const microSvg = buildMicroSvg();
  const cwsSvg = buildMasterSvg({ padSafe: true });

  const extIconDir = path.join(ROOT, "extensions", "postpilot-v1", "public", "icon");
  const assetsDir = path.join(ROOT, "assets");
  const brandDir = path.join(assetsDir, "brand");
  const storeDir = path.join(ROOT, "docs", "store", "assets");
  const webPublicDir = path.join(ROOT, "apps", "web-postpilot", "public");

  writeText(path.join(extIconDir, "brand-mark.svg"), masterSvg);
  writeText(path.join(extIconDir, "brand-mark-micro.svg"), microSvg);
  writeText(path.join(brandDir, "favicon.svg"), masterSvg);
  writeText(path.join(brandDir, "mark.svg"), masterSvg);
  writeText(path.join(webPublicDir, "favicon.svg"), masterSvg);

  await renderPng(microSvg, 16, path.join(extIconDir, "16.png"));
  await renderPng(microSvg, 32, path.join(extIconDir, "32.png"));
  await renderPng(masterSvg, 48, path.join(extIconDir, "48.png"));
  await renderPng(masterSvg, 128, path.join(extIconDir, "128.png"));
  await renderPng(cwsSvg, 128, path.join(storeDir, "store-icon-128x128.png"));
  await renderPng(masterSvg, 512, path.join(brandDir, "icon.png"));
  await renderPng(masterSvg, 512, path.join(assetsDir, "icon.png"));
  await renderPng(masterSvg, 512, path.join(assetsDir, "icon.development.png"));

  const outputs = [
    "extensions/postpilot-v1/public/icon/brand-mark.svg",
    "extensions/postpilot-v1/public/icon/brand-mark-micro.svg",
    "extensions/postpilot-v1/public/icon/16.png",
    "extensions/postpilot-v1/public/icon/32.png",
    "extensions/postpilot-v1/public/icon/48.png",
    "extensions/postpilot-v1/public/icon/128.png",
    "docs/store/assets/store-icon-128x128.png",
    "assets/brand/favicon.svg",
    "assets/brand/mark.svg",
    "assets/brand/icon.png",
    "assets/icon.png",
    "assets/icon.development.png",
    "apps/web-postpilot/public/favicon.svg",
  ];
  for (const rel of outputs) {
    const stat = fs.statSync(path.join(ROOT, rel));
    console.log(`  ✅ ${rel} (${stat.size} B)`);
  }
  console.log("PostPilot AI-Native brand icons generated cleanly.");
}

main().catch((err) => {
  console.error("build-brand-icons failed:", err);
  process.exit(1);
});
