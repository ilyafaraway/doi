import { describe, expect, it } from "vitest";
import { titleTabClosable } from "../../../app/shell/TitleBar";
import { pinTabFirst, withSpaceMonoTab } from "./spaceMonoTab";

describe("space Mono tab", () => {
  // Repro: switching to a space whose last thread reopens never opens its
  // Mono, so the Mono had no tab until it was opened again.
  it("keeps the space's Mono tab when it was never opened", () => {
    expect(withSpaceMonoTab([], "moai")).toEqual(["moai"]);
  });

  it("brings it back after Close Others / Close All dropped it", () => {
    expect(withSpaceMonoTab(["ilai"], "moai")).toEqual(["moai", "ilai"]);
  });

  it("does not duplicate an open one and leaves other layouts alone", () => {
    expect(withSpaceMonoTab(["ilai", "moai"], "moai")).toEqual([
      "ilai",
      "moai",
    ]);
    expect(withSpaceMonoTab(["ilai"], undefined)).toEqual(["ilai"]);
  });

  it("stands first among many tabs, after a file or a drag", () => {
    const tabs = Array.from({ length: 20 }, (_, i) => ({ id: `t${i}` }));
    const withMono = [
      ...tabs.slice(0, 7),
      { id: "mono:moai" },
      ...tabs.slice(7),
    ];
    const pinned = pinTabFirst(withMono, "mono:moai");
    expect(pinned[0].id).toBe("mono:moai");
    expect(pinned.slice(1)).toEqual(tabs);
  });

  it("changes nothing without a pinned tab", () => {
    const tabs = [{ id: "a" }, { id: "b" }];
    expect(pinTabFirst(tabs, undefined)).toEqual(tabs);
    expect(pinTabFirst(tabs, "missing")).toEqual(tabs);
  });

  it("has no close button in the strip, however many tabs there are", () => {
    const tab = {
      id: "mono:moai",
      pinned: true,
      project: "",
      title: "moai",
      more: [],
      sessionCount: 0,
      harnesses: [],
      busyHarnesses: [],
      files: [],
    };
    expect(titleTabClosable(tab, 20)).toBe(false);
    expect(titleTabClosable({ ...tab, pinned: false }, 20)).toBe(true);
  });
});
