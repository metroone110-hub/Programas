import { rateLimit } from './rateLimit.ts';

const FIREBASE_PROJECT_ID = 'gen-lang-client-0578572037';
const FIRESTORE_DB_ID = 'ai-studio-croumenurestou-b39ac6a3-5006-4e33-b867-e7ef5f24a19c';
const FIRESTORE_BASE = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DB_ID}/documents`;
const FIRESTORE_DB_PATH = `projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DB_ID}/documents`;
const FIREBASE_WEB_API_KEY = 'AIzaSyAwxZhgcBaVbCaKTcqHo2V4ihZpnaQ6SDQ';
const BOOTSTRAPPED_ADMIN_EMAIL = 'metroone110@gmail.com';

interface ServiceAccountJson {
  project_id: string;
  client_email: string;
  private_key: string;
}

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
}

let cachedTransferOAuthToken: CachedToken | null = null;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Cache-Control': 'no-cache, no-store',
    },
  });
}

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const cleaned = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

async function getServiceAccountToken(env: any): Promise<string> {
  const now = Date.now();
  if (cachedTransferOAuthToken && cachedTransferOAuthToken.expiresAtMs - 60_000 > now) {
    return cachedTransferOAuthToken.accessToken;
  }

  const rawSecret = env?.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!rawSecret) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON manquant sur Cloudflare Workers.');
  }
  const sa: ServiceAccountJson = typeof rawSecret === 'string' ? JSON.parse(rawSecret) : rawSecret;
  if (!sa.client_email || !sa.private_key) {
    throw new Error('Clé de compte de service Firebase invalide.');
  }

  const iat = Math.floor(now / 1000);
  const exp = iat + 3500;
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      sub: sa.client_email,
      aud: 'https://oauth2.googleapis.com/token',
      iat,
      exp,
      scope: 'https://www.googleapis.com/auth/datastore',
    })
  );

  const signingInput = `${header}.${claim}`;
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(signingInput)
  );
  const jwt = `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }).toString(),
  });
  const tokenData: any = await tokenRes.json();
  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(`Échec OAuth2 Google: ${tokenData.error_description || tokenData.error || tokenRes.status}`);
  }

  cachedTransferOAuthToken = {
    accessToken: tokenData.access_token,
    expiresAtMs: now + Number(tokenData.expires_in || 3500) * 1000,
  };
  return tokenData.access_token;
}

async function lookupFirebaseUser(
  idToken: string
): Promise<{ uid: string; email: string; emailVerified: boolean; displayName: string } | null> {
  if (!idToken) return null;
  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_WEB_API_KEY}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
    }
  );
  if (!res.ok) return null;
  const data: any = await res.json();
  const user = Array.isArray(data?.users) ? data.users[0] : null;
  if (!user || !user.localId) return null;
  return {
    uid: String(user.localId),
    email: String(user.email || '').toLowerCase(),
    emailVerified: Boolean(user.emailVerified),
    displayName: String(user.displayName || ''),
  };
}

function fromFsValue(val: any): any {
  if (!val || typeof val !== 'object') return val;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return parseInt(val.integerValue, 10);
  if ('doubleValue' in val) return parseFloat(val.doubleValue);
  if ('booleanValue' in val) return val.booleanValue;
  if ('nullValue' in val) return null;
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) return (val.arrayValue?.values || []).map(fromFsValue);
  if ('mapValue' in val) {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val.mapValue?.fields || {})) {
      out[k] = fromFsValue(v);
    }
    return out;
  }
  return val;
}

function fromFsDoc(doc: any): { docId: string; data: Record<string, any> } | null {
  if (!doc || !doc.fields) return null;
  const docId = String(doc.name || '').split('/').pop() || '';
  const data: Record<string, any> = {};
  for (const [k, v] of Object.entries(doc.fields)) {
    data[k] = fromFsValue(v);
  }
  return { docId, data };
}

