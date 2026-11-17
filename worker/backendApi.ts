import { rateLimit } from './rateLimit.ts';
import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  jsonResponse,
  signAdminToken,
  signSyncToken,
  verifyAdminAuth,
  verifySyncToken,
  shortPassTag,
  getServiceAccountTokenOptional,
  lookupFirebaseUser,
  sanitizeMatriculeId,
  normMat,
  isRealFbUid,
  deduplicateTicketsServer,
  sanitizeMealTicketForFirestore,
  resolveStudentDocByMatriculeAdmin,
  collectAndReconcileStudentTickets,
} from './ticketTransfer.ts';
import {
  vaultGetDoc,
  vaultListCollection,
  vaultQueryField,
  vaultPutDoc,
  vaultCommit,
  ConflictError,
  getVaultStorageStatus,
  migrateAllFirestoreCollectionsToVault,
  type VaultCommitOp,
} from './crouStore.ts';

const DEFAULT_JEKO_API_KEY = 'jeko_76053a559816e40d1db0edcf7976413a7aed85fdcc27cc6aadc0f0de9a9a85ec';
const DEFAULT_JEKO_KEY_ID = '32d9d6ef-d182-47bc-82ba-9c92c41510f3';
const DISHES_CACHE_KEY = 'https://dishes-cache.internal/v1/crou_dishes';
const PUSH_STATS_CACHE_KEY = 'https://push-cache.internal/v1/stats';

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

function maskStudentName(name: string): string {
  if (!name) return 'É••••••';
  return name
    .split(' ')
    .map((part) => {
      if (part.length <= 1) return part;
      if (part.length === 2) return part[0] + '•';
      return part[0] + '•'.repeat(Math.min(part.length - 2, 4)) + part[part.length - 1];
    })
    .join(' ');
}

function maskPhoneNumber(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return '•• •• ••';
  const last2 = digits.slice(-2);
  const first2 = digits.slice(0, 2);
  return `${first2} •• •• •• ${last2}`;
}

function maskMatriculeValue(mat: string): string {
  const clean = String(mat || '').trim().toUpperCase();
  if (clean.length <= 4) return '••••';
  return `${clean.slice(0, 2)}••••${clean.slice(-2)}`;
}

async function findStudentByEmailAdmin(
  env: any,
  oauthToken: string,
  rawEmail: string
): Promise<{ docId: string; data: Record<string, any> } | null> {
  const cleanEmail = String(rawEmail || '').trim().toLowerCase();
  if (!cleanEmail) return null;
  const exact = await vaultQueryField(env, oauthToken, 'students', 'email', cleanEmail, 5);
  if (exact.length > 0) return exact[0];
  const all = await vaultListCollection(env, oauthToken, 'students', 1000);
  const found = all.find((d) => String(d?.data?.email || '').trim().toLowerCase() === cleanEmail);
  return found || null;
}

