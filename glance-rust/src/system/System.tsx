import { usePages } from "../layout/PageSettings";
import { Activity, lazy, Suspense, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { Loader } from "../components/Loader";
import { Page, TabPanel } from "../layout/Page";
import { systemTabs, type MonitorPage } from "../layout/pages";
import { History, type HistoryRange } from "./History";
import type { HistoryMetric } from "./usageHistory";
import { Overview } from "./Overview";
import { Processes } from "./Processes";
import { useSystem } from "./useSystem";

const NetworkPage = lazy(() => import("../network/NetworkPage"));
const DiskPage = lazy(() => import("../disk/DiskPage"));

function uptime(seconds: number) {
  return Math.floor(seconds / 3600) + " h " + Math.floor(seconds / 60) % 60 + " min";
}

export function System({ page, visible }: { page: MonitorPage; visible: boolean }) {
  const { enabled } = usePages();
  const tabs = systemTabs.filter(tab => enabled(tab.id));
  const [preferred, setTab] = useState<typeof systemTabs[number]["id"]>("system-live");
  const tab = tabs.find(tab => tab.id === preferred)?.id ?? tabs[0]?.id;
  const [range, setRange] = useState<HistoryRange>("24h");
  const [target, setTarget] = useState<HistoryMetric>();
  const [networkVisited, setNetworkVisited] = useState(page === "network");
  if (page === "network" && !networkVisited) setNetworkVisited(true);
  const [diskVisited, setDiskVisited] = useState(page === "disk");
  if (page === "disk" && !diskVisited) setDiskVisited(true);
  const showLive = visible && page === "system" && tab === "system-live";
  const { history, failed, windowVisible, current: latest } = useSystem(showLive, enabled("system-history") || enabled("analysis"));
  const current = failed ? undefined : latest;
  const desktop = isTauri();
  const connecting = desktop && !failed && !current;
  const status = !desktop ? "Open the desktop app for live readings"
    : failed ? "Readings unavailable" : null;

  const toolbar = (
    <div className="monitor-toolbar">
      {status && <span className="status" role="status">{status}</span>}
      {connecting && <Loader label="Connecting…" />}
      {current && <span className="details">Uptime {uptime(current.uptimeSeconds)}</span>}
    </div>
  );

  return (
    <Activity mode={visible ? "visible" : "hidden"}>
      <Activity mode={page === "system" ? "visible" : "hidden"}>
        <Page title="System" tabs={tabs} selected={tab} onSelect={next => { setTarget(undefined); setTab(next); }}>
          {toolbar}
          <TabPanel id="system-live" active={tab === "system-live"}>
            {showLive && <Overview snapshot={current} history={history} onHistory={!enabled("system-history") ? undefined : metric => {
              setTarget(metric);
              setTab("system-history");
            }} />}
            <Processes groups={showLive ? current?.processes : undefined} />
          </TabPanel>
          <TabPanel id="system-history" active={tab === "system-history"}>
            {page === "system" && tab === "system-history" && <History live={history} target={target} range={range}
              onRange={next => { setTarget(undefined); setRange(next); }} />}
          </TabPanel>
        </Page>
      </Activity>
      {page === "network" && desktop && !windowVisible && <Page title="Network">{toolbar}</Page>}
      {networkVisited && enabled("network") && <Activity mode={page === "network" && (windowVisible || !desktop) ? "visible" : "hidden"}>
        <Page title="Network">
          <Suspense fallback={<Loader label="Loading Network…" />}>
            <NetworkPage adapters={page === "network" ? current?.adapters : undefined} />
          </Suspense>
        </Page>
      </Activity>}
      {diskVisited && enabled("disk") && <Activity mode={page === "disk" ? "visible" : "hidden"}>
        <Suspense fallback={<Page title="Disk"><Loader label="Loading Disk…" /></Page>}>
          <DiskPage snapshot={current} connecting={connecting} />
        </Suspense>
      </Activity>}
    </Activity>
  );
}
