import { expect, test } from "bun:test";
import { readTriggeredMilestones } from "../config";

test("keeps milestones that were already triggered", () => {
  expect(readTriggeredMilestones([100, 500], [100, 500, 1000])).toEqual([100, 500]);
});

test("drops entries that are not configured milestones", () => {
  expect(readTriggeredMilestones([100, "500", 7], [100, 500])).toEqual([100]);
});

test("treats a missing or malformed list as none triggered", () => {
  expect(readTriggeredMilestones(undefined, [100])).toEqual([]);
  expect(readTriggeredMilestones("100", [100])).toEqual([]);
});
