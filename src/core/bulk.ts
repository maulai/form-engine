import { equal } from "./equal";
import { getPath, setPath } from "./path";
import type { DeepPartial } from "./spec";
import type { View } from "./view";

/**
 * Editing several records at once.
 * - Units: the value fields at form level, compared across the records (a list counts as one value).
 * - A unit is "same" (every record has the value shown), "mixed" (they differ; the input starts empty)
 *   or "set" (the user gave it a value: it goes to every record).
 * - Only set units are validated and sent.
 */

/** One of the values the records hold at a mixed unit. */
export interface BulkValue {
  readonly value: unknown;
  /** How many records hold it. */
  readonly count: number;
}

export interface BulkState {
  /** Records being edited. */
  readonly total: number;
  /** Units whose records differ, with their values (most common first). */
  readonly mixed: ReadonlyMap<string, readonly BulkValue[]>;
  /** Units the user set: their value goes to every record. */
  readonly set: ReadonlySet<string>;
}

/** What a bulk action receives. */
export interface BulkInput<V, O> {
  /** The records as passed to the form. */
  readonly records: readonly V[];
  /** The validated values at the set paths, nothing else: patch every record with it. */
  readonly changes: DeepPartial<O>;
  /** The set paths (`brand_id`, `address.city`, `items`). */
  readonly paths: readonly string[];
}

/** Units of a view: value fields at form level (rows inside lists are part of their list). */
export function bulkUnits(view: View): string[] {
  return [...new Set(view.slots.filter((s) => !s.scope).map((s) => s.path))];
}

/**
 * Merge the records' values.
 * - Starts from the first record; a unit the records disagree on gets its empty value and is mixed.
 */
export function mergeRecords(
  perRecord: readonly unknown[],
  units: readonly string[],
  emptyOf: (path: string) => unknown,
): { values: unknown; mixed: Map<string, BulkValue[]> } {
  let values = perRecord[0];
  const mixed = new Map<string, BulkValue[]>();
  for (const unit of units) {
    const groups: { value: unknown; count: number }[] = [];
    for (const record of perRecord) {
      const value = getPath(record, unit);
      const group = groups.find((g) => equal(g.value, value));
      if (group) group.count++;
      else groups.push({ value, count: 1 });
    }
    if (groups.length < 2) continue;
    mixed.set(unit, groups.sort((a, b) => b.count - a.count));
    values = setPath(values, unit, emptyOf(unit));
  }
  return { values, mixed };
}

/** Units a write at `path` touches: the unit itself, the one it lies in, or those below it. */
export function unitsAt(units: readonly string[], path: string): string[] {
  return units.filter((u) => u === path || path.startsWith(`${u}.`) || u.startsWith(`${path}.`));
}

/** Whether an error at `path` concerns a set unit. */
export function inUnits(units: Iterable<string>, path: string): boolean {
  for (const u of units) if (path === u || path.startsWith(`${u}.`)) return true;
  return false;
}

/** A record with the set units overwritten by the form's values. */
export function patched(record: unknown, values: unknown, paths: readonly string[]): unknown {
  return paths.reduce((acc, p) => setPath(acc, p, getPath(values, p)), record);
}
