import { invoke } from "@tauri-apps/api/core";
import { useLayoutEffect, useRef, useState } from "react";
import { Loader } from "../components/Loader";
import { Page } from "../layout/Page";
import "./maps.css";

// Keep teardown ordered with WebView2 creation, even across rapid page switches.
let pending = Promise.resolve();

export default function MapsPage({ covered }: { covered: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [retry, setRetry] = useState(0);

  useLayoutEffect(() => {
    const element = host.current!;
    let disposed = false;
    let queued = false;
    function update() {
      if (queued || disposed) return;
      queued = true;
      pending = pending.then(async () => {
        queued = false;
        if (disposed) return;
        const rect = element.getBoundingClientRect();
        const pixels = (value: number) => Math.max(0, Math.round(value * window.devicePixelRatio));
        const bounds = {
          x: pixels(rect.left), y: pixels(rect.top),
          width: pixels(rect.width), height: pixels(rect.height),
        };
        const hidden = covered || document.hidden || !bounds.width || !bounds.height;
        await invoke("map_layout", { bounds, hidden });
        if (!disposed && !hidden) {
          setReady(true);
          setError("");
        }
      }).catch(reason => { if (!disposed) setError(String(reason)); });
    }

    const observer = new ResizeObserver(update);
    observer.observe(element);
    window.addEventListener("resize", update);
    document.addEventListener("visibilitychange", update);
    update();
    return () => {
      disposed = true;
      observer.disconnect();
      window.removeEventListener("resize", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [covered, retry]);

  useLayoutEffect(() => () => {
    pending = pending.then(() => invoke<void>("map_layout", { bounds: null, hidden: true })).catch(console.error);
  }, []);

  return <Page title="Maps">
    <div ref={host} className="maps-host">
      {error ? <div role="alert">
        <p>Could not load Google Maps. {error}</p>
        <button className="action" onClick={() => setRetry(value => value + 1)}>Retry</button>
      </div> : !ready && !covered && <Loader label="Loading Google Maps…" />}
    </div>
  </Page>;
}
