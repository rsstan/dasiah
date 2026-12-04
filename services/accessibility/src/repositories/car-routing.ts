// OSRM server per city chosen by the admin.
import type { Database } from '@heatmap/common';
import { eq, sql } from 'drizzle-orm';
import { carRouting } from './schema.ts';

/** Address per city set by the admin. */
export async function findCarRouting(db: Database): Promise<Map<string, string>> {
  const rows = await db.select({ cityCode: carRouting.cityCode, osrmUrl: carRouting.osrmUrl }).from(carRouting);
  return new Map(rows.map((r) => [r.cityCode, r.osrmUrl]));
}

export async function saveCarRouting(db: Database, cityCode: string, osrmUrl: string): Promise<void> {
  await db
    .insert(carRouting)
    .values({ cityCode, osrmUrl })
    .onConflictDoUpdate({ target: carRouting.cityCode, set: { osrmUrl, updatedAt: sql`now()` } });
}

export async function deleteCarRouting(db: Database, cityCode: string): Promise<void> {
  await db.delete(carRouting).where(eq(carRouting.cityCode, cityCode));
}
