import { invoke } from "@tauri-apps/api/core";
import type { ProviderAccountProvider } from "./providerAccounts";

/** Remove a named profile's native credentials before its UI metadata. */
export async function removeProviderAccountCredentials(
  provider: ProviderAccountProvider,
  accountId: string,
): Promise<void> {
  await invoke("provider_account_remove", { provider, accountId });
}

/**
 * Save a router profile. The key goes to the OS keychain. Pass an empty
 * secret to keep the key already stored and only update the base URL.
 */
export async function saveProviderRouterAccount(
  provider: ProviderAccountProvider,
  accountId: string,
  baseUrl: string,
  secret: string,
): Promise<void> {
  await invoke("provider_account_router_save", {
    provider,
    accountId,
    baseUrl,
    secret,
  });
}
