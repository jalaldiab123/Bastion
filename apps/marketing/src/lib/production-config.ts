const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function safeOrigin(name: string, value: string | undefined, production: boolean): string {
  try {
    const url = new URL(value ?? '');
    const hostname = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
    const ipLiteral = hostname.includes(':') || /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(hostname);
    if (
      url.username !== '' ||
      url.password !== '' ||
      url.pathname !== '/' ||
      url.search !== '' ||
      url.hash !== '' ||
      (production &&
        (url.protocol !== 'https:' ||
          LOCAL_HOSTS.has(url.hostname) ||
          hostname.endsWith('.localhost') ||
          ipLiteral))
    ) {
      throw new Error('invalid origin');
    }
    return url.origin;
  } catch {
    throw new Error(`Invalid configuration for: ${name}`);
  }
}

export function validateMarketingProductionConfig(environment: NodeJS.ProcessEnv): Readonly<{
  appOrigin: string;
  marketingOrigin: string;
}> {
  const production = environment.NODE_ENV === 'production';
  const appOrigin = safeOrigin(
    'NEXT_PUBLIC_BASTION_APP_URL',
    environment.NEXT_PUBLIC_BASTION_APP_URL,
    production,
  );
  const marketingOrigin = safeOrigin(
    'MARKETING_ORIGIN',
    environment.MARKETING_ORIGIN ?? (production ? undefined : 'http://localhost:3002'),
    production,
  );
  if (appOrigin === marketingOrigin) {
    throw new Error('Invalid configuration for: MARKETING_ORIGIN, NEXT_PUBLIC_BASTION_APP_URL');
  }
  return Object.freeze({ appOrigin, marketingOrigin });
}
