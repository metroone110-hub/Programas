import { doc, getDoc, getDocFromServer, setDoc, updateDoc, deleteDoc, collection, getDocs, query, where, limit, onSnapshot, runTransaction } from 'firebase/firestore';
import type { User as FirebaseUser } from 'firebase/auth';
import { auth, db, OperationType, handleFirestoreError } from './firebase';
import { UserProfile, MealTicket } from '../types';
import { checkPaymentStatus } from './dexpayPayment';
import {
  signInWithGoogleFirebase,
  signUpWithFirebaseEmail,
  signInWithFirebaseEmail,
  savePendingFirebaseMeta,
  peekPendingFirebaseMeta,
  clearPendingFirebaseMeta,
  signOutFirebase,
  getFirebaseIdToken
} from './firebaseAuthClient';
import { 
  fetchStudentRest, 
  saveStudentRest, 
  patchStudentFieldsRest,
  fetchStudentTicketsRest, 
  saveTicketRest,
  fetchTicketRest,
  fetchTicketScanLockRest,
  fetchPaymentClaimRest,
  atomicCommitRest,
  saveFraudLogRest,
  fetchFraudLogsRest,
  fetchStudentDirectoryRest,
  saveStudentDirectoryRest,
  FirestoreQuotaError,
  markFirestoreQuotaExceeded,
  isQuotaExceededResponse
} from './firestoreRestClient';
import { subscribeLiveEvents } from './liveSync';
import { enqueueOfflineAction } from './offlineSyncQueue';

const STORAGE_KEY = 'crou_user_profile';

const ADMIN_TOKEN_KEY = 'crou_admin_token';

export function getAdminToken(): string | null {
  try {
    return localStorage.getItem(ADMIN_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function saveAdminToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(ADMIN_TOKEN_KEY, token);
    else localStorage.removeItem(ADMIN_TOKEN_KEY);
  } catch {}
}

export async function buildAdminHeaders(): Promise<Record<string, string> | null> {
  const headers: Record<string, string> = {};
  const adminTok = getAdminToken();
  if (adminTok) headers['X-Admin-Token'] = adminTok;
  try {
    await (auth as any).authStateReady?.();
  } catch {}
  try {
    if (auth.currentUser && auth.currentUser.emailVerified) {
      const fbTok = await auth.currentUser.getIdToken();
      if (fbTok) headers['Authorization'] = `Bearer ${fbTok}`;
    }
  } catch {}
  return headers['X-Admin-Token'] || headers['Authorization'] ? headers : null;
}

export interface StudentCoordinates {
  displayName: string;
  matricule: string;
  email?: string;
  phone?: string;
  campus?: string;
  university?: string;
  photoURL?: string;
  authProvider?: string;
}

const REGISTRY_STORAGE_KEY = 'crou_all_registered_students';
const FRAUD_LOGS_STORAGE_KEY = 'crou_fraud_audit_logs';
const TRANSFERRED_OUT_STORAGE_KEY = 'crou_transferred_out_map';

export interface FraudAuditLog {
  id: string;
  matricule: string;
  studentName: string;
  ticketNumber: string;
  reason: string;
  timestamp: string;
  severity: 'low' | 'medium' | 'critical';
  resolved?: boolean;
}

// Registry of registered students
const INITIAL_DEMO_STUDENTS: UserProfile[] = [];

export function getLocalUserProfile(): UserProfile | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function saveLocalUserProfile(profile: UserProfile | null): void {
  if (!profile) {
    localStorage.removeItem(STORAGE_KEY);
  } else {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
    if (profile.role === 'student' && profile.matricule) {
      updateStudentInLocalRegistry(profile);
      try {
        localStorage.setItem(`crou_student_vault_${profile.matricule.toUpperCase()}`, JSON.stringify(profile.savedTickets || []));
      } catch {}
    }
  }
}

function getLocalStudentsRegistry(): Record<string, UserProfile & { passwordHash?: string }> {
  try {
    const raw = localStorage.getItem(REGISTRY_STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function updateStudentInLocalRegistry(profile: UserProfile, _password?: string): void {
  if (!profile.matricule) return;
  const registry = getLocalStudentsRegistry();
  const mat = profile.matricule.toUpperCase();
  const existing = registry[mat] || {};
  const nextEntry: Record<string, any> = {
    ...existing,
    ...profile
  };
  delete nextEntry.passwordHash;
  registry[mat] = nextEntry as UserProfile;
  localStorage.setItem(REGISTRY_STORAGE_KEY, JSON.stringify(registry));
}

export function sanitizeMatriculeId(matricule: string): string {
  const cleaned = (matricule || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_');
  return cleaned.slice(0, 120) || 'UNKNOWN';
}

/**
 * Déduplication stricte des tickets en liant à la fois ticketNumber ET id
 * pour qu'un même ticket ne puisse JAMAIS apparaître en double même s'il a été indexé par ses deux clés.
 * Préserve toujours de manière irrévocable le statut 'used' et l'appartenance la plus récente.
 */
export function deduplicateTickets(tickets: MealTicket[]): MealTicket[] {
  const canonicalMap = new Map<string, MealTicket>();
  const aliasToCanonical = new Map<string, string>();

  for (const t of tickets || []) {
    if (!t || (!t.ticketNumber && !t.id)) continue;
    const tNum = t.ticketNumber ? String(t.ticketNumber).trim() : '';
    const tId = t.id ? String(t.id).trim() : '';

    let canonicalKey = (tNum && aliasToCanonical.get(tNum)) || (tId && aliasToCanonical.get(tId));
    if (!canonicalKey) {
      canonicalKey = tNum || tId;
    }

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
        usedTime: prev.usedTime || t.usedTime
      });
    }
  }

  return Array.from(canonicalMap.values());
}

// Registre PERSISTANT (mémoire + localStorage) des tickets transférés hors d'un matricule
// Empêche toute réinjection même après rechargement de l'app ou sync tardive
const transferredOutMemory = new Map<string, number>();

function loadTransferredOutStorage(): Record<string, number> {
  try {
    const raw = localStorage.getItem(TRANSFERRED_OUT_STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function markTicketTransferredOut(ticket: MealTicket, fromMatricule?: string) {
  const matScope = (fromMatricule || '').trim().toUpperCase();
  const nowTs = Date.now();
  const store = loadTransferredOutStorage();

  const keys = [ticket.ticketNumber?.trim(), ticket.id?.trim()].filter(Boolean) as string[];
  for (const k of keys) {
    const scoped = matScope ? `${matScope}::${k}` : k;
    transferredOutMemory.set(scoped, nowTs);
    store[scoped] = nowTs;
  }

  try {
    // Garder les 200 entrées les plus récentes
    const entries = Object.entries(store).sort((a, b) => b[1] - a[1]).slice(0, 200);
    localStorage.setItem(TRANSFERRED_OUT_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {}
}

function clearTicketTransferredOut(ticket: MealTicket, forMatricule?: string) {
  const matScope = (forMatricule || '').trim().toUpperCase();
  const store = loadTransferredOutStorage();
  const keys = [ticket.ticketNumber?.trim(), ticket.id?.trim()].filter(Boolean) as string[];
  for (const k of keys) {
    const scoped = matScope ? `${matScope}::${k}` : k;
    transferredOutMemory.delete(scoped);
    delete store[scoped];
    transferredOutMemory.delete(k);
    delete store[k];
  }
  try {
    localStorage.setItem(TRANSFERRED_OUT_STORAGE_KEY, JSON.stringify(store));
  } catch {}
}

function isTicketTransferredOutFor(ticket: MealTicket, matricule?: string): boolean {
  const matScope = (matricule || '').trim().toUpperCase();
  const store = loadTransferredOutStorage();
  const keys = [ticket.ticketNumber?.trim(), ticket.id?.trim()].filter(Boolean) as string[];
  const ticketTxAt = ticket.transferredAt ? Date.parse(ticket.transferredAt) : 0;

  for (const k of keys) {
    const scoped = matScope ? `${matScope}::${k}` : k;
    const outTs = Math.max(transferredOutMemory.get(scoped) || 0, store[scoped] || 0);
    if (outTs > 0) {
      // Ne réaccepter que si le ticket a été re-transféré PLUS TARD explicitement vers ce matricule
      const isReReceivedLater =
        Boolean(ticket.transferredTo) &&
        matScope !== '' &&
        ticket.transferredTo!.toUpperCase() === matScope &&
        ticketTxAt > outTs;
      if (!isReReceivedLater) return true;
    }
  }
  return false;
}

/**
 * Inscription Simple Étudiant sans Google :
 * Numéro de Matricule + Mot de passe + Nom
 * Les tickets et données sont garantis stockés intégralement dans Firestore !
 */
export async function registerStudentWithMatricule(_data: {
  matricule: string;
  name: string;
  password: string;
  ufr?: string;
  phone?: string;
}): Promise<{ success: boolean; user?: UserProfile; error?: string }> {
  return {
    success: false,
    error:
      "L'inscription locale par matricule seul est désactivée afin de garantir vos tickets sur le serveur en ligne. Connectez-vous avec Google ou inscrivez-vous par E-mail vérifié + Matricule."
  };
}

/**
 * Synchronise uniquement les métadonnées des comptes locaux absents du cloud vers Firestore.
 * GARANTIE ANTI-FRAUDE : N'écrase JAMAIS savedTickets dans Firestore depuis le cache local d'un appareil !
 */
export async function syncAllLocalAccountsToFirestore(): Promise<void> {
  // Les comptes sont désormais stockés de façon illimitée sur Cloudflare SQLite (ProgramasVault).
  // Cette fonction est conservée uniquement pour compatibilité ascendante.
  return;
}

export interface RecoveryAccountInfo {
  matricule: string;
  maskedName: string;
  rawDisplayName: string;
  hasPhone: boolean;
  maskedPhone?: string;
  rawPhone?: string;
  campus?: string;
  maskedEmail?: string;
  requiresEmailOtp?: boolean;
}

export function maskStudentName(name: string): string {
  if (!name) return 'É••••••';
  return name.split(' ').map(part => {
    if (part.length <= 1) return part;
    if (part.length === 2) return part[0] + '•';
    return part[0] + '•'.repeat(Math.min(part.length - 2, 4)) + part[part.length - 1];
  }).join(' ');
}

export function maskPhoneNumber(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return '•• •• ••';
  const last2 = digits.slice(-2);
  const first2 = digits.slice(0, 2);
  return `${first2} •• •• •• ${last2}`;
}

/**
 * Recherche sécurisée d'un compte étudiant pour la récupération de mot de passe
 */
export async function lookupStudentForRecovery(
  identifier: string,
  turnstileToken?: string
): Promise<{
  success: boolean;
  message?: string;
  account?: RecoveryAccountInfo;
}> {
  const rawTrimmed = (identifier || '').trim();
  const isEmail = rawTrimmed.includes('@');
  const cleanIdentifier = isEmail ? rawTrimmed.toLowerCase() : rawTrimmed.toUpperCase();
  const cleanMatricule = cleanIdentifier;
  if (!cleanIdentifier || cleanIdentifier.length < 3) {
    return { success: false, message: 'Veuillez saisir votre adresse e-mail ou votre numéro de matricule.' };
  }

  // 0. Voie principale serveur Cloudflare SQLite (/api/student/recovery-lookup)
  let workerUnavailable = false;
  try {
    const apiRes = await fetch('/api/student/recovery-lookup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: cleanIdentifier,
        matricule: cleanIdentifier,
        ...(turnstileToken ? { 'cf-turnstile-response': turnstileToken } : {})
      })
    });
    const ct = apiRes.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      const data: any = await apiRes.json().catch(() => null);
      if (apiRes.ok && data?.success && data?.account) {
        return { success: true, account: data.account as RecoveryAccountInfo };
      }
      if (apiRes.status === 429 || (data && (typeof data.success === 'boolean' || data.message || data.error))) {
        return {
          success: false,
          message: data?.message || data?.error || `Aucun compte étudiant trouvé pour le matricule "${cleanMatricule}".`
        };
      }
    } else {
      workerUnavailable = true;
    }
  } catch {
    workerUnavailable = true;
  }

  if (!workerUnavailable) {
    return {
      success: false,
      message: `Aucun compte étudiant trouvé pour le matricule "${cleanMatricule}".`
    };
  }

  const safeId = sanitizeMatriculeId(cleanMatricule);
  let studentData: any = null;

  // 1. Check Local Registry
  const registry = getLocalStudentsRegistry();
  if (registry[cleanMatricule]) {
    studentData = registry[cleanMatricule];
  }

  // 2. Check Firestore via SDK (fallback dev local sans Worker)
  if (!studentData) {
    try {
      const sRef = doc(db, 'students', safeId);
      const snap = await getDoc(sRef);
      if (snap.exists()) {
        studentData = snap.data();
      }
    } catch (e) {
      console.warn('Firestore lookup error:', e);
    }
  }

  // 3. Check Firestore via REST
  if (!studentData) {
    try {
      const restDoc = await fetchStudentRest(cleanMatricule);
      if (restDoc) {
        studentData = restDoc;
      }
    } catch {}
  }

  if (!studentData) {
    return {
      success: false,
      message: `Aucun compte étudiant trouvé pour le matricule "${cleanMatricule}". Vérifiez votre saisie ou créez un compte dans l'onglet Inscription.`
    };
  }

  const rawName = studentData.displayName || studentData.name || 'Étudiant UPGC';
  const rawPhone = studentData.phone || '';
  const hasPhone = Boolean(rawPhone && rawPhone.trim().length >= 8);

  return {
    success: true,
    account: {
      matricule: cleanMatricule,
      maskedName: maskStudentName(rawName),
      rawDisplayName: rawName,
      hasPhone,
      maskedPhone: hasPhone ? maskPhoneNumber(rawPhone) : undefined,
      rawPhone,
      campus: studentData.campus || studentData.ufr || 'Campus UPGC Korhogo'
    }
  };
}

/**
 * Réinitialisation sécurisée avec vérification anti-usurpation d'identité
 */
export async function verifyAndResetStudentPassword(params: {
  matricule: string;
  phoneInput?: string;
  nameInput?: string;
  otpCode?: string;
  securityCodeInput?: string;
  expectedSecurityCode?: string;
  newPass: string;
  turnstileToken?: string;
}): Promise<{ success: boolean; message: string; user?: UserProfile }> {
  const rawId = (params.matricule || '').trim();
  const isEmailId = rawId.includes('@');
  const cleanMatricule = isEmailId ? rawId.toLowerCase() : rawId.toUpperCase();
  const cleanNewPass = (params.newPass || '').trim();

  if (!cleanMatricule) {
    return { success: false, message: 'Identifiant ou matricule manquant.' };
  }
  if (!cleanNewPass || cleanNewPass.length < 4) {
    return { success: false, message: 'Le mot de passe doit comporter au moins 4 caractères.' };
  }

  // 1. Vérification du code de sécurité CROU à 6 chiffres
  if (params.expectedSecurityCode) {
    const inputCode = (params.securityCodeInput || '').replace(/\D/g, '');
    const expected = (params.expectedSecurityCode || '').replace(/\D/g, '');
    if (!inputCode || inputCode !== expected) {
      return { success: false, message: 'Code de sécurité CROU incorrect. Veuillez saisir le code à 6 chiffres généré.' };
    }
  }

  // 2. Voie principale serveur Cloudflare SQLite (/api/student/recovery-reset)
  let workerUnavailable = false;
  try {
    const apiRes = await fetch('/api/student/recovery-reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: cleanMatricule,
        matricule: cleanMatricule,
        phoneInput: params.phoneInput,
        nameInput: params.nameInput,
        ...(params.otpCode ? { otpCode: params.otpCode } : {}),
        ...(params.turnstileToken ? { 'cf-turnstile-response': params.turnstileToken } : {}),
        newPass: cleanNewPass
      })
    });
    const ct = apiRes.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      const data: any = await apiRes.json().catch(() => null);
      if (apiRes.ok && data?.success && data?.user) {
        const nextUser: UserProfile = {
          ...data.user,
          matricule: String(data.user.matricule || cleanMatricule).toUpperCase(),
          savedTickets: deduplicateTickets(Array.isArray(data.user.savedTickets) ? data.user.savedTickets : [])
        };
        if (data.syncToken) {
          saveSyncToken(nextUser.matricule || cleanMatricule, String(data.syncToken));
        }
        try {
          localStorage.setItem(`crou_student_vault_${nextUser.matricule}`, JSON.stringify(nextUser.savedTickets));
        } catch {}
        updateStudentInLocalRegistry(nextUser, cleanNewPass);
        saveLocalUserProfile(nextUser);
        return {
          success: true,
          message: data.message || 'Mot de passe sécurisé et réinitialisé avec succès ! Connexion immédiate...',
          user: nextUser
        };
      }
      if (data && typeof data.success === 'boolean') {
        return {
          success: false,
          message: data.message || 'Impossible de réinitialiser le mot de passe.'
        };
      }
    } else {
      workerUnavailable = true;
    }
  } catch {
    workerUnavailable = true;
  }

  if (!workerUnavailable) {
    return { success: false, message: 'Réponse serveur invalide lors de la réinitialisation.' };
  }

  // Fallback dev local sans Worker
  const lookup = await lookupStudentForRecovery(cleanMatricule);
  if (!lookup.success || !lookup.account) {
    return { success: false, message: lookup.message || 'Compte introuvable.' };
  }

  const account = lookup.account;

  // Vérification d'identité : Téléphone ou Nom complet
  if (account.hasPhone && account.rawPhone) {
    const regDigits = account.rawPhone.replace(/\D/g, '').slice(-8);
    const inDigits = (params.phoneInput || '').replace(/\D/g, '').slice(-8);
    if (!inDigits || inDigits.length < 8 || inDigits !== regDigits) {
      const cleanInputName = (params.nameInput || '').trim().toLowerCase();
      const cleanAccountName = (account.rawDisplayName || '').trim().toLowerCase();
      const nameMatch = cleanInputName && cleanAccountName && (
        cleanAccountName.includes(cleanInputName) || cleanInputName.includes(cleanAccountName)
      );
      if (!nameMatch) {
        return { 
          success: false, 
          message: 'Le numéro de téléphone saisi ne correspond pas à celui lié à ce compte. Saisissez votre numéro exact ou votre nom complet.' 
        };
      }
    }
  } else {
    const cleanInputName = (params.nameInput || '').trim().toLowerCase();
    const cleanAccountName = (account.rawDisplayName || '').trim().toLowerCase();
    if (!cleanInputName || cleanInputName.length < 2) {
      return { 
        success: false, 
        message: 'Veuillez saisir votre Nom complet tel qu\'enregistré pour confirmer que vous êtes le titulaire.' 
      };
    }

    const inputParts = cleanInputName.split(/\s+/).filter(p => p.length >= 2);
    const accountParts = cleanAccountName.split(/\s+/).filter(p => p.length >= 2);
    const hasOverlap = inputParts.some(ip => accountParts.some(ap => ap.includes(ip) || ip.includes(ap)));

    if (!hasOverlap && !cleanAccountName.includes(cleanInputName)) {
      return {
        success: false,
        message: 'Le nom saisi ne correspond pas au titulaire enregistré pour ce matricule. Tentative de réinitialisation refusée.'
      };
    }
  }

  const safeId = sanitizeMatriculeId(cleanMatricule);
  const updatedPhone = params.phoneInput?.trim() || account.rawPhone || '';

  try {
    const sRef = doc(db, 'students', safeId);
    await setDoc(sRef, {
      passwordHash: cleanNewPass,
      phone: updatedPhone || undefined,
      lastPasswordReset: new Date().toISOString()
    }, { merge: true });
  } catch (err) {
    console.warn('Firestore password reset note:', err);
  }

  const registry = getLocalStudentsRegistry();
  const existing = registry[cleanMatricule] || {};
  registry[cleanMatricule] = {
    ...existing,
    matricule: cleanMatricule,
    displayName: account.rawDisplayName || existing.displayName || 'Étudiant UPGC',
    passwordHash: cleanNewPass,
    phone: updatedPhone || existing.phone,
    lastPasswordReset: new Date().toISOString()
  };

  try {
    localStorage.setItem(REGISTRY_STORAGE_KEY, JSON.stringify(registry));
  } catch {}

  const updatedProfile: UserProfile = {
    uid: existing.uid || cleanMatricule,
    matricule: cleanMatricule,
    displayName: account.rawDisplayName || existing.displayName || 'Étudiant UPGC',
    email: existing.email || `${cleanMatricule.toLowerCase()}@upgc.ci`,
    role: 'student',
    balance: existing.balance || 0,
    savedTickets: existing.savedTickets || [],
    campus: existing.campus || account.campus || 'Campus UPGC Korhogo',
    university: 'Université Peleforo Gbon Coulibaly (UPGC)',
    phone: updatedPhone || undefined
  };

  saveLocalUserProfile(updatedProfile);

  return {
    success: true,
    message: 'Mot de passe sécurisé et réinitialisé avec succès ! Connexion immédiate...',
    user: updatedProfile
  };
}

/**
 * Réinitialisation du mot de passe étudiant (Rétro-compatible)
 */
export async function resetStudentPassword(
  matricule: string,
  newPass: string
): Promise<{ success: boolean; message: string; user?: UserProfile }> {
  const cleanMat = (matricule || '').trim().toUpperCase();
  const cleanNewPass = (newPass || '').trim();
  if (!cleanMat || cleanNewPass.length < 4) {
    return { success: false, message: 'Matricule ou mot de passe invalide (min 4 caractères).' };
  }
  try {
    const adminHeaders = await buildAdminHeaders();
    if (adminHeaders) {
      const apiRes = await fetch('/api/admin/student-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...adminHeaders },
        body: JSON.stringify({
          action: 'reset_password',
          matricule: cleanMat,
          newPassword: cleanNewPass
        })
      });
      if ((apiRes.headers.get('content-type') || '').includes('application/json')) {
        const data: any = await apiRes.json();
        if (apiRes.ok && data?.success) {
          return { success: true, message: data.message || `Mot de passe réinitialisé pour ${cleanMat}.` };
        }
        if (apiRes.status !== 404) {
          return { success: false, message: data?.error || 'Impossible de réinitialiser le mot de passe.' };
        }
      }
    }
  } catch {}
  return verifyAndResetStudentPassword({
    matricule: cleanMat,
    newPass: cleanNewPass
  });
}

/**
 * Connexion Multi-Appareils Étudiant par Matricule & Mot de passe
 * RÈGLE ABSOLUE : Les tickets achetés sont TOUJOURS conservés et restaurés !
 */
const SYNC_TOKEN_PREFIX = 'crou_sync_token_';

export function getSavedSyncToken(matricule?: string): string | null {
  if (!matricule) return null;
  try {
    return localStorage.getItem(`${SYNC_TOKEN_PREFIX}${matricule.trim().toUpperCase()}`);
  } catch {
    return null;
  }
}

export function saveSyncToken(matricule: string, token: string): void {
  if (!matricule || !token) return;
  try {
    localStorage.setItem(`${SYNC_TOKEN_PREFIX}${matricule.trim().toUpperCase()}`, token);
  } catch {}
}

