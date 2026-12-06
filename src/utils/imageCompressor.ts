/**
 * Compresses an image file or dataURL to a lightweight JPEG (max 600x600, ~30-60KB)
 * so it effortlessly fits within Firestore's 1MB document limit and loads instantly on 3G/4G.
 */
export async function compressImage(fileOrDataUrl: File | string, maxWidth = 600, maxHeight = 600, quality = 0.72): Promise<string> {
  return new Promise((resolve, reject) => {
    let src = '';
    if (typeof fileOrDataUrl === 'string') {
      src = fileOrDataUrl;
      processImageSrc(src);
    } else {
      const reader = new FileReader();
      reader.onload = (e) => {
        src = (e.target?.result as string) || '';
        processImageSrc(src);
      };
      reader.onerror = reject;
      reader.readAsDataURL(fileOrDataUrl);
    }

    function processImageSrc(source: string) {
      if (!source) {
        resolve('');
        return;
      }
      const img = new Image();
      img.onload = () => {
        let width = img.width;
        let height = img.height;

        if (width > height) {
          if (width > maxWidth) {
            height = Math.round((height * maxWidth) / width);
            width = maxWidth;
          }
        } else {
          if (height > maxHeight) {
            width = Math.round((width * maxHeight) / height);
            height = maxHeight;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;

        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(source);
          return;
        }

        // Draw and compress to lightweight JPEG
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);

        const compressedDataUrl = canvas.toDataURL('image/jpeg', quality);
        resolve(compressedDataUrl);
      };
      img.onerror = () => {
        // If it cannot be parsed by Image, return original or empty
        resolve(source);
      };
      img.src = source;
    }
  });
}

/**
 * Center-crops and compresses a user-selected image into a lightweight 256x256 JPEG avatar (~10-40KB)
 * safe for Cloudflare D1/SQLite & Firestore storage (< 90KB max).
 */
export async function compressProfileAvatar(file: File): Promise<string> {
  if (!file || !file.type.startsWith('image/')) {
    throw new Error('Veuillez sélectionner un fichier image valide (JPG, PNG ou WebP).');
  }

  const MAX_INPUT_BYTES = 12 * 1024 * 1024; // 12 MB raw upload guard
  if (file.size > MAX_INPUT_BYTES) {
    throw new Error("L'image est trop volumineuse (max 12 Mo).");
  }

  const dataUrl: string = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => resolve((e.target?.result as string) || '');
    reader.onerror = () => reject(new Error("Impossible de lire l'image sélectionnée."));
    reader.readAsDataURL(file);
  });

  if (!dataUrl) {
    throw new Error("Impossible de charger l'image.");
  }

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const size = 256;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error("Votre navigateur ne supporte pas le traitement d'image."));
          return;
        }

        // Center-crop square from source image
        const minSide = Math.min(img.width, img.height);
        const sx = Math.max(0, Math.floor((img.width - minSide) / 2));
        const sy = Math.max(0, Math.floor((img.height - minSide) / 2));

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, size, size);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

        let quality = 0.80;
        let output = canvas.toDataURL('image/jpeg', quality);
        while (output.length > 90000 && quality > 0.45) {
          quality -= 0.1;
          output = canvas.toDataURL('image/jpeg', quality);
        }

        if (output.length > 110000) {
          reject(new Error("L'image reste trop lourde après compression."));
          return;
        }

        resolve(output);
      } catch {
        reject(new Error("Erreur lors de la compression de l'image."));
      }
    };
    img.onerror = () => reject(new Error("Ce format d'image n'est pas pris en charge."));
    img.src = dataUrl;
  });
}

