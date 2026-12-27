import { Activity, lazy, Suspense, useEffect, useState } from "react";
import { Loader } from "./components/Loader";
import { Page } from "./layout/Page";
import { QuickNavigation } from "./layout/QuickNavigation";
import { Sidebar } from "./layout/Sidebar";
import type { MonitorPage, PageId } from "./layout/pages";
import { System } from "./system/System";
import { Appearance } from "./themes/Appearance";
import { useThemes } from "./themes/useThemes";
import "./App.css";

const CliPage = lazy(() => import("./terminal/CliPage"));

export default function App() {
  const themes = useThemes();
  const [page, setPage] = useState<PageId>("system");
  const [monitorPage, setMonitorPage] = useState<MonitorPage>("system");
  const [settingsVisited, setSettingsVisited] = useState(false);
  const [cliVisited, setCliVisited] = useState(false);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const showSettings = page === "settings";

  useEffect(() => {
    function openNavigation(event: KeyboardEvent) {
      if (!event.ctrlKey || event.altKey || event.shiftKey || event.metaKey || event.isComposing
        || event.key.toLowerCase() !== "k" || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      event.stopPropagation();
      setNavigationOpen(true);
    }

    window.addEventListener("keydown", openNavigation, { capture: true });
    return () => window.removeEventListener("keydown", openNavigation, { capture: true });
  }, []);

  function select(next: PageId) {
    setPage(next);
    if (next === "settings") setSettingsVisited(true);
    else if (next === "cli") setCliVisited(true);
    else setMonitorPage(next);
  }

  return (
    <div className="shell">
      <Sidebar page={page} onSelect={select} onSearch={() => setNavigationOpen(true)} />
      <Activity mode={page === monitorPage ? "visible" : "hidden"}><System page={monitorPage} /></Activity>
      {settingsVisited && (
        <Activity mode={showSettings ? "visible" : "hidden"}><Appearance {...themes} /></Activity>
      )}
      {navigationOpen && <QuickNavigation onSelect={select} onDismiss={() => setNavigationOpen(false)} />}
      {cliVisited && (
        <Suspense fallback={
          <Page title="CLI" hidden={page !== "cli"}>
            <div className="page-loading"><Loader label="Loading terminal…" /></div>
          </Page>
        }>
          <CliPage visible={page === "cli"} theme={themes.active.colors} />
        </Suspense>
      )}
    </div>
  );
}
