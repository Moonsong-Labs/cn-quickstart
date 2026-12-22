import { serve } from 'srvx';
import { createApplication } from './bootstrap.ts';
import { withRequestLog } from './http/plugins/logging.ts';
import { createLogger } from './logging/logger.ts';
import { propagateTrace } from './logging/propagate.ts';

const log = createLogger('server');

/** Marks configuration, authentication, or listener startup failures as unsuccessful exits. */
const STARTUP_FAILURE_EXIT_CODE = 1;

/** Allows 30 seconds for configuration, authentication, and listener startup together. */
const BACKEND_STARTUP_TIMEOUT_MS = 30_000;

/** Lets in-flight requests finish on shutdown, well inside the 10 second `docker stop` timeout. */
const SHUTDOWN_GRACE_MS = 5_000;

/** Authenticates against the Ledger before listening and registers orderly shutdown handlers. */
async function main() {
  propagateTrace();
  const { app, config, pqs } = await createApplication();
  // srvx directly, not `app.listen`, so a listen error such as EADDRINUSE rejects `ready()`.
  // The hostname keeps srvx from reading `HOST`. `shutdown` alone handles the signals.
  const server = serve({
    fetch: withRequestLog((request) => app.fetch(request)),
    hostname: '0.0.0.0',
    port: config.port,
    // Without a limit, Node reads a body of any size into memory, before the auth hooks run.
    maxRequestBodySize: 1024 * 1024,
    silent: true,
    gracefulShutdown: false,
  });
  try {
    await server.ready();
  } catch (error) {
    await pqs.end();
    throw error;
  }
  let stopping = false;
  async function shutdown(signal: 'SIGTERM' | 'SIGINT') {
    if (stopping) return;
    stopping = true;
    log.info(`Received ${signal}, shutting down`);
    let exitCode = 0;
    try {
      // Node's close() waits even for a connection that never sent a request.
      const forceClose = setTimeout(() => void server.close(true), SHUTDOWN_GRACE_MS);
      try {
        await server.close();
      } finally {
        clearTimeout(forceClose);
        await pqs.end();
      }
    } catch {
      log.error('Backend shutdown failed');
      exitCode = 1;
    }
    process.exit(exitCode);
  }

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });

  log.info(`Backend listening on port ${config.port}`);
}

/** Forces exit on stalled startup so pending SDK connections cannot keep the process alive. */
const startupTimer = setTimeout(() => {
  log.error('Backend startup timed out');
  process.exit(STARTUP_FAILURE_EXIT_CODE);
}, BACKEND_STARTUP_TIMEOUT_MS);

try {
  await main();
} catch (error) {
  // SDK causes may include request credentials; only report the startup message.
  log.error(error instanceof Error ? error.message : 'Backend startup failed');
  process.exitCode = STARTUP_FAILURE_EXIT_CODE;
} finally {
  clearTimeout(startupTimer);
}
