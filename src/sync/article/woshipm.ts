import type { ArticleData, FileData, SyncData } from "../common";

export async function ArticleWoshipm(data: SyncData) {
  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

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

  async function createFile(fileData: FileData): Promise<File | null> {
    try {
      const response = await fetch(fileData.url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      return new File([blob], fileData.name, { type: fileData.type || blob.type || "application/octet-stream" });
    } catch (error) {
      console.warn("Woshipm cover file fetch failed:", error);
      return null;
    }
  }

  function getCookie(name: string): string | null {
    const prefix = `${encodeURIComponent(name)}=`;
    const cookie = document.cookie.split("; ").find((item) => item.startsWith(prefix));
    return cookie ? decodeURIComponent(cookie.slice(prefix.length)) : null;
  }

  async function uploadInlineImage(fileData: FileData): Promise<string | null> {
    const token = getCookie("__jl");
    if (!token) {
      console.debug("Woshipm inline image token not found");
      return null;
    }
    const file = await createFile(fileData);
    if (!file) return null;

    const formData = new FormData();
    formData.append("name", "1q.png");
    formData.append("action", "wpuf_insert_image");
    formData.append("files", file);
    const response = await fetch("https://www.woshipm.com/tensorflow/upyun/upload", {
      method: "POST",
      body: formData,
      headers: { jlstar: `Bearer ${token}` },
      credentials: "include",
    });
    if (!response.ok) throw new Error(`Woshipm inline image upload failed: HTTP ${response.status}`);
    const result = await response.json();
    return typeof result?.data?.[0]?.url === "string" ? result.data[0].url : null;
  }

  async function replaceInlineImages(html: string, files: FileData[]): Promise<string> {
    if (!html || files.length === 0) return html;
    const documentFragment = new DOMParser().parseFromString(html, "text/html");
    for (const image of Array.from(documentFragment.querySelectorAll("img[src]"))) {
      const source = image.getAttribute("src");
      const fileData = files.find((file) => file.url === source);
      if (!fileData) continue;
      try {
        const uploadedUrl = await uploadInlineImage(fileData);
        if (uploadedUrl) image.setAttribute("src", uploadedUrl);
      } catch (error) {
        console.warn("Woshipm inline image upload failed:", error);
      }
    }
    return documentFragment.body.innerHTML;
  }

  async function setFileInput(fileInput: HTMLInputElement, fileData: FileData): Promise<boolean> {
    const file = await createFile(fileData);
    if (!file) return false;

    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    if (dataTransfer.files.length === 0) return false;

    fileInput.files = dataTransfer.files;
    // 参考实现先派发 change 再派发 input
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }

  function getIframeEditorBody(): HTMLElement | null {
    const iframe = document.querySelector("iframe#post_content_ifr") as HTMLIFrameElement | null;
    if (!iframe) return null;

    try {
      return iframe.contentDocument?.body || null;
    } catch (error) {
      console.debug("Woshipm iframe editor is not accessible:", error);
      return null;
    }
  }

  function pasteHtml(editor: HTMLElement, html: string): void {
    editor.focus();
    const paste = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    paste.clipboardData?.setData("text/html", html);
    editor.dispatchEvent(paste);
    dispatchInputEvents(editor);
  }

  async function uploadCover(cover?: FileData): Promise<boolean> {
    const selector = 'input[type="file"][accept="image/*"][class="preview__input"]';
    const fileInput = document.querySelector(selector) as HTMLInputElement | null;
    if (!fileInput) {
      console.debug("Woshipm cover upload input not found");
      return false;
    }

    if (!cover?.url) {
      console.debug("Woshipm cover data has no URL");
      return false;
    }

    const uploaded = await setFileInput(fileInput, cover);
    if (uploaded) {
      await sleep(3000);
      return true;
    }
    return false;
  }

  try {
    const { title, htmlContent, markdownContent, cover, images } = data.data as ArticleData;
    // 参考实现: content = renderPlainHtml(getCanonicalMarkdown(data))；仓库没有 Markdown 渲染器，
    // 直接使用已成文的 htmlContent(markdownContent 仅作空值兜底)。
    const processedHtml = await replaceInlineImages(htmlContent || markdownContent || "", images || []);

    await waitForElement("input#post_title");
    const titleEl = document.querySelector("input[id='post_title']") as HTMLInputElement | null;
    if (titleEl) {
      titleEl.value = title?.slice(0, 40) || "";
      dispatchInputEvents(titleEl);
    } else {
      console.debug("Woshipm title input not found");
    }

    const editor = getIframeEditorBody();
    if (!editor) {
      console.debug("Woshipm body editor not found");
      return;
    }
    pasteHtml(editor, processedHtml);

    const copyright = document.querySelector('input[type="checkbox"][name="copyright"]') as HTMLInputElement | null;
    copyright?.click();
    const copyrightOther = document.querySelector(
      'input[type="checkbox"][name="copyright_other"]',
    ) as HTMLInputElement | null;
    copyrightOther?.click();
    const copyrightPm = document.querySelector(
      'input[type="checkbox"][name="copyright_pm"]',
    ) as HTMLInputElement | null;
    copyrightPm?.click();

    const coverUploaded = await uploadCover(cover);
    if (!coverUploaded) return;

    const publishButton = document.querySelector(
      "div.button_publish.item.editor-btn.editor-main-btn",
    ) as HTMLElement | null;
    if (publishButton && data.isAutoPublish === true) {
      publishButton.dispatchEvent(new Event("click", { bubbles: true }));
    } else if (!publishButton) {
      console.debug("Woshipm publish button not found");
    }
  } catch (error) {
    console.error("人人都是产品经理文章发布失败:", error);
  }
}
