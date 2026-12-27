import { describe, expect, it } from "vitest";
import { nameDifferences, rankSubstitutes } from "../src/shared/similarity";

describe("nameDifferences", () => {
  it.each([
    ["Molex_Micro-Fit_3.0_43650-1024_1x10-1MP_P3.00mm_Vertical", "Molex_PicoBlade_53398-1071_1x10-1MP_P1.25mm_Vertical", ["pitch 1.25 mm instead of 3 mm"]],
    ["QFN-80-1EP_10x10mm_P0.4mm_EP3.4x3.4mm", "QFN-68-1EP_8x8mm_P0.4mm_EP5.2x5.2mm", ["68 contacts instead of 80", "body 8 x 8 mm instead of 10 x 10 mm"]],
    ["WCH_QFN-16-1EP_3x3mm_P0.5mm_EP1.8x1.8mm", "QFN-16-1EP_3x3mm_P0.5mm_EP1.7x1.7mm", []],
    ["QFN-20-1EP_3x4mm_P0.5mm", "WQFN-20-1EP_4x3mm_P0.50mm", []],
    ["PinHeader_1x05_P2.54mm_Vertical", "PinHeader_1x05_P2.54mm_Horizontal", ["horizontal instead of vertical"]],
    ["SOT-23-6", "SOT-23-5", []],
    ["ams-OSRAM_SFH4650", "Osram-SFH3600-SFH4650", []],
  ])("compares %s with %s", (wanted, candidate, expected) => {
    expect(nameDifferences(wanted, candidate)).toEqual(expected);
  });
});

describe("rankSubstitutes", () => {
  it("puts the right pitch first and keeps the order of the search between equals", () => {
    const names = ["A_1x02_P1.25mm", "B_1x02_P3.00mm", "C_1x02_P3.00mm"].map((name) => ({ name }));
    expect(rankSubstitutes("X_1x02_P3.00mm", names, 2).map((r) => r.name)).toEqual(["B_1x02_P3.00mm", "C_1x02_P3.00mm"]);
  });
});
