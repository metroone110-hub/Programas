import { rateLimit } from './rateLimit.ts';
import {
  FIRESTORE_BASE,
  FIRESTORE_DB_PATH,
  jsonResponse,
  signAdminToken,
  verifyAdminAuth,
  verifySyncToken,
  shortPassTag,
  getServiceAccountToken,
  lookupFirebaseUser,
  fromFsDoc,
  toFsFields,
  sanitizeMatriculeId,
  normMat,
  matriculeVariants,
  isRealFbUid,
  getDocAdmin,
  runQueryAdmin,
  deduplicateTicketsServer,
  sanitizeMealTicketForFirestore,
  resolveStudentDocByMatriculeAdmin,
  collectAndReconcileStudentTickets,
} from './ticketTransfer.ts';

const DEFAULT_JEKO_API_KEY = 'jeko_76053a559816e40d1db0edcf7976413a7aed85fdcc27cc6aadc0f0de9a9a85ec';
const DEFAULT_JEKO_KEY_ID = '32d9d6ef-d182-47bc-82ba-9c92c41510f3';

function getAbidjanDateString(d: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Abidjan',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const y = parts.find((p) => p.type === 'year')?.value || '2026';
  const m = parts.find((p) => p.type === 'month')?.value || '01';
  const day = parts.find((p) => p.type === 'day')?.value || '01';
  return `${y}-${m}-${day}`;
}

function getAbidjanDisplayDate(d: Date = new Date()): string {
  return d.toLocaleDateString('fr-FR', { timeZone: 'Africa/Abidjan' });
}

