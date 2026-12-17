import {
  Accordion,
  AccordionItem,
  Button,
  Card,
  CardBody,
  CardFooter,
  CardHeader,
  Image,
  Input,
  Progress,
  Textarea,
} from "@heroui/react";
import { Icon } from "@iconify/react";
import { Storage } from "@plasmohq/storage";
import { useStorage } from "@plasmohq/storage/hook";
import DOMPurify from "dompurify";
import { DownloadIcon, Eraser, ImagePlusIcon, XIcon } from "lucide-react";
import * as mammoth from "mammoth";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import TurndownService from "turndown";
import AdaptPanel, { blockingPlatforms, type Variants } from "~postpilot/AdaptPanel";
import { parseTags, renderMarkdown } from "~postpilot/markup";
import { ACCOUNT_INFO_STORAGE_KEY } from "~sync/account";
import type { FileData, SyncData } from "~sync/common";
import { getPlatformInfos } from "~sync/common";
import type { PlatformInfo } from "~sync/common";
import { EXTRA_CONFIG_STORAGE_KEY } from "~sync/extraconfig";
import PlatformCheckbox from "./PlatformCheckbox";
import PublishOptions from "./PublishOptions";

interface ArticleTabProps {
  funcPublish: (data: SyncData) => void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  funcScraper: (url: string) => Promise<any>;
}