export async function loginStudentWithMatricule(
  matricule: string,
  password: string,
  turnstileToken?: string
): Promise<{ success: boolean; user?: UserProfile; needsVaultPasswordSetup?: boolean; error?: string }> {
  const cleanMatricule = (matricule || '').trim().toUpperCase();
  const cleanPass = (password || '').trim();

  if (!cleanMatricule) {
    return { success: false, error: 'Veuillez saisir votre numéro de matricule.' };
  }
  if (!cleanPass) {
    return { success: false, error: 'Veuillez saisir votre mot de passe.' };
  }

  // Voie serveur prioritaire : vérifie le mot de passe + récupère les tickets transférés même sans session Google
  try {
    const apiRes = await fetch('/api/student/matricule-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        matricule: cleanMatricule,
        password: cleanPass,
        ...(turnstileToken ? { 'cf-turnstile-response': turnstileToken } : {})
      })
    });
    const ct = apiRes.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      const apiData: any = await apiRes.json().catch(() => null);
      if (apiRes.ok && apiData?.success && apiData?.user) {
        const canonicalMat = String(apiData.user.matricule || cleanMatricule).trim().toUpperCase();
        if (apiData.syncToken) {
          saveSyncToken(canonicalMat, String(apiData.syncToken));
        }
        const mergedTickets = deduplicateTickets(
          Array.isArray(apiData.user.savedTickets) ? apiData.user.savedTickets : []
        );
        const studentProfile: UserProfile = {
          uid: apiData.user.uid || canonicalMat,
          matricule: canonicalMat,
          email: apiData.user.email || `${canonicalMat.toLowerCase()}@upgc.ci`,
          displayName: apiData.user.displayName || `Étudiant UPGC (${canonicalMat})`,
          role: 'student',
          balance: typeof apiData.user.balance === 'number' ? apiData.user.balance : 0,
          savedTickets: mergedTickets,
          university: apiData.user.university || 'Université Peleforo Gbon Coulibaly (UPGC)',
          campus: apiData.user.campus || 'Campus UPGC Korhogo',
          phone: apiData.user.phone,
          isBlocked: false,
          pinSalt: apiData.user.pinSalt || undefined,
          pinHash: apiData.user.pinHash || undefined,
          pinFails: typeof apiData.user.pinFails === 'number' ? apiData.user.pinFails : 0,
          createdAt: apiData.user.createdAt || new Date().toISOString()
        };
        const scopeId = sanitizeMatriculeId(canonicalMat);
        try {
          if (studentProfile.pinSalt && studentProfile.pinHash) {
            localStorage.setItem(`programas_pin_${scopeId}`, JSON.stringify({ salt: studentProfile.pinSalt, hash: studentProfile.pinHash }));
          } else {
            localStorage.removeItem(`programas_pin_${scopeId}`);
          }
          if (studentProfile.pinFails && studentProfile.pinFails > 0) {
            localStorage.setItem(`programas_pin_fails_${scopeId}`, String(studentProfile.pinFails));
          } else {
            localStorage.removeItem(`programas_pin_fails_${scopeId}`);
          }
        } catch {}
        updateStudentInLocalRegistry(studentProfile, cleanPass);
        saveLocalUserProfile(studentProfile);
        try {
          localStorage.setItem(`crou_student_vault_${canonicalMat}`, JSON.stringify(mergedTickets));
        } catch {}
        return { success: true, user: studentProfile };
      }
      if (apiRes.status === 429 || (apiData && (typeof apiData.success === 'boolean' || apiData.error || apiData.message))) {
        return {
          success: false,
          needsVaultPasswordSetup: Boolean(apiData?.needsVaultPasswordSetup),
          error: apiData?.error || apiData?.message || 'Identifiants invalides.'
        };
      }
    }
  } catch (apiErr) {
    console.warn('Worker matricule login fallback:', apiErr);
  }

  // 1. Look up in Firestore (REST + SDK) and local registry
  let restStudent: (UserProfile & { passwordHash?: string }) | null = null;
  let sdkStudent: (UserProfile & { passwordHash?: string }) | null = null;
  const safeId = sanitizeMatriculeId(cleanMatricule);

  try {
    restStudent = await fetchStudentRest(cleanMatricule);
  } catch (restErr) {
    console.warn('REST lookup error:', restErr);
  }

  try {
    const studentRef = doc(db, 'students', safeId);
    const snap = await getDoc(studentRef);
    if (snap.exists()) {
      sdkStudent = snap.data() as any;
    }
  } catch (err) {
    console.warn('Firestore SDK lookup note:', err);
  }

  const localRegistry = getLocalStudentsRegistry();
  const localAccount = localRegistry[cleanMatricule];

  const baseStudent = sdkStudent || restStudent || localAccount || null;

  // Strict Account Existence Check: Must exist in Firestore or Local Registry!
  if (!baseStudent) {
    return {
      success: false,
      error: `Aucun compte étudiant trouvé avec le matricule ${cleanMatricule}. Veuillez d'abord vous inscrire dans l'onglet "Inscription".`
    };
  }

  // Fusion sécurisée des champs critiques (isBlocked & PIN cloud)
  // RÈGLE : si le cloud (REST ou SDK) indique isBlocked: true, le compte est STRICTEMENT bloqué
  // Si le cloud indique explicitement isBlocked === false (débloqué par Admin), le cloud fait foi sur le cache local!
  const cloudHasBlockInfo = restStudent !== null || sdkStudent !== null;
  const isBlockedInCloud = Boolean(restStudent?.isBlocked) || Boolean(sdkStudent?.isBlocked);
  const effectiveIsBlocked = cloudHasBlockInfo ? isBlockedInCloud : Boolean(localAccount?.isBlocked);

  const effectivePinSalt = sdkStudent?.pinSalt || restStudent?.pinSalt || (!cloudHasBlockInfo ? localAccount?.pinSalt : undefined);
  const effectivePinHash = sdkStudent?.pinHash || restStudent?.pinHash || (!cloudHasBlockInfo ? localAccount?.pinHash : undefined);
  const effectivePinFails = cloudHasBlockInfo
    ? Math.max(sdkStudent?.pinFails || 0, restStudent?.pinFails || 0)
    : (localAccount?.pinFails || 0);

  // Strict Security Check: Compte verrouillé suite à 5 tentatives PIN erronées (déblocage Admin uniquement)
  if (effectiveIsBlocked) {
    try {
      localStorage.removeItem('crou_remembered_matricule');
      localStorage.removeItem('crou_remembered_password');
    } catch {}
    return {
      success: false,
      error: `⚠️ Compte verrouillé pour sécurité : 5 tentatives de code PIN erronées détectées. Aucune récupération en ligne possible. Présentez votre carte d'étudiant à l'administration CROU Korhogo pour déblocage.`
    };
  }

  // Strict Password Verification (fail-closed if no verifiable password hash exists):
  const targetPass = (sdkStudent?.passwordHash || restStudent?.passwordHash || localAccount?.passwordHash || '').trim();
  let isPasswordMatch = false;

  if (targetPass && !targetPass.startsWith('pbkdf2$')) {
    isPasswordMatch = targetPass === cleanPass;
  }

  if (!isPasswordMatch) {
    return {
      success: false,
      error: 'Mot de passe incorrect pour ce matricule. En cas d\'oubli, veuillez vous adresser directement à l\'administration CROU.'
    };
  }

  const target = baseStudent;

  // 3. MULTI-DEVICE TICKET RETRIEVAL (avec vérification stricte d'appartenance et zéro réinjection après transfert):
  const cloudStudentDoc = restStudent || sdkStudent;
  const firestoreDocTickets: MealTicket[] = Array.isArray(cloudStudentDoc?.savedTickets)
    ? cloudStudentDoc.savedTickets
    : [];

  const cloudTransferredOutSet = new Set<string>(
    Array.isArray((cloudStudentDoc as any)?.transferredOutSerials)
      ? (cloudStudentDoc as any).transferredOutSerials.map((s: any) => String(s).toUpperCase())
      : []
  );

  let restTickets: MealTicket[] = [];
  try {
    restTickets = await fetchStudentTicketsRest(cleanMatricule, target.uid);
  } catch {}

  const unpaddedMatricule = cleanMatricule.replace(/^0+/, '');
  const zeroPaddedMatricule = '0' + unpaddedMatricule;
  const firestoreCollectionTickets: MealTicket[] = [];
  try {
    const matriculeVariants = Array.from(new Set([cleanMatricule, unpaddedMatricule, zeroPaddedMatricule]));
    for (const matVar of matriculeVariants) {
      const tQuery = query(collection(db, 'tickets'), where('studentMatricule', '==', matVar));
      const tSnap = await getDocs(tQuery);
      tSnap.forEach(d => {
        firestoreCollectionTickets.push(d.data() as MealTicket);
      });
    }
  } catch (err) {
    console.warn('Firestore tickets query note:', err);
  }

  // Ne consulter le coffre-fort local QUE si le cloud n'a pas pu répondre (mode hors-ligne)
  let vaultTickets: MealTicket[] = [];
  if (!cloudStudentDoc) {
    try {
      const rawVault = localStorage.getItem(`crou_student_vault_${cleanMatricule}`);
      if (rawVault) vaultTickets = JSON.parse(rawVault);
    } catch {}
  }

  const belongsToStudent = (t: MealTicket) => {
    if (!t) return false;
    if (isTicketTransferredOutFor(t, cleanMatricule)) return false;
    const tSerial = (t.ticketNumber || '').trim().toUpperCase();
    // Si ce serial a été transféré hors du compte ET que le ticket n'indique pas un retour explicite vers nous
    if (
      tSerial &&
      cloudTransferredOutSet.has(tSerial) &&
      t.transferredTo?.toUpperCase() !== cleanMatricule &&
      t.transferredTo?.toUpperCase() !== unpaddedMatricule &&
      t.transferredTo?.toUpperCase() !== zeroPaddedMatricule
    ) {
      return false;
    }
    if (t.studentMatricule) {
      const owner = t.studentMatricule.toUpperCase();
      if (owner !== cleanMatricule && owner !== unpaddedMatricule && owner !== zeroPaddedMatricule) {
        return false;
      }
    }
    return true;
  };

  // Deduplicate first across all collection docs, keeping canonical ownership, THEN filter
  const allCloudCandidates = deduplicateTickets([
    ...firestoreDocTickets,
    ...restTickets,
    ...firestoreCollectionTickets,
    ...vaultTickets
  ]);

  // Double-vérification serveur pour tout ticket qui n'était PAS dans cloudStudentDoc.savedTickets (ex: vieux doc tkt_...)
  const cloudDocKeys = new Set(firestoreDocTickets.map(t => (t.ticketNumber || t.id || '').trim()).filter(Boolean));
  const verifiedTickets: MealTicket[] = [];
  for (const t of allCloudCandidates) {
    if (!belongsToStudent(t)) continue;
    if (cloudStudentDoc && t.ticketNumber && !cloudDocKeys.has(t.ticketNumber)) {
      try {
        const canonical = await fetchTicketRest(t.ticketNumber);
        if (canonical) {
          const canonicalOwner = (canonical.studentMatricule || '').toUpperCase();
          if (canonicalOwner && canonicalOwner !== cleanMatricule && canonicalOwner !== unpaddedMatricule && canonicalOwner !== zeroPaddedMatricule) {
            continue;
          }
          verifiedTickets.push(canonical.status === 'used' ? canonical : t);
          continue;
        }
      } catch {}
    }
    verifiedTickets.push(t);
  }

  const mergedTickets = deduplicateTickets(verifiedTickets);

  const canonicalMatricule = (target.matricule || cleanMatricule).trim().toUpperCase();

  const studentProfile: UserProfile = {
    uid: target.uid || canonicalMatricule,
    matricule: canonicalMatricule,
    email: target.email || `${canonicalMatricule.toLowerCase()}@upgc.ci`,
    displayName: target.displayName || `Étudiant UPGC (${canonicalMatricule})`,
    role: 'student',
    balance: typeof target.balance === 'number' ? target.balance : 0,
    savedTickets: mergedTickets,
    university: target.university || 'Université Peleforo Gbon Coulibaly (UPGC)',
    campus: target.campus || 'Campus UPGC Korhogo',
    phone: target.phone,
    isBlocked: false,
    pinSalt: effectivePinSalt || undefined,
    pinHash: effectivePinHash || undefined,
    pinFails: effectivePinFails,
    createdAt: target.createdAt || new Date().toISOString()
  };

  // Synchroniser le cache PIN local avec le PIN du compte cloud (empêche le contournement multi-appareils/reload)
  try {
    const scopeId = sanitizeMatriculeId(canonicalMatricule);
    if (effectivePinSalt && effectivePinHash) {
      localStorage.setItem(`programas_pin_${scopeId}`, JSON.stringify({ salt: effectivePinSalt, hash: effectivePinHash }));
    } else {
      localStorage.removeItem(`programas_pin_${scopeId}`);
    }
    if (effectivePinFails > 0) {
      localStorage.setItem(`programas_pin_fails_${scopeId}`, String(effectivePinFails));
    } else {
      localStorage.removeItem(`programas_pin_fails_${scopeId}`);
    }
  } catch {}

  const finalPassword = cleanPass;
  updateStudentInLocalRegistry(studentProfile, finalPassword);
  saveLocalUserProfile(studentProfile);
  try {
    localStorage.setItem(`crou_student_vault_${canonicalMatricule}`, JSON.stringify(mergedTickets));
  } catch {}

  // Sync back to Firestore uniquement si session Firebase Auth vérifiée
  if (auth.currentUser?.emailVerified) {
    try {
      patchStudentFieldsRest(canonicalMatricule, { lastLogin: new Date().toISOString() }).catch(() => {});
    } catch {}
  }

  return { success: true, user: studentProfile };
}

/**
 * Connexion Administration CROU (vérification serveur /api/admin/login uniquement)
 */
export function verifyAdminCredentials(_username: string, _password: string): boolean {
  // Vérification strictement côté serveur Cloudflare (/api/admin/login)
  return false;
}

export async function loginAdminDirect(
  username: string,
  password: string,
  turnstileToken?: string
): Promise<{
  success: boolean;
  requiresPassvoice2fa?: boolean;
  pending2faToken?: string;
  externalUserId?: string;
  userPreview?: { displayName?: string; email?: string };
  user?: UserProfile;
  error?: string;
}> {
  const cleanUser = (username || '').trim();
  const cleanPass = (password || '').trim();

  if (!cleanUser || !cleanPass) {
    return { success: false, error: 'Identifiant et mot de passe administrateur requis.' };
  }

  // Authentification 100% serveur Cloudflare (/api/admin/login -> adminToken HMAC signé)
  try {
    const res = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: cleanUser,
        password: cleanPass,
        ...(turnstileToken ? { 'cf-turnstile-response': turnstileToken } : {})
      })
    });
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      const data: any = await res.json();
      if (res.ok && data?.success && data?.requiresPassvoice2fa && data?.pending2faToken) {
        return {
          success: true,
          requiresPassvoice2fa: true,
          pending2faToken: String(data.pending2faToken),
          externalUserId: String(data.externalUserId || 'crouk_admin'),
          userPreview: data.userPreview,
        };
      }
      if (res.ok && data?.success && data?.adminToken && data?.user) {
        saveAdminToken(String(data.adminToken));
        saveLocalUserProfile(data.user);
        return { success: true, user: data.user };
      }
      return {
        success: false,
        error: data?.error || data?.message || 'Identifiant ou mot de passe administrateur incorrect.'
      };
    }
    return {
      success: false,
      error: 'Service administrateur indisponible. Vérifiez votre connexion.'
    };
  } catch (err) {
    console.warn('Worker /api/admin/login error:', err);
    return {
      success: false,
      error: 'Impossible de joindre le serveur. Vérifiez votre connexion.'
    };
  }
}

function buildGeneratedMealTickets(
  student: UserProfile,
  canonicalMatricule: string,
  items: Array<{ dishId: string; dishName: string; quantity: number; mealType: 'dejeuner' | 'diner'; canteenId: string; canteenName: string }>,
  paymentClaimId?: string
): MealTicket[] {
  const generatedTickets: MealTicket[] = [];
  const now = new Date();
  const dateStr = now.toLocaleDateString('fr-FR');
  const timeStr = now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const activeFbUid = auth.currentUser?.uid || (student as any).firebaseUid || student.uid || canonicalMatricule;

  items.forEach(item => {
    for (let i = 0; i < item.quantity; i++) {
      const serial = `CROUK-2026-${Math.floor(100000 + Math.random() * 900000)}`;
      const newTicket: any = {
        id: 'tkt_' + Math.random().toString(36).substring(2, 10),
        ticketNumber: serial,
        firebaseUid: activeFbUid,
        studentId: activeFbUid,
        studentName: student.displayName || `Étudiant ${canonicalMatricule}`,
        studentMatricule: canonicalMatricule,
        canteenId: item.canteenId,
        canteenName: item.canteenName,
        dishName: item.dishName,
        mealType: item.mealType,
        date: dateStr,
        price: 200, // Toujours 200 FCFA !
        status: 'valid',
        qrCodeData: `https://crou.ci/verify?tkt=${serial}&mat=${canonicalMatricule}`,
        purchaseTime: timeStr
      };
      if (paymentClaimId) {
        newTicket.paymentClaimId = paymentClaimId;
      }
      generatedTickets.push(newTicket as MealTicket);
    }
  });

  return generatedTickets;
}

/**
 * Achat par lot ou panier de tickets (Garanti à 200 FCFA par ticket !)
 * Synchronisation atomique Firestore Multi-Appareils (résout le matricule canonique)
 */
export async function purchaseTicketsBatch(
  student: UserProfile,
  items: Array<{ dishId: string; dishName: string; quantity: number; mealType: 'dejeuner' | 'diner'; canteenId: string; canteenName: string }>
): Promise<{ success: boolean; updatedUser: UserProfile; generatedTickets: MealTicket[] }> {
  const rawMat = (student.matricule || student.uid || 'UPGC-2026').trim().toUpperCase();
  const activeFbUid = auth.currentUser?.uid || (student as any).firebaseUid || student.uid || rawMat;
  let freshStudent: (UserProfile & { passwordHash?: string }) | null = null;
  try {
    freshStudent = await fetchStudentRest(rawMat);
  } catch {}

  const canonicalMat = (freshStudent?.matricule || rawMat).trim().toUpperCase();
  const safeId = sanitizeMatriculeId(canonicalMat);
  const generatedTickets = buildGeneratedMealTickets(student, canonicalMat, items);

  const cloudTickets = Array.isArray(freshStudent?.savedTickets)
    ? freshStudent!.savedTickets
    : (student.savedTickets || []);

  const allTickets = deduplicateTickets([...generatedTickets, ...cloudTickets]);
  const updatedUser: UserProfile = {
    ...student,
    matricule: canonicalMat,
    savedTickets: allTickets
  };

  const restWrites = [
    ...generatedTickets.map(t => ({
      collection: 'tickets',
      docId: t.ticketNumber,
      data: t as Record<string, any>
    })),
    {
      collection: 'students',
      docId: safeId,
      data: {
        uid: updatedUser.uid || activeFbUid,
        firebaseUid: activeFbUid,
        matricule: canonicalMat,
        displayName: updatedUser.displayName || `Étudiant ${canonicalMat}`,
        role: updatedUser.role || 'student',
        savedTickets: allTickets,
        lastOrder: new Date().toISOString()
      },
      updateMask: ['uid', 'firebaseUid', 'matricule', 'displayName', 'role', 'savedTickets', 'lastOrder']
    }
  ];

  let persisted = false;
  const commitRes = await atomicCommitRest(restWrites);
  if (commitRes.ok) {
    persisted = true;
  } else {
    try {
      await runTransaction(db, async (tx) => {
        const sRef = doc(db, 'students', safeId);
        const sSnap = await tx.get(sRef);
        const existingSaved = sSnap.exists() && Array.isArray((sSnap.data() as any).savedTickets)
          ? (sSnap.data() as any).savedTickets
          : (student.savedTickets || []);
        const txAll = deduplicateTickets([...generatedTickets, ...existingSaved]);
        updatedUser.savedTickets = txAll;

        for (const t of generatedTickets) {
          tx.set(doc(db, 'tickets', t.ticketNumber), t, { merge: true });
        }
        tx.set(sRef, {
          uid: updatedUser.uid || activeFbUid,
          firebaseUid: activeFbUid,
          matricule: canonicalMat,
          displayName: updatedUser.displayName || `Étudiant ${canonicalMat}`,
          role: updatedUser.role || 'student',
          savedTickets: txAll,
          lastOrder: new Date().toISOString()
        }, { merge: true });
      });
      persisted = true;
    } catch (err) {
      console.warn('Firestore sync batch transaction error:', err);
    }
  }

  if (persisted) {
    saveLocalUserProfile(updatedUser);
    try {
      localStorage.setItem(`crou_student_vault_${canonicalMat}`, JSON.stringify(updatedUser.savedTickets));
    } catch {}
  }

  return { success: persisted, updatedUser, generatedTickets };
}

/**
 * DÉLIVRANCE STRICTEMENT CONDITIONNÉE AU PAIEMENT EFFECTIF DEXPAY :
 * - Vérifie auprès de l'API DexPay que le statut réel est STRICTEMENT confirmé payé.
 * - Exécute EN UNE SEULE TRANSACTION ATOMIQUE INDIVISIBLE :
 *   1) Verrou immuable `payment_claims/{claimId}` (`exists: false`)
 *   2) Création des tickets `tickets/{ticketNumber}`
 *   3) Mise à jour `students/{canonicalSafeId}.savedTickets` (ou `.balance`)
 * - Ainsi, même si l'utilisateur ferme et balaye l'application immédiatement après le paiement,
 *   soit TOUT est enregistré dans Firestore, soit le verrou n'est pas consommé et l'app réessaiera
 *   automatiquement à la réouverture.
 */
