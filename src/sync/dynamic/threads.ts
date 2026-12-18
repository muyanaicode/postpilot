import type { DynamicData, FileData, SyncData } from "../common";

export async function DynamicThreads(data: SyncData) {
  const { title, content, images, videos, tags } = data.data as DynamicData;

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
    if (/\/login(?:[/?#]|$)/i.test(location.href)) return true;
    if (findCreateIcon()) return false;
    if (document.querySelector('div[contenteditable="true"][aria-placeholder]')) return false;
    const hasLoginBtn = Boolean(
      document.querySelector('a[href*="/login"], a[href*="instagram.com/accounts/login"], button[type="submit"]'),
    );
    const bodyText = document.body?.innerText || "";
    return (
      hasLoginBtn ||
      /Log in with Instagram|Continue with Instagram|Sign up with Instagram|Log in to Threads|登录|使用 Instagram 登录|登录 Threads/i.test(
        bodyText,
      )
    );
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

  async function waitForElementOptional(selector: string, timeout = 10000): Promise<Element | null> {
    return waitForElement(selector, timeout).catch(() => null);
  }

  // Threads 的入口图标是 svg[aria-label],按 UI 语言不同走不同字符串
  function findCreateIcon(): HTMLElement | null {
    const labels = ["创建", "建立", "Create", "新貼文", "New post"];
    for (const label of labels) {
      const svg = document.querySelector(`svg[aria-label="${label}"]`);
      if (svg) return svg.closest("a, div, button") as HTMLElement | null;
    }
    return null;
  }

  async function findMediaFileInput(): Promise<HTMLInputElement | null> {
    const selectors = [
      'input[type="file"][accept="image/avif,image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm"]',
      'input[type="file"][accept*="image/jpeg"][accept*="video/mp4"]',
      'input[type="file"][accept*="image/"][accept*="video/"]',
    ];
    for (const selector of selectors) {
      const input = document.querySelector(selector) as HTMLInputElement | null;
      if (input) return input;
    }
    for (const selector of selectors) {
      const input = (await waitForElementOptional(selector, 3000)) as HTMLInputElement | null;
      if (input) return input;
    }
    return null;
  }

  function findPublishElement(root: ParentNode): HTMLElement | null {
    const publishDiv = Array.from(root.querySelectorAll("div")).find((el) => el.textContent?.trim() === "发布") as
      | HTMLElement
      | undefined;
    const nestedPublishDiv = publishDiv?.querySelector("div") as HTMLElement | null;
    if (nestedPublishDiv) return nestedPublishDiv;
    if (publishDiv) return publishDiv;

    const publishLabels = ["Post", "发布", "發佈"];
    return (
      Array.from(root.querySelectorAll<HTMLElement>('button, div[role="button"], [aria-label]')).find((el) => {
        const ariaLabel = el.getAttribute("aria-label")?.trim();
        const text = el.textContent?.trim();
        return publishLabels.includes(ariaLabel || "") || publishLabels.includes(text || "");
      }) || null
    );
  }

  function dispatchPublishShortcut(target: HTMLElement) {
    const isMac = /Mac|macOS|iPhone|iPod|iPad/.test(navigator.userAgent);
    target.focus();
    target.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "Enter",
        code: "Enter",
        metaKey: isMac,
        ctrlKey: !isMac,
        composed: true,
      }),
    );
  }

  try {
    await sleep(1500);
    if (isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }

    // 等待并点击占位元素(可能是占位帖编辑区,也可能是顶部 Create 图标)
    const composeIcon = findCreateIcon();
    if (composeIcon) {
      composeIcon.click();
      await sleep(2000);
    } else {
      const placeholder = (await waitForElementOptional(
        'div[aria-label="文本栏为空白。请输入内容，撰写新帖子。"], div[contenteditable="true"][aria-placeholder]',
        8000,
      )) as HTMLElement | null;
      if (!placeholder) {
        return {
          postpilotPrepared: false,
          postpilotPublished: false,
          postpilotReason: isLoginRequired() ? "login_required" : "composer_not_found",
        };
      }
      placeholder.click();
      await sleep(2000);
    }
    const dialog = document.querySelector("div[role='dialog']") || document.body;
    // 参考 88e6c 用 aria-placeholder 精确定位编辑器（threads.com 英文界面为 What's new? / Write a caption）
    const editorPlaceholders = ["What's new?", "Write a caption", "有什么新鲜事吗？", "撰寫說明文字"];
    const placeholderEditor = Array.from(dialog.querySelectorAll<HTMLElement>('div[contenteditable="true"]')).find(
      (el) => {
        const placeholder = el.getAttribute("aria-placeholder");
        return editorPlaceholders.some((text) => placeholder?.includes(text));
      },
    );
    // 查找并填写帖子内容,优先用 contenteditable 通用选择器,再回退到旧的中文 aria-label
    const editor = (placeholderEditor ||
      dialog.querySelector('div[contenteditable="true"][aria-placeholder]') ||
      dialog.querySelector('div[contenteditable="true"]') ||
      dialog.querySelector('div[aria-label="文本栏为空白。请输入内容，撰写新帖子。"]')) as HTMLElement | null;
    if (!editor) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "composer_not_found",
      };
    }
    editor.click();
    editor.focus();
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    const tagSuffix = tags?.length ? ` ${tags.map((t) => `#${t}`).join(" ")}` : "";
    pasteEvent.clipboardData.setData("text/plain", `${title ? `${title}\n` : ""}${content || ""}${tagSuffix}`);
    editor.dispatchEvent(pasteEvent);

    console.debug("成功填入Threads内容");

    const mediaFiles = [...(images || []), ...(videos || [])].slice(0, 20);
    const requestedMediaCount = mediaFiles.length;
    let attachedMediaCount = 0;
    if (mediaFiles.length > 0) {
      const fileInput = await findMediaFileInput();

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

      if (dataTransfer.files.length > 0) {
        fileInput.files = dataTransfer.files;
        fileInput.dispatchEvent(new Event("change", { bubbles: true }));
        fileInput.dispatchEvent(new Event("input", { bubbles: true }));
        attachedMediaCount = dataTransfer.files.length;
      }
    }

    if (!data.isAutoPublish) {
      return { postpilotPrepared: true, postpilotPublished: false };
    }

    await sleep(5000);
    if (requestedMediaCount > 0 && attachedMediaCount !== requestedMediaCount) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "upload_failed" };
    }

    let publishElement: HTMLElement | null = null;
    const readyDeadline = Date.now() + 90_000;
    while (Date.now() < readyDeadline) {
      const candidate = findPublishElement(dialog);
      if (
        candidate &&
        candidate.getAttribute("aria-disabled") !== "true" &&
        !(candidate as HTMLButtonElement).disabled
      ) {
        publishElement = candidate;
        break;
      }
      await sleep(1500);
    }

    if (publishElement) {
      publishElement.click();
    } else {
      dispatchPublishShortcut(editor);
    }

    let confirmed = false;
    for (let i = 0; i < 90; i++) {
      await sleep(1000);
      const stillDialog = Boolean(document.querySelector("div[role='dialog']"));
      const txt = document.body?.innerText || "";
      if (!stillDialog || /Posted|已发布|已發佈/i.test(txt)) {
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
    console.error("填入Threads内容或上传媒体时出错:", error);
    return {
      postpilotPrepared: false,
      postpilotPublished: false,
      postpilotReason: isLoginRequired() ? "login_required" : "upload_failed",
    };
  }
}
