# @notambourine/metafields

Keep Shopify metafield and metaobject definitions the same across every store you run, from one TypeScript schema.

We built this because definitions edited by hand drift apart from store to store, and theme and app code then breaks on the store nobody checked. You declare the definitions once. The CLI shows how each store differs and applies the changes that are safe. Anything that could break a live storefront waits for `--force`, and it never deletes or retypes a definition.

It handles definitions and their types only. Reading, uploading and migrating the values in those fields stays with your app, your theme or other tools.

Requires Node.js 26 or later.

## Define and sync a schema

Install the package, then create `schema.ts`:

```sh
npm install --save-dev @notambourine/metafields
```

```ts
import { defineSchema, field, metaobject } from '@notambourine/metafields';

export default defineSchema({
  metaobjects: {
    faq: metaobject({
      name: 'FAQ',
      displayNameKey: 'question',
      fields: {
        question: field.string({ name: 'Question', required: true }),
        answer: field.richText({ name: 'Answer', required: true }),
      },
    }),
  },
  metafields: {
    product: { custom: {
      promo_text: field.string({ name: 'Promo text' }),
      faq: field.metaobject('faq', { name: 'FAQ' }),
    } },
  },
});
```

Check the schema, preview what would change, then apply it:

```sh
npx metafields ./schema.ts --validate
export SHOPIFY_ADMIN_ACCESS_TOKEN=...
npx metafields ./schema.ts --store example.myshopify.com
npx metafields ./schema.ts --store example.myshopify.com --apply
```

A schema is code, and loading it runs it. Review a schema you didn't write before you run it with store credentials set.

## Change policy

Each definition updates as a whole or not at all. If one of its changes is blocked or needs `--force`, we leave that definition alone and carry on with the rest.

| Change | Required mode |
| --- | --- |
| Create a definition or add a field | `--apply` |
| Change a definition or field label, `displayNameKey`, or enable a capability | `--apply` |
| Make a metaobject field optional | `--apply` |
| Change access, validation or constraints, make a metaobject field required, or disable a capability | `--apply --force` |
| Delete, retype, override invalid values or bypass Shopify validation | Unsupported |

`--force` accepts the risk to your storefront and stored values, but it can't override Shopify. `--dry-run` cancels the writes and leaves the plan and exit code as they were. We retry a write only when Shopify says it was throttled, because retrying an unclear failure could write twice.

The exit code describes the store: `0` matches the schema, `1` has drift to act on and `2` is invalid, undetermined or failed. A label that differs doesn't fail the run.

## Schema API

Field builders:

- Values: `string`, `text`, `richText`, `integer`, `decimal`, `boolean`, `url`, `json`, `money`, `color`, `date`, `dateTime`, `rating`, `link`, `id`, `language`, `jurisdiction`, and `measurement`.
- References: `product`, `variant`, `collection`, `file`, `article`, `blog`, `page`, `order`, `customer`, `company`, `metaobject`, and `mixedMetaobject`.
- Lists: wrap a builder with `field.list()`.

Options are type-checked by each builder. Examples include `field.measurement('weight')`, `field.file({ fileTypes: ['Image'] })`, and `field.url({ allowedDomains: ['example.com'] })`.

A metaobject field supports `adminFilterable`, but not `access`, `constraints` or metafield-only capabilities. The CLI rejects options Shopify can't store.

Only metaobject fields can be `required`. Shopify has no such setting for a metafield, so the CLI rejects it there.

Refer to a metaobject by its type and the same schema works on every store. The CLI looks up each store's IDs and creates definitions in the order they depend on each other. Shopify's own disclosure and taxonomy references can't be declared this way.

Infer application types directly from the schema:

```ts
import type { InferMetafields, InferMetaobjects } from '@notambourine/metafields';
import schema from './schema.js';

type ProductFields = InferMetafields<typeof schema>['product']['custom'];
type Faq = InferMetaobjects<typeof schema>['faq'];

// List the fields your query loads.
type CardFields = Pick<ProductFields, 'promo_text' | 'faq'>;
```

