import { useState } from "react";
import { Icon } from "../Icon";
import { developerPages, monitorPages, settingsPage, type NavigationPage, type PageId } from "./pages";

function NavigationGroup({ id, label, pages, page, onSelect }: {
  id: string;
  label: string;
  pages: readonly NavigationPage[];
  page: PageId;
  onSelect: (page: PageId) => void;
}) {
  const [open, setOpen] = useState(true);
  return (
    <div>
      <button className="group-toggle" aria-expanded={open} aria-controls={id}
        onClick={() => setOpen(value => !value)}>
        {label} <Icon name="chevron" />
      </button>
      <div className="group-pages" id={id} data-open={open}>
        {pages.map(({ id, label, icon }) => (
          <button className="nav-item" key={id} title={label} aria-label={label}
            aria-current={page === id ? "page" : undefined} onClick={() => onSelect(id)}>
            <Icon name={icon} /><span>{label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function Sidebar({ page, onSelect, onSearch }: {
  page: PageId;
  onSelect: (page: PageId) => void;
  onSearch: () => void;
}) {
  const [compact, setCompact] = useState(false);
  const collapseLabel = compact ? "Expand sidebar" : "Collapse sidebar";

  return (
    <nav className="sidebar" data-compact={compact} aria-label="Main">
      <div className="sidebar-header">
        <div className="brand" data-tauri-drag-region="deep">
          <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true">
            <path d="M15 3a13 13 0 1 0 14 14" stroke="var(--accent)" strokeWidth="5" strokeLinecap="round" fill="none" />
            <circle cx="16" cy="16" r="4.5" fill="currentColor" />
          </svg>
          <span>Glance</span>
        </div>
        <button className="sidebar-toggle" title={collapseLabel} aria-label={collapseLabel}
          onClick={() => setCompact(value => !value)}>
          <Icon name="sidebar" />
        </button>
      </div>
      <div className="sidebar-pages">
        <NavigationGroup id="monitor-pages" label="Monitor" pages={monitorPages} page={page} onSelect={onSelect} />
        <NavigationGroup id="developer-pages" label="Developer tools" pages={developerPages} page={page} onSelect={onSelect} />
      </div>
      <div className="sidebar-footer">
        <button className="nav-item" title="Go to page (Ctrl+K)" aria-label="Go to page"
          aria-haspopup="dialog" aria-keyshortcuts="Control+K" onClick={onSearch}>
          <Icon name="search" /><span>Go to page</span>
        </button>
        <button className="nav-item" title={settingsPage.label} aria-label={settingsPage.label}
          aria-current={page === settingsPage.id ? "page" : undefined} onClick={() => onSelect(settingsPage.id)}>
          <Icon name={settingsPage.icon} /><span>{settingsPage.label}</span>
        </button>
      </div>
    </nav>
  );
}
