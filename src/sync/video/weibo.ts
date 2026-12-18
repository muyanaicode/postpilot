import type { FileData, SyncData, VideoData } from "../common";

export async function VideoWeibo(data: SyncData) {
  const { content, video, title, tags, cover, horizontalCover, description, original, scheduledPublishTime } =
    data.data as VideoData;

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

  async function fetchMedia(media: FileData): Promise<Response> {
    try {
      const res = await fetch(media.url);
      if (res.ok) return res;
    } catch {}
    if (media.originUrl && media.originUrl !== media.url) {
      return fetch(media.originUrl);
    }
    return fetch(media.url);
  }

  function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
    const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    element.focus();
    if (setter) setter.call(element, value);
    else element.value = value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function stripDuplicateWeiboTags(text: string, tagList?: string[]): string {
    if (!tagList?.length || !text) return text;
    let cleaned = text;
    for (const raw of tagList) {
      const tag = raw.replace(/^#+|#+$/g, "").trim();
      if (!tag) continue;
      const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      cleaned = cleaned.replace(new RegExp(`(?:^|\\s)#${escaped}#?(?=\\s|$)`, "g"), " ");
    }
    return cleaned
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function formatDate(date: Date): string {
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function isLoginRequired(): boolean {
    return /newlogin|passport\.weibo|login\.sina/i.test(location.href);
  }

  function hasCaptcha(): boolean {
    return Boolean(document.querySelector("div.geetest_captcha.geetest_boxShow, div.geetest_panel"));
  }

  function waitForElement(selector: string, timeout = 15000): Promise<Element> {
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

  function simulateDragAndDrop(dropTarget: Element, dataTransfer: DataTransfer) {
    const dragEnter = new DragEvent("dragenter", { bubbles: true, dataTransfer });
    const dragOver = new DragEvent("dragover", { bubbles: true, dataTransfer });
    const drop = new DragEvent("drop", { bubbles: true, dataTransfer });
    dropTarget.dispatchEvent(dragEnter);
    dropTarget.dispatchEvent(dragOver);
    dropTarget.dispatchEvent(drop);
  }

  function uploadViaPageFileInput(file: File): Promise<boolean> {
    return new Promise((resolve) => {
      const requestId = crypto.randomUUID();
      let settled = false;

      const finish = (success: boolean) => {
        if (settled) return;
        settled = true;
        window.removeEventListener("message", handleResult);
        resolve(success);
      };

      const handleResult = (event: MessageEvent) => {
        if (
          event.source === window &&
          event.data?.type === "WEIBO_UPLOAD_VIDEO_RESULT" &&
          event.data?.requestId === requestId
        ) {
          finish(event.data.success === true);
        }
      };

      window.addEventListener("message", handleResult);
      window.postMessage({ type: "WEIBO_UPLOAD_VIDEO", requestId, files: [file] }, "*");
      setTimeout(() => finish(false), 8000);
    });
  }

  async function uploadCover(coverData: FileData) {
    const cropCoverLink = Array.from(document.querySelectorAll("a, button, span")).find(
      (e) => e.textContent?.includes("裁剪封面") || e.textContent?.includes("上传封面"),
    );
    if (!cropCoverLink) return;

    (cropCoverLink as HTMLElement).click();
    await sleep(1000);

    const fileInput = document.querySelector<HTMLInputElement>(
      "input[type='file'][accept*='.jpg'], input[type='file'][accept*='image']",
    );
    if (!fileInput || (coverData.type && !coverData.type.includes("image/"))) return;

    const response = await fetchMedia(coverData);
    if (!response.ok) return;
    const coverBlob = await response.blob();
    const imageFile = new File([coverBlob], coverData.name, { type: coverData.type || coverBlob.type || "image/jpeg" });
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(imageFile);
    if (dataTransfer.files.length === 0) return;

    fileInput.files = dataTransfer.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(3000);

    const tab1 = document.querySelector("div.wbpro-tab1");
    const doneButtons = tab1?.nextElementSibling?.querySelectorAll(
      "div.wbpro-layer div.wbpro-layer-btn.woo-box-flex.woo-box-justifyCenter button",
    );
    const doneButton =
      Array.from(doneButtons ?? []).find((e) => e.textContent?.trim() === "完成") ||
      Array.from(document.querySelectorAll("button")).find((e) => e.textContent?.trim() === "完成");
    if (doneButton) {
      (doneButton as HTMLElement).click();
    }
  }

  try {
    await sleep(1000);
    if (isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }

    if (!video) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
    }

    let uploadBtn: Element | null = null;
    for (let i = 0; i < 24; i++) {
      uploadBtn =
        document.querySelector("button[id^='video_button_upload_']") ||
        Array.from(document.querySelectorAll("button")).find((button) => button.textContent?.includes("上传视频")) ||
        null;
      if (uploadBtn) break;
      await sleep(500);
    }
    if (!uploadBtn) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "upload_failed",
      };
    }

    const response = await fetchMedia(video);
    if (!response.ok) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
    }
    const videoBlob = await response.blob();
    const videoFile = new File([videoBlob], video.name, { type: video.type || videoBlob.type || "video/mp4" });

    const uploadedViaPageInput = await uploadViaPageFileInput(videoFile);
    if (!uploadedViaPageInput) {
      const dedicatedVideoInput = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="file"]')).find(
        (el) => /video|mp4|mov/i.test(el.accept || "") && !/image/i.test(el.accept || ""),
      );
      if (dedicatedVideoInput) {
        const dt = new DataTransfer();
        dt.items.add(videoFile);
        dedicatedVideoInput.files = dt.files;
        dedicatedVideoInput.dispatchEvent(new Event("change", { bubbles: true }));
        dedicatedVideoInput.dispatchEvent(new Event("input", { bubbles: true }));
      } else {
        const uploadVideoButton = Array.from(document.querySelectorAll("button")).find((button) =>
          button.textContent?.includes("上传视频"),
        );
        const dragArea = uploadVideoButton?.parentElement?.parentElement;
        if (!dragArea) {
          return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
        }
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(videoFile);
        simulateDragAndDrop(dragArea, dataTransfer);
      }
    }

    await sleep(3000);
    const titleReady = await waitForElement('input[placeholder*="填写标题"]', 25000).catch(() => null);
    if (!titleReady) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: hasCaptcha() ? "captcha_required" : isLoginRequired() ? "login_required" : "upload_failed",
      };
    }

    if (hasCaptcha()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "captcha_required" };
    }

    if (original !== false) {
      const radioTexts = document.querySelectorAll("span.woo-radio-text");
      const originalSpan = Array.from(radioTexts).find((span) => span.textContent?.trim() === "原创");
      if (originalSpan) {
        (originalSpan as HTMLElement).click();
        await sleep(400);
      }
    }

    const titleInput = titleReady as HTMLInputElement;
    if (title) {
      setNativeValue(titleInput, title.slice(0, 30));
    }

    const descriptionInput = document.querySelector(
      'textarea[placeholder="有什么新鲜事想分享给大家？"], textarea[placeholder*="分享"]',
    ) as HTMLTextAreaElement | null;
    if (descriptionInput) {
      const limitedTags = (tags || []).slice(0, 5);
      const cleanBody = stripDuplicateWeiboTags(description || content || "", limitedTags);
      const tagsText = limitedTags.map((tag) => `#${tag}#`).join(" ");
      const fullContent = [tagsText, cleanBody].filter(Boolean).join(" ");
      setNativeValue(descriptionInput, fullContent);
    }

    if (cover || horizontalCover) {
      let isLandscape = false;
      const objUrl = URL.createObjectURL(videoFile);
      const probe = document.createElement("video");
      probe.preload = "metadata";
      probe.src = objUrl;
      try {
        for (let i = 0; i < 20; i++) {
          if (probe.videoWidth > 0 || probe.error) break;
          await sleep(150);
        }
        isLandscape = probe.videoWidth > 0 && probe.videoWidth > probe.videoHeight;
      } finally {
        probe.removeAttribute("src");
        URL.revokeObjectURL(objUrl);
      }
      const selectedCover = isLandscape ? horizontalCover || cover : cover || horizontalCover;
      if (selectedCover) {
        await uploadCover(selectedCover).catch((err) => console.warn("微博封面上传失败:", err));
      }
    }

    let nativeScheduleApplied = false;
    if (scheduledPublishTime && scheduledPublishTime > Date.now()) {
      const schedToggle = Array.from(document.querySelectorAll<HTMLElement>("label, span, button")).find((el) =>
        /定时发布/.test(el.textContent?.trim() || ""),
      );
      if (schedToggle) {
        schedToggle.click();
        await sleep(500);
        const schedInput = document.querySelector<HTMLInputElement>(
          'input[placeholder*="定时"], input[placeholder*="时间"]',
        );
        if (schedInput) {
          setNativeValue(schedInput, formatDate(new Date(scheduledPublishTime)));
          nativeScheduleApplied = true;
        }
      }
      if (!nativeScheduleApplied) {
        const draftBtn = Array.from(document.querySelectorAll<HTMLElement>("button, a")).find((el) =>
          /存草稿|保存草稿/.test(el.textContent?.trim() || ""),
        );
        if (draftBtn) {
          draftBtn.click();
          await sleep(1500);
        }
        return {
          postpilotPrepared: true,
          postpilotPublished: false,
          postpilotReason: "no_native_schedule_saved_draft",
        };
      }
    }

    if (data.isAutoPublish !== true) {
      return { postpilotPrepared: true, postpilotPublished: false };
    }

    const findSendButton = (): HTMLButtonElement | null => {
      const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).filter((btn) => {
        if (btn.offsetParent === null) return false;
        const rect = btn.getBoundingClientRect();
        if (rect.width < 20 || rect.height < 20) return false;
        const text = (btn.textContent || "").trim();
        return text === "发布" || text === "立即发布" || text === "定时发布";
      });
      const enabledPrimary = buttons.find(
        (btn) =>
          (btn.className.includes("primary") || btn.className.includes("woo-button-main")) &&
          !btn.disabled &&
          btn.getAttribute("aria-disabled") !== "true",
      );
      if (enabledPrimary) return enabledPrimary;
      const enabledExact = buttons.find((btn) => !btn.disabled && btn.getAttribute("aria-disabled") !== "true");
      return enabledExact ?? null;
    };

    let readyButton: HTMLButtonElement | null = null;
    for (let attempt = 0; attempt < 150; attempt++) {
      if (hasCaptcha()) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "captcha_required" };
      }
      readyButton = findSendButton();
      if (readyButton) break;
      await sleep(2000);
    }

    if (!readyButton) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "upload_timeout" };
    }

    readyButton.click();
    let confirmed = false;
    for (let i = 0; i < 35; i++) {
      await sleep(1000);
      if (hasCaptcha()) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "captcha_required" };
      }
      const modalConfirm = Array.from(
        document.querySelectorAll<HTMLButtonElement>(
          ".woo-dialog-ctrl button.woo-button-primary, .woo-dialog button.woo-button-main, [role='dialog'] button",
        ),
      ).find((btn) => {
        const text = (btn.textContent || "").trim();
        return (text === "确定" || text === "确认发布" || text === "继续发布") && !btn.disabled;
      });
      if (modalConfirm) {
        modalConfirm.click();
        await sleep(1000);
      }
      const txt = document.body?.innerText || "";
      const leftUploadForm =
        !/\/upload\/channel/i.test(location.pathname) ||
        (!document.querySelector('input[placeholder*="填写标题"]') && /发布成功|审核中|我的视频/.test(txt));
      if (leftUploadForm || /发布成功|已发送|定时发布成功|视频发布成功|已提交审核/i.test(txt)) {
        confirmed = true;
        break;
      }
    }

    return {
      postpilotPrepared: true,
      postpilotPublished: confirmed,
      postpilotUrl: confirmed ? location.href : undefined,
      postpilotReason: confirmed
        ? nativeScheduleApplied
          ? "scheduled_confirmed"
          : "published_confirmed"
        : "publish_unconfirmed",
    };
  } catch (error) {
    console.error("填入微博内容或上传视频时出错:", error);
    return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
  }
}
