import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

type BotStatus = {
  monoId: string;
  slug: string;
  enabled: boolean;
  connected: boolean;
  lastError: string;
};

async function listBots(): Promise<BotStatus[]> {
  try {
    return await invoke<BotStatus[]>("telegram_list");
  } catch {
    return [];
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * One Mono, one Telegram bot: a slug names which Keychain entry holds its
 * token (the owner puts it there himself, in Terminal — never typed here),
 * and a switch turns the bridge on. Rust does the rest: polling, forwarding
 * messages in, sending replies back.
 */
export function MonoTelegramSettings({ monoId }: { monoId: string }) {
  const [slug, setSlug] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let disposed = false;
    void listBots().then((bots) => {
      if (disposed) return;
      const mine = bots.find((bot) => bot.monoId === monoId);
      if (mine) {
        setSlug(mine.slug);
        setEnabled(mine.enabled);
        setConnected(mine.connected);
        setError(mine.lastError);
      }
    });
    return () => {
      disposed = true;
    };
  }, [monoId]);

  const save = async (nextSlug: string, nextEnabled: boolean) => {
    setSaving(true);
    setError("");
    try {
      const bots = await invoke<BotStatus[]>("telegram_set", {
        monoId,
        slug: nextSlug,
        enabled: nextEnabled,
      });
      const mine = bots.find((bot) => bot.monoId === monoId);
      setEnabled(mine?.enabled ?? nextEnabled);
      setConnected(mine?.connected ?? false);
      setError(mine?.lastError ?? "");
    } catch (caught) {
      setError(message(caught));
      setEnabled(false);
    } finally {
      setSaving(false);
    }
  };

  const reset = async () => {
    setSaving(true);
    setError("");
    try {
      const bots = await invoke<BotStatus[]>("telegram_reset", { monoId });
      const mine = bots.find((bot) => bot.monoId === monoId);
      setConnected(mine?.connected ?? false);
    } catch (caught) {
      setError(message(caught));
    } finally {
      setSaving(false);
    }
  };

  const status = !enabled
    ? ""
    : connected
      ? "Подключён. Отвечает только тому, кто написал первым — остальных не слушает."
      : "Включён — ждём, когда вы первым напишете боту в Telegram.";

  return (
    <div className="flex flex-col gap-2 px-3 py-2">
      <div className="flex items-center gap-2">
        <input
          aria-label="Метка бота (slug в Keychain)"
          placeholder="например, work1"
          value={slug}
          disabled={saving}
          onChange={(event) => setSlug(event.target.value)}
          onBlur={() => {
            if (slug.trim() && slug.trim() !== slug) setSlug(slug.trim());
          }}
          className="h-8 flex-1 rounded-md border border-stroke bg-transparent px-2 text-[12px] text-content outline-none placeholder:text-content/40"
        />
        <button
          type="button"
          disabled={saving || !slug.trim()}
          onClick={() => void save(slug.trim(), !enabled)}
          className={`h-8 shrink-0 rounded-md border border-stroke px-3 text-[12px] ${
            enabled
              ? "text-content/70 hover:bg-content/5"
              : "bg-content/90 text-bg hover:bg-content"
          }`}
        >
          {enabled ? "Отключить" : "Включить"}
        </button>
        {enabled && connected ? (
          <button
            type="button"
            disabled={saving}
            onClick={() => void reset()}
            title="Забыть, кто сейчас привязан, и ждать нового первого сообщения"
            className="h-8 shrink-0 rounded-md border border-stroke px-3 text-[12px] text-content/70 hover:bg-content/5"
          >
            Отвязать
          </button>
        ) : null}
      </div>
      {status ? (
        <p className="text-[12px] leading-5 text-content/50">{status}</p>
      ) : null}
      {error ? (
        <pre className="whitespace-pre-wrap rounded-md border border-stroke bg-content/[0.03] p-2 text-[11px] leading-5 text-red-400">
          {error}
        </pre>
      ) : null}
    </div>
  );
}
