import type { ArticleData, SyncData } from "~sync/common";

/**
 * 知乎专栏文章适配器（严禁运行时导入，返回结构化回执）。
 */
export async function ArticleZhihu(data: SyncData) {
  const articleData = (data.origin as ArticleData | undefined) ?? (data.data as ArticleData);
  const processedData = data.data as ArticleData;
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  function isLoginRequired(): boolean {
    if (/\/signin|\/signup/i.test(location.href)) return true;
    return Boolean(document.querySelector('form[action*="signin"], .SignFlow-accountInput'));
  }

  function waitForElement<T extends Element>(selector: string, timeout = 12_000): Promise<T | null> {
    return new Promise((resolve) => {
      const element = document.querySelector<T>(selector);
      if (element) {
        resolve(element);
        return;
      }
      const timer = setTimeout(() => {
        observer.disconnect();
        resolve(null);
      }, timeout);
      const observer = new MutationObserver(() => {
        const found = document.querySelector<T>(selector);
        if (found) {
          observer.disconnect();
          clearTimeout(timer);
          resolve(found);
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
  }

  function processContent(content: string): string {
    const parser = new DOMParser();
    const doc = parser.parseFromString(content || "", "text/html");
    return doc.body.innerHTML;
  }

  try {
    await sleep(1000);
    if (isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }

    const titleTextarea = await waitForElement<HTMLTextAreaElement>('textarea[placeholder*="请输入标题"]', 15_000);
    const editor = await waitForElement<HTMLDivElement>('div[data-contents="true"]', 15_000);
    if (!titleTextarea || !editor) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "composer_not_found",
      };
    }

    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    const titleText = articleData.title?.slice(0, 100) || "";
    if (setter) setter.call(titleTextarea, titleText);
    else titleTextarea.value = titleText;
    titleTextarea.dispatchEvent(new Event("input", { bubbles: true }));
    titleTextarea.dispatchEvent(new Event("change", { bubbles: true }));

    const html = processContent(processedData.htmlContent || articleData.htmlContent || "");
    editor.focus();
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    pasteEvent.clipboardData?.setData("text/html", html);
    editor.dispatchEvent(pasteEvent);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    editor.dispatchEvent(new Event("change", { bubbles: true }));
    await sleep(4500);

    if (articleData.cover) {
      const fileInput = await waitForElement<HTMLInputElement>('input[type="file"].UploadPicture-input', 8_000);
      if (fileInput && processedData.cover?.url) {
        try {
          const response = await fetch(processedData.cover.url);
          if (response.ok) {
            const arrayBuffer = await response.arrayBuffer();
            const dt = new DataTransfer();
            dt.items.add(
              new File([arrayBuffer], processedData.cover.name || "cover.png", {
                type: processedData.cover.type || "image/png",
              }),
            );
            fileInput.files = dt.files;
            fileInput.dispatchEvent(new Event("change", { bubbles: true }));
            fileInput.dispatchEvent(new Event("input", { bubbles: true }));
            await sleep(4000);
          }
        } catch {
          // 封面失败不阻断正文提交
        }
      }
    }

    if (data.isAutoPublish !== true) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "draft_saved" };
    }

    await sleep(2000);
    const publishButton = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => (button.textContent || "").includes("发布") && !button.disabled,
    );
    if (!publishButton) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_button_disabled" };
    }

    publishButton.click();

    let confirmed = false;
    let postUrl: string | undefined;
    const articleUrlRe = /zhuanlan\.zhihu\.com\/p\/\d+/i;
    for (let i = 0; i < 25; i += 1) {
      await sleep(1000);
      const confirmBtn = Array.from(document.querySelectorAll<HTMLButtonElement>(".Modal button, button")).find(
        (b) =>
          b.offsetParent !== null &&
          !b.disabled &&
          /^(确定|确认发布|发布)$/.test((b.textContent || "").trim()) &&
          b !== publishButton,
      );
      if (confirmBtn && i < 6) {
        confirmBtn.click();
        await sleep(1200);
        continue;
      }
      if (articleUrlRe.test(location.href)) {
        confirmed = true;
        postUrl = location.href;
        break;
      }
      const toastText = Array.from(document.querySelectorAll('[role="status"], [role="alert"], .Notification-text'))
        .map((n) => n.textContent || "")
        .join(" ");
      if (/发布成功|已发布|审核中/.test(toastText)) {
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
    console.error("知乎文章发布失败:", error);
    return {
      postpilotPrepared: false,
      postpilotPublished: false,
      postpilotReason: isLoginRequired() ? "login_required" : "upload_failed",
    };
  }
}
