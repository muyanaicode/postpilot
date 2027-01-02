import type { FileData, SyncData, VideoData } from "../common";

export async function VideoYoutube(data: SyncData) {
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

  function decodeBase64Bytes(base64: string): Uint8Array {
    const fromB64 = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }).fromBase64;
    if (typeof fromB64 === "function") {
      return fromB64.call(Uint8Array, base64);
    }
    const bin = atob(base64);
    const ab = new ArrayBuffer(bin.length);
    const bytes = new Uint8Array(ab);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  async function fetchBridgeChunks(url: string): Promise<{ bytes: Blob[]; type: string } | null> {
    if (!/^http:\/\/127\.0\.0\.1:\d+\/v1\/media\/[a-f0-9]{64}/i.test(url)) return null;
    if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return null;
    const chunkSize = 4 * 1024 * 1024;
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

  async function readMediaAsFile(media: FileData, fallbackName: string, fallbackType: string): Promise<File | null> {
    const targetName = media.name || fallbackName;
    const targetType = media.type || fallbackType;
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
      const direct = await reader(media, targetName, targetType).catch(() => null);
      if (direct) return direct;
    }
    const candidates = [media.url, media.originUrl].filter(
      (u, idx, arr): u is string => Boolean(u) && arr.indexOf(u) === idx,
    );
    for (const url of candidates) {
      const streamed = await fetchBridgeChunks(url);
      if (streamed) {
        return new File(streamed.bytes, targetName, { type: targetType || streamed.type });
      }
    }
    for (const url of candidates) {
      try {
        const res = await fetch(url);
        if (!res.ok) continue;
        const blob = await res.blob();
        if (blob.size > 0) {
          return new File([blob], targetName, { type: targetType || blob.type });
        }
      } catch {}
    }
    return null;
  }

  function isLoginRequired(): boolean {
    if (/accounts\.google\.com|ServiceLogin|signin/i.test(location.href)) return true;
    const text = document.body?.innerText || "";
    const hasStudioShell = Boolean(
      document.querySelector("ytcp-icon-button#upload-icon, ytcp-button#create-icon, ytcp-uploads-dialog"),
    );
    return !hasStudioShell && /Sign in|登录.*Google|使用.*Google.*账号/i.test(text);
  }

  async function waitForElement(selector: string, timeout = 15000): Promise<Element | null> {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const found = document.querySelector(selector);
      if (found) return found;
      await sleep(400);
    }
    return null;
  }

  function extractYouTubeVideoId(href: string): string | null {
    if (!href) return null;
    const match =
      href.match(/youtu\.be\/([A-Za-z0-9_-]{11})/i) ||
      href.match(/[?&]v=([A-Za-z0-9_-]{11})/i) ||
      href.match(/\/shorts\/([A-Za-z0-9_-]{11})/i) ||
      href.match(/\/video\/([A-Za-z0-9_-]{11})/i);
    return match?.[1] ?? null;
  }

  function findScopedUploadedVideoLink(): { id: string | null; url?: string } {
    const scopedSelectors =
      'ytcp-video-share-dialog a[href*="youtu.be/"], ytcp-video-share-dialog a[href*="youtube.com/watch"], ytcp-video-share-dialog a[href*="youtube.com/shorts"], ytcp-uploads-still-processing-dialog a[href*="youtu.be/"], ytcp-uploads-still-processing-dialog a[href*="youtube.com/watch"], ytcp-uploads-dialog a[href*="youtu.be/"], ytcp-uploads-dialog a[href*="youtube.com/watch"], ytcp-uploads-dialog a[href*="youtube.com/shorts"]';
    const el = document.querySelector<HTMLAnchorElement>(scopedSelectors);
    if (!el?.href) return { id: null };
    return { id: extractYouTubeVideoId(el.href), url: el.href };
  }

  function collectDeepText(node: Element | ShadowRoot | null): string {
    if (!node) return "";
    const parts: string[] = [];
    const direct = (node as HTMLElement).innerText || node.textContent || "";
    if (direct.trim()) parts.push(direct.trim());
    const elements = node.querySelectorAll("*");
    for (const el of elements) {
      const sr = (el as HTMLElement).shadowRoot;
      if (sr) {
        const nested = collectDeepText(sr);
        if (nested) parts.push(nested);
      }
    }
    return parts.join(" ");
  }

  function sanitizeYouTubeText(raw: string): string {
    return raw.replace(/</g, "‹").replace(/>/g, "›");
  }

  function findStudioValidationError(): string | null {
    const invalidFields = Array.from(
      document.querySelectorAll<HTMLElement>(
        "ytcp-uploads-dialog [invalid], #title-textarea[invalid], #description-textarea[invalid]",
      ),
    );
    if (invalidFields.length === 0) return null;
    const errorShorts = Array.from(document.querySelectorAll<HTMLElement>("ytcp-uploads-dialog .error-short"))
      .filter((el) => el.offsetParent !== null && (el.textContent || "").trim().length > 0)
      .map((el) => (el.textContent || "").trim());
    return errorShorts.join(" | ") || invalidFields.map((el) => el.id || el.tagName.toLowerCase()).join(", ");
  }

  function setNativeInput(input: HTMLInputElement, value: string): void {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    input.focus();
    if (setter) setter.call(input, value);
    else input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
    input.blur();
  }

  async function setStudioTextbox(textbox: HTMLElement, text: string): Promise<void> {
    textbox.focus();
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(textbox);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    document.execCommand("selectAll", false);
    document.execCommand("delete", false);
    textbox.textContent = "";
    await sleep(250);
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    pasteEvent.clipboardData?.setData("text/plain", text);
    textbox.dispatchEvent(pasteEvent);
    await sleep(300);
    if (!textbox.textContent?.trim() && text.trim()) {
      textbox.textContent = text;
      textbox.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    }
    textbox.blur();
  }

  async function triggerUploadDialog(): Promise<HTMLInputElement | null> {
    const existingInput = document.querySelector<HTMLInputElement>(
      'ytcp-uploads-file-picker input[type="file"], input[type="file"][name="Filedata"], input[type="file"]',
    );
    if (existingInput) return existingInput;

    const uploadIcon = (await waitForElement("ytcp-icon-button#upload-icon", 8000)) as HTMLElement | null;
    if (uploadIcon) {
      const innerBtn = uploadIcon.querySelector<HTMLElement>("button") || uploadIcon;
      innerBtn.click();
      await sleep(1200);
    }
    const afterIcon = document.querySelector<HTMLInputElement>(
      'ytcp-uploads-file-picker input[type="file"], input[type="file"][name="Filedata"], input[type="file"]',
    );
    if (afterIcon) return afterIcon;

    const createBtn = (await waitForElement(
      'ytcp-button#create-icon, ytcp-button[aria-label="Create"], ytcp-button[aria-label="创建"], button[aria-label="Create"], button[aria-label="创建"]',
      6000,
    )) as HTMLElement | null;
    if (createBtn) {
      const innerBtn = createBtn.querySelector<HTMLElement>("button") || createBtn;
      innerBtn.click();
      await sleep(800);
      const menuItems = Array.from(
        document.querySelectorAll<HTMLElement>('tp-yt-paper-item, ytcp-ve, [role="menuitem"]'),
      );
      const uploadMenu = menuItems.find((el) => /Upload videos?|上传视频/i.test(el.textContent?.trim() || ""));
      uploadMenu?.click();
      await sleep(1000);
    }

    return (await waitForElement(
      'ytcp-uploads-file-picker input[type="file"], input[type="file"][name="Filedata"], input[type="file"]',
      12000,
    )) as HTMLInputElement | null;
  }

  async function uploadCover(cover: FileData): Promise<void> {
    if (cover.type && !cover.type.includes("image/")) return;
    const coverInput = (await waitForElement(
      'input#file-loader.ytcp-thumbnail-uploader, ytcp-thumbnail-uploader input[type="file"], input[type="file"][accept*="image"]',
      6000,
    )) as HTMLInputElement | null;
    if (!coverInput) return;

    const coverFile = await readMediaAsFile(cover, cover.name || "cover.jpg", cover.type || "image/jpeg");
    if (!coverFile) return;
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(coverFile);
    if (dataTransfer.files.length === 0) return;

    coverInput.files = dataTransfer.files;
    coverInput.dispatchEvent(new Event("change", { bubbles: true }));
    coverInput.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(1500);
  }

  function formatYouTubeDate(date: Date, existingValue = ""): string {
    const y = date.getFullYear();
    const m = date.getMonth() + 1;
    const d = date.getDate();
    if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(existingValue.trim())) {
      return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    }
    if (/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(existingValue.trim())) {
      return `${y}/${m}/${d}`;
    }
    const lang = (document.documentElement.lang || navigator.language || "en").toLowerCase();
    if (/^\d{4}年/.test(existingValue.trim()) || lang.startsWith("zh")) {
      return `${y}年${m}月${d}日`;
    }
    return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  }

  function formatYouTubeTime(date: Date, existingValue = ""): string {
    const totalMins = Math.floor(date.getMinutes() / 15) * 15;
    const hours24 = date.getHours();
    const mm = String(totalMins).padStart(2, "0");
    if (/\b(am|pm)\b/i.test(existingValue)) {
      const suffix = hours24 >= 12 ? "PM" : "AM";
      const h12 = hours24 % 12 || 12;
      return `${h12}:${mm} ${suffix}`;
    }
    const hh = String(hours24).padStart(2, "0");
    return `${hh}:${mm}`;
  }

  try {
    const studioWaitDeadline = Date.now() + 10_000;
    while (Date.now() < studioWaitDeadline) {
      if (isLoginRequired()) {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
      }
      if (
        document.querySelector(
          'ytcp-icon-button#upload-icon, ytcp-button#create-icon, ytcp-uploads-file-picker input[type="file"], input[type="file"][name="Filedata"]',
        )
      ) {
        break;
      }
      await sleep(500);
    }
    if (isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }

    const videoData = data.data as VideoData;
    if (!videoData.video) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "missing_video" };
    }

    const fileInput = await triggerUploadDialog();
    if (!fileInput) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "upload_trigger_not_found",
      };
    }

    const ext = videoData.video.name.split(".").pop() || "mp4";
    const safeBase = (videoData.title || "video").replace(/[/\\:*?"<>|]/g, "_").slice(0, 80);
    const videoFile = await readMediaAsFile(videoData.video, `${safeBase}.${ext}`, videoData.video.type || "video/mp4");
    if (!videoFile) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "video_fetch_failed" };
    }
    const dt = new DataTransfer();
    dt.items.add(videoFile);
    fileInput.files = dt.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));

    // Wait for Details form (#title-textarea)
    const titleArea = await waitForElement("#title-textarea", 30_000);
    if (!titleArea) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "details_form_timeout" };
    }
    await sleep(2000);
    let uploadedVideoId: string | null = null;
    let uploadedVideoUrl: string | undefined;
    const initialLink = findScopedUploadedVideoLink();
    if (initialLink.id) {
      uploadedVideoId = initialLink.id;
      uploadedVideoUrl = initialLink.url;
    }

    const titleInput = titleArea.querySelector("#textbox") as HTMLElement | null;
    if (!titleInput) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "title_input_missing" };
    }
    const cleanTitle = sanitizeYouTubeText((videoData.title || "").trim()).slice(0, 100);
    if (cleanTitle) {
      await setStudioTextbox(titleInput, cleanTitle);
    }

    const descArea = document.querySelector("#description-textarea");
    const descInput = descArea?.querySelector("#textbox") as HTMLElement | null;
    if (descInput) {
      const baseDesc = (videoData.description || videoData.content || "").trim();
      const tagLine = (videoData.tags || [])
        .slice(0, 15)
        .map((t) => `#${t.replace(/^#/, "").trim()}`)
        .filter((t) => t.length > 1)
        .join(" ");
      const fullDesc = sanitizeYouTubeText([baseDesc, tagLine].filter(Boolean).join("\n\n")).slice(0, 5000);
      if (fullDesc) {
        await setStudioTextbox(descInput, fullDesc);
      }
    }

    const coverMedia = videoData.horizontalCover || videoData.cover;
    if (coverMedia) {
      await uploadCover(coverMedia).catch((err) => console.warn("YouTube thumbnail upload skipped:", err));
    }

    // Audience: Not made for kids (required before Next)
    const notForKids = (await waitForElement(
      'tp-yt-paper-radio-button[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"]',
      10_000,
    )) as HTMLElement | null;
    if (notForKids) {
      notForKids.scrollIntoView({ block: "center" });
      await sleep(250);
      notForKids.click();
      await sleep(500);
      if (notForKids.getAttribute("aria-checked") !== "true") {
        notForKids.click();
        await sleep(350);
      }
    }

    // Altered content disclosure (YouTube Studio 2025/2026 optional required radio)
    const wantsAlteredContent =
      videoData.alteredContent === true ||
      videoData.platformSettings?.alteredContent === true ||
      videoData.platformSettings?.containsSyntheticMedia === true;
    const alteredSelector = wantsAlteredContent
      ? 'tp-yt-paper-radio-button[name="VIDEO_HAS_ALTERED_CONTENT_YES"], ytcp-altered-content-select tp-yt-paper-radio-button[name*="YES"]'
      : 'tp-yt-paper-radio-button[name="VIDEO_HAS_ALTERED_CONTENT_NO"], ytcp-altered-content-select tp-yt-paper-radio-button[name*="NO"]';
    const alteredRadio = document.querySelector<HTMLElement>(alteredSelector);
    if (alteredRadio && alteredRadio.getAttribute("aria-checked") !== "true") {
      alteredRadio.scrollIntoView({ block: "center" });
      await sleep(200);
      alteredRadio.click();
      await sleep(350);
      if (alteredRadio.getAttribute("aria-checked") !== "true") {
        alteredRadio.click();
        await sleep(250);
      }
    }

    // Advance adaptively until Visibility step is visibly rendered (handles 3 or 4 steps including Monetization)
    const visibilitySelector =
      'tp-yt-paper-radio-button[name="PUBLIC"], tp-yt-paper-radio-button[name="PRIVATE"], #schedule-radio-button, tp-yt-paper-radio-button[name="SCHEDULE"], #second-container-expand-button';
    for (let step = 0; step < 6; step += 1) {
      const visibleVisControl = Array.from(document.querySelectorAll<HTMLElement>(visibilitySelector)).some(
        (el) => el.offsetParent !== null,
      );
      if (visibleVisControl) break;
      const nextBtn = (await waitForElement("#next-button", 8000)) as HTMLElement | null;
      if (!nextBtn) break;
      if (nextBtn.getAttribute("aria-disabled") === "true") {
        const validationErr = findStudioValidationError();
        if (validationErr) {
          console.warn("YouTube Studio validation error blocked #next-button:", validationErr);
          return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "validation_error" };
        }
        break;
      }
      nextBtn.click();
      await sleep(1200);
    }

    const scheduledMs = videoData.scheduledPublishTime;
    const wantsSchedule = typeof scheduledMs === "number" && scheduledMs > Date.now() + 15 * 60_000;

    if (wantsSchedule) {
      const minLeadMs = Date.now() + 25 * 60_000;
      const effectiveScheduleMs =
        scheduledMs < minLeadMs ? Math.ceil((Date.now() + 30 * 60_000) / (15 * 60_000)) * 15 * 60_000 : scheduledMs;
      const scheduleExpand = (await waitForElement(
        "#schedule-radio-button, tp-yt-paper-radio-button[name='SCHEDULE'], #second-container-expand-button",
        8000,
      )) as HTMLElement | null;
      if (scheduleExpand) {
        scheduleExpand.scrollIntoView({ block: "center" });
        await sleep(250);
        scheduleExpand.click();
        await sleep(1000);
      }
      const targetDate = new Date(effectiveScheduleMs);
      const datePickerTrigger = document.querySelector<HTMLElement>("#datepicker-trigger");
      if (datePickerTrigger) {
        datePickerTrigger.scrollIntoView({ block: "center" });
        datePickerTrigger.click();
        await sleep(600);
      }
      const dateInput = document.querySelector<HTMLInputElement>(
        "ytcp-date-picker input, tp-yt-paper-dialog[opened] ytcp-date-picker input, #datepicker-trigger input, input[aria-label*='Date'], input[aria-label*='日期']",
      );
      if (dateInput) {
        setNativeInput(dateInput, formatYouTubeDate(targetDate, dateInput.value));
        await sleep(600);
      }
      const timeInput = document.querySelector<HTMLInputElement>(
        "#time-of-day-container input, input[aria-label*='Time'], input[aria-label*='时间']",
      );
      if (timeInput) {
        const formattedTime = formatYouTubeTime(targetDate, timeInput.value);
        timeInput.scrollIntoView({ block: "center" });
        timeInput.click();
        await sleep(500);
        const normTime = formattedTime.replace(/\s+/g, "").toLowerCase();
        const dropdownItem = Array.from(
          document.querySelectorAll<HTMLElement>(
            "tp-yt-paper-dialog[opened] tp-yt-paper-item, ytcp-text-menu[opened] tp-yt-paper-item, tp-yt-paper-listbox tp-yt-paper-item",
          ),
        ).find((item) => {
          if (item.offsetParent === null) return false;
          const label = (item.textContent || "").replace(/\s+/g, "").toLowerCase();
          return label === normTime || label === normTime.replace(/^0/, "");
        });
        if (dropdownItem) {
          dropdownItem.click();
          await sleep(500);
        } else {
          setNativeInput(timeInput, formattedTime);
          timeInput.blur();
          await sleep(600);
        }
      }
      if (document.querySelector<HTMLElement>("ytcp-date-picker tp-yt-paper-dialog[opened]")) {
        const headerEl = document.querySelector<HTMLElement>(
          "ytcp-uploads-dialog #header, ytcp-visibility-select #header",
        );
        headerEl?.click();
        await sleep(300);
      }
      const schedRadio = document.querySelector<HTMLElement>(
        "tp-yt-paper-radio-button[name='SCHEDULE'], #schedule-radio-button",
      );
      if (schedRadio && schedRadio.getAttribute("aria-checked") === "false") {
        schedRadio.click();
        await sleep(400);
      }
    } else {
      const visName = data.isAutoPublish === true ? "PUBLIC" : "PRIVATE";
      const visRadio = document.querySelector<HTMLElement>(`tp-yt-paper-radio-button[name="${visName}"]`);
      if (visRadio) {
        visRadio.scrollIntoView({ block: "center" });
        visRadio.click();
        await sleep(600);
        if (data.isAutoPublish === true && visRadio.getAttribute("aria-checked") !== "true") {
          visRadio.click();
          await sleep(500);
        }
      } else if (data.isAutoPublish === true) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_unconfirmed" };
      }
    }

    if (data.isAutoPublish !== true) {
      return { postpilotPrepared: true, postpilotPublished: false };
    }

    if (!uploadedVideoId) {
      const prePublishLink = findScopedUploadedVideoLink();
      if (prePublishLink.id) {
        uploadedVideoId = prePublishLink.id;
        uploadedVideoUrl = prePublishLink.url;
      }
    }

    const uploadDeadline = Date.now() + (videoFile.size > 200 * 1024 * 1024 ? 900_000 : 300_000);
    while (Date.now() < uploadDeadline) {
      const progressText =
        document.querySelector(".progress-label, ytcp-video-upload-progress")?.textContent?.trim() || "";
      const stillUploading = /Uploading\s+\d+%|正在上传\s*\d+%/i.test(progressText);
      const doneBtn = document.querySelector<HTMLElement>("#done-button");
      const doneEnabled = Boolean(doneBtn && doneBtn.getAttribute("aria-disabled") !== "true");
      if (doneEnabled && !stillUploading) break;
      await sleep(2000);
    }

    if (!wantsSchedule) {
      const publicRadio = document.querySelector<HTMLElement>('tp-yt-paper-radio-button[name="PUBLIC"]');
      if (publicRadio && publicRadio.getAttribute("aria-checked") !== "true") {
        publicRadio.scrollIntoView({ block: "center" });
        publicRadio.click();
        await sleep(500);
      }
      if (publicRadio && publicRadio.getAttribute("aria-checked") !== "true") {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_unconfirmed" };
      }
    }

    const doneButton = document.querySelector<HTMLElement>("#done-button");
    if (!doneButton || doneButton.getAttribute("aria-disabled") === "true") {
      const validationErr = findStudioValidationError();
      if (validationErr) {
        console.warn("YouTube Studio validation error blocked #done-button:", validationErr);
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "validation_error" };
      }
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_button_disabled" };
    }

    (doneButton.querySelector<HTMLElement>("button") || doneButton).click();
    let confirmed = false;
    let videoUrl: string | undefined;
    for (let i = 0; i < 60; i += 1) {
      await sleep(1000);
      const confirmLabelRe =
        /^(?:Publish anyway|Publish|Schedule|Got it|仍然发布|仍要发布|继续发布|预定发布|定时发布|预定时间|安排发布|发布|确定|确认|知道了)$/i;
      const secondaryConfirm = Array.from(
        document.querySelectorAll<HTMLElement>(
          "ytcp-prechecks-warning-dialog #confirm-button, ytcp-confirmation-dialog #confirm-button, ytcp-dialog[opened] #confirm-button, ytcp-dialog[opened] #primary-action-button, tp-yt-paper-dialog[opened] ytcp-button#confirm-button, tp-yt-paper-dialog[opened] button",
        ),
      ).find((el) => {
        if (el.closest("#done-button, #close-button, ytcp-video-share-dialog, ytcp-uploads-still-processing-dialog")) {
          return false;
        }
        if (el.offsetParent === null) return false;
        if (
          (el as HTMLButtonElement).disabled ||
          el.getAttribute("aria-disabled") === "true" ||
          Boolean(el.closest('[aria-disabled="true"]'))
        ) {
          return false;
        }
        if (
          (el.closest("ytcp-prechecks-warning-dialog, ytcp-confirmation-dialog") ||
            !el.closest("ytcp-uploads-dialog")) &&
          (el.id === "confirm-button" || el.id === "primary-action-button" || Boolean(el.closest("#confirm-button")))
        ) {
          return true;
        }
        if (el.closest("ytcp-uploads-dialog") && el.id !== "confirm-button") return false;
        const text = (el.textContent || "").trim();
        const ariaLabel = (el.getAttribute("aria-label") || "").trim();
        return confirmLabelRe.test(text) || confirmLabelRe.test(ariaLabel);
      });
      if (secondaryConfirm) {
        (secondaryConfirm.querySelector<HTMLElement>("button") || secondaryConfirm).click();
        await sleep(1200);
        continue;
      }
      const scopedLink = findScopedUploadedVideoLink();
      if (scopedLink.url) {
        const candidateId = scopedLink.id;
        if (!uploadedVideoId || (candidateId && candidateId === uploadedVideoId)) {
          videoUrl = scopedLink.url;
          if (!uploadedVideoId && candidateId) uploadedVideoId = candidateId;
        }
      }
      const dialogText = Array.from(
        document.querySelectorAll(
          "ytcp-video-share-dialog, ytcp-uploads-still-processing-dialog, ytcp-dialog[opened], tp-yt-paper-dialog[opened], [role='dialog']",
        ),
      )
        .filter(
          (el) =>
            !el.closest("ytcp-uploads-dialog") ||
            el.matches("ytcp-video-share-dialog, ytcp-uploads-still-processing-dialog"),
        )
        .map((el) => collectDeepText(el))
        .join(" ");
      const shareDialogEl = document.querySelector<HTMLElement>(
        "ytcp-video-share-dialog, ytcp-uploads-still-processing-dialog",
      );
      const shareDialogVisible = Boolean(
        shareDialogEl && !shareDialogEl.hidden && shareDialogEl.offsetParent !== null && (videoUrl || uploadedVideoUrl),
      );
      const uploadDialog = document.querySelector<HTMLElement>("ytcp-uploads-dialog");
      const innerUploadPaperDialog = uploadDialog?.querySelector<HTMLElement>("tp-yt-paper-dialog") ?? null;
      const uploadDialogClosed =
        !uploadDialog ||
        uploadDialog.hidden ||
        uploadDialog.offsetParent === null ||
        (Boolean(innerUploadPaperDialog) &&
          !innerUploadPaperDialog?.hasAttribute("opened") &&
          innerUploadPaperDialog?.getAttribute("aria-hidden") === "true");
      const hasErrorBanner = Array.from(
        document.querySelectorAll<HTMLElement>(
          "ytcp-uploads-dialog .error-short, ytcp-uploads-dialog [error], tp-yt-paper-toast[opened], ytcp-toast",
        ),
      ).some((el) => {
        if (el.offsetParent === null) return false;
        const t = (el.textContent || "").trim();
        return /error|failed|unable|could not|invalid|失败|错误|无效|无法/i.test(t);
      });
      if (
        (dialogText &&
          /Video published|Video scheduled|Video will be made public|Scheduled to be public|Video processing|Checks complete|Share a link|Copy video link|视频已发布|已定时发布|视频已预定|视频已安排|预定发布|预定于|已安排在|已安排为|已完成上传|视频正在处理|视频上传完毕|即将开始处理|分享链接|复制视频链接|视频链接|Scheduled for|将在以下时间发布|将在.*公开|Processing will begin shortly|still processing/i.test(
            dialogText,
          )) ||
        (shareDialogVisible && !hasErrorBanner) ||
        (uploadDialogClosed && i >= 3 && !hasErrorBanner)
      ) {
        confirmed = true;
        break;
      }
    }

    if (confirmed && !videoUrl && uploadedVideoUrl) {
      videoUrl = uploadedVideoUrl;
    }

    return {
      postpilotPrepared: true,
      postpilotPublished: confirmed,
      ...(videoUrl ? { postpilotUrl: videoUrl } : {}),
      postpilotReason: confirmed
        ? wantsSchedule
          ? "scheduled_confirmed"
          : "published_confirmed"
        : "publish_unconfirmed",
    };
  } catch (error) {
    console.error("YoutubeVideo 发布过程中出错:", error);
    return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
  }
}
