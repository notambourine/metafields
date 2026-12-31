import type { Drift, DriftKind, Plan, PlanItem } from './planner.js';

export interface DriftItem {
  item: PlanItem;
  applies: Drift[];
  needsForce: Drift[];
  blocked: Drift[];
}

export interface DriftPlan {
  items: DriftItem[];
  applies: number;
  needsForce: number;
  blocked: number;
}

type Risk = 'apply' | 'force' | 'blocked';

// The whole update policy. `force` marks changes that can break a live storefront or strand
// stored values; `blocked` marks changes Shopify or the data must resolve first.
const RISK: Record<DriftKind, Risk> = {
  name: 'apply',
  description: 'apply',
  displayNameKey: 'apply',
  'field-missing': 'apply',
  'capability-enable': 'apply',
  'required-relax': 'apply',
  access: 'force',
  validations: 'force',
  constraints: 'force',
  'capability-disable': 'force',
  'required-add': 'force',
  type: 'blocked',
  'values-invalid': 'blocked',
  'values-validating': 'blocked',
};

export function classifyDrift(plan: Plan): DriftPlan {
  const items: DriftItem[] = [];
  for (const item of plan.items) {
    if (item.status === 'CREATE') continue;
    const buckets: Record<Risk, Drift[]> = { apply: [], force: [], blocked: [] };
    // Labels remain notices so cosmetic drift exits 0.
    for (const drift of [...item.reasons, ...item.notices]) buckets[riskOf(item, drift)].push(drift);
    const entry: DriftItem = { item, applies: buckets.apply, needsForce: buckets.force, blocked: buckets.blocked };
    if (entry.applies.length + entry.needsForce.length + entry.blocked.length > 0) items.push(entry);
  }
  return {
    items,
    applies: items.filter((entry) => writes(entry, false)).length,
    needsForce: items.filter((entry) => !writes(entry, false) && writes(entry, true)).length,
    blocked: items.filter((entry) => entry.blocked.length > 0).length,
  };
}

export function written(drift: DriftPlan, force: boolean): DriftItem[] {
  return drift.items.filter((entry) => writes(entry, force));
}

export function deferred(drift: DriftPlan, force: boolean): DriftItem[] {
  return drift.items.filter((entry) => !writes(entry, force));
}

export function permitted(entry: DriftItem, force: boolean): Drift[] {
  return force ? [...entry.applies, ...entry.needsForce] : entry.applies;
}

// One line per entry.
export function blockedAdvice(item: PlanItem, drift: Drift): string[] {
  if (drift.kind === 'type') {
    const replace = 'We never change the type of an existing field. Declare a new field and copy the values to it.';
    return item.kind === 'metaobject' ? [replace] : [
      replace,
      'To delete the old one, check that your live theme does not use it, then in Shopify go to',
      'Settings > Metafields and metaobjects, open the field and click Delete. "Delete field only" keeps the values.',
    ];
  }
  if (drift.kind === 'values-invalid') {
    return ['Invalid stored values block schema updates. Correct the values.'];
  }
  if (item.status === 'INDETERMINATE') {
    return ['Shopify is validating stored values. Wait and rerun.'];
  }
  if (lacksId(item)) return ['The stored definition lacks the ID required for updates.'];
  return ['This release cannot classify the change, so it is never written.'];
}

function writes(entry: DriftItem, force: boolean): boolean {
  return entry.blocked.length === 0 && (force || entry.needsForce.length === 0);
}

function riskOf(item: PlanItem, drift: Drift): Risk {
  // Do not write while validation is in progress.
  if (item.status === 'INDETERMINATE') return 'blocked';
  if (lacksId(item)) return 'blocked';
  // The type requires every kind here; hold back any that still arrives unmapped.
  return Object.hasOwn(RISK, drift.kind) ? RISK[drift.kind] : 'blocked';
}

// Metaobject updates require the stored definition ID.
function lacksId(item: PlanItem): boolean {
  return item.kind === 'metaobject' && item.existing?.id === undefined;
}
