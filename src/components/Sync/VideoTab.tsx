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
  Textarea,
} from "@heroui/react";
import { Eraser, SendIcon, TrashIcon, VideoIcon, XIcon } from "lucide-react";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Player } from "video-react";
import "video-react/dist/video-react.css";
import { Icon } from "@iconify/react";
import { Storage } from "@plasmohq/storage";
import { useStorage } from "@plasmohq/storage/hook";
import AdaptPanel, { blockingPlatforms, type Variants } from "~postpilot/AdaptPanel";
import { parseTags } from "~postpilot/markup";
import { supportsNativeScheduling } from "~postpilot/scheduling";
import { ACCOUNT_INFO_STORAGE_KEY } from "~sync/account";
// import ReactPlayer from 'react-player';
import type { FileData, SyncData } from "~sync/common";
import type { PlatformInfo } from "~sync/common";
import { getPlatformInfos } from "~sync/common";
import { EXTRA_CONFIG_STORAGE_KEY } from "~sync/extraconfig";
import PlatformCheckbox from "./PlatformCheckbox";
import PublishOptions from "./PublishOptions";

interface VideoTabProps {
  funcPublish: (data: SyncData) => void;
}

const VideoTab: React.FC<VideoTabProps> = ({ funcPublish }) => {
  const [title, setTitle] = useState<string>("");
  const [content, setContent] = useState<string>("");
  const [videoFile, setVideoFile] = useState<FileData | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedPlatforms, setSelectedPlatforms] = useState<string[]>([]);
  const [platforms, setPlatforms] = useState<PlatformInfo[]>([]);
  const [variants, setVariants] = useState<Variants>({});
  const [tags, setTags] = useState("");
  const [autoPublish, setAutoPublish] = useState(false);
  const [scheduledTime, setScheduledTime] = useState("");
  const [covers, setCovers] = useState<{ cover?: FileData; horizontalCover?: FileData }>({});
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
      setTitle("开发环境标题");
      setContent("开发环境内容");
    }
    storage.get<string[]>("videoPlatforms").then((value) => setSelectedPlatforms(value || []));
  }, []);

  // 加载平台信息
  useEffect(() => {
    const loadPlatformInfos = async () => {
      try {
        const infos = await getPlatformInfos("VIDEO");
        setPlatforms(infos);
      } catch (error) {
        console.error("加载平台信息失败:", error);
      }
    };

    loadPlatformInfos();
  }, [accountInfos, extraConfigMap]);

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = event.target.files?.[0];
    if (selectedFile?.type.startsWith("video/")) {
      setVideoFile({
        name: selectedFile.name,
        url: URL.createObjectURL(selectedFile),
        type: selectedFile.type,
        size: selectedFile.size,
      });
    }
  };

  const handleRemoveVideo = () => {
    setVideoFile(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const handlePlatformChange = async (platform: string, isSelected: boolean) => {
    const newSelectedPlatforms = isSelected
      ? [...selectedPlatforms, platform]
      : selectedPlatforms.filter((p) => p !== platform);
    setSelectedPlatforms(newSelectedPlatforms);
    await storage.set("videoPlatforms", newSelectedPlatforms);
  };

  const clearSelectedPlatforms = async () => {
    setSelectedPlatforms([]);
    await storage.set("videoPlatforms", []);
  };

  const getSyncData = () => {
    return {
      platforms: selectedPlatforms.map((platform) => ({
        name: platform,
        injectUrl: platforms.find((p) => p.name === platform)?.injectUrl || "",
        extraConfig: platforms.find((p) => p.name === platform)?.extraConfig || {},
      })),
      data: {
        title,
        content,
        video: videoFile,
        tags: parseTags(tags),
        cover: covers.cover,
        verticalCover: covers.cover,
        horizontalCover: covers.horizontalCover,
        scheduledPublishTime: scheduledTime ? new Date(scheduledTime).getTime() : undefined,
      },
      isAutoPublish: autoPublish,
      variants,
    };
  };

  const handlePublish = async () => {
    if (!title || !videoFile) {
      console.log("请输入标题并上传视频");
      alert(chrome.i18n.getMessage("optionsEnterVideoTitle"));
      return;
    }
    if (selectedPlatforms.length === 0) {
      console.log("至少选择一个平台");
      alert(chrome.i18n.getMessage("optionsSelectPublishPlatforms"));
      return;
    }
    if (scheduledTime) {
      const time = new Date(scheduledTime).getTime();
      if (!Number.isFinite(time) || time <= Date.now()) {
        alert(chrome.i18n.getMessage("ppScheduleFuture"));
        return;
      }
      if (selectedPlatforms.some((name) => !supportsNativeScheduling(name))) {
        alert(chrome.i18n.getMessage("ppScheduleSupport"));
        return;
      }
    }

    const blocked = blockingPlatforms(variants, selectedPlatforms, 0);
    if (blocked.length) {
      alert(chrome.i18n.getMessage("ppBlocked", [blocked.join(", ")]));
      return;
    }
    const data: SyncData = getSyncData();

    funcPublish(data);
  };

  const handleIconClick = () => {
    fileInputRef.current?.click();
  };

  const handleClearAll = () => {
    setTitle("");
    setContent("");
    setVideoFile(null);
    setSelectedPlatforms([]);
    setTags("");
    setAutoPublish(false);
    setScheduledTime("");
    setCovers({});
    setVariants({});
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-4 md:flex-row">
        <div className="flex flex-col w-full gap-4 md:w-1/2">
          <div
            className="rounded-lg"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              const file = event.dataTransfer.files[0];
              if (file?.type.startsWith("video/"))
                setVideoFile({ name: file.name, type: file.type, size: file.size, url: URL.createObjectURL(file) });
            }}>
            <Card className="shadow-none bg-default-50">
              <CardHeader className="flex flex-col gap-4">
                <Input
                  isClearable
                  variant="underlined"
                  label={chrome.i18n.getMessage("optionsEnterVideoTitle")}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  onClear={() => setTitle("")}
                  className="w-full"
                />
              </CardHeader>

              <CardBody>
                <Textarea
                  isClearable
                  label={chrome.i18n.getMessage("optionsEnterVideoDescription")}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  variant="underlined"
                  minRows={5}
                  className="w-full"
                  autoFocus
                  onClear={() => setContent("")}
                />
              </CardBody>

              <CardFooter>
                <div className="flex items-center justify-between w-full">
                  <div className="flex gap-2">
                    <input
                      type="file"
                      ref={fileInputRef}
                      accept="video/*"
                      onChange={handleFileChange}
                      className="hidden"
                    />
                    <Button isIconOnly variant="light" onPress={handleIconClick}>
                      <VideoIcon className="w-5 h-5" />
                    </Button>
                  </div>
                  {(title || content || videoFile) && (
                    <Button
                      isIconOnly
                      variant="light"
                      color="danger"
                      onPress={handleClearAll}
                      title={chrome.i18n.getMessage("optionsClearAll")}>
                      <TrashIcon className="size-5" />
                    </Button>
                  )}
                </div>
              </CardFooter>
            </Card>
          </div>
          <Input
            type="datetime-local"
            labelPlacement="outside"
            label={chrome.i18n.getMessage("ppSchedule")}
            value={scheduledTime}
            onValueChange={setScheduledTime}
            description={chrome.i18n.getMessage("ppScheduleSupport")}
          />
          <div className="grid grid-cols-2 gap-4">
            {(["cover", "horizontalCover"] as const).map((kind) => (
              <label key={kind} className="flex flex-col gap-2 text-sm">
                {chrome.i18n.getMessage(kind === "cover" ? "ppVerticalCover" : "ppHorizontalCover")}
                <input
                  type="file"
                  accept="image/*"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (!file?.type.startsWith("image/")) return;
                    setCovers((previous) => ({
                      ...previous,
                      [kind]: { name: file.name, type: file.type, size: file.size, url: URL.createObjectURL(file) },
                    }));
                  }}
                />
                {covers[kind] && (
                  <>
                    <Image src={covers[kind].url} alt={covers[kind].name} className="max-h-36 object-contain" />
                    <Button
                      size="sm"
                      variant="light"
                      onPress={() => setCovers((previous) => ({ ...previous, [kind]: undefined }))}>
                      {chrome.i18n.getMessage("ppClear")}
                    </Button>
                  </>
                )}
              </label>
            ))}
          </div>

          {videoFile && (
            <Card className="shadow-none bg-default-50">
              <CardBody className="p-4">
                <div className="relative w-full group aspect-video">
                  <Player playsInline src={videoFile.url}>
                    <source src={videoFile.url} />
                  </Player>
                  <Button
                    isIconOnly
                    size="sm"
                    color="danger"
                    variant="light"
                    className="absolute z-50 transition-opacity opacity-0 top-2 right-2 group-hover:opacity-100"
                    onPress={handleRemoveVideo}>
                    <XIcon className="size-4" />
                  </Button>
                </div>
                <p className="mt-2 text-sm text-gray-600">{videoFile.name}</p>
              </CardBody>
            </Card>
          )}
        </div>

        <div className="flex flex-col w-full gap-4 md:w-1/2">
          <div className="flex flex-col gap-4 p-4 rounded-lg bg-default-50">
            <div className="flex flex-col gap-2">
              <PublishOptions
                tags={tags}
                onTagsChange={setTags}
                autoPublish={autoPublish}
                onAutoPublishChange={setAutoPublish}
              />
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-2" />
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
                          syncData={getSyncData()}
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
                          syncData={getSyncData()}
                        />
                      ))}
                  </div>
                </AccordionItem>
              </Accordion>
            </div>

            <AdaptPanel
              kind="video"
              master={{ title, content, tags: parseTags(tags) }}
              platforms={selectedPlatforms}
              value={variants}
              onChange={setVariants}
            />

            <Button
              onPress={handlePublish}
              color="primary"
              variant="flat"
              isDisabled={!videoFile || !title.trim() || selectedPlatforms.length === 0}
              className="w-full mt-2 font-medium shadow-none">
              <SendIcon className="mr-2 size-4" />
              {chrome.i18n.getMessage("optionsSyncVideo")}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default VideoTab;
