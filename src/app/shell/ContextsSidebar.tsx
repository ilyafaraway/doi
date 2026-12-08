/**
 * doi fork: pieces of the "Contexts" layout's sidebar. A context is a project
 * group (or the projects outside any group). The title names the active one
 * and opens a picker of all groups; a strip under it lists the active
 * context's projects.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CurrentProjectIcon, useProjectLabel } from "../../features/projects/ui/CurrentProjectIcon";
import { ProjectMascot } from "../../features/projects/ui/ProjectMascot";
import {
  loadProjectGroupAssignments,
  loadProjectGroups,
  projectGroupColor,
  projectGroupIdForPath,
  reorderProjectGroups,
  setProjectGroupAssignment,
  updateProjectGroup,
  type ProjectGroup,
} from "../../features/projects/model/projectGroups";
import { useAnimatedReorder } from "../../shared/hooks/useAnimatedReorder";
import {
  loadProjectRailOrder,
  looksLikeProject,
  notifyProjectPathsChanged,
  projectRailItems,
  saveProjectRailOrder,
  sameProjectPath,
  subscribeProjectPathsChanged,
  type RecentProject,
} from "../../features/projects/model/recents";
import {
  loadContextLastProject,
  saveContextLastProject,
  UNGROUPED_CONTEXT,
} from "../../features/settings/model/contextsLayout";
import { ChevronDown, Folder, FolderPlus, Plus } from "../../shared/ui/icons";

export type ProjectContext = {
  /** The group's id, or UNGROUPED_CONTEXT. */
  id: string;
  group?: ProjectGroup;
  /** Its projects, in the rail's order. */
  projects: string[];
};

function useProjectGroupsState() {
  const [state, setState] = useState(() => {
    const groups = loadProjectGroups();
    return { groups, assignments: loadProjectGroupAssignments(groups) };
  });
  useEffect(
    () =>
      subscribeProjectPathsChanged(() => {
        const groups = loadProjectGroups();
        setState({ groups, assignments: loadProjectGroupAssignments(groups) });
      }),
    [],
  );
  return state;
}

/** The context `cwd` belongs to, and every context's projects. */
export function useProjectContexts(
  recents: RecentProject[],
  cwd: string,
  enabled: boolean,
) {
  const { groups, assignments } = useProjectGroupsState();
  const contexts = useMemo(() => {
    if (!enabled) return new Map<string, ProjectContext>();
    const byId = new Map<string, ProjectContext>();
    for (const group of groups)
      byId.set(group.id, { id: group.id, group, projects: [] });
    byId.set(UNGROUPED_CONTEXT, { id: UNGROUPED_CONTEXT, projects: [] });
    for (const { path } of projectRailItems(recents, cwd)) {
      const id = projectGroupIdForPath(path, assignments);
      (byId.get(id ?? UNGROUPED_CONTEXT) ?? byId.get(UNGROUPED_CONTEXT))!
        .projects.push(path);
    }
    return byId;
  }, [enabled, groups, assignments, recents, cwd]);
  const activeId =
    (looksLikeProject(cwd) && projectGroupIdForPath(cwd, assignments)) ||
    UNGROUPED_CONTEXT;
  const active = contexts.get(activeId) ?? contexts.get(UNGROUPED_CONTEXT);

  // Remember where each context was left, so switching back returns there.
  useEffect(() => {
    if (enabled && looksLikeProject(cwd)) saveContextLastProject(activeId, cwd);
  }, [enabled, activeId, cwd]);

  return { contexts, active };
}

/** The project to open when switching to a context. */
export function contextEntryProject(
  context: ProjectContext | undefined,
): string | undefined {
  if (!context?.projects.length) return undefined;
  const last = loadContextLastProject(context.id);
  return (
    (last && context.projects.find((path) => sameProjectPath(path, last))) ||
    context.projects[0]
  );
}

/** The sidebar title: the active context's name, and the open project's;
 * opens the context picker. */
