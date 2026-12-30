import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { useContextMenu } from "../components/ContextMenu";
import { Icon } from "../Icon";
import type { Change, Note } from "./model";
import { groups, groupTasks, type Task } from "./taskGroups";

interface Props {
  notes: Note[];
  update: (note: Note, change: Change) => void;
  open: (note: Note, index: number) => void;
  create: () => void;
}

const dueLabel = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function Tasks({ notes, update, open, create }: Props) {
  const [showDone, setShowDone] = useState(false);
  const [, refresh] = useState(0);
  const { rows, open: count, wake } = groupTasks(notes, Date.now());
  const menu = useContextMenu<Task>();
  const target = menu.target && notes.includes(menu.target.note) ? menu.target : undefined;
  useEffect(() => {
    if (!Number.isFinite(wake)) return;
    const timer = setTimeout(() => refresh(n => n + 1), wake - Date.now());
    return () => clearTimeout(timer);
  }, [wake]);

  function toggle({ note, index }: Task) {
    update(note, { Items: note.Items.map((item, i) => i === index ? { ...item, Done: !item.Done } : item) });
  }

  function reveal({ note, index }: Task) {
    if (note.Sticky && isTauri()) {
      void invoke("reveal_sticky", { id: note.Id }).catch(() => open(note, index));
    } else open(note, index);
  }

  return <div className="tasks">
    <div className="task-tools">
      <span role="status">{count} open{rows.Overdue.length > 0 &&
        <span className="danger"> · {rows.Overdue.length} overdue</span>}</span>
      <label><input type="checkbox" checked={showDone} onChange={e => setShowDone(e.target.checked)} />Show done</label>
      <button onClick={create}><Icon name="plus" />Checklist</button>
    </div>
    {!count && !(showDone && rows.Done.length > 0) &&
      <p className="details">No open tasks. Add items to a checklist in Notes or a desktop sticky.</p>}
    {groups.map(group => (group !== "Done" || showDone) && rows[group].length > 0 &&
      <section key={group}>
        <h2 className={group === "Overdue" ? "danger" : "details"}>{group} · {rows[group].length}</h2>
        {rows[group].map(task => {
          const { note, index, due } = task;
          const item = note.Items[index];
          const source = (note.Sticky ? "Sticky · " : "") + (note.Title.trim() || "Untitled");
          return <div className="task-row" key={note.Id + index} onContextMenu={e => menu.show(e, task)}>
            <label>
              <input type="checkbox" checked={item.Done} onChange={() => toggle(task)} />
              <span>{item.Text || "(no text)"}</span>
            </label>
            {Number.isFinite(due) && <small className={group === "Overdue" ? "danger" : "details"}>{dueLabel.format(due)}</small>}
            <button title={source} onClick={() => reveal(task)}><Icon name={note.Sticky ? "pin" : "notes"} /><span>{source}</span></button>
          </div>;
        })}
      </section>)}
    {target && menu.render("Task actions", <>
      <button onClick={() => toggle(target)}><Icon name="check" />{target.note.Items[target.index].Done ? "Mark incomplete" : "Mark complete"}</button>
      <button onClick={() => open(target.note, target.index)}><Icon name="notes" />Open in Notes</button>
    </>)}
  </div>;
}

