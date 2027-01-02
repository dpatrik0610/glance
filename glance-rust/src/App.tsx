import { Activity, lazy, Suspense, useEffect, useState } from "react";
import { CopyFeedback } from "./components/CopyFeedback";
import { Loader } from "./components/Loader";
import { PageSettingsContext, usePageSettings } from "./layout/PageSettings";
import { Page } from "./layout/Page";
import { QuickNavigation } from "./layout/QuickNavigation";
import { ShellNavigation } from "./layout/ShellNavigation";
import { Sidebar } from "./layout/Sidebar";
import { useMoney } from "./money/useMoney";
import { layoutKey } from "./terminal/layout";
import { pageAccess, type MonitorPage, type PageId, type MoneyTab } from "./layout/pages";
import { useExplorer } from "./terminal/useExplorer";
import { useUsageRecorder } from "./analysis/usageStore";
import { System } from "./system/System";
import { SettingsPage } from "./settings/SettingsPage";
import { useThemes } from "./themes/useThemes";
import { TimerProvider } from "./timer/TimerProvider";
import "./App.css";

const TodayPage = lazy(() => import("./today/TodayPage"));
const ConverterPage = lazy(() => import("./converter/ConverterPage"));
const ColorPage = lazy(() => import("./color/ColorPage"));
const ClipboardPage = lazy(() => import("./clipboard/ClipboardPage"));
const WeatherPage = lazy(() => import("./weather/WeatherPage"));
const BoardPage = lazy(() => import("./board/BoardPage"));
const CalendarPage = lazy(() => import("./calendar/CalendarPage"));
const MapsPage = lazy(() => import("./maps/MapsPage"));
const OvertonePage = lazy(() => import("./music/OvertonePage"));
const MusicPage = lazy(() => import("./music/MusicPage"));
const MoneyPage = lazy(() => import("./money/MoneyPage"));
const PortsPage = lazy(() => import("./ports/PortsPage"));
const JsonPage = lazy(() => import("./json/JsonPage"));
const ComparePage = lazy(() => import("./compare/ComparePage"));
const PasswordPage = lazy(() => import("./password/PasswordPage"));
const TimerPage = lazy(() => import("./timer/TimerPage"));
const Notes = lazy(() => import("./notes/Notes"));
const GitPage = lazy(() => import("./developer/GitPage"));
const DockerPage = lazy(() => import("./developer/DockerPage"));
const CloudflarePage = lazy(() => import("./developer/CloudflarePage"));
const ScriptsPage = lazy(() => import("./scripts/ScriptsPage"));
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
  useUsageRecorder(settings.enabled("system-history") || settings.enabled("analysis"));
  const { restorePage, restoreCli } = settings.preferences;
  const [page, setPage] = useState<PageId>(() => {
    if (!restorePage) return settings.home;
    try {
      return pageAccess(settings.preferences, localStorage.getItem("glance.lastPage")).home;
    } catch {
      return settings.home;
    }
  });
  useEffect(() => {
    try {
      if (restorePage) localStorage.setItem("glance.lastPage", page);
      else localStorage.removeItem("glance.lastPage");
    } catch {
      // Storage can be unavailable in the webview.
    }
  }, [page, restorePage]);
  useEffect(() => {
    if (!restoreCli) {
      try { localStorage.removeItem(layoutKey); } catch { /* Storage unavailable */ }
    }
  }, [restoreCli]);
  const [monitorPage, setMonitorPage] = useState<MonitorPage>(page === "disk" || page === "network" ? page : "system");
  const [settingsVisited, setSettingsVisited] = useState(page === "settings");
  const [scriptsVisited, setScriptsVisited] = useState(page === "scripts");
  const [jsonVisited, setJsonVisited] = useState(page === "json");
  const [cliVisited, setCliVisited] = useState(page === "cli");
  const [analysisVisited, setAnalysisVisited] = useState(page === "analysis");
  const [startupVisited, setStartupVisited] = useState(page === "startup");
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readSidebarPreference);
  const showSettings = page === "settings";
  const [cloudFocus, setCloudFocus] = useState<{ group: import("./developer/CloudflarePage").CloudGroup; revision: number }>({ group: "apps", revision: 0 });
  const [moneyTab, setMoneyTab] = useState<MoneyTab>("money-budget");
  const [calendarDay, setCalendarDay] = useState<Date>();
  const money = useMoney(page === "money" ||
    (page === "today" && (settings.enabled("money-budget") || settings.enabled("money-bills"))) || (showSettings && settings.enabled("money")));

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
    if (next !== "calendar") setCalendarDay(undefined);
    if (next === "settings") setSettingsVisited(true);
    else if (next === "cli") setCliVisited(true);
    else if (next === "analysis") setAnalysisVisited(true);
    else if (next === "startup") setStartupVisited(true);
    else if (next === "scripts") setScriptsVisited(true);
    else if (next === "json") setJsonVisited(true);
    else if (next === "system" || next === "network" || next === "disk") setMonitorPage(next);
  }

  const explorer = useExplorer(settings.enabled("cli"), () => {
    setNavigationOpen(false);
    select("cli");
  });

  const todayProps = {
    money, select,
    openCalendar(day: Date) { setCalendarDay(day); select("calendar"); },
    openMoney(tab: MoneyTab) { setMoneyTab(tab); select("money"); },
  };

  const navigation = {
    collapsed: sidebarCollapsed,
    toggleSidebar: () => setSidebarCollapsed(value => !value),
    openNavigation: () => setNavigationOpen(true),
  };
  return (
    <PageSettingsContext value={settings}>
      <TimerProvider onOpen={target => {
        setNavigationOpen(false);
        if (target === "bills") setMoneyTab("money-bills");
        if (target === "cloudflare" || target === "cloudflare-zones" || target === "cloudflare-storage") {
          const group = target === "cloudflare-zones" ? "zones" : target === "cloudflare-storage" ? "storage" : "apps";
          setCloudFocus(previous => ({ group, revision: previous.revision + 1 }));
        }
        const destination = target === "bills" ? "money"
          : target === "cloudflare-zones" || target === "cloudflare-storage" ? "cloudflare" : target;
        select(settings.available({ id: destination }) ? destination : "settings");
      }}>
        <ShellNavigation value={navigation}>
          <div className="shell" data-theme={themes.active.name}>
            <CopyFeedback />
            <Sidebar page={page} onSelect={select} collapsed={sidebarCollapsed} />
            <Activity mode={page === monitorPage ? "visible" : "hidden"}>
              <System page={monitorPage} visible={page === monitorPage} />
            </Activity>
            {settings.enabled("notes") && (
              <Suspense fallback={page === "notes" || page === "tasks" ? <PageLoader title={page === "tasks" ? "Tasks" : "Notes"} /> : null}>
                <Notes page={page} onOpen={() => select("notes")} renderPage={page === "board" ? ({ notes }, reveal) => (
                  <Suspense fallback={<PageLoader title="Board" />}><BoardPage stats={settings.enabled("system-live")} notes={notes} reveal={reveal} /></Suspense>
                ) : page === "calendar" ? ({ notes }, reveal) => (
                  <Suspense fallback={<PageLoader title="Calendar" />}><CalendarPage initialDay={calendarDay} notes={notes} reveal={reveal} /></Suspense>
                ) : page === "today" ? (store, reveal) => (
                  <Suspense fallback={<PageLoader title="Today" />}><TodayPage {...todayProps} store={store} reveal={reveal} /></Suspense>
                ) : undefined} />
              </Suspense>
            )}
            {page === "today" && !settings.enabled("notes") && (
              <Suspense fallback={<PageLoader title="Today" />}><TodayPage {...todayProps} /></Suspense>
            )}
            {page === "board" && !settings.enabled("notes") && (
              <Suspense fallback={<PageLoader title="Board" />}><BoardPage stats={settings.enabled("system-live")} notes={[]} /></Suspense>
            )}
            {page === "clipboard" && (
              <Suspense fallback={<PageLoader title="Clipboard" />}><ClipboardPage /></Suspense>
            )}
            {page === "timer" && (
              <Suspense fallback={<PageLoader title="Timer" />}><TimerPage /></Suspense>
            )}
            {page === "converter" && (
              <Suspense fallback={<PageLoader title="Converter" />}><ConverterPage /></Suspense>
            )}
            {page === "color" && (
              <Suspense fallback={<PageLoader title="Color" />}><ColorPage /></Suspense>
            )}
            {page === "compare" && (
              <Suspense fallback={<PageLoader title="Compare" />}><ComparePage /></Suspense>
            )}
            {page === "password" && (
              <Suspense fallback={<PageLoader title="Password" />}><PasswordPage /></Suspense>
            )}
            {page === "calendar" && !settings.enabled("notes") && (
              <Suspense fallback={<PageLoader title="Calendar" />}><CalendarPage initialDay={calendarDay} notes={[]} /></Suspense>
            )}
            {page === "maps" && (
              <Suspense fallback={<PageLoader title="Maps" />}><MapsPage covered={navigationOpen} /></Suspense>
            )}
            {page === "weather" && (
              <Suspense fallback={<PageLoader title="Weather" />}><WeatherPage /></Suspense>
            )}
            {page === "overtone" && (
              <Suspense fallback={<PageLoader title="Overtone" />}><OvertonePage /></Suspense>
            )}
            {page === "music" && (
              <Suspense fallback={<PageLoader title="Now Playing" />}><MusicPage /></Suspense>
            )}
            {page === "money" && (
              <Suspense fallback={<PageLoader title="Money" />}><MoneyPage money={money} tab={moneyTab} onSelect={setMoneyTab} /></Suspense>
            )}
            {page === "ports" && (
              <Suspense fallback={<PageLoader title="Ports" />}><PortsPage /></Suspense>
            )}
            {jsonVisited && settings.enabled("json") && (
              <Activity mode={page === "json" ? "visible" : "hidden"}>
                <Suspense fallback={<PageLoader title="JSON" />}><JsonPage /></Suspense>
              </Activity>
            )}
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
              <Activity mode={showSettings ? "visible" : "hidden"}><SettingsPage money={money} {...themes} /></Activity>
            )}
            {navigationOpen && <QuickNavigation onSelect={select} onDismiss={() => setNavigationOpen(false)} />}
            {page === "git" && <Suspense fallback={<PageLoader title="Git" />}>
              <GitPage openTerminal={explorer.open} />
            </Suspense>}
            {page === "docker" && <Suspense fallback={<PageLoader title="Docker" />}>
              <DockerPage openTerminal={explorer.open} />
            </Suspense>}
            {page === "cloudflare" && <Suspense fallback={<PageLoader title="Cloudflare" />}>
              <CloudflarePage focus={cloudFocus} />
            </Suspense>}
            {scriptsVisited && settings.enabled("scripts") && (
              <Activity mode={page === "scripts" ? "visible" : "hidden"}>
                <Suspense fallback={<PageLoader title="Scripts" />}>
                  <ScriptsPage openTerminal={settings.enabled("cli") ? explorer.open : undefined} />
                </Suspense>
              </Activity>
            )}
            {cliVisited && settings.enabled("cli") && (
              <Suspense fallback={<PageLoader title="CLI" hidden={page !== "cli"} />}>
                <CliPage explorer={explorer} visible={page === "cli"} theme={themes.active.colors} />
              </Suspense>
            )}
          </div>
        </ShellNavigation>
      </TimerProvider>
    </PageSettingsContext>
  );
}

function PageLoader({ title, hidden }: { title: string; hidden?: boolean }) {
  return <Page title={title} hidden={hidden}><div className="page-loading"><Loader label={`Loading ${title}…`} /></div></Page>;
}
