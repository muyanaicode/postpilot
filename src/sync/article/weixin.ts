/**
 * WeChat Official Account (`ARTICLE_WEIXIN`) browser draft adapter (`https://mp.weixin.qq.com/`).
 * Zero runtime imports invariant (compatible with chrome.scripting.executeScript serialization).
 *
 * Productized capabilities:
 * - Honors `articleData.original` and `platformSettings` (`original`, `original_article_type`,
 *   `allow_reprint`, `reprint_permit_type`, `allow_reprint_modify`, `can_reward`,
 *   `content_source_url`, `open_comment`, `author`) to declare originality (`copyright_type0="1"`)
 *   when creating the draft, with automatic non-original fallback if the account is ineligible.
 * - Handles inline `data:` URI images via `dataUrlToBlob()` (no `fetch("data:")`) and prefers
 *   `__ppReadBridgeFile` for local bridge media streaming.
 * - Detects `login_required` cleanly and returns structured `{ postpilotPrepared, postpilotPublished,
 *   postpilotUrl, postpilotReason }` before navigating to `appmsg_edit` for final human/QR confirmation.
 */
import type { ArticleData, SyncData } from "~sync/common";

interface WeixinUploadResult {
  fileId: number;
  url: string;
}

interface CropedImage {
  url: string;
  fileId: number;
  height: number;
  width: number;
  ratio?: string;
}

interface CropConfig {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  x1_abs: number;
  y1_abs: number;
  x2_abs: number;
  y2_abs: number;
}

interface ShareImageInfo {
  url: string;
  fileId: number;
  height: number;
  width: number;
}

interface WeixinOriginalConfig {
  declareOriginal: boolean;
  author: string;
  originalArticleType: string;
  allowReprint: boolean;
  reprintPermitCode: string;
  allowReprintModify: boolean;
  canReward: boolean;
  openComment: boolean;
  contentSourceUrl: string;
}

