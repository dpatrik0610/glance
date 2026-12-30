import { Activity, useContext, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { Icon } from "../Icon";
import { GlanceIcon } from "../components/GlanceMark";
import { ShellNavigation } from "./ShellNavigation";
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
  const navigation = useContext(ShellNavigation);
  const sidebarLabel = navigation?.collapsed ? "Show sidebar" : "Hide sidebar";
  return (
    <main className="workspace" hidden={hidden}>
      <header className="page-header" data-tauri-drag-region="deep">
        <div className="page-title" data-tauri-drag-region="deep">
          {navigation && (
            <button type="button" className="sidebar-toggle" title={sidebarLabel} aria-label={sidebarLabel}
              aria-controls="main-sidebar" aria-expanded={!navigation.collapsed} onClick={navigation.toggleSidebar}>
              <GlanceIcon name="menu" />
            </button>
          )}
          <h1>{title}</h1>
        </div>
        {tabs && <PageTabs label={title} tabs={tabs} selected={selected} onSelect={onSelect} />}
        <div className="page-actions">
          {navigation && (
            <button type="button" className="page-search" title="Go to page (Ctrl+K)" aria-label="Go to page"
              aria-haspopup="dialog" aria-keyshortcuts="Control+K" onClick={navigation.openNavigation}>
              <GlanceIcon name="search" /><span>Go to page</span><kbd aria-hidden="true">Ctrl K</kbd>
            </button>
          )}
          <WindowControls />
        </div>
      </header>
      <div className="page-content">{children}</div>
    </main>
  );
}

export function PageTabs<Id extends string>({ label, tabs, selected, onSelect, onClose, onEdit, onMenu, onDragTab }: {
  label: string;
  tabs: readonly PageTab<Id>[];
  selected?: Id;
  onSelect?: (tab: Id) => void;
  onClose?: (tab: Id) => void;
  onEdit?: (tab: Id) => void;
  onMenu?: (event: MouseEvent<HTMLButtonElement>, tab: Id) => void;
  onDragTab?: (event: PointerEvent<HTMLButtonElement>, tab: Id) => void;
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
        const tab = <button type="button" key={id} role="tab" id={id + "-tab"} title={title ?? label} aria-label={label} aria-controls={id + "-panel"}
          aria-selected={selected === id}
          aria-keyshortcuts={[onClose && "Delete", onEdit && "F2"].filter(Boolean).join(" ") || undefined}
          onKeyDown={onEdit && (event => {
            if (event.key !== "F2" || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            event.preventDefault();
            onEdit(id);
          })}
          onContextMenu={onMenu && (event => onMenu(event, id))}
          onPointerDown={onDragTab && (event => onDragTab(event, id))}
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
