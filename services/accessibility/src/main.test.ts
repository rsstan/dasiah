import { describe, expect, it } from 'vitest';
import { loadServiceConfig } from './config.ts';

const base = {
  SERVICE_NAME: 'accessibility',
  PORT: '3003',
  DATABASE_URL: 'postgres://svc_accessibility:x@localhost/heatmap',
  AMQP_URL: 'amqp://u:p@localhost:5672',
  TRANSIT_URL: 'http://transit-data:3002',
};

describe('accessibility configuration', () => {
  it('stops on missing variables and parses the city list and the OSRM servers', () => {
    expect(() => loadServiceConfig({})).toThrow(/TRANSIT_URL: missing/);
    const config = loadServiceConfig({ ...base, CITIES: 'vno, waw', OSRM_URLS: 'waw=http://osrm-waw:5000' });
    expect(config.CITIES).toEqual(['vno', 'waw']);
    expect(config.OSRM_URLS).toEqual({ waw: 'http://osrm-waw:5000' });
    expect(config.TIMETABLE_CACHE_SIZE).toBe(6);
    // Defaults: every city of transit-data, no own servers, no default server, public pacing.
    expect(loadServiceConfig(base)).toMatchObject({
      CITIES: [],
      OSRM_URLS: {},
      OSRM_DEFAULT_PARALLEL: 1,
      OSRM_DEFAULT_MIN_INTERVAL_MS: 1000,
    });
    expect(loadServiceConfig(base).OSRM_DEFAULT_URL).toBeUndefined();
    expect(() => loadServiceConfig({ ...base, OSRM_URLS: 'waw' })).toThrow(/OSRM_URLS/);
  });
});
