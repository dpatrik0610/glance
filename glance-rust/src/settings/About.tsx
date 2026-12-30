import { GlanceMark } from "../components/GlanceMark";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Dialog } from "../components/Dialog";
import { Loader } from "../components/Loader";
import { Open } from "../developer/shared";
import { version } from "../../src-tauri/tauri.conf.json";

export function About() {
  return <section className="settings-about" id="settings-about" tabIndex={-1} aria-label="About Glance">
    <GlanceMark />
    <div>
      <h2>Glance</h2>
      <p>Version {version}{import.meta.env.DEV && ", built from source"}</p>
      <div className="settings-credit">
        Developed by dpatr · <Open label="GitHub" target="https://github.com/dpatrik0610" />
        · <Open label="dobospatrik.com" target="https://dobospatrik.com" />
      </div>
    </div>
    <Updates />
  </section>;
}

function Updates() {
  const [dev, setDev] = useState(import.meta.env.DEV);
  const [available, setAvailable] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [confirm, setConfirm] = useState(false);

  useEffect(() => {
    let active = true;
    invoke<[boolean, string | null]>("update_status").then(([development, next]) => {
      if (active) {
        setDev(development);
        setAvailable(next);
      }
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  async function run(install: boolean) {
    setConfirm(false);
    setMessage("");
    setBusy(install ? "Downloading update" : "Checking for updates");
    try {
      if (install) {
        await invoke("install_update", { version: available });
      } else {
        const next = await invoke<string | null>("check_update");
        setAvailable(next);
        if (!next) setMessage("You're up to date");
      }
    } catch (error) {
      setAvailable(null);
      setMessage(String(error));
    } finally {
      setBusy("");
    }
  }

  return <div className="settings-updates" aria-live="polite">
    {dev ? <small>Development build · Updates off</small>
      : busy ? <Loader label={busy} />
      : <button className="action" onClick={() => available ? setConfirm(true) : void run(false)}>
          {available ? `Install ${available}` : "Check for updates"}
        </button>}
    {message && <small>{message}</small>}
    {confirm && <Dialog label="Glance update" title={`Install version ${available}?`}
      action="Install and restart" onConfirm={() => void run(true)} onClose={() => setConfirm(false)}>
      Save your work first. Glance will close active terminals and restart after installation.
    </Dialog>}
  </div>;
}
