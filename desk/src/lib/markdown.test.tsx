import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown, boxify, parseBlocks, realign, tidyArt } from "./markdown";

const md = (text: string) => renderToStaticMarkup(<Markdown text={text} onLink={() => {}} />);

describe("markdown", () => {
  it("blocks", () => {
    expect(parseBlocks("# T\n\npara one\nstill\n\n---\n")).toEqual([{ t: "h", level: 1, text: "T" }, { t: "p", text: "para one\nstill" }, { t: "hr" }]);
    expect(parseBlocks("```ts\nconst a = 1;\n```")).toEqual([{ t: "code", lang: "ts", text: "const a = 1;", open: false }]);
    expect(parseBlocks("```py\nprint(1)")).toEqual([{ t: "code", lang: "py", text: "print(1)", open: true }]); // streaming
    expect(parseBlocks("- a\n  - b\n- c")).toEqual([{ t: "list", ordered: false, items: [
      { text: "a", children: [{ t: "list", ordered: false, items: [{ text: "b", children: [] }] }] }, { text: "c", children: [] }] }]);
    expect(parseBlocks("1. x\n2. y")[0]).toMatchObject({ t: "list", ordered: true });
    expect(parseBlocks("| a | b |\n|---|---|\n| 1 | 2 |")).toEqual([{ t: "table", head: ["a", "b"], rows: [["1", "2"]] }]);
    expect(parseBlocks("> q")).toEqual([{ t: "quote", children: [{ t: "p", text: "q" }] }]);
  });
  it("inline and links", () => {
    const html = renderToStaticMarkup(<Markdown text={"**b** *i* `c` [x](https://a.b/c) https://d.e [bad](javascript:alert(1))"} onLink={() => {}} />);
    expect(html).toContain("<strong>b</strong>"); expect(html).toContain("<em>i</em>"); expect(html).toContain("<code>c</code>");
    expect(html).toContain('href="https://a.b/c"'); expect(html).toContain('href="https://d.e"');
    expect(html).not.toContain("javascript:");
  });
  it("does not interpret markdown inside code", () => {
    expect(renderToStaticMarkup(<Markdown text={"```\n**x** <b>\n```"} onLink={() => {}} />)).toContain("**x** &lt;b&gt;");
    expect(md("`**x**`")).toContain("<code>**x**</code>");
  });
  it("renders the Review Focus case: lone fence and empty text do not throw", () => {
    for (const t of ["```", "", "|", "- ", "**", "[x](", "> ", "#", "| a |\n|", "_", "1."]) expect(() => md(t)).not.toThrow();
    expect(md("```")).toContain("md-code");
  });
  it("code block has label and copy button; table and heading render", () => {
    const html = md("```ts\nx\n```\n\n## H\n\n| a |\n|---|\n| 1 |");
    expect(html).toContain("md-code-head"); expect(html).toContain("md-copy"); expect(html).toContain("복사"); expect(html).toContain("ts");
    expect(html).toContain("<h2>H</h2>"); expect(html).toContain("md-table"); expect(html).toContain("<td>1</td>");
  });
  it("nested ordered list and mixed blocks", () => {
    expect(parseBlocks("1. a\n   - b\n2. c")).toEqual([{ t: "list", ordered: true, items: [
      { text: "a", children: [{ t: "list", ordered: false, items: [{ text: "b", children: [] }] }] }, { text: "c", children: [] }] }]);
    expect(parseBlocks("text\n- a")).toEqual([{ t: "p", text: "text" }, { t: "list", ordered: false, items: [{ text: "a", children: [] }] }]);
  });
  it("tables", () => {
    const T = (head: string[], rows: string[][], align?: string[]) => ({ t: "table", head, rows, ...(align ? { align } : {}) });
    // 1 directly after a paragraph line
    expect(parseBlocks("다음은 비교표입니다:\n| a | b |\n|---|---|\n| 1 | 2 |")).toEqual([{ t: "p", text: "다음은 비교표입니다:" }, T(["a", "b"], [["1", "2"]])]);
    // 2 inside a list item
    expect(parseBlocks("- item\n  | a | b |\n  |---|---|\n  | 1 | 2 |")).toEqual([{ t: "list", ordered: false, items: [{ text: "item", children: [T(["a", "b"], [["1", "2"]])] }] }]);
    expect(md("- item\n  | a |\n  |---|\n  | 1 |")).toMatch(/<li>item<table/);
    // 3 leading spaces
    expect(parseBlocks("   | a | b |\n   |---|---|\n   | 1 | 2 |")).toEqual([T(["a", "b"], [["1", "2"]])]);
    // 4 no outer pipes
    expect(parseBlocks("a | b\n--- | ---\n1 | 2")).toEqual([T(["a", "b"], [["1", "2"]])]);
    // 5 escaped pipe stays in the cell; pipe in a code span does not split
    expect(parseBlocks("| a | b |\n|---|---|\n| x\\|y | `a|b` |")).toEqual([T(["a", "b"], [["x|y", "`a|b`"]])]);
    expect(md("| a |\n|---|\n| `a|b` |")).toContain("<td><code>a|b</code></td>");
    // 6 ragged rows
    expect(parseBlocks("| a | b |\n|---|---|\n| 1 |\n| 1 | 2 | 3 |")).toEqual([T(["a", "b"], [["1", ""], ["1", "2"]])]);
    // 7 alignment
    expect(parseBlocks("| a | b | c |\n|:--|:-:|--:|\n| 1 | 2 | 3 |")).toEqual([T(["a", "b", "c"], [["1", "2", "3"]], ["left", "center", "right"])]);
    const html = md("| a | b | c |\n|:--|:-:|--:|\n| 1 | 2 | 3 |");
    expect(html).toContain('<th style="text-align:left">'); expect(html).toContain('<td style="text-align:center">'); expect(html).toContain('<td style="text-align:right">3</td>');
    // 8 streaming
    expect(() => md("| a | b |\n|---|---|\n| 1")).not.toThrow();
    expect(parseBlocks("| a | b |\n|---|---|\n| 1")).toEqual([T(["a", "b"], [["1", ""]])]);
    // 9 no false positives
    expect(parseBlocks("run cat x | grep y\nthen more")).toEqual([{ t: "p", text: "run cat x | grep y\nthen more" }]);
    expect(parseBlocks("text\ncat x | grep y\n---")[0]).toMatchObject({ t: "p" });
  });

  it("fences: 4 backticks and ~~~", () => {
    const b = parseBlocks("````md\n```js\nx\n```\n````\nafter");
    expect(b).toEqual([{ t: "code", lang: "md", text: "```js\nx\n```", open: false }, { t: "p", text: "after" }]);
    expect(parseBlocks("~~~\na\n~~~\nb")).toEqual([{ t: "code", lang: "", text: "a", open: false }, { t: "p", text: "b" }]);
  });
  it("ordered list keeps its start number across a code block", () => {
    const t = "1. a\n```\nc\n```\n2. b";
    expect(parseBlocks(t)[2]).toMatchObject({ t: "list", ordered: true, start: 2 });
    expect(renderToStaticMarkup(<Markdown text={t} onLink={() => {}} />)).toContain('<ol start="2">');
  });
  it("unfenced box diagram becomes art code; prose with one rule stays a paragraph", () => {
    const d = "┌──────┐\n│ 한글 │\n└──────┘";
    expect(parseBlocks(d + "\n\n   │")).toEqual([{ t: "code", lang: "", text: d + "\n\n   │", open: false, art: true }]);
    expect(parseBlocks("가나다 ─ 라마바")).toEqual([{ t: "p", text: "가나다 ─ 라마바" }]);
    expect(renderToStaticMarkup(<Markdown text={"```\n│ 한글 │\n```"} onLink={() => {}} />)).toContain('<pre class="art">');
  });
  it("inline br, strike, double-backtick code", () => {
    const h = (t: string) => renderToStaticMarkup(<Markdown text={t} onLink={() => {}} />);
    expect(h("a<br>b")).toContain("a\nb");
    expect(h("a<br>b")).not.toContain("<br");
    expect(h("~~x~~")).toContain("<del>x</del>");
    expect(h("``a`b``")).toContain("<code>a`b</code>");
  });
  it("boxify redraws ASCII boxes with box-drawing characters", () => {
    expect(boxify("+----+\n| ab |\n+----+")).toBe("┌────┐\n│ ab │\n└────┘");
    expect(boxify("+------+\n| 한글 |\n+------+")).toBe("┌──────┐\n│ 한글 │\n└──────┘");
    expect(boxify("+--+--+\n| a| b|\n+--+--+\n| c| d|\n+--+--+")).toBe("┌──┬──┐\n│ a│ b│\n├──┼──┤\n│ c│ d│\n└──┴──┘");
    const plain = "a | b\n--flag";
    expect(boxify(plain)).toBe(plain);
    expect(boxify("+----+\n| ab |\n+----+\n--flag\na == b\nx | y")).toBe("┌────┐\n│ ab │\n└────┘\n--flag\na == b\nx │ y");
    expect(boxify("+----------+\n| a|b      |\n| a || b   |\n+----------+")).toBe("┌──────────┐\n│ a|b      │\n│ a || b   │\n└──────────┘");
    expect(boxify("+------+\n| 한글한글 |\n+------+")).toBe("┌──────┐\n│ 한글한글 │\n└──────┘");
    expect(boxify("+----------+\n| 클라이언트 |\n+----------+\n      |\n      v")).toBe("┌──────────┐\n│ 클라이언트 │\n└──────────┘\n      │\n      v");
    expect(boxify("+---+\n+---+\n\n+-->\n---->")).toContain("\n\n+──>\n────>");
    expect(md("```\n+----+\n| a  |\n+----+\n```")).toContain('<pre class="art"><code class="hljs-root">┌────┐');
    expect(md("```sql\n+----+\n| a  |\n+----+\n```")).not.toContain("┌");
  });
  it("realign drops padding so character-count box art meets its borders", () => {
    const fixed = "┌────────┐\n│ 한글   │\n└────────┘";
    expect(realign("┌────────┐\n│ 한글     │\n└────────┘")).toBe(fixed);
    expect(realign(fixed)).toBe(fixed);
    expect(realign("┌──────┐     ┌──────┐\n│ 서버   │ ──▶ │ 캐시   │\n└──────┘     └──────┘")).toBe("┌──────┐     ┌──────┐\n│ 서버 │ ──▶ │ 캐시 │\n└──────┘     └──────┘");
    expect(realign("┌────┬────┐\n│ 키  │ 값  │\n└────┴────┘")).toBe("┌────┬────┐\n│ 키 │ 값 │\n└────┴────┘");
    const tight = "┌────┐\n│한글한글│\n└────┘";
    expect(realign(tight)).toBe(tight);
    expect(realign("┌─────┐\n│   한글│\n└─────┘")).toBe("┌─────┐\n│ 한글│\n└─────┘");
    const plain = "┌────┐\n│ ab │\n└────┘";
    expect(realign(plain)).toBe(plain);
    expect(tidyArt("+--------+\n| 한글     |\n+--------+")).toBe("┌────────┐\n│ 한글   │\n└────────┘");
    expect(md("```\n┌────────┐\n│ 한글     │\n└────────┘\n```")).toContain('<pre class="art"><code class="hljs-root">┌────────┐\n│ 한글   │\n└────────┘');
  });
  it("connector fragments join an unfenced diagram", () => {
    const d = "┌──┐\n│ a│\n└──┘";
    expect(parseBlocks(d + "\n\n   ▼\n\n" + d)).toEqual([{ t: "code", lang: "", text: d + "\n\n   ▼\n\n" + d, open: false, art: true }]);
    expect(parseBlocks(d + "\n\nplain prose here")[1]).toEqual({ t: "p", text: "plain prose here" });
  });
  it("backslash escapes", () => {
    const text = (t: string) => md(t).replace(/<[^>]+>/g, "");
    expect(md("5 \\* 3 \\* 2")).not.toContain("<em>");
    expect(text("5 \\* 3 \\* 2")).toBe("5 * 3 * 2");
    expect(text("snake\\_case\\_name")).toBe("snake_case_name");
    expect(text("C:\\dir\\*.txt")).toBe("C:\\dir\\*.txt");
    expect(text("C:\\Users\\user\\.claude")).toBe("C:\\Users\\user\\.claude");
    expect(md("`a\\*b`")).toContain("<code>a\\*b</code>");
  });
  it("bold variants", () => {
    expect(md("__bold__")).toContain("<strong>bold</strong>");
    expect(md("a__b__c")).not.toContain("<strong>");
    expect(md("snake_case__name")).not.toContain("<strong>");
    expect(md("***x***")).toContain("<strong><em>x</em></strong>");
    expect(md("**a *b* c**")).toContain("<strong>a <em>b</em> c</strong>");
  });
  it("task lists", () => {
    expect(parseBlocks("- [ ] a\n- [x] b\n- [X] c\n- plain")).toEqual([{ t: "list", ordered: false, items: [
      { text: "a", checked: false, children: [] }, { text: "b", checked: true, children: [] }, { text: "c", checked: true, children: [] }, { text: "plain", children: [] }] }]);
    const h = md("- [ ] a\n- [x] b");
    expect(h).toContain('<li class="md-task"><input type="checkbox" disabled=""');
    expect(h).toContain("md-task done");
    expect(h).toContain("checked");
    expect(md("- [ref] note")).not.toContain("md-task");
    expect(md("- top\n  - [x] sub")).toContain("md-task done");
  });
  it("prettifies one-line JSON only in a closed fence", () => {
    const j = JSON.stringify({ alpha: 1, beta: [1, 2, 3], gamma: { delta: "epsilon" }, zeta: "eta theta iota kappa lambda mu nu xi omicron" });
    expect(md("```json\n" + j + "\n```")).toContain("\n  ");
    expect(md("```json\n" + j)).not.toContain("\n  ");
    const u = md("```\n" + j + "\n```");
    expect(u).toContain("\n  ");
    expect(u).toContain("hljs-attr");
  });
  it("a one-line triple-backtick span is inline code, not a fence", () => {
    const t = "```npm test```\n## H\n- a";
    expect(parseBlocks(t).map((b) => b.t)).toEqual(["p", "h", "list"]);
    expect(md(t)).toContain("<code>npm test</code>");
  });
  it("links: balanced label, parentheses in the url, quoted title", () => {
    const a = md("see [1] and [docs](https://x.io/a)");
    expect(a).toContain('see [1] and <a href="https://x.io/a">docs</a>');
    expect(md("[w](https://en.wikipedia.org/wiki/Foo_(bar))")).toContain('<a href="https://en.wikipedia.org/wiki/Foo_(bar)">w</a>');
    expect(md('[a](https://x.io "T")')).toContain('<a href="https://x.io">a</a>');
    expect(md("[f](C:/My Files/a.txt)")).toContain("<span>f</span>");
    expect(() => md("[".repeat(20000) + "[a](".repeat(5000))).not.toThrow();
  });
  it("links: a bracketed label ends the link once", () => {
    // the failure is an endless loop, which no test timeout can stop: cap the regex calls instead
    const exec = RegExp.prototype.exec;
    let n = 0;
    const spy = vi.spyOn(RegExp.prototype, "exec").mockImplementation(function (this: RegExp, s: string) {
      if (++n > 10000) throw new Error("inline() is looping");
      return exec.call(this, s);
    });
    try {
      expect(md("see [[1]](https://x.io/a) end")).toContain('see <a href="https://x.io/a">[1]</a> end</p>');
    } finally { spy.mockRestore(); }
  });
  it("links: no link inside a link label", () => {
    expect(md("[![Build](https://img.io/b.svg)](https://github.com/x)")).toContain('<p><a href="https://github.com/x">!<span>Build</span></a></p>');
    expect(md("[https://a.io](https://b.io)")).toContain('<p><a href="https://b.io">https://a.io</a></p>');
    expect(md("[**see https://a.io**](https://b.io)")).toContain('<p><a href="https://b.io"><strong>see https://a.io</strong></a></p>');
  });
  it("links: brackets inside code spans do not count", () => {
    expect(md("[`arr[`](https://x.io/a)")).toContain('<a href="https://x.io/a"><code>arr[</code></a>');
    expect(md("[`a]`](https://x.io/a)")).toContain('<a href="https://x.io/a"><code>a]</code></a>');
    expect(md("[``a]`b``](https://x.io/a)")).toContain('<a href="https://x.io/a"><code>a]`b</code></a>');
    expect(md("\\`[a](https://x.io/a)\\`")).toContain('<a href="https://x.io/a">a</a>'); // escaped backticks open no span
  });
  it("links: long unmatched brackets and backticks stay fast", () => {
    const t0 = performance.now();
    md("[".repeat(20000) + "`".repeat(20000));
    md("[` ".repeat(20000));
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});
