import { useEffect, useRef } from "react";
import { Icon } from "../Icon";
import type { ScrollEdge, ShellProfile } from "./TerminalPane";

export function TerminalMenu({ visible, profile, onProfile, onEdit, onScrollTo }: {
  visible: boolean;
  profile: ShellProfile;
  onProfile: (profile: ShellProfile) => void;
  onEdit?: () => void;
  onScrollTo?: (edge: ScrollEdge) => void;
}) {
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!visible) menu.current?.hidePopover();
  }, [visible]);

  function scrollTo(edge: ScrollEdge) {
    menu.current?.hidePopover();
    onScrollTo?.(edge);
  }

  return (
    <>
      <button type="button" className="cli-menu-toggle" popoverTarget="cli-options"
        aria-label="Terminal menu" title="Terminal menu"><Icon name="menu" /></button>
      <div id="cli-options" ref={menu} className="cli-menu" popover="auto" aria-label="Terminal options">
        <label className="cli-menu-shell">
          Shell
          <select value={profile} onChange={event => onProfile(event.target.value as ShellProfile)}>
            <option value="powerShell">PowerShell</option>
            <option value="commandPrompt">Command Prompt</option>
          </select>
        </label>
        {onEdit && (
          <button type="button" aria-haspopup="dialog" onClick={() => { menu.current?.hidePopover(); onEdit(); }}>
            <Icon name="palette" /> Rename &amp; recolor tab
          </button>
        )}
        {onScrollTo && (
          <div className="cli-output-actions">
            <button type="button" className="cli-previous" aria-keyshortcuts="Control+Shift+Home"
              onClick={() => scrollTo("oldest")}><Icon name="chevron" /> Oldest output</button>
            <button type="button" className="cli-next" aria-keyshortcuts="Control+Shift+End"
              onClick={() => scrollTo("latest")}><Icon name="chevron" /> Latest output</button>
          </div>
        )}
      </div>
    </>
  );
}
