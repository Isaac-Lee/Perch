import { describe, expect, it } from "vitest";
import { cleanUrl, urlAt } from "./url";

describe("urlAt", () => {
  const t = "see https://a.b/c). and http://x.y ok";
  it("finds the url under an index", () => {
    expect(urlAt(t, 4)).toBe("https://a.b/c");
    expect(urlAt(t, 17)).toBe("");
    expect(urlAt(t, t.indexOf("http://") + 3)).toBe("http://x.y");
    expect(urlAt(t, 0)).toBe("");
  });
});

describe("cleanUrl", () => {
  it("trims trailing punctuation", () => {
    expect(cleanUrl("https://a.b/c).")).toBe("https://a.b/c");
    expect(cleanUrl("http://a.b/x,;")).toBe("http://a.b/x");
    expect(cleanUrl("https://a.b/?q=1!")).toBe("https://a.b/?q=1");
  });
  it("keeps balanced parens", () => {
    expect(cleanUrl("https://en.wikipedia.org/wiki/A_(b)")).toBe("https://en.wikipedia.org/wiki/A_(b)");
    expect(cleanUrl("https://en.wikipedia.org/wiki/A_(b)).")).toBe("https://en.wikipedia.org/wiki/A_(b)");
  });
  it("rejects non-http", () => {
    expect(cleanUrl("javascript:alert(1)")).toBe("");
    expect(cleanUrl("ftp://a.b")).toBe("");
    expect(cleanUrl("https://.")).toBe("");
  });
});
