import type {
  CanonicalField,
  CanonicalMetafield,
  CanonicalMetaobject,
  CompiledSchema,
} from './schema.js';

export interface ExistingField {
  key: string;
  name: string;
  description?: string | null | undefined;
  type: string | { name: string };
  required?: boolean | undefined;
  validations?: readonly { name: string; value: string }[] | undefined;
  access?: Record<string, string | null>;
  capabilities?: Record<string, boolean>;
  constraints?: { key: string | null; values: readonly string[] } | null;
}

export interface ExistingMetafield extends ExistingField {
  id?: string;
  ownerType: string;
  namespace: string;
  validationStatus?: 'ALL_VALID' | 'IN_PROGRESS' | 'SOME_INVALID' | undefined;
  invalidCount?: number | undefined;
}

export interface ExistingMetaobject {
  id?: string;
  type: string;
  name: string;
  description?: string | null | undefined;
  displayNameKey?: string | null | undefined;
  access?: Record<string, string | null>;
  capabilities?: Record<string, boolean>;
  fields: ExistingField[];
}

export interface ExistingSchema {
  metaobjects: ExistingMetaobject[];
  metafields: ExistingMetafield[];
}

// A kind that changes risk by direction is split, so `src/changes.ts` can classify on kind alone.
export type DriftKind =
  | 'name'
  | 'description'
  | 'displayNameKey'
  | 'field-missing'
  | 'type'
  | 'validations'
  | 'constraints'
  | 'access'
  | 'capability-enable'
  | 'capability-disable'
  | 'required-add'
  | 'required-relax'
  | 'values-invalid'
  | 'values-validating';

export interface Drift {
  kind: DriftKind;
  // The metaobject field that drifted; absent when the definition itself did.
  field?: string;
  expected?: unknown;
  found?: unknown;
  // For display only. Decide from the other properties, never from this text.
  message: string;
}

export type PlanStatus = 'CREATE' | 'PRESENT' | 'CONFLICT' | 'INDETERMINATE';

export type SyncMode = 'dry-run' | 'apply';

export interface PlanItem {
  kind: 'metaobject' | 'metafield';
  identity: string;
  status: PlanStatus;
  reasons: Drift[];
  notices: Drift[];
  desired: CanonicalMetaobject | CanonicalMetafield;
  existing?: ExistingMetaobject | ExistingMetafield;
}

export interface Plan {
  items: PlanItem[];
  creates: number;
  conflicts: number;
  indeterminate: number;
  notices: number;
}

function typeName(value: string | { name: string }): string {
  return typeof value === 'string' ? value : value.name;
}

function normalizedValue(validation: { name: string; value: string }): string {
  if (validation.name === 'choices' || validation.name.endsWith('_types') ||
      validation.name.endsWith('_ids')) {
    try {
      const parsed = JSON.parse(validation.value) as unknown;
      if (Array.isArray(parsed)) return JSON.stringify([...parsed].sort());
    } catch {
      return validation.value;
    }
  }
  if (validation.name === 'schema') {
    try {
      return JSON.stringify(sortJson(JSON.parse(validation.value) as unknown));
    } catch {
      return validation.value;
    }
  }
  return validation.value;
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, sortJson(item)]));
  }
  return value;
}

