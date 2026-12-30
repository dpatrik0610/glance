import { Loader } from "../components/Loader";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { Icon } from "../Icon";
import { copyText } from "../components/CopyFeedback";
import { Page } from "../layout/Page";
import { usePages } from "../layout/PageSettings";
import { loadFolders, restoreFolders } from "../terminal/folders";
import type { OpenTerminal } from "../terminal/useExplorer";
import { Filters, Open, Refresh, Search, useResource } from "./shared";

interface Repo {
  path: string; name: string; branch: string; upstream: string; ahead: number; behind: number;
  changes: number; date: number; subject: string; error: string | null;
}
interface Details { web: string | null; files: string[]; commits: [string, string, string, string][] }
const storage = "glance.git.roots";
const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

function Sync({ repo }: { repo: Repo }) {
  return <span title={repo.upstream || "No upstream"} className={repo.ahead || repo.behind ? "dev-warn" : ""}>
    {!repo.upstream ? "Local" : !repo.ahead && !repo.behind ? "In sync" :
      [repo.ahead && "↑" + repo.ahead, repo.behind && "↓" + repo.behind].filter(Boolean).join(" ")}
  </span>;
}

function Repository({ repo, openTerminal }: { repo: Repo; openTerminal: OpenTerminal }) {
  const cli = usePages().enabled("cli");
  const { data, error } = useResource(repo.path, () => invoke<Details>("git_details", { path: repo.path }), 120);
  return <section className="dev-detail">
    <h2>{repo.name}</h2>
    <p className="dev-path">{repo.path}</p>
    <div className="dev-line">
      {cli && <button className="action" onClick={() => openTerminal({ directory: repo.path, name: repo.name })}>
        <Icon name="terminal" />Terminal</button>}
      <Open target={repo.path} label="Explorer" />
      {data?.web && <Open target={data.web} label="Origin" />}
    </div>
    {error && <p role="alert">{error}</p>}
    {!data && !error && <p><Loader label="Reading history…" /></p>}
    {data && <>
      <div className="dev-line git-branch">
        <Icon name="git" /><strong>{repo.branch}</strong><Sync repo={repo} />
        {repo.upstream && <small>{repo.upstream}</small>}
      </div>
      <h3>{repo.changes ? "Changes · " + repo.changes : "Working tree clean"}</h3>
      <div className="git-files">
        {data.files.map(line => <button key={line} title={"Copy path · " + line.slice(3)}
          onClick={() => copyText(line.slice(3))}>
          <code className={line.slice(0, 2).includes("D") ? "danger" : "dev-warn"}>{line.slice(0, 2)}</code>
          <span>{line.slice(3)}</span>
        </button>)}
        {repo.changes > data.files.length && <small>Showing the first {data.files.length} paths</small>}
      </div>
      <h3>Recent commits</h3>
      {!data.commits.length && <p>No commits yet</p>}
      {data.commits.map(([hash, ago, author, subject]) =>
        <div className="dev-event" key={hash}>
          <button title="Copy commit hash" onClick={() => copyText(hash)}><code>{hash}</code></button>
          <strong>{subject}</strong><small>{author} · {ago}</small>
        </div>)}
    </>}
  </section>;
}

export default function GitPage({ openTerminal }: { openTerminal: OpenTerminal }) {
  const [roots, setRoots] = useState(() => restoreFolders(localStorage.getItem(storage)));
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("All");
  const [issue, setIssue] = useState("");
  const { data, error } = useResource(String(revision), () =>
    invoke<Repo[]>("git_repos", { roots: [...roots, ...loadFolders()] }));
  const results = data?.filter(r => (filter === "All" || (filter === "Changed" ? r.changes : r.ahead || r.behind))
    && (r.name + " " + r.branch).toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  const active = results.find(r => r.path === selected) ?? results[0];

  function save(paths: string[]) {
    try {
      localStorage.setItem(storage, JSON.stringify(paths));
      setRoots(paths);
      setRevision(n => n + 1);
      setIssue("");
    } catch { setIssue("Could not save search folders."); }
  }

  return <Page title="Git"><div className="dev-page">
    <div className="dev-line">
      <Search value={query} change={setQuery} label="Find repository or branch" />
      <Filters selected={filter} select={setFilter} options={["All", "Changed", "Ahead / behind"]} />
      <button className="action dev-push" onClick={() => void invoke<string | null>("disk_scan_pick")
        .then(path => { if (path && !roots.includes(path)) save([...roots, path]); })
        .catch(e => setIssue(String(e)))}><Icon name="folder" />Add folder</button>
      <Refresh busy={!data && !error} refresh={() => setRevision(n => n + 1)} />
    </div>
    <div className="dev-line dev-hint">
      <span title="Includes repositories up to two folders deep">Home + CLI folders</span>
      {roots.map(path => <button key={path} title={"Stop scanning " + path}
        onClick={() => save(roots.filter(r => r !== path))}>{path} <Icon name="close" /></button>)}
      <span className="dev-push">Sync uses local tracking refs</span>
    </div>
    {(error || issue) && <p role="alert">{error || issue}</p>}
    {data && !active && <p>{data.length ? "No repositories match." : "Add a repository or a folder containing projects."}</p>}
    {active && <div className="dev-split">
      <section className="dev-list" aria-label="Repositories">
        {results.map(r => <button key={r.path} className="dev-row" title={r.path}
          aria-pressed={active === r} onClick={() => setSelected(r.path)}>
          <strong>{r.name}</strong><small>{r.date ? date.format(r.date * 1000) : ""}</small>
          {r.error ? <span className="danger">Unavailable</span> : <>
            <span className="dev-truncate"><Icon name="git" /> {r.branch}</span>
            <span className={r.changes ? "dev-warn" : "dev-ok"}>{r.changes ? r.changes + " changed" : "Clean"}</span>
            <small>{r.subject || "No commits yet"}</small><Sync repo={r} />
          </>}
        </button>)}
      </section>
      {active.error ? <p role="alert">{active.error}</p> :
        <Repository key={active.path} repo={active} openTerminal={openTerminal} />}
    </div>}
  </div></Page>;
}