export function ContextHeaderButton({
  context,
  cwd,
  open,
  onToggle,
}: {
  context?: ProjectContext;
  cwd: string;
  open: boolean;
  onToggle: () => void;
}) {
  const group = context?.group;
  const name = group?.name ?? "Projects";
  const projectLabel = useProjectLabel(cwd);
  const showProject = looksLikeProject(cwd) && cwd !== "~";
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={
        open
          ? "Close group picker"
          : showProject
            ? `${name} / ${projectLabel}: switch group`
            : `${name}: switch group`
      }
      title={open ? "Back to sessions" : "Switch group"}
      data-tauri-drag-region="false"
      onClick={onToggle}
      className="-ml-1.5 flex h-7 min-w-0 max-w-full items-center gap-2 rounded-md px-1.5 text-[13px] font-semibold leading-tight hover:bg-content/8 aria-expanded:bg-content/8"
    >
      <span className="grid size-4 shrink-0 place-items-center">
        {group ? (
          <ProjectMascot
            project={group.id}
            color={projectGroupColor(group)}
            name={group.mascot ?? null}
            className="size-3"
          />
        ) : (
          <Folder className="size-3.5 text-content/55" strokeWidth={1.75} />
        )}
      </span>
      <span className="min-w-0 truncate">
        {showProject ? (
          <>
            <span className="text-content/50">{name}</span>
            <span className="text-content/50"> / </span>
            {projectLabel}
          </>
        ) : (
          name
        )}
      </span>
      <ChevronDown
        className={`size-3.5 shrink-0 text-content/45 transition-transform ${open ? "rotate-180" : ""}`}
        strokeWidth={1.75}
      />
    </button>
  );
}

type MenuOpener = (
  path: string,
  x: number,
  y: number,
  trigger: HTMLElement,
) => void;

type SortableHandle = ReturnType<typeof useAnimatedReorder>;

/** Mirrors `ProjectRail.tsx`'s own `reorderSubset`: the full rail order, with
 * this subset's slots refilled in its new sequence. */
function reorderRailSubset(
  fullOrder: string[],
  subsetOrder: string[],
  subsetPaths: Set<string>,
): string[] {
  const next: string[] = [];
  let index = 0;
  for (const path of fullOrder) {
    if (!subsetPaths.has(path)) {
      next.push(path);
      continue;
    }
    if (index < subsetOrder.length) next.push(subsetOrder[index++]);
  }
  return next;
}

/**
 * The context picker: every group as a plain heading with its projects under
 * it, then the projects outside any group. A heading switches to its group;
 * right-click opens the group's menu (rename, color, delete). Both groups and
 * projects can be dragged to reorder; dragging a project onto another
 * group's section moves it there.
 */
export function ContextPicker({
  contexts,
  activeId,
  cwd,
  busyPaths,
  onActivate,
  onSelectProject,
  onProjectContextMenu,
  onGroupContextMenu,
  onAddProjectToGroup,
  onClose,
}: {
  contexts: ReadonlyMap<string, ProjectContext>;
  activeId?: string;
  cwd: string;
  busyPaths?: Iterable<string>;
  onActivate: (contextId: string) => void;
  onSelectProject: (path: string) => void;
  onProjectContextMenu: MenuOpener;
  onGroupContextMenu: (groupId: string, x: number, y: number) => void;
  onAddProjectToGroup?: (groupId: string) => void;
  /** Escape, or the opt-right shortcut, leaves the picker without choosing. */
  onClose?: () => void;
}) {
  const busy = [...(busyPaths ?? [])];
  const isBusy = (path: string) =>
    busy.some((candidate) => sameProjectPath(candidate, path));
  // Groups first, in their saved order; loose projects last.
  const ordered = useMemo(() => {
    const list = [...contexts.values()].filter(
      (context) => context.group || context.projects.length > 0,
    );
    list.sort((a, b) => Number(!a.group) - Number(!b.group));
    return list;
  }, [contexts]);
  const groupIds = ordered.flatMap((context) =>
    context.group ? [context.group.id] : [],
  );
  const groupSortable = useAnimatedReorder(groupIds, reorderProjectGroups, "y");

  // The projects a keyboard arrow can actually land on: every expanded
  // group's projects, in the same order they're drawn below.
  const flatVisible = useMemo(() => {
    const list: string[] = [];
    for (const context of ordered) {
      if (!context.group || !context.group.collapsed) list.push(...context.projects);
    }
    return list;
  }, [ordered]);
  const [focusedPath, setFocusedPath] = useState<string | null>(null);
  useEffect(() => {
    setFocusedPath((prev) => {
      if (prev && flatVisible.some((path) => sameProjectPath(path, prev))) {
        return prev;
      }
      const current = flatVisible.find((path) => sameProjectPath(path, cwd));
      return current ?? flatVisible[0] ?? null;
    });
  }, [flatVisible, cwd]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (flatVisible.length === 0) return;
        e.preventDefault();
        e.stopPropagation();
        const delta = e.key === "ArrowDown" ? 1 : -1;
        setFocusedPath((prev) => {
          const index = prev
            ? flatVisible.findIndex((path) => sameProjectPath(path, prev))
            : -1;
          const next =
            (index + delta + flatVisible.length) % flatVisible.length;
          return flatVisible[next] ?? prev;
        });
        return;
      }
      if (e.key === "Enter") {
        if (!focusedPath) return;
        e.preventDefault();
        e.stopPropagation();
        onSelectProject(focusedPath);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose?.();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [flatVisible, focusedPath, onSelectProject, onClose]);

  // Shared across every section's project list, so dropping one onto another
  // group can find it and light it up while the pointer is over it.
  const sectionRefs = useRef(new Map<string, HTMLElement>());
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const registerSectionRef = useCallback(
    (id: string, el: HTMLElement | null) => {
      if (el) sectionRefs.current.set(id, el);
      else sectionRefs.current.delete(id);
    },
    [],
  );
  const hitTest = useCallback((x: number, y: number, excludeId: string) => {
    for (const [id, el] of sectionRefs.current) {
      if (id === excludeId) continue;
      const rect = el.getBoundingClientRect();
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
        return id;
      }
    }
    return undefined;
  }, []);
  const moveProjectToSection = useCallback((path: string, sectionId: string) => {
    setProjectGroupAssignment(
      path,
      sectionId === UNGROUPED_CONTEXT ? null : sectionId,
    );
  }, []);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-none px-2 pb-2 pt-1">
      {ordered.map((context) => (
        <ContextPickerSection
          key={context.id || "unassigned"}
          context={context}
          active={context.id === activeId}
          cwd={cwd}
          focusedPath={focusedPath}
          isBusy={isBusy}
          onActivate={onActivate}
          onSelectProject={onSelectProject}
          onProjectContextMenu={onProjectContextMenu}
          onGroupContextMenu={onGroupContextMenu}
          groupSortable={groupSortable}
          registerSectionRef={registerSectionRef}
          hitTest={hitTest}
          dropTargetId={dropTargetId}
          onDropTargetChange={setDropTargetId}
          onMoveProjectToSection={moveProjectToSection}
          onAddProjectToGroup={onAddProjectToGroup}
        />
      ))}
    </div>
  );
}

