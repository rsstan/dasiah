import { describe, expect, it } from 'vitest';
import { loadServiceConfig } from './config.ts';

describe('transit-data configuration', () => {
  it('stops on missing variables and applies defaults', () => {
    expect(() => loadServiceConfig({})).toThrow(/DATABASE_URL: missing/);
    const config = loadServiceConfig({
      SERVICE_NAME: 'transit-data',
      PORT: '3002',
      DATABASE_URL: 'postgres://svc_transit:x@localhost/heatmap',
      AMQP_URL: 'amqp://u:p@localhost:5672',
    });
    expect(config).toMatchObject({
      STORAGE_DRIVER: 'fs',
      IMPORT_STATEMENT_TIMEOUT_MS: 0,
      MAX_STOPS_OUTSIDE_SHARE: 1,
    });
  });

  it('needs the bucket settings with STORAGE_DRIVER=s3', () => {
    const base = {
      SERVICE_NAME: 'transit-data',
      PORT: '3002',
      DATABASE_URL: 'postgres://svc_transit:x@localhost/heatmap',
      AMQP_URL: 'amqp://u:p@localhost:5672',
    };
    expect(() => loadServiceConfig({ ...base, STORAGE_DRIVER: 's3', S3_ENDPOINT: '' })).toThrow(
      /S3_ENDPOINT: missing \(required with STORAGE_DRIVER=s3\)[\s\S]*S3_SECRET_ACCESS_KEY/,
    );
    const s3 = loadServiceConfig({
      ...base,
      STORAGE_DRIVER: 's3',
      S3_ENDPOINT: 'https://nbg1.your-objectstorage.com',
      S3_BUCKET: 'dasiah',
      S3_ACCESS_KEY_ID: 'key',
      S3_SECRET_ACCESS_KEY: 'secret',
    });
    expect(s3).toMatchObject({ STORAGE_DRIVER: 's3', S3_REGION: 'nbg1', S3_FORCE_PATH_STYLE: false });
    expect(() => loadServiceConfig({ ...base, STORAGE_DRIVER: 'ftp' })).toThrow(/STORAGE_DRIVER/);
  });
});
