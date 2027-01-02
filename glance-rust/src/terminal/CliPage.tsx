import { usePages } from "../layout/PageSettings";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useContextMenu } from "../components/ContextMenu";
import { dragTab } from "./dragTab";
import { Icon } from "../Icon";
import { Page, PageTabs } from "../layout/Page";
import type { Theme } from "../themes/theme";
import { TerminalPane, type ScrollEdge, type ShellProfile, type TerminalScroll } from "./TerminalPane";
import { FolderPanel } from "./FolderPanel";
import { TerminalMenu } from "./TerminalMenu";
import { TabSettings, type TabAppearance } from "./TabSettings";
import type { TerminalRequest, useExplorer } from "./useExplorer";
import { layoutKey, parseLayout, serializeLayout, session, shellLimit, type SessionTab } from "./layout";
import { SplitDivider } from "./SplitDivider";
import "./cli.css";

export default function CliPage({ visible, theme, explorer }: {
  visible: boolean;
  theme: Theme["colors"];
  explorer: ReturnType<typeof useExplorer>;
}) {
  const [profile, setProfile] = useState<ShellProfile>("powerShell");
  const { setCliOpen, preferences: { restoreCli } } = usePages();
  const [initial] = useState(() => {
    try { return parseLayout(restoreCli ? localStorage.getItem(layoutKey) : null); }
    catch { return parseLayout(null); }
  });
  const [tabs, setTabs] = useState(initial.tabs);
  const [selected, setSelected] = useState(initial.selected);
  const current = tabs.find(tab => tab.id === selected);
  const [saveError, setSaveError] = useState(false);
  const [resizing, setResizing] = useState(false);
  useEffect(() => { setCliOpen(tabs.length > 0); }, [tabs.length, setCliOpen]);
  useEffect(() => {
    if (!restoreCli || resizing) return;
    try {
      localStorage.setItem(layoutKey, serializeLayout(tabs, selected));
      setSaveError(false);
    } catch {
      setSaveError(true);
    }
  }, [restoreCli, tabs, selected, resizing]);
  const [foldersOpen, setFoldersOpen] = useState(false);
  const folderToggle = useRef<HTMLButtonElement>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [editing, setEditing] = useState("");
  const sequence = useRef(initial.tabs.length);
  const newTab = useRef<HTMLButtonElement>(null);
  const activeTerminal = useRef<TerminalScroll>(null);
  const menu = useContextMenu<string>();
  const menuTab = tabs.find(tab => tab.id === menu.target);
  const editedTab = tabs.find(tab => tab.id === editing);
  const [overflow, setOverflow] = useState("");
  const remaining = shellLimit - tabs.reduce((count, tab) => count + tab.panes.length, 0);
  const full = remaining === 0;
  const handled = useRef<TerminalRequest[]>([]);

  const openFolders = useEffectEvent((folders: TerminalRequest[]) => {
    if (!folders.length || handled.current === folders) return;
    handled.current = folders;
    const skipScripts = folders.length > remaining && folders.some(folder => folder.scriptId || folder.command);
    const requests = skipScripts ? folders.filter(folder => !folder.scriptId && !folder.command) : folders;
    for (const { directory, name, command, scriptId } of requests.slice(0, remaining)) {
      openTab(directory, command || scriptId ? "powerShell" : profile, { name }, command, scriptId);
    }
    setOverflow(skipScripts ? "Too few free shells. No scripts started. Close panes or run in the background."
      : folders.length > remaining ? "All " + shellLimit + " shells are in use. Close a pane and try Open CLI again." : "");
    explorer.consumed(folders.length);
  });
  useEffect(() => { openFolders(explorer.folders); }, [explorer.folders]);

  useEffect(() => {
    if (visible && selected) {
      document.getElementById(selected + "-tab")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [selected, visible]);

  function openTab(directory = "", shell = profile, appearance: TabAppearance = {}, command?: TerminalRequest["command"], scriptId?: string) {
    if (full) return;
    const tab = session(++sequence.current, shell, directory, command, scriptId);
    setTabs(current => [...current, { ...tab, ...appearance }]);
    setSelected(tab.id);
    setFindOpen(false);
  }

  function split(tab: SessionTab, stacked: boolean) {
    if (full || tab.panes.length > 1) return;
    updateTab(tab.id, { panes: [...tab.panes, { id: crypto.randomUUID() }], active: 1, stacked, ratio: 50 });
    setSelected(tab.id);
    setFindOpen(false);
  }

  function closePane(tab: SessionTab, index: number) {
    if (tab.panes.length === 1) return closeTab(tab.id);
    updateTab(tab.id, { panes: tab.panes.filter((_, i) => i !== index), active: 0 });
    setOverflow("");
    setFindOpen(false);
  }

  function updateTab(id: string, changes: Partial<SessionTab>) {
    setTabs(current => current.map(tab => tab.id === id ? { ...tab, ...changes } : tab));
  }

  function moveTab(id: string, index: number) {
    setTabs(current => {
      const from = current.findIndex(tab => tab.id === id);
      if (from < 0 || from === index) return current;
      const next = [...current];
      next.splice(index, 0, ...next.splice(from, 1));
      return next;
    });
  }

  function closeTab(id: string) {
    setOverflow("");
    const index = tabs.findIndex(tab => tab.id === id);
    const next = id === selected
      ? tabs[index + 1] ?? tabs[index - 1]
      : tabs.find(tab => tab.id === selected);
    setTabs(current => current.filter(tab => tab.id !== id));
    setSelected(next?.id ?? "");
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
          case "w": if (current) closePane(current, current.active); break;
          case "d": if (current) split(current, false); break;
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
              title: `${tab.name ?? tab.label} · ${tab.panes[tab.active].directory || tab.directory || "Home"}`,
            }))}
            onSelect={setSelected} onClose={closeTab} onEdit={setEditing} onMenu={menu.show}
            onDragTab={(event, id) => dragTab(event, index => moveTab(id, index))} />}
          <div className="cli-actions">
            <button type="button" ref={newTab} onClick={() => openTab()}
              disabled={full} title={full ? "Shell limit reached" : "New tab (Ctrl+Shift+T)"}>
              <Icon name="plus" /> New tab
            </button>
            {current && (
              <button type="button" disabled={full && current.panes.length === 1}
                title={current.panes.length === 1 ? "Split right (Ctrl+Shift+D)" : "Rotate split"}
                onClick={() => current.panes.length === 1 ? split(current, false) : updateTab(current.id, { stacked: !current.stacked })}>
                <Icon name="split" />
              </button>
            )}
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
        {overflow && <p className="danger" role="alert">{overflow}</p>}
        {restoreCli && saveError && <p className="danger" role="alert">Couldn’t save the terminal layout.</p>}
        <div className="cli-body">
          {tabs.length === 0 && <p className="cli-empty">Open a tab to start a shell.</p>}
          {tabs.map(tab => (
            <div key={tab.id} className="cli-session" role="tabpanel" hidden={selected !== tab.id}
              id={tab.id + "-panel"} aria-labelledby={tab.id + "-tab"} data-stacked={tab.stacked}
              style={{ flexDirection: tab.stacked ? "column" : "row" }}>
              {tab.panes.map((pane, index) => {
                const focused = selected === tab.id && tab.active === index;
                const activate = () => {
                  if (!focused) updateTab(tab.id, { active: index });
                };
                return <div key={pane.id} className="cli-slot" data-focused={focused} onFocus={activate}
                  onPointerDown={activate} style={{ flexGrow: index ? 100 - tab.ratio : tab.ratio }}>
                  <TerminalPane tab={tab.id} focused={focused && visible} profile={tab.profile}
                    directory={pane.directory ?? tab.directory} command={pane.command} scriptId={pane.scriptId} theme={theme} findOpen={findOpen && focused}
                    onDirectory={directory => setTabs(current => current.map(item => item.id !== tab.id ? item : {
                      ...item, panes: item.panes.map(p => p.id === pane.id ? { ...p, directory } : p),
                    }))}
                    onCloseFind={() => setFindOpen(false)} ref={focused ? activeTerminal : undefined} />
                  {tab.panes.length > 1 && <button className="cli-close-pane" title="Close pane (Ctrl+Shift+W)"
                    aria-label="Close pane" onClick={() => closePane(tab, index)}><Icon name="close" /></button>}
                </div>;
              })}
              {tab.panes.length > 1 && <SplitDivider stacked={tab.stacked} ratio={tab.ratio}
                onResizing={setResizing} onChange={ratio => { if (ratio !== tab.ratio) updateTab(tab.id, { ratio }); }} />}
            </div>
          ))}
          <FolderPanel open={foldersOpen} full={full} onOpen={openTab}
            onClose={() => { setFoldersOpen(false); folderToggle.current?.focus(); }} />
        </div>
      </section>
      {visible && menuTab && menu.render("Terminal tab", <>
        <button onClick={() => setEditing(menuTab.id)}><Icon name="palette" />Rename &amp; color</button>
        <button disabled={full} title={full ? "Shell limit reached" : "Start a shell in the same starting folder"}
          onClick={() => openTab(menuTab.directory, menuTab.profile, { name: menuTab.name, color: menuTab.color })}>
          <Icon name="copy" />Duplicate tab
        </button>
        {menuTab.panes.length === 1 ? <>
          <button disabled={full} onClick={() => split(menuTab, false)}><Icon name="split" />Split right</button>
          <button disabled={full} onClick={() => split(menuTab, true)}><Icon name="split" />Split below</button>
        </> : <button onClick={() => updateTab(menuTab.id, { stacked: !menuTab.stacked })}>
          <Icon name="split" />Rotate split
        </button>}
        <hr />
        <button className="danger" onClick={() => closeTab(menuTab.id)}><Icon name="close" />Close tab</button>
      </>)}
      {visible && editedTab && (
        <TabSettings key={editedTab.id} appearance={editedTab} defaultName={editedTab.label} accent={theme.accent}
          onDismiss={() => setEditing("")} onSave={appearance => updateTab(editedTab.id, appearance)} />
      )}
    </Page>
  );
}
