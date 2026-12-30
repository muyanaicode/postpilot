import type { ArticleData, SyncData } from "~sync/common";

/**
 * 抖音文章编辑器适配（严禁运行时导入，返回结构化回执）。
 */
export async function ArticleDouyin(syncData: SyncData) {
  const article = syncData.data as ArticleData;
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  function isLoginRequired(): boolean {
    if (/\/login|passport\.douyin\.com/i.test(location.href)) return true;
    const txt = document.body?.innerText || "";
    return /扫码登录|密码登录/.test(txt) && !document.querySelector('input[placeholder*="文章标题"]');
  }

  const waitFor = <T extends Element>(selector: string, timeout = 15_000): Promise<T | null> =>
    new Promise((resolve) => {
      const existing = document.querySelector<T>(selector);
      if (existing) {
        resolve(existing);
        return;
      }
      const timer = setTimeout(() => {
        observer.disconnect();
        resolve(null);
      }, timeout);
      const observer = new MutationObserver(() => {
        const element = document.querySelector<T>(selector);
        if (element) {
          observer.disconnect();
          clearTimeout(timer);
          resolve(element);
        }
      });
      observer.observe(document.documentElement, { childList: true, subtree: true });
    });

  const fill = (input: HTMLInputElement, value: string) => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };

  try {
    await sleep(1000);
    if (isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }

    const title = await waitFor<HTMLInputElement>('input[placeholder*="文章标题"]', 15_000);
    const editor = await waitFor<HTMLElement>('div[contenteditable="true"]', 15_000);
    if (!title || !editor) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "composer_not_found",
      };
    }

    fill(title, (article.title || "").slice(0, 30));
    const digest = document.querySelector<HTMLInputElement>('input[placeholder^="添加内容摘要"]');
    if (digest) fill(digest, article.digest || "");

    const clipboard = new DataTransfer();
    const html = article.htmlContent || "";
    clipboard.setData("text/html", html);
    clipboard.setData("text/plain", new DOMParser().parseFromString(html, "text/html").body.textContent || "");
    editor.focus();
    editor.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: clipboard }));
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    editor.dispatchEvent(new Event("change", { bubbles: true }));
    await sleep(1200);

    if (article.cover?.url) {
      const selector = 'input[type="file"][accept*="image"]';
      if (!document.querySelector(selector)) {
        const coverButton = Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"]')).find(
          (element) => /添加封面|上传封面|设置封面/.test(element.textContent || ""),
        );
        coverButton?.click();
      }
      const upload = await waitFor<HTMLInputElement>(selector, 8_000);
      if (upload) {
        const response = await fetch(article.cover.url);
        if (response.ok) {
          const blob = await response.blob();
          const transfer = new DataTransfer();
          transfer.items.add(
            new File([blob], article.cover.name || "cover.png", { type: article.cover.type || blob.type }),
          );
          upload.files = transfer.files;
          upload.dispatchEvent(new Event("change", { bubbles: true }));
          upload.dispatchEvent(new Event("input", { bubbles: true }));
          await sleep(2000);
        }
      }
    }

    if (syncData.isAutoPublish !== true) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "draft_saved" };
    }

    const publish = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "发布",
    );
    if (!publish || publish.disabled) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_button_disabled" };
    }

    const startUrl = location.href;
    publish.click();

    let confirmed = false;
    for (let i = 0; i < 25; i += 1) {
      await sleep(1000);
      if (location.href !== startUrl && /content\/manage|publish\/success/i.test(location.href)) {
        confirmed = true;
        break;
      }
      const toastText = Array.from(document.querySelectorAll('[role="status"], [role="alert"], .semi-toast'))
        .map((n) => n.textContent || "")
        .join(" ");
      if (/发布成功|已提交|审核中/.test(toastText)) {
        confirmed = true;
        break;
      }
    }

    return {
      postpilotPrepared: true,
      postpilotPublished: confirmed,
      ...(confirmed ? { postpilotUrl: location.href } : {}),
      postpilotReason: confirmed ? "published_confirmed" : "publish_unconfirmed",
    };
  } catch (error) {
    console.error("抖音文章发布失败:", error);
    return {
      postpilotPrepared: false,
      postpilotPublished: false,
      postpilotReason: isLoginRequired() ? "login_required" : "upload_failed",
    };
  }
}