function toFsValue(val: any): any {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'number') {
    if (Number.isInteger(val)) return { integerValue: String(val) };
    return { doubleValue: val };
  }
  if (typeof val === 'boolean') return { booleanValue: val };
  if (Array.isArray(val)) return { arrayValue: { values: val.map(toFsValue) } };
  if (typeof val === 'object') {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) fields[k] = toFsValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function toFsFields(obj: Record<string, any>): Record<string, any> {
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) fields[k] = toFsValue(v);
  }
  return fields;
}

function sanitizeMatriculeId(matricule: string): string {
  const cleaned = (matricule || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_');
  return cleaned.slice(0, 120) || 'UNKNOWN';
}

function normMat(m: string): string {
  return (m || '').trim().replace(/^0+/, '').toUpperCase();
}

function matriculeVariants(raw: string): string[] {
  const clean = (raw || '').trim().toUpperCase();
  if (!clean) return [];
  const unpadded = clean.replace(/^0+/, '');
  const zeroPadded = unpadded ? `0${unpadded}` : clean;
  return Array.from(new Set([clean, sanitizeMatriculeId(clean), unpadded, zeroPadded].filter(Boolean)));
}

async function getDocAdmin(
  oauthToken: string,
  collection: string,
  docId: string
): Promise<{ docId: string; data: Record<string, any> } | null> {
  if (!docId) return null;
  const res = await fetch(`${FIRESTORE_BASE}/${collection}/${encodeURIComponent(docId)}`, {
    headers: { Authorization: `Bearer ${oauthToken}` },
  });
  if (!res.ok) return null;
  const json: any = await res.json();
  return fromFsDoc(json);
}

async function runQueryAdmin(
  oauthToken: string,
  collectionId: string,
  fieldPath: string,
  value: string,
  limitCount = 5
): Promise<Array<{ docId: string; data: Record<string, any> }>> {
  const res = await fetch(`${FIRESTORE_BASE}:runQuery`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${oauthToken}`,
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId }],
        where: {
          fieldFilter: {
            field: { fieldPath },
            op: 'EQUAL',
            value: { stringValue: value },
          },
        },
        limit: limitCount,
      },
    }),
  });
  if (!res.ok) return [];
  const rows: any = await res.json();
  if (!Array.isArray(rows)) return [];
  const out: Array<{ docId: string; data: Record<string, any> }> = [];
  for (const r of rows) {
    if (r?.document) {
      const parsed = fromFsDoc(r.document);
      if (parsed) out.push(parsed);
    }
  }
  return out;
}

function deduplicateTicketsServer(tickets: any[]): any[] {
  const canonicalMap = new Map<string, any>();
  const aliasToCanonical = new Map<string, string>();
  for (const t of tickets || []) {
    if (!t || (!t.ticketNumber && !t.id)) continue;
    const tNum = t.ticketNumber ? String(t.ticketNumber).trim() : '';
    const tId = t.id ? String(t.id).trim() : '';
    let canonicalKey = (tNum && aliasToCanonical.get(tNum)) || (tId && aliasToCanonical.get(tId));
    if (!canonicalKey) canonicalKey = tNum || tId;
    if (tNum) aliasToCanonical.set(tNum, canonicalKey);
    if (tId) aliasToCanonical.set(tId, canonicalKey);

    const prev = canonicalMap.get(canonicalKey);
    if (!prev) {
      canonicalMap.set(canonicalKey, t);
    } else {
      const isUsed = prev.status === 'used' || t.status === 'used';
      const prevTxAt = prev.transferredAt ? Date.parse(prev.transferredAt) : 0;
      const nextTxAt = t.transferredAt ? Date.parse(t.transferredAt) : 0;
      const newer = nextTxAt >= prevTxAt ? t : prev;
      const older = newer === t ? prev : t;
      canonicalMap.set(canonicalKey, {
        ...older,
        ...newer,
        status: isUsed ? 'used' : (newer.status || older.status || 'valid'),
        usedTime: prev.usedTime || t.usedTime,
      });
    }
  }
  return Array.from(canonicalMap.values());
}

const ALLOWED_TICKET_KEYS = [
  'id',
  'ticketNumber',
  'firebaseUid',
  'studentId',
  'studentName',
  'studentMatricule',
  'studentDocId',
  'paymentClaimId',
  'canteenId',
  'canteenName',
  'dishName',
  'mealType',
  'date',
  'price',
  'status',
  'qrCodeData',
  'purchaseTime',
  'usedTime',
  'transferredFrom',
  'transferredTo',
  'transferredAt',
];

function sanitizeMealTicketForFirestore(raw: Record<string, any>): Record<string, any> {
  const clean: Record<string, any> = {};
  for (const k of ALLOWED_TICKET_KEYS) {
    if (raw[k] !== undefined && raw[k] !== null) {
      clean[k] = raw[k];
    }
  }
  clean.id = String(clean.id || clean.ticketNumber || `tkt_${Date.now()}`);
  clean.ticketNumber = String(clean.ticketNumber || clean.id);
  clean.price = 200;
  clean.status = clean.status === 'used' || clean.status === 'cancelled' ? clean.status : 'valid';
  return clean;
}

export async function handleTicketTransferRequest(request: Request, env: any): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== '/api/tickets/transfer') return null;

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      },
    });
  }

  if (request.method !== 'POST') {
    return jsonResponse({ success: false, error: 'Méthode non autorisée.' }, 405);
  }

  const blocked = await rateLimit(env, request, 'validate');
  if (blocked) return blocked;

  try {
    const authHeader = request.headers.get('Authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      return jsonResponse(
        {
          success: false,
          needsFirebaseAuth: true,
          error: 'Session Google / Firebase requise pour effectuer ce transfert en toute sécurité.',
        },
        401
      );
    }

    const idToken = authHeader.slice(7).trim();
    const fbUser = await lookupFirebaseUser(idToken);
    if (!fbUser || !fbUser.emailVerified) {
      return jsonResponse(
        {
          success: false,
          needsFirebaseAuth: true,
          error: 'Session Firebase expirée ou e-mail non vérifié. Reconnectez-vous avec Google pour transférer ce ticket.',
        },
        401
      );
    }

    const body: any = await request.json().catch(() => null);
    const serialKey = String(body?.ticketNumber || body?.ticketIdOrNumber || '').trim().toUpperCase();
    const ticketIdKey = String(body?.ticketId || '').trim();
    const senderMatriculeInput = String(body?.senderMatricule || '').trim().toUpperCase();
    const recipientMatriculeInput = String(body?.recipientMatricule || '').trim().toUpperCase();
    const senderDisplayNameInput = String(body?.senderDisplayName || '').trim();
    const fallbackTicket = body?.ticket && typeof body.ticket === 'object' ? body.ticket : null;

    if (!serialKey) {
      return jsonResponse({ success: false, error: 'Numéro de ticket manquant.' }, 400);
    }
    if (!recipientMatriculeInput || recipientMatriculeInput.length < 4) {
      return jsonResponse({ success: false, error: 'Matricule bénéficiaire invalide.' }, 400);
    }

    const oauthToken = await getServiceAccountToken(env);
    const isAdminUser =
      fbUser.email === BOOTSTRAPPED_ADMIN_EMAIL ||
      Boolean(await getDocAdmin(oauthToken, 'admins', fbUser.uid));

    // 1. Résoudre le profil Firestore réel de l'expéditeur (priorité au firebaseUid vérifié)
    let senderDoc: { docId: string; data: Record<string, any> } | null = null;
    const byUid = await runQueryAdmin(oauthToken, 'students', 'firebaseUid', fbUser.uid, 3);
    if (byUid.length > 0) {
      senderDoc =
        byUid.find((d) => normMat(d.data.matricule || d.docId) === normMat(senderMatriculeInput)) ||
        byUid[0];
    }

    if (!senderDoc && senderMatriculeInput) {
      for (const cand of matriculeVariants(senderMatriculeInput)) {
        const candidateDoc = await getDocAdmin(oauthToken, 'students', cand);
        if (candidateDoc) {
          const docFbUid = String(candidateDoc.data.firebaseUid || '');
          const docEmail = String(candidateDoc.data.email || '').toLowerCase();
          if (
            isAdminUser ||
            docFbUid === fbUser.uid ||
            (!docFbUid && fbUser.email && docEmail === fbUser.email)
          ) {
            senderDoc = candidateDoc;
            break;
          }
        }
      }
    }

    if (!senderDoc && fbUser.email) {
      const byEmail = await runQueryAdmin(oauthToken, 'students', 'email', fbUser.email, 3);
      if (byEmail.length > 0) {
        const cand = byEmail[0];
        const docFbUid = String(cand.data.firebaseUid || '');
        if (isAdminUser || !docFbUid || docFbUid === fbUser.uid) {
          senderDoc = cand;
        }
      }
    }

    const senderMat = String(
      senderDoc?.data?.matricule || senderMatriculeInput || `FB-${fbUser.uid.slice(0, 8).toUpperCase()}`
    )
      .trim()
      .toUpperCase();

    if (normMat(senderMat) === normMat(recipientMatriculeInput)) {
      return jsonResponse(
        { success: false, error: 'Vous ne pouvez pas vous transférer un ticket à vous-même.' },
        400
      );
    }

    // 2. Vérifier le verrou anti-double scan & l'état du ticket dans `tickets/`
    const [scanLock, cloudTicketBySerial, cloudTicketById] = await Promise.all([
      getDocAdmin(oauthToken, 'ticket_scans', serialKey),
      getDocAdmin(oauthToken, 'tickets', serialKey),
      ticketIdKey && ticketIdKey !== serialKey
        ? getDocAdmin(oauthToken, 'tickets', ticketIdKey)
        : Promise.resolve(null),
    ]);

    if (scanLock) {
      return jsonResponse(
        {
          success: false,
          error: `🚨 Transfert impossible : Ce ticket (${serialKey}) a déjà été scanné et consommé à ${scanLock.data.scannedTime || 'ce service'}.`,
        },
        409
      );
    }

    const existingCloudTicket = cloudTicketBySerial || cloudTicketById;
    if (existingCloudTicket) {
      if (existingCloudTicket.data.status === 'used') {
        return jsonResponse(
          {
            success: false,
            error: `🚨 Transfert impossible : Ce ticket (${serialKey}) a déjà été consommé à ${existingCloudTicket.data.usedTime || 'ce service'}.`,
          },
          409
        );
      }

      const tFbUid = String(existingCloudTicket.data.firebaseUid || '');
      const tMat = String(existingCloudTicket.data.studentMatricule || '');
      const ownedByCaller =
        tFbUid === fbUser.uid ||
        (senderMat && normMat(tMat) === normMat(senderMat)) ||
        (senderMatriculeInput && normMat(tMat) === normMat(senderMatriculeInput));

      if (!ownedByCaller && !isAdminUser) {
        return jsonResponse(
          { success: false, error: 'Ce ticket a déjà été transféré à un autre étudiant.' },
          409
        );
      }
    }

    // 3. Extraire le ticket exact depuis `senderDoc.savedTickets` ou depuis `tickets/`
    const senderTickets = deduplicateTicketsServer(
      Array.isArray(senderDoc?.data?.savedTickets) ? senderDoc!.data.savedTickets : []
    );

    let chosenTicket = senderTickets.find(
      (t) =>
        (String(t.ticketNumber || '').toUpperCase() === serialKey ||
          (ticketIdKey && t.id === ticketIdKey)) &&
        t.status === 'valid'
    );

    if (!chosenTicket && existingCloudTicket && existingCloudTicket.data.status === 'valid') {
      const tFbUid = String(existingCloudTicket.data.firebaseUid || '');
      const tMat = String(existingCloudTicket.data.studentMatricule || '');
      if (tFbUid === fbUser.uid || normMat(tMat) === normMat(senderMat)) {
        chosenTicket = existingCloudTicket.data;
      }
    }

    const prevOutSerials: string[] = Array.isArray(senderDoc?.data?.transferredOutSerials)
      ? senderDoc!.data.transferredOutSerials.map((s: any) => String(s || '').toUpperCase())
      : [];
    if (prevOutSerials.includes(serialKey) && !isAdminUser) {
      return jsonResponse(
        {
          success: false,
          error: "Ce ticket a déjà été transféré depuis votre compte.",
        },
        409
      );
    }

    // Si le ticket vient d'un achat récent avec paymentClaimId vérifié ou admin
    if (!chosenTicket && fallbackTicket && String(fallbackTicket.ticketNumber || '').toUpperCase() === serialKey) {
      const fbMat = String(fallbackTicket.studentMatricule || '');
      const fbTktUid = String(fallbackTicket.firebaseUid || '');
      const claimId = String(fallbackTicket.paymentClaimId || '').trim();
      let hasValidClaim = false;
      if (!isAdminUser && claimId) {
        const claimDoc = await getDocAdmin(oauthToken, 'payment_claims', claimId);
        if (claimDoc) {
          const cUid = String(claimDoc.data.firebaseUid || '');
          const cMat = String(claimDoc.data.studentMatricule || '');
          const issuedList: string[] = Array.isArray(claimDoc.data.issuedTicketNumbers)
            ? claimDoc.data.issuedTicketNumbers.map((x: any) => String(x || '').toUpperCase())
            : [];
          const matchesClaimOwner = cUid === fbUser.uid || (senderMat && normMat(cMat) === normMat(senderMat));
          const matchesClaimSerial = issuedList.length === 0 || issuedList.includes(serialKey);
          hasValidClaim = matchesClaimOwner && matchesClaimSerial;
        }
      }
      if (
        !existingCloudTicket &&
        fallbackTicket.status === 'valid' &&
        (isAdminUser || hasValidClaim) &&
        (isAdminUser || fbTktUid === fbUser.uid || normMat(fbMat) === normMat(senderMat))
      ) {
        chosenTicket = fallbackTicket;
      }
    }

    if (!chosenTicket) {
      return jsonResponse(
        {
          success: false,
          error: "Ce ticket n'est plus disponible dans votre compte ou a déjà été transféré.",
        },
        409
      );
    }

    // 4. Résoudre le destinataire (`student_directory` + `students` sans fuite de PII)
    let recipientDir: { docId: string; data: Record<string, any> } | null = null;
    for (const cand of matriculeVariants(recipientMatriculeInput)) {
      recipientDir = await getDocAdmin(oauthToken, 'student_directory', cand);
      if (recipientDir) break;
    }

    let recipientStudent: { docId: string; data: Record<string, any> } | null = null;
    for (const cand of matriculeVariants(recipientMatriculeInput)) {
      recipientStudent = await getDocAdmin(oauthToken, 'students', cand);
      if (recipientStudent) break;
    }
    if (!recipientStudent) {
      const byMat = await runQueryAdmin(oauthToken, 'students', 'matricule', recipientMatriculeInput, 2);
      if (byMat.length > 0) recipientStudent = byMat[0];
    }

    const resolvedRecipientMat = String(
      recipientStudent?.data?.matricule || recipientDir?.data?.matricule || recipientMatriculeInput
    )
      .trim()
      .toUpperCase();
    const resolvedRecipientName = String(
      recipientStudent?.data?.displayName ||
        recipientDir?.data?.displayName ||
        `Étudiant (${resolvedRecipientMat})`
    );
    const resolvedRecipientUid = String(
      recipientStudent?.data?.firebaseUid ||
        recipientDir?.data?.firebaseUid ||
        recipientStudent?.data?.uid ||
        resolvedRecipientMat
    );

    const nowIso = new Date().toISOString();
    const newQrData = JSON.stringify({
      app: 'CROUK_RESTO_U',
      tkt: chosenTicket.ticketNumber || serialKey,
      mat: resolvedRecipientMat,
      cnt: chosenTicket.canteenId || 'resto-upgc-1',
      dish: chosenTicket.dishName || 'Ticket Repas CROU',
      date: chosenTicket.date || new Date().toLocaleDateString('fr-FR'),
      prc: 200,
      ts: Date.now(),
    });

    const senderDisplayName = String(
      senderDoc?.data?.displayName || senderDisplayNameInput || fbUser.displayName || senderMat || 'Un camarade'
    );

    const transferredTicket = sanitizeMealTicketForFirestore({
      ...chosenTicket,
      ticketNumber: chosenTicket.ticketNumber || serialKey,
      firebaseUid: resolvedRecipientUid,
      studentId: resolvedRecipientUid,
      studentName: resolvedRecipientName,
      studentMatricule: resolvedRecipientMat,
      qrCodeData: newQrData,
      transferredFrom: senderDisplayName,
      transferredTo: resolvedRecipientMat,
      transferredAt: nowIso,
    });

    const nextSenderTickets = senderTickets.filter(
      (t) =>
        String(t.ticketNumber || '').toUpperCase() !== serialKey &&
        (!chosenTicket.id || t.id !== chosenTicket.id)
    );
    const prevOut: string[] = Array.isArray(senderDoc?.data?.transferredOutSerials)
      ? senderDoc!.data.transferredOutSerials
      : [];
    const nextTransferredOut = Array.from(new Set([serialKey, ...prevOut])).slice(0, 150);

    // 5. Commit atomique Firestore Admin (:commit)
    const writes: any[] = [];

    if (senderDoc) {
      const senderUpdateData: Record<string, any> = {
        savedTickets: nextSenderTickets,
        transferredOutSerials: nextTransferredOut,
        lastTransferAt: nowIso,
      };
      const senderMask = ['savedTickets', 'transferredOutSerials', 'lastTransferAt'];
      if (!senderDoc.data.firebaseUid) {
        senderUpdateData.firebaseUid = fbUser.uid;
        senderMask.push('firebaseUid');
      }
      writes.push({
        update: {
          name: `${FIRESTORE_DB_PATH}/students/${encodeURIComponent(senderDoc.docId)}`,
          fields: toFsFields(senderUpdateData),
        },
        updateMask: { fieldPaths: senderMask },
      });
    }

    writes.push({
      update: {
        name: `${FIRESTORE_DB_PATH}/tickets/${encodeURIComponent(serialKey)}`,
        fields: toFsFields(transferredTicket),
      },
    });

    if (cloudTicketById && cloudTicketById.docId && cloudTicketById.docId !== serialKey) {
      writes.push({
        delete: `${FIRESTORE_DB_PATH}/tickets/${encodeURIComponent(cloudTicketById.docId)}`,
      });
    }

    if (recipientStudent && recipientStudent.docId !== senderDoc?.docId) {
      const prevRecTickets = Array.isArray(recipientStudent.data.savedTickets)
        ? recipientStudent.data.savedTickets
        : [];
      const nextRecTickets = deduplicateTicketsServer([transferredTicket, ...prevRecTickets]);
      writes.push({
        update: {
          name: `${FIRESTORE_DB_PATH}/students/${encodeURIComponent(recipientStudent.docId)}`,
          fields: toFsFields({
            savedTickets: nextRecTickets,
            lastReceivedAt: nowIso,
          }),
        },
        updateMask: { fieldPaths: ['savedTickets', 'lastReceivedAt'] },
      });
    }

    const commitRes = await fetch(`${FIRESTORE_BASE}:commit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${oauthToken}`,
      },
      body: JSON.stringify({ writes }),
    });

    if (!commitRes.ok) {
      const errText = await commitRes.text().catch(() => '');
      return jsonResponse(
        {
          success: false,
          error: `Échec validation Firestore lors du transfert (${commitRes.status}).`,
          detail: errText.slice(0, 300),
        },
        500
      );
    }

    return jsonResponse({
      success: true,
      senderMatricule: senderMat,
      savedTickets: nextSenderTickets,
      transferredTicket,
      recipientName: resolvedRecipientName,
      recipientMatricule: resolvedRecipientMat,
    });
  } catch (err: any) {
    console.error('Ticket transfer API error:', err);
    return jsonResponse(
      {
        success: false,
        error: err?.message || 'Erreur serveur lors du transfert du ticket.',
      },
      500
    );
  }
}
