import { describe, expect, it } from 'vitest';

import * as updateDataControlsRoute from '../src/app/api/control-plane/data-controls/update/route.js';
import * as linkIncidentRoute from '../src/app/api/control-plane/incidents/[incidentId]/link/route.js';
import * as noteIncidentRoute from '../src/app/api/control-plane/incidents/[incidentId]/note/route.js';
import * as severityIncidentRoute from '../src/app/api/control-plane/incidents/[incidentId]/severity/route.js';
import * as statusIncidentRoute from '../src/app/api/control-plane/incidents/[incidentId]/status/route.js';
import * as createIncidentRoute from '../src/app/api/control-plane/incidents/create/route.js';

describe('Phase 8 control-plane route contracts', () => {
  it('exports POST only so state-changing GET requests receive framework 405 responses', () => {
    for (const route of [
      updateDataControlsRoute,
      createIncidentRoute,
      linkIncidentRoute,
      noteIncidentRoute,
      severityIncidentRoute,
      statusIncidentRoute,
    ]) {
      expect(route.POST).toBeTypeOf('function');
      expect('GET' in route).toBe(false);
    }
  });
});
