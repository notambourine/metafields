
import { API_VERSION } from './admin.js';
import { compareRegistry } from './type-check.js';
import { fetchRegistry, RegistryError, type Registry } from './type-registry.js';

export interface DoctorCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly summary: string;
  readonly details: readonly string[];
}

export interface DoctorReport {
  readonly version: string;
  readonly healthy: boolean;
  readonly checks: readonly DoctorCheck[];
}

export type FetchRegistry = (version: string) => Promise<Registry>;

function report(checks: DoctorCheck[]): DoctorReport {
  return { version: API_VERSION, healthy: checks.every((check) => check.ok), checks };
}

export async function runDoctor(fetch: FetchRegistry = fetchRegistry): Promise<DoctorReport> {
  let registry: Registry;
  try {
    registry = await fetch(API_VERSION);
  } catch (error) {
    if (error instanceof RegistryError && error.kind === 'unsupported-version') {
      return report([{
        name: 'api-version',
        ok: false,
        summary: `Shopify rejects API version ${API_VERSION}`,
        details: ['upgrade @notambourine/metafields'],
      }]);
    }
    throw error;
  }

  const types = compareRegistry(registry);
  const differences = [
    ...types.types.map((difference) => detail(difference.kind, 'type', difference.name, difference.detail)),
    ...types.owners.map((difference) => detail(difference.kind, 'owner', difference.name, difference.detail)),
  ];
  return report([
    {
      name: 'api-version',
      ok: true,
      summary: `api version ${API_VERSION} is supported`,
      details: [],
    },
    {
      name: 'metafield-types',
      ok: types.matches,
      summary: types.matches
        ? `type table matches the Admin API ${API_VERSION}`
        : `type table differs from the Admin API ${API_VERSION}`,
      details: types.matches
        ? []
        : [...differences, 'upgrade @notambourine/metafields or report stale metadata in the current release'],
    },
  ]);
}

function detail(kind: string, noun: string, name: string, extra?: string): string {
  return `${kind} ${noun} ${name}${extra === undefined ? '' : `: ${extra}`}`;
}

export function doctorExitCode(report: DoctorReport): number {
  return report.healthy ? 0 : 1;
}
