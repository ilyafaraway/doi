// doi fork: Settings → MCP. Connections are added to doi here, once. Which
// repositories get them is ticked in each space (Settings → space → MCP).
import { ask } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Modal } from "../../../shared/ui/Modal";
import { Plus, RefreshCw } from "../../../shared/ui/icons";
import { projectName } from "../../../shared/lib/paths";
import { subscribeProjectPathsChanged } from "../../projects/model/recents";
import { loadProjectGroups } from "../../projects/model/projectGroups";
import { providerAccountLabel } from "../../providers/model/providerAccounts";
import {
  activeRepoGrants,
  clearGroupGrant,
  clearRepoGrant,
  forgetConnection,
  loadMcpPolicy,
  mcpIsolate,
  setMcpIsolate,
  spacesUsingConnection,
  subscribeMcpPolicy,
} from "../../spaces/model/mcpPolicy";
import { ensureMcpPolicy } from "../../spaces/model/policyMigration";
import {
  loadSpaces,
  spaceForGroup,
  subscribeSpaces,
} from "../../spaces/model/spaces";
import {
  addMcpVaultEntry,
  importMcpVaultCandidate,
  listMcpVault,
  listMcpVaultCandidates,
  removeMcpVaultEntry,
  type McpVaultCandidate,
  type McpVaultEntry,
} from "../model/mcpAccess";

const BUTTON =
  "inline-flex items-center gap-1.5 rounded-md border border-stroke px-2.5 py-1 text-xs hover:bg-content/5 disabled:opacity-50";
const CARD = "rounded-xl border border-content/10 bg-content/3";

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

