import { pathKey } from "../../../shared/lib/paths";
import {
  loadProjectGroupAssignments,
  projectGroupIdForPath,
} from "../../projects/model/projectGroups";
import type { HarnessId } from "../../sessions/model/session";
// doi fork: a space says which accounts its folders may use.
import {
  spaceAccountForGroup,
  spaceAllowsAccount,
  spaceForGroup,
  spaceForProject,
} from "../../spaces/model/spaces";
import { prettyCwd } from "../../../shared/lib/paths";

const ACCOUNTS_KEY = "doi.providerAccounts.v1";
const SELECTIONS_KEY = "doi.providerAccountSelections.v1";
/** doi fork: providers whose CLI-native "Default account" the user removed. */
const HIDDEN_DEFAULTS_KEY = "doi.providerAccountsHiddenDefault.v1";
const CHANGE_EVENT = "doi-provider-accounts-changed";
/** doi fork: selection key prefix for a project group's own account pick. */
const GROUP_SELECTION_PREFIX = "group:";

export const DEFAULT_PROVIDER_ACCOUNT_ID = "default";
const DEFAULT_PROVIDER_ACCOUNT_LABEL = "Default account";

/**
 * Selection key for the account a folder uses when that folder has not chosen
 * one. Not a filesystem path. The same key is read by the native app.
 */
export const GLOBAL_PROVIDER_ACCOUNT_SCOPE = "*";

/** Select value for "follow the global account". Never stored. */
export const FOLDER_ACCOUNT_INHERIT = "inherit";

/** Legacy sessions predate persisted account ids and belong to the default profile. */
export function sameProviderAccountId(
  left: string | undefined,
  right: string | undefined,
): boolean {
  return (
    (left ?? DEFAULT_PROVIDER_ACCOUNT_ID) ===
    (right ?? DEFAULT_PROVIDER_ACCOUNT_ID)
  );
}

/** Providers listed under Accounts, each with at least its CLI's own login. */
export const PROVIDER_ACCOUNT_PROVIDERS = [
  "claude",
  "codex",
  "devin",
] as const satisfies readonly HarnessId[];

export type ProviderAccountProvider =
  (typeof PROVIDER_ACCOUNT_PROVIDERS)[number];

export function supportsProviderAccounts(
  provider: HarnessId,
): provider is ProviderAccountProvider {
  return PROVIDER_ACCOUNT_PROVIDERS.some((candidate) => candidate === provider);
}

/**
 * Providers whose CLIs can keep isolated, locally named profiles. Devin has
 * no config-dir override on Windows, so it offers only its default login.
 */
const PROFILE_PROVIDERS = [
  "claude",
  "codex",
] as const satisfies readonly ProviderAccountProvider[];

export type ProfileAccountProvider = (typeof PROFILE_PROVIDERS)[number];

export function supportsAccountProfiles(
  provider: HarnessId,
): provider is ProfileAccountProvider {
  return PROFILE_PROVIDERS.some((candidate) => candidate === provider);
}

/** doi fork: providers worth showing an account picker for — a second sign-in exists. */
export function multiAccountProviders(): ProfileAccountProvider[] {
  return PROFILE_PROVIDERS.filter((provider) => providerAccounts(provider).length > 1);
}

export type ProviderAccountMode = "login" | "router";

export type ProviderAccount = {
  id: string;
  provider: ProviderAccountProvider;
  label: string;
  isDefault?: boolean;
  /** Absent means a subscription login. */
  mode?: ProviderAccountMode;
  /** Router base URL. The API key is never stored here. */
  baseUrl?: string;
};

type StoredAccounts = Partial<
  Record<ProviderAccountProvider, ProviderAccount[]>
>;
type StoredSelections = Record<
  string,
  Partial<Record<ProviderAccountProvider, string>>
>;

