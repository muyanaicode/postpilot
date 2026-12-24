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

    // 等待页面加载完成并等待创建帖子入口出现
    await waitForElement("body");
    await sleep(1500);

    let createPostButton: Element | null = null;
    const entryDeadline = Date.now() + 12_000;
    while (Date.now() < entryDeadline) {
      if (isLoginRequired()) {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
      }
      if (isAccountRestricted()) {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "account_restricted" };
      }
      createPostButton =
        document.querySelector('div[aria-label="创建帖子"]') ||
        document.querySelector('div[aria-label="Create a post"]') ||
        document.querySelector('div[aria-label="建立貼文"]') ||
        Array.from(document.querySelectorAll<HTMLElement>('div[role="button"]')).find((el) =>
          /What's on your mind|在想些什么|在想些什麼|Photo\/video|照片\/视频/i.test(el.textContent || ""),
        ) ||
        null;
      if (createPostButton) break;
      await sleep(500);
    }

    if (!createPostButton) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "composer_not_found",
      };
    }

    const spans = createPostButton.querySelectorAll("span");
    const photoButton =
      Array.from(spans).find(
        (span) =>
          span.textContent?.includes("照片/视频") ||
          span.textContent?.includes("Photo/video") ||
          span.textContent?.includes("相片／影片") ||
          span.textContent?.includes("在想些什么") ||
          span.textContent?.includes("在想些什麼") ||
          span.textContent?.includes("What's on your mind") ||
          span.textContent?.includes("分享你的新鲜事吧") ||
          span.textContent?.includes("分享您的新鲜事吧"),
      ) || (createPostButton as HTMLElement);

    photoButton.click();
    await sleep(1500);

    // 等待编辑器出现
    const editorSelector =
      'div[contenteditable="true"][role="textbox"][spellcheck="true"][tabindex="0"][data-lexical-editor="true"], div[role="dialog"] div[contenteditable="true"][role="textbox"]';
    await waitForElement(editorSelector, 12_000).catch(() => null);

    const dialog = document.querySelector('div[role="dialog"]') || document;
    const startedInDialog = Boolean(document.querySelector('div[role="dialog"]'));
    const editors = dialog.querySelectorAll<HTMLElement>(editorSelector);

    const editor =
      Array.from(editors).find((el) => {
        const placeholder = el.getAttribute("aria-placeholder") || "";
        return (
          placeholder.includes("在想些什么") ||
          placeholder.includes("在想些什麼") ||
          placeholder.includes("What's on your mind") ||
          placeholder.includes("分享你的新鲜事吧") ||
          placeholder.includes("分享您的新鲜事吧")
        );
      }) || editors[0];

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
    const tagSuffix = tags.length ? ` ${tags.map((t) => `#${t}`).join(" ")}` : "";
    const textContent = `${title ? `${title}\n` : ""}${content}${tagSuffix}`;
    pasteEvent.clipboardData?.setData("text/plain", textContent);
    editor.dispatchEvent(pasteEvent);

    // 上传文件（优先在创建弹窗内寻找视频/媒体 input）
    const mediaFiles = [...images, ...videos];
    if (mediaFiles.length > 0) {
      const findFbFileInput = (): HTMLInputElement | null => {
        const activeDialog = document.querySelector('div[role="dialog"]');
        const scopes: ParentNode[] = activeDialog ? [activeDialog, document] : [document];
        for (const scope of scopes) {
          const inputs = Array.from(
            scope.querySelectorAll<HTMLInputElement>(
              'input[type="file"][accept*="video/mp4"], input[type="file"][accept*="image/"][accept*="video/"], input[type="file"][accept*="video/"]',
            ),
          );
          if (inputs.length > 0) return inputs[inputs.length - 1];
        }
        return null;
      };

      let fileInput = findFbFileInput();
      if (!fileInput) {
        const addMediaBtn = Array.from(
          (document.querySelector('div[role="dialog"]') || document).querySelectorAll<HTMLElement>(
            'div[aria-label="Photo/video"], div[aria-label="照片/视频"], div[aria-label="相片／影片"], div[role="button"]',
          ),
        ).find((el) =>
          /^(?:Photo\/video|照片\/视频|相片／影片)$/i.test(
            (el.textContent || el.getAttribute("aria-label") || "").trim(),
          ),
        );
        addMediaBtn?.click();
        for (let i = 0; i < 16; i += 1) {
          await sleep(500);
          fileInput = findFbFileInput();
          if (fileInput) break;
        }
      }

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
    }

    if (!data.isAutoPublish) {
      return { postpilotPrepared: true, postpilotPublished: false };
    }

    // 等待发布按钮可用（兼容 Facebook 视频/Reel 发布前出现的 Next/下一步 按钮）
    const findActionButton = (labels: RegExp): HTMLElement | null => {
      const activeDialog = document.querySelector('div[role="dialog"]') || document;
      const candidates = Array.from(
        activeDialog.querySelectorAll<HTMLElement>('div[role="button"][aria-label], div[role="button"], button'),
      ).filter((el) => {
        const ariaLabel = (el.getAttribute("aria-label") || "").trim();
        const text = (el.textContent || "").trim();
        const match = labels.test(ariaLabel) || labels.test(text);
        if (!match) return false;
        return el.getAttribute("aria-disabled") !== "true" && !(el as HTMLButtonElement).disabled;
      });
      return candidates[candidates.length - 1] ?? null;
    };

    let sendButton: HTMLElement | null = null;
    const readyDeadline = Date.now() + 90_000;
    while (Date.now() < readyDeadline) {
      if (isAccountRestricted()) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "account_restricted" };
      }
      sendButton = findActionButton(/^(?:发帖|发布|發佈|Post|Publish)$/i);
      if (sendButton) break;
      const nextBtn = findActionButton(/^(?:Next|下一步|继续)$/i);
      if (nextBtn) {
        nextBtn.click();
        await sleep(1500);
        continue;
      }
      await sleep(1500);
    }

    if (!sendButton) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_button_disabled" };
    }

    const existingLinks = new Set(
      Array.from(
        document.querySelectorAll<HTMLAnchorElement>('a[href*="/posts/"], a[href*="/videos/"], a[href*="/reel/"]'),
      ).map((a) => a.href),
    );
    sendButton.click();

    let confirmed = false;
    let postpilotUrl: string | undefined;
    for (let i = 0; i < 60; i++) {
      await sleep(1000);
      if (isAccountRestricted()) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "account_restricted" };
      }
      const nextStepBtn = findActionButton(/^(?:Post|Publish|发帖|发布|發佈)$/i);
      if (i === 2 && nextStepBtn && nextStepBtn !== sendButton) {
        nextStepBtn.click();
        continue;
      }
      const alertText = Array.from(document.querySelectorAll<HTMLElement>('[role="alert"], [role="status"]'))
        .map((n) => n.textContent || "")
        .join(" ");
      const hasError = /couldn't publish|something went wrong|upload failed|发布失败|上传失败/i.test(alertText);
      if (hasError) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_unconfirmed" };
      }
      const newLink = Array.from(
        document.querySelectorAll<HTMLAnchorElement>('a[href*="/posts/"], a[href*="/videos/"], a[href*="/reel/"]'),
      ).find((a) => !existingLinks.has(a.href));
      if (
        /Your post is now published|Your reel is being processed|Your video is being processed|Post published|Posted|已发布|帖子已发布|正在处理你的视频|视频正在处理/i.test(
          alertText,
        )
      ) {
        confirmed = true;
        postpilotUrl = newLink?.href;
        break;
      }
      const stillHasDialog = Boolean(document.querySelector('div[role="dialog"]'));
      if (startedInDialog && !stillHasDialog && i >= 1 && !hasError) {
        confirmed = true;
        postpilotUrl = newLink?.href;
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
    console.error("FacebookDynamic 发布过程中出错:", error);
    return {
      postpilotPrepared: false,
      postpilotPublished: false,
      postpilotReason: isLoginRequired() ? "login_required" : "upload_failed",
    };
  }
}
