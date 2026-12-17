import { renderMarkdown } from "~postpilot/markup";
import type { ArticleData, SyncData } from "../common";

// Substack Article - 长文章发布
export async function ArticleSubstack(data: SyncData) {
  const articleData = data.data as ArticleData;

  function waitForElement(selector: string, timeout = 10000): Promise<Element> {
    return new Promise((resolve, reject) => {
      const element = document.querySelector(selector);
      if (element) {
        resolve(element);
        return;
      }

      const observer = new MutationObserver(() => {
        const element = document.querySelector(selector);
        if (element) {
          resolve(element);
          observer.disconnect();
        }
      });

      observer.observe(document.body, {
        childList: true,
        subtree: true,
      });

      setTimeout(() => {
        observer.disconnect();
        reject(new Error(`Element with selector "${selector}" not found within ${timeout}ms`));
      }, timeout);
    });
  }

  try {
    // 正文以 Markdown 为准渲染为 HTML(参考实现: getCanonicalMarkdown + renderPlainHtml)
    const markdown = articleData.markdownContent?.trim();
    const content = markdown ? renderMarkdown(markdown) : articleData.htmlContent || "";

    // 等待标题输入框出现
    await waitForElement("textarea#post-title");
    await new Promise((resolve) => setTimeout(resolve, 1000));

    // 填写标题
    const titleInput = document.querySelector("textarea#post-title") as HTMLTextAreaElement;
    if (titleInput) {
      titleInput.value = articleData.title || "";
      titleInput.dispatchEvent(new Event("input", { bubbles: true }));
      titleInput.dispatchEvent(new Event("change", { bubbles: true }));
      console.debug("已填入标题:", articleData.title);
    }

    // 编辑器:参考实现直接取第一个 contenteditable,取不到即中止
    const editor = document.querySelector('div[contenteditable="true"]') as HTMLDivElement;
    if (!editor) {
      console.debug("未找到编辑器元素");
      return;
    }

    // 聚焦编辑器并粘贴内容
    editor.focus();

    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    pasteEvent.clipboardData.setData("text/html", content);
    editor.dispatchEvent(pasteEvent);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    editor.dispatchEvent(new Event("change", { bubbles: true }));
    console.debug("已填入文章内容");

    // 上传封面图片:参考实现找不到封面输入框即中止(含后续发布)
    const fileInput = document.querySelector("input#cover-file") as HTMLInputElement;
    if (!fileInput) {
      console.debug("未找到封面上传元素");
      return;
    }

    if (articleData.cover?.url) {
      try {
        console.debug("正在上传封面图片:", articleData.cover.name);
        const response = await fetch(articleData.cover.url);
        const arrayBuffer = await response.arrayBuffer();
        const coverFile = new File([arrayBuffer], articleData.cover.name, { type: articleData.cover.type });

        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(coverFile);

        if (dataTransfer.files.length > 0) {
          fileInput.files = dataTransfer.files;
          fileInput.dispatchEvent(new Event("change", { bubbles: true }));
          fileInput.dispatchEvent(new Event("input", { bubbles: true }));
          console.debug("封面图片上传操作完成");
          await new Promise((resolve) => setTimeout(resolve, 3000));
        }
      } catch (error) {
        console.error("上传封面图片失败:", error);
      }
    }

    // 查找发布按钮
    const publishButton = document.querySelector(
      "div.button_publish.item.editor-btn.editor-main-btn",
    ) as HTMLDivElement;

    if (publishButton && data.isAutoPublish) {
      console.debug("自动发布已启用，点击发布按钮");
      publishButton.dispatchEvent(new Event("click", { bubbles: true }));
    } else {
      console.debug('未找到"发布"按钮或未开启自动发布');
    }
  } catch (error) {
    console.error("Substack 文章发布过程中出错:", error);
  }
}
