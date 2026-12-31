import assert from 'node:assert/strict';
import test from 'node:test';
import { compileSchema, defineSchema, field, metaobject, type CompiledSchema } from '../dist/index.js';
import { AdminClient, API_VERSION, planStore } from '../dist/admin.js';
import { synchronizeFleet } from '../dist/fleet.js';

function response(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

test('Admin client validates stores before building URLs', () => {
  assert.throws(() => new AdminClient({ store: 'evil.example.com', token: 'secret' }), /myshopify/);
});

test('reads retry transient HTTP errors and redact tokens', async () => {
  let attempts = 0;
  const client = new AdminClient({
    store: 'example.myshopify.com', token: 'shpat_supersecret', retries: 1,
    fetch: async () => {
      attempts += 1;
      return attempts === 1 ? response({}, 500) : response({ data: { shop: { id: 'gid://shopify/Shop/1' } } });
    },
  });
  const data = await client.request<{ shop: { id: string } }>('query { shop { id } }');
  assert.equal(data.shop.id, 'gid://shopify/Shop/1');
  assert.equal(attempts, 2);
});

test('a response from another API version stops the run without a retry', async () => {
  let served = API_VERSION;
  let attempts = 0;
  const client = new AdminClient({
    store: 'example.myshopify.com', token: 'shpat_x', retries: 1,
    fetch: async (input) => {
      attempts += 1;
      assert.ok(String(input).includes(`/admin/api/${API_VERSION}/`));
      return Response.json({ data: { ok: true } }, { headers: { 'x-shopify-api-version': served } });
    },
  });
  assert.deepEqual(await client.request('query { ok }'), { ok: true });
  served = '2099-01';
  await assert.rejects(client.request('query { ok }'), /served API version 2099-01.*upgrade @notambourine\/metafields/);
  assert.equal(attempts, 2);
});

function page(nodes: unknown[], endCursor: string | null = null) {
  return { nodes, pageInfo: { hasNextPage: endCursor !== null, endCursor } };
}

function rawMetafield(key: string, extra: Record<string, unknown> = {}) {
  return {
    id: `gid://shopify/MetafieldDefinition/${key}`, namespace: 'custom', key, ownerType: 'PRODUCT',
    name: key, description: null, type: { name: 'single_line_text_field' }, validations: [],
    access: { admin: 'MERCHANT_READ_WRITE', storefront: 'PUBLIC_READ', customerAccount: 'NONE' },
    capabilities: {}, constraints: null, validationStatus: 'ALL_VALID', invalidCount: 0, ...extra,
  };
}

function rawMetaobject(type: string, id: string, fieldDefinitions: unknown[] = []) {
  return {
    id, type, name: type, description: null, displayNameKey: null,
    access: { admin: 'MERCHANT_READ_WRITE', storefront: 'NONE' },
    capabilities: { publishable: { enabled: false }, translatable: { enabled: false } },
    fieldDefinitions,
  };
}

async function applied(client: AdminClient, schema: CompiledSchema) {
  const result = await synchronizeFleet(
    [{ store: 'example.myshopify.com', explicit: true }], schema, 'apply', async () => client,
  );
  const outcome = result.stores[0]!;
  assert.equal(outcome.refused, undefined);
  return outcome;
}

interface Sent { query: string; variables: Record<string, unknown> }

function answering(answer: (sent: Sent) => unknown): { client: AdminClient; sent: Sent[] } {
  const sent: Sent[] = [];
  const client = new AdminClient({
    store: 'example.myshopify.com', token: 'shpat_x', retries: 0,
    fetch: async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Sent;
      sent.push(body);
      return response(answer(body));
    },
  });
  return { client, sent };
}

test('reads page through metaobjects once, then each declared owner and namespace', async () => {
  const desired = compileSchema(defineSchema({
    metaobjects: { faq: metaobject({ name: 'FAQ', fields: { title: field.string() } }) },
    metafields: {
      product: { custom: { faq_ref: field.metaobject('faq'), promo: field.string() }, specs: { size: field.string() } },
      page: { custom: { promo: field.string() } },
    },
  }));
  const { client, sent } = answering(({ query, variables }) => {
    if (query.includes('metaobjectDefinitions(')) {
      return { data: { metaobjectDefinitions: variables.after === null
        ? page([rawMetaobject('other', 'gid://1')], 'next')
        : page([rawMetaobject('faq', 'gid://2')]) } };
    }
    if (variables.ownerType !== 'PRODUCT' || variables.namespace !== 'custom') {
      return { data: { metafieldDefinitions: page([]) } };
    }
    return { data: { metafieldDefinitions: variables.after === null
      ? page([rawMetafield('promo')], 'next')
      : page([rawMetafield('faq_ref', {
        type: { name: 'metaobject_reference' }, validations: [{ name: 'metaobject_definition_id', value: 'gid://2' }],
      })]) } };
  });
  const existing = await client.readSchema(desired);
  assert.deepEqual(sent.map(({ variables }) => Object.values(variables)), [
    [null], ['next'],
    ['PAGE', 'custom', null], ['PRODUCT', 'custom', null], ['PRODUCT', 'custom', 'next'], ['PRODUCT', 'specs', null],
  ]);
  assert.deepEqual(existing.metaobjects.map((item) => item.type), ['other', 'faq']);
  assert.deepEqual(existing.metafields.map((item) => [item.key, item.validations]), [
    ['promo', []], ['faq_ref', [{ name: 'metaobject_definition_type', value: 'faq' }]],
  ]);
});

