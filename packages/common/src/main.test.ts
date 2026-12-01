import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BaseConfig } from './config.ts';
import { ConfigError } from './errors.ts';
import { startService } from './main.ts';

const CONFIG: BaseConfig = {
  SERVICE_NAME: 'probe',
  PORT: 1,
  HOST: '127.0.0.1',
  LOG_LEVEL: 'silent',
  SHUTDOWN_TIMEOUT_MS: 10,
};

/** process.exit that does not end the test run. */
function stubExit() {
  return vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
}

afterEach(() => vi.restoreAllMocks());

describe('startService', () => {
  it('says why and exits with 1 when the configuration is wrong, before anything is built', async () => {
    const exit = stubExit();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const create = vi.fn();
    await startService({
      loadConfig: () => {
        throw new ConfigError(['PORT: missing']);
      },
      create,
    });
    expect(create).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith('Invalid configuration:\n  - PORT: missing');
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('exits with 1 when the app cannot be assembled (database or broker down)', async () => {
    const exit = stubExit();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const create = vi.fn().mockRejectedValue(new Error('database unreachable'));
    await startService({ loadConfig: () => CONFIG, create });
    expect(create).toHaveBeenCalledWith(CONFIG, expect.anything());
    expect(exit).toHaveBeenCalledWith(1);
  });
});