function ContextPickerSection({
  context,
  active,
  cwd,
  focusedPath,
  isBusy,
  onActivate,
  onSelectProject,
  onProjectContextMenu,
  onGroupContextMenu,
  groupSortable,
  registerSectionRef,
  hitTest,
  dropTargetId,
  onDropTargetChange,
  onMoveProjectToSection,
  onAddProjectToGroup,
}: {
  context: ProjectContext;
  active: boolean;
  cwd: string;
  focusedPath: string | null;
  isBusy: (path: string) => boolean;
  onActivate: (contextId: string) => void;
  onSelectProject: (path: string) => void;
  onProjectContextMenu: MenuOpener;
  onGroupContextMenu: (groupId: string, x: number, y: number) => void;
  groupSortable: SortableHandle;
  registerSectionRef: (id: string, el: HTMLElement | null) => void;
  hitTest: (x: number, y: number, excludeId: string) => string | undefined;
  dropTargetId: string | null;
  onDropTargetChange: (id: string | null) => void;
  onMoveProjectToSection: (path: string, sectionId: string) => void;
  onAddProjectToGroup?: (groupId: string) => void;
}) {
  const group = context.group;
  const expanded = !group || !group.collapsed;
  const isDropTarget = dropTargetId === context.id;
  const sortable = useAnimatedReorder<string>(
    context.projects,
    (ids) => {
      const next = reorderRailSubset(
        loadProjectRailOrder(),
        ids,
        new Set(ids),
      );
      saveProjectRailOrder(next);
      notifyProjectPathsChanged();
    },
    "y",
    {
      onMove: (_path, event) => {
        const target = hitTest(event.clientX, event.clientY, context.id);
        onDropTargetChange(target ?? null);
        return target != null;
      },
      onDrop: (path, event) => {
        const target = hitTest(event.clientX, event.clientY, context.id);
        if (!target) return false;
        onMoveProjectToSection(path, target);
        return true;
      },
      onEnd: () => onDropTargetChange(null),
    },
  );

  return (
    <section
      aria-label={group?.name ?? "Unassigned"}
      ref={(el) => {
        registerSectionRef(context.id, el);
        if (group) groupSortable.setItemRef(group.id, el);
      }}
      className={`rounded-lg transition-colors ${group ? "reorder-item" : ""} ${
        isDropTarget ? "bg-content/8 ring-1 ring-inset ring-content/20" : ""
      }`}
    >
      <div
        className="flex h-7 items-stretch"
        onPointerDown={
          group
            ? (event) => groupSortable.onItemPointerDown(group.id, event)
            : undefined
        }
      >
        <button
          type="button"
          title={
            context.projects.length
              ? `Switch to ${group?.name ?? "Unassigned"}`
              : "No projects in this group yet"
          }
          onClick={() => {
            if (group && groupSortable.consumeClick()) return;
            onActivate(context.id);
          }}
          onContextMenu={(event) => {
            if (!group) return;
            event.preventDefault();
            onGroupContextMenu(group.id, event.clientX, event.clientY);
          }}
          className={`flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-[12px] font-semibold hover:bg-content/6 ${
            active ? "text-content" : "text-content/50"
          }`}
        >
          <span className="grid size-4 shrink-0 place-items-center">
            {group ? (
              <ProjectMascot
                project={group.id}
                color={projectGroupColor(group)}
                name={group.mascot ?? null}
                className="size-3"
              />
            ) : (
              <Folder className="size-3.5" strokeWidth={1.75} />
            )}
          </span>
          <span className="min-w-0 flex-1 truncate">
            {group?.name ?? "Unassigned"}
          </span>
        </button>
        {group && onAddProjectToGroup ? (
          <button
            type="button"
            data-no-drag
            aria-label={`Add project to ${group.name}`}
            title="Add project"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onAddProjectToGroup(group.id);
            }}
            className="grid size-7 shrink-0 place-items-center rounded-md text-content/45 hover:bg-content/8 hover:text-content"
          >
            <Plus className="size-3.5" strokeWidth={1.75} />
          </button>
        ) : null}
        {group ? (
          <button
            type="button"
            data-no-drag
            aria-expanded={expanded}
            aria-label={
              expanded ? `Collapse ${group.name}` : `Expand ${group.name}`
            }
            title={expanded ? "Collapse" : "Expand"}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              updateProjectGroup(group.id, (current) => ({
                ...current,
                collapsed: !current.collapsed,
              }));
            }}
            className="grid size-7 shrink-0 place-items-center rounded-md text-content/45 hover:bg-content/8 hover:text-content"
          >
            <ChevronDown
              className={`size-3.5 transition-transform ${expanded ? "" : "-rotate-90"}`}
              strokeWidth={1.75}
            />
          </button>
        ) : null}
      </div>
      {expanded ? (
        context.projects.length === 0 ? (
          <p className="pl-8 text-[11px] leading-6 text-content/35">
            Empty. Right-click a project → Move to group
          </p>
        ) : (
          <div className="flex flex-col gap-px p-0.5">
            {context.projects.map((path) => (
              <PickerProjectRow
                key={path}
                path={path}
                current={sameProjectPath(path, cwd)}
                focused={Boolean(focusedPath) && sameProjectPath(path, focusedPath!)}
                busy={isBusy(path)}
                sortable={sortable}
                onSelect={onSelectProject}
                onContextMenu={onProjectContextMenu}
              />
            ))}
          </div>
        )
      ) : null}
    </section>
  );
}

