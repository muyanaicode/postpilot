import { useEffect } from "react";

// PostPilot：点扩展图标打开本地编辑器（上游跳转 multipost.app 网页端）
const IndexPopup = () => {
  useEffect(() => {
    chrome.runtime.openOptionsPage();
    window.close();
  }, []);

  return <div />;
};

export default IndexPopup;
