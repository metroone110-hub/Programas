export interface DecodedNfcTag {
  rawText: string;
  badgeMatricule?: string;
  serialNumber?: string;
}

export function isWebNfcSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.isSecureContext) &&
    'NDEFReader' in window
  );
}

export function normalizeNfcTagId(raw?: string): string {
  return String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9:_-]/g, "")
    .slice(0, 64);
}

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

export function parseBadgeMatriculeFromInput(rawInput: string): string | null {
  const raw = (rawInput || '').trim();
  if (!raw) return null;

  if (/^(?:MAT|BADGE)\s*[:=]\s*([A-Z0-9-]{4,24})$/i.test(raw)) {
    const m = raw.match(/^(?:MAT|BADGE)\s*[:=]\s*([A-Z0-9-]{4,24})$/i);
    return m ? m[1].toUpperCase() : null;
  }

  if (raw.startsWith('{') && (raw.includes('"badge"') || raw.includes('"type"'))) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed?.type === 'badge' && (parsed.mat || parsed.matricule)) {
        return String(parsed.mat || parsed.matricule).trim().toUpperCase();
      }
    } catch {}
  }

  if (raw.includes('badge_mat=')) {
    try {
      const url = new URL(raw.startsWith('http') ? raw : `https://${raw}`);
      const m = url.searchParams.get('badge_mat');
      if (m) return m.trim().toUpperCase();
    } catch {
      const match = raw.match(/badge_mat=([A-Za-z0-9-_]+)/);
      if (match) return match[1].trim().toUpperCase();
    }
  }

  return null;
}

function decodeRecordToText(record: any): string {
  if (!record || !record.data) return '';
  try {
    const view: DataView = record.data instanceof DataView ? record.data : new DataView(record.data.buffer || record.data);
    if (record.recordType === 'text') {
      // NDEF Text Record header byte: bit 7 = UTF-16 flag, bits 5..0 = language code length
      const encoding = record.encoding || 'utf-8';
      const decoder = new TextDecoder(encoding);
      // Chrome's NDEFReader record.data for 'text' already strips status/lang bytes in modern Chromium,
      // EXCEPT in some WebView implementations; decode directly and trim any control chars.
      const decoded = decoder.decode(view).replace(/[\u0000-\u001f]+/g, '').trim();
      return decoded;
    }
    if (record.recordType === 'url' || record.recordType === 'absolute-url') {
      return new TextDecoder('utf-8').decode(view).trim();
    }
    return new TextDecoder('utf-8').decode(view).replace(/\u0000/g, '').trim();
  } catch {
    return '';
  }
}

export function decodeNdefReadingEvent(event: any): DecodedNfcTag {
  const records: any[] = Array.isArray(event?.message?.records)
    ? event.message.records
    : Array.from(event?.message?.records || []);

  const candidates: string[] = [];
  for (const rec of records) {
    const txt = decodeRecordToText(rec);
    if (txt) candidates.push(txt);
  }

  // Prefer ticket payload or explicit CROU badge payload if multiple NDEF records exist
  const preferred =
    candidates.find((c) => /CROUK-|\bP3\||"tkt"|tkt=|MAT:|BADGE:|badge_mat=/i.test(c)) ||
    candidates[0] ||
    '';

  const badgeMatricule = preferred ? parseBadgeMatriculeFromInput(preferred) || undefined : undefined;
  return {
    rawText: preferred,
    badgeMatricule,
    serialNumber: event?.serialNumber ? String(event.serialNumber) : undefined,
  };
}

export async function startNfcTicketListener(
  onTagDetected: (tag: DecodedNfcTag) => void,
  onError?: (errMessage: string) => void
): Promise<{ stop: () => void }> {
  if (!isWebNfcSupported()) {
    throw new Error(
      isIosDevice()
        ? 'Web NFC n’est pas disponible sur iPhone/iPad (Apple réserve le NFC à Apple Wallet).'
        : 'Web NFC nécessite Android avec Google Chrome (HTTPS).'
    );
  }

  const NDEFReaderCtor = (window as any).NDEFReader;
  const reader = new NDEFReaderCtor();
  const controller = new AbortController();

  reader.addEventListener(
    'reading',
    (event: any) => {
      const decoded = decodeNdefReadingEvent(event);
      if (decoded.rawText || decoded.serialNumber) {
        onTagDetected(decoded);
      } else {
        onError?.('Badge NFC vierge ou format non reconnu par Programas.');
      }
    },
    { signal: controller.signal }
  );

  reader.addEventListener(
    'readingerror',
    () => {
      onError?.('Lecture NFC interrompue. Maintenez le badge 1 seconde contre l’arrière du téléphone.');
    },
    { signal: controller.signal }
  );

  try {
    await reader.scan({ signal: controller.signal });
  } catch (err: any) {
    controller.abort();
    if (err?.name === 'NotAllowedError') {
      throw new Error('Autorisation NFC refusée. Activez le NFC dans les réglages Android et réessayez.');
    }
    if (err?.name === 'NotSupportedError' || err?.name === 'NotReadableError') {
      throw new Error('Puce NFC désactivée ou absente sur cet appareil Android.');
    }
    throw new Error(err?.message || 'Impossible de démarrer le lecteur NFC.');
  }

  return {
    stop: () => {
      try {
        controller.abort();
      } catch {}
    },
  };
}

