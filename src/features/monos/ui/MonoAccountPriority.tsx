/**
 * doi fork: the ordered list of subscriptions a Mono's new threads try.
 */
import { useEffect, useState } from "react";
import {
  MAX_PRIORITY_ENTRIES,
  priorityKey,
  type PriorityEntry,
  type PriorityProvider,
} from "../../providers/model/accountPriority";
import {
  providerAccounts,
  subscribeProviderAccounts,
} from "../../providers/model/providerAccounts";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import { updateMono, type Mono } from "../model/mono";

const PROVIDERS: { id: PriorityProvider; name: string }[] = [
  { id: "claude", name: "Claude Code" },
  { id: "codex", name: "Codex" },
];

const BUTTON =
  "rounded-md px-1.5 py-0.5 text-[12px] text-content/55 hover:bg-content/10 hover:text-content disabled:pointer-events-none disabled:opacity-30";

export function MonoAccountPriority({ mono }: { mono: Mono }) {
  const [, setVersion] = useState(0);
  useEffect(
    () => subscribeProviderAccounts(() => setVersion((value) => value + 1)),
    [],
  );
  const list = mono.accountPriority ?? [];
  // API router accounts bill by key, so they are not offered.
  const choices = PROVIDERS.flatMap(({ id, name }) =>
    providerAccounts(id)
      .filter((account) => account.mode !== "router")
      .map((account) => ({
        entry: { provider: id, accountId: account.id },
        label: `${name} · ${account.label}`,
      })),
  );
  const labelFor = (entry: PriorityEntry) =>
    choices.find((choice) => priorityKey(choice.entry) === priorityKey(entry))
      ?.label ?? "Removed account";
  const unused = choices.filter(
    (choice) =>
      !list.some((entry) => priorityKey(entry) === priorityKey(choice.entry)),
  );
  const save = (next: PriorityEntry[]) =>
    updateMono(mono.id, (current) => ({
      ...current,
      accountPriority: next.length ? next : undefined,
    }));
  const move = (from: number, to: number) => {
    const next = [...list];
    next.splice(to, 0, ...next.splice(from, 1));
    save(next);
  };

  return (
    <div className="border-b border-content/5 px-4 pb-3.5 last:border-b-0">
      <p className="pt-2 text-[12px] leading-relaxed text-content/45">
        {list.length
          ? "New threads take the first subscription whose limit is not used up. This overrides the project's account for them; existing and manual sessions keep theirs."
          : "Subscription priority for new threads is off: each thread uses its project's account."}
      </p>
      {list.map((entry, index) => (
        <div
          key={priorityKey(entry)}
          className="mt-1.5 flex items-center gap-2 text-[12px] text-content"
        >
          <span className="w-4 text-content/40">{index + 1}.</span>
          <HarnessIcon harness={entry.provider} className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{labelFor(entry)}</span>
          <button
            type="button"
            className={BUTTON}
            aria-label={`Move ${labelFor(entry)} up`}
            disabled={index === 0}
            onClick={() => move(index, index - 1)}
          >
            ↑
          </button>
          <button
            type="button"
            className={BUTTON}
            aria-label={`Move ${labelFor(entry)} down`}
            disabled={index === list.length - 1}
            onClick={() => move(index, index + 1)}
          >
            ↓
          </button>
          <button
            type="button"
            className={BUTTON}
            aria-label={`Remove ${labelFor(entry)}`}
            onClick={() => save(list.filter((_, at) => at !== index))}
          >
            Remove
          </button>
        </div>
      ))}
      {unused.length && list.length < MAX_PRIORITY_ENTRIES ? (
        <select
          aria-label="Add a subscription to the priority"
          className="mt-2 rounded-md border border-content/10 bg-transparent px-2 py-1 text-[12px] text-content/70"
          value=""
          onChange={(event) => {
            const choice = unused.find(
              (item) => priorityKey(item.entry) === event.target.value,
            );
            if (choice) save([...list, choice.entry]);
          }}
        >
          <option value="">Add subscription…</option>
          {unused.map((choice) => (
            <option
              key={priorityKey(choice.entry)}
              value={priorityKey(choice.entry)}
            >
              {choice.label}
            </option>
          ))}
        </select>
      ) : null}
    </div>
  );
}