function getAbidjanDisplayTime(d: Date = new Date()): string {
  return d.toLocaleTimeString('fr-FR', {
    timeZone: 'Africa/Abidjan',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getAbidjanLongDate(d: Date = new Date()): string {
  return d.toLocaleDateString('fr-FR', {
    timeZone: 'Africa/Abidjan',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

async function runCollectionQueryAdmin(
  oauthToken: string,
  collectionId: string,
  limitCount = 1000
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

async function patchDocAdmin(
  oauthToken: string,
  collection: string,
  docId: string,
  data: Record<string, any>,
  updateMask?: string[]
): Promise<boolean> {
  const qs =
    updateMask && updateMask.length > 0
      ? '?' + updateMask.map((f) => `updateMask.fieldPaths=${encodeURIComponent(f)}`).join('&')
      : '';
  const res = await fetch(`${FIRESTORE_BASE}/${collection}/${encodeURIComponent(docId)}${qs}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${oauthToken}`,
    },
    body: JSON.stringify({ fields: toFsFields(data) }),
  });
  return res.ok;
}

async function logFraudServer(
  oauthToken: string,
  params: {
    matricule: string;
    studentName: string;
    ticketNumber: string;
    reason: string;
    severity: 'low' | 'medium' | 'critical';
  }
): Promise<void> {
  try {
    const id = `fraud_${Math.random().toString(36).substring(2, 9)}_${Date.now()}`;
    await patchDocAdmin(oauthToken, 'fraud_logs', id, {
      id,
      matricule: params.matricule || 'INCONNU',
      studentName: params.studentName || 'Étudiant',
      ticketNumber: params.ticketNumber || 'INCONNU',
      reason: params.reason,
      timestamp: new Date().toLocaleString('fr-FR', { timeZone: 'Africa/Abidjan' }),
      severity: params.severity,
    });
  } catch {}
}

async function updateDailyLedgerOnSaleServer(
  oauthToken: string,
  quantity: number,
  unitPrice = 200
): Promise<void> {
  if (quantity <= 0) return;
  try {
    const todayStr = getAbidjanDateString();
    const existing = await getDocAdmin(oauthToken, 'daily_ledgers', todayStr);
    const prev = existing?.data || {};
    const nextSold = Number(prev.totalTicketsSold || 0) + quantity;
    const nextValidated = Number(prev.mealsValidated || 0);
    const nextCirc = Number(prev.ticketsInCirculation || 0) + quantity;
    const nextRevenue = Number(prev.revenueCollected || 0) + quantity * unitPrice;
    const nextServed = Array.isArray(prev.servedTickets) ? prev.servedTickets : [];

    await patchDocAdmin(oauthToken, 'daily_ledgers', todayStr, {
      date: todayStr,
      formattedDate: prev.formattedDate || getAbidjanLongDate(),
      totalTicketsSold: nextSold,
      mealsValidated: nextValidated,
      ticketsInCirculation: nextCirc,
      revenueCollected: nextRevenue,
      servedTickets: nextServed,
      updatedAt: new Date().toISOString(),
    });
  } catch {}
}

async function updateDailyLedgerOnScanServer(
  oauthToken: string,
  ticket: Record<string, any>
): Promise<void> {
  try {
    const todayStr = getAbidjanDateString();
    const existing = await getDocAdmin(oauthToken, 'daily_ledgers', todayStr);
    const prev = existing?.data || {};
    const prevServed: any[] = Array.isArray(prev.servedTickets) ? prev.servedTickets : [];
    const serial = String(ticket.ticketNumber || ticket.id || '');
    const alreadyInServed = prevServed.some((s) => s?.ticketNumber === serial);
    const nextServed = alreadyInServed
      ? prevServed
      : [
          {
            ticketNumber: serial,
            studentMatricule: String(ticket.studentMatricule || ''),
            studentName: String(ticket.studentName || 'Étudiant UPGC'),
            dishName: String(ticket.dishName || 'Ticket Repas CROU'),
            validationTime: ticket.usedTime || getAbidjanDisplayTime(),
            price: Number(ticket.price || 200),
          },
          ...prevServed,
        ].slice(0, 500);

    const nextValidated = Math.max(
      Number(prev.mealsValidated || 0) + (alreadyInServed ? 0 : 1),
      nextServed.length
    );
    const nextCirc = Math.max(0, Number(prev.ticketsInCirculation || 0) - (alreadyInServed ? 0 : 1));

    await patchDocAdmin(oauthToken, 'daily_ledgers', todayStr, {
      date: todayStr,
      formattedDate: prev.formattedDate || getAbidjanLongDate(),
      totalTicketsSold: Number(prev.totalTicketsSold || 0),
      mealsValidated: nextValidated,
      ticketsInCirculation: nextCirc,
      revenueCollected: Number(prev.revenueCollected || 0),
      servedTickets: nextServed,
      updatedAt: new Date().toISOString(),
    });
  } catch {}
}

function isJekoPayloadPaid(data: any): boolean {
  if (!data || typeof data !== 'object') return false;
  const topStatus = String(data.status || '').toLowerCase();
  const txStatus = String(data.transaction?.status || '').toLowerCase();
  return (
    topStatus === 'success' ||
    topStatus === 'paid' ||
    topStatus === 'completed' ||
    txStatus === 'success' ||
    txStatus === 'paid' ||
    txStatus === 'completed'
  );
}

async function verifyJekoLiveStatus(
  env: any,
  paymentIdOrRef: string
): Promise<{ status: 'success' | 'pending' | 'failed' | 'error'; raw?: any }> {
  if (!paymentIdOrRef) return { status: 'error' };
  const apiKey = (env && env.JEKO_API_KEY) || DEFAULT_JEKO_API_KEY;
  const apiKeyId = (env && env.JEKO_API_KEY_ID) || DEFAULT_JEKO_KEY_ID;
  try {
    const res = await fetch(
      `https://api.jeko.africa/partner_api/payment_requests/${encodeURIComponent(paymentIdOrRef)}`,
      {
        method: 'GET',
        headers: {
          'X-API-KEY': apiKey,
          'X-API-KEY-ID': apiKeyId,
        },
      }
    );
    if (!res.ok) {
      return { status: res.status === 404 ? 'error' : 'pending' };
    }
    const data: any = await res.json().catch(() => null);
    if (isJekoPayloadPaid(data)) return { status: 'success', raw: data };
    const st = String(data?.status || '').toLowerCase();
    if (st === 'failed' || st === 'cancelled' || st === 'canceled' || st === 'expired') {
      return { status: 'failed', raw: data };
    }
    return { status: 'pending', raw: data };
  } catch {
    return { status: 'error' };
  }
}

export async function recordPendingJekoOrderAdmin(
  env: any,
  order: {
    paymentId: string;
    reference: string;
    orderId?: string;
    studentMatricule?: string;
    firebaseUid?: string;
    studentName?: string;
    amount: number;
    paymentMethod?: string;
    items?: any[];
  }
): Promise<void> {
  if (!order.paymentId) return;
  try {
    const oauthToken = await getServiceAccountToken(env);
    await patchDocAdmin(oauthToken, 'jeko_orders', sanitizeMatriculeId(order.paymentId), {
      paymentId: order.paymentId,
      reference: order.reference || order.paymentId,
      orderId: order.orderId || '',
      studentMatricule: String(order.studentMatricule || '').trim().toUpperCase(),
      firebaseUid: String(order.firebaseUid || '').trim(),
      studentName: String(order.studentName || 'Étudiant UPGC'),
      amount: Number(order.amount || 200),
      paymentMethod: String(order.paymentMethod || 'wave'),
      items: Array.isArray(order.items) ? order.items : [],
      status: 'pending',
      claimed: false,
      createdAt: new Date().toISOString(),
    });
  } catch (err) {
    console.warn('recordPendingJekoOrderAdmin note:', err);
  }
}

function buildGeneratedMealTicketsServer(params: {
  studentName: string;
  canonicalMat: string;
  activeUid: string;
  items: Array<{
    dishId?: string;
    dishName?: string;
    quantity?: number;
    mealType?: 'dejeuner' | 'diner';
    canteenId?: string;
    canteenName?: string;
  }>;
  claimId: string;
}): any[] {
  const generated: any[] = [];
  const now = new Date();
  const dateStr = getAbidjanDisplayDate(now);
  const timeStr = getAbidjanDisplayTime(now);

  for (const item of params.items) {
    const qty = Math.max(1, Math.min(50, Number(item?.quantity || 1)));
    for (let i = 0; i < qty; i++) {
      const randBytes = new Uint32Array(1);
      crypto.getRandomValues(randBytes);
      const sixDigits = 100000 + (randBytes[0] % 900000);
      const serial = `CROUK-2026-${sixDigits}`;
      const qrData = JSON.stringify({
        app: 'CROUK_RESTO_U',
        tkt: serial,
        mat: params.canonicalMat,
        cnt: item?.canteenId || 'resto-upgc-1',
        dish: item?.dishName || 'Ticket Repas CROU',
        date: dateStr,
        prc: 200,
        ts: Date.now(),
      });
      generated.push({
        id: serial,
        ticketNumber: serial,
        firebaseUid: params.activeUid,
        studentId: params.activeUid,
        studentName: params.studentName,
        studentMatricule: params.canonicalMat,
        canteenId: item?.canteenId || 'resto-upgc-1',
        canteenName: item?.canteenName || 'Restaurant Universitaire 1 - Campus UPGC',
        dishName: item?.dishName || 'Ticket Repas CROU',
        mealType: item?.mealType === 'diner' ? 'diner' : 'dejeuner',
        date: dateStr,
        price: 200,
        status: 'valid',
        qrCodeData: qrData,
        purchaseTime: timeStr,
        paymentClaimId: params.claimId,
      });
    }
  }
  return generated;
}

export async function claimAndIssueTicketsServer(
  env: any,
  params: {
    paymentId?: string;
    reference?: string;
    expectedAmount?: number;
    student?: any;
    items?: any[];
    callerFbUser?: { uid: string; email: string; displayName: string } | null;
    callerSyncMatricule?: string | null;
    skipLiveJekoCheck?: boolean;
  }
): Promise<{
  success: boolean;
  alreadyClaimed?: boolean;
  statusCode?: number;
  error?: string;
  generatedTickets?: any[];
  savedTickets?: any[];
  updatedUser?: any;
}> {
  const oauthToken = await getServiceAccountToken(env);
  const verificationKey = String(params.paymentId || params.reference || '').trim();
  const claimId = sanitizeMatriculeId(verificationKey);

  if (!verificationKey || !claimId) {
    return {
      success: false,
      statusCode: 400,
      error: 'Identifiant de paiement manquant. Aucun ticket généré.',
    };
  }

  // 1. Lire la commande enregistrée dans `jeko_orders` si présente
  let orderDoc = await getDocAdmin(oauthToken, 'jeko_orders', claimId);
  if (!orderDoc && params.reference) {
    const byRef = await runQueryAdmin(oauthToken, 'jeko_orders', 'reference', String(params.reference), 2);
    if (byRef.length > 0) orderDoc = byRef[0];
  }
  if (!orderDoc && verificationKey) {
    const byPid = await runQueryAdmin(oauthToken, 'jeko_orders', 'paymentId', verificationKey, 2);
    if (byPid.length > 0) orderDoc = byPid[0];
  }

  // 2. Vérifier le statut réel du paiement auprès de l'API Jeko
  if (!params.skipLiveJekoCheck) {
    let live = await verifyJekoLiveStatus(env, verificationKey);
    if (live.status !== 'success' && params.reference && params.reference !== verificationKey) {
      live = await verifyJekoLiveStatus(env, String(params.reference));
    }
    if (live.status !== 'success' && orderDoc?.data?.paymentId && orderDoc.data.paymentId !== verificationKey) {
      live = await verifyJekoLiveStatus(env, String(orderDoc.data.paymentId));
    }
    if (live.status !== 'success') {
      return {
        success: false,
        statusCode: 402,
        error:
          live.status === 'failed'
            ? 'Le paiement a été refusé ou annulé sur Jeko. Aucun ticket généré.'
            : "Le paiement n'est pas encore confirmé par Wave / Mobile Money. Aucun ticket généré tant que le règlement n'est pas effectué.",
      };
    }
  }

  // 3. Résoudre l'étudiant cible (Firebase UID, syncToken, orderDoc ou payload)
  const inputMat = String(
    params.callerSyncMatricule ||
      params.student?.matricule ||
      orderDoc?.data?.studentMatricule ||
      (params.callerFbUser ? `FB-${params.callerFbUser.uid.slice(0, 8).toUpperCase()}` : '')
  )
    .trim()
    .toUpperCase();

  let studentDoc: { docId: string; data: Record<string, any> } | null = null;
  if (params.callerFbUser?.uid) {
    const byUid = await runQueryAdmin(oauthToken, 'students', 'firebaseUid', params.callerFbUser.uid, 2);
    if (byUid.length > 0) studentDoc = byUid[0];
  }
  if (!studentDoc && orderDoc?.data?.firebaseUid && isRealFbUid(orderDoc.data.firebaseUid)) {
    const byOrderUid = await runQueryAdmin(
      oauthToken,
      'students',
      'firebaseUid',
      String(orderDoc.data.firebaseUid),
      2
    );
    if (byOrderUid.length > 0) studentDoc = byOrderUid[0];
  }
  if (!studentDoc && inputMat) {
    const resolved = await resolveStudentDocByMatriculeAdmin(oauthToken, inputMat);
    if (resolved.studentDoc) studentDoc = resolved.studentDoc;
  }

  const canonicalMat = String(
    studentDoc?.data?.matricule || inputMat || (params.callerFbUser ? `FB-${params.callerFbUser.uid.slice(0, 8).toUpperCase()}` : 'UPGC-ETUDIANT')
  )
    .trim()
    .toUpperCase();
  const studentDocId = studentDoc?.docId || sanitizeMatriculeId(canonicalMat);
  const resolvedUid = String(
    params.callerFbUser?.uid ||
      studentDoc?.data?.firebaseUid ||
      orderDoc?.data?.firebaseUid ||
      studentDoc?.data?.uid ||
      canonicalMat
  );
  const resolvedName = String(
    studentDoc?.data?.displayName ||
      params.student?.displayName ||
      params.callerFbUser?.displayName ||
      orderDoc?.data?.studentName ||
      `Étudiant ${canonicalMat}`
  );
  const resolvedEmail = String(
    studentDoc?.data?.email ||
      params.callerFbUser?.email ||
      params.student?.email ||
      `${canonicalMat.toLowerCase()}@upgc.ci`
  );

  // 4. Vérifier idempotence dans `payment_claims/{claimId}`
  const existingClaim = await getDocAdmin(oauthToken, 'payment_claims', claimId);
  if (existingClaim) {
    const reconciled = await collectAndReconcileStudentTickets({
      oauthToken,
      studentDoc,
      canonicalMatricule: canonicalMat,
      fbUid: isRealFbUid(resolvedUid, canonicalMat) ? resolvedUid : null,
    });
    const safeUser = {
      ...(studentDoc?.data || params.student || {}),
      uid: studentDoc?.data?.uid || resolvedUid,
      ...(isRealFbUid(resolvedUid, canonicalMat) ? { firebaseUid: resolvedUid } : {}),
      matricule: canonicalMat,
      displayName: resolvedName,
      email: resolvedEmail,
      role: studentDoc?.data?.role || 'student',
      savedTickets: reconciled,
    };
    delete (safeUser as any).passwordHash;
    return {
      success: true,
      alreadyClaimed: true,
      savedTickets: reconciled,
      updatedUser: safeUser,
    };
  }

  const resolvedItems =
    Array.isArray(params.items) && params.items.length > 0
      ? params.items
      : Array.isArray(orderDoc?.data?.items) && orderDoc!.data.items.length > 0
      ? orderDoc!.data.items
      : [];

  const expectedAmt = Math.max(
    200,
    Number(params.expectedAmount || orderDoc?.data?.amount || 200)
  );
  const hasItems = resolvedItems.length > 0;

  const generatedTickets = hasItems
    ? buildGeneratedMealTicketsServer({
        studentName: resolvedName,
        canonicalMat,
        activeUid: resolvedUid,
        items: resolvedItems,
        claimId,
      })
    : [];

  const existingTickets = await collectAndReconcileStudentTickets({
    oauthToken,
    studentDoc,
    canonicalMatricule: canonicalMat,
    fbUid: isRealFbUid(resolvedUid, canonicalMat) ? resolvedUid : null,
  });

  const allTickets = hasItems
    ? deduplicateTicketsServer([...generatedTickets, ...existingTickets])
    : existingTickets;

  const currentBalance = Number(studentDoc?.data?.balance ?? params.student?.balance ?? 0);
  const nextBalance = hasItems ? currentBalance : currentBalance + expectedAmt;

  const nowIso = new Date().toISOString();
  const claimPayload = {
    paymentId: verificationKey,
    reference: String(params.reference || orderDoc?.data?.reference || verificationKey),
    firebaseUid: resolvedUid,
    studentMatricule: canonicalMat,
    amount: expectedAmt,
    claimedAt: nowIso,
    issuedTicketNumbers: generatedTickets.map((t) => t.ticketNumber),
    source: 'worker_claim_server',
  };

  const writes: any[] = [
    {
      update: {
        name: `${FIRESTORE_DB_PATH}/payment_claims/${encodeURIComponent(claimId)}`,
        fields: toFsFields(claimPayload),
      },
      currentDocument: { exists: false },
    },
    ...generatedTickets.map((t) => ({
      update: {
        name: `${FIRESTORE_DB_PATH}/tickets/${encodeURIComponent(t.ticketNumber)}`,
        fields: toFsFields(sanitizeMealTicketForFirestore(t)),
      },
      currentDocument: { exists: false },
    })),
  ];

  const studentPatch: Record<string, any> = {
    uid: studentDoc?.data?.uid || resolvedUid,
    ...(isRealFbUid(resolvedUid, canonicalMat) ? { firebaseUid: resolvedUid } : {}),
    matricule: canonicalMat,
    displayName: resolvedName,
    email: resolvedEmail,
    role: studentDoc?.data?.role || 'student',
    university: studentDoc?.data?.university || 'Université Peleforo Gbon Coulibaly (UPGC)',
    campus: studentDoc?.data?.campus || params.student?.campus || 'Campus UPGC Korhogo',
    ...(studentDoc?.data?.phone || params.student?.phone
      ? { phone: studentDoc?.data?.phone || params.student?.phone }
      : {}),
    balance: nextBalance,
    savedTickets: allTickets,
    lastClaimId: claimId,
    lastOrder: nowIso,
    lastSync: nowIso,
    ...(studentDoc ? {} : { createdAt: nowIso, isBlocked: false, pinFails: 0 }),
  };

  writes.push({
    update: {
      name: `${FIRESTORE_DB_PATH}/students/${encodeURIComponent(studentDocId)}`,
      fields: toFsFields(studentPatch),
    },
    ...(studentDoc
      ? {
          updateMask: {
            fieldPaths: Object.keys(studentPatch),
          },
        }
      : {}),
  });

  // Toujours s'assurer que l'annuaire non-PII contient cet étudiant pour les transferts
  writes.push({
    update: {
      name: `${FIRESTORE_DB_PATH}/student_directory/${encodeURIComponent(sanitizeMatriculeId(canonicalMat))}`,
      fields: toFsFields({
        matricule: canonicalMat,
        displayName: resolvedName,
        campus: studentPatch.campus,
        firebaseUid: resolvedUid,
        updatedAt: nowIso,
      }),
    },
  });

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
    if (commitRes.status === 409 || errText.includes('ALREADY_EXISTS')) {
      const reconciled = await collectAndReconcileStudentTickets({
        oauthToken,
        studentDoc,
        canonicalMatricule: canonicalMat,
        fbUid: isRealFbUid(resolvedUid, canonicalMat) ? resolvedUid : null,
      });
      return {
        success: true,
        alreadyClaimed: true,
        savedTickets: reconciled,
        updatedUser: {
          ...(studentDoc?.data || params.student || {}),
          matricule: canonicalMat,
          displayName: resolvedName,
          email: resolvedEmail,
          savedTickets: reconciled,
        },
      };
    }
    return {
      success: false,
      statusCode: 500,
      error: `Erreur serveur Firestore lors de l'émission (${commitRes.status}).`,
    };
  }

  // Mettre à jour jeko_orders + daily_ledgers
  await Promise.allSettled([
    patchDocAdmin(oauthToken, 'jeko_orders', claimId, {
      paymentId: verificationKey,
      reference: String(params.reference || orderDoc?.data?.reference || verificationKey),
      studentMatricule: canonicalMat,
      firebaseUid: resolvedUid,
      studentName: resolvedName,
      amount: expectedAmt,
      items: resolvedItems,
      status: 'success',
      claimed: true,
      claimedAt: nowIso,
      issuedTicketNumbers: generatedTickets.map((t) => t.ticketNumber),
    }),
    generatedTickets.length > 0
      ? updateDailyLedgerOnSaleServer(oauthToken, generatedTickets.length, 200)
      : Promise.resolve(),
  ]);

  const updatedUser: Record<string, any> = {
    ...(studentDoc?.data || params.student || {}),
    ...studentPatch,
  };
  delete updatedUser.passwordHash;

  return {
    success: true,
    generatedTickets,
    savedTickets: allTickets,
    updatedUser,
  };
}

export async function processJekoWebhookServer(env: any, body: any): Promise<void> {
  try {
    if (!body || typeof body !== 'object') return;
    const paymentId = String(
      body.id || body.paymentRequestId || body.payment_request_id || body.data?.id || ''
    ).trim();
    const reference = String(body.reference || body.data?.reference || '').trim();
    if (!paymentId && !reference) return;

    const paidDirect = isJekoPayloadPaid(body) || isJekoPayloadPaid(body.data);
    if (paidDirect) {
      await claimAndIssueTicketsServer(env, {
        paymentId: paymentId || reference,
        reference: reference || paymentId,
      });
    } else {
      const live = await verifyJekoLiveStatus(env, paymentId || reference);
      if (live.status === 'success') {
        await claimAndIssueTicketsServer(env, {
          paymentId: paymentId || reference,
          reference: reference || paymentId,
          skipLiveJekoCheck: true,
        });
      }
    }
  } catch (err) {
    console.warn('processJekoWebhookServer note:', err);
  }
}

async function handleAdminLoginPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  try {
    const body: any = await request.json().catch(() => null);
    const cleanUser = String(body?.username || '').trim().toLowerCase();
    const cleanPass = String(body?.password || '').trim();

    const isUserValid = cleanUser === 'crouk_admin' || cleanUser === 'admin';
    const isPassValid = cleanPass === 'upgc2026' || cleanPass === 'Azert75@';

    if (!isUserValid || !isPassValid) {
      return jsonResponse(
        { success: false, error: 'Identifiant ou mot de passe administrateur incorrect.' },
        401
      );
    }

    const adminToken = await signAdminToken(env, cleanUser);
    return jsonResponse({
      success: true,
      adminToken,
      user: {
        uid: 'admin_crouk_korhogo',
        email: 'crouk_admin@upgc.ci',
        displayName: 'Direction CROU Korhogo (UPGC)',
        role: 'admin',
        balance: 100000,
        savedTickets: [],
        campus: 'Direction CROUK - UPGC Korhogo',
        university: 'Université Peleforo Gbon Coulibaly (UPGC)',
        createdAt: new Date().toISOString(),
      },
    });
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || 'Erreur serveur admin.' }, 500);
  }
}

async function handlePaymentsClaimPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'purchase');
  if (blocked) return blocked;

  try {
    const body: any = await request.json().catch(() => null);
    const paymentId = String(body?.paymentId || '').trim();
    const reference = String(body?.reference || '').trim();
    const syncTokenInput = String(body?.syncToken || '').trim();
    const authHeader = request.headers.get('Authorization') || '';

    let callerFbUser: { uid: string; email: string; displayName: string } | null = null;
    if (authHeader.startsWith('Bearer ')) {
      const fb = await lookupFirebaseUser(authHeader.slice(7).trim());
      if (fb) callerFbUser = fb;
    }

    let callerSyncMatricule: string | null = null;
    if (syncTokenInput) {
      const verified = await verifySyncToken(env, syncTokenInput);
      if (verified) callerSyncMatricule = verified.matricule;
    }

    const res = await claimAndIssueTicketsServer(env, {
      paymentId,
      reference,
      expectedAmount: body?.expectedAmount,
      student: body?.student,
      items: body?.items,
      callerFbUser,
      callerSyncMatricule,
    });

    return jsonResponse(res, res.statusCode || (res.success ? 200 : 400));
  } catch (err: any) {
    console.error('handlePaymentsClaimPost error:', err);
    return jsonResponse({ success: false, error: err?.message || 'Erreur serveur.' }, 500);
  }
}

