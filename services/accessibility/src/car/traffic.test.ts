import { describe, expect, it } from 'vitest';
import { DEFAULT_CAR_TRAFFIC, parseTrafficProfile, trafficFactor } from './traffic.ts';

describe('traffic profile', () => {
  const profile = parseTrafficProfile(DEFAULT_CAR_TRAFFIC);

  it('gives the factor of the departure hour, free flow at night', () => {
    const at = (h: number, m = 0) => h * 3600 + m * 60;
    expect(
      [at(3), at(6, 30), at(7), at(9, 59), at(12), at(17), at(20), at(23, 59)].map((s) => trafficFactor(profile, s)),
    ).toEqual([1, 1.3, 1.7, 1.7, 1.5, 1.8, 1.3, 1]);
  });

  it('wraps departures past midnight of the service day', () => {
    expect(trafficFactor(profile, 24 * 3600 + 8 * 3600)).toBe(1.7);
  });

  it('refuses gaps, overlaps, a missing end, bad factors and other text', () => {
    expect(() => parseTrafficProfile('0-6:1,7-24:1.2')).toThrow(/follow each other/);
    expect(() => parseTrafficProfile('0-8:1,6-24:1.2')).toThrow(/follow each other/);
    expect(() => parseTrafficProfile('0-22:1')).toThrow(/end at 24/);
    expect(() => parseTrafficProfile('0-24:0.5')).toThrow(/between 1 and 5/);
    expect(() => parseTrafficProfile('morning:2')).toThrow(/is not/);
    expect(parseTrafficProfile('0-24:1')).toEqual([{ fromHour: 0, toHour: 24, factor: 1 }]);
  });
});
