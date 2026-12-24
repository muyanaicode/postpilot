import type { DynamicData, FileData, SyncData } from "../common";

export async function DynamicThreads(data: SyncData) {
  const payload = data.data as Partial<DynamicData & { video?: FileData }>;
  const title = payload.title || "";
  const content = payload.content || "";
  const tags = Array.isArray(payload.tags) ? payload.tags : [];
  const images = Array.isArray(payload.images) ? payload.images : [];
  const seenVideo = new Set<string>();
  const videos = [
    ...(Array.isArray(payload.videos) ? payload.videos : []),
    ...(payload.video ? [payload.video] : []),
  ].filter((item) => {
    const key = item.originUrl || item.url || item.name;
    if (!key || seenVideo.has(key)) return false;
    seenVideo.add(key);
    return true;
  });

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
    const reader = (
      window as unknown as {
        __ppReadBridgeFile?: (
          item: { url?: string; originUrl?: string; name?: string; type?: string },
          name: string,
          type: string,
        ) => Promise<File | null>;
      }
    ).__ppReadBridgeFile;
    if (typeof reader === "function") {
      const streamed = await reader(media, media.name || "media", media.type || "application/octet-stream").catch(
        () => null,
      );
      if (streamed) return streamed;
    }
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
      document.querySelector('a[href*="/login"], a[href*="instagram.com/accounts/login"], input[type="password"]'),
    );
    const bodyText = document.body?.innerText || "";
    return (
      hasLoginBtn ||
      /Log in with Instagram|Continue with Instagram|Sign up with Instagram|Log in to Threads|登录 Threads|使用 Instagram 登录/i.test(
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

  // Threads 的入口图标是 svg[aria-label] 或导航按钮,按 UI 语言不同走不同字符串
  function findCreateIcon(): HTMLElement | null {
    const labels = ["创建", "建立", "Create", "新貼文", "New post", "New thread", "新串文", "写帖子", "Post"];
    for (const label of labels) {
      const svg = document.querySelector(`svg[aria-label="${label}"]`);
      if (svg)
        return (svg.closest('a, button, div[role="button"], div[role="link"]') ||
          svg.parentElement) as HTMLElement | null;
    }
    const intentLink = document.querySelector<HTMLElement>('a[href*="/intent/post"]');
    if (intentLink) return intentLink;
    return (
      Array.from(document.querySelectorAll<HTMLElement>('button, div[role="button"]')).find((el) => {
        const text = (el.textContent || "").trim();
        return /^(?:New thread|New post|Start a thread|有什么新鲜事|What's new\?)$/i.test(text);
      }) || null
    );
  }

  async function findMediaFileInput(dialog: ParentNode, preferVideo: boolean): Promise<HTMLInputElement | null> {
    const selectors = preferVideo
      ? [
          'input[type="file"][accept*="video/mp4"]',
          'input[type="file"][accept*="video/"]',
          'input[type="file"][accept="image/avif,image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm"]',
          'input[type="file"][accept*="image/jpeg"][accept*="video/mp4"]',
          'input[type="file"][accept*="image/"][accept*="video/"]',
          'input[type="file"]',
        ]
      : [
          'input[type="file"][accept="image/avif,image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm"]',
          'input[type="file"][accept*="image/jpeg"][accept*="video/mp4"]',
          'input[type="file"][accept*="image/"][accept*="video/"]',
          'input[type="file"][accept*="image/"]',
          'input[type="file"]',
        ];
    for (const scope of [dialog, document]) {
      for (const selector of selectors) {
        const input = scope.querySelector(selector) as HTMLInputElement | null;
        if (input) return input;
      }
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

    // 等待并点击占位元素(可能是占位帖编辑区,也可能是顶部/侧栏 Create 图标)
    let composeIcon: HTMLElement | null = null;
    const iconDeadline = Date.now() + 10_000;
    while (Date.now() < iconDeadline) {
      if (isLoginRequired()) {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
      }
      composeIcon = findCreateIcon();
      if (composeIcon) break;
      if (
        document.querySelector(
          'div[aria-label="文本栏为空白。请输入内容，撰写新帖子。"], div[contenteditable="true"][aria-placeholder]',
        )
      ) {
        break;
      }
      await sleep(500);
    }
    if (composeIcon) {
      composeIcon.click();
      await waitForElementOptional(
        'div[role="dialog"] div[contenteditable="true"], div[contenteditable="true"][aria-placeholder]',
        8000,
      );
      await sleep(800);
    } else {
      const placeholder = (await waitForElementOptional(
        'div[aria-label="文本栏为空白。请输入内容，撰写新帖子。"], div[contenteditable="true"][aria-placeholder], div[contenteditable="true"][role="textbox"]',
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
      await sleep(1500);
    }
    const dialog = document.querySelector("div[role='dialog']") || document.body;
    const startedInDialog = Boolean(document.querySelector("div[role='dialog']"));
    // 用 aria-placeholder 精确定位编辑器（threads.com 英文界面为 What's new? / Start a thread / Write a caption）
    const editorPlaceholders = [
      "What's new?",
      "Start a thread",
      "Write a caption",
      "有什么新鲜事吗？",
      "有什麼新鮮事嗎？",
      "撰寫說明文字",
      "撰写新帖子",
    ];
    const editorDeadline = Date.now() + 10_000;
    let editor: HTMLElement | null = null;
    while (Date.now() < editorDeadline) {
      const activeDialog = document.querySelector("div[role='dialog']") || dialog;
      const placeholderEditor = Array.from(
        activeDialog.querySelectorAll<HTMLElement>('div[contenteditable="true"]'),
      ).find((el) => {
        const placeholder = el.getAttribute("aria-placeholder");
        return editorPlaceholders.some((text) => placeholder?.includes(text));
      });
      editor = (placeholderEditor ||
        activeDialog.querySelector('div[contenteditable="true"][aria-placeholder]') ||
        activeDialog.querySelector('div[contenteditable="true"][role="textbox"]') ||
        activeDialog.querySelector('div[contenteditable="true"]') ||
        activeDialog.querySelector('div[aria-label="文本栏为空白。请输入内容，撰写新帖子。"]')) as HTMLElement | null;
      if (editor) break;
      await sleep(500);
    }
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

    const mediaFiles = [...images, ...videos].slice(0, 20);
    const requestedMediaCount = mediaFiles.length;
    let attachedMediaCount = 0;
    if (mediaFiles.length > 0) {
      const activeDialog = document.querySelector("div[role='dialog']") || dialog;
      const fileInput = await findMediaFileInput(activeDialog, videos.length > 0);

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

    await sleep(videos.length > 0 ? 8000 : 4000);
    if (requestedMediaCount > 0 && attachedMediaCount !== requestedMediaCount) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "upload_failed" };
    }

    let publishElement: HTMLElement | null = null;
    const readyDeadline = Date.now() + 90_000;
    while (Date.now() < readyDeadline) {
      const activeDialog = document.querySelector("div[role='dialog']") || dialog;
      const candidate = findPublishElement(activeDialog);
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
    } else if (videos.length === 0) {
      dispatchPublishShortcut(editor);
    } else {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_button_disabled" };
    }

    const existingPostLinks = new Set(
      Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/post/"]')).map((a) => a.href),
    );
    let confirmed = false;
    let postpilotUrl: string | undefined;
    for (let i = 0; i < 90; i++) {
      await sleep(1000);
      const stillDialog = Boolean(document.querySelector("div[role='dialog']"));
      const toastText = Array.from(
        document.querySelectorAll<HTMLElement>('[role="alert"], [role="status"], [data-testid*="toast"]'),
      )
        .map((n) => n.textContent || "")
        .join(" ");
      const hasError = /couldn't post|failed to post|something went wrong|发布失败|發佈失敗|请重试/i.test(toastText);
      if (hasError) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_unconfirmed" };
      }
      const newPostLink = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/post/"]')).find(
        (a) => /threads\.(?:com|net)\/@[^/]+\/post\/[A-Za-z0-9_-]+/i.test(a.href) && !existingPostLinks.has(a.href),
      );
      if (/Posted|已发布|已發佈|View post|查看帖子/i.test(toastText)) {
        confirmed = true;
        postpilotUrl = newPostLink?.href;
        break;
      }
      if (startedInDialog && !stillDialog && i >= 1 && !hasError) {
        confirmed = true;
        postpilotUrl = newPostLink?.href;
        break;
      }
    }
    return {
      postpilotPrepared: true,
      postpilotPublished: confirmed,
      ...(postpilotUrl ? { postpilotUrl } : {}),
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
