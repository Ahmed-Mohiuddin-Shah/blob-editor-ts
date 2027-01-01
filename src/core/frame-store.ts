/**
 * Encode frames kept on disk instead of in memory (Node only). A 20 s video has
 * about 500 frames of 4 MB each, so an encode must never hold them all.
 */

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { deflate, inflate } from "node:zlib";
import type { FrameSource, RgbaFrame } from "./gif-encode.js";

const deflateAsync = promisify(deflate);
const inflateAsync = promisify(inflate);

export class FrameStore implements FrameSource {
  count = 0;
  private width = 0;
  private height = 0;

  constructor(
    private readonly dir: string,
    private readonly name: string,
  ) {}

  private path(i: number): string {
    return join(this.dir, `${this.name}_${i}.rgba.z`);
  }

  /** Lossless. All frames must be the same size. */
  async add(frame: RgbaFrame): Promise<void> {
    this.width = frame.width;
    this.height = frame.height;
    await writeFile(this.path(this.count), await deflateAsync(frame.data, { level: 1 }));
    this.count++;
  }

  async get(i: number): Promise<RgbaFrame> {
    const size = this.width * this.height * 4;
    const raw = await inflateAsync(await readFile(this.path(i)), { chunkSize: Math.max(64, size) });
    // gifenc reads `data.buffer` from the start, so the frame must own its whole buffer.
    const owned = raw.byteOffset === 0 && raw.buffer.byteLength === raw.byteLength;
    const data = owned ? new Uint8Array(raw.buffer as ArrayBuffer) : Uint8Array.from(raw);
    return { data, width: this.width, height: this.height };
  }
}
