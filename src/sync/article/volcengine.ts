import type { ArticleData, SyncData } from "../common";

/**
 * 火山引擎开发者社区文章填充。
 *
 * 参考实现只填入标题和正文（正文以 text/html 粘贴渲染后的正文），不自动提交，
 * 便于用户在发布前检查格式。
 */
export async function ArticleVolcengine(data: SyncData) {
  const articleData = data.data as ArticleData;

  function waitForElement(selector: string, timeout = 15000): Promise<Element> {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(selector);
      if (existing) {
        resolve(existing);
        return;
      }

      const observer = new MutationObserver(() => {
        const element = document.querySelector(selector);
        if (element) {
          observer.disconnect();
          resolve(element);
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });

      setTimeout(() => {
        observer.disconnect();
        reject(new Error(`Element with selector "${selector}" not found within ${timeout}ms`));
      }, timeout);
    });
  }

  function dispatchInputEvents(element: HTMLElement): void {
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  try {
    await waitForElement("input");
    await new Promise((resolve) => setTimeout(resolve, 1000));

    const titleInput = document.querySelector(
      'input[placeholder="请输入文章标题，50个字符以内"]',
    ) as HTMLInputElement | null;
    if (titleInput) {
      titleInput.value = articleData.title || "";
      dispatchInputEvents(titleInput);
    }

    const editor = document.querySelector("div.CodeMirror-scroll") as HTMLElement | null;
    if (!editor) {
      console.debug("火山引擎:未找到 Markdown 编辑器");
      return;
    }

    // 参考实现粘贴的是 renderPlainHtml(getCanonicalMarkdown(data))，即正文的 HTML。
    const content = articleData.htmlContent || articleData.markdownContent || "";
    editor.focus();
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    pasteEvent.clipboardData?.setData("text/html", content);
    editor.dispatchEvent(pasteEvent);
    dispatchInputEvents(editor);
  } catch (error) {
    console.error("火山引擎文章填充失败:", error);
  }
}
