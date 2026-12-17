// PostPilot v1.0 — Declarative DOM Recipe Runner (Zero Remote Code Execution, CWS MV3 Compliant).
// Runs inside the single unfocused silent worker window (focused: false), uses memory-safe arrayBuffer()
// media loading + URL.revokeObjectURL cleanup, supports closed Shadow Root piercing, and reports anonymized drift.
import { DeliveryMediaSession } from "../core/media";
import type { DeliveryTargetReceipt } from "../core/storage";
import { openSilentBackgroundTab, scheduleTabClose, waitForTabComplete } from "../core/worker-window";
import type { DomRecipeStep, PlatformDomRecipe } from "./types";

export interface RecipeRunInput {
  recipe: PlatformDomRecipe;
  recipeVersion: number;
  title: string;
  content: string;
  tags: string[];
  mediaUrl?: string;
  coverUrl?: string;
  scheduledAt?: string;
  autoPublish: boolean;
  /** Optional override for local E2E testing against mock creator studio pages. */
  overrideStudioUrl?: string;
  telemetryUrl?: string;
}

interface PageStepPayload {
  recipeVersion: number;
  platformId: string;
  loginWallSelectors: string[];
  steps: DomRecipeStep[];
  title: string;
  content: string;
  tags: string[];
  scheduledAt: string;
  autoPublish: boolean;
  mediaFile?: { name: string; mimeType: string; base64: string };
  coverFile?: { name: string; mimeType: string; base64: string };
}

interface PageExecutionOutcome {
  status: "confirmed_published" | "saved_draft" | "login_required" | "failed";
  stepReached: string;
  detail: string;
  failedSelectors?: string[];
  pagePath?: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunk, bytes.length)));
  }
  return btoa(binary);
}

