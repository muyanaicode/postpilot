import type { DynamicData, FileData, SyncData, VideoData } from "../common";

/**
 * 快手图文动态发布函数
 * @description 发布图文内容到快手平台（返回结构化回执，禁止 alert 阻塞后台标签）
 * @param {SyncData} data - 同步数据，包含标题、内容、图片等信息
 */
export async function DynamicKuaishou(data: SyncData) {
  const payload = data.data as Partial<DynamicData & VideoData>;
  const title = payload.title || "";
  const content = payload.content || "";
  const tags = Array.isArray(payload.tags) ? payload.tags : [];
  const images = Array.isArray(payload.images) ? payload.images : [];
  const rawVideos = [
    ...(Array.isArray(payload.videos) ? payload.videos : []),
    ...(payload.video ? [payload.video] : []),
  ];
  const seenMedia = new Set<string>();
  const videos = rawVideos.filter((v) => {
    const key = v.originUrl || v.url || v.name;
    if (!key || seenMedia.has(key)) return false;
    seenMedia.add(key);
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

  async function readMediaFile(media: FileData, fallbackType: string): Promise<File | null> {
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
      const streamed = await reader(media, media.name || "media", media.type || fallbackType).catch(() => null);
      if (streamed) return streamed;
    }
    const candidates = [media.url, media.originUrl].filter(
      (u, idx, arr): u is string => Boolean(u) && arr.indexOf(u) === idx,
    );
    for (const url of candidates) {
      try {
        const res = await fetch(url);
        if (!res.ok) continue;
        const blob = await res.blob();
        if (blob.size > 0) {
          return new File([blob], media.name || "media", { type: media.type || blob.type || fallbackType });
        }
      } catch {}
    }
    return null;
  }

  function isLoginRequired(): boolean {
    if (/passport\.kuaishou|\/login/i.test(location.href)) return true;
    const hasFile = Boolean(document.querySelector('input[type="file"]'));
    const hasCreatorNav = /发布作品|作品管理/.test(document.body?.innerText || "");
    return !hasFile && !hasCreatorNav && /立即登录|扫码登录|登录快手/.test(document.body?.innerText || "");
  }

  function hasDailyLimitReached(): boolean {
    return /今日发布次数已达上限|发布数量已达上限|超过每日.*上限|今天发得太频繁|已达今日上限/.test(
      document.body?.innerText || "",
    );
  }

  function hasRateLimitOrCaptcha(): boolean {
    return /滑块|安全验证|完成验证|拖动下方滑块|图形验证码/.test(document.body?.innerText || "");
  }

  function waitForElement(selector: string, timeout = 12000): Promise<Element> {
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

  function simulateDragAndDrop(element: HTMLElement, dataTransfer: DataTransfer) {
    element.dispatchEvent(new DragEvent("dragenter", { bubbles: true }));
    element.dispatchEvent(new DragEvent("dragover", { bubbles: true }));
    element.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer }));
  }

  function findPublishButton(): HTMLElement | null {
    const labelRe = /^(?:发布|确认发布|发布作品|发布图文)$/;
    const candidates = Array.from(
      document.querySelectorAll<HTMLElement>(
        'button.ant-btn-primary, button[class*="primary"], button, [role="button"]',
      ),
    ).filter((el) => {
      const text = (el.textContent || "").replace(/\s+/g, "");
      if (!labelRe.test(text)) return false;
      const disabled =
        (el as HTMLButtonElement).disabled ||
        el.getAttribute("aria-disabled") === "true" ||
        (el.getAttribute("class") || "").toLowerCase().includes("disabled");
      return !disabled;
    });
    return candidates[candidates.length - 1] ?? null;
  }

  try {
    await sleep(1200);
    if (isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }
    if (hasRateLimitOrCaptcha()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "captcha_required" };
    }
    if (hasDailyLimitReached()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "daily_quota_reached" };
    }

    // 快手图文/视频创作者发布页必须至少携带一张图片或一个视频
    if (images.length === 0 && videos.length === 0) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "media_required_missing" };
    }

    if (!document.querySelector('input[type="file"]') && /\/profile(?:[/?#]|$)/i.test(location.pathname)) {
      const publishNav = Array.from(document.querySelectorAll<HTMLElement>("a, button, div, span")).find(
        (el) => el.children.length === 0 && el.textContent?.trim() === "发布作品",
      );
      if (publishNav) {
        publishNav.click();
        await sleep(1800);
      }
    }

    const existingInput = (await waitForElement('input[type="file"]', 12_000).catch(
      () => null,
    )) as HTMLInputElement | null;
    if (!existingInput) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "composer_not_found",
      };
    }
    await sleep(1000);

    const mediaToUpload = images.length > 0 ? images : videos;
    const isImagePost = images.length > 0;

    if (isImagePost) {
      const uploadTab =
        (document.querySelector("div#rc-tabs-0-tab-2") as HTMLElement | null) ||
        Array.from(document.querySelectorAll<HTMLElement>('[role="tab"], div[id*="tab-"]')).find((el) =>
          /上传图文|上传图片|图文/.test((el.textContent || "").trim()),
        ) ||
        null;
      if (!uploadTab) {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "composer_not_found" };
      }
      uploadTab.click();
      await sleep(1800);
    }

    const dataTransfer = new DataTransfer();
    for (const fileInfo of mediaToUpload) {
      const file = await readMediaFile(fileInfo, isImagePost ? "image/png" : "video/mp4");
      if (!file) {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
      }
      dataTransfer.items.add(file);
    }

    if (isImagePost) {
      const uploadButton = Array.from(document.querySelectorAll<HTMLElement>("button")).find(
        (button) => button.textContent?.trim() === "上传图片",
      );
      const imageInput = document.querySelector<HTMLInputElement>(
        'input[type="file"][accept*="image"], input[type="file"]',
      );
      if (uploadButton?.parentElement?.parentElement) {
        simulateDragAndDrop(uploadButton.parentElement.parentElement as HTMLElement, dataTransfer);
      } else if (imageInput) {
        imageInput.files = dataTransfer.files;
        imageInput.dispatchEvent(new Event("change", { bubbles: true }));
        imageInput.dispatchEvent(new Event("input", { bubbles: true }));
      } else {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
      }
    } else {
      const videoInput = document.querySelector<HTMLInputElement>(
        'input[type="file"][accept*="video"], input[type="file"]',
      );
      if (!videoInput) {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
      }
      videoInput.files = dataTransfer.files;
      videoInput.dispatchEvent(new Event("change", { bubbles: true }));
      videoInput.dispatchEvent(new Event("input", { bubbles: true }));
    }

    const editorSelector =
      '#work-description-edit, div[placeholder="添加合适的话题和描述，作品能获得更多推荐～"][contenteditable="true"], div[contenteditable="true"], textarea[placeholder*="作品描述"]';
    const descriptionInput = (await waitForElement(editorSelector, 30_000).catch(() => null)) as HTMLElement | null;
    if (!descriptionInput) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "upload_failed",
      };
    }

    descriptionInput.focus();
    // 拼接标题、内容、tags(快手话题 #tag,限 4 个)
    const tagSuffix = tags.length
      ? ` ${tags
          .slice(0, 4)
          .map((t) => `#${t}`)
          .join(" ")}`
      : "";
    const textContent = `${title ? `${title}\n` : ""}${content}${tagSuffix}`;
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    pasteEvent.clipboardData?.setData("text/plain", textContent);
    descriptionInput.dispatchEvent(pasteEvent);

    await sleep(3000);

    if (!data.isAutoPublish) {
      return { postpilotPrepared: true, postpilotPublished: false };
    }

    let publishButton: HTMLElement | null = null;
    for (let attempt = 0; attempt < 25; attempt += 1) {
      if (hasDailyLimitReached()) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "daily_quota_reached" };
      }
      if (hasRateLimitOrCaptcha()) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "captcha_required" };
      }
      publishButton = findPublishButton();
      if (publishButton) break;
      await sleep(1500);
    }

    if (!publishButton) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_button_disabled" };
    }

    const startedHref = location.href;
    publishButton.click();

    let confirmed = false;
    let postpilotUrl: string | undefined;
    for (let i = 0; i < 30; i += 1) {
      await sleep(1000);
      if (isLoginRequired()) {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
      }
      if (hasDailyLimitReached()) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "daily_quota_reached" };
      }
      if (hasRateLimitOrCaptcha()) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "captcha_required" };
      }
      const confirmModalBtn = Array.from(
        document.querySelectorAll<HTMLElement>(
          ".ant-modal-footer button.ant-btn-primary, .ant-modal-confirm-btns button.ant-btn-primary, [role='dialog'] button",
        ),
      ).find(
        (el) =>
          /^(?:确认|确定|确认发布|继续发布)$/.test((el.textContent || "").trim()) &&
          !(el as HTMLButtonElement).disabled,
      );
      if (confirmModalBtn) {
        confirmModalBtn.click();
        await sleep(1200);
      }
      const txt = document.body?.innerText || "";
      if (
        (location.href !== startedHref && /article\/manage|content\/manage/i.test(location.href)) ||
        /发布成功|图文发布成功|定时发布成功/.test(txt)
      ) {
        confirmed = true;
        postpilotUrl = /article\/manage|content\/manage/i.test(location.href) ? location.href : undefined;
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
    console.error("快手动态发布失败:", error);
    return {
      postpilotPrepared: false,
      postpilotPublished: false,
      postpilotReason: isLoginRequired() ? "login_required" : "upload_failed",
    };
  }
}
