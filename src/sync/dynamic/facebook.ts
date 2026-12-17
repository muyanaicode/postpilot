import type { DynamicData, FileData, SyncData } from "../common";

// 允许发布图文和视频
export async function DynamicFacebook(data: SyncData) {
  console.log("Facebook 函数被调用");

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
    if (/\/login|\/checkpoint/i.test(location.href)) return true;
    const hasLoginForm = Boolean(document.querySelector('form[action*="login"], input[name="email"][type="text"]'));
    return (
      hasLoginForm &&
      !document.querySelector('div[aria-label="Create a post"], div[aria-label="创建帖子"], div[aria-label="建立貼文"]')
    );
  }

  function isAccountRestricted(): boolean {
    const txt = document.body?.innerText || "";
    return /limited access|restricted from|temporarily blocked|限制访问|暂时无法发布|账号受限/i.test(txt);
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
    if (isAccountRestricted()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "account_restricted" };
    }

    // 查找创建帖子按钮并触发点击事件
    const createPostButton =
      document.querySelector('div[aria-label="创建帖子"]') ||
      document.querySelector('div[aria-label="Create a post"]') ||
      document.querySelector('div[aria-label="建立貼文"]');

    console.debug("createPostButton", createPostButton);
    if (!createPostButton) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "composer_not_found",
      };
    }

    // 查找并点击照片/视频或"在想些什么"按钮
    const spans = createPostButton.querySelectorAll("span");
    console.debug("spans", spans);
    const photoButton = Array.from(spans).find(
      (span) =>
        span.textContent?.includes("照片/视频") ||
        span.textContent?.includes("Photo/video") ||
        span.textContent?.includes("相片／影片") ||
        span.textContent?.includes("在想些什么") ||
        span.textContent?.includes("在想些什麼") ||
        span.textContent?.includes("What's on your mind") ||
        span.textContent?.includes("分享你的新鲜事吧") ||
        span.textContent?.includes("分享您的新鲜事吧"),
    );

    if (!photoButton) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "composer_not_found" };
    }
    photoButton.click();
    await sleep(1500);

    // 等待编辑器出现
    await waitForElement(
      'div[contenteditable="true"][role="textbox"][spellcheck="true"][tabindex="0"][data-lexical-editor="true"]',
    );

    // 查找并填写帖子内容
    const editors = document.querySelectorAll(
      'div[contenteditable="true"][role="textbox"][spellcheck="true"][tabindex="0"][data-lexical-editor="true"]',
    );
    console.debug("qlEditors", editors);

    const editor = Array.from(editors).find((el) => {
      const placeholder = el.getAttribute("aria-placeholder");
      console.debug("ariaPlaceholder", placeholder);
      return (
        placeholder?.includes("在想些什么") ||
        placeholder?.includes("在想些什麼") ||
        placeholder?.includes("What's on your mind") ||
        placeholder?.includes("分享你的新鲜事吧") ||
        placeholder?.includes("分享您的新鲜事吧")
      );
    }) as HTMLElement;

    console.debug("qlEditor", editor);
    if (!editor) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "composer_not_found" };
    }

    // 填写内容
    editor.focus();
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    const tagSuffix = tags?.length ? ` ${tags.map((t) => `#${t}`).join(" ")}` : "";
    const textContent = `${title ? `${title}\n` : ""}${content || ""}${tagSuffix}`;
    pasteEvent.clipboardData?.setData("text/plain", textContent);
    editor.dispatchEvent(pasteEvent);

    // 上传文件
    const mediaFiles = [...(images || []), ...(videos || [])];
    if (mediaFiles.length > 0) {
      const fileInputs = document.querySelectorAll(
        'input[type="file"][accept*="image/"][accept*="video/"], input[type="file"][accept*="video/mp4"]',
      );
      console.debug("fileInputs", fileInputs);

      if (!fileInputs || fileInputs.length === 0) {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
      }

      // 使用最后一个 file input
      const fileInput = fileInputs[fileInputs.length - 1] as HTMLInputElement;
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

      console.debug("文件上传操作完成");
    }

    if (!data.isAutoPublish) {
      return { postpilotPrepared: true, postpilotPublished: false };
    }

    // 等待发布按钮可用（视频上传最长等待 90s）
    let sendButton: HTMLElement | null = null;
    const readyDeadline = Date.now() + 90_000;
    while (Date.now() < readyDeadline) {
      if (isAccountRestricted()) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "account_restricted" };
      }
      const candidate = (document.querySelector('div[aria-label="发帖"]') ||
        document.querySelector('div[aria-label="Post"]') ||
        document.querySelector('div[aria-label="發佈"]')) as HTMLElement | null;
      if (candidate && candidate.getAttribute("aria-disabled") !== "true") {
        sendButton = candidate;
        break;
      }
      await sleep(1500);
    }

    if (!sendButton) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_button_disabled" };
    }

    sendButton.click();
    let confirmed = false;
    for (let i = 0; i < 20; i++) {
      await sleep(1000);
      if (isAccountRestricted()) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "account_restricted" };
      }
      const stillHasComposer = Boolean(
        document.querySelector('div[aria-label="Post"], div[aria-label="发帖"], div[aria-label="發佈"]'),
      );
      if (!stillHasComposer) {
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
    console.error("FacebookDynamic 发布过程中出错:", error);
    return {
      postpilotPrepared: false,
      postpilotPublished: false,
      postpilotReason: isLoginRequired() ? "login_required" : "upload_failed",
    };
  }
}
