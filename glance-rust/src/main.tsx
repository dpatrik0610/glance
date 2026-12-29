import React from "react";
import ReactDOM from "react-dom/client";
import { GeneralProvider } from "./settings/GeneralSettings";
import App from "./App";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <GeneralProvider><App /></GeneralProvider>
  </React.StrictMode>,
);
