import type { DynamicData, SyncData } from "../common";

// 优先发布图文
export async function DynamicRednote(data: SyncData) {
  const { title, content, images, tags } = data.data as DynamicData;
  // 辅助函数：等待元素出现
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

  // 参考实现：先点击页面自身的上传按钮（屏蔽 input 的原生点击），再把文件塞进 input 并触发 change/input
  async function uploadImages(files: File[]): Promise<boolean> {
    const fileInput = (await waitForElement('input[type="file"]')) as HTMLInputElement;
    if (!fileInput) return false;

    const uploadButton = document.querySelector("button.upload-button") as HTMLElement | null;
    if (!uploadButton) {
      console.error("未找到上传图片按钮");
      return false;
    }

    const originalClick = fileInput.click.bind(fileInput);
    fileInput.click = () => {};
    const preventNativeDialog = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    fileInput.addEventListener("click", preventNativeDialog, true);

    uploadButton.click();
    await new Promise((resolve) => setTimeout(resolve, 3000));

    fileInput.click = originalClick;
    fileInput.removeEventListener("click", preventNativeDialog, true);

    const dataTransfer = new DataTransfer();
    for (const file of files) {
      dataTransfer.items.add(file);
    }
    fileInput.files = dataTransfer.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }

  // 准备待上传的图片（参考实现：最多 18 张，且只挑图片类型）
  async function buildImageFiles(): Promise<File[]> {
    const files: File[] = [];
    for (const fileInfo of images.slice(0, 18)) {
      if (!fileInfo.type?.includes("image/")) continue;
      const response = await fetch(fileInfo.url);
      if (!response.ok) {
        throw new Error(`HTTP 错误! 状态: ${response.status}`);
      }
      const blob = await response.blob();
      files.push(new File([blob], fileInfo.name, { type: fileInfo.type }));
    }
    return files;
  }

  // 参考实现：图文动态必须至少提供一张图片/视频（视频由 VIDEO_REDNOTE 适配器负责）
  if (!images || images.length === 0) {
    alert("请先上传图片/视频...");
    return;
  }

  if (images && images.length > 0) {
    // 等待页面加载（参考实现：等 span.title 再等 2s）
    await waitForElement('span[class="title"]');
    await new Promise((resolve) => setTimeout(resolve, 2000));

    // 上传图片（参考实现沿用页面自身 upload-button 流程，不额外切换 tab）
    const files = await buildImageFiles();
    if (files.length > 0) {
      const uploaded = await uploadImages(files);
      if (!uploaded) return;
    }

    // 填写标题（参考实现：title 为空时回落到正文前 20 字）
    const titleInput = (await waitForElement('input[type="text"]')) as HTMLInputElement;
    if (!titleInput) return;
    const titleText = title || content?.slice(0, 20) || "";
    titleInput.value = titleText;
    titleInput.dispatchEvent(new Event("input", { bubbles: true }));

    // 填写内容
    const contentEditor = (await waitForElement('div[contenteditable="true"]')) as HTMLDivElement;
    if (!contentEditor) return;
    contentEditor.focus();
    const contentPasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    const tagSuffix = tags?.length ? ` ${tags.map((t) => `#${t}#`).join(" ")}` : "";
    contentPasteEvent.clipboardData.setData("text/plain", `${content || ""}${tagSuffix}`);
    contentEditor.dispatchEvent(contentPasteEvent);
    contentEditor.blur();
    console.log("设置内容:", content);

    // 自动发布
    if (data.isAutoPublish) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      const buttons = document.querySelectorAll("button");
      const publishButton = Array.from(buttons).find((button) =>
        button.textContent?.includes("发布"),
      ) as HTMLButtonElement;

      if (publishButton) {
        // 等待按钮可用
        while (publishButton.getAttribute("aria-disabled") === "true") {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          console.log("等待发布按钮可用...");
        }

        console.log("点击发布按钮");
        publishButton.click();
        await new Promise((resolve) => setTimeout(resolve, 10000));
        window.location.href = "https://creator.xiaohongshu.com/new/note-manager";
      }
    }
  }
}
