import { Activity, lazy, memo, Suspense, useCallback, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Icon } from "../Icon";
import { Loader } from "../components/Loader";
import { Page, TabPanel, type PageTab } from "../layout/Page";
import { UsageMeter } from "../system/Devices";
import { bytes } from "../system/format";
import type { Snapshot } from "../system/useSystem";
import { CleanTab } from "./CleanTab";
import "./disk.css";

const ScanTab = lazy(() => import("./ScanTab").then(module => ({ default: memo(module.ScanTab) })));
const Cleanup = memo(CleanTab);
const scanPathKey = "glance.diskScanPath";
const tabs = [
  { id: "disk-clean", label: "Clean", icon: "clean" },
  { id: "disk-scan", label: "Scan", icon: "search" },
] as const satisfies readonly PageTab<string>[];

function storedPath() {
  try {
    return localStorage.getItem(scanPathKey) ?? "";
  } catch {
    return "";
  }
}

function DriveCards({ snapshot, connecting, busy, selected, onScan }: {
  snapshot?: Snapshot;
  connecting: boolean;
  busy: boolean;
  selected?: string;
  onScan: (path: string) => void;
}) {
  const { volumes, performance } = snapshot ?? {};
  return (
    <section className="disk-drives" aria-labelledby="disk-drives-heading">
      <header className="disk-drives-header">
        <h2 id="disk-drives-heading">Drives</h2>
        {performance && <p className="disk-rates details">
          <span>Read {bytes(performance.diskReadBytesPerSecond, true)}</span>
          <span>Write {bytes(performance.diskWriteBytesPerSecond, true)}</span>
        </p>}
      </header>
      {volumes?.length ? <ul className="disk-drive-list">
        {volumes.map(({ drive, totalBytes, freeBytes }) => (
          <li className="panel disk-drive" key={drive} data-selected={drive + "\\" === selected?.toUpperCase()}>
            <header>
              <h3><Icon name="disk" />{drive}</h3>
              <button type="button" disabled={busy} onClick={() => onScan(drive + "\\")}
                aria-label={`Scan drive ${drive}`}><Icon name="search" />Scan</button>
            </header>
            <UsageMeter used={totalBytes - freeBytes} total={totalBytes} />
            <p className="details">{bytes(freeBytes)} free of {bytes(totalBytes)}</p>
          </li>
        ))}
      </ul> : connecting ? <Loader label="Reading drive capacity…" />
        : <p className="details">{volumes ? "No local drives found" : "Drive capacity unavailable"}</p>}
    </section>
  );
}

export default function DiskPage({ snapshot, connecting }: { snapshot?: Snapshot; connecting: boolean }) {
  const [tab, setTab] = useState<typeof tabs[number]["id"]>("disk-clean");
  const [scanVisited, setScanVisited] = useState(false);
  const [path, setPath] = useState(storedPath);
  const [busy, setBusy] = useState(false);
  const [changingPath, setChangingPath] = useState(false);
  const [pathError, setPathError] = useState("");
  const volume = snapshot?.volumes?.find(volume => path.slice(0, 2).toUpperCase() === volume.drive.toUpperCase());

  function select(next: typeof tab) {
    if (next === "disk-scan") setScanVisited(true);
    setTab(next);
  }

  const pick = useCallback(async (next: string) => {
    if (path === next || changingPath) return;
    setPathError("");
    try {
      if (path && isTauri()) {
        setChangingPath(true);
        await invoke("disk_scan_clear");
      }
      setPath(next);
      try {
        localStorage.setItem(scanPathKey, next);
      } catch {
        // The selected location is still available in this window.
      }
    } catch (reason) {
      setPathError(String(reason));
    } finally {
      setChangingPath(false);
    }
  }, [path, changingPath]);

  return (
    <Page title="Disk" tabs={tabs} selected={tab} onSelect={select}>
      <DriveCards snapshot={snapshot} connecting={connecting} busy={busy || changingPath}
        selected={tab === "disk-scan" ? path : undefined} onScan={drive => {
        void pick(drive);
        select("disk-scan");
      }} />
      <TabPanel id="disk-clean" active={tab === "disk-clean"}><Cleanup /></TabPanel>
      <TabPanel id="disk-scan" active={tab === "disk-scan"}>
        {pathError && <p className="danger" role="alert">{pathError}</p>}
        {scanVisited && <Suspense fallback={<Loader label="Loading Scan…" />}>
          {changingPath && <Loader label="Changing scan location…" />}
          <Activity mode={changingPath ? "hidden" : "visible"}>
            <ScanTab key={path} path={path} onPick={pick} onBusyChange={setBusy}
              capacity={volume?.totalBytes} free={volume?.freeBytes} />
          </Activity>
        </Suspense>}
      </TabPanel>
    </Page>
  );
}
