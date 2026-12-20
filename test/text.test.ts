import { describe, expect, it } from "vitest";
import { buildDocumentText, lexicalScore, matchTokens, normalizeQuery, splitIdentifier } from "../src/shared/text";

describe("splitIdentifier", () => {
  it("splits KiCad passive names", () => {
    expect(splitIdentifier("C_1206_3216Metric")).toEqual(["C", "1206", "3216", "Metric"]);
  });

  it("keeps decimal numbers together", () => {
    expect(splitIdentifier("PinHeader_1x05_P2.54mm")).toEqual(["Pin", "Header", "1", "x", "05", "P", "2.54", "mm"]);
  });
});

describe("buildDocumentText", () => {
  it("expands the reference-designator prefix and the size convention", () => {
    const text = buildDocumentText({ library: "Capacitor_SMD", name: "C_1206_3216Metric", description: "", tags: [] });
    expect(text).toContain("capacitor");
    expect(text).toContain("imperial 1206 metric 3216");
  });

  it("never exceeds the maximum document length", () => {
    const text = buildDocumentText({ library: "L", name: "N", description: "x".repeat(5000), tags: [] });
    expect(text.length).toBeLessThanOrEqual(800);
  });
});

describe("normalizeQuery", () => {
  it("maps French vocabulary to the English KiCad terms", () => {
    const query = normalizeQuery("Condensateur 1206");
    expect(query.text).toContain("capacitor");
    expect(query.tokens).toContain("capacitor");
    expect(query.tokens).toContain("1206");
  });

  it("ignores accents and plurals", () => {
    expect(normalizeQuery("Résistances 0805").tokens).toContain("resistor");
  });
});

describe("lexicalScore", () => {
  const tokens = normalizeQuery("Capacitor 1206").tokens;
  const exact = new Set(matchTokens("Capacitor_SMD.3dshapes/C_1206_3216Metric.step"));
  const wrongSize = new Set(matchTokens("Capacitor_SMD.3dshapes/C_0805_2012Metric.step"));

  it("ranks the exact package size above another size of the same family", () => {
    expect(lexicalScore(tokens, exact)).toBeGreaterThan(lexicalScore(tokens, wrongSize));
  });

  it("returns 0 for an empty query", () => {
    expect(lexicalScore([], exact)).toBe(0);
  });
});
