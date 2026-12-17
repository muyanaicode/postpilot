import type { FileData, SyncData, VideoData } from "../common";

export async function VideoBilibili(data: SyncData) {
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

  function escapeHtml(value: string): string {
    return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function isLoginRequired(): boolean {
    return /passport\.bilibili\.com|\/login/i.test(location.href);
  }

  function hasCaptcha(): boolean {
    return (
      Boolean(
        document.querySelector(
          ".geetest_panel, .geetest_boxShow, .bili-mini-mask, [class*='geetest_captcha'], [class*='geetest_holder']",
        ),
      ) || /投稿过于频繁|操作太频繁|今日投稿已达上限/.test(document.body?.innerText || "")
    );
  }

  function findCoverEntry(): { element: HTMLElement; isFallbackEntry: boolean } | null {
    const emptyPill = document.querySelector(".cover-empty-pill, .cover-empty") as HTMLElement | null;
    if (emptyPill) return { element: emptyPill, isFallbackEntry: true };

    const existingEntry = document.querySelector("div.cover-main-img > div.img") as HTMLElement | null;
    if (existingEntry) return { element: existingEntry, isFallbackEntry: false };

    const coverMain = document.querySelector("div.cover-main") as HTMLElement | null;
    const matchCoverText = (el: HTMLElement) => {
      const txt = el.textContent?.trim() || "";
      return (
        txt.length <= 12 &&
        (txt.includes("添加封面") || txt.includes("更换封面") || txt.includes("封面设置") || txt.includes("上传封面"))
      );
    };
    const fallbackEntry =
      Array.from(coverMain?.querySelectorAll<HTMLElement>("span, div, button") ?? []).find(
        (el) => el.children.length === 0 && matchCoverText(el),
      ) ||
      Array.from(document.querySelectorAll<HTMLElement>("span, div, button")).find(
        (el) => el.children.length === 0 && matchCoverText(el),
      );
    if (fallbackEntry) return { element: fallbackEntry, isFallbackEntry: true };

    return null;
  }

  function findDoneButton(): HTMLElement | null {
    const footerButton = Array.from(document.querySelectorAll<HTMLElement>("div.cover-select-footer-pick button")).find(
      (btn) => btn.textContent?.trim() === "完成",
    );
    if (footerButton) return footerButton;

    return (
      Array.from(document.querySelectorAll<HTMLElement>("div.submit, button")).find(
        (button) => button.textContent?.trim() === "完成",
      ) ?? null
    );
  }

  function applyOriginalDeclaration(isOriginal: boolean): void {
    const originalCheckbox = document.querySelector(
      "div.original-input-wrp input[type='checkbox']",
    ) as HTMLInputElement | null;
    if (originalCheckbox) {
      if (isOriginal && !originalCheckbox.checked) {
        originalCheckbox.click();
      } else if (!isOriginal && originalCheckbox.checked) {
        originalCheckbox.click();
      }
      return;
    }

    const radioLabels = isOriginal ? ["自制"] : ["转载", "非自制"];
    const originalRadio = Array.from(document.querySelectorAll<HTMLElement>("span.check-radio-v2-name")).find((span) =>
      radioLabels.some((label) => span.textContent?.trim() === label || span.textContent?.includes(label)),
    );
    if (originalRadio) originalRadio.click();
  }

  async function selectPartition(category?: string | number): Promise<void> {
    if (!category) return;
    const parts = String(category)
      .split(/->|>|\//)
      .map((item) => item.trim())
      .filter(Boolean);
    if (!parts.length) return;
    const trigger =
      (document.querySelector("div.select-controller") as HTMLElement | null) ||
      (Array.from(document.querySelectorAll<HTMLElement>("div, span"))
        .find((el) => el.textContent?.trim() === "分区")
        ?.parentElement?.querySelector<HTMLElement>("[class*='select'], [class*='controller']") ??
        null);
    if (!trigger) return;
    trigger.click();
    await sleep(500);
    for (const part of parts) {
      const option = Array.from(
        document.querySelectorAll<HTMLElement>(
          "div.drop-list-v2-item, div.drop-cascader-list-item, div.select-item-cont, li",
        ),
      ).find((el) => el.textContent?.trim() === part || el.textContent?.includes(part));
      if (option) {
        option.click();
        await sleep(400);
      }
    }
  }

  async function setScheduledPublishTime(scheduledPublishTime: number): Promise<void> {
    const timeContainer = document.querySelector(".time-container") as HTMLElement | null;
    const switchEl =
      (timeContainer?.querySelector(".switch-container, .bcc-switch, input[type='checkbox']") as HTMLElement | null) ||
      Array.from(document.querySelectorAll<HTMLElement>("span, label, div"))
        .find((el) => el.textContent?.trim() === "定时发布")
        ?.parentElement?.querySelector<HTMLElement>(".switch-container, .bcc-switch, input[type='checkbox']") ||
      null;
    if (!switchEl) return;
    if (!switchEl.classList.contains("switch-container-active")) {
      switchEl.click();
      await sleep(700);
    }

    // B站要求定时至少在 5 分钟后、15 天内，分钟按 5 分钟步进对齐
    const targetDate = new Date(scheduledPublishTime);
    const roundedMinutes = Math.round(targetDate.getMinutes() / 5) * 5;
    if (roundedMinutes === 60) {
      targetDate.setHours(targetDate.getHours() + 1, 0, 0, 0);
    } else {
      targetDate.setMinutes(roundedMinutes, 0, 0);
    }
    const pad = (n: number) => String(n).padStart(2, "0");
    const targetMonthLabel = `${targetDate.getFullYear()}年${targetDate.getMonth() + 1}月`;
    const targetDayStr = String(targetDate.getDate());
    const targetHourStr = pad(targetDate.getHours());
    const targetMinStr = pad(targetDate.getMinutes());

    const dateBtn = document.querySelector(".d-time-date-picker-wrp .date-picker-date") as HTMLElement | null;
    if (dateBtn) {
      dateBtn.click();
      await sleep(500);
      for (let step = 0; step < 3; step++) {
        const navTitle =
          document.querySelector(".date-picker-container .date-picker-nav-title")?.textContent?.trim() || "";
        if (navTitle.includes(targetMonthLabel)) break;
        const nextMonth = document.querySelector(
          ".date-picker-container .next-btn-day:not(.date-select-disabled)",
        ) as HTMLElement | null;
        if (!nextMonth) break;
        nextMonth.click();
        await sleep(300);
      }
      const dayItems = Array.from(
        document.querySelectorAll<HTMLElement>(".date-picker-container .date-picker-body-item"),
      ).filter(
        (el) =>
          !el.classList.contains("weekend-item") &&
          !el.classList.contains("date-select-disabled") &&
          !el.classList.contains("prev-month") &&
          !el.classList.contains("next-month"),
      );
      const targetDayEl = dayItems.find((el) => el.textContent?.trim() === targetDayStr);
      if (targetDayEl) {
        targetDayEl.click();
        await sleep(400);
      }
    }

    const timerBtn = document.querySelector(".d-time-date-picker-wrp .date-picker-timer") as HTMLElement | null;
    if (timerBtn) {
      timerBtn.click();
      await sleep(500);
      const cols = document.querySelectorAll<HTMLElement>(".time-picker-container .time-picker-panel-select-wrp");
      if (cols[0]) {
        const hourEl = Array.from(
          cols[0].querySelectorAll<HTMLElement>(".time-picker-panel-select-item:not(.time-select-disabled)"),
        ).find((el) => el.textContent?.trim() === targetHourStr);
        if (hourEl) {
          hourEl.scrollIntoView({ block: "center" });
          await sleep(150);
          hourEl.click();
          await sleep(300);
        }
      }
      if (cols[1]) {
        const minEl = Array.from(
          cols[1].querySelectorAll<HTMLElement>(".time-picker-panel-select-item:not(.time-select-disabled)"),
        ).find((el) => el.textContent?.trim() === targetMinStr);
        if (minEl) {
          minEl.scrollIntoView({ block: "center" });
          await sleep(150);
          minEl.click();
          await sleep(300);
        }
      }
      const titleAnchor = document.querySelector(".time-container .section-title-content-main") as HTMLElement | null;
      titleAnchor?.click();
      await sleep(400);
    }
  }

  async function uploadCover(cover: FileData): Promise<boolean> {
    await waitForElementOptional("div.cover-main-img > div.img, div.cover-main");
    const coverEntry = findCoverEntry();
    if (!coverEntry) return false;

    coverEntry.element.click();
    await sleep(coverEntry.isFallbackEntry ? 1500 : 1000);

    const tabContainer = document.querySelector("div.cover-select-header-tab");
    if (tabContainer) {
      const uploadTab =
        Array.from(tabContainer.querySelectorAll<HTMLElement>("*")).find((el) =>
          el.textContent?.includes("上传封面"),
        ) ?? (tabContainer.firstChild?.nextSibling as HTMLElement | undefined);
      if (uploadTab) {
        uploadTab.click();
        await sleep(1000);
      }
    }

    const fileInput = document.querySelector(
      "div.bcc-upload-wrapper > input[type='file'][accept*='image'], input[type='file'][accept='image/png, image/jpeg'], input[type='file'][accept*='image']",
    ) as HTMLInputElement | null;
    if (!fileInput || (cover.type && !cover.type.includes("image/"))) return false;

    const response = await fetchMedia(cover);
    if (!response.ok) return false;
    const coverBlob = await response.blob();
    const coverFile = new File([coverBlob], cover.name, { type: cover.type || coverBlob.type || "image/jpeg" });
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(coverFile);
    if (dataTransfer.files.length === 0) return false;

    fileInput.files = dataTransfer.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));

    let doneButton: HTMLElement | null = null;
    for (let i = 0; i < 24; i++) {
      await sleep(500);
      const btn = findDoneButton();
      if (btn && !(btn as HTMLButtonElement).disabled && !btn.className.includes("disabled")) {
        doneButton = btn;
        break;
      }
    }
    if (doneButton) {
      doneButton.click();
      await sleep(1200);
      const syncConfirmEl = Array.from(document.querySelectorAll<HTMLElement>("button, span, div")).find(
        (el) => el.children.length === 0 && el.textContent?.trim() === "确认同步",
      );
      if (syncConfirmEl) {
        (syncConfirmEl.closest("button") || syncConfirmEl).click();
        await sleep(1500);
        const finalDone = findDoneButton();
        if (finalDone) {
          finalDone.click();
          await sleep(1500);
        }
      }
      for (let i = 0; i < 12; i++) {
        const modalPick = document.querySelector("div.cover-select-footer-pick") as HTMLElement | null;
        if (!modalPick || modalPick.offsetParent === null) break;
        if (i === 4) {
          const retryDone = findDoneButton();
          if (retryDone && !(retryDone as HTMLButtonElement).disabled) retryDone.click();
        }
        await sleep(500);
      }
      return true;
    }
    return false;
  }

  async function uploadVideo(file: File): Promise<boolean> {
    const fileInput = (await waitForElementOptional('input[type="file"]', 15000)) as HTMLInputElement | null;
    if (!fileInput) return false;

    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    fileInput.files = dataTransfer.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }

  async function waitForUploadCompletion(timeout = 600000): Promise<boolean> {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (isLoginRequired()) return false;
      const done = Array.from(document.querySelectorAll("span, div")).some((el) => {
        const text = el.textContent?.trim() || "";
        return text.includes("上传完成") || text === "100%" || text.includes("重新上传");
      });
      if (done) return true;
      await sleep(1500);
    }
    return false;
  }

  try {
    if (isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }
    if (hasCaptcha()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "captcha_required" };
    }

    const {
      content,
      video,
      title,
      tags,
      cover,
      horizontalCover,
      description,
      original,
      category,
      scheduledPublishTime,
    } = data.data as VideoData;

    const videoDescription = description ?? content;
    const isOriginal = original !== false;

    if (!video) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
    }

    const dismissLocalDraft = Array.from(document.querySelectorAll<HTMLElement>("span, button, a")).find(
      (el) => el.textContent?.trim() === "不用了",
    );
    if (dismissLocalDraft) {
      dismissLocalDraft.click();
      await sleep(500);
    }

    const fileInputReady = await waitForElementOptional('input[type="file"]', 12000);
    if (!fileInputReady) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "upload_failed",
      };
    }
    await sleep(800);

    const response = await fetchMedia(video);
    if (!response.ok) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
    }
    const blob = await response.blob();
    const extension = video.name.split(".").pop() || "mp4";
    const safeTitle = (title || "video").replace(/[\\/:*?"<>|]/g, "_").slice(0, 60);
    const videoFile = new File([blob], `${safeTitle}.${extension}`, { type: video.type || blob.type || "video/mp4" });

    if (!(await uploadVideo(videoFile))) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
    }

    const uploadDone = await waitForUploadCompletion();
    if (!uploadDone && isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }

    const titleInput =
      ((await waitForElementOptional(
        'input[placeholder="请输入稿件标题"], input[placeholder*="稿件标题"], input[maxlength="80"][type="text"]',
      )) as HTMLInputElement | null) ||
      ((await waitForElementOptional('input.input-val[type="text"][maxlength="80"]', 3000)) as HTMLInputElement | null);
    if (title && titleInput) {
      setNativeValue(titleInput, title.slice(0, 80));
    }

    const editor = (await waitForElementOptional('div.ql-editor[contenteditable="true"]')) as HTMLDivElement | null;
    if (editor) {
      const lines = (videoDescription || "").split(/\r?\n/);
      editor.innerHTML = lines.map((line) => (line ? `<p>${escapeHtml(line)}</p>` : "<p><br></p>")).join("");
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      editor.dispatchEvent(new Event("change", { bubbles: true }));
    }

    await selectPartition(category);
    applyOriginalDeclaration(isOriginal);
    await sleep(1500);

    try {
      const existingTags = document.querySelectorAll("div.tag-pre-wrp > div.label-item-v2-container");
      for (let i = 0; i < existingTags.length; i++) {
        const closeButton = (existingTags[i] as HTMLElement).querySelector(
          ".label-item-v2-close",
        ) as HTMLElement | null;
        if (closeButton) {
          closeButton.click();
          await sleep(250);
        }
      }

      if (tags && tags.length > 0) {
        const tagInput = document.querySelector(
          'input[placeholder*="Enter"], input[placeholder*="标签"]',
        ) as HTMLInputElement | null;
        if (tagInput) {
          for (const tag of tags.slice(0, 10)) {
            setNativeValue(tagInput, tag);
            await sleep(200);
            tagInput.dispatchEvent(
              new KeyboardEvent("keydown", {
                bubbles: true,
                cancelable: true,
                key: "Enter",
                code: "Enter",
                keyCode: 13,
                which: 13,
              }),
            );
            await sleep(600);
          }
        }
      }
    } catch (error) {
      console.warn("Bilibili 标签处理失败:", error);
    }

    const coverToUpload = horizontalCover || cover;
    if (coverToUpload) {
      await uploadCover(coverToUpload).catch((error) => {
        console.warn("Bilibili 封面上传失败:", error);
        return false;
      });
    }

    if (scheduledPublishTime && scheduledPublishTime > Date.now()) {
      await sleep(800);
      await setScheduledPublishTime(scheduledPublishTime);
    }

    await sleep(2500);

    if (!data.isAutoPublish) {
      return { postpilotPrepared: true, postpilotPublished: false };
    }

    if (!uploadDone) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "upload_timeout" };
    }

    if (hasCaptcha()) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "captcha_required" };
    }

    const submitButton =
      (document.querySelector("span.submit-add") as HTMLElement | null) ||
      Array.from(document.querySelectorAll<HTMLElement>("button, span, div")).find(
        (el) => el.children.length === 0 && /^(立即投稿|定时投稿|立即发布|投稿)$/.test(el.textContent?.trim() || ""),
      ) ||
      null;

    if (!submitButton) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_unconfirmed" };
    }

    const clickTarget = (submitButton.closest("button") as HTMLElement | null) || submitButton;
    clickTarget.scrollIntoView({ block: "center" });
    await sleep(400);
    clickTarget.click();
    let confirmed = false;
    for (let i = 0; i < 30; i++) {
      await sleep(1000);
      if (hasCaptcha()) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "captcha_required" };
      }
      const bodyText = document.body?.innerText || "";
      if (/upload-manager|article\/video|稿件投递成功|投稿成功|定时发布成功|再投一个/i.test(location.href + bodyText)) {
        confirmed = true;
        break;
      }
      if (i === 12 && /\/upload\/video\/frame/i.test(location.href)) {
        clickTarget.scrollIntoView({ block: "center" });
        clickTarget.click();
      }
    }

    return {
      postpilotPrepared: true,
      postpilotPublished: confirmed,
      postpilotUrl: confirmed ? location.href : undefined,
      postpilotReason: confirmed
        ? scheduledPublishTime && scheduledPublishTime > Date.now()
          ? "scheduled_confirmed"
          : "published_confirmed"
        : "publish_unconfirmed",
    };
  } catch (error) {
    console.error("BilibiliVideo 发布过程中出错:", error);
    return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
  }
}