function normalizeTicketSerialInput(rawInput: string, matricule?: string): {
  cleanTicketNo: string;
  qrMat: string;
} {
  let cleanTicketNo = (rawInput || '').trim();
  let cleanMat = (matricule || '').trim().toUpperCase();

  if (cleanTicketNo.startsWith('{') || cleanTicketNo.includes('"tkt"') || cleanTicketNo.includes('"app"')) {
    try {
      const parsed = JSON.parse(cleanTicketNo);
      if (parsed.tkt || parsed.ticketNumber) cleanTicketNo = String(parsed.tkt || parsed.ticketNumber);
      if (parsed.mat || parsed.studentMatricule) cleanMat = String(parsed.mat || parsed.studentMatricule).toUpperCase();
    } catch {
      const matchTkt = cleanTicketNo.match(/"tkt"\s*:\s*"([^"]+)"/);
      if (matchTkt) cleanTicketNo = matchTkt[1];
      const matchMat = cleanTicketNo.match(/"mat"\s*:\s*"([^"]+)"/);
      if (matchMat) cleanMat = matchMat[1].toUpperCase();
    }
  }

  if (cleanTicketNo.includes('tkt=')) {
    const matchTkt = cleanTicketNo.match(/tkt=([A-Za-z0-9-_]+)/);
    if (matchTkt) cleanTicketNo = matchTkt[1];
    const matchMat = cleanTicketNo.match(/mat=([A-Za-z0-9-_]+)/);
    if (matchMat && !cleanMat) cleanMat = matchMat[1].toUpperCase();
  }

  const serialMatch = cleanTicketNo.match(/CROUK-\d{4}-\d{6}/i);
  if (serialMatch) {
    cleanTicketNo = serialMatch[0].toUpperCase();
  } else if (/^\d{6}$/.test(cleanTicketNo)) {
    cleanTicketNo = `CROUK-2026-${cleanTicketNo}`;
  }

  return { cleanTicketNo: cleanTicketNo.trim(), qrMat: cleanMat };
}

