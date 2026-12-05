import { imageDigest, MAX_IMAGE_BYTES, MAX_IMAGE_EDGE, MAX_SOURCE_BYTES, validCoinImage } from './coin-media.mjs';

const asDataUrl = blob => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
});

export async function prepareCoinImage(file) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('Choose a PNG, JPEG or WebP image.');
    if (file.size > MAX_SOURCE_BYTES) throw new Error('Choose an image under 5 MB.');
    let bitmap;
    try {
        bitmap = await createImageBitmap(file);
    } catch {
        throw new Error('The image could not be opened.');
    }
    try {
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.87));
        if (!blob || blob.size > MAX_IMAGE_BYTES) throw new Error('Choose a smaller image.');
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (!validCoinImage(bytes, blob.type)) throw new Error('The browser could not prepare the image.');
        const preview = await asDataUrl(blob);
        return { hash: imageDigest(bytes), type: blob.type, data: preview.slice(preview.indexOf(',') + 1), preview };
    } finally {
        bitmap.close();
    }
}
