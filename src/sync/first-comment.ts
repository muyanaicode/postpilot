// Browser-Native Auto First-Comment CTA Injector for PostPilot.
// Runs inside the non-focused background publish worker tab right after a live post succeeds
// (or when the 24/7 scheduler triggers a deferred follow-up comment on a concrete published URL).
// Non-destructive invariant: comment failures NEVER fail or re-publish the already-succeeded main post.

export type FirstCommentStatus = "pending" | "posted" | "scheduled_followup" | "skipped" | "failed";

export interface FirstCommentExecutionResult {
  ok: boolean;
  status: "posted" | "skipped" | "failed";
  reason: string;
}

const STUDIO_ONLY_URL_RE =
  /\/(?:publish\/publish|upload\/video\/frame|creator-micro\/content\/upload|tiktokstudio\/upload|creator\/content|mp\.weixin\.qq\.com)/i;

const DIRECT_POST_PATTERNS: Array<{ match: RegExp; platforms?: string[] }> = [
  { match: /^https?:\/\/(?:www\.)?youtu\.be\/[A-Za-z0-9_-]{6,}/i },
  { match: /^https?:\/\/(?:www\.|m\.)?youtube\.com\/(?:watch\?.*v=[A-Za-z0-9_-]{6,}|shorts\/[A-Za-z0-9_-]{6,})/i },
  { match: /^https?:\/\/(?:www\.)?bilibili\.com\/video\/BV[A-Za-z0-9]+/i },
  { match: /^https?:\/\/(?:x\.com|twitter\.com)\/[^/]+\/status\/\d+/i },
  { match: /^https?:\/\/(?:www\.)?linkedin\.com\/(?:feed\/update\/|posts\/)/i },
  { match: /^https?:\/\/(?:www\.)?xiaohongshu\.com\/(?:explore|discovery\/item)\/[A-Za-z0-9]+/i },
  { match: /^https?:\/\/(?:www\.)?douyin\.com\/video\/\d+/i },
  { match: /^https?:\/\/(?:www\.|zhuanlan\.)?zhihu\.com\/(?:zvideo\/\d+|p\/\d+|pin\/\d+)/i },
  { match: /^https?:\/\/(?:www\.)?threads\.(?:com|net)\/@[^/]+\/post\/[A-Za-z0-9_-]+/i },
  { match: /^https?:\/\/(?:www\.)?weibo\.com\/\d+\/[A-Za-z0-9]+/i },
];

const IN_PLACE_FEED_HOST_RE: Record<string, RegExp> = {
  DYNAMIC_X: /^https?:\/\/(?:www\.)?(?:x\.com|twitter\.com)(?:\/|$)/i,
  VIDEO_X: /^https?:\/\/(?:www\.)?(?:x\.com|twitter\.com)(?:\/|$)/i,
  DYNAMIC_LINKEDIN: /^https?:\/\/(?:www\.)?linkedin\.com(?:\/|$)/i,
  DYNAMIC_THREADS: /^https?:\/\/(?:www\.)?threads\.(?:com|net)(?:\/|$)/i,
  DYNAMIC_WEIBO: /^https?:\/\/(?:www\.)?weibo\.com(?:\/|$)/i,
};

export function isDirectPublicPostUrl(_platformName: string, url?: string): boolean {
  const raw = (url || "").trim();
  if (!raw || STUDIO_ONLY_URL_RE.test(raw)) return false;
  return DIRECT_POST_PATTERNS.some((entry) => entry.match.test(raw));
}

async function waitForCommentTabLoad(tabId: number, timeoutMs = 20_000): Promise<void> {
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      resolve();
    };
    const onUpdated = (id: number, change: chrome.tabs.TabChangeInfo) => {
      if (id === tabId && change.status === "complete") finish();
    };
    const onRemoved = (id: number) => {
      if (id === tabId) finish();
    };
    const timer = setTimeout(finish, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs
      .get(tabId)
      .then((tab) => {
        if (tab?.status === "complete") finish();
      })
      .catch(finish);
  });
}

