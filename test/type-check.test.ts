import assert from 'node:assert/strict';
import test from 'node:test';
import { API_VERSION } from '../dist/admin.js';
import { METAFIELD_OWNER_TYPES, METAFIELD_TYPES } from '../dist/metafield-types.js';
import { compareRegistry } from '../dist/type-check.js';
import type { Registry, RegistryType } from '../dist/type-registry.js';

function shippedRegistry(): Registry {
  const types: RegistryType[] = Object.entries(METAFIELD_TYPES).map(([name, info]) => ({
    name,
    category: info.category,
    supportsDefinitionMigrations: info.migratable,
    supportedValidations: info.validations.map((validation) => ({ name: validation, type: 'string' })),
  }));
  return { version: API_VERSION, types, owners: [...METAFIELD_OWNER_TYPES] };
}

function withTypes(types: RegistryType[]): Registry {
  return { ...shippedRegistry(), types };
}

test('matching registries report no differences', () => {
  const check = compareRegistry(shippedRegistry());
  assert.equal(check.matches, true);
  assert.deepEqual(check.types, []);
  assert.deepEqual(check.owners, []);
});

test('new Shopify types are reported as added', () => {
  const registry = shippedRegistry();
  const check = compareRegistry(withTypes([...registry.types, {
    name: 'quantum_field',
    category: 'TEXT',
    supportsDefinitionMigrations: true,
    supportedValidations: [],
  }]));
  assert.deepEqual(check.types, [{ kind: 'added', name: 'quantum_field' }]);
  assert.equal(check.matches, false);
});

test('removed Shopify types are reported as removed', () => {
  const registry = shippedRegistry();
  const check = compareRegistry(withTypes(registry.types.filter((type) => type.name !== 'boolean')));
  assert.deepEqual(check.types, [{ kind: 'removed', name: 'boolean' }]);
});

test('new validations report their type and name', () => {
  const registry = shippedRegistry();
  const check = compareRegistry(withTypes(registry.types.map((type) => (
    type.name === 'url'
      ? { ...type, supportedValidations: [...type.supportedValidations, { name: 'allowed_schemes', type: 'string' }] }
      : type
  ))));
  assert.deepEqual(check.types, [{
    kind: 'changed',
    name: 'url',
    detail: 'validations +allowed_schemes',
  }]);
});

test('category and migratable changes report together', () => {
  const registry = shippedRegistry();
  const check = compareRegistry(withTypes(registry.types.map((type) => (
    type.name === 'boolean'
      ? { ...type, category: 'LOGIC', supportsDefinitionMigrations: !type.supportsDefinitionMigrations }
      : type
  ))));
  const was = METAFIELD_TYPES.boolean;
  assert.deepEqual(check.types, [{
    kind: 'changed',
    name: 'boolean',
    detail: `category ${was.category} -> LOGIC, migratable ${String(was.migratable)} -> ${String(!was.migratable)}`,
  }]);
});

test('new owner types do not change the type list', () => {
  const registry = shippedRegistry();
  const check = compareRegistry({ ...registry, owners: [...registry.owners, 'WAREHOUSE'] });
  assert.deepEqual(check.types, []);
  assert.deepEqual(check.owners, [{ kind: 'added', name: 'WAREHOUSE' }]);
  assert.equal(check.matches, false);
});

test('validation order does not create drift', () => {
  const registry = shippedRegistry();
  const check = compareRegistry(withTypes(registry.types.map((type) => (
    { ...type, supportedValidations: [...type.supportedValidations].reverse() }
  ))));
  assert.equal(check.matches, true);
});
