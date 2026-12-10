// doi fork: a retried /operator launch is the same launch.
import { expect, it } from "vitest";
import { sameSubmittedPrompt } from "./operatorCommand";

it("matches a saved /operator turn, and only that one", () => {
  const saved = { text: "plan it", doi: true };
  expect(sameSubmittedPrompt(saved, "/operator plan it")).toBe(true);
  expect(sameSubmittedPrompt(saved, "/operator plan other")).toBe(false);
  expect(sameSubmittedPrompt({ text: "plan it" }, "/operator plan it")).toBe(false);
});
