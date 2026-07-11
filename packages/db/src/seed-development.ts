import type { DatabaseRuntime } from './index.js';
import { users } from './schema.js';

export const DEVELOPMENT_USERS = [
  {
    displayName: 'Development Owner',
    id: '10000000-0000-4000-8000-000000000001',
    identitySubject: 'development-owner',
    normalizedEmail: 'owner@bastion.local',
  },
  {
    displayName: 'Development Admin',
    id: '10000000-0000-4000-8000-000000000002',
    identitySubject: 'development-admin',
    normalizedEmail: 'admin@bastion.local',
  },
  {
    displayName: 'Development Security Admin',
    id: '10000000-0000-4000-8000-000000000003',
    identitySubject: 'development-security-admin',
    normalizedEmail: 'security-admin@bastion.local',
  },
  {
    displayName: 'Development Operator',
    id: '10000000-0000-4000-8000-000000000004',
    identitySubject: 'development-operator',
    normalizedEmail: 'operator@bastion.local',
  },
  {
    displayName: 'Development Viewer',
    id: '10000000-0000-4000-8000-000000000005',
    identitySubject: 'development-viewer',
    normalizedEmail: 'viewer@bastion.local',
  },
] as const;

export async function seedDevelopmentUsers(
  database: DatabaseRuntime,
  now: Date = new Date(),
): Promise<number> {
  for (const user of DEVELOPMENT_USERS) {
    await database.db
      .insert(users)
      .values({
        ...user,
        createdAt: now,
        identityProvider: 'development',
        status: 'active',
        updatedAt: now,
      })
      .onConflictDoUpdate({
        set: {
          displayName: user.displayName,
          normalizedEmail: user.normalizedEmail,
          updatedAt: now,
        },
        target: [users.identityProvider, users.identitySubject],
      });
  }
  return DEVELOPMENT_USERS.length;
}
