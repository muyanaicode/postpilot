/**
 * X Articles 2026 编辑器适配（https://x.com/compose/articles）。
 * 零运行时导入（兼容 chrome.scripting.executeScript 序列化）。
 * 支持非节流轮询、Premium 门槛检测、自动点击「撰写」、封面上传（「编辑媒体」→「应用」）、
 * 正文内联图片按序插入（「插入」→「媒体」弹窗 fileInput）、以及两步确认弹窗回执提取。
 */
import type { ArticleData, FileData, SyncData } from "~sync/common";

export async function ArticleXArticle(data: SyncData) {
  const articleData = data.data as ArticleData;
  const unthrottledSleep = (globalThis as { POSTPILOT_UNTHROTTLED_SLEEP?: (ms: number) => Promise<void> })
    .POSTPILOT_UNTHROTTLED_SLEEP;
  const sleep = (ms: number) =>
    typeof unthrottledSleep === "function"
      ? unthrottledSleep(ms)
      : new Promise<void>((resolve) => setTimeout(resolve, ms));

  function isLoginRequired(): boolean {
    if (/\/i\/flow\/login|\/login(?:[/?#]|$)/i.test(location.href)) return true;
    return Boolean(document.querySelector('[data-testid="loginButton"], a[href="/login"]'));
  }

  function isPremiumRequired(): boolean {
    if (/\/i\/premium_sign_up|\/i\/verified-choose/i.test(location.href)) return true;
    const text = (document.body?.innerText || "").slice(0, 4000);
    if (
      /\/compose\/articles/i.test(location.pathname) &&
      !document.querySelector('textarea[placeholder="添加标题"], div[role="textbox"][data-testid="composer"]') &&
      /(升级到\s*Premium|订阅\s*Premium|Premium\s*专属|Upgrade to Premium|Subscribe to Premium|Write Articles with Premium)/i.test(
        text,
      )
    ) {
      return true;
    }
    return false;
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

  function dataUrlToFile(dataUrl: string, fallbackName: string): File | null {
    const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(dataUrl);
    if (!match) return null;
    const mime = (match[1] || "image/jpeg").trim();
    const isBase64 = Boolean(match[2]);
    const payload = match[3] || "";
    try {
      let bytes: Uint8Array;
      if (isBase64) {
        const binary = atob(payload);
        bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      } else {
        bytes = new TextEncoder().encode(decodeURIComponent(payload));
      }
      if (bytes.byteLength === 0) return null;
      const ext = mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : "jpg";
      const safeName = fallbackName.includes(".") ? fallbackName : `${fallbackName}.${ext}`;
      return new File([bytes], safeName, { type: mime });
    } catch {
      return null;
    }
  }

  async function readCoverFile(cover: FileData): Promise<File | null> {
    if (cover.url?.startsWith("data:")) {
      return dataUrlToFile(cover.url, cover.name || "cover.jpg");
    }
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

  async function readInlineImageFile(src: string, index: number): Promise<File | null> {
    if (!src) return null;
    if (src.startsWith("data:")) {
      return dataUrlToFile(src, `inline-${index + 1}`);
    }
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
      const direct = await reader(
        { url: src, originUrl: src, name: `inline-${index + 1}.jpg`, type: "image/jpeg" },
        `inline-${index + 1}.jpg`,
        "image/jpeg",
      ).catch(() => null);
      if (direct) return direct;
    }
    try {
      const res = await fetch(src);
      if (!res.ok) return null;
      const blob = await res.blob();
      if (blob.size === 0) return null;
      const mime = blob.type || "image/jpeg";
      const ext = mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : "jpg";
      return new File([blob], `inline-${index + 1}.${ext}`, { type: mime });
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

  function moveCaretToEnd(element: HTMLElement): void {
    element.focus();
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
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

  function pasteTextSegment(element: HTMLElement, text: string): void {
    if (!text) return;
    moveCaretToEnd(element);
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    pasteEvent.clipboardData?.setData("text/plain", text);
    element.dispatchEvent(pasteEvent);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function buildBodySegments(
    html: string,
    markdown: string,
  ): Array<{ kind: "text"; text: string } | { kind: "image"; src: string }> {
    const segments: Array<{ kind: "text"; text: string } | { kind: "image"; src: string }> = [];
    if (html) {
      const doc = new DOMParser().parseFromString(html, "text/html");
      const hasImages = doc.body.querySelectorAll("img[src]").length > 0;
      if (hasImages) {
        const textBuf: string[] = [];
        const flushText = () => {
          const joined = textBuf
            .join("\n\n")
            .replace(/\n{3,}/g, "\n\n")
            .trim();
          textBuf.length = 0;
          if (joined) segments.push({ kind: "text", text: `${joined}\n` });
        };
        const walk = (node: Node) => {
          if (node.nodeType === Node.ELEMENT_NODE) {
            const el = node as Element;
            const tag = el.tagName.toLowerCase();
            if (tag === "img") {
              const src = (el.getAttribute("src") || "").trim();
              if (src) {
                flushText();
                segments.push({ kind: "image", src });
              }
              return;
            }
            if (el.querySelector("img[src]")) {
              for (const child of Array.from(el.childNodes)) walk(child);
              return;
            }
            if (/^(p|div|h1|h2|h3|h4|h5|h6|li|blockquote|pre|figcaption)$/.test(tag)) {
              const t = (el.textContent || "").trim();
              if (t) textBuf.push(t);
              return;
            }
            for (const child of Array.from(el.childNodes)) walk(child);
          } else if (node.nodeType === Node.TEXT_NODE) {
            const t = (node.textContent || "").trim();
            if (t) textBuf.push(t);
          }
        };
        for (const child of Array.from(doc.body.childNodes)) walk(child);
        flushText();
        return segments;
      }
    }
    const fallbackText =
      markdown?.trim() || new DOMParser().parseFromString(html || "", "text/html").body.textContent || "";
    if (fallbackText) segments.push({ kind: "text", text: fallbackText });
    return segments;
  }

  function countBodyImages(scope: Element): number {
    return scope.querySelectorAll('img[src^="blob:"], img[src*="pbs.twimg.com/media/"]').length;
  }

  function findCoverFileInput(): HTMLInputElement | null {
    return (
      document.querySelector<HTMLInputElement>('input[type="file"][data-testid="fileInput"]:not([accept*="video"])') ||
      Array.from(document.querySelectorAll<HTMLInputElement>('input[type="file"][accept*="image"]')).find(
        (el) => !el.closest('[role="dialog"]'),
      ) ||
      document.querySelector<HTMLInputElement>('input[type="file"][accept*="image"], input[type="file"]')
    );
  }

  async function tryUploadCover(cover?: FileData): Promise<void> {
    if (!cover?.url) return;
    try {
      let input = findCoverFileInput();
      if (!input) {
        const addCoverBtn = Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"]')).find((el) =>
          /添加封面|Add cover|Upload cover/i.test((el.textContent || el.getAttribute("aria-label") || "").trim()),
        );
        addCoverBtn?.click();
        await sleep(900);
        input = findCoverFileInput();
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

      // X Articles 2026 封面弹窗「编辑媒体」→ 点击「应用」确认裁剪
      const editDialog = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).find((dlg) =>
        /编辑媒体|Edit media/i.test(dlg.textContent || ""),
      );
      const dialogScope = editDialog || document.querySelector<HTMLElement>('[role="dialog"]');
      if (dialogScope) {
        for (let i = 0; i < 15; i += 1) {
          const applyBtn = Array.from(dialogScope.querySelectorAll<HTMLButtonElement>("button")).find(
            (b) =>
              /^(应用|保存|确认|完成|Apply|Save|Done)$/i.test((b.textContent || "").trim()) &&
              !b.disabled &&
              b.getAttribute("aria-disabled") !== "true",
          );
          if (applyBtn) {
            applyBtn.click();
            await sleep(1200);
            break;
          }
          await sleep(400);
        }
      }
    } catch {
      // 封面上传失败不阻断正文填充
    }
  }

  /**
   * 2026 X Articles 内联插图唯一稳定路径（严禁直接点「添加照片或视频」，否则会劫持封面「编辑媒体」弹窗）：
   * 点击顶栏 button[aria-label="添加媒体内容"]（「插入」）→ 点击 menuitem「媒体」→
   * 向 [role="dialog"] input[data-testid="fileInput"]（accept 含 video）注入 File。
   */
  async function insertInlineImageAtCaret(bodyEl: HTMLElement, file: File): Promise<boolean> {
    const beforeCount = countBodyImages(bodyEl);
    moveCaretToEnd(bodyEl);
    await sleep(200);

    const insertBtn =
      document.querySelector<HTMLElement>('button[aria-label="添加媒体内容"]') ||
      Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"]')).find((el) =>
        /^(插入|Insert)$/i.test((el.textContent || el.getAttribute("aria-label") || "").trim()),
      );
    if (!insertBtn) return false;
    insertBtn.click();
    await sleep(500);

    const mediaMenuItem = Array.from(
      document.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menu"] button, [role="menu"] [role="option"]'),
    ).find((el) => /^(媒体|Media|照片或视频|Photos? or videos?)$/i.test((el.textContent || "").trim()));
    if (!mediaMenuItem) {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      return false;
    }
    mediaMenuItem.click();

    let modalInput: HTMLInputElement | null = null;
    for (let i = 0; i < 20; i += 1) {
      await sleep(300);
      modalInput =
        document.querySelector<HTMLInputElement>('[role="dialog"] input[data-testid="fileInput"][accept*="video"]') ||
        document.querySelector<HTMLInputElement>('[role="dialog"] input[data-testid="fileInput"]') ||
        document.querySelector<HTMLInputElement>('[role="dialog"] input[type="file"]');
      if (modalInput) break;
    }
    if (!modalInput) {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      return false;
    }

    const dt = new DataTransfer();
    dt.items.add(file);
    modalInput.files = dt.files;
    modalInput.dispatchEvent(new Event("change", { bubbles: true }));
    modalInput.dispatchEvent(new Event("input", { bubbles: true }));

    for (let i = 0; i < 30; i += 1) {
      await sleep(500);
      if (countBodyImages(bodyEl) > beforeCount) {
        await sleep(600);
        return true;
      }
    }
    return false;
  }

  async function waitForInlineMediaSettled(bodyEl: HTMLElement, timeoutMs = 45_000): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const pendingBlobs = bodyEl.querySelectorAll('img[src^="blob:"]').length;
      const uploadingProgress = bodyEl.querySelector('progress, [aria-label*="正在上传"], [aria-label*="Uploading"]');
      if (pendingBlobs === 0 && !uploadingProgress) return;
      await sleep(700);
    }
  }

  async function insertBodyWithInlineImages(
    bodyEl: HTMLElement,
    html: string,
    markdown: string,
  ): Promise<{ inlineInserted: number; inlineTotal: number }> {
    const segments = buildBodySegments(html, markdown);
    const imageSegments = segments.filter((s) => s.kind === "image");
    if (imageSegments.length === 0) {
      pasteBody(bodyEl, html, markdown);
      return { inlineInserted: 0, inlineTotal: 0 };
    }
    let inserted = 0;
    let imgIdx = 0;
    for (const seg of segments) {
      if (seg.kind === "text") {
        pasteTextSegment(bodyEl, seg.text);
        await sleep(300);
      } else {
        const file = await readInlineImageFile(seg.src, imgIdx);
        imgIdx += 1;
        if (file) {
          const ok = await insertInlineImageAtCaret(bodyEl, file);
          if (ok) inserted += 1;
        }
      }
    }
    await waitForInlineMediaSettled(bodyEl);
    return { inlineInserted: inserted, inlineTotal: imageSegments.length };
  }

  try {
    await sleep(1200);
    if (isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }
    if (isPremiumRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "premium_required" };
    }

    // 若仍在 /compose/articles 列表页，自动点击「撰写 / Write」进入草稿编辑器
    if (!/\/compose\/articles\/edit\//i.test(location.href)) {
      const writeBtn =
        document.querySelector<HTMLElement>('a[data-testid="empty_state_button_text"]') ||
        document.querySelector<HTMLElement>('button[aria-label="create"]') ||
        Array.from(document.querySelectorAll<HTMLElement>('button, a, [role="button"]')).find((el) =>
          /^(撰写|写文章|新建文章|Write|Create)$/i.test((el.textContent || el.getAttribute("aria-label") || "").trim()),
        );
      if (writeBtn) {
        writeBtn.click();
        await sleep(2500);
      }
    }

    if (isPremiumRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "premium_required" };
    }

    const titleSelector =
      'textarea[placeholder="添加标题"], input[placeholder*="Title"], textarea[placeholder*="Title"], input[placeholder*="标题"], textarea[placeholder*="标题"], [contenteditable="true"][aria-label*="Title"], [contenteditable="true"][aria-label*="标题"]';
    const titleEl = await waitForElement<HTMLElement | HTMLInputElement | HTMLTextAreaElement>(titleSelector, 15_000);
    const bodyEl = await waitForElement<HTMLElement>(
      'div[role="textbox"][data-testid="composer"], [role="textbox"][aria-label*="文章正文"], div[data-contents="true"], [contenteditable="true"][aria-label*="Body"], [contenteditable="true"][aria-label*="正文"], [contenteditable="true"]',
      15_000,
    );
    if (!titleEl || !bodyEl) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired()
          ? "login_required"
          : isPremiumRequired()
            ? "premium_required"
            : "composer_not_found",
      };
    }

    await tryUploadCover(articleData.cover);

    if (titleEl instanceof HTMLInputElement || titleEl instanceof HTMLTextAreaElement) {
      setControlValue(titleEl, articleData.title || "");
    } else {
      fillEditableText(titleEl, articleData.title || "");
    }
    await sleep(400);

    await insertBodyWithInlineImages(bodyEl, articleData.htmlContent || "", articleData.markdownContent || "");
    await sleep(2000);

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
    for (let i = 0; i < 15; i += 1) {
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
    const modal = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).find((dlg) =>
      /发布文章|Publish article|Publish post/i.test(dlg.textContent || ""),
    );
    const confirmModal = modal || document.querySelector<HTMLElement>('[role="dialog"]');
    if (confirmModal) {
      const modalPub = findPubButton(confirmModal);
      if (modalPub) {
        modalPub.click();
      }
    }

    let confirmed = false;
    let postUrl: string | undefined;
    const statusPathRe = /^\/[^/]+\/status\/\d+/;
    for (let i = 0; i < 30; i += 1) {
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
      postpilotReason: isLoginRequired()
        ? "login_required"
        : isPremiumRequired()
          ? "premium_required"
          : "upload_failed",
    };
  }
}
