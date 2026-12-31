import type { AdminClient } from './admin.js';
import {
  METAFIELD_SELECTION, METAOBJECT_SELECTION, type RawMetafield, type RawMetaobject,
} from './admin-shapes.js';

type Requester = Pick<AdminClient, 'request'>;

interface Connection<T> {
  nodes: T[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

export async function readMetaobjectDefinitions(client: Requester): Promise<RawMetaobject[]> {
  return readAll('metaobjectDefinitions', async (after) =>
    (await client.request<{ metaobjectDefinitions?: Connection<RawMetaobject> }>(
      METAOBJECT_DEFINITIONS_QUERY, { after },
    )).metaobjectDefinitions);
}

// Omit the namespace to read every namespace of the owner.
export async function readMetafieldDefinitions(
  client: Requester,
  ownerType: string,
  namespace?: string,
): Promise<RawMetafield[]> {
  return readAll('metafieldDefinitions', async (after) =>
    (await client.request<{ metafieldDefinitions?: Connection<RawMetafield> }>(
      METAFIELD_DEFINITIONS_QUERY, { ownerType, namespace: namespace ?? null, after },
    )).metafieldDefinitions);
}

// Throw rather than return a partial list: a definition missing from it would be planned as a create.
async function readAll<T>(
  name: string,
  readPage: (after: string | null) => Promise<Connection<T> | null | undefined>,
): Promise<T[]> {
  const nodes: T[] = [];
  const cursors = new Set<string>();
  let after: string | null = null;
  for (;;) {
    const page = await readPage(after);
    if (!page?.pageInfo || !Array.isArray(page.nodes) || page.nodes.some((node) => node == null)) {
      throw new Error(`Shopify returned an incomplete page of ${name}`);
    }
    nodes.push(...page.nodes);
    if (!page.pageInfo.hasNextPage) return nodes;
    after = page.pageInfo.endCursor;
    if (after === null || cursors.has(after)) throw new Error(`Shopify returned no next page of ${name}`);
    cursors.add(after);
  }
}

// A page of 100 stays well under the 1000-point limit for one query.
const METAFIELD_DEFINITIONS_QUERY = `
query MetafieldDefinitions(
  $ownerType: MetafieldOwnerType!
  $namespace: String
  $after: String
) {
  metafieldDefinitions(
    ownerType: $ownerType, namespace: $namespace, first: 100, after: $after
    constraintStatus: CONSTRAINED_AND_UNCONSTRAINED
  ) {
    nodes { ${METAFIELD_SELECTION} }
    pageInfo { hasNextPage endCursor }
  }
}`;

const METAOBJECT_DEFINITIONS_QUERY = `
query MetaobjectDefinitions($after: String) {
  metaobjectDefinitions(first: 100, after: $after) {
    nodes { ${METAOBJECT_SELECTION} }
    pageInfo { hasNextPage endCursor }
  }
}`;
