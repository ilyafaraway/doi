import { isTauri } from "@tauri-apps/api/core";
import {
  codexAccountCatalog,
  refreshCodexAccountCatalog,
  subscribeCodexAccountCatalog,
} from "../../../integrations/harness/providers/codex/codexCatalog";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import {
  findModel,
  modelsFor,
  resolveModel,
  type AgentModel,
} from "../model/models";
import type { HarnessId } from "../model/session";
import {
  hasProbedHarnessAvailability,
  isHarnessAvailable,
  probeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";

/** Where the model picker gets its models and provider availability. The
 * default is this computer's catalog; a remote session supplies its host's. */
export type ModelSource = {
  /** Present only for non-local sources; local sources use global stores. */
  id?: string;
  modelsFor(harness: HarnessId): AgentModel[];
  resolve(harness: HarnessId, id?: string): AgentModel;
  find(id: string): AgentModel | undefined;
  available(harness: HarnessId): boolean;
  probed(): boolean;
  codexCatalogStatus?: "idle" | "loading" | "ready" | "error";
  /** Refresh availability and catalogs, when the source supports it. */
  refresh(harnesses: HarnessId[]): void;
};

export const LOCAL_MODEL_SOURCE: ModelSource = {
  modelsFor,
  resolve: resolveModel,
  find: findModel,
  available: isHarnessAvailable,
  probed: hasProbedHarnessAvailability,
  refresh: (harnesses) => {
    void probeHarnessAvailability();
    void refreshHarnessCatalogs(harnesses);
  },
};

export const ModelSourceContext =
  createContext<ModelSource>(LOCAL_MODEL_SOURCE);

export const useModelSource = () => useContext(ModelSourceContext);

/** A chat uses the catalog from the same Codex login that runs its turns. */
export function useCodexAccountModelSource(
  accountId: string | undefined,
  enabled: boolean,
) {
  const base = useModelSource();
  const snapshot = () => (accountId ? codexAccountCatalog(accountId) : null);
  const catalog = useSyncExternalStore(
    subscribeCodexAccountCatalog,
    snapshot,
    snapshot,
  );
  useEffect(() => {
    if (
      enabled &&
      accountId &&
      isTauri() &&
      codexAccountCatalog(accountId).status === "idle"
    ) {
      void refreshCodexAccountCatalog(accountId);
    }
  }, [accountId, enabled]);
  return useMemo<ModelSource>(() => {
    if (!accountId || !catalog) return base;
    return {
      ...base,
      modelsFor: (harness) =>
        harness === "codex" ? catalog.models : base.modelsFor(harness),
      resolve: (harness, id) =>
        harness === "codex"
          ? resolveModel(harness, id, catalog.models)
          : base.resolve(harness, id),
      find: (id) =>
        id.startsWith("codex:")
          ? catalog.models.find((model) => model.id === id)
          : base.find(id),
      codexCatalogStatus: catalog.status,
      refresh: (harnesses) => {
        base.refresh(harnesses.filter((harness) => harness !== "codex"));
        if (harnesses.includes("codex"))
          void refreshCodexAccountCatalog(accountId);
      },
    };
  }, [accountId, base, catalog]);
}