export async function claimPaymentAndIssueTickets(params: {
  paymentId?: string;
  reference: string;
  expectedAmount: number;
  student: UserProfile;
  items?: Array<{ dishId: string; dishName: string; quantity: number; mealType: 'dejeuner' | 'diner'; canteenId: string; canteenName: string }>;
}): Promise<{
  success: boolean;
  alreadyClaimed?: boolean;
  serverRecorded?: boolean;
  error?: string;
  updatedUser?: UserProfile;
  generatedTickets?: MealTicket[];
}> {
  const claimVerificationKey = (params.paymentId || params.reference || '').trim();
  const claimSafeId = sanitizeMatriculeId(claimVerificationKey);
  if (!claimVerificationKey || !claimSafeId) {
    return { success: false, error: 'Identifiant de paiement manquant. Aucun ticket généré.' };
  }

  // 0. Voie principale 100% Backend : POST /api/payments/claim (Service Account Firestore)
  try {
    try {
      await (auth as any).authStateReady?.();
    } catch {}

    const reqHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
    if (auth.currentUser) {
      const fbTok = await auth.currentUser.getIdToken().catch(() => null);
      if (fbTok) reqHeaders['Authorization'] = `Bearer ${fbTok}`;
    }
    const studentMatForToken = (params.student?.matricule || params.student?.uid || '').trim().toUpperCase();
    const syncTok = getSavedSyncToken(studentMatForToken);

    const apiRes = await fetch('/api/payments/claim', {
      method: 'POST',
      headers: reqHeaders,
      body: JSON.stringify({
        paymentId: params.paymentId || params.reference,
        reference: params.reference || params.paymentId,
        expectedAmount: params.expectedAmount,
        student: params.student,
        items: params.items,
        ...(syncTok ? { syncToken: syncTok } : {})
      })
    });

    if ((apiRes.headers.get('content-type') || '').includes('application/json')) {
      const apiData: any = await apiRes.json().catch(() => null);
      if (apiRes.ok && apiData?.success) {
        const nextUser: UserProfile = apiData.updatedUser
          ? {
              ...params.student,
              ...apiData.updatedUser,
              savedTickets: deduplicateTickets(
                Array.isArray(apiData.savedTickets)
                  ? apiData.savedTickets
                  : apiData.updatedUser.savedTickets || []
              )
            }
          : {
              ...params.student,
              savedTickets: deduplicateTickets(
                Array.isArray(apiData.savedTickets) ? apiData.savedTickets : (params.student.savedTickets || [])
              )
            };

        saveLocalUserProfile(nextUser);
        if (nextUser.matricule) {
          try {
            localStorage.setItem(`crou_student_vault_${nextUser.matricule.toUpperCase()}`, JSON.stringify(nextUser.savedTickets));
          } catch {}
        }
        return {
          success: true,
          alreadyClaimed: Boolean(apiData.alreadyClaimed),
          serverRecorded: true,
          updatedUser: nextUser,
          generatedTickets: Array.isArray(apiData.generatedTickets) ? apiData.generatedTickets : undefined
        };
      }
      if (apiRes.status !== 404 && apiData?.error) {
        return {
          success: false,
          alreadyClaimed: Boolean(apiData.alreadyClaimed),
          error: String(apiData.error)
        };
      }
    }
  } catch (backendErr) {
    console.warn('Worker /api/payments/claim fallback check:', backendErr);
  }

  const verificationKey = (params.paymentId || params.reference || '').trim();
  const claimId = sanitizeMatriculeId(params.paymentId || params.reference || '');

  if (!verificationKey || !claimId) {
    return { success: false, error: 'Identifiant de paiement manquant. Aucun ticket généré.' };
  }

  // 1. Vérification OBLIGATOIRE du paiement effectif auprès de DexPay
  const liveStatus = await checkPaymentStatus(verificationKey, params.reference);
  if (liveStatus !== 'success') {
    const fallbackStatus = params.reference && params.reference !== verificationKey
      ? await checkPaymentStatus(params.reference, params.reference)
      : liveStatus;
    if (fallbackStatus !== 'success') {
      return {
        success: false,
        error:
          fallbackStatus === 'failed'
            ? 'Le paiement a été refusé ou annulé. Aucun ticket généré.'
            : 'Le paiement n\'est pas encore confirmé par Wave / Mobile Money. Aucun ticket généré tant que le règlement n\'est pas effectué.'
      };
    }
  }

  // 2. Résoudre le profil canonique Firestore (gère les zéros initiaux ex: 01601834 vs 1601834)
  const rawMat = (params.student.matricule || params.student.uid || 'UPGC-2026').trim().toUpperCase();
  let freshStudent: (UserProfile & { passwordHash?: string }) | null = null;
  try {
    freshStudent = await fetchStudentRest(rawMat);
  } catch {}
  if (!freshStudent) {
    try {
      const sSnap = await getDocFromServer(doc(db, 'students', sanitizeMatriculeId(rawMat)));
      if (sSnap.exists()) freshStudent = sSnap.data() as any;
    } catch {}
  }

  const canonicalMat = (freshStudent?.matricule || rawMat).trim().toUpperCase();
  const safeId = sanitizeMatriculeId(canonicalMat);

  // Vérifier si la transaction a déjà été délivrée sur le serveur
  const existingClaim = await fetchPaymentClaimRest(claimId).catch(() => null);
  if (existingClaim) {
    return {
      success: false,
      alreadyClaimed: true,
      error: 'Ce paiement a déjà validé et délivré ses tickets.'
    };
  }

  if (!auth.currentUser || !auth.currentUser.emailVerified) {
    return {
      success: false,
      error: 'Connectez-vous avec Google ou votre adresse e-mail pour sécuriser vos tickets.'
    };
  }
  const activeFbUid = auth.currentUser.uid;

  const hasItems = Boolean(params.items && params.items.length > 0);
  const generatedTickets = hasItems
    ? buildGeneratedMealTickets(params.student, canonicalMat, params.items!, claimId)
    : [];

  const existingCloudTickets = Array.isArray(freshStudent?.savedTickets)
    ? freshStudent!.savedTickets
    : (params.student.savedTickets || []);
  const existingOutSet = new Set<string>(
    Array.isArray((freshStudent as any)?.transferredOutSerials)
      ? (freshStudent as any).transferredOutSerials.map((s: any) => String(s).toUpperCase())
      : []
  );

  // Filtrer d'éventuels anciens tickets sortis puis fusionner avec les nouveaux
  const cleanedCloudTickets = existingCloudTickets.filter(t => {
    if (!t) return false;
    const s = (t.ticketNumber || '').trim().toUpperCase();
    return !(s && existingOutSet.has(s) && t.transferredTo?.toUpperCase() !== canonicalMat);
  });

  const allTickets = hasItems
    ? deduplicateTickets([...generatedTickets, ...cleanedCloudTickets])
    : deduplicateTickets(cleanedCloudTickets);

  const nextBalance = hasItems
    ? (typeof freshStudent?.balance === 'number' ? freshStudent.balance : (params.student.balance || 0))
    : ((typeof freshStudent?.balance === 'number' ? freshStudent.balance : (params.student.balance || 0)) + (params.expectedAmount || 0));

  const nowIso = new Date().toISOString();
  const claimPayload: Record<string, any> = {
    paymentId: verificationKey,
    reference: params.reference || verificationKey,
    firebaseUid: activeFbUid,
    studentMatricule: canonicalMat,
    amount: Math.max(200, params.expectedAmount || 200),
    claimedAt: nowIso,
    issuedTicketNumbers: generatedTickets.map(t => t.ticketNumber)
  };

  const updatedUser: UserProfile & { firebaseUid?: string } = {
    ...(freshStudent || params.student),
    uid: freshStudent?.uid || params.student.uid || activeFbUid,
    firebaseUid: activeFbUid,
    matricule: canonicalMat,
    displayName: params.student.displayName || freshStudent?.displayName || `Étudiant ${canonicalMat}`,
    role: (freshStudent?.role || params.student.role || 'student') as any,
    balance: nextBalance,
    savedTickets: allTickets
  };

  // 3. COMMIT ATOMIQUE UNIQUE INDIVISIBLE (payment_claims + tickets/* + students/*)
  let committedOnServer = false;

  const studentWriteData = hasItems
    ? {
        uid: updatedUser.uid,
        firebaseUid: activeFbUid,
        matricule: canonicalMat,
        displayName: updatedUser.displayName,
        email: updatedUser.email || auth.currentUser.email || `${canonicalMat.toLowerCase()}@upgc.ci`,
        role: updatedUser.role || 'student',
        balance: typeof freshStudent?.balance === 'number' ? freshStudent.balance : 0,
        savedTickets: allTickets,
        lastClaimId: claimId,
        lastOrder: nowIso,
        lastSync: nowIso
      }
    : {
        uid: updatedUser.uid,
        firebaseUid: activeFbUid,
        matricule: canonicalMat,
        displayName: updatedUser.displayName,
        role: updatedUser.role || 'student',
        balance: nextBalance,
        lastClaimId: claimId,
        lastSync: nowIso
      };

  const restWrites: any[] = [
    {
      collection: 'payment_claims',
      docId: claimId,
      data: claimPayload,
      preconditionExists: false
    },
    ...generatedTickets.map(t => ({
      collection: 'tickets',
      docId: t.ticketNumber,
      data: t as Record<string, any>,
      preconditionExists: false
    })),
    {
      collection: 'students',
      docId: safeId,
      data: studentWriteData,
      updateMask: Object.keys(studentWriteData)
    }
  ];

  const commitRes = await atomicCommitRest(restWrites);
  if (commitRes.conflict) {
    return {
      success: false,
      alreadyClaimed: true,
      error: 'Ce paiement a déjà validé et délivré ses tickets.'
    };
  }
  if (commitRes.ok) {
    committedOnServer = true;
  }

  // Fallback SDK transaction (tout ou rien) si REST commit n'a pas abouti
  if (!committedOnServer) {
    try {
      await runTransaction(db, async (tx) => {
        const claimRef = doc(db, 'payment_claims', claimId);
        const studentRef = doc(db, 'students', safeId);
        const [claimSnap, studentSnap] = await Promise.all([
          tx.get(claimRef),
          tx.get(studentRef)
        ]);

        if (claimSnap.exists()) {
          throw new Error('ALREADY_CLAIMED');
        }

        const sData = studentSnap.exists() ? (studentSnap.data() as any) : null;
        const txBaseTickets: MealTicket[] = Array.isArray(sData?.savedTickets)
          ? sData.savedTickets
          : cleanedCloudTickets;
        const txAllTickets = hasItems
          ? deduplicateTickets([...generatedTickets, ...txBaseTickets])
          : deduplicateTickets(txBaseTickets);
        const txBalance = hasItems
          ? (typeof sData?.balance === 'number' ? sData.balance : 0)
          : ((typeof sData?.balance === 'number' ? sData.balance : (params.student.balance || 0)) + (params.expectedAmount || 0));

        updatedUser.savedTickets = txAllTickets;
        updatedUser.balance = txBalance;

        tx.set(claimRef, claimPayload);
        for (const t of generatedTickets) {
          tx.set(doc(db, 'tickets', t.ticketNumber), t, { merge: true });
        }
        tx.set(
          studentRef,
          hasItems
            ? {
                uid: updatedUser.uid,
                firebaseUid: activeFbUid,
                matricule: canonicalMat,
                displayName: updatedUser.displayName,
                email: updatedUser.email || auth.currentUser?.email || `${canonicalMat.toLowerCase()}@upgc.ci`,
                role: updatedUser.role || 'student',
                balance: txBalance,
                savedTickets: txAllTickets,
                lastClaimId: claimId,
                lastOrder: nowIso,
                lastSync: nowIso
              }
            : {
                uid: updatedUser.uid,
                firebaseUid: activeFbUid,
                matricule: canonicalMat,
                displayName: updatedUser.displayName,
                role: updatedUser.role || 'student',
                balance: txBalance,
                lastClaimId: claimId,
                lastSync: nowIso
              },
          { merge: true }
        );
      });
      committedOnServer = true;
    } catch (txErr: any) {
      if (String(txErr?.message || '').includes('ALREADY_CLAIM')) {
        return {
          success: false,
          alreadyClaimed: true,
          error: 'Ce paiement a déjà validé et délivré ses tickets.'
        };
      }
      console.warn('Claim transaction error:', txErr);
    }
  }

  if (!committedOnServer) {
    return {
      success: false,
      error:
        "Connexion instable ou session expirée : vos tickets n'ont pas encore pu être enregistrés sur le serveur. Ils seront récupérés automatiquement dès que la connexion sera rétablie."
    };
  }

  // S'assurer que l'annuaire non-PII contient bien le matricule & firebaseUid pour futurs transferts
  saveStudentDirectoryRest({
    matricule: canonicalMat,
    displayName: updatedUser.displayName,
    campus: updatedUser.campus,
    firebaseUid: activeFbUid
  }).catch(() => {});

  // 4. Commit serveur 100% confirmé : persister dans le cache local immédiatement
  saveLocalUserProfile(updatedUser);
  try {
    localStorage.setItem(`crou_student_vault_${canonicalMat}`, JSON.stringify(updatedUser.savedTickets));
  } catch {}

  return {
    success: true,
    updatedUser,
    generatedTickets: hasItems ? generatedTickets : undefined
  };
}

/**
 * Attribuer manuellement des tickets repas à un étudiant par son matricule (Administration CROU)
 */
export async function grantTicketsToMatricule(
  matricule: string,
  quantity: number = 3,
  dishName: string = 'Plat Resto U Complet (CROU-K)'
): Promise<{ success: boolean; message: string; tickets: MealTicket[] }> {
  const cleanMat = (matricule || '').trim().toUpperCase();
  const safeId = sanitizeMatriculeId(cleanMat);

  let workerUnavailable = false;
  try {
    const adminHeaders = await buildAdminHeaders();
    if (adminHeaders) {
      const apiRes = await fetch('/api/admin/student-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...adminHeaders },
        body: JSON.stringify({
          action: 'grant_tickets',
          matricule: cleanMat,
          quantity,
          dishName
        })
      });
      const ct = apiRes.headers.get('content-type') || '';
      if (ct.includes('application/json')) {
        const data: any = await apiRes.json().catch(() => null);
        if (apiRes.ok && data?.success) {
          const issued = Array.isArray(data.generatedTickets)
            ? data.generatedTickets
            : Array.isArray(data.tickets)
            ? data.tickets
            : [];
          const active = getLocalUserProfile();
          if (active && active.matricule?.toUpperCase() === cleanMat) {
            const nextTickets = Array.isArray(data.savedTickets)
              ? deduplicateTickets(data.savedTickets)
              : deduplicateTickets([...issued, ...(active.savedTickets || [])]);
            saveLocalUserProfile({ ...active, savedTickets: nextTickets });
          }
          return {
            success: true,
            message: data.message || `${quantity} ticket(s) attribué(s) avec succès à ${cleanMat} !`,
            tickets: issued
          };
        }
        if (apiRes.status === 404 && !data) {
          workerUnavailable = true;
        } else {
          return { success: false, message: data?.error || "Échec de l'attribution.", tickets: [] };
        }
      } else {
        workerUnavailable = true;
      }
    }
  } catch {
    workerUnavailable = true;
  }

  if (!workerUnavailable) {
    return { success: false, message: "Session Administrateur CROU requise pour attribuer des tickets.", tickets: [] };
  }

  // 1. Récupérer l'étudiant (serveur en priorité)
  let student: UserProfile | null = await fetchStudentRest(cleanMat).catch(() => null);
  if (!student) {
    try {
      const sSnap = await getDocFromServer(doc(db, 'students', safeId));
      if (sSnap.exists()) {
        student = sSnap.data() as UserProfile;
      }
    } catch {}
  }

  if (!student) {
    const registry = getLocalStudentsRegistry();
    if (registry[cleanMat]) {
      student = registry[cleanMat];
    }
  }

  const now = new Date();
  const dateStr = now.toLocaleDateString('fr-FR');
  const timeStr = now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

  const generatedTickets: MealTicket[] = [];
  for (let i = 0; i < quantity; i++) {
    const random6 = Math.floor(100000 + Math.random() * 900000);
    const serial = `CROUK-2026-${random6}`;
    const newTicket: MealTicket = {
      id: 'tkt_' + Math.random().toString(36).substring(2, 10),
      ticketNumber: serial,
      studentId: student?.uid || `stu_${cleanMat}`,
      studentName: student?.displayName || `Étudiant ${cleanMat}`,
      studentMatricule: cleanMat,
      canteenId: 'resto-1',
      canteenName: 'Restaurant Universitaire UPGC',
      dishName: dishName,
      mealType: 'dejeuner',
      date: dateStr,
      price: 200,
      status: 'valid',
      qrCodeData: `https://crou.ci/verify?tkt=${serial}&mat=${cleanMat}`,
      purchaseTime: timeStr
    };
    generatedTickets.push(newTicket);
  }

  const allTickets = deduplicateTickets([...generatedTickets, ...(student?.savedTickets || [])]);
  const updatedStudent: UserProfile = {
    ...(student || {}),
    uid: student?.uid || `stu_${cleanMat}`,
    displayName: student?.displayName || `Étudiant ${cleanMat}`,
    email: student?.email || `${cleanMat}@crou-korhogo.ci`,
    role: 'student',
    balance: student?.balance ?? 0,
    matricule: cleanMat,
    savedTickets: allTickets,
    createdAt: student?.createdAt || new Date().toISOString()
  };

  saveLocalUserProfile(updatedStudent);
  try {
    localStorage.setItem(`crou_student_vault_${cleanMat}`, JSON.stringify(allTickets));
  } catch {}

  try {
    for (const t of generatedTickets) {
      saveTicketRest(t).catch(() => {});
      await setDoc(doc(db, 'tickets', t.ticketNumber), t, { merge: true });
    }
    saveStudentRest(updatedStudent).catch(() => {});
    await setDoc(doc(db, 'students', safeId), updatedStudent, { merge: true });
  } catch (err) {
    console.warn('Grant tickets error:', err);
  }

  return {
    success: true,
    message: `${quantity} ticket(s) attribué(s) avec succès à ${updatedStudent.displayName} (${cleanMat}) !`,
    tickets: generatedTickets
  };
}

const inFlightTicketSyncMap = new Map<string, Promise<UserProfile>>();
const lastTicketSyncAtMap = new Map<string, number>();
const TICKET_SYNC_COOLDOWN_MS = 45_000;

function isQuotaErrLike(err: any): boolean {
  if (!err) return false;
  if (err instanceof FirestoreQuotaError || err?.status === 429) return true;
  const code = String(err?.code || '').toLowerCase();
  const msg = String(err?.message || '').toUpperCase();
  return code === 'resource-exhausted' || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('QUOTA');
}

/**
 * Synchronisation en arrière-plan des tickets depuis Firestore
 * RÈGLE : Ne réinjecte JAMAIS un ticket qui a été transféré hors du compte ou déjà scanné,
 * et ne vide JAMAIS les tickets locaux en cas d'erreur quota (429 RESOURCE_EXHAUSTED).
 */
export async function syncStudentTicketsWithFirestore(
  user: UserProfile,
  options?: { force?: boolean }
): Promise<UserProfile> {
  if (!user.matricule) return user;
  const cleanMatricule = user.matricule.toUpperCase();

  if (!options?.force) {
    const existingPromise = inFlightTicketSyncMap.get(cleanMatricule);
    if (existingPromise) return existingPromise;

    const lastAt = lastTicketSyncAtMap.get(cleanMatricule) || 0;
    if (lastAt && Date.now() - lastAt < TICKET_SYNC_COOLDOWN_MS) {
      return user;
    }
  }

  const task = (async (): Promise<UserProfile> => {
    const unpaddedMatricule = cleanMatricule.replace(/^0+/, '');
    const zeroPaddedMatricule = '0' + unpaddedMatricule;
    const safeId = sanitizeMatriculeId(cleanMatricule);

    try {
      try {
        await (auth as any).authStateReady?.();
      } catch {}

      let idToken: string | null = null;
      if (auth.currentUser && auth.currentUser.emailVerified) {
        idToken = await auth.currentUser.getIdToken().catch(() => null);
      }

      let syncToken = !idToken ? getSavedSyncToken(cleanMatricule) : null;
      if (!idToken && !syncToken) {
        try {
          const remMat = (localStorage.getItem('crou_remembered_matricule') || '').trim().toUpperCase();
          const remPass = (localStorage.getItem('crou_remembered_password') || '').trim();
          if (remMat && remPass && remMat.replace(/^0+/, '') === unpaddedMatricule) {
            const mRes = await fetch('/api/student/matricule-login', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ matricule: cleanMatricule, password: remPass })
            });
            if (mRes.status === 429) {
              markFirestoreQuotaExceeded('matricule_login');
              return user;
            }
            if (mRes.ok && (mRes.headers.get('content-type') || '').includes('application/json')) {
              const mData: any = await mRes.json().catch(() => null);
              if (mData?.success && mData?.syncToken) {
                syncToken = String(mData.syncToken);
                saveSyncToken(cleanMatricule, syncToken);
              }
            }
          }
        } catch {}
      }

      let workerUnavailable = false;
      if (idToken || syncToken) {
        try {
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (idToken) headers['Authorization'] = `Bearer ${idToken}`;
          const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const timer = ctrl ? setTimeout(() => ctrl.abort(), 12_000) : null;
          let syncRes: Response;
          try {
            syncRes = await fetch('/api/tickets/sync', {
              method: 'POST',
              headers,
              body: JSON.stringify({
                matricule: cleanMatricule,
                ...(syncToken ? { syncToken } : {})
              }),
              ...(ctrl ? { signal: ctrl.signal } : {})
            });
          } finally {
            if (timer) clearTimeout(timer);
          }

          const ct = syncRes.headers.get('content-type') || '';
          const sData: any = ct.includes('application/json') ? await syncRes.json().catch(() => null) : null;
          if (syncRes.status === 429 || sData?.quotaExceeded || isQuotaExceededResponse(syncRes.status, sData?.error || '')) {
            markFirestoreQuotaExceeded('tickets_sync');
            return user;
          }
          if (syncRes.ok && sData?.success && Array.isArray(sData.savedTickets)) {
            const localUsedMap = new Map<string, string>();
            (user.savedTickets || []).forEach(lt => {
              if (lt.status === 'used') {
                if (lt.ticketNumber) localUsedMap.set(lt.ticketNumber, lt.usedTime || 'Scanné');
                if (lt.id) localUsedMap.set(lt.id, lt.usedTime || 'Scanné');
              }
            });
            const reconciledTickets = deduplicateTickets(sData.savedTickets as MealTicket[])
              .filter(t => !isTicketTransferredOutFor(t, cleanMatricule))
              .map(t => {
                const usedTime = (t.ticketNumber && localUsedMap.get(t.ticketNumber)) || (t.id && localUsedMap.get(t.id));
                if (usedTime && t.status !== 'used') {
                  return { ...t, status: 'used' as const, usedTime };
                }
                return t;
              });

            const nextPinSalt = sData.pinSalt || user.pinSalt;
            const nextPinHash = sData.pinHash || user.pinHash;
            const nextPinFails = typeof sData.pinFails === 'number' ? sData.pinFails : (user.pinFails || 0);
            try {
              if (nextPinSalt && nextPinHash) {
                localStorage.setItem(`programas_pin_${safeId}`, JSON.stringify({ salt: nextPinSalt, hash: nextPinHash }));
              }
              if (nextPinFails > 0) {
                localStorage.setItem(`programas_pin_fails_${safeId}`, String(nextPinFails));
              }
            } catch {}

            const syncedUser: UserProfile = {
              ...user,
              matricule: String(sData.matricule || cleanMatricule).toUpperCase(),
              ...(sData.firebaseUid ? { firebaseUid: sData.firebaseUid } : {}),
              photoURL: typeof sData.photoURL === 'string' ? (sData.photoURL || undefined) : user.photoURL,
              isBlocked: Boolean(sData.isBlocked),
              blockedReason: sData.blockedReason ?? user.blockedReason,
              pinSalt: nextPinSalt,
              pinHash: nextPinHash,
              pinFails: nextPinFails,
              savedTickets: reconciledTickets
            };
            saveLocalUserProfile(syncedUser);
            try {
              localStorage.setItem(`crou_student_vault_${syncedUser.matricule}`, JSON.stringify(reconciledTickets));
            } catch {}
            return syncedUser;
          }
          if (ct.includes('application/json') && sData) {
            return user;
          }
          workerUnavailable = true;
        } catch (apiSyncErr) {
          console.warn('Worker /api/tickets/sync fallback:', apiSyncErr);
          workerUnavailable = true;
        }
      }

      if (!workerUnavailable) {
        return user;
      }

      let restStudent: UserProfile | null = null;
      try {
        restStudent = await fetchStudentRest(cleanMatricule);
      } catch (err: any) {
        if (isQuotaErrLike(err)) {
          markFirestoreQuotaExceeded('tickets_sync_rest_student');
          return user;
        }
      }

      let restTickets: MealTicket[] = [];
      try {
        restTickets = await fetchStudentTicketsRest(cleanMatricule, auth.currentUser?.uid || (user as any).firebaseUid || user.uid);
      } catch (err: any) {
        if (isQuotaErrLike(err)) {
          markFirestoreQuotaExceeded('tickets_sync_rest_tickets');
          return user;
        }
      }

      let studentDocExists = Boolean(restStudent);
      let studentDocData: any = restStudent;
      let studentDocTickets: MealTicket[] = Array.isArray(restStudent?.savedTickets)
        ? restStudent!.savedTickets
        : [];

      const canonicalSafeId = sanitizeMatriculeId(studentDocData?.matricule || cleanMatricule);
      if (!studentDocData) {
        try {
          const sSnap = await getDocFromServer(doc(db, 'students', canonicalSafeId));
          if (sSnap.exists()) {
            studentDocExists = true;
            studentDocData = sSnap.data() as UserProfile;
            if (Array.isArray(studentDocData.savedTickets)) {
              studentDocTickets = studentDocData.savedTickets;
            }
          }
        } catch (err: any) {
          if (isQuotaErrLike(err)) {
            markFirestoreQuotaExceeded('tickets_sync_sdk_student');
            return user;
          }
        }
      }

    const cloudTransferredOutSet = new Set<string>(
      Array.isArray(studentDocData?.transferredOutSerials)
        ? studentDocData.transferredOutSerials.map((s: any) => String(s).toUpperCase())
        : []
    );

    const activeFbUid = auth.currentUser?.uid || (user as any).firebaseUid || user.uid;
    const firestoreTickets: MealTicket[] = [];
    try {
      if (activeFbUid && auth.currentUser) {
        const uidQuery = query(collection(db, 'tickets'), where('firebaseUid', '==', activeFbUid));
        const uidSnap = await getDocs(uidQuery);
        uidSnap.forEach(d => firestoreTickets.push(d.data() as MealTicket));
      }
    } catch {}
    if (user.role === 'admin') {
      try {
        const matVariants = Array.from(new Set([cleanMatricule, unpaddedMatricule, zeroPaddedMatricule]));
        for (const mv of matVariants) {
          const tq = query(collection(db, 'tickets'), where('studentMatricule', '==', mv));
          const snap = await getDocs(tq);
          snap.forEach(d => firestoreTickets.push(d.data() as MealTicket));
        }
      } catch {}
    }

    const belongsToMe = (t: MealTicket) => {
      if (!t) return false;
      if (isTicketTransferredOutFor(t, cleanMatricule)) return false;
      const tSerial = (t.ticketNumber || '').trim().toUpperCase();
      if (
        tSerial &&
        cloudTransferredOutSet.has(tSerial) &&
        t.transferredTo?.toUpperCase() !== cleanMatricule &&
        t.transferredTo?.toUpperCase() !== unpaddedMatricule &&
        t.transferredTo?.toUpperCase() !== zeroPaddedMatricule
      ) {
        return false;
      }
      if (t.studentMatricule) {
        const owner = t.studentMatricule.toUpperCase();
        if (owner !== cleanMatricule && owner !== unpaddedMatricule && owner !== zeroPaddedMatricule) {
          return false;
        }
      }
      return true;
    };

    // Deduplicate across all cloud candidates BEFORE filtering so newer ownership/used status overrides stale legacy docs
    const combinedRaw = studentDocExists
      ? [...studentDocTickets, ...restTickets, ...firestoreTickets]
      : [...(user.savedTickets || []), ...restTickets, ...firestoreTickets];

    const dedupedAll = deduplicateTickets(combinedRaw);
    const cloudDocKeys = new Set(studentDocTickets.map(t => (t.ticketNumber || t.id || '').trim()).filter(Boolean));

    const filteredFinal: MealTicket[] = [];
    for (const t of dedupedAll) {
      if (!belongsToMe(t)) continue;
      // Si ce ticket n'était pas dans studentDocTickets, vérifier le doc canonique tickets/{ticketNumber} côté serveur
      if (studentDocExists && t.ticketNumber && !cloudDocKeys.has(t.ticketNumber)) {
        try {
          const canonical = await fetchTicketRest(t.ticketNumber);
          if (canonical) {
            const cOwner = (canonical.studentMatricule || '').toUpperCase();
            if (cOwner && cOwner !== cleanMatricule && cOwner !== unpaddedMatricule && cOwner !== zeroPaddedMatricule) {
              continue;
            }
            filteredFinal.push(canonical.status === 'used' ? canonical : t);
            continue;
          }
        } catch {}
      }
      filteredFinal.push(t);
    }

    // Préserver statut 'used' depuis le state local si un ticket toujours présent vient d'être scanné
    const localUsedMap = new Map<string, string>();
    (user.savedTickets || []).forEach(lt => {
      if (lt.status === 'used') {
        if (lt.ticketNumber) localUsedMap.set(lt.ticketNumber, lt.usedTime || 'Scanné');
        if (lt.id) localUsedMap.set(lt.id, lt.usedTime || 'Scanné');
      }
    });

    const deduped = deduplicateTickets(filteredFinal).map(t => {
      const usedTime = (t.ticketNumber && localUsedMap.get(t.ticketNumber)) || (t.id && localUsedMap.get(t.id));
      if (usedTime && t.status !== 'used') {
        return { ...t, status: 'used' as const, usedTime };
      }
      return t;
    });

    const adminResetPin = Boolean(studentDocData && 'pinHash' in studentDocData && !studentDocData.pinHash);
    const nextPinSalt = studentDocData?.pinSalt ? studentDocData.pinSalt : (adminResetPin ? undefined : user.pinSalt);
    const nextPinHash = studentDocData?.pinHash ? studentDocData.pinHash : (adminResetPin ? undefined : user.pinHash);
    const nextPinFails = typeof studentDocData?.pinFails === 'number' ? studentDocData.pinFails : (user.pinFails || 0);

    try {
      if (nextPinSalt && nextPinHash) {
        localStorage.setItem(`programas_pin_${safeId}`, JSON.stringify({ salt: nextPinSalt, hash: nextPinHash }));
      } else if (adminResetPin) {
        localStorage.removeItem(`programas_pin_${safeId}`);
      }
      if (nextPinFails > 0) {
        localStorage.setItem(`programas_pin_fails_${safeId}`, String(nextPinFails));
      } else if (typeof studentDocData?.pinFails === 'number') {
        localStorage.removeItem(`programas_pin_fails_${safeId}`);
      }
    } catch {}

    const updatedUser: UserProfile = {
      ...user,
      isBlocked: studentDocData?.isBlocked ?? user.isBlocked,
      blockedReason: studentDocData?.blockedReason ?? user.blockedReason,
      pinSalt: nextPinSalt,
      pinHash: nextPinHash,
      pinFails: nextPinFails,
      savedTickets: deduped
    };

      saveLocalUserProfile(updatedUser);
      try {
        localStorage.setItem(`crou_student_vault_${cleanMatricule}`, JSON.stringify(deduped));
      } catch {}

      return updatedUser;
    } catch (err) {
      if (isQuotaErrLike(err)) {
        markFirestoreQuotaExceeded('tickets_sync_outer');
      }
      console.warn('Sync tickets note:', err);
    }

    return user;
  })();

  inFlightTicketSyncMap.set(cleanMatricule, task);
  try {
    return await task;
  } finally {
    inFlightTicketSyncMap.delete(cleanMatricule);
    lastTicketSyncAtMap.set(cleanMatricule, Date.now());
  }
}

