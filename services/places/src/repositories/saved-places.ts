// Saved places (places.saved_places). Every query is restricted to the caller's user id.
import type { Database, LatLonPoint } from '@heatmap/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { latOf, lonOf, placeKinds, savedPlaces } from './schema.ts';

export type PlaceKind = 'home' | 'work' | 'study' | 'other';

export interface PlaceRecord {
  placeId: string;
  kind: PlaceKind;
  label: string;
  addressText: string;
  cityCode: string;
  lat: number;
  lon: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface PlaceValues {
  kind: PlaceKind;
  label: string;
  addressText: string;
  cityCode: string;
  location: LatLonPoint;
}

function selectPlaces(db: Database) {
  return db
    .select({
      placeId: savedPlaces.placeId,
      kind: sql<PlaceKind>`${placeKinds.code}`,
      label: savedPlaces.label,
      addressText: savedPlaces.addressText,
      cityCode: savedPlaces.cityCode,
      lat: latOf(savedPlaces.geom),
      lon: lonOf(savedPlaces.geom),
      createdAt: savedPlaces.createdAt,
      updatedAt: savedPlaces.updatedAt,
    })
    .from(savedPlaces)
    .innerJoin(placeKinds, eq(placeKinds.kindId, savedPlaces.kindId));
}

const kindId = (db: Database, kind: PlaceKind) =>
  sql<number>`(${db.select({ id: placeKinds.kindId }).from(placeKinds).where(eq(placeKinds.code, kind))})`;

/** Newest first. */
export async function findPlaces(db: Database, userId: string): Promise<PlaceRecord[]> {
  return selectPlaces(db)
    .where(eq(savedPlaces.userId, userId))
    .orderBy(desc(savedPlaces.createdAt), savedPlaces.placeId);
}

export async function findPlace(db: Database, userId: string, placeId: string): Promise<PlaceRecord | undefined> {
  const [place] = await selectPlaces(db).where(and(eq(savedPlaces.userId, userId), eq(savedPlaces.placeId, placeId)));
  return place;
}

export async function insertPlace(db: Database, userId: string, place: PlaceValues): Promise<string> {
  const [row] = await db
    .insert(savedPlaces)
    .values({
      userId,
      kindId: kindId(db, place.kind),
      label: place.label,
      addressText: place.addressText,
      cityCode: place.cityCode,
      geom: place.location,
    })
    .returning({ placeId: savedPlaces.placeId });
  if (row === undefined) {
    throw new Error('the new place was not returned');
  }
  return row.placeId;
}

/** Changes the given fields; false when the user has no such place. */
export async function updatePlace(
  db: Database,
  userId: string,
  placeId: string,
  changes: Partial<PlaceValues>,
): Promise<boolean> {
  const updated = await db
    .update(savedPlaces)
    .set({
      ...(changes.kind === undefined ? {} : { kindId: kindId(db, changes.kind) }),
      ...(changes.label === undefined ? {} : { label: changes.label }),
      ...(changes.addressText === undefined ? {} : { addressText: changes.addressText }),
      ...(changes.cityCode === undefined ? {} : { cityCode: changes.cityCode }),
      ...(changes.location === undefined ? {} : { geom: changes.location }),
    })
    .where(and(eq(savedPlaces.userId, userId), eq(savedPlaces.placeId, placeId)))
    .returning({ placeId: savedPlaces.placeId });
  return updated.length > 0;
}

/** false when the user has no such place. */
export async function deletePlace(db: Database, userId: string, placeId: string): Promise<boolean> {
  const deleted = await db
    .delete(savedPlaces)
    .where(and(eq(savedPlaces.userId, userId), eq(savedPlaces.placeId, placeId)))
    .returning({ placeId: savedPlaces.placeId });
  return deleted.length > 0;
}
