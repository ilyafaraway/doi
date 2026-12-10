// doi fork: Mono layout — a space's own Providers & Accounts and MCP pages in Settings.
import { ask } from "@tauri-apps/plugin-dialog";
import {
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  explicitProviderAccountId,
  providerAccountChoiceLabel,
  providerAccounts,
  subscribeProviderAccounts,
  supportsAccountProfiles,
  supportsProviderAccounts,
} from "../../providers/model/providerAccounts";
import {
  getHarnessAvailabilitySnapshot,
  isHarnessAvailable,
  probeHarnessAvailability,
  subscribeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
// doi fork: the same rows, switches and dropdowns as the rest of Settings.
import { Group, Row, Select, Toggle } from "../../settings/ui/SettingsView";
import {
  listMcpVault,
  listYabSpaces,
  type McpVaultEntry,
} from "../../settings/model/mcpAccess";
import { loadProjectGroups } from "../../projects/model/projectGroups";
import { subscribeProjectPathsChanged } from "../../projects/model/recents";
import {
  clearProjectProviderExtras,
  loadProjectProviderSettings,
  subscribeProjectProviders,
} from "../../sessions/model/projectProviders";
import { localOnly } from "../../../shared/localOnly";
import { pathKey, projectName } from "../../../shared/lib/paths";
import { loadProjectGroupAssignments } from "../../projects/model/projectGroups";
import {
  HARNESSES,
  HARNESS_TITLE,
  type HarnessId,
} from "../../sessions/model/session";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import {
  activeRepoGrants,
  clearRepoGrant,
  setSpaceClaudeAi,
  setSpaceMcpConnection,
  spaceMcpGrant,
  spacesUsingConnection,
  subscribeMcpPolicy,
} from "../model/mcpPolicy";
import { ensureMcpPolicy } from "../model/policyMigration";
import {
  loadSpaces,
  setSpaceAccount,
  setSpaceDefaultAgent,
  setSpaceHermesBot,
  setSpaceHermesProfile,
  setSpaceProvidersAllowed,
  setSpaceYab,
  spaceAllowsAccount,
  spaceAllowsProvider,
  spaceBotName,
  spaceProjects,
  spaceProviderKey,
  type Space,
} from "../model/spaces";

const SELECT =
  "rounded border border-stroke bg-background-base px-1.5 py-1 text-xs text-content";
const CARD = "rounded-xl border border-content/10 bg-content/3";

function useVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => setVersion((value) => value + 1);
    const offs = [
      subscribeMcpPolicy(bump),
      subscribeProjectPathsChanged(bump),
      subscribeProviderAccounts(bump),
      subscribeProjectProviders(bump),
    ];
    return () => offs.forEach((off) => off());
  }, []);
  return version;
}

function NoGroups({ space }: { space: Space }) {
  return space.groupIds.length ? null : (
    <p className="text-xs text-amber-400">
      {space.name} has no project groups yet, so this changes nothing for now.
    </p>
  );
}

/** The space's project folders (keys as stored for project groups). */
function spaceProjectKeys(space: Pick<Space, "groupIds">): string[] {
  const assignments = loadProjectGroupAssignments();
  return spaceProjects(space, Object.keys(assignments), assignments);
}