export function providerAccounts(
  provider: ProviderAccountProvider,
): ProviderAccount[] {
  const stored = readRecord<StoredAccounts>(ACCOUNTS_KEY);
  const seen = new Set<string>([DEFAULT_PROVIDER_ACCOUNT_ID]);
  const accounts = Array.isArray(stored[provider]) ? stored[provider] : [];
  let defaultLabel = DEFAULT_PROVIDER_ACCOUNT_LABEL;
  let foundDefault = false;
  const profiles = accounts.flatMap((account) => {
    const id = validAccountId(account?.id) ? account.id : "";
    const label = cleanLabel(account?.label);
    if (id === DEFAULT_PROVIDER_ACCOUNT_ID) {
      if (label && !foundDefault) {
        defaultLabel = label;
        foundDefault = true;
      }
      return [];
    }
    if (!id || !label || seen.has(id) || !supportsAccountProfiles(provider)) {
      return [];
    }
    seen.add(id);
    const profile: ProviderAccount = { id, provider, label };
    if (account?.mode === "router") {
      profile.mode = "router";
      const baseUrl = cleanRouterBaseUrl(account.baseUrl);
      if (baseUrl) profile.baseUrl = baseUrl;
    }
    return [profile];
  });
  if (defaultAccountHidden(provider)) return profiles;
  return [
    {
      id: DEFAULT_PROVIDER_ACCOUNT_ID,
      provider,
      label: defaultLabel,
      isDefault: true,
    },
    ...profiles,
  ];
}

/** doi fork: true once the user removed the CLI's own login from the list. */
export function defaultAccountHidden(provider: ProviderAccountProvider): boolean {
  const hidden = readJson<unknown>(HIDDEN_DEFAULTS_KEY, []);
  return Array.isArray(hidden) && hidden.includes(provider);
}

/** doi fork: show the CLI's own login again (e.g. after signing in to it). */
export function showDefaultProviderAccount(provider: ProviderAccountProvider): void {
  if (!defaultAccountHidden(provider)) return;
  const hidden = readJson<unknown>(HIDDEN_DEFAULTS_KEY, []);
  writeJson(
    HIDDEN_DEFAULTS_KEY,
    (Array.isArray(hidden) ? hidden : []).filter((entry) => entry !== provider),
  );
  announceChange();
}

/**
 * doi fork: account used when nothing more specific is chosen. The CLI's own
 * login, unless the user removed it — then the first remaining account.
 */
function fallbackProviderAccountId(provider: ProviderAccountProvider): string {
  if (!defaultAccountHidden(provider)) return DEFAULT_PROVIDER_ACCOUNT_ID;
  return providerAccounts(provider)[0]?.id ?? DEFAULT_PROVIDER_ACCOUNT_ID;
}

export function newProviderAccount(
  provider: ProviderAccountProvider,
  label: string,
): ProviderAccount {
  return {
    id: `account-${crypto.randomUUID()}`,
    provider,
    label:
      cleanLabel(label) || `Account ${providerAccounts(provider).length + 1}`,
  };
}

export function saveProviderAccount(account: ProviderAccount): void {
  if (
    account.id === DEFAULT_PROVIDER_ACCOUNT_ID ||
    !validAccountId(account.id) ||
    !supportsAccountProfiles(account.provider)
  ) {
    return;
  }
  const label = cleanLabel(account.label);
  if (!label) return;
  const stored = readRecord<StoredAccounts>(ACCOUNTS_KEY);
  const next = providerAccounts(account.provider).filter(
    (entry) => entry.id !== account.id,
  );
  const saved: ProviderAccount = {
    id: account.id,
    provider: account.provider,
    label,
  };
  if (account.mode === "router") {
    saved.mode = "router";
    const baseUrl = cleanRouterBaseUrl(account.baseUrl);
    if (baseUrl) saved.baseUrl = baseUrl;
  }
  stored[account.provider] = serializeProviderAccounts([...next, saved]);
  writeJson(ACCOUNTS_KEY, stored);
  announceChange();
}

export function renameProviderAccount(
  provider: ProviderAccountProvider,
  accountId: string,
  label: string,
): ProviderAccount | null {
  if (!validAccountId(accountId)) return null;
  const nextLabel = cleanLabel(label);
  if (!nextLabel) return null;
  const accounts = providerAccounts(provider);
  const target = accounts.find((account) => account.id === accountId);
  if (!target) return null;
  const renamed = { ...target, label: nextLabel };
  const stored = readRecord<StoredAccounts>(ACCOUNTS_KEY);
  stored[provider] = serializeProviderAccounts(
    accounts.map((account) => (account.id === accountId ? renamed : account)),
  );
  writeJson(ACCOUNTS_KEY, stored);
  announceChange();
  return renamed;
}

