/**
 * X Articles 2026 编辑器适配（https://x.com/compose/articles）。
 * 支持封面上传、自动点「撰写」、零运行时依赖与两步确认弹窗回执。
 */
import type { ArticleData, FileData, SyncData } from "~sync/common";

export async function ArticleXArticle(data: SyncData) {
  const articleData = data.data as ArticleData;
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  function isLoginRequired(): boolean {
    if (/\/i\/flow\/login|\/login(?:[/?#]|$)/i.test(location.href)) return true;
    return Boolean(document.querySelector('[data-testid="loginButton"], a[href="/login"]'));
  }

  async function waitForElement<T extends Element>(selector: string, timeout = 15000): Promise<T | null> {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const el = document.querySelector<T>(selector);
      if (el) return el;
      await sleep(300);
    }
    return null;
  }

  async function readCoverFile(cover: FileData): Promise<File | null> {
    const reader = (
      window as unknown as {
        __ppReadBridgeFile?: (
          item: { url?: string; originUrl?: string; name?: string; type?: string },
          name: string,
          type: string,
        ) => Promise<File | null>;
      }
    ).__ppReadBridgeFile;
    if (typeof reader === "function") {
      const direct = await reader(cover, cover.name || "cover.png", cover.type || "image/png").catch(() => null);
      if (direct) return direct;
    }
    try {
      const res = await fetch(cover.url);
      if (!res.ok) return null;
      const blob = await res.blob();
      return blob.size > 0
        ? new File([blob], cover.name || "cover.png", { type: cover.type || blob.type || "image/png" })
        : null;
    } catch {
      return null;
    }
  }

  function setControlValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
    const prototype =
      element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    element.focus();
    if (setter) setter.call(element, value);
    else element.value = value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function fillEditableText(element: HTMLElement, value: string): void {
    element.focus();
    element.textContent = value;
    element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function pasteBody(element: HTMLElement, html: string, markdown: string): void {
    element.focus();
    const plain = markdown?.trim() || new DOMParser().parseFromString(html || "", "text/html").body.textContent || "";
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    if (html) pasteEvent.clipboardData?.setData("text/html", html);
    pasteEvent.clipboardData?.setData("text/plain", plain);
    element.dispatchEvent(pasteEvent);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  async function tryUploadCover(cover?: FileData): Promise<void> {
    if (!cover?.url) return;
    try {
      let input = document.querySelector<HTMLInputElement>('input[type="file"][accept*="image"], input[type="file"]');
      if (!input) {
        const addCoverBtn = Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"]')).find((el) =>
          /添加封面|Add cover|Upload cover/i.test((el.textContent || el.getAttribute("aria-label") || "").trim()),
        );
        addCoverBtn?.click();
        await sleep(900);
        input = document.querySelector<HTMLInputElement>('input[type="file"][accept*="image"], input[type="file"]');
      }
      if (!input) return;
      const file = await readCoverFile(cover);
      if (!file) return;
      const dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await sleep(2500);
      const applyBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((b) =>
        /^(应用|保存|确认|完成|Apply|Save|Done)$/i.test((b.textContent || "").trim()),
      );
      if (applyBtn && !applyBtn.disabled) {
        applyBtn.click();
        await sleep(1200);
      }
    } catch {
      // 封面上传失败不阻断正文填充
    }
  }

  try {
    await sleep(1200);
    if (isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }

    // 若仍在 /compose/articles 列表页，自动点击「撰写 / Write」进入草稿编辑器
    if (!/\/compose\/articles\/edit\//i.test(location.href)) {
      const writeBtn = Array.from(document.querySelectorAll<HTMLElement>('button, a, [role="button"]')).find((el) =>
        /^(撰写|写文章|新建文章|Write|Create)$/i.test((el.textContent || el.getAttribute("aria-label") || "").trim()),
      );
      if (writeBtn) {
        writeBtn.click();
        await sleep(2500);
      }
    }

    const titleSelector =
      'textarea[placeholder="添加标题"], input[placeholder*="Title"], textarea[placeholder*="Title"], input[placeholder*="标题"], textarea[placeholder*="标题"], [contenteditable="true"][aria-label*="Title"], [contenteditable="true"][aria-label*="标题"]';
    const titleEl = await waitForElement<HTMLElement | HTMLInputElement | HTMLTextAreaElement>(titleSelector, 15_000);
    const bodyEl = await waitForElement<HTMLElement>(
      '[role="textbox"][aria-label*="文章正文"], div[data-contents="true"], [contenteditable="true"][aria-label*="Body"], [contenteditable="true"][aria-label*="正文"], [contenteditable="true"]',
      15_000,
    );
    if (!titleEl || !bodyEl) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "composer_not_found",
      };
    }

    await tryUploadCover(articleData.cover);

    if (titleEl instanceof HTMLInputElement || titleEl instanceof HTMLTextAreaElement) {
      setControlValue(titleEl, articleData.title || "");
    } else {
      fillEditableText(titleEl, articleData.title || "");
    }
    await sleep(400);

    pasteBody(bodyEl, articleData.htmlContent || "", articleData.markdownContent || "");
    await sleep(2500);

    if (data.isAutoPublish !== true) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "draft_saved" };
    }

    const findPubButton = (scope: Document | Element) =>
      Array.from(scope.querySelectorAll<HTMLButtonElement>("button, [role='button']")).find((button) => {
        const text = (button.textContent || "").trim();
        return (
          /^(发布|發佈|Publish|Post)$/i.test(text) &&
          !button.disabled &&
          button.getAttribute("aria-disabled") !== "true"
        );
      });

    let topPub: HTMLButtonElement | undefined;
    for (let i = 0; i < 10; i += 1) {
      topPub = findPubButton(document);
      if (topPub) break;
      await sleep(1000);
    }
    if (!topPub) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_button_disabled" };
    }

    topPub.click();
    await sleep(2000);

    // X Articles 2026 两步发布：点击顶栏「发布」后弹出「发布文章」确认弹窗，需再次点击弹窗内「发布」
    const modal = document.querySelector('[role="dialog"]');
    if (modal) {
      const modalPub = findPubButton(modal);
      if (modalPub) {
        modalPub.click();
      }
    }

    let confirmed = false;
    let postUrl: string | undefined;
    const statusPathRe = /^\/[^/]+\/status\/\d+/;
    for (let i = 0; i < 25; i += 1) {
      await sleep(1000);
      if (statusPathRe.test(location.pathname)) {
        confirmed = true;
        postUrl = location.href;
        break;
      }
      const noticeNodes = Array.from(
        document.querySelectorAll('[role="status"], [role="alert"], [data-testid="toast"]'),
      );
      const noticeText = noticeNodes.map((n) => n.textContent || "").join(" ");
      const statusLink = noticeNodes
        .map((n) => n.querySelector('a[href*="/status/"]'))
        .find((el): el is HTMLAnchorElement => el instanceof HTMLAnchorElement);
      if (statusLink?.href) {
        postUrl = statusLink.href;
        confirmed = true;
        break;
      }
      if (/已发布|文章已发布|published|post was sent/i.test(noticeText)) {
        confirmed = true;
        break;
      }
    }

    return {
      postpilotPrepared: true,
      postpilotPublished: confirmed,
      ...(postUrl ? { postpilotUrl: postUrl } : {}),
      postpilotReason: confirmed ? "published_confirmed" : "publish_unconfirmed",
    };
  } catch (error) {
    console.error("X 长文发布出错:", error);
    return {
      postpilotPrepared: false,
      postpilotPublished: false,
      postpilotReason: isLoginRequired() ? "login_required" : "upload_failed",
    };
  }
}
