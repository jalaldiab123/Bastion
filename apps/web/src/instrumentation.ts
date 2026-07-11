export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { getWebRuntime } = await import('./server/runtime');
    getWebRuntime();
  }
}