/** Remove account metadata after native credential cleanup has succeeded. */
export function removeProviderAccount(
  provider: ProviderAccountProvider,
  accountId: string,
): boolean {
  if (!validAccountId(accountId)) return false;
  const accounts = providerAccounts(provider);
  if (!accounts.some((account) => account.id === accountId)) return false;
  if (accountId === DEFAULT_PROVIDER_ACCOUNT_ID) {
    // doi fork: the CLI's own login has no stored entry; hide it instead.
    const hidden = readJson<unknown>(HIDDEN_DEFAULTS_KEY, []);
    writeJson(HIDDEN_DEFAULTS_KEY, [
      ...(Array.isArray(hidden) ? hidden : []),
      provider,
    ]);
  } else {
    const stored = readRecord<StoredAccounts>(ACCOUNTS_KEY);
    stored[provider] = serializeProviderAccounts(
      accounts.filter((account) => account.id !== accountId),
    );
    writeJson(ACCOUNTS_KEY, stored);
  }

  const selections = readRecord<StoredSelections>(SELECTIONS_KEY);
  for (const [key, selection] of Object.entries(selections)) {
    if (!isRecord(selection) || selection[provider] !== accountId) continue;
    const nextSelection = { ...selection };
    delete nextSelection[provider];
    if (Object.keys(nextSelection).length === 0) delete selections[key];
    else selections[key] = nextSelection;
  }
  writeJson(SELECTIONS_KEY, selections);
  announceChange();
  return true;
}

function serializeProviderAccounts(
  accounts: ProviderAccount[],
): ProviderAccount[] {
  return accounts.flatMap((account) => {
    const label = cleanLabel(account.label);
    if (!label) return [];
    if (
      account.id === DEFAULT_PROVIDER_ACCOUNT_ID &&
      label === DEFAULT_PROVIDER_ACCOUNT_LABEL
    ) {
      return [];
    }
    const baseUrl =
      account.mode === "router" ? cleanRouterBaseUrl(account.baseUrl) : "";
    return [
      {
        id: account.id,
        provider: account.provider,
        label,
        ...(account.mode === "router"
          ? { mode: "router" as const, ...(baseUrl ? { baseUrl } : {}) }
          : {}),
      },
    ];
  });
}

