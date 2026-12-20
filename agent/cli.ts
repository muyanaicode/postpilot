import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  bridgeAccounts,
  bridgeCapabilities,
  bridgeDraft,
  bridgeDraftDelete,
  bridgeDraftRestore,
  bridgeDraftSave,
  bridgeDrafts,
  bridgeEngineExecute,
  bridgeOfficialApiDeleteConfig,
  bridgeOfficialApiGetConfig,
  bridgeOfficialApiPublish,
  bridgeOfficialApiSaveConfig,
  bridgeOpenAccountProfile,
  bridgePlatforms,
  bridgePostComment,
  bridgePublish,
  bridgeQueueCancel,
  bridgeQueueEnqueue,
  bridgeQueueHeal,
  bridgeQueuePurge,
  bridgeQueueRebalance,
  bridgeQueueResume,
  bridgeQueueStatus,
  bridgeQueueTick,
  bridgeQueueUpdate,
  bridgeRateLimits,
  bridgeRecipes,
  bridgeReloadExtension,
  bridgeRemoveConnectedAccount,
  bridgeSyncRecipes,
  bridgeTask,
  bridgeUpdateConnectedAccount,
  bridgeWeChatMpDeleteConfig,
  bridgeWeChatMpGetConfig,
  bridgeWeChatMpPublish,
  bridgeWeChatMpSaveConfig,
  bridgeWorkspaceUi,
} from "./bridge/client.js";
import { type ContentMedia, lint, ruleAdapt } from "./core/adapt.js";
import { getProfile, listPlatforms } from "./core/profiles.js";

function fail(code: string): never {
  throw new Error(code);
}
const number = (value: unknown) =>
  value === undefined
    ? 0
    : typeof value === "number" && Number.isSafeInteger(value) && value >= 0
      ? value
      : fail("INVALID_INPUT");

async function readInput(values: { input?: string }): Promise<Record<string, unknown>> {
  if (!values.input && process.stdin.isTTY) fail("INVALID_INPUT");
  const raw = values.input
    ? await readFile(values.input, "utf8")
    : await new Promise<string>((resolve, reject) => {
        let text = "";
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", (chunk: string) => {
          text += chunk;
        });
        process.stdin.on("end", () => resolve(text));
        process.stdin.on("error", reject);
      });
  if (!raw.trim()) fail("INVALID_INPUT");
  const data = JSON.parse(raw);
  if (!data || typeof data !== "object" || Array.isArray(data)) fail("INVALID_INPUT");
  return data as Record<string, unknown>;
}

