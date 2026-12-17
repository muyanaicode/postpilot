import "~postpilot/i18n"; // 跟随 PostPilot 界面语言
import "~style.css";
import cssText from "data-text:~style.css";
import { HeroUIProvider } from "@heroui/react";
import { useEffect } from "react";
import TabsManager from "~components/Sidepanel/Tabs/TabsManager";
import { t, useLanguage } from "~postpilot/i18n";

export function getShadowContainer() {
  return document.querySelector("#test-shadow").shadowRoot.querySelector("#plasmo-shadow-container");
}

export const getShadowHostId = () => "test-shadow";

export const getStyle = () => {
  const style = document.createElement("style");
  style.textContent = cssText;
  return style;
};

function SidePanel() {
  useLanguage();
  useEffect(() => {
    document.title = chrome.i18n.getMessage("extensionDisplayName");
  }, []);
  const openWorkspace = (view: string) =>
    chrome.tabs.create({ url: chrome.runtime.getURL(`options.html#view=${view}`) });
  return (
    <HeroUIProvider>
      <div className="flex flex-col gap-3 p-4">
        <p className="text-sm text-default-500">PostPilot · {t("wsProgress")}</p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="rounded-lg bg-primary px-3 py-2 text-white"
            onClick={() => void openWorkspace("workbench")}>
            {t("wsOpenWorkbench")}
          </button>
          <button
            type="button"
            className="rounded-lg border border-default-200 px-3 py-2"
            onClick={() => void openWorkspace("drafts")}>
            {t("wsOpenDrafts")}
          </button>
        </div>
        <TabsManager />
      </div>
    </HeroUIProvider>
  );
}

export default SidePanel;
