'use strict';

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_DIMENSION = 4096;
const MAX_BASE64_LENGTH = Math.ceil(MAX_BYTES / 3) * 4 + 64;

const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');

function assertDimensions(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) ||
      width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION) {
    throw new Error('INVALID_IMAGE');
  }
}

function parsePng(bytes) {
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('INVALID_IMAGE');
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  assertDimensions(width, height);
  return { mimeType: 'image/png', width, height };
}

function parseGif(bytes) {
  if (bytes.length < 14) return null;
  const header = bytes.toString('ascii', 0, 6);
  if (header !== 'GIF87a' && header !== 'GIF89a') return null;
  const width = bytes.readUInt16LE(6);
  const height = bytes.readUInt16LE(8);
  assertDimensions(width, height);
  return { mimeType: 'image/gif', width, height };
}

function parseWebp(bytes) {
  if (bytes.length < 30) return null;
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') {
    return null;
  }
  const chunkType = bytes.toString('ascii', 12, 16);
  let width = 0;
  let height = 0;
  if (chunkType === 'VP8X') {
    if (bytes.length < 30) throw new Error('INVALID_IMAGE');
    width = 1 + bytes.readUIntLE(24, 3);
    height = 1 + bytes.readUIntLE(27, 3);
  } else if (chunkType === 'VP8 ') {
    if (bytes.length < 30 || bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) {
      throw new Error('INVALID_IMAGE');
    }
    width = bytes.readUInt16LE(26) & 0x3fff;
    height = bytes.readUInt16LE(28) & 0x3fff;
  } else if (chunkType === 'VP8L') {
    if (bytes.length < 25 || bytes[20] !== 0x2f) throw new Error('INVALID_IMAGE');
    const bits = bytes.readUInt32LE(21);
    width = (bits & 0x3fff) + 1;
    height = ((bits >>> 14) & 0x3fff) + 1;
  } else {
    throw new Error('INVALID_IMAGE');
  }
  assertDimensions(width, height);
  return { mimeType: 'image/webp', width, height };
}

function parseJpeg(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
    return null;
  }
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) throw new Error('INVALID_IMAGE');
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.length) break;
    const marker = bytes[offset];
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) throw new Error('INVALID_IMAGE');
    const segmentLength = bytes.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > bytes.length) {
      throw new Error('INVALID_IMAGE');
    }
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (segmentLength < 7) throw new Error('INVALID_IMAGE');
      const height = bytes.readUInt16BE(offset + 3);
      const width = bytes.readUInt16BE(offset + 5);
      assertDimensions(width, height);
      return { mimeType: 'image/jpeg', width, height };
    }
    offset += segmentLength;
  }
  throw new Error('INVALID_IMAGE');
}

function decodeBase64Input(value) {
  if (Buffer.isBuffer(value)) {
    if (!value.length) throw new Error('INVALID_IMAGE');
    if (value.length > MAX_BYTES) throw new Error('IMAGE_TOO_LARGE');
    return value;
  }
  if (typeof value !== 'string' || !value.length) throw new Error('INVALID_IMAGE');
  let raw = value.trim();
  const dataUrlMatch = /^data:image\/(jpeg|jpg|png|webp|gif);base64,([A-Za-z0-9+/=]+)$/i.exec(raw);
  if (dataUrlMatch) {
    raw = dataUrlMatch[2];
  } else if (raw.startsWith('data:')) {
    throw new Error('INVALID_IMAGE');
  }
  if (raw.length > MAX_BASE64_LENGTH) throw new Error('IMAGE_TOO_LARGE');
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(raw)) {
    throw new Error('INVALID_IMAGE');
  }
  const bytes = Buffer.from(raw, 'base64');
  if (!bytes.length) throw new Error('INVALID_IMAGE');
  if (bytes.length > MAX_BYTES) throw new Error('IMAGE_TOO_LARGE');
  return bytes;
}

function normalizeCommentImage(value) {
  const bytes = decodeBase64Input(value);
  const info = parsePng(bytes) || parseJpeg(bytes) || parseWebp(bytes) || parseGif(bytes);
  if (!info) throw new Error('INVALID_IMAGE');
  return { bytes, mimeType: info.mimeType, width: info.width, height: info.height };
}

module.exports = { normalizeCommentImage, MAX_BYTES, MAX_DIMENSION };
