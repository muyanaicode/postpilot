import type { ArticleData, FileData, SyncData } from "~sync/common";

/**
 * B站专栏 2026 新版图文编辑器适配（https://member.bilibili.com/york/read-editor）。
 * 注意：chrome.scripting.executeScript 仅序列化本函数，严禁引入运行时依赖。
 */
export async function ArticleBilibili(data: SyncData) {
  const articleData = data.data as ArticleData;
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  function getBiliJct(): string {
    return (
      document.cookie
        .split(";")
        .find((c) => c.trim().startsWith("bili_jct="))
        ?.trim()
        .split("=")[1] || ""
    );
  }

  function isLoginRequired(): boolean {
    if (/passport\.bilibili\.com|\/login/i.test(location.href)) return true;
    return !getBiliJct();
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

  function dataUrlToBlob(dataUrl: string): Blob | null {
    try {
      const match = dataUrl.match(/^data:([^;,]+)(;base64)?,(.*)$/s);
      if (!match) return null;
      const mime = match[1] || "image/jpeg";
      if (!match[2]) return new Blob([decodeURIComponent(match[3])], { type: mime });
      const bin = atob(match[3]);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      return new Blob([bytes], { type: mime });
    } catch {
      return null;
    }
  }

  async function uploadSingleBlob(blob: Blob, csrf: string): Promise<string | null> {
    try {
      const formData = new FormData();
      formData.append("file_up", blob, "article-img.jpg");
      formData.append("biz", "new_dyn");
      formData.append("category", "daily");
      formData.append("csrf", csrf);
      const response = await fetch("https://api.bilibili.com/x/dynamic/feed/draw/upload_bfs", {
        method: "POST",
        body: formData,
        credentials: "include",
      });
      if (!response.ok) return null;
      const result = (await response.json()) as { code?: number; data?: { image_url?: string } };
      return result?.code === 0 && result.data?.image_url ? result.data.image_url : null;
    } catch {
      return null;
    }
  }

  async function uploadImageSrc(src: string, imageDatas: FileData[], csrf: string): Promise<string | null> {
    if (!csrf || !src) return null;
    if (/^https?:\/\/[^/]*hdslb\.com\//i.test(src)) return src;
    let blob: Blob | null = null;
    if (src.startsWith("data:")) {
      blob = dataUrlToBlob(src);
    } else {
      const matched = imageDatas.find((f) => f.url === src || f.originUrl === src);
      const candidate = matched?.url || src;
      if (candidate.startsWith("data:")) {
        blob = dataUrlToBlob(candidate);
      } else {
        try {
          const res = await fetch(candidate);
          if (res.ok) blob = await res.blob();
        } catch {}
      }
    }
    if (!blob || blob.size === 0) return null;
    return uploadSingleBlob(blob, csrf);
  }

  async function processContent(htmlContent: string, imageDatas: FileData[], csrf: string): Promise<string> {
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlContent || "", "text/html");
    const imgs = Array.from(doc.getElementsByTagName("img"));
    for (const img of imgs) {
      const src = img.getAttribute("src") || "";
      if (!src) continue;
      const uploaded = await uploadImageSrc(src, imageDatas, csrf);
      if (uploaded) img.setAttribute("src", uploaded);
    }
    return doc.body.innerHTML;
  }

  function setNativeTextareaValue(el: HTMLTextAreaElement, value: string): void {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    el.focus();
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  async function tryAttachCover(cover?: FileData): Promise<void> {
    if (!cover?.url) return;
    try {
      const fileInputs = () => Array.from(document.querySelectorAll<HTMLInputElement>('input[type="file"]'));
      let imgInput = fileInputs().find((el) => /image|png|jpg|jpeg|webp/i.test(el.accept || ""));
      if (!imgInput) {
        const coverSwitch = Array.from(document.querySelectorAll<HTMLElement>("div, label, span")).find(
          (el) => el.children.length === 0 && /自定义封面/.test((el.textContent || "").trim()),
        );
        const toggle = coverSwitch?.parentElement?.querySelector<HTMLElement>(
          '.vui_switch, .vui_switch-input, input[type="checkbox"]',
        );
        toggle?.click();
        await sleep(800);
        imgInput = fileInputs().find((el) => /image|png|jpg|jpeg|webp/i.test(el.accept || ""));
      }
      if (!imgInput) return;
      const blob = cover.url.startsWith("data:") ? dataUrlToBlob(cover.url) : await (await fetch(cover.url)).blob();
      if (!blob || blob.size === 0) return;
      const dt = new DataTransfer();
      dt.items.add(new File([blob], cover.name || "cover.png", { type: cover.type || blob.type || "image/png" }));
      imgInput.files = dt.files;
      imgInput.dispatchEvent(new Event("change", { bubbles: true }));
      imgInput.dispatchEvent(new Event("input", { bubbles: true }));
      await sleep(1800);
      const confirmBtn = Array.from(document.querySelectorAll<HTMLElement>("button")).find(
        (b) => /^(确定|确认|完成|应用)$/.test((b.textContent || "").trim()) && b.offsetParent !== null,
      );
      confirmBtn?.click();
      await sleep(800);
    } catch {
      // 封面失败不阻断正文填充与提交
    }
  }

  try {
    await sleep(1000);
    if (isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }

    const titleEl = await waitForElement<HTMLTextAreaElement>(
      'textarea.title-input__inner, textarea[placeholder*="请输入标题"]',
      15_000,
    );
    const editorEl = await waitForElement<HTMLElement>(
      '.tiptap.ProseMirror[contenteditable="true"], .ProseMirror[contenteditable="true"], [contenteditable="true"]',
      15_000,
    );
    if (!titleEl || !editorEl) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "composer_not_found",
      };
    }

    const csrf = getBiliJct();
    const cleanTitle = (articleData.title || "").trim().slice(0, 40);
    setNativeTextareaValue(titleEl, cleanTitle);
    await sleep(300);

    const processedHtml = await processContent(articleData.htmlContent || "", articleData.images || [], csrf);
    const plainText = new DOMParser().parseFromString(processedHtml, "text/html").body.textContent || "";

    editorEl.focus();
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    pasteEvent.clipboardData?.setData("text/html", processedHtml);
    pasteEvent.clipboardData?.setData("text/plain", plainText);
    editorEl.dispatchEvent(pasteEvent);
    await sleep(600);
    if (!editorEl.innerText?.trim() && plainText.trim()) {
      editorEl.innerHTML = processedHtml;
      editorEl.dispatchEvent(new Event("input", { bubbles: true }));
      editorEl.dispatchEvent(new Event("change", { bubbles: true }));
    }
    await sleep(1000);

    await tryAttachCover(articleData.cover);

    if (articleData.original !== false) {
      const origLabel = Array.from(document.querySelectorAll<HTMLElement>("label, span, div")).find(
        (el) => el.children.length === 0 && /声明此文章为原创|原创声明/.test((el.textContent || "").trim()),
      );
      const origInput = origLabel?.closest("label, div")?.querySelector<HTMLInputElement>('input[type="checkbox"]');
      if (origInput && !origInput.checked) {
        origInput.click();
        await sleep(300);
      }
    }

    if (data.isAutoPublish !== true) {
      const draftBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
        /保存为草稿|存草稿/.test((b.textContent || "").trim()),
      );
      if (draftBtn && !draftBtn.disabled) {
        draftBtn.click();
        await sleep(2500);
      }
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "draft_saved" };
    }

    const publishBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => /^(发布|提交文章|立即发布)$/.test((b.textContent || "").trim()) && !b.disabled,
    );
    if (!publishBtn) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_button_disabled" };
    }

    const startUrl = location.href;
    publishBtn.click();

    let confirmed = false;
    let postUrl: string | undefined;
    const directUrlRe = /bilibili\.com\/(?:opus\/\d+|read\/(?:cv|mobile\/?)\d+)/i;
    const successTextRe = /发布成功|投稿成功|已提交|审核中|发布完成/;
    for (let i = 0; i < 25; i += 1) {
      await sleep(1000);
      const confirmModalBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) =>
          b.offsetParent !== null &&
          !b.disabled &&
          /^(确认发布|确定发布|继续发布|确定)$/.test((b.textContent || "").trim()),
      );
      if (confirmModalBtn) {
        confirmModalBtn.click();
        await sleep(1200);
        continue;
      }
      if (directUrlRe.test(location.href)) {
        confirmed = true;
        postUrl = location.href;
        break;
      }
      if (location.href !== startUrl && /upload-manager\/(?:opus|article|text)/i.test(location.href)) {
        confirmed = true;
        break;
      }
      const toastText = Array.from(
        document.querySelectorAll('[role="status"], [role="alert"], .vui_toast, .bili-toast, .toast'),
      )
        .map((n) => n.textContent || "")
        .join(" ");
      if (successTextRe.test(toastText)) {
        confirmed = true;
        const linkEl = document.querySelector<HTMLAnchorElement>('a[href*="/opus/"], a[href*="/read/cv"]');
        if (linkEl?.href && directUrlRe.test(linkEl.href)) postUrl = linkEl.href;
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
    console.error("Bilibili 新版专栏发布失败:", error);
    return {
      postpilotPrepared: false,
      postpilotPublished: false,
      postpilotReason: isLoginRequired() ? "login_required" : "upload_failed",
    };
  }
}
