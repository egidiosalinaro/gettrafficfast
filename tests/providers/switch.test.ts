import { describe, expect, it } from "vitest";
import { providerOn, switchedOff } from "@/lib/providers/switch";

/** A provider is on when its key is set; its own variable is only a kill switch. */
describe("providerOn", () => {
  it("is on with the key alone, off without it", () => {
    expect(providerOn("SOME_SWITCH", "key", {})).toBe(true);
    expect(providerOn("SOME_SWITCH", "", {})).toBe(false);
    expect(providerOn("SOME_SWITCH", "   ", {})).toBe(false);
    expect(providerOn("SOME_SWITCH", undefined, { SOME_SWITCH: "1" })).toBe(false);
  });

  it("turns off only on an explicit off value", () => {
    for (const off of ["false", "0", "off", "no", " FALSE ", "Off"]) {
      expect(providerOn("SOME_SWITCH", "key", { SOME_SWITCH: off }), off).toBe(false);
    }
    for (const on of ["", "1", "true", "yes", "anything"]) {
      expect(providerOn("SOME_SWITCH", "key", { SOME_SWITCH: on }), on).toBe(true);
    }
  });

  it("reads an unset switch as not off", () => {
    expect(switchedOff(undefined)).toBe(false);
  });
});
