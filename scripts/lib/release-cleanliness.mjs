/**
 * Shared release build-input cleanliness gate for PostPilot packaging & publishing scripts.
 * Ensures release artifacts do not silently mix uncommitted WIP changes unless the caller
 * explicitly requests --from-head (clean git archive HEAD) or --allow-dirty-local (local test only).
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const DEFAULT_BUILD_INPUT_PATHS = [
  "package.json",
  "src",
  "locales",
  "assets",
  "agent",
  "tsconfig.json",
  "tailwind.config.js",
  "postcss.config.js",
];

export function checkBuildInputsClean({ repoRoot, paths = DEFAULT_BUILD_INPUT_PATHS, gitStatusFn } = {}) {
  const raw = gitStatusFn
    ? gitStatusFn(repoRoot, paths)
    : execFileSync("git", ["-C", repoRoot, "status", "--porcelain", "--", ...paths], {
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      });
  const dirtyFiles = String(raw || "")
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter(Boolean);
  return {
    clean: dirtyFiles.length === 0,
    dirtyFiles,
  };
}

export function assertCleanReleaseInputs({
  repoRoot,
  paths = DEFAULT_BUILD_INPUT_PATHS,
  fromHead = false,
  allowDirtyLocal = false,
  scriptName = "release-script",
  gitStatusFn,
} = {}) {
  if (fromHead) {
    return { mode: "from_head", clean: true, dirtyFiles: [], warning: null };
  }
  const check = checkBuildInputsClean({ repoRoot, paths, gitStatusFn });
  if (check.clean) {
    return { mode: "clean_worktree", clean: true, dirtyFiles: [], warning: null };
  }
  if (allowDirtyLocal) {
    const warning =
      `[WARN] ${scriptName}: proceeding with ${check.dirtyFiles.length} uncommitted build input(s) ` +
      "(--allow-dirty-local). Do NOT upload this artifact for production; seal baseline via scripts/seal-wip-baseline.sh first.";
    console.error(warning);
    return { mode: "allow_dirty_local", clean: false, dirtyFiles: check.dirtyFiles, warning };
  }
  const sample = check.dirtyFiles.slice(0, 8).join("\n  ");
  const err = new Error(
    `[BLOCKED] ${scriptName}: refusing release because ${check.dirtyFiles.length} build input(s) have uncommitted changes:\n` +
      `  ${sample}${check.dirtyFiles.length > 8 ? `\n  ... (+${check.dirtyFiles.length - 8} more)` : ""}\n` +
      "Run scripts/seal-wip-baseline.sh to review and seal the WIP baseline, pass --from-head to package git HEAD cleanly, " +
      "or pass --allow-dirty-local ONLY for explicit local test packaging.",
  );
  err.exitCode = 2;
  err.dirtyFiles = check.dirtyFiles;
  throw err;
}

export function extractHeadArchive(repoRoot, subPaths = []) {
  const archiveDir = mkdtempSync(join(tmpdir(), "postpilot-head-archive-"));
  const tarBuf = execFileSync("git", ["-C", repoRoot, "archive", "--format=tar", "HEAD", ...subPaths], {
    maxBuffer: 256 * 1024 * 1024,
  });
  execFileSync("tar", ["-xf", "-", "-C", archiveDir], { input: tarBuf });
  return {
    archiveDir,
    cleanup() {
      rmSync(archiveDir, { recursive: true, force: true });
    },
  };
}
