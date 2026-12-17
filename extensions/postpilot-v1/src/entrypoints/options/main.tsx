import React from "react";
import { createRoot } from "react-dom/client";
import "./tokens.css";
import { Workbench } from "./Workbench";

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <Workbench />
    </React.StrictMode>,
  );
}
