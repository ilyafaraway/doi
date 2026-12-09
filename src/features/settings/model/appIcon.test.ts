import { describe, expect, it } from "vitest";
import { coverRect } from "./appIcon";

describe("app icon template", () => {
  it("crops a wide picture to fill the square, centred", () => {
    expect(coverRect(2000, 1000, 824)).toEqual({
      x: -412,
      y: 0,
      w: 1648,
      h: 824,
    });
  });

  it("keeps a square picture as the square", () => {
    expect(coverRect(512, 512, 824)).toEqual({ x: 0, y: 0, w: 824, h: 824 });
  });
});
