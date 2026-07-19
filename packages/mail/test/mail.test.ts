import { describe, expect, it } from 'vitest';

import { CapturingMailDelivery, renderHumanMail } from '../src/index.js';

describe('human authentication mail', () => {
  it('renders typed messages and escapes customer-controlled organization names', () => {
    const rendered = renderHumanMail({
      actionUrl: 'https://app.example.test/reset-password#synthetic-token',
      kind: 'password_reset',
      organizationName: '<script>alert(1)</script>',
      recipient: 'user@example.test',
    });
    expect(rendered.html).toContain('&lt;script&gt;');
    expect(rendered.html).not.toContain('<script>');
    expect(rendered.subject).toBe('Reset your Bastion password');
  });

  it('provides a fake transport without logging or sending externally', async () => {
    const transport = new CapturingMailDelivery();
    await transport.send({ kind: 'mfa_enabled', recipient: 'user@example.test' });
    expect(transport.messages).toEqual([{ kind: 'mfa_enabled', recipient: 'user@example.test' }]);
  });
});
