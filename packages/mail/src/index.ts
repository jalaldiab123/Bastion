import nodemailer, { type Transporter } from 'nodemailer';
import { readFileSync } from 'node:fs';

import type { MailConfig } from '@bastion/config';

export const HUMAN_MAIL_KINDS = [
  'bootstrap_invitation',
  'organization_invitation',
  'email_verification',
  'password_reset',
  'password_changed',
  'mfa_enabled',
  'mfa_disabled',
  'recovery_codes_regenerated',
  'recovery_code_used',
  'session_revoked',
] as const;

export type HumanMailKind = (typeof HUMAN_MAIL_KINDS)[number];
export type HumanMailMessage = Readonly<{
  actionUrl?: string;
  kind: HumanMailKind;
  organizationName?: string;
  recipient: string;
}>;

export interface MailDelivery {
  send(message: HumanMailMessage): Promise<void>;
}

const SUBJECTS = Object.freeze({
  bootstrap_invitation: 'Complete your Bastion owner account',
  email_verification: 'Verify your Bastion email',
  mfa_disabled: 'Bastion MFA was disabled',
  mfa_enabled: 'Bastion MFA was enabled',
  organization_invitation: 'You were invited to Bastion',
  password_changed: 'Your Bastion password was changed',
  password_reset: 'Reset your Bastion password',
  recovery_codes_regenerated: 'Your Bastion recovery codes were regenerated',
  recovery_code_used: 'A Bastion recovery code was used',
  session_revoked: 'A Bastion session was revoked',
} satisfies Readonly<Record<HumanMailKind, string>>);

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function renderHumanMail(message: HumanMailMessage): Readonly<{
  html: string;
  subject: string;
  text: string;
}> {
  const organization = message.organizationName ? ` for ${message.organizationName}` : '';
  const action = message.actionUrl
    ? `\n\nContinue securely: ${message.actionUrl}\n\nThis link is sensitive and expires.`
    : '';
  const text = `${SUBJECTS[message.kind]}${organization}.${action}\n\nBastion governs activity routed or reported through its layer. If you did not expect this message, contact your organization administrator.`;
  const html = `<p>${escapeHtml(SUBJECTS[message.kind])}${escapeHtml(organization)}.</p>${
    message.actionUrl
      ? `<p><a href="${escapeHtml(message.actionUrl)}">Continue securely</a></p><p>This link is sensitive and expires.</p>`
      : ''
  }<p>Bastion governs activity routed or reported through its layer. If you did not expect this message, contact your organization administrator.</p>`;
  return Object.freeze({ html, subject: SUBJECTS[message.kind], text });
}

export class SmtpMailDelivery implements MailDelivery {
  readonly #from: string;
  readonly #transport: Transporter;

  constructor(config: MailConfig) {
    this.#from = config.from;
    this.#transport = nodemailer.createTransport({
      ...(config.username === undefined || config.password === undefined
        ? {}
        : { auth: { pass: config.password, user: config.username } }),
      connectionTimeout: config.connectionTimeoutMs,
      greetingTimeout: config.connectionTimeoutMs,
      host: config.host,
      port: config.port,
      requireTLS: config.tlsMode === 'starttls',
      secure: config.tlsMode === 'implicit',
      socketTimeout: config.sendTimeoutMs,
      tls: {
        ...(config.tlsCaFile === undefined
          ? {}
          : { ca: readFileSync(config.tlsCaFile, { encoding: 'utf8' }) }),
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true,
      },
    });
  }

  async send(message: HumanMailMessage): Promise<void> {
    const rendered = renderHumanMail(message);
    await this.#transport.sendMail({
      from: this.#from,
      html: rendered.html,
      subject: rendered.subject,
      text: rendered.text,
      to: message.recipient,
    });
  }
}

export class CapturingMailDelivery implements MailDelivery {
  readonly messages: HumanMailMessage[] = [];

  async send(message: HumanMailMessage): Promise<void> {
    this.messages.push(Object.freeze({ ...message }));
  }
}