/**
 * Mise à jour du solde de l'étudiant
 */
export async function updateUserBalance(profile: UserProfile, newBalance: number): Promise<UserProfile> {
  const updated: UserProfile = {
    ...profile,
    balance: newBalance
  };
  saveLocalUserProfile(updated);

  try {
    if (profile.matricule) {
      const safeId = sanitizeMatriculeId(profile.matricule);
      const studentRef = doc(db, 'students', safeId);
      await setDoc(studentRef, { balance: newBalance }, { merge: true });
    }
  } catch (err) {
    console.warn('Balance sync notice:', err);
  }

  return updated;
}

/**
 * Ajout d'un ticket individuel
 */
export async function addMealTicket(profile: UserProfile, ticket: MealTicket): Promise<UserProfile> {
  const updatedTickets = deduplicateTickets([ticket, ...(profile.savedTickets || [])]);
  const updated: UserProfile = {
    ...profile,
    savedTickets: updatedTickets
  };
  saveLocalUserProfile(updated);

  const cleanMat = (profile.matricule || profile.uid || 'UPGC-2026').toUpperCase();

  try {
    localStorage.setItem(`crou_student_vault_${cleanMat}`, JSON.stringify(updatedTickets));
  } catch {}

  try {
    saveTicketRest(ticket).catch(() => {});
    await setDoc(doc(db, 'tickets', ticket.ticketNumber), ticket, { merge: true });

    const safeId = sanitizeMatriculeId(cleanMat);
    const studentRef = doc(db, 'students', safeId);
    await setDoc(studentRef, { 
      ...updated, 
      savedTickets: updatedTickets,
      lastOrder: new Date().toISOString()
    }, { merge: true });
  } catch (err) {
    console.warn('Ticket sync notice:', err);
  }

  return updated;
}

let inFlightStudentsPromise: Promise<UserProfile[]> | null = null;
let lastStudentsFetchAt = 0;
const STUDENTS_FETCH_COOLDOWN_MS = 30_000;

/**
 * Récupérer tous les étudiants enregistrés avec leurs matricules pour l'Administration CROU
 */
export async function getAllRegisteredStudents(options?: { force?: boolean }): Promise<UserProfile[]> {
  if (!options?.force && inFlightStudentsPromise) {
    return inFlightStudentsPromise;
  }
  if (!options?.force && lastStudentsFetchAt && Date.now() - lastStudentsFetchAt < STUDENTS_FETCH_COOLDOWN_MS) {
    const cached = Object.values(getLocalStudentsRegistry());
    if (cached.length > 0) return cached;
  }

  const task = (async (): Promise<UserProfile[]> => {
    const localRegistry = getLocalStudentsRegistry();
    const studentsMap: Record<string, UserProfile> = { ...localRegistry };

    // 1. Voie serveur Admin (/api/admin/students -> Cloudflare SQLite VAULT)
    let workerUnavailable = false;
    try {
      const adminHeaders = await buildAdminHeaders();
      if (adminHeaders) {
        const apiRes = await fetch('/api/admin/students', {
          method: 'GET',
          headers: adminHeaders,
          cache: 'no-store'
        });
        const ct = apiRes.headers.get('content-type') || '';
        const data: any = ct.includes('application/json') ? await apiRes.json().catch(() => null) : null;
        if (apiRes.status === 429 || data?.quotaExceeded || isQuotaExceededResponse(apiRes.status, data?.error || '')) {
          markFirestoreQuotaExceeded('admin_students');
          return Object.values(studentsMap);
        }
        if (apiRes.ok && data?.success && Array.isArray(data.students)) {
          const sortedList = [...data.students].map((st: UserProfile) => {
            const matKey = (st.matricule || st.uid || '').trim().toUpperCase();
            return matKey ? { ...st, matricule: matKey } : st;
          }).sort((a: any, b: any) => {
            const ta = Math.max(Date.parse(a?.lastSync || '') || 0, Date.parse(a?.lastLogin || '') || 0, Date.parse(a?.createdAt || '') || 0);
            const tb = Math.max(Date.parse(b?.lastSync || '') || 0, Date.parse(b?.lastLogin || '') || 0, Date.parse(b?.createdAt || '') || 0);
            return tb - ta;
          });
          const compactCacheMap: Record<string, UserProfile> = {};
          sortedList.slice(0, 400).forEach((st: UserProfile) => {
            const matKey = (st.matricule || st.uid || '').trim().toUpperCase();
            if (matKey) compactCacheMap[matKey] = st;
          });
          try {
            localStorage.setItem(REGISTRY_STORAGE_KEY, JSON.stringify(compactCacheMap));
          } catch {}
          return sortedList;
        }
        if (apiRes.status === 404 || !ct.includes('application/json')) {
          workerUnavailable = true;
        } else {
          return Object.values(studentsMap);
        }
      }
    } catch (err) {
      console.warn('Worker /api/admin/students fallback:', err);
      workerUnavailable = true;
    }

    if (!workerUnavailable || !auth.currentUser || !auth.currentUser.emailVerified) {
      return Object.values(studentsMap);
    }

    try {
      const snap = await getDocs(collection(db, 'students'));
      snap.forEach(docSnap => {
        const data = docSnap.data() as UserProfile;
        const matKey = (data.matricule || docSnap.id || '').trim().toUpperCase();
        if (matKey) {
          studentsMap[matKey] = {
            ...data,
            matricule: (data.matricule || docSnap.id).toUpperCase()
          };
        }
      });

      try {
        localStorage.setItem(REGISTRY_STORAGE_KEY, JSON.stringify(studentsMap));
      } catch {}
    } catch (err) {
      if (isQuotaErrLike(err)) {
        markFirestoreQuotaExceeded('admin_students_sdk');
      }
      console.warn('Firestore getAllStudents note:', err);
    }

    return Object.values(studentsMap);
  })();

  inFlightStudentsPromise = task;
  try {
    return await task;
  } finally {
    inFlightStudentsPromise = null;
    lastStudentsFetchAt = Date.now();
  }
}

export function subscribeToStudentsRegistry(
  onUpdate: (students: UserProfile[]) => void,
  _onError?: (err: any) => void
): () => void {
  let stopped = false;
  const emitLocalSnapshot = () => {
    const local = getLocalStudentsRegistry();
    const list = Object.values(local);
    if (list.length > 0) {
      onUpdate(list);
    }
  };

  emitLocalSnapshot();
  const refreshRegistry = (force = false) => {
    getAllRegisteredStudents(force ? { force: true } : undefined)
      .then((list) => {
        if (!stopped) onUpdate(list);
      })
      .catch(() => {
        if (!stopped) emitLocalSnapshot();
      });
  };

  refreshRegistry(false);

  const unsubLive = subscribeLiveEvents(['students:updated', 'sale:new', 'scan:new'], () => {
    refreshRegistry(true);
  });

  const intervalId = typeof window !== 'undefined'
    ? window.setInterval(() => {
        if (stopped || (typeof document !== 'undefined' && document.hidden)) return;
        refreshRegistry(true);
      }, 60_000)
    : null;

  return () => {
    stopped = true;
    unsubLive();
    if (intervalId !== null && typeof window !== 'undefined') {
      window.clearInterval(intervalId);
    }
  };
}

/**
 * Audit Anti-Fraude & Scanner Tourniquet Multi-Appareils ATOMIQUE
 * - RÈGLE 1 : Ne valide JAMAIS depuis un cache local (localRegistry) sans verrou serveur Firestore.
 * - RÈGLE 2 : Utilise un document verrou immuable `ticket_scans/{ticketNumber}` créé de façon atomique
 *   (transaction Firestore ou REST :commit exists:false). Deux appareils ne peuvent JAMAIS valider le même ticket.
 * - RÈGLE 3 : Vérifie l'appartenance réelle du ticket côté serveur : si le ticket a été transféré à un autre
 *   étudiant, l'ancien QR code est immédiatement rejeté comme fraude/transféré.
 * - RÈGLE 4 : Aucune auto-réconciliation hors-ligne ou ticket inconnu n'est accepté.
 */
export async function verifyTurnstileTicket(
  ticketNumber: string,
  matricule?: string
,
  waveSessionCode?: string): Promise<{
  status: 'valid' | 'used' | 'invalid' | 'fraud_detected';
  handledByServer?: boolean;
  qrSigned?: boolean;
  qrExpired?: boolean;
  ticket?: MealTicket;
  studentCoordinates?: StudentCoordinates;
  message: string;
}> {
  const rawInput = (ticketNumber || '').trim();
  let cleanTicketNo = rawInput;
  let cleanMat = (matricule || '').trim().toUpperCase();
  let badgeMatricule = '';
  let nfcUid = '';
  if (/^NFCUID:/i.test(rawInput)) {
    nfcUid = rawInput.replace(/^NFCUID:/i, '').trim().toUpperCase().replace(/[^A-Z0-9:_-]/g, '');
  }
  let parsedPayload: any = null;

  const badgeMatch = rawInput.match(/^(?:MAT|BADGE)\s*[:=]\s*([A-Z0-9-]{4,24})$/i);
  if (badgeMatch) {
    badgeMatricule = badgeMatch[1].toUpperCase();
    cleanMat = badgeMatricule;
  } else if (rawInput.includes('badge_mat=')) {
    const bm = rawInput.match(/badge_mat=([A-Za-z0-9-_]+)/);
    if (bm) {
      badgeMatricule = bm[1].toUpperCase();
      cleanMat = badgeMatricule;
    }
  }

  // 0. Décodage compact P3|<tkt>|<mat>|...
  if (cleanTicketNo.startsWith('P3|')) {
    const parts = cleanTicketNo.split('|');
    if (parts[1]) cleanTicketNo = parts[1].trim();
    if (parts[2] && !cleanMat) cleanMat = parts[2].trim().toUpperCase();
  }

  // 1. Décodage JSON brut (généré par qrcode.ts ou badge NFC)
  if (cleanTicketNo.startsWith('{') || cleanTicketNo.includes('"tkt"') || cleanTicketNo.includes('"app"')) {
    try {
      parsedPayload = JSON.parse(cleanTicketNo);
      if (parsedPayload.type === 'badge' && (parsedPayload.mat || parsedPayload.matricule)) {
        badgeMatricule = String(parsedPayload.mat || parsedPayload.matricule).trim().toUpperCase();
        cleanMat = badgeMatricule;
      }
      if (parsedPayload.tkt || parsedPayload.ticketNumber) cleanTicketNo = parsedPayload.tkt || parsedPayload.ticketNumber;
      if (parsedPayload.mat || parsedPayload.studentMatricule) cleanMat = (parsedPayload.mat || parsedPayload.studentMatricule).toUpperCase();
    } catch {
      const matchTkt = cleanTicketNo.match(/"tkt"\s*:\s*"([^"]+)"/);
      if (matchTkt) cleanTicketNo = matchTkt[1];
      const matchMat = cleanTicketNo.match(/"mat"\s*:\s*"([^"]+)"/);
      if (matchMat) cleanMat = matchMat[1].toUpperCase();
    }
  }

  // 2. Décodage URL
  if (cleanTicketNo.includes('tkt=')) {
    const matchTkt = cleanTicketNo.match(/tkt=([A-Za-z0-9-_]+)/);
    if (matchTkt) cleanTicketNo = matchTkt[1];
    const matchMat = cleanTicketNo.match(/mat=([A-Za-z0-9-_]+)/);
    if (matchMat && !cleanMat) cleanMat = matchMat[1].toUpperCase();
  }

  // 3. Normalisation du numéro de série CROUK-2026-XXXXXX
  const serialMatch = cleanTicketNo.match(/CROUK-\d{4}-\d{6}/i);
  if (serialMatch) {
    cleanTicketNo = serialMatch[0].toUpperCase();
  } else if (/^\d{6}$/.test(cleanTicketNo)) {
    cleanTicketNo = `CROUK-2026-${cleanTicketNo}`;
  }

  const qrMat = cleanMat || (parsedPayload?.mat ? String(parsedPayload.mat).toUpperCase() : '');

  // 0. Voie principale 100% Backend : POST /api/tickets/validate (Cloudflare SQLite VAULT)
  let workerUnavailable = false;
  try {
    const adminHeaders = await buildAdminHeaders();
    if (adminHeaders) {
      const validateCtrl = new AbortController();
      const validateTimer = setTimeout(() => validateCtrl.abort(), 8500);
      const apiRes = await fetch('/api/tickets/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...adminHeaders },
        signal: validateCtrl.signal,
        body: JSON.stringify({
          ticketNumber: rawInput,
          matricule: cleanMat || qrMat,
          ...(badgeMatricule ? { badgeMatricule } : {}),
          ...(nfcUid ? { nfcUid } : {}),
          ...(waveSessionCode ? { waveSessionCode } : {}),
        })
      }).finally(() => clearTimeout(validateTimer));
      const ct = apiRes.headers.get('content-type') || '';
      if (ct.includes('application/json')) {
        const data: any = await apiRes.json().catch(() => null);
        if (apiRes.ok && data && data.status) {
          return {
            status: data.status,
            handledByServer: true,
            qrSigned: Boolean(data.qrSigned),
            ticket: data.ticket,
            studentCoordinates: data.studentCoordinates,
            message: String(data.message || '')
          };
        }
        if (apiRes.status === 403 && data?.status === 'fraud_detected') {
          return {
            status: 'fraud_detected',
            qrSigned: Boolean(data.qrSigned),
            qrExpired: Boolean(data.qrExpired),
            ticket: data.ticket,
            studentCoordinates: data.studentCoordinates,
            message: String(data.message || 'QR code refusé ou expiré.')
          };
        }
        if (apiRes.status === 401 || apiRes.status === 403) {
          return {
            status: 'invalid',
            message: data?.error || data?.message || 'Session Administrateur requise pour valider ce ticket.'
          };
        }
        return {
          status: 'invalid',
          message: data?.error || data?.message || 'Impossible de valider ce ticket sur le serveur.'
        };
      }
      workerUnavailable = true;
    }
  } catch (apiErr) {
    console.warn('Worker /api/tickets/validate fallback:', apiErr);
    workerUnavailable = true;
  }

  if (!workerUnavailable) {
    return {
      status: 'invalid',
      message: 'Session Administrateur requise pour valider ce ticket.'
    };
  }

  // A. Rejet immédiat si déjà vu 'used' dans le cache local ou dans ticket_scans serveur
  try {
    const scanLock = await fetchTicketScanLockRest(cleanTicketNo);
    if (scanLock) {
      recordFraudLog({
        matricule: scanLock.studentMatricule || qrMat || 'INCONNU',
        studentName: scanLock.studentName || 'Étudiant',
        ticketNumber: cleanTicketNo,
        reason: `Double scan bloqué par verrou serveur (déjà scanné à ${scanLock.scannedTime || scanLock.scannedAt || 'service précédent'})`,
        severity: 'critical'
      });
      return {
        status: 'used',
        ticket: {
          id: scanLock.ticketId || cleanTicketNo,
          ticketNumber: cleanTicketNo,
          studentId: scanLock.studentMatricule || '',
          studentMatricule: scanLock.studentMatricule || '',
          studentName: scanLock.studentName || 'Étudiant UPGC',
          canteenId: 'resto-1',
          canteenName: 'Restaurant Universitaire UPGC',
          dishName: scanLock.dishName || 'Ticket Repas CROU',
          mealType: 'dejeuner',
          date: '',
          price: 200,
          status: 'used',
          qrCodeData: cleanTicketNo,
          purchaseTime: '',
          usedTime: scanLock.scannedTime || 'Déjà consommé'
        },
        message: `🚨 FRAUDE / REFUS : Ticket DÉJÀ CONSOMMÉ à ${scanLock.scannedTime || 'service précédent'} par ${scanLock.studentName || scanLock.studentMatricule} !`
      };
    }
  } catch {}

  // B. Lecture SERVEUR uniquement (REST no-store + getDocFromServer) — JAMAIS de cache local pour approuver un ticket !
  let serverTicket: MealTicket | null = await fetchTicketRest(cleanTicketNo).catch(() => null);
  let serverStudent: UserProfile | null = qrMat ? await fetchStudentRest(qrMat).catch(() => null) : null;

  if (!serverTicket && serverStudent?.savedTickets) {
    const foundInStudent = serverStudent.savedTickets.find(
      t => t.ticketNumber === cleanTicketNo || t.id === cleanTicketNo
    );
    if (foundInStudent) {
      serverTicket = foundInStudent;
    }
  }

  // Fallback recherche collection tickets côté serveur si code partiel/id
  if (!serverTicket) {
    try {
      const tSnap = await getDocFromServer(doc(db, 'tickets', cleanTicketNo)).catch(() => null);
      if (tSnap && tSnap.exists()) {
        serverTicket = tSnap.data() as MealTicket;
      }
    } catch {}
  }

  if (!serverTicket) {
    recordFraudLog({
      matricule: qrMat || 'INCONNU',
      studentName: serverStudent?.displayName || 'Non répertorié',
      ticketNumber: cleanTicketNo,
      reason: 'Tentative de passage avec un ticket inexistant, non payé ou introuvable sur le serveur CROU',
      severity: 'critical'
    });
    return {
      status: 'invalid',
      message: `🚨 TICKET INTROUVABLE OU NON PAYÉ (${cleanTicketNo}) : Aucune trace valide sur le serveur CROU Korhogo !`
    };
  }

  // Re-normaliser l'identifiant canonique si l'entrée était un ancien id `tkt_...`
  const canonicalSerial = (serverTicket.ticketNumber || cleanTicketNo).toUpperCase();
  const ownerMat = (serverTicket.studentMatricule || '').trim().toUpperCase();

  // C. Contrôle d'usurpation / QR transféré : si le QR code appartient à un ancien propriétaire après transfert
  const normMat = (m: string) => m.replace(/^0+/, '').toUpperCase();
  if (qrMat && ownerMat && normMat(qrMat) !== normMat(ownerMat)) {
    recordFraudLog({
      matricule: qrMat,
      studentName: serverTicket.studentName || 'Étudiant',
      ticketNumber: canonicalSerial,
      reason: `QR code périmé / transféré : le QR indique ${qrMat} alors que le ticket appartient désormais à ${ownerMat}`,
      severity: 'critical'
    });
    return {
      status: 'fraud_detected',
      ticket: serverTicket,
      message: `🚨 TICKET TRANSFÉRÉ / FRAUDE : Ce ticket appartient désormais au matricule ${ownerMat} et non plus à ${qrMat} !`
    };
  }

  // Charger le propriétaire réel actuel depuis le serveur si ce n'était pas qrMat
  if (!serverStudent || (ownerMat && normMat(serverStudent.matricule || '') !== normMat(ownerMat))) {
    if (ownerMat) {
      serverStudent = await fetchStudentRest(ownerMat).catch(() => serverStudent);
    }
  }

  // Vérifier aussi que le ticket figure encore comme 'valid' dans le compte du propriétaire actuel
  if (serverStudent && Array.isArray(serverStudent.savedTickets)) {
    const ownerEntry = serverStudent.savedTickets.find(
      t => t.ticketNumber === canonicalSerial || t.id === serverTicket!.id
    );
    if (ownerEntry?.status === 'used') {
      recordFraudLog({
        matricule: ownerMat || 'INCONNU',
        studentName: serverStudent.displayName || serverTicket.studentName,
        ticketNumber: canonicalSerial,
        reason: `Tentative de double passage (statut déjà consommé à ${ownerEntry.usedTime || 'service précédent'})`,
        severity: 'critical'
      });
      return {
        status: 'used',
        ticket: ownerEntry,
        message: `🚨 FRAUDE / REFUS : Ticket DÉJÀ CONSOMMÉ à ${ownerEntry.usedTime || 'service précédent'} par ${serverStudent.displayName} (${ownerMat}) !`
      };
    }
  }

  if (serverTicket.status === 'used') {
    recordFraudLog({
      matricule: ownerMat || 'INCONNU',
      studentName: serverTicket.studentName,
      ticketNumber: canonicalSerial,
      reason: `Tentative de double passage au tourniquet avec un ticket déjà consommé à ${serverTicket.usedTime || 'service précédent'}`,
      severity: 'critical'
    });
    return {
      status: 'used',
      ticket: serverTicket,
      message: `🚨 FRAUDE / REFUS : Ticket DÉJÀ CONSOMMÉ à ${serverTicket.usedTime || 'service précédent'} par ${serverTicket.studentName} (${ownerMat}) !`
    };
  }

  // D. TRANSACTION ATOMIQUE DE VALIDATION (ticket_scans/{canonicalSerial} exists:false + maj tickets + maj étudiant)
  const nowTime = new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const nowIso = new Date().toISOString();
  const scanLockPayload = {
    ticketNumber: canonicalSerial,
    ticketId: serverTicket.id || canonicalSerial,
    studentMatricule: ownerMat || qrMat || 'INCONNU',
    studentName: serverTicket.studentName || serverStudent?.displayName || 'Étudiant UPGC',
    dishName: serverTicket.dishName || 'Ticket Repas CROU',
    scannedAt: nowIso,
    scannedTime: nowTime
  };

  let lockedTicket: MealTicket | null = null;
  let alreadyUsedReason: string | null = null;

  // 1) Essayer via SDK runTransaction (garantit sérialisation serveur)
  try {
    lockedTicket = await runTransaction(db, async (tx) => {
      const scanRef = doc(db, 'ticket_scans', canonicalSerial);
      const tktRef = doc(db, 'tickets', canonicalSerial);
      const legacyIdRef = serverTicket!.id && serverTicket!.id !== canonicalSerial
        ? doc(db, 'tickets', serverTicket!.id)
        : null;
      const ownerSafeId = ownerMat ? sanitizeMatriculeId(ownerMat) : null;
      const ownerRef = ownerSafeId ? doc(db, 'students', ownerSafeId) : null;

      const [scanSnap, tktSnap, legacySnap, ownerSnap] = await Promise.all([
        tx.get(scanRef),
        tx.get(tktRef),
        legacyIdRef ? tx.get(legacyIdRef) : Promise.resolve(null),
        ownerRef ? tx.get(ownerRef) : Promise.resolve(null)
      ]);

      if (scanSnap.exists()) {
        const sData = scanSnap.data() as any;
        throw new Error(`ALREADY_SCANNED:${sData?.scannedTime || 'service précédent'}`);
      }

      const freshTicket = (tktSnap.exists() ? tktSnap.data() : (legacySnap && legacySnap.exists() ? legacySnap.data() : serverTicket)) as MealTicket;
      if (freshTicket.status === 'used') {
        throw new Error(`ALREADY_SCANNED:${freshTicket.usedTime || 'service précédent'}`);
      }
      if (qrMat && freshTicket.studentMatricule && normMat(qrMat) !== normMat(freshTicket.studentMatricule)) {
        throw new Error(`TRANSFERRED_TO:${freshTicket.studentMatricule}`);
      }

      const usedTicket: MealTicket = {
        ...freshTicket,
        status: 'used',
        usedTime: nowTime
      };

      tx.set(scanRef, scanLockPayload);
      tx.set(tktRef, usedTicket, { merge: true });
      if (legacyIdRef) {
        tx.set(legacyIdRef, usedTicket, { merge: true });
      }
      if (ownerRef && ownerSnap && ownerSnap.exists()) {
        const oData = ownerSnap.data() as UserProfile;
        const nextSaved = deduplicateTickets(
          (oData.savedTickets || []).map(t =>
            (t.ticketNumber === canonicalSerial || t.id === usedTicket.id) ? usedTicket : t
          )
        );
        tx.update(ownerRef, { savedTickets: nextSaved });
      }

      return usedTicket;
    });
  } catch (txErr: any) {
    const errMsg = String(txErr?.message || '');
    if (errMsg.startsWith('ALREADY_SCANNED:')) {
      alreadyUsedReason = errMsg.split(':')[1] || 'service précédent';
    } else if (errMsg.startsWith('TRANSFERRED_TO:')) {
      const targetMat = errMsg.split(':')[1] || '';
      return {
        status: 'fraud_detected',
        ticket: serverTicket,
        message: `🚨 TICKET TRANSFÉRÉ : Ce ticket appartient désormais à ${targetMat} !`
      };
    } else {
      // 2) Fallback atomique via REST :commit avec precondition exists: false sur ticket_scans
      const usedTicket: MealTicket = {
        ...serverTicket,
        status: 'used',
        usedTime: nowTime
      };
      const writes: any[] = [
        {
          collection: 'ticket_scans',
          docId: canonicalSerial,
          data: scanLockPayload,
          preconditionExists: false
        },
        {
          collection: 'tickets',
          docId: canonicalSerial,
          data: usedTicket as Record<string, any>
        }
      ];
      if (serverTicket.id && serverTicket.id !== canonicalSerial) {
        writes.push({
          collection: 'tickets',
          docId: serverTicket.id,
          data: usedTicket as Record<string, any>
        });
      }
      if (serverStudent && ownerMat) {
        const nextSaved = deduplicateTickets(
          (serverStudent.savedTickets || []).map(t =>
            (t.ticketNumber === canonicalSerial || t.id === usedTicket.id) ? usedTicket : t
          )
        );
        writes.push({
          collection: 'students',
          docId: sanitizeMatriculeId(serverStudent.matricule || ownerMat),
          data: { savedTickets: nextSaved, lastSync: nowIso },
          updateMask: ['savedTickets', 'lastSync']
        });
      }

      const commitRes = await atomicCommitRest(writes);
      if (commitRes.conflict) {
        alreadyUsedReason = 'un autre scanner à l\'instant';
      } else if (commitRes.ok) {
        lockedTicket = usedTicket;
      } else {
        return {
          status: 'invalid',
          message: '⚠️ Connexion serveur requise pour verrouiller le ticket contre les doubles scans. Vérifiez le réseau et réessayez.'
        };
      }
    }
  }

  if (alreadyUsedReason || !lockedTicket) {
    recordFraudLog({
      matricule: ownerMat || qrMat || 'INCONNU',
      studentName: serverTicket.studentName,
      ticketNumber: canonicalSerial,
      reason: `Tentative de double scan simultanée bloquée (${alreadyUsedReason || 'déjà consommé'})`,
      severity: 'critical'
    });
    return {
      status: 'used',
      ticket: { ...serverTicket, status: 'used', usedTime: alreadyUsedReason || serverTicket.usedTime },
      message: `🚨 FRAUDE / REFUS : Ticket DÉJÀ CONSOMMÉ (${alreadyUsedReason || 'service précédent'}) !`
    };
  }

  // Mettre à jour les caches locaux APRÈS succès confirmé du verrou serveur
  if (serverStudent) {
    const updatedOwner: UserProfile = {
      ...serverStudent,
      savedTickets: deduplicateTickets(
        (serverStudent.savedTickets || []).map(t =>
          (t.ticketNumber === canonicalSerial || t.id === lockedTicket!.id) ? lockedTicket! : t
        )
      )
    };
    updateStudentInLocalRegistry(updatedOwner);
    const activeLocal = getLocalUserProfile();
    if (activeLocal && activeLocal.matricule?.toUpperCase() === updatedOwner.matricule?.toUpperCase()) {
      saveLocalUserProfile(updatedOwner);
    }
  }

  return {
    status: 'valid',
    ticket: lockedTicket,
    message: `✅ PASSAGE ACCORDÉ : Ticket valide pour "${lockedTicket.dishName}" - ${lockedTicket.studentName} (${lockedTicket.studentMatricule})`
  };
}

