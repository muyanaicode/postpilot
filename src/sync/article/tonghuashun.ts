import { renderMarkdown } from "~postpilot/markup";
import type { ArticleData, FileData, SyncData } from "~sync/common";

/**
 * 同花顺文章发布
 *
 * 与参考实现一致：正文由 markdown 渲染为 HTML，图片与封面走 base64 上传接口，
 * 草稿保存到创作平台接口；自动发布时调用发布接口，否则跳转编辑器预览。
 */
export async function ArticleTonghuashun(data: SyncData) {
  const articleData = data.data as ArticleData;

  function asRecord(value: unknown): Record<string, unknown> | null {
    return !value || typeof value !== "object" || Array.isArray(value) ? null : (value as Record<string, unknown>);
  }

  // 同花顺接口失败信息可能落在多个字段上
  function apiMessage(body: unknown): string {
    const record = asRecord(body);
    const message = record?.status_msg ?? record?.statusMsg ?? record?.error_msg ?? record?.errorMsg ?? record?.message;
    return typeof message === "string" ? message : "";
  }

  // 同花顺接口请求:校验 HTTP 状态与接口错误码
  async function request(path: string, init?: RequestInit): Promise<unknown> {
    const response = await fetch(path, { credentials: "include", ...init });
    if (!response.ok) throw new Error(`请求失败：HTTP ${response.status}`);

    const body: unknown = await response.json();
    const record = asRecord(body);
    const code = record?.status_code ?? record?.statusCode ?? record?.error_code ?? record?.errorCode;
    if (code !== undefined && Number(code) !== 0) {
      throw new Error(apiMessage(record) || `接口返回错误：${String(code)}`);
    }
    return body;
  }

  function readAsDataUrl(blob: Blob): Promise<string> {
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
    return promise;
  }

  // 图片上传:返回可用的 https 地址
  async function uploadImage(image?: FileData): Promise<string | null> {
    if (!image) {
      console.warn("同花顺:图片数据不存在");
      return null;
    }

    try {
      const blob = await (await fetch(image.url)).blob();
      const formData = new FormData();
      formData.append("appName", "sns");
      formData.append("appCode", "0");
      formData.append("thumb", "1");
      formData.append("cut", "0");
      formData.append("x", "0");
      formData.append("y", "0");
      formData.append("cutwidth", "0");
      formData.append("cutheight", "0");
      formData.append("water", "0");
      formData.append("waterType", "0");
      formData.append("uploadType", "base64");
      formData.append("base64str", await readAsDataUrl(blob));

      const body = await request("https://mp.10jqka.com.cn/newupload/base64upload/", {
        method: "POST",
        body: formData,
      });
      const record = asRecord(body);
      const result = asRecord(record?.result) ?? asRecord(record?.data) ?? record;
      const url = result?.url;

      if (typeof url === "string" && url) {
        return url.startsWith("//") ? `https:${url}` : url.replace(/^http:\/\//, "https://");
      }
      console.warn("同花顺:图片上传失败", apiMessage(body) || body);
    } catch (error) {
      console.error("同花顺:图片上传出错", error);
    }

    return null;
  }

  // 替换正文中引用的图片地址
  async function replaceContentImages(htmlContent: string, imageFiles: FileData[]): Promise<string> {
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlContent, "text/html");
    const images = Array.from(doc.getElementsByTagName("img"));
    const imageMap = new Map(imageFiles.map((file) => [file.url, file]));

    for (const [index, image] of images.entries()) {
      console.debug(`同花顺:正在上传第 ${index + 1} 张图片`);

      const src = image.getAttribute("src");
      if (!src) continue;

      const uploadedUrl = await uploadImage(imageMap.get(src));
      if (uploadedUrl) image.setAttribute("src", uploadedUrl);
    }

    return doc.body.innerHTML;
  }

  function extractDraftId(body: unknown): string | null {
    const record = asRecord(body);
    const result = record?.data ?? record?.result;
    if (typeof result === "string" || typeof result === "number") return String(result);

    const nested = asRecord(result);
    const draftId = nested?.draft_id ?? nested?.draftId ?? nested?.id ?? record?.draft_id ?? record?.draftId;
    return typeof draftId === "string" || typeof draftId === "number" ? String(draftId) : null;
  }

  try {
    // 正文: markdown 优先渲染为 HTML，否则直接使用 HTML 正文
    const markdown = articleData.markdownContent?.trim() ? articleData.markdownContent : "";
    const content = markdown ? renderMarkdown(markdown) : articleData.htmlContent || "";
    if (!content.trim()) throw new Error("正文内容为空");

    const processedContent = await replaceContentImages(content, articleData.images || []);

    console.debug("同花顺:正在上传封面...");
    const coverUrl = await uploadImage(articleData.cover);
    if (data.isAutoPublish && !coverUrl) throw new Error("封面上传失败，无法自动发布");

    console.debug("同花顺:正在保存同花顺草稿...");
    const draftBody = await request("/lgt/article_publish/auth/api/draft/v1/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: articleData.title?.slice(0, 60) || "",
        content: processedContent,
        summary: articleData.digest?.slice(0, 120) || "",
        close_comment: 0,
        info_source: JSON.stringify({ none: {} }),
        ...(coverUrl ? { covers: [coverUrl] } : {}),
      }),
    });

    const draftId = extractDraftId(draftBody);
    if (!draftId) {
      console.error("同花顺:草稿保存接口未返回草稿 ID", draftBody);
      throw new Error("草稿已提交，但接口没有返回草稿 ID");
    }

    if (data.isAutoPublish) {
      console.debug("同花顺:正在发布文章...");
      await request("/lgt/article_publish/auth/api/draft/v1/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ draft_id: draftId, publish_type: 0 }),
      });
      console.debug("同花顺:发布成功");
      window.location.href = "/creation-platform/manage/content/";
      return;
    }

    console.debug("同花顺:草稿保存成功，正在载入编辑器...");
    const editorUrl = new URL("/creation-editor/editor/", window.location.origin);
    editorUrl.searchParams.set("draftId", draftId);
    window.location.href = editorUrl.toString();
  } catch (error) {
    console.error("同步同花顺文章失败", error);
    throw error;
  }
}
