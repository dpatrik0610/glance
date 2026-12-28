import { Activity, lazy, Suspense, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { Loader } from "../components/Loader";
import { Page, TabPanel, type PageTab } from "../layout/Page";
import type { MonitorPage } from "../layout/pages";
import { Network } from "./Devices";
import { History } from "./History";
import { Overview } from "./Overview";
import { Processes } from "./Processes";
import { useSystem } from "./useSystem";

const DiskPage = lazy(() => import("../disk/DiskPage"));

const systemTabs = [
  { id: "system-live", label: "Live", icon: "monitor" },
  { id: "system-history", label: "History", icon: "history" },
] as const satisfies readonly PageTab<string>[];

function uptime(seconds: number) {
  return Math.floor(seconds / 3600) + " h " + Math.floor(seconds / 60) % 60 + " min";
}

export function System({ page, visible }: { page: MonitorPage; visible: boolean }) {
  const [tab, setTab] = useState<typeof systemTabs[number]["id"]>("system-live");
  const [diskVisited, setDiskVisited] = useState(page === "disk");
  if (page === "disk" && !diskVisited) setDiskVisited(true);
  const showLive = visible && page === "system" && tab === "system-live";
  const { history, failed, current: latest } = useSystem(showLive);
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
        <Page title="System" tabs={systemTabs} selected={tab} onSelect={setTab}>
          {toolbar}
          <TabPanel id="system-live" active={tab === "system-live"}>
            {showLive && <Overview snapshot={current} history={history} />}
            <Processes groups={showLive ? current?.processes : undefined} />
          </TabPanel>
          <TabPanel id="system-history" active={tab === "system-history"}>
            {page === "system" && tab === "system-history" && <History samples={history} />}
          </TabPanel>
        </Page>
      </Activity>
      {page === "network" && <Page title="Network">
        {toolbar}
        <Network adapters={current?.adapters} />
      </Page>}
      {diskVisited && <Activity mode={page === "disk" ? "visible" : "hidden"}>
        <Suspense fallback={<Page title="Disk"><Loader label="Loading Disk…" /></Page>}>
          <DiskPage snapshot={current} connecting={connecting} />
        </Suspense>
      </Activity>}
    </Activity>
  );
}
