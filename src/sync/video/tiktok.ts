import type { FileData, SyncData, VideoData } from "../common";

export async function VideoTiktok(data: SyncData) {
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      try {
        if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
          chrome.runtime.sendMessage({ action: "POSTPILOT_UNTHROTTLED_SLEEP", ms }, () => {
            void chrome.runtime.lastError;
            resolve();
          });
          return;
        }
      } catch {}
      setTimeout(resolve, ms);
    });

  function decodeBase64Bytes(base64: string): Uint8Array<ArrayBuffer> {
    const bin = atob(base64);
    const ab = new ArrayBuffer(bin.length);
    const bytes = new Uint8Array(ab);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  async function fetchBridgeChunks(url: string): Promise<{ bytes: Uint8Array<ArrayBuffer>[]; type: string } | null> {
    if (!/^http:\/\/127\.0\.0\.1:\d+\/v1\/media\/[a-f0-9]{64}/i.test(url)) return null;
    if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return null;
    const chunkSize = 2 * 1024 * 1024;
    const parts: Uint8Array<ArrayBuffer>[] = [];
    let offset = 0;
    let detectedType = "";
    while (true) {
      const chunk = await new Promise<{
        ok?: boolean;
        status?: number;
        total?: number;
        contentType?: string;
        base64?: string;
      } | null>((resolve) => {
        chrome.runtime.sendMessage(
          { action: "POSTPILOT_FETCH_MEDIA_CHUNK", url, start: offset, end: offset + chunkSize - 1 },
          (res) => {
            if (chrome.runtime.lastError) {
              resolve(null);
              return;
            }
            resolve((res as { ok?: boolean }) ?? null);
          },
        );
      });
      if (!chunk?.ok || typeof chunk.base64 !== "string") return null;
      if (chunk.contentType) detectedType = chunk.contentType;
      const bytes = decodeBase64Bytes(chunk.base64);
      if (bytes.byteLength === 0) break;
      parts.push(bytes);
      offset += bytes.byteLength;
      if (typeof chunk.total === "number" && offset >= chunk.total) break;
      if (chunk.status !== 206) break;
    }
    return parts.length > 0 ? { bytes: parts, type: detectedType } : null;
  }

  async function readMediaAsFile(media: FileData, fallbackName: string, fallbackType: string): Promise<File | null> {
    const targetName = media.name || fallbackName;
    const targetType = media.type || fallbackType;
    const candidates = [media.url, media.originUrl].filter(
      (u, idx, arr): u is string => Boolean(u) && arr.indexOf(u) === idx,
    );
    for (const url of candidates) {
      const streamed = await fetchBridgeChunks(url);
      if (streamed) {
        return new File(streamed.bytes, targetName, { type: targetType || streamed.type });
      }
    }
    for (const url of candidates) {
      try {
        const res = await fetch(url);
        if (!res.ok) continue;
        const blob = await res.blob();
        if (blob.size > 0) {
          return new File([blob], targetName, { type: targetType || blob.type });
        }
      } catch {}
    }
    return null;
  }

  function detectGateReason(): "account_restricted" | "login_required" | null {
    const text = document.body?.innerText || "";
    if (/\/hk\/about/i.test(location.href) || /discontinued operating TikTok|停止运营 TikTok/i.test(text)) {
      return "account_restricted";
    }
    const hasFile = Boolean(document.querySelector('input[type="file"]'));
    if (
      /\/login(?:\.html|[/?#]|$)|\/passport/i.test(location.href) ||
      (!hasFile && /Log in to TikTok|登录 TikTok|Use QR code|扫码登录/i.test(text))
    ) {
      return "login_required";
    }
    return null;
  }

  function waitForElement(selector: string, timeout = 10000): Promise<Element | null> {
    return new Promise((resolve) => {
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
        resolve(null);
      }, timeout);
    });
  }

  async function uploadVideo(file: File): Promise<void> {
    const fileInput = (await waitForElement('input[type="file"][accept="video/*"]')) as HTMLInputElement;
    if (!fileInput) {
      console.error("Video file input not found");
      throw new Error("Video file input not found");
    }
    await sleep(1000); // 等待1秒确保元素完全加载

    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    fileInput.files = dataTransfer.files;

    // 触发必要的事件
    const changeEvent = new Event("change", { bubbles: true });
    fileInput.dispatchEvent(changeEvent);
    const inputEvent = new Event("input", { bubbles: true });
    fileInput.dispatchEvent(inputEvent);

    console.log("视频上传事件已触发");
  }

  async function uploadCover(cover: FileData) {
    console.log("准备上传封面:", cover);

    const editContainer = (await waitForElement("div.edit-container")) as HTMLElement;
    if (!editContainer) {
      console.log("未找到封面编辑容器");
      return;
    }
    editContainer.click();
    await sleep(1000);

    const tabs = document.querySelectorAll("div.cover-edit-header div.cover-edit-tab");
    if (tabs.length < 2) {
      console.log("未找到封面上传标签页");
      return;
    }
    (tabs[1] as HTMLElement).click();
    await sleep(1000);

    const fileInput = (await waitForElement(
      'input[type="file"][accept="image/png, image/jpeg, image/jpg"]',
    )) as HTMLInputElement;
    if (!fileInput) {
      console.log("未找到封面图片文件输入框");
      return;
    }

    const imageFile = await readMediaAsFile(cover, cover.name || "cover.jpg", cover.type || "image/jpeg");
    if (!imageFile) {
      console.log("封面图片读取失败");
      return;
    }

    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(imageFile);
    fileInput.files = dataTransfer.files;

    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));

    console.log("封面图片上传事件已触发");
    await sleep(3000);

    const doneButtons = document.querySelectorAll("div.cover-edit-footer button");
    console.log("完成按钮:", doneButtons);
    const doneButton = doneButtons[doneButtons.length - 1] as HTMLElement;
    if (doneButton) {
      doneButton.click();
      console.log("已点击完成按钮");
    }
  }

  try {
    await sleep(1500);
    const gate = detectGateReason();
    if (gate) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: gate };
    }
    const readyInput = await waitForElement('input[type="file"]', 12_000);
    const afterWaitGate = detectGateReason();
    if (afterWaitGate) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: afterWaitGate };
    }
    if (!readyInput) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }

    const {
      content,
      video,
      title,
      tags = [],
      cover,
      horizontalCover,
      description,
    } = data.data as VideoData & {
      cover?: FileData;
      horizontalCover?: FileData;
    };

    // 处理视频上传
    if (video) {
      const extension = video.name.split(".").pop() || "mp4";
      const safeTitle = (title || "video").replace(/[/\\:*?"<>|]/g, "_").slice(0, 80);
      const videoFile = await readMediaAsFile(video, `${safeTitle}.${extension}`, video.type || "video/mp4");
      if (!videoFile) {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
      }
      console.log(`视频文件: ${videoFile.name} ${videoFile.type} ${videoFile.size}`);

      await uploadVideo(videoFile);
      console.log("视频上传已初始化");
    }

    await sleep(5000);

    // 处理内容输入
    const editor = (await waitForElement('div.public-DraftEditor-content[contenteditable="true"]')) as HTMLDivElement;
    if (editor) {
      // 使用 ClipboardEvent 来模拟粘贴操作
      const fullContent = `${title || ""}
${description || content}
${tags.map((tag) => `#${tag}`).join(" ")}`;

      const pasteEvent = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: new DataTransfer(),
      });

      (pasteEvent.clipboardData as DataTransfer).setData("text/plain", fullContent);
      editor.dispatchEvent(pasteEvent);

      await sleep(1000);
    }

    const coverToUpload = cover ?? horizontalCover;
    if (coverToUpload) {
      await uploadCover(coverToUpload);
    }

    if (data.isAutoPublish !== true) {
      return { postpilotPrepared: true, postpilotPublished: false };
    }

    // Wait up to 90s for Post button to be enabled (upload finished)
    let publishButton: HTMLButtonElement | null = null;
    const readyDeadline = Date.now() + 90_000;
    while (Date.now() < readyDeadline) {
      const e2eBtn = document.querySelector<HTMLButtonElement>('button[data-e2e="post_video_button"]');
      const candidate =
        (e2eBtn &&
        !e2eBtn.disabled &&
        e2eBtn.getAttribute("aria-disabled") !== "true" &&
        e2eBtn.getAttribute("data-loading") !== "true"
          ? e2eBtn
          : null) ||
        Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
          (btn) =>
            btn.offsetParent !== null &&
            ["發佈", "发布", "Post"].includes(btn.textContent?.trim() || "") &&
            !btn.disabled &&
            btn.getAttribute("aria-disabled") !== "true" &&
            btn.getAttribute("data-loading") !== "true",
        );
      if (candidate) {
        publishButton = candidate;
        break;
      }
      await sleep(2000);
    }

    if (!publishButton) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_button_disabled" };
    }

    publishButton.click();
    let confirmed = false;
    for (let i = 0; i < 40; i++) {
      await sleep(1000);
      const modalConfirm = Array.from(
        document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button, [class*="modal"] button'),
      ).find((btn) => {
        const text = (btn.textContent || "").trim();
        return (
          /^(?:Post now|Continue to post|Post anyway|立即发布|继续发布|确认发布)$/i.test(text) &&
          !btn.disabled &&
          btn.getAttribute("aria-disabled") !== "true"
        );
      });
      if (modalConfirm) {
        modalConfirm.click();
        await sleep(1500);
      }
      const bodyText = document.body?.innerText || "";
      if (
        /\/tiktokstudio\/content|\/creator-center\/content/i.test(location.href) ||
        /Your video is being uploaded|Video uploaded|Your video has been published|Manage your posts|Upload another video|View profile|已发布|作品已发布|管理作品|再发一条/i.test(
          bodyText,
        )
      ) {
        confirmed = true;
        break;
      }
    }
    return {
      postpilotPrepared: true,
      postpilotPublished: confirmed,
      postpilotReason: confirmed ? "published_confirmed" : "publish_unconfirmed",
    };
  } catch (error) {
    console.error("TiktokVideo 发布过程中出错:", error);
    return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
  }
}
