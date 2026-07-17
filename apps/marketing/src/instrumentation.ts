import { validateMarketingProductionConfig } from './lib/production-config';

export function register(): void {
  validateMarketingProductionConfig(process.env);
}
