// Drizzle description of schema `identity`. The SQL migrations (services/identity/migrations) own
// the structure; this file mirrors it for typed queries and is checked against the database by
// tests/cross-service/src/drizzle-schema.itest.ts.
import { bytea, citext, inet } from '@heatmap/common';
import { sql } from 'drizzle-orm';
import { bigint, customType, pgSchema, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/** PostgreSQL `name` (a role name, as session_user returns it). */
const roleName = customType<{ data: string }>({ dataType: () => 'name' });

export const identity = pgSchema('identity');

const at = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const roles = identity.table('roles', {
  roleId: smallint('role_id').primaryKey(),
  code: text('code').notNull(),
  name: text('name').notNull(),
});

export const auditEventTypes = identity.table('audit_event_types', {
  eventTypeId: smallint('event_type_id').primaryKey(),
  code: text('code').notNull(),
  description: text('description').notNull(),
});

export const users = identity.table('users', {
  userId: uuid('user_id').primaryKey().defaultRandom(),
  email: citext('email').notNull(),
  passwordHash: text('password_hash').notNull(),
  displayName: text('display_name'),
  roleId: smallint('role_id').notNull().default(1),
  locale: text('locale').notNull().default('en'),
  emailVerifiedAt: at('email_verified_at'),
  createdAt: at('created_at').notNull().defaultNow(),
  updatedAt: at('updated_at').notNull().defaultNow(),
  deletedAt: at('deleted_at'),
});

export const refreshTokens = identity.table('refresh_tokens', {
  tokenId: uuid('token_id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull(),
  tokenHash: bytea('token_hash').notNull(),
  issuedAt: at('issued_at').notNull().defaultNow(),
  expiresAt: at('expires_at').notNull(),
  revokedAt: at('revoked_at'),
  replacedBy: uuid('replaced_by'),
  userAgent: text('user_agent'),
  ip: inet('ip'),
});

export const auditLog = identity.table('audit_log', {
  auditId: bigint('audit_id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  userId: uuid('user_id'),
  eventTypeId: smallint('event_type_id').notNull(),
  occurredAt: at('occurred_at').notNull().defaultNow(),
  ip: inet('ip'),
  dbActor: roleName('db_actor')
    .notNull()
    .default(sql`session_user`),
});

/** Every table of the schema, for the consistency test. */
export const TABLES = { roles, auditEventTypes, users, refreshTokens, auditLog };

export type AuditCode =
  'login_succeeded' | 'login_failed' | 'login_locked' | 'refresh_token_reused' | 'refresh_token_grace';