async function handleValidateTicketPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'validate');
  if (blocked) return blocked;

  try {
    const oauthToken = await getServiceAccountToken(env);
    const adminCheck = await verifyAdminAuth(request, env, oauthToken);
    if (!adminCheck.ok) {
      return jsonResponse(
        { status: 'invalid', message: adminCheck.message || 'Accès réservé aux contrôleurs CROU.' },
        adminCheck.status || 401
      );
    }

    const body: any = await request.json().catch(() => null);
    const rawInput = String(body?.rawInput || body?.ticketNumber || '').trim();
    const matriculeInput = String(body?.matricule || '').trim();
    if (!rawInput) {
      return jsonResponse({ status: 'invalid', message: 'Numéro de ticket ou QR code manquant.' }, 400);
    }

    const { cleanTicketNo, qrMat } = normalizeTicketSerialInput(rawInput, matriculeInput);

    // A. Vérifier d'abord le verrou anti-double scan `ticket_scans/{cleanTicketNo}`
    const existingScan = await getDocAdmin(oauthToken, 'ticket_scans', cleanTicketNo);
    if (existingScan) {
      const scanOwnerMat = String(existingScan.data.studentMatricule || qrMat || '');
      const ownerResolved = scanOwnerMat
        ? await resolveStudentDocByMatriculeAdmin(oauthToken, scanOwnerMat)
        : { studentDoc: null, dirDoc: null };
      const ownerData = ownerResolved.studentDoc?.data || {};
      const studentCoordinates = {
        displayName: String(ownerData.displayName || existingScan.data.studentName || 'Étudiant UPGC'),
        matricule: String(ownerData.matricule || scanOwnerMat || 'INCONNU'),
        email: String(ownerData.email || ''),
        phone: String(ownerData.phone || ''),
        campus: String(ownerData.campus || ownerResolved.dirDoc?.data?.campus || 'Campus UPGC Korhogo'),
        university: String(ownerData.university || 'Université Peleforo Gbon Coulibaly (UPGC)'),
        photoURL: String(ownerData.photoURL || ''),
        authProvider: String(ownerData.authProvider || ''),
      };

      await logFraudServer(oauthToken, {
        matricule: studentCoordinates.matricule,
        studentName: studentCoordinates.displayName,
        ticketNumber: cleanTicketNo,
        reason: `Double scan bloqué par verrou serveur (déjà scanné à ${existingScan.data.scannedTime || 'service précédent'})`,
        severity: 'critical',
      });

      return jsonResponse({
        status: 'used',
        ticket: {
          id: existingScan.data.ticketId || cleanTicketNo,
          ticketNumber: cleanTicketNo,
          studentId: studentCoordinates.matricule,
          studentMatricule: studentCoordinates.matricule,
          studentName: studentCoordinates.displayName,
          canteenId: 'resto-upgc-1',
          canteenName: 'Restaurant Universitaire UPGC',
          dishName: existingScan.data.dishName || 'Ticket Repas CROU',
          mealType: 'dejeuner',
          date: getAbidjanDisplayDate(),
          price: 200,
          status: 'used',
          qrCodeData: cleanTicketNo,
          purchaseTime: '',
          usedTime: existingScan.data.scannedTime || 'Déjà consommé',
        },
        studentCoordinates,
        message: `🚨 FRAUDE / REFUS : Ticket DÉJÀ CONSOMMÉ à ${existingScan.data.scannedTime || 'service précédent'} par ${studentCoordinates.displayName} !`,
      });
    }

    // B. Rechercher le ticket dans `tickets/` (par ID canonique OU query ticketNumber) et dans `students/`
    let serverTicketDoc = await getDocAdmin(oauthToken, 'tickets', cleanTicketNo);
    if (!serverTicketDoc) {
      const byNum = await runQueryAdmin(oauthToken, 'tickets', 'ticketNumber', cleanTicketNo, 2);
      if (byNum.length > 0) serverTicketDoc = byNum[0];
    }

    let serverTicket: Record<string, any> | null = serverTicketDoc?.data || null;
    let ownerResolved = qrMat
      ? await resolveStudentDocByMatriculeAdmin(oauthToken, qrMat)
      : { studentDoc: null, dirDoc: null };

    if (!serverTicket && ownerResolved.studentDoc && Array.isArray(ownerResolved.studentDoc.data.savedTickets)) {
      const found = ownerResolved.studentDoc.data.savedTickets.find(
        (t: any) =>
          String(t?.ticketNumber || '').toUpperCase() === cleanTicketNo ||
          String(t?.id || '') === cleanTicketNo
      );
      if (found) serverTicket = found;
    }

    if (!serverTicket) {
      await logFraudServer(oauthToken, {
        matricule: qrMat || 'INCONNU',
        studentName: ownerResolved.studentDoc?.data?.displayName || 'Non répertorié',
        ticketNumber: cleanTicketNo,
        reason: 'Tentative de passage avec un ticket inexistant, non payé ou introuvable sur le serveur CROU',
        severity: 'critical',
      });
      return jsonResponse({
        status: 'invalid',
        message: `🚨 TICKET INTROUVABLE OU NON PAYÉ (${cleanTicketNo}) : Aucune trace valide sur le serveur CROU Korhogo !`,
      });
    }

    const canonicalSerial = String(serverTicket.ticketNumber || cleanTicketNo).toUpperCase();
    const ownerMat = String(serverTicket.studentMatricule || qrMat || '').trim().toUpperCase();

    // Charger le vrai propriétaire actuel si différent de qrMat
    if (
      !ownerResolved.studentDoc ||
      (ownerMat && normMat(ownerResolved.studentDoc.data.matricule || ownerResolved.studentDoc.docId) !== normMat(ownerMat))
    ) {
      if (ownerMat) {
        ownerResolved = await resolveStudentDocByMatriculeAdmin(oauthToken, ownerMat);
      } else if (serverTicket.firebaseUid && isRealFbUid(serverTicket.firebaseUid)) {
        const byUid = await runQueryAdmin(oauthToken, 'students', 'firebaseUid', String(serverTicket.firebaseUid), 1);
        if (byUid.length > 0) ownerResolved = { studentDoc: byUid[0], dirDoc: null };
      }
    }

    const ownerData = ownerResolved.studentDoc?.data || {};
    const studentCoordinates = {
      displayName: String(ownerData.displayName || serverTicket.studentName || 'Étudiant UPGC'),
      matricule: String(ownerData.matricule || ownerMat || 'INCONNU'),
      email: String(ownerData.email || ''),
      phone: String(ownerData.phone || ''),
      campus: String(ownerData.campus || ownerResolved.dirDoc?.data?.campus || 'Campus UPGC Korhogo'),
      university: String(ownerData.university || 'Université Peleforo Gbon Coulibaly (UPGC)'),
      photoURL: String(ownerData.photoURL || ''),
      authProvider: String(ownerData.authProvider || ''),
    };

    // C. Rejeter si QR code appartient à un ancien propriétaire après transfert
    if (qrMat && ownerMat && normMat(qrMat) !== normMat(ownerMat)) {
      await logFraudServer(oauthToken, {
        matricule: qrMat,
        studentName: studentCoordinates.displayName,
        ticketNumber: canonicalSerial,
        reason: `QR code périmé / transféré : le QR indique ${qrMat} alors que le ticket appartient désormais à ${ownerMat}`,
        severity: 'critical',
      });
      return jsonResponse({
        status: 'fraud_detected',
        ticket: serverTicket,
        studentCoordinates,
        message: `🚨 TICKET TRANSFÉRÉ / FRAUDE : Ce ticket appartient désormais au matricule ${ownerMat} et non plus à ${qrMat} !`,
      });
    }

    // Vérifier si déjà consommé dans le document ticket ou le document étudiant
    const ownerEntry = Array.isArray(ownerData.savedTickets)
      ? ownerData.savedTickets.find(
          (t: any) =>
            String(t?.ticketNumber || '').toUpperCase() === canonicalSerial ||
            (serverTicket?.id && t?.id === serverTicket.id)
        )
      : null;

    if (serverTicket.status === 'used' || ownerEntry?.status === 'used') {
      const usedTime = ownerEntry?.usedTime || serverTicket.usedTime || 'service précédent';
      await logFraudServer(oauthToken, {
        matricule: studentCoordinates.matricule,
        studentName: studentCoordinates.displayName,
        ticketNumber: canonicalSerial,
        reason: `Tentative de double passage (statut déjà consommé à ${usedTime})`,
        severity: 'critical',
      });
      return jsonResponse({
        status: 'used',
        ticket: { ...serverTicket, status: 'used', usedTime },
        studentCoordinates,
        message: `🚨 FRAUDE / REFUS : Ticket DÉJÀ CONSOMMÉ à ${usedTime} par ${studentCoordinates.displayName} (${studentCoordinates.matricule}) !`,
      });
    }

    // D. Commit atomique du verrou `ticket_scans/{canonicalSerial}` (`exists: false`) + mise à jour `tickets` + `students`
    const nowTime = getAbidjanDisplayTime();
    const nowIso = new Date().toISOString();
    const usedTicket = sanitizeMealTicketForFirestore({
      ...serverTicket,
      ticketNumber: canonicalSerial,
      studentName: studentCoordinates.displayName,
      studentMatricule: studentCoordinates.matricule,
      status: 'used',
      usedTime: nowTime,
    });

    const scanLockPayload = {
      ticketNumber: canonicalSerial,
      ticketId: String(usedTicket.id || canonicalSerial),
      studentMatricule: studentCoordinates.matricule,
      studentName: studentCoordinates.displayName,
      dishName: String(usedTicket.dishName || 'Ticket Repas CROU'),
      scannedAt: nowIso,
      scannedTime: nowTime,
      scannedBy: adminCheck.email || adminCheck.username || 'admin',
    };

    const writes: any[] = [
      {
        update: {
          name: `${FIRESTORE_DB_PATH}/ticket_scans/${encodeURIComponent(canonicalSerial)}`,
          fields: toFsFields(scanLockPayload),
        },
        currentDocument: { exists: false },
      },
      {
        update: {
          name: `${FIRESTORE_DB_PATH}/tickets/${encodeURIComponent(canonicalSerial)}`,
          fields: toFsFields(usedTicket),
        },
      },
    ];

    if (serverTicketDoc && serverTicketDoc.docId && serverTicketDoc.docId !== canonicalSerial) {
      writes.push({
        update: {
          name: `${FIRESTORE_DB_PATH}/tickets/${encodeURIComponent(serverTicketDoc.docId)}`,
          fields: toFsFields(usedTicket),
        },
      });
    }

    if (ownerResolved.studentDoc) {
      const prevSaved = Array.isArray(ownerResolved.studentDoc.data.savedTickets)
        ? ownerResolved.studentDoc.data.savedTickets
        : [];
      const nextSaved = deduplicateTicketsServer(
        prevSaved.map((t: any) =>
          String(t?.ticketNumber || '').toUpperCase() === canonicalSerial ||
          (usedTicket.id && t?.id === usedTicket.id)
            ? usedTicket
            : t
        )
      );
      writes.push({
        update: {
          name: `${FIRESTORE_DB_PATH}/students/${encodeURIComponent(ownerResolved.studentDoc.docId)}`,
          fields: toFsFields({ savedTickets: nextSaved, lastSync: nowIso }),
        },
        updateMask: { fieldPaths: ['savedTickets', 'lastSync'] },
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
      if (commitRes.status === 409 || errText.includes('ALREADY_EXISTS')) {
        await logFraudServer(oauthToken, {
          matricule: studentCoordinates.matricule,
          studentName: studentCoordinates.displayName,
          ticketNumber: canonicalSerial,
          reason: 'Tentative de double scan simultanée bloquée par le serveur',
          severity: 'critical',
        });
        return jsonResponse({
          status: 'used',
          ticket: { ...serverTicket, status: 'used', usedTime: 'À l\'instant' },
          studentCoordinates,
          message: `🚨 FRAUDE / REFUS : Ticket DÉJÀ CONSOMMÉ à l'instant !`,
        });
      }
      return jsonResponse(
        {
          status: 'invalid',
          message: `Erreur serveur Firestore lors de la validation (${commitRes.status}).`,
        },
        500
      );
    }

    await updateDailyLedgerOnScanServer(oauthToken, usedTicket);

    return jsonResponse({
      status: 'valid',
      ticket: usedTicket,
      studentCoordinates,
      message: `✅ PASSAGE ACCORDÉ : Ticket valide pour "${usedTicket.dishName}" - ${studentCoordinates.displayName} (${studentCoordinates.matricule})`,
    });
  } catch (err: any) {
    console.error('handleValidateTicketPost error:', err);
    return jsonResponse({ status: 'invalid', message: err?.message || 'Erreur validation serveur.' }, 500);
  }
}

async function handleStudentLookupPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'ticketView');
  if (blocked) return blocked;

  try {
    const body: any = await request.json().catch(() => null);
    const matriculeInput = String(body?.matricule || '').trim().toUpperCase();
    if (!matriculeInput || matriculeInput.length < 3) {
      return jsonResponse({ found: false, error: 'Matricule invalide.' }, 400);
    }

    const oauthToken = await getServiceAccountToken(env);
    const { studentDoc, dirDoc } = await resolveStudentDocByMatriculeAdmin(oauthToken, matriculeInput);

    if (!studentDoc && !dirDoc) {
      return jsonResponse({ found: false });
    }

    const resolvedMat = String(
      studentDoc?.data?.matricule || dirDoc?.data?.matricule || matriculeInput
    )
      .trim()
      .toUpperCase();
    const resolvedName = String(
      studentDoc?.data?.displayName || dirDoc?.data?.displayName || `Étudiant (${resolvedMat})`
    );
    const resolvedCampus = String(
      studentDoc?.data?.campus || dirDoc?.data?.campus || 'Campus UPGC Korhogo'
    );
    const resolvedUid = String(
      studentDoc?.data?.firebaseUid || dirDoc?.data?.firebaseUid || studentDoc?.data?.uid || resolvedMat
    );

    return jsonResponse({
      found: true,
      matricule: resolvedMat,
      displayName: resolvedName,
      campus: resolvedCampus,
      firebaseUid: resolvedUid,
    });
  } catch (err: any) {
    return jsonResponse({ found: false, error: err?.message || 'Erreur lookup.' }, 500);
  }
}

