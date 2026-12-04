// The S3 driver against a real S3 API (Adobe S3Mock in a container): what transit-data does with
// its storage (archives as files, artifacts as buffers), missing objects, invalid keys, wrong keys.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startS3, type TestS3 } from '@heatmap/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { S3Storage } from './storage.ts';

let s3: TestS3;
let storage: S3Storage;
let endpoint: string;
let dir: string;

beforeAll(async () => {
  s3 = await startS3(['dasiah']);
  endpoint = s3.endpoint;
  storage = new S3Storage({
    endpoint,
    region: 'nbg1',
    bucket: 'dasiah',
    accessKeyId: 'test',
    secretAccessKey: 'test',
    forcePathStyle: true,
  });
  dir = await mkdtemp(join(tmpdir(), 's3-'));
}, 180_000);

afterAll(async () => {
  storage?.destroy();
  await s3?.stop();
  await rm(dir, { recursive: true, force: true });
});

describe('S3 storage', () => {
  it('reaches the bucket', async () => {
    await expect(storage.check()).resolves.toBeUndefined();
  });

  it('stores a file (a GTFS archive) and a buffer (an artifact) and reads them back', async () => {
    const file = join(dir, 'feed.zip');
    const archive = Buffer.alloc(3 * 1024 * 1024, 7); // a few MB, streamed from disk
    await writeFile(file, archive);
    await storage.putFile('raw/waw_ztm/abc.zip', file);
    expect((await storage.getBuffer('raw/waw_ztm/abc.zip'))?.equals(archive)).toBe(true);

    await storage.putBuffer('artifacts/1/timetable-2026-12-02.json.gz', Buffer.from('gz'));
    expect((await storage.getBuffer('artifacts/1/timetable-2026-12-02.json.gz'))?.toString()).toBe('gz');
    expect(await storage.exists('artifacts/1/timetable-2026-12-02.json.gz')).toBe(true);
  });

  it('overwrites an object as a whole', async () => {
    await storage.putBuffer('artifacts/1/x.etag', Buffer.from('"one"'));
    await storage.putBuffer('artifacts/1/x.etag', Buffer.from('"two"'));
    expect((await storage.getBuffer('artifacts/1/x.etag'))?.toString()).toBe('"two"');
  });

  it('answers undefined and false for an object that is not there', async () => {
    expect(await storage.getBuffer('artifacts/9/none.json.gz')).toBeUndefined();
    expect(await storage.exists('artifacts/9/none.json.gz')).toBe(false);
  });

  it('refuses keys that could leave the prefix and a bucket that does not exist', async () => {
    await expect(storage.putBuffer('../escape', Buffer.from('x'))).rejects.toThrow(/invalid storage key/);
    await expect(storage.getBuffer('/abs')).rejects.toThrow(/invalid storage key/);
    const other = new S3Storage({
      endpoint,
      region: 'nbg1',
      bucket: 'no-such-bucket',
      accessKeyId: 'test',
      secretAccessKey: 'test',
      forcePathStyle: true,
    });
    await expect(other.check()).rejects.toThrow();
    other.destroy();
  });
});
