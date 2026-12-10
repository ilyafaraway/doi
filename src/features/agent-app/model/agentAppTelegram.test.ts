import { describe, expect, it, vi } from "vitest";
import { newSession } from "../../sessions/model/session";
import {
  handleAgentApp,
  type AgentAppHost,
  type TelegramFileOutcome,
} from "./agentApp";

function fixture(outcome: TelegramFileOutcome | Error, mono = true) {
  const source = newSession("codex", "/tmp/project", "codex:test");
  source.id = mono ? "mono-chat" : "project-thread";
  const sendTelegramFile = vi.fn(async () => {
    if (outcome instanceof Error) throw outcome;
    return outcome;
  });
  const host = {
    isMono: (id: string) => id === "mono-chat",
    isHabitRun: (id: string) => id === "habit-run",
    monoOf: (id: string) =>
      id === "mono-chat" || id === "habit-run"
        ? { id: "ilai", projects: [] }
        : undefined,
    sendTelegramFile,
  } as unknown as AgentAppHost;
  return { source, host, sendTelegramFile };
}

const send = (
  source: ReturnType<typeof fixture>["source"],
  host: AgentAppHost,
  input: Record<string, unknown>,
  requestId = "r1",
) => handleAgentApp(source, requestId, "telegram.sendFile", input, host);

describe("telegram.sendFile", () => {
  it("sends a file with an optional caption to the calling Mono's own bot", async () => {
    const { source, host, sendTelegramFile } = fixture({
      status: "sent",
      reason: "",
    });
    await expect(
      send(source, host, { path: " /tmp/report.pdf ", caption: " лови " }),
    ).resolves.toEqual({ sent: true, to: "the user's paired Telegram chat" });
    expect(sendTelegramFile).toHaveBeenCalledWith(
      "ilai",
      "/tmp/report.pdf",
      "лови",
    );
    await send(source, host, { path: "/tmp/a.png" }, "r2");
    expect(sendTelegramFile).toHaveBeenLastCalledWith(
      "ilai",
      "/tmp/a.png",
      undefined,
    );
  });

  it("never lets the caller pick a chat, and only Monos may send", async () => {
    const { source, host, sendTelegramFile } = fixture({
      status: "sent",
      reason: "",
    });
    await expect(
      send(source, host, { path: "/tmp/a.pdf", chatId: 1 }),
    ).rejects.toThrow("Unknown telegram.sendFile fields: chatId");
    await expect(send(source, host, {})).rejects.toThrow("path");
    await expect(
      send(source, host, { path: "/tmp/a.pdf", caption: 5 }),
    ).rejects.toThrow("caption");
    const other = fixture({ status: "sent", reason: "" }, false);
    await expect(
      send(other.source, other.host, { path: "/tmp/a.pdf" }),
    ).rejects.toThrow("Only a Mono");
    expect(sendTelegramFile).not.toHaveBeenCalled();
    expect(other.sendTelegramFile).not.toHaveBeenCalled();
  });

  it("reports every failure to the caller", async () => {
    for (const [outcome, text] of [
      [{ status: "skipped", reason: "" }, "no Telegram bot paired"],
      [
        { status: "rejected", reason: "Forbidden: bot was blocked by the user" },
        "Not sent to Telegram: Forbidden: bot was blocked by the user",
      ],
      [
        { status: "rejected", reason: "path must be absolute" },
        "Not sent to Telegram: path must be absolute",
      ],
    ] as const) {
      const { source, host } = fixture(outcome);
      await expect(send(source, host, { path: "/tmp/a.pdf" })).rejects.toThrow(
        text,
      );
    }
  });

  it("does not upload again after an unknown outcome under the same request ID", async () => {
    for (const outcome of [
      { status: "unknown", reason: "Telegram: ошибка сети (Io)" } as const,
      new Error("IPC closed"),
    ]) {
      const { source, host, sendTelegramFile } = fixture(outcome);
      const id = outcome instanceof Error ? "ipc" : "net";
      await expect(send(source, host, { path: "/tmp/a.pdf" }, id)).rejects.toThrow(
        "Do not resend",
      );
      await expect(send(source, host, { path: "/tmp/a.pdf" }, id)).rejects.toThrow(
        "outcome unknown",
      );
      expect(sendTelegramFile).toHaveBeenCalledTimes(1);
    }
  });
});
