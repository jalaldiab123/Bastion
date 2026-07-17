export const GATEWAY_SERVICE = 'bastion-gateway';

export type DependencyStatus = 'up' | 'down';
export type ReadinessStatus = 'ready' | 'not_ready';

export type LivenessResponse = Readonly<{
  service: typeof GATEWAY_SERVICE;
  status: 'live';
  timestamp: string;
}>;

export type ReadinessResponse = Readonly<{
  dependencies: Readonly<{ postgres: DependencyStatus }>;
  service: typeof GATEWAY_SERVICE;
  status: ReadinessStatus;
  timestamp: string;
}>;

export function createLivenessResponse(now: Date = new Date()): LivenessResponse {
  return Object.freeze({
    service: GATEWAY_SERVICE,
    status: 'live',
    timestamp: now.toISOString(),
  });
}

export async function createReadinessResponse(
  checkDatabase: () => Promise<void>,
  now: Date = new Date(),
  isAcceptingTraffic: () => boolean = () => true,
): Promise<ReadinessResponse> {
  try {
    if (!isAcceptingTraffic()) throw new Error('service is shutting down');
    await checkDatabase();
    return Object.freeze({
      dependencies: Object.freeze({ postgres: 'up' }),
      service: GATEWAY_SERVICE,
      status: 'ready',
      timestamp: now.toISOString(),
    });
  } catch {
    return Object.freeze({
      dependencies: Object.freeze({ postgres: 'down' }),
      service: GATEWAY_SERVICE,
      status: 'not_ready',
      timestamp: now.toISOString(),
    });
  }
}
