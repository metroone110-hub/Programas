export interface AITicketScanResult {
  detected: boolean;
  ticketNumber?: string;
  isAuthenticFormat: boolean;
  rawText?: string;
  dishName?: string;
  matricule?: string;
  confidence: number;
}

/**
 * Google Gemini AI Powered Ticket Inspector
 * Analyzes captured frames or photos of CROU tickets using server-side Gemini Flash
 * exclusively (aucune clé API exposée côté client)
 */
export async function scanTicketWithGeminiAI(base64Image: string): Promise<AITicketScanResult> {
  const cleanBase64 = (base64Image || '').replace(/^data:image\/[a-z]+;base64,/, '');
  if (!cleanBase64) {
    return { detected: false, isAuthenticFormat: false, confidence: 0 };
  }

  // 1. Try server proxy
  try {
    const res = await fetch('/api/gemini/scan-ticket', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ base64Image: cleanBase64 })
    });

    if (res.ok) {
      const data = await res.json();
      if (data && (data.detected || data.ticketNumber)) {
        return {
          detected: Boolean(data.detected),
          ticketNumber: data.ticketNumber || undefined,
          isAuthenticFormat: Boolean(data.isAuthenticFormat),
          rawText: data.rawText,
          dishName: data.dishName || undefined,
          matricule: data.matricule || undefined,
          confidence: typeof data.confidence === 'number' ? data.confidence : 0.9
        };
      }
    }
  } catch (proxyErr) {
    console.warn('Server ticket scan proxy note, trying direct API:', proxyErr);
  }

  return {
    detected: false,
    isAuthenticFormat: false,
    confidence: 0
  };
}
