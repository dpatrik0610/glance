import React from "react";
import ReactDOM from "react-dom/client";
import { GeneralProvider } from "./settings/GeneralSettings";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "@tauri-apps/api/core";
import App from "./App";
import { WatchProvider } from "./timer/Watch";

document.addEventListener("contextmenu", event => event.preventDefault());
document.addEventListener("drop", event => {
  if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
});

const label = isTauri() ? getCurrentWindow().label : "main";
const TimerAlerts = React.lazy(() => import("./timer/TimerAlerts"));
const Island = React.lazy(() => import("./island/Island"));
const Capture = React.lazy(() => import("./notes/Capture"));
const Sticky = React.lazy(() => import("./notes/Sticky"));

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {label === "island" || label === "lyrics" ? <React.Suspense><Island detached={label === "lyrics"} /></React.Suspense> :
      label.startsWith("timer-alert-") ? <React.Suspense><TimerAlerts /></React.Suspense> :
      label === "capture" ? <React.Suspense><Capture /></React.Suspense> :
      label.startsWith("sticky-") ? <React.Suspense><Sticky /></React.Suspense> : (
      <GeneralProvider><WatchProvider><App /></WatchProvider></GeneralProvider>
    )}
  </React.StrictMode>,
);
