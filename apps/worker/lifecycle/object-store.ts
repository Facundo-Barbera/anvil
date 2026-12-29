import { createReadStream, createWriteStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  GetObjectCommand,
  paginateListObjectsV2,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";

export interface ObjectStore {
  put(key: string, body: string): Promise<void>;
  putFile(key: string, path: string): Promise<void>;
  get(key: string): Promise<string | null>;
  read(key: string): Promise<string>;
  getFile(key: string, path: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
}

export class S3ObjectStore implements ObjectStore {
  readonly #client: S3Client;
  readonly #bucket: string;

  constructor(client: S3Client, bucket: string) {
    this.#client = client;
    this.#bucket = bucket;
  }

  async put(key: string, body: string) {
    await this.#client.send(
      new PutObjectCommand({ Bucket: this.#bucket, Key: key, Body: body }),
    );
  }

  async putFile(key: string, path: string) {
    const { size } = await stat(path);
    await this.#client.send(
      new PutObjectCommand({
        Bucket: this.#bucket,
        Key: key,
        Body: createReadStream(path),
        ContentLength: size,
      }),
    );
  }

  async get(key: string) {
    return (await this.list(key)).includes(key) ? this.read(key) : null;
  }

  async read(key: string) {
    const { Body } = await this.#client.send(
      new GetObjectCommand({ Bucket: this.#bucket, Key: key }),
    );
    return (await Body?.transformToString()) ?? "";
  }

  async getFile(key: string, path: string) {
    const { Body } = await this.#client.send(
      new GetObjectCommand({ Bucket: this.#bucket, Key: key }),
    );
    if (!Body) throw new Error(`empty object: ${key}`);
    await pipeline(Body as Readable, createWriteStream(path));
  }

  async list(prefix: string) {
    const keys: string[] = [];
    for await (const page of paginateListObjectsV2(
      { client: this.#client },
      { Bucket: this.#bucket, Prefix: prefix },
    )) {
      for (const { Key } of page.Contents ?? []) if (Key) keys.push(Key);
    }
    return keys.sort();
  }
}
