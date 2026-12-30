import { Icon } from "../Icon";
import type { Note } from "./model";

export interface NoteActions {
  rename: (note: Note) => void;
  duplicate: (note: Note) => void;
  remove: (note: Note) => void;
}

export function NoteMenuItems({ note, togglePin, actions }: {
  note: Note;
  togglePin: () => void;
  actions?: NoteActions;
}) {
  return <>
    {actions && <button onClick={() => actions.rename(note)}><Icon name="notes" />Rename</button>}
    <button onClick={togglePin}><Icon name="pin" />{note.Sticky ? "Unpin from desktop" : "Pin to desktop"}</button>
    {actions && <>
      <button onClick={() => actions.duplicate(note)}><Icon name="copy" />Duplicate</button>
      <hr />
      <button className="danger" onClick={() => actions.remove(note)}><Icon name="trash" />Delete note…</button>
    </>}
  </>;
}
