// identity service entry point (the start-up sequence is in @heatmap/common, startService).
import { startService } from '@heatmap/common';
import { createIdentityService } from './app.ts';
import { loadServiceConfig } from './config.ts';

await startService({ loadConfig: () => loadServiceConfig(), create: createIdentityService });
