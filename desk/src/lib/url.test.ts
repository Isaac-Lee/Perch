import { describe, expect, it } from "vitest";
import { cleanUrl } from "./url";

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
