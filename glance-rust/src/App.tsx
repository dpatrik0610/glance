import { Activity, lazy, Suspense, useEffect, useState } from "react";
import { Loader } from "./components/Loader";
import { PageSettingsContext, usePageSettings } from "./layout/PageSettings";
import { Page } from "./layout/Page";
import { QuickNavigation } from "./layout/QuickNavigation";
import { ShellNavigation } from "./layout/ShellNavigation";
import { Sidebar } from "./layout/Sidebar";
import type { MonitorPage, PageId } from "./layout/pages";
import { useExplorer } from "./terminal/useExplorer";
import { System } from "./system/System";
import { SettingsPage } from "./settings/SettingsPage";
import { useThemes } from "./themes/useThemes";
import "./App.css";

const CliPage = lazy(() => import("./terminal/CliPage"));
const AnalysisPage = lazy(() => import("./analysis/AnalysisPage"));
const StartupPage = lazy(() => import("./startup/StartupPage"));
const sidebarStorageKey = "glance.sidebarCollapsed";

function readSidebarPreference() {
  try {
    return localStorage.getItem(sidebarStorageKey) === "true";
  } catch {
    return false;
  }
}

export default function App() {
  const themes = useThemes();
  const settings = usePageSettings();
  const [page, setPage] = useState<PageId>(settings.home);
  const [monitorPage, setMonitorPage] = useState<MonitorPage>(page === "disk" || page === "network" ? page : "system");
  const [settingsVisited, setSettingsVisited] = useState(page === "settings");
  const [cliVisited, setCliVisited] = useState(page === "cli");
  const [analysisVisited, setAnalysisVisited] = useState(page === "analysis");
  const [startupVisited, setStartupVisited] = useState(page === "startup");
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readSidebarPreference);
  const showSettings = page === "settings";

  useEffect(() => {
    try {
      localStorage.setItem(sidebarStorageKey, String(sidebarCollapsed));
    } catch {
      // The current window can still change its sidebar when browser storage is unavailable.
    }
  }, [sidebarCollapsed]);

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
    else if (next === "analysis") setAnalysisVisited(true);
    else if (next === "startup") setStartupVisited(true);
    else setMonitorPage(next);
  }

  const explorer = useExplorer(settings.enabled("cli"), () => {
    setNavigationOpen(false);
    select("cli");
  });

  const navigation = {
    collapsed: sidebarCollapsed,
    toggleSidebar: () => setSidebarCollapsed(value => !value),
    openNavigation: () => setNavigationOpen(true),
  };
  return (
    <PageSettingsContext value={settings}>
      <ShellNavigation value={navigation}>
        <div className="shell" data-theme={themes.active.name}>
          <Sidebar page={page} onSelect={select} collapsed={sidebarCollapsed} />
          <Activity mode={page === monitorPage || page === "analysis" ? "visible" : "hidden"}>
            <System page={monitorPage} visible={page === monitorPage} />
          </Activity>
          {analysisVisited && settings.enabled("analysis") && (
            <Activity mode={page === "analysis" ? "visible" : "hidden"}>
              <Suspense fallback={<PageLoader title="Analysis" />}><AnalysisPage /></Suspense>
            </Activity>
          )}
          {startupVisited && settings.enabled("startup") && (
            <Activity mode={page === "startup" ? "visible" : "hidden"}>
              <Suspense fallback={<PageLoader title="Startup" />}><StartupPage /></Suspense>
            </Activity>
          )}
          {settingsVisited && (
            <Activity mode={showSettings ? "visible" : "hidden"}><SettingsPage {...themes} /></Activity>
          )}
          {navigationOpen && <QuickNavigation onSelect={select} onDismiss={() => setNavigationOpen(false)} />}
          {cliVisited && settings.enabled("cli") && (
            <Suspense fallback={<PageLoader title="CLI" hidden={page !== "cli"} />}>
              <CliPage explorer={explorer} visible={page === "cli"} theme={themes.active.colors} />
            </Suspense>
          )}
        </div>
      </ShellNavigation>
    </PageSettingsContext>
  );
}

function PageLoader({ title, hidden }: { title: string; hidden?: boolean }) {
  return <Page title={title} hidden={hidden}><div className="page-loading"><Loader label={`Loading ${title}…`} /></div></Page>;
}