test('a schema without metaobjects does not read them', async () => {
  const { client, sent } = answering(() => ({ data: { metafieldDefinitions: page([]) } }));
  await client.readSchema(compileSchema(defineSchema({
    metaobjects: {}, metafields: { product: { custom: { promo: field.string() } } },
  })));
  assert.equal(sent.length, 1);
});

test('a failed or incomplete page fails the store instead of planning creates', async () => {
  const desired = compileSchema(defineSchema({
    metaobjects: {}, metafields: { product: { custom: { promo: field.string() } } },
  }));
  const second: [unknown, RegExp][] = [
    [{ errors: [{ message: 'Internal error' }], data: { metafieldDefinitions: page([]) } }, /Internal error/],
    [{ data: { metafieldDefinitions: null } }, /incomplete page of metafieldDefinitions/],
    [{ data: { metafieldDefinitions: page([null]) } }, /incomplete page/],
    [{ data: { metafieldDefinitions: { nodes: [], pageInfo: { hasNextPage: true, endCursor: null } } } }, /no next page/],
    [{ data: { metafieldDefinitions: page([], 'next') } }, /no next page/],
  ];
  for (const [answer, expected] of second) {
    const { client } = answering(({ variables }) => variables.after === null
      ? { data: { metafieldDefinitions: page([rawMetafield('other')], 'next') } }
      : answer);
    await assert.rejects(planStore(client, desired), expected);
  }
});

function throttled(): Response {
  return response({ errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }] });
}

test('HTTP 200 throttles retry; over-cost queries do not', async () => {
  const attempts: string[] = [];
  const client = new AdminClient({
    store: 'example.myshopify.com', token: 'shpat_x', retries: 1,
    fetch: async (_input, init) => {
      const { query } = JSON.parse(String(init?.body)) as { query: string };
      attempts.push(query);
      if (query.includes('overCost')) {
        return response({
          errors: [{
            message: 'Query cost is 2003, which exceeds the single query max cost limit (1000).',
            extensions: { code: 'MAX_COST_EXCEEDED' },
          }],
        });
      }
      return attempts.length === 1 ? throttled() : response({ data: { shop: { id: '1' } } });
    },
  });
  assert.deepEqual(await client.request('query { shop { id } }'), { shop: { id: '1' } });
  assert.equal(attempts.length, 2);
  await assert.rejects(client.request('query { overCost }'), /exceeds the single query max cost/);
  assert.equal(attempts.length, 3);
});

test('mutations retry throttles but not ambiguous failures', async () => {
  let attempts = 0;
  const client = new AdminClient({
    store: 'example.myshopify.com', token: 'shpat_x', retries: 2,
    fetch: async () => {
      attempts += 1;
      return attempts < 3 ? throttled() : response({ data: { ok: true } });
    },
  });
  assert.deepEqual(await client.request('mutation { ok }', {}, true), { ok: true });
  assert.equal(attempts, 3);

  let serverErrors = 0;
  const failing = new AdminClient({
    store: 'example.myshopify.com', token: 'shpat_x', retries: 2,
    fetch: async () => {
      serverErrors += 1;
      return response({}, 500);
    },
  });
  await assert.rejects(failing.request('mutation { ok }', {}, true), /HTTP 500/);
  assert.equal(serverErrors, 1);
});

