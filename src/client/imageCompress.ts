export const MAX_UPLOAD_BYTES = 512 * 1024;

/**
 * 画像をブラウザ側で縮小し、サーバー上限の 512KB に収まるまで画質と寸法を下げる。
 * WebP を書き出せないブラウザでは PNG が返るため、その場合は寸法だけで調整される。
 */
export async function compressImage(file: File, maxWidth: number, maxHeight: number): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  try {
    let scale = Math.min(1, maxWidth / bitmap.width, maxHeight / bitmap.height);
    for (let attempt = 0; attempt < 8; attempt++) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("画像を処理できませんでした。");
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const quality = attempt === 0 ? 0.82 : 0.7;
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", quality));
      if (!blob) throw new Error("画像の圧縮に失敗しました。");
      if (blob.size <= MAX_UPLOAD_BYTES) return blob;
      if (attempt > 0) scale *= 0.8;
    }
    throw new Error("画像を512KB以下に圧縮できませんでした。");
  } finally {
    bitmap.close();
  }
}
