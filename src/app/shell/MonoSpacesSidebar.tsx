import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Pencil,
  Plus,
  Trash2,
} from "../../shared/ui/icons";
import { Popover, type PopoverAnchor } from "../../shared/ui/Popover";
import {
  loadProjectGroups,
  projectGroupColor,
} from "../../features/projects/model/projectGroups";
import { TAB_GROUP_COLORS } from "../../features/workspace/model/tabGroups";
import { findMono, updateMono } from "../../features/monos/model/mono";
import {
  createSpace,
  deleteSpace,
  saveActiveSpaceId,
  spaceMonoName,
  updateSpace,
  useSpaces,
  type Space,
} from "../../features/spaces/model/spaces";

/**
 * doi fork: the Mono layout's sidebar header: the current space's name, whose
 * menu renames it, picks its color and project groups, adds a space or
 * deletes it. The sidebar under it lists every thread of the space, and the
 * projects bar at the bottom switches spaces (see Sidebar.tsx).
 */
export function MonoSpaceHeader() {
  const { spaces, activeId } = useSpaces();
  const active = spaces.find((space) => space.id === activeId);
  const [menuAnchor, setMenuAnchor] = useState<PopoverAnchor>(null);
  const [renaming, setRenaming] = useState(false);
  const headerRef = useRef<HTMLButtonElement>(null);

  const addSpace = () => {
    const space = createSpace(`Space ${spaces.length + 1}`);
    saveActiveSpaceId(space.id);
    setMenuAnchor(null);
    setRenaming(true);
  };

  return (
    <>
      {active && renaming ? (
        <SpaceNameInput space={active} onDone={() => setRenaming(false)} />
      ) : active ? (
        <button
          ref={headerRef}
          type="button"
          data-tauri-drag-region="false"
          onClick={() => setMenuAnchor(headerRef.current)}
          className="flex min-w-0 items-center gap-1.5 rounded-md px-1 py-1 text-sm font-medium hover:bg-content/8"
        >
          <span className="truncate">{active.name}</span>
          <ChevronDown className="size-3.5 shrink-0 text-content/50" />
        </button>
      ) : (
        <button
          type="button"
          data-tauri-drag-region="false"
          onClick={addSpace}
          className="flex items-center gap-1.5 rounded-md px-1 py-1 text-sm font-medium text-content/70 hover:bg-content/8"
        >
          <Plus className="size-3.5" />
          New space
        </button>
      )}
      {menuAnchor && active ? (
        <SpaceMenu
          space={active}
          anchor={menuAnchor}
          onRename={() => {
            setMenuAnchor(null);
            setRenaming(true);
          }}
          onAddSpace={addSpace}
          onClose={() => setMenuAnchor(null)}
        />
      ) : null}
    </>
  );
}

function SpaceNameInput({
  space,
  onDone,
}: {
  space: Space;
  onDone: () => void;
}) {
  const [name, setName] = useState(space.name);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const commit = () => {
    const next = name.trim().slice(0, 40);
    if (next && next !== space.name) {
      updateSpace(space.id, (current) => ({ ...current, name: next }));
      // The space's Mono carries the bot's name, which follows the space's.
      if (space.monoId && findMono(space.monoId))
        updateMono(space.monoId, (mono) => ({
          ...mono,
          name: spaceMonoName({ name: next, hermesBot: space.hermesBot }),
        }));
    }
    onDone();
  };
  return (
    <input
      ref={input}
      value={name}
      maxLength={40}
      aria-label="Space name"
      data-tauri-drag-region="false"
      onChange={(event) => setName(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        } else if (event.key === "Escape") {
          event.preventDefault();
          onDone();
        }
      }}
      className="h-7 min-w-0 flex-1 rounded-md border border-content/10 bg-content/5 px-2 text-sm text-content outline-none ring-accent/40 focus:ring-1"
    />
  );
}

const MENU_ITEM =
  "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-content/85 hover:bg-content/8";

function SpaceMenu({
  space,
  anchor,
  onRename,
  onAddSpace,
  onClose,
}: {
  space: Space;
  anchor: PopoverAnchor;
  onRename: () => void;
  onAddSpace: () => void;
  onClose: () => void;
}) {
  const { spaces } = useSpaces();
  const groups = useMemo(() => loadProjectGroups(), []);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const toggleGroup = (groupId: string) => {
    updateSpace(space.id, (current) => ({
      ...current,
      groupIds: current.groupIds.includes(groupId)
        ? current.groupIds.filter((id) => id !== groupId)
        : [...current.groupIds, groupId],
    }));
  };

  return (
    <Popover
      anchor={anchor}
      side="bottom"
      align="start"
      width={280}
      onDismiss={onClose}
      role="menu"
      aria-label="Space options"
      className="p-2"
    >
      <button type="button" role="menuitem" onClick={onRename} className={MENU_ITEM}>
        <Pencil className="size-3.5 shrink-0" strokeWidth={1.75} />
        Rename
      </button>
      <div className="flex flex-wrap gap-1.5 px-2.5 py-2">
        {TAB_GROUP_COLORS.map((color, index) => (
          <button
            key={color}
            type="button"
            aria-label={`Color ${index + 1}`}
            onClick={() =>
              updateSpace(space.id, (current) => ({
                ...current,
                colorIndex: index,
              }))
            }
            className={`size-4 rounded-[4px] ${
              space.colorIndex === index
                ? "ring-2 ring-content/70 ring-offset-1 ring-offset-transparent"
                : ""
            }`}
            style={{ background: color }}
          />
        ))}
      </div>
      <div role="separator" className="my-1 h-px bg-content/10" />
      <div className="px-2.5 pb-1 pt-1.5 text-[11.5px] text-content/50">
        Project groups
      </div>
      {groups.length === 0 ? (
        <p className="px-2.5 pb-1.5 text-[12px] text-content/45">
          No groups yet. Create them in the Classic or Contexts layout.
        </p>
      ) : (
        groups.map((group) => {
          const owner = spaces.find((other) =>
            other.groupIds.includes(group.id),
          );
          const checked = owner?.id === space.id;
          return (
            <button
              key={group.id}
              type="button"
              role="menuitemcheckbox"
              aria-checked={checked}
              onClick={() => toggleGroup(group.id)}
              className={MENU_ITEM}
            >
              <span
                aria-hidden
                className="size-2.5 shrink-0 rounded-[3px]"
                style={{ background: projectGroupColor(group) }}
              />
              <span className="min-w-0 flex-1 truncate">{group.name}</span>
              {owner && !checked ? (
                <span className="shrink-0 text-[11px] text-content/40">
                  in {owner.name}
                </span>
              ) : null}
              <Check
                className={`size-3.5 shrink-0 ${checked ? "" : "invisible"}`}
              />
            </button>
          );
        })
      )}
      <div role="separator" className="my-1 h-px bg-content/10" />
      <button type="button" role="menuitem" onClick={onAddSpace} className={MENU_ITEM}>
        <Plus className="size-3.5 shrink-0" strokeWidth={1.75} />
        New space
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          if (!confirmDelete) {
            setConfirmDelete(true);
            return;
          }
          deleteSpace(space.id);
          onClose();
        }}
        className={`${MENU_ITEM} text-red-400`}
      >
        <Trash2 className="size-3.5 shrink-0" strokeWidth={1.75} />
        {confirmDelete ? "Click again to delete (groups stay)" : "Delete space…"}
      </button>
    </Popover>
  );
}
