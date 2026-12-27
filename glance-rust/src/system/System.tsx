import { Activity, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { Loader } from "../components/Loader";
import { Icon } from "../Icon";
import { Page, TabPanel, type PageTab } from "../layout/Page";
import type { MonitorPage } from "../layout/pages";
import { Disks, Network } from "./Devices";
import { Overview } from "./Overview";
import { Processes } from "./Processes";
import { useSystem } from "./useSystem";

const systemTabs = [
  { id: "system-live", label: "Live", icon: "monitor" },
  { id: "system-processes", label: "Processes", icon: "processes" },
] as const satisfies readonly PageTab<string>[];

function uptime(seconds: number) {
  return Math.floor(seconds / 3600) + " h " + Math.floor(seconds / 60) % 60 + " min";
}

export function System({ page }: { page: MonitorPage }) {
  const [tab, setTab] = useState<typeof systemTabs[number]["id"]>("system-live");
  const [paused, setPaused] = useState(false);
  const { history, failed, current: latest } = useSystem(paused);
  const current = failed ? undefined : latest;
  const desktop = isTauri();
  const connecting = desktop && !failed && !paused && !current;
  const status = !desktop ? "Open the desktop app for live readings"
    : failed ? "Readings unavailable" : paused ? "Paused" : null;

  const toolbar = (
    <div className="monitor-toolbar">
      {status && <span className="status" role="status">{status}</span>}
      {connecting && <Loader label="Connecting…" />}
      {current && <span className="details">Uptime {uptime(current.uptimeSeconds)}</span>}
      {desktop && <button className="action" onClick={() => setPaused(value => !value)}>
        <Icon name={paused ? "resume" : "pause"} />{paused ? "Resume" : "Pause"}
      </button>}
    </div>
  );

  return (
    <>
      <Activity mode={page === "system" ? "visible" : "hidden"}>
        <Page title="System" tabs={systemTabs} selected={tab} onSelect={setTab}>
          {toolbar}
          <TabPanel id="system-live" active={tab === "system-live"}>
            {page === "system" && tab === "system-live" && <Overview snapshot={current} history={history} />}
            <Processes groups={tab === "system-live" ? current?.processes : undefined} preview />
          </TabPanel>
          <TabPanel id="system-processes" active={tab === "system-processes"}>
            <Processes groups={tab === "system-processes" ? current?.processes : undefined} />
          </TabPanel>
        </Page>
      </Activity>
      {page !== "system" && <Page key={page} title={page === "network" ? "Network" : "Disk"}>
        {toolbar}
        {page === "network" ? <Network adapters={current?.adapters} /> : <Disks snapshot={current} />}
      </Page>}
    </>
  );
}
