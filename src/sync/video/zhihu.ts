import type { FileData, SyncData, VideoData } from "../common";

export async function VideoZhihu(data: SyncData) {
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

  function stripDuplicateTags(text: string, tagList?: string[]): string {
    if (!tagList?.length || !text) return text;
    let cleaned = text;
    for (const raw of tagList) {
      const tag = raw.replace(/^#+|#+$/g, "").trim();
      if (!tag) continue;
      const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      cleaned = cleaned.replace(new RegExp(`(?:^|\\s)#${escaped}(?=\\s|$)`, "g"), " ");
    }
    return cleaned
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function isLoginRequired(): boolean {
    return /\/signin|\/login/i.test(location.href) || /扫码登录|验证码登录/.test(document.body?.innerText || "");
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

  async function waitForElementOptional(selector: string, timeout = 10000): Promise<Element | null> {
    return waitForElement(selector, timeout).catch(() => null);
  }

  async function pasteText(element: HTMLElement, text: string): Promise<void> {
    const before =
      element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
        ? element.value
        : element.textContent || "";
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    pasteEvent.clipboardData.setData("text/plain", text);
    element.dispatchEvent(pasteEvent);
    await sleep(150);

    const after =
      element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
        ? element.value
        : element.textContent || "";
    if (after !== before) {
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
      return;
    }

    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      setNativeValue(element, `${element.value}${text}`);
    } else {
      element.textContent = `${element.textContent || ""}${text}`;
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  async function uploadVideo(file: File): Promise<boolean> {
    const fileInput =
      document.querySelector<HTMLInputElement>(
        'input.VideoUploadButton-fileInput[type="file"], input[type="file"][accept*="video"]',
      ) || ((await waitForElementOptional("input[type=file]", 12000)) as HTMLInputElement | null);
    if (!fileInput) return false;

    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    fileInput.files = dataTransfer.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }

  async function uploadCover(cover: NonNullable<VideoData["cover"]>): Promise<boolean> {
    const coverButton = (await waitForElementOptional("div.VideoUploadForm-imageEditButton")) as HTMLElement | null;
    if (!coverButton) return false;

    coverButton.click();
    await waitForElementOptional("h3.Modal-title");

    const uploadTabs = document.querySelectorAll("h3.Modal-title div");
    const localUploadTab = Array.from(uploadTabs).find((tab) => tab.textContent?.trim() === "本地上传") as
      | HTMLElement
      | undefined;
    if (localUploadTab) {
      localUploadTab.click();
    }
    const fileInput = (await waitForElementOptional("input[type='file'][accept*='image']")) as HTMLInputElement | null;
    if (!fileInput || (cover.type && !cover.type.includes("image/"))) return false;

    const response = await fetchMedia(cover);
    if (!response.ok) return false;
    const coverBlob = await response.blob();
    const coverFile = new File([coverBlob], cover.name, { type: cover.type || coverBlob.type || "image/jpeg" });
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(coverFile);
    fileInput.files = dataTransfer.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));

    await sleep(1200);
    const confirmButton = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "确认选择" || button.textContent?.trim() === "确定",
    ) as HTMLElement | undefined;
    if (!confirmButton) return false;
    confirmButton.click();
    return true;
  }

  async function fillDescription(descriptionText: string): Promise<void> {
    const contentEditable = (await waitForElementOptional('div[contenteditable="true"]', 5000)) as HTMLElement | null;
    if (contentEditable) {
      contentEditable.click();
      await sleep(400);
      contentEditable.focus();
      contentEditable.replaceChildren();
      contentEditable.dispatchEvent(new Event("input", { bubbles: true }));
      contentEditable.dispatchEvent(new Event("change", { bubbles: true }));
      await pasteText(contentEditable, `${descriptionText}\n`);
      await sleep(400);
      return;
    }

    const textarea = (await waitForElementOptional(
      'textarea[placeholder*="视频简介"]',
      5000,
    )) as HTMLTextAreaElement | null;
    if (textarea) {
      setNativeValue(textarea, descriptionText);
      textarea.blur();
    }
  }

  async function addTags(tags: string[]): Promise<void> {
    if (tags.length === 0) return;
    const contentEditor = (await waitForElementOptional('div[contenteditable="true"]', 5000)) as HTMLElement | null;
    if (!contentEditor) return;

    for (const tag of tags.slice(0, 5)) {
      contentEditor.focus();
      const pasteEvent = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: new DataTransfer(),
      });
      pasteEvent.clipboardData.setData("text/plain", `#${tag}`);
      contentEditor.dispatchEvent(pasteEvent);
      await sleep(900);

      const activeSuggestion = document.querySelector("div.Menu-item.is-active") as HTMLElement | null;
      if (activeSuggestion) {
        const newTopic = activeSuggestion.querySelector("span.new-topic") as HTMLElement | null;
        if (newTopic?.textContent?.trim() === "创建新话题") {
          newTopic.click();
        } else {
          activeSuggestion.click();
        }
        await sleep(800);
      }
    }

    contentEditor.blur();
  }

  async function waitForUploadComplete(timeout = 300000): Promise<boolean> {
    await sleep(8000);
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const txt = document.body?.innerText || "";
      const stillUploading = /上传中|正在上传|\b\d{1,2}%\b/.test(txt);
      const actionBtnReady = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).some(
        (b) => /^(发布视频|保存草稿|存草稿)$/.test(b.textContent?.trim() || "") && !b.disabled,
      );
      const hasDone = actionBtnReady || /100%|上传完成|上传成功|重新上传|更换视频|删除/.test(txt);
      if (hasDone && !stillUploading) return true;
      await sleep(1500);
    }
    return false;
  }

  try {
    await sleep(2500);
    if (isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }

    const { content, video, title, description, tags = [], cover, scheduledPublishTime } = data.data as VideoData;
    if (!video) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
    }

    const ignoreDraftButton = Array.from(document.querySelectorAll<HTMLElement>("button")).find(
      (b) => b.textContent?.trim() === "忽略",
    );
    if (ignoreDraftButton) {
      ignoreDraftButton.click();
      await sleep(600);
      const confirmIgnore = Array.from(document.querySelectorAll<HTMLElement>(".Modal-content button, button")).find(
        (b) => /^(确定|确认|确认忽略)$/.test(b.textContent?.trim() || ""),
      );
      if (confirmIgnore) {
        confirmIgnore.click();
        await sleep(600);
      }
    }

    const response = await fetchMedia(video);
    if (!response.ok) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
    }
    const videoBlob = await response.blob();
    const videoFile = new File([videoBlob], video.name, { type: video.type || videoBlob.type || "video/mp4" });
    const videoUploaded = await uploadVideo(videoFile);
    if (!videoUploaded) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "upload_failed",
      };
    }

    await sleep(4000);

    const titleInput = (await waitForElementOptional(
      'input[placeholder="输入视频标题"], input[placeholder*="标题"]',
      12000,
    )) as HTMLInputElement | null;
    if (titleInput) {
      setNativeValue(titleInput, (title || content.slice(0, 20)).slice(0, 50));
    }

    const cleanBody = stripDuplicateTags(description || content || "", tags);
    await fillDescription(cleanBody);
    await addTags(tags).catch((err) => console.warn("知乎标签处理失败:", err));

    if (cover) {
      await uploadCover(cover).catch((err) => console.warn("知乎封面上传失败:", err));
    }

    const uploadDone = await waitForUploadComplete();

    // 知乎视频投稿表单无原生未来排期，未来定时先保存草稿由本地队列到期触发
    if (scheduledPublishTime && scheduledPublishTime > Date.now()) {
      const saveDraftButton = Array.from(document.querySelectorAll<HTMLElement>("button, div")).find((el) =>
        /保存草稿|存草稿/.test(el.textContent?.trim() || ""),
      );
      if (saveDraftButton) {
        saveDraftButton.click();
        await sleep(1500);
      }
      return {
        postpilotPrepared: true,
        postpilotPublished: false,
        postpilotReason: "no_native_schedule_saved_draft",
      };
    }

    if (data.isAutoPublish !== true) {
      return { postpilotPrepared: true, postpilotPublished: false };
    }
    if (!uploadDone) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "upload_timeout" };
    }

    await sleep(2000);
    const buttonMatches = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).filter(
      (btn) =>
        btn.offsetParent !== null &&
        !btn.disabled &&
        btn.getAttribute("aria-disabled") !== "true" &&
        /^(发布|发布视频)$/.test((btn.textContent || "").trim()),
    );
    const publishButton: HTMLElement | null =
      buttonMatches[buttonMatches.length - 1] ??
      Array.from(document.querySelectorAll<HTMLElement>('[role="button"]')).find(
        (el) =>
          el.offsetParent !== null &&
          /^(发布|发布视频)$/.test((el.textContent || "").trim()) &&
          el.getAttribute("aria-disabled") !== "true",
      ) ??
      null;
    if (!publishButton) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_unconfirmed" };
    }

    publishButton.click();
    let confirmed = false;
    for (let i = 0; i < 35; i++) {
      await sleep(1000);
      const txt = document.body?.innerText || "";
      if (/\/zvideo\/\d+|\/creator\/manage|发布成功|审核中|创作中心|内容管理|视频管理/i.test(location.href + txt)) {
        confirmed = true;
        break;
      }
    }

    return {
      postpilotPrepared: true,
      postpilotPublished: confirmed,
      postpilotUrl: confirmed ? location.href : undefined,
      postpilotReason: confirmed ? "published_confirmed" : "publish_unconfirmed",
    };
  } catch (error) {
    console.error("知乎视频发布过程中出错:", error);
    return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
  }
}
