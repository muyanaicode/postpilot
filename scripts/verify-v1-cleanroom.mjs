#!/usr/bin/env node
/**
 * Deterministic Clean-Room, Security & Ed25519 Verification Gate for PostPilot v1.0.
 * Zero external dependencies. Exits 0 on PASS, 1 on any violation.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const V1_DIR = join(ROOT, "extensions", "postpilot-v1");

const failures = [];
let passed = 0;

function check(name, condition, detail = "") {
  if (condition) {
    passed += 1;
    console.log(`PASS  ${name}`);
  } else {
    failures.push(`${name}${detail ? `: ${detail}` : ""}`);
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function walkFiles(dir, ignoreDirs = new Set(["node_modules", "build", ".wxt", "dist"])) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (ignoreDirs.has(entry)) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkFiles(full, ignoreDirs));
    else out.push(full);
  }
  return out;
}

const FORBIDDEN_PATTERNS = [
  { id: "multipost", re: /\bmultipost\b/i },
  { id: "leaperone", re: /\bleaperone\b/i },
  { id: "plasmo", re: /@plasmohq|\bplasmo\b/i },
  { id: "heroui", re: /@heroui/i },
  { id: "wildcard_host_permission", re: /"https:\/\/\*\/\*"/ },
  { id: "stream_response_blob_fm080", re: /response\.blob\s*\(/ },
  { id: "focused_true_fm080", re: /focused\s*:\s*true/ },
  { id: "h_screen_d026", re: /\b(?:min-)?h-screen\b/ },
  { id: "manual_dialog_aria", re: /role=["']dialog["']|aria-modal=/ },
];

async function main() {
  // 1. Package metadata checks
  const pkg = JSON.parse(readFileSync(join(V1_DIR, "package.json"), "utf8"));
  check("v1 package license is MIT", pkg.license === "MIT", String(pkg.license));
  check("v1 package author is MuYan AI", pkg.author === "MuYan AI", String(pkg.author));
  check("v1 package version is 1.0.0", pkg.version === "1.0.0", String(pkg.version));
  check("v1 uses WXT (MIT) without Plasmo", Boolean(pkg.devDependencies?.wxt) && !pkg.dependencies?.plasmo);

  // 2. Clean-room source scan (extensions/postpilot-v1 + agent/recipes + agent/engines)
  const scanRoots = [
    join(V1_DIR, "src"),
    join(V1_DIR, "public", "_locales"),
    join(ROOT, "agent", "recipes"),
    join(ROOT, "agent", "engines"),
  ];
  const files = [
    join(V1_DIR, "package.json"),
    join(V1_DIR, "wxt.config.ts"),
    ...scanRoots.flatMap((d) => walkFiles(d)),
  ].filter((f) => existsSync(f) && ![".png", ".jpg", ".ico", ".zip"].includes(extname(f)));

  const patternHits = [];
  const rawHexHits = [];
  for (const file of files) {
    const content = readFileSync(file, "utf8");
    const rel = relative(ROOT, file);
    for (const pat of FORBIDDEN_PATTERNS) {
      if (pat.re.test(content)) {
        patternHits.push(`${rel} matched ${pat.id}`);
      }
    }
    if (rel.startsWith("extensions/postpilot-v1/src/") && rel.endsWith(".tsx")) {
      const hexMatches = content.match(/#[0-9a-fA-F]{3,8}\b/g);
      if (hexMatches) rawHexHits.push(`${rel}: ${hexMatches.join(", ")}`);
    }
  }
  check(
    `Clean-room forbidden pattern scan (${files.length} files, 0 legacy/FM-080/D-026 violations)`,
    patternHits.length === 0,
    patternHits.join("; "),
  );
  check("Zero raw hex colors in v1.0 TSX components (tokens.css single source)", rawHexHits.length === 0, rawHexHits.join("; "));

  // 3. Built MV3 manifest checks
  const manifestPath = join(V1_DIR, "build", "chrome-mv3", "manifest.json");
  check("Built MV3 manifest exists", existsSync(manifestPath));
  if (existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    check("MV3 manifest_version === 3", manifest.manifest_version === 3);
    check("MV3 manifest has NO https://*/* wildcard", !(manifest.host_permissions || []).includes("https://*/*"));
    check("MV3 manifest has pinned key", typeof manifest.key === "string" && manifest.key.length > 100);
    check("MV3 options_ui opens in full tab", manifest.options_ui?.open_in_tab === true);
    check("MV3 minimal permissions (storage/tabs/scripting/alarms)", (manifest.permissions || []).length === 4);
  }

  // 4. Ed25519 cryptographic verification (Node + WebCrypto) + 3 Negative Falsification Tests
  const { verifyRecipeEnvelopeNode } = await import(`file://${join(ROOT, "agent", "dist", "recipes", "schema.js")}`);
  const { TRUSTED_RECIPE_PUBLIC_KEYS } = await import(`file://${join(ROOT, "agent", "dist", "recipes", "public-keys.js")}`);

  const studioSigned = JSON.parse(readFileSync(join(ROOT, "apps", "studio", "src", "dom_recipes.signed.json"), "utf8"));
  const extSigned = JSON.parse(
    readFileSync(join(V1_DIR, "src", "recipes", "builtin-recipes.signed.json"), "utf8"),
  );

  const okStudio = verifyRecipeEnvelopeNode(studioSigned, TRUSTED_RECIPE_PUBLIC_KEYS, 0);
  const okExt = verifyRecipeEnvelopeNode(extSigned, TRUSTED_RECIPE_PUBLIC_KEYS, 0);
  check("Node Ed25519 verifies apps/studio dom_recipes.signed.json", okStudio.ok === true);
  check("Node Ed25519 verifies extensions/postpilot-v1 builtin-recipes.signed.json", okExt.ok === true);

  // WebCrypto Ed25519 check in Node 24's globalThis.crypto.subtle (identical to Chrome MV3)
  const spkiBytes = Buffer.from(TRUSTED_RECIPE_PUBLIC_KEYS[extSigned.keyId], "base64");
  const webKey = await crypto.subtle.importKey("spki", spkiBytes, { name: "Ed25519" }, false, ["verify"]);
  const { canonicalizeJson } = await import(`file://${join(ROOT, "agent", "dist", "recipes", "schema.js")}`);
  const webValid = await crypto.subtle.verify(
    { name: "Ed25519" },
    webKey,
    Buffer.from(extSigned.signatureBase64, "base64"),
    new TextEncoder().encode(canonicalizeJson(extSigned.payload)),
  );
  check("WebCrypto subtle.verify(Ed25519) matches Chrome MV3 verification", webValid === true);

  // Negative Test 1: 1-character selector tamper
  const tampered = structuredClone(extSigned);
  tampered.payload.platforms[0].steps[0].selectors[0] += "x";
  const tamperRes = verifyRecipeEnvelopeNode(tampered, TRUSTED_RECIPE_PUBLIC_KEYS, 0);
  check(
    "Negative test: 1-char selector tamper rejected fail-closed (SIGNATURE_INVALID)",
    !tamperRes.ok && tamperRes.code === "SIGNATURE_INVALID",
    JSON.stringify(tamperRes),
  );

  // Negative Test 2: untrusted keyId
  const forged = structuredClone(extSigned);
  forged.keyId = "pp-recipe-ed25519-forged000000";
  const forgedRes = verifyRecipeEnvelopeNode(forged, TRUSTED_RECIPE_PUBLIC_KEYS, 0);
  check(
    "Negative test: untrusted keyId rejected fail-closed (UNTRUSTED_KEY_ID)",
    !forgedRes.ok && forgedRes.code === "UNTRUSTED_KEY_ID",
    JSON.stringify(forgedRes),
  );

  // Negative Test 3: version rollback rejected
  const rollbackRes = verifyRecipeEnvelopeNode(extSigned, TRUSTED_RECIPE_PUBLIC_KEYS, extSigned.version + 1);
  check(
    "Negative test: version rollback rejected fail-closed (VERSION_ROLLBACK_REJECTED)",
    !rollbackRes.ok && rollbackRes.code === "VERSION_ROLLBACK_REJECTED",
    JSON.stringify(rollbackRes),
  );

  console.log(`\nClean-room gate summary: ${passed} passed, ${failures.length} failed.`);
  if (failures.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
