// EPUB and the bundled font archive use the stored and deflate ZIP methods.
const directoryEnd = 0x06054b50;
const directoryEntry = 0x02014b50;
const localEntry = 0x04034b50;

export class ZipReader {
  constructor(buffer) {
    this.buffer = buffer;
    this.view = new DataView(buffer);
    this.entries = new Map();
    const view = this.view;
    const u16 = offset => view.getUint16(offset, true);
    const u32 = offset => view.getUint32(offset, true);
    let end = view.byteLength - 22;
    const minimum = Math.max(0, end - 65535);
    while (end >= minimum && (u32(end) !== directoryEnd || end + 22 + u16(end + 20) !== view.byteLength)) {
      end--;
    }
    if (end < minimum) throw new Error('ZIP directory not found.');
    const count = u16(end + 10);
    const size = u32(end + 12);
    let offset = u32(end + 16);
    const limit = offset + size;
    this.dataEnd = offset;
    if (u16(end + 4) || u16(end + 6) || u16(end + 8) !== count ||
        count === 65535 || limit > end || count > 20000) {
      throw new Error('Unsupported ZIP directory.');
    }
    const decoder = new TextDecoder();
    for (let i = 0; i < count; i++) {
      if (offset + 46 > limit || u32(offset) !== directoryEntry) throw new Error('Invalid ZIP directory.');
      const nameLength = u16(offset + 28);
      const next = offset + 46 + nameLength + u16(offset + 30) + u16(offset + 32);
      if (next > limit) throw new Error('Invalid ZIP file name.');
      const name = decoder.decode(new Uint8Array(buffer, offset + 46, nameLength));
      this.entries.set(name, {
        flags: u16(offset + 8),
        method: u16(offset + 10),
        size: u32(offset + 24),
        compressedSize: u32(offset + 20),
        offset: u32(offset + 42)
      });
      offset = next;
    }
  }

  async read(name, maximum) {
    const entry = this.entries.get(name);
    if (!entry) return null;
    if (entry.flags & 1) throw new Error('Encrypted ZIP entry.');
    if (entry.size > maximum) throw new Error('ZIP entry is too large.');
    const view = this.view;
    const offset = entry.offset;
    if (offset + 30 > this.dataEnd || view.getUint32(offset, true) !== localEntry) {
      throw new Error('Invalid ZIP file header.');
    }
    const start = offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true);
    if (start + entry.compressedSize > this.dataEnd) throw new Error('Invalid ZIP file size.');
    const bytes = new Uint8Array(this.buffer, start, entry.compressedSize);
    if (entry.method === 0 && bytes.length === entry.size) return bytes;
    if (entry.method !== 8) throw new Error('Unsupported ZIP compression.');
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const result = new Uint8Array(entry.size);
    let written = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (written + value.length > result.length) throw new Error('Invalid ZIP content size.');
        result.set(value, written);
        written += value.length;
      }
    } finally {
      await reader.cancel();
    }
    if (written !== result.length) throw new Error('Invalid ZIP content size.');
    return result;
  }
}
