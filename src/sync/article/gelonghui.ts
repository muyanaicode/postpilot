import { renderMarkdown } from "~postpilot/markup";
import type { ArticleData, FileData, SyncData } from "~sync/common";

/**
 * Gelonghui article publishing.
 *
 * 对齐参考实现:Markdown → 纯 HTML 正文 → 内联图片上传替换 → 表单填充,自动发布时点击发布按钮。
 */
export async function ArticleGeLongHui(data: SyncData) {
  const articleData = data.data as ArticleData;

  interface ImageUploadResult {
    result?: string;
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
          window.clearTimeout(timeoutId);
          resolve(found);
        }
      });

      const timeoutId = window.setTimeout(() => {
        observer.disconnect();
        reject(new Error(`Element "${selector}" not found within ${timeout}ms`));
      }, timeout);

      observer.observe(document.body, { childList: true, subtree: true });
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

  async function uploadInlineImage(fileData: FileData): Promise<string | null> {
    const blob = await (await fetch(fileData.url)).blob();
    const file = new File([blob], fileData.name, { type: fileData.type });
    const formData = new FormData();
    formData.append("file", file);
    formData.append("original_filename", fileData.name);

    try {
      const response = await fetch("https://www.gelonghui.com/api/file/post/image", {
        method: "POST",
        body: formData,
        headers: {
          "x-file-name": fileData.name,
          "x-requested-with": "XMLHttpRequest",
        },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const result = (await response.json()) as ImageUploadResult;
      return result?.result || null;
    } catch (error) {
      console.warn("Gelonghui inline image upload failed; keeping original inline image URL", error);
      return null;
    }
  }

  async function rewriteInlineImages(htmlContent: string, fileDatas: FileData[]): Promise<string> {
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlContent, "text/html");
    const imageElements = Array.from(doc.getElementsByTagName("img"));

    for (let index = 0; index < imageElements.length; index++) {
      const imageElement = imageElements[index];
      const src = imageElement.getAttribute("src");
      if (!src) continue;

      console.debug(`正在上传第 ${index + 1}/${imageElements.length} 张图片`);
      const imageData = fileDatas.find((fileData) => fileData.url === src);
      if (!imageData) {
        console.debug("Gelonghui inline image has no matching file data; keeping original src", src);
        continue;
      }

      const newSrc = await uploadInlineImage(imageData);
      if (newSrc) imageElement.setAttribute("src", newSrc);
    }

    return doc.body.innerHTML;
  }

  try {
    // 正文以 Markdown 为准渲染为 HTML(参考实现: getCanonicalMarkdown + renderPlainHtml)
    const markdown = articleData.markdownContent?.trim();
    const renderedContent = markdown ? renderMarkdown(markdown) : articleData.htmlContent || "";
    const htmlContent = await rewriteInlineImages(renderedContent, articleData.images || []);

    await waitForElement("input.doc-title");
    await new Promise((resolve) => setTimeout(resolve, 1000));

    const titleInput = document.querySelector("input.doc-title") as HTMLInputElement;
    if (titleInput) {
      const title = articleData.title?.slice(0, 64) || "";
      setControlValue(titleInput, title);
      console.debug("已填入标题:", title);
    } else {
      console.debug("Gelonghui title input not found");
    }

    // 摘要:参考实现只赋值,不派发事件
    const summaryTextarea = document.querySelector("textarea#doc-summary") as HTMLTextAreaElement;
    if (summaryTextarea) {
      summaryTextarea.value = articleData.digest?.slice(0, 150) || "";
    } else {
      console.debug("Gelonghui summary textarea not found");
    }

    const editor = document.querySelector('div.simditor-body[contenteditable="true"]') as HTMLElement;
    if (!editor) {
      console.debug("Gelonghui body editor not found");
      return;
    }

    editor.focus();
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    pasteEvent.clipboardData?.setData("text/html", htmlContent);
    editor.dispatchEvent(pasteEvent);
    editor.innerHTML = htmlContent;
    dispatchInputEvents(editor);
    console.debug("已填入文章内容");

    // 封面上传:参考实现找不到封面输入框即中止(含后续发布)
    const coverInput = document.querySelector("input#cover-file") as HTMLInputElement;
    if (!coverInput) {
      console.debug("Gelonghui cover input not found");
      return;
    }

    if (articleData.cover?.url) {
      const coverBlob = await (await fetch(articleData.cover.url)).blob();
      const coverFile = new File([coverBlob], articleData.cover.name, { type: articleData.cover.type });
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(coverFile);
      if (dataTransfer.files.length > 0) {
        coverInput.files = dataTransfer.files;
        coverInput.dispatchEvent(new Event("change", { bubbles: true }));
        coverInput.dispatchEvent(new Event("input", { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
    }

    const publishButton = document.querySelector("div.button_publish.item.editor-btn.editor-main-btn") as HTMLElement;
    if (publishButton && data.isAutoPublish) {
      publishButton.dispatchEvent(new Event("click", { bubbles: true }));
    } else {
      console.debug("Gelonghui publish button not found or auto publish disabled");
    }
  } catch (error) {
    console.error("Gelonghui article publish failed:", error);
  }
}
