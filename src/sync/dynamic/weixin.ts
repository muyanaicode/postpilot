import type { DynamicData, SyncData } from "../common";

interface WeixinUploadResult {
  fileId: number;
  url: string;
  width?: number;
  height?: number;
}

interface CropSizeConfig {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  x1_abs: number;
  y1_abs: number;
  x2_abs: number;
  y2_abs: number;
}

interface CropedImage {
  url: string;
  fileId: number;
  height: number;
  width: number;
}

interface CropedImageWithRatio {
  ratio: string;
  cropedImage: CropedImage;
  cropSizeConfig: CropSizeConfig;
}

export async function DynamicWeixin(data: SyncData) {
  // 从URL中提取token
  await new Promise((resolve) => setTimeout(resolve, 1000));

  async function readInfo(): Promise<{ token: string; nickname: string; ticket: string; userName: string }> {
    const response = await fetch("https://mp.weixin.qq.com/");
    const html = await response.text();

    // 提取整个 window.wx.commonData 对象
    const dataMatch = html.match(/window\.wx\.commonData\s*=\s*\{([\s\S]*?)\};/);
    if (!dataMatch) {
      const token = html.match(/"&token\s*=\s*([^"]+)"/)?.[1] || "";
      const nickname = html.match(/nick_name\s*:\s*"([^"]+)",/)?.[1] || "";
      if (!token) throw new Error("无法获取微信公众号信息");
      return {
        token,
        nickname: decodeURIComponent(nickname),
        ticket: html.match(/ticket\s*:\s*"(\w+)",/)?.[1] || "",
        userName: html.match(/user_name\s*:\s*"(\w+)",/)?.[1] || "",
      };
    }

    // 提取 token 和 nickname
    const tokenMatch = dataMatch[1].match(/t:\s*["'](\d+)["']/);
    const nicknameMatch = dataMatch[1].match(/nick_name:\s*["']([^"']+)["']/);

    if (!tokenMatch) {
      throw new Error("无法获取 token，请重新登录后重试");
    }

    const token = tokenMatch[1];
    const nickname = nicknameMatch ? nicknameMatch[1] : "";

    console.log("提取的数据:", { token, nickname });

    return {
      token,
      nickname,
      ticket: html.match(/ticket\s*:\s*"(\w+)",/)?.[1] || "",
      userName: html.match(/user_name\s*:\s*"(\w+)",/)?.[1] || "",
    };
  }

  const { token, ticket, userName } = await readInfo();
  const dynamicData = data.data as DynamicData;

  // 上传图片
  async function uploadImage(file: File): Promise<WeixinUploadResult | null> {
    const formData = new FormData();
    formData.append("type", file.type);
    formData.append("id", Date.now().toString());
    formData.append("name", `${Date.now()}.jpg`);
    formData.append("lastModifiedDate", new Date().toString());
    formData.append("size", file.size.toString());
    formData.append("file", file);

    const url = new URL("https://mp.weixin.qq.com/cgi-bin/filetransfer");
    url.searchParams.set("action", "upload_material");
    url.searchParams.set("f", "json");
    url.searchParams.set("scene", "5"); // 动态场景使用5
    url.searchParams.set("writetype", "doublewrite");
    url.searchParams.set("groupid", "1");
    url.searchParams.set("ticket_id", userName);
    url.searchParams.set("ticket", ticket);
    url.searchParams.set("svr_time", Math.floor(Date.now() / 1000).toString());
    url.searchParams.set("token", token);
    url.searchParams.set("lang", "zh_CN");
    url.searchParams.set("seq", Date.now().toString());
    url.searchParams.set("t", Math.random().toString());

    const response = await fetch(url.toString(), {
      method: "POST",
      body: formData,
    });

    const result = await response.json();
    if (result.base_resp.err_msg !== "ok") return null;

    return {
      fileId: Number.parseInt(result.content, 10),
      url: result.cdn_url,
    };
  }

  // 计算裁剪区域（参考实现：按目标比例算居中裁剪的绝对/百分比坐标）
  function getCropSizeConfig(ratio: number, width: number, height: number): CropSizeConfig {
    let x1: number;
    let y1: number;
    let x2: number;
    let y2: number;
    if (width / height > ratio) {
      const offset = (width - height * ratio) / 2 / width;
      x1 = offset;
      y1 = 0;
      x2 = 1 - offset;
      y2 = 1;
    } else {
      const offset = (height - width / ratio) / 2 / height;
      x1 = 0;
      y1 = offset;
      x2 = 1;
      y2 = 1 - offset;
    }

    return {
      x1,
      y1,
      x2,
      y2,
      x1_abs: Math.round(x1 * width),
      y1_abs: Math.round(y1 * height),
      x2_abs: Math.round(x2 * width),
      y2_abs: Math.round(y2 * height),
    };
  }

  // 裁剪图片（crop_multi）
  async function cropImage(image: WeixinUploadResult, cropConfigs: CropSizeConfig[]): Promise<CropedImage[] | null> {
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
    if (result.base_resp.err_msg !== "ok") return null;

    return result.result.map((item: { cdnurl: string; file_id: number; height: number; width: number }) => ({
      url: item.cdnurl,
      fileId: item.file_id,
      height: item.height,
      width: item.width,
    }));
  }

  // 上传封面并生成 16:9 / 1:1 / 3:4 三个比例的裁剪图
  async function uploadAndCropCover(image: WeixinUploadResult): Promise<CropedImageWithRatio[]> {
    const ratios = [16 / 9, 1, 3 / 4];
    const ratioNames = ["16:9", "1:1", "3:4"];
    const sizeConfigs = ratios.map((ratio) => getCropSizeConfig(ratio, image.width ?? 0, image.height ?? 0));
    const croped = await cropImage(image, sizeConfigs);
    if (!croped) {
      throw new Error("微信公众号封面裁剪失败");
    }

    return croped.map((item, index) => ({
      ratio: ratioNames[index],
      cropedImage: item,
      cropSizeConfig: sizeConfigs[index],
    }));
  }

  // 创建动态
  async function createDynamic(
    content: string,
    images: WeixinUploadResult[],
    cropedImages: CropedImageWithRatio[],
  ) {
    const formData = new FormData();
    // 参考实现：动态标题优先取 title，其次取正文首行，最多 20 字
    const title = (dynamicData.title || content?.trim().split("\n")[0] || "").slice(0, 20);
    const normalizedContent = content.slice(0, 1000);

    // 基本信息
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
    formData.append("autosave_log", "true");
    formData.append("articlenum", "1");
    formData.append("pre_timesend_set", "0");
    formData.append("is_finder_video0", "0");
    formData.append("finder_draft_id0", "0");
    formData.append("applyori0", "0");
    formData.append("ad_video_transition0", "");
    formData.append("can_reward0", "0");
    formData.append("related_video0", "");
    formData.append("is_video_recommend0", "-1");
    formData.append("title0", title);
    formData.append("is_user_title0", "1");
    formData.append("author0", "");
    formData.append("writerid0", "0");
    formData.append("fileid0", "");
    formData.append("digest0", "");
    formData.append("auto_gen_digest0", "1");
    const tagSuffix = dynamicData.tags?.length ? ` ${dynamicData.tags.map((t) => `#${t}`).join(" ")}` : "";
    formData.append("content0", `${normalizedContent}${tagSuffix}`.slice(0, 1000));
    formData.append("sourceurl0", "");
    formData.append("need_open_comment0", "1");
    formData.append("only_fans_can_comment0", "0");
    formData.append("only_fans_days_can_comment0", "0");
    formData.append("reply_flag0", "2");
    formData.append("not_pay_can_comment0", "0");
    formData.append("auto_elect_comment0", "0");
    formData.append("auto_elect_reply0", "0");
    formData.append("open_fansmsg0", "0");

    // 封面裁剪结果（参考实现：cdn_url0 回落到 1:1）
    const defaultCover = cropedImages.find((img) => img.ratio === "2.35:1" || img.ratio === "1:1")?.cropedImage.url || "";
    formData.append("cdn_url0", defaultCover);
    formData.append("cdn_235_1_url0", defaultCover);
    formData.append("cdn_16_9_url0", cropedImages.find((img) => img.ratio === "16:9")?.cropedImage.url || "");
    formData.append("cdn_3_4_url0", cropedImages.find((img) => img.ratio === "3:4")?.cropedImage.url || "");
    formData.append("cdn_1_1_url0", cropedImages.find((img) => img.ratio === "1:1")?.cropedImage.url || "");
    formData.append("cdn_url_back0", cropedImages.find((img) => img.ratio === "1:1")?.cropedImage.url || "");
    formData.append(
      "crop_list0",
      JSON.stringify({
        crop_list: [
          {
            ratio: "16_9",
            x1: 0,
            y1: 453,
            x2: 1178,
            y2: 1116,
            file_id: cropedImages.find((img) => img.ratio === "16:9")?.cropedImage.fileId,
          },
          {
            ratio: "1_1",
            x1: 0,
            y1: 195,
            x2: 1178,
            y2: 1374,
            file_id: cropedImages.find((img) => img.ratio === "1:1")?.cropedImage.fileId,
          },
          {
            ratio: "3_4",
            x1: 0,
            y1: 0,
            x2: 1177,
            y2: 1570,
            file_id: cropedImages.find((img) => img.ratio === "3:4")?.cropedImage.fileId,
          },
        ],
        crop_list_percent: [
          {
            ratio: "16_9",
            x1: 0,
            y1: 0.28897292993630574,
            x2: 1,
            y2: 0.7110270700636943,
            file_id: cropedImages.find((img) => img.ratio === "16:9")?.cropedImage.fileId,
          },
          {
            ratio: "1_1",
            x1: 0,
            y1: 0.12484076433121016,
            x2: 1,
            y2: 0.8751592356687898,
            file_id: cropedImages.find((img) => img.ratio === "1:1")?.cropedImage.fileId,
          },
          {
            ratio: "3_4",
            x1: 21222410865878727e-20,
            y1: 0,
            x2: 0.9997877758913412,
            y2: 1,
            file_id: cropedImages.find((img) => img.ratio === "3:4")?.cropedImage.fileId,
          },
        ],
      }),
    );

    // 图片信息
    const imageInfos = images.map((img) => ({
      url: img.url,
      file_id: img.fileId,
      height: img.height,
      width: img.width,
      theme_color: "rgb(187,166,135)",
      disable_theme: 0,
      disable_live: 0,
      cdn_url: img.url,
    }));

    formData.append("share_imageinfo0", JSON.stringify({ list: imageInfos }));
    formData.append("share_page_type0", images.length > 0 ? "8" : "0");

    // 其他必要参数
    formData.append("music_id0", "");
    formData.append("video_id0", "");
    formData.append("voteid0", "");
    formData.append("voteismlt0", "");
    formData.append("supervoteid0", "");
    formData.append("vid_type0", "");
    formData.append("show_cover_pic0", "0");
    formData.append("shortvideofileid0", "");
    formData.append("copyright_type0", "0");
    formData.append("releasefirst0", "");
    formData.append("platform0", "");
    formData.append("reprint_permit_type0", "");
    formData.append("allow_reprint0", "");
    formData.append("allow_reprint_modify0", "");
    formData.append("original_article_type0", "");
    formData.append("ori_white_list0", "");
    formData.append("free_content0", "");
    formData.append("fee0", "0");
    formData.append("ad_id0", "");
    formData.append("guide_words0", normalizedContent);
    formData.append("is_share_copyright0", "0");
    formData.append("share_copyright_url0", "");
    formData.append("source_article_type0", "");
    formData.append("reprint_recommend_title0", "");
    formData.append("reprint_recommend_content0", "");
    formData.append("share_video_id0", "");
    formData.append("dot0", "{}");
    formData.append("share_voice_id0", "");
    formData.append("insert_ad_mode0", "");
    formData.append("categories_list0", "[]");
    formData.append("compose_info0", '{"list":""}');
    formData.append("is_pay_subscribe0", "0");
    formData.append("pay_fee0", "");
    formData.append("pay_preview_percent0", "");
    formData.append("pay_desc0", "");
    formData.append("pay_album_info0", "");
    formData.append("appmsg_album_info0", '{"appmsg_album_infos":[]}');
    formData.append("open_keyword_ad0", "1");
    formData.append("audio_info0", "");
    formData.append("danmu_pub_type0_0", "0");
    formData.append("mp_video_info0", '{"list":[]}');
    formData.append("is_set_sync_to_finder0", "0");
    formData.append("sync_to_finder_cover0", "");
    formData.append("sync_to_finder_cover_source0", "");
    formData.append("import_to_finder0", "0");
    formData.append("import_from_finder_export_id0", "");
    formData.append("style_type0", "3");
    formData.append("sticker_info0", "{}");
    formData.append("new_pic_process0", "1");
    formData.append("disable_recommend0", "0");
    formData.append("claim_source_type0", "");
    formData.append("msg_index_id0", "");
    formData.append("convert_to_image_share_page0", "");
    formData.append("convert_from_image_share_page0", "");
    formData.append("multi_picture_cover0", "0");
    formData.append("is_auto_type_setting", "3");
    formData.append("save_type", "1");
    formData.append("isneedsave", "0");

    const url = new URL("https://mp.weixin.qq.com/cgi-bin/operate_appmsg");
    url.searchParams.set("t", "ajax-response");
    url.searchParams.set("sub", "create");
    url.searchParams.set("type", "77");
    url.searchParams.set("token", token);
    url.searchParams.set("lang", "zh_CN");

    const response = await fetch(url.toString(), {
      method: "POST",
      body: formData,
    });

    const result = await response.json();
    return result?.appMsgId;
  }

  // 主流程
  const host = document.createElement("div") as HTMLDivElement;
  const tip = document.createElement("div") as HTMLDivElement;

  try {
    // 添加漂浮提示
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
          animation: slideIn 0.3s ease-out;
        }
        @keyframes slideIn {
          from {
            transform: translateY(100%);
            opacity: 0;
          }
          to {
            transform: translateY(0);
            opacity: 1;
          }
        }
      </style>
      <div class="float-tip">
        正在同步动态到微信公众号...
      </div>
    `;
    shadow.appendChild(tip);

    console.log("herf", window.location.href);

    // 参考实现：公众号图文动态只处理带图片的请求（type=json 动态以图片消息创建）
    if (!dynamicData.images?.length) {
      throw new Error("微信公众号图文动态需要至少一张图片");
    }

    // 上传图片
    const uploadedImages: WeixinUploadResult[] = [];
    let imageCount = 0;
    for (const fileData of dynamicData.images) {
      const file = await fetch(fileData.url).then((r) => r.blob());
      const fileType = fileData.type || file.type;
      if (!fileType.startsWith("image/")) continue;
      if (imageCount >= 20) break;
      imageCount += 1;
      const uploadResult = await uploadImage(new File([file], fileData.name, { type: fileType }));

      if (uploadResult) {
        // 获取图片实际尺寸
        const imageDimensions = await new Promise<{ width: number; height: number }>((resolve, reject) => {
          const img = new Image();
          const objectUrl = URL.createObjectURL(file);
          img.onload = () => {
            resolve({
              width: img.width,
              height: img.height,
            });
            URL.revokeObjectURL(objectUrl); // 清理URL对象
          };
          img.onerror = () => {
            URL.revokeObjectURL(objectUrl); // 清理URL对象
            reject(new Error("获取图片尺寸失败"));
          };
          img.src = objectUrl;
        });

        uploadedImages.push({ ...uploadResult, ...imageDimensions });
      }
    }

    if (uploadedImages.length === 0) {
      throw new Error("公众号动态图片上传失败，请稍后重试");
    }

    // 用第一张已上传图片生成 16:9 / 1:1 / 3:4 封面裁剪图（参考实现）
    const cropedImages = await uploadAndCropCover(uploadedImages[0]);

    // 创建动态
    const appMsgId = await createDynamic(dynamicData.content || "", uploadedImages, cropedImages);
    if (!appMsgId) {
      throw new Error("创建动态失败");
    }

    // 跳转到编辑页
    const editUrl = new URL("https://mp.weixin.qq.com/cgi-bin/appmsg");
    editUrl.searchParams.set("t", "media/appmsg_edit");
    editUrl.searchParams.set("action", "edit");
    editUrl.searchParams.set("type", "77");
    editUrl.searchParams.set("appmsgid", appMsgId);
    editUrl.searchParams.set("token", token);
    editUrl.searchParams.set("lang", "zh_CN");

    window.location.href = editUrl.toString();

    // 发布成功后更新提示
    (tip.querySelector(".float-tip") as HTMLDivElement).textContent = "动态同步成功！";

    // 3秒后移除提示
    setTimeout(() => {
      document.body.removeChild(host);
    }, 3000);
  } catch (error) {
    // 发生错误时更新提示
    if (document.body.contains(host)) {
      const floatTip = tip.querySelector(".float-tip") as HTMLDivElement;
      floatTip.textContent = "同步失败，请重试";
      floatTip.style.backgroundColor = "#dc2626";

      setTimeout(() => {
        document.body.removeChild(host);
      }, 3000);
    }

    console.error("发布动态失败:", error);
    throw error;
  }
}
