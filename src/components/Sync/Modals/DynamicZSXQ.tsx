import { Button, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from "@heroui/react";
import { Settings } from "lucide-react";
import { useEffect, useState } from "react";
import { t } from "~postpilot/i18n";
import { getExtraConfig, saveExtraConfig } from "~sync/extraconfig";

interface ZsxqGroup {
  group_id: number;
  name: string;
  type: string;
}

interface ZsxqApiResponse {
  succeeded: boolean;
  resp_data: {
    groups: ZsxqGroup[];
  };
}

interface ZsxqConfig {
  customInjectUrls: string[];
  selectedGroupIds: string[];
}

interface ZsxqProps {
  platformKey: string;
}

export default function DynamicZsxq({ platformKey }: ZsxqProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [groups, setGroups] = useState<ZsxqGroup[]>([]);
  const [selectedGroupIds, setSelectedGroupIds] = useState<string[]>([]);
  const [customInjectUrls, setCustomInjectUrls] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [configLoadFailed, setConfigLoadFailed] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    const controller = new AbortController();
    setIsLoading(true);
    setConfigLoadFailed(false);
    setErrorKey(null);
    setGroups([]);
    const load = async () => {
      try {
        const config = await getExtraConfig<ZsxqConfig>(platformKey);
        if (
          config &&
          ((config.selectedGroupIds !== undefined &&
            (!Array.isArray(config.selectedGroupIds) ||
              !config.selectedGroupIds.every((id) => typeof id === "string"))) ||
            (config.customInjectUrls !== undefined &&
              (!Array.isArray(config.customInjectUrls) ||
                !config.customInjectUrls.every((url) => typeof url === "string"))))
        )
          throw new Error("Invalid saved group configuration");
        if (!active) return;
        setSelectedGroupIds(config?.selectedGroupIds ?? []);
        setCustomInjectUrls(config?.customInjectUrls ?? []);
      } catch (cause) {
        console.error("PostPilot group configuration could not be read", cause instanceof Error ? cause.name : "Error");
        if (active) {
          setConfigLoadFailed(true);
          setErrorKey("wsTargetLoadFailed");
          setIsLoading(false);
        }
        return;
      }
      try {
        const response = await fetch("https://api.zsxq.com/v2/groups", {
          credentials: "include",
          signal: controller.signal,
        });
        const data: ZsxqApiResponse = await response.json();
        if (!response.ok || !data.succeeded || !Array.isArray(data.resp_data?.groups))
          throw new Error("Group check unavailable");
        if (active) {
          setGroups(data.resp_data.groups);
          setErrorKey("wsGroupSelectionPreserved");
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        console.error("PostPilot group check unavailable", error instanceof Error ? error.name : "Error");
        if (active) setErrorKey("wsGroupCheckUnavailable");
      } finally {
        if (active) setIsLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
      controller.abort();
    };
  }, [platformKey, isOpen]);

  const handleSelectGroup = (groupId: number) => {
    setSelectedGroupIds((prev) => {
      const id = String(groupId);
      if (prev.includes(id)) {
        // 移除选中状态和对应的URL
        setCustomInjectUrls((urls) => urls.filter((url) => !url.includes(`/group/${id}`)));
        return prev.filter((g) => g !== id);
      }
      // 添加选中状态和对应的URL
      setCustomInjectUrls((urls) => [...urls, `https://wx.zsxq.com/group/${id}`]);
      return [...prev, id];
    });
  };

  const handleSave = async () => {
    if (isLoading || configLoadFailed) return;
    try {
      const current = await getExtraConfig<Record<string, unknown>>(platformKey);
      await saveExtraConfig(platformKey, { ...current, customInjectUrls, selectedGroupIds });
      setIsOpen(false);
    } catch (cause) {
      console.error("PostPilot group configuration could not be saved", cause instanceof Error ? cause.name : "Error");
      setErrorKey("wsTargetSaveFailed");
    }
  };

  return (
    <>
      <Button variant="light" size="sm" onPress={() => setIsOpen(true)} className="flex items-center gap-1">
        <Settings className="w-4 h-4" />
        {selectedGroupIds.length > 0
          ? `已选择 ${selectedGroupIds.length} 个星球`
          : chrome.i18n.getMessage("extraConfigZsxqSelectGroups")}
      </Button>

      <Modal isOpen={isOpen} onOpenChange={setIsOpen} size="md" placement="center" backdrop="blur">
        <ModalContent>
          <ModalHeader>{chrome.i18n.getMessage("extraConfigZsxqConfigureGroups")}</ModalHeader>
          <ModalBody>
            {errorKey && <p role={errorKey === "wsGroupSelectionPreserved" ? undefined : "alert"}>{t(errorKey)}</p>}
            <div className="space-y-4">
              {isLoading ? (
                <div className="py-4 text-center">{chrome.i18n.getMessage("extraConfigZsxqLoading")}</div>
              ) : groups.length === 0 ? (
                <div className="py-4 text-center text-gray-500">
                  {chrome.i18n.getMessage("extraConfigZsxqNoGroups")}
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {groups.map((group) => (
                    <Button
                      key={group.group_id}
                      variant={selectedGroupIds.includes(String(group.group_id)) ? "solid" : "light"}
                      color={selectedGroupIds.includes(String(group.group_id)) ? "primary" : "default"}
                      onPress={() => handleSelectGroup(group.group_id)}
                      className="flex-none">
                      {group.name}
                    </Button>
                  ))}
                </div>
              )}
            </div>
          </ModalBody>
          <ModalFooter>
            <Button variant="light" onPress={() => setIsOpen(false)}>
              {chrome.i18n.getMessage("extraConfigZsxqCancel")}
            </Button>
            <Button variant="solid" isDisabled={isLoading || configLoadFailed} onPress={handleSave}>
              {chrome.i18n.getMessage("extraConfigZsxqSaveConfig")}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  );
}