export function McpRegistrySettings({ cwd }: { cwd: string }) {
  const [, setVersion] = useState(0);
  const [entries, setEntries] = useState<McpVaultEntry[]>([]);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<"add" | "import" | null>(null);

  useEffect(() => {
    const bump = () => setVersion((value) => value + 1);
    const offs = [
      subscribeMcpPolicy(bump),
      subscribeSpaces(bump),
      subscribeProjectPathsChanged(bump),
    ];
    return () => offs.forEach((off) => off());
  }, []);

  const reload = useCallback(async () => {
    try {
      await ensureMcpPolicy();
      const list = await listMcpVault();
      setEntries(Array.isArray(list) ? list : []);
    } catch (cause) {
      setError(String(cause));
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  const spaces = loadSpaces();
  const isolate = mcpIsolate();
  const nameOf = (id: string) =>
    entries.find((entry) => entry.id === id)?.name ?? "a removed connection";
  // Access carried over from the former profiles to repos outside spaces.
  const groups = loadProjectGroups().filter(
    (group) => !spaceForGroup(group.id, spaces),
  );
  const looseGroups = groups.flatMap((group) => {
    const grant = loadMcpPolicy().groups?.[group.id];
    return grant?.connections.length ? [{ group, grant }] : [];
  });
  const looseRepos = activeRepoGrants().filter(
    ([, grant]) => !grant.scope.startsWith("space:"),
  );

  async function remove(entry: McpVaultEntry) {
    const yes = await ask(`Remove ${entry.name} from doi and every space?`, {
      title: "Remove connection",
    });
    if (!yes) return;
    setError("");
    try {
      await removeMcpVaultEntry(entry.id);
      forgetConnection(entry.id);
      await reload();
    } catch (cause) {
      setError(String(cause));
    }
  }

  return (
    <section id="setting-mcp" data-setting-id="mcp" className="space-y-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold">MCP connections</h2>
          <p className="mt-1 max-w-xl text-xs text-content/55">
            Add every connection here once. Then open a space and tick the ones
            it may use (Settings → space → MCP). Nothing is allowed until
            ticked.
          </p>
        </div>
        <label className="flex shrink-0 items-center gap-2 text-xs text-content/65">
          <input
            type="checkbox"
            checked={isolate}
            onChange={(event) => setMcpIsolate(event.target.checked)}
          />
          Only allowed connections
        </label>
      </div>
      {!isolate ? (
        <p className="text-xs text-amber-400">
          Off: Claude Code and Codex load every MCP server from their own
          settings, in every project.
        </p>
      ) : null}
      <ErrorText error={error} />

      <div className="flex gap-2">
        <button
          type="button"
          className={BUTTON}
          onClick={() => setDialog("import")}
        >
          <RefreshCw className="size-3.5" />
          Import existing
        </button>
        <button type="button" className={BUTTON} onClick={() => setDialog("add")}>
          <Plus className="size-3.5" />
          Add
        </button>
      </div>

      <div className="overflow-hidden rounded-lg border border-content/8">
        {entries.length === 0 ? (
          <div className="px-3 py-2 text-xs text-content/45">
            No connections yet.
          </div>
        ) : null}
        {entries.map((entry) => {
          const used = spacesUsingConnection(entry.id).map(
            (id) => spaces.find((space) => space.id === id)?.name ?? id,
          );
          return (
            <div
              key={entry.id}
              className="flex items-center gap-3 border-b border-content/5 px-3 py-2 last:border-b-0"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium">{entry.name}</div>
                <div className="text-[11px] text-content/45">
                  {entry.transport}
                  {entry.source ? ` · ${entry.source}` : ""}
                  {used.length
                    ? ` · allowed in ${used.join(", ")}`
                    : " · not allowed in any space"}
                </div>
              </div>
              <button
                type="button"
                className={BUTTON}
                onClick={() => void remove(entry)}
              >
                Remove
              </button>
            </div>
          );
        })}
      </div>

      {looseGroups.length || looseRepos.length ? (
        <div className={`${CARD} space-y-2 p-4`}>
          <h3 className="text-[13px] font-medium">Outside spaces</h3>
          <p className="text-[11px] text-content/45">
            Access these had before spaces. To change it, put the group in a
            space, or remove it here.
          </p>
          {looseGroups.map(({ group, grant }) => (
            <div key={group.id} className="flex items-center gap-3 text-xs">
              <span className="min-w-0 flex-1">
                Group {group.name}: {grant.connections.map(nameOf).join(", ")}
              </span>
              <button
                type="button"
                className={BUTTON}
                onClick={() => clearGroupGrant(group.id)}
              >
                Remove access
              </button>
            </div>
          ))}
          {looseRepos.map(([path, grant]) => (
            <div key={path} className="flex items-center gap-3 text-xs">
              <span className="min-w-0 flex-1" title={path}>
                {projectName(path)}:{" "}
                {grant.connections.map(nameOf).join(", ") || "none"}
              </span>
              <button
                type="button"
                className={BUTTON}
                onClick={() => clearRepoGrant(path)}
              >
                Reset
              </button>
            </div>
          ))}
        </div>
      ) : null}

      {dialog === "add" ? (
        <AddConnectionModal onClose={() => setDialog(null)} onAdded={reload} />
      ) : null}
      {dialog === "import" ? (
        <ImportModal
          cwd={cwd}
          onClose={() => setDialog(null)}
          onImported={reload}
        />
      ) : null}
    </section>
  );
}

function AddConnectionModal({
  onClose,
  onAdded,
}: {
  onClose: () => void;
  onAdded: () => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [config, setConfig] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await addMcpVaultEntry({ name: name.trim(), config });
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
      title="Add connection"
      description="Kept by doi in the Keychain. No project gets it until a space allows it."
      onClose={onClose}
      fitViewport
    >
      <form onSubmit={(event) => void submit(event)} className="space-y-4 p-4">
        <label className="block text-xs text-content/65">
          Name{" "}
          <span className="text-content/40">(optional for an mcpServers block)</span>
          <input
            value={name}
            pattern="[A-Za-z0-9_-]*"
            onChange={(event) => setName(event.target.value)}
            className="mt-1 block w-full rounded-md border border-stroke bg-background-base px-2 py-1.5 text-sm text-content"
            placeholder="gitlab"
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
              '{"mcpServers":{"gitlab":{"command":"npx","args":["-y","@zereight/mcp-gitlab"],"env":{"GITLAB_PERSONAL_ACCESS_TOKEN":"…"}}}}'
            }
          />
        </label>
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

const CLI_NAMES: Record<McpVaultCandidate["provider"], string> = {
  claude: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
};

function candidateSource(candidate: McpVaultCandidate): string {
  const account =
    candidate.provider === "cursor"
      ? ""
      : ` · ${providerAccountLabel(candidate.provider, candidate.accountId ?? "default")}`;
  return `${CLI_NAMES[candidate.provider]}${account} · ${candidate.scope}`;
}

function ImportModal({
  cwd,
  onClose,
  onImported,
}: {
  cwd: string;
  onClose: () => void;
  onImported: () => Promise<void>;
}) {
  const [candidates, setCandidates] = useState<McpVaultCandidate[] | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [done, setDone] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const keyOf = (c: McpVaultCandidate) =>
    `${c.provider}|${c.accountId ?? ""}|${c.scope}|${c.path}|${c.name}`;

  useEffect(() => {
    listMcpVaultCandidates(cwd)
      .then((list) => setCandidates(Array.isArray(list) ? list : []))
      .catch((cause) => setError(String(cause)));
  }, [cwd]);

  async function importOne(candidate: McpVaultCandidate) {
    const key = keyOf(candidate);
    setBusy(key);
    setError("");
    try {
      await importMcpVaultCandidate(cwd, candidate, { asName: names[key] });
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
      title="Import connections"
      description="Servers already set up in Claude Code, Codex and Cursor on every account. Importing copies one into doi."
      onClose={onClose}
      fitViewport
    >
      <div className="space-y-4 p-4">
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
        <div className="flex justify-end">
          <button type="button" onClick={onClose} className={BUTTON}>
            Done
          </button>
        </div>
      </div>
    </Modal>
  );
}
