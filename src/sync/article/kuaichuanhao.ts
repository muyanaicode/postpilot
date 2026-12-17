import type { ArticleData, SyncData } from "~sync/common";

/**
 * 快传号文章发布(experimental,待线上验证)
 *
 * Kuaichuanhao ARTICLE DOM 发布路径实现。选择器与流程需线上回归验证。
 */
export async function ArticleKuaichuanhao(data: SyncData) {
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

  async function uploadCover(): Promise<boolean> {
    // 参考实现: 先取封面上传输入, 找不到直接中止(不点击发布)
    const fileInput = document.querySelector(
      'input[type="file"][accept="image/*"][class="preview__input"]',
    ) as HTMLInputElement | null;
    if (!fileInput) {
      console.debug("快传号:未找到封面上传元素");
      return false;
    }

    // 参考实现此处 fetch(cover.blobUrl) 失败即中止, 因此缺少封面同样不发布
    if (!articleData.cover?.url) {
      console.debug("快传号:缺少封面数据");
      return false;
    }

    const dataTransfer = new DataTransfer();
    const response = await fetch(articleData.cover.url);
    const arrayBuffer = await response.arrayBuffer();
    const file = new File([arrayBuffer], articleData.cover.name, { type: articleData.cover.type });
    dataTransfer.items.add(file);

    if (dataTransfer.files.length > 0) {
      fileInput.files = dataTransfer.files;
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
      fileInput.dispatchEvent(new Event("input", { bubbles: true }));
      await sleep(3000);
    }

    return true;
  }

  try {
    await waitForElement("textarea");
    await sleep(1000);

    const titleTextarea = document.querySelector("textarea[placeholder='请输入标题']") as HTMLTextAreaElement | null;
    if (titleTextarea) {
      titleTextarea.value = articleData.title?.slice(0, 40) || "";
      titleTextarea.dispatchEvent(new Event("input", { bubbles: true }));
      titleTextarea.dispatchEvent(new Event("change", { bubbles: true }));
    }

    const editor = document.querySelector('div[contenteditable="true"]') as HTMLElement | null;
    if (!editor) {
      console.debug("快传号:未找到编辑器元素");
      return;
    }

    editor.focus();
    // 参考实现为 renderPlainHtml(getCanonicalMarkdown(data))；仓库无该渲染器，使用已成文的 htmlContent
    const content = articleData.htmlContent || articleData.markdownContent || "";
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    pasteEvent.clipboardData?.setData("text/html", content);
    editor.dispatchEvent(pasteEvent);
    editor.innerHTML = content;
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    editor.dispatchEvent(new Event("change", { bubbles: true }));

    const coverUploaded = await uploadCover();
    if (!coverUploaded) return;

    const publishButton = document.querySelector(
      "div.button_publish.item.editor-btn.editor-main-btn",
    ) as HTMLElement | null;
    if (publishButton && data.isAutoPublish === true) {
      publishButton.dispatchEvent(new Event("click", { bubbles: true }));
    } else if (!publishButton) {
      console.debug("快传号:未找到发布按钮");
    }
  } catch (error) {
    console.error("快传号文章发布出错:", error);
  }
}
