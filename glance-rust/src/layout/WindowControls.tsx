import { useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Icon } from "../Icon";
import { GlanceIcon } from "../components/GlanceMark";

export function WindowControls() {
  const desktop = isTauri();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!desktop) return;
    const window = getCurrentWindow();
    let disposed = false;

    async function update() {
      const current = await window.isMaximized();
      if (!disposed) setMaximized(current);
    }

    const listener = window.onResized(() => { void update().catch(console.error); });
    void listener.then(() => disposed ? undefined : update()).catch(console.error);
    return () => {
      disposed = true;
      void listener.then(stop => stop()).catch(console.error);
    };
  }, [desktop]);

  if (!desktop) return null;
  const window = getCurrentWindow();
  const sizeLabel = maximized ? "Restore window" : "Maximize window";

  return (
    <div className="window-controls" role="group" aria-label="Window controls">
      <button type="button" aria-label="Minimize window" title="Minimize window"
        onClick={() => { void window.minimize().catch(console.error); }}>
        <Icon name="minimize" />
      </button>
      <button type="button" aria-label={sizeLabel} title={sizeLabel}
        onClick={() => { void window.toggleMaximize().catch(console.error); }}>
        <Icon name={maximized ? "restore" : "maximize"} />
      </button>
      <button type="button" className="window-close" aria-label="Close window" title="Close window"
        onClick={() => { void window.close().catch(console.error); }}>
        <GlanceIcon name="close" />
      </button>
    </div>
  );
}
