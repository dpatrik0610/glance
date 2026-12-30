import { Loader } from "../components/Loader";
import { useState } from "react";
import { Icon } from "../Icon";
import { copyText } from "../components/CopyFeedback";
import { bytes } from "../system/format";
import { Filters, Open, Search, useResource } from "./shared";
import { apps, bucketSizes, cloud, dash, storage, workerTraffic, type Deploy, type Project, type Zone } from "./cloudflare";
import "./cloudflare.css";

const when = (date: string) => date ? new Date(date).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";
const tone = (status: string) => status === "success" ? "dev-ok" : status === "failure" ? "danger" : "dev-warn";

function Deployments({ account, project, domain }: { account: string; project: Project; domain?: string }) {
  const { name, kind } = project;
  const worker = kind === "Worker";
  const { data, error } = useResource(JSON.stringify([kind, name, domain]), async () => {
    const [history, enabled] = await Promise.all([
      cloud<Deploy[]>(worker ? "worker" : "page", account, name),
      worker && domain && cloud<{ enabled: boolean }>("enabled", account, name).catch(() => null),
    ]);
    const host = enabled && enabled.enabled ? name + "." + domain + ".workers.dev" : project.domain;
    return { history: history.sort((a, b) => b.date.localeCompare(a.date)), host };
  }, 160);
  const url = data?.host ? "https://" + data.host : project.latest?.url;
  const path = worker ? "workers/services/view/" + encodeURIComponent(name) + "/production" : "pages/view/" + encodeURIComponent(name);
  return <section className="dev-detail cloud-detail">
    <small>{kind}{project.date && " · Updated " + when(project.date)}</small>
    <h2>{name}</h2>
    <div className="dev-line">
      <Open target={dash + account + "/" + path} label="Dashboard" />
      {url && <><Open target={url} label="Open site" /><button onClick={() => copyText(url)}>Copy URL</button></>}
    </div>
    {worker && <Traffic account={account} name={name} />}
    <h3>Deployment history</h3>
    {error && <p role="alert">{error}</p>}
    {!data && !error && <p><Loader label="Loading deployments…" /></p>}
    {data && data.history.length > 1 && <div className="cloud-release">
      <small>Latest</small>
      {data.history.map((d,i) => <i key={i} className={tone(d.status)} title={when(d.date) + " · " + d.status} />)}
      <small>Oldest</small>
    </div>}
    {data?.history.length === 0 && <p>No deployments yet</p>}
    {data?.history.map((d, index) => <div className="dev-event" key={index}>
      <span className={tone(d.status)}>{d.status}</span>
      <strong>{d.message?.split("\n")[0] || d.branch || kind}</strong>
      <small>{[d.branch, d.commit?.slice(0, 7), d.author, when(d.date)].filter(Boolean).join(" · ")}</small>
      {d.url && <Open target={d.url} label="View deployment" />}
    </div>)}
  </section>;
}


const groups = [
  { id: "apps", label: "Apps", icon: "cloudflare" },
  { id: "zones", label: "Domains", icon: "network" },
  { id: "storage", label: "Storage", icon: "disk" },
] as const;
export type CloudGroup = typeof groups[number]["id"];
type Store = Awaited<ReturnType<typeof storage>>["stores"][number];
type Resource = Project | Store | Zone;

function keyOf(item: Resource) {
  if ("path" in item) return item.path;
  if ("status" in item) return "zone/" + item.name;
  return item.kind + "/" + item.name;
}

