import { describe, expect, it } from 'vitest';

import { agentCredentialNoStoreHeaders } from '../src/app/api/control-plane/agent-credentials/issue/route.js';
import * as issueRoute from '../src/app/api/control-plane/agent-credentials/issue/route.js';
import * as revokeRoute from '../src/app/api/control-plane/agent-credentials/revoke/route.js';
import * as createAgentRoute from '../src/app/api/control-plane/agents/create/route.js';
import * as statusAgentRoute from '../src/app/api/control-plane/agents/status/route.js';
import * as updateAgentRoute from '../src/app/api/control-plane/agents/update/route.js';

describe('Phase 3 control-plane HTTP contracts', () => {
  it('marks one-time credential responses as non-cacheable', () => {
    expect(agentCredentialNoStoreHeaders('request-1')).toEqual({
      'cache-control': 'no-store',
      pragma: 'no-cache',
      'referrer-policy': 'no-referrer',
      'x-request-id': 'request-1',
    });
  });

  it('exports POST only for every Phase 3 mutation route', () => {
    for (const route of [
      createAgentRoute,
      statusAgentRoute,
      updateAgentRoute,
      issueRoute,
      revokeRoute,
    ]) {
      expect(route.POST).toBeTypeOf('function');
      expect('GET' in route).toBe(false);
    }
  });
});