A metafield or an optional metaobject field is `null` when the store has no value for it. Narrow the type with `Pick` to the fields your query loads, and TypeScript rejects reading a field you never asked for. The types describe parsed values. They don't check or parse what Shopify returns, so your code still does that.

GraphQL code generation works alongside this. It knows which fields a query asked for, but to Shopify's API every metafield value is a string. Your schema says what each one holds.

## Other workflows

| Goal | Command |
| --- | --- |
| Sync a fleet | `npx metafields schema.ts --store a.myshopify.com --stores-from stores.txt --apply` |
| Pull selected store definitions | `npx metafields pull --store example.myshopify.com --owner product --namespace custom --metaobjects --out schema.ts` |
| Emit Liquid editor metadata | `npx metafields emit schema.ts --liquid --out .shopify/metafields.json` |
| Print all commands and options | `npx metafields --help` |

Each release is built for one Shopify Admin API version, so the types you see match the API we call. You can't change it separately. When Shopify retires that version, store commands stop and ask you to upgrade the package.

A fleet file lists one store per line, with `#` for comments. A store named with `--store` must be reachable or the run stops before any writes. A store from the file that doesn't have the app reports `NOT-INSTALLED` and the run continues.

Each store reports created, updated, skipped, or blocked definitions with their metafield type or metaobject field count. The `STORE` line counts matching definitions. `--json` includes each definition's status, reasons, and drift buckets without repeating the input schema.

Pull requires explicit owners and namespaces or their `--all-*` flags. It reports unrepresentable definitions under `skipped` and reserved namespaces under `excluded`. Without `--metaobjects`, it skips metaobject references. Pull does not overwrite output files.

Liquid output includes only editor-supported metafields. It omits metaobjects, customer and draft-order metafields, access, validation and constraints. Emit overwrites recognized generated output; other files require `--force`.

## Authentication and output

For one store, set `SHOPIFY_ADMIN_ACCESS_TOKEN`. For one store or a fleet, set `SHOPIFY_APP_CLIENT_ID` and `SHOPIFY_APP_SECRET`; the CLI creates a short-lived token per store, and retries the request after a timeout, HTTP 429, or HTTP 5xx. The client ID resolves from `--client-id`, `--app-config`, then the environment. Complete app credentials take priority over a static token. Errors redact credentials.

Operational commands support `--json` and write one JSON object to stdout. In text mode, generated documents use stdout while `excluded` and `skipped` identities use stderr. With `--out`, the CLI reports the written path instead of the document.

## Copy definitions to another store

Pull everything from the first store, review the file, then sync it to the second:

```sh
npx metafields pull --store first.myshopify.com --all-owners --all-namespaces --metaobjects --out schema.ts
npx metafields schema.ts --store second.myshopify.com
npx metafields schema.ts --store second.myshopify.com --apply
```

This copies the definitions. Product values and metaobject entries stay where they are.

## Change a field's type

We never change the type of an existing field, because its stored values may not fit the new one. Replace the field instead:

1. Declare a new field with the new type and sync it.
2. Copy the values across with your own script.
3. Have your theme and apps read the new field and fall back to the old one.
4. When nothing reads the old field, remove it from the schema and delete it in Shopify.

For a one-off query or mutation, use Shopify CLI's [`shopify store execute`](https://shopify.dev/docs/api/shopify-cli/store/store-execute). It needs `--allow-mutations` to write.

## Delete a definition

Sync never deletes, so removing a field from the schema leaves it in every store. To delete a metafield, first check that your live theme doesn't use it. Then, in each store:

1. Go to **Settings > Metafields and metaobjects** and open the field.
2. Click **Delete**.
3. Choose **Delete field only** to keep the stored values, or **Delete field and its saved values** to remove both.

You can't undo this. Deleting a metaobject definition also deletes its entries and every metafield definition that refers to it, with those values. Shopify's [guide to deleting metafields](https://help.shopify.com/en/manual/custom-data/metafields/deleting-metafields) covers the exceptions.

---

[NoTambourine](https://notambourine.com) · a boutique AI-native engineering agency
