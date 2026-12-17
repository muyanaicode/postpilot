import type { ArticleData, SyncData } from "~sync/common";

export async function ArticleSSPai(data: SyncData) {
  console.debug("ArticleSSPai", data);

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
    await waitForElement('textarea[placeholder="请输入标题..."]');
    await new Promise((resolve) => setTimeout(resolve, 1000));

    // 上传封面图片（参考实现直接取第一个 file input，不点任何裁切按钮）。
    const cover = articleData.cover;
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement | null;
    if (fileInput && cover?.url) {
      const response = await fetch(cover.url);
      const arrayBuffer = await response.arrayBuffer();
      const file = new File([arrayBuffer], cover.name, { type: cover.type });

      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(file);
      if (dataTransfer.files.length > 0) {
        fileInput.files = dataTransfer.files;
        fileInput.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }

    // 参考实现不截断标题。
    const titleTextarea = document.querySelector(
      'textarea[placeholder="请输入标题..."]',
    ) as HTMLTextAreaElement | null;
    if (titleTextarea) {
      titleTextarea.value = articleData.title || "";
      titleTextarea.dispatchEvent(new Event("input", { bubbles: true }));
      titleTextarea.dispatchEvent(new Event("change", { bubbles: true }));
    }

    // 参考实现粘贴的是 data.content（正文 HTML）。
    const editor = document.querySelector('div[contenteditable="true"]') as HTMLElement | null;
    if (!editor) {
      console.debug("未找到编辑器元素");
      return;
    }

    editor.focus();
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    pasteEvent.clipboardData?.setData("text/html", articleData.htmlContent || articleData.markdownContent || "");
    editor.dispatchEvent(pasteEvent);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    editor.dispatchEvent(new Event("change", { bubbles: true }));

    await new Promise((resolve) => setTimeout(resolve, 5000));

    // 参考实现只在 autoPublish 时点击预览按钮，否则不做任何提交动作。
    if (data.isAutoPublish === true) {
      const previewButton = document.querySelector("a.editor-extra-button-preview");
      previewButton?.dispatchEvent(new Event("click", { bubbles: true }));
    }
  } catch (error) {
    console.error("发布文章失败:", error);
  }
}
