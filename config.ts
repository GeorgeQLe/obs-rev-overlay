/**
 * Reads the already-celebrated milestones from an imported config, so importing
 * an export does not replay their sounds. Entries that are not configured
 * milestones are dropped.
 */
export function readTriggeredMilestones(value: unknown, milestones: number[]): number[] {
  if (!Array.isArray(value)) return [];
  return milestones.filter((m) => value.includes(m));
}
