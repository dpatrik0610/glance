import { Loader } from "../components/Loader";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { Page } from "../layout/Page";
import { usePages } from "../layout/PageSettings";
import type { OpenTerminal } from "../terminal/useExplorer";
import { Filters, Refresh, Search, useResource } from "./shared";

interface Container {
  ID: string; Names: string; State: string; Status: string; Image: string; Ports: string;
}

export default function DockerPage({ openTerminal }: { openTerminal: OpenTerminal }) {
  const cli = usePages().enabled("cli");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("All");
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState("");
  const [issue, setIssue] = useState("");
  const { data, error } = useResource(String(revision), () => invoke<Container[]>("docker", { action: "list" }));
  const items = data?.filter(c => (filter === "All" || (c.State === "running") === (filter === "Running"))
    && [c.Names, c.Image, c.Ports].join(" ").toLowerCase().includes(query.trim().toLowerCase()));

  async function act(action: string, id?: string) {
    setIssue("");
    setBusy(id || action);
    try {
      await invoke("docker", { action, id });
      if (id) setRevision(n => n + 1);
      else setIssue("Refresh once Docker Desktop has started.");
    } catch (e) { setIssue(String(e)); }
    finally { setBusy(""); }
  }

  function terminal(c: Container, logs: boolean) {
    if (!/^[a-f0-9]{64}$/i.test(c.ID)) return setIssue("Invalid container ID.");
    openTerminal({ directory: "", name: c.Names + (logs ? " logs" : ""),
      command: logs ? "docker logs -f --tail 200 " + c.ID :
        "docker exec -it " + c.ID + " sh -c 'command -v bash >/dev/null && exec bash || exec sh'" });
  }

  return <Page title="Docker"><div className="dev-page">
    <div className="dev-line">
      <Search value={query} change={setQuery} label="Find name, image or port" />
      <Filters selected={filter} select={setFilter} options={["All", "Running", "Inactive"]} />
      <span className="dev-push" />
      <Refresh busy={!!busy || (!data && !error)} refresh={() => { setIssue(""); setRevision(n => n + 1); }} />
    </div>
    {error && <div className="dev-line"><p role="alert">{error}</p>
      <button className="action" disabled={!!busy} onClick={() => act("desktop")}>Start Docker Desktop</button>
    </div>}
    {issue && <p role="status">{issue}</p>}
    {items?.length === 0 && <p>{data?.length ? "No containers match." : "No containers in the current Docker context."}</p>}
    {items?.map(c => {
      const running = c.State === "running";
      return <div key={c.ID} className="dev-line dev-item">
        <div><h2>{c.Names}</h2><small>{c.Image}</small></div>
        <div><span className={running ? "dev-ok" : ""}>{busy === c.ID ? <Loader label="Updating…" /> : c.Status}</span>
          {c.Ports && <small>{c.Ports}</small>}</div>
        <div className="dev-line dev-push">
          {cli && <>
            <button onClick={() => terminal(c, true)}>Logs</button>
            <button disabled={!running} onClick={() => terminal(c, false)}>Shell</button>
          </>}
          <button disabled={!!busy} onClick={() => act("restart", c.ID)}>Restart</button>
          <button className="action" disabled={!!busy} onClick={() => act(running ? "stop" : "start", c.ID)}>
            {running ? "Stop" : "Start"}</button>
        </div>
      </div>;
    })}
  </div></Page>;
}
