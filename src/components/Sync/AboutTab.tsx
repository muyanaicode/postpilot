import { Button, Card, CardBody, Link } from "@heroui/react";
import type React from "react";

// PostPilot：本分支不依赖上游在线服务，这里只保留 Apache-2.0 的来源署名
const UPSTREAM_REPOSITORY = "https://github.com/leaper-one/MultiPost-Extension";

const AboutTab: React.FC = () => {
  return (
    <div className="flex flex-col gap-4">
      <Card className="shadow-none bg-default-50">
        <CardBody className="gap-6">
          <div className="flex justify-center items-center">
            <img src="/assets/icon.png" alt="logo" className="w-24 h-24 rounded-xl shadow-lg" />
          </div>
          <div className="space-y-2 text-center">
            <h2 className="text-2xl font-bold">{chrome.i18n.getMessage("extensionDisplayName")}</h2>
            <p className="text-sm text-foreground/60">v{chrome.runtime.getManifest().version}</p>
          </div>
          <p className="text-base text-center text-foreground/80">{chrome.i18n.getMessage("aboutDescription")}</p>
        </CardBody>
      </Card>

      <Card className="shadow-none bg-default-50">
        <CardBody className="gap-4">
          <p className="text-sm text-center text-foreground/60">
            基于 MultiPost-Extension（Apache-2.0 许可）的本地分支
          </p>
          <Button
            as={Link}
            href={UPSTREAM_REPOSITORY}
            target="_blank"
            rel="noopener noreferrer"
            variant="flat"
            className="justify-center w-full">
            Upstream Repository
          </Button>
        </CardBody>
      </Card>
    </div>
  );
};

export default AboutTab;
