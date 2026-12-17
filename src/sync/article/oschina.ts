import type { ArticleData, FileData, SyncData } from "../common";

/**
 * OSChina 博客文章发布。
 *
 * 参考实现：先把正文图片中转上传到 apiv1.oschina.net，切到 MD 编辑器，
 * 再依次填标题 / Markdown 正文 / 封面，最后按需点击发布按钮。
 */
export async function ArticleOSChina(data: SyncData) {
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
        reject(new Error(`Element "${selector}" was not found within ${timeout}ms`));
      }, timeout);
    });
  }

  function dispatchInputEvents(element: HTMLElement): void {
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  // OSChina relays inline images to its own CDN.
  async function uploadImage(fileData: FileData): Promise<string | null> {
    try {
      const blob = await (await fetch(fileData.url)).blob();
      const form = new FormData();
      form.append("file", new File([blob], fileData.name, { type: fileData.type || blob.type }));

      const response = await fetch("https://apiv1.oschina.net/oschinapi/ai/creation/project/uploadDetail", {
        method: "POST",
        body: form,
        credentials: "include",
      });
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      const result = (await response.json()) as { result?: string };
      return result?.result || null;
    } catch (error) {
      console.warn("OSChina 图片上传失败", fileData.url, error);
      return null;
    }
  }

  async function uploadCover(cover: FileData): Promise<boolean> {
    const fileInput = document.querySelector(
      'input[type="file"][accept="image/*"][class="preview__input"]',
    ) as HTMLInputElement | null;
    if (!fileInput) {
      console.debug("OSChina cover upload input not found");
      return false;
    }

    const blob = await (await fetch(cover.url)).blob();
    const file = new File([blob], cover.name, { type: cover.type || blob.type });

    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    if (dataTransfer.files.length === 0) return false;

    fileInput.files = dataTransfer.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 3000));
    return true;
  }

  try {
    let markdown = articleData.markdownContent || articleData.htmlContent || "";
    for (const image of articleData.images || []) {
      if (!image.url || !markdown.includes(image.url)) continue;
      const uploaded = await uploadImage(image);
      if (uploaded) markdown = markdown.split(image.url).join(uploaded);
    }

    await waitForElement("span.editor-switch-text");
    const editorSwitch = document.querySelector("span.editor-switch-text");
    if (editorSwitch?.innerHTML.includes("切换到MD编辑器")) {
      editorSwitch.previousElementSibling?.dispatchEvent(new Event("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }

    const titleInput = document.querySelector("input[placeholder='请输入文章标题']") as HTMLInputElement | null;
    if (titleInput) {
      titleInput.value = articleData.title || "";
      dispatchInputEvents(titleInput);
    } else {
      console.debug("OSChina title input not found");
    }

    await waitForElement("textarea");
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const markdownTextarea = document.querySelector("textarea") as HTMLTextAreaElement | null;
    if (!markdownTextarea) {
      console.debug("OSChina markdown editor not found");
      return;
    }
    markdownTextarea.focus();
    markdownTextarea.value = markdown;
    dispatchInputEvents(markdownTextarea);

    const cover = articleData.cover;
    if (!cover?.url) {
      console.debug("OSChina cover data missing; skipping article publish");
      return;
    }
    if (!(await uploadCover(cover))) return;

    const publishButton = document.querySelector(
      "div.button_publish.item.editor-btn.editor-main-btn",
    ) as HTMLElement | null;
    if (publishButton && data.isAutoPublish === true) {
      publishButton.dispatchEvent(new Event("click", { bubbles: true }));
    }
  } catch (error) {
    console.error("OSChina 文章发布失败:", error);
  }
}
