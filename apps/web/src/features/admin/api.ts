// Administration data (server state, TanStack Query): feed versions (polled while an import is
// running), coverage per city, import and activation. A mutation refreshes what it changes; an
// activation also changes the cities (their active feed).
import type { GatewayApi } from '@heatmap/contracts';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { request } from '../../shared/api/client.ts';
import { ME } from '../../shared/api/queryClient.ts';
import type { City } from '../../models/types.ts';
import { citiesKey } from '../cities/index.ts';

type Schemas = GatewayApi.components['schemas'];
export type FeedVersion = Schemas['FeedVersion'];
export type FeedStatus = Schemas['FeedStatus'];
export type ImportAccepted = Schemas['ImportAccepted'];
export type CityCoverage = Schemas['CityCoverage'];

/** Statuses of an import still in progress: the list is polled while one is present. */
export const IN_PROGRESS: readonly FeedStatus[] = ['downloading', 'downloaded', 'staged'];
export const POLL_MS = 3_000;

export interface VersionFilter {
  status: FeedStatus | '';
  source: string;
}

const versionsKey = [ME, 'admin', 'feed-versions'] as const;
const coverageKey = (code: string) => ['coverage', code] as const;

export function useFeedVersions(filter: VersionFilter) {
  return useQuery({
    queryKey: [...versionsKey, filter],
    queryFn: async ({ signal }) =>
      (
        await request<{ items: FeedVersion[] }>('/admin/feed-versions', {
          query: { limit: 100, status: filter.status, source: filter.source },
          signal,
        })
      ).body.items,
    refetchInterval: (query) =>
      (query.state.data ?? []).some((v) => IN_PROGRESS.includes(v.status)) ? POLL_MS : false,
  });
}

export function useCoverage(cities: readonly City[]) {
  return useQueries({
    queries: cities.map((city) => ({
      queryKey: coverageKey(city.code),
      queryFn: async ({ signal }: { signal: AbortSignal }) =>
        (await request<CityCoverage>(`/cities/${city.code}/coverage`, { signal })).body,
      // A city without a timetable answers 404; the table says so.
      meta: { silent: true },
    })),
  });
}

function useRefreshAfterChange() {
  const client = useQueryClient();
  return () => {
    void client.invalidateQueries({ queryKey: versionsKey });
    void client.invalidateQueries({ queryKey: ['coverage'] });
    void client.invalidateQueries({ queryKey: citiesKey });
  };
}

export function useImportFeed() {
  const refresh = useRefreshAfterChange();
  return useMutation({
    mutationFn: async (sourceCode: string) =>
      (
        await request<ImportAccepted>(`/admin/feed-sources/${encodeURIComponent(sourceCode)}/import`, {
          method: 'POST',
        })
      ).body,
    onSuccess: refresh,
  });
}

export function useActivateVersion() {
  const refresh = useRefreshAfterChange();
  return useMutation({
    mutationFn: async (feedVersionId: number) => {
      await request(`/admin/feed-versions/${feedVersionId}/activate`, { method: 'POST' });
    },
    onSuccess: refresh,
  });
}

// ------------------------------------------------------------------ cities (docs/plan.md B.5)

export type AdminCity = Schemas['AdminCity'];
export type BoundaryCandidate = Schemas['BoundaryCandidate'];
export type CreateCityRequest = Schemas['CreateCityRequest'];
export type FeedSource = Schemas['FeedSource'];
export type CarRouting = Schemas['CarRouting'];

const adminCitiesKey = [ME, 'admin', 'cities'] as const;
const carRoutingKey = [ME, 'admin', 'car-routing'] as const;

export function useAdminCities() {
  return useQuery({
    queryKey: adminCitiesKey,
    queryFn: async ({ signal }) => (await request<{ items: AdminCity[] }>('/admin/cities', { signal })).body.items,
  });
}

export function useCarRouting() {
  return useQuery({
    queryKey: carRoutingKey,
    queryFn: async ({ signal }) =>
      (await request<{ items: CarRouting[] }>('/admin/car-routing', { signal })).body.items,
  });
}

/** Boundaries by name (OpenStreetMap); asked for on submit, not while typing (usage policy). */
export function useBoundarySearch() {
  return useMutation({
    mutationFn: async (q: string) =>
      (await request<{ items: BoundaryCandidate[] }>('/admin/boundaries', { query: { q } })).body.items,
  });
}

function useRefreshCities() {
  const client = useQueryClient();
  return () => {
    void client.invalidateQueries({ queryKey: adminCitiesKey });
    void client.invalidateQueries({ queryKey: carRoutingKey });
    void client.invalidateQueries({ queryKey: citiesKey });
  };
}

export function useCreateCity() {
  const refresh = useRefreshCities();
  return useMutation({
    mutationFn: async (city: CreateCityRequest) =>
      (await request<AdminCity>('/admin/cities', { method: 'POST', body: city })).body,
    onSuccess: refresh,
  });
}

export function useUpdateCity() {
  const refresh = useRefreshCities();
  return useMutation({
    mutationFn: async ({ code, change }: { code: string; change: { name?: string; isEnabled?: boolean } }) =>
      (await request<AdminCity>(`/admin/cities/${encodeURIComponent(code)}`, { method: 'PATCH', body: change })).body,
    onSuccess: refresh,
  });
}

export function useAddFeedSource() {
  const refresh = useRefreshCities();
  return useMutation({
    mutationFn: async ({ cityCode, source }: { cityCode: string; source: FeedSource }) =>
      (
        await request<FeedSource>(`/admin/cities/${encodeURIComponent(cityCode)}/feed-sources`, {
          method: 'POST',
          body: source,
        })
      ).body,
    onSuccess: refresh,
  });
}

/** Sets the OSRM server of a city, or (url undefined) goes back to the configured or default one. */
export function useSetCarRouting() {
  const refresh = useRefreshCities();
  return useMutation({
    mutationFn: async ({ cityCode, osrmUrl }: { cityCode: string; osrmUrl: string | undefined }) =>
      (
        await request<CarRouting>(
          `/admin/car-routing/${encodeURIComponent(cityCode)}`,
          osrmUrl === undefined ? { method: 'DELETE' } : { method: 'PUT', body: { osrmUrl } },
        )
      ).body,
    onSuccess: refresh,
  });
}
