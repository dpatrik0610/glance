import { GlanceMark } from "../components/GlanceMark";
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
    <div className="settings-updates">
      <button className="action" disabled>Check for updates</button>
      <small>Coming soon</small>
    </div>
  </section>;
}
