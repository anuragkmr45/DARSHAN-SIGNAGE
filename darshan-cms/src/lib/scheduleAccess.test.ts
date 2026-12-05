import { describe, expect, it } from "vitest";
import { canCreateScheduleFlow } from "./scheduleAccess";

const creator = ["read:Layout", "read:Media", "read:Screen", "create:Presentation", "update:Presentation",
  "create:Schedule", "create:ScheduleItem", "create:ScheduleRequest"];
const checker = (grants: string[]) => (action: string, subject: string) => grants.includes(`${action}:${subject}`);

describe("schedule creator access matches its route and required steps", () => {
  it("does not advertise a flow when the schedule module cannot be opened", () => {
    expect(canCreateScheduleFlow(checker(creator))).toBe(false);
  });
  for (const read of ["read:Schedule", "read:ScheduleRequest"]) {
    it(`allows a complete creator with ${read}`, () => expect(canCreateScheduleFlow(checker([...creator, read]))).toBe(true));
  }
  it("allows a group-only audience reader without granting screen read", () => {
    expect(canCreateScheduleFlow(checker([...creator.filter(x => x !== "read:Screen"), "read:ScreenGroup", "read:ScheduleRequest"]))).toBe(true);
  });
  for (const missing of creator.filter(x => x !== "read:Screen")) {
    it(`denies the incomplete flow missing ${missing}`, () => {
      expect(canCreateScheduleFlow(checker([...creator.filter(x => x !== missing), "read:ScheduleRequest"]))).toBe(false);
    });
  }
  it("requires a readable audience type", () => {
    expect(canCreateScheduleFlow(checker([...creator.filter(x => x !== "read:Screen"), "read:ScheduleRequest"]))).toBe(false);
  });
});
