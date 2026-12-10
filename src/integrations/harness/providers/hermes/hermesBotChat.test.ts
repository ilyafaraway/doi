// doi fork: a Bot Chat that fails to load must not turn into a new, empty chat.
import { expect, it, vi } from "vitest";

const sent: { id: number; method: string }[] = [];
let onLine: ((line: string) => void) | undefined;

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => "bot-chat" }));
vi.mock("../../../../features/spaces/model/spaces", () => ({
  hermesProfileForSession: () => "moai",
}));
vi.mock("../../core/child", () => ({
  resolveHermesBinary: async () => ({ path: "/fake/hermes" }),
  spawnChild: async () => undefined,
  killChild: async () => undefined,
  unwatchChild: () => undefined,
  watchChild: (_id: string, line: (value: string) => void) => {
    onLine = line;
  },
  writeChild: async (_id: string, line: string) => {
    const message = JSON.parse(line);
    sent.push(message);
    const answer =
      message.method === "initialize"
        ? { result: { protocolVersion: 1 } }
        : { error: { code: -32000, message: "database is locked" } };
    queueMicrotask(() =>
      onLine!(JSON.stringify({ jsonrpc: "2.0", id: message.id, ...answer })),
    );
  },
  readHarnessTextFile: async () => "",
}));

const { sendHermesTurn } = await import("./hermes");

it("reports the failure instead of starting another session", async () => {
  await expect(
    sendHermesTurn({
      sessionId: "bot",
      cwd: "/home",
      model: "hermes:default",
      runtimeMode: "auto",
      text: "hi",
      attachments: [],
      onEvent: () => {},
    }),
  ).rejects.toThrow("Bot Chat");
  expect(sent.map((message) => message.method)).toEqual([
    "initialize",
    "session/load",
  ]);
});
