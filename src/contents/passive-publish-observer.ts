import type { PlasmoCSConfig } from "plasmo";
import {
  PASSIVE_CAPTURE_STORAGE_KEY,
  buildPassiveCapturePayload,
  computePassiveCaptureHash,
  isPassiveCaptureHostDenied,
  resolvePassiveCapturePlatform,
} from "~postpilot/passive-capture-policy";

export const config: PlasmoCSConfig = {
  matches: [
    "https://x.com/*",
    "https://twitter.com/*",
    "https://creator.xiaohongshu.com/*",
    "https://zhuanlan.zhihu.com/*",
    "https://www.zhihu.com/*",
    "https://weibo.com/*",
    "https://mp.weixin.qq.com/*",
    "https://web.okjike.com/*",
  ],
  run_at: "document_idle",
};

const PASSIVE_CONFIRM_DELAY_MS = 2_500;
const DEDUPE_WINDOW_MS = 60_000;

const SUBMIT_LABEL_RE = /^(?:post|publish|发帖|发布|发表|发送|发布笔记|发布文章|发布想法|发表文章|立即发布)$/i;
const EXCLUDED_LABEL_RE = /(?:取消|草稿|保存草稿|cancel|draft|save draft|discard)/i;
const CONFIRM_TOAST_RE = /(?:posted|published|sent|your post was sent|发布成功|发送成功|发表成功|已发布|已发送)/i;

interface ComposerSnapshot {
  platform: string;
  initialUrl: string;
  title: string;
  content: string;
  imageUrls: string[];
  composerEl: HTMLElement | null;
}

let listenersAttached = false;
const recentEmits = new Map<string, number>();

function isEditableElement(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el.tagName === "TEXTAREA") return true;
  if (el.isContentEditable) return true;
  return el.getAttribute("role") === "textbox";
}

function getElementText(el: HTMLElement | null): string {
  if (!el) return "";
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
    return el.value.trim();
  }
  return (el.innerText || el.textContent || "").trim();
}

function findActiveComposer(anchor: Element | null): HTMLElement | null {
  const active = document.activeElement;
  if (isEditableElement(active) && getElementText(active).length > 0) {
    return active;
  }

  const container = anchor?.closest("form, [role='dialog'], main, section, article") ?? document.body;

  const selectors = [
    "[data-testid='tweetTextarea_0']",
    "[data-testid='tweetTextarea_0RichTextInputContainer'] [contenteditable='true']",
    "textarea[placeholder]",
    "[contenteditable='true'][role='textbox']",
    ".ProseMirror[contenteditable='true']",
    ".public-DraftEditor-content[contenteditable='true']",
    "[contenteditable='true']",
    "textarea",
  ];

  for (const selector of selectors) {
    const candidates = Array.from(container.querySelectorAll<HTMLElement>(selector));
    for (const candidate of candidates) {
      if (getElementText(candidate).length >= 8) {
        return candidate;
      }
    }
  }
  return null;
}

function findComposerTitle(composerEl: HTMLElement | null): string {
  const scope = composerEl?.closest("form, [role='dialog'], main, section") ?? document;
  const titleSelectors = [
    "input[placeholder*='标题']",
    "textarea[placeholder*='标题']",
    "input[placeholder*='Title' i]",
    "input[name='title']",
    "#title",
  ];
  for (const selector of titleSelectors) {
    const el = scope.querySelector<HTMLElement>(selector);
    const text = getElementText(el);
    if (text) return text;
  }
  return "";
}

function findComposerImages(composerEl: HTMLElement | null): string[] {
  const scope = composerEl?.closest("form, [role='dialog'], main, section") ?? document;
  const imgs = Array.from(scope.querySelectorAll<HTMLImageElement>("img[src^='https://']"));
  const urls: string[] = [];
  for (const img of imgs) {
    const src = img.currentSrc || img.src;
    if (!src.startsWith("https://")) continue;
    if (img.width > 0 && img.width < 48 && img.height > 0 && img.height < 48) continue;
    urls.push(src);
    if (urls.length >= 9) break;
  }
  return urls;
}

function hasConfirmationToast(): boolean {
  const nodes = document.querySelectorAll<HTMLElement>(
    "[role='alert'], [role='status'], [class*='toast' i], [class*='notice' i], [class*='message' i]",
  );
  for (const node of Array.from(nodes)) {
    const text = (node.innerText || node.textContent || "").trim();
    if (text && text.length <= 160 && CONFIRM_TOAST_RE.test(text)) {
      return true;
    }
  }
  return false;
}

function isDuplicateRecentEmit(hash: string, nowMs: number): boolean {
  for (const [key, ts] of Array.from(recentEmits.entries())) {
    if (nowMs - ts > DEDUPE_WINDOW_MS) {
      recentEmits.delete(key);
    }
  }
  const prev = recentEmits.get(hash);
  if (typeof prev === "number" && nowMs - prev <= DEDUPE_WINDOW_MS) {
    return true;
  }
  recentEmits.set(hash, nowMs);
  return false;
}

