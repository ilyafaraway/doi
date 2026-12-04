import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";

type Status = {
  enabled: boolean;
  running: boolean;
  port: number;
  urls: string[];
  password: string;
  keepAwake: boolean;
  awake: boolean;
  bind: string;
  lastError: string;
  tailscale: boolean;
  needsTailscale: boolean;
};

const input =
  "w-full rounded-lg border border-content/15 bg-content/3 px-3 py-2 text-[13px] outline-none focus:border-content/35";
const button =
  "rounded-lg bg-selection px-3 py-2 text-[13px] font-medium hover:bg-selection-hover disabled:opacity-40";
const quiet =
  "px-3 py-2 text-[13px] text-content/50 hover:text-content disabled:opacity-40";

export function PhoneRemoteSettings() {
  const [status, setStatus] = useState<Status | null>(null);
  const [bind, setBind] = useState("");
  const [bindReady, setBindReady] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let disposed = false;
    const load = async () => {
      try {
        const next = await invoke<Status | null>("phone_remote_status");
        if (!disposed && next && typeof next === "object") {
          setStatus(next);
          setBindReady((ready) => {
            if (!ready) setBind(next.bind);
            return true;
          });
        }
      } catch (reason) {
        if (!disposed) setError(String(reason));
      }
    };
    void load();
    const timer = setInterval(() => void load(), 3000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, []);

  const save = async (patch: {
    enabled: boolean;
    keepAwake: boolean;
    bind: string;
    regenerate: boolean;
  }) => {
    setBusy(true);
    setError("");
    try {
      setStatus(
        await invoke<Status>("phone_remote_configure", {
          enabled: patch.enabled,
          keepAwake: patch.keepAwake,
          bind: patch.bind,
          regenerate: patch.regenerate,
        }),
      );
      setBind(patch.bind);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const enabled = status?.enabled ?? false;
  const keepAwake = status?.keepAwake ?? true;

  return (
    <div
      data-setting-id="phone-remote"
      className="flex flex-col gap-5 border-t border-stroke pt-8"
    >
      <div className="flex items-end justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-[13px] font-semibold text-content">
            Phone browser
          </h2>
          <p className="mt-1 text-[12px] leading-relaxed text-content/45">
            Send prompts from your phone or another laptop. Off until you turn
            it on. The page stays on this Mac and on Tailscale. It is not
            opened to the public internet.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-label="Allow phone browser"
          aria-checked={enabled}
          disabled={!status || busy}
          onClick={() =>
            void save({
              enabled: !enabled,
              keepAwake,
              bind,
              regenerate: false,
            })
          }
          className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
            enabled ? "bg-accent" : "bg-content/20"
          }`}
        >
          <span
            className={`absolute top-0.5 size-4 rounded-full bg-white transition-[left] ${
              enabled ? "left-4.5" : "left-0.5"
            }`}
          />
        </button>
      </div>

      <label className="flex items-center gap-2 text-[13px] text-content/70">
        <input
          type="checkbox"
          checked={keepAwake}
          disabled={!status || busy}
          onChange={(event) =>
            void save({
              enabled,
              keepAwake: event.target.checked,
              bind,
              regenerate: false,
            })
          }
        />
        Keep this Mac awake while phone access is on
      </label>

      {status?.needsTailscale ? (
        <p className="text-[12px] leading-relaxed text-content/55">
          Tailscale is not connected, so the page is only on this Mac
          (127.0.0.1). Install Tailscale, sign in with the same account on the
          phone, and the Tailscale address will show up here.
        </p>
      ) : null}

      {status?.urls?.length ? (
        <label className="flex flex-col gap-1.5 text-[12px] text-content/55">
          Address
          {status.urls.map((url) => (
            <input key={url} className={input} readOnly value={url} />
          ))}
        </label>
      ) : null}

      <label className="flex flex-col gap-1.5 text-[12px] text-content/55">
        Password
        <input
          className={input}
          readOnly
          value={status?.password ?? ""}
          placeholder="Shown after you turn this on"
          aria-label="Phone password"
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={button}
          disabled={!status?.password || busy}
          onClick={() => {
            const password = status?.password ?? "";
            void navigator.clipboard?.writeText(password).catch(() => undefined);
          }}
        >
          Copy password
        </button>
        <button
          type="button"
          className={quiet}
          disabled={!status || busy}
          onClick={() => {
            void (async () => {
              const confirmed = await ask(
                "The phone will need the new password.",
                { title: "New password", kind: "warning" },
              );
              if (!confirmed) return;
              await save({ enabled, keepAwake, bind, regenerate: true });
            })();
          }}
        >
          New password
        </button>
      </div>

      <label className="flex flex-col gap-1.5 text-[12px] text-content/55">
        Extra address
        <span className="text-[12px] leading-relaxed text-content/40">
          Leave this empty. Fill it in only for a Tailscale or home-network IP
          you want to add. Public internet addresses are rejected.
        </span>
        <div className="flex gap-2">
          <input
            className={input}
            aria-label="Extra address"
            value={bindReady ? bind : (status?.bind ?? "")}
            placeholder="100.x.x.x"
            autoCapitalize="none"
            spellCheck={false}
            onChange={(event) => setBind(event.target.value)}
          />
          <button
            type="button"
            className={`${button} shrink-0`}
            disabled={!status || busy || bind.trim() === (status?.bind ?? "")}
            onClick={() =>
              void save({ enabled, keepAwake, bind: bind.trim(), regenerate: false })
            }
          >
            Save
          </button>
        </div>
      </label>

      {status?.lastError ? (
        <p role="alert" className="text-[12px] leading-relaxed text-red-400">
          {status.lastError}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-[12px] leading-relaxed text-red-400">
          {error}
        </p>
      ) : null}
      {status?.enabled && status.running ? (
        <p className="text-[12px] text-content/45">
          {status.awake
            ? "This Mac is being kept awake."
            : status.keepAwake
              ? "Awake lock is not active on this system."
              : "Sleep is allowed."}
        </p>
      ) : null}
    </div>
  );
}