async function handleStudentUpdateProfilePost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  try {
    const authHeader = request.headers.get('Authorization') || '';
    const body: any = await request.json().catch(() => null);
    const syncTokenInput = String(body?.syncToken || '').trim();

    let fbUser: { uid: string; email: string; displayName: string } | null = null;
    if (authHeader.startsWith('Bearer ')) {
      fbUser = await lookupFirebaseUser(authHeader.slice(7).trim());
    }
    const verifiedSync = syncTokenInput ? await verifySyncToken(env, syncTokenInput) : null;

    if (!fbUser && !verifiedSync) {
      return jsonResponse({ success: false, error: 'Authentification requise.' }, 401);
    }

    const oauthToken = await getServiceAccountToken(env);
    let currentDoc: { docId: string; data: Record<string, any> } | null = null;

    if (fbUser) {
      const byUid = await runQueryAdmin(oauthToken, 'students', 'firebaseUid', fbUser.uid, 2);
      if (byUid.length > 0) currentDoc = byUid[0];
      if (!currentDoc && fbUser.email) {
        const byEmail = await runQueryAdmin(oauthToken, 'students', 'email', fbUser.email, 2);
        if (byEmail.length > 0) currentDoc = byEmail[0];
      }
    } else if (verifiedSync) {
      const resolved = await resolveStudentDocByMatriculeAdmin(oauthToken, verifiedSync.matricule);
      currentDoc = resolved.studentDoc;
    }

    const oldMat = String(currentDoc?.data?.matricule || verifiedSync?.matricule || '').trim().toUpperCase();
    const newMat = String(body?.matricule || oldMat).trim().toUpperCase();
    const newName = String(body?.displayName || currentDoc?.data?.displayName || fbUser?.displayName || '').trim();
    const newPhone = String(body?.phone ?? currentDoc?.data?.phone ?? '').trim();
    const newCampus = String(body?.campus || currentDoc?.data?.campus || 'Campus UPGC Korhogo').trim();

    if (!newMat || newMat.length < 4) {
      return jsonResponse({ success: false, error: 'Le matricule doit comporter au moins 4 caractères.' }, 400);
    }
    if (!newName || newName.length < 2) {
      return jsonResponse({ success: false, error: 'Veuillez saisir votre nom complet.' }, 400);
    }

    // Vérifier que le matricule n'appartient pas déjà à un autre utilisateur
    if (!oldMat || normMat(newMat) !== normMat(oldMat)) {
      const conflict = await resolveStudentDocByMatriculeAdmin(oauthToken, newMat);
      const conflictOwnerUid = String(
        conflict.studentDoc?.data?.firebaseUid || conflict.dirDoc?.data?.firebaseUid || ''
      );
      if (
        (conflict.studentDoc || conflict.dirDoc) &&
        (!fbUser || (conflictOwnerUid && conflictOwnerUid !== fbUser.uid))
      ) {
        return jsonResponse(
          { success: false, error: `Le matricule ${newMat} est déjà utilisé par un autre compte.` },
          409
        );
      }
    }

    const targetDocId = currentDoc?.docId || sanitizeMatriculeId(newMat);
    const nowIso = new Date().toISOString();
    const activeUid = fbUser?.uid || currentDoc?.data?.firebaseUid || currentDoc?.data?.uid || newMat;

    const updatedTickets = Array.isArray(currentDoc?.data?.savedTickets)
      ? currentDoc!.data.savedTickets.map((t: any) =>
          t && t.status === 'valid'
            ? {
                ...t,
                studentMatricule: newMat,
                studentName: newName,
                ...(isRealFbUid(activeUid, newMat) ? { firebaseUid: activeUid, studentId: activeUid } : {}),
              }
            : t
        )
      : [];

    const studentPayload: Record<string, any> = {
      uid: currentDoc?.data?.uid || activeUid,
      ...(isRealFbUid(activeUid, newMat) ? { firebaseUid: activeUid } : {}),
      matricule: newMat,
      displayName: newName,
      email: currentDoc?.data?.email || fbUser?.email || `${newMat.toLowerCase()}@upgc.ci`,
      phone: newPhone,
      campus: newCampus,
      university: currentDoc?.data?.university || 'Université Peleforo Gbon Coulibaly (UPGC)',
      role: currentDoc?.data?.role || 'student',
      savedTickets: updatedTickets,
      lastSync: nowIso,
      ...(currentDoc ? {} : { balance: 0, isBlocked: false, pinFails: 0, createdAt: nowIso }),
    };

    const writes: any[] = [
      {
        update: {
          name: `${FIRESTORE_DB_PATH}/students/${encodeURIComponent(targetDocId)}`,
          fields: toFsFields(studentPayload),
        },
        ...(currentDoc ? { updateMask: { fieldPaths: Object.keys(studentPayload) } } : {}),
      },
      {
        update: {
          name: `${FIRESTORE_DB_PATH}/student_directory/${encodeURIComponent(sanitizeMatriculeId(newMat))}`,
          fields: toFsFields({
            matricule: newMat,
            displayName: newName,
            campus: newCampus,
            firebaseUid: activeUid,
            updatedAt: nowIso,
          }),
        },
      },
    ];

    // Mettre à jour aussi les docs individuels dans `tickets/` pour les tickets valides de cet étudiant
    for (const t of updatedTickets) {
      if (t && t.status === 'valid' && t.ticketNumber) {
        writes.push({
          update: {
            name: `${FIRESTORE_DB_PATH}/tickets/${encodeURIComponent(String(t.ticketNumber).toUpperCase())}`,
            fields: toFsFields({
              studentMatricule: newMat,
              studentName: newName,
            }),
          },
          updateMask: { fieldPaths: ['studentMatricule', 'studentName'] },
        });
      }
    }

    const commitRes = await fetch(`${FIRESTORE_BASE}:commit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${oauthToken}`,
      },
      body: JSON.stringify({ writes: writes.slice(0, 50) }),
    });

    if (!commitRes.ok) {
      return jsonResponse({ success: false, error: 'Impossible de sauvegarder vos coordonnées.' }, 500);
    }

    const safeUser = {
      ...(currentDoc?.data || {}),
      ...studentPayload,
    };
    delete (safeUser as any).passwordHash;

    return jsonResponse({ success: true, user: safeUser });
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || 'Erreur serveur.' }, 500);
  }
}

