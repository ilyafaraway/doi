import {
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { projectName } from "../../../shared/lib/paths";
import {
  CheckCircle,
  ChevronDown,
  ChevronRight,
  Clock,
  Loader,
  X,
} from "../../../shared/ui/icons";
import { IconButton } from "../../../app/shell/TitleBar";
import { getSession, type SessionSummary } from "../../sessions/data/sessionStore";
import {
  sessionDisplayTitle,
  type Session,
} from "../../sessions/model/session";
import { requestAddToChat } from "../../sessions/model/quoteDraft";
import { findMono, monosSnapshot, subscribeMonos } from "../../monos/model/mono";
import { useSpaces } from "../model/spaces";
import {
  collectSpaceTasks,
  groupSpaceTasks,
  lastReplyText,
  liveThreadState,
  parseTaskResult,
  saveSpaceTasksOpen,
  spaceTaskState,
  taskMention,
  threadFailed,
  type SpaceTaskState,
  useSpaceTasksOpen,
  type TaskResult,
} from "../model/spaceTasks";

/**
 * doi fork: Mono layout — the Tasks panel beside the main area: what the
 * active space's Mono started, by where each stands.
 */

type TaskView = {
  id: string;
  title: string;
  projects: string[];
  threadCount: number;
  state: SpaceTaskState;
  updatedAt: number;
  result?: TaskResult;
};

/** Last replies of closed threads, read once per change. */
const replyCache = new Map<
  string,
  { updatedAt: number; text?: string; failed?: boolean }
>();
/** How many closed tasks' last replies are looked up. */
const LOOKUP_LIMIT = 30;

const SECTION: Record<SpaceTaskState, { label: string; icon: ReactNode }> = {
  needs: {
    label: "Needs you",
    icon: <Clock className="size-3.5 shrink-0 text-amber-400" strokeWidth={1.75} />,
  },
  working: {
    label: "Working",
    icon: (
      <Loader
        className="size-3.5 shrink-0 animate-spin text-content/55 motion-reduce:animate-none"
        strokeWidth={1.75}
      />
    ),
  },
  done: {
    label: "Done",
    icon: (
      <CheckCircle
        className="size-3.5 shrink-0 text-emerald-400/90"
        strokeWidth={1.75}
      />
    ),
  },
};

export function SpaceTasksPanel(props: PanelProps) {
  return useSpaceTasksOpen() ? <TasksPanelBody {...props} /> : null;
}

type PanelProps = {
  /** Open sessions, live. */
  sessions: readonly Session[];
  /** Saved threads of the space's projects, open ones included. */
  history: readonly SessionSummary[];
  activeSessionId?: string;
  onOpenSession: (sessionId: string) => void | Promise<void>;
};

function TasksPanelBody({
  sessions,
  history,
  activeSessionId,
  onOpenSession,
}: PanelProps) {
  const { spaces, activeId } = useSpaces();
  const space = spaces.find((item) => item.id === activeId);
  useSyncExternalStore(subscribeMonos, monosSnapshot, () => "");
  const monoChatId = space?.monoId
    ? findMono(space.monoId)?.sessionId
    : undefined;

  const trees = useMemo(
    () =>
      monoChatId
        ? collectSpaceTasks(
            [monoChatId],
            history.filter((row) => !row.archived),
          )
        : [],
    [history, monoChatId],
  );

  // Closed tasks: their last reply comes from storage, a few at a time.
  const [replyRevision, setReplyRevision] = useState(0);
  const lookupKey = trees
    .filter((tree) => !sessions.some((item) => item.id === tree.root.id))
    .sort((a, b) => b.root.updatedAt - a.root.updatedAt)
    .slice(0, LOOKUP_LIMIT)
    .map((tree) => `${tree.root.id}:${tree.root.updatedAt}`)
    .join(",");
  useEffect(() => {
    if (!lookupKey) return;
    let cancelled = false;
    const wanted = lookupKey.split(",").map((entry) => {
      const at = entry.lastIndexOf(":");
      return { id: entry.slice(0, at), updatedAt: Number(entry.slice(at + 1)) };
    });
    void (async () => {
      let changed = false;
      for (const { id, updatedAt } of wanted) {
        if (cancelled) return;
        if (replyCache.get(id)?.updatedAt === updatedAt) continue;
        try {
          const session = await getSession(id);
          replyCache.set(id, {
            updatedAt,
            text: session ? lastReplyText(session.blocks) : undefined,
            failed: session ? threadFailed(session.blocks) : false,
          });
          changed = true;
        } catch {
          // Shown without its RESULT lines.
        }
      }
      if (!cancelled && changed) setReplyRevision((value) => value + 1);
    })();
    return () => {
      cancelled = true;
    };
  }, [lookupKey]);

  const groups = useMemo(() => {
    const live = new Map(sessions.map((item) => [item.id, item]));
    const views = trees.map((tree): TaskView => {
      const members = [tree.root, ...tree.threads];
      const rootLive = live.get(tree.root.id);
      const reply = rootLive
        ? lastReplyText(rootLive.blocks)
        : replyCache.get(tree.root.id)?.text;
      const result = rootLive?.busy ? undefined : parseTaskResult(reply);
      return {
        id: tree.root.id,
        title: sessionDisplayTitle(tree.root.title, tree.root.harness),
        projects: [...new Set(members.map((member) => projectName(member.cwd)))],
        threadCount: members.length,
        state: spaceTaskState(
          members.map((member) => liveThreadState(live.get(member.id))),
          result,
          rootLive
            ? !rootLive.busy && threadFailed(rootLive.blocks)
            : replyCache.get(tree.root.id)?.failed,
        ),
        updatedAt: Math.max(...members.map((member) => member.updatedAt || 0)),
        result,
      };
    });
    return groupSpaceTasks(views);
    // replyRevision: the cache is read here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trees, sessions, replyRevision]);

  const [doneOpen, setDoneOpen] = useState(false);

  // "@": open the Mono's chat, then put the mention in its composer once its
  // pane is the one shown.
  const [pendingMention, setPendingMention] = useState<string>();
  useEffect(() => {
    if (!pendingMention || !monoChatId || activeSessionId !== monoChatId)
      return;
    const timer = window.setTimeout(() => {
      requestAddToChat(pendingMention, "plain");
      setPendingMention(undefined);
    }, 60);
    return () => window.clearTimeout(timer);
  }, [pendingMention, activeSessionId, monoChatId]);
  useEffect(() => {
    if (!pendingMention) return;
    const timer = window.setTimeout(() => setPendingMention(undefined), 5000);
    return () => window.clearTimeout(timer);
  }, [pendingMention]);
  const mention = monoChatId
    ? (task: TaskView) => {
        const text = taskMention(task);
        if (activeSessionId === monoChatId) requestAddToChat(text, "plain");
        else {
          setPendingMention(text);
          void onOpenSession(monoChatId);
        }
      }
    : undefined;

  const total = groups.needs.length + groups.working.length + groups.done.length;
  const card = (task: TaskView) => (
    <TaskCard
      key={task.id}
      task={task}
      active={task.id === activeSessionId}
      onOpen={() => void onOpenSession(task.id)}
      onMention={mention ? () => mention(task) : undefined}
    />
  );
  return (
    <aside
      aria-label="Tasks"
      className="flex h-full w-[320px] shrink-0 flex-col overflow-hidden border-l border-stroke"
    >
      <header className="flex h-10 shrink-0 items-center gap-1 border-b border-stroke pr-2 pl-4">
        <h3 className="min-w-0 flex-1 truncate text-[13px] font-medium text-content">
          Tasks
          {space ? (
            <span className="ml-1.5 font-normal text-content/45">
              {space.name}
            </span>
          ) : null}
        </h3>
        <IconButton label="Close tasks" onClick={() => saveSpaceTasksOpen(false)}>
          <X className="size-3.5" strokeWidth={1.75} />
        </IconButton>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {total === 0 ? (
          <p className="px-2 py-6 text-center text-[12px] text-content/45">
            {monoChatId
              ? "No tasks yet. Threads this space's Mono starts show up here."
              : "This space's Mono has not started anything yet."}
          </p>
        ) : null}
        {(["needs", "working"] as const).map((state) =>
          groups[state].length ? (
            <section key={state} className="mb-2">
              <SectionLabel state={state} count={groups[state].length} />
              <div className="flex flex-col gap-1.5">{groups[state].map(card)}</div>
            </section>
          ) : null,
        )}
        {groups.done.length ? (
          <section>
            <button
              type="button"
              aria-expanded={doneOpen}
              onClick={() => setDoneOpen(!doneOpen)}
              className="flex w-full items-center rounded-md text-left hover:bg-content/5"
            >
              <SectionLabel state="done" count={groups.done.length} />
              {doneOpen ? (
                <ChevronDown className="mr-2 size-3.5 text-content/45" strokeWidth={1.75} />
              ) : (
                <ChevronRight className="mr-2 size-3.5 text-content/45" strokeWidth={1.75} />
              )}
            </button>
            {doneOpen ? (
              <div className="flex flex-col gap-1.5">{groups.done.map(card)}</div>
            ) : null}
          </section>
        ) : null}
      </div>
    </aside>
  );
}

function SectionLabel({ state, count }: { state: SpaceTaskState; count: number }) {
  return (
    <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 px-2 text-[12px] font-medium text-content/50">
      {SECTION[state].icon}
      <span className="truncate">{SECTION[state].label}</span>
      <span className="text-content/35">{count}</span>
    </div>
  );
}

const RESULT_LINES: [keyof TaskResult, string][] = [
  ["done", "Done"],
  ["needsYou", "Needs you"],
  ["risk", "Risk"],
  ["links", "Links"],
];

function TaskCard({
  task,
  active,
  onOpen,
  onMention,
}: {
  task: TaskView;
  active: boolean;
  onOpen: () => void;
  onMention?: () => void;
}) {
  const lines = task.result
    ? RESULT_LINES.filter(([key]) => task.result?.[key])
    : [];
  return (
    <div
      role="button"
      tabIndex={0}
      data-space-task={task.id}
      aria-pressed={active}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
      className={`group relative flex min-w-0 cursor-default flex-col gap-0.5 rounded-xl border px-3 py-2 text-left transition-colors hover:border-content/20 hover:bg-content/5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
        active ? "border-content/20 bg-content/5" : "border-content/10"
      }`}
    >
      <div className="flex min-w-0 items-center gap-2">
        {SECTION[task.state].icon}
        <span className="min-w-0 flex-1 truncate text-[13px] text-content">
          {task.title}
        </span>
        {onMention ? (
          <button
            type="button"
            title="Mention in the Mono's chat"
            aria-label={`Mention ${task.title} in the Mono's chat`}
            onClick={(event) => {
              event.stopPropagation();
              onMention();
            }}
            className="grid size-5 shrink-0 place-items-center rounded-md text-[12px] text-content/45 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-content/10 hover:text-content focus-visible:opacity-100"
          >
            @
          </button>
        ) : null}
      </div>
      <div className="truncate pl-[22px] text-[12px] text-content/50">
        {task.projects.join(", ")}
        {" · "}
        {task.threadCount === 1 ? "1 thread" : `${task.threadCount} threads`}
      </div>
      {lines.length ? (
        <div className="mt-1 flex flex-col gap-0.5 pl-[22px] text-[12px] leading-snug">
          {lines.map(([key, label]) => (
            <div key={key} className="line-clamp-2 min-w-0 text-content/70">
              <span className="text-content/45">{label}: </span>
              {task.result?.[key]}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
