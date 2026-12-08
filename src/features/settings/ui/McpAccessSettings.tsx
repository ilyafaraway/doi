// doi fork: per-project MCP access. A list of connections doi keeps itself,
// and a table of which project or group may use each one.
import { ask } from "@tauri-apps/plugin-dialog";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from "react";
import { Modal } from "../../../shared/ui/Modal";
import { Plus, RefreshCw } from "../../../shared/ui/icons";
import { pathKey, projectName } from "../../../shared/lib/paths";
import {
  isRemoteProjectPath,
  projectRailItems,
  subscribeProjectPathsChanged,
  type RecentProject,
} from "../../projects/model/recents";
import {
  loadProjectGroupAssignments,
  loadProjectGroups,
  type ProjectGroup,
} from "../../projects/model/projectGroups";
import { providerAccountLabel } from "../../providers/model/providerAccounts";
import {
  CLAUDE_AI_CONNECTORS,
  addMcpVaultEntry,
  grantedIds,
  groupGrantKey,
  importMcpVaultCandidate,
  listMcpVault,
  listMcpVaultCandidates,
  mcpAccessEnabled,
  projectGrantKey,
  removeMcpVaultEntry,
  setGrant,
  setMcpAccessEnabled,
  setMcpVaultOwner,
  subscribeMcpAccess,
  type McpVaultCandidate,
  type McpVaultEntry,
} from "../model/mcpAccess";

const BUTTON =
  "inline-flex items-center gap-1.5 rounded-md border border-stroke px-2.5 py-1 text-xs hover:bg-content/5 disabled:opacity-50";
const SELECT =
  "rounded border border-stroke bg-background-base px-1.5 py-1 text-xs text-content";

type Column = { id: string; name: string; ownerGroupId?: string };

function useAccessVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => setVersion((value) => value + 1);
    const offAccess = subscribeMcpAccess(bump);
    const offProjects = subscribeProjectPathsChanged(bump);
    return () => {
      offAccess();
      offProjects();
    };
  }, []);
  return version;
}

