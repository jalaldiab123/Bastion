export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { getWebRuntime } = await import('./server/runtime');
    const { webLifecycle } = await import('./server/lifecycle');
    const runtime = getWebRuntime();
    if (runtime.config.humanAuthenticationMode === 'password') {
      const { validateConfiguredMfaKeyIds } = await import('@bastion/db');
      await validateConfiguredMfaKeyIds(
        runtime.database,
        new Set(runtime.humanAuth.mfaEncryptionKeys.keys()),
      );
    }
    let shuttingDown = false;
    const withinDeadline = async (operation: Promise<void>): Promise<void> => {
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          operation,
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
              () => reject(new Error('web shutdown deadline exceeded')),
              runtime.config.shutdownGracePeriodMs,
            );
          }),
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    };
    const shutdown = async (): Promise<void> => {
      if (shuttingDown) return;
      shuttingDown = true;
      webLifecycle.beginShutdown();
      runtime.logger.info('web shutdown started');
      try {
        await withinDeadline(
          (async () => {
            await new Promise((resolve) =>
              setTimeout(
                resolve,
                Math.min(1_000, Math.floor(runtime.config.shutdownGracePeriodMs / 2)),
              ),
            );
            await runtime.database.close();
          })(),
        );
        runtime.logger.info('web database pool closed');
      } catch {
        runtime.logger.fatal('web shutdown deadline exceeded');
        process.exit(1);
      }
    };
    process.once('SIGINT', () => void shutdown().catch(() => (process.exitCode = 1)));
    process.once('SIGTERM', () => void shutdown().catch(() => (process.exitCode = 1)));
  }
}