/**
 * Enregistrer un événement de fraude
 */
export function recordFraudLog(log: Omit<FraudAuditLog, 'id' | 'timestamp'>): void {
  const newLog: FraudAuditLog = {
    id: 'fraud_' + Math.random().toString(36).substring(2, 9) + '_' + Date.now(),
    timestamp: new Date().toLocaleString('fr-FR'),
    ...log
  };

  try {
    const raw = localStorage.getItem(FRAUD_LOGS_STORAGE_KEY);
    const logs: FraudAuditLog[] = raw ? JSON.parse(raw) : [];
    logs.unshift(newLog);
    localStorage.setItem(FRAUD_LOGS_STORAGE_KEY, JSON.stringify(logs.slice(0, 80)));

    void (async () => {
      const adminHeaders = await buildAdminHeaders().catch(() => null);
      if (!adminHeaders) return;
      let workerUnavailable = false;
      try {
        const apiRes = await fetch('/api/admin/fraud-logs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...adminHeaders },
          body: JSON.stringify(newLog)
        });
        const ct = apiRes.headers.get('content-type') || '';
        if (apiRes.ok) return;
        if (apiRes.status === 404 || !ct.includes('application/json')) {
          workerUnavailable = true;
        }
      } catch {
        workerUnavailable = true;
      }

      if (workerUnavailable) {
        setDoc(doc(db, 'fraud_logs', newLog.id), newLog).catch(() => {});
        saveFraudLogRest(newLog).catch(() => {});
      }
    })();
  } catch {
    // Ignore
  }
}

export function getFraudAuditLogs(): FraudAuditLog[] {
  try {
    const raw = localStorage.getItem(FRAUD_LOGS_STORAGE_KEY);
    if (!raw) return [];
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

let inFlightFraudPromise: Promise<FraudAuditLog[]> | null = null;
let lastFraudFetchAt = 0;
const FRAUD_FETCH_COOLDOWN_MS = 30_000;

/**
 * Récupérer les alertes de fraude depuis Cloudflare SQLite (tous appareils)
 */
export async function fetchFraudAuditLogsFromCloud(options?: { force?: boolean }): Promise<FraudAuditLog[]> {
  if (!options?.force && inFlightFraudPromise) {
    return inFlightFraudPromise;
  }
  if (!options?.force && lastFraudFetchAt && Date.now() - lastFraudFetchAt < FRAUD_FETCH_COOLDOWN_MS) {
    return getFraudAuditLogs();
  }

  const task = (async (): Promise<FraudAuditLog[]> => {
    const logsMap = new Map<string, FraudAuditLog>();
    getFraudAuditLogs().forEach(l => {
      if (l && l.id) logsMap.set(l.id, l);
    });

    let workerUnavailable = false;
    try {
      const adminHeaders = await buildAdminHeaders();
      if (adminHeaders) {
        const apiRes = await fetch('/api/admin/fraud-logs', { headers: adminHeaders, cache: 'no-store' });
        const ct = apiRes.headers.get('content-type') || '';
        const data: any = ct.includes('application/json') ? await apiRes.json().catch(() => null) : null;
        if (apiRes.status === 429 || data?.quotaExceeded || isQuotaExceededResponse(apiRes.status, data?.error || '')) {
          markFirestoreQuotaExceeded('fraud_logs');
          return Array.from(logsMap.values()).slice(0, 100);
        }
        if (apiRes.ok && data?.success && Array.isArray(data.logs)) {
          data.logs.forEach((l: FraudAuditLog) => {
            if (l && l.id) logsMap.set(l.id, l);
          });
          const list = Array.from(logsMap.values()).slice(0, 100);
          try {
            localStorage.setItem(FRAUD_LOGS_STORAGE_KEY, JSON.stringify(list));
          } catch {}
          return list;
        }
        if (apiRes.status === 404 || !ct.includes('application/json')) {
          workerUnavailable = true;
        } else {
          return Array.from(logsMap.values()).slice(0, 100);
        }
      }
    } catch {
      workerUnavailable = true;
    }

    if (!workerUnavailable) {
      return Array.from(logsMap.values()).slice(0, 100);
    }

    try {
      const restLogs = await fetchFraudLogsRest().catch((err) => {
        if (isQuotaErrLike(err)) {
          markFirestoreQuotaExceeded('fraud_logs_rest');
          throw err;
        }
        return [] as FraudAuditLog[];
      });

      restLogs.forEach((l: FraudAuditLog) => {
        if (l && l.id) logsMap.set(l.id, l);
      });

      if (auth.currentUser && auth.currentUser.emailVerified && restLogs.length === 0) {
        const sdkSnap = await getDocs(collection(db, 'fraud_logs')).catch((err) => {
          if (isQuotaErrLike(err)) markFirestoreQuotaExceeded('fraud_logs_sdk');
          return null;
        });
        if (sdkSnap) {
          sdkSnap.forEach(d => {
            const l = d.data() as FraudAuditLog;
            if (l && l.id) logsMap.set(l.id, l);
          });
        }
      }
    } catch {}

    const list = Array.from(logsMap.values()).slice(0, 100);
    try {
      localStorage.setItem(FRAUD_LOGS_STORAGE_KEY, JSON.stringify(list));
    } catch {}
    return list;
  })();

  inFlightFraudPromise = task;
  try {
    return await task;
  } finally {
    inFlightFraudPromise = null;
    lastFraudFetchAt = Date.now();
  }
}

/**
 * Abonnement aux alertes de fraude via Cloudflare SQLite (sans onSnapshot Firestore 429)
 */
export function subscribeToFraudAuditLogs(onUpdate: (logs: FraudAuditLog[]) => void): () => void {
  let stopped = false;
  const localInitial = getFraudAuditLogs();
  if (localInitial.length > 0) {
    onUpdate(localInitial);
  }

  const refreshFraud = (force = false) => {
    fetchFraudAuditLogsFromCloud(force ? { force: true } : undefined)
      .then((list) => {
        if (!stopped) onUpdate(list);
      })
      .catch(() => {});
  };

  refreshFraud(false);

  const unsubLive = subscribeLiveEvents(['fraud:new'], () => {
    refreshFraud(true);
  });

  const intervalId = typeof window !== 'undefined'
    ? window.setInterval(() => {
        if (stopped || (typeof document !== 'undefined' && document.hidden)) return;
        refreshFraud(true);
      }, 60_000)
    : null;

  return () => {
    stopped = true;
    unsubLive();
    if (intervalId !== null && typeof window !== 'undefined') {
      window.clearInterval(intervalId);
    }
  };
}

export async function logoutUser(): Promise<void> {
  saveAdminToken(null);
  const current = getLocalUserProfile();
  if (current?.matricule) {
    try {
      localStorage.removeItem(`${SYNC_TOKEN_PREFIX}${current.matricule.trim().toUpperCase()}`);
    } catch {}
  }
  saveLocalUserProfile(null);
  await signOutFirebase();
}

export interface AuthErrorDetails {
  code: string;
  message: string;
  isDomainError?: boolean;
  domainToAuthorize?: string;
  settingsUrl?: string;
}

export async function signInWithGoogleOAuth(): Promise<{ user?: UserProfile; error?: AuthErrorDetails }> {
  return { 
    error: { 
      code: 'auth/portal-preferred', 
      message: 'Utilisez la connexion rapide par numéro de matricule étudiant UPGC.' 
    } 
  };
}

export async function signInStudentDirect(_data: {
  identifier: string;
  name?: string;
  phone?: string;
  role?: 'student' | 'admin';
}): Promise<UserProfile> {
  throw new Error('Connexion directe sans mot de passe désactivée. Utilisez le portail officiel.');
}

export function verifyAdminPassword(_password: string): boolean {
  // Vérification strictement côté serveur Cloudflare (/api/admin/login)
  return false;
}

/**
 * Enregistrer le code PIN (sel + empreinte PBKDF2) directement sur le compte Firestore de l'étudiant
 */
async function sendPinActionToServer(
  matricule: string,
  payload: Record<string, any>
): Promise<{ handled: boolean; ok: boolean }> {
  let idToken: string | null = null;
  try {
    await (auth as any).authStateReady?.();
  } catch {}
  try {
    if (auth.currentUser) {
      idToken = await auth.currentUser.getIdToken().catch(() => null);
    }
  } catch {}
  const syncTok = getSavedSyncToken(matricule);
  if (!idToken && !syncTok) {
    return { handled: true, ok: false };
  }
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (idToken) headers['Authorization'] = `Bearer ${idToken}`;
    const apiRes = await fetch('/api/student/pin', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        matricule,
        ...(syncTok ? { syncToken: syncTok } : {}),
        ...payload
      })
    });
    const ct = apiRes.headers.get('content-type') || '';
    if (apiRes.status === 404 && !ct.includes('application/json')) {
      return { handled: false, ok: false };
    }
    if (!ct.includes('application/json')) {
      return { handled: false, ok: false };
    }
    return { handled: true, ok: apiRes.ok };
  } catch {
    return { handled: false, ok: false };
  }
}

export async function saveStudentPinToAccount(
  matricule: string,
  pinSalt: string,
  pinHash: string
): Promise<void> {
  const cleanMat = (matricule || '').trim().toUpperCase();
  if (!cleanMat) return;
  const safeId = sanitizeMatriculeId(cleanMat);

  // 1. Registre local + session active
  const registry = getLocalStudentsRegistry();
  if (registry[cleanMat]) {
    registry[cleanMat].pinSalt = pinSalt;
    registry[cleanMat].pinHash = pinHash;
    registry[cleanMat].pinFails = 0;
    try { localStorage.setItem(REGISTRY_STORAGE_KEY, JSON.stringify(registry)); } catch {}
  }

  try {
    const rawUser = localStorage.getItem(STORAGE_KEY);
    if (rawUser) {
      const u = JSON.parse(rawUser);
      if (u.matricule?.toUpperCase() === cleanMat || u.uid?.toUpperCase() === cleanMat) {
        u.pinSalt = pinSalt;
        u.pinHash = pinHash;
        u.pinFails = 0;
        localStorage.setItem(STORAGE_KEY, JSON.stringify(u));
      }
    }
  } catch {}

  // 2. Voie principale Cloudflare SQLite (/api/student/pin)
  const serverRes = await sendPinActionToServer(cleanMat, {
    action: 'save_pin',
    pinSalt,
    pinHash
  });
  if (serverRes.handled) return;

  // 3. Fallback dev local sans Worker
  patchStudentFieldsRest(cleanMat, { pinSalt, pinHash, pinFails: 0 }).catch(() => {});
  try {
    await setDoc(doc(db, 'students', safeId), {
      pinSalt,
      pinHash,
      pinFails: 0
    }, { merge: true });
  } catch (err) {
    console.warn('saveStudentPinToAccount Firestore note:', err);
  }
}

/**
 * Mettre à jour le compteur d'erreurs PIN sur le serveur (anti-reset par rechargement / changement d'appareil)
 */
export async function updateStudentPinFails(matricule: string, pinFails: number): Promise<void> {
  const cleanMat = (matricule || '').trim().toUpperCase();
  if (!cleanMat) return;
  const safeId = sanitizeMatriculeId(cleanMat);

  const registry = getLocalStudentsRegistry();
  if (registry[cleanMat]) {
    registry[cleanMat].pinFails = pinFails;
    try { localStorage.setItem(REGISTRY_STORAGE_KEY, JSON.stringify(registry)); } catch {}
  }

  try {
    const rawUser = localStorage.getItem(STORAGE_KEY);
    if (rawUser) {
      const u = JSON.parse(rawUser);
      if (u.matricule?.toUpperCase() === cleanMat || u.uid?.toUpperCase() === cleanMat) {
        u.pinFails = pinFails;
        localStorage.setItem(STORAGE_KEY, JSON.stringify(u));
      }
    }
  } catch {}

  const serverRes = await sendPinActionToServer(cleanMat, {
    action: 'update_fails',
    pinFails
  });
  if (serverRes.handled) return;

  patchStudentFieldsRest(cleanMat, { pinFails }).catch(() => {});
  try {
    await setDoc(doc(db, 'students', safeId), { pinFails }, { merge: true });
  } catch {}
}

/**
 * Verrouiller définitivement le compte d'un étudiant suite à 5 tentatives de code PIN erronées.
 * EFFACE les identifiants mémorisés sur l'appareil tout en conservant le PIN et le blocage sur le serveur.
 * Seul l'administrateur CROU peut débloquer ce compte.
 */
export async function blockStudentAccount(
  matricule: string,
  reason: string = 'Compte bloqué suite à 5 tentatives de code PIN erronées.'
): Promise<{ success: boolean; message: string }> {
  const cleanMat = (matricule || '').trim().toUpperCase();
  if (!cleanMat) return { success: false, message: 'Matricule requis' };

  const safeId = sanitizeMatriculeId(cleanMat);
  const now = new Date().toISOString();

  // Récupérer les jetons AVANT de nettoyer localStorage
  let preIdToken: string | null = null;
  try {
    await (auth as any).authStateReady?.();
  } catch {}
  try {
    if (auth.currentUser) {
      preIdToken = await auth.currentUser.getIdToken().catch(() => null);
    }
  } catch {}
  const preSyncToken = getSavedSyncToken(cleanMat);

  // 1. Mettre à jour le profil dans le registre local
  const registry = getLocalStudentsRegistry();
  let studentName = cleanMat;
  if (registry[cleanMat]) {
    registry[cleanMat].isBlocked = true;
    registry[cleanMat].blockedReason = reason;
    registry[cleanMat].blockedAt = now;
    registry[cleanMat].pinFails = 5;
    studentName = registry[cleanMat].displayName || cleanMat;
  }
  Object.values(registry).forEach((s: UserProfile) => {
    if (s.matricule?.toUpperCase() === cleanMat || s.uid?.toUpperCase() === cleanMat || sanitizeMatriculeId(s.matricule || '') === safeId) {
      s.isBlocked = true;
      s.blockedReason = reason;
      s.blockedAt = now;
      s.pinFails = 5;
      studentName = s.displayName || studentName;
    }
  });
  try {
    localStorage.setItem(REGISTRY_STORAGE_KEY, JSON.stringify(registry));
  } catch {}

  // 2. Effacer immédiatement les identifiants mémorisés et la session active sur l'appareil (anti-reconnexion automatique)
  try {
    localStorage.removeItem('crou_remembered_matricule');
    localStorage.removeItem('crou_remembered_password');
    localStorage.removeItem(STORAGE_KEY);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('crou:clear-remembered-creds'));
    }
  } catch {}

  // 3. Persister le blocage via /api/student/pin (Cloudflare SQLite)
  let workerHandled = false;
  if (preIdToken || preSyncToken) {
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (preIdToken) headers['Authorization'] = `Bearer ${preIdToken}`;
      const apiRes = await fetch('/api/student/pin', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          action: 'block',
          matricule: cleanMat,
          reason,
          ...(preSyncToken ? { syncToken: preSyncToken } : {})
        })
      });
      const ct = apiRes.headers.get('content-type') || '';
      if (ct.includes('application/json')) {
        workerHandled = true;
      }
    } catch {}
  } else {
    workerHandled = true;
  }

  if (!workerHandled) {
    try {
      await patchStudentFieldsRest(cleanMat, {
        isBlocked: true,
        blockedReason: reason,
        blockedAt: now,
        pinFails: 5
      });
    } catch {}

    try {
      const sRef = doc(db, 'students', safeId);
      await setDoc(sRef, {
        isBlocked: true,
        blockedReason: reason,
        blockedAt: now,
        pinFails: 5
      }, { merge: true });
    } catch (err) {
      console.warn('blockStudentAccount Firestore SDK note:', err);
    }
  }

  // 4. Enregistrer un rapport d'alerte critique dans les logs de fraude (visible par Admin sur tous appareils)
  try {
    recordFraudLog({
      matricule: cleanMat,
      studentName: studentName,
      ticketNumber: 'PIN-LOCK-5-FAILS',
      reason: `Compte bloqué : 5 erreurs consécutives de code PIN. Déblocage exclusivement par l'Admin CROU.`,
      severity: 'critical'
    });
  } catch {}

  return {
    success: true,
    message: 'Compte étudiant verrouillé avec succès.'
  };
}

/**
 * Déverrouiller le compte et/ou réinitialiser le code PIN d'un étudiant par l'Administration CROU uniquement
 */
export async function unblockStudentAccount(
  matricule: string,
  options: { resetPin?: boolean } = { resetPin: true }
): Promise<{ success: boolean; message: string }> {
  const cleanMat = (matricule || '').trim().toUpperCase();
  if (!cleanMat) return { success: false, message: 'Matricule requis' };

  const safeId = sanitizeMatriculeId(cleanMat);
  const shouldResetPin = options.resetPin !== false;

  try {
    const adminHeaders = await buildAdminHeaders();
    if (adminHeaders) {
      const apiRes = await fetch('/api/admin/student-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...adminHeaders },
        body: JSON.stringify({
          action: shouldResetPin ? 'reset_pin' : 'unblock',
          matricule: cleanMat,
          resetPin: shouldResetPin
        })
      });
      if ((apiRes.headers.get('content-type') || '').includes('application/json')) {
        const data: any = await apiRes.json();
        if (apiRes.ok && data?.success) {
          try {
            localStorage.removeItem(`programas_pin_fails_${safeId}`);
            if (shouldResetPin) localStorage.removeItem(`programas_pin_${safeId}`);
          } catch {}
          return {
            success: true,
            message: data.message || `Compte ${cleanMat} mis à jour.`
          };
        }
        if (apiRes.status !== 404) {
          return { success: false, message: data?.error || 'Erreur serveur lors du déblocage.' };
        }
      }
    }
  } catch {}

  // 1. Mettre à jour dans le registre local
  const registry = getLocalStudentsRegistry();
  if (registry[cleanMat]) {
    registry[cleanMat].isBlocked = false;
    registry[cleanMat].pinFails = 0;
    delete registry[cleanMat].blockedReason;
    delete registry[cleanMat].blockedAt;
    if (shouldResetPin) {
      delete registry[cleanMat].pinSalt;
      delete registry[cleanMat].pinHash;
    }
  }
  Object.values(registry).forEach((s: UserProfile) => {
    if (s.matricule?.toUpperCase() === cleanMat || s.uid?.toUpperCase() === cleanMat || sanitizeMatriculeId(s.matricule || '') === safeId) {
      s.isBlocked = false;
      s.pinFails = 0;
      delete s.blockedReason;
      delete s.blockedAt;
      if (shouldResetPin) {
        delete s.pinSalt;
        delete s.pinHash;
      }
    }
  });
  try {
    localStorage.setItem(REGISTRY_STORAGE_KEY, JSON.stringify(registry));
  } catch {}

  // 2. Mettre à jour la session utilisateur active si présente
  try {
    const rawUser = localStorage.getItem(STORAGE_KEY);
    if (rawUser) {
      const u = JSON.parse(rawUser);
      if (u.matricule?.toUpperCase() === cleanMat || u.uid?.toUpperCase() === cleanMat) {
        u.isBlocked = false;
        u.pinFails = 0;
        u.blockedReason = undefined;
        u.blockedAt = undefined;
        if (shouldResetPin) {
          u.pinSalt = undefined;
          u.pinHash = undefined;
        }
        localStorage.setItem(STORAGE_KEY, JSON.stringify(u));
      }
    }
  } catch {}

  // 3. Persister dans Firestore (PATCH strict sans écraser tickets/solde)
  const patchPayload: Record<string, any> = {
    isBlocked: false,
    blockedReason: '',
    blockedAt: '',
    pinFails: 0
  };
  if (shouldResetPin) {
    patchPayload.pinSalt = null;
    patchPayload.pinHash = null;
  }

  try {
    await patchStudentFieldsRest(cleanMat, patchPayload);
  } catch {}

  try {
    const sRef = doc(db, 'students', safeId);
    await setDoc(sRef, patchPayload, { merge: true });
  } catch (err) {
    console.warn('unblockStudentAccount Firestore SDK note:', err);
  }

  // Nettoyer les compteurs d'échecs locaux pour ce matricule
  try {
    localStorage.removeItem(`programas_pin_fails_${safeId}`);
    if (shouldResetPin) {
      localStorage.removeItem(`programas_pin_${safeId}`);
    }
    localStorage.removeItem('programas_pin_fails');
    if (shouldResetPin) {
      localStorage.removeItem('programas_pin');
    }
  } catch {}

  return {
    success: true,
    message: shouldResetPin
      ? `Le compte ${cleanMat} a été débloqué et son code PIN a été réinitialisé.`
      : `Le compte ${cleanMat} a été débloqué avec succès.`
  };
}

/**
 * Réinitialiser uniquement le code PIN d'un étudiant par l'Administration CROU
 */
export async function resetStudentPinByAdmin(matricule: string): Promise<{ success: boolean; message: string }> {
  return unblockStudentAccount(matricule, { resetPin: true });
}

/**
 * Supprimer un compte étudiant / doublon e-mail du registre CROU (Admin uniquement)
 */
