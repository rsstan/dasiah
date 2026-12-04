import { describe, expect, it } from 'vitest';
import { suggestCode, validateCity, validateFeedSource, validateOsrmUrl, validateSourceCode } from './validation.ts';

describe('feed import rules', () => {
  it('feed source codes', () => {
    expect(validateSourceCode('')).toBe('A feed source is required.');
    expect(validateSourceCode('Vno-VVT')).toMatch(/lowercase/);
    expect(validateSourceCode('vno_vvt')).toBeUndefined();
  });
});

describe('city rules', () => {
  const ok = { code: 'vno', name: 'Vilnius', countryCode: 'LT', timezone: 'Europe/Vilnius' };
  it('code, name, country and a known time zone', () => {
    expect(validateCity(ok, ['Europe/Vilnius'])).toEqual({});
    expect(validateCity({ ...ok, code: 'Vil', countryCode: 'lt', timezone: '' }, ['Europe/Vilnius'])).toEqual({
      code: 'Three lowercase letters, e.g. vno.',
      countryCode: 'Two capital letters, e.g. LT.',
      timezone: 'A time zone is required.',
    });
    expect(validateCity({ ...ok, timezone: 'Mars/Olympus' }, ['Europe/Vilnius']).timezone).toMatch(/from the list/);
  });

  it('suggests a code from the name without accents', () => {
    expect(suggestCode('Vilnius')).toBe('vil');
    expect(suggestCode('Łódź')).toBe('odz'); // Ł is not decomposed: the admin corrects it
    expect(suggestCode('Kraków')).toBe('kra');
  });

  it('feed sources and OSRM addresses', () => {
    expect(validateFeedSource({ code: 'vno_vvt', name: 'VVT', url: 'https://x.lt/gtfs.zip', license: 'CC0' })).toEqual(
      {},
    );
    expect(validateFeedSource({ code: 'VNO', name: '', url: 'ftp://x', license: '' })).toMatchObject({
      code: expect.stringMatching(/lowercase/),
      name: 'A name is required.',
      url: 'An http(s) address.',
    });
    expect(validateOsrmUrl('https://router.project-osrm.org')).toBeUndefined();
    expect(validateOsrmUrl('router')).toBe('An http(s) address.');
  });
});
