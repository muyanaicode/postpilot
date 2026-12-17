import type { DynamicData, FileData, SyncData } from "../common";

export async function DynamicInstagram(data: SyncData) {
  console.log("Instagram 函数被调用");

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

  async function fetchBridgeChunks(url: string): Promise<{ bytes: Blob[]; type: string } | null> {
    if (!/^http:\/\/127\.0\.0\.1:\d+\/v1\/media\/[a-f0-9]{64}/i.test(url)) return null;
    if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return null;
    const chunkSize = 2 * 1024 * 1024;
    const parts: Blob[] = [];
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
      parts.push(new Blob([bytes]));
      offset += bytes.byteLength;
      if (typeof chunk.total === "number" && offset >= chunk.total) break;
      if (chunk.status !== 206) break;
    }
    return parts.length > 0 ? { bytes: parts, type: detectedType } : null;
  }

  async function readMediaAsFile(media: FileData): Promise<File | null> {
    const candidates = [media.url, media.originUrl].filter(
      (u, idx, arr): u is string => Boolean(u) && arr.indexOf(u) === idx,
    );
    for (const url of candidates) {
      const streamed = await fetchBridgeChunks(url);
      if (streamed) {
        return new File(streamed.bytes, media.name || "media", { type: media.type || streamed.type });
      }
    }
    for (const url of candidates) {
      try {
        const res = await fetch(url);
        if (!res.ok) continue;
        const blob = await res.blob();
        if (blob.size > 0) {
          return new File([blob], media.name || "media", { type: media.type || blob.type });
        }
      } catch {}
    }
    return null;
  }

  function isLoginRequired(): boolean {
    if (/\/accounts\/login|\/challenge/i.test(location.href)) return true;
    const hasCreateBtn = Boolean(
      document.querySelector('svg[aria-label="新帖子"], svg[aria-label="New post"], svg[aria-label="新貼文"]'),
    );
    if (hasCreateBtn) return false;
    const hasLoginInput = Boolean(document.querySelector('input[name="username"], input[name="password"]'));
    return hasLoginInput || /Log in|登录|Sign up/i.test(document.body?.innerText || "");
  }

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
    const { title, content, images, videos, tags } = data.data as DynamicData;

    // 等待页面加载完成
    await waitForElement("body");
    await sleep(1500);
    if (isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }

    // 查找并点击"新帖子"按钮
    const createPostButton =
      document.querySelector('svg[aria-label="新帖子"]') ||
      document.querySelector('svg[aria-label="New post"]') ||
      document.querySelector('svg[aria-label="新貼文"]');
    if (!createPostButton) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "composer_not_found",
      };
    }
    console.debug("createPostButton", createPostButton);
    createPostButton.dispatchEvent(new Event("click", { bubbles: true }));

    await sleep(1000);

    // 查找并点击"帖子"按钮（选择帖子类型）
    const postTypeButton =
      document.querySelector('svg[aria-label="帖子"]') ||
      document.querySelector('svg[aria-label="Post"]') ||
      document.querySelector('svg[aria-label="貼文"]');
    if (postTypeButton) {
      console.debug("postTypeButton", postTypeButton);
      postTypeButton.dispatchEvent(new Event("click", { bubbles: true }));
      await sleep(1000);
    }

    // 上传媒体文件（图片和视频）
    const mediaFiles = [...(images || []), ...(videos || [])];
    if (mediaFiles.length > 0) {
      const fileInput = (await waitForElement('input[type="file"]').catch(() => null)) as HTMLInputElement | null;
      if (!fileInput) {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
      }

      const dataTransfer = new DataTransfer();
      for (const media of mediaFiles) {
        const file = await readMediaAsFile(media);
        if (!file) {
          return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
        }
        dataTransfer.items.add(file);
      }

      fileInput.files = dataTransfer.files;
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
      fileInput.dispatchEvent(new Event("input", { bubbles: true }));

      const waitTime = videos?.length ? 10000 : 5000;
      await sleep(waitTime);
    }

    // 点击"继续"或"下一步"按钮（第一次）
    await sleep(3000);
    let buttons = document.querySelectorAll('div[role="button"][tabindex="0"]');
    let continueButton = Array.from(buttons).find(
      (el) =>
        el.textContent?.includes("继续") || el.textContent?.includes("下一步") || el.textContent?.includes("Next"),
    ) as HTMLElement | undefined;

    if (!continueButton) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
    }
    continueButton.click();

    // 点击"继续"或"下一步"按钮（第二次）
    await sleep(3000);
    buttons = document.querySelectorAll('div[role="button"][tabindex="0"]');
    continueButton = Array.from(buttons).find(
      (el) =>
        el.textContent?.includes("继续") || el.textContent?.includes("下一步") || el.textContent?.includes("Next"),
    ) as HTMLElement | undefined;

    if (!continueButton) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
    }
    continueButton.click();

    // 输入帖子内容
    await sleep(3000);
    const captionEditors = document.querySelectorAll(
      'div[contenteditable="true"][role="textbox"][spellcheck="true"][tabindex="0"][data-lexical-editor="true"]',
    );
    const captionEditor = (Array.from(captionEditors).find((el) => {
      const placeholder = el.getAttribute("aria-placeholder");
      return (
        placeholder?.includes("输入配文") ||
        placeholder?.includes("输入说明文字") ||
        placeholder?.includes("撰寫說明文字") ||
        placeholder?.includes("Write a caption")
      );
    }) ?? captionEditors[captionEditors.length - 1]) as HTMLElement | undefined;

    if (!captionEditor) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "composer_not_found" };
    }

    captionEditor.focus();
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    const tagSuffix = tags?.length ? ` ${tags.map((t) => `#${t}`).join(" ")}` : "";
    const captionContent = `${title ? `${title}\n` : ""}${content || ""}${tagSuffix}`;
    pasteEvent.clipboardData?.setData("text/plain", captionContent);
    captionEditor.dispatchEvent(pasteEvent);

    await sleep(2000);
    captionEditor.blur();

    if (!data.isAutoPublish) {
      return { postpilotPrepared: true, postpilotPublished: false };
    }

    // 等待分享按钮可用（最长 90s）
    let shareButton: HTMLElement | undefined;
    const shareDeadline = Date.now() + 90_000;
    while (Date.now() < shareDeadline) {
      const createPostDialog =
        document.querySelector('div[aria-label="创建新帖子"][role="dialog"]') ||
        document.querySelector('div[aria-label="建立新貼文"][role="dialog"]') ||
        document.querySelector('div[aria-label="Create new post"][role="dialog"]');
      const shareScope: ParentNode = createPostDialog ?? document;
      shareButton = Array.from(shareScope.querySelectorAll('div[role="button"][tabindex="0"]')).find(
        (el) =>
          (el.textContent?.includes("分享") || el.textContent?.includes("Share")) &&
          el.getAttribute("aria-disabled") !== "true",
      ) as HTMLElement | undefined;
      if (shareButton) break;
      await sleep(1500);
    }

    if (!shareButton) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_button_disabled" };
    }

    shareButton.click();
    let confirmed = false;
    for (let i = 0; i < 30; i++) {
      await sleep(1000);
      const txt = document.body?.innerText || "";
      if (/Your reel has been shared|Your post has been shared|帖子已分享|已分享/i.test(txt)) {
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
    console.error("InstagramDynamic 发布过程中出错:", error);
    return {
      postpilotPrepared: false,
      postpilotPublished: false,
      postpilotReason: isLoginRequired() ? "login_required" : "upload_failed",
    };
  }
}
