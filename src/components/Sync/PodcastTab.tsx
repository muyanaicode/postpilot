import { Button, Card, CardBody, Input, Textarea } from "@heroui/react";
import { Storage } from "@plasmohq/storage";
import { useStorage } from "@plasmohq/storage/hook";
import { useEffect, useMemo, useState } from "react";
import { parseTags } from "~postpilot/markup";
import { ACCOUNT_INFO_STORAGE_KEY } from "~sync/account";
import { type FileData, type PlatformInfo, type SyncData, getPlatformInfos } from "~sync/common";
import { EXTRA_CONFIG_STORAGE_KEY } from "~sync/extraconfig";
import PlatformCheckbox from "./PlatformCheckbox";
import PublishOptions from "./PublishOptions";

export default function PodcastTab({ funcPublish }: { funcPublish: (data: SyncData) => void }) {
  const storage = useMemo(() => new Storage({ area: "local" }), []);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [audio, setAudio] = useState<FileData | null>(null);
  const [tags, setTags] = useState("");
  const [autoPublish, setAutoPublish] = useState(false);
  const [platforms, setPlatforms] = useState<PlatformInfo[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [accountInfos] = useStorage({ key: ACCOUNT_INFO_STORAGE_KEY, instance: storage });
  const [extraConfigMap] = useStorage({ key: EXTRA_CONFIG_STORAGE_KEY, instance: storage });

  useEffect(() => {
    storage.get<string[]>("podcastPlatforms").then((value) => setSelected(value || []));
  }, [storage]);
  useEffect(() => {
    getPlatformInfos("PODCAST").then(setPlatforms).catch(console.error);
  }, [accountInfos, extraConfigMap]);
  useEffect(
    () => () => {
      if (audio) URL.revokeObjectURL(audio.url);
    },
    [audio],
  );

  const syncData: SyncData | null = audio
    ? {
        platforms: selected.map((name) => {
          const platform = platforms.find((item) => item.name === name);
          return { name, injectUrl: platform?.injectUrl, extraConfig: platform?.extraConfig };
        }),
        isAutoPublish: autoPublish,
        data: { title, description, audio, tags: parseTags(tags) },
      }
    : null;

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card className="bg-default-50 shadow-none">
        <CardBody className="gap-4">
          <Input label={chrome.i18n.getMessage("ppTitle")} value={title} onValueChange={setTitle} />
          <Textarea
            label={chrome.i18n.getMessage("ppPodcastDescription")}
            value={description}
            onValueChange={setDescription}
            minRows={6}
          />
          <label className="flex flex-col gap-2 text-sm">
            {chrome.i18n.getMessage("ppAudioFile")}
            <input
              type="file"
              accept="audio/*"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                setAudio({ name: file.name, type: file.type, size: file.size, url: URL.createObjectURL(file) });
              }}
            />
          </label>
          {audio && (
            <a href={audio.url} target="_blank" rel="noreferrer" className="text-sm text-primary underline">
              {audio.name}
            </a>
          )}
        </CardBody>
      </Card>
      <Card className="bg-default-50 shadow-none">
        <CardBody className="gap-4">
          <PublishOptions
            tags={tags}
            onTagsChange={setTags}
            autoPublish={autoPublish}
            onAutoPublishChange={setAutoPublish}
          />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {platforms.map((platform) => (
              <PlatformCheckbox
                key={platform.name}
                platformInfo={platform}
                isSelected={selected.includes(platform.name)}
                syncData={syncData || undefined}
                onChange={(_, checked) => {
                  const next = checked
                    ? [...selected, platform.name]
                    : selected.filter((name) => name !== platform.name);
                  setSelected(next);
                  void storage.set("podcastPlatforms", next);
                }}
              />
            ))}
          </div>
          <Button
            color="primary"
            isDisabled={!title.trim() || !audio || selected.length === 0}
            onPress={() => {
              if (syncData) funcPublish(syncData);
            }}>
            {chrome.i18n.getMessage("ppSyncPodcast")}
          </Button>
        </CardBody>
      </Card>
    </div>
  );
}
