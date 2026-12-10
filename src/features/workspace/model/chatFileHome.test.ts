import { describe, expect, it } from "vitest";
import { chatFileHome } from "./chatFileHome";

const home = "/Users/me";
const fanta = "/Users/me/jobs/fanta";
const doi = "/Users/me/pro/doi";
const base = {
  home,
  projects: [doi, fanta],
  fallback: fanta,
};
const sheet = `${fanta}/shared/table.xlsx`;

describe("doi fork: chatFileHome", () => {
  it("puts a Mono's file under its space's project, not the one underneath", () => {
    // A Mono chat has no folders of its own, even when opened from `home`.
    for (const chat of [undefined, { cwd: home, projectCwd: home }])
      expect(
        chatFileHome({ ...base, chat, path: sheet, spaceCwds: [fanta] }),
      ).toEqual({ cwd: fanta, projectCwd: fanta });
  });

  it("keeps a project chat's file beside that chat and its worktree", () => {
    const chat = { cwd: `${doi}-worktrees/a`, projectCwd: doi };
    expect(
      chatFileHome({ ...base, chat, path: sheet, spaceCwds: [doi] }),
    ).toEqual(chat);
  });

  it("ignores a chat from outside the space on screen", () => {
    const chat = { cwd: doi, projectCwd: doi };
    expect(
      chatFileHome({ ...base, chat, path: sheet, spaceCwds: [fanta] }),
    ).toEqual({ cwd: fanta, projectCwd: fanta });
  });

  it("falls back to a project of the space for a file outside all of them", () => {
    expect(
      chatFileHome({
        ...base,
        fallback: doi,
        path: `${home}/Downloads/a.pdf`,
        spaceCwds: [fanta],
      }),
    ).toEqual({ cwd: fanta, projectCwd: fanta });
  });

  it("outside the Mono layout picks the project holding the file", () => {
    expect(chatFileHome({ ...base, fallback: doi, path: sheet })).toEqual({
      cwd: fanta,
      projectCwd: fanta,
    });
  });
});
