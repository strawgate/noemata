import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const SERVICES = new URL('../frames/@opentelemetry/services/', import.meta.url);
/** A service page links no frame to a service, because every frame belongs to the page's service. */
const PROFILE_TAB = {
  ref: '@frames/@opentelemetry/tabs/profile.templates.json#/block/body',
  params: { frame_link: 'none' },
};

interface ServiceFrame {
  view: { imports: Record<string, { tables: unknown }> };
}

interface ServicePage {
  page: {
    '@block/context': {
      '@block/column': {
        items: {
          '@block/tabs'?: { tabs: { items: Record<string, { '@block/use'?: unknown }> } };
        }[];
      };
    };
  };
}

function readJSON<T>(service: string, file: string): T {
  return JSON.parse(readFileSync(new URL(`${service}/${file}`, SERVICES), 'utf8')) as T;
}

/**
 * Concrete service pages must include the pack's Profile tab and import the
 * `profiles` table because they replace the pack's generic page.
 */
test('every concrete service page has the pack Profile tab over the profiles table', () => {
  const services = readdirSync(SERVICES, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  expect(
    Object.fromEntries(
      services.map((service) => {
        const frame = readJSON<ServiceFrame>(service, 'index.frame.json');
        const page = readJSON<ServicePage>(service, 'index.page.json');
        const tabs = page.page['@block/context']['@block/column'].items.flatMap((item) =>
          item['@block/tabs'] === undefined ? [] : [item['@block/tabs'].tabs.items],
        );
        return [
          service,
          {
            profiles: frame.view.imports['@opentelemetry/views/profiles']?.tables,
            profile_tab: tabs.map((items) => items['profile']?.['@block/use']),
          },
        ];
      }),
    ),
  ).toEqual(
    Object.fromEntries(
      [
        'ad',
        'checkout',
        'currency',
        'fraud-detection',
        'payment',
        'product-catalog',
        'recommendation',
        'shipping',
      ].map((service) => [service, { profiles: ['profiles'], profile_tab: [PROFILE_TAB] }]),
    ),
  );
});
