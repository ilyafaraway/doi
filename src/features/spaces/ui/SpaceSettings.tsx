// doi fork: Mono layout — a space's own Accounts and MCP pages in Settings.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  explicitProviderAccountId,
  providerAccountChoiceLabel,
  providerAccounts,
  subscribeProviderAccounts,
} from "../../providers/model/providerAccounts";
import {
  groupProfileId,
  loadProfiles,
  subscribeProfiles,
} from "../../profiles/model/profiles";
import {
  listMcpVault,
  type McpVaultEntry,
} from "../../settings/model/mcpAccess";
import { loadProjectGroups } from "../../projects/model/projectGroups";
import { subscribeProjectPathsChanged } from "../../projects/model/recents";
import { localOnly } from "../../../shared/localOnly";
import { HARNESSES, HARNESS_TITLE } from "../../sessions/model/session";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import {
  setSpaceAccount,
  setSpaceProviderHidden,
  setSpaceHermesBot,
  spaceBotName,
  type Space,
  type SpaceAccountProvider,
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
const PROVIDERS: { id: SpaceAccountProvider; label: string }[] = [
  { id: "claude", label: "Claude" },
  { id: "codex", label: "Codex" },
];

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

/** Default Claude and Codex accounts for the space's project folders. */
export function SpaceAccountsSettings({ space }: { space: Space }) {
  const botName = spaceBotName(space);
  const version = useVersion();
  const projects = useMemo(() => {
    void version;
    return spaceProjectKeys(space);
  }, [space, version]);

  return (
    <section data-setting-id="space-accounts" className="space-y-4">
      <div data-setting-id="space-mono-hermes" className={`${CARD} space-y-2 p-4`}>
        <label className="flex items-center gap-2 text-[13px]">
          <input
            type="checkbox"
            checked={space.hermesBot !== false}
            onChange={(event) => setSpaceHermesBot(space.id, event.target.checked)}
          />
          <span>Use Hermes for Mono{botName ? ` (${botName})` : ""}</span>
        </label>
        <p className="text-xs text-content/55">
          Turn this off to choose a model in the Mono chat. Click Mono in the
          sidebar to apply the change. A fresh chat opens and the previous chat
          stays in history.
        </p>
      </div>
      <p className="max-w-xl text-xs text-content/55">
        The account every project of {space.name} starts chats on, unless the
        project folder, its group or its profile picked one of its own.
      </p>
      <NoGroups space={space} />
      <div className={`${CARD} space-y-3 p-4`}>
        {PROVIDERS.map((provider) => {
          const accounts = providerAccounts(provider.id);
          const own = projects.filter(
            (project) => explicitProviderAccountId(provider.id, project) != null,
          ).length;
          return (
            <div key={provider.id} className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-[13px]">
                <span className="w-16">{provider.label}</span>
                <select
                  aria-label={`${provider.label} account for ${space.name}`}
                  className={SELECT}
                  value={space.accounts?.[provider.id] ?? ""}
                  onChange={(event) =>
                    setSpaceAccount(
                      space.id,
                      provider.id,
                      event.target.value || undefined,
                    )
                  }
                >
                  <option value="">Not chosen</option>
                  {accounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {providerAccountChoiceLabel(account)}
                    </option>
                  ))}
                </select>
              </label>
              {own ? (
                <span className="text-[11px] text-content/45">
                  {own} of {projects.length} folders chose their own
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** Which agents show in this space's model picker, hiding the rest. */
export function SpaceProvidersSettings({ space }: { space: Space }) {
  const providers = HARNESSES.filter((harness) => !localOnly() || harness !== "devin");
  return (
    <section data-setting-id="space-providers" className="space-y-4">
      <p className="max-w-xl text-xs text-content/55">
        Choose which agents appear in the model picker in {space.name}.
      </p>
      <div className={`${CARD} space-y-0.5 p-2`}>
        {providers.map((harness) => {
          const hidden = (space.hiddenProviders ?? []).includes(harness);
          return (
            <label
              key={harness}
              className="flex items-center gap-3 rounded-lg px-2 py-1.5 text-[13px] hover:bg-content/5"
            >
              <input
                type="checkbox"
                aria-label={`Show ${HARNESS_TITLE[harness]} in ${space.name}`}
                checked={!hidden}
                onChange={(event) =>
                  setSpaceProviderHidden(
                    space.id,
                    harness,
                    !event.target.checked,
                  )
                }
                className="size-4 accent-current"
              />
              <HarnessIcon harness={harness} className="size-4 shrink-0" />
              <span>{HARNESS_TITLE[harness]}</span>
            </label>
          );
        })}
      </div>
    </section>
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
