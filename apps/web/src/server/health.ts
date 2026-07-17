export const WEB_SERVICE = 'bastion-web';

export type WebLivenessResponse = Readonly<{
  service: typeof WEB_SERVICE;
  status: 'live';
  timestamp: string;
}>;

export type WebReadinessResponse = Readonly<{
  dependencies: Readonly<{ postgres: 'up' | 'down' }>;
  service: typeof WEB_SERVICE;
  status: 'ready' | 'not_ready';
  timestamp: string;
}>;

export function createWebLivenessResponse(now: Date = new Date()): WebLivenessResponse {
  return Object.freeze({ service: WEB_SERVICE, status: 'live', timestamp: now.toISOString() });
}

export async function createWebReadinessResponse(
  checkDatabase: () => Promise<void>,
  now: Date = new Date(),
  isAcceptingTraffic: () => boolean = () => true,
): Promise<WebReadinessResponse> {
  try {
    if (!isAcceptingTraffic()) throw new Error('service is shutting down');
    await checkDatabase();
    return Object.freeze({
      dependencies: Object.freeze({ postgres: 'up' }),
      service: WEB_SERVICE,
      status: 'ready',
      timestamp: now.toISOString(),
    });
  } catch {
    return Object.freeze({
      dependencies: Object.freeze({ postgres: 'down' }),
      service: WEB_SERVICE,
      status: 'not_ready',
      timestamp: now.toISOString(),
    });
  }
}