async function handleAdminStudentsGet(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'admin');
  if (blocked) return blocked;

  try {
    const oauthToken = await getServiceAccountToken(env);
    const adminCheck = await verifyAdminAuth(request, env, oauthToken);
    if (!adminCheck.ok) {
      return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 401);
    }

    const docs = await runCollectionQueryAdmin(oauthToken, 'students', 1000);
    const students = docs.map(({ docId, data }) => {
      const clean: Record<string, any> = {
        ...data,
        uid: data.uid || docId,
        matricule: String(data.matricule || docId).toUpperCase(),
        displayName: String(data.displayName || `Étudiant ${docId}`),
        email: String(data.email || ''),
        phone: String(data.phone || ''),
        campus: String(data.campus || 'Campus UPGC Korhogo'),
        university: String(data.university || 'Université Peleforo Gbon Coulibaly (UPGC)'),
        role: data.role || 'student',
        balance: Number(data.balance || 0),
        savedTickets: deduplicateTicketsServer(Array.isArray(data.savedTickets) ? data.savedTickets : []),
        pinHash: data.pinHash ? 'SET' : undefined,
        pinSalt: data.pinSalt ? 'SET' : undefined,
      };
      delete clean.passwordHash;
      return clean;
    });

    return jsonResponse({ success: true, students });
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || 'Erreur lecture étudiants.' }, 500);
  }
}

