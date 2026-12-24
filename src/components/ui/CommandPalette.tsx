import { Command } from "cmdk";
import { Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

export interface CommandAction {
  id: string;
  group: string;
  label: string;
  subtitle?: string;
  meta?: string;
  keywords?: string[];
  onSelect: () => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  onToggle,
  actions,
  title,
  placeholder,
  emptyLabel,
  hintLabel,
  closeLabel,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  onToggle?: () => void;
  actions: CommandAction[];
  title: string;
  placeholder: string;
  emptyLabel: string;
  hintLabel: string;
  closeLabel: string;
}) {
  const [search, setSearch] = useState("");

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && (event.key.toLowerCase() === "k" || event.code === "KeyK")) {
        event.preventDefault();
        if (onToggle) onToggle();
        else onOpenChange(!open);
      } else if (event.key === "Escape" && open) {
        event.preventDefault();
        onOpenChange(false);
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [open, onOpenChange, onToggle]);

  useEffect(() => {
    if (!open) setSearch("");
  }, [open]);

  const grouped = useMemo(() => {
    const map = new Map<string, CommandAction[]>();
    for (const action of actions) {
      const list = map.get(action.group);
      if (list) list.push(action);
      else map.set(action.group, [action]);
    }
    return [...map.entries()];
  }, [actions]);

  if (!open) return null;

  return (
    <div
      className="pp-cmdk-overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onOpenChange(false);
      }}>
      <dialog open className="pp-cmdk-dialog" aria-modal="true" aria-label={title} data-command-palette="open">
        <Command label={title} loop shouldFilter>
          <div className="pp-cmdk-input-row">
            <Search size={16} aria-hidden="true" />
            <Command.Input
              className="pp-cmdk-input"
              data-field="command-search"
              autoFocus
              value={search}
              onValueChange={setSearch}
              placeholder={placeholder}
              aria-label={placeholder}
            />
            <button type="button" className="pp-cmdk-esc" onClick={() => onOpenChange(false)} aria-label={closeLabel}>
              Esc
            </button>
          </div>
          <Command.List className="pp-cmdk-list">
            <Command.Empty className="pp-cmdk-empty">{emptyLabel}</Command.Empty>
            {grouped.map(([groupName, items]) => (
              <Command.Group key={groupName} heading={groupName} className="pp-cmdk-group">
                {items.map((item) => (
                  <Command.Item
                    key={item.id}
                    value={`${item.label} ${item.subtitle ?? ""} ${item.id}`}
                    keywords={item.keywords}
                    className="pp-cmdk-item"
                    data-command-item={item.id}
                    onSelect={() => {
                      onOpenChange(false);
                      item.onSelect();
                    }}>
                    <span className="pp-cmdk-item-copy">
                      <strong>{item.label}</strong>
                      {item.subtitle && <small>{item.subtitle}</small>}
                    </span>
                    {item.meta && <span className="pp-cmdk-item-meta">{item.meta}</span>}
                  </Command.Item>
                ))}
              </Command.Group>
            ))}
          </Command.List>
          <div className="pp-cmdk-foot">
            <span>{hintLabel}</span>
            <span>↑↓ · Enter · Esc</span>
          </div>
        </Command>
      </dialog>
    </div>
  );
}
