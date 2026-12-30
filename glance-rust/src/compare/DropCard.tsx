import { useState } from "react";
import { Icon } from "../Icon";

type Props = {
  side: string;
  kind: "file" | "folder";
  value?: string;
  disabled?: boolean;
  multiple?: boolean;
  onPick: () => void;
  onDrop: (files: File[]) => void;
};

export function DropCard({ side, kind, value, disabled, multiple, onPick, onDrop }: Props) {
  const [over, setOver] = useState(false);
  const prompt = multiple ? "Select or drop folders" : "Select or drop a " + kind;
  return (
    <button className="compare-file" disabled={disabled} title={value} data-over={over && !disabled}
      aria-label={side + " · " + (value || prompt)} onClick={onPick}
      onDragOver={event => {
        event.preventDefault();
        event.dataTransfer.dropEffect = disabled ? "none" : "copy";
        if (!disabled) setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={event => {
        event.preventDefault();
        setOver(false);
        const files = Array.from(event.dataTransfer.files).slice(0, multiple ? undefined : 2);
        if (!disabled && files.length) onDrop(files);
      }}>
      <Icon name={kind === "folder" ? "folder" : "copy"} />
      <span>{value?.split(/[\\/]/).pop() || value || prompt}</span>
      <small>{over ? "Drop here" : value ? prompt + " to replace" : multiple ? side : side + " " + kind}</small>
    </button>
  );
}