test('metaobject reference types resolve to Shopify definition IDs', async () => {
  const desired = compileSchema(defineSchema({
    metaobjects: {
      faq: metaobject({ name: 'FAQ', fields: { title: field.string() } }),
      story: metaobject({ name: 'Story', fields: { title: field.string() } }),
    },
    metafields: {
      product: {
        custom: {
          faq_ref: field.metaobject('faq'),
          any_ref: field.mixedMetaobject(['faq', 'story']),
        },
      },
    },
  }));
  const ids: Record<string, string> = {
    faq: 'gid://shopify/MetaobjectDefinition/1',
    story: 'gid://shopify/MetaobjectDefinition/2',
  };
  const stored: Record<string, { name: string; value: string }[]> = {
    faq_ref: [{ name: 'metaobject_definition_id', value: ids.faq as string }],
    any_ref: [{ name: 'metaobject_definition_ids', value: JSON.stringify([ids.faq, ids.story]) }],
  };
  const types: Record<string, string> = { faq_ref: 'metaobject_reference', any_ref: 'mixed_reference' };
  const sent: Record<string, { name: string; value: string }[]> = {};
  const live = new Set<string>();
  const client = new AdminClient({
    store: 'example.myshopify.com',
    token: 'shpat_x',
    fetch: async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, never> };
      const variables = body.variables as Record<string, never> & {
        definition?: { type?: string; key?: string; validations?: { name: string; value: string }[] };
      };
      if (body.query.includes('metaobjectDefinitionCreate')) {
        const type = String(variables.definition?.type);
        live.add(type);
        return response({
          data: { metaobjectDefinitionCreate: { metaobjectDefinition: { id: ids[type], type }, userErrors: [] } },
        });
      }
      if (body.query.includes('metafieldDefinitionCreate')) {
        const key = String(variables.definition?.key);
        sent[key] = variables.definition?.validations ?? [];
        live.add(key);
        return response({
          data: {
            metafieldDefinitionCreate: {
              createdDefinition: { id: `gid://shopify/MetafieldDefinition/${key}` },
              userErrors: [],
            },
          },
        });
      }
      if (body.query.includes('metaobjectDefinitions(')) {
        const title = {
          key: 'title', name: 'Title', description: null,
          type: { name: 'single_line_text_field' }, required: false, validations: [],
        };
        return response({ data: { metaobjectDefinitions: page(Object.entries(ids)
          .filter(([type]) => live.has(type))
          .map(([type, id]) => rawMetaobject(type, id, [title]))) } });
      }
      return response({ data: { metafieldDefinitions: page(Object.keys(types)
        .filter((key) => live.has(key))
        .map((key) => rawMetafield(key, { type: { name: types[key] }, validations: stored[key] }))) } });
    },
  });

  const result = await applied(client, desired);
  assert.deepEqual(sent.faq_ref, [{ name: 'metaobject_definition_id', value: ids.faq }]);
  assert.deepEqual(sent.any_ref, [
    { name: 'metaobject_definition_ids', value: JSON.stringify([ids.faq, ids.story]) },
  ]);
  assert.equal(result.plan?.conflicts, 0);
  assert.deepEqual(result.created, [
    'metaobject:faq', 'metaobject:story',
    'metafield:PRODUCT:custom.any_ref', 'metafield:PRODUCT:custom.faq_ref',
  ]);
});

test('updates can reference metaobjects created in the same run', async () => {
  const desired = compileSchema(defineSchema({
    metaobjects: {
      faq: metaobject({ name: 'FAQ', fields: { title: field.string() } }),
      article: metaobject({
        name: 'Article',
        fields: { title: field.string(), faq: field.metaobject('faq') },
      }),
    },
    metafields: {},
  }));
  const faqId = 'gid://shopify/MetaobjectDefinition/10';
  const articleId = 'gid://shopify/MetaobjectDefinition/11';
  const calls: string[] = [];
  let sentUpdate: { id?: string; definition?: { fieldDefinitions?: unknown } } = {};
  let faqLive = false;
  let articleUpdated = false;
  const titleField = {
    key: 'title', name: 'Title', description: null,
    type: { name: 'single_line_text_field' }, required: false, validations: [],
  };
  const client = new AdminClient({
    store: 'example.myshopify.com',
    token: 'shpat_x',
    fetch: async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, unknown> };
      if (body.query.includes('metaobjectDefinitionCreate')) {
        calls.push('metaobjectDefinitionCreate');
        faqLive = true;
        return response({
          data: { metaobjectDefinitionCreate: { metaobjectDefinition: { id: faqId, type: 'faq' }, userErrors: [] } },
        });
      }
      if (body.query.includes('metaobjectDefinitionUpdate')) {
        calls.push('metaobjectDefinitionUpdate');
        sentUpdate = body.variables as typeof sentUpdate;
        articleUpdated = true;
        return response({
          data: { metaobjectDefinitionUpdate: { metaobjectDefinition: { id: articleId }, userErrors: [] } },
        });
      }
      const faqRef = {
        key: 'faq', name: 'Faq', description: null, type: { name: 'metaobject_reference' },
        required: false, validations: [{ name: 'metaobject_definition_id', value: faqId }],
      };
      return response({ data: { metaobjectDefinitions: page([
        ...(faqLive ? [rawMetaobject('faq', faqId, [titleField])] : []),
        rawMetaobject('article', articleId, articleUpdated ? [titleField, faqRef] : [titleField]),
      ]) } });
    },
  });

  const result = await applied(client, desired);
  assert.deepEqual(calls, ['metaobjectDefinitionCreate', 'metaobjectDefinitionUpdate']);
  assert.equal(sentUpdate.id, articleId);
  assert.deepEqual(sentUpdate.definition?.fieldDefinitions, [{
    create: {
      key: 'faq', type: 'metaobject_reference', name: 'Faq',
      validations: [{ name: 'metaobject_definition_id', value: faqId }],
    },
  }]);
  assert.deepEqual(result.created, ['metaobject:faq']);
  assert.deepEqual(result.updated, ['metaobject:article']);
});

