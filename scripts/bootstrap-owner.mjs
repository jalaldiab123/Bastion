import process from 'node:process';
import { URL } from 'node:url';

import {
  bootstrapProductionOwner,
  createDatabase,
  revokeUndeliveredInvitation,
} from '../packages/db/dist/index.js';
import {
  parseHumanAuthConfig,
  parseMailConfig,
  parseMigrationDatabaseConfig,
} from '../packages/config/dist/index.js';
import { SmtpMailDelivery } from '../packages/mail/dist/index.js';
import {
  normalizedEmailSchema,
  organizationNameSchema,
  slugSchema,
} from '../packages/shared/dist/index.js';

function argument(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

const email = normalizedEmailSchema.parse(argument('--email'));
const organizationName = organizationNameSchema.parse(argument('--organization'));
const requestedSlug = argument('--slug');
const organizationSlug = slugSchema.parse(
  requestedSlug ??
    organizationName
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, '-')
      .replace(/^-|-$/gu, '')
      .slice(0, 63),
);
const database = createDatabase(parseMigrationDatabaseConfig(process.env));
try {
  const config = parseHumanAuthConfig(process.env);
  if (config.mode !== 'password') throw new Error('Password authentication mode is required');
  const mail = new SmtpMailDelivery(parseMailConfig(process.env));
  const result = await bootstrapProductionOwner(database, {
    displayEmail: email,
    displayName: 'Organization owner',
    invitationTtlSeconds: config.invitationTtlSeconds,
    normalizedEmail: email,
    organizationName,
    organizationSlug,
  });
  try {
    await mail.send({
      actionUrl: `${new URL(process.env.WEB_ORIGIN).origin}/invitations/accept#${result.invitation.rawToken}`,
      kind: 'bootstrap_invitation',
      organizationName,
      recipient: email,
    });
  } catch (error) {
    await revokeUndeliveredInvitation(database, result.organizationId, result.invitation.id);
    throw error;
  }
  process.stdout.write('Bootstrap invitation sent. No token or secret was printed.\n');
} catch {
  process.stderr.write('Owner bootstrap failed safely.\n');
  process.exitCode = 1;
} finally {
  await database.close();
}