function captureAndScheduleEmit(anchor: Element | null): void {
  const initialUrl = window.location.href;
  const platform = resolvePassiveCapturePlatform(initialUrl);
  if (!platform) return;

  const composerEl = findActiveComposer(anchor);
  const content = getElementText(composerEl);
  if (content.length < 8) return;

  const snapshot: ComposerSnapshot = {
    platform,
    initialUrl,
    title: findComposerTitle(composerEl),
    content,
    imageUrls: findComposerImages(composerEl),
    composerEl,
  };

  window.setTimeout(() => {
    const currentUrl = window.location.href;
    if (isPassiveCaptureHostDenied(currentUrl)) return;

    const urlChanged = currentUrl !== snapshot.initialUrl;
    const currentTextLen = snapshot.composerEl?.isConnected ? getElementText(snapshot.composerEl).length : 0;
    const composerCleared =
      !snapshot.composerEl?.isConnected || currentTextLen < Math.max(8, Math.floor(snapshot.content.length * 0.35));
    const toastConfirmed = hasConfirmationToast();

    if (!urlChanged && !composerCleared && !toastConfirmed) return;

    const payload = buildPassiveCapturePayload({
      originPlatform: resolvePassiveCapturePlatform(currentUrl) ?? snapshot.platform,
      sourceUrl: currentUrl,
      title: snapshot.title,
      content: snapshot.content,
      imageUrls: snapshot.imageUrls,
    });
    if (!payload) return;

    const dedupeHash = computePassiveCaptureHash(`${payload.originPlatform}|${payload.title}|${payload.content}`);
    if (isDuplicateRecentEmit(dedupeHash, Date.now())) return;

    try {
      const maybePromise = chrome.runtime.sendMessage({
        action: "POSTPILOT_PASSIVE_CAPTURE",
        payload,
      });
      if (maybePromise && typeof maybePromise.catch === "function") {
        maybePromise.catch(() => {});
      }
    } catch {
      // Ignore transient extension context invalidation
    }
  }, PASSIVE_CONFIRM_DELAY_MS);
}

function isSubmitButton(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const btn = target.closest<HTMLElement>("button, [role='button'], input[type='submit'], a[role='button']");
  if (!btn) return null;
  if ((btn as HTMLButtonElement).disabled || btn.getAttribute("aria-disabled") === "true") {
    return null;
  }

  const label = (
    btn.getAttribute("aria-label") ||
    (btn instanceof HTMLInputElement ? btn.value : btn.innerText || btn.textContent) ||
    ""
  )
    .replace(/\s+/g, " ")
    .trim();

  if (!label || EXCLUDED_LABEL_RE.test(label)) return null;
  const testId = btn.getAttribute("data-testid") || "";
  if (testId === "tweetButton" || testId === "tweetButtonInline") return btn;
  return SUBMIT_LABEL_RE.test(label) ? btn : null;
}

function handleDocumentClick(event: MouseEvent): void {
  if (!event.isTrusted) return;
  const btn = isSubmitButton(event.target);
  if (!btn) return;
  captureAndScheduleEmit(btn);
}

function handleDocumentKeydown(event: KeyboardEvent): void {
  if (!event.isTrusted) return;
  if (!(event.ctrlKey || event.metaKey) || event.key !== "Enter") return;
  const target = event.target instanceof Element ? event.target : document.activeElement;
  if (!isEditableElement(target)) return;
  captureAndScheduleEmit(target);
}

function enablePassiveObserver(): void {
  if (listenersAttached) return;
  listenersAttached = true;
  document.addEventListener("click", handleDocumentClick, true);
  document.addEventListener("keydown", handleDocumentKeydown, true);
}

function disablePassiveObserver(): void {
  if (!listenersAttached) return;
  listenersAttached = false;
  document.removeEventListener("click", handleDocumentClick, true);
  document.removeEventListener("keydown", handleDocumentKeydown, true);
}

async function bootstrapPassiveObserver(): Promise<void> {
  if (isPassiveCaptureHostDenied(window.location.href)) return;
  if (!resolvePassiveCapturePlatform(window.location.href)) return;
  if (typeof chrome === "undefined" || !chrome.storage?.local?.get) return;

  try {
    const bag = await chrome.storage.local.get(PASSIVE_CAPTURE_STORAGE_KEY);
    if (bag?.[PASSIVE_CAPTURE_STORAGE_KEY] === true) {
      enablePassiveObserver();
    }
  } catch {
    // Keep strictly disabled when storage read fails
  }

  chrome.storage.onChanged?.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    if (!(PASSIVE_CAPTURE_STORAGE_KEY in changes)) return;
    if (changes[PASSIVE_CAPTURE_STORAGE_KEY]?.newValue === true) {
      enablePassiveObserver();
    } else {
      disablePassiveObserver();
    }
  });
}

void bootstrapPassiveObserver();
