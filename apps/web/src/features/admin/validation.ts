import { check, maxLength, pattern, required, type FieldErrors } from '../../shared/lib/validation.ts';

/** Feed source codes as in transit.feed_sources: lowercase letters, digits, underscore. */
export function validateSourceCode(code: string): string | undefined {
  return check(
    { code },
    {
      code: [required('A feed source'), pattern(/^[a-z0-9_]+$/, 'Use lowercase letters, digits and _ (e.g. vno_vvt).')],
    },
  ).code;
}

export type CityField = 'code' | 'name' | 'countryCode' | 'timezone';

/** The fields of a new city, as transit-data checks them (CreateCityRequest). */
export function validateCity(values: Record<CityField, string>, zones: readonly string[]): FieldErrors<CityField> {
  return check(values, {
    code: [required('A code'), pattern(/^[a-z]{3}$/, 'Three lowercase letters, e.g. vno.')],
    name: [required('A name'), maxLength(80, 'The name')],
    countryCode: [required('A country code'), pattern(/^[A-Z]{2}$/, 'Two capital letters, e.g. LT.')],
    timezone: [required('A time zone'), (v) => (zones.includes(v) ? undefined : 'Pick a time zone from the list.')],
  });
}

export type SourceField = 'code' | 'name' | 'url' | 'license';

export function validateFeedSource(values: Record<SourceField, string>): FieldErrors<SourceField> {
  return check(values, {
    code: [required('A code'), pattern(/^[a-z0-9_]+$/, 'Use lowercase letters, digits and _ (e.g. vno_vvt).')],
    name: [required('A name'), maxLength(120, 'The name')],
    url: [required('The address of the GTFS zip'), pattern(/^https?:\/\/\S+$/, 'An http(s) address.')],
    license: [required('The licence'), maxLength(300, 'The licence')],
  });
}

export function validateOsrmUrl(url: string): string | undefined {
  return check({ url }, { url: [required('An address'), pattern(/^https?:\/\/\S+$/, 'An http(s) address.')] }).url;
}

/** A city code suggested from its name: the first three letters, lowercase, without accents. */
export function suggestCode(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[^a-zA-Z]/g, '')
    .toLowerCase()
    .slice(0, 3);
}