/** Agents and accounts from Settings → Providers that this space may use. */
export function SpaceProvidersSettings({ space }: { space: Space }) {
  const botName = spaceBotName(space);
  const version = useVersion();
  useSyncExternalStore(
    subscribeHarnessAvailability,
    getHarnessAvailabilitySnapshot,
    getHarnessAvailabilitySnapshot,
  );
  useEffect(() => {
    void probeHarnessAvailability();
  }, []);

  const view = useMemo(() => {
    void version;
    const projects = spaceProjectKeys(space);
    // Same rule as Settings → Providers: installed, or holding an added
    // account, counts as connected. Devin cannot sign in when local-only.
    const rows = HARNESSES.flatMap((harness) => {
      const accounts =
        supportsAccountProfiles(harness) ? providerAccounts(harness) : [];
      const connected =
        isHarnessAvailable(harness) ||
        (supportsProviderAccounts(harness) &&
          (harness !== "devin" || !localOnly()) &&
          providerAccounts(harness).length > 1);
      if (!connected) return [];
      const keys = accounts.length
        ? accounts.map((account) => spaceProviderKey(harness, account.id))
        : [spaceProviderKey(harness)];
      return [{ harness, accounts, keys }];
    });
    const extras = projects.flatMap((project) => {
      const own = loadProjectProviderSettings(project);
      const hidden = own.hidden ?? [];
      const models = Object.values(own.models ?? {});
      return hidden.length || models.length
        ? [{ project, hidden, models }]
        : [];
    });
    return {
      projects,
      rows,
      extras,
      everything: rows.flatMap((row) => row.keys),
    };
  }, [space, version]);

  const sharedWith = botName
    ? loadSpaces()
        .filter(
          (other) => other.id !== space.id && spaceBotName(other) === botName,
        )
        .map((other) => other.name)
    : [];

  const allow = (keys: string[], on: boolean) =>
    setSpaceProvidersAllowed(space.id, keys, on, view.everything);
  const nothing = view.rows.every((row) => !spaceAllowsProvider(space, row.harness));

  return (
    <>
      <Group
        id="space-providers"
        title="Agents and accounts"
        description={`Which of your connected agents and accounts (Settings → Providers) chats in ${space.name} may use. Anything off is hidden from the model picker here and cannot start a chat. With everything off, nothing runs in ${space.name} except the Hermes Mono, which has its own switch below.`}
      >
        {view.rows.map(({ harness, accounts, keys }) => {
          const on = spaceAllowsProvider(space, harness);
          const accountProvider =
            accounts.length && supportsAccountProfiles(harness) ? harness : null;
          const allowed = accountProvider
            ? accounts.filter((account) =>
                spaceAllowsAccount(space, accountProvider, account.id),
              )
            : [];
          const own = accountProvider
            ? view.projects.filter(
                (project) =>
                  explicitProviderAccountId(accountProvider, project) != null,
              ).length
            : 0;
          return (
            <div key={harness} className="border-b border-content/5 last:border-b-0">
              <Row
                label={
                  <span className="flex items-center gap-2">
                    <HarnessIcon harness={harness} className="size-4 shrink-0" />
                    {HARNESS_TITLE[harness]}
                  </span>
                }
                description={
                  accountProvider && accounts.length > 1
                    ? `${allowed.length} of ${accounts.length} accounts allowed.${
                        own ? ` ${own} of ${view.projects.length} folders picked their own account.` : ""
                      }`
                    : undefined
                }
              >
                {accountProvider && allowed.length > 1 ? (
                  <div className="flex items-center gap-2">
                    <span className="text-[12px] text-content/50">Default</span>
                    <Select
                      label={`Default ${HARNESS_TITLE[harness]} account in ${space.name}`}
                      value={
                        allowed.some((account) => account.id === space.accounts?.[accountProvider])
                          ? (space.accounts?.[accountProvider] ?? "")
                          : ""
                      }
                      onChange={(next) =>
                        setSpaceAccount(space.id, accountProvider, next || undefined)
                      }
                      options={[
                        { value: "", label: "Not chosen" },
                        ...allowed.map((account) => ({
                          value: account.id,
                          label: providerAccountChoiceLabel(account),
                        })),
                      ]}
                    />
                  </div>
                ) : null}
                <Toggle
                  label={`Allow ${HARNESS_TITLE[harness]} in ${space.name}`}
                  on={on}
                  onChange={(next) => allow(keys, next)}
                />
              </Row>
              {accountProvider && accounts.length > 1 ? (
                <div className="bg-content/[0.015] pl-10">
                  {accounts.map((account) => (
                    <div
                      key={account.id}
                      className="flex h-12 items-center gap-3 border-b border-content/5 px-4 py-2 last:border-b-0"
                    >
                      <span className="min-w-0 flex-1 truncate text-[12px] text-content/85">
                        {providerAccountChoiceLabel(account)}
                      </span>
                      <Toggle
                        label={`Allow ${account.label} in ${space.name}`}
                        on={spaceAllowsAccount(space, accountProvider, account.id)}
                        onChange={(next) =>
                          allow([spaceProviderKey(harness, account.id)], next)
                        }
                      />
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
        {view.rows.length === 0 ? (
          <div className="px-4 py-3 text-[12px] text-content/45">
            No agents are connected yet. Add them in Settings → Providers.
          </div>
        ) : null}
      </Group>
      {nothing && view.rows.length ? (
        <p className="pt-2.5 text-[12px] text-amber-400">
          Everything is off: no chat can start in {space.name}.
        </p>
      ) : null}
      {space.groupIds.length ? null : (
        <p className="pt-2.5 text-[12px] text-amber-400">
          {space.name} has no project groups yet, so this changes nothing for now.
        </p>
      )}
      <Group
        id="space-default-agent"
        title="Defaults"
        description={`What new chats in ${space.name} start on. A project's own agent still wins.`}
      >
        <Row label="Agent">
          <Select
            label={`Default agent in ${space.name}`}
            value={space.defaultAgent ?? ""}
            onChange={(next) =>
              setSpaceDefaultAgent(
                space.id,
                (next || undefined) as HarnessId | undefined,
              )
            }
            options={[
              { value: "", label: "Not chosen" },
              ...view.rows
                .filter((row) => spaceAllowsProvider(space, row.harness))
                .map((row) => ({
                  value: row.harness,
                  label: HARNESS_TITLE[row.harness],
                })),
            ]}
          />
        </Row>
      </Group>
      {view.extras.length ? (
        <Group
          id="space-project-leftovers"
          title="Old project overrides"
          description="Agents hidden or models fixed for one project earlier. They still apply but are edited nowhere else."
        >
          {view.extras.map(({ project, hidden, models }) => (
            <Row
              key={project}
              label={projectName(project)}
              description={[
                hidden.length
                  ? `hidden: ${hidden.map((id) => HARNESS_TITLE[id]).join(", ")}`
                  : "",
                models.length ? `own model: ${models.join(", ")}` : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            >
              <button
                type="button"
                className={RESET}
                onClick={() => clearProjectProviderExtras(project)}
              >
                Reset
              </button>
            </Row>
          ))}
        </Group>
      ) : null}
      <Group id="space-mono-hermes" title="Mono">
        <Row
          label={`Use Hermes for Mono${botName ? ` (${botName})` : ""}`}
          description="Turn this off to choose a model in the Mono chat. Click Mono in the sidebar to apply the change. A fresh chat opens and the previous chat stays in history."
        >
          <Toggle
            label="Use Hermes for Mono"
            on={space.hermesBot !== false}
            onChange={(next) => setSpaceHermesBot(space.id, next)}
          />
        </Row>
        {space.hermesBot !== false ? (
          <Row
            label="Hermes bot"
            description={
              !botName
                ? "This name has no Latin letters, so the Mono cannot start on Hermes. Type the bot's name."
                : sharedWith.length
                  ? `Also used by ${sharedWith.join(", ")}: Hermes will not start until each has its own.`
                  : "The Hermes profile this Mono runs as. Renaming the space keeps it."
            }
          >
            <input
              key={botName ?? ""}
              aria-label={`Hermes bot of ${space.name}`}
              className={SELECT}
              defaultValue={botName ?? ""}
              onBlur={(event) => {
                if (event.target.value !== (botName ?? ""))
                  setSpaceHermesProfile(space.id, event.target.value);
              }}
            />
          </Row>
        ) : null}
      </Group>
    </>
  );
}

const RESET =
  "rounded-md border border-stroke px-2.5 py-1 text-xs hover:bg-content/5";

/**
 * doi fork: the Yab browser for the space. Claude Code and Codex in its
 * projects browse only in the picked Yab space (`yab_mcp.rs` locks it).
 */
function SpaceYabSettings({ space }: { space: Space }) {
  const [names, setNames] = useState<string[] | null>(null);
  const [picked, setPicked] = useState(space.yabSpace ?? "");
  useEffect(() => setPicked(space.yabSpace ?? ""), [space.yabSpace]);
  useEffect(() => {
    let live = true;
    listYabSpaces()
      .then((list) => live && setNames(Array.isArray(list) ? list : []))
      .catch(() => live && setNames([]));
    return () => {
      live = false;
    };
  }, []);
  if (names !== null && names.length === 0 && !picked) return null;
  const options = names ?? [];
  const missing = picked && names !== null && !options.includes(picked);
  return (
    <div className={`${CARD} space-y-2 p-4`}>
      <label className="flex flex-wrap items-center gap-2 text-[13px]">
        Yab browser
        <select
          aria-label={`Yab space for ${space.name}`}
          className={SELECT}
          value={picked}
          onChange={(event) => {
            const value = event.target.value || undefined;
            setPicked(value ?? "");
            setSpaceYab(space.id, value);
          }}
        >
          <option value="">Off</option>
          {missing ? <option value={picked}>{picked} (not in Yab)</option> : null}
          {options.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <p className="text-[11px] text-content/45">
        Claude Code and Codex chats in {space.name} browse only in this Yab
        space, with its sign-ins. Other spaces, your own tabs, mail, calendar,
        messages, history and Yab memory stay closed. Turn on “Let agents use
        Yab” in Yab → Settings → Developers. New chats pick it up.
      </p>
    </div>
  );
}

/** The connections added to doi, ticked for this space. */
export function SpaceMcpSettings({ space }: { space: Space }) {
  const version = useVersion();
  const [entries, setEntries] = useState<McpVaultEntry[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    ensureMcpPolicy()
      .then(listMcpVault)
      .then((list) => live && setEntries(Array.isArray(list) ? list : []))
      .catch((cause) => live && setError(String(cause)));
    return () => {
      live = false;
    };
  }, []);

  const view = useMemo(() => {
    void version;
    const grant = spaceMcpGrant(space.id);
    const others = (id: string) =>
      spacesUsingConnection(id)
        .filter((spaceId) => spaceId !== space.id)
        .map(
          (spaceId) =>
            loadSpaces().find((item) => item.id === spaceId)?.name ?? spaceId,
        );
    return {
      grant,
      groups: loadProjectGroups().filter((group) =>
        space.groupIds.includes(group.id),
      ),
      exceptions: activeRepoGrants().filter(
        ([, own]) => own.scope === `space:${space.id}`,
      ),
      rows: entries.map((entry) => ({
        entry,
        on: grant.connections.includes(entry.id),
        elsewhere: others(entry.id),
      })),
    };
  }, [space, entries, version]);
  const nameOf = (id: string) =>
    entries.find((entry) => entry.id === id)?.name ?? "a removed connection";

  async function toggle(
    entry: McpVaultEntry,
    on: boolean,
    elsewhere: string[],
  ) {
    // Sharing a connection between jobs is possible, but never by accident.
    if (on && elsewhere.length) {
      const yes = await ask(
        `${entry.name} is already allowed in ${elsewhere.join(", ")}. Give it to ${space.name} too?`,
        { title: "Share connection between spaces" },
      );
      if (!yes) return;
    }
    setSpaceMcpConnection(space.id, entry.id, on);
  }

  return (
    <section data-setting-id="space-mcp" className="space-y-4">
      <p className="max-w-xl text-xs text-content/55">
        Tick what chats in {space.name} may use. Connections are added in
        Settings → MCP. This is enforced for Claude Code and Codex; other
        agents read their own settings, so turn them off in Providers &
        Accounts if that matters here.
      </p>
      <NoGroups space={space} />
      {error ? <p className="text-xs text-red-400">{error}</p> : null}

      <div className="overflow-hidden rounded-lg border border-content/8">
        {view.rows.length === 0 ? (
          <div className="px-3 py-2 text-xs text-content/45">
            No connections yet. Add them in Settings → MCP.
          </div>
        ) : null}
        {view.rows.map(({ entry, on, elsewhere }) => (
          <label
            key={entry.id}
            className="flex items-center gap-3 border-b border-content/5 px-3 py-2 last:border-b-0"
          >
            <input
              type="checkbox"
              aria-label={`${entry.name} in ${space.name}`}
              checked={on}
              onChange={(event) =>
                void toggle(entry, event.target.checked, elsewhere)
              }
              className="size-4 accent-current"
            />
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium">{entry.name}</div>
              <div className="text-[11px] text-content/45">
                {entry.transport}
                {entry.source ? ` · ${entry.source}` : ""}
                {elsewhere.length ? ` · also in ${elsewhere.join(", ")}` : ""}
              </div>
            </div>
          </label>
        ))}
        <label className="flex items-center gap-3 border-t border-content/5 px-3 py-2">
          <input
            type="checkbox"
            aria-label={`claude.ai connectors in ${space.name}`}
            checked={view.grant.claudeAi === true}
            onChange={(event) =>
              setSpaceClaudeAi(space.id, event.target.checked)
            }
            className="size-4 accent-current"
          />
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium">claude.ai connectors</div>
            <div className="text-[11px] text-content/45">
              Only in Claude · the ones added on claude.ai for the account the
              chat runs on
            </div>
          </div>
        </label>
      </div>

      {view.exceptions.length ? (
        <div className={`${CARD} space-y-2 p-4`}>
          <h3 className="text-[13px] font-medium">Projects that differ</h3>
          {view.exceptions.map(([path, own]) => (
            <div key={pathKey(path)} className="flex items-center gap-3 text-xs">
              <span className="min-w-0 flex-1" title={path}>
                {projectName(path)}:{" "}
                {own.connections.map(nameOf).join(", ") || "no connections"}
              </span>
              <button
                type="button"
                className={RESET}
                onClick={() => clearRepoGrant(path)}
              >
                Same as space
              </button>
            </div>
          ))}
        </div>
      ) : null}

      <SpaceYabSettings space={space} />
    </section>
  );
}