export async function deleteStudentAccountByAdmin(
  matricule: string,
  forceDelete = false
): Promise<{ success: boolean; message: string; requiresForce?: boolean }> {
  const cleanMat = (matricule || '').trim().toUpperCase();
  if (!cleanMat) return { success: false, message: 'Matricule requis.' };
  const safeId = sanitizeMatriculeId(cleanMat);

  let workerUnavailable = false;
  try {
    const adminHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
    try {
      const tok = localStorage.getItem('crou_admin_token');
      if (tok) adminHeaders['X-Admin-Token'] = tok;
    } catch {}
    try {
      const fbTok = await getFirebaseIdToken();
      if (fbTok) adminHeaders['Authorization'] = `Bearer ${fbTok}`;
    } catch {}

    const apiRes = await fetch('/api/admin/student-action', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        action: 'delete_student',
        matricule: cleanMat,
        forceDelete
      })
    });
    const ct = apiRes.headers.get('content-type') || '';
    if (apiRes.status === 404 || !ct.includes('application/json')) {
      workerUnavailable = true;
    } else {
      const data: any = await apiRes.json().catch(() => null);
      if (!apiRes.ok || !data?.success) {
        return {
          success: false,
          requiresForce: Boolean(data?.requiresForce),
          message: String(data?.error || data?.message || 'Suppression refusée par le serveur.')
        };
      }
      const registry = getLocalStudentsRegistry();
      delete registry[cleanMat];
      Object.keys(registry).forEach((k) => {
        const entry = registry[k];
        if (entry?.matricule?.toUpperCase() === cleanMat || entry?.uid?.toUpperCase() === cleanMat) {
          delete registry[k];
        }
      });
      try {
        localStorage.setItem(REGISTRY_STORAGE_KEY, JSON.stringify(registry));
      } catch {}
      return {
        success: true,
        message: String(data?.message || `Compte ${cleanMat} supprimé.`)
      };
    }
  } catch {
    workerUnavailable = true;
  }

  if (!workerUnavailable) {
    return { success: false, message: 'Impossible de supprimer ce compte.' };
  }

  const registry = getLocalStudentsRegistry();
  delete registry[cleanMat];
  Object.keys(registry).forEach((k) => {
    const entry = registry[k];
    if (entry?.matricule?.toUpperCase() === cleanMat || entry?.uid?.toUpperCase() === cleanMat) {
      delete registry[k];
    }
  });
  try {
    localStorage.setItem(REGISTRY_STORAGE_KEY, JSON.stringify(registry));
  } catch {}
  try {
    await deleteDoc(doc(db, 'students', safeId));
  } catch {}
  try {
    await deleteDoc(doc(db, 'student_directory', safeId));
  } catch {}

  return {
    success: true,
    message: `Compte ${cleanMat} supprimé du registre.`
  };
}

/**
 * Recherche un étudiant par son numéro de matricule (via l'annuaire non-PII student_directory)
 * pour prévisualiser le destinataire sans exposer ses données personnelles (email, solde, téléphone).
 */
function formatNetworkUpdateError(err: any): string {
  const raw = String(err?.message || err || '').trim();
  const low = raw.toLowerCase();
  if (
    err?.name === 'AbortError' ||
    low.includes('load failed') ||
    low.includes('failed to fetch') ||
    low.includes('networkerror') ||
    low.includes('network request failed') ||
    low.includes('the internet connection appears to be offline')
  ) {
    return 'Connexion réseau instable (3G/Safari). Vérifiez votre connexion internet et réessayez.';
  }
  if (isQuotaErrLike(err) || raw.includes('429')) {
    return 'Serveur temporairement saturé (quota Firebase 429). Réessayez dans quelques instants.';
  }
  return raw || 'Erreur réseau lors de la mise à jour.';
}

async function fetchProfileUpdateWithRetry(
  headers: Record<string, string>,
  payload: Record<string, any>
): Promise<{ res: Response | null; networkError: any }> {
  let lastErr: any = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 12_000) : null;
    try {
      const res = await fetch('/api/student/update-profile', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        ...(ctrl ? { signal: ctrl.signal } : {})
      });
      if (timer) clearTimeout(timer);
      if (res.status >= 500 && attempt === 0) {
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      return { res, networkError: null };
    } catch (err) {
      if (timer) clearTimeout(timer);
      lastErr = err;
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  }
  return { res: null, networkError: lastErr };
}

export async function updateStudentCoordinatesOnServer(params: {
  displayName?: string;
  matricule?: string;
  phone?: string;
  campus?: string;
  photoURL?: string;
  nfcTagId?: string;
  nfcP2pEnabled?: boolean;
  currentProfile: UserProfile;
}): Promise<{ success: boolean; queuedOffline?: boolean; user?: UserProfile; error?: string }> {
  try {
    try {
      await (auth as any).authStateReady?.();
    } catch {}
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (auth.currentUser) {
      const idToken = await auth.currentUser.getIdToken().catch(() => null);
      if (idToken) headers['Authorization'] = `Bearer ${idToken}`;
    }
    const oldMat = (params.currentProfile.matricule || '').trim().toUpperCase();
    const syncTok = getSavedSyncToken(oldMat);
    const payload = {
      displayName: params.displayName,
      matricule: params.matricule,
      phone: params.phone,
      campus: params.campus,
      ...(params.photoURL !== undefined ? { photoURL: params.photoURL } : {}),
      ...(params.nfcTagId !== undefined ? { nfcTagId: params.nfcTagId } : {}),
      ...(params.nfcP2pEnabled !== undefined ? { nfcP2pEnabled: params.nfcP2pEnabled } : {}),
      ...(syncTok ? { syncToken: syncTok } : {})
    };

    const queueProfileOffline = async (): Promise<{ success: boolean; queuedOffline: boolean; user: UserProfile }> => {
      const cleanMat = (params.matricule || params.currentProfile.matricule || '').trim().toUpperCase();
      const cleanName = (params.displayName || params.currentProfile.displayName || '').trim() || cleanMat;
      const cleanPhone = params.phone !== undefined ? params.phone.trim() : (params.currentProfile.phone || '');
      const cleanCampus = (params.campus !== undefined ? params.campus : (params.currentProfile.campus || 'Campus UPGC Korhogo')).trim();
      const nextPhoto = params.photoURL !== undefined ? params.photoURL : params.currentProfile.photoURL;
      const nextNfcTagId =
        params.nfcTagId !== undefined
          ? params.nfcTagId.trim().toUpperCase().replace(/[^A-Z0-9:_-]/g, '').slice(0, 64)
          : params.currentProfile.nfcTagId;
      const optimisticUser: UserProfile = {
        ...params.currentProfile,
        matricule: cleanMat || params.currentProfile.matricule,
        displayName: cleanName || params.currentProfile.displayName,
        phone: cleanPhone,
        campus: cleanCampus,
        photoURL: nextPhoto || undefined,
        nfcTagId: nextNfcTagId || undefined,
        nfcP2pEnabled: params.nfcP2pEnabled !== undefined ? params.nfcP2pEnabled : params.currentProfile.nfcP2pEnabled,
      };
      saveLocalUserProfile(optimisticUser);
      updateStudentInLocalRegistry(optimisticUser);
      await enqueueOfflineAction({
        id: `profile_update_${oldMat || params.currentProfile.uid}`,
        type: 'profile_update',
        endpoint: '/api/student/update-profile',
        payload,
        label: 'Mise à jour du profil',
      });
      return { success: true, queuedOffline: true, user: optimisticUser };
    };

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return queueProfileOffline();
    }

    const { res, networkError } = await fetchProfileUpdateWithRetry(headers, payload);

    if (res) {
      const ct = res.headers.get('content-type') || '';
      if (res.status === 429) {
        markFirestoreQuotaExceeded('update_profile');
        return {
          success: false,
          error: 'Service temporairement saturé. Vos données sont en sécurité — réessayez dans un instant.'
        };
      }
      if (ct.includes('application/json')) {
        const data: any = await res.json().catch(() => null);
        if (data?.quotaExceeded) {
          markFirestoreQuotaExceeded('update_profile');
          return {
            success: false,
            error: data?.error || 'Service temporairement saturé. Réessayez dans un instant.'
          };
        }
        if (res.ok && data?.success && data?.user) {
          const updated: UserProfile = {
            ...params.currentProfile,
            ...data.user,
            savedTickets: deduplicateTickets(data.user.savedTickets || params.currentProfile.savedTickets || [])
          };
          saveLocalUserProfile(updated);
          updateStudentInLocalRegistry(updated);
          if (updated.matricule && syncTok) {
            saveSyncToken(updated.matricule, syncTok);
          }
          return { success: true, user: updated };
        }
        if (res.status < 500) {
          return { success: false, error: data?.error || 'Impossible de mettre à jour vos coordonnées.' };
        }
      }
    }

    // Secours direct Firestore Client si la requête Worker a échoué (réseau 3G Safari / prévisualisation)
    if (auth.currentUser && auth.currentUser.emailVerified) {
      try {
        const fbUid = auth.currentUser.uid;
        const cleanMat = (params.matricule || params.currentProfile.matricule || '').trim().toUpperCase();
        const cleanName = (params.displayName || params.currentProfile.displayName || '').trim() || cleanMat;
        const cleanPhone = params.phone !== undefined ? params.phone.trim() : (params.currentProfile.phone || '');
        const cleanCampus = (params.campus !== undefined ? params.campus : (params.currentProfile.campus || 'Campus UPGC Korhogo')).trim();

        const qSnap = await getDocs(query(collection(db, 'students'), where('firebaseUid', '==', fbUid), limit(1)));
        const nowIso = new Date().toISOString();

        if (!qSnap.empty) {
          const existingDoc = qSnap.docs[0];
          const existingData = existingDoc.data() as UserProfile;
          const finalMat = cleanMat || existingData.matricule || oldMat;
          const nextPhoto = params.photoURL !== undefined ? params.photoURL : (existingData.photoURL || '');
          await setDoc(
            existingDoc.ref,
            {
              matricule: finalMat,
              displayName: cleanName,
              phone: cleanPhone,
              campus: cleanCampus,
              ...(params.photoURL !== undefined ? { photoURL: nextPhoto } : {}),
              university: 'UPGC Korhogo',
              lastSync: nowIso
            },
            { merge: true }
          );

          if (finalMat) {
            const dirId = sanitizeMatriculeId(finalMat);
            await setDoc(
              doc(db, 'student_directory', dirId),
              {
                matricule: finalMat,
                displayName: cleanName,
                campus: cleanCampus,
                ...(nextPhoto ? { photoURL: nextPhoto } : { photoURL: '' }),
                firebaseUid: fbUid,
                updatedAt: nowIso
              },
              { merge: true }
            ).catch(() => {});
          }

          const updated: UserProfile = {
            ...params.currentProfile,
            ...existingData,
            matricule: finalMat,
            displayName: cleanName,
            phone: cleanPhone,
            campus: cleanCampus,
            photoURL: nextPhoto || undefined,
            university: 'UPGC Korhogo',
            savedTickets: deduplicateTickets(existingData.savedTickets || params.currentProfile.savedTickets || [])
          };
          saveLocalUserProfile(updated);
          updateStudentInLocalRegistry(updated);
          if (updated.matricule && syncTok) {
            saveSyncToken(updated.matricule, syncTok);
          }
          return { success: true, user: updated };
        }

        if (cleanMat) {
          const safeId = sanitizeMatriculeId(cleanMat);
          const nextPhoto = params.photoURL !== undefined ? params.photoURL : (params.currentProfile.photoURL || '');
          const newDocPayload: UserProfile & { firebaseUid: string; lastSync: string } = {
            uid: params.currentProfile.uid || fbUid,
            firebaseUid: fbUid,
            matricule: cleanMat,
            displayName: cleanName,
            email: auth.currentUser.email || params.currentProfile.email || '',
            role: 'student',
            balance: 0,
            phone: cleanPhone,
            campus: cleanCampus,
            ...(nextPhoto ? { photoURL: nextPhoto } : {}),
            university: 'UPGC Korhogo',
            savedTickets: [],
            lastSync: nowIso
          };
          await setDoc(doc(db, 'students', safeId), newDocPayload, { merge: true });
          await setDoc(
            doc(db, 'student_directory', safeId),
            {
              matricule: cleanMat,
              displayName: cleanName,
              campus: cleanCampus,
              ...(nextPhoto ? { photoURL: nextPhoto } : {}),
              firebaseUid: fbUid,
              updatedAt: nowIso
            },
            { merge: true }
          ).catch(() => {});

          const updated: UserProfile = {
            ...params.currentProfile,
            ...newDocPayload,
            savedTickets: deduplicateTickets(params.currentProfile.savedTickets || [])
          };
          saveLocalUserProfile(updated);
          updateStudentInLocalRegistry(updated);
          return { success: true, user: updated };
        }
      } catch (fbErr: any) {
        if (isQuotaErrLike(fbErr)) {
          markFirestoreQuotaExceeded('update_profile_sdk');
          return {
            success: false,
            error: 'Service temporairement saturé. Réessayez dans un instant.'
          };
        }
        return { success: false, error: formatNetworkUpdateError(fbErr) };
      }
    }

    if (networkError) {
      return queueProfileOffline();
    }
    return { success: false, error: 'Serveur de mise à jour temporairement indisponible. Réessayez.' };
  } catch (err: any) {
    return { success: false, error: formatNetworkUpdateError(err) };
  }
}

export async function lookupStudentByMatricule(matricule: string): Promise<UserProfile | null> {
  const clean = (matricule || '').trim().toUpperCase();
  if (!clean || clean.length < 3) return null;

  // 0. Voie principale 100% Backend : POST /api/student/lookup (Cloudflare SQLite VAULT)
  let workerUnavailable = false;
  try {
    const reqHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
    const adminTok = getAdminToken();
    if (adminTok) reqHeaders['X-Admin-Token'] = adminTok;
    if (auth.currentUser) {
      const fbTok = await auth.currentUser.getIdToken().catch(() => null);
      if (fbTok) reqHeaders['Authorization'] = `Bearer ${fbTok}`;
    }
    let callerSyncToken: string | null = null;
    try {
      const rawSession = localStorage.getItem(STORAGE_KEY) || localStorage.getItem('crou_current_user');
      if (rawSession) {
        const parsedSession = JSON.parse(rawSession);
        if (parsedSession?.matricule) callerSyncToken = getSavedSyncToken(parsedSession.matricule);
      }
    } catch {}
    const apiRes = await fetch('/api/student/lookup', {
      method: 'POST',
      headers: reqHeaders,
      body: JSON.stringify({
        matricule: clean,
        ...(callerSyncToken ? { syncToken: callerSyncToken } : {})
      })
    });
    const ct = apiRes.headers.get('content-type') || '';
    if (apiRes.ok && ct.includes('application/json')) {
      const data: any = await apiRes.json();
      const stu = data?.student || (data?.found ? data : null);
      if (data?.found && stu && (stu.matricule || stu.displayName)) {
        return {
          uid: stu.firebaseUid || stu.uid || stu.matricule || clean,
          matricule: stu.matricule || clean,
          displayName: stu.displayName || `Étudiant (${clean})`,
          campus: stu.campus || 'Campus UPGC Korhogo',
          photoURL: stu.photoURL || undefined,
          email: '',
          role: 'student',
          balance: 0,
          savedTickets: []
        } as UserProfile;
      }
      if (data?.found === false) {
        return null;
      }
    } else if (apiRes.status === 404 || !ct.includes('application/json')) {
      workerUnavailable = true;
    } else {
      return null;
    }
  } catch {
    workerUnavailable = true;
  }

  if (!workerUnavailable) return null;

  // 1. Requête annuaire non-PII (autorisée pour tous les utilisateurs authentifiés)
  try {
    const dirRest = await fetchStudentDirectoryRest(clean);
    if (dirRest) {
      return {
        uid: dirRest.firebaseUid,
        matricule: dirRest.matricule,
        displayName: dirRest.displayName,
        campus: dirRest.campus || 'Campus UPGC Korhogo',
        photoURL: dirRest.photoURL || undefined,
        email: '',
        role: 'student',
        balance: 0,
        savedTickets: []
      } as UserProfile;
    }
  } catch {}

  try {
    const dirSnap = await getDoc(doc(db, 'student_directory', sanitizeMatriculeId(clean)));
    if (dirSnap.exists()) {
      const d = dirSnap.data() as any;
      return {
        uid: d.firebaseUid || clean,
        matricule: d.matricule || clean,
        displayName: d.displayName || `Étudiant (${clean})`,
        campus: d.campus || 'Campus UPGC Korhogo',
        photoURL: d.photoURL || undefined,
        email: '',
        role: 'student',
        balance: 0,
        savedTickets: []
      } as UserProfile;
    }
  } catch {}

  // 2. Fallback students (admin uniquement ou proprio)
  try {
    const restStudent = await fetchStudentRest(clean);
    if (restStudent) return restStudent;
  } catch {}

  const localRegistry = getLocalStudentsRegistry();
  if (localRegistry[clean]) return localRegistry[clean];

  return null;
}

// Verrou de concurrence en mémoire pour garantir qu'un ticket ne peut JAMAIS être transféré en double
const activeTicketTransferLocks = new Set<string>();

/**
 * Transfère STRICTEMENT 1 seul ticket repas d'un étudiant à un autre via transaction atomique Firestore :
 * - Exemple : 4 tickets -> envoie 1 -> expéditeur passe à 3, destinataire reçoit +1.
 * - Transaction Firestore atomique (runTransaction) sur sender, recipient et tickets/*.
 * - Aucun doublon par id vs ticketNumber ni réinjection par cache.
 */
