// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { mockApi, renderRoutes } from '../../shared/test/render.tsx';
import { CitiesAdmin } from './CitiesAdmin.tsx';

// The preview map needs WebGL; here it is a plain element with the same accessible name.
vi.mock('../map/index.ts', () => ({
  AreaPreview: ({ label }: { label: string }) => <div role="img" aria-label={label} />,
}));

const AREA = {
  type: 'Polygon',
  coordinates: [
    [
      [25.25, 54.67],
      [25.3, 54.67],
      [25.3, 54.7],
      [25.25, 54.67],
    ],
  ],
};
const VILNIUS = {
  osmId: 'relation/1529146',
  name: 'Vilnius',
  displayName: 'Vilnius, Vilnius County, Lithuania',
  countryCode: 'LT',
  center: { lat: 54.68, lon: 25.28 },
  bounds: { west: 25.25, south: 54.67, east: 25.3, north: 54.7 },
  boundary: AREA,
};
const WARSAW = {
  code: 'waw',
  name: 'Warsaw',
  countryCode: 'PL',
  timezone: 'Europe/Warsaw',
  h3Resolution: 9,
  bounds: { west: 20.85, south: 52.1, east: 21.28, north: 52.37 },
  isEnabled: true,
  cellCount: 5333,
  activeFeed: { feedVersionId: 2, cityCode: 'waw', validFrom: '2026-11-01', validTo: '2026-12-24' },
  feedSources: [{ code: 'waw_ztm', name: 'ZTM', url: 'https://mkuran.pl/gtfs/warsaw.zip', license: 'CC0' }],
};

describe('cities (admin)', () => {
  it('lists the cities with timetable, sources and car routing', async () => {
    mockApi({
      'GET /admin/cities': [200, { items: [WARSAW] }],
      'GET /admin/car-routing': [
        200,
        { items: [{ cityCode: 'waw', osrmUrl: 'http://osrm-waw:5000', source: 'configuration' }] },
      ],
    });
    renderRoutes(<CitiesAdmin />);
    const row = (await screen.findByRole('rowheader', { name: 'Warsaw (waw)' })).closest('tr') as HTMLElement;
    expect(within(row).getByText('2026-11-01 – 2026-12-24')).toBeTruthy();
    expect(within(row).getByText('waw_ztm')).toBeTruthy();
    expect(await within(row).findByText('own server')).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Hide Warsaw' })).toBeTruthy();
  });

  it('finds a boundary, shows it, checks the fields and adds the city', async () => {
    const created: unknown[] = [];
    const api = mockApi({
      'GET /admin/cities': [200, { items: [] }],
      'GET /admin/car-routing': [200, { items: [] }],
      'GET /admin/boundaries': [200, { items: [VILNIUS] }],
      'POST /admin/cities': (body) => {
        created.push(body);
        return [201, { ...WARSAW, code: 'vno', name: 'Vilnius', cellCount: 412, activeFeed: null, feedSources: [] }];
      },
    });
    const user = userEvent.setup();
    renderRoutes(<CitiesAdmin />);
    await user.type(screen.getByRole('textbox', { name: /City name/ }), 'Vilnius');
    await user.click(screen.getByRole('button', { name: 'Find' }));
    await user.click(await screen.findByRole('button', { name: 'Vilnius' }));

    expect(screen.getByRole('img', { name: 'Boundary of Vilnius, Vilnius County, Lithuania' })).toBeTruthy();
    expect((screen.getByRole('textbox', { name: /Code/ }) as HTMLInputElement).value).toBe('vil');
    expect((screen.getByRole('textbox', { name: 'Country code' }) as HTMLInputElement).value).toBe('LT');

    // No time zone yet: refused before anything is sent.
    await user.click(screen.getByRole('button', { name: 'Add the city' }));
    expect(await screen.findByText('A time zone is required.')).toBeTruthy();
    expect(api.calls).not.toContain('POST /admin/cities');

    const code = screen.getByRole('textbox', { name: /Code/ });
    await user.clear(code);
    await user.type(code, 'vno');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Time zone' }), 'Europe/Vilnius');
    await user.click(screen.getByRole('button', { name: 'Add the city' }));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toEqual({
      code: 'vno',
      name: 'Vilnius',
      countryCode: 'LT',
      timezone: 'Europe/Vilnius',
      h3Resolution: 10,
      boundary: AREA,
    });
    expect(await screen.findByText(/Vilnius added with 412 cells/)).toBeTruthy();
  });

  it('says when the boundary search is unavailable', async () => {
    mockApi({
      'GET /admin/cities': [200, { items: [] }],
      'GET /admin/car-routing': [200, { items: [] }],
      'GET /admin/boundaries': [
        503,
        { type: '/problems/upstream-unavailable', title: 'Unavailable', status: 503, detail: 'down' },
      ],
    });
    const user = userEvent.setup();
    renderRoutes(<CitiesAdmin />);
    await user.type(screen.getByRole('textbox', { name: /City name/ }), 'Vilnius');
    await user.click(screen.getByRole('button', { name: 'Find' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
  });
});
