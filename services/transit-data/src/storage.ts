// Object storage for raw GTFS archives (raw layer) and built timetable artifacts. Two drivers
// with one interface (STORAGE_DRIVER): `fs` keeps them under STORAGE_PATH (a volume), `s3` in a
// bucket of an S3-compatible object storage (Hetzner Object Storage in production, plan I.3).
import { createReadStream } from 'node:fs';
import { access, copyFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import type { Readable } from 'node:stream';
import { GetObjectCommand, HeadBucketCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

export interface Storage {
  /** Copies a local file to `key`. */
  putFile(key: string, file: string): Promise<void>;
  putBuffer(key: string, data: Buffer): Promise<void>;
  /** undefined when the key does not exist. */
  getBuffer(key: string): Promise<Buffer | undefined>;
  exists(key: string): Promise<boolean>;
}

const KEY = /^[a-z0-9][a-z0-9._/-]*$/;

function checkKey(key: string): string {
  if (!KEY.test(key) || key.includes('..')) {
    throw new Error(`invalid storage key ${key}`);
  }
  return key;
}

export class FsStorage implements Storage {
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  /** The file of an object (this driver only). */
  localPath(key: string): string {
    const path = resolve(this.root, checkKey(key));
    if (!path.startsWith(this.root + sep)) {
      throw new Error(`invalid storage key ${key}`);
    }
    return path;
  }

  async putFile(key: string, file: string): Promise<void> {
    const target = this.localPath(key);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(file, `${target}.part`);
    await rename(`${target}.part`, target); // readers never see a half-written object
  }

  async putBuffer(key: string, data: Buffer): Promise<void> {
    const target = this.localPath(key);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(`${target}.part`, data);
    await rename(`${target}.part`, target);
  }

  async getBuffer(key: string): Promise<Buffer | undefined> {
    try {
      return await readFile(this.localPath(key));
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') {
        return undefined;
      }
      throw error;
    }
  }

  async exists(key: string): Promise<boolean> {
    try {
      await access(this.localPath(key));
      return true;
    } catch {
      return false;
    }
  }

  stream(key: string): Readable {
    return createReadStream(this.localPath(key));
  }
}

export interface S3Options {
  /** e.g. https://nbg1.your-objectstorage.com */
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** https://host/bucket/key instead of https://bucket.host/key (test servers). */
  readonly forcePathStyle?: boolean;
}

/** S3-compatible object storage. Writes are atomic per object (a reader sees all or nothing). */
export class S3Storage implements Storage {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(options: S3Options) {
    this.bucket = options.bucket;
    this.client = new S3Client({
      endpoint: options.endpoint,
      region: options.region,
      credentials: { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey },
      forcePathStyle: options.forcePathStyle ?? false,
      // The SDK's default extra checksums are not understood by every S3-compatible service.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      maxAttempts: 3,
    });
  }

  async putFile(key: string, file: string): Promise<void> {
    const { size } = await stat(file);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: checkKey(key),
        Body: createReadStream(file),
        ContentLength: size,
      }),
    );
  }

  async putBuffer(key: string, data: Buffer): Promise<void> {
    await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: checkKey(key), Body: data }));
  }

  async getBuffer(key: string): Promise<Buffer | undefined> {
    try {
      const object = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: checkKey(key) }));
      return object.Body === undefined ? Buffer.alloc(0) : Buffer.from(await object.Body.transformToByteArray());
    } catch (error) {
      if (notFound(error)) {
        return undefined;
      }
      throw error;
    }
  }

  async exists(key: string): Promise<boolean> {
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: checkKey(key) }));
      return true;
    } catch (error) {
      if (notFound(error)) {
        return false;
      }
      throw error;
    }
  }

  /** Reachable and allowed (for the start-up log). */
  async check(): Promise<void> {
    await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
  }

  destroy(): void {
    this.client.destroy();
  }
}

function notFound(error: unknown): boolean {
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e.name === 'NoSuchKey' || e.name === 'NotFound' || e.$metadata?.httpStatusCode === 404;
}
