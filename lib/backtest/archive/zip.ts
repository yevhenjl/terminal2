import { inflateRawSync } from "node:zlib";

const END_OF_CENTRAL_DIR = 0x06054b50;
const CENTRAL_ENTRY = 0x02014b50;
const LOCAL_ENTRY = 0x04034b50;
const END_SIZE = 22;
const MAX_COMMENT = 0xffff;

/**
 * The only file of a ZIP archive. data.binance.vision packs one CSV per ZIP, so this reads just that: one entry, stored
 * or deflated, no encryption and no ZIP64; anything else throws. Damage is found by the SHA-256 of the whole archive
 * before this is called, so the CRC is not looked at.
 */
export function unzipSingle(zip: Buffer): Buffer {
  const end = findEnd(zip);
  const entries = zip.readUInt16LE(end + 10);
  if (entries !== 1) throw new Error(`the ZIP holds ${entries} files instead of one`);
  const central = zip.readUInt32LE(end + 16);
  if (central + 46 > zip.length || zip.readUInt32LE(central) !== CENTRAL_ENTRY) throw new Error("the ZIP has no central directory");

  const flags = zip.readUInt16LE(central + 8);
  const method = zip.readUInt16LE(central + 10);
  const packedSize = zip.readUInt32LE(central + 20);
  const size = zip.readUInt32LE(central + 24);
  const local = zip.readUInt32LE(central + 42);
  if (flags & 1) throw new Error("the ZIP is encrypted");
  if (local + 30 > zip.length || zip.readUInt32LE(local) !== LOCAL_ENTRY) throw new Error("the ZIP has no local header");

  // the local header has its own name and extra field, of other lengths than in the central directory
  const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
  const packed = zip.subarray(start, start + packedSize);
  const data = method === 0 ? packed : method === 8 ? inflateRawSync(packed) : null;
  if (!data) throw new Error(`unknown ZIP method ${method}`);
  if (data.length !== size) throw new Error(`the ZIP entry has ${data.length} bytes instead of ${size}`);
  return data;
}

/** The end record is the last thing in the file, before a comment of up to 64 KB. */
function findEnd(zip: Buffer): number {
  for (let at = zip.length - END_SIZE; at >= Math.max(0, zip.length - END_SIZE - MAX_COMMENT); at--) {
    if (zip.readUInt32LE(at) === END_OF_CENTRAL_DIR) return at;
  }
  throw new Error("not a ZIP file");
}
