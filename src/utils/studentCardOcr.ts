export interface StudentCardOcrResult {
  detected: boolean;
  isStudentCard: boolean;
  isUpgcCard?: boolean;
  fullName?: string;
  matricule?: string;
  ufrOrCampus?: string;
  academicYear?: string;
  confidence: number;
  reason?: string;
  error?: string;
}

const UPGC_UFRS = [
  'UFR Sciences Sociales',
  'UFR Sciences Biologiques',
  'UFR Lettres et Arts',
  'Institut Agro-Pastorale',
] as const;

/**
 * Map free-text OCR UFR/Faculty output onto the official CROU UPGC UFR select list
 */
export function matchOfficialUpgcUfr(rawUfr?: string): string | null {
  const s = (rawUfr || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (!s) return null;
  if (s.includes('social') || s.includes('droit') || s.includes('eco') || s.includes('gestion')) {
    return UPGC_UFRS[0];
  }
  if (s.includes('bio') || s.includes('scien') || s.includes('math') || s.includes('info') || s.includes('phys')) {
    return UPGC_UFRS[1];
  }
  if (s.includes('lettre') || s.includes('art') || s.includes('anglais') || s.includes('hist') || s.includes('geo')) {
    return UPGC_UFRS[2];
  }
  if (s.includes('agro') || s.includes('pastor') || s.includes('instit')) {
    return UPGC_UFRS[3];
  }
  return null;
}

async function resizeCardImageForOcr(file: File): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Impossible de lire l’image sélectionnée.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Format image non pris en charge.'));
    image.src = dataUrl;
  });

  const maxSide = 1400;
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
  const targetW = Math.max(1, Math.round(img.width * scale));
  const targetH = Math.max(1, Math.round(img.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return dataUrl;

  ctx.drawImage(img, 0, 0, targetW, targetH);
  return canvas.toDataURL('image/jpeg', 0.86);
}

/**
 * Analyse une photo de carte d'étudiant UPGC via Gemini Vision côté serveur (/api/gemini/scan-student-card)
 */
export async function scanStudentCardWithGemini(file: File): Promise<StudentCardOcrResult> {
  try {
    const compressedDataUrl = await resizeCardImageForOcr(file);
    const response = await fetch('/api/gemini/scan-student-card', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base64Image: compressedDataUrl }),
    });

    const data = await response.json().catch(() => null);
    if (!response.ok || !data) {
      return {
        detected: false,
        isStudentCard: false,
        confidence: 0,
        error: data?.error || 'Impossible de contacter le serveur de lecture OCR.',
      };
    }

    return {
      detected: Boolean(data.detected),
      isStudentCard: Boolean(data.isStudentCard),
      isUpgcCard: Boolean(data.isUpgcCard),
      fullName: String(data.fullName || '').trim(),
      matricule: String(data.matricule || '').trim().toUpperCase(),
      ufrOrCampus: String(data.ufrOrCampus || '').trim(),
      academicYear: String(data.academicYear || '').trim(),
      confidence: Number(data.confidence || 0),
      reason: String(data.reason || '').trim(),
      error: data.error ? String(data.error) : undefined,
    };
  } catch (err: any) {
    return {
      detected: false,
      isStudentCard: false,
      confidence: 0,
      error: err?.message || 'Erreur lors de la préparation de la photo.',
    };
  }
}
