import { Button, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from "@heroui/react";
import { Input } from "@heroui/react";
import { Plus, Settings, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { t, useLanguage } from "~postpilot/i18n";
import { getExtraConfig, saveExtraConfig } from "~sync/extraconfig";
import { normalizePublishTarget } from "~sync/publish-targets";

interface PublishTargetsConfig {
  customInjectUrls: string[];
}

interface PublishTargetsProps {
  platformKey: string;
}

export default function PublishTargets({ platformKey }: PublishTargetsProps) {
  useLanguage();
  const [isOpen, setIsOpen] = useState(false);
  const [customInjectUrls, setCustomInjectUrls] = useState<string[]>([""]);
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const target = {
    DYNAMIC_REDDIT: {
      label: "wsTargetReddit",
      help: "wsTargetRedditHelp",
      placeholder: "https://www.reddit.com/r/your_community/submit?type=TEXT",
    },
    ARTICLE_SUBSTACK: {
      label: "wsTargetSubstack",
      help: "wsTargetSubstackHelp",
      placeholder: "https://your-publication.substack.com/publish/post",
    },
    ARTICLE_ZSXQ: {
      label: "wsTargetZsxq",
      help: "wsTargetZsxqHelp",
      placeholder: "https://wx.zsxq.com/group/123456789",
    },
  }[platformKey] ?? { label: "wsTargetConfigure", help: "wsTargetGenericHelp", placeholder: "https://" };

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    setCustomInjectUrls([""]);
    setIsLoading(true);
    setLoadFailed(false);
    setErrorKey(null);
    const loadConfig = async () => {
      try {
        const config = await getExtraConfig<PublishTargetsConfig>(platformKey);
        if (
          config?.customInjectUrls !== undefined &&
          (!Array.isArray(config.customInjectUrls) || !config.customInjectUrls.every((url) => typeof url === "string"))
        )
          throw new Error("Invalid saved target configuration");
        if (active) setCustomInjectUrls(config?.customInjectUrls?.length ? config.customInjectUrls : [""]);
      } catch (cause) {
        console.error(
          "PostPilot target configuration could not be read",
          cause instanceof Error ? cause.name : "Error",
        );
        if (active) {
          setLoadFailed(true);
          setErrorKey("wsTargetLoadFailed");
        }
      } finally {
        if (active) setIsLoading(false);
      }
    };
    void loadConfig();
    return () => {
      active = false;
    };
  }, [platformKey, isOpen]);

  const handleUrlChange = (index: number, value: string) => {
    const newUrls = [...customInjectUrls];
    newUrls[index] = value;
    setCustomInjectUrls(newUrls);
    setErrorKey(null);
  };

  const addUrl = () => {
    setCustomInjectUrls([...customInjectUrls, ""]);
  };

  const removeUrl = (index: number) => {
    const newUrls = customInjectUrls.filter((_, i) => i !== index);
    setCustomInjectUrls(newUrls.length > 0 ? newUrls : [""]);
    setErrorKey(null);
  };

  const handleSave = async () => {
    if (isLoading || isSaving || loadFailed) return;
    let urls: string[];
    try {
      urls = [
        ...new Set(customInjectUrls.filter((url) => url.trim()).map((url) => normalizePublishTarget(platformKey, url))),
      ];
    } catch {
      setErrorKey("wsTargetInvalid");
      return;
    }
    setIsSaving(true);
    try {
      const current = await getExtraConfig<Record<string, unknown>>(platformKey);
      await saveExtraConfig(platformKey, { ...current, customInjectUrls: urls });
      setIsOpen(false);
    } catch (cause) {
      console.error("PostPilot target configuration could not be saved", cause instanceof Error ? cause.name : "Error");
      setErrorKey("wsTargetSaveFailed");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <>
      <Button
        variant="light"
        size="sm"
        data-configure-target={platformKey}
        onPress={() => setIsOpen(true)}
        className="flex items-center gap-1">
        <Settings className="w-4 h-4" />
        {t(target.label)}
      </Button>
      <Modal
        isOpen={isOpen}
        onOpenChange={(open) => {
          if (!isSaving) setIsOpen(open);
        }}
        isDismissable={!isSaving}
        size="md"
        placement="center"
        backdrop="blur">
        <ModalContent>
          <ModalHeader>{t(target.label)}</ModalHeader>
          <ModalBody>
            <p className="text-sm">{t(target.help)}</p>
            {isLoading && <output>{t("wsLoading")}</output>}
            {errorKey && (
              <p role="alert" className="text-danger">
                {t(errorKey)}
              </p>
            )}
            <div className="space-y-2">
              {customInjectUrls.map((url, index) => (
                <div key={index} className="flex items-center gap-2">
                  <Input
                    aria-label={t("wsTargetAddress", index + 1)}
                    data-target-address={index}
                    placeholder={
                      platformKey === "ARTICLE_WORDPRESS"
                        ? chrome.i18n.getMessage("extraConfigWordpressEnterUrl")
                        : target.placeholder
                    }
                    value={url}
                    onChange={(e) => handleUrlChange(index, e.target.value)}
                    className="flex-1"
                    isDisabled={isLoading || isSaving || loadFailed}
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    onPress={() => removeUrl(index)}
                    aria-label={t("wsTargetRemove", index + 1)}
                    isDisabled={isLoading || isSaving || loadFailed || customInjectUrls.length === 1}>
                    <Trash2 className="w-4 h-4" />
                  </Button>
                </div>
              ))}
            </div>
            <Button
              variant="light"
              isDisabled={isLoading || isSaving || loadFailed}
              onPress={addUrl}
              className="flex items-center gap-2 mt-4">
              <Plus className="w-4 h-4" />
              {chrome.i18n.getMessage("extraConfigWordpressAdd")}
            </Button>
          </ModalBody>
          <ModalFooter>
            <Button variant="light" isDisabled={isSaving} onPress={() => setIsOpen(false)}>
              {chrome.i18n.getMessage("extraConfigWordpressCancel")}
            </Button>
            <Button
              variant="solid"
              data-save-target={platformKey}
              isDisabled={isLoading || loadFailed}
              isLoading={isSaving}
              onPress={handleSave}>
              {chrome.i18n.getMessage("extraConfigWordpressSaveConfig")}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  );
}