async function logFraudServer(
  env: any,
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
    await vaultPutDoc(env, 'fraud_logs', id, {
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
  env: any,
  oauthToken: string,
  quantity: number,
  unitPrice = 200
): Promise<Record<string, any> | null> {
  if (quantity <= 0) return null;
  try {
    const todayStr = getAbidjanDateString();
    const existing = await vaultGetDoc(env, oauthToken, 'daily_ledgers', todayStr);
    const prev = existing?.data || {};
    const nextSold = Number(prev.totalTicketsSold || 0) + quantity;
    const nextValidated = Number(prev.mealsValidated || 0);
    const nextCirc = Number(prev.ticketsInCirculation || 0) + quantity;
    const nextRevenue = Number(prev.revenueCollected || 0) + quantity * unitPrice;
    const nextServed = Array.isArray(prev.servedTickets) ? prev.servedTickets : [];

    const payload = {
      date: todayStr,
      formattedDate: prev.formattedDate || getAbidjanLongDate(),
      totalTicketsSold: nextSold,
      mealsValidated: nextValidated,
      ticketsInCirculation: nextCirc,
      revenueCollected: nextRevenue,
      servedTickets: nextServed,
      updatedAt: new Date().toISOString(),
    };
    await vaultPutDoc(env, 'daily_ledgers', todayStr, payload);
    return payload;
  } catch {
    return null;
  }
}

async function updateDailyLedgerOnScanServer(
  env: any,
  oauthToken: string,
  ticket: Record<string, any>
): Promise<Record<string, any> | null> {
  try {
    const todayStr = getAbidjanDateString();
    const existing = await vaultGetDoc(env, oauthToken, 'daily_ledgers', todayStr);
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

    const payload = {
      date: todayStr,
      formattedDate: prev.formattedDate || getAbidjanLongDate(),
      totalTicketsSold: Number(prev.totalTicketsSold || 0),
      mealsValidated: nextValidated,
      ticketsInCirculation: nextCirc,
      revenueCollected: Number(prev.revenueCollected || 0),
      servedTickets: nextServed,
      updatedAt: new Date().toISOString(),
    };
    await vaultPutDoc(env, 'daily_ledgers', todayStr, payload);
    return payload;
  } catch {
    return null;
  }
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
    await vaultPutDoc(env, 'jeko_orders', sanitizeMatriculeId(order.paymentId), {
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
  const oauthToken = await getServiceAccountTokenOptional(env);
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
  let orderDoc = await vaultGetDoc(env, oauthToken, 'jeko_orders', claimId);
  if (!orderDoc && params.reference) {
    const byRef = await vaultQueryField(env, oauthToken, 'jeko_orders', 'reference', String(params.reference), 2);
    if (byRef.length > 0) orderDoc = byRef[0];
  }
  if (!orderDoc && verificationKey) {
    const byPid = await vaultQueryField(env, oauthToken, 'jeko_orders', 'paymentId', verificationKey, 2);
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
    const byUid = await vaultQueryField(env, oauthToken, 'students', 'firebaseUid', params.callerFbUser.uid, 2);
    if (byUid.length > 0) studentDoc = byUid[0];
  }
  if (!studentDoc && orderDoc?.data?.firebaseUid && isRealFbUid(orderDoc.data.firebaseUid)) {
    const byOrderUid = await vaultQueryField(
      env,
      oauthToken,
      'students',
      'firebaseUid',
      String(orderDoc.data.firebaseUid),
      2
    );
    if (byOrderUid.length > 0) studentDoc = byOrderUid[0];
  }
  if (!studentDoc && inputMat) {
    const resolved = await resolveStudentDocByMatriculeAdmin(env, oauthToken, inputMat);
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
  const existingClaim = await vaultGetDoc(env, oauthToken, 'payment_claims', claimId);
  if (existingClaim) {
    const reconciled = await collectAndReconcileStudentTickets({
      env,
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
    env,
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

  const ops: VaultCommitOp[] = [
    {
      type: 'put',
      col: 'payment_claims',
      docId: claimId,
      data: claimPayload,
      ifNotExists: true,
    },
    ...generatedTickets.map((t): VaultCommitOp => ({
      type: 'put',
      col: 'tickets',
      docId: String(t.ticketNumber),
      data: sanitizeMealTicketForFirestore(t),
      ifNotExists: true,
    })),
    {
      type: 'put',
      col: 'students',
      docId: studentDocId,
      data: studentPatch,
      merge: Boolean(studentDoc),
    },
    {
      type: 'put',
      col: 'student_directory',
      docId: sanitizeMatriculeId(canonicalMat),
      data: {
        matricule: canonicalMat,
        displayName: resolvedName,
        campus: studentPatch.campus,
        firebaseUid: resolvedUid,
        updatedAt: nowIso,
      },
    },
  ];

  try {
    await vaultCommit(env, ops);
  } catch (err: any) {
    if (err instanceof ConflictError || err?.alreadyExists || err?.status === 409) {
      const reconciled = await collectAndReconcileStudentTickets({
        env,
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
      error: err?.message || "Erreur serveur lors de l'émission.",
    };
  }

  await Promise.allSettled([
    vaultPutDoc(env, 'jeko_orders', claimId, {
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
      ? updateDailyLedgerOnSaleServer(env, oauthToken, generatedTickets.length, 200)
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
    const oauthToken = await getServiceAccountTokenOptional(env);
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

    // A. Vérifier le verrou anti-double scan `ticket_scans/{cleanTicketNo}`
    const existingScan = await vaultGetDoc(env, oauthToken, 'ticket_scans', cleanTicketNo);
    if (existingScan) {
      const scanOwnerMat = String(existingScan.data.studentMatricule || qrMat || '');
      const ownerResolved = scanOwnerMat
        ? await resolveStudentDocByMatriculeAdmin(env, oauthToken, scanOwnerMat)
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

      await logFraudServer(env, {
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

    // B. Rechercher le ticket dans `tickets/` et `students/`
    let serverTicketDoc = await vaultGetDoc(env, oauthToken, 'tickets', cleanTicketNo);
    if (!serverTicketDoc) {
      const byNum = await vaultQueryField(env, oauthToken, 'tickets', 'ticketNumber', cleanTicketNo, 2);
      if (byNum.length > 0) serverTicketDoc = byNum[0];
    }

    let serverTicket: Record<string, any> | null = serverTicketDoc?.data || null;
    let ownerResolved = qrMat
      ? await resolveStudentDocByMatriculeAdmin(env, oauthToken, qrMat)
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
      await logFraudServer(env, {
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

    if (
      !ownerResolved.studentDoc ||
      (ownerMat && normMat(ownerResolved.studentDoc.data.matricule || ownerResolved.studentDoc.docId) !== normMat(ownerMat))
    ) {
      if (ownerMat) {
        ownerResolved = await resolveStudentDocByMatriculeAdmin(env, oauthToken, ownerMat);
      } else if (serverTicket.firebaseUid && isRealFbUid(serverTicket.firebaseUid)) {
        const byUid = await vaultQueryField(env, oauthToken, 'students', 'firebaseUid', String(serverTicket.firebaseUid), 1);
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

    if (qrMat && ownerMat && normMat(qrMat) !== normMat(ownerMat)) {
      await logFraudServer(env, {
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

    const ownerEntry = Array.isArray(ownerData.savedTickets)
      ? ownerData.savedTickets.find(
          (t: any) =>
            String(t?.ticketNumber || '').toUpperCase() === canonicalSerial ||
            (serverTicket?.id && t?.id === serverTicket.id)
        )
      : null;

    if (serverTicket.status === 'used' || ownerEntry?.status === 'used') {
      const usedTime = ownerEntry?.usedTime || serverTicket.usedTime || 'service précédent';
      await logFraudServer(env, {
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

    const ops: VaultCommitOp[] = [
      {
        type: 'put',
        col: 'ticket_scans',
        docId: canonicalSerial,
        data: scanLockPayload,
        ifNotExists: true,
      },
      {
        type: 'put',
        col: 'tickets',
        docId: canonicalSerial,
        data: usedTicket,
      },
    ];

    if (serverTicketDoc && serverTicketDoc.docId && serverTicketDoc.docId !== canonicalSerial) {
      ops.push({
        type: 'put',
        col: 'tickets',
        docId: serverTicketDoc.docId,
        data: usedTicket,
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
      ops.push({
        type: 'put',
        col: 'students',
        docId: ownerResolved.studentDoc.docId,
        data: { savedTickets: nextSaved, lastSync: nowIso },
        merge: true,
      });
    }

    try {
      await vaultCommit(env, ops);
    } catch (commitErr: any) {
      if (commitErr instanceof ConflictError || commitErr?.alreadyExists || commitErr?.status === 409) {
        await logFraudServer(env, {
          matricule: studentCoordinates.matricule,
          studentName: studentCoordinates.displayName,
          ticketNumber: canonicalSerial,
          reason: 'Tentative de double scan simultanée bloquée par le serveur',
          severity: 'critical',
        });
        return jsonResponse({
          status: 'used',
          ticket: { ...serverTicket, status: 'used', usedTime: "À l'instant" },
          studentCoordinates,
          message: `🚨 FRAUDE / REFUS : Ticket DÉJÀ CONSOMMÉ à l'instant !`,
        });
      }
      throw commitErr;
    }

    await updateDailyLedgerOnScanServer(env, oauthToken, usedTicket);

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

    const oauthToken = await getServiceAccountTokenOptional(env);
    const { studentDoc, dirDoc } = await resolveStudentDocByMatriculeAdmin(env, oauthToken, matriculeInput);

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

    const oauthToken = await getServiceAccountTokenOptional(env);
    let currentDoc: { docId: string; data: Record<string, any> } | null = null;

    if (fbUser) {
      const byUid = await vaultQueryField(env, oauthToken, 'students', 'firebaseUid', fbUser.uid, 2);
      if (byUid.length > 0) currentDoc = byUid[0];
      if (!currentDoc && fbUser.email) {
        const byEmail = await vaultQueryField(env, oauthToken, 'students', 'email', fbUser.email, 2);
        if (byEmail.length > 0) currentDoc = byEmail[0];
      }
    } else if (verifiedSync) {
      const resolved = await resolveStudentDocByMatriculeAdmin(env, oauthToken, verifiedSync.matricule);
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

    if (!oldMat || normMat(newMat) !== normMat(oldMat)) {
      const conflict = await resolveStudentDocByMatriculeAdmin(env, oauthToken, newMat);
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

    const ops: VaultCommitOp[] = [
      {
        type: 'put',
        col: 'students',
        docId: targetDocId,
        data: studentPayload,
        merge: Boolean(currentDoc),
      },
      {
        type: 'put',
        col: 'student_directory',
        docId: sanitizeMatriculeId(newMat),
        data: {
          matricule: newMat,
          displayName: newName,
          campus: newCampus,
          firebaseUid: activeUid,
          updatedAt: nowIso,
        },
      },
    ];

    for (const t of updatedTickets) {
      if (t && t.status === 'valid' && t.ticketNumber) {
        ops.push({
          type: 'put',
          col: 'tickets',
          docId: String(t.ticketNumber).toUpperCase(),
          data: {
            studentMatricule: newMat,
            studentName: newName,
          },
          merge: true,
        });
      }
    }

    await vaultCommit(env, ops.slice(0, 100));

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

async function handleStudentFirebaseSyncPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  try {
    const authHeader = request.headers.get('Authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      return jsonResponse({ success: false, error: 'Jeton Firebase manquant.' }, 401);
    }
    const idToken = authHeader.slice(7).trim();
    const fbUser = await lookupFirebaseUser(idToken);
    if (!fbUser || !fbUser.uid) {
      return jsonResponse({ success: false, needsFirebaseAuth: true, error: 'Session Firebase invalide ou expirée.' }, 401);
    }

    const body: any = await request.json().catch(() => ({}));
    const rawMetaMat = String(body?.matricule || '').trim().toUpperCase();
    const overrideName = String(body?.displayName || '').trim();
    const overrideCampus = String(body?.campus || '').trim();
    const overridePhone = String(body?.phone || '').trim();
    const overridePhoto = String(body?.photoURL || '').trim();
    const overrideProvider = String(body?.authProvider || '').trim() || 'firebase_google';

    const oauthToken = await getServiceAccountTokenOptional(env);

    // 0. Vérifier statut Admin
    let isAdminAccount = fbUser.email === BOOTSTRAPPED_ADMIN_EMAIL;
    if (!isAdminAccount) {
      const adminDoc = await vaultGetDoc(env, oauthToken, 'admins', fbUser.uid);
      if (adminDoc) isAdminAccount = true;
    }

    // 1. Chercher profil existant par firebaseUid
    let existingDoc: { docId: string; data: Record<string, any> } | null = null;
    const byUid = await vaultQueryField(env, oauthToken, 'students', 'firebaseUid', fbUser.uid, 2);
    if (byUid.length > 0) {
      existingDoc = byUid[0];
    }

    // 2. Sinon chercher par email vérifié
    if (!existingDoc && fbUser.email) {
      const byEmail = await vaultQueryField(env, oauthToken, 'students', 'email', fbUser.email, 2);
      if (byEmail.length > 0) {
        existingDoc = byEmail[0];
      }
    }

    // 3. Sinon vérifier l'annuaire si un matricule a été saisi
    if (!existingDoc && rawMetaMat) {
      const resolved = await resolveStudentDocByMatriculeAdmin(env, oauthToken, rawMetaMat);
      const conflictOwnerUid = String(
        resolved.dirDoc?.data?.firebaseUid || resolved.studentDoc?.data?.firebaseUid || ''
      );
      if (conflictOwnerUid && conflictOwnerUid !== fbUser.uid && !isAdminAccount) {
        return jsonResponse(
          {
            success: false,
            error: `Le matricule ${rawMetaMat} appartient déjà à un autre compte étudiant. Laissez le champ matricule vide ou connectez-vous avec le compte lié.`,
          },
          409
        );
      }
      if (resolved.studentDoc && (!conflictOwnerUid || conflictOwnerUid === fbUser.uid || isAdminAccount)) {
        existingDoc = resolved.studentDoc;
      }
    }

    const fallbackMat = `FB-${fbUser.uid.replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toUpperCase()}`;
    const cleanMatricule = String(existingDoc?.data?.matricule || rawMetaMat || fallbackMat).trim().toUpperCase();

    if (existingDoc?.data?.isBlocked && !isAdminAccount) {
      return jsonResponse(
        {
          success: false,
          isBlocked: true,
          error:
            existingDoc.data.blockedReason ||
            '⚠️ Ce compte est bloqué pour sécurité. Veuillez vous adresser à l’administration CROU.',
        },
        403
      );
    }

    const reconciledTickets = await collectAndReconcileStudentTickets({
      env,
      oauthToken,
      studentDoc: existingDoc,
      canonicalMatricule: cleanMatricule,
      fbUid: fbUser.uid,
    });

    const resolvedRole: 'student' | 'admin' = isAdminAccount
      ? 'admin'
      : existingDoc?.data?.role === 'admin' && fbUser.email === BOOTSTRAPPED_ADMIN_EMAIL
      ? 'admin'
      : 'student';

    const displayName =
      overrideName ||
      fbUser.displayName ||
      existingDoc?.data?.displayName ||
      (fbUser.email ? fbUser.email.split('@')[0] : cleanMatricule);

    const campus = overrideCampus || existingDoc?.data?.campus || 'Campus UPGC Korhogo';
    const phone = overridePhone || existingDoc?.data?.phone || undefined;
    const photoURL = overridePhoto || existingDoc?.data?.photoURL || undefined;
    const nowIso = new Date().toISOString();
    const targetDocId = existingDoc?.docId || sanitizeMatriculeId(cleanMatricule);

    const studentWrite: Record<string, any> = {
      uid: existingDoc?.data?.uid || fbUser.uid,
      firebaseUid: fbUser.uid,
      matricule: cleanMatricule,
      email: fbUser.email || existingDoc?.data?.email || `${cleanMatricule.toLowerCase()}@upgc.ci`,
      displayName,
      ...(photoURL ? { photoURL } : {}),
      role: resolvedRole,
      balance: typeof existingDoc?.data?.balance === 'number' ? existingDoc.data.balance : 0,
      savedTickets: reconciledTickets,
      university: existingDoc?.data?.university || 'Université Peleforo Gbon Coulibaly (UPGC)',
      campus,
      ...(phone ? { phone } : {}),
      isBlocked: Boolean(existingDoc?.data?.isBlocked && !isAdminAccount),
      pinFails: typeof existingDoc?.data?.pinFails === 'number' ? existingDoc.data.pinFails : 0,
      ...(existingDoc?.data?.pinSalt ? { pinSalt: existingDoc.data.pinSalt } : {}),
      ...(existingDoc?.data?.pinHash ? { pinHash: existingDoc.data.pinHash } : {}),
      authProvider: overrideProvider,
      createdAt: existingDoc?.data?.createdAt || nowIso,
      lastLogin: nowIso,
      lastSync: nowIso,
    };

    await vaultCommit(env, [
      {
        type: 'put',
        col: 'students',
        docId: targetDocId,
        data: studentWrite,
        merge: Boolean(existingDoc),
      },
      {
        type: 'put',
        col: 'student_directory',
        docId: sanitizeMatriculeId(cleanMatricule),
        data: {
          matricule: cleanMatricule,
          displayName,
          campus,
          firebaseUid: fbUser.uid,
          updatedAt: nowIso,
        },
      },
    ]);

    const vaultPass = String(body?.vaultPassword || '').trim();
    const effectivePass = vaultPass.length >= 4
      ? vaultPass
      : String(existingDoc?.data?.passwordHash || '').trim();
    if (vaultPass.length >= 4) {
      await vaultPutDoc(env, 'students', targetDocId, { passwordHash: vaultPass }, { merge: true });
    }
    const syncToken = effectivePass
      ? await signSyncToken(env, cleanMatricule, await shortPassTag(effectivePass))
      : undefined;

    const safeUser = {
      ...(existingDoc?.data || {}),
      ...studentWrite,
    };
    delete (safeUser as any).passwordHash;

    return jsonResponse({ success: true, ...(syncToken ? { syncToken } : {}), user: safeUser });
  } catch (err: any) {
    console.error('handleStudentFirebaseSyncPost error:', err);
    return jsonResponse({ success: false, error: err?.message || 'Erreur synchronisation compte.' }, 500);
  }
}

async function handleStudentPinPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  try {
    const authHeader = request.headers.get('Authorization') || '';
    const body: any = await request.json().catch(() => null);
    const action = String(body?.action || '').trim();
    const matriculeInput = String(body?.matricule || '').trim().toUpperCase();
    const syncTokenInput = String(body?.syncToken || '').trim();

    let fbUser: { uid: string; email: string } | null = null;
    if (authHeader.startsWith('Bearer ')) {
      fbUser = await lookupFirebaseUser(authHeader.slice(7).trim());
    }
    const verifiedSync = syncTokenInput ? await verifySyncToken(env, syncTokenInput) : null;

    if (!fbUser && !verifiedSync) {
      return jsonResponse({ success: false, error: 'Authentification requise.' }, 401);
    }

    const oauthToken = await getServiceAccountTokenOptional(env);
    let targetDoc: { docId: string; data: Record<string, any> } | null = null;

    if (fbUser) {
      const byUid = await vaultQueryField(env, oauthToken, 'students', 'firebaseUid', fbUser.uid, 2);
      if (byUid.length > 0) targetDoc = byUid[0];
    }
    if (!targetDoc && (verifiedSync?.matricule || matriculeInput)) {
      const matToFind = verifiedSync?.matricule || matriculeInput;
      const resolved = await resolveStudentDocByMatriculeAdmin(env, oauthToken, matToFind);
      if (resolved.studentDoc) {
        const docFbUid = String(resolved.studentDoc.data.firebaseUid || '');
        if (!fbUser || !docFbUid || docFbUid === fbUser.uid) {
          targetDoc = resolved.studentDoc;
        }
      }
    }

    if (!targetDoc) {
      return jsonResponse({ success: false, error: 'Profil étudiant introuvable.' }, 404);
    }

    const nowIso = new Date().toISOString();
    let patch: Record<string, any> = {};

    if (action === 'save_pin') {
      const pinSalt = String(body?.pinSalt || '').trim();
      const pinHash = String(body?.pinHash || '').trim();
      if (!pinSalt || !pinHash) {
        return jsonResponse({ success: false, error: 'Données PIN invalides.' }, 400);
      }
      patch = { pinSalt, pinHash, pinFails: 0, lastSync: nowIso };
    } else if (action === 'update_fails') {
      const pinFails = Math.max(0, Math.min(10, Number(body?.pinFails || 0)));
      patch = { pinFails, lastSync: nowIso };
    } else if (action === 'block') {
      const reason = String(
        body?.reason || 'Compte bloqué suite à 5 tentatives de code PIN erronées.'
      ).slice(0, 300);
      patch = {
        isBlocked: true,
        blockedReason: reason,
        blockedAt: nowIso,
        pinFails: 5,
        lastSync: nowIso,
      };
    } else {
      return jsonResponse({ success: false, error: 'Action PIN inconnue.' }, 400);
    }

    await vaultPutDoc(env, 'students', targetDoc.docId, patch, { merge: true });
    return jsonResponse({ success: true });
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || 'Erreur mise à jour PIN.' }, 500);
  }
}

async function handleStudentEmailLoginPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  try {
    const body: any = await request.json().catch(() => null);
    const cleanEmail = String(body?.email || '').trim().toLowerCase();
    const passwordInput = String(body?.password || '').trim();

    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return jsonResponse({ success: false, error: 'Veuillez saisir une adresse e-mail valide.' }, 400);
    }
    if (!passwordInput) {
      return jsonResponse({ success: false, error: 'Veuillez saisir votre mot de passe.' }, 400);
    }

    const oauthToken = await getServiceAccountTokenOptional(env);
    const studentDoc = await findStudentByEmailAdmin(env, oauthToken, cleanEmail);

    if (!studentDoc) {
      return jsonResponse(
        {
          success: false,
          notFoundInVault: true,
          error: `Aucun compte étudiant trouvé avec l'adresse ${cleanEmail}.`,
        },
        404
      );
    }

    if (studentDoc.data.isBlocked) {
      return jsonResponse(
        {
          success: false,
          isBlocked: true,
          error:
            studentDoc.data.blockedReason ||
            '⚠️ Compte verrouillé pour sécurité. Présentez votre carte d’étudiant à l’administration CROU Korhogo.',
        },
        403
      );
    }

    const targetPass = String(studentDoc.data.passwordHash || '').trim();
    if (!targetPass) {
      const rawName = String(studentDoc.data.displayName || 'Étudiant UPGC');
      const rawPhone = String(studentDoc.data.phone || '');
      const hasPhone = rawPhone.trim().length >= 8;
      return jsonResponse(
        {
          success: false,
          needsVaultPasswordSetup: true,
          account: {
            maskedName: maskStudentName(rawName),
            hasPhone,
            maskedPhone: hasPhone ? maskPhoneNumber(rawPhone) : undefined,
            campus: String(studentDoc.data.campus || 'Campus UPGC Korhogo'),
          },
          error:
            "Ce compte utilisait la connexion Google ou n'a pas encore de mot de passe direct Programas. Confirmez votre identité pour activer votre accès et retrouver vos tickets.",
        },
        401
      );
    }

    const matches = targetPass === passwordInput || targetPass.toLowerCase() === passwordInput.toLowerCase();
    if (!matches) {
      return jsonResponse(
        {
          success: false,
          error: 'E-mail ou mot de passe incorrect.',
        },
        401
      );
    }

    const canonicalMat = String(studentDoc.data.matricule || studentDoc.docId).trim().toUpperCase();
    const mergedTickets = await collectAndReconcileStudentTickets({
      env,
      oauthToken,
      studentDoc,
      canonicalMatricule: canonicalMat,
      fbUid: isRealFbUid(studentDoc.data.firebaseUid, canonicalMat)
        ? String(studentDoc.data.firebaseUid)
        : null,
    });

    const syncToken = await signSyncToken(env, canonicalMat, await shortPassTag(targetPass));
    const safeUser: Record<string, any> = {
      ...studentDoc.data,
      matricule: canonicalMat,
      uid: studentDoc.data.uid || canonicalMat,
      role: studentDoc.data.role || 'student',
      savedTickets: mergedTickets,
    };
    delete safeUser.passwordHash;

    return jsonResponse({
      success: true,
      syncToken,
      user: safeUser,
    });
  } catch (err: any) {
    console.error('Email login API error:', err);
    return jsonResponse({ success: false, error: err?.message || 'Erreur serveur.' }, 500);
  }
}

async function handleStudentEmailRegisterPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  try {
    const body: any = await request.json().catch(() => null);
    const cleanEmail = String(body?.email || '').trim().toLowerCase();
    const cleanPass = String(body?.password || '').trim();
    const cleanName = String(body?.name || '').trim();
    const cleanMat = String(body?.matricule || '').trim().toUpperCase();
    const cleanPhone = String(body?.phone || '').trim();
    const cleanCampus = String(body?.campus || 'Campus UPGC Korhogo').trim();

    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return jsonResponse({ success: false, error: 'Veuillez saisir une adresse e-mail valide.' }, 400);
    }
    if (!cleanName || cleanName.length < 2) {
      return jsonResponse({ success: false, error: 'Veuillez renseigner votre nom complet.' }, 400);
    }
    if (!cleanMat || cleanMat.length < 4) {
      return jsonResponse({ success: false, error: 'Le numéro de matricule doit contenir au moins 4 caractères.' }, 400);
    }
    if (!cleanPass || cleanPass.length < 6) {
      return jsonResponse({ success: false, error: 'Le mot de passe doit contenir au moins 6 caractères.' }, 400);
    }

    const oauthToken = await getServiceAccountTokenOptional(env);
    const existingByEmail = await findStudentByEmailAdmin(env, oauthToken, cleanEmail);
    if (existingByEmail) {
      return jsonResponse(
        {
          success: false,
          error: "Un compte existe déjà avec cette adresse e-mail. Connectez-vous dans l'onglet Connexion.",
        },
        409
      );
    }

    const existingByMat = await resolveStudentDocByMatriculeAdmin(env, oauthToken, cleanMat);
    if (existingByMat.studentDoc || existingByMat.dirDoc) {
      return jsonResponse(
        {
          success: false,
          error: `Le matricule ${cleanMat} appartient déjà à un autre compte étudiant.`,
        },
        409
      );
    }

    const nowIso = new Date().toISOString();
    const docId = sanitizeMatriculeId(cleanMat);
    const uid = `vault_${docId}_${Date.now().toString(36)}`;
    const studentPayload: Record<string, any> = {
      uid,
      matricule: cleanMat,
      email: cleanEmail,
      displayName: cleanName,
      role: 'student',
      balance: 0,
      savedTickets: [],
      university: 'Université Peleforo Gbon Coulibaly (UPGC)',
      campus: cleanCampus,
      ...(cleanPhone ? { phone: cleanPhone } : {}),
      isBlocked: false,
      pinFails: 0,
      passwordHash: cleanPass,
      authProvider: 'vault_email',
      createdAt: nowIso,
      lastLogin: nowIso,
      lastSync: nowIso,
    };

    await vaultCommit(env, [
      {
        type: 'put',
        col: 'students',
        docId,
        data: studentPayload,
        merge: false,
      },
      {
        type: 'put',
        col: 'student_directory',
        docId,
        data: {
          matricule: cleanMat,
          displayName: cleanName,
          campus: cleanCampus,
          firebaseUid: uid,
          updatedAt: nowIso,
        },
      },
    ]);

    const syncToken = await signSyncToken(env, cleanMat, await shortPassTag(cleanPass));
    const safeUser = { ...studentPayload };
    delete safeUser.passwordHash;

    return jsonResponse({
      success: true,
      syncToken,
      user: safeUser,
    });
  } catch (err: any) {
    console.error('Email register API error:', err);
    return jsonResponse({ success: false, error: err?.message || 'Erreur lors de la création du compte.' }, 500);
  }
}

async function resolveStudentByIdentifierAdmin(
  env: any,
  oauthToken: string,
  rawIdentifier: string
): Promise<{ studentDoc: { docId: string; data: Record<string, any> } | null; isEmail: boolean }> {
  const trimmed = String(rawIdentifier || '').trim();
  if (trimmed.includes('@')) {
    const doc = await findStudentByEmailAdmin(env, oauthToken, trimmed.toLowerCase());
    return { studentDoc: doc, isEmail: true };
  }
  const { studentDoc } = await resolveStudentDocByMatriculeAdmin(env, oauthToken, trimmed.toUpperCase());
  return { studentDoc, isEmail: false };
}

async function handleStudentRecoveryLookupPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  try {
    const body: any = await request.json().catch(() => null);
    const rawId = String(body?.identifier || body?.email || body?.matricule || '').trim();
    if (!rawId || rawId.length < 3) {
      return jsonResponse(
        { success: false, message: 'Veuillez saisir votre adresse e-mail ou votre numéro de matricule.' },
        400
      );
    }

    const oauthToken = await getServiceAccountTokenOptional(env);
    const { studentDoc, isEmail } = await resolveStudentByIdentifierAdmin(env, oauthToken, rawId);
    if (!studentDoc) {
      return jsonResponse(
        {
          success: false,
          message: `Aucun compte étudiant trouvé pour "${rawId}".`,
        },
        404
      );
    }

    const canonicalMat = String(studentDoc.data.matricule || studentDoc.docId).toUpperCase();
    const rawName = String(studentDoc.data.displayName || 'Étudiant UPGC');
    const rawPhone = String(studentDoc.data.phone || '');
    const hasPhone = rawPhone.trim().length >= 8;

    return jsonResponse({
      success: true,
      account: {
        matricule: isEmail ? maskMatriculeValue(canonicalMat) : canonicalMat,
        maskedName: maskStudentName(rawName),
        rawDisplayName: '',
        hasPhone,
        maskedPhone: hasPhone ? maskPhoneNumber(rawPhone) : undefined,
        campus: String(studentDoc.data.campus || 'Campus UPGC Korhogo'),
      },
    });
  } catch (err: any) {
    return jsonResponse({ success: false, message: err?.message || 'Erreur serveur.' }, 500);
  }
}

async function handleStudentRecoveryResetPost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'login');
  if (blocked) return blocked;

  try {
    const body: any = await request.json().catch(() => null);
    const rawId = String(body?.identifier || body?.email || body?.matricule || '').trim();
    const phoneInput = String(body?.phoneInput || '').trim();
    const nameInput = String(body?.nameInput || '').trim();
    const newPass = String(body?.newPass || '').trim();

    if (!rawId || newPass.length < 4) {
      return jsonResponse({ success: false, message: 'Identifiant ou nouveau mot de passe invalide (min 4 caractères).' }, 400);
    }

    const oauthToken = await getServiceAccountTokenOptional(env);
    const { studentDoc } = await resolveStudentByIdentifierAdmin(env, oauthToken, rawId);
    if (!studentDoc) {
      return jsonResponse({ success: false, message: 'Compte introuvable.' }, 404);
    }

    if (studentDoc.data.isBlocked) {
      return jsonResponse(
        {
          success: false,
          message:
            "⚠️ Compte verrouillé pour sécurité. Présentez votre carte d'étudiant à l'administration CROU Korhogo.",
        },
        403
      );
    }

    const regPhone = String(studentDoc.data.phone || '');
    const regName = String(studentDoc.data.displayName || '');
    const hasPhone = regPhone.trim().length >= 8;

    let identityOk = false;
    if (hasPhone) {
      const regDigits = regPhone.replace(/\D/g, '').slice(-8);
      const inDigits = phoneInput.replace(/\D/g, '').slice(-8);
      if (inDigits.length >= 8 && inDigits === regDigits) {
        identityOk = true;
      }
    }

    if (!identityOk && nameInput.length >= 3 && regName) {
      const normalizeName = (str: string) =>
        str.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
      const cleanIn = normalizeName(nameInput);
      const cleanAcc = normalizeName(regName);
      const inputParts = cleanIn.split(/\s+/).filter((p) => p.length >= 2);
      const accParts = cleanAcc.split(/\s+/).filter((p) => p.length >= 2);
      const matchedParts = inputParts.filter((ip) => accParts.some((ap) => ap === ip || (ip.length >= 4 && ap.includes(ip))));
      if (
        cleanIn === cleanAcc ||
        (cleanIn.length >= 5 && cleanAcc.includes(cleanIn)) ||
        (accParts.length >= 2 && matchedParts.length >= 2) ||
        (!hasPhone && matchedParts.length >= 1)
      ) {
        identityOk = true;
      }
    }

    if (!identityOk) {
      return jsonResponse(
        {
          success: false,
          message: hasPhone
            ? 'Le numéro de téléphone (ou nom complet) ne correspond pas au compte enregistré.'
            : 'Le nom complet saisi ne correspond pas au titulaire enregistré pour ce compte.',
        },
        403
      );
    }

    const nowIso = new Date().toISOString();
    const updatedPhone = phoneInput || regPhone || undefined;
    await vaultPutDoc(
      env,
      'students',
      studentDoc.docId,
      {
        passwordHash: newPass,
        ...(updatedPhone ? { phone: updatedPhone } : {}),
        lastPasswordReset: nowIso,
        lastSync: nowIso,
      },
      { merge: true }
    );

    const canonicalMat = String(studentDoc.data.matricule || studentDoc.docId).toUpperCase();
    const mergedTickets = await collectAndReconcileStudentTickets({
      env,
      oauthToken,
      studentDoc,
      canonicalMatricule: canonicalMat,
      fbUid: isRealFbUid(studentDoc.data.firebaseUid, canonicalMat)
        ? String(studentDoc.data.firebaseUid)
        : null,
    });

    const pTag = await shortPassTag(newPass);
    const syncToken = await signSyncToken(env, canonicalMat, pTag);

    const safeUser: Record<string, any> = {
      ...studentDoc.data,
      matricule: canonicalMat,
      uid: studentDoc.data.uid || canonicalMat,
      role: studentDoc.data.role || 'student',
      savedTickets: mergedTickets,
      ...(updatedPhone ? { phone: updatedPhone } : {}),
    };
    delete safeUser.passwordHash;

    return jsonResponse({
      success: true,
      syncToken,
      message: 'Accès activé et mot de passe sécurisé avec succès !',
      user: safeUser,
    });
  } catch (err: any) {
    return jsonResponse({ success: false, message: err?.message || 'Erreur serveur.' }, 500);
  }
}

async function handleAdminStudentsGet(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'admin');
  if (blocked) return blocked;

  try {
    const oauthToken = await getServiceAccountTokenOptional(env);
    const adminCheck = await verifyAdminAuth(request, env, oauthToken);
    if (!adminCheck.ok) {
      return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 401);
    }

    const docs = await vaultListCollection(env, oauthToken, 'students', 2000);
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

async function handleAdminFraudLogsRequest(request: Request, env: any): Promise<Response> {
  if (request.method === 'GET') {
    const blocked = await rateLimit(env, request, 'admin');
    if (blocked) return blocked;

    try {
      const oauthToken = await getServiceAccountTokenOptional(env);
      const adminCheck = await verifyAdminAuth(request, env, oauthToken);
      if (!adminCheck.ok) {
        return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 401);
      }

      const docs = await vaultListCollection(env, oauthToken, 'fraud_logs', 200);
      const logs = docs.map((d) => d.data);
      return jsonResponse({ success: true, logs });
    } catch (err: any) {
      return jsonResponse({ success: false, error: err?.message || 'Erreur lecture fraudes.' }, 500);
    }
  }

  if (request.method === 'POST') {
    const blocked = await rateLimit(env, request, 'login');
    if (blocked) return blocked;

    try {
      const body: any = await request.json().catch(() => null);
      if (!body || !body.reason) {
        return jsonResponse({ success: false, error: 'Données log fraude invalides.' }, 400);
      }
      const id = String(body.id || `fraud_${Math.random().toString(36).substring(2, 9)}_${Date.now()}`);
      const payload = {
        id,
        matricule: String(body.matricule || 'INCONNU').slice(0, 60),
        studentName: String(body.studentName || 'Étudiant').slice(0, 120),
        ticketNumber: String(body.ticketNumber || 'INCONNU').slice(0, 80),
        reason: String(body.reason).slice(0, 350),
        timestamp: String(body.timestamp || new Date().toLocaleString('fr-FR', { timeZone: 'Africa/Abidjan' })),
        severity: ['low', 'medium', 'critical'].includes(String(body.severity)) ? String(body.severity) : 'medium',
      };
      await vaultPutDoc(env, 'fraud_logs', id, payload);
      return jsonResponse({ success: true, id });
    } catch (err: any) {
      return jsonResponse({ success: false, error: err?.message || 'Erreur enregistrement fraude.' }, 500);
    }
  }

  return jsonResponse({ success: false, error: 'Méthode non autorisée.' }, 405);
}

async function handleAdminLedgerRequest(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'admin');
  if (blocked) return blocked;

  try {
    const oauthToken = await getServiceAccountTokenOptional(env);
    const adminCheck = await verifyAdminAuth(request, env, oauthToken);
    if (!adminCheck.ok) {
      return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 401);
    }

    const url = new URL(request.url);
    const todayStr = getAbidjanDateString();

    if (request.method === 'GET') {
      const includeArchives = url.searchParams.get('archives') === '1';
      const todayDoc = await vaultGetDoc(env, oauthToken, 'daily_ledgers', todayStr);
      const archiveDocs = includeArchives
        ? await vaultListCollection(env, oauthToken, 'daily_archives', 200)
        : [];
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
        const todayDoc = await vaultGetDoc(env, oauthToken, 'daily_ledgers', todayStr);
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
        await vaultCommit(env, [
          { type: 'put', col: 'daily_archives', docId: `${todayStr}_${Date.now()}`, data: archived },
          { type: 'put', col: 'daily_ledgers', docId: todayStr, data: fresh },
        ]);
        return jsonResponse({ success: true, ledger: fresh, archived });
      }

      if (body?.action === 'record_validation' && body?.ticket) {
        const updated = await updateDailyLedgerOnScanServer(env, oauthToken, body.ticket);
        return jsonResponse({ success: true, ledger: updated });
      }

      if (body?.action === 'record_sale') {
        const qty = Math.max(1, Math.min(200, Number(body?.quantity || 1)));
        const price = Math.max(100, Number(body?.pricePerTicket || 200));
        const updated = await updateDailyLedgerOnSaleServer(env, oauthToken, qty, price);
        return jsonResponse({ success: true, ledger: updated });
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
    const oauthToken = await getServiceAccountTokenOptional(env);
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

    const { studentDoc } = await resolveStudentDocByMatriculeAdmin(env, oauthToken, matriculeInput);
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

      const ops: VaultCommitOp[] = [
        ...newTickets.map((t): VaultCommitOp => ({
          type: 'put',
          col: 'tickets',
          docId: String(t.ticketNumber),
          data: sanitizeMealTicketForFirestore(t),
          ifNotExists: true,
        })),
        {
          type: 'put',
          col: 'students',
          docId: studentDoc.docId,
          data: { savedTickets: merged, lastOrder: nowIso, lastSync: nowIso },
          merge: true,
        },
      ];

      await vaultCommit(env, ops);
      await updateDailyLedgerOnSaleServer(env, oauthToken, qty, 200);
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
      await vaultPutDoc(env, 'students', studentDoc.docId, patch, { merge: true });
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
      await vaultPutDoc(
        env,
        'students',
        studentDoc.docId,
        { passwordHash: newPassword, lastPasswordReset: nowIso, lastSync: nowIso },
        { merge: true }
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

async function handleAdminStorageStatusGet(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'admin');
  if (blocked) return blocked;

  try {
    const oauthToken = await getServiceAccountTokenOptional(env);
    const adminCheck = await verifyAdminAuth(request, env, oauthToken);
    if (!adminCheck.ok) {
      return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 401);
    }

    const status = await getVaultStorageStatus(env);
    return jsonResponse({ success: true, ...status });
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || 'Erreur statut stockage.' }, 500);
  }
}

async function handleAdminMigrateFromFirestorePost(request: Request, env: any): Promise<Response> {
  const blocked = await rateLimit(env, request, 'admin');
  if (blocked) return blocked;

  try {
    const oauthToken = await getServiceAccountTokenOptional(env);
    const adminCheck = await verifyAdminAuth(request, env, oauthToken);
    if (!adminCheck.ok) {
      return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 401);
    }

    if (!oauthToken) {
      return jsonResponse(
        {
          success: false,
          error: 'Compte de service Firebase non configuré sur Cloudflare Workers pour importer les anciennes données.',
        },
        400
      );
    }

    const body: any = await request.json().catch(() => ({}));
    const result = await migrateAllFirestoreCollectionsToVault(env, oauthToken, {
      force: Boolean(body?.force),
    });

    try {
      if (typeof caches !== 'undefined' && (caches as any).default) {
        await Promise.allSettled([
          (caches as any).default.delete(DISHES_CACHE_KEY),
          (caches as any).default.delete(PUSH_STATS_CACHE_KEY),
        ]);
      }
    } catch {}

    return jsonResponse(result, 200);
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || 'Erreur migration.' }, 500);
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
    '/api/admin/storage-status',
    '/api/admin/migrate-from-firestore',
    '/api/payments/claim',
    '/api/tickets/validate',
    '/api/student/lookup',
    '/api/student/update-profile',
    '/api/student/email-login',
    '/api/student/email-register',
    '/api/student/firebase-sync',
    '/api/student/pin',
    '/api/student/recovery-lookup',
    '/api/student/recovery-reset',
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
  if (url.pathname === '/api/student/email-login' && request.method === 'POST') {
    return handleStudentEmailLoginPost(request, env);
  }
  if (url.pathname === '/api/student/email-register' && request.method === 'POST') {
    return handleStudentEmailRegisterPost(request, env);
  }
  if (url.pathname === '/api/student/firebase-sync' && request.method === 'POST') {
    return handleStudentFirebaseSyncPost(request, env);
  }
  if (url.pathname === '/api/student/pin' && request.method === 'POST') {
    return handleStudentPinPost(request, env);
  }
  if (url.pathname === '/api/student/recovery-lookup' && request.method === 'POST') {
    return handleStudentRecoveryLookupPost(request, env);
  }
  if (url.pathname === '/api/student/recovery-reset' && request.method === 'POST') {
    return handleStudentRecoveryResetPost(request, env);
  }
  if (url.pathname === '/api/admin/students' && request.method === 'GET') {
    return handleAdminStudentsGet(request, env);
  }
  if (url.pathname === '/api/admin/fraud-logs') {
    return handleAdminFraudLogsRequest(request, env);
  }
  if (url.pathname === '/api/admin/ledger') {
    return handleAdminLedgerRequest(request, env);
  }
  if (url.pathname === '/api/admin/student-action' && request.method === 'POST') {
    return handleAdminStudentActionPost(request, env);
  }
  if (url.pathname === '/api/admin/storage-status' && request.method === 'GET') {
    return handleAdminStorageStatusGet(request, env);
  }
  if (url.pathname === '/api/admin/migrate-from-firestore' && request.method === 'POST') {
    return handleAdminMigrateFromFirestorePost(request, env);
  }

  return jsonResponse({ success: false, error: 'Méthode non autorisée.' }, 405);
}