export async function transferMealTicketToStudent(
  senderProfile: UserProfile,
  ticketIdOrNumber: string,
  recipientMatricule: string,
  _optionalNote?: string
): Promise<{
  success: boolean;
  needsFirebaseAuth?: boolean;
  error?: string;
  updatedSender?: UserProfile;
  transferredTicket?: MealTicket;
  recipientName?: string;
  recipientMatricule?: string;
  recipientPhotoURL?: string;
}> {
  const senderMat = (senderProfile.matricule || senderProfile.uid || "").trim().toUpperCase();
  const cleanRecipientMat = (recipientMatricule || "").trim().toUpperCase();

  if (!cleanRecipientMat || cleanRecipientMat.length < 4) {
    return {
      success: false,
      error: "Veuillez saisir un numéro de matricule étudiant valide (au moins 4 caractères, ex: 32165498 ou UPGC-2026-XXXX)."
    };
  }

  if (senderMat && cleanRecipientMat === senderMat) {
    return {
      success: false,
      error: "Vous ne pouvez pas vous transférer un ticket à vous-même."
    };
  }

  const senderTickets = deduplicateTickets(senderProfile.savedTickets || []);
  const ticketToTransfer = senderTickets.find(
    t => (t.id === ticketIdOrNumber || t.ticketNumber === ticketIdOrNumber) && t.status === "valid"
  );

  if (!ticketToTransfer) {
    return {
      success: false,
      error: "Ce ticket n'est plus disponible dans votre compte ou a déjà été utilisé/transféré."
    };
  }

  // Attendre la réhydratation de Firebase Auth (important sur PWA / iOS Safari au démarrage)
  try {
    await (auth as any).authStateReady?.();
  } catch {}

  const activeFbUser = auth.currentUser && auth.currentUser.emailVerified ? auth.currentUser : null;
  const senderSyncToken = getSavedSyncToken(senderMat);
  if (!activeFbUser && !senderSyncToken) {
    return {
      success: false,
      needsFirebaseAuth: true,
      error: "Session expirée. Déconnectez-vous puis reconnectez-vous avec votre e-mail ou matricule pour transférer un ticket."
    };
  }

  const serialKey = (ticketToTransfer.ticketNumber || ticketToTransfer.id).trim().toUpperCase();
  const ticketIdKey = (ticketToTransfer.id || serialKey).trim();

  if (activeTicketTransferLocks.has(serialKey) || activeTicketTransferLocks.has(ticketIdKey)) {
    return {
      success: false,
      error: "Ce ticket est actuellement en cours de transfert. Veuillez patienter un instant..."
    };
  }

  activeTicketTransferLocks.add(serialKey);
  if (ticketIdKey) activeTicketTransferLocks.add(ticketIdKey);

  try {
    // Voie principale : Endpoint Cloudflare Worker atomique (/api/tickets/transfer)
    // Vérifie le token Firebase, valide la propriété, supprime l'ancien doc legacy s'il existe
    // et crédite immédiatement le bénéficiaire dans Firestore.
    let workerUnavailable = false;
    try {
      const idToken = activeFbUser ? await activeFbUser.getIdToken().catch(() => null) : null;
      const reqHeaders: Record<string, string> = { "Content-Type": "application/json" };
      if (idToken) reqHeaders["Authorization"] = `Bearer ${idToken}`;
      const apiRes = await fetch("/api/tickets/transfer", {
        method: "POST",
        headers: reqHeaders,
        body: JSON.stringify({
          ticketNumber: serialKey,
          ticketId: ticketIdKey,
          senderMatricule: senderMat,
          senderDisplayName: senderProfile.displayName,
          recipientMatricule: cleanRecipientMat,
          note: _optionalNote || "",
          ticket: ticketToTransfer,
          ...(senderSyncToken ? { syncToken: senderSyncToken } : {})
        })
      });

      const contentType = apiRes.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        const apiData: any = await apiRes.json().catch(() => null);
        if (apiRes.ok && apiData?.success && apiData?.transferredTicket) {
          const resolvedMat = String(apiData.recipientMatricule || cleanRecipientMat).toUpperCase();
          const remainingTickets = deduplicateTickets(
            Array.isArray(apiData.savedTickets)
              ? apiData.savedTickets
              : senderTickets.filter(
                  t => t.ticketNumber !== serialKey && (!ticketIdKey || t.id !== ticketIdKey)
                )
          );
          const updatedSender: UserProfile = {
            ...senderProfile,
            matricule: String(apiData.senderMatricule || senderMat),
            savedTickets: remainingTickets
          };
          markTicketTransferredOut(apiData.transferredTicket, senderMat);
          clearTicketTransferredOut(apiData.transferredTicket, resolvedMat);
          saveLocalUserProfile(updatedSender);
          if (senderMat) {
            try {
              localStorage.setItem(`crou_student_vault_${senderMat}`, JSON.stringify(updatedSender.savedTickets));
            } catch {}
            updateStudentInLocalRegistry(updatedSender);
          }
          return {
            success: true,
            updatedSender,
            transferredTicket: apiData.transferredTicket,
            recipientName: apiData.recipientName || `Étudiant (${resolvedMat})`,
            recipientMatricule: resolvedMat,
            recipientPhotoURL: apiData.recipientPhotoURL || undefined
          };
        }
        return {
          success: false,
          needsFirebaseAuth: Boolean(apiData?.needsFirebaseAuth) || apiRes.status === 401,
          error: apiData?.error || `Échec du transfert serveur (${apiRes.status}).`
        };
      } else {
        workerUnavailable = true;
      }
    } catch (apiErr) {
      console.warn("Worker /api/tickets/transfer unavailable, using Firestore fallback:", apiErr);
      workerUnavailable = true;
    }

    if (!workerUnavailable) {
      return {
        success: false,
        error: "Réponse serveur inattendue lors du transfert."
      };
    }

    // Fallback Firestore direct (ex: dev local sans Worker — requiert Firebase Auth)
    if (!activeFbUser) {
      return {
        success: false,
        needsFirebaseAuth: true,
        error: "Serveur momentanément indisponible. Vérifiez votre connexion internet et réessayez."
      };
    }
    const senderDir = senderMat ? await fetchStudentDirectoryRest(senderMat).catch(() => null) : null;
    const recipientDir = await fetchStudentDirectoryRest(cleanRecipientMat).catch(() => null);
    const resolvedSenderDoc = senderMat ? await fetchStudentRest(senderMat).catch(() => null) : null;
    let safeSenderId = sanitizeMatriculeId(resolvedSenderDoc?.matricule || senderDir?.matricule || senderMat);

    // Vérifier si le document étudiant existe sous safeSenderId ou via firebaseUid
    try {
      const directSnap = await getDoc(doc(db, "students", safeSenderId));
      if (!directSnap.exists()) {
        const uidMatches = await getDocs(
          query(collection(db, "students"), where("firebaseUid", "==", activeFbUser.uid), limit(2))
        );
        if (!uidMatches.empty) {
          safeSenderId = uidMatches.docs[0].id;
        }
      }
    } catch {}

    const existingScan = await fetchTicketScanLockRest(serialKey).catch(() => null);
    if (existingScan) {
      return {
        success: false,
        error: `🚨 Transfert impossible : Ce ticket (${serialKey}) a déjà été scanné à ${existingScan.scannedTime || "ce service"}.`
      };
    }

    let txResult: {
      updatedSender: UserProfile;
      transferredTicket: MealTicket;
      recipientName: string;
    } | null = null;

    const normMat = (m: string) => m.replace(/^0+/, "").toUpperCase();
    const resolvedRecipientMat = (recipientDir?.matricule || cleanRecipientMat).toUpperCase();
    const resolvedRecipientName = recipientDir?.displayName || `Étudiant (${resolvedRecipientMat})`;
    const resolvedRecipientUid = recipientDir?.firebaseUid || resolvedRecipientMat;

    const sanitizeTicketForRules = (raw: MealTicket & { firebaseUid?: string }) => {
      const allowedKeys = [
        "id", "ticketNumber", "firebaseUid", "studentId", "studentName", "studentMatricule",
        "studentDocId", "paymentClaimId", "canteenId", "canteenName", "dishName", "mealType",
        "date", "price", "status", "qrCodeData", "purchaseTime", "usedTime",
        "transferredFrom", "transferredFromPhoto", "transferredTo", "transferredAt"
      ];
      const clean: Record<string, any> = {};
      for (const k of allowedKeys) {
        const val = (raw as any)[k];
        if (val !== undefined && val !== null) clean[k] = val;
      }
      clean.price = 200;
      clean.status = "valid";
      return clean;
    };

    try {
      txResult = await runTransaction(db, async (tx) => {
        const senderRef = doc(db, "students", safeSenderId);
        const tktSerialRef = doc(db, "tickets", serialKey);
        const tktIdRef = (ticketIdKey && ticketIdKey !== serialKey) ? doc(db, "tickets", ticketIdKey) : null;
        const scanLockRef = doc(db, "ticket_scans", serialKey);

        const [senderSnap, tktSerialSnap, tktIdSnap, scanLockSnap] = await Promise.all([
          tx.get(senderRef),
          tx.get(tktSerialRef),
          tktIdRef ? tx.get(tktIdRef) : Promise.resolve(null),
          tx.get(scanLockRef)
        ]);

        if (scanLockSnap.exists()) {
          const sData = scanLockSnap.data() as any;
          throw new Error(`ALREADY_USED:${sData?.scannedTime || "service précédent"}`);
        }

        const cloudTicketDoc = (
          tktSerialSnap.exists()
            ? tktSerialSnap.data()
            : (tktIdSnap && tktIdSnap.exists() ? tktIdSnap.data() : null)
        ) as (MealTicket & { firebaseUid?: string }) | null;

        if (cloudTicketDoc) {
          if (cloudTicketDoc.status === "used") {
            throw new Error(`ALREADY_USED:${cloudTicketDoc.usedTime || "service précédent"}`);
          }
          if (cloudTicketDoc.studentMatricule && senderMat && normMat(cloudTicketDoc.studentMatricule) !== normMat(senderMat)) {
            throw new Error(`ALREADY_TRANSFERRED:${cloudTicketDoc.studentMatricule}`);
          }
        }

        const cloudSenderData = senderSnap.exists() ? (senderSnap.data() as any) : null;
        const authoritativeSenderTickets = deduplicateTickets(
          cloudSenderData && Array.isArray(cloudSenderData.savedTickets)
            ? cloudSenderData.savedTickets
            : senderTickets
        );

        const exactIndex = authoritativeSenderTickets.findIndex(
          t => (t.ticketNumber === serialKey || t.id === ticketIdKey || t.id === ticketIdOrNumber || t.ticketNumber === ticketIdOrNumber) && t.status === "valid"
        );
        if (exactIndex === -1) {
          throw new Error("NOT_FOUND_OR_USED");
        }

        const chosenTicket = authoritativeSenderTickets[exactIndex];
        const chosenNum = chosenTicket.ticketNumber;
        const chosenId = chosenTicket.id;

        const nextSenderTickets = authoritativeSenderTickets.filter((t, idx) => {
          if (idx === exactIndex) return false;
          if (chosenNum && t.ticketNumber === chosenNum) return false;
          if (chosenId && t.id === chosenId) return false;
          return true;
        });

        const prevTransferredOut: string[] = Array.isArray(cloudSenderData?.transferredOutSerials)
          ? cloudSenderData.transferredOutSerials
          : [];
        const nextTransferredOut = Array.from(new Set([serialKey, ...prevTransferredOut])).slice(0, 150);

        const newQrData = JSON.stringify({
          app: "CROUK_RESTO_U",
          tkt: chosenTicket.ticketNumber,
          mat: resolvedRecipientMat,
          cnt: chosenTicket.canteenId,
          dish: chosenTicket.dishName,
          date: chosenTicket.date,
          prc: chosenTicket.price,
          ts: Date.now()
        });
        const nowTxIso = new Date().toISOString();

        const transferredTicket: MealTicket & { firebaseUid?: string } = {
          ...chosenTicket,
          firebaseUid: resolvedRecipientUid,
          studentId: resolvedRecipientUid,
          studentName: resolvedRecipientName,
          studentMatricule: resolvedRecipientMat,
          qrCodeData: newQrData,
          transferredFrom: senderProfile.displayName || senderMat || "Un camarade",
          ...(senderProfile.photoURL ? { transferredFromPhoto: senderProfile.photoURL } : {}),
          transferredTo: resolvedRecipientMat,
          transferredAt: nowTxIso
        };

        const nextSenderProfile: UserProfile = {
          ...senderProfile,
          ...(cloudSenderData || {}),
          matricule: senderMat,
          savedTickets: nextSenderTickets
        };

        if (senderSnap.exists()) {
          tx.update(senderRef, {
            savedTickets: nextSenderTickets,
            transferredOutSerials: nextTransferredOut,
            lastTransferAt: nowTxIso
          });
        }

        if (tktSerialSnap.exists()) {
          tx.update(tktSerialRef, {
            firebaseUid: resolvedRecipientUid,
            studentId: resolvedRecipientUid,
            studentName: resolvedRecipientName,
            studentMatricule: resolvedRecipientMat,
            qrCodeData: newQrData,
            transferredFrom: transferredTicket.transferredFrom,
            ...(transferredTicket.transferredFromPhoto ? { transferredFromPhoto: transferredTicket.transferredFromPhoto } : {}),
            transferredTo: resolvedRecipientMat,
            transferredAt: nowTxIso
          });
        } else {
          tx.set(tktSerialRef, sanitizeTicketForRules(transferredTicket));
        }

        if (tktIdRef && tktIdSnap && tktIdSnap.exists()) {
          tx.delete(tktIdRef);
        }

        return {
          updatedSender: nextSenderProfile,
          transferredTicket,
          recipientName: resolvedRecipientName
        };
      });
    } catch (txErr: any) {
      const msg = String(txErr?.message || "");
      if (msg.startsWith("ALREADY_USED:")) {
        const usedAt = msg.split(":")[1] || "ce service";
        return {
          success: false,
          error: `🚨 Transfert impossible : Ce ticket (${ticketToTransfer.ticketNumber}) a déjà été scanné et consommé à ${usedAt}.`
        };
      }
      if (msg.startsWith("ALREADY_TRANSFERRED:") || msg === "NOT_FOUND_OR_USED") {
        return {
          success: false,
          error: "Ce ticket a déjà été transféré ou n'est plus disponible dans votre compte."
        };
      }

      console.warn("Firestore runTransaction transfer fallback atomic REST:", txErr);
      const [cloudTicket, cloudIdTicket, restSender, scanCheck] = await Promise.all([
        fetchTicketRest(serialKey).catch(() => null),
        ticketIdKey && ticketIdKey !== serialKey ? fetchTicketRest(ticketIdKey).catch(() => null) : Promise.resolve(null),
        senderMat ? fetchStudentRest(senderMat).catch(() => null) : Promise.resolve(null),
        fetchTicketScanLockRest(serialKey).catch(() => null)
      ]);

      if (scanCheck || cloudTicket?.status === "used") {
        return {
          success: false,
          error: `🚨 Transfert impossible : Ce ticket (${serialKey}) a déjà été scanné et consommé.`
        };
      }
      if (cloudTicket?.studentMatricule && senderMat && normMat(cloudTicket.studentMatricule) !== normMat(senderMat)) {
        return {
          success: false,
          error: "Ce ticket a déjà été transféré à un autre étudiant."
        };
      }

      const baseSenderTickets = deduplicateTickets(
        restSender && Array.isArray(restSender.savedTickets) ? restSender.savedTickets : senderTickets
      );
      const chosen = baseSenderTickets.find(
        t => (t.ticketNumber === serialKey || t.id === ticketIdKey || t.id === ticketIdOrNumber || t.ticketNumber === ticketIdOrNumber) && t.status === "valid"
      );
      if (!chosen) {
        return {
          success: false,
          error: "Ce ticket n'est plus disponible dans votre compte ou a déjà été transféré."
        };
      }

      const newQrData = JSON.stringify({
        app: "CROUK_RESTO_U",
        tkt: chosen.ticketNumber,
        mat: resolvedRecipientMat,
        cnt: chosen.canteenId,
        dish: chosen.dishName,
        date: chosen.date,
        prc: chosen.price,
        ts: Date.now()
      });
      const nowTxIso = new Date().toISOString();

      const transferredTicket: MealTicket & { firebaseUid?: string } = {
        ...chosen,
        firebaseUid: resolvedRecipientUid,
        studentId: resolvedRecipientUid,
        studentName: resolvedRecipientName,
        studentMatricule: resolvedRecipientMat,
        qrCodeData: newQrData,
        transferredFrom: senderProfile.displayName || senderMat || "Un camarade",
        ...(senderProfile.photoURL ? { transferredFromPhoto: senderProfile.photoURL } : {}),
        transferredTo: resolvedRecipientMat,
        transferredAt: nowTxIso
      };

      const nextSenderTickets = baseSenderTickets.filter(
        t => t.ticketNumber !== chosen.ticketNumber && (!chosen.id || t.id !== chosen.id)
      );
      const nextSenderProfile: UserProfile = {
        ...senderProfile,
        savedTickets: nextSenderTickets
      };

      const prevOut = Array.isArray((restSender as any)?.transferredOutSerials)
        ? (restSender as any).transferredOutSerials
        : [];
      const nextOut = Array.from(new Set([serialKey, ...prevOut])).slice(0, 150);

      const writes: any[] = [];
      if (restSender) {
        writes.push({
          collection: "students",
          docId: safeSenderId,
          data: {
            savedTickets: nextSenderTickets,
            transferredOutSerials: nextOut,
            lastTransferAt: nowTxIso
          },
          updateMask: ["savedTickets", "transferredOutSerials", "lastTransferAt"]
        });
      }

      if (cloudTicket) {
        writes.push({
          collection: "tickets",
          docId: serialKey,
          preconditionExists: true,
          data: {
            firebaseUid: resolvedRecipientUid,
            studentId: resolvedRecipientUid,
            studentName: resolvedRecipientName,
            studentMatricule: resolvedRecipientMat,
            qrCodeData: newQrData,
            transferredFrom: transferredTicket.transferredFrom,
            ...(transferredTicket.transferredFromPhoto ? { transferredFromPhoto: transferredTicket.transferredFromPhoto } : {}),
            transferredTo: resolvedRecipientMat,
            transferredAt: nowTxIso
          },
          updateMask: [
            "firebaseUid", "studentId", "studentName", "studentMatricule",
            "qrCodeData", "transferredFrom",
            ...(transferredTicket.transferredFromPhoto ? ["transferredFromPhoto"] : []),
            "transferredTo", "transferredAt"
          ]
        });
      } else {
        writes.push({
          collection: "tickets",
          docId: serialKey,
          preconditionExists: false,
          data: sanitizeTicketForRules(transferredTicket)
        });
      }

      if (cloudIdTicket && ticketIdKey && ticketIdKey !== serialKey) {
        writes.push({
          collection: "tickets",
          docId: ticketIdKey,
          deleteDoc: true
        });
      }

      const restCommit = await atomicCommitRest(writes);
      if (!restCommit.ok) {
        const errDetail = String(restCommit.error || "");
        return {
          success: false,
          error: errDetail
            ? `Impossible de valider le transfert sur Firestore (${errDetail.slice(0, 140)}).`
            : "Impossible de valider le transfert sur le serveur. Aucun ticket n'a été envoyé."
        };
      }

      txResult = {
        updatedSender: nextSenderProfile,
        transferredTicket,
        recipientName: resolvedRecipientName
      };
    }

    markTicketTransferredOut(txResult.transferredTicket, senderMat);
    clearTicketTransferredOut(txResult.transferredTicket, resolvedRecipientMat);

    saveLocalUserProfile(txResult.updatedSender);
    if (senderMat) {
      try {
        localStorage.setItem(`crou_student_vault_${senderMat}`, JSON.stringify(txResult.updatedSender.savedTickets));
      } catch {}
      updateStudentInLocalRegistry(txResult.updatedSender);
    }

    return {
      success: true,
      updatedSender: txResult.updatedSender,
      transferredTicket: txResult.transferredTicket,
      recipientName: txResult.recipientName,
      recipientMatricule: resolvedRecipientMat,
      recipientPhotoURL: (recipientDir as any)?.photoURL || undefined
    };
  } finally {
    activeTicketTransferLocks.delete(serialKey);
    if (ticketIdKey) activeTicketTransferLocks.delete(ticketIdKey);
  }
}

/**
 * Écoute en temps réel les changements sur le profil et les tickets de l'étudiant.
 * Fait confiance au document cloud (savedTickets) pour refléter immédiatement achats, scans ET transferts sortants (4 -> 3)
 * sans jamais réinjecter un ticket qui vient d'être transféré.
 */
export function subscribeToStudentProfile(
  matricule: string,
  onUpdate: (updatedUser: UserProfile) => void
): () => void {
  if (!matricule) return () => {};
  const cleanMat = matricule.trim().toUpperCase();
  let cancelled = false;

  const runWorkerSync = async (ignoreHidden = false) => {
    if (cancelled) return;
    if (!ignoreHidden && typeof document !== 'undefined' && document.hidden) return;
    const current = getLocalUserProfile();
    if (!current || !current.matricule || current.matricule.toUpperCase() !== cleanMat) return;
    try {
      const synced = await syncStudentTicketsWithFirestore(current, { force: true });
      if (cancelled || !synced) return;
      if (
        JSON.stringify(synced.savedTickets) !== JSON.stringify(current.savedTickets) ||
        synced.isBlocked !== current.isBlocked ||
        synced.pinHash !== current.pinHash ||
        synced.pinFails !== current.pinFails
      ) {
        onUpdate(synced);
      }
    } catch {}
  };

  const unsubLive = subscribeLiveEvents(
    ['ticket:issued', 'ticket:used', 'ticket:received', 'ticket:transferred', 'profile:updated', 'student:catchup'],
    () => {
      void runWorkerSync(true);
    }
  );

  // Filet de sécurité léger sans quota Firestore (SQLite VAULT : 5M lectures/jour)
  const intervalId = typeof window !== 'undefined'
    ? window.setInterval(() => {
        void runWorkerSync(false);
      }, 90_000)
    : null;

  return () => {
    cancelled = true;
    unsubLive();
    if (intervalId !== null && typeof window !== 'undefined') {
      window.clearInterval(intervalId);
    }
  };
}

/**
 * Écoute en temps réel des tickets reçus / détenus via WebSocket LiveHub + /api/tickets/sync.
 */
export function subscribeToStudentTickets(
  _firebaseUid: string,
  matricule: string,
  onTicketsUpdate: (tickets: MealTicket[]) => void
): () => void {
  if (!matricule) return () => {};
  const cleanMat = matricule.trim().toUpperCase();
  let cancelled = false;

  const refreshTickets = async () => {
    if (cancelled) return;
    const current = getLocalUserProfile();
    if (!current || current.matricule?.toUpperCase() !== cleanMat) return;
    try {
      const synced = await syncStudentTicketsWithFirestore(current, { force: true });
      if (!cancelled && synced?.savedTickets) {
        onTicketsUpdate(synced.savedTickets);
      }
    } catch {}
  };

  const unsubLive = subscribeLiveEvents(
    ['ticket:issued', 'ticket:used', 'ticket:received', 'ticket:transferred', 'student:catchup'],
    () => {
      void refreshTickets();
    }
  );

  return () => {
    cancelled = true;
    unsubLive();
  };
}

/**
 * Hydrate ou crée un UserProfile CROU coordonné avec un utilisateur Firebase Auth (Google ou E-mail vérifié).
 * Vérifie les droits Admin (`metroone110@gmail.com` ou collection `admins`), protège contre l'usurpation
 * de matricule et enregistre l'annuaire public non-PII `student_directory/{matricule}`.
 */
const hydratingFirebaseUsers = new Map<string, Promise<{ success: boolean; user?: UserProfile; error?: string }>>();

export async function hydrateOrCreateProfileForFirebaseUser(
  fbUser: FirebaseUser,
  overrideMeta?: {
    displayName?: string;
    matricule?: string;
    campus?: string;
    phone?: string;
    authProvider?: string;
    vaultPassword?: string;
  }
): Promise<{
  success: boolean;
  requiresPassvoice2fa?: boolean;
  pending2faToken?: string;
  externalUserId?: string;
  userPreview?: { displayName?: string; email?: string };
  user?: UserProfile;
  error?: string;
}> {
  const inflightKey = fbUser.uid && !overrideMeta?.matricule && !overrideMeta?.vaultPassword ? fbUser.uid : '';
  if (inflightKey) {
    const existingPromise = hydratingFirebaseUsers.get(inflightKey);
    if (existingPromise) return existingPromise;
  }

  const runPromise = hydrateOrCreateProfileForFirebaseUserImpl(fbUser, overrideMeta);
  if (inflightKey) {
    hydratingFirebaseUsers.set(inflightKey, runPromise);
  }
  try {
    return await runPromise;
  } finally {
    if (inflightKey) {
      hydratingFirebaseUsers.delete(inflightKey);
    }
  }
}

async function hydrateOrCreateProfileForFirebaseUserImpl(
  fbUser: FirebaseUser,
  overrideMeta?: {
    displayName?: string;
    matricule?: string;
    campus?: string;
    phone?: string;
    authProvider?: string;
    vaultPassword?: string;
  }
): Promise<{
  success: boolean;
  requiresPassvoice2fa?: boolean;
  pending2faToken?: string;
  externalUserId?: string;
  userPreview?: { displayName?: string; email?: string };
  user?: UserProfile;
  error?: string;
}> {
  const pendingMeta = peekPendingFirebaseMeta(fbUser.uid) || {};
  const cleanEmail = (fbUser.email || '').trim().toLowerCase();
  const localCurrent = getLocalUserProfile();
  const localUnlinkedMat =
    localCurrent &&
    localCurrent.role === 'student' &&
    (!(localCurrent as any).firebaseUid || (localCurrent as any).authProvider === 'matricule_local') &&
    localCurrent.matricule &&
    !localCurrent.matricule.toUpperCase().startsWith('FB-')
      ? localCurrent.matricule.trim().toUpperCase()
      : '';
  const rawMetaMat = (
    overrideMeta?.matricule ||
    pendingMeta.matricule ||
    localUnlinkedMat ||
    ''
  ).trim().toUpperCase();

  const resolvedProviderId = overrideMeta?.authProvider ||
    (fbUser.providerData?.[0]?.providerId === 'google.com' ? 'firebase_google' : 'firebase_email');

  // 0. Voie principale serveur Cloudflare SQLite (/api/student/firebase-sync)
  let workerUnavailable = false;
  try {
    const idToken = await fbUser.getIdToken().catch(() => null);
    if (idToken) {
      const apiRes = await fetch('/api/student/firebase-sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({
          ...(rawMetaMat ? { matricule: rawMetaMat } : {}),
          displayName: (overrideMeta?.displayName || pendingMeta.displayName || fbUser.displayName || '').trim(),
          campus: overrideMeta?.campus || pendingMeta.campus || '',
          phone: overrideMeta?.phone || pendingMeta.phone || '',
          photoURL: fbUser.photoURL || '',
          authProvider: resolvedProviderId,
          ...(overrideMeta?.vaultPassword ? { vaultPassword: overrideMeta.vaultPassword } : {})
        })
      });
      const ct = apiRes.headers.get('content-type') || '';
      if (ct.includes('application/json')) {
        const data: any = await apiRes.json().catch(() => null);
        if (apiRes.ok && data?.success && data?.requiresPassvoice2fa && data?.pending2faToken) {
          clearPendingFirebaseMeta(fbUser.uid);
          return {
            success: false,
            requiresPassvoice2fa: true,
            pending2faToken: String(data.pending2faToken),
            externalUserId: String(data.externalUserId || 'crouk_admin'),
            userPreview: data.userPreview,
            error: 'Double authentification vocale PassVoice requise.',
          };
        }
        if (apiRes.ok && data?.success && data?.user) {
          const syncedMat = String(data.user.matricule || rawMetaMat || '').toUpperCase();
          if (data.syncToken && syncedMat) {
            saveSyncToken(syncedMat, String(data.syncToken));
          }
          if (data.adminToken) {
            saveAdminToken(String(data.adminToken));
          }
          const syncedUser: UserProfile = {
            ...data.user,
            matricule: syncedMat,
            savedTickets: deduplicateTickets(Array.isArray(data.user.savedTickets) ? data.user.savedTickets : [])
          };
          clearPendingFirebaseMeta(fbUser.uid);
          updateStudentInLocalRegistry(syncedUser);
          saveLocalUserProfile(syncedUser);
          return { success: true, user: syncedUser };
        }
        if (apiRes.status !== 404 && data) {
          return {
            success: false,
            error: data?.error || 'Impossible de charger votre profil étudiant.'
          };
        }
      } else {
        workerUnavailable = true;
      }
    }
  } catch (syncErr) {
    console.warn('Worker /api/student/firebase-sync fallback:', syncErr);
    workerUnavailable = true;
  }

  if (!workerUnavailable) {
    return { success: false, error: 'Impossible de synchroniser votre session.' };
  }

  const fallbackMat = `FB-${fbUser.uid.replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toUpperCase()}`;
  let cleanMatricule = rawMetaMat || fallbackMat;

  // 0. Vérifier si cet utilisateur Firebase Auth est Administrateur CROU
  let isAdminAccount = cleanEmail === 'metroone110@gmail.com';
  if (!isAdminAccount && fbUser.uid) {
    try {
      const adminSnap = await getDoc(doc(db, 'admins', fbUser.uid));
      if (adminSnap.exists()) {
        isAdminAccount = true;
      }
    } catch {}
  }

  // 1. Chercher d'abord si un profil `students` existe déjà pour cet UID Firebase
  let cloudProfile: (UserProfile & { firebaseUid?: string; authProvider?: string }) | null = null;
  let existingDocId: string | null = null;

  try {
    const uidQ = query(collection(db, 'students'), where('firebaseUid', '==', fbUser.uid), limit(1));
    const uidSnap = await getDocs(uidQ);
    if (!uidSnap.empty) {
      existingDocId = uidSnap.docs[0].id;
      cloudProfile = uidSnap.docs[0].data() as any;
      if (cloudProfile?.matricule) {
        cleanMatricule = cloudProfile.matricule.trim().toUpperCase();
      }
    }
  } catch (err) {
    console.warn('Firebase UID student lookup note:', err);
  }

  // 2. Sinon chercher par email vérifié (migration d'un ancien compte e-mail)
  if (!cloudProfile && cleanEmail) {
    try {
      const emailQ = query(collection(db, 'students'), where('email', '==', cleanEmail), limit(1));
      const emailSnap = await getDocs(emailQ);
      if (!emailSnap.empty) {
        existingDocId = emailSnap.docs[0].id;
        cloudProfile = emailSnap.docs[0].data() as any;
        if (cloudProfile?.matricule) {
          cleanMatricule = cloudProfile.matricule.trim().toUpperCase();
        }
      }
    } catch (err) {
      console.warn('Email student lookup note:', err);
    }
  }

  // 3. Sinon vérifier via l'annuaire non-PII si un matricule saisi appartient déjà à un tiers
  if (!cloudProfile && rawMetaMat) {
    let dirEntry: { matricule: string; displayName: string; firebaseUid: string } | null = null;
    try {
      dirEntry = await fetchStudentDirectoryRest(rawMetaMat);
    } catch {}
    if (!dirEntry) {
      try {
        const dSnap = await getDoc(doc(db, 'student_directory', sanitizeMatriculeId(rawMetaMat)));
        if (dSnap.exists()) dirEntry = dSnap.data() as any;
      } catch {}
    }

    if (dirEntry && dirEntry.firebaseUid && dirEntry.firebaseUid !== fbUser.uid) {
      return {
        success: false,
        error: `Le matricule ${rawMetaMat} appartient déjà à un autre compte étudiant. Laissez le champ matricule vide ou connectez-vous avec le compte lié.`
      };
    }

    if (isAdminAccount) {
      try {
        const cand = await fetchStudentRest(rawMetaMat);
        if (cand) {
          cloudProfile = cand as any;
          existingDocId = sanitizeMatriculeId(cand.matricule || rawMetaMat);
        }
      } catch {}
    }
  }

  const safeId = existingDocId || sanitizeMatriculeId(cleanMatricule);

  if (cloudProfile?.isBlocked && !isAdminAccount) {
    return {
      success: false,
      error: cloudProfile.blockedReason || '⚠️ Ce compte est bloqué pour sécurité. Veuillez vous adresser à l’administration CROU.'
    };
  }

  const localRegistry = getLocalStudentsRegistry();
  const localAccount = localRegistry[cleanMatricule];
  if (!cloudProfile && localAccount?.isBlocked && !isAdminAccount) {
    return {
      success: false,
      error: localAccount.blockedReason || '⚠️ Ce compte est bloqué pour sécurité. Veuillez vous adresser à l’administration CROU.'
    };
  }

  // Récupérer aussi les tickets liés au firebaseUid (y compris tickets reçus par transfert!)
  let uidTickets: MealTicket[] = [];
  try {
    const tq = query(collection(db, 'tickets'), where('firebaseUid', '==', fbUser.uid));
    const tSnap = await getDocs(tq);
    tSnap.forEach(d => {
      const t = d.data() as MealTicket;
      if (t && !isTicketTransferredOutFor(t, cleanMatricule)) {
        uidTickets.push(t);
      }
    });
  } catch {}

  const base = cloudProfile || localAccount;
  const providerId = overrideMeta?.authProvider ||
    (fbUser.providerData?.[0]?.providerId === 'google.com' ? 'firebase_google' : 'firebase_email');

  const displayName =
    (overrideMeta?.displayName && overrideMeta.displayName.trim()) ||
    (pendingMeta.displayName && pendingMeta.displayName.trim()) ||
    fbUser.displayName ||
    base?.displayName ||
    (cleanEmail ? cleanEmail.split('@')[0] : cleanMatricule);

  const cloudOutSet = new Set<string>(
    Array.isArray((cloudProfile as any)?.transferredOutSerials)
      ? (cloudProfile as any).transferredOutSerials.map((s: any) => String(s).toUpperCase())
      : []
  );

  const baseTickets = Array.isArray(base?.savedTickets) ? base!.savedTickets : [];
  const combinedTickets = deduplicateTickets([...baseTickets, ...uidTickets]).filter(t => {
    if (!t) return false;
    if (isTicketTransferredOutFor(t, cleanMatricule)) return false;
    const s = (t.ticketNumber || '').trim().toUpperCase();
    return !(s && cloudOutSet.has(s) && t.transferredTo?.toUpperCase() !== cleanMatricule);
  });

  const resolvedRole: 'student' | 'admin' = isAdminAccount
    ? 'admin'
    : ((base?.role === 'admin' && cleanEmail === 'metroone110@gmail.com') ? 'admin' : 'student');

  const profile: UserProfile & { firebaseUid?: string; authProvider?: string } = {
    uid: base?.uid || fbUser.uid,
    firebaseUid: fbUser.uid,
    matricule: cleanMatricule,
    email: cleanEmail || base?.email || `${cleanMatricule.toLowerCase()}@upgc.ci`,
    displayName,
    photoURL: base?.photoURL || fbUser.photoURL || undefined,
    role: resolvedRole,
    balance: typeof base?.balance === 'number' ? base.balance : 0,
    savedTickets: combinedTickets,
    university: base?.university || 'Université Peleforo Gbon Coulibaly (UPGC)',
    campus: overrideMeta?.campus || pendingMeta.campus || base?.campus || 'Campus UPGC Korhogo',
    phone: overrideMeta?.phone || pendingMeta.phone || base?.phone,
    isBlocked: false,
    pinSalt: base?.pinSalt,
    pinHash: base?.pinHash,
    pinFails: base?.pinFails || 0,
    authProvider: providerId,
    createdAt: base?.createdAt || fbUser.metadata?.creationTime || new Date().toISOString()
  };

  updateStudentInLocalRegistry(profile);
  saveLocalUserProfile(profile);

  const nowIso = new Date().toISOString();

  // Persistance Firestore respectant strictement firestore.rules (création vs migration vs mise à jour)
  try {
    const studentRef = doc(db, 'students', safeId);
    if (!cloudProfile) {
      await setDoc(studentRef, {
        uid: profile.uid,
        firebaseUid: fbUser.uid,
        matricule: cleanMatricule,
        email: profile.email,
        displayName: profile.displayName,
        ...(profile.photoURL ? { photoURL: profile.photoURL } : {}),
        role: resolvedRole,
        balance: 0,
        savedTickets: [],
        university: profile.university,
        campus: profile.campus,
        ...(profile.phone ? { phone: profile.phone } : {}),
        isBlocked: false,
        pinFails: 0,
        authProvider: providerId,
        createdAt: profile.createdAt,
        lastLogin: nowIso,
        lastSync: nowIso
      });
      clearPendingFirebaseMeta(fbUser.uid);
    } else if (!cloudProfile.firebaseUid) {
      await setDoc(
        studentRef,
        {
          firebaseUid: fbUser.uid,
          authProvider: providerId,
          displayName: profile.displayName,
          ...(profile.photoURL ? { photoURL: profile.photoURL } : {}),
          lastLogin: nowIso,
          lastSync: nowIso
        },
        { merge: true }
      );
      clearPendingFirebaseMeta(fbUser.uid);
    } else {
      await setDoc(
        studentRef,
        {
          displayName: profile.displayName,
          ...(profile.photoURL ? { photoURL: profile.photoURL } : {}),
          savedTickets: combinedTickets,
          authProvider: providerId,
          lastLogin: nowIso,
          lastSync: nowIso
        },
        { merge: true }
      );
      clearPendingFirebaseMeta(fbUser.uid);
    }
  } catch (fsErr) {
    console.warn('Firestore student hydration write note:', fsErr);
  }

  // Enregistrer / mettre à jour l'annuaire public non-PII
  await Promise.allSettled([
    saveStudentDirectoryRest({
      matricule: cleanMatricule,
      displayName: profile.displayName,
      campus: profile.campus,
      ...(profile.photoURL ? { photoURL: profile.photoURL } : {}),
      firebaseUid: fbUser.uid
    }),
    setDoc(
      doc(db, 'student_directory', safeId),
      {
        matricule: cleanMatricule,
        displayName: profile.displayName,
        campus: profile.campus || 'Campus UPGC Korhogo',
        ...(profile.photoURL ? { photoURL: profile.photoURL } : {}),
        firebaseUid: fbUser.uid,
        updatedAt: nowIso
      },
      { merge: true }
    )
  ]);

  return { success: true, user: profile };
}

