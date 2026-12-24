import type { DynamicData, FileData, SyncData } from "../common";

export async function DynamicZhihu(data: SyncData) {
  const { title, content, images, tags } = data.data as DynamicData;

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

  async function readImageFile(image: FileData): Promise<File | null> {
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
      const streamed = await reader(image, image.name || "image.png", image.type || "image/png").catch(() => null);
      if (streamed) return streamed;
    }
    const candidates = [image.url, image.originUrl].filter(
      (u, idx, arr): u is string => Boolean(u) && arr.indexOf(u) === idx,
    );
    for (const url of candidates) {
      try {
        const response = await fetch(url);
        if (!response.ok) continue;
        const blob = await response.blob();
        if (blob.size > 0) {
          return new File([blob], image.name || "image.png", { type: image.type || blob.type || "image/png" });
        }
      } catch {}
    }
    return null;
  }

  function isLoginRequired(): boolean {
    if (/\/signin|\/login|passport\.zhihu/i.test(location.href)) return true;
    const hasWritePin = Array.from(document.querySelectorAll("button")).some(
      (el) => el.textContent?.includes("写想法") || el.textContent?.includes("发想法"),
    );
    const hasEditor = Boolean(document.querySelector('div[data-contents="true"], div[contenteditable="true"]'));
    if (hasWritePin || hasEditor) return false;
    return /登录\/注册|请先登录|扫码登录|账号登录/.test(document.body?.innerText || "");
  }

  function isCaptchaRequired(): boolean {
    return /安全验证|滑块|图形验证码|完成验证/.test(document.body?.innerText || "");
  }

  function waitForElement(selector: string, timeout = 10000): Promise<Element> {
    return new Promise((resolve, reject) => {
      const element = document.querySelector(selector);
      if (element) {
        resolve(element);
        return;
      }

      const observer = new MutationObserver(() => {
        const found = document.querySelector(selector);
        if (found) {
          resolve(found);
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

  function findPublishButton(): HTMLButtonElement | null {
    const scope = document.querySelector('[role="dialog"], .Modal-wrapper, .WritePinModal, .PinEditor') || document;
    const candidates = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).filter((btn) => {
      const label = (btn.textContent || "").replace(/\s+/g, "");
      if (!/^(?:发布|发布想法|发送)$/.test(label)) return false;
      return !btn.disabled && btn.getAttribute("aria-disabled") !== "true";
    });
    return candidates[candidates.length - 1] ?? null;
  }

  try {
    await waitForElement("body", 10_000).catch(() => null);
    await sleep(1500);

    if (isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }
    if (isCaptchaRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "captcha_required" };
    }

    // 查找并点击"写想法"或"发想法"按钮
    const buttons = document.querySelectorAll("button");
    const postButton = Array.from(buttons).find(
      (el) => el.textContent?.includes("写想法") || el.textContent?.includes("发想法"),
    );

    if (!postButton) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "composer_not_found",
      };
    }

    postButton.click();
    await sleep(1000);

    // 等待并填写标题。优先使用 name="title" 属性(更稳定),回退到旧的 placeholder 匹配
    await waitForElement('textarea[name="title"], textarea[placeholder*="标题"], div[data-contents="true"]', 10_000);
    const titleInput = (document.querySelector('textarea[name="title"]') ||
      document.querySelector('textarea[placeholder*="标题"]')) as HTMLTextAreaElement | null;
    if (titleInput && title) {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      if (setter) setter.call(titleInput, title);
      else titleInput.value = title;
      titleInput.dispatchEvent(new Event("input", { bubbles: true }));
      titleInput.dispatchEvent(new Event("change", { bubbles: true }));
    }

    // 查找编辑器并填写内容
    const editorElement = (document.querySelector('div[data-contents="true"]') ||
      document.querySelector('[role="dialog"] div[contenteditable="true"]')) as HTMLDivElement | null;
    if (!editorElement) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "composer_not_found",
      };
    }

    editorElement.focus();
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    const tagSuffix = tags?.length ? ` ${tags.map((t) => `#${t}#`).join(" ")}` : "";
    const textToPaste = `${content || ""}${tagSuffix}`;
    pasteEvent.clipboardData?.setData("text/plain", textToPaste);
    editorElement.dispatchEvent(pasteEvent);
    await sleep(1000);

    // 处理图片上传(一次性构造包含全部图片的 paste 事件)
    if (images && images.length > 0) {
      const imagePasteEvent = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: new DataTransfer(),
      });
      let addedCount = 0;
      for (let i = 0; i < images.length; i++) {
        const image = images[i];
        if (i >= 9) {
          console.debug("Zhihu 最多支持 9 张，跳过");
          break;
        }
        const file = await readImageFile(image);
        if (!file) {
          return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
        }
        imagePasteEvent.clipboardData?.items.add(file);
        addedCount += 1;
      }
      if (addedCount === 0) {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
      }
      editorElement.dispatchEvent(imagePasteEvent);
      editorElement.dispatchEvent(new Event("input", { bubbles: true }));
      editorElement.dispatchEvent(new Event("change", { bubbles: true }));
      await sleep(3000);

      // 等待图片上传完成（检查是否有 blob 图片正在加载）
      let loadingCount = 0;
      while (loadingCount < 30) {
        const uploadingImages = document.querySelectorAll("div.DraggableTags-tag-drag img");
        if (uploadingImages.length === 0) break;

        const loadingImg = Array.from(uploadingImages).find((img) => (img as HTMLImageElement).src.startsWith("blob"));
        if (!loadingImg) break;

        await sleep(2000);
        loadingCount++;
      }
    }

    if (!data.isAutoPublish) {
      return { postpilotPrepared: true, postpilotPublished: false };
    }

    let sendButton: HTMLButtonElement | null = null;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (isCaptchaRequired()) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "captcha_required" };
      }
      sendButton = findPublishButton();
      if (sendButton) break;
      await sleep(1000);
    }

    if (!sendButton) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_button_disabled" };
    }

    const startedHref = location.href;
    const existingPinLinks = new Set(
      Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/pin/"]')).map((a) => a.href),
    );
    sendButton.click();

    let confirmed = false;
    let postpilotUrl: string | undefined;
    for (let i = 0; i < 25; i += 1) {
      await sleep(1000);
      if (isLoginRequired()) {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
      }
      if (isCaptchaRequired()) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "captcha_required" };
      }
      if (location.href !== startedHref && /\/pin\/\d+/i.test(location.href)) {
        confirmed = true;
        postpilotUrl = location.href;
        break;
      }
      const toastNodes = Array.from(
        document.querySelectorAll<HTMLElement>(
          '.Notification, .Message, .Toast, [role="alert"], [role="status"], [class*="Toast"], [class*="Notification"]',
        ),
      );
      const toastText = toastNodes.map((n) => n.textContent || "").join(" ");
      const newPinLink = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/pin/"]')).find(
        (a) => /\/pin\/\d+/i.test(a.href) && !existingPinLinks.has(a.href),
      );
      if (/发布成功|想法发布成功|已发布|发表成功/.test(toastText)) {
        confirmed = true;
        postpilotUrl = newPinLink?.href;
        break;
      }
      if (newPinLink && /\/pin\/\d+/i.test(newPinLink.href) && toastNodes.some((n) => n.contains(newPinLink))) {
        confirmed = true;
        postpilotUrl = newPinLink.href;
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
    console.error("填入知乎内容或上传图片时出错:", error);
    return {
      postpilotPrepared: false,
      postpilotPublished: false,
      postpilotReason: isLoginRequired() ? "login_required" : "upload_failed",
    };
  }
}
