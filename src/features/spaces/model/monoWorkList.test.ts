import { describe, expect, it } from "vitest";
import {
  monoWorkSection,
  stickyMonoWorkSection,
  worstMonoWorkSection,
} from "./monoWorkList";

const idle = { needsInput: false, busy: false, unseenDone: false, draft: false };

describe("monoWorkList", () => {
  it("sorts a thread by its state", () => {
    expect(monoWorkSection({ ...idle, needsInput: true, busy: true })).toBe("needs");
    expect(monoWorkSection({ ...idle, draft: true })).toBe("needs");
    expect(monoWorkSection({ ...idle, busy: true })).toBe("working");
    expect(monoWorkSection({ ...idle, unseenDone: true })).toBe("done");
    expect(monoWorkSection(idle)).toBe("archive");
  });

  it("raises a group to its worst member", () => {
    expect(worstMonoWorkSection(["done", "working", "archive"])).toBe("working");
    expect(worstMonoWorkSection([])).toBe("archive");
  });

  it("keeps a read thread in place until something needs more attention", () => {
    expect(stickyMonoWorkSection("archive", "done")).toBe("done");
    expect(stickyMonoWorkSection("working", "done")).toBe("working");
    expect(stickyMonoWorkSection("archive", undefined)).toBe("archive");
  });
});
