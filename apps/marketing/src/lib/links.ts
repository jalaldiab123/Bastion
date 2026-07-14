const LOCAL_CUSTOMER_APP_URL = 'http://localhost:3000';
const PRODUCTION_CUSTOMER_APP_URL = 'https://app.bastion.ai';

export function customerAppUrl(): string {
  const configured = process.env.NEXT_PUBLIC_BASTION_APP_URL;
  if (configured === LOCAL_CUSTOMER_APP_URL || configured === PRODUCTION_CUSTOMER_APP_URL) {
    return configured;
  }
  return process.env.NODE_ENV === 'production'
    ? PRODUCTION_CUSTOMER_APP_URL
    : LOCAL_CUSTOMER_APP_URL;
}

export function publicDemoEnabled(): boolean {
  return process.env.NODE_ENV !== 'production';
}

export function demoWorkspaceUrl(): string {
  return `${LOCAL_CUSTOMER_APP_URL}/login?demo=1`;
}
