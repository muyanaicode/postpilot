import type { PlatformInfo, SyncData } from "~sync/common";
import { REQUIRED_PUBLISH_TARGETS } from "~sync/publish-targets";
import DynamicOkjike from "./Modals/DynamicOkjike";
import DynamicWebhook from "./Modals/DynamicWebhook";
import DynamicZsxq from "./Modals/DynamicZSXQ";
import PublishTargets from "./Modals/PublishTargets";

interface ExtraInfoConfigProps {
  platformInfo: PlatformInfo;
  syncData?: SyncData;
}

export default function ExtraInfoConfig({ platformInfo }: ExtraInfoConfigProps) {
  if (platformInfo.name === "DYNAMIC_WEBHOOK") {
    return <DynamicWebhook platformKey={platformInfo.name} />;
  }
  if (platformInfo.name === "DYNAMIC_OKJIKE") {
    return <DynamicOkjike platformKey={platformInfo.name} />;
  }
  if (platformInfo.name === "DYNAMIC_ZSXQ") {
    return <DynamicZsxq platformKey={platformInfo.name} />;
  }
  if (
    REQUIRED_PUBLISH_TARGETS.has(platformInfo.name) ||
    platformInfo.name === "ARTICLE_WORDPRESS" ||
    platformInfo.type === "PODCAST"
  ) {
    return <PublishTargets platformKey={platformInfo.name} />;
  }
  return null;
}
