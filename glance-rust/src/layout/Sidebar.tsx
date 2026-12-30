import { usePages } from "./PageSettings";
import { useContext, useState } from "react";
import { ShellNavigation } from "./ShellNavigation";
import { Reading } from "../timer/Watch";
import { Icon } from "../Icon";
import { GlanceIcon, GlanceMark } from "../components/GlanceMark";
import { developerPages, googlePages, lifePages, musicPages, monitorPages, todayPage, toolPages, settingsPage, type NavigationPage, type PageId } from "./pages";

function NavigationGroup({ id, label, pages, page, onSelect }: {
  id: string;
  label: string;
  pages: readonly NavigationPage[];
  page: PageId;
  onSelect: (page: PageId) => void;
}) {
  const [open, setOpen] = useState(true);
  const collapsed = useContext(ShellNavigation)?.collapsed;
  if (!pages.length) return null;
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
            {id === "timer" && open && !collapsed && <Reading compact />}
          </button>
        ))}
      </div>
    </div>
  );
}

export function Sidebar({ page, onSelect, collapsed }: {
  page: PageId;
  onSelect: (page: PageId) => void;
  collapsed: boolean;
}) {
  const { inSidebar } = usePages();
  return (
    <div className="sidebar-slot" data-collapsed={collapsed} inert={collapsed} aria-hidden={collapsed}>
      <nav className="sidebar" id="main-sidebar" aria-label="Main">
        <div className="sidebar-header">
          <div className="brand" data-tauri-drag-region="deep">
            <GlanceMark />
            <span>Glance</span>
          </div>
        </div>
        <div className="sidebar-pages">
          {inSidebar(todayPage) && (
            <button className="nav-item" title={todayPage.label} aria-label={todayPage.label}
              aria-current={page === todayPage.id ? "page" : undefined} onClick={() => onSelect(todayPage.id)}>
              <Icon name={todayPage.icon} /><span>{todayPage.label}</span>
            </button>
          )}
          <NavigationGroup id="monitor-pages" label="Monitor" pages={monitorPages.filter(inSidebar)} page={page} onSelect={onSelect} />
          <NavigationGroup id="life-pages" label="Life" pages={lifePages.filter(inSidebar)} page={page} onSelect={onSelect} />
          <NavigationGroup id="music-pages" label="Music" pages={musicPages.filter(inSidebar)} page={page} onSelect={onSelect} />
          <NavigationGroup id="google-pages" label="Google" pages={googlePages.filter(inSidebar)} page={page} onSelect={onSelect} />
          <NavigationGroup id="tool-pages" label="Tools" pages={toolPages.filter(inSidebar)} page={page} onSelect={onSelect} />
          <NavigationGroup id="developer-pages" label="Developer tools" pages={developerPages.filter(inSidebar)} page={page} onSelect={onSelect} />
        </div>
        <div className="sidebar-footer">
          <button type="button" className="nav-item sidebar-settings" title={settingsPage.label} aria-label={settingsPage.label}
            aria-current={page === settingsPage.id ? "page" : undefined} onClick={() => onSelect(settingsPage.id)}>
            <GlanceIcon name="gear" />
          </button>
        </div>
      </nav>
    </div>
  );
}
