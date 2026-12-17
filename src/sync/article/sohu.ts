/**
 * 搜狐号文章发布(experimental,待线上验证)
 *
 * Sohu ARTICLE DOM fallback 路径实现。选择器与流程需线上回归验证。
 */
import type { ArticleData, SyncData } from "~sync/common";

export async function ArticleSohu(data: SyncData) {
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

  function setControlValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
    const prototype =
      element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const valueSetter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    if (valueSetter) {
      valueSetter.call(element, value);
    } else {
      element.value = value;
    }
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function clickPublishButton(): void {
    const publishButton = Array.from(document.querySelectorAll<HTMLElement>("li.positive-button")).find((element) =>
      element.textContent?.includes("发布"),
    );
    if (publishButton) {
      publishButton.dispatchEvent(new Event("click", { bubbles: true }));
    } else {
      console.debug("搜狐号:未找到发布按钮");
    }
  }

  async function uploadCover(): Promise<boolean> {
    if (!articleData.cover?.url) return true;

    const uploadTrigger = document.querySelector("span.upload-tip") as HTMLElement | null;
    if (!uploadTrigger) {
      // 参考实现:找不到封面上传入口时跳过封面,继续发布
      console.debug("搜狐号:未找到封面上传入口");
      return true;
    }
    uploadTrigger.click();
    await sleep(1000);

    const localUploadTab = Array.from(document.querySelectorAll<HTMLElement>("h3")).find((element) =>
      element.textContent?.includes("本地上传"),
    );
    localUploadTab?.click();
    if (localUploadTab) await sleep(1000);

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement | null;
    if (!fileInput) {
      // 参考实现:此处直接 return,连发布一起中止
      console.debug("搜狐号:未找到封面文件输入框");
      return false;
    }

    const response = await fetch(articleData.cover.url);
    if (!response.ok) throw new Error(`搜狐号:获取封面失败 HTTP ${response.status}`);
    const arrayBuffer = await response.arrayBuffer();
    const file = new File([arrayBuffer], articleData.cover.name, { type: articleData.cover.type });
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    fileInput.files = dataTransfer.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(5000);

    const confirmButton = Array.from(document.querySelectorAll<HTMLElement>("p.button.positive-button")).find(
      (element) => element.textContent?.includes("确定"),
    );
    if (confirmButton) {
      confirmButton.dispatchEvent(new Event("click", { bubbles: true }));
      await sleep(2000);
    } else {
      // 参考实现:确认按钮缺失时不影响后续发布
      console.debug("搜狐号:未找到封面确认按钮");
    }
    return true;
  }

  try {
    await waitForElement('div[contenteditable="true"]');
    await sleep(2000);

    const titleInput = document.querySelector('input[placeholder="请输入标题（5-72字）"]') as HTMLInputElement | null;
    if (titleInput) {
      setControlValue(titleInput, articleData.title?.slice(0, 36) || "");
    } else {
      console.debug("搜狐号:未找到标题输入框");
    }

    const editor = document.querySelector('div.ql-editor[contenteditable="true"]') as HTMLElement | null;
    if (!editor) {
      console.debug("搜狐号:未找到 Quill 编辑器元素");
      return;
    }

    // 参考实现在 markdownMode 下会先 getCanonicalMarkdown -> renderPlainHtml;
    // 本仓库的 htmlContent 已经是渲染结果(markdown 模式经 renderMarkdown 渲染,HTML 模式原样),
    // 因此两种模式都直接粘贴 htmlContent。
    editor.focus();
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    pasteEvent.clipboardData?.setData("text/html", articleData.htmlContent || "");
    editor.dispatchEvent(pasteEvent);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    editor.dispatchEvent(new Event("change", { bubbles: true }));
    await sleep(5000);

    const coverUploaded = await uploadCover();
    if (!coverUploaded) return;

    if (data.isAutoPublish === true) {
      clickPublishButton();
    }
  } catch (error) {
    console.error("搜狐号文章发布出错:", error);
  }
}
