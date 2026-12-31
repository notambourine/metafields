import type { AdminClient } from './admin.js';
import { mapMetafield, mapMetaobject } from './admin-shapes.js';
import { readMetafieldDefinitions, readMetaobjectDefinitions } from './definitions.js';
import type { PulledSchema } from './generator.js';
import type { ExistingMetaobject } from './planner.js';
import { toPortableField } from './references.js';
import { isReservedNamespace, OWNER_TYPES, type Owner } from './schema.js';

export interface PullOptions {
  owners: Owner[];
  namespaces: string[];
  allNamespaces: boolean;
  metaobjects: boolean;
}

export async function pullSchema(client: AdminClient, options: PullOptions): Promise<PulledSchema> {
  const metafields: PulledSchema['metafields'] = [];
  const excluded: string[] = [];
  const seen = new Set<string>();
  for (const owner of options.owners) {
    const namespaces: (string | undefined)[] = options.allNamespaces ? [undefined] : options.namespaces;
    for (const namespace of namespaces) {
      for (const raw of await readMetafieldDefinitions(client, OWNER_TYPES[owner], namespace)) {
        const identity = `${owner}:${raw.namespace}.${raw.key}`;
        if (seen.has(identity)) continue;
        seen.add(identity);
        if (isReservedNamespace(raw.namespace)) excluded.push(identity);
        else metafields.push({ owner, ...mapMetafield(raw) });
      }
    }
  }

  // Without metaobjects, skip references that have no portable target name.
  const metaobjects: ExistingMetaobject[] = [];
  // Keep excluded definitions in the index to resolve references to portable type names.
  const typeById = new Map<string, string>();
  if (options.metaobjects) {
    for (const raw of await readMetaobjectDefinitions(client)) {
      typeById.set(raw.id, raw.type);
      if (/^(app|shopify)--/i.test(raw.type)) excluded.push(`metaobject:${raw.type}`);
      else metaobjects.push(mapMetaobject(raw));
    }
  }
  return {
    metaobjects: metaobjects.map((definition) => ({
      ...definition,
      fields: definition.fields.map((field) => toPortableField(field, typeById)),
    })),
    metafields: metafields.map((definition) => toPortableField(definition, typeById)),
    excluded,
  };
}
