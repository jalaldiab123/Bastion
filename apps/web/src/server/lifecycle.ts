export type WebLifecycle = Readonly<{
  beginShutdown: () => boolean;
  isReady: () => boolean;
}>;

let acceptingTraffic = true;

export const webLifecycle: WebLifecycle = Object.freeze({
  beginShutdown: () => {
    if (!acceptingTraffic) return false;
    acceptingTraffic = false;
    return true;
  },
  isReady: () => acceptingTraffic,
});
