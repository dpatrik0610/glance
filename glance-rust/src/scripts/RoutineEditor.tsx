import { Icon } from "../Icon";

const actions = {
  folder: { label: "Open folder", icon: "folder", hint: "Folder path" },
  terminal: { label: "Glance CLI", icon: "terminal", hint: "Starting folder" },
  app: { label: "Launch app", icon: "monitor", hint: "Application path (.exe)" },
  website: { label: "Website", icon: "network", hint: "https://…" },
  spotify: { label: "Play Spotify", icon: "music", hint: "Track, album or playlist link or URI" },
  script: { label: "Run script", icon: "play", hint: "Choose a saved script" },
} as const;

export type Step = { kind: keyof typeof actions; target: string; command?: string; scriptId?: string };
const browsable = (kind: Step["kind"]) => kind === "folder" || kind === "terminal" || kind === "app";
type SavedScript = { id: string; name: string; language: string };

function ScriptPicker({ scripts, value, change }: {
  scripts: SavedScript[];
  value: string;
  change: (id: string) => void;
}) {
  return <select required aria-label="Saved script" value={value} onChange={event => change(event.target.value)}>
    <option value="" disabled>{value ? "Script unavailable" : actions.script.hint}</option>
    {scripts.map(script => <option key={script.id} value={script.id}>{script.name}.{script.language}</option>)}
  </select>;
}

function TerminalStartup({ step, scripts, change }: {
  step: Step;
  scripts: SavedScript[];
  change: (step: Step) => void;
}) {
  const mode = step.command !== undefined ? "command" : step.scriptId !== undefined ? "script" : "none";
  return <div className="routine-startup script-row">
    <label>On open
      <select value={mode} onChange={event => {
        const next = event.target.value;
        change({ kind: "terminal", target: step.target,
          command: next === "command" ? "" : undefined, scriptId: next === "script" ? "" : undefined });
      }}>
        <option value="none">Open shell only</option>
        <option value="command">Run PowerShell commands</option>
        <option value="script" disabled={!scripts.length}>Run saved script</option>
      </select>
    </label>
    {step.scriptId !== undefined && <ScriptPicker scripts={scripts} value={step.scriptId}
      change={scriptId => change({ ...step, scriptId })} />}
    {step.command !== undefined && <textarea required aria-label="PowerShell commands" rows={4} spellCheck={false}
      placeholder={"git status\nbun run dev"} value={step.command} onChange={event => change({ ...step, command: event.target.value })} />}
  </div>;
}

export function RoutineEditor({ steps, change, pick, cli, scripts, spotifyAvailable }: {
  spotifyAvailable: boolean;
  scripts: SavedScript[];
  steps: Step[];
  change: (steps: Step[]) => void;
  pick: (folder: boolean, multiple: boolean) => Promise<string[]>;
  cli: boolean;
}) {
  async function add(kind: Step["kind"]) {
    const targets = browsable(kind) ? await pick(kind !== "app", true) : [""];
    if (targets.length) change([...steps, ...targets.map(target => ({ kind, target }))]);
  }

  function move(index: number, offset: number) {
    const next = [...steps];
    next.splice(index + offset, 0, ...next.splice(index, 1));
    change(next);
  }

  return <section className="routine" aria-label="Routine steps">
    <h2>{steps.length ? "Launch order" : "What should happen?"}</h2>
    <p>{steps.length ? "CLI tabs run in the selected folder and stay open. Run script waits for background execution in the script’s saved folders." :
      "Pick one or more items to start your morning, plan your day or set up a project."}</p>
    <div className="script-row routine-tools">
      {(Object.keys(actions) as Step["kind"][]).filter(kind => kind !== "spotify" || spotifyAvailable).map(kind =>
        <button type="button" key={kind} disabled={(kind === "terminal" && !cli) || (kind === "script" && !scripts.length)}
          title={kind === "terminal" && !cli ? "Enable CLI in Settings" : undefined} onClick={() => void add(kind)}>
          <Icon name={actions[kind].icon} />{actions[kind].label}
        </button>)}
    </div>
    {!scripts.length && <p>Save a script first to enable Run script.</p>}
    {steps.some(step => step.kind === "spotify") && (spotifyAvailable
      ? <p>Paste a Spotify share link or URI. If autoplay is unavailable, press Play in Spotify.</p>
      : <p className="danger">Spotify desktop is unavailable. Other steps will still run.</p>)}
    {!cli && steps.some(step => step.kind === "terminal") && <p className="danger">Enable CLI in Settings to open terminal tabs.</p>}
    <ol>
      {steps.map((step, i) => {
        const { kind, target } = step;
        const { label, icon, hint } = actions[kind];
        const update = (next: Step) => change(steps.map((item, index) => index === i ? next : item));
        const replace = (target: string) => update({ ...step, target });
        return <li key={i} className="script-row">
          <span className="routine-number">{i + 1}</span>
          <label><Icon name={icon} />{label}
            {kind === "script" ? <ScriptPicker scripts={scripts} value={target} change={replace} /> : <input type={kind === "website" ? "url" : "text"} required placeholder={hint} value={target}
              title={target || hint} onChange={event => replace(event.target.value)} />}
          </label>
          {browsable(kind) && <button type="button" title="Browse" aria-label={"Browse for step " + (i + 1)}
            onClick={async () => {
              const [path] = await pick(kind !== "app", false);
              if (path) replace(path);
            }}><Icon name="folder" /></button>}
          <button type="button" disabled={!i} aria-label="Move up" title="Move up" onClick={() => move(i, -1)}>↑</button>
          <button type="button" disabled={i === steps.length - 1} aria-label="Move down" title="Move down" onClick={() => move(i, 1)}>↓</button>
          <button type="button" aria-label="Remove step" title="Remove step"
            onClick={() => change(steps.filter((_, index) => index !== i))}><Icon name="close" /></button>
          {kind === "terminal" && <TerminalStartup step={step} scripts={scripts} change={update} />}
        </li>;
      })}
    </ol>
  </section>;
}
