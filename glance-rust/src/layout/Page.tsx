import { Activity, type CSSProperties, type ReactNode } from "react";
import { Icon } from "../Icon";
import { WindowControls } from "./WindowControls";

export interface PageTab<Id extends string> {
  id: Id;
  label: string;
  title?: string;
  color?: string;
  icon: Parameters<typeof Icon>[0]["name"];
}

interface PageProps<Id extends string> {
  title: string;
  hidden?: boolean;
  tabs?: readonly PageTab<Id>[];
  selected?: Id;
  onSelect?: (tab: Id) => void;
  children: ReactNode;
}

export function Page<Id extends string>({ title, hidden, tabs, selected, onSelect, children }: PageProps<Id>) {
  return (
    <main className="workspace" hidden={hidden}>
      <header className="page-header" data-tauri-drag-region="deep">
        <h1>{title}</h1>
        {tabs && <PageTabs label={title} tabs={tabs} selected={selected} onSelect={onSelect} />}
        <WindowControls />
      </header>
      <div className="page-content">{children}</div>
    </main>
  );
}

export function PageTabs<Id extends string>({ label, tabs, selected, onSelect, onClose, onEdit }: {
  label: string;
  tabs: readonly PageTab<Id>[];
  selected?: Id;
  onSelect?: (tab: Id) => void;
  onClose?: (tab: Id) => void;
  onEdit?: (tab: Id) => void;
}) {
  return (
    <div className="page-tabs" role="tablist" aria-label={label} onKeyDown={event => {
      if (!(event.target instanceof HTMLButtonElement) || event.target.getAttribute("role") !== "tab") return;
      const index = tabs.findIndex(tab => tab.id === selected);
      let next: number;
      switch (event.key) {
        case "ArrowLeft": next = (index + tabs.length - 1) % tabs.length; break;
        case "ArrowRight": next = (index + 1) % tabs.length; break;
        case "Home": next = 0; break;
        case "End": next = tabs.length - 1; break;
        case "Delete":
          if (selected !== undefined && onClose) {
            event.preventDefault();
            onClose(selected);
          }
          return;
        default: return;
      }
      event.preventDefault();
      onSelect?.(tabs[next].id);
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
    }}>
      {tabs.map(({ id, label, icon, title, color }) => {
        const tab = <button type="button" key={id} role="tab" id={id + "-tab"} title={title} aria-controls={id + "-panel"}
          aria-selected={selected === id}
          aria-keyshortcuts={[onClose && "Delete", onEdit && "F2"].filter(Boolean).join(" ") || undefined}
          onKeyDown={onEdit && (event => {
            if (event.key !== "F2" || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            event.preventDefault();
            onEdit(id);
          })}
          onContextMenu={onEdit && (event => {
            event.preventDefault();
            onEdit(id);
          })}
          tabIndex={selected === id ? 0 : -1} onClick={() => onSelect?.(id)}>
          <Icon name={icon} /><span>{label}</span>
        </button>;
        return onClose ? (
          <div className="closable-tab" role="presentation" key={id}
            style={color ? { "--tab-color": color } as CSSProperties : undefined}>
            {tab}
            <button type="button" className="tab-close" tabIndex={-1} aria-label={`Close ${label}`}
              title={`Close ${label}`} onClick={() => onClose(id)}><Icon name="close" /></button>
          </div>
        ) : tab;
      })}
    </div>
  );
}

export function TabPanel({ id, active, children }: { id: string; active: boolean; children: ReactNode }) {
  return (
    <Activity mode={active ? "visible" : "hidden"}>
      <div className="tab-content" role="tabpanel" id={id + "-panel"} aria-labelledby={id + "-tab"} tabIndex={0}>
        {children}
      </div>
    </Activity>
  );
}