export async function ArticleWeixin(data: SyncData) {
  await new Promise((resolve) => setTimeout(resolve, 800));

  function isLoginRequiredUrl(): boolean {
    return /\/cgi-bin\/loginpage|action=login/i.test(location.href);
  }

  function dataUrlToBlob(dataUrl: string, fallbackType = "image/jpeg"): Blob | null {
    const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(dataUrl);
    if (!match) return null;
    const mime = (match[1] || fallbackType).trim();
    const isBase64 = Boolean(match[2]);
    const payload = match[3] || "";
    try {
      let bytes: Uint8Array;
      if (isBase64) {
        const binary = atob(payload);
        bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      } else {
        bytes = new TextEncoder().encode(decodeURIComponent(payload));
      }
      return bytes.byteLength > 0 ? new Blob([bytes], { type: mime }) : null;
    } catch {
      return null;
    }
  }

  async function resolveMediaBlob(url: string, fallbackName = "image.jpg"): Promise<Blob> {
    if (url.startsWith("data:")) {
      const converted = dataUrlToBlob(url);
      if (converted) return converted;
      throw new Error("Invalid data URI image");
    }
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
      const direct = await reader(
        { url, originUrl: url, name: fallbackName, type: "image/jpeg" },
        fallbackName,
        "image/jpeg",
      ).catch(() => null);
      if (direct && direct.size > 0) return direct;
    }
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`获取图片失败 (HTTP ${response.status})`);
    }
    return response.blob();
  }

  function resolveOriginalConfig(article: ArticleData, fallbackNickname: string): WeixinOriginalConfig {
    const ps = (article.platformSettings ?? {}) as Record<string, unknown>;
    const declareOriginal = typeof ps.original === "boolean" ? ps.original : article.original !== false;
    const rawAuthor =
      (typeof ps.author === "string" && ps.author.trim()) ||
      (typeof article.author === "string" && article.author.trim()) ||
      fallbackNickname.trim() ||
      "";
    const author = (rawAuthor || (declareOriginal ? "原创作者" : "")).slice(0, 32);
    const originalArticleType =
      typeof ps.original_article_type === "string" ? ps.original_article_type.trim().slice(0, 32) : "";
    const reprintPolicy =
      ps.reprint_permit_type === "white_list_only" || ps.reprint_permit_type === "forbid_reprint"
        ? ps.reprint_permit_type
        : "allow_reprint";
    const allowReprint = typeof ps.allow_reprint === "boolean" ? ps.allow_reprint : reprintPolicy !== "forbid_reprint";
    const reprintPermitCode = !declareOriginal
      ? ""
      : reprintPolicy === "forbid_reprint" || !allowReprint
        ? "3"
        : reprintPolicy === "white_list_only"
          ? "1"
          : "2";
    const allowReprintModify = Boolean(declareOriginal && allowReprint && ps.allow_reprint_modify === true);
    const canReward = Boolean(declareOriginal && ps.can_reward === true);
    const openComment = typeof ps.open_comment === "boolean" ? ps.open_comment : article.allowComment !== false;
    const contentSourceUrl =
      typeof ps.content_source_url === "string" ? ps.content_source_url.trim().slice(0, 512) : "";
    return {
      declareOriginal,
      author,
      originalArticleType,
      allowReprint,
      reprintPermitCode,
      allowReprintModify,
      canReward,
      openComment,
      contentSourceUrl,
    };
  }

  async function readInfo(): Promise<{ token: string; nickname: string; ticket: string; userName: string } | null> {
    if (isLoginRequiredUrl()) return null;
    const response = await fetch("https://mp.weixin.qq.com/");
    const html = await response.text();

    const dataMatch = html.match(/window\.wx\.commonData\s*=\s*\{([\s\S]*?)\};/);
    if (!dataMatch) {
      const token = html.match(/"&token\s*=\s*([^"]+)"/)?.[1] || "";
      const nickname = html.match(/nick_name\s*:\s*"([^"]+)",/)?.[1] || "";
      const ticket = html.match(/ticket\s*:\s*"(\w+)",/)?.[1] || "";
      const userName = html.match(/user_name\s*:\s*"(\w+)",/)?.[1] || "";
      if (!token) return null;
      return { token, nickname: decodeURIComponent(nickname), ticket, userName };
    }

    const tokenMatch = dataMatch[1].match(/t:\s*["'](\d+)["']/);
    const nicknameMatch = dataMatch[1].match(/nick_name:\s*["']([^"']+)["']/);
    const ticketMatch = dataMatch[1].match(/ticket:\s*["'](\w+)["']/);
    const userNameMatch = dataMatch[1].match(/user_name:\s*["'](\w+)["']/);

    if (!tokenMatch) return null;

    return {
      token: tokenMatch[1],
      nickname: nicknameMatch ? nicknameMatch[1] : "",
      ticket: ticketMatch ? ticketMatch[1] : "",
      userName: userNameMatch ? userNameMatch[1] : "",
    };
  }

  const accountInfo = await readInfo();
  if (!accountInfo) {
    return {
      postpilotPrepared: false,
      postpilotPublished: false,
      postpilotReason: "login_required",
    };
  }
  const { token, nickname, ticket, userName } = accountInfo;
  const articleData = data.data as ArticleData;
  const origCfg = resolveOriginalConfig(articleData, nickname);

  async function getImageInfo(url: string): Promise<{ width: number; height: number; blob: Blob }> {
    const blob = await resolveMediaBlob(url, "cover.jpg");
    return new Promise((resolve, reject) => {
      const img = new Image();
      const objectUrl = URL.createObjectURL(blob);
      img.onload = () => {
        resolve({ width: img.width, height: img.height, blob });
        URL.revokeObjectURL(objectUrl);
      };
      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        reject(new Error("获取图片尺寸失败"));
      };
      img.src = objectUrl;
    });
  }

  function calculateCropConfig(ratio: number, width: number, height: number): CropConfig {
    let x1: number;
    let y1: number;
    let x2: number;
    let y2: number;
    let x1_abs: number;
    let y1_abs: number;
    let x2_abs: number;
    let y2_abs: number;

    if (width / height > ratio) {
      const targetWidth = height * ratio;
      const cropPercent = (width - targetWidth) / 2 / width;
      x1 = cropPercent;
      y1 = 0;
      x2 = 1 - cropPercent;
      y2 = 1;
      x1_abs = Math.round(x1 * width);
      y1_abs = Math.round(y1 * height);
      x2_abs = Math.round(x2 * width);
      y2_abs = Math.round(y2 * height);
    } else {
      const targetHeight = width / ratio;
      const cropPercent = (height - targetHeight) / 2 / height;
      x1 = 0;
      y1 = cropPercent;
      x2 = 1;
      y2 = 1 - cropPercent;
      x1_abs = Math.round(x1 * width);
      y1_abs = Math.round(y1 * height);
      x2_abs = Math.round(x2 * width);
      y2_abs = Math.round(y2 * height);
    }

    return { x1, y1, x2, y2, x1_abs, y1_abs, x2_abs, y2_abs };
  }

  async function uploadImage(file: { url: string }, scene = 8): Promise<WeixinUploadResult | null> {
    const formData = new FormData();
    const blob = await resolveMediaBlob(file.url, `${Date.now()}.jpg`);

    formData.append("type", blob.type || "image/jpeg");
    formData.append("id", Date.now().toString());
    formData.append("name", `${Date.now()}.jpg`);
    formData.append("lastModifiedDate", new Date().toString());
    formData.append("size", blob.size.toString());
    formData.append("file", blob, `${Date.now()}.jpg`);

    const url = new URL("https://mp.weixin.qq.com/cgi-bin/filetransfer");
    const timestamp = Math.floor(Date.now() / 1000);
    const seq = Date.now().toString();

    url.searchParams.append("action", "upload_material");
    url.searchParams.append("f", "json");
    url.searchParams.append("scene", scene.toString());
    url.searchParams.append("writetype", "doublewrite");
    url.searchParams.append("groupid", "1");
    url.searchParams.append("ticket_id", userName);
    url.searchParams.append("ticket", ticket);
    url.searchParams.append("svr_time", timestamp.toString());
    url.searchParams.append("token", token);
    url.searchParams.append("lang", "zh_CN");
    url.searchParams.append("seq", seq);
    url.searchParams.append("t", Math.random().toString());

    const response = await fetch(url.toString(), { method: "POST", body: formData });
    const result = await response.json();
    if (result?.base_resp?.err_msg !== "ok") return null;

    return {
      fileId: Number.parseInt(result.content, 10),
      url: result.cdn_url,
    };
  }

  async function uploadImageBySource(sourceUrl: string): Promise<WeixinUploadResult | null> {
    if (!/^https?:\/\//i.test(sourceUrl)) return null;
    const url = new URL("https://mp.weixin.qq.com/cgi-bin/uploadimg2cdn");
    url.searchParams.append("lang", "zh_CN");
    url.searchParams.append("token", token);
    url.searchParams.append("t", Math.random().toString());

    const formData = new FormData();
    formData.append("imgurl", sourceUrl);
    formData.append("t", "ajax-editor-upload-img");
    formData.append("token", token);
    formData.append("lang", "zh_CN");
    formData.append("f", "json");
    formData.append("ajax", "1");

    try {
      const response = await fetch(url.toString(), { method: "POST", body: formData });
      const result = await response.json();
      if (result.errcode !== 0 || !result.url) return null;
      return { fileId: Number(result.file_id) || 0, url: result.url };
    } catch {
      return null;
    }
  }

  async function cropImage(image: WeixinUploadResult, cropConfigs: CropConfig[]): Promise<CropedImage[] | null> {
    const formData = new FormData();
    formData.append("imgurl", image.url);
    formData.append("size_count", cropConfigs.length.toString());

    cropConfigs.forEach((config, index) => {
      formData.append(`size${index}_x1`, config.x1.toString());
      formData.append(`size${index}_y1`, config.y1.toString());
      formData.append(`size${index}_x2`, config.x2.toString());
      formData.append(`size${index}_y2`, config.y2.toString());
    });

    formData.append("token", token);
    formData.append("lang", "zh_CN");
    formData.append("f", "json");
    formData.append("ajax", "1");

    const response = await fetch("https://mp.weixin.qq.com/cgi-bin/cropimage?action=crop_multi", {
      method: "POST",
      body: formData,
    });

    const result = await response.json();
    if (result?.base_resp?.err_msg !== "ok") return null;

    return result.result.map((item: { cdnurl: string; file_id: number; height: number; width: number }) => ({
      url: item.cdnurl,
      fileId: item.file_id,
      height: item.height,
      width: item.width,
    }));
  }

  function buildAppMsgFormData(
    content: string,
    cropedImages: CropedImage[],
    shareImageInfo: ShareImageInfo[],
    cfg: WeixinOriginalConfig,
  ): FormData {
    const formData = new FormData();

    formData.append("token", token);
    formData.append("lang", "zh_CN");
    formData.append("f", "json");
    formData.append("ajax", "1");
    formData.append("random", Math.random().toString());

    formData.append("AppMsgId", "");
    formData.append("count", "1");
    formData.append("data_seq", "0");
    formData.append("operate_from", "Chrome");
    formData.append("isnew", "0");
    formData.append("ad_video_transition0", "");
    formData.append("can_reward0", cfg.declareOriginal && cfg.canReward ? "1" : "0");
    formData.append("related_video0", "");
    formData.append("is_video_recommend0", "-1");

    formData.append("title0", articleData.title || "");
    formData.append("author0", cfg.author);
    formData.append("writerid0", "0");
    formData.append("fileid0", "");
    formData.append("digest0", articleData.digest?.slice(0, 120) || "");
    formData.append("auto_gen_digest0", articleData.digest?.trim() ? "0" : "1");
    formData.append("content0", content || "");
    formData.append("sourceurl0", cfg.contentSourceUrl);
    formData.append("need_open_comment0", cfg.openComment ? "1" : "0");
    formData.append("only_fans_can_comment0", "0");

    const defaultImage = cropedImages.find((img) => img.ratio === "2.35:1" || img.ratio === "1:1")?.url || "";
    formData.append("cdn_url0", defaultImage);
    formData.append("cdn_235_1_url0", defaultImage);
    formData.append("cdn_16_9_url0", cropedImages.find((img) => img.ratio === "16:9")?.url || "");
    formData.append("cdn_3_4_url0", cropedImages.find((img) => img.ratio === "3:4")?.url || "");
    formData.append("cdn_1_1_url0", cropedImages.find((img) => img.ratio === "1:1")?.url || "");
    formData.append("cdn_url_back0", cropedImages.find((img) => img.ratio === "1:1")?.url || "");

    const cropList = [
      {
        ratio: "16_9",
        x1: 0,
        y1: 453,
        x2: 1178,
        y2: 1116,
        file_id: cropedImages.find((img) => img.ratio === "16:9")?.fileId,
      },
      {
        ratio: "1_1",
        x1: 0,
        y1: 195,
        x2: 1178,
        y2: 1374,
        file_id: cropedImages.find((img) => img.ratio === "1:1")?.fileId,
      },
      {
        ratio: "3_4",
        x1: 0,
        y1: 0,
        x2: 1177,
        y2: 1570,
        file_id: cropedImages.find((img) => img.ratio === "3:4")?.fileId,
      },
    ];
    const cropListPercent = [
      {
        ratio: "16_9",
        x1: 0,
        y1: 0.28897292993630574,
        x2: 1,
        y2: 0.7110270700636943,
        file_id: cropedImages.find((img) => img.ratio === "16:9")?.fileId,
      },
      {
        ratio: "1_1",
        x1: 0,
        y1: 0.12484076433121016,
        x2: 1,
        y2: 0.8751592356687898,
        file_id: cropedImages.find((img) => img.ratio === "1:1")?.fileId,
      },
      {
        ratio: "3_4",
        x1: 21222410865878727e-20,
        y1: 0,
        x2: 0.9997877758913412,
        y2: 1,
        file_id: cropedImages.find((img) => img.ratio === "3:4")?.fileId,
      },
    ];
    formData.append("crop_list0", JSON.stringify({ crop_list: cropList, crop_list_percent: cropListPercent }));

    formData.append("music_id0", "");
    formData.append("video_id0", "");
    formData.append("voteid0", "");
    formData.append("voteismlt0", "");
    formData.append("supervoteid0", "");
    formData.append("cardid0", "");
    formData.append("cardquantity0", "");
    formData.append("cardlimit0", "");
    formData.append("vid_type0", "");
    formData.append("show_cover_pic0", "0");
    formData.append("shortvideofileid0", "");
    formData.append("copyright_type0", cfg.declareOriginal ? "1" : "0");
    formData.append("releasefirst0", "");
    formData.append("platform0", "");
    formData.append("reprint_permit_type0", cfg.declareOriginal ? cfg.reprintPermitCode : "");
    formData.append("allow_reprint0", cfg.declareOriginal ? (cfg.allowReprint ? "1" : "0") : "");
    formData.append("allow_reprint_modify0", cfg.declareOriginal ? (cfg.allowReprintModify ? "1" : "0") : "");
    formData.append("original_article_type0", cfg.declareOriginal ? cfg.originalArticleType : "");
    formData.append("ori_white_list0", cfg.declareOriginal ? '{"white_list":[]}' : "");
    formData.append("free_content0", "");
    formData.append("fee0", "0");
    formData.append("ad_id0", "");
    formData.append("guide_words0", "");
    formData.append("is_share_copyright0", cfg.declareOriginal && cfg.allowReprint ? "1" : "0");
    formData.append("share_copyright_url0", "");
    formData.append("source_article_type0", "");
    formData.append("reprint_recommend_title0", "");
    formData.append("reprint_recommend_content0", "");
    formData.append("share_page_type0", shareImageInfo?.length > 0 ? "8" : "0");
    formData.append("share_imageinfo0", JSON.stringify({ list: shareImageInfo }));
    formData.append("share_video_id0", "");
    formData.append("dot0", "{}");
    formData.append("share_voice_id0", "");
    formData.append("insert_ad_mode0", "");
    formData.append("categories_list0", "[]");
    formData.append("compose_info0", '{"list":""}');

    return formData;
  }

  async function createArticle(
    content: string,
    cropedImages: CropedImage[],
    shareImageInfo: ShareImageInfo[] = [],
    onError?: (msg: string) => void,
  ): Promise<{ appMsgId: string | number; originalDeclared: boolean; originalFallbackReason?: string } | null> {
    const url = new URL("https://mp.weixin.qq.com/cgi-bin/operate_appmsg");
    url.searchParams.set("t", "ajax-response");
    url.searchParams.set("sub", "create");
    url.searchParams.set("type", "77");
    url.searchParams.set("token", token);
    url.searchParams.set("lang", "zh_CN");

    const submitOnce = async (cfg: WeixinOriginalConfig) => {
      const formData = buildAppMsgFormData(content, cropedImages, shareImageInfo, cfg);
      const response = await fetch(url.toString(), { method: "POST", body: formData });
      return (await response.json()) as { appMsgId?: string | number; base_resp?: { err_msg?: string; ret?: number } };
    };

    const primary = await submitOnce(origCfg);
    if (primary?.appMsgId) {
      return { appMsgId: primary.appMsgId, originalDeclared: origCfg.declareOriginal };
    }

    // If WeChat rejects originality declaration (e.g., ineligible account or similarity check),
    // automatically save the draft without originality so the user never loses their work.
    if (origCfg.declareOriginal) {
      const fallbackCfg: WeixinOriginalConfig = {
        ...origCfg,
        declareOriginal: false,
        canReward: false,
        reprintPermitCode: "",
        allowReprintModify: false,
      };
      const fallback = await submitOnce(fallbackCfg);
      if (fallback?.appMsgId) {
        return {
          appMsgId: fallback.appMsgId,
          originalDeclared: false,
          originalFallbackReason: primary?.base_resp?.err_msg || "original_declaration_rejected",
        };
      }
    }

    if (primary?.base_resp?.err_msg && onError) {
      onError(primary.base_resp.err_msg);
    }
    return null;
  }

  async function processContent(content: string, updateProgress: (msg: string) => void): Promise<string> {
    const parser = new DOMParser();
    const doc = parser.parseFromString(content, "text/html");
    const images = doc.getElementsByTagName("img");

    doc.querySelectorAll("a").forEach((link) => {
      const replacement = doc.createElement("span");
      replacement.innerHTML = link.innerHTML;
      link.replaceWith(replacement);
    });

    for (let i = 0; i < images.length; i += 1) {
      updateProgress(`开始上传 ${i + 1}/${images.length} 张图片`);
      const img = images[i];
      const src = img.getAttribute("src");
      if (src) {
        const result = (await uploadImageBySource(src)) ?? (await uploadImage({ url: src }));
        if (result) {
          img.setAttribute("src", result.url);
        }
      }
    }

    return doc.body.innerHTML;
  }

  const host = document.createElement("div") as HTMLDivElement;
  const tip = document.createElement("div") as HTMLDivElement;

  try {
    host.style.position = "fixed";
    host.style.bottom = "20px";
    host.style.right = "20px";
    host.style.zIndex = "9999";
    document.body.appendChild(host);

    const shadow = host.attachShadow({ mode: "open" });
    tip.innerHTML = `
      <style>
        .float-tip {
          background: #1e293b;
          color: white;
          padding: 12px 16px;
          border-radius: 8px;
          font-size: 14px;
          box-shadow: 0 4px 6px -1px rgb(0 0 0 / 0.1);
        }
      </style>
      <div class="float-tip">正在同步文章到微信公众号...</div>
    `;
    shadow.appendChild(tip);

    const updateProgress = (msg: string) => {
      const floatTip = tip.querySelector(".float-tip") as HTMLDivElement | null;
      if (floatTip) floatTip.textContent = msg;
    };

    const processedContent = await processContent(articleData.htmlContent || "", updateProgress);

    if (!articleData.cover?.url) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: "media_required_missing",
      };
    }

    const { width, height } = await getImageInfo(articleData.cover.url);
    const uploadResult = await uploadImage({ url: articleData.cover.url }, 8);
    if (!uploadResult) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: "upload_failed",
      };
    }

    const ratios = [16 / 9, 1, 3 / 4];
    const cropConfigs = ratios.map((ratio) => calculateCropConfig(ratio, width, height));
    const cropedImages = await cropImage(uploadResult, cropConfigs);
    if (!cropedImages) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: "upload_failed",
      };
    }

    cropedImages.forEach((img, index) => {
      img.ratio = ["16:9", "1:1", "3:4"][index];
    });

    const created = await createArticle(processedContent, cropedImages, [], (msg) => {
      if (document.body.contains(host)) {
        const floatTip = tip.querySelector(".float-tip") as HTMLDivElement | null;
        if (floatTip) {
          floatTip.textContent = msg;
          floatTip.style.backgroundColor = "#dc2626";
        }
        setTimeout(() => {
          if (document.body.contains(host)) document.body.removeChild(host);
        }, 3000);
      }
    });
    if (!created) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: "upload_failed",
      };
    }

    const editUrl = new URL("https://mp.weixin.qq.com/cgi-bin/appmsg");
    editUrl.searchParams.set("t", "media/appmsg_edit");
    editUrl.searchParams.set("action", "edit");
    editUrl.searchParams.set("type", "77");
    editUrl.searchParams.set("appmsgid", String(created.appMsgId));
    editUrl.searchParams.set("token", token);
    editUrl.searchParams.set("lang", "zh_CN");

    updateProgress(created.originalDeclared ? "草稿已同步（已声明原创）！" : "草稿已同步（待在编辑器复核原创）！");
    // Delay redirect slightly so chrome.scripting.executeScript receives the structured receipt cleanly.
    setTimeout(() => {
      if (typeof window !== "undefined" && window.location) {
        window.location.href = editUrl.toString();
      }
    }, 250);

    return {
      postpilotPrepared: true,
      postpilotPublished: false,
      postpilotUrl: editUrl.toString(),
      postpilotReason: "draft_saved",
      postpilotMeta: {
        appMsgId: created.appMsgId,
        originalDeclared: created.originalDeclared,
        author: origCfg.author,
        ...(created.originalFallbackReason ? { originalFallbackReason: created.originalFallbackReason } : {}),
      },
    };
  } catch (error) {
    if (document.body.contains(host)) {
      const floatTip = tip.querySelector(".float-tip") as HTMLDivElement | null;
      if (floatTip) {
        floatTip.textContent = "同步失败，请重试";
        floatTip.style.backgroundColor = "#dc2626";
      }
      setTimeout(() => {
        if (document.body.contains(host)) document.body.removeChild(host);
      }, 3000);
    }
    console.error("发布文章失败:", error);
    return {
      postpilotPrepared: false,
      postpilotPublished: false,
      postpilotReason: isLoginRequiredUrl() ? "login_required" : "upload_failed",
    };
  }
}