function normalizedValidations(values: readonly { name: string; value: string }[] = []): string {
  return JSON.stringify(values
    .map((value) => ({ name: value.name, value: normalizedValue(value) }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.value.localeCompare(b.value)));
}

function mismatch(kind: DriftKind, path: string, expected: unknown, found: unknown): Drift {
  return { kind, expected, found, message: `${path}: expected ${String(expected)}, found ${String(found)}` };
}

function compareDeclared(
  path: string,
  desired: Record<string, string | boolean> | undefined,
  existing: Record<string, string | boolean | null> | undefined,
  kindOf: (expected: string | boolean) => DriftKind,
): Drift[] {
  return Object.entries(desired ?? {})
    .filter(([key, expected]) => existing?.[key] !== expected)
    .map(([key, expected]) => mismatch(kindOf(expected), `${path}.${key}`, expected, existing?.[key]));
}

function compareAccess(path: string, desired: CanonicalField['access'], existing: ExistingField['access']): Drift[] {
  return compareDeclared(path, desired, existing, () => 'access');
}

function compareCapabilities(
  path: string,
  desired: CanonicalField['capabilities'],
  existing: ExistingField['capabilities'],
): Drift[] {
  return compareDeclared(path, desired, existing,
    (expected) => expected === true ? 'capability-enable' : 'capability-disable');
}

function compareField(
  desired: CanonicalField,
  existing: ExistingField,
  path: string,
  // The Admin API stores `required` only for metaobject fields.
  comparesRequired = true,
): Drift[] {
  const reasons: Drift[] = [];
  if (typeName(existing.type) !== desired.type) {
    reasons.push(mismatch('type', `${path}.type`, desired.type, typeName(existing.type)));
  }
  if (normalizedValidations(existing.validations) !== normalizedValidations(desired.validations)) {
    reasons.push({
      kind: 'validations',
      expected: desired.validations,
      found: existing.validations ?? [],
      message: `${path}.validations differ`,
    });
  }
  if (comparesRequired && desired.required !== undefined && Boolean(existing.required) !== desired.required) {
    reasons.push(mismatch(desired.required ? 'required-add' : 'required-relax',
      `${path}.required`, desired.required, Boolean(existing.required)));
  }
  reasons.push(
    ...compareAccess(`${path}.access`, desired.access, existing.access),
    ...compareCapabilities(`${path}.capabilities`, desired.capabilities, existing.capabilities),
  );
  if (desired.constraints !== undefined) {
    const actual = existing.constraints
      ? { key: existing.constraints.key, values: [...existing.constraints.values].sort() }
      : null;
    if (JSON.stringify(desired.constraints) !== JSON.stringify(actual)) {
      reasons.push({
        kind: 'constraints', expected: desired.constraints, found: actual, message: `${path}.constraints differ`,
      });
    }
  }
  return reasons;
}

function cosmeticNotices(
  path: string,
  desired: { name: string; description?: string },
  existing: { name: string; description?: string | null | undefined },
): Drift[] {
  const notices: Drift[] = [];
  if (desired.name !== existing.name) {
    notices.push({ kind: 'name', expected: desired.name, found: existing.name, message: `${path}.name differs` });
  }
  if (desired.description !== undefined && desired.description !== (existing.description ?? undefined)) {
    notices.push({
      kind: 'description',
      expected: desired.description,
      found: existing.description ?? null,
      message: `${path}.description differs`,
    });
  }
  return notices;
}

export function planSchema(desired: CompiledSchema, existing: ExistingSchema): Plan {
  const items: PlanItem[] = [];
  const existingMetaobjects = new Map(existing.metaobjects.map((item) => [item.type, item]));
  for (const definition of desired.metaobjects) {
    const identity = `metaobject:${definition.type}`;
    const found = existingMetaobjects.get(definition.type);
    if (!found) {
      items.push({ kind: 'metaobject', identity, status: 'CREATE', reasons: [], notices: [], desired: definition });
      continue;
    }
    const reasons: Drift[] = [];
    if (definition.displayNameKey !== undefined && definition.displayNameKey !== found.displayNameKey) {
      reasons.push(mismatch('displayNameKey', 'displayNameKey', definition.displayNameKey, found.displayNameKey));
    }
    reasons.push(
      ...compareAccess('access', definition.access, found.access),
      ...compareCapabilities('capabilities', definition.capabilities, found.capabilities),
    );
    const notices = cosmeticNotices(identity, definition, found);
    const fields = new Map(found.fields.map((field) => [field.key, field]));
    for (const field of definition.fields) {
      const path = `fields.${field.key}`;
      const onField = (drift: Drift): Drift => ({ ...drift, field: field.key });
      const existingField = fields.get(field.key);
      if (!existingField) {
        reasons.push(onField({ kind: 'field-missing', message: `${path}: missing` }));
        continue;
      }
      reasons.push(...compareField(field, existingField, path).map(onField));
      notices.push(...cosmeticNotices(path, field, existingField).map(onField));
    }
    items.push({
      kind: 'metaobject',
      identity,
      status: reasons.length > 0 ? 'CONFLICT' : 'PRESENT',
      reasons,
      notices,
      desired: definition,
      existing: found,
    });
  }

  const existingMetafields = new Map(existing.metafields.map((item) => [
    `${item.ownerType}:${item.namespace}.${item.key}`,
    item,
  ]));
  for (const definition of desired.metafields) {
    const key = `${definition.ownerType}:${definition.namespace}.${definition.key}`;
    const identity = `metafield:${key}`;
    const found = existingMetafields.get(key);
    if (!found) {
      items.push({ kind: 'metafield', identity, status: 'CREATE', reasons: [], notices: [], desired: definition });
      continue;
    }
    const reasons = compareField(definition, found, identity, false);
    let status: PlanStatus = reasons.length > 0 ? 'CONFLICT' : 'PRESENT';
    if (found.validationStatus === 'SOME_INVALID') {
      status = 'CONFLICT';
      reasons.push({
        kind: 'values-invalid',
        found: found.invalidCount,
        message: `stored values include ${String(found.invalidCount ?? 'unknown')} invalid value(s)`,
      });
    } else if (found.validationStatus === 'IN_PROGRESS') {
      status = 'INDETERMINATE';
      reasons.push({ kind: 'values-validating', message: 'stored-value validation is in progress' });
    }
    items.push({
      kind: 'metafield',
      identity,
      status,
      reasons,
      notices: cosmeticNotices(identity, definition, found),
      desired: definition,
      existing: found,
    });
  }

  return planFrom(items);
}

export function planFrom(items: PlanItem[]): Plan {
  return {
    items,
    creates: items.filter((item) => item.status === 'CREATE').length,
    conflicts: items.filter((item) => item.status === 'CONFLICT').length,
    indeterminate: items.filter((item) => item.status === 'INDETERMINATE').length,
    notices: items.reduce((count, item) => count + item.notices.length, 0),
  };
}

// Exit on operational drift in every mode; cosmetic notices do not count.
export function exitCodeForPlan(plan: Plan): number {
  if (plan.indeterminate > 0) return 2;
  if (plan.conflicts > 0 || plan.creates > 0) return 1;
  return 0;
}
