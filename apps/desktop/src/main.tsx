import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { TabDragGhost } from "./components/TabDragGhost";
import "./styles.css";

const isDragGhost = new URLSearchParams(window.location.search).has("dragGhost");
if (isDragGhost) {
  document.documentElement.classList.add("drag-ghost-window");
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isDragGhost ? <TabDragGhost /> : <App />}
  </React.StrictMode>
);
