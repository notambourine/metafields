#!/usr/bin/env node
// Report a stable Admin API version newer than the pin. Prints step outputs; writes the
// issue body to the path given as the first argument when there is one to file.

import { writeFile } from 'node:fs/promises';
import { DEFAULT_API_VERSION } from '../dist/admin.js';
import { compareRegistry, type TypeDifference } from '../dist/type-check.js';
import { fetchRegistry } from '../dist/type-registry.js';

const CAPABILITY_INPUTS = {
  metafield: 'MetafieldCapabilityCreateInput',
  metaobject: 'MetaobjectCapabilityCreateInput',
  'metaobject field': 'MetaobjectFieldDefinitionCapabilityCreateInput',
};

async function query<T>(version: string, document: string): Promise<T> {
  const response = await fetch(`https://shopify.dev/admin-graphql-direct-proxy/${version}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: document }),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await response.json() as { data?: T; errors?: unknown };
  if (!response.ok || !body.data) {
    throw new Error(`Admin API ${version} answered HTTP ${response.status}: ${JSON.stringify(body.errors)}`);
  }
  return body.data;
}

async function latestStable(): Promise<string> {
  const { publicApiVersions } = await query<{ publicApiVersions: { handle: string; supported: boolean }[] }>(
    DEFAULT_API_VERSION,
    '{ publicApiVersions { handle supported } }',
  );
  // Release candidates and `unstable` report supported: false.
  const latest = publicApiVersions
    .filter((version) => version.supported && /^\d{4}-\d{2}$/.test(version.handle))
    .map((version) => version.handle)
    .sort()
    .at(-1);
  if (latest === undefined) throw new Error('Shopify listed no supported API version');
  return latest;
}

async function capabilities(version: string): Promise<Set<string>> {
  const names = new Set<string>();
  for (const [scope, input] of Object.entries(CAPABILITY_INPUTS)) {
    const { __type } = await query<{ __type: { inputFields: { name: string }[] } | null }>(
      version,
      `{ __type(name: "${input}") { inputFields { name } } }`,
    );
    if (!__type) throw new Error(`${input} is missing from the ${version} schema`);
    for (const field of __type.inputFields) names.add(`${scope} capability \`${field.name}\``);
  }
  return names;
}

function describe(noun: string, difference: TypeDifference): string {
  const detail = difference.detail === undefined ? '' : `: ${difference.detail}`;
  return `- ${difference.kind} ${noun} \`${difference.name}\`${detail}`;
}

const latest = await latestStable();
console.log(`latest=${latest}`);
console.log(`pinned=${DEFAULT_API_VERSION}`);
console.log(`newer=${String(latest > DEFAULT_API_VERSION)}`);

const out = process.argv[2];
if (latest > DEFAULT_API_VERSION && out !== undefined) {
  const [registry, before, after] = await Promise.all([
    fetchRegistry(latest),
    capabilities(DEFAULT_API_VERSION),
    capabilities(latest),
  ]);
  // The bundled table stands in for the pinned version; the freshness step has just proved it.
  const { types, owners } = compareRegistry(registry);
  const differences = [
    ...types.map((difference) => describe('type', difference)),
    ...owners.map((difference) => describe('owner type', difference)),
    ...[...after].filter((name) => !before.has(name)).map((name) => `- added ${name}`),
    ...[...before].filter((name) => !after.has(name)).map((name) => `- removed ${name}`),
  ];
  await writeFile(out, [
    `Shopify's latest stable Admin API is ${latest}. The CLI defaults to ${DEFAULT_API_VERSION}.`,
    '',
    ...(differences.length > 0
      ? ['Differences in what a schema can declare:', '', ...differences]
      : ['No metafield type, owner type, or capability differs between the two.']),
    '',
    `This does not cover every API change. Read the [${latest} release notes](https://shopify.dev/changelog/release-notes/${latest}) before moving the pin.`,
    '',
    `To upgrade, change \`DEFAULT_API_VERSION\` in \`src/admin.ts\`, run \`npm run generate:metafield-types\`, and bump the package version. To skip ${latest}, close this issue; it is not filed again.`,
    '',
  ].join('\n'));
}
