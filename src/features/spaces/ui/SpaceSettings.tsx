// doi fork: Mono layout — a space's own Providers & Accounts and MCP pages in Settings.
import {
  useEffect,
  useMemo,
  useRef,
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
  groupProfileId,
  loadProfiles,
  subscribeProfiles,
} from "../../profiles/model/profiles";
import {
  listMcpVault,
  listYabSpaces,
  type McpVaultEntry,
} from "../../settings/model/mcpAccess";
import { loadProjectGroups } from "../../projects/model/projectGroups";
import { subscribeProjectPathsChanged } from "../../projects/model/recents";
import { localOnly } from "../../../shared/localOnly";
import { HARNESSES, HARNESS_TITLE } from "../../sessions/model/session";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import {
  setSpaceAccount,
  setSpaceHermesBot,
  setSpaceProvidersAllowed,
  setSpaceYab,
  spaceAllowsAccount,
  spaceAllowsProvider,
  spaceBotName,
  spaceProviderKey,
  type Space,
} from "../model/spaces";
import {
  setSpaceConnection,
  setSpaceProfile,
  spaceConnectionState,
  spaceProfile,
  spaceProfileIds,
  spaceProjectKeys,
  type SpaceConnectionState,
} from "../model/spaceMcp";

const SELECT =
  "rounded border border-stroke bg-background-base px-1.5 py-1 text-xs text-content";
const CARD = "rounded-xl border border-content/10 bg-content/3";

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

function NoGroups({ space }: { space: Space }) {
  return space.groupIds.length ? null : (
    <p className="text-xs text-amber-400">
      {space.name} has no project groups yet, so this changes nothing for now.
    </p>
  );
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
    return {
      projects,
      rows,
      everything: rows.flatMap((row) => row.keys),
    };
  }, [space, version]);

  const allow = (keys: string[], on: boolean) =>
    setSpaceProvidersAllowed(space.id, keys, on, view.everything);
  const nothing = view.rows.every((row) => !spaceAllowsProvider(space, row.harness));

  return (
    <>
      <Group
        id="space-providers"
        title="Agents and accounts"
        description={`Which of your connected agents and accounts (Settings → Providers) chats in ${space.name} may use. Anything off is hidden from the model picker here and cannot start a chat. With everything off, nothing runs in ${space.name}.`}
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
      </Group>
    </>
  );
}

function StateCheckbox({
  state,
  label,
  disabled,
  onChange,
}: {
  state: SpaceConnectionState;
  label: string;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === "partial";
  }, [state]);
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label={label}
      checked={state === "on"}
      disabled={disabled}
      // Partial or off: one click turns it on everywhere it can go.
      onChange={() => onChange(state !== "on")}
      className="size-4 accent-current"
    />
  );
}

/** The space's MCP: its groups' profile and each connection on or off. */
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

export function SpaceMcpSettings({ space }: { space: Space }) {
  const version = useVersion();
  const [entries, setEntries] = useState<McpVaultEntry[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    listMcpVault()
      .then((list) => live && setEntries(Array.isArray(list) ? list : []))
      .catch((cause) => live && setError(String(cause)));
    return () => {
      live = false;
    };
  }, []);

  const view = useMemo(() => {
    void version;
    const profiles = loadProfiles();
    const used = new Set(spaceProfileIds(space));
    const groups = loadProjectGroups().filter((group) =>
      space.groupIds.includes(group.id),
    );
    return {
      profiles,
      groups,
      current: spaceProfile(space),
      connections: entries
        .filter((entry) => entry.profileId && used.has(entry.profileId))
        .map((entry) => ({ entry, state: spaceConnectionState(space, entry) })),
    };
  }, [space, entries, version]);
  const profileName = (id?: string) =>
    view.profiles.find((profile) => profile.id === id)?.name ?? id ?? "";

  return (
    <section data-setting-id="space-mcp" className="space-y-4">
      <p className="max-w-xl text-xs text-content/55">
        MCP connections belong to profiles (Settings → Profiles). Pick the
        profile for all groups of {space.name}, then switch single connections
        off for the whole space. The profile also brings its Claude and Codex
        accounts.
      </p>
      <NoGroups space={space} />
      {error ? <p className="text-xs text-red-400">{error}</p> : null}

      <SpaceYabSettings space={space} />

      <div className={`${CARD} space-y-3 p-4`}>
        <label className="flex flex-wrap items-center gap-2 text-[13px]">
          Profile for all groups
          <select
            aria-label={`Profile for ${space.name}`}
            className={SELECT}
            value={view.current}
            disabled={!space.groupIds.length}
            onChange={(event) =>
              event.target.value !== "mixed" &&
              setSpaceProfile(space, event.target.value || undefined)
            }
          >
            {view.current === "mixed" ? (
              <option value="mixed">Mixed</option>
            ) : null}
            <option value="">None (no MCP)</option>
            {view.profiles.map((profile) => (
              <option key={profile.id} value={profile.id}>
                {profile.name}
              </option>
            ))}
          </select>
        </label>
        {view.current === "mixed" ? (
          <p className="text-[11px] text-content/45">
            {view.groups
              .map(
                (group) =>
                  `${group.name}: ${profileName(groupProfileId(group.id)) || "none"}`,
              )
              .join(" · ")}
          </p>
        ) : null}
      </div>

      <div className="overflow-hidden rounded-lg border border-content/8">
        {view.connections.length === 0 ? (
          <div className="px-3 py-2 text-xs text-content/45">
            No connections reach this space. Add them to its profile in
            Settings → Profiles.
          </div>
        ) : null}
        {view.connections.map(({ entry, state }) => (
          <label
            key={entry.id}
            className="flex items-center gap-3 border-b border-content/5 px-3 py-2 last:border-b-0"
          >
            <StateCheckbox
              state={state}
              label={`${entry.name} in ${space.name}`}
              onChange={(on) => setSpaceConnection(space, entry, on)}
            />
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium">{entry.name}</div>
              <div className="text-[11px] text-content/45">
                {entry.transport} · profile {profileName(entry.profileId)}
                {state === "partial" ? " · only some projects" : ""}
              </div>
            </div>
          </label>
        ))}
      </div>
    </section>
  );
}
