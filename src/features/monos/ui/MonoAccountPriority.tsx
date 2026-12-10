/**
 * doi fork: the one ordered list of subscriptions every Mono's new threads
 * try. Each Space still allows only its own accounts.
 */
import { useEffect, useState } from "react";
import {
  MAX_PRIORITY_ENTRIES,
  priorityKey,
  type PriorityEntry,
} from "../../providers/model/accountPriority";
import { subscribeProviderAccounts } from "../../providers/model/providerAccounts";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import {
  accountName,
  monoAccountPriority,
  saveMonoAccountPriority,
  savedAccountPriority,
  subscribeMonoAccountPriority,
  subscriptionAccounts,
} from "../model/monoAccountRoute";

const BUTTON =
  "rounded-md px-1.5 py-0.5 text-[12px] text-content/55 hover:bg-content/10 hover:text-content disabled:pointer-events-none disabled:opacity-30";

export function MonoAccountPriority() {
  const [, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => setVersion((value) => value + 1);
    const accounts = subscribeProviderAccounts(bump);
    const order = subscribeMonoAccountPriority(bump);
    return () => {
      accounts();
      order();
    };
  }, []);
  const list = monoAccountPriority();
  const custom = savedAccountPriority() !== undefined;
  const unused = subscriptionAccounts().filter(
    (choice) => !list.some((entry) => priorityKey(entry) === priorityKey(choice)),
  );
  const save = (next: PriorityEntry[]) => saveMonoAccountPriority(next);
  const move = (from: number, to: number) => {
    const next = [...list];
    next.splice(to, 0, ...next.splice(from, 1));
    save(next);
  };

  return (
    <div className="px-4 py-3.5">
      <p className="text-[12px] leading-relaxed text-content/45">
        {list.length
          ? "Threads a Mono starts take the first subscription here that its Space allows and whose limit is not used up. When a limit runs out mid-task, the thread carries on with the next one. A thread the Mono puts on a named account stays on it. The Mono's own chat and your sessions keep their accounts."
          : "Off: each Mono thread uses its project's account."}
      </p>
      {list.map((entry, index) => (
        <div
          key={priorityKey(entry)}
          className="mt-1.5 flex items-center gap-2 text-[12px] text-content"
        >
          <span className="w-4 text-content/40">{index + 1}.</span>
          <HarnessIcon harness={entry.provider} className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{accountName(entry)}</span>
          <button
            type="button"
            className={BUTTON}
            aria-label={`Move ${accountName(entry)} up`}
            disabled={index === 0}
            onClick={() => move(index, index - 1)}
          >
            ↑
          </button>
          <button
            type="button"
            className={BUTTON}
            aria-label={`Move ${accountName(entry)} down`}
            disabled={index === list.length - 1}
            onClick={() => move(index, index + 1)}
          >
            ↓
          </button>
          <button
            type="button"
            className={BUTTON}
            aria-label={`Remove ${accountName(entry)}`}
            onClick={() => save(list.filter((_, at) => at !== index))}
          >
            Remove
          </button>
        </div>
      ))}
      <div className="mt-2 flex items-center gap-2">
        {unused.length && list.length < MAX_PRIORITY_ENTRIES ? (
          <select
            aria-label="Add a subscription to the order"
            className="rounded-md border border-content/10 bg-transparent px-2 py-1 text-[12px] text-content/70"
            value=""
            onChange={(event) => {
              const choice = unused.find(
                (item) => priorityKey(item) === event.target.value,
              );
              if (choice)
                save([
                  ...list,
                  { provider: choice.provider, accountId: choice.accountId },
                ]);
            }}
          >
            <option value="">Add subscription…</option>
            {unused.map((choice) => (
              <option key={priorityKey(choice)} value={priorityKey(choice)}>
                {accountName(choice)}
              </option>
            ))}
          </select>
        ) : null}
        {custom ? (
          <button
            type="button"
            className={BUTTON}
            onClick={() => saveMonoAccountPriority(undefined)}
          >
            Reset to default
          </button>
        ) : null}
      </div>
    </div>
  );
}
