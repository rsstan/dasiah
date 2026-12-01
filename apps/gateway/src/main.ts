// Gateway entry point (the start-up sequence is in @heatmap/common, startService).
import { startService } from '@heatmap/common';
import { createGateway } from './app.ts';
import { loadGatewayConfig } from './config.ts';

await startService({ loadConfig: () => loadGatewayConfig(), create: createGateway });