async function handleAdminFraudLogsGet(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'admin');
  if (blocked) return blocked;

  try {
    const oauthToken = await getServiceAccountToken(env);
    const adminCheck = await verifyAdminAuth(request, env, oauthToken);
    if (!adminCheck.ok) {
      return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 401);
    }

    const docs = await runCollectionQueryAdmin(oauthToken, 'fraud_logs', 150);
    const logs = docs.map((d) => d.data);
    return jsonResponse({ success: true, logs });
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || 'Erreur lecture fraudes.' }, 500);
  }
}

async function handleAdminLedgerRequest(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'admin');
  if (blocked) return blocked;

  try {
    const oauthToken = await getServiceAccountToken(env);
    const adminCheck = await verifyAdminAuth(request, env, oauthToken);
    if (!adminCheck.ok) {
      return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 401);
    }

    const todayStr = getAbidjanDateString();

    if (request.method === 'GET') {
      const [todayDoc, archiveDocs] = await Promise.all([
        getDocAdmin(oauthToken, 'daily_ledgers', todayStr),
        runCollectionQueryAdmin(oauthToken, 'daily_archives', 100),
      ]);
      const ledger = todayDoc?.data || {
        date: todayStr,
        formattedDate: getAbidjanLongDate(),
        totalTicketsSold: 0,
        mealsValidated: 0,
        ticketsInCirculation: 0,
        revenueCollected: 0,
        servedTickets: [],
      };
      const archives = archiveDocs
        .map((a) => a.data)
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
      return jsonResponse({ success: true, ledger, archives });
    }

    if (request.method === 'POST') {
      const body: any = await request.json().catch(() => ({}));
      if (body?.action === 'archive_today') {
        const todayDoc = await getDocAdmin(oauthToken, 'daily_ledgers', todayStr);
        const current = todayDoc?.data || {
          date: todayStr,
          formattedDate: getAbidjanLongDate(),
          totalTicketsSold: 0,
          mealsValidated: 0,
          ticketsInCirculation: 0,
          revenueCollected: 0,
          servedTickets: [],
        };
        const closedAt = new Date().toISOString();
        const archived = { ...current, closedAt };
        const fresh = {
          date: todayStr,
          formattedDate: getAbidjanLongDate(),
          totalTicketsSold: 0,
          mealsValidated: 0,
          ticketsInCirculation: 0,
          revenueCollected: 0,
          servedTickets: [],
          updatedAt: closedAt,
        };
        await Promise.all([
          patchDocAdmin(oauthToken, 'daily_archives', `${todayStr}_${Date.now()}`, archived),
          patchDocAdmin(oauthToken, 'daily_ledgers', todayStr, fresh),
        ]);
        return jsonResponse({ success: true, ledger: fresh, archived });
      }
    }

    return jsonResponse({ success: false, error: 'Action non supportée.' }, 400);
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || 'Erreur registre.' }, 500);
  }
}

