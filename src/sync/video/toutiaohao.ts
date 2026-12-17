import type { FileData, SyncData, VideoData } from "../common";

export async function VideoToutiaohao(data: SyncData) {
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

  async function waitForElementOptional(selector: string, timeout = 10000): Promise<Element | null> {
    return waitForElement(selector, timeout).catch(() => null);
  }

  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  async function fileFromUrl(file: FileData, fallbackType: string): Promise<File> {
    const response = await fetch(file.url);
    const arrayBuffer = await response.arrayBuffer();
    return new File([arrayBuffer], file.name, { type: file.type || fallbackType });
  }

  async function uploadVideo(file: File): Promise<void> {
    const fileInput = (await waitForElement('input[type=file][accept="video/*"]')) as HTMLInputElement;

    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    fileInput.files = dataTransfer.files;

    const changeEvent = new Event("change", { bubbles: true });
    fileInput.dispatchEvent(changeEvent);

    const inputEvent = new Event("input", { bubbles: true });
    fileInput.dispatchEvent(inputEvent);

    console.log("视频上传事件已触发");
  }

  // 封面弹窗流程(参考实现):本地上传 -> 选择文件 -> 裁剪确认 -> 完成
  async function uploadCoverViaUploadTrigger(cover: FileData): Promise<boolean> {
    const trigger = (await waitForElementOptional("div.fake-upload-trigger", 8000)) as HTMLElement | null;
    if (!trigger) return false;

    trigger.click();
    await sleep(1000);

    const localUploadItem = Array.from(document.querySelectorAll("li")).find((item) =>
      item.textContent?.includes("本地上传"),
    ) as HTMLElement | undefined;
    if (!localUploadItem) {
      console.warn("头条号：封面弹窗未找到「本地上传」");
      return false;
    }
    localUploadItem.click();
    await sleep(1000);

    const fileInput = document.querySelector("div.xigua-upload-poster-trigger > input") as HTMLInputElement | null;
    if (!fileInput) {
      console.warn("头条号：未找到封面文件输入框 div.xigua-upload-poster-trigger > input");
      return false;
    }
    if (cover.type && !cover.type.includes("image/")) {
      console.warn("头条号：提供的封面文件不是图片类型", cover);
      return false;
    }

    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(await fileFromUrl(cover, "image/png"));
    if (dataTransfer.files.length === 0) return false;
    fileInput.files = dataTransfer.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(3000);

    const clipButton = document.querySelector("div.clip-btn-content") as HTMLElement | null;
    clipButton?.click();
    await sleep(1000);

    const confirmButton = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "确定",
    ) as HTMLButtonElement | undefined;
    if (!confirmButton) {
      console.warn("头条号：封面弹窗未找到「确定」按钮");
      return false;
    }
    confirmButton.click();
    await sleep(1000);

    const finishButton = document.querySelector("button.m-button.red") as HTMLButtonElement | null;
    finishButton?.click();
    return true;
  }

  // 旧版封面入口(封面容器 -> byte-upload)。参考实现里没有这条路径,作为兜底保留
  async function uploadCoverViaCoverContainer(cover: FileData): Promise<boolean> {
    const coverUploadContainer = (await waitForElementOptional("div.cover-container", 5000)) as HTMLElement | null;
    if (!coverUploadContainer) return false;

    coverUploadContainer.click();
    await sleep(1000);

    const changeCoverButton = (await waitForElementOptional("div.byte-upload-trigger", 5000)) as HTMLElement | null;
    if (!changeCoverButton) return false;
    changeCoverButton.click();
    await sleep(1000);

    const fileInput = (await waitForElementOptional('input[type="file"].byte-upload-input', 5000)) as
      | HTMLInputElement
      | null;
    if (!fileInput) return false;

    if (cover.type && !cover.type.includes("image/")) {
      console.warn("头条号：提供的封面文件不是图片类型", cover);
      return false;
    }

    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(await fileFromUrl(cover, "image/png"));
    if (dataTransfer.files.length === 0) return false;
    fileInput.files = dataTransfer.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await sleep(3000);

    const doneButton = (await waitForElementOptional("button.primary", 5000)) as HTMLElement | null;
    if (!doneButton) {
      console.warn("头条号：封面弹窗未找到确认按钮");
      return false;
    }
    doneButton.click();
    return true;
  }

  async function isLandscapeVideo(videoFile: FileData | undefined): Promise<boolean> {
    if (!videoFile?.url) return false;
    const probe = document.createElement("video");
    probe.preload = "metadata";
    probe.src = videoFile.url;
    for (let i = 0; i < 40; i++) {
      if (probe.videoWidth > 0 || probe.error) break;
      await sleep(250);
    }
    const isLandscape = probe.videoWidth > 0 && probe.videoWidth > probe.videoHeight;
    probe.removeAttribute("src");
    return isLandscape;
  }

  try {
    const { content, video, title, tags, cover, horizontalCover, verticalCover, description } = data.data as VideoData;
    // 处理视频上传
    if (video) {
      const extension = video.name.split(".").pop() || "mp4";
      const videoFile = await fileFromUrl(
        { ...video, name: `${title || "video"}.${extension}` },
        "video/mp4",
      );
      console.log(`视频文件: ${videoFile.name} ${videoFile.type} ${videoFile.size}`);

      await uploadVideo(videoFile);
      console.log("视频上传已初始化");
    } else {
      console.error("头条号：未提供视频文件");
      return;
    }

    await sleep(1000);

    // 标题(可选字段,缺失不阻断后续流程)
    const titleInput = (await waitForElementOptional('input[placeholder*="作品标题"]')) as HTMLInputElement | null;
    if (titleInput) {
      titleInput.focus();
      titleInput.value = title || content.slice(0, 20);
      titleInput.dispatchEvent(new Event("input", { bubbles: true }));
      titleInput.dispatchEvent(new Event("change", { bubbles: true }));
      console.log("标题已填写:", titleInput.value);
    } else {
      console.warn("头条号：未找到标题输入框，标题将以文件名形式提交");
    }

    // 视频简介
    const descriptionInput = (await waitForElementOptional(
      'textarea[placeholder="请输入视频简介"]',
    )) as HTMLTextAreaElement | null;
    if (descriptionInput) {
      descriptionInput.focus();
      descriptionInput.value = description || content || "";
      descriptionInput.dispatchEvent(new Event("input", { bubbles: true }));
      descriptionInput.dispatchEvent(new Event("change", { bubbles: true }));
      console.log("简介已填写");
    } else {
      console.warn('头条号：未找到视频简介输入框 textarea[placeholder="请输入视频简介"]');
    }

    // 标签(最多 10 个,回车确认)
    const tagInput = (await waitForElementOptional("input.arco-input-tag-input")) as HTMLInputElement | null;
    if (tagInput && tags?.length) {
      for (const tag of tags.slice(0, 10)) {
        tagInput.focus();
        tagInput.value = tag;
        tagInput.dispatchEvent(new Event("input", { bubbles: true }));
        tagInput.dispatchEvent(new Event("change", { bubbles: true }));
        await sleep(1000);

        const enterEvent = new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Enter",
          code: "Enter",
          keyCode: 13,
          which: 13,
        });
        tagInput.dispatchEvent(enterEvent);
        await sleep(500);
      }
    } else if (tags?.length) {
      console.warn("头条号：未找到标签输入框 input.arco-input-tag-input");
    }

    // 封面:横版视频优先横封面,竖版视频优先竖封面,单封面位
    const verticalCoverImage = cover || verticalCover;
    const coverToUpload = (await isLandscapeVideo(video))
      ? horizontalCover || verticalCoverImage
      : verticalCoverImage || horizontalCover;
    if (coverToUpload) {
      await sleep(2000);
      const uploaded =
        (await uploadCoverViaUploadTrigger(coverToUpload)) || (await uploadCoverViaCoverContainer(coverToUpload));
      if (!uploaded) {
        console.warn("头条号：封面上传未完成（未匹配到任何已知封面入口）");
      }
    }

    await sleep(5000);

    // 处理自动发布
    const buttons = document.querySelectorAll("button");
    const publishButton = Array.from(buttons).find((button) => button.textContent === "发布") as
      | HTMLButtonElement
      | undefined;

    if (!publishButton) {
      console.log('未找到"发布"按钮');
      return;
    }

    // 有界等待按钮可用(视频处理完成后才会解除禁用)
    for (let attempt = 0; attempt < 120; attempt++) {
      const disabled =
        publishButton.disabled || publishButton.getAttribute("aria-disabled") === "true";
      if (!disabled) break;
      console.log("发布按钮不可用，等待...");
      await sleep(1000);
    }

    if (publishButton.disabled || publishButton.getAttribute("aria-disabled") === "true") {
      console.warn("头条号：发布按钮在等待后仍不可用，跳过自动发布");
      return;
    }

    if (data.isAutoPublish) {
      console.log("点击发布按钮");
      publishButton.click();
    }
  } catch (error) {
    console.error("ToutiaohaoVideo 发布过程中出错:", error);
  }
}
