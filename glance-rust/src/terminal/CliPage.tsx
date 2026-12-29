import { usePages } from "../layout/PageSettings";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Icon } from "../Icon";
import { Page, PageTabs, type PageTab } from "../layout/Page";
import type { Theme } from "../themes/theme";
import { TerminalPane, type ScrollEdge, type ShellProfile, type TerminalScroll } from "./TerminalPane";
import { FolderPanel } from "./FolderPanel";
import { TerminalMenu } from "./TerminalMenu";
import { TabSettings, type TabAppearance } from "./TabSettings";
import type { useExplorer } from "./useExplorer";
import "./cli.css";

const profiles = {
  powerShell: "PowerShell",
  commandPrompt: "Command Prompt",
} satisfies Record<ShellProfile, string>;

interface SessionTab extends PageTab<string>, TabAppearance {
  profile: ShellProfile;
  directory: string;
}

export default function CliPage({ visible, theme, explorer }: {
  visible: boolean;
  theme: Theme["colors"];
  explorer: ReturnType<typeof useExplorer>;
}) {
  const [profile, setProfile] = useState<ShellProfile>("powerShell");
  const [tabs, setTabs] = useState<SessionTab[]>([]);
  const [selected, setSelected] = useState("");
  const [foldersOpen, setFoldersOpen] = useState(false);
  const folderToggle = useRef<HTMLButtonElement>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [editing, setEditing] = useState("");
  const sequence = useRef(0);
  const newTab = useRef<HTMLButtonElement>(null);
  const activeTerminal = useRef<TerminalScroll>(null);
  const editedTab = tabs.find(tab => tab.id === editing);
  const { setCliOpen } = usePages();
  const [overflow, setOverflow] = useState(false);
  const remaining = 8 - tabs.length;
  const full = remaining === 0;
  const handled = useRef<string[]>([]);

  const openFolders = useEffectEvent((folders: string[]) => {
    if (!folders.length || handled.current === folders) return;
    handled.current = folders;
    for (const folder of folders.slice(0, remaining)) openTab(folder);
    setOverflow(folders.length > remaining);
    explorer.consumed(folders.length);
  });
  useEffect(() => { openFolders(explorer.folders); }, [explorer.folders]);

  useEffect(() => {
    if (visible && selected) {
      document.getElementById(selected + "-tab")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [selected, visible]);

  function openTab(directory = "", shell = profile, appearance: TabAppearance = {}) {
    if (full) return;
    setCliOpen(true);
    const number = ++sequence.current;
    const id = "cli-session-" + number;
    setTabs(current => [...current, {
      id, profile: shell, directory, label: `${profiles[shell]} ${number}`, icon: "terminal", ...appearance,
    }]);
    setSelected(id);
    setFindOpen(false);
  }

  function updateTab(id: string, appearance: TabAppearance) {
    setTabs(current => current.map(tab => tab.id === id ? { ...tab, ...appearance } : tab));
  }

  function closeTab(id: string) {
    setOverflow(false);
    const index = tabs.findIndex(tab => tab.id === id);
    const next = id === selected
      ? tabs[index + 1] ?? tabs[index - 1]
      : tabs.find(tab => tab.id === selected);
    setTabs(current => current.filter(tab => tab.id !== id));
    setSelected(next?.id ?? "");
    if (!next) setCliOpen(false);
    if (next) document.getElementById(next.id + "-tab")?.focus();
    else {
      setFindOpen(false);
      newTab.current?.focus();
    }
  }

  function scrollTo(edge: ScrollEdge) {
    activeTerminal.current?.scrollTo(edge);
  }

  return (
    <Page title="CLI" hidden={!visible}>
      <section className="cli" aria-label="Terminal workspace" onKeyDownCapture={event => {
        if (!event.ctrlKey || !event.shiftKey || event.altKey) return;
        if (event.repeat) return;
        switch (event.key.toLowerCase()) {
          case "t": openTab(); break;
          case "w": if (selected) closeTab(selected); break;
          case "home":
          case "end":
            if (!selected || (event.target instanceof HTMLElement && event.target.closest("input, .cli-menu"))) return;
            scrollTo(event.key === "Home" ? "oldest" : "latest");
            break;
          case "f":
            if (findOpen) document.getElementById(selected + "-find")?.focus();
            else if (selected) setFindOpen(true);
            break;
          default: return;
        }
        event.preventDefault();
        event.stopPropagation();
      }}>
        <div className="cli-toolbar">
          {tabs.length > 0 && <PageTabs label="Terminal sessions" selected={selected}
            tabs={tabs.map(tab => ({
              ...tab,
              label: tab.name ?? tab.label,
              title: `${tab.name ?? tab.label} · ${tab.directory || "Home"}`,
            }))}
            onSelect={setSelected} onClose={closeTab} onEdit={setEditing} />}
          <div className="cli-actions">
            <button type="button" ref={newTab} onClick={() => openTab()}
              disabled={full} title={full ? "Terminal tab limit reached" : "New tab (Ctrl+Shift+T)"}>
              <Icon name="plus" /> New tab
            </button>
            {tabs.length > 0 && (
              <button type="button" aria-label="Find in terminal" aria-expanded={findOpen}
                title="Find in terminal (Ctrl+Shift+F)" onClick={() => setFindOpen(open => !open)}>
                <Icon name="search" />
              </button>
            )}
            <button type="button" ref={folderToggle} aria-label="Quick folders" title="Quick folders"
              aria-expanded={foldersOpen} aria-controls="cli-folder-panel" onClick={() => setFoldersOpen(open => !open)}>
              <Icon name="folder" />
            </button>
            <TerminalMenu visible={visible} profile={profile} onProfile={setProfile}
              onEdit={selected ? () => setEditing(selected) : undefined} onScrollTo={selected ? scrollTo : undefined} />
          </div>
        </div>
        {overflow && <p className="danger" role="alert">All 8 tabs are in use. Close a tab and try Open CLI again.</p>}
        <div className="cli-body">
          {tabs.length === 0 && <p className="cli-empty">Open a tab to start a shell.</p>}
          {tabs.map(tab => (
            <TerminalPane key={tab.id} tab={tab.id} active={selected === tab.id} profile={tab.profile}
              directory={tab.directory} theme={theme} findOpen={findOpen && selected === tab.id}
              onCloseFind={() => setFindOpen(false)} ref={selected === tab.id ? activeTerminal : undefined} />
          ))}
          <FolderPanel open={foldersOpen} full={full} onOpen={openTab}
            onClose={() => { setFoldersOpen(false); folderToggle.current?.focus(); }} />
        </div>
      </section>
      {visible && editedTab && (
        <TabSettings key={editedTab.id} appearance={editedTab} defaultName={editedTab.label} accent={theme.accent}
          onDismiss={() => setEditing("")} onSave={appearance => updateTab(editedTab.id, appearance)}
          onDuplicate={full ? undefined : appearance => openTab(editedTab.directory, editedTab.profile, appearance)} />
      )}
    </Page>
  );
}
