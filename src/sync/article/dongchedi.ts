import type { ArticleData, SyncData } from "~sync/common";

/**
 * 懂车号文章发布(experimental,待线上验证)
 *
 * Dongchedi ARTICLE DOM 发布路径实现。选择器与流程需线上回归验证。
 */
export async function ArticleDongchedi(data: SyncData) {
  const articleData = data.data as ArticleData;

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function waitForElement(selector: string, timeout = 15000): Promise<Element> {
    return new Promise((resolve, reject) => {
      const element = document.querySelector(selector);
      if (element) {
        resolve(element);
        return;
      }

      const observer = new MutationObserver(() => {
        const found = document.querySelector(selector);
        if (found) {
          observer.disconnect();
          resolve(found);
        }
      });

      observer.observe(document.body, { childList: true, subtree: true });

      setTimeout(() => {
        observer.disconnect();
        reject(new Error(`Element with selector "${selector}" not found within ${timeout}ms`));
      }, timeout);
    });
  }

  try {
    await waitForElement('div[contenteditable="true"]');
    await sleep(1000);

    const titleTextarea = document.querySelector("textarea") as HTMLTextAreaElement | null;
    if (titleTextarea) {
      // 参考实现直接写入完整标题, 不截断
      titleTextarea.value = articleData.title || "";
      titleTextarea.dispatchEvent(new Event("input", { bubbles: true }));
      titleTextarea.dispatchEvent(new Event("change", { bubbles: true }));
    }

    const editor = document.querySelector('div[contenteditable="true"]') as HTMLElement | null;
    if (!editor) {
      console.debug("懂车号:未找到正文编辑器");
      return;
    }

    editor.focus();
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    // 参考实现直接使用 data.content(未做 Markdown 渲染), 与仓库的 htmlContent 对应
    pasteEvent.clipboardData?.setData("text/html", articleData.htmlContent || articleData.markdownContent || "");
    editor.dispatchEvent(pasteEvent);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    editor.dispatchEvent(new Event("change", { bubbles: true }));

    const publishButton = Array.from(document.querySelectorAll("button.publish-btn")).find((button) =>
      button.textContent?.includes("预览并发布"),
    ) as HTMLButtonElement | undefined;
    if (publishButton && data.isAutoPublish === true) {
      publishButton.dispatchEvent(new Event("click", { bubbles: true }));
    } else if (!publishButton) {
      console.debug("懂车号:未找到发布按钮");
    }
  } catch (error) {
    console.error("懂车号文章发布出错:", error);
  }
}