export async function writeNfcBadgeOrTicket(params: {
  mode: 'badge' | 'ticket';
  matricule?: string;
  ticketNumber?: string;
}): Promise<{ ok: boolean; message: string }> {
  if (!isWebNfcSupported()) {
    return {
      ok: false,
      message: isIosDevice()
        ? 'L’écriture de badge NFC nécessite un smartphone Android sous Chrome.'
        : 'Web NFC non disponible sur ce navigateur (utilisez Android Chrome).',
    };
  }

  const NDEFReaderCtor = (window as any).NDEFReader;
  const writer = new NDEFReaderCtor();
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 15000);

  try {
    const records: any[] = [];
    if (params.mode === 'badge' && params.matricule) {
      const cleanMat = params.matricule.trim().toUpperCase();
      records.push({
        recordType: 'text',
        lang: 'fr',
        data: `MAT:${cleanMat}`,
      });
    } else if (params.mode === 'ticket' && params.ticketNumber) {
      const cleanTkt = params.ticketNumber.trim().toUpperCase();
      const matParam = params.matricule ? `&mat=${encodeURIComponent(params.matricule.trim().toUpperCase())}` : '';
      records.push({
        recordType: 'url',
        data: `https://programas-upgc.metroone110.workers.dev/?tkt=${encodeURIComponent(cleanTkt)}${matParam}`,
      });
      records.push({
        recordType: 'text',
        lang: 'fr',
        data: cleanTkt,
      });
    } else {
      return { ok: false, message: 'Données du badge ou ticket manquantes.' };
    }

    await writer.write({ records }, { signal: controller.signal, overwrite: true });
    return {
      ok: true,
      message:
        params.mode === 'badge'
          ? `Badge NFC programmé pour le matricule ${params.matricule?.toUpperCase()} !`
          : `Ticket ${params.ticketNumber} écrit sur le tag NFC !`,
    };
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return { ok: false, message: 'Délai expiré (15s). Approchez la carte NFC plus près du dos du téléphone.' };
    }
    if (err?.name === 'NotAllowedError') {
      return { ok: false, message: 'Permission NFC refusée par le navigateur.' };
    }
    return {
      ok: false,
      message: err?.message || 'Impossible d’écrire sur ce tag NFC (vérifiez qu’il est inscriptible NTAG).',
    };
  } finally {
    window.clearTimeout(timeout);
  }
}

export async function readSingleNfcCard(timeoutMs = 15000): Promise<{
  ok: boolean;
  serialNumber?: string;
  rawText?: string;
  badgeMatricule?: string;
  message: string;
}> {
  if (!isWebNfcSupported()) {
    return {
      ok: false,
      message: isIosDevice()
        ? "La lecture NFC directe nécessite un téléphone Android sous Google Chrome."
        : "Web NFC non disponible sur ce navigateur (utilisez Android Chrome en HTTPS).",
    };
  }
  const NDEFReaderCtor = (window as any).NDEFReader;
  const reader = new NDEFReaderCtor();
  const controller = new AbortController();

  return await new Promise((resolve) => {
    let settled = false;
    const finish = (res: {
      ok: boolean;
      serialNumber?: string;
      rawText?: string;
      badgeMatricule?: string;
      message: string;
    }) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      try {
        controller.abort();
      } catch {}
      resolve(res);
    };

    const timer = window.setTimeout(() => {
      finish({
        ok: false,
        message: "Délai expiré (15s). Approchez la carte NFC plus près du dos du téléphone.",
      });
    }, timeoutMs);

    reader.addEventListener(
      "reading",
      (event: any) => {
        const decoded = decodeNdefReadingEvent(event);
        const uid = normalizeNfcTagId(decoded.serialNumber);
        if (uid || decoded.rawText) {
          finish({
            ok: true,
            serialNumber: uid || undefined,
            rawText: decoded.rawText || undefined,
            badgeMatricule: decoded.badgeMatricule,
            message: uid
              ? `Carte NFC lue avec succès (UID : ${uid}).`
              : `Badge NFC lu avec succès (${decoded.rawText}).`,
          });
        } else {
          finish({
            ok: false,
            message: "Carte détectée mais aucun identifiant exploitable.",
          });
        }
      },
      { signal: controller.signal }
    );

    reader.addEventListener(
      "readingerror",
      () => {
        finish({
          ok: false,
          message: "Lecture interrompue. Maintenez la carte NFC 1 seconde contre l’arrière du téléphone.",
        });
      },
      { signal: controller.signal }
    );

    reader.scan({ signal: controller.signal }).catch((err: any) => {
      if (err?.name === "NotAllowedError") {
        finish({ ok: false, message: "Permission NFC refusée. Activez le NFC dans les réglages Android." });
      } else if (err?.name === "NotSupportedError" || err?.name === "NotReadableError") {
        finish({ ok: false, message: "Puce NFC désactivée ou absente sur cet appareil." });
      } else {
        finish({ ok: false, message: err?.message || "Impossible de démarrer la lecture NFC." });
      }
    });
  });
}
