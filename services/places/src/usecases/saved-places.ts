// Saved places of the signed-in user. Every query is restricted to the caller's user id, so
// another user's place is simply "not found" (its existence is not revealed). The limit of 20
// places is enforced by the trigger saved_places_limit and surfaced as 409.
import { ConflictError, databaseError, NotFoundError } from '@heatmap/common';
import type { AppContext } from '../context.ts';
import * as places from '../repositories/saved-places.ts';
import type { PlaceKind, PlaceRecord } from '../repositories/saved-places.ts';

export type { PlaceKind } from '../repositories/saved-places.ts';

export interface PlaceInput {
  kind?: PlaceKind;
  label?: string;
  addressText?: string;
  cityCode?: string;
  location?: { lat: number; lon: number };
}

export interface SavedPlace {
  placeId: string;
  kind: PlaceKind;
  label: string;
  addressText: string;
  cityCode: string;
  location: { lat: number; lon: number };
  createdAt: string;
  updatedAt: string;
}

const toPlace = (r: PlaceRecord): SavedPlace => ({
  placeId: r.placeId,
  kind: r.kind,
  label: r.label,
  addressText: r.addressText,
  cityCode: r.cityCode,
  location: { lat: r.lat, lon: r.lon },
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

/** Database errors of the business rules -> 409 problems. */
function conflict(error: unknown): never {
  const e = databaseError(error);
  if (e?.code === '23505' && e.constraint === 'saved_places_label_uq') {
    throw new ConflictError('A saved place with this label already exists.', { type: '/problems/duplicate-label' });
  }
  if (e?.code === '23514' && e.message.includes('20 saved places')) {
    throw new ConflictError('At most 20 places can be saved.', { type: '/problems/place-limit' });
  }
  throw error;
}

export async function listPlaces(ctx: AppContext, userId: string): Promise<{ items: SavedPlace[] }> {
  return { items: (await places.findPlaces(ctx.db, userId)).map(toPlace) };
}

async function getPlace(ctx: AppContext, userId: string, placeId: string): Promise<SavedPlace> {
  const place = await places.findPlace(ctx.db, userId, placeId);
  if (place === undefined) {
    throw new NotFoundError('No such place.');
  }
  return toPlace(place);
}

export async function createPlace(ctx: AppContext, userId: string, input: Required<PlaceInput>): Promise<SavedPlace> {
  const id = await places.insertPlace(ctx.db, userId, input).catch(conflict);
  ctx.logger.info({ user_id: userId, place_id: id }, 'place saved');
  return getPlace(ctx, userId, id);
}

export async function updatePlace(
  ctx: AppContext,
  userId: string,
  placeId: string,
  input: PlaceInput,
): Promise<SavedPlace> {
  if (!(await places.updatePlace(ctx.db, userId, placeId, input).catch(conflict))) {
    throw new NotFoundError('No such place.');
  }
  return getPlace(ctx, userId, placeId);
}

export async function deletePlace(ctx: AppContext, userId: string, placeId: string): Promise<void> {
  if (!(await places.deletePlace(ctx.db, userId, placeId))) {
    throw new NotFoundError('No such place.');
  }
}
