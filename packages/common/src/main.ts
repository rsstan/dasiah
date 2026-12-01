// The one start-up sequence of the gateway and every service (their src/main.ts call it):
// configuration -> logger -> the app's own assembly -> listen, with graceful shutdown on SIGTERM.
// Started with `node --import @heatmap/common/otel src/main.ts`, so tracing is set up before
// anything else is imported.
import type { FastifyInstance } from 'fastify';
import type { BaseConfig } from './config.ts';
import { createLogger, type Logger } from './logger.ts';
import { runServer } from './server.ts';

export interface StartOptions<C extends BaseConfig> {
  /** Reads and validates the environment; throws ConfigError on a bad configuration. */
  readonly loadConfig: () => C;
  /** Builds the app: connections, consumers, routes. */
  readonly create: (config: C, logger: Logger) => Promise<{ readonly app: FastifyInstance }>;
}

/** Starts a process; on any start-up failure it says why and exits with 1. */
export async function startService<C extends BaseConfig>({ loadConfig, create }: StartOptions<C>): Promise<void> {
  try {
    const config = loadConfig();
    const logger = createLogger({ service: config.SERVICE_NAME, level: config.LOG_LEVEL });
    const { app } = await create(config, logger).catch((error: unknown) => {
      logger.fatal({ err: error }, 'start-up failed');
      throw error;
    });
    await runServer(app, { host: config.HOST, port: config.PORT, shutdownTimeoutMs: config.SHUTDOWN_TIMEOUT_MS });
  } catch (error) {
    // Before the logger exists (bad configuration) this is the only way to say why.
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
