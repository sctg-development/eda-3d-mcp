import { describe, expect, it } from "vitest";
import { classifyCaller, countBillableMessages, parseTokens } from "../src/auth";

describe("parseTokens", () => {
  it("splits on commas, trims blanks and drops empty entries", () => {
    expect(parseTokens(" a , b,,c ,")).toEqual(["a", "b", "c"]);
    expect(parseTokens(undefined)).toEqual([]);
    expect(parseTokens(" , ")).toEqual([]);
  });
});

describe("classifyCaller", () => {
  it("treats everyone as authenticated when no token is configured", () => {
    expect(classifyCaller(null, undefined)).toBe("authenticated");
    expect(classifyCaller("Bearer whatever", "")).toBe("authenticated");
  });

  it("accepts any token of the list", () => {
    expect(classifyCaller("Bearer one", "one,two")).toBe("authenticated");
    expect(classifyCaller("Bearer two", "one, two")).toBe("authenticated");
  });

  it("flags a missing header as anonymous", () => {
    expect(classifyCaller(null, "one,two")).toBe("anonymous");
    expect(classifyCaller("  ", "one,two")).toBe("anonymous");
  });

  it("rejects an unknown or malformed bearer", () => {
    expect(classifyCaller("Bearer three", "one,two")).toBe("invalid");
    expect(classifyCaller("one", "one,two")).toBe("invalid");
    expect(classifyCaller("Bearer one,two", "one,two")).toBe("invalid");
  });
});

describe("countBillableMessages", () => {
  it("bills initialize and tools/call only", () => {
    expect(countBillableMessages({ method: "initialize" })).toBe(1);
    expect(countBillableMessages({ method: "tools/call" })).toBe(1);
    expect(countBillableMessages({ method: "tools/list" })).toBe(0);
    expect(countBillableMessages({ method: "ping" })).toBe(0);
    expect(countBillableMessages({ method: "notifications/initialized" })).toBe(0);
  });

  it("sums the billable messages of a batch and ignores junk", () => {
    expect(countBillableMessages([{ method: "tools/call" }, { method: "tools/call" }, { method: "ping" }, null, 3])).toBe(2);
    expect(countBillableMessages(null)).toBe(0);
  });
});
