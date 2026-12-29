import { describe, it, expect } from "vitest";
import { convertFee, feeError, feeTiersFor, hasFeeRunning } from "@/lib/utils/fees";
import { getExpiryStatus } from "@/lib/utils/expiry";

describe("fees", () => {
  it("change on 2027-01-01", () => {
    expect(feeTiersFor("2026-12-31")).toEqual([30, 35]);
    expect(feeTiersFor("2027-01-01")).toEqual([35, 40]);
  });

  it("keep the tier across the change, both ways, and never rise twice", () => {
    expect(convertFee(30, "2026-12-31", "2027-01-01")).toBe(35);
    expect(convertFee(35, "2026-12-31", "2027-01-01")).toBe(40);
    expect(convertFee(35, "2027-01-01", "2027-02-01")).toBe(35);
    expect(convertFee(35, "2027-01-01", "2026-12-31")).toBe(30);
    expect(convertFee(20, "2026-12-31", "2027-01-01")).toBe(20);
  });

  it("validate the amount for its date", () => {
    expect(feeError(30, "2027-01-01")).toBe("La cuota en esa fecha es de 35 o 40 €");
    expect(feeError(20, "2027-01-01")).toBeNull();
  });

  it("run until their last day, and a bono has none", () => {
    expect(hasFeeRunning("2027-01-10", "2027-01-10")).toBe(true);
    expect(hasFeeRunning("2027-01-10", "2027-01-11")).toBe(false);
    expect(hasFeeRunning(null, "2027-01-11")).toBe(false);
    expect(getExpiryStatus(null)).toBe("bono");
  });
});
