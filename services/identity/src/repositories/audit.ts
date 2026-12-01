// Security audit trail (identity.audit_log, append-only for this service's role). Account changes
// are recorded by the users_audit trigger; sign-in events are recorded here.
import type { Database } from '@heatmap/common';
import { and, count, eq, gt, min, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { auditEventTypes, auditLog, type AuditCode } from './schema.ts';

export async function recordAudit(
  db: Database,
  event: { code: AuditCode; userId: string | null; ip: string | null },
): Promise<void> {
  const eventType = db
    .select({ id: auditEventTypes.eventTypeId })
    .from(auditEventTypes)
    .where(eq(auditEventTypes.code, event.code));
  await db.insert(auditLog).values({ userId: event.userId, eventTypeId: sql`(${eventType})`, ip: event.ip });
}

/**
 * Failed sign-ins of a user within the last `windowS` seconds that happened after the user's
 * last successful sign-in, and the time of the oldest of them.
 */
export async function recentFailures(
  db: Database,
  userId: string,
  windowS: number,
): Promise<{ count: number; oldest: Date | null }> {
  const succeeded = alias(auditLog, 's');
  const succeededType = alias(auditEventTypes, 'st');
  const lastSuccess = db
    .select({ at: sql`coalesce(max(${succeeded.occurredAt}), '-infinity')` })
    .from(succeeded)
    .innerJoin(succeededType, eq(succeededType.eventTypeId, succeeded.eventTypeId))
    .where(and(eq(succeeded.userId, userId), eq(succeededType.code, 'login_succeeded')));
  const [row] = await db
    .select({ count: count(), oldest: min(auditLog.occurredAt) })
    .from(auditLog)
    .innerJoin(auditEventTypes, eq(auditEventTypes.eventTypeId, auditLog.eventTypeId))
    .where(
      and(
        eq(auditLog.userId, userId),
        eq(auditEventTypes.code, 'login_failed'),
        gt(auditLog.occurredAt, sql`now() - make_interval(secs => ${windowS})`),
        gt(auditLog.occurredAt, sql`(${lastSuccess})`),
      ),
    );
  return { count: row?.count ?? 0, oldest: row?.oldest ?? null };
}
