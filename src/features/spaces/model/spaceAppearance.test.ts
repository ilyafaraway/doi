// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import {
  APP_LOOK,
  captureLook,
  forgetLook,
  restoreLook,
  switchLook,
} from "./spaceAppearance";

describe("space looks", () => {
  beforeEach(() => localStorage.clear());

  it("keeps each space's look and brings it back on switch", () => {
    localStorage.setItem("doi.accentColor", "#ff0000");
    captureLook(APP_LOOK);

    // A space with no look yet starts from the one on screen.
    expect(switchLook(APP_LOOK, "a")).toBe(false);
    localStorage.setItem("doi.accentColor", "#00ff00");
    localStorage.setItem("doi.diffPalette", "github");

    expect(switchLook("a", APP_LOOK)).toBe(true);
    expect(localStorage.getItem("doi.accentColor")).toBe("#ff0000");
    expect(localStorage.getItem("doi.diffPalette")).toBeNull();

    expect(switchLook(APP_LOOK, "a")).toBe(true);
    expect(localStorage.getItem("doi.accentColor")).toBe("#00ff00");
    expect(localStorage.getItem("doi.diffPalette")).toBe("github");
  });

  it("survives a second window making the same switch", () => {
    localStorage.setItem("doi.accentColor", "blue");
    captureLook("b");
    localStorage.setItem("doi.accentColor", "red");
    switchLook("a", "b");
    switchLook("a", "b");
    switchLook("b", "a");
    expect(localStorage.getItem("doi.accentColor")).toBe("red");
  });

  it("forgets a deleted space's look", () => {
    captureLook("a");
    forgetLook("a");
    expect(restoreLook("a")).toBe(false);
  });
});