/**
 * Connexion instantanée en 1 clic via Google (Firebase Authentication)
 */
export async function loginWithGoogleFirebase(options?: { requireAdmin?: boolean }): Promise<{
  success: boolean;
  requiresPassvoice2fa?: boolean;
  pending2faToken?: string;
  externalUserId?: string;
  userPreview?: { displayName?: string; email?: string };
  user?: UserProfile;
  redirectStarted?: boolean;
  shouldOfferEmailOtp?: boolean;
  autoOpenEmailOtp?: boolean;
  isDomainError?: boolean;
  isProjectSuspended?: boolean;
  error?: string;
}> {
  const authRes = await signInWithGoogleFirebase({ requireAdmin: options?.requireAdmin });
  if (authRes.redirectStarted) {
    return {
      success: false,
      redirectStarted: true
    };
  }
  if (!authRes.success || !authRes.user) {
    return {
      success: false,
      shouldOfferEmailOtp: Boolean(authRes.shouldOfferEmailOtp),
      autoOpenEmailOtp: Boolean(authRes.autoOpenEmailOtp),
      isDomainError: authRes.isDomainError,
      isProjectSuspended: authRes.isProjectSuspended,
      error: authRes.error || 'Échec de la connexion Google.'
    };
  }

  const hydrated = await hydrateOrCreateProfileForFirebaseUser(authRes.user, {
    authProvider: 'firebase_google'
  });

  if (hydrated.requiresPassvoice2fa && hydrated.pending2faToken) {
    return {
      success: false,
      requiresPassvoice2fa: true,
      pending2faToken: hydrated.pending2faToken,
      externalUserId: hydrated.externalUserId,
      userPreview: hydrated.userPreview,
      error: hydrated.error,
    };
  }
  if (!hydrated.success || !hydrated.user) {
    return {
      success: false,
      shouldOfferEmailOtp: true,
      error: hydrated.error || 'Impossible de charger votre profil étudiant.'
    };
  }

  if (options?.requireAdmin && hydrated.user.role !== 'admin') {
    return {
      success: false,
      error: `Le compte ${hydrated.user.email} n'est pas habilité Administrateur CROU. Connectez-vous avec le compte administrateur autorisé.`
    };
  }

  const synced = await syncStudentTicketsWithFirestore(hydrated.user).catch(() => hydrated.user!);
  return {
    success: true,
    user: synced
  };
}

/**
 * Inscription étudiant par E-mail (Firebase Auth avec repli automatique Cloudflare ProgramasVault)
 */
export async function registerStudentWithEmail(data: {
  email: string;
  password: string;
  name: string;
  matricule?: string;
  ufr?: string;
  phone?: string;
  turnstileToken?: string;
}): Promise<{
  success: boolean;
  user?: UserProfile;
  needsEmailConfirmation?: boolean;
  isOperationNotAllowed?: boolean;
  isProjectSuspended?: boolean;
  email?: string;
  error?: string;
}> {
  const cleanEmail = (data.email || '').trim().toLowerCase();
  const cleanPass = (data.password || '').trim();
  const cleanName = (data.name || '').trim();
  const cleanMatricule = data.matricule ? data.matricule.trim().toUpperCase() : undefined;

  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return { success: false, error: 'Veuillez saisir une adresse e-mail valide.' };
  }
  if (!cleanName) {
    return { success: false, error: 'Veuillez renseigner votre nom complet.' };
  }
  if (!cleanMatricule || cleanMatricule.length < 4) {
    return { success: false, error: 'Veuillez renseigner votre numéro de matricule (4 caractères min).' };
  }
  if (!cleanPass || cleanPass.length < 6) {
    return { success: false, error: 'Le mot de passe doit contenir au moins 6 caractères.' };
  }

  const campus = data.ufr ? `UPGC Korhogo - ${data.ufr}` : 'Campus UPGC Korhogo';

  // Inscription 100% directe sur Cloudflare ProgramasVault (/api/student/email-register)
  try {
    const regRes = await fetch('/api/student/email-register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: cleanEmail,
        password: cleanPass,
        name: cleanName,
        matricule: cleanMatricule,
        campus,
        phone: data.phone,
        ...(data.turnstileToken ? { 'cf-turnstile-response': data.turnstileToken } : {})
      })
    });
    const regData: any = await regRes.json().catch(() => null);
    if (regRes.ok && regData?.success && regData?.user) {
      const canonicalMat = String(regData.user.matricule || cleanMatricule).toUpperCase();
      if (regData.syncToken && canonicalMat) {
        saveSyncToken(canonicalMat, String(regData.syncToken));
      }
      const createdUser: UserProfile = {
        ...regData.user,
        matricule: canonicalMat,
        savedTickets: deduplicateTickets(Array.isArray(regData.user.savedTickets) ? regData.user.savedTickets : [])
      };
      updateStudentInLocalRegistry(createdUser);
      saveLocalUserProfile(createdUser);
      return {
        success: true,
        user: createdUser,
        needsEmailConfirmation: false,
        email: cleanEmail
      };
    }
    return {
      success: false,
      error: regData?.error || 'Impossible de créer le compte étudiant.'
    };
  } catch {
    return {
      success: false,
      error: 'Erreur réseau lors de la création du compte. Vérifiez votre connexion.'
    };
  }
}

/**
 * Connexion étudiant par E-mail (Serveur Cloudflare ProgramasVault prioritaire + Firebase Auth)
 */
export async function loginStudentWithEmail(
  email: string,
  password: string,
  turnstileToken?: string
): Promise<{
  success: boolean;
  user?: UserProfile;
  needsEmailConfirmation?: boolean;
  isOperationNotAllowed?: boolean;
  isProjectSuspended?: boolean;
  needsVaultPasswordSetup?: boolean;
  accountHint?: RecoveryAccountInfo;
  error?: string;
}> {
  const cleanEmail = (email || '').trim().toLowerCase();
  const cleanPass = (password || '').trim();

  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return { success: false, error: 'Veuillez saisir une adresse e-mail valide.' };
  }
  if (!cleanPass) {
    return { success: false, error: 'Veuillez saisir votre mot de passe.' };
  }

  // 1. Vérification directe sur le serveur ProgramasVault (/api/student/email-login)
  let vaultNotFound = false;
  let vaultNeedsSetup: { account?: RecoveryAccountInfo; error?: string } | null = null;
  let vaultWrongPassword = false;
  let vaultErrorMessage: string | null = null;

  try {
    const apiRes = await fetch('/api/student/email-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: cleanEmail,
        password: cleanPass,
        ...(turnstileToken ? { 'cf-turnstile-response': turnstileToken } : {})
      })
    });
    const ct = apiRes.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      const apiData: any = await apiRes.json().catch(() => null);
      if (apiRes.ok && apiData?.success && apiData?.user) {
        const canonicalMat = String(apiData.user.matricule || '').trim().toUpperCase();
        if (apiData.syncToken && canonicalMat) {
          saveSyncToken(canonicalMat, String(apiData.syncToken));
        }
        const mergedTickets = deduplicateTickets(
          Array.isArray(apiData.user.savedTickets) ? apiData.user.savedTickets : []
        );
        const loggedUser: UserProfile = {
          ...apiData.user,
          matricule: canonicalMat,
          savedTickets: mergedTickets
        };
        const scopeId = sanitizeMatriculeId(canonicalMat);
        try {
          if (loggedUser.pinSalt && loggedUser.pinHash) {
            localStorage.setItem(`programas_pin_${scopeId}`, JSON.stringify({ salt: loggedUser.pinSalt, hash: loggedUser.pinHash }));
          }
          localStorage.setItem(`crou_student_vault_${canonicalMat}`, JSON.stringify(mergedTickets));
        } catch {}
        updateStudentInLocalRegistry(loggedUser, cleanPass);
        saveLocalUserProfile(loggedUser);
        return { success: true, user: loggedUser };
      }

      if (apiData?.isBlocked) {
        return { success: false, error: apiData.error || 'Compte bloqué.' };
      }
      if (apiData?.turnstileError || apiRes.status === 429) {
        return {
          success: false,
          error: apiData?.error || apiData?.message || 'Vérification de sécurité requise. Veuillez réessayer.'
        };
      }
      if (apiData?.needsVaultPasswordSetup) {
        vaultNeedsSetup = { account: apiData.account, error: apiData.error };
      } else if (apiData?.notFoundInVault) {
        vaultNotFound = true;
      } else if (apiRes.status === 401) {
        vaultWrongPassword = true;
      } else if (apiData?.error || apiData?.message) {
        vaultErrorMessage = String(apiData.error || apiData.message);
      }
    }
  } catch (err) {
    console.warn('Worker /api/student/email-login note:', err);
  }

  // 2. Réponses directes 100% Cloudflare Vault (sans appel Firebase Auth)
  if (vaultNeedsSetup) {
    return {
      success: false,
      needsVaultPasswordSetup: true,
      accountHint: vaultNeedsSetup.account,
      error: vaultNeedsSetup.error
    };
  }
  if (vaultWrongPassword) {
    return {
      success: false,
      error: 'E-mail ou mot de passe incorrect.'
    };
  }
  if (vaultErrorMessage) {
    return {
      success: false,
      error: vaultErrorMessage
    };
  }
  if (vaultNotFound) {
    try {
      const fbRes = await signInWithFirebaseEmail({ email: cleanEmail, password: cleanPass });
      if (fbRes.success && fbRes.user) {
        const hydrated = await hydrateOrCreateProfileForFirebaseUser(fbRes.user, {
          authProvider: 'firebase_email',
          vaultPassword: cleanPass
        });
        if (hydrated.success && hydrated.user) {
          const synced = await syncStudentTicketsWithFirestore(hydrated.user).catch(() => hydrated.user!);
          return { success: true, user: synced };
        }
        return {
          success: false,
          error: hydrated.error || 'Impossible de charger votre profil étudiant.'
        };
      }
      if (fbRes.needsEmailConfirmation) {
        return {
          success: false,
          needsEmailConfirmation: true,
          error: fbRes.error
        };
      }
      if (fbRes.isProjectSuspended) {
        return {
          success: false,
          isProjectSuspended: true,
          error: fbRes.error
        };
      }
    } catch {}

    return {
      success: false,
      error: `Aucun compte trouvé avec l'adresse ${cleanEmail}. Vérifiez votre e-mail, essayez le code Gmail sans mot de passe ou créez un compte dans l'onglet Inscription.`
    };
  }
  return {
    success: false,
    error: 'Impossible de joindre le serveur. Vérifiez votre connexion internet.'
  };
}

export async function sendStudentEmailOtp(
  email: string,
  turnstileToken?: string
): Promise<{
  success: boolean;
  accountExists?: boolean;
  maskedEmail?: string;
  message?: string;
  isBlocked?: boolean;
  turnstileError?: boolean;
  error?: string;
}> {
  const cleanEmail = (email || '').trim().toLowerCase();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return { success: false, error: 'Veuillez saisir une adresse e-mail valide.' };
  }

  try {
    const res = await fetch('/api/student/email-otp-send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: cleanEmail,
        ...(turnstileToken ? { 'cf-turnstile-response': turnstileToken } : {})
      })
    });
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) {
      return { success: false, error: 'Service e-mail temporairement indisponible.' };
    }
    const data: any = await res.json().catch(() => null);
    if (res.ok && data?.success) {
      return {
        success: true,
        accountExists: Boolean(data.accountExists),
        maskedEmail: data.maskedEmail || cleanEmail,
        message: data.message
      };
    }
    return {
      success: false,
      isBlocked: Boolean(data?.isBlocked),
      turnstileError: Boolean(data?.turnstileError),
      error: data?.error || data?.message || "Impossible d'envoyer le code par e-mail."
    };
  } catch {
    return {
      success: false,
      error: 'Erreur réseau lors de l’envoi du code par e-mail.'
    };
  }
}

export async function verifyStudentEmailOtp(params: {
  email: string;
  otpCode?: string;
  otpProofToken?: string;
  name?: string;
  matricule?: string;
  phone?: string;
  campus?: string;
}): Promise<{
  success: boolean;
  user?: UserProfile;
  needsProfileCompletion?: boolean;
  otpProofToken?: string;
  verifiedEmail?: string;
  isBlocked?: boolean;
  error?: string;
}> {
  const cleanEmail = (params.email || '').trim().toLowerCase();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return { success: false, error: 'Veuillez saisir une adresse e-mail valide.' };
  }

  try {
    const res = await fetch('/api/student/email-otp-verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: cleanEmail,
        ...(params.otpCode ? { otpCode: params.otpCode.replace(/\D/g, '').trim() } : {}),
        ...(params.otpProofToken ? { otpProofToken: params.otpProofToken } : {}),
        ...(params.name ? { name: params.name.trim() } : {}),
        ...(params.matricule ? { matricule: params.matricule.trim().toUpperCase() } : {}),
        ...(params.phone ? { phone: params.phone.trim() } : {}),
        ...(params.campus ? { campus: params.campus.trim() } : {})
      })
    });
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) {
      return { success: false, error: 'Service de vérification temporairement indisponible.' };
    }
    const data: any = await res.json().catch(() => null);
    if (res.ok && data?.success && data?.needsProfileCompletion && data?.otpProofToken) {
      return {
        success: true,
        needsProfileCompletion: true,
        otpProofToken: String(data.otpProofToken),
        verifiedEmail: String(data.verifiedEmail || cleanEmail)
      };
    }
    if (res.ok && data?.success && data?.user) {
      const canonicalMat = String(data.user.matricule || '').trim().toUpperCase();
      if (data.syncToken && canonicalMat) {
        saveSyncToken(canonicalMat, String(data.syncToken));
      }
      const mergedTickets = deduplicateTickets(
        Array.isArray(data.user.savedTickets) ? data.user.savedTickets : []
      );
      const loggedUser: UserProfile = {
        ...data.user,
        matricule: canonicalMat,
        savedTickets: mergedTickets
      };
      const scopeId = sanitizeMatriculeId(canonicalMat);
      try {
        if (loggedUser.pinSalt && loggedUser.pinHash) {
          localStorage.setItem(
            `programas_pin_${scopeId}`,
            JSON.stringify({ salt: loggedUser.pinSalt, hash: loggedUser.pinHash })
          );
        }
        localStorage.setItem(`crou_student_vault_${canonicalMat}`, JSON.stringify(mergedTickets));
      } catch {}
      updateStudentInLocalRegistry(loggedUser);
      saveLocalUserProfile(loggedUser);
      return { success: true, user: loggedUser };
    }
    return {
      success: false,
      isBlocked: Boolean(data?.isBlocked),
      error: data?.error || data?.message || 'Code de vérification invalide ou expiré.'
    };
  } catch {
    return {
      success: false,
      error: 'Erreur réseau lors de la vérification du code e-mail.'
    };
  }
}

export { OperationType, handleFirestoreError };

/**
 * Demande un QR code dynamique v3 (rotation 15s, expire en 35s) signé HMAC-SHA256
 * par le serveur Cloudflare pour rendre toute capture d'écran inutilisable.
 */
export async function fetchLiveTicketQrToken(
  ticketNumber: string,
  studentMatricule?: string
): Promise<{
  success: boolean;
  qrCodeData?: string;
  slot?: number;
  exp?: number;
  serverNow?: number;
  windowMs?: number;
  ttlMs?: number;
  used?: boolean;
  error?: string;
}> {
  try {
    const cleanMat = String(studentMatricule || '').trim().toUpperCase();
    const syncToken = getSavedSyncToken(cleanMat || undefined);
    const fbToken = await getFirebaseIdToken().catch(() => null);
    if (!fbToken && !syncToken) {
      return { success: false, error: 'Connexion requise.' };
    }
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (fbToken) headers['Authorization'] = `Bearer ${fbToken}`;
    const res = await fetch('/api/tickets/live-qr', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ticketNumber: String(ticketNumber || '').trim().toUpperCase(),
        ...(cleanMat ? { matricule: cleanMat } : {}),
        ...(syncToken ? { syncToken } : {}),
      }),
    });
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) {
      return { success: false, error: 'Service temporairement indisponible.' };
    }
    const data: any = await res.json().catch(() => null);
    if (res.status === 409) {
      return { success: false, used: true, error: data?.error || 'Ticket déjà scanné.' };
    }
    if (!res.ok || !data?.success || !data?.qrCodeData) {
      return { success: false, error: data?.error || 'Impossible de charger le ticket.' };
    }
    return {
      success: true,
      qrCodeData: String(data.qrCodeData),
      slot: Number(data.slot || 0),
      exp: Number(data.exp || 0),
      serverNow: Number(data.serverNow || Date.now()),
      windowMs: Number(data.windowMs || 15000),
      ttlMs: Number(data.ttlMs || 35000),
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Erreur réseau.' };
  }
}

export interface WaveEntry {
  rank: number;
  matricule: string;
  displayName: string;
  photoURL?: string;
  status: 'valid' | 'no_ticket' | 'blocked';
  ticketNumber?: string;
  dishName?: string;
  message: string;
  source: 'p2p' | 'nfc';
  gpsVerified: boolean;
  distanceMeters?: number;
  validatedAt: string;
}

export interface TurnstileP2pSessionInfo {
  sessionCode: string;
  canteenId: string;
  canteenName: string;
  targetCount?: number;
  entriesCount?: number;
  validCount?: number;
  strictGeo?: boolean;
  entries?: WaveEntry[];
  createdAt?: number;
  expiresAt?: number;
}

export async function registerTurnstileP2pSession(params: {
  sessionCode: string;
  canteenId?: string;
  canteenName?: string;
  targetCount?: number;
  strictGeo?: boolean;
  adminLat?: number;
  adminLng?: number;
  reset?: boolean;
  active?: boolean;
}): Promise<{ success: boolean; session?: TurnstileP2pSessionInfo | null; error?: string }> {
  try {
    const adminHeaders = await buildAdminHeaders();
    if (!adminHeaders) return { success: false, error: 'Session admin requise.' };
    const res = await fetch('/api/turnstile/p2p-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...adminHeaders },
      body: JSON.stringify(params),
    });
    const data: any = await res.json().catch(() => null);
    return {
      success: Boolean(res.ok && data?.success),
      session: data?.session || null,
      error: data?.error,
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Erreur réseau P2P.' };
  }
}

export async function fetchActiveTurnstileP2pSessions(
  currentProfile?: UserProfile | null
): Promise<{ success: boolean; sessions: TurnstileP2pSessionInfo[]; error?: string }> {
  try {
    try {
      await (auth as any).authStateReady?.();
    } catch {}
    const headers: Record<string, string> = {};
    if (auth.currentUser) {
      const idToken = await auth.currentUser.getIdToken().catch(() => null);
      if (idToken) headers['Authorization'] = `Bearer ${idToken}`;
    }
    const mat = (currentProfile?.matricule || '').trim().toUpperCase();
    const syncTok = mat ? getSavedSyncToken(mat) : null;
    if (syncTok) headers['X-Sync-Token'] = syncTok;
    const res = await fetch('/api/turnstile/p2p-active', { headers });
    const data: any = await res.json().catch(() => null);
    if (res.ok && data?.success) {
      return { success: true, sessions: Array.isArray(data.sessions) ? data.sessions : [] };
    }
    return { success: false, sessions: [], error: data?.error };
  } catch (err: any) {
    return { success: false, sessions: [], error: err?.message || 'Erreur réseau.' };
  }
}

export async function sendStudentTurnstileP2pTap(params: {
  sessionCode: string;
  lat?: number;
  lng?: number;
  accuracy?: number;
  currentProfile: UserProfile;
}): Promise<{
  success: boolean;
  alreadyValidated?: boolean;
  status?: 'valid' | 'no_ticket' | 'blocked';
  entry?: WaveEntry;
  message?: string;
  error?: string;
}> {
  try {
    try {
      await (auth as any).authStateReady?.();
    } catch {}
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (auth.currentUser) {
      const idToken = await auth.currentUser.getIdToken().catch(() => null);
      if (idToken) headers['Authorization'] = `Bearer ${idToken}`;
    }
    const mat = (params.currentProfile.matricule || '').trim().toUpperCase();
    const syncTok = mat ? getSavedSyncToken(mat) : null;
    const res = await fetch('/api/turnstile/p2p-send', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        sessionCode: params.sessionCode,
        ...(typeof params.lat === 'number' && typeof params.lng === 'number'
          ? { lat: params.lat, lng: params.lng, ...(typeof params.accuracy === 'number' ? { accuracy: params.accuracy } : {}) }
          : {}),
        ...(syncTok ? { syncToken: syncTok } : {}),
      }),
    });
    const data: any = await res.json().catch(() => null);
    if (data) {
      return {
        success: Boolean(res.ok && data.success),
        alreadyValidated: Boolean(data.alreadyValidated),
        status: data.status,
        entry: data.entry,
        message: data.message,
        error: data.error,
      };
    }
    return { success: false, error: 'Impossible de valider.' };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Erreur réseau.' };
  }
}
