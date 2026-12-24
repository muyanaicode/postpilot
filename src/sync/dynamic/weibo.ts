import type { DynamicData, FileData, SyncData } from "../common";

export async function DynamicWeibo(data: SyncData) {
  const { content, images, title, tags } = data.data as DynamicData;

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
        const res = await fetch(url);
        if (!res.ok) continue;
        const blob = await res.blob();
        if (blob.size > 0) {
          return new File([blob], image.name || "image.png", { type: image.type || blob.type || "image/png" });
        }
      } catch {}
    }
    return null;
  }

  function isLoginRequired(): boolean {
    if (/passport\.weibo|\/login|signin/i.test(location.href)) return true;
    const hasEditor = Boolean(document.querySelector('textarea[placeholder*="新鲜事"], textarea[placeholder*="分享"]'));
    if (hasEditor) return false;
    return /立即登录|扫码登录|账号登录|登录微博/.test(document.body?.innerText || "");
  }

  function isCaptchaRequired(): boolean {
    return /安全验证|滑块|图形验证码|操作频繁|请输入验证码/.test(document.body?.innerText || "");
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

  // 辅助函数：等待多个元素出现
  function waitForElements(selector: string, count: number, timeout = 30000): Promise<Element[]> {
    return new Promise((resolve, reject) => {
      const startTime = Date.now();
      const checkElements = () => {
        const elements = document.querySelectorAll(selector);
        if (elements.length >= count) {
          resolve(Array.from(elements));
          return;
        }
        if (Date.now() - startTime > timeout) {
          reject(new Error(`未能在 ${timeout}ms 内找到 ${count} 个 "${selector}" 元素`));
          return;
        }
        setTimeout(checkElements, 150);
      };
      checkElements();
    });
  }

  // 辅助函数：等待所有图片上传完成
  function waitForUploadsToComplete(timeout = 60000): Promise<void> {
    return new Promise((resolve, reject) => {
      const startTime = Date.now();
      const checkStatus = () => {
        const loadingElements = document.querySelectorAll(".Image_loading_1lfUB");
        if (loadingElements.length === 0) {
          resolve();
          return;
        }
        if (Date.now() - startTime > timeout) {
          reject(new Error(`图片上传在 ${timeout}ms 内未完成。`));
          return;
        }
        setTimeout(checkStatus, 500);
      };
      setTimeout(checkStatus, 100);
    });
  }

  function findSendButton(): HTMLButtonElement | null {
    const spans = Array.from(document.querySelectorAll<HTMLElement>("span.woo-button-content, button"));
    const candidates = spans
      .map((el) => {
        const text = (el.textContent || "").replace(/\s+/g, "");
        if (!/^(?:发送|发布)$/.test(text)) return null;
        return (el.closest("button") || (el.tagName === "BUTTON" ? el : null)) as HTMLButtonElement | null;
      })
      .filter((btn): btn is HTMLButtonElement => Boolean(btn));
    return (
      candidates.find((btn) => !btn.disabled && btn.getAttribute("aria-disabled") !== "true") ?? candidates[0] ?? null
    );
  }

  // 辅助函数：上传文件
  async function uploadFiles(): Promise<boolean> {
    const fileInput = (await waitForElement('input[type="file"]', 10_000).catch(() => null)) as HTMLInputElement | null;
    if (!fileInput) return false;

    const dataTransfer = new DataTransfer();
    for (const file of images) {
      const imageFile = await readImageFile(file);
      if (!imageFile) return false;
      dataTransfer.items.add(imageFile);
    }

    if (dataTransfer.files.length === 0) return false;
    fileInput.files = dataTransfer.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(2000);
    return true;
  }

  try {
    await sleep(1500);
    if (isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }
    if (isCaptchaRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "captcha_required" };
    }

    const inputElement = (await waitForElement(
      'textarea[placeholder="有什么新鲜事想分享给大家？"], textarea[placeholder*="有什么新鲜事"]',
      12_000,
    ).catch(() => null)) as HTMLTextAreaElement | null;

    if (!inputElement) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "composer_not_found",
      };
    }

    // 组合标题、正文、tags(#tag# 是微博话题写法)
    const tagSuffix = tags?.length ? ` ${tags.map((t) => `#${t}#`).join(" ")}` : "";
    const fullContent = `${title ? `${title}\n` : ""}${content || ""}${tagSuffix}`;

    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    inputElement.focus();
    if (nativeSetter) nativeSetter.call(inputElement, fullContent);
    else inputElement.value = fullContent;
    inputElement.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: fullContent }));
    inputElement.dispatchEvent(new Event("change", { bubbles: true }));

    // 处理图片上传
    if (images && images.length > 0) {
      const uploaded = await uploadFiles();
      if (!uploaded) {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
      }
      await waitForElements('i[title="删除"]', images.length);
      await waitForUploadsToComplete();
    }

    if (!data.isAutoPublish) {
      return { postpilotPrepared: true, postpilotPublished: false };
    }

    let sendButton: HTMLButtonElement | null = null;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (isCaptchaRequired()) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "captcha_required" };
      }
      const candidate = findSendButton();
      if (candidate && !candidate.disabled && candidate.getAttribute("aria-disabled") !== "true") {
        sendButton = candidate;
        break;
      }
      await sleep(1000);
    }

    if (!sendButton) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_button_disabled" };
    }

    const startedHref = location.href;
    let submitted = false;
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const liveBtn = findSendButton();
      if (liveBtn && !liveBtn.disabled && liveBtn.getAttribute("aria-disabled") !== "true") {
        liveBtn.click();
      }
      await sleep(1000);
      const uploadingNotice = Array.from(document.querySelectorAll("div, span")).find((element) =>
        element.textContent?.includes("素材正在上传中"),
      );
      if (!uploadingNotice) {
        submitted = true;
        break;
      }
      await sleep(2500);
    }
    if (!submitted) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "upload_timeout" };
    }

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
      if (location.href !== startedHref && /weibo\.com\/\d+\/[A-Za-z0-9]+/i.test(location.href)) {
        confirmed = true;
        postpilotUrl = location.href;
        break;
      }
      const toastText = Array.from(
        document.querySelectorAll<HTMLElement>(
          '[class*="woo-toast"], [class*="Toast"], [class*="toast"], [role="alert"], [role="status"], .woo-dialog-main',
        ),
      )
        .map((el) => el.textContent || "")
        .join(" ");
      if (/发布成功|发送成功|已发送|微博已发布/.test(toastText)) {
        confirmed = true;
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
    console.error("填入微博内容或上传图片时出错:", error);
    return {
      postpilotPrepared: false,
      postpilotPublished: false,
      postpilotReason: isLoginRequired() ? "login_required" : "upload_failed",
    };
  }
}
