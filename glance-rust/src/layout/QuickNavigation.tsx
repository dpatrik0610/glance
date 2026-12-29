import { usePages } from "./PageSettings";
import { useLayoutEffect, useRef, useState } from "react";
import { Icon } from "../Icon";
import { pages, type PageId } from "./pages";

export function QuickNavigation({ onSelect, onDismiss }: {
  onSelect: (page: PageId) => void;
  onDismiss: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const filter = query.trim().toLowerCase();
  const { available } = usePages();
  const results = pages.filter(page => available(page) && page.label.toLowerCase().includes(filter));
  const selected = results[index];

  useLayoutEffect(() => {
    dialog.current?.showModal();
    search.current?.focus();
  }, []);

  function navigate(page: PageId) {
    dialog.current?.close();
    onSelect(page);
  }

  return (
    <dialog ref={dialog} className="quick-navigation" aria-label="Go to page" onClose={onDismiss}>
      <div className="quick-navigation-search">
        <Icon name="search" />
        <input ref={search} role="combobox" aria-label="Find a page" aria-autocomplete="list" aria-expanded="true"
          aria-controls="quick-navigation-results" aria-activedescendant={selected && "quick-page-" + selected.id}
          placeholder="Go to page…" value={query} autoComplete="off" spellCheck={false}
          onChange={event => {
            setQuery(event.target.value);
            setIndex(0);
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || !selected) return;
            if (event.key === "Enter") navigate(selected.id);
            else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              const step = event.key === "ArrowDown" ? 1 : -1;
              setIndex((index + step + results.length) % results.length);
            } else return;
            event.preventDefault();
          }} />
      </div>
      <ul id="quick-navigation-results" role="listbox" aria-label="Pages">
        {results.map(({ id, label, icon }) => (
          <li key={id} id={"quick-page-" + id} role="option" aria-selected={selected?.id === id}
            onClick={() => navigate(id)}>
            <Icon name={icon} />{label}
          </li>
        ))}
      </ul>
      {!results.length && <p className="quick-navigation-empty" role="status">No matching pages</p>}
    </dialog>
  );
}
