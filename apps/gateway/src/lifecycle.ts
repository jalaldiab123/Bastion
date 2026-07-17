export type ServiceLifecycle = Readonly<{
  beginShutdown: () => boolean;
  isReady: () => boolean;
}>;

export function createServiceLifecycle(): ServiceLifecycle {
  let acceptingTraffic = true;
  return Object.freeze({
    beginShutdown: () => {
      if (!acceptingTraffic) return false;
      acceptingTraffic = false;
      return true;
    },
    isReady: () => acceptingTraffic,
  });
}