const ArticleTab: React.FC<ArticleTabProps> = ({ funcPublish, funcScraper }) => {
  const [title, setTitle] = useState<string>("");
  const [digest, setDigest] = useState<string>("");
  const [body, setBody] = useState("");
  const [format, setFormat] = useState<"markdown" | "html">("markdown");
  const [author, setAuthor] = useState("");
  const [tags, setTags] = useState("");
  const [autoPublish, setAutoPublish] = useState(false);
  const [wordFileData, setWordFileData] = useState<FileData | null>(null);
  const [selectedPlatforms, setSelectedPlatforms] = useState<string[]>([]);
  const [url, setUrl] = useState<string>("");
  const [coverImage, setCoverImage] = useState<FileData | null>(null);
  const [images, setImages] = useState<FileData[]>([]);
  const coverInputRef = useRef<HTMLInputElement>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [processStatus, setProcessStatus] = useState("");
  const [processProgress, setProcessProgress] = useState(0);
  const [platforms, setPlatforms] = useState<PlatformInfo[]>([]);
  const [variants, setVariants] = useState<Variants>({});
  const turndownService = useMemo(
    () =>
      new TurndownService({
        headingStyle: "atx",
        codeBlockStyle: "fenced",
      }),
    [],
  );
  const htmlContent = useMemo(
    () => DOMPurify.sanitize(format === "markdown" ? renderMarkdown(body) : body),
    [body, format],
  );
  const markdownContent = useMemo(
    () => (format === "markdown" ? body : turndownService.turndown(htmlContent)),
    [body, format, htmlContent, turndownService],
  );
  const storage = useMemo(() => new Storage({ area: "local" }), []);

  const [accountInfos] = useStorage({
    key: ACCOUNT_INFO_STORAGE_KEY,
    instance: storage,
  });
  const [extraConfigMap] = useStorage({
    key: EXTRA_CONFIG_STORAGE_KEY,
    instance: storage,
  });

  useEffect(() => {
    if (process.env.NODE_ENV === "development") {
      setTitle(chrome.i18n.getMessage("devEnvironmentTitle") || "开发环境标题");
      setDigest(chrome.i18n.getMessage("devEnvironmentContent") || "开发环境内容");
    }
  }, []);

  // 加载平台信息
  useEffect(() => {
    const loadPlatformInfos = async () => {
      try {
        const infos = await getPlatformInfos("ARTICLE");
        setPlatforms(infos);
      } catch (error) {
        console.error("加载平台信息失败:", error);
      }
    };

    loadPlatformInfos();
  }, [accountInfos, extraConfigMap]);

  const handlePlatformChange = async (platform: string, isSelected: boolean) => {
    const newSelectedPlatforms = isSelected
      ? [...selectedPlatforms, platform]
      : selectedPlatforms.filter((p) => p !== platform);
    setSelectedPlatforms(newSelectedPlatforms);
    await storage.set("articlePlatforms", newSelectedPlatforms);
  };

  const clearSelectedPlatforms = async () => {
    setSelectedPlatforms([]);
    await storage.set("articlePlatforms", []);
  };

  useEffect(() => {
    storage.get<string[]>("articlePlatforms").then((value) => setSelectedPlatforms(value || []));
  }, [storage]);

  const handleCoverChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = event.target.files?.[0];
    if (selectedFile?.type.startsWith("image/")) {
      const newCover: FileData = {
        name: selectedFile.name,
        type: selectedFile.type,
        size: selectedFile.size,
        url: URL.createObjectURL(selectedFile),
      };
      setCoverImage(newCover);
    }
  };

  const handleDeleteCover = () => {
    setCoverImage(null);
  };

  const handlePublish = async () => {
    if (!title) {
      alert(chrome.i18n.getMessage("errorEnterTitle") || "请输入标题");
      return;
    }
    if (!body.trim()) {
      alert(chrome.i18n.getMessage("ppArticleBodyRequired"));
      return;
    }
    if (selectedPlatforms.length === 0) {
      alert(chrome.i18n.getMessage("errorSelectPlatform") || "至少选择一个平台");
      return;
    }
    const blocked = blockingPlatforms(variants, selectedPlatforms, 0);
    if (blocked.length) {
      alert(chrome.i18n.getMessage("ppBlocked", [blocked.join(", ")]));
      return;
    }

    const data: SyncData = {
      platforms: selectedPlatforms.map((platform) => ({
        name: platform,
        injectUrl: platforms.find((p) => p.name === platform)?.injectUrl || "",
        extraConfig: platforms.find((p) => p.name === platform)?.extraConfig || {},
      })),
      data: {
        title,
        digest: digest || "",
        cover: coverImage || null,
        images: images || [],
        markdownContent,
        htmlContent,
        tags: parseTags(tags),
        author,
        wordFileData,
      },
      isAutoPublish: autoPublish,
      variants,
    };

    funcPublish(data);
  };

  const processImportedContent = async (content: string) => {
    setIsProcessing(true);
    setProcessStatus(chrome.i18n.getMessage("processingImages"));
    setProcessProgress(0);

    const parser = new DOMParser();
    const doc = parser.parseFromString(content, "text/html");
    const images = Array.from(doc.querySelectorAll("img"));
    const videos = Array.from(doc.querySelectorAll("video"));
    const files = Array.from(doc.querySelectorAll('a[href$=".pdf"], a[href$=".doc"], a[href$=".docx"]'));

    const fileDatas: FileData[] = [];
    const imageFileDatas: FileData[] = [];
    const videoFileDatas: FileData[] = [];

    // 处理图片
    for (let i = 0; i < images.length; i++) {
      try {
        const img = images[i];
        const src = img.src;
        const response = await fetch(src);
        const blob = await response.blob();
        const fileData: FileData = {
          name: `image_${i}.${blob.type.split("/")[1]}`,
          type: blob.type,
          size: blob.size,
          url: URL.createObjectURL(blob),
        };
        imageFileDatas.push(fileData);

        // 替换原始图片的 src 为本地 URL
        img.src = fileData.url;

        // 如果是第一张图片且没有设置封面，则设置为封面
        if (i === 0 && !coverImage) {
          setCoverImage(fileData);
        }

        setProcessProgress((i / images.length) * 100);
      } catch (error) {
        console.error(chrome.i18n.getMessage("errorProcessingImages") || "处理图片时出错:", error);
      }
    }

    // 处理视频
    setProcessStatus(chrome.i18n.getMessage("processingVideos"));
    for (let i = 0; i < videos.length; i++) {
      try {
        const video = videos[i];
        const src = video.src;
        const response = await fetch(src);
        const blob = await response.blob();
        const fileData: FileData = {
          name: `video_${i}.${blob.type.split("/")[1]}`,
          type: blob.type,
          size: blob.size,
          url: URL.createObjectURL(blob),
        };
        videoFileDatas.push(fileData);

        // 替换原始视频的 src 为本地 URL
        video.src = fileData.url;
      } catch (error) {
        console.error(chrome.i18n.getMessage("errorProcessingVideos") || "处理视频时出错:", error);
      }
    }

    // 处理文件
    setProcessStatus(chrome.i18n.getMessage("processingFiles"));
    for (let i = 0; i < files.length; i++) {
      try {
        const file = files[i];
        const href = file.getAttribute("href");
        if (href) {
          const response = await fetch(href);
          const blob = await response.blob();
          const fileData: FileData = {
            name: file.textContent || `file_${i}`,
            type: blob.type,
            size: blob.size,
            url: URL.createObjectURL(blob),
          };
          fileDatas.push(fileData);

          // 替换原始文件链接的 href 为本地 URL
          file.setAttribute("href", fileData.url);
        }
      } catch (error) {
        console.error(chrome.i18n.getMessage("errorProcessingFiles") || "处理文件时出错:", error);
      }
    }

    setIsProcessing(false);

    // 返回处理后的 HTML 内容和文件数据
    return {
      imageFileDatas,
      videoFileDatas,
      fileDatas,
      processedContent: doc.body.innerHTML,
    };
  };

  const handleImport = async () => {
    if (!url) {
      alert(chrome.i18n.getMessage("errorEnterUrl") || "请输入有效的URL");
      return;
    }

    try {
      const res = await funcScraper(url);
      console.log("res", res);
      if (res?.title && res.content) {
        const { imageFileDatas, processedContent } = await processImportedContent(res.content);

        // 如果导入的内容有封面图，且当前没有设置封面，则设置为封面
        if (res.cover && !coverImage) {
          try {
            const response = await fetch(res.cover);
            const blob = await response.blob();
            const coverFileData: FileData = {
              name: `cover.${blob.type.split("/")[1]}`,
              type: blob.type,
              size: blob.size,
              url: URL.createObjectURL(blob),
            };
            setCoverImage(coverFileData);
          } catch (error) {
            console.error(chrome.i18n.getMessage("errorProcessingCover") || "处理封面图片时出错:", error);
          }
        }

        setBody(processedContent);
        setFormat("html");
        setAuthor(res.author || "");
        setWordFileData(null);

        setTitle(res.title);
        setDigest(res.digest || "");
        setImages(imageFileDatas);
      }
    } catch (error) {
      console.error(chrome.i18n.getMessage("errorImportingContent") || "导入内容时出错:", error);
      alert(chrome.i18n.getMessage("ppImportFailed"));
    }
  };

  const handleLocalImport = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    event.target.value = "";
    setIsProcessing(true);
    try {
      if (/\.docx$/i.test(file.name)) {
        const result = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
        const { processedContent, imageFileDatas } = await processImportedContent(DOMPurify.sanitize(result.value));
        setBody(processedContent);
        setImages(imageFileDatas);
        setFormat("html");
        setWordFileData({ name: file.name, type: file.type, size: file.size, url: URL.createObjectURL(file) });
      } else {
        const text = await file.text();
        setBody(/\.html?$/i.test(file.name) ? DOMPurify.sanitize(text) : text);
        setFormat(/\.html?$/i.test(file.name) ? "html" : "markdown");
        setWordFileData(null);
      }
      if (!title) setTitle(file.name.replace(/\.[^.]+$/, ""));
      setVariants({});
    } catch (error) {
      console.error("Article import failed", error);
      alert(chrome.i18n.getMessage("ppImportFailed"));
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <>
      <div className="flex flex-col gap-4 md:flex-row">
        <div className="flex flex-col gap-4 w-full md:w-1/2">
          <Card className="mb-4 shadow-none h-fit bg-default-50">
            <CardBody>
              <div className="flex items-center space-x-2">
                <Input
                  placeholder={chrome.i18n.getMessage("optionsEnterUrl")}
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  className="grow"
                />
                <Button onPress={handleImport} isDisabled={!url}>
                  <DownloadIcon />
                  {chrome.i18n.getMessage("optionsImport")}
                </Button>
              </div>
              <label className="flex flex-col gap-2 mt-4 text-sm">
                {chrome.i18n.getMessage("ppImportFile")}
                <input type="file" accept=".md,.markdown,.txt,.html,.htm,.docx" onChange={handleLocalImport} />
              </label>
              {wordFileData && (
                <div className="flex items-center justify-between mt-2 text-sm">
                  <span>{wordFileData.name}</span>
                  <Button size="sm" variant="light" onPress={() => setWordFileData(null)}>
                    {chrome.i18n.getMessage("ppClear")}
                  </Button>
                </div>
              )}
            </CardBody>

            {isProcessing && (
              <CardFooter>
                <div className="flex flex-col gap-2">
                  <p className="text-sm">{processStatus}</p>
                  <Progress value={processProgress} color="primary" className="w-full" />
                </div>
              </CardFooter>
            )}
          </Card>

          <Card className="mb-4 shadow-none h-fit bg-default-50">
            <CardHeader>
              <h3 className="text-sm font-medium">{chrome.i18n.getMessage("optionsCoverImage")}</h3>
            </CardHeader>
            <CardBody>
              <div className="flex justify-center items-center">
                <input
                  type="file"
                  ref={coverInputRef}
                  accept="image/*"
                  onChange={handleCoverChange}
                  className="hidden"
                />
                {coverImage ? (
                  <div className="relative group">
                    <Image
                      src={coverImage.url}
                      alt={coverImage.name}
                      width={200}
                      height={150}
                      className="object-cover rounded-md"
                    />
                    <Button
                      isIconOnly
                      size="sm"
                      color="danger"
                      className="absolute top-0 right-0 z-50 m-1 opacity-0 transition-opacity group-hover:opacity-100"
                      onPress={handleDeleteCover}>
                      <XIcon className="size-4" />
                    </Button>
                  </div>
                ) : (
                  <Button variant="light" onPress={() => coverInputRef.current?.click()}>
                    <ImagePlusIcon className="mr-2 w-6 h-6" />
                    {chrome.i18n.getMessage("optionsUploadCover")}
                  </Button>
                )}
              </div>
            </CardBody>
          </Card>

          <Card className="shadow-none h-fit bg-default-50">
            <CardHeader>
              <Input
                placeholder={chrome.i18n.getMessage("optionsEnterArticleTitle")}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full"
              />
            </CardHeader>

            <CardBody>
              <Textarea
                placeholder={chrome.i18n.getMessage("optionsEnterArticleDigest")}
                value={digest}
                onChange={(e) => setDigest(e.target.value)}
                fullWidth
                minRows={5}
                autoFocus
              />
              <Input
                label={chrome.i18n.getMessage("ppArticleAuthor")}
                value={author}
                onValueChange={setAuthor}
                className="mt-4"
              />
              <label className="flex flex-col gap-2 my-4 text-sm">
                {chrome.i18n.getMessage("ppArticleFormat")}
                <select
                  className="p-2 rounded bg-default-100"
                  value={format}
                  onChange={(event) => {
                    const next = event.target.value as "markdown" | "html";
                    setBody(next === "markdown" ? markdownContent : htmlContent);
                    setFormat(next);
                  }}>
                  <option value="markdown">Markdown</option>
                  <option value="html">HTML</option>
                </select>
              </label>
              <Textarea
                label={chrome.i18n.getMessage("ppArticleBody")}
                value={body}
                onValueChange={setBody}
                minRows={12}
              />
            </CardBody>
          </Card>

          {body && (
            <Card className="my-4 shadow-none bg-default-50">
              <CardHeader>
                <h3 className="text-sm font-medium">{chrome.i18n.getMessage("ppPreview")}</h3>
              </CardHeader>
              <CardBody>
                <div className="max-w-none prose" dangerouslySetInnerHTML={{ __html: htmlContent }} />
              </CardBody>
            </Card>
          )}
        </div>

        <div className="flex flex-col gap-4 w-full md:w-1/2">
          <div className="flex flex-col gap-4 p-4 rounded-lg bg-default-50">
            <div className="flex flex-col gap-2">
              <PublishOptions
                tags={tags}
                onTagsChange={setTags}
                autoPublish={autoPublish}
                onAutoPublishChange={setAutoPublish}
              />
              <div className="flex justify-between items-center mb-2">
                <div className="flex gap-2 items-center" />
                {selectedPlatforms.length > 0 && (
                  <Button
                    isIconOnly
                    size="sm"
                    variant="light"
                    color="danger"
                    onPress={clearSelectedPlatforms}
                    title="清空平台"
                    className="hover:bg-danger-100">
                    <Eraser className="size-4" />
                  </Button>
                )}
              </div>

              <Accordion isCompact variant="light" selectionMode="multiple" defaultExpandedKeys={["CN"]}>
                <AccordionItem
                  key="CN"
                  title={chrome.i18n.getMessage("optionsCNPlatforms")}
                  subtitle={`${
                    selectedPlatforms.filter((platform) => {
                      const info = platforms.find((p) => p.name === platform);
                      return info?.tags?.includes("CN");
                    }).length
                  }/${platforms.filter((platform) => platform.tags?.includes("CN")).length}`}
                  startContent={
                    <div className="w-8">
                      <Icon icon="openmoji:flag-china" className="w-full h-max" />
                    </div>
                  }
                  className="py-1">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {platforms
                      .filter((platform) => platform.tags?.includes("CN"))
                      .map((platform) => (
                        <PlatformCheckbox
                          key={platform.name}
                          platformInfo={platform}
                          isSelected={selectedPlatforms.includes(platform.name)}
                          onChange={(_, isSelected) => handlePlatformChange(platform.name, isSelected)}
                          isDisabled={false}
                        />
                      ))}
                  </div>
                </AccordionItem>
                <AccordionItem
                  key="International"
                  title={chrome.i18n.getMessage("optionsInternationalPlatforms")}
                  subtitle={`${
                    selectedPlatforms.filter((platform) => {
                      const info = platforms.find((p) => p.name === platform);
                      return info?.tags?.includes("International");
                    }).length
                  }/${platforms.filter((platform) => platform.tags?.includes("International")).length}`}
                  startContent={
                    <div className="w-8">
                      <Icon icon="openmoji:globe-with-meridians" className="w-full h-max" />
                    </div>
                  }
                  className="py-1">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {platforms
                      .filter((platform) => platform.tags?.includes("International"))
                      .map((platform) => (
                        <PlatformCheckbox
                          key={platform.name}
                          platformInfo={platform}
                          isSelected={selectedPlatforms.includes(platform.name)}
                          onChange={(_, isSelected) => handlePlatformChange(platform.name, isSelected)}
                          isDisabled={false}
                        />
                      ))}
                  </div>
                </AccordionItem>
              </Accordion>
            </div>

            <AdaptPanel
              kind="article"
              master={{ title, content: markdownContent, tags: parseTags(tags) }}
              platforms={selectedPlatforms}
              value={variants}
              onChange={setVariants}
            />

            <Button
              onPress={handlePublish}
              color="primary"
              isDisabled={!title.trim() || !body.trim() || selectedPlatforms.length === 0}
              className="px-4 py-2 mt-2 w-full font-bold">
              {chrome.i18n.getMessage("optionsSyncArticle")}
            </Button>
          </div>
        </div>
      </div>
    </>
  );
};

export default ArticleTab;