export function McpAccessSettings({
  cwd,
  recents,
}: {
  cwd: string;
  recents?: RecentProject[];
}) {
  const version = useAccessVersion();
  const [entries, setEntries] = useState<McpVaultEntry[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<"add" | "import" | null>(null);

  const reload = useCallback(async () => {
    try {
      const list = await listMcpVault();
      setEntries(Array.isArray(list) ? list : []);
      setError("");
    } catch (cause) {
      setError(String(cause));
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const enabled = mcpAccessEnabled();
  // `version` re-reads groups and grants after any change.
  const { groups, sections } = useMemo(() => {
    void version;
    const groups = loadProjectGroups();
    const assignments = loadProjectGroupAssignments(groups);
    const byGroup = new Map<string, string[]>();
    const ungrouped: string[] = [];
    for (const { path } of projectRailItems(recents ?? [], cwd)) {
      if (isRemoteProjectPath(path)) continue;
      const groupId = assignments[pathKey(path)];
      const group = groupId && groups.find((g) => g.id === groupId);
      if (group) byGroup.set(group.id, [...(byGroup.get(group.id) ?? []), path]);
      else ungrouped.push(path);
    }
    const sections: { group?: ProjectGroup; projects: string[] }[] = groups.map(
      (group) => ({ group, projects: byGroup.get(group.id) ?? [] }),
    );
    if (ungrouped.length) sections.push({ projects: ungrouped });
    return { groups, sections };
  }, [version, recents, cwd]);

  const columns: Column[] = [
    { id: CLAUDE_AI_CONNECTORS, name: "claude.ai" },
    ...entries.map((entry) => ({
      id: entry.id,
      name: entry.name,
      ownerGroupId: entry.ownerGroupId,
    })),
  ];
  const groupName = (id?: string) =>
    groups.find((group) => group.id === id)?.name ?? "a removed group";

  async function remove(entry: McpVaultEntry) {
    if (
      !(await ask(
        `Remove ${entry.name}? Every project loses access to it.`,
        { title: "Remove MCP connection" },
      ))
    )
      return;
    setBusy(true);
    try {
      await removeMcpVaultEntry(entry.id);
      await reload();
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function changeOwner(entry: McpVaultEntry, ownerGroupId: string) {
    setBusy(true);
    try {
      await setMcpVaultOwner(entry.id, ownerGroupId || undefined);
      await reload();
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      id="setting-mcp-access"
      data-setting-id="mcp-access"
      className="space-y-5"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold">Project access</h2>
          <p className="mt-1 max-w-xl text-xs text-content/55">
            When on, Claude Code and Codex sessions get only the connections
            ticked for their project or its group. New projects get nothing.
            Cursor and other agents still read their own config files.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-label="Only granted MCP connections"
          aria-checked={enabled}
          onClick={() => setMcpAccessEnabled(!enabled)}
          className={`relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors ${enabled ? "bg-accent" : "bg-content/20"}`}
        >
          <span
            className={`absolute top-0.5 size-4 rounded-full bg-white shadow transition-all ${enabled ? "left-[18px]" : "left-0.5"}`}
          />
        </button>
      </div>

      {error ? (
        <p
          role="alert"
          className="rounded-md border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-400"
        >
          {error}
        </p>
      ) : null}

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-[13px] font-medium">Connections</h3>
          <div className="flex gap-2">
            <button
              type="button"
              className={BUTTON}
              onClick={() => setDialog("import")}
            >
              <RefreshCw className="size-3.5" />
              Import existing
            </button>
            <button
              type="button"
              className={BUTTON}
              onClick={() => setDialog("add")}
            >
              <Plus className="size-3.5" />
              Add
            </button>
          </div>
        </div>
        {entries.length === 0 ? (
          <p className="text-xs text-content/55">
            No connections yet. Import the servers you already use, or add a
            new one.
          </p>
        ) : (
          <div className="overflow-hidden rounded-xl border border-content/10 bg-content/3">
            {entries.map((entry) => (
              <div
                key={entry.id}
                className="flex flex-wrap items-center gap-3 border-b border-content/5 px-4 py-2.5 last:border-b-0"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium">{entry.name}</div>
                  <div className="text-[11px] text-content/45">
                    {entry.transport}
                    {entry.source ? ` · ${entry.source}` : ""}
                  </div>
                </div>
                <label className="text-xs text-content/55">
                  Only for{" "}
                  <select
                    aria-label={`Group allowed to use ${entry.name}`}
                    className={SELECT}
                    disabled={busy}
                    value={entry.ownerGroupId ?? ""}
                    onChange={(event) =>
                      void changeOwner(entry, event.target.value)
                    }
                  >
                    <option value="">any group</option>
                    {groups.map((group) => (
                      <option key={group.id} value={group.id}>
                        {group.name}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  className={BUTTON}
                  disabled={busy}
                  onClick={() => void remove(entry)}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
        <p className="text-[11px] text-content/40">
          Configs, including tokens, are kept in the macOS Keychain. “Only for”
          locks a connection to one group, so a project from another job can
          never be given it.
        </p>
      </div>

      <div className="space-y-2">
        <h3 className="text-[13px] font-medium">Who can use what</h3>
        <div className="overflow-x-auto rounded-xl border border-content/10">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-content/10 text-content/55">
                <th className="px-3 py-2 text-left font-normal">
                  Group / project
                </th>
                {columns.map((column) => (
                  <th
                    key={column.id}
                    className="px-2 py-2 text-center font-normal whitespace-nowrap"
                    title={
                      column.id === CLAUDE_AI_CONNECTORS
                        ? "Connectors added on claude.ai for the Claude account this project uses"
                        : column.ownerGroupId
                          ? `Only for ${groupName(column.ownerGroupId)}`
                          : undefined
                    }
                  >
                    {column.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sections.map((section) => (
                <AccessSection
                  key={section.group?.id ?? "ungrouped"}
                  group={section.group}
                  projects={section.projects}
                  columns={columns}
                  groupName={groupName}
                  disabled={!enabled}
                />
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-[11px] text-content/40">
          A tick on a group covers every project in it. Changes apply to new
          and restarted chats. claude.ai is the connectors of the Claude
          account the project runs on (Gmail, Drive and so on).
        </p>
      </div>

      {dialog === "add" ? (
        <AddConnectionModal
          groups={groups}
          onClose={() => setDialog(null)}
          onAdded={reload}
        />
      ) : null}
      {dialog === "import" ? (
        <ImportModal
          cwd={cwd}
          groups={groups}
          onClose={() => setDialog(null)}
          onImported={reload}
        />
      ) : null}
    </section>
  );
}

function AccessSection({
  group,
  projects,
  columns,
  groupName,
  disabled,
}: {
  group?: ProjectGroup;
  projects: string[];
  columns: Column[];
  groupName: (id?: string) => string;
  disabled: boolean;
}) {
  const groupIds = group ? grantedIds(groupGrantKey(group.id)) : [];
  const blocked = (column: Column) =>
    column.ownerGroupId !== undefined && column.ownerGroupId !== group?.id;
  return (
    <>
      <tr className="border-b border-content/5 bg-content/3">
        <td className="px-3 py-1.5 font-medium">
          {group ? group.name : "No group"}
        </td>
        {columns.map((column) =>
          group ? (
            <td key={column.id} className="px-2 py-1.5 text-center">
              <input
                type="checkbox"
                aria-label={`${group.name}: ${column.name}`}
                disabled={disabled || blocked(column)}
                title={
                  blocked(column)
                    ? `Only for ${groupName(column.ownerGroupId)}`
                    : undefined
                }
                checked={groupIds.includes(column.id)}
                onChange={(event) =>
                  setGrant(groupGrantKey(group.id), column.id, event.target.checked)
                }
              />
            </td>
          ) : (
            <td key={column.id} />
          ),
        )}
      </tr>
      {projects.map((path) => {
        const own = grantedIds(projectGrantKey(path));
        return (
          <tr key={path} className="border-b border-content/5 last:border-b-0">
            <td className="truncate px-3 py-1.5 pl-6 text-content/80" title={path}>
              {projectName(path)}
            </td>
            {columns.map((column) => {
              const fromGroup = groupIds.includes(column.id);
              return (
                <td key={column.id} className="px-2 py-1.5 text-center">
                  <input
                    type="checkbox"
                    aria-label={`${projectName(path)}: ${column.name}`}
                    disabled={disabled || blocked(column) || fromGroup}
                    title={
                      blocked(column)
                        ? `Only for ${groupName(column.ownerGroupId)}`
                        : fromGroup
                          ? "Given to the whole group"
                          : undefined
                    }
                    checked={fromGroup || own.includes(column.id)}
                    onChange={(event) =>
                      setGrant(projectGrantKey(path), column.id, event.target.checked)
                    }
                  />
                </td>
              );
            })}
          </tr>
        );
      })}
    </>
  );
}

function OwnerSelect({
  groups,
  value,
  onChange,
}: {
  groups: ProjectGroup[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="block text-xs text-content/65">
      Only for group
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={`mt-1 block w-full ${SELECT}`}
      >
        <option value="">any group</option>
        {groups.map((group) => (
          <option key={group.id} value={group.id}>
            {group.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function ErrorText({ error }: { error: string }) {
  return error ? (
    <p
      role="alert"
      className="rounded-md border border-red-500/30 bg-red-500/10 p-2 text-xs text-red-400"
    >
      {error}
    </p>
  ) : null;
}

function AddConnectionModal({
  groups,
  onClose,
  onAdded,
}: {
  groups: ProjectGroup[];
  onClose: () => void;
  onAdded: () => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [config, setConfig] = useState("");
  const [owner, setOwner] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await addMcpVaultEntry({
        name: name.trim(),
        config,
        ownerGroupId: owner || undefined,
      });
      await onAdded();
      onClose();
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Add MCP connection"
      description="Kept by doi. No project can use it until you tick it."
      onClose={onClose}
      fitViewport
    >
      <form onSubmit={(event) => void submit(event)} className="space-y-4 p-4">
        <label className="block text-xs text-content/65">
          Name{" "}
          <span className="text-content/40">
            (e.g. gitlab-work1; optional for an mcpServers block)
          </span>
          <input
            value={name}
            pattern="[A-Za-z0-9_-]*"
            onChange={(event) => setName(event.target.value)}
            className="mt-1 block w-full rounded-md border border-stroke bg-background-base px-2 py-1.5 text-sm text-content"
          />
        </label>
        <label className="block text-xs text-content/65">
          JSON configuration
          <textarea
            required
            value={config}
            onChange={(event) => setConfig(event.target.value)}
            rows={7}
            spellCheck={false}
            className="mt-1 block w-full rounded-md border border-stroke bg-background-base px-2 py-1.5 font-mono text-xs text-content"
            placeholder={
              '{"mcpServers":{"gitlab-work1":{"command":"npx","args":["-y","@zereight/mcp-gitlab"],"env":{"GITLAB_PERSONAL_ACCESS_TOKEN":"…"}}}}'
            }
          />
        </label>
        <OwnerSelect groups={groups} value={owner} onChange={setOwner} />
        <ErrorText error={error} />
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={BUTTON}>
            Cancel
          </button>
          <button type="submit" disabled={busy} className={BUTTON}>
            {busy ? "Adding…" : "Add"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

const PROVIDER_NAMES: Record<McpVaultCandidate["provider"], string> = {
  claude: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
};

function candidateSource(candidate: McpVaultCandidate): string {
  const account =
    candidate.provider === "cursor"
      ? ""
      : ` · ${providerAccountLabel(candidate.provider, candidate.accountId ?? "default")}`;
  return `${PROVIDER_NAMES[candidate.provider]}${account} · ${candidate.scope}`;
}

function ImportModal({
  cwd,
  groups,
  onClose,
  onImported,
}: {
  cwd: string;
  groups: ProjectGroup[];
  onClose: () => void;
  onImported: () => Promise<void>;
}) {
  const [candidates, setCandidates] = useState<McpVaultCandidate[] | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [owner, setOwner] = useState("");
  const [done, setDone] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  const keyOf = (c: McpVaultCandidate) =>
    `${c.provider}|${c.accountId ?? ""}|${c.scope}|${c.path}|${c.name}`;

  useEffect(() => {
    listMcpVaultCandidates(cwd)
      .then(setCandidates)
      .catch((cause) => setError(String(cause)));
  }, [cwd]);

  async function importOne(candidate: McpVaultCandidate) {
    const key = keyOf(candidate);
    setBusy(key);
    setError("");
    try {
      await importMcpVaultCandidate(cwd, candidate, {
        asName: names[key],
        ownerGroupId: owner || undefined,
      });
      setDone((current) => new Set(current).add(key));
      await onImported();
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Modal
      title="Import MCP servers"
      description="Servers found in Claude Code, Codex and Cursor settings, for every account doi knows. Importing copies one into doi; the original stays where it is."
      onClose={onClose}
      fitViewport
    >
      <div className="space-y-4 p-4">
        <OwnerSelect groups={groups} value={owner} onChange={setOwner} />
        <ErrorText error={error} />
        {candidates === null ? (
          <p className="text-xs text-content/55">Looking…</p>
        ) : candidates.length === 0 ? (
          <p className="text-xs text-content/55">Nothing found.</p>
        ) : (
          <div className="max-h-[50vh] overflow-y-auto rounded-xl border border-content/10">
            {candidates.map((candidate) => {
              const key = keyOf(candidate);
              const imported = done.has(key);
              return (
                <div
                  key={key}
                  className="flex items-center gap-3 border-b border-content/5 px-3 py-2 last:border-b-0"
                >
                  <div className="min-w-0 flex-1">
                    <input
                      aria-label={`Name for ${candidate.name}`}
                      value={names[key] ?? candidate.name}
                      onChange={(event) =>
                        setNames((current) => ({
                          ...current,
                          [key]: event.target.value,
                        }))
                      }
                      className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-[13px] font-medium hover:border-stroke focus:border-stroke"
                    />
                    <div
                      className="truncate px-1 text-[11px] text-content/45"
                      title={candidate.path}
                    >
                      {candidateSource(candidate)} · {candidate.transport}
                      {candidate.imported && !imported
                        ? " · a connection with this name exists"
                        : ""}
                    </div>
                  </div>
                  <button
                    type="button"
                    className={BUTTON}
                    disabled={busy !== null || imported}
                    onClick={() => void importOne(candidate)}
                  >
                    {imported ? "Imported" : busy === key ? "…" : "Import"}
                  </button>
                </div>
              );
            })}
          </div>
        )}
        <p className="text-[11px] text-content/40">
          Same server in two accounts (say, two GitHubs)? Rename one before
          importing, e.g. github-personal and github-work.
        </p>
        <div className="flex justify-end">
          <button type="button" onClick={onClose} className={BUTTON}>
            Done
          </button>
        </div>
      </div>
    </Modal>
  );
}