test('metaobject field capabilities support read, create, and update', async () => {
  const desired = compileSchema(defineSchema({
    metaobjects: {
      faq: metaobject({ name: 'FAQ', fields: { question: field.string({ adminFilterable: true }) } }),
      article: metaobject({ name: 'Article', fields: { title: field.string({ adminFilterable: true }) } }),
    },
    metafields: {},
  }));
  const articleId = 'gid://shopify/MetaobjectDefinition/11';
  let sentCreate: { definition?: { fieldDefinitions?: unknown } } = {};
  let sentUpdate: { definition?: { fieldDefinitions?: unknown } } = {};
  let filterable = false;
  let faqLive = false;
  const client = new AdminClient({
    store: 'example.myshopify.com',
    token: 'shpat_x',
    fetch: async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, unknown> };
      if (body.query.includes('metaobjectDefinitionCreate')) {
        sentCreate = body.variables as typeof sentCreate;
        faqLive = true;
        return response({
          data: {
            metaobjectDefinitionCreate: {
              metaobjectDefinition: { id: 'gid://shopify/MetaobjectDefinition/10', type: 'faq' },
              userErrors: [],
            },
          },
        });
      }
      if (body.query.includes('metaobjectDefinitionUpdate')) {
        sentUpdate = body.variables as typeof sentUpdate;
        filterable = true;
        return response({
          data: { metaobjectDefinitionUpdate: { metaobjectDefinition: { id: articleId }, userErrors: [] } },
        });
      }
      const titled = (key: string, name: string, enabled: boolean) => ({
        key, name, description: null, type: { name: 'single_line_text_field' },
        required: false, validations: [], capabilities: { adminFilterable: { enabled } },
      });
      return response({ data: { metaobjectDefinitions: page([
        ...(faqLive ? [rawMetaobject('faq', 'gid://shopify/MetaobjectDefinition/10', [titled('question', 'Question', true)])] : []),
        rawMetaobject('article', articleId, [titled('title', 'Title', filterable)]),
      ]) } });
    },
  });

  const result = await applied(client, desired);
  assert.deepEqual(sentCreate.definition?.fieldDefinitions, [{
    key: 'question', type: 'single_line_text_field', name: 'Question',
    capabilities: { adminFilterable: { enabled: true } },
  }]);
  assert.deepEqual(sentUpdate.definition?.fieldDefinitions, [{
    update: { key: 'title', capabilities: { adminFilterable: { enabled: true } } },
  }]);
  assert.deepEqual(result.created, ['metaobject:faq']);
  assert.deepEqual(result.updated, ['metaobject:article']);
});

test('apply creates metaobjects before metafields and verifies afterward', async () => {
  const desired = compileSchema(defineSchema({
    metaobjects: { faq: metaobject({ name: 'FAQ', fields: { title: field.string() } }) },
    metafields: { product: { custom: { faq_ref: field.metaobject('faq') } } },
  }));
  const calls: string[] = [];
  let createdMetaobject = false;
  let createdMetafield = false;
  const fake = {
    async readSchema() {
      return {
        metaobjects: createdMetaobject ? [{ type: 'faq', name: 'FAQ', fields: [{ key: 'title', name: 'Title', type: 'single_line_text_field', validations: [], required: false }] }] : [],
        metafields: createdMetafield ? [{ ownerType: 'PRODUCT', namespace: 'custom', key: 'faq_ref', name: 'Faq ref', type: 'metaobject_reference', validations: [{ name: 'metaobject_definition_type', value: 'faq' }], validationStatus: 'ALL_VALID' }] : [],
      };
    },
    async createMetaobject() { calls.push('metaobjectDefinitionCreate'); createdMetaobject = true; },
    async createMetafield() { calls.push('metafieldDefinitionCreate'); createdMetafield = true; },
  };
  const result = await applied(fake as never, desired);
  assert.deepEqual(calls, ['metaobjectDefinitionCreate', 'metafieldDefinitionCreate']);
  assert.deepEqual(result.created, ['metaobject:faq', 'metafield:PRODUCT:custom.faq_ref']);
});
