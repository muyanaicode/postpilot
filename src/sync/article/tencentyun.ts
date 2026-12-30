import type { ArticleData, FileData, SyncData } from "../common";

/**
 * Tencent Cloud article publishing.
 *
 * 参考实现走全 API 流程：正文图片与封面先上传到 COS，保存草稿后跳转到编辑器，
 * 不做 DOM 填充、也没有“自动发布”开关判断。
 */
export async function ArticleTencentyun(data: SyncData) {
  const articleData = data.data as ArticleData;

  interface CosUploadInfo {
    bucket?: string;
    region?: string;
    objectKey?: string;
  }

  interface CosCredentials {
    TmpSecretId: string;
    TmpSecretKey: string;
    Token: string;
  }

  interface CosTmpSecret {
    credentials?: CosCredentials;
    startTime?: number;
    expiredTime?: number;
  }

  interface AddDraftResult {
    draftId?: number | string;
  }

  async function fetchCosUploadInfo(): Promise<CosUploadInfo> {
    const response = await fetch("https://cloud.tencent.com/developer/api/common/cos/upload-info", {
      method: "POST",
      body: JSON.stringify({ scene: "column.article", extension: "png" }),
      headers: { "Content-Type": "application/json" },
    });
    return (await response.json()) as CosUploadInfo;
  }

  async function fetchCosTmpSecret(objectKey: string): Promise<CosTmpSecret> {
    const response = await fetch("https://cloud.tencent.com/developer/api/common/cos/tmp-secret", {
      method: "POST",
      body: JSON.stringify({ objectKey, durationSeconds: 5400 }),
      headers: { "Content-Type": "application/json" },
    });
    return (await response.json()) as CosTmpSecret;
  }

  const encoder = new TextEncoder();

  function toHex(buffer: ArrayBuffer): string {
    return Array.from(new Uint8Array(buffer))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  }

  async function hmacSha1(value: string, key: string): Promise<string> {
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      encoder.encode(key),
      { name: "HMAC", hash: "SHA-1" },
      false,
      ["sign"],
    );
    return toHex(await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(value)));
  }

  function encodeCosValue(value: string): string {
    return encodeURIComponent(value)
      .replace(/!/g, "%21")
      .replace(/'/g, "%27")
      .replace(/\(/g, "%28")
      .replace(/\)/g, "%29")
      .replace(/\*/g, "%2A");
  }

  async function buildCosAuthorization(
    credentials: CosCredentials,
    secret: CosTmpSecret,
    method: string,
    uploadInfo: CosUploadInfo,
    headers: Record<string, string>,
  ): Promise<string> {
    const signTime = `${secret.startTime};${secret.expiredTime}`;
    // crypto-js 的 HmacSHA1(msg, key).toString() 等价于 HMAC-SHA1 后取小写十六进制。
    const signKey = await hmacSha1(signTime, credentials.TmpSecretKey);
    const headerKeys = Object.keys(headers)
      .map((key) => key.toLowerCase())
      .sort();
    const headerList = headerKeys.map(encodeCosValue).join(";");
    const headerString = headerKeys.map((key) => `${encodeCosValue(key)}=${encodeCosValue(headers[key])}`).join("&");
    const httpString = `${method.toLowerCase()}\n${uploadInfo.objectKey}\n\n${headerString}\n`;
    const sha1 = toHex(await crypto.subtle.digest("SHA-1", encoder.encode(httpString)));
    const signature = await hmacSha1(`sha1\n${signTime}\n${sha1}\n`, signKey);

    return `q-sign-algorithm=sha1&q-ak=${credentials.TmpSecretId}&q-sign-time=${signTime}&q-key-time=${signTime}&q-header-list=${headerList}&q-url-param-list=&q-signature=${signature}`;
  }

  // 上传单个文件到 COS，返回带签名的下载地址。
  async function uploadToCos(fileData: FileData): Promise<string | null> {
    const uploadInfo = await fetchCosUploadInfo();
    if (!uploadInfo?.objectKey) return null;

    const secret = await fetchCosTmpSecret(uploadInfo.objectKey);
    const credentials = secret?.credentials;
    if (!credentials) return null;

    const host = `${uploadInfo.bucket}.cos.${uploadInfo.region}.myqcloud.com`;
    const blob = await (await fetch(fileData.url)).blob();
    const file = new File([blob], fileData.name, { type: fileData.type || blob.type });
    const authorization = await buildCosAuthorization(credentials, secret, "PUT", uploadInfo, {
      host,
      "content-length": String(file.size),
    });

    await fetch(`https://${host}${uploadInfo.objectKey}`, {
      method: "PUT",
      body: file,
      headers: {
        "x-cos-security-token": credentials.Token,
        authorization,
      },
    });

    const downloadAuthorization = await buildCosAuthorization(credentials, secret, "GET", uploadInfo, { host });
    return `https://${host}${uploadInfo.objectKey}?${downloadAuthorization}&x-cos-security-token=${credentials.Token}`;
  }

  // 正文图片按 markdown 中出现的地址替换为 COS 地址。
  async function replaceMarkdownImages(markdown: string): Promise<string> {
    let result = markdown;
    for (const image of articleData.images || []) {
      if (!image.url || !result.includes(image.url)) continue;
      try {
        const uploaded = await uploadToCos(image);
        if (uploaded) result = result.split(image.url).join(uploaded);
      } catch (error) {
        console.debug("腾讯云正文图片上传失败", image.url, error);
      }
    }
    return result;
  }

  async function saveDraft(): Promise<string | number | null> {
    const content = await replaceMarkdownImages(articleData.markdownContent || articleData.htmlContent || "");

    let pic = "";
    if (articleData.cover) {
      console.debug("正在上传封面图片");
      const coverUrl = await uploadToCos(articleData.cover);
      if (coverUrl) pic = coverUrl;
    }

    const response = await fetch("https://cloud.tencent.com/developer/api/article/addArticleDraft", {
      method: "POST",
      body: JSON.stringify({
        articleId: 0,
        title: articleData.title,
        content: `<!--markdown-->\n${content}\n<!--/markdown-->`,
        plain: content,
        sourceType: 1,
        classifyIds: [],
        tagIds: [],
        longtailTag: [],
        columnIds: [],
        openComment: 1,
        closeTextLink: 0,
        userSummary: "",
        pic,
        sourceDetail: {},
        zoneName: "",
        summary: articleData.digest,
      }),
      headers: { "Content-Type": "application/json" },
    });
    const result = (await response.json()) as AddDraftResult;
    return result?.draftId || null;
  }

  try {
    console.debug("开始发布...");
    const draftId = await saveDraft();
    if (!draftId) {
      console.debug("发布失败");
      return;
    }

    window.location.href = `https://cloud.tencent.com/developer/article/write-new?draftId=${draftId}`;
    console.debug("草稿已保存，请继续操作...");
  } catch (error) {
    console.error("腾讯云文章发布出错:", error);
  }
}
