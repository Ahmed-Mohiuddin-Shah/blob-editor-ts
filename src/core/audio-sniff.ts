/**
 * Container audio-track sniff for editor UI. Node encode probes with ffmpeg instead.
 * Returns null when the bytes are not a recognized ISO-BMFF or Matroska/WebM file.
 */

const CONTAINER = new Set(["moov", "trak", "mdia", "minf", "stbl"]);

function u32(b: Uint8Array, o: number): number {
  return ((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0;
}

function fourcc(b: Uint8Array, o: number): string {
  return String.fromCharCode(b[o]!, b[o + 1]!, b[o + 2]!, b[o + 3]!);
}

function walkIso(b: Uint8Array, start: number, end: number): boolean {
  let o = start;
  while (o + 8 <= end) {
    let size = u32(b, o);
    const type = fourcc(b, o + 4);
    let hdr = 8;
    if (size === 1) {
      if (o + 16 > end) break;
      const hi = u32(b, o + 8);
      const lo = u32(b, o + 12);
      if (hi > 0x1fffff) break; // ponytail: skip huge boxes rather than 64-bit math
      size = hi * 2 ** 32 + lo;
      hdr = 16;
    } else if (size === 0) {
      size = end - o;
    }
    if (size < hdr || o + size > end) break;
    if (type === "hdlr" && o + hdr + 12 <= o + size) {
      if (fourcc(b, o + hdr + 8) === "soun") return true;
    } else if (CONTAINER.has(type) && walkIso(b, o + hdr, o + size)) {
      return true;
    }
    o += size;
  }
  return false;
}

const WEBM_AUDIO = ["A_OPUS", "A_VORBIS", "A_AAC", "A_MPEG", "A_PCM", "A_FLAC", "A_AC3", "A_EAC3"];

function includesAscii(b: Uint8Array, needle: string, limit: number): boolean {
  const n = needle.length;
  const end = Math.min(b.length, limit) - n;
  outer: for (let i = 0; i <= end; i++) {
    for (let j = 0; j < n; j++) if (b[i + j] !== needle.charCodeAt(j)) continue outer;
    return true;
  }
  return false;
}

function webmHasAudio(b: Uint8Array): boolean {
  return WEBM_AUDIO.some((id) => includesAscii(b, id, 1_000_000));
}

export function sniffHasAudioStream(bytes: Uint8Array): boolean | null {
  if (bytes.length >= 12 && fourcc(bytes, 4) === "ftyp") return walkIso(bytes, 0, bytes.length);
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return webmHasAudio(bytes);
  }
  return null;
}
