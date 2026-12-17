import { Input, Switch } from "@heroui/react";

interface PublishOptionsProps {
  tags: string;
  onTagsChange: (value: string) => void;
  autoPublish: boolean;
  onAutoPublishChange: (value: boolean) => void;
}

export default function PublishOptions({ tags, onTagsChange, autoPublish, onAutoPublishChange }: PublishOptionsProps) {
  return (
    <div className="flex flex-col gap-3">
      <Input label={chrome.i18n.getMessage("ppPublishTags")} value={tags} onValueChange={onTagsChange} />
      <Switch isSelected={autoPublish} onValueChange={onAutoPublishChange}>
        {chrome.i18n.getMessage("optionsAutoPublish")}
      </Switch>
      <p className="text-xs text-foreground/60">{chrome.i18n.getMessage("ppPublishModeHelp")}</p>
    </div>
  );
}
