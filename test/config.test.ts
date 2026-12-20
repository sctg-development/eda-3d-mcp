import { describe, expect, it } from "vitest";
import { stripJsonComments } from "../scripts/lib/config";

describe("stripJsonComments", () => {
  it("removes comments but keeps URLs inside strings", () => {
    const text = `{
      // line comment
      "url": "https://example.test/path", /* block */
      "n": 1
    }`;
    expect(JSON.parse(stripJsonComments(text))).toEqual({ url: "https://example.test/path", n: 1 });
  });
});
