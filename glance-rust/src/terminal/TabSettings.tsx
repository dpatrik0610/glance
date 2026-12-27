import { useLayoutEffect, useRef, useState } from "react";
import { ColorWheel } from "../components/ColorWheel";
import { hexToHsv, hsvToHex } from "../components/color";

export interface TabAppearance {
  name?: string;
  color?: string;
}

export function TabSettings({ appearance, defaultName, accent, onDismiss, onSave, onDuplicate }: {
  appearance: TabAppearance;
  defaultName: string;
  accent: string;
  onDismiss: () => void;
  onSave: (appearance: TabAppearance) => void;
  onDuplicate?: (appearance: TabAppearance) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(appearance.name ?? "");
  const [custom, setCustom] = useState(!!appearance.color);
  const [color, setColor] = useState(() => hexToHsv(appearance.color ?? accent));

  useLayoutEffect(() => {
    dialog.current?.showModal();
    nameInput.current?.focus();
    nameInput.current?.select();
  }, []);

  function finish(action: (appearance: TabAppearance) => void) {
    dialog.current?.close();
    action({ name: name.trim() || undefined, color: custom ? hsvToHex(color) : undefined });
  }

  return (
    <dialog ref={dialog} className="cli-tab-settings" aria-labelledby="cli-tab-settings-title" onClose={onDismiss}>
      <form onSubmit={event => {
        event.preventDefault();
        finish(onSave);
      }}>
        <h2 id="cli-tab-settings-title">Tab settings</h2>
        <label className="cli-tab-name">
          Tab name
          <input ref={nameInput} value={name} placeholder={defaultName} maxLength={64} autoComplete="off"
            onChange={event => setName(event.target.value)} />
        </label>
        <label className="cli-custom-color">
          <input type="checkbox" checked={custom} onChange={event => setCustom(event.target.checked)} />
          Custom tab color
        </label>
        {custom && <ColorWheel color={color} onChange={setColor} />}
        <div className="cli-tab-settings-actions">
          <button type="button" disabled={!onDuplicate}
            title={onDuplicate ? "Start a new shell in this tab’s starting folder" : "Terminal tab limit reached"}
            onClick={() => { if (onDuplicate) finish(onDuplicate); }}>Duplicate tab</button>
          <button type="button" onClick={() => dialog.current?.close()}>Cancel</button>
          <button type="submit" className="action">Save</button>
        </div>
      </form>
    </dialog>
  );
}
