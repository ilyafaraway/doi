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
  createMono,
  findMono,
  updateMono,
} from "../../features/monos/model/mono";
import {
  loadProjectGroups,
  projectGroupColor,
} from "../../features/projects/model/projectGroups";
import type { RecentProject } from "../../features/projects/model/recents";
import { TAB_GROUP_COLORS } from "../../features/workspace/model/tabGroups";
import {
  createSpace,
  deleteSpace,
  saveActiveSpaceId,
  spaceColor,
  spaceProjects,
  updateSpace,
  useSpaces,
  type Space,
} from "../../features/spaces/model/spaces";
import type { MonoRailProps } from "./MonoRailSection";

/**
 * doi fork: the Mono layout's sidebar. It is deliberately empty: a header
 * naming the current space (its menu edits the space) and, at the bottom,
 * the switcher between spaces. Picking a space opens its Mono's chat.
 */
export function MonoSpacesSidebar({
  recents,
  monos,
  monoViewActive,
}: {
  recents: readonly RecentProject[];
  monos?: MonoRailProps;
  monoViewActive: boolean;
}) {
  const { spaces, activeId } = useSpaces();
  const active = spaces.find((space) => space.id === activeId);
  const projectPaths = useMemo(
    () => recents.map((project) => project.path),
    [recents],
  );
  const [menuAnchor, setMenuAnchor] = useState<PopoverAnchor>(null);
  const [renaming, setRenaming] = useState(false);
  const headerRef = useRef<HTMLButtonElement>(null);

  /** The space's Mono, made on first use and given the space's projects. */
  const openSpace = (space: Space) => {
    saveActiveSpaceId(space.id);
    if (!monos) return;
    const projects = spaceProjects(space, projectPaths);
    let monoId = space.monoId && findMono(space.monoId) ? space.monoId : undefined;
    if (!monoId) {
      monoId = createMono(projects).id;
      updateMono(monoId, (mono) => ({ ...mono, name: space.name }));
      updateSpace(space.id, (current) => ({ ...current, monoId }));
    } else {
      updateMono(monoId, (mono) => ({ ...mono, projects }));
    }
    monos.onOpen(monoId);
  };

  // Arriving in the layout with nothing open shows the current space's Mono.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !active || !monos) return;
    opened.current = true;
    if (!monoViewActive) openSpace(active);
    // Only on arrival; later switches go through the switcher.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id, Boolean(monos)]);

  const addSpace = () => {
    const space = createSpace(`Space ${spaces.length + 1}`);
    openSpace(space);
    setRenaming(true);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        className="flex h-[39px] shrink-0 select-none items-center gap-1 pb-px pl-3 pr-3"
        data-tauri-drag-region="deep"
      >
        {active && renaming ? (
          <SpaceNameInput
            space={active}
            onDone={() => setRenaming(false)}
          />
        ) : active ? (
          <button
            ref={headerRef}
            type="button"
            data-tauri-drag-region="false"
            onClick={() => setMenuAnchor(headerRef.current)}
            className="flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-sm font-medium hover:bg-content/8"
          >
            <span
              aria-hidden
              className="size-2.5 shrink-0 rounded-[3px]"
              style={{ background: spaceColor(active) }}
            />
            <span className="truncate">{active.name}</span>
            <ChevronDown className="size-3.5 shrink-0 text-content/50" />
          </button>
        ) : (
          <span className="px-1.5 text-sm font-medium text-content/60">
            Spaces
          </span>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3">
        {!monos ? (
          <p className="px-1.5 pt-2 text-[12px] leading-relaxed text-content/50">
            Monos are turned off. Turn them on in Settings to use spaces.
          </p>
        ) : spaces.length === 0 ? (
          <div className="px-1.5 pt-2">
            <p className="text-[12px] leading-relaxed text-content/50">
              A space is one job or your own things: its project groups and
              one Mono you talk to.
            </p>
            <button
              type="button"
              onClick={addSpace}
              className="mt-3 flex items-center gap-1.5 rounded-md bg-content/8 px-2.5 py-1.5 text-[12.5px] text-content/85 hover:bg-content/12"
            >
              <Plus className="size-3.5" />
              New space
            </button>
          </div>
        ) : active && active.groupIds.length === 0 ? (
          <button
            type="button"
            onClick={() => setMenuAnchor(headerRef.current)}
            className="mt-1 px-1.5 text-left text-[12px] leading-relaxed text-content/45 hover:text-content/70"
          >
            No project groups in this space yet. Add them from the space menu.
          </button>
        ) : null}
      </div>

      <SpacesSwitcher
        spaces={spaces}
        activeId={activeId}
        monos={monos}
        onSelect={openSpace}
        onAdd={addSpace}
      />

      {menuAnchor && active ? (
        <SpaceMenu
          space={active}
          anchor={menuAnchor}
          projectPaths={projectPaths}
          onRename={() => {
            setMenuAnchor(null);
            setRenaming(true);
          }}
          onClose={() => setMenuAnchor(null)}
        />
      ) : null}
    </div>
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
      if (space.monoId)
        updateMono(space.monoId, (mono) => ({ ...mono, name: next }));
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

function SpaceMenu({
  space,
  anchor,
  projectPaths,
  onRename,
  onClose,
}: {
  space: Space;
  anchor: PopoverAnchor;
  projectPaths: readonly string[];
  onRename: () => void;
  onClose: () => void;
}) {
  const { spaces } = useSpaces();
  const groups = useMemo(() => loadProjectGroups(), []);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const toggleGroup = (groupId: string) => {
    const next = updateSpace(space.id, (current) => ({
      ...current,
      groupIds: current.groupIds.includes(groupId)
        ? current.groupIds.filter((id) => id !== groupId)
        : [...current.groupIds, groupId],
    }));
    // The Mono works on exactly the space's projects.
    if (next?.monoId)
      updateMono(next.monoId, (mono) => ({
        ...mono,
        projects: spaceProjects(next, projectPaths),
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
      <button
        type="button"
        role="menuitem"
        onClick={onRename}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-content/85 hover:bg-content/8"
      >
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
          No groups yet. Create them in the Focused or Contexts layout.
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
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-content/85 hover:bg-content/8"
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
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-red-400 hover:bg-content/8"
      >
        <Trash2 className="size-3.5 shrink-0" strokeWidth={1.75} />
        {confirmDelete
          ? "Click again to delete (groups and Mono stay)"
          : "Delete space…"}
      </button>
    </Popover>
  );
}

function SpacesSwitcher({
  spaces,
  activeId,
  monos,
  onSelect,
  onAdd,
}: {
  spaces: readonly Space[];
  activeId: string | undefined;
  monos?: MonoRailProps;
  onSelect: (space: Space) => void;
  onAdd: () => void;
}) {
  if (!monos) return null;
  return (
    <div className="flex h-[30px] shrink-0 items-center gap-1 px-2 pb-0.5">
      <div
        role="tablist"
        aria-label="Spaces"
        className="flex min-w-0 flex-1 items-center gap-1"
      >
        {spaces.map((space) => {
          const active = space.id === activeId;
          const unseen = space.monoId
            ? (monos.unseenCounts?.get(space.monoId) ?? 0)
            : 0;
          const status = space.monoId
            ? monos.states.get(space.monoId)?.status
            : undefined;
          return (
            <button
              key={space.id}
              type="button"
              role="tab"
              aria-selected={active}
              title={space.name}
              aria-label={unseen ? `${space.name}, ${unseen} new` : space.name}
              data-tauri-drag-region="false"
              onClick={() => onSelect(space)}
              className={`relative flex h-5 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md px-1 text-[11px] transition-[opacity,background-color] duration-200 ${
                active
                  ? "bg-content/10 opacity-100"
                  : "opacity-55 hover:bg-content/5 hover:opacity-100"
              }`}
            >
              <span
                aria-hidden
                className="size-2.5 shrink-0 rounded-[3px]"
                style={{ background: spaceColor(space) }}
              />
              <span className="truncate">{space.name}</span>
              {status === "working" ? (
                <span
                  aria-hidden
                  className="absolute right-1 top-0.5 size-1.5 rounded-full bg-accent"
                />
              ) : unseen > 0 ? (
                <span
                  aria-hidden
                  className="absolute -top-1 right-0 rounded-full bg-orange-400 px-1 text-[9px] font-bold leading-[13px] text-black"
                >
                  {unseen > 9 ? "9+" : unseen}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      <button
        type="button"
        title="New space"
        aria-label="New space"
        data-tauri-drag-region="false"
        onClick={onAdd}
        className="grid size-5 shrink-0 place-items-center rounded-md text-content/50 hover:bg-content/10 hover:text-content"
      >
        <Plus className="size-3.5" strokeWidth={1.75} />
      </button>
    </div>
  );
}
