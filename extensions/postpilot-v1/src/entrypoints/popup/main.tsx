import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../options/tokens.css";
import { BrandMark } from "../../components/BrandMark";
import { type ActiveRecipeState, getActiveRecipeState } from "../../recipes/store";

function PopupApp(): React.JSX.Element {
  const [state, setState] = useState<ActiveRecipeState | null>(null);
  const [bridgeOnline, setBridgeOnline] = useState<boolean | null>(null);

  useEffect(() => {
    void getActiveRecipeState()
      .then(setState)
      .catch(() => setState(null));
    void fetch("http://127.0.0.1:8797/v1/health", { signal: AbortSignal.timeout(1500) })
      .then((r) => setBridgeOnline(r.ok))
      .catch(() => setBridgeOnline(false));
  }, []);

  const openWorkbench = () => {
    if (typeof chrome !== "undefined" && chrome.runtime?.openOptionsPage) {
      chrome.runtime.openOptionsPage();
    } else {
      window.open("/options.html", "_blank", "noopener,noreferrer");
    }
  };

  return (
    <main style={{ width: 320, padding: 16 }}>
      <div className="pp-brand" style={{ marginBottom: 12 }}>
        <BrandMark size={30} />
        <div>
          <h1>PostPilot</h1>
          <p className="pp-brand-sub">沐言 AI 独立自研多渠道工作台</p>
        </div>
      </div>

      <div className="pp-status-bar" style={{ marginBottom: 14 }}>
        <span className={`pp-badge ${state ? "pp-badge-ok" : "pp-badge-warn"}`}>
          {state ? `Ed25519 配方 v${state.envelope.version}` : "配方校验中"}
        </span>
        <span className={`pp-badge ${bridgeOnline ? "pp-badge-ok" : ""}`}>
          {bridgeOnline ? "本机双引擎 Bridge 在线" : "纯扩展模式"}
        </span>
      </div>

      <button type="button" className="pp-btn pp-btn-primary" style={{ width: "100%" }} onClick={openWorkbench}>
        打开母稿发布工作台
      </button>
    </main>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <PopupApp />
    </React.StrictMode>,
  );
}