function Traffic({ account, name }: { account: string; name: string }) {
  const { data, error } = useResource(account, () => workerTraffic(account), 160);
  const stats = data?.get(name);
  if (error) return <p role="alert">{error}</p>;
  if (!stats) return <p>{data ? "No requests in the past 24 hours." : <Loader label="Loading traffic…" />}</p>;
  const peak = Math.max(1, ...stats.hourly);
  return <section className="cloud-traffic">
    <h3>Worker traffic <small>Last 24 hours</small></h3>
    <div className="cloud-bars">{stats.hourly.map((n, i) => {
      const hour = new Date(Date.now() - (23 - i) * 3600000);
      return <i key={i} title={hour.getHours() + ":00 · " + n.toLocaleString() + " requests"}
        style={{ height: Math.max(2, 100 * n / peak) + "%" }} />;
    })}</div>
    <div className="cloud-axis" aria-hidden="true"><small>23h ago</small><small>12h ago</small><small>Now</small></div>
    <div className="dev-line">
      <span>{stats.requests.toLocaleString()} requests</span>
      <span className={stats.errors ? "danger" : "dev-ok"}>{stats.errors.toLocaleString()} errors</span>
      <span>{stats.requests ? (stats.cpu / stats.requests).toFixed(2) : 0} ms CPU</span>
    </div>
  </section>;
}

function BucketSize({ account, name }: { account: string; name: string }) {
  const { data, error } = useResource(account, () => bucketSizes(account), 160);
  return <p>{error || (data ? "Stored data · " + bytes(data.get(name)) : <Loader label="Loading size…" />)}</p>;
}

function DomainStatus({ zone }: { zone: Zone }) {
  const status = zone.paused ? "paused" : zone.status;
  return <>
    <div className="cloud-zone">
      <svg viewBox="0 0 100 100" fill="none" stroke="currentColor" aria-hidden="true">
        <circle cx="50" cy="50" r="44" />
        <ellipse cx="50" cy="50" rx="22" ry="44" />
        <path d="M6 50h88M50 6v88M13 26Q50 40 87 26M13 74Q50 60 87 74" />
        <path strokeDasharray="3 3" d="M5 67Q49 -13 94 48" />
        <circle cx="83" cy="36" r="4" fill="currentColor" />
      </svg>
      <span className={status === "active" ? "dev-ok" : "dev-warn"}>{status}</span>
      <small>{zone.plan?.name || "Cloudflare zone"}</small>
    </div>
    {!!zone.name_servers?.length && <>
      <h3>Nameservers</h3>
      {zone.name_servers.map(server => <button key={server} className="cloud-id" title="Copy nameserver"
        onClick={() => copyText(server)}>{server}<Icon name="copy" /></button>)}
    </>}
  </>;
}

function StorageMix({ stores }: { stores: Store[] }) {
  const counts = { D1: 0, KV: 0, R2: 0 };
  for (const store of stores) counts[store.kind]++;
  const a = 100 * counts.D1 / stores.length;
  const b = 100 * (counts.D1 + counts.KV) / stores.length;
  return <>
    <h3>Account storage resources</h3>
    <div className="cloud-mix">
      <div className="cloud-ring" style={{ background: `conic-gradient(var(--accent) ${a}%, var(--success) ${a}% ${b}%, var(--bucket) ${b}%)` }} />
      <strong>{stores.length}</strong>
      <div>
        <p>D1 databases <b>{counts.D1}</b></p>
        <p>KV namespaces <b>{counts.KV}</b></p>
        <p>R2 buckets <b>{counts.R2}</b></p>
      </div>
    </div>
  </>;
}

function Details({ account, item, domain, stores }: { account: string; item: Resource; domain?: string; stores: Store[] }) {
  if (!("status" in item) && !("path" in item)) {
    return <Deployments account={account} project={item} domain={domain} />;
  }
  const zone = "status" in item;
  const path = zone ? encodeURIComponent(item.name) : item.path;
  const kind = zone ? "Domain" : item.kind === "D1" ? "D1 database" : item.kind === "KV" ? "KV namespace" : "R2 bucket";
  return <section className="dev-detail cloud-detail">
    <small>{kind}</small>
    <h2>{item.name}</h2>
    <div className="dev-line">
      <Open target={dash + account + "/" + path} label="Dashboard" />
      {zone && <Open target={"https://" + item.name} label="Open site" />}
      <button onClick={() => copyText(item.name)}>Copy name</button>
    </div>
    {zone ? <DomainStatus zone={item} /> : <>
      {item.info && <p>{item.info}</p>}
      {item.kind === "R2" && <BucketSize account={account} name={item.name} />}
    </>}
    {item.id && (zone || item.kind !== "R2") &&
      <button className="cloud-id" title="Copy ID" onClick={() => copyText(item.id)}>
        {zone ? "Zone" : item.kind} ID · {item.id}<Icon name="copy" />
      </button>}
    {!zone && <StorageMix stores={stores} />}
  </section>;
}