/** http(s) address with no embedded user or password. Empty when unusable. */
export function cleanRouterBaseUrl(value: unknown): string {
  if (typeof value !== "string") return "";
  const url = value.trim().replace(/\/+$/, "");
  if (
    url.length === 0 ||
    url.length > 200 ||
    /[\s"'\\]/.test(url) ||
    !/^https?:\/\//.test(url)
  ) {
    return "";
  }
  const rest = url.replace(/^https?:\/\//, "");
  if (!rest || rest.includes("@") || rest.startsWith("/")) return "";
  return url;
}

/** Picker label. Router accounts include the host so a folder's choice is obvious. */
export function providerAccountChoiceLabel(account: ProviderAccount): string {
  if (account.mode !== "router") return account.label;
  const host = routerHost(account.baseUrl);
  return host ? `${account.label} · ${host}` : `${account.label} · router`;
}

function routerHost(baseUrl: string | undefined): string {
  const url = cleanRouterBaseUrl(baseUrl);
  if (!url) return "";
  return url.replace(/^https?:\/\//, "").split(/[/?#]/)[0] ?? "";
}

export function providerAccountExists(
  provider: ProviderAccountProvider,
  accountId: string | undefined,
): boolean {
  return providerAccounts(provider).some((account) => account.id === accountId);
}

/** A folder's own choice, when one is stored and the account still exists. */
export function explicitProviderAccountId(
  provider: ProviderAccountProvider,
  project: string | undefined,
): string | undefined {
  const selections = readRecord<StoredSelections>(SELECTIONS_KEY);
  const id = selections[selectionKey(project)]?.[provider];
  return providerAccounts(provider).some((account) => account.id === id)
    ? id
    : undefined;
}

/** doi fork: the project group `project` belongs to, if any. */
export function groupIdForProject(project: string | undefined): string | undefined {
  if (!project) return undefined;
  return projectGroupIdForPath(project, loadProjectGroupAssignments());
}

function groupSelectionKey(groupId: string): string {
  return `${GROUP_SELECTION_PREFIX}${groupId}`;
}

/** doi fork: a group's own choice, when one is stored and the account still exists. */
export function explicitGroupProviderAccountId(
  provider: ProviderAccountProvider,
  groupId: string,
): string | undefined {
  const selections = readRecord<StoredSelections>(SELECTIONS_KEY);
  const id = selections[groupSelectionKey(groupId)]?.[provider];
  return providerAccounts(provider).some((account) => account.id === id)
    ? id
    : undefined;
}

/** doi fork: true when the folder's space lets it run on this account. */
export function projectMayUseAccount(
  provider: ProviderAccountProvider,
  project: string | undefined,
  accountId: string,
): boolean {
  if (!supportsAccountProfiles(provider)) return true;
  const space = spaceForProject(project);
  return !space || spaceAllowsAccount(space, provider, accountId);
}

function usableAccountId(
  provider: ProviderAccountProvider,
  project: string | undefined,
  accountId: string | undefined,
): string | undefined {
  return accountId &&
    providerAccountExists(provider, accountId) &&
    projectMayUseAccount(provider, project, accountId)
    ? accountId
    : undefined;
}

/**
 * doi fork: what a project with no override of its own would use — its
 * space's default, else its group's pick, else the only account its space
 * allows. An account the space forbids is skipped, never chosen. Projects
 * never fall back to the global account: a folder nobody chose an account for
 * is "missing", so it cannot quietly run on the wrong subscription. Only the
 * home folder (`~`, monos) still uses it.
 */
export function inheritedProviderAccountId(
  provider: ProviderAccountProvider,
  project: string | undefined,
): string | undefined {
  const groupId = groupIdForProject(project);
  const space =
    groupId && supportsAccountProfiles(provider)
      ? spaceForGroup(groupId)
      : undefined;
  if (space && supportsAccountProfiles(provider)) {
    const preferred = usableAccountId(
      provider,
      project,
      space.accounts?.[provider],
    );
    if (preferred) return preferred;
  }
  const fromGroup = groupId
    ? usableAccountId(
        provider,
        project,
        explicitGroupProviderAccountId(provider, groupId),
      )
    : undefined;
  if (fromGroup) return fromGroup;
  if (groupId && supportsAccountProfiles(provider)) {
    const only = spaceAccountForGroup(
      provider,
      groupId,
      providerAccounts(provider).map((account) => account.id),
    );
    if (only) return only;
  }
  return isHomeScope(project)
    ? selectedProviderAccountId(provider, GLOBAL_PROVIDER_ACCOUNT_SCOPE)
    : undefined;
}

/**
 * doi fork: true when a project folder must not start a chat yet — the
 * provider has 2+ accounts and nothing allowed was chosen for the folder.
 */
export function providerAccountMissing(
  provider: HarnessId,
  project: string | undefined,
): boolean {
  if (!supportsAccountProfiles(provider)) return false;
  if (providerAccounts(provider).length < 2) return false;
  if (selectionKey(project) === GLOBAL_PROVIDER_ACCOUNT_SCOPE) return false;
  if (isHomeScope(project)) return false;
  return (
    usableAccountId(
      provider,
      project,
      explicitProviderAccountId(provider, project),
    ) == null && inheritedProviderAccountId(provider, project) == null
  );
}

/** The home folder, written `~` or expanded (`/Users/me`). */
function isHomeScope(project: string | undefined): boolean {
  return prettyCwd(selectionKey(project)) === "~";
}

/**
 * Account new chats in `project` should start with: a folder override, then
 * what the folder inherits, then (home folder only) the global account, then
 * the provider CLI's own login.
 */
export function selectedProviderAccountId(
  provider: ProviderAccountProvider,
  project: string | undefined,
): string {
  const explicit = explicitProviderAccountId(provider, project);
  if (selectionKey(project) === GLOBAL_PROVIDER_ACCOUNT_SCOPE) {
    return explicit ?? fallbackProviderAccountId(provider);
  }
  return (
    usableAccountId(provider, project, explicit) ??
    inheritedProviderAccountId(provider, project) ??
    fallbackProviderAccountId(provider)
  );
}

/** doi fork: bind a project group's new projects to an account. */
export function selectGroupProviderAccount(
  provider: ProviderAccountProvider,
  groupId: string,
  accountId: string,
): void {
  if (!providerAccounts(provider).some((account) => account.id === accountId)) {
    return;
  }
  const selections = readRecord<StoredSelections>(SELECTIONS_KEY);
  const key = groupSelectionKey(groupId);
  selections[key] = { ...selections[key], [provider]: accountId };
  writeJson(SELECTIONS_KEY, selections);
  announceChange();
}

/** doi fork: drop a group's choice so its projects follow the global default again. */
export function clearGroupProviderAccountSelection(
  provider: ProviderAccountProvider,
  groupId: string,
): void {
  const selections = readRecord<StoredSelections>(SELECTIONS_KEY);
  const key = groupSelectionKey(groupId);
  const current = selections[key];
  if (!current || current[provider] == null) return;
  const next = { ...current };
  delete next[provider];
  if (Object.keys(next).length === 0) delete selections[key];
  else selections[key] = next;
  writeJson(SELECTIONS_KEY, selections);
  announceChange();
}

/** doi fork: drop every account choice stored for a deleted group. */
export function clearGroupProviderAccountSelections(groupId: string): void {
  const key = groupSelectionKey(groupId);
  const selections = readRecord<StoredSelections>(SELECTIONS_KEY);
  if (!selections[key]) return;
  delete selections[key];
  writeJson(SELECTIONS_KEY, selections);
  announceChange();
}

export function selectProviderAccount(
  provider: ProviderAccountProvider,
  project: string | undefined,
  accountId: string,
): void {
  if (!providerAccounts(provider).some((account) => account.id === accountId)) {
    return;
  }
  // The global scope's "default" means "no override", not a stored stamp.
  // A folder can still store the default id to opt out of a global account.
  if (
    selectionKey(project) === GLOBAL_PROVIDER_ACCOUNT_SCOPE &&
    accountId === DEFAULT_PROVIDER_ACCOUNT_ID
  ) {
    clearProviderAccountSelection(provider, project);
    return;
  }
  const selections = readRecord<StoredSelections>(SELECTIONS_KEY);
  const key = selectionKey(project);
  selections[key] = { ...selections[key], [provider]: accountId };
  writeJson(SELECTIONS_KEY, selections);
  announceChange();
}

/** Drop a folder's choice so it follows the global default again. */
export function clearProviderAccountSelection(
  provider: ProviderAccountProvider,
  project: string | undefined,
): void {
  const selections = readRecord<StoredSelections>(SELECTIONS_KEY);
  const key = selectionKey(project);
  const current = selections[key];
  if (!current || current[provider] == null) return;
  const next = { ...current };
  delete next[provider];
  if (Object.keys(next).length === 0) delete selections[key];
  else selections[key] = next;
  writeJson(SELECTIONS_KEY, selections);
  announceChange();
}

/** Drop every account choice stored for a removed project. */
export function clearProviderAccountSelections(project: string): void {
  const key = selectionKey(project);
  if (key === GLOBAL_PROVIDER_ACCOUNT_SCOPE) return;
  const selections = readRecord<StoredSelections>(SELECTIONS_KEY);
  if (!selections[key]) return;
  delete selections[key];
  writeJson(SELECTIONS_KEY, selections);
  announceChange();
}

/** Follow a project rename so its account choices are not orphaned. */
export function rebaseProviderAccountSelections(
  from: string,
  to: string,
): void {
  const fromKey = selectionKey(from);
  const toKey = selectionKey(to);
  if (fromKey === toKey || fromKey === GLOBAL_PROVIDER_ACCOUNT_SCOPE) return;
  const selections = readRecord<StoredSelections>(SELECTIONS_KEY);
  const moved = selections[fromKey];
  if (!moved) return;
  selections[toKey] = { ...selections[toKey], ...moved };
  delete selections[fromKey];
  writeJson(SELECTIONS_KEY, selections);
  announceChange();
}

export function providerAccountLabel(
  provider: ProviderAccountProvider,
  accountId: string | undefined,
): string {
  return (
    providerAccounts(provider).find((account) => account.id === accountId)
      ?.label ?? "Default account"
  );
}

export function subscribeProviderAccounts(listener: () => void): () => void {
  const local = () => listener();
  const storage = (event: StorageEvent) => {
    if (
      event.key === ACCOUNTS_KEY ||
      event.key === SELECTIONS_KEY ||
      event.key === HIDDEN_DEFAULTS_KEY
    ) {
      listener();
    }
  };
  window.addEventListener(CHANGE_EVENT, local);
  window.addEventListener("storage", storage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, local);
    window.removeEventListener("storage", storage);
  };
}

function selectionKey(project: string | undefined): string {
  if (project === GLOBAL_PROVIDER_ACCOUNT_SCOPE) {
    return GLOBAL_PROVIDER_ACCOUNT_SCOPE;
  }
  return pathKey(project?.trim() || "~");
}

function cleanLabel(value: unknown): string {
  return typeof value === "string"
    ? value.replace(/\s+/g, " ").trim().slice(0, 48)
    : "";
}

function validAccountId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 80 &&
    /^[A-Za-z0-9_-]+$/.test(value)
  );
}

function readRecord<T>(key: string): T {
  const value = readJson<unknown>(key, {});
  return isRecord(value) ? (value as T) : ({} as T);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // A private or full storage area should not block the provider itself.
  }
}

function announceChange(): void {
  window.dispatchEvent(new Event(CHANGE_EVENT));
}
