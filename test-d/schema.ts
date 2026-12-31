import {
  defineSchema,
  field,
  metaobject,
  type Decimal,
  type InferMetafields,
  type InferMetaobjects,
  type Measurement,
  type MetaobjectReference,
} from '../src/index.js';

const measurements = defineSchema({
  metaobjects: {},
  metafields: {
    product: {
      custom: {
        span: field.measurement('dimension', { min: { value: 1, unit: 'in' } }),
        price: field.money(),
        stars: field.rating({ scaleMin: 1, scaleMax: 5 }),
      },
    },
  },
});

const schema = defineSchema({
  metaobjects: {
    faq: metaobject({
      name: 'FAQ',
      displayNameKey: 'question',
      fields: {
        question: field.string({ required: true, min: 1 }),
        answer: field.richText(),
        rank: field.decimal(),
      },
    }),
  },
  metafields: {
    product: {
      custom: {
        faq: field.metaobject('faq'),
        payload: field.json<{ enabled: boolean }>(),
        prices: field.list(field.decimal()),
        sku: field.string(),
      },
    },
  },
});

type Objects = InferMetaobjects<typeof schema>;
type Metafields = InferMetafields<typeof schema>;

const object: Objects['faq'] = { question: 'Why?', answer: null, rank: null };
const decimal: Decimal | null = object.rank;
const custom = {} as Metafields['product']['custom'];
const reference: MetaobjectReference<'faq'> | null = custom.faq;
const sku: string | null = custom.sku;
void decimal;
void reference;
void sku;

// @ts-expect-error a metafield value can always be missing
const present: string = custom.sku;
void present;

type Card = Pick<Metafields['product']['custom'], 'sku' | 'faq'>;

// @ts-expect-error a picked field must come from the query, even when its value is null
const forgotten: Card = { sku: 'A1' };
void forgotten;

// @ts-expect-error a field outside the pick was never loaded
void ({} as Card).prices;

defineSchema({
  metaobjects: {},
  // @ts-expect-error Shopify cannot require a metafield value
  metafields: { product: { custom: { sku: field.string({ required: true }) } } },
});

// @ts-expect-error required fields stay required
const missingQuestion: Objects['faq'] = { question: null, answer: null, rank: null };
void missingQuestion;

metaobject({
  name: 'Invalid display key',
  // @ts-expect-error displayNameKey must name a declared field
  displayNameKey: 'missing',
  fields: { title: field.string() },
});

defineSchema({
  metaobjects: { faq: metaobject({ name: 'FAQ', fields: { title: field.string() } }) },
  metafields: {
    product: {
      custom: {
        // @ts-expect-error local references must target this schema
        invalid: field.metaobject('missing'),
      },
    },
  },
});

// @ts-expect-error numeric validations do not accept regex
field.integer({ regex: '^1$' });

// @ts-expect-error a rating carries the scale it was recorded on
field.rating({ scaleMin: 1 });

// @ts-expect-error the measurement type comes from the generated registry
field.measurement('furlongs');

const measured: Measurement | null = ({} as InferMetafields<typeof measurements>).product.custom.span;
void measured;
