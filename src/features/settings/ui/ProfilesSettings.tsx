// doi fork: profiles. One card per job ("fanta", "sk", "im") with its
// Claude/Codex accounts, the groups that use it and its MCP connections.
// Below: projects that differ from their group.
import { ask } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Modal } from "../../../shared/ui/Modal";
import { Plus, RefreshCw } from "../../../shared/ui/icons";
import { pathKey, projectName } from "../../../shared/lib/paths";
import {
  subscribeProjectPathsChanged,
  type RecentProject,
} from "../../projects/model/recents";
import { SearchableProjectPicker } from "../../projects/ui/SearchableProjectPicker";
import {
  loadProjectGroups,
  type ProjectGroup,
} from "../../projects/model/projectGroups";
import {
  providerAccountLabel,
  providerAccounts,
  subscribeProviderAccounts,
} from "../../providers/model/providerAccounts";
import {
  addProfile,
  clearProjectProfile,
  excludedConnections,
  groupProfileId,
  loadProfiles,
  profileIdForProject,
  profilesIsolate,
  projectGroupId,
  projectProfileOverride,
  projectsWithExceptions,
  removeProfile,
  renameProfile,
  setConnectionExcluded,
  setGroupProfile,
  setProfileAccount,
  setProfileClaudeAi,
  setProfilesIsolate,
  setProjectProfile,
  subscribeProfiles,
  type Profile,
  type ProfileProvider,
} from "../../profiles/model/profiles";
import {
  addMcpVaultEntry,
  importMcpVaultCandidate,
  listMcpVault,
  listMcpVaultCandidates,
  moveMcpVaultEntry,
  removeMcpVaultEntry,
  type McpVaultCandidate,
  type McpVaultEntry,
} from "../model/mcpAccess";

const BUTTON =
  "inline-flex items-center gap-1.5 rounded-md border border-stroke px-2.5 py-1 text-xs hover:bg-content/5 disabled:opacity-50";
const SELECT =
  "rounded border border-stroke bg-background-base px-1.5 py-1 text-xs text-content";
const CARD = "rounded-xl border border-content/10 bg-content/3";

