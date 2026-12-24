/**
 * Ties carrying something out to the preview somebody saw. A plan is the time
 * of the preview and a hash of everything it was based on; it is kept nowhere.
 * To carry it out, the same facts are gathered again: any difference, and the
 * plan is refused before anything happens.
 */

import { sha256Hex } from "./storage-binding.js";
import { PLAN_LIFETIME_MS } from "./trash-types.js";

const PLAN_RE = /^pln_([0-9a-z]{8,9})_([0-9a-f]{64})$/;

export async function planOf(purpose: string, at: number, facts: unknown): Promise<string> {
  const hash = await sha256Hex(`${purpose}\n${at}\n${JSON.stringify(facts)}`);
  return `pln_${at.toString(36)}_${hash}`;
}

/** When a plan was previewed; null when it is no plan, or too old to be carried out. */
export function planTime(plan: string, now: number): number | null {
  const at = Number.parseInt(PLAN_RE.exec(plan)?.[1] ?? "", 36);
  return Number.isSafeInteger(at) && at <= now && now - at <= PLAN_LIFETIME_MS ? at : null;
}
