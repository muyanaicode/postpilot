import type { DynamicData, SyncData } from "../common";

// 不支持发布视频
export async function DynamicBilibili(data: SyncData) {
  // injectFunction 是被 chrome.scripting.executeScript 序列化注入的，
  // 闭包外的 import 不会随之带过去，所以工具函数必须就地声明。

  function sleep(ms: number): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, ms);
    return promise;
  }

  function waitForElement(selector: string, timeout = 10000): Promise<Element> {
    const { promise, resolve, reject } = Promise.withResolvers<Element>();
    const exist = document.querySelector(selector);
    if (exist) {
      resolve(exist);
      return promise;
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
      reject(new Error(`元素 "${selector}" 在 ${timeout}ms 内未出现`));
    }, timeout);
    return promise;
  }

  async function checkImageUploadCompletion(
    expectedNewCount: number,
    initialCount: number,
    maxAttempts = 30,
    interval = 1000,
  ): Promise<void> {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const currentSuccessCount = document.querySelectorAll("div.bili-pics-uploader__item.success").length;
      const newlyUploadedCount = currentSuccessCount - initialCount;
      if (newlyUploadedCount === expectedNewCount) {
        console.log(`所有 ${expectedNewCount} 张新图片已成功上传`);
        return;
      }
      await sleep(interval);
    }
    const finalSuccessCount = document.querySelectorAll("div.bili-pics-uploader__item.success").length;
    console.warn(`图片上传检查超时：预期新增 ${expectedNewCount} 张，实际新增 ${finalSuccessCount - initialCount} 张`);
  }

  async function cleanUploadedImages(): Promise<void> {
    for (let i = 0; i < 20; i++) {
      await sleep(1000);
      const removeButton = document.querySelector("div.bili-pics-uploader__item__remove") as HTMLElement | null;
      if (!removeButton) return;
      removeButton.click();
    }
  }

  async function buildImageFiles(images: DynamicData["images"]): Promise<File[]> {
    const files: File[] = [];
    for (const image of images) {
      const blob = await (await fetch(image.url)).blob();
      files.push(new File([blob], image.name, { type: image.type || blob.type }));
    }
    return files;
  }

  // 参考实现：dynamic + autoPublish 走开放 API 发布（DOM 只用于草稿态填写）
  function getCookie(name: string): string {
    return document.cookie
      .split(";")
      .find((item) => item.trim().startsWith(`${name}=`))
      ?.trim()
      .split("=")[1] ?? "";
  }

  interface BfsUploadResult {
    image_url: string;
    image_width: number;
    image_height: number;
    img_size: number;
  }

  async function uploadImageToBfs(file: File): Promise<BfsUploadResult> {
    const formData = new FormData();
    formData.append("file_up", file);
    formData.append("biz", "new_dyn");
    formData.append("category", "daily");
    formData.append("csrf", getCookie("bili_jct"));

    const response = await fetch("https://api.bilibili.com/x/dynamic/feed/draw/upload_bfs", {
      method: "POST",
      body: formData,
      credentials: "include",
    });
    if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
    const result = await response.json();
    if (result.code !== 0 || !result.data) throw new Error(`图片上传失败: ${result.message}`);
    return result.data;
  }

  async function publishDynamicViaApi(finalContent: string, files: File[]): Promise<void> {
    const csrf = getCookie("bili_jct");
    const uid = getCookie("DedeUserID");
    const uploadId = `${uid}_${Math.ceil(Date.now() / 1000)}_${Math.floor(Math.random() * 1000)}`;
    const uploadedImages: BfsUploadResult[] = [];
    for (const file of files) {
      uploadedImages.push(await uploadImageToBfs(file));
    }

    const dynReq =
      uploadedImages.length === 0
        ? {
            content: {
              contents: [{ raw_text: finalContent, type: 1, biz_id: "" }],
            },
            scene: 1,
            attach_card: null,
            upload_id: uploadId,
            meta: { app_meta: { from: "create.dynamic.web", mobi_app: "web" } },
          }
        : {
            content: {
              title: (data.data as DynamicData).title?.slice(0, 20) || "",
              contents: [{ raw_text: finalContent, type: 1, biz_id: "" }],
            },
            pics: uploadedImages.map((image) => ({
              img_src: image.image_url,
              img_width: image.image_width,
              img_height: image.image_height,
              img_size: image.img_size,
            })),
            scene: 2,
            attach_card: null,
            upload_id: uploadId,
            meta: { app_meta: { from: "create.dynamic.web", mobi_app: "web" } },
            option: { pic_mode: 0 },
          };

    const url =
      "https://api.bilibili.com/x/dynamic/feed/create/dyn" +
      `?platform=web&csrf=${csrf}` +
      "&x-bili-device-req-json=%7B%22platform%22:%22web%22,%22device%22:%22pc%22%7D" +
      "&x-bili-web-req-json=%7B%22spm_id%22:%22333.1365%22%7D";
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ dyn_req: dynReq }),
    });
    if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
    const result = await response.json();
    if (result.code !== 0) throw new Error(result.message || "发布失败，请重试");

    window.location.href = `https://www.bilibili.com/opus/${result.data.dyn_id_str}`;
  }

  try {
    const { content, images, title, tags } = data.data as DynamicData;

    // 参考实现：自动发布走 API，不需要操作 DOM 编辑器
    if (data.isAutoPublish) {
      const tagSuffix = tags && tags.length > 0 ? ` ${tags.map((t) => `#${t}#`).join(" ")}` : "";
      const files = await buildImageFiles(images ?? []);
      await publishDynamicViaApi(`${content || ""}${tagSuffix}`, files);
      return;
    }

    // 等待编辑器出现
    const editor = (await waitForElement(
      'div[placeholder="有什么想和大家分享的？"][contenteditable="true"]',
    )) as HTMLDivElement;
    await sleep(1000);

    // 把 tags 拼到正文末尾（B 站动态目前没有独立 hashtag 字段）
    const tagSuffix = tags && tags.length > 0 ? ` ${tags.map((t) => `#${t}#`).join(" ")}` : "";
    const finalContent = `${content || ""}${tagSuffix}`;

    editor.focus();
    const contentPasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    contentPasteEvent.clipboardData?.setData("text/plain", finalContent);
    editor.dispatchEvent(contentPasteEvent);

    if (title) {
      const titleInput = (await waitForElement(
        'input.bili-dyn-publishing__title__input, input[maxlength="20"][placeholder="好的标题更容易获得支持，选填20字"]',
      )) as HTMLInputElement;
      titleInput.focus();
      titleInput.value = title.slice(0, 20);
      titleInput.dispatchEvent(new Event("input", { bubbles: true }));
      titleInput.dispatchEvent(new Event("change", { bubbles: true }));
    }

    // 不管这次有没有图，都要先清掉编辑器里残留的图片，
    // 否则上一次的草稿会跟着发出去（B 站动态编辑器会持久化未发布的图）。
    const uploadModule = document.querySelector("div.bili-dyn-publishing__image-upload") as HTMLDivElement | null;
    if (uploadModule) uploadModule.style.display = "block";
    await cleanUploadedImages();

    // 图片上传：唤起 B 站自带上传 UI，再把 File 通过 postMessage 交给 MAIN world helper
    // （helper 调 input.files + 触发 change，让 B 站 SDK 自己上传）
    if (images && images.length > 0) {
      const imageData = await buildImageFiles(images);
      await sleep(800);

      const initialSuccessCount = document.querySelectorAll("div.bili-pics-uploader__item.success").length;

      window.postMessage({ type: "BILIBILI_DYNAMIC_UPLOAD_IMAGES", files: imageData }, "*");

      await checkImageUploadCompletion(images.length, initialSuccessCount);
    }
  } catch (error) {
    console.error("B 站动态发布失败:", error);
    throw error;
  }
}