function Switch({
  on,
  label,
  onChange,
}: {
  on: boolean;
  label: string;
  onChange: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={on}
      onClick={() => onChange(!on)}
      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${on ? "bg-accent" : "bg-content/20"}`}
    >
      <span
        className={`absolute top-0.5 size-4 rounded-full bg-white shadow transition-all ${on ? "left-[18px]" : "left-0.5"}`}
      />
    </button>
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

/** Re-render after profiles, groups or accounts change elsewhere. */
function useVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => setVersion((value) => value + 1);
    const offs = [
      subscribeProfiles(bump),
      subscribeProjectPathsChanged(bump),
      subscribeProviderAccounts(bump),
    ];
    return () => offs.forEach((off) => off());
  }, []);
  return version;
}

export function ProfilesSettings({
  cwd,
  recents,
}: {
  cwd: string;
  recents?: RecentProject[];
}) {
  const version = useVersion();
  const [entries, setEntries] = useState<McpVaultEntry[]>([]);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<
    { kind: "add" | "import"; profileId: string } | null
  >(null);
  const [newName, setNewName] = useState("");

  const reload = useCallback(async () => {
    try {
      const list = await listMcpVault();
      setEntries(Array.isArray(list) ? list : []);
    } catch (cause) {
      setError(String(cause));
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  const { profiles, groups } = useMemo(() => {
    void version;
    return { profiles: loadProfiles(), groups: loadProjectGroups() };
  }, [version]);
  const isolate = profilesIsolate();
  const orphanGroups = groups.filter((group) => !groupProfileId(group.id));

  async function run(action: () => Promise<unknown>) {
    setError("");
    try {
      await action();
      await reload();
    } catch (cause) {
      setError(String(cause));
    }
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!newName.trim()) return;
    addProfile(newName);
    setNewName("");
  }

  return (
    <section id="setting-profiles" data-setting-id="profiles" className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold">Profiles</h2>
          <p className="mt-1 max-w-xl text-xs text-content/55">
            A profile is one job: its Claude and Codex accounts and its MCP
            connections. A group picks a profile and all its projects follow.
            A project without a profile gets no MCP at all.
          </p>
        </div>
        <label className="flex shrink-0 items-center gap-2 text-xs text-content/65">
          Only profile connections
          <Switch
            on={isolate}
            label="Only profile connections"
            onChange={setProfilesIsolate}
          />
        </label>
      </div>
      {!isolate ? (
        <p className="text-xs text-amber-400">
          Off: Claude Code and Codex load every MCP server from their own
          settings, in every project.
        </p>
      ) : null}
      <ErrorText error={error} />

      {profiles.map((profile) => (
        <ProfileCard
          key={profile.id}
          profile={profile}
          profiles={profiles}
          groups={groups}
          entries={entries.filter((entry) => entry.profileId === profile.id)}
          onError={setError}
          onRun={run}
          onAdd={() => setDialog({ kind: "add", profileId: profile.id })}
          onImport={() => setDialog({ kind: "import", profileId: profile.id })}
        />
      ))}

      <form onSubmit={create} className="flex items-center gap-2">
        <input
          value={newName}
          onChange={(event) => setNewName(event.target.value)}
          placeholder="New profile name"
          className="w-48 rounded-md border border-stroke bg-background-base px-2 py-1 text-xs text-content"
        />
        <button type="submit" className={BUTTON} disabled={!newName.trim()}>
          <Plus className="size-3.5" />
          Add profile
        </button>
      </form>

      {orphanGroups.length ? (
        <p className="text-xs text-content/55">
          Groups without a profile (no MCP, account chosen per group):{" "}
          {orphanGroups.map((group) => group.name).join(", ")}
        </p>
      ) : null}

      <ProjectExceptions
        cwd={cwd}
        recents={recents}
        profiles={profiles}
        entries={entries}
        version={version}
      />

      {dialog?.kind === "add" ? (
        <AddConnectionModal
          profile={profiles.find((p) => p.id === dialog.profileId)!}
          onClose={() => setDialog(null)}
          onAdded={reload}
        />
      ) : null}
      {dialog?.kind === "import" ? (
        <ImportModal
          cwd={cwd}
          profile={profiles.find((p) => p.id === dialog.profileId)!}
          onClose={() => setDialog(null)}
          onImported={reload}
        />
      ) : null}
    </section>
  );
}

const PROVIDER_LABELS: Record<ProfileProvider, string> = {
  claude: "Claude",
  codex: "Codex",
};

function ProfileCard({
  profile,
  profiles,
  groups,
  entries,
  onError,
  onRun,
  onAdd,
  onImport,
}: {
  profile: Profile;
  profiles: Profile[];
  groups: ProjectGroup[];
  entries: McpVaultEntry[];
  onError: (error: string) => void;
  onRun: (action: () => Promise<unknown>) => Promise<void>;
  onAdd: () => void;
  onImport: () => void;
}) {
  const [name, setName] = useState(profile.name);
  useEffect(() => setName(profile.name), [profile.name]);
  const mine = groups.filter((group) => groupProfileId(group.id) === profile.id);
  const others = groups.filter((group) => groupProfileId(group.id) !== profile.id);

  async function remove() {
    if (entries.length) {
      onError(
        `Profile ${profile.name} still has connections. Remove or move them first.`,
      );
      return;
    }
    if (
      await ask(
        `Remove profile ${profile.name}? Its groups are left without a profile.`,
        { title: "Remove profile" },
      )
    ) {
      removeProfile(profile.id);
    }
  }

  return (
    <div className={`${CARD} space-y-3 p-4`} data-profile={profile.id}>
      <div className="flex items-center gap-2">
        <input
          aria-label="Profile name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          onBlur={() => renameProfile(profile.id, name)}
          className="min-w-0 flex-1 rounded border border-transparent bg-transparent px-1 text-[14px] font-semibold hover:border-stroke focus:border-stroke"
        />
        <button type="button" className={BUTTON} onClick={() => void remove()}>
          Remove
        </button>
      </div>

      <div className="flex flex-wrap gap-4">
        {(["claude", "codex"] as const).map((provider) => (
          <label key={provider} className="text-xs text-content/65">
            {PROVIDER_LABELS[provider]} account{" "}
            <select
              className={SELECT}
              value={profile.accounts?.[provider] ?? ""}
              onChange={(event) =>
                setProfileAccount(profile.id, provider, event.target.value || undefined)
              }
            >
              <option value="">not chosen</option>
              {providerAccounts(provider).map((account) => (
                <option key={account.id} value={account.id}>
                  {account.label}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <span className="text-content/55">Groups:</span>
        {mine.length === 0 ? <span className="text-content/40">none</span> : null}
        {mine.map((group) => (
          <span
            key={group.id}
            className="inline-flex items-center gap-1 rounded-full bg-content/8 px-2 py-0.5"
          >
            {group.name}
            <button
              type="button"
              aria-label={`Take ${group.name} off ${profile.name}`}
              className="text-content/45 hover:text-content"
              onClick={() => setGroupProfile(group.id, undefined)}
            >
              ×
            </button>
          </span>
        ))}
        {others.length ? (
          <select
            aria-label={`Add a group to ${profile.name}`}
            className={SELECT}
            value=""
            onChange={(event) =>
              event.target.value && setGroupProfile(event.target.value, profile.id)
            }
          >
            <option value="">+ group</option>
            {others.map((group) => {
              const current = groupProfileId(group.id);
              const from = profiles.find((p) => p.id === current)?.name;
              return (
                <option key={group.id} value={group.id}>
                  {group.name}
                  {from ? ` (now ${from})` : ""}
                </option>
              );
            })}
          </select>
        ) : null}
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="text-xs text-content/55">Connections</span>
          <div className="flex gap-2">
            <button type="button" className={BUTTON} onClick={onImport}>
              <RefreshCw className="size-3.5" />
              Import existing
            </button>
            <button type="button" className={BUTTON} onClick={onAdd}>
              <Plus className="size-3.5" />
              Add
            </button>
          </div>
        </div>
        <div className="overflow-hidden rounded-lg border border-content/8">
          {entries.map((entry) => (
            <div
              key={entry.id}
              className="flex flex-wrap items-center gap-3 border-b border-content/5 px-3 py-2 last:border-b-0"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium">{entry.name}</div>
                <div className="text-[11px] text-content/45">
                  {entry.transport}
                  {entry.source ? ` · ${entry.source}` : ""}
                </div>
              </div>
              {profiles.length > 1 ? (
                <select
                  aria-label={`Move ${entry.name} to another profile`}
                  className={SELECT}
                  value=""
                  onChange={(event) =>
                    event.target.value &&
                    void onRun(() => moveMcpVaultEntry(entry.id, event.target.value))
                  }
                >
                  <option value="">Move to…</option>
                  {profiles
                    .filter((p) => p.id !== profile.id)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              ) : null}
              <button
                type="button"
                className={BUTTON}
                onClick={() =>
                  void ask(`Remove ${entry.name} from ${profile.name}?`, {
                    title: "Remove connection",
                  }).then(
                    (yes) => {
                      if (yes) void onRun(() => removeMcpVaultEntry(entry.id));
                    },
                  )
                }
              >
                Remove
              </button>
            </div>
          ))}
          <div className="flex items-center gap-3 px-3 py-2">
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium">claude.ai connectors</div>
              <div className="text-[11px] text-content/45">
                Only in Claude · the ones added on claude.ai for{" "}
                {profile.accounts?.claude
                  ? providerAccountLabel("claude", profile.accounts.claude)
                  : "this profile's Claude account"}
              </div>
            </div>
            <Switch
              on={profile.claudeAi === true}
              label={`claude.ai connectors for ${profile.name}`}
              onChange={(on) => setProfileClaudeAi(profile.id, on)}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function ProjectExceptions({
  cwd,
  recents,
  profiles,
  entries,
  version,
}: {
  cwd: string;
  recents?: RecentProject[];
  profiles: Profile[];
  entries: McpVaultEntry[];
  version: number;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const projects = useMemo(() => {
    void version;
    const seen = new Set<string>();
    return [...projectsWithExceptions(), ...picked].filter((path) => {
      const key = pathKey(path);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [picked, version]);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-[13px] font-medium">Project exceptions</h3>
          <p className="text-[11px] text-content/45">
            Only for projects that differ from their group.
          </p>
        </div>
        <SearchableProjectPicker
          cwd={cwd}
          railCwd={cwd}
          recents={recents ?? []}
          className="w-fit max-w-full shrink-0"
          buttonClassName="h-7 gap-2 bg-content/5 px-2.5 text-[12px] hover:bg-content/12"
          onSelectProject={(path) => setPicked((current) => [...current, path])}
        />
      </div>
      {projects.map((project) => (
        <ProjectException
          key={pathKey(project)}
          project={project}
          profiles={profiles}
          entries={entries}
          onReset={() => {
            clearProjectProfile(project);
            setPicked((current) =>
              current.filter((path) => pathKey(path) !== pathKey(project)),
            );
          }}
        />
      ))}
    </div>
  );
}

function ProjectException({
  project,
  profiles,
  entries,
  onReset,
}: {
  project: string;
  profiles: Profile[];
  entries: McpVaultEntry[];
  onReset: () => void;
}) {
  const groupId = projectGroupId(project);
  const groupProfile = groupId ? groupProfileId(groupId) : undefined;
  const groupProfileName = profiles.find((p) => p.id === groupProfile)?.name;
  const override = projectProfileOverride(project);
  const effective = profileIdForProject(project);
  const excluded = excludedConnections(project);
  const connections = entries.filter((entry) => entry.profileId === effective);
  return (
    <div className={`${CARD} space-y-2 px-4 py-3`}>
      <div className="flex flex-wrap items-center gap-3">
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium" title={project}>
          {projectName(project)}
        </span>
        <select
          aria-label={`Profile for ${projectName(project)}`}
          className={SELECT}
          value={override ?? ""}
          onChange={(event) =>
            setProjectProfile(project, event.target.value || undefined)
          }
        >
          <option value="">
            {groupProfileName ? `Group's: ${groupProfileName}` : "Group's: none"}
          </option>
          {profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name}
            </option>
          ))}
        </select>
        <button type="button" className={BUTTON} onClick={onReset}>
          Reset
        </button>
      </div>
      {connections.length ? (
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {connections.map((entry) => (
            <label key={entry.id} className="flex items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                checked={!excluded.includes(entry.id)}
                onChange={(event) =>
                  setConnectionExcluded(project, entry.id, !event.target.checked)
                }
              />
              {entry.name}
            </label>
          ))}
        </div>
      ) : (
        <p className="text-[11px] text-content/40">
          {effective ? "This profile has no connections yet." : "No profile: no MCP."}
        </p>
      )}
    </div>
  );
}

function AddConnectionModal({
  profile,
  onClose,
  onAdded,
}: {
  profile: Profile;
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
      await addMcpVaultEntry({ name: name.trim(), config, profileId: profile.id });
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
      title={`Add connection to ${profile.name}`}
      description="Kept by doi in the Keychain. Every project on this profile gets it."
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
  profile,
  onClose,
  onImported,
}: {
  cwd: string;
  profile: Profile;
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
      await importMcpVaultCandidate(cwd, candidate, {
        asName: names[key],
        profileId: profile.id,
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
      title={`Import into ${profile.name}`}
      description="Servers already set up in Claude Code, Codex and Cursor on every account. Importing copies one into this profile."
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
                        setNames((current) => ({ ...current, [key]: event.target.value }))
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