async function handleAdminStudentActionPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'admin');
  if (blocked) return blocked;

  try {
    const oauthToken = await getServiceAccountToken(env);
    const adminCheck = await verifyAdminAuth(request, env, oauthToken);
    if (!adminCheck.ok) {
      return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 401);
    }

    const body: any = await request.json().catch(() => null);
    const action = String(body?.action || '').trim();
    const matriculeInput = String(body?.matricule || '').trim().toUpperCase();
    if (!matriculeInput) {
      return jsonResponse({ success: false, error: 'Matricule manquant.' }, 400);
    }

    const { studentDoc } = await resolveStudentDocByMatriculeAdmin(oauthToken, matriculeInput);
    if (!studentDoc) {
      return jsonResponse({ success: false, error: `Compte étudiant ${matriculeInput} introuvable.` }, 404);
    }

    const canonicalMat = String(studentDoc.data.matricule || matriculeInput).toUpperCase();
    const nowIso = new Date().toISOString();

    if (action === 'grant_tickets') {
      const qty = Math.max(1, Math.min(50, Number(body?.quantity || 1)));
      const activeUid = String(studentDoc.data.firebaseUid || studentDoc.data.uid || canonicalMat);
      const claimId = `ADMIN_GRANT_${Date.now()}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      const newTickets = buildGeneratedMealTicketsServer({
        studentName: String(studentDoc.data.displayName || `Étudiant ${canonicalMat}`),
        canonicalMat,
        activeUid,
        items: [
          {
            dishId: 'crouk-admin-grant',
            dishName: 'Ticket Repas CROU (Attribution Admin)',
            quantity: qty,
            mealType: new Date().getHours() >= 15 ? 'diner' : 'dejeuner',
            canteenId: 'resto-upgc-1',
            canteenName: 'Restaurant Universitaire 1 - Campus UPGC',
          },
        ],
        claimId,
      });

      const prevTickets = Array.isArray(studentDoc.data.savedTickets) ? studentDoc.data.savedTickets : [];
      const merged = deduplicateTicketsServer([...newTickets, ...prevTickets]);

      const writes: any[] = [
        ...newTickets.map((t) => ({
          update: {
            name: `${FIRESTORE_DB_PATH}/tickets/${encodeURIComponent(t.ticketNumber)}`,
            fields: toFsFields(sanitizeMealTicketForFirestore(t)),
          },
          currentDocument: { exists: false },
        })),
        {
          update: {
            name: `${FIRESTORE_DB_PATH}/students/${encodeURIComponent(studentDoc.docId)}`,
            fields: toFsFields({ savedTickets: merged, lastOrder: nowIso, lastSync: nowIso }),
          },
          updateMask: { fieldPaths: ['savedTickets', 'lastOrder', 'lastSync'] },
        },
      ];

      const commitRes = await fetch(`${FIRESTORE_BASE}:commit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${oauthToken}`,
        },
        body: JSON.stringify({ writes }),
      });

      if (!commitRes.ok) {
        return jsonResponse({ success: false, error: 'Échec attribution Firestore.' }, 500);
      }

      await updateDailyLedgerOnSaleServer(oauthToken, qty, 200);
      return jsonResponse({
        success: true,
        message: `${qty} ticket(s) attribué(s) avec succès à ${studentDoc.data.displayName} (${canonicalMat}) !`,
        generatedTickets: newTickets,
      });
    }

    if (action === 'unblock' || action === 'reset_pin') {
      const shouldResetPin = action === 'reset_pin' || body?.resetPin !== false;
      const patch: Record<string, any> = {
        isBlocked: false,
        blockedReason: '',
        blockedAt: '',
        pinFails: 0,
        lastSync: nowIso,
      };
      if (shouldResetPin) {
        patch.pinSalt = null;
        patch.pinHash = null;
      }
      await patchDocAdmin(oauthToken, 'students', studentDoc.docId, patch, Object.keys(patch));
      return jsonResponse({
        success: true,
        message: shouldResetPin
          ? `Le compte ${canonicalMat} a été débloqué et son code PIN réinitialisé.`
          : `Le compte ${canonicalMat} a été débloqué.`,
      });
    }

    if (action === 'reset_password') {
      const newPassword = String(body?.newPassword || '').trim();
      if (newPassword.length < 4) {
        return jsonResponse({ success: false, error: 'Mot de passe trop court (min 4 caractères).' }, 400);
      }
      await patchDocAdmin(
        oauthToken,
        'students',
        studentDoc.docId,
        { passwordHash: newPassword, lastPasswordReset: nowIso, lastSync: nowIso },
        ['passwordHash', 'lastPasswordReset', 'lastSync']
      );
      return jsonResponse({
        success: true,
        message: `Mot de passe réinitialisé pour ${canonicalMat}.`,
      });
    }

    return jsonResponse({ success: false, error: 'Action admin inconnue.' }, 400);
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || 'Erreur action admin.' }, 500);
  }
}

export async function handleBackendApiRequest(request: Request, env: any): Promise<Response | null> {
  const url = new URL(request.url);
  const handledPaths = new Set([
    '/api/admin/login',
    '/api/admin/students',
    '/api/admin/fraud-logs',
    '/api/admin/ledger',
    '/api/admin/student-action',
    '/api/payments/claim',
    '/api/tickets/validate',
    '/api/student/lookup',
    '/api/student/update-profile',
  ]);

  if (!handledPaths.has(url.pathname)) {
    return null;
  }

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Token',
      },
    });
  }

  if (url.pathname === '/api/admin/login' && request.method === 'POST') {
    return handleAdminLoginPost(request, env);
  }
  if (url.pathname === '/api/payments/claim' && request.method === 'POST') {
    return handlePaymentsClaimPost(request, env);
  }
  if (url.pathname === '/api/tickets/validate' && request.method === 'POST') {
    return handleValidateTicketPost(request, env);
  }
  if (url.pathname === '/api/student/lookup' && request.method === 'POST') {
    return handleStudentLookupPost(request, env);
  }
  if (url.pathname === '/api/student/update-profile' && request.method === 'POST') {
    return handleStudentUpdateProfilePost(request, env);
  }
  if (url.pathname === '/api/admin/students' && request.method === 'GET') {
    return handleAdminStudentsGet(request, env);
  }
  if (url.pathname === '/api/admin/fraud-logs' && request.method === 'GET') {
    return handleAdminFraudLogsGet(request, env);
  }
  if (url.pathname === '/api/admin/ledger') {
    return handleAdminLedgerRequest(request, env);
  }
  if (url.pathname === '/api/admin/student-action' && request.method === 'POST') {
    return handleAdminStudentActionPost(request, env);
  }

  return jsonResponse({ success: false, error: 'Méthode non autorisée.' }, 405);
}
