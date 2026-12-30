#!/usr/bin/env node
/**
 * Build PostPilot using the release channel flag (PLASMO_PUBLIC_BUILD_CHANNEL=release)
 * and mirror the output to a read-only release/signed-current/ directory so the main
 * Chrome profile never accidentally loads a mutable dev build.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const PROD_DIR = join(ROOT, "build", "chrome-mv3-prod");
const RELEASE_DIR = join(ROOT, "release", "signed-current");

function chmodTree(dir, modeFn) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      chmodSync(full, modeFn(true));
      chmodTree(full, modeFn);
    } else {
      chmodSync(full, modeFn(false));
    }
  }
  chmodSync(dir, modeFn(true));
}

function main() {
  const dryRun = process.argv.includes("--dry-run");
  if (dryRun) {
    console.log(
      JSON.stringify({
        ok: true,
        dryRun: true,
        buildChannel: "release",
        sourceDir: "build/chrome-mv3-prod",
        targetDir: "release/signed-current",
        readonly: true,
      }),
    );
    return;
  }

  execFileSync("pnpm", ["exec", "plasmo", "build"], {
    cwd: ROOT,
    env: { ...process.env, PLASMO_PUBLIC_BUILD_CHANNEL: "release" },
    stdio: "inherit",
  });

  const manifestPath = join(PROD_DIR, "manifest.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`Missing build output at ${manifestPath}`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

  if (existsSync(RELEASE_DIR)) {
    chmodTree(RELEASE_DIR, (isDir) => (isDir ? 0o755 : 0o644));
    rmSync(RELEASE_DIR, { recursive: true, force: true });
  }
  mkdirSync(dirname(RELEASE_DIR), { recursive: true });
  cpSync(PROD_DIR, RELEASE_DIR, { recursive: true });
  chmodTree(RELEASE_DIR, (isDir) => (isDir ? 0o555 : 0o444));

  console.log(
    JSON.stringify({
      ok: true,
      buildChannel: "release",
      version: String(manifest.version || ""),
      targetDir: "release/signed-current",
      readonly: true,
    }),
  );
}

main();