function PickerProjectRow({
  path,
  current,
  focused,
  busy,
  sortable,
  onSelect,
  onContextMenu,
}: {
  path: string;
  current: boolean;
  focused: boolean;
  busy: boolean;
  sortable: SortableHandle;
  onSelect: (path: string) => void;
  onContextMenu: MenuOpener;
}) {
  const label = useProjectLabel(path);
  return (
    <button
      type="button"
      title={path}
      aria-current={current || undefined}
      ref={(el) => sortable.setItemRef(path, el)}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        sortable.onItemPointerDown(path, event);
      }}
      onClick={() => {
        if (sortable.consumeClick()) return;
        onSelect(path);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onContextMenu(path, event.clientX, event.clientY, event.currentTarget);
      }}
      className={`reorder-item flex h-7 min-w-0 touch-none items-center gap-2 rounded-md pl-8 pr-2 text-left text-[13px] ${
        current
          ? "bg-content/8 text-content"
          : "text-content/70 hover:bg-content/5 hover:text-content"
      } ${focused && !current ? "ring-1 ring-inset ring-content/25" : ""}`}
    >
      <CurrentProjectIcon
        cwd={path}
        busy={busy}
        className="size-4"
        mascotClassName="size-2.5"
      />
      <span className="min-w-0 truncate">{label}</span>
    </button>
  );
}

/** The picker's foot: open a folder as a project, or start a group. */
export function ContextPickerFooter({
  onOpenProject,
  onNewGroup,
}: {
  onOpenProject?: () => void;
  onNewGroup: (x: number, y: number) => void;
}) {
  const buttonClass =
    "flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 text-[12px] text-content/55 hover:bg-content/8 hover:text-content";
  return (
    <div className="flex h-[30px] shrink-0 items-center gap-1 px-2 pb-0.5">
      {onOpenProject ? (
        <button type="button" onClick={onOpenProject} className={buttonClass}>
          <Plus className="size-3.5 shrink-0" strokeWidth={1.75} />
          <span className="truncate">Open project</span>
        </button>
      ) : null}
      <button
        type="button"
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          onNewGroup(rect.left, rect.top);
        }}
        className={buttonClass}
      >
        <FolderPlus className="size-3.5 shrink-0" strokeWidth={1.75} />
        <span className="truncate">New group</span>
      </button>
    </div>
  );
}
