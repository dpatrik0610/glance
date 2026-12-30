import { useState } from "react";
import { useContextMenu } from "../components/ContextMenu";
import { Icon } from "../Icon";
import { CardBody } from "./Cards";
import type { Board } from "./model";

export function Kanban({ board, change, add, edit, rename, editing }: {
  board: Board;
  change: (update: (b: Board) => Board) => void;
  add: (column: string) => void;
  edit: (id: string) => void;
  rename: (name?: string) => void;
  editing: string;
}) {
  const menu = useContextMenu<string>();
  const [drag, setDrag] = useState("");
  const [over, setOver] = useState("");
  const { columns, nodes } = board;
  const target = menu.target ?? "";
  const index = columns.indexOf(target);
  function shift(step: number) {
    const next = columns.slice();
    next.splice(index, 1);
    next.splice(index + step, 0, target);
    change(b => ({ ...b, columns: next }));
  }
  function move(column: string, before: string) {
    const card = nodes.find(n => n.id === drag);
    if (!card || card.id === before) return;
    const next = nodes.filter(n => n !== card);
    next.splice(before ? next.findIndex(n => n.id === before) : next.length, 0,
      { ...card, data: { ...card.data, column } });
    change(b => ({ ...b, nodes: next }));
  }
  return <div className="board-kanban">
    {columns.map(column => {
      const items = nodes.filter(n => n.data.kind !== "group" &&
        (columns.includes(n.data.column) ? n.data.column : columns[0]) === column);
      return <section key={column} data-over={over === column}
        onDragOver={event => { if (drag) { event.preventDefault(); setOver(column); } }}
        onDrop={event => {
          if (!drag) return;
          event.stopPropagation();
          event.preventDefault();
          move(column, (event.target as Element).closest<HTMLElement>("[data-card]")?.dataset.card ?? "");
        }}>
        <header onContextMenu={event => menu.show(event, column)}>
          <button onClick={event => menu.show(event, column)}>{column}<small>{items.length}</small></button>
          <button title="Add note" onClick={() => add(column)}><Icon name="plus" /></button>
        </header>
        {items.map(n => <div data-card={n.id} key={n.id} draggable={n.draggable !== false && editing !== n.id}
          onDoubleClick={() => edit(n.id)}
          onDragStart={event => { event.dataTransfer.effectAllowed = "move"; setDrag(n.id); }}
          onDragEnd={() => { setDrag(""); setOver(""); }}>
          <CardBody id={n.id} data={n.data} />
        </div>)}
      </section>;
    })}
    <button onClick={() => rename()}><Icon name="plus" />Column</button>
    {menu.render("Column", <>
      <button onClick={() => rename(target)}>Rename column</button>
      <button disabled={index <= 0} onClick={() => shift(-1)}>Move left</button>
      <button disabled={index >= columns.length - 1} onClick={() => shift(1)}>Move right</button>
      <button className="danger" disabled={columns.length < 2}
        onClick={() => change(b => ({ ...b, columns: columns.filter(c => c !== target),
          nodes: b.nodes.map(n => n.data.column === target ? { ...n, data: { ...n.data, column: "" } } : n) }))}>
        Remove column · keep cards</button>
    </>)}
  </div>;
}