async function injectedFirstCommentRunner(
  platformName: string,
  commentText: string,
): Promise<FirstCommentExecutionResult> {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const deadline = Date.now() + 20_000;

  const isVisible = (el: Element | null): el is HTMLElement => {
    if (!el || !(el instanceof HTMLElement)) return false;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 4 && rect.height > 4 && style.visibility !== "hidden" && style.display !== "none";
  };

  const queryDeep = <T extends Element>(root: ParentNode, selector: string): T | null => {
    const direct = root.querySelector<T>(selector);
    if (direct) return direct;
    const nodes = root.querySelectorAll("*");
    for (const node of nodes) {
      const sr = (node as HTMLElement).shadowRoot;
      if (sr) {
        const hit = queryDeep<T>(sr, selector);
        if (hit) return hit;
      }
    }
    return null;
  };

  const fillEditor = async (editor: HTMLElement, text: string): Promise<boolean> => {
    editor.focus();
    await sleep(120);
    if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
      const proto = editor instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(editor, text);
      else editor.value = text;
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      editor.dispatchEvent(new Event("change", { bubbles: true }));
      return editor.value.trim().length > 0;
    }
    const dt = new DataTransfer();
    dt.setData("text/plain", text);
    editor.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt }));
    await sleep(120);
    if (!(editor.innerText || editor.textContent || "").trim()) {
      document.execCommand("insertText", false, text);
      await sleep(100);
    }
    if (!(editor.innerText || editor.textContent || "").trim()) {
      editor.textContent = text;
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    }
    return (editor.innerText || editor.textContent || "").trim().length > 0;
  };

  const clickEnabledButton = (candidates: Array<Element | null | undefined>, labelRe?: RegExp): boolean => {
    for (const el of candidates) {
      if (!isVisible(el)) continue;
      if (el instanceof HTMLButtonElement && el.disabled) continue;
      if (el.getAttribute("aria-disabled") === "true") continue;
      if (labelRe && !labelRe.test((el.textContent || el.getAttribute("aria-label") || "").trim())) continue;
      el.click();
      return true;
    }
    return false;
  };

  try {
    await sleep(1200);

    if (platformName === "DYNAMIC_X" || platformName === "VIDEO_X") {
      const findXReplyEditor = (): HTMLElement | null => {
        const byTestId = document.querySelector<HTMLElement>('[data-testid="tweetTextarea_0"]');
        if (isVisible(byTestId)) return byTestId;
        const candidates = Array.from(
          document.querySelectorAll<HTMLElement>(
            'div[role="textbox"][contenteditable="true"], [aria-label*="Post your reply" i][contenteditable="true"], [aria-label*="发布你的回复"][contenteditable="true"], [aria-label*="回复"][contenteditable="true"]',
          ),
        );
        return (
          candidates.find((el) => {
            if (!isVisible(el)) return false;
            const aria = (el.getAttribute("aria-label") || "").toLowerCase();
            if (aria.includes("search") || aria.includes("搜索")) return false;
            return true;
          }) ?? null
        );
      };

      // Status pages mount the inline reply composer asynchronously; wait before falling back to clicking reply icon.
      let editor: HTMLElement | null = null;
      const inlineWaitDeadline = Math.min(deadline, Date.now() + 6000);
      while (Date.now() < inlineWaitDeadline) {
        editor = findXReplyEditor();
        if (editor) break;
        await sleep(300);
      }
      if (!isVisible(editor)) {
        const replyBtn =
          document.querySelector<HTMLElement>('article[data-testid="tweet"] [data-testid="reply"]') ??
          Array.from(document.querySelectorAll<HTMLElement>("article button[aria-label]")).find(
            (b) => isVisible(b) && /(?:^|\b)reply(?:\b|$)|回复/i.test(b.getAttribute("aria-label") || ""),
          ) ??
          null;
        if (isVisible(replyBtn)) {
          replyBtn.click();
          while (Date.now() < deadline) {
            editor = findXReplyEditor();
            if (isVisible(editor)) break;
            await sleep(300);
          }
        }
      }
      if (!isVisible(editor)) return { ok: false, status: "skipped", reason: "x_reply_editor_not_found" };
      if (!(await fillEditor(editor, commentText)))
        return { ok: false, status: "failed", reason: "x_reply_fill_failed" };
      await sleep(600);
      const scopeRoot =
        editor.closest<HTMLElement>('[role="dialog"], [data-testid="inline_reply_offscreen"], form, main') ?? document;
      const fallbackBtns = Array.from(scopeRoot.querySelectorAll<HTMLElement>('button, div[role="button"]')).filter(
        (b) => /^(?:Reply|Post|回复|发帖|发布)$/i.test((b.textContent || "").trim()),
      );
      const sent = clickEnabledButton([
        document.querySelector('[data-testid="tweetButton"]'),
        document.querySelector('[data-testid="tweetButtonInline"]'),
        ...fallbackBtns,
      ]);
      if (!sent) return { ok: false, status: "failed", reason: "x_reply_submit_not_ready" };
      const confirmDeadline = Date.now() + 5000;
      while (Date.now() < confirmDeadline) {
        await sleep(400);
        const toastText = Array.from(
          document.querySelectorAll('[role="status"], [role="alert"], [data-testid="toast"]'),
        )
          .map((n) => n.textContent || "")
          .join(" ");
        if (/Your (?:post|reply) was sent|你的回复已发送|回复已发布|帖子已发送/i.test(toastText)) break;
        const remaining = (editor.innerText || editor.textContent || "").trim();
        if (!editor.isConnected || !remaining) break;
      }
      await sleep(600);
      return { ok: true, status: "posted", reason: "x_first_comment_posted" };
    }

    if (platformName === "DYNAMIC_LINKEDIN") {
      let editor = document.querySelector<HTMLElement>(
        '.comments-comment-box__editor .ql-editor, .comments-comment-box [contenteditable="true"]',
      );
      if (!isVisible(editor)) {
        const openBtn = Array.from(document.querySelectorAll<HTMLElement>("button")).find(
          (b) =>
            isVisible(b) &&
            (/^(Comment|评论|留言)$/i.test((b.textContent || "").trim()) ||
              /Comment|评论/i.test(b.getAttribute("aria-label") || "")),
        );
        if (openBtn) {
          openBtn.click();
          while (Date.now() < deadline) {
            editor = document.querySelector<HTMLElement>(
              '.comments-comment-box__editor .ql-editor, .comments-comment-box [contenteditable="true"]',
            );
            if (isVisible(editor)) break;
            await sleep(350);
          }
        }
      }
      if (!isVisible(editor)) return { ok: false, status: "skipped", reason: "linkedin_comment_editor_not_found" };
      if (!(await fillEditor(editor, commentText))) {
        return { ok: false, status: "failed", reason: "linkedin_comment_fill_failed" };
      }
      await sleep(600);
      const sent = clickEnabledButton([
        document.querySelector("button.comments-comment-box__submit-button--cr"),
        document.querySelector("button.comments-comment-box__submit-button"),
        ...Array.from(document.querySelectorAll<HTMLElement>(".comments-comment-box button")).filter((b) =>
          /^(Comment|Post|评论|发布)$/i.test((b.textContent || "").trim()),
        ),
      ]);
      if (!sent) return { ok: false, status: "failed", reason: "linkedin_comment_submit_not_ready" };
      await sleep(1500);
      return { ok: true, status: "posted", reason: "linkedin_first_comment_posted" };
    }

    if (platformName === "VIDEO_YOUTUBE") {
      window.scrollBy(0, 560);
      await sleep(1200);
      let placeholder: HTMLElement | null = null;
      while (Date.now() < deadline) {
        placeholder = document.querySelector<HTMLElement>("#simplebox-placeholder");
        if (isVisible(placeholder)) break;
        window.scrollBy(0, 260);
        await sleep(500);
      }
      if (!isVisible(placeholder)) return { ok: false, status: "skipped", reason: "youtube_comment_box_not_found" };
      placeholder.click();
      await sleep(500);
      const editor = document.querySelector<HTMLElement>("#contenteditable-root");
      if (!isVisible(editor)) return { ok: false, status: "skipped", reason: "youtube_comment_editor_not_found" };
      if (!(await fillEditor(editor, commentText))) {
        return { ok: false, status: "failed", reason: "youtube_comment_fill_failed" };
      }
      await sleep(600);
      const sent = clickEnabledButton([
        document.querySelector("#submit-button button"),
        document.querySelector("ytd-button-renderer#submit-button button"),
      ]);
      if (!sent) return { ok: false, status: "failed", reason: "youtube_comment_submit_not_ready" };
      await sleep(1500);
      return { ok: true, status: "posted", reason: "youtube_first_comment_posted" };
    }

    if (platformName === "VIDEO_BILIBILI") {
      window.scrollBy(0, 620);
      await sleep(1200);
      let editor: HTMLElement | null = null;
      while (Date.now() < deadline) {
        editor =
          queryDeep<HTMLElement>(document, 'div[contenteditable="true"].brt-editor') ??
          queryDeep<HTMLElement>(document, "textarea.reply-box-textarea") ??
          queryDeep<HTMLElement>(document, 'textarea[placeholder*="友善"], textarea[placeholder*="评论"]');
        if (isVisible(editor)) break;
        await sleep(500);
      }
      if (!isVisible(editor)) return { ok: false, status: "skipped", reason: "bilibili_comment_editor_not_found" };
      if (!(await fillEditor(editor, commentText))) {
        return { ok: false, status: "failed", reason: "bilibili_comment_fill_failed" };
      }
      await sleep(600);
      const sendBtn =
        queryDeep<HTMLElement>(document, "button.pub-btn") ??
        queryDeep<HTMLElement>(document, ".reply-box-send") ??
        queryDeep<HTMLElement>(document, 'button[class*="send"]');
      if (!clickEnabledButton([sendBtn])) {
        return { ok: false, status: "failed", reason: "bilibili_comment_submit_not_ready" };
      }
      await sleep(1500);
      return { ok: true, status: "posted", reason: "bilibili_first_comment_posted" };
    }

    // Generic domestic & global comment composer (Rednote, Douyin, Zhihu, Threads, Weibo)
    let genericEditor: HTMLElement | null = null;
    while (Date.now() < deadline) {
      genericEditor =
        document.querySelector<HTMLElement>(
          'textarea[placeholder*="评论"], textarea[placeholder*="Add a comment"], textarea[placeholder*="Reply"], [contenteditable="true"][placeholder*="评论"], [contenteditable="true"][aria-label*="Comment"], [contenteditable="true"][aria-label*="Reply"]',
        ) ?? null;
      if (isVisible(genericEditor)) break;
      await sleep(500);
    }
    if (!isVisible(genericEditor)) {
      return { ok: false, status: "skipped", reason: "comment_editor_not_found" };
    }
    if (!(await fillEditor(genericEditor, commentText))) {
      return { ok: false, status: "failed", reason: "comment_fill_failed" };
    }
    await sleep(500);
    const submitCandidates = Array.from(document.querySelectorAll<HTMLElement>("button, div[role='button']")).filter(
      (el) => /^(发送|发布|评论|回复|Post|Reply|Comment|Send)$/i.test((el.textContent || "").trim()),
    );
    if (!clickEnabledButton(submitCandidates)) {
      return { ok: false, status: "failed", reason: "comment_submit_not_ready" };
    }
    await sleep(1500);
    return { ok: true, status: "posted", reason: "first_comment_posted" };
  } catch (err) {
    return {
      ok: false,
      status: "failed",
      reason: err instanceof Error ? err.message.slice(0, 120) : "comment_injection_error",
    };
  }
}

