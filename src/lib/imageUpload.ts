const MAX_PERSISTENT_DATA_URL_CHARS = 260_000;

export async function prepareUploadImageDataUrl(file: File): Promise<string> {
  const lowerName = file.name.toLowerCase();
  const isGif = file.type === 'image/gif' || lowerName.endsWith('.gif');
  if (isGif) {
    const rawGif = await readFileAsDataUrl(file, 'image/gif');
    if (rawGif.length <= MAX_PERSISTENT_DATA_URL_CHARS) {
      return rawGif;
    }
  }

  try {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await loadImage(objectUrl);
      const isPngOrWebp =
        file.type === 'image/png' ||
        file.type === 'image/webp' ||
        /\.(png|webp)$/i.test(lowerName);

      const dimCandidates = [900, 760, 620];
      const qualityCandidates = [0.84, 0.72, 0.6];

      for (const maxDim of dimCandidates) {
        const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        const width = Math.max(1, Math.round((img.naturalWidth || maxDim) * scale));
        const height = Math.max(1, Math.round((img.naturalHeight || maxDim) * scale));

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          return readFileAsDataUrl(file, inferMimeType(file));
        }

        if (isPngOrWebp) {
          ctx.clearRect(0, 0, width, height);
          ctx.drawImage(img, 0, 0, width, height);
          for (const q of qualityCandidates) {
            const webpUrl = canvas.toDataURL('image/webp', q);
            if (
              webpUrl.startsWith('data:image/webp;base64,') &&
              webpUrl.length <= MAX_PERSISTENT_DATA_URL_CHARS
            ) {
              return webpUrl;
            }
          }
        }

        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        for (const q of qualityCandidates) {
          const jpegUrl = canvas.toDataURL('image/jpeg', q);
          if (
            jpegUrl.startsWith('data:image/jpeg;base64,') &&
            jpegUrl.length <= MAX_PERSISTENT_DATA_URL_CHARS
          ) {
            return jpegUrl;
          }
        }
      }

      // Final ultra-compact fallback at 520px JPEG so upload never exceeds persistent cloud limits
      const finalScale = Math.min(1, 520 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
      const finalW = Math.max(1, Math.round((img.naturalWidth || 520) * finalScale));
      const finalH = Math.max(1, Math.round((img.naturalHeight || 520) * finalScale));
      const finalCanvas = document.createElement('canvas');
      finalCanvas.width = finalW;
      finalCanvas.height = finalH;
      const finalCtx = finalCanvas.getContext('2d');
      if (finalCtx) {
        finalCtx.fillStyle = '#FFFFFF';
        finalCtx.fillRect(0, 0, finalW, finalH);
        finalCtx.drawImage(img, 0, 0, finalW, finalH);
        const fallbackJpeg = finalCanvas.toDataURL('image/jpeg', 0.58);
        if (fallbackJpeg.startsWith('data:image/jpeg;base64,')) {
          return fallbackJpeg;
        }
      }
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } catch {
    // Fallback to raw FileReader output
  }

  return readFileAsDataUrl(file, inferMimeType(file));
}

function inferMimeType(file: File): string {
  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith('.png') || file.type === 'image/png') return 'image/png';
  if (lowerName.endsWith('.webp') || file.type === 'image/webp') return 'image/webp';
  if (lowerName.endsWith('.gif') || file.type === 'image/gif') return 'image/gif';
  return 'image/jpeg';
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Unable to decode image'));
    img.src = src;
  });
}

function readFileAsDataUrl(file: File, fallbackMime: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Unable to read the selected image file.'));
    reader.onload = () => {
      let dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl) {
        reject(new Error('Empty image data.'));
        return;
      }
      if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(dataUrl)) {
        const base64Part = dataUrl.split(',')[1] || '';
        if (base64Part) {
          dataUrl = `data:${fallbackMime};base64,${base64Part}`;
        }
      }
      resolve(dataUrl);
    };
    reader.readAsDataURL(file);
  });
}
