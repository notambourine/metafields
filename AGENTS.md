# Repository instructions

This package keeps Shopify metafield and metaobject definitions the same across many stores, from one TypeScript schema. Judge a change by whether it makes that safer or simpler. Leave out options that let a caller contradict the schema or the package.

## Rules

- Tie each release to one Admin API version. Never add a version override; it separates the types from the API they describe.
- Centralize drift risk in `src/changes.ts`; keep consumers policy-free.
- Classify every new kind of drift there, and decide from its record, never from its message. An unclassified kind is never written.
- Validate the complete schema before the first request and keep credentials out of diagnostics.
- Derive Shopify type metadata through `npm run generate:metafield-types`; never edit generated output.
- Use erasable TypeScript and `.js` suffixes for relative imports.
- Bump the package version for publishable changes.

## Writing

- Keep `README.md` on setup, what the CLI will and won't change, and operator workflows. Say "you" to the reader and "we" for NoTambourine.
- This repository is public. Never name a client or a client's store.
