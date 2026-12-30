import { renderMarkdown } from "~postpilot/markup";
import type { ArticleData, SyncData } from "../common";

export async function ArticleMedium(data: SyncData) {
  const articleData = data.data as ArticleData;

  function waitForElement(selector: string, timeout = 15000): Promise<Element> {
    return new Promise((resolve, reject) => {
      const exist = document.querySelector(selector);
      if (exist) {
        resolve(exist);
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
        reject(new Error(`Element "${selector}" not found within ${timeout}ms`));
      }, timeout);
    });
  }

  function setContentEditableText(editor: HTMLElement, target: HTMLElement, value: string): void {
    if (!value) return;

    editor.focus();
    const selection = window.getSelection();
    if (!selection) return;

    const selectTarget = () => {
      const range = document.createRange();
      range.selectNodeContents(target);
      selection.removeAllRanges();
      selection.addRange(range);
    };

    selectTarget();
    document.execCommand("insertText", false, value);
    if (target.textContent !== value) {
      selectTarget();
      const paste = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: new DataTransfer(),
      });
      paste.clipboardData?.setData("text/plain", value);
      editor.dispatchEvent(paste);
    }

    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
    editor.dispatchEvent(new Event("change", { bubbles: true }));
  }

  try {
    // 正文以 Markdown 为准渲染为 HTML(参考实现: getCanonicalMarkdown + renderPlainHtml)
    const markdown = articleData.markdownContent?.trim();
    const content = markdown ? renderMarkdown(markdown) : articleData.htmlContent || "";

    await waitForElement("span.defaultValue.defaultValue--root");
    await new Promise((resolve) => setTimeout(resolve, 1000));

    // Medium 标题与正文都是 contenteditable；参考实现先粘贴正文，再填标题(h3 子节点)。
    const editor = document.querySelector('div[contenteditable="true"]') as HTMLDivElement | null;
    if (!editor) {
      console.error("未找到 Medium 正文编辑器");
      return;
    }

    editor.focus();
    const paste = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    paste.clipboardData?.setData("text/html", content);
    editor.dispatchEvent(paste);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    editor.dispatchEvent(new Event("change", { bubbles: true }));
    console.debug("已填入文章内容");

    const titleEl = document.querySelector("h3[data-testid='editorTitleParagraph']") as HTMLElement | null;
    if (titleEl) {
      setContentEditableText(editor, titleEl, articleData.title);
      console.debug("已填入标题:", articleData.title);
    }

    const publishBtn = document.querySelector(
      "div.button_publish.item.editor-btn.editor-main-btn",
    ) as HTMLElement | null;
    if (publishBtn && data.isAutoPublish) {
      console.debug("自动发布已启用，点击发布按钮");
      publishBtn.dispatchEvent(new Event("click", { bubbles: true }));
    }
  } catch (error) {
    console.error("Medium 文章发布失败:", error);
  }
}
