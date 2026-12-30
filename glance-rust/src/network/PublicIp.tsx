import { Loader } from "../components/Loader";
import { copyText } from "../components/CopyFeedback";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { memo, useEffect, useRef, useState } from "react";
import { Icon } from "../Icon";

export const PublicIp = memo(function PublicIp({ network }: { network: string }) {
  const [result, setResult] = useState<{ ip: string; where: string } | null>();
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const cache = useRef({ network: "", until: 0 });
  useEffect(() => {
    if (!isTauri() || !network) return;
    let active = true;
    let timer: number;
    async function lookup() {
      setLoading(true);
      const next = await invoke<{ ip: string; where: string }>("network_public_ip").catch(() => null);
      if (!active) return;
      const delay = next ? 600_000 : 60_000;
      cache.current = { network, until: Date.now() + delay };
      setLoading(false);
      setResult(next);
      timer = window.setTimeout(lookup, delay);
    }
    const delay = cache.current.network === network ? cache.current.until - Date.now() : 0;
    setLoading(false);
    timer = window.setTimeout(lookup, Math.max(0, delay));
    return () => { active = false; window.clearTimeout(timer); };
  }, [network, refresh]);

  const location = loading ? "Looking up…" : result === null ? "Couldn’t reach ipinfo.io" : result?.where;
  return (
    <footer className="network-ip">
      <span className="details">Public IP</span>
      {result ? <button className="network-copy" title={"Copy " + result.ip} onClick={() => copyText(result.ip)}>
        <span>{result.ip}</span><Icon name="copy" />
      </button> : <span>{result === null ? "offline" : "…"}</span>}
      <button title="Look up again" aria-label="Look up public IP again" disabled={loading || !network}
        onClick={() => { cache.current.until = 0; setRefresh(n => n + 1); }}><Icon name="refresh" /></button>
      <p className="details" title={location}>{loading ? <Loader label="Looking up…" /> : location}</p>
    </footer>
  );
});
