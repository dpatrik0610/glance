import { Loader } from "../components/Loader";
import { useState } from "react";
import { Icon } from "../Icon";
import { Page } from "../layout/Page";
import { copyText } from "../components/CopyFeedback";
import { Open, Refresh, useResource } from "./shared";
import { cloud, dash, template, type Account } from "./cloudflare";

import { CloudBrowser, type CloudGroup } from "./CloudBrowser";
export type { CloudGroup } from "./CloudBrowser";

export default function CloudflarePage({ focus }: { focus: { group: CloudGroup; revision: number } }) {
  const [revision, setRevision] = useState(0);
  const [connected, setConnected] = useState<Account>();
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const loaded = useResource(String(revision), () => cloud<Account>("account"));
  const data = connected ?? loaded.data;
  const error = connected ? undefined : loaded.error;
  const id = data?.id;

  async function change(action: string, token?: string) {
    setIssue("");
    setBusy(true);
    try {
      const result = await cloud<Account | null>(action, undefined, undefined, token);
      setConnected(result ?? undefined);
      if (!result) setRevision(n => n + 1);
    } catch (e) { setIssue(String(e)); }
    finally { setBusy(false); }
  }

  return <Page title="Cloudflare">
    <div className="dev-page">
      {(issue || error) && <p role="alert">{issue || error}</p>}
      {!data && !error ? <p><Loader label="Checking connection…" /></p> : !id ?
        <form className="dev-connect" onSubmit={event => {
          event.preventDefault();
          const token = String(new FormData(event.currentTarget).get("token"));
          event.currentTarget.reset();
          void change("connect", token);
        }}>
          <h2>Connect Cloudflare</h2>
          <p>Use a read-only token for one account. Windows encrypts it for your user profile.</p>
          <div className="dev-line">
            <input type="password" autoComplete="off" name="token" aria-label="API token" placeholder="API token" required />
            <button disabled={busy} className="action">Connect</button>
          </div>
          <div className="dev-line">
            <Open target={template} label="Create read-only token" />
            {data?.legacy && <button type="button" disabled={busy} onClick={() => change("import")}>Import from Glance</button>}
            {error && <><button type="button" disabled={busy} onClick={() => change("disconnect")}>Disconnect</button>
              <button type="button" onClick={() => setRevision(n => n + 1)}>Retry</button></>}
          </div>
        </form> : <>
          <div className="dev-line">
            <button title="Copy account ID" onClick={() => copyText(id)} className="cloud-account"><Icon name="cloudflare" />{data?.name || id}<Icon name="copy" /></button>
            <span className="dev-push" />
            <Open target={dash + id} label="Account dashboard" />
            <button disabled={busy} onClick={() => change("disconnect")}>Disconnect</button>
            <Refresh busy={busy} refresh={() => { setConnected(undefined); setRevision(n => n + 1); }} />
          </div>
          <CloudBrowser key={focus.revision} account={id} group={focus.group} />
        </>}
    </div>
  </Page>;
}