async function readOptionalInput(values: { input?: string }): Promise<Record<string, unknown>> {
  if (!values.input && process.stdin.isTTY) return {};
  const raw = values.input
    ? await readFile(values.input, "utf8")
    : await new Promise<string>((resolve, reject) => {
        let text = "";
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", (chunk: string) => {
          text += chunk;
        });
        process.stdin.on("end", () => resolve(text));
        process.stdin.on("error", reject);
      });
  if (!raw.trim()) return {};
  const data = JSON.parse(raw);
  if (!data || typeof data !== "object" || Array.isArray(data)) fail("INVALID_INPUT");
  return data as Record<string, unknown>;
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      input: { type: "string" },
      brand: { type: "string" },
      platform: { type: "string" },
      label: { type: "string" },
      profile: { type: "string" },
      id: { type: "string" },
      "account-id": { type: "string" },
      "profile-id": { type: "string" },
      default: { type: "boolean" },
      title: { type: "string" },
      content: { type: "string" },
      tags: { type: "string" },
      schedule: { type: "string" },
      statuses: { type: "string" },
      hash: { type: "string" },
      "ui-action": { type: "string" },
      "job-id": { type: "string" },
      "first-comment": { type: "string" },
      provider: { type: "string" },
      url: { type: "string" },
      comment: { type: "string" },
      delete: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  const [command] = positionals;
  if (values.help || !command)
    return {
      commands: [
        "init",
        "daemon-status",
        "login",
        "whoami",
        "platforms",
        "accounts",
        "account-connect",
        "account-update",
        "account-remove",
        "matrix",
        "rate-limits",
        "drafts",
        "draft",
        "draft-save",
        "draft-restore",
        "draft-delete",
        "publish",
        "status",
        "queue",
        "queue-enqueue",
        "queue-update",
        "queue-resume",
        "queue-heal",
        "queue-cancel",
        "queue-purge",
        "queue-rebalance",
        "queue-tick",
        "workspace-ui",
        "extension-reload",
        "wechat-mp-config",
        "wechat-mp-publish",
        "official-api-config",
        "official-api-publish",
        "post-comment",
        "recipes",
        "recipes-sync",
        "engine-publish",
        "adapt",
        "lint",
      ],
      input: "JSON via stdin or --input <file>",
      capabilities: {
        rules: true,
        ai: "cloud-console",
        iam: "rfc8628-device-flow",
        recipes: "ed25519-cloud",
        engines: ["dom-recipe", "biliup", "cdp", "wechat-mp-api", "official-apis"],
        drafts: "bridge",
        publish: "bridge",
        accounts: "bridge",
        status: "bridge",
      },
    };
  if (command === "init" || command === "daemon-status") {
    const baseDir = typeof __dirname === "string" ? __dirname : process.cwd();
    const candidateRoot = resolve(baseDir, "..", "..");
    const repoRoot = existsSync(join(candidateRoot, "scripts", "agent-daemon.mjs"))
      ? candidateRoot
      : resolve(baseDir, "..");
    const daemonScript = join(repoRoot, "scripts", "agent-daemon.mjs");
    const sub = command === "init" ? "init" : "status";
    const run = spawnSync(process.execPath, [daemonScript, sub], { cwd: repoRoot, encoding: "utf8" });
    if (run.status !== 0) {
      throw new Error((run.stderr || run.stdout || `DAEMON_${sub.toUpperCase()}_FAILED`).trim());
    }
    try {
      return JSON.parse(run.stdout);
    } catch {
      return { output: run.stdout.trim() };
    }
  }
  const sessionPath = join(homedir(), ".postpilot", "cloud-session.json");
  if (command === "login") {
    const brand = values.brand === "pulseagent" ? "pulseagent" : "paibaowork";
    const origin = brand === "pulseagent" ? "https://console.pulseagent.io" : "https://console.paibaowork.com";
    const startRes = await fetch(`${origin}/api/agent/device/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "PostPilot CLI", requested_scopes: ["*"] }),
      signal: AbortSignal.timeout(10_000),
    });
    const started = (await startRes.json().catch(() => ({}))) as {
      ok?: boolean;
      device_code?: string;
      user_code?: string;
      verification_uri_complete?: string;
      interval?: number;
      expires_in?: number;
      error?: string;
    };
    if (!startRes.ok || !started.ok || !started.device_code || !started.verification_uri_complete) {
      throw new Error(started.error || `DEVICE_AUTH_START_FAILED_${startRes.status}`);
    }
    console.error(
      `Open ${started.verification_uri_complete} and approve code ${started.user_code} (expires in ${started.expires_in ?? 600}s)...`,
    );
    const pollMs = Math.max(3000, (started.interval ?? 5) * 1000);
    const deadline = Date.now() + Math.min(started.expires_in ?? 600, 600) * 1000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, pollMs));
      const pollRes = await fetch(`${origin}/api/agent/device/poll`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ device_code: started.device_code }),
        signal: AbortSignal.timeout(10_000),
      });
      const polled = (await pollRes.json().catch(() => ({}))) as {
        status?: string;
        access_token?: string;
        expires_at?: string;
        tenant_name?: string | null;
        error?: string;
      };
      if (polled.status === "approved" && polled.access_token) {
        await mkdir(dirname(sessionPath), { recursive: true, mode: 0o700 });
        await writeFile(
          sessionPath,
          JSON.stringify(
            {
              brand,
              origin,
              accessToken: polled.access_token,
              tenantName: polled.tenant_name ?? null,
              expiresAt: polled.expires_at ?? null,
              savedAt: new Date().toISOString(),
            },
            null,
            2,
          ),
          { mode: 0o600 },
        );
        return {
          loggedIn: true,
          brand,
          origin,
          tenantName: polled.tenant_name ?? null,
          expiresAt: polled.expires_at ?? null,
          sessionFile: sessionPath,
        };
      }
      if (polled.status === "access_denied" || polled.status === "expired_token") {
        throw new Error(polled.status.toUpperCase());
      }
    }
    throw new Error("DEVICE_AUTH_TIMEOUT");
  }
  if (command === "whoami") {
    let stored: { brand?: string; origin?: string; accessToken?: string; tenantName?: string | null } | null = null;
    try {
      stored = JSON.parse(await readFile(sessionPath, "utf8")) as {
        brand?: string;
        origin?: string;
        accessToken?: string;
        tenantName?: string | null;
      };
    } catch {
      return { loggedIn: false, mode: "community_local", hint: "Run `postpilot login` to connect Cloud Managed AI." };
    }
    if (!stored?.origin || !stored?.accessToken) {
      return { loggedIn: false, mode: "community_local" };
    }
    const meRes = await fetch(`${stored.origin.replace(/\/+$/, "")}/api/postpilot/v1/me`, {
      headers: { authorization: `Bearer ${stored.accessToken}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!meRes.ok) {
      return { loggedIn: false, origin: stored.origin, status: meRes.status };
    }
    return { loggedIn: true, profile: await meRes.json() };
  }
  if (command === "platforms") {
    const profiles = listPlatforms().map((key) => ({ key, ...getProfile(key), publishingVerified: false }));
    try {
      const platforms = await bridgePlatforms();
      return { source: "extension", platforms, profiles };
    } catch (error) {
      return {
        source: "local-profiles",
        platforms: profiles,
        bridgeError: error instanceof Error ? error.message : String(error),
      };
    }
  }
  if (command === "accounts") return await bridgeAccounts();
  if (command === "account-connect") {
    const data = await readOptionalInput(values);
    const accountKey =
      (typeof values.platform === "string" && values.platform.trim()) ||
      (typeof data.platform === "string" && data.platform.trim()) ||
      (typeof data.accountKey === "string" && data.accountKey.trim()) ||
      "";
    if (!accountKey) fail("INVALID_INPUT");
    return await bridgeOpenAccountProfile({
      accountKey,
      ...(values.label || typeof data.profileLabel === "string"
        ? { profileLabel: String(values.label || data.profileLabel).trim() }
        : {}),
      ...(values.profile || typeof data.profileId === "string"
        ? { profileId: String(values.profile || data.profileId).trim() }
        : {}),
    });
  }
  if (command === "account-update") {
    const data = await readOptionalInput(values);
    const accountId =
      (typeof values["account-id"] === "string" && values["account-id"].trim()) ||
      (typeof values.id === "string" && values.id.trim()) ||
      (typeof data.accountId === "string" && data.accountId.trim()) ||
      undefined;
    const profileId =
      (typeof values["profile-id"] === "string" && values["profile-id"].trim()) ||
      (typeof values.profile === "string" && values.profile.trim()) ||
      (typeof data.profileId === "string" && data.profileId.trim()) ||
      undefined;
    const profileLabel =
      (typeof values.label === "string" && values.label.trim()) ||
      (typeof data.profileLabel === "string" && data.profileLabel.trim()) ||
      undefined;
    const isDefaultForPlatform = values.default === true || data.isDefaultForPlatform === true || data.default === true;
    if (!accountId && !profileId) fail("INVALID_INPUT");
    if (!isDefaultForPlatform && !profileLabel) fail("INVALID_INPUT");
    return await bridgeUpdateConnectedAccount({
      ...(accountId ? { accountId } : {}),
      ...(profileId ? { profileId } : {}),
      ...(profileLabel ? { profileLabel } : {}),
      ...(isDefaultForPlatform ? { isDefaultForPlatform: true } : {}),
    });
  }
  if (command === "account-remove") {
    const data = await readOptionalInput(values);
    const accountId =
      (typeof values.id === "string" && values.id.trim()) ||
      (typeof data.accountId === "string" && data.accountId.trim()) ||
      "";
    if (!accountId) fail("INVALID_INPUT");
    return await bridgeRemoveConnectedAccount(accountId);
  }
  if (command === "matrix") return { capabilities: await bridgeCapabilities() };
  if (command === "rate-limits") return await bridgeRateLimits();
  if (command === "queue") {
    const filter = await readOptionalInput(values);
    return await bridgeQueueStatus({
      status: typeof filter.status === "string" ? filter.status : undefined,
      platform: typeof filter.platform === "string" ? filter.platform : undefined,
    });
  }
  if (command === "queue-enqueue") {
    const data = await readInput(values);
    if (typeof values["first-comment"] === "string" && values["first-comment"].trim()) {
      data.firstComment = values["first-comment"].trim();
    }
    return await bridgeQueueEnqueue(data);
  }
  if (command === "queue-resume") {
    const data = await readOptionalInput(values);
    return await bridgeQueueResume({
      jobId: typeof data.jobId === "string" ? data.jobId : undefined,
      platform: typeof data.platform === "string" ? data.platform : undefined,
      status:
        data.status === "paused_human_action" ||
        data.status === "failed" ||
        data.status === "waiting_quota_window" ||
        data.status === "all"
          ? data.status
          : undefined,
      intervalMinutes: typeof data.intervalMinutes === "number" ? data.intervalMinutes : undefined,
    });
  }
  if (command === "queue-update") {
    const data = await readOptionalInput(values);
    const jobId =
      (typeof values["job-id"] === "string" && values["job-id"].trim()) ||
      (typeof data.jobId === "string" && data.jobId.trim()) ||
      "";
    if (!jobId) fail("INVALID_INPUT");
    const basePatch =
      data.patch && typeof data.patch === "object" && !Array.isArray(data.patch)
        ? { ...(data.patch as Record<string, unknown>) }
        : { ...data };
    if (typeof values.title === "string") basePatch.title = values.title;
    if (typeof values.content === "string") basePatch.content = values.content;
    if (typeof values.tags === "string") {
      basePatch.tags = values.tags
        .split(/[,，\n]+/)
        .map((t) => t.trim())
        .filter(Boolean);
    }
    if (typeof values.schedule === "string" && values.schedule.trim()) {
      basePatch.scheduledPublishTime = values.schedule.trim();
    }
    if (typeof values["account-id"] === "string" && values["account-id"].trim()) {
      basePatch.accountId = values["account-id"].trim();
    }
    if (typeof values["first-comment"] === "string") {
      basePatch.firstComment = values["first-comment"];
    }
    return await bridgeQueueUpdate(jobId, basePatch);
  }
  if (command === "queue-cancel") {
    const data = await readOptionalInput(values);
    const jobId =
      (typeof values["job-id"] === "string" && values["job-id"].trim()) ||
      (typeof data.jobId === "string" && data.jobId.trim()) ||
      undefined;
    const platform =
      (typeof values.platform === "string" && values.platform.trim()) ||
      (typeof data.platform === "string" && data.platform.trim()) ||
      undefined;
    const seriesId = typeof data.seriesId === "string" && data.seriesId.trim() ? data.seriesId.trim() : undefined;
    const jobIds = Array.isArray(data.jobIds)
      ? data.jobIds.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      : undefined;
    const status =
      data.status === "pending" ||
      data.status === "waiting_quota_window" ||
      data.status === "paused_human_action" ||
      data.status === "failed" ||
      data.status === "all_active"
        ? data.status
        : undefined;
    if (!jobId && !jobIds?.length && !platform && !seriesId && !status) fail("INVALID_INPUT");
    return await bridgeQueueCancel({
      ...(jobId ? { jobId } : {}),
      ...(jobIds?.length ? { jobIds } : {}),
      ...(platform ? { platform } : {}),
      ...(seriesId ? { seriesId } : {}),
      ...(status ? { status } : {}),
    });
  }
  if (command === "queue-purge") {
    const data = await readOptionalInput(values);
    const rawStatuses =
      typeof values.statuses === "string" && values.statuses.trim()
        ? values.statuses
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : Array.isArray(data.statuses)
          ? data.statuses
          : undefined;
    return await bridgeQueuePurge({
      ...(rawStatuses
        ? {
            statuses: rawStatuses.filter(
              (s): s is "completed" | "cancelled" | "failed" =>
                s === "completed" || s === "cancelled" || s === "failed",
            ),
          }
        : {}),
      ...(typeof values.platform === "string" && values.platform.trim()
        ? { platform: values.platform.trim() }
        : typeof data.platform === "string" && data.platform.trim()
          ? { platform: data.platform.trim() }
          : {}),
      ...(typeof data.seriesId === "string" && data.seriesId.trim() ? { seriesId: data.seriesId.trim() } : {}),
      ...(typeof values["job-id"] === "string" && values["job-id"].trim()
        ? { jobId: values["job-id"].trim() }
        : typeof data.jobId === "string" && data.jobId.trim()
          ? { jobId: data.jobId.trim() }
          : {}),
    });
  }
  if (command === "queue-rebalance") {
    const data = await readOptionalInput(values);
    return await bridgeQueueRebalance({
      intervalMinutes: typeof data.intervalMinutes === "number" ? data.intervalMinutes : undefined,
    });
  }
  if (command === "queue-heal") {
    const data = await readOptionalInput(values);
    return await bridgeQueueHeal({
      intervalMinutes: typeof data.intervalMinutes === "number" ? data.intervalMinutes : undefined,
    });
  }
  if (command === "workspace-ui") {
    const data = await readOptionalInput(values);
    const rawSub = positionals[1] ?? (typeof data.subAction === "string" ? data.subAction : "inspect");
    const subAction: "open" | "inspect" | "trigger" =
      rawSub === "open" || rawSub === "inspect" || rawSub === "trigger" ? rawSub : "inspect";
    const uiActionRaw = values["ui-action"] ?? (typeof data.uiAction === "string" ? data.uiAction : undefined);
    const uiAction =
      uiActionRaw === "heal" ||
      uiActionRaw === "probe-accounts" ||
      uiActionRaw === "resume" ||
      uiActionRaw === "retry-failed" ||
      uiActionRaw === "reload-extension"
        ? uiActionRaw
        : undefined;
    return await bridgeWorkspaceUi({
      subAction,
      hash: values.hash ?? (typeof data.hash === "string" ? data.hash : undefined),
      active: typeof data.active === "boolean" ? data.active : undefined,
      uiAction,
      platform: values.platform ?? (typeof data.platform === "string" ? data.platform : undefined),
      jobId: values["job-id"] ?? (typeof data.jobId === "string" ? data.jobId : undefined),
    });
  }
  if (command === "queue-tick") {
    return await bridgeQueueTick();
  }
  if (command === "extension-reload") {
    return await bridgeReloadExtension();
  }
  if (command === "wechat-mp-config") {
    const data = await readOptionalInput(values);
    if (Object.keys(data).length === 0) {
      return await bridgeWeChatMpGetConfig();
    }
    if (data.delete === true) {
      return await bridgeWeChatMpDeleteConfig(
        typeof data.accountId === "string" ? data.accountId : typeof data.appId === "string" ? data.appId : undefined,
      );
    }
    return await bridgeWeChatMpSaveConfig(data);
  }
  if (command === "wechat-mp-publish") {
    const data = await readInput(values);
    return await bridgeWeChatMpPublish(data);
  }
  if (command === "official-api-config") {
    const data = await readOptionalInput(values);
    const shouldDelete = values.delete === true || data.delete === true;
    const providerKey =
      (typeof values.provider === "string" && values.provider.trim()) ||
      (typeof values.id === "string" && values.id.trim()) ||
      (typeof data.id === "string" && data.id.trim()) ||
      (typeof data.provider === "string" && data.provider.trim()) ||
      undefined;
    if (shouldDelete) {
      return await bridgeOfficialApiDeleteConfig(providerKey);
    }
    if (Object.keys(data).length === 0 && !values.provider) {
      return await bridgeOfficialApiGetConfig();
    }
    return await bridgeOfficialApiSaveConfig({
      ...data,
      ...(values.provider ? { provider: values.provider } : {}),
      ...(values.label ? { label: values.label } : {}),
    });
  }
  if (command === "official-api-publish") {
    const data = await readInput(values);
    if (typeof values.platform === "string" && values.platform.trim()) {
      data.platform = values.platform.trim();
    }
    if (typeof values["first-comment"] === "string" && values["first-comment"].trim()) {
      data.firstComment = values["first-comment"].trim();
    }
    return await bridgeOfficialApiPublish(data);
  }
  if (command === "post-comment") {
    const data = await readOptionalInput(values);
    const platform =
      (typeof values.platform === "string" && values.platform.trim()) ||
      (typeof data.platform === "string" && data.platform.trim()) ||
      "";
    const comment =
      (typeof values.comment === "string" && values.comment.trim()) ||
      (typeof values["first-comment"] === "string" && values["first-comment"].trim()) ||
      (typeof data.comment === "string" && data.comment.trim()) ||
      "";
    const postUrl =
      (typeof values.url === "string" && values.url.trim()) ||
      (typeof data.url === "string" && data.url.trim()) ||
      undefined;
    const remoteId = typeof data.remoteId === "string" && data.remoteId.trim() ? data.remoteId.trim() : undefined;
    if (!platform || !comment || (!postUrl && !remoteId)) fail("INVALID_INPUT");
    return await bridgePostComment({
      platform,
      comment,
      ...(postUrl ? { url: postUrl } : {}),
      ...(remoteId ? { remoteId } : {}),
      ...(typeof values["account-id"] === "string" && values["account-id"].trim()
        ? { accountId: values["account-id"].trim() }
        : typeof data.accountId === "string"
          ? { accountId: data.accountId }
          : {}),
      ...(typeof values["profile-id"] === "string" && values["profile-id"].trim()
        ? { profileId: values["profile-id"].trim() }
        : typeof data.profileId === "string"
          ? { profileId: data.profileId }
          : {}),
    });
  }
  if (command === "recipes") return await bridgeRecipes();
  if (command === "recipes-sync") {
    const data = await readOptionalInput(values);
    return await bridgeSyncRecipes({
      ...(typeof data.sourceUrl === "string" && data.sourceUrl ? { sourceUrl: data.sourceUrl } : {}),
      ...(typeof data.allowSameVersion === "boolean" ? { allowSameVersion: data.allowSameVersion } : {}),
    });
  }
  if (command === "engine-publish") {
    const data = await readInput(values);
    if ((data.engine !== "biliup" && data.engine !== "cdp") || !data.params || typeof data.params !== "object") {
      fail("INVALID_INPUT");
    }
    return await bridgeEngineExecute({
      engine: data.engine,
      params: data.params as Record<string, unknown>,
    });
  }
  if (command === "drafts") {
    const data = await readOptionalInput(values);
    const status = typeof data.status === "string" ? data.status : undefined;
    return { drafts: await bridgeDrafts(status) };
  }
  if (command === "draft") {
    const data = await readInput(values);
    if (typeof data.id !== "string" || !data.id) fail("INVALID_INPUT");
    return { draft: await bridgeDraft(data.id) };
  }
  if (command === "draft-save") {
    const data = await readInput(values);
    const draft =
      data.draft && typeof data.draft === "object" && !Array.isArray(data.draft)
        ? (data.draft as Record<string, unknown>)
        : data;
    return {
      draft: await bridgeDraftSave(draft, typeof data.id === "string" ? data.id : undefined),
    };
  }
  if (command === "draft-restore") {
    const data = await readInput(values);
    if (typeof data.draftId !== "string" || typeof data.version !== "number" || !Number.isInteger(data.version))
      fail("INVALID_INPUT");
    return { draft: await bridgeDraftRestore(data.draftId, data.version) };
  }
  if (command === "draft-delete") {
    const data = await readInput(values);
    if (typeof data.id !== "string" || !data.id) fail("INVALID_INPUT");
    return await bridgeDraftDelete(data.id);
  }
  if (command === "publish" || command === "status") {
    const data = await readInput(values);
    if (command === "status") {
      if (typeof data.taskId !== "string" || !data.taskId) fail("INVALID_INPUT");
      return { task: await bridgeTask(data.taskId) };
    }
    const platforms = Array.isArray(data.platforms)
      ? data.platforms.filter((name): name is string => typeof name === "string" && name.length > 0)
      : [];
    if (!platforms.length) fail("INVALID_INPUT");
    const contentType =
      typeof data.contentType === "string" && ["dynamic", "article", "video", "podcast"].includes(data.contentType)
        ? data.contentType
        : "dynamic";
    const payload =
      data.data && typeof data.data === "object" && !Array.isArray(data.data)
        ? data.data
        : {
            title: typeof data.title === "string" ? data.title : "",
            content: typeof data.content === "string" ? data.content : "",
            ...(typeof data.description === "string" ? { description: data.description } : {}),
            ...(typeof data.digest === "string" ? { digest: data.digest } : {}),
            ...(typeof data.htmlContent === "string" ? { htmlContent: data.htmlContent } : {}),
            ...(typeof data.markdownContent === "string" ? { markdownContent: data.markdownContent } : {}),
            tags: Array.isArray(data.tags) ? data.tags : [],
            ...(typeof data.category === "string" ? { category: data.category } : {}),
            ...(typeof data.original === "boolean" ? { original: data.original } : {}),
            ...(typeof values["first-comment"] === "string" && values["first-comment"].trim()
              ? { firstComment: values["first-comment"].trim() }
              : typeof data.firstComment === "string" && data.firstComment.trim()
                ? { firstComment: data.firstComment.trim() }
                : {}),
            ...(data.scheduledPublishTime !== undefined ? { scheduledPublishTime: data.scheduledPublishTime } : {}),
            ...(typeof data.videoPath === "string" ? { videoPath: data.videoPath } : {}),
            ...(typeof data.coverPath === "string" ? { coverPath: data.coverPath } : {}),
            ...(typeof data.verticalCoverPath === "string" ? { verticalCoverPath: data.verticalCoverPath } : {}),
            ...(typeof data.horizontalCoverPath === "string" ? { horizontalCoverPath: data.horizontalCoverPath } : {}),
            ...(Array.isArray(data.imagePaths) ? { imagePaths: data.imagePaths } : {}),
            ...(typeof data.audioPath === "string" ? { audioPath: data.audioPath } : {}),
            ...(contentType === "dynamic" && !Array.isArray(data.imagePaths) ? { images: [], videos: [] } : {}),
          };
    const variants =
      data.variants && typeof data.variants === "object" && !Array.isArray(data.variants) ? data.variants : undefined;
    const syncData =
      data.syncData && typeof data.syncData === "object"
        ? data.syncData
        : {
            platforms: platforms.map((name) => ({ name })),
            isAutoPublish: data.autoPublish === true,
            data: payload,
            ...(variants ? { variants } : {}),
          };
    return {
      delivery: await bridgePublish(
        syncData,
        typeof data.sourceWindowId === "number" && Number.isInteger(data.sourceWindowId)
          ? data.sourceWindowId
          : undefined,
      ),
    };
  }
  if (command !== "adapt" && command !== "lint") fail("CAPABILITY_NOT_CONNECTED");
  const data = await readInput(values);
  if (
    (data.title !== undefined && typeof data.title !== "string") ||
    (data.content !== undefined && typeof data.content !== "string") ||
    (data.tags !== undefined &&
      (!Array.isArray(data.tags) || !data.tags.every((tag: unknown) => typeof tag === "string")))
  )
    fail("INVALID_INPUT");
  const master = {
    title: typeof data.title === "string" ? data.title : "",
    content: typeof data.content === "string" ? data.content : "",
    tags: data.tags as string[] | undefined,
  };
  if (command === "adapt") {
    const platformKeys = Array.isArray(data.platforms)
      ? data.platforms.filter((key): key is string => typeof key === "string")
      : [];
    if (!platformKeys.length || !platformKeys.every((key) => getProfile(key))) fail("UNKNOWN_PLATFORM");
    return {
      variants: Object.fromEntries(platformKeys.map((key) => [key, ruleAdapt(master, getProfile(key)!)])),
      mode: "rules",
    };
  }
  const profile = typeof data.platform === "string" ? getProfile(data.platform) : undefined;
  if (!profile) fail("UNKNOWN_PLATFORM");
  const kind =
    typeof data.kind === "string" && ["dynamic", "article", "video", "podcast"].includes(data.kind)
      ? (data.kind as ContentMedia["kind"])
      : undefined;
  if (data.kind !== undefined && !kind) fail("INVALID_INPUT");
  const media: ContentMedia = {
    kind,
    videoCount: number(data.videoCount),
    audioCount: number(data.audioCount),
  };
  const issues = lint(master, profile, number(data.imageCount), media);
  return { issues, pass: !issues.some((issue) => issue.level === "error") };
}

main()
  .then((result) => console.log(JSON.stringify({ ok: true, result })))
  .catch((error: unknown) => {
    const messages: Record<string, string> = {
      INVALID_INPUT: "Provide valid JSON and supported options.",
      UNKNOWN_PLATFORM: "A requested platform has no configured profile.",
      CAPABILITY_NOT_CONNECTED: "This command is not connected. No operation was performed.",
      EXTENSION_NOT_CONNECTED: "The extension is not connected to the local bridge yet.",
      BRIDGE_UNAVAILABLE: "The local bridge could not start on 127.0.0.1:8797.",
      TASK_NOT_FOUND: "No publication task with that id.",
      EXTENSION_TIMEOUT: "The extension did not answer in time; the task may still be running.",
      DRAFT_NOT_FOUND: "No draft with that id.",
      VERSION_NOT_FOUND: "No draft version with that number.",
      DRAFT_CONFLICT: "The draft changed; read it again before saving.",
    };
    const raw = error instanceof Error ? error.message : String(error);
    const code = raw in messages ? raw : "BRIDGE_ERROR";
    console.log(
      JSON.stringify({ ok: false, error: { code, message: code === "BRIDGE_ERROR" ? raw : messages[code] } }),
    );
    process.exitCode = 1;
  });
