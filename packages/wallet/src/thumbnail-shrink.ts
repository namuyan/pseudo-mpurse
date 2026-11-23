// サムネイルの縮小（ブラウザの標準機能だけ: createImageBitmap・canvas）と、表示用の data URL への変換。
// 取得したままの大きな画像（最大 1260×1800）を保存すると重いので、表示に必要な大きさに縮めて保存する。
// 白地に描く（透過を持つ画像でも、リストの上で見やすいように）。WebP で保存し、書き出せない環境（古い Safari）は JPEG。

import type { Shrunk } from './thumbnails.ts';

/** 縮小後の大きさの上限（モナカードの縦横比 7:10。表示は 48×68 程度で、高密度の画面でも足りる）。 */
export const THUMB_WIDTH = 168;
export const THUMB_HEIGHT = 240;

const toBlob = (canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> =>
  new Promise((resolve) => canvas.toBlob(resolve, type, quality));

export async function shrinkImage(bytes: Uint8Array, size: { type: string; width: number; height: number }): Promise<Shrunk> {
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type: size.type }));
  try {
    const scale = Math.min(1, THUMB_WIDTH / bitmap.width, THUMB_HEIGHT / bitmap.height); // 拡大はしない
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (ctx === null) throw new Error('image: no canvas');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    let blob = await toBlob(canvas, 'image/webp', 0.8);
    if (blob === null || blob.type !== 'image/webp') blob = await toBlob(canvas, 'image/jpeg', 0.82);
    if (blob === null) throw new Error('image: encode failed');
    return { type: blob.type, data: await blob.arrayBuffer() };
  } finally {
    bitmap.close();
  }
}

/** 保存した画像を `<img src>` に使える data URL にする（CSP の `img-src data:` で足りる。object URL を後始末しなくてよい）。 */
export function toDataUrl(record: { type: string; data: ArrayBuffer }): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([record.data], { type: record.type }));
  });
}
