// Roles of an account, as the access token (`role` claim), the identity API and the gateway's
// route table name them. The one place that spells them out; everything else uses these constants.

export const ROLE = { user: 'user', admin: 'admin' } as const;

export type Role = (typeof ROLE)[keyof typeof ROLE];

export const ROLES: readonly Role[] = Object.values(ROLE);

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

/** Whether a caller with this role may use administrator routes. */
export function isAdmin(role: string | undefined): boolean {
  return role === ROLE.admin;
}
