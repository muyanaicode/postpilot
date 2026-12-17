// PostPilot v1.0 — Privacy-Safe Runtime Bug Telemetry & In-App VOC Intake Client.
// Strips credentials/tokens/cookies before any network transmission; never transmits user draft copy.

export const DEFAULT_STUDIO_BASE_URL = "https://studio.pulseagent.io";
const STUDIO_URL_STORAGE_KEY = "postpilot.v1.studioUrl";

const SENSITIVE_PATTERN =
  /(ec_pat_[A-Za-z0-9_-]{8,}|pb_agt_[a-f0-9]{16,}|mcp_sk_[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]+|sk-[A-Za-z0-9_-]{12,}|lic_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|SESSDATA=[^;\s]+|bili_jct=[^;\s]+|Cookie:\s*[^\n]+|[?&](?:token|key|secret|auth)=[^&\s]+)/gi;

export function redactClientSensitive(raw: string): string {
  return String(raw || "")
    .replace(SENSITIVE_PATTERN, "[REDACTED]")
    .trim();
}

export async function getStudioBaseUrl(): Promise<string> {
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    try {
      const bag = await chrome.storage.local.get(STUDIO_URL_STORAGE_KEY);
      const custom = bag[STUDIO_URL_STORAGE_KEY];
      if (typeof custom === "string" && custom.trim()) {
        return custom.trim().replace(/\/+$/, "");
      }
    } catch {
      // Fallback to default
    }
  }
  try {
    const custom = globalThis.localStorage?.getItem(STUDIO_URL_STORAGE_KEY);
    if (custom?.trim()) return custom.trim().replace(/\/+$/, "");
  } catch {
    // Ignore storage access errors
  }
  return DEFAULT_STUDIO_BASE_URL;
}

export interface RuntimeBugReportInput {
  platformId?: string;
  recipeVersion?: number;
  stepId: string;
  errorCode: string;
  detail?: string;
  pagePath?: string;
  studioBaseUrl?: string;
}

export async function reportRuntimeBug(input: RuntimeBugReportInput): Promise<void> {
  try {
    const base = (input.studioBaseUrl || (await getStudioBaseUrl())).replace(/\/+$/, "");
    await fetch(`${base}/v1/ops/bug-report`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        platformId: redactClientSensitive(input.platformId || "workbench").slice(0, 64),
        recipeVersion: Number.isFinite(input.recipeVersion) ? input.recipeVersion : 0,
        stepId: redactClientSensitive(input.stepId || "runtime").slice(0, 64),
        errorCode: redactClientSensitive(input.errorCode || "RUNTIME_ERROR").slice(0, 64),
        pagePath: redactClientSensitive(input.pagePath || "").slice(0, 160),
        detail: redactClientSensitive(input.detail || "").slice(0, 240),
      }),
      signal: AbortSignal.timeout(4000),
    });
  } catch {
    // Non-fatal anonymized runtime telemetry
  }
}

export type VocCategory = "bug" | "new_platform" | "feature" | "how_to";

export interface VocFeedbackInput {
  category: VocCategory;
  title?: string;
  message: string;
  platformId?: string;
  requestedPlatform?: string;
  recipeVersion?: number;
  lastFailedStep?: string;
  studioBaseUrl?: string;
}

export interface VocFeedbackResult {
  ok: boolean;
  ticketId?: string;
  category?: string;
  summary?: string;
  error?: string;
}

export async function submitVocFeedback(input: VocFeedbackInput): Promise<VocFeedbackResult> {
  const base = (input.studioBaseUrl || (await getStudioBaseUrl())).replace(/\/+$/, "");
  const cleanTitle = redactClientSensitive(input.title || "").slice(0, 120);
  const cleanMsg = redactClientSensitive(input.message || "").slice(0, 400);
  if (!cleanTitle && !cleanMsg) {
    return { ok: false, error: "反馈内容不能为空" };
  }
  try {
    const res = await fetch(`${base}/v1/voc/intake`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        category: input.category,
        title: cleanTitle,
        message: cleanMsg,
        platformId: redactClientSensitive(input.platformId || "").slice(0, 64),
        requestedPlatform: redactClientSensitive(input.requestedPlatform || "").slice(0, 64),
        recipeVersion: Number.isFinite(input.recipeVersion) ? input.recipeVersion : 0,
        extensionVersion:
          typeof chrome !== "undefined" && chrome.runtime?.getManifest ? chrome.runtime.getManifest().version : "1.0.0",
        lastFailedStep: redactClientSensitive(input.lastFailedStep || "").slice(0, 64),
      }),
      signal: AbortSignal.timeout(6000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      ticketId?: string;
      category?: string;
      summary?: string;
      message?: string;
      error?: string;
    };
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.message || data.error || `HTTP_${res.status}` };
    }
    return {
      ok: true,
      ticketId: data.ticketId,
      category: data.category,
      summary: data.summary,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "NETWORK_UNAVAILABLE",
    };
  }
}

export function installGlobalErrorReporter(getContext: () => { recipeVersion: number }): () => void {
  const onError = (event: ErrorEvent) => {
    const ctx = getContext();
    void reportRuntimeBug({
      platformId: "workbench",
      recipeVersion: ctx.recipeVersion,
      stepId: "window_error",
      errorCode: event.error?.name || "UNCAUGHT_ERROR",
      detail: event.message || "Unexpected runtime error",
      pagePath: globalThis.location?.pathname || "/options.html",
    });
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    const ctx = getContext();
    const reason = event.reason instanceof Error ? event.reason.message : String(event.reason || "rejection");
    void reportRuntimeBug({
      platformId: "workbench",
      recipeVersion: ctx.recipeVersion,
      stepId: "unhandled_rejection",
      errorCode: "PROMISE_REJECTION",
      detail: reason,
      pagePath: globalThis.location?.pathname || "/options.html",
    });
  };
  globalThis.addEventListener("error", onError);
  globalThis.addEventListener("unhandledrejection", onRejection);
  return () => {
    globalThis.removeEventListener("error", onError);
    globalThis.removeEventListener("unhandledrejection", onRejection);
  };
}