export function CloudBrowser({ account, group }: { account: string; group: CloudGroup }) {
  const projects = useResource(account, () => apps(account));
  const zones = useResource(account, () => cloud<Zone[]>("zones", account));
  const stores = useResource(account, () => storage(account));
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("All");
  const [selected, setSelected] = useState("");
  const [collapsed, setCollapsed] = useState<Partial<Record<CloudGroup, boolean>>>({});
  const search = query.trim().toLowerCase();
  const resources: Record<CloudGroup, Resource[] | undefined> = {
    apps: projects.data?.projects, zones: zones.data, storage: stores.data?.stores,
  };
  const errors = {
    apps: projects.data?.errors ?? [projects.error],
    zones: [zones.error],
    storage: stores.data?.errors ?? [stores.error],
  };
  const sections = groups.map(group => {
    const list = resources[group.id];
    const hidden = !search && collapsed[group.id];
    const matches = list?.filter(item => item.name.toLowerCase().includes(search)
      && (group.id !== "apps" || filter === "All" || ("kind" in item && item.kind === filter)));
    return { ...group, hidden, matches, errors: errors[group.id].filter(Boolean) };
  }).sort((a,b) => Number(b.id === group) - Number(a.id === group));
  const visible = sections.flatMap(s => s.hidden ? [] : s.matches ?? []);
  const loading = sections.some(s => !s.matches && !s.errors.length);
  const first = sections.find(s => !s.hidden && (s.matches?.length || (!s.matches && !s.errors.length)));
  const active = visible.find(item => keyOf(item) === selected) ?? first?.matches?.[0];
  return <div className="dev-split cloud-browser">
    <section className="dev-list" aria-label="Cloudflare resources">
      <Search value={query} change={setQuery} label="Search all resources" />
      {sections.map(({ id, icon, label, hidden, matches, errors }) =>
        <section key={id} className="cloud-group">
          <div className="cloud-heading">
            <button aria-expanded={!hidden} disabled={!!search}
              onClick={() => setCollapsed({ ...collapsed, [id]: !hidden })}>
              <Icon name={icon} />{label}<small>{matches?.length ?? "–"}</small><Icon name="chevron" />
            </button>
            {id === "apps" && !hidden && <Filters options={["All","Worker","Pages"]} selected={filter} select={setFilter} />}
          </div>
          {!hidden && <>
            {errors.map(error => <p role="alert" key={error}>{error}</p>)}
            {!matches && !errors.length && <p><Loader label="Loading…" /></p>}
            {matches?.map(item => {
              const status = "status" in item ? (item.paused ? "paused" : item.status) : "latest" in item ? item.latest?.status : undefined;
              return <button key={keyOf(item)} className="cloud-row" aria-pressed={active === item}
                onClick={() => setSelected(keyOf(item))}>
                <Icon name={"status" in item ? "network" : "path" in item ? "disk" : item.kind === "Worker" ? "code" : "inspect"} />
                <strong title={item.name}>{item.name}</strong>
                {status && <span className={status === "active" && id === "zones" ? "dev-ok" : tone(status)}>{status}</span>}
                {"kind" in item && <small>{item.kind}</small>}
              </button>;
            })}
          </>}
        </section>)}
    </section>
    {active ? <Details account={account} item={active} domain={projects.data?.domain} stores={stores.data?.stores ?? []} />
      : <p className="dev-detail">{loading ? <Loader label="Loading resources…" /> : search ? "No matching resources." : "No resources to display."}</p>}
  </div>;
}
