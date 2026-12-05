import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

export const MAX_SOURCE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 700 * 1024;
export const MAX_IMAGE_EDGE = 512;
export const DESCRIPTION_LIMIT = 400;
export const imageDigest = bytes => bytesToHex(sha256(bytes));
export const imageExtension = { 'image/webp': 'webp', 'image/png': 'png' };

// The browser exports a fresh, static canvas image. Check its container and
// dimensions again before accepting it from the network.
export function validCoinImage(bytes, type) {
    if (bytes.length < 24 || bytes.length > MAX_IMAGE_BYTES) return false;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const text = offset => String.fromCharCode(...bytes.subarray(offset, offset + 4));
    const validSize = (width, height) => width > 0 && height > 0 && width <= MAX_IMAGE_EDGE && height <= MAX_IMAGE_EDGE;
    if (type === 'image/png') {
        return view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a &&
            view.getUint32(8) === 13 && text(12) === 'IHDR' && validSize(view.getUint32(16), view.getUint32(20));
    }
    if (type !== 'image/webp' || text(0) !== 'RIFF' || text(8) !== 'WEBP' || view.getUint32(4, true) + 8 !== bytes.length) return false;
    const chunk = text(12);
    const size = view.getUint32(16, true);
    if (size + (size & 1) + 20 > bytes.length) return false;
    if (chunk === 'VP8 ' && size >= 10 && bytes[23] === 157 && bytes[24] === 1 && bytes[25] === 42) {
        return validSize(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
    }
    if (chunk === 'VP8L' && size >= 5 && bytes[20] === 47) {
        const bits = view.getUint32(21, true);
        return validSize((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    if (chunk === 'VP8X' && size === 10 && (bytes[20] & 2) === 0) {
        const u24 = offset => bytes[offset] + bytes[offset + 1] * 256 + bytes[offset + 2] * 65536;
        return validSize(u24(24) + 1, u24(27) + 1);
    }
    return false;
}