export async function postFirstCommentInTab(options: {
  tabId: number;
  platformName: string;
  comment: string;
  postUrl?: string;
  navigateIfNeeded?: boolean;
}): Promise<FirstCommentExecutionResult> {
  const comment = (options.comment || "").trim();
  if (!comment) {
    return { ok: false, status: "skipped", reason: "empty_comment" };
  }
  try {
    if (options.navigateIfNeeded && isDirectPublicPostUrl(options.platformName, options.postUrl)) {
      await chrome.tabs.update(options.tabId, { url: options.postUrl, active: false });
      await waitForCommentTabLoad(options.tabId, 20_000);
    } else {
      await waitForCommentTabLoad(options.tabId, 20_000);
    }
    const tab = await chrome.tabs.get(options.tabId).catch(() => null);
    const currentUrl = tab?.url || options.postUrl || "";
    const directOk = isDirectPublicPostUrl(options.platformName, currentUrl);
    const hostRe = IN_PLACE_FEED_HOST_RE[options.platformName];
    const inPlaceOk = Boolean(hostRe?.test(currentUrl)) && !STUDIO_ONLY_URL_RE.test(currentUrl);
    if (!directOk && !inPlaceOk) {
      return { ok: false, status: "skipped", reason: "post_url_not_direct" };
    }
    const results = await chrome.scripting.executeScript({
      target: { tabId: options.tabId },
      func: injectedFirstCommentRunner,
      args: [options.platformName, comment],
    });
    const raw = results?.[0]?.result as FirstCommentExecutionResult | undefined;
    if (raw && typeof raw === "object" && typeof raw.status === "string") {
      return raw;
    }
    return { ok: false, status: "failed", reason: "comment_no_result" };
  } catch (err) {
    return {
      ok: false,
      status: "failed",
      reason: err instanceof Error ? err.message.slice(0, 120) : "comment_tab_error",
    };
  }
}
