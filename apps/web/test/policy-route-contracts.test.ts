import { describe, expect, it } from 'vitest';

import * as createPolicyRoute from '../src/app/api/control-plane/policies/create/route.js';
import * as simulatePolicyRoute from '../src/app/api/control-plane/policies/simulate/route.js';
import * as statusPolicyRoute from '../src/app/api/control-plane/policies/status/route.js';
import * as updatePolicyRoute from '../src/app/api/control-plane/policies/update/route.js';
import * as activateVersionRoute from '../src/app/api/control-plane/policy-versions/activate/route.js';
import * as createDraftRoute from '../src/app/api/control-plane/policy-versions/draft/route.js';
import * as publishVersionRoute from '../src/app/api/control-plane/policy-versions/publish/route.js';
import * as updateDraftRoute from '../src/app/api/control-plane/policy-versions/update/route.js';
import * as approveApprovalRoute from '../src/app/api/control-plane/approvals/[approvalRequestId]/approve/route.js';
import * as rejectApprovalRoute from '../src/app/api/control-plane/approvals/[approvalRequestId]/reject/route.js';

export const PHASE_4_ROUTES = [
  createPolicyRoute,
  updatePolicyRoute,
  statusPolicyRoute,
  simulatePolicyRoute,
  createDraftRoute,
  updateDraftRoute,
  publishVersionRoute,
  activateVersionRoute,
] as const;

export const PHASE_6_ROUTES = [approveApprovalRoute, rejectApprovalRoute] as const;

describe('Phase 4 route method contracts', () => {
  it('exports POST only so Next.js returns 405 for mutation GET requests', () => {
    for (const route of PHASE_4_ROUTES) {
      expect(route.POST).toBeTypeOf('function');
      expect('GET' in route).toBe(false);
    }
  });

  it('exports POST only for approval resolution routes', () => {
    for (const route of PHASE_6_ROUTES) {
      expect(route.POST).toBeTypeOf('function');
      expect('GET' in route).toBe(false);
    }
  });
});
