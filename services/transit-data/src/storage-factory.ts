// The storage of the configuration: a directory, or a bucket of an S3-compatible object storage.
import type { Logger } from '@heatmap/common';
import type { Config } from './config.ts';
import { FsStorage, S3Storage, type Storage } from './storage.ts';

export function createStorage(config: Config, logger: Logger): Storage {
  if (config.STORAGE_DRIVER === 'fs') {
    logger.info({ path: config.STORAGE_PATH }, 'storage: directory');
    return new FsStorage(config.STORAGE_PATH);
  }
  // Present: the configuration refuses s3 without them.
  const storage = new S3Storage({
    endpoint: config.S3_ENDPOINT ?? '',
    region: config.S3_REGION,
    bucket: config.S3_BUCKET ?? '',
    accessKeyId: config.S3_ACCESS_KEY_ID ?? '',
    secretAccessKey: config.S3_SECRET_ACCESS_KEY ?? '',
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
  });
  // Said once at start; an import or artifact fails with its own error when the bucket is not there.
  storage
    .check()
    .then(() => logger.info({ bucket: config.S3_BUCKET, endpoint: config.S3_ENDPOINT }, 'storage: bucket reachable'))
    .catch((error: unknown) => logger.error({ err: error, bucket: config.S3_BUCKET }, 'storage: bucket not reachable'));
  return storage;
}
