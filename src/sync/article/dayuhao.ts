import type { ArticleData, SyncData } from "~sync/common";

/**
 * Dayuhao article publishing (experimental).
 *
 * DOM path. This still needs live validation on the target platform.
 */
export async function ArticleDaYuHao(data: SyncData) {
  const articleData = data.data as ArticleData;

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function waitForElementOptional(selector: string, timeout = 15000): Promise<Element | null> {
    return new Promise((resolve) => {
      const element = document.querySelector(selector);
      if (element) {
        resolve(element);
        return;
      }

      const root = document.body || document.documentElement;
      if (!root) {
        resolve(null);
        return;
      }

      const observer = new MutationObserver(() => {
        const found = document.querySelector(selector);
        if (found) {
          observer.disconnect();
          window.clearTimeout(timeoutId);
          resolve(found);
        }
      });

      const timeoutId = window.setTimeout(() => {
        observer.disconnect();
        resolve(null);
      }, timeout);

      observer.observe(root, { childList: true, subtree: true });
    });
  }

  function dispatchInputEvents(element: HTMLElement): void {
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function setControlValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
    const prototype =
      element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const valueSetter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    if (valueSetter) {
      valueSetter.call(element, value);
    } else {
      element.value = value;
    }
    dispatchInputEvents(element);
  }

  function getIframeEditorBody(): HTMLElement | null {
    const iframe = document.getElementById("ueditor_0") as HTMLIFrameElement | null;
    if (!iframe) return null;

    try {
      return iframe.contentDocument?.body || null;
    } catch (error) {
      console.debug("Dayuhao iframe editor is not accessible:", error);
      return null;
    }
  }

  try {
    // 参考实现: await waitForElement("input") 后才继续(超时不发布)
    if (!(await waitForElementOptional("input"))) {
      console.debug("Dayuhao editor page not ready");
      return;
    }
    await sleep(1000);

    const titleInput = document.querySelector("input#title") as HTMLInputElement | null;
    if (titleInput) {
      try {
        // 参考实现不截断标题
        setControlValue(titleInput, articleData.title || "");
      } catch (error) {
        console.error("Dayuhao title write failed:", error);
      }
    } else {
      console.debug("Dayuhao title input not found");
    }

    const editor = getIframeEditorBody();
    if (!editor) {
      console.debug("Dayuhao iframe body editor not found");
      return;
    }

    editor.focus();
    const paste = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    // 参考实现仅在 markdownMode 时用 renderPlainHtml(getCanonicalMarkdown(data)) 重建正文，
    // 仓库无该渲染器，统一使用已成文的 htmlContent
    paste.clipboardData?.setData("text/html", articleData.htmlContent || articleData.markdownContent || "");
    editor.dispatchEvent(paste);
    dispatchInputEvents(editor);

    const singleCoverLabel = Array.from(
      document.querySelectorAll<HTMLElement>("span.article-write-article-cover_normal-option-text"),
    ).find((element) => element.textContent === "单封面");
    (singleCoverLabel?.previousElementSibling as HTMLElement | null)?.click();

    const opinionRadio = document.querySelector<HTMLInputElement>('input.ant-radio-input[value="个人观点"]');
    opinionRadio?.click();

    const publishButton = document.querySelector(
      "div.button_publish.item.editor-btn.editor-main-btn",
    ) as HTMLElement | null;
    if (publishButton && data.isAutoPublish === true) {
      publishButton.dispatchEvent(new Event("click", { bubbles: true }));
    } else if (!publishButton) {
      console.debug("Dayuhao publish button not found");
    }
  } catch (error) {
    console.error("Dayuhao article publish failed:", error);
  }
}
