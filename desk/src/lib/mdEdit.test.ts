import { describe, expect, it } from "vitest";
import { indent, inFence, mdLines, newline, renumber, type Edit } from "./mdEdit";

// "|" marks the caret, or both ends of a selection
const at = (s: string): [string, number, number] => {
  const a = s.indexOf("|"), b = s.lastIndexOf("|");
  return [s.split("|").join(""), a, b > a ? b - 1 : a];
};
const show = (e: Edit | null) => e && (e.start === e.end
  ? e.text.slice(0, e.start) + "|" + e.text.slice(e.start)
  : e.text.slice(0, e.start) + "|" + e.text.slice(e.start, e.end) + "|" + e.text.slice(e.end));
const nl = (s: string) => show(newline(...at(s)));
const tab = (s: string, out = false) => show(indent(...at(s), out));

describe("newline", () => {
  it("continues every marker type", () => {
    expect(nl("- a|")).toBe("- a\n- |");
    expect(nl("* a|")).toBe("* a\n* |");
    expect(nl("  + a|")).toBe("  + a\n  + |");
    expect(nl("1. a|")).toBe("1. a\n2. |");
    expect(nl("3) a|")).toBe("3) a\n4) |");
    expect(nl("- [x] a|")).toBe("- [x] a\n- [ ] |");
    expect(nl("1. [ ] a|")).toBe("1. [ ] a\n2. [ ] |");
  });
  it("ends the list on an empty item", () => {
    expect(nl("- a\n- |")).toBe("- a\n|");
    expect(nl("    2. |")).toBe("|");
    expect(nl("- [ ] |")).toBe("|");
  });
  it("splits an item, replaces a selection and renumbers what follows", () => {
    expect(nl("1. ab| cd\n2. e")).toBe("1. ab\n2. |cd\n3. e");
    expect(nl("- a|bc|d")).toBe("- a\n- |d");
    expect(nl("9. a|\n10. b")).toBe("9. a\n10. |\n11. b");
  });
  it("leaves other lines to the browser", () => {
    expect(nl("abc|")).toBeNull();
    expect(nl("|- a")).toBeNull();
    expect(nl("-a|")).toBeNull();
  });
  it("closes a new fence, only once, and keeps indentation inside", () => {
    expect(nl("```js|")).toBe("```js\n|\n```");
    expect(nl("  ~~~|")).toBe("  ~~~\n  |\n  ~~~");
    expect(nl("```|\nx\n```")).toBe("```\n|\nx\n```");
    expect(nl("```\n  - a|\n```")).toBe("```\n  - a\n  |\n```");
  });
});

describe("inFence", () => {
  const t = "```js\ncode\n```\nafter";
  it("counts the opening line after the marker, not the closing line or what follows", () => {
    expect(inFence(t, 2)).toBe(false);
    expect(inFence(t, 3)).toBe(true);
    expect(inFence(t, 8)).toBe(true);
    expect(inFence(t, 11)).toBe(false);
    expect(inFence(t, t.length)).toBe(false);
  });
  it("needs the same character, at least as many, and no info string to close", () => {
    for (const s of ["````\n```\n", "```\n~~~\n", "```\n```js\n"]) expect(inFence(s, s.length)).toBe(true);
    expect(inFence("```a``` b\n", 10)).toBe(false);
  });
});

describe("indent", () => {
  it("shifts one list line and keeps the caret", () => {
    expect(tab("1. a\n2. b|")).toBe("1. a\n    1. b|");
    expect(tab("1. a\n    1. b|", true)).toBe("1. a\n2. b|");
    expect(tab("- a|", true)).toBe("- a|");
  });
  it("shifts a selection, not the line it ends at column 0 of", () => {
    expect(tab("- |a\n\n- b\n|- c")).toBe("    - |a\n\n    - b\n|- c");
    expect(tab("    - |a\n    - b|", true)).toBe("- |a\n- b|");
  });
  it("uses 2 spaces in code", () => {
    expect(tab("```\na|b")).toBe("```\na  |b");
    expect(tab("```\n|a\nb|\n```")).toBe("```\n  |a\n  b|\n```");
    expect(tab("```\n    a|", true)).toBe("```\n  a|");
  });
  it("leaves Tab alone elsewhere", () => {
    expect(tab("abc|")).toBeNull();
    expect(tab("```\nx\n```\n|")).toBeNull();
  });
});

describe("renumber", () => {
  const re = (s: string) => { const [t, a] = at(s); return show(renumber(t, a)); };
  it("keeps the caret on its character when 9 becomes 10", () => {
    expect(re("9. a\n9. |b")).toBe("9. a\n10. |b");
    expect(re("1. a\n10. |b")).toBe("1. a\n2. |b");
  });
  it("counts nested levels from 1 and keeps the first top number", () => {
    expect(re("3. a|\n    7. b\n    9. c\n3. d\n    5. e\n- f\n    4. g"))
      .toBe("3. a|\n    1. b\n    2. c\n4. d\n    1. e\n- f\n    1. g");
  });
  it("stops at blank lines and never touches code", () => {
    expect(re("1. a|\n\n5. b")).toBe("1. a|\n\n5. b");
    expect(re("1. a|\n   ```\n   7. x\n   ```\n1. b")).toBe("1. a|\n   ```\n   7. x\n   ```\n2. b");
    expect(re("```\n1. a|\n1. b")).toBe("```\n1. a|\n1. b");
  });
});

describe("mdLines", () => {
  it("round-trips and classifies", () => {
    const t = "- [ ] do `x` and **y**\n\n```js\n**no**\n```\nplain";
    const lines = mdLines(t);
    expect(lines.map((l) => l.segs.map((s) => s.text).join("")).join("\n")).toBe(t);
    expect(lines.map((l) => l.kind)).toEqual(["plain", "plain", "fence", "code", "fence", "plain"]);
    expect(lines[0].segs.filter((s) => s.cls).map((s) => [s.cls, s.text])).toEqual([["marker", "- [ ]"], ["code", "`x`"], ["bold", "**y**"]]);
    expect(lines[3].segs).toEqual([{ text: "**no**", cls: "" }]);
  });
});