async function reportDriftTelemetry(
  telemetryUrl: string | undefined,
  data: { platformId: string; recipeVersion: number; stepId: string; failedSelectors: string[]; pagePath: string },
): Promise<void> {
  if (!telemetryUrl) return;
  try {
    await fetch(telemetryUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // Non-fatal anonymized telemetry
  }
}

/**
 * Self-contained compiled declarative interpreter injected via chrome.scripting.executeScript.
 * Receives ONLY pure JSON recipe data (never evaluates strings).
 */
async function interpretRecipeInPage(payload: PageStepPayload): Promise<PageExecutionOutcome> {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const openShadow = (host: Element): ShadowRoot | null => {
    const domApi = (
      globalThis as unknown as { chrome?: { dom?: { openOrClosedShadowRoot?: (el: Element) => ShadowRoot | null } } }
    ).chrome?.dom;
    if (domApi?.openOrClosedShadowRoot) {
      try {
        const sr = domApi.openOrClosedShadowRoot(host);
        if (sr) return sr;
      } catch {
        // Fallback to open shadowRoot
      }
    }
    return host.shadowRoot;
  };

  const querySingle = (
    root: Document | ShadowRoot | Element,
    rawSelector: string,
    pierceShadow: boolean,
  ): Element | null => {
    if (rawSelector.includes(" >>> ")) {
      const [hostSel, innerSel] = rawSelector.split(" >>> ").map((s) => s.trim());
      const host = querySingle(root, hostSel, pierceShadow);
      if (!host) return null;
      const sr = openShadow(host);
      return sr ? querySingle(sr, innerSel, pierceShadow) : null;
    }

    const hasTextMatch = rawSelector.match(/^(.*):has-text\(["'](.+)["']\)$/);
    const baseSel = hasTextMatch ? hasTextMatch[1].trim() || "*" : rawSelector;
    const textNeedle = hasTextMatch ? hasTextMatch[2] : null;

    const searchRoot = (container: Document | ShadowRoot | Element): Element | null => {
      try {
        const nodes = Array.from(container.querySelectorAll(baseSel));
        for (const node of nodes) {
          if (!textNeedle || (node.textContent || "").includes(textNeedle)) {
            return node;
          }
        }
      } catch {
        // Invalid selector candidate: try next
      }
      if (pierceShadow) {
        const all = Array.from(container.querySelectorAll("*"));
        for (const el of all) {
          const sr = openShadow(el);
          if (sr) {
            const hit = searchRoot(sr);
            if (hit) return hit;
          }
        }
      }
      return null;
    };

    return searchRoot(root);
  };

  const findAny = async (selectors: string[], pierceShadow: boolean, timeoutMs: number): Promise<Element | null> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() <= deadline) {
      for (const sel of selectors) {
        const found = querySingle(document, sel, pierceShadow);
        if (found) return found;
      }
      await sleep(250);
    }
    return null;
  };

  const setNativeValue = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };

  // 1. Check login wall
  for (const sel of payload.loginWallSelectors) {
    const el = querySingle(document, sel, true);
    if (el && (el as HTMLElement).offsetWidth > 0) {
      return {
        status: "login_required",
        stepReached: "login_check",
        detail: `检测到登录墙 (${sel})`,
        pagePath: location.pathname,
      };
    }
  }

  let lastStep = "init";
  let submittedAction: "publish" | "save_draft" = payload.autoPublish ? "publish" : "save_draft";

  for (const step of payload.steps) {
    lastStep = step.id;
    if (step.op === "wait_for_selector") {
      const found = await findAny(step.selectors, Boolean(step.pierceShadow), step.timeoutMs ?? 15_000);
      if (!found && !step.optional) {
        return {
          status: "failed",
          stepReached: step.id,
          detail: `等待元素超时: ${step.selectors.join(" | ")}`,
          failedSelectors: step.selectors,
          pagePath: location.pathname,
        };
      }
    } else if (step.op === "dismiss_if_present") {
      const btn = await findAny(step.selectors, true, step.timeoutMs ?? 2000);
      if (btn && (!step.textIncludes || (btn.textContent || "").includes(step.textIncludes))) {
        (btn as HTMLElement).click();
        await sleep(300);
      }
    } else if (step.op === "upload_file") {
      const fileSpec = step.slot === "video" ? payload.mediaFile : payload.coverFile;
      if (!fileSpec) continue;
      const input = (await findAny(
        step.selectors,
        Boolean(step.pierceShadow),
        step.timeoutMs ?? 15_000,
      )) as HTMLInputElement | null;
      if (!input) {
        return {
          status: "failed",
          stepReached: step.id,
          detail: `未找到文件上传控件 (${step.slot})`,
          failedSelectors: step.selectors,
          pagePath: location.pathname,
        };
      }
      const binary = atob(fileSpec.base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const file = new File([bytes], fileSpec.name, { type: fileSpec.mimeType });
      const dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await sleep(400);
    } else if (step.op === "fill_text") {
      const value =
        step.field === "title"
          ? payload.title
          : step.field === "content"
            ? `${payload.content}${payload.tags.length ? `\n${payload.tags.map((t) => `#${t}`).join(" ")}` : ""}`.trim()
            : payload.tags.map((t) => `#${t}`).join(" ");
      if (!value) continue;
      const el = await findAny(step.selectors, Boolean(step.pierceShadow), step.timeoutMs ?? 15_000);
      if (!el) {
        return {
          status: "failed",
          stepReached: step.id,
          detail: `未找到文本输入框 (${step.field})`,
          failedSelectors: step.selectors,
          pagePath: location.pathname,
        };
      }
      if (step.mode === "native_setter" && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
        el.focus();
        setNativeValue(el, value);
      } else {
        (el as HTMLElement).focus();
        el.textContent = value;
        el.dispatchEvent(new InputEvent("input", { bubbles: true, data: value, inputType: "insertText" }));
      }
      await sleep(250);
    } else if (step.op === "set_schedule") {
      if (step.strategy === "draft_only") {
        submittedAction = "save_draft";
        continue;
      }
      if (!payload.scheduledAt) continue;
      if (step.toggleSelectors?.length) {
        const toggle = await findAny(step.toggleSelectors, true, step.timeoutMs ?? 8000);
        if (toggle) {
          (toggle as HTMLElement).click();
          await sleep(250);
        }
      }
      if (step.inputSelectors?.length) {
        const dtInput = (await findAny(step.inputSelectors, true, step.timeoutMs ?? 8000)) as HTMLInputElement | null;
        if (dtInput) {
          const d = new Date(payload.scheduledAt);
          const pad = (n: number) => String(n).padStart(2, "0");
          const formatted = Number.isNaN(d.getTime())
            ? payload.scheduledAt
            : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
          setNativeValue(dtInput, formatted);
        }
      }
    } else if (step.op === "click_submit") {
      if (!payload.autoPublish && step.action === "publish") {
        submittedAction = "save_draft";
        continue;
      }
      submittedAction = step.action;
      const deadline = Date.now() + (step.waitEnabledMs ?? 30_000);
      let clicked = false;
      while (Date.now() <= deadline) {
        const btn = (await findAny(step.selectors, Boolean(step.pierceShadow), 500)) as HTMLButtonElement | null;
        if (btn && !btn.disabled && btn.getAttribute("aria-disabled") !== "true") {
          btn.click();
          clicked = true;
          break;
        }
        await sleep(300);
      }
      if (!clicked) {
        return {
          status: "failed",
          stepReached: step.id,
          detail: `提交按钮未就绪或缺失: ${step.selectors.join(" | ")}`,
          failedSelectors: step.selectors,
          pagePath: location.pathname,
        };
      }
      await sleep(600);
    } else if (step.op === "verify_receipt") {
      const deadline = Date.now() + (step.timeoutMs ?? 8000);
      while (Date.now() <= deadline) {
        const urlOk = !step.urlIncludes?.length || step.urlIncludes.some((u) => location.href.includes(u));
        const bodyText = document.body?.innerText || "";
        const textOk = !step.textIncludes?.length || step.textIncludes.some((t) => bodyText.includes(t));
        if (urlOk || textOk) {
          return {
            status: submittedAction === "publish" ? "confirmed_published" : "saved_draft",
            stepReached: step.id,
            detail: submittedAction === "publish" ? "声明式 DOM 配方投递确认" : "声明式 DOM 配方已落草稿",
            pagePath: location.pathname,
          };
        }
        await sleep(300);
      }
    }
  }

  return {
    status: submittedAction === "publish" ? "confirmed_published" : "saved_draft",
    stepReached: lastStep,
    detail: submittedAction === "publish" ? "已完成全部配方步骤" : "已按安全护栏填充草稿",
    pagePath: location.pathname,
  };
}

export async function runDomRecipeDelivery(input: RecipeRunInput): Promise<DeliveryTargetReceipt> {
  const mediaSession = new DeliveryMediaSession();
  const targetUrl = input.overrideStudioUrl || input.recipe.studioUrl;
  let tabId: number | undefined;
  try {
    let mediaFile: PageStepPayload["mediaFile"];
    let coverFile: PageStepPayload["coverFile"];
    if (input.mediaUrl) {
      const asset = await mediaSession.fetchAsset(input.mediaUrl, "video.mp4", "video/mp4");
      mediaFile = { name: asset.filename, mimeType: asset.mimeType, base64: bytesToBase64(asset.bytes) };
    }
    if (input.coverUrl) {
      const asset = await mediaSession.fetchAsset(input.coverUrl, "cover.jpg", "image/jpeg");
      coverFile = { name: asset.filename, mimeType: asset.mimeType, base64: bytesToBase64(asset.bytes) };
    }

    const tab = await openSilentBackgroundTab(targetUrl);
    tabId = tab.id;
    if (tabId === undefined) throw new Error("WORKER_TAB_ID_MISSING");

    await waitForTabComplete(tabId, 45_000);

    const payload: PageStepPayload = {
      recipeVersion: input.recipeVersion,
      platformId: input.recipe.platformId,
      loginWallSelectors: input.recipe.loginWallSelectors,
      steps: input.recipe.steps,
      title: input.title,
      content: input.content,
      tags: input.tags,
      scheduledAt: input.scheduledAt || "",
      autoPublish: input.autoPublish && input.recipe.verifiedPublish,
      mediaFile,
      coverFile,
    };

    const execPromise = chrome.scripting.executeScript({
      target: { tabId },
      func: interpretRecipeInPage,
      args: [payload],
    });
    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error("RECIPE_EXECUTION_HARD_TIMEOUT")), 300_000);
    });
    const [{ result }] = await Promise.race([execPromise, timeoutPromise]);
    const outcome = result as PageExecutionOutcome | undefined;

    if (!outcome) {
      return {
        platformId: input.recipe.platformId,
        displayName: input.recipe.displayName,
        engineUsed: "dom-recipe",
        recipeVersion: input.recipeVersion,
        status: "failed",
        detail: "脚本未返回执行结果",
        manageUrl: input.recipe.manageUrl,
        updatedAt: Date.now(),
      };
    }

    if (outcome.status === "failed" && outcome.failedSelectors?.length) {
      await reportDriftTelemetry(input.telemetryUrl, {
        platformId: input.recipe.platformId,
        recipeVersion: input.recipeVersion,
        stepId: outcome.stepReached,
        failedSelectors: outcome.failedSelectors,
        pagePath: outcome.pagePath || "",
      });
    }

    return {
      platformId: input.recipe.platformId,
      displayName: input.recipe.displayName,
      engineUsed: "dom-recipe",
      recipeVersion: input.recipeVersion,
      status: outcome.status,
      scheduledAt: input.scheduledAt,
      stepReached: outcome.stepReached,
      detail: outcome.detail,
      manageUrl: input.recipe.manageUrl,
      updatedAt: Date.now(),
    };
  } catch (error) {
    return {
      platformId: input.recipe.platformId,
      displayName: input.recipe.displayName,
      engineUsed: "dom-recipe",
      recipeVersion: input.recipeVersion,
      status: "failed",
      detail: error instanceof Error ? error.message : String(error),
      manageUrl: input.recipe.manageUrl,
      updatedAt: Date.now(),
    };
  } finally {
    mediaSession.dispose();
    if (tabId !== undefined) {
      scheduleTabClose(tabId, 1000);
    }
  }
}
