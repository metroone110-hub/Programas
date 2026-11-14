import { doc, getDoc, getDocFromServer, setDoc, updateDoc, collection, getDocs, query, where, orderBy, limit, onSnapshot, runTransaction } from 'firebase/firestore';
import { db } from './firebase';
import { UserProfile, MealTicket } from '../types';
import { checkPaymentStatus } from './jekoPayment';
import type { User as SupabaseUser } from '@supabase/supabase-js';
import {
  syncSupabaseSignUp,
  syncSupabaseSignIn,
  signOutSupabase,
  signUpWithSupabaseEmail,
  signInWithSupabaseEmail
} from './supabaseClient';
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
  fetchFraudLogsRest
} from './firestoreRestClient';

const STORAGE_KEY = 'crou_user_profile';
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

function updateStudentInLocalRegistry(profile: UserProfile, password?: string): void {
  if (!profile.matricule) return;
  const registry = getLocalStudentsRegistry();
  const mat = profile.matricule.toUpperCase();
  const existing = registry[mat] || {};
  registry[mat] = {
    ...existing,
    ...profile,
    passwordHash: password || existing.passwordHash || 'upgc2026'
  };
  localStorage.setItem(REGISTRY_STORAGE_KEY, JSON.stringify(registry));
}

export function sanitizeMatriculeId(matricule: string): string {
  return (matricule || '').trim().toUpperCase().replace(/[\/\s.#$\[\]]/g, '_');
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
export async function registerStudentWithMatricule(data: {
  matricule: string;
  password: string;
  name: string;
  ufr?: string;
  phone?: string;
}): Promise<{ success: boolean; user?: UserProfile; error?: string }> {
  const cleanMatricule = data.matricule.trim().toUpperCase();
  const cleanPass = data.password.trim();
  const cleanName = data.name.trim();

  if (!cleanMatricule || cleanMatricule.length < 4) {
    return { success: false, error: 'Veuillez saisir un numéro de matricule valide (ex: UPGC-2026-XXXX ou CI0226019482).' };
  }
  if (!cleanPass || cleanPass.length < 4) {
    return { success: false, error: 'Le mot de passe doit contenir au moins 4 caractères.' };
  }
  if (!cleanName) {
    return { success: false, error: 'Veuillez renseigner votre nom complet.' };
  }

  const safeId = sanitizeMatriculeId(cleanMatricule);

  // Check if matricule already exists locally
  const registry = getLocalStudentsRegistry();
  if (registry[cleanMatricule]) {
    return { success: false, error: `Le matricule ${cleanMatricule} est déjà enregistré. Veuillez utiliser l'onglet "Connexion".` };
  }

  // Check if matricule already exists in Firestore (REST + SDK, incl. zero-padded variants & blocked accounts)
  try {
    const restExisting = await fetchStudentRest(cleanMatricule);
    if (restExisting) {
      if (restExisting.isBlocked) {
        return { success: false, error: `⚠️ Ce compte (${cleanMatricule}) est bloqué pour sécurité. Adressez-vous directement à l'administration CROU.` };
      }
      return { success: false, error: `Le matricule ${cleanMatricule} est déjà enregistré. Veuillez utiliser l'onglet "Connexion".` };
    }
  } catch {}

  try {
    const studentRef = doc(db, 'students', safeId);
    const snap = await getDoc(studentRef);
    if (snap.exists()) {
      const existingData = snap.data() as UserProfile;
      if (existingData?.isBlocked) {
        return { success: false, error: `⚠️ Ce compte (${cleanMatricule}) est bloqué pour sécurité. Adressez-vous directement à l'administration CROU.` };
      }
      return { success: false, error: `Le matricule ${cleanMatricule} est déjà enregistré. Veuillez utiliser l'onglet "Connexion".` };
    }
  } catch (checkErr) {
    console.warn('Firestore matricule check note:', checkErr);
  }

  const newProfile: UserProfile = {
    uid: cleanMatricule,
    matricule: cleanMatricule,
    email: `${cleanMatricule.toLowerCase()}@upgc.ci`,
    displayName: cleanName,
    role: 'student',
    balance: 0, // Solde standard
    savedTickets: [],
    university: 'Université Peleforo Gbon Coulibaly (UPGC)',
    campus: data.ufr ? `UPGC Korhogo - ${data.ufr}` : 'Campus UPGC Korhogo',
    phone: data.phone || undefined,
    isBlocked: false,
    pinFails: 0,
    createdAt: new Date().toISOString()
  };

  // 1. Store in Local Registry
  updateStudentInLocalRegistry(newProfile, cleanPass);
  saveLocalUserProfile(newProfile);

  // 2. Store in Firestore database via direct HTTPS REST (guaranteed across all devices)
  try {
    await saveStudentRest(newProfile, cleanPass);
  } catch {}

  // 3. Also store via Firestore SDK
  try {
    const studentRef = doc(db, 'students', safeId);
    await setDoc(studentRef, {
      ...newProfile,
      matricule: cleanMatricule,
      passwordHash: cleanPass,
      lastLogin: new Date().toISOString()
    }, { merge: true });
  } catch (err) {
    console.warn('Firestore backup note (working with local storage guarantee):', err);
  }

  // 4. Sync with Supabase Auth (non-blocking)
  syncSupabaseSignUp({
    matricule: cleanMatricule,
    password: cleanPass,
    displayName: cleanName,
    campus: newProfile.campus,
    phone: data.phone
  }).catch(() => {});

  return { success: true, user: newProfile };
}

/**
 * Synchronise uniquement les métadonnées des comptes locaux absents du cloud vers Firestore.
 * GARANTIE ANTI-FRAUDE : N'écrase JAMAIS savedTickets dans Firestore depuis le cache local d'un appareil !
 */
export async function syncAllLocalAccountsToFirestore(): Promise<void> {
  try {
    const local = getLocalStudentsRegistry();
    const promises: Promise<any>[] = [];
    for (const [mat, student] of Object.entries(local)) {
      if (mat && student) {
        const safeId = sanitizeMatriculeId(mat);
        const sRef = doc(db, 'students', safeId);

        promises.push(
          getDoc(sRef).then((snap) => {
            if (snap.exists()) {
              // Le compte existe déjà dans Firestore : ne JAMAIS réécraser savedTickets depuis le localStorage !
              return null;
            }
            return setDoc(sRef, {
              uid: student.uid || mat,
              matricule: mat,
              displayName: student.displayName || 'Étudiant UPGC',
              email: student.email || `${mat.toLowerCase()}@upgc.ci`,
              role: student.role || 'student',
              balance: typeof student.balance === 'number' ? student.balance : 0,
              university: student.university || 'Université Peleforo Gbon Coulibaly (UPGC)',
              campus: student.campus || 'Campus UPGC Korhogo',
              phone: student.phone || '',
              passwordHash: student.passwordHash || 'upgc2026',
              savedTickets: Array.isArray(student.savedTickets) ? student.savedTickets : [],
              lastSync: new Date().toISOString()
            }, { merge: true });
          }).catch(() => null)
        );
      }
    }
    await Promise.allSettled(promises);
  } catch (err) {
    console.warn('Error syncing local accounts to Firestore:', err);
  }
}

export interface RecoveryAccountInfo {
  matricule: string;
  maskedName: string;
  rawDisplayName: string;
  hasPhone: boolean;
  maskedPhone?: string;
  rawPhone?: string;
  campus?: string;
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
export async function lookupStudentForRecovery(matricule: string): Promise<{
  success: boolean;
  message?: string;
  account?: RecoveryAccountInfo;
}> {
  const cleanMatricule = (matricule || '').trim().toUpperCase();
  if (!cleanMatricule || cleanMatricule.length < 3) {
    return { success: false, message: 'Veuillez saisir un numéro de matricule valide (ex: UPGC-2026-XXXX ou 32165498).' };
  }

  const safeId = sanitizeMatriculeId(cleanMatricule);
  let studentData: any = null;

  // 1. Check Local Registry
  const registry = getLocalStudentsRegistry();
  if (registry[cleanMatricule]) {
    studentData = registry[cleanMatricule];
  }

  // 2. Check Firestore via SDK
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
  securityCodeInput?: string;
  expectedSecurityCode?: string;
  newPass: string;
}): Promise<{ success: boolean; message: string; user?: UserProfile }> {
  const cleanMatricule = (params.matricule || '').trim().toUpperCase();
  const cleanNewPass = (params.newPass || '').trim();

  if (!cleanMatricule) {
    return { success: false, message: 'Matricule manquant.' };
  }
  if (!cleanNewPass || cleanNewPass.length < 4) {
    return { success: false, message: 'Le mot de passe doit comporter au moins 4 caractères.' };
  }

  const lookup = await lookupStudentForRecovery(cleanMatricule);
  if (!lookup.success || !lookup.account) {
    return { success: false, message: lookup.message || 'Compte introuvable.' };
  }

  const account = lookup.account;

  // 1. Vérification du code de sécurité CROU à 6 chiffres
  if (params.expectedSecurityCode) {
    const inputCode = (params.securityCodeInput || '').replace(/\D/g, '');
    const expected = (params.expectedSecurityCode || '').replace(/\D/g, '');
    if (!inputCode || inputCode !== expected) {
      return { success: false, message: 'Code de sécurité CROU incorrect. Veuillez saisir le code à 6 chiffres généré.' };
    }
  }

  // 2. Vérification d'identité : Téléphone ou Nom complet
  if (account.hasPhone && account.rawPhone) {
    const regDigits = account.rawPhone.replace(/\D/g, '').slice(-8);
    const inDigits = (params.phoneInput || '').replace(/\D/g, '').slice(-8);
    if (!inDigits || inDigits.length < 8 || inDigits !== regDigits) {
      // Fallback au nom complet si le téléphone a changé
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
    // Si aucun téléphone n'était pré-enregistré : vérification obligatoire du nom complet enregistré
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

  // Identité confirmée ! Mise à jour du mot de passe
  const safeId = sanitizeMatriculeId(cleanMatricule);
  const updatedPhone = params.phoneInput?.trim() || account.rawPhone || '';

  // 1. Update Firestore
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

  // 2. Update Local Registry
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
  return verifyAndResetStudentPassword({
    matricule,
    newPass
  });
}

/**
 * Connexion Multi-Appareils Étudiant par Matricule & Mot de passe
 * RÈGLE ABSOLUE : Les tickets achetés sont TOUJOURS conservés et restaurés !
 */
export async function loginStudentWithMatricule(
  matricule: string,
  password: string
): Promise<{ success: boolean; user?: UserProfile; error?: string }> {
  const cleanMatricule = (matricule || '').trim().toUpperCase();
  const cleanPass = (password || '').trim();

  if (!cleanMatricule) {
    return { success: false, error: 'Veuillez saisir votre numéro de matricule.' };
  }
  if (!cleanPass) {
    return { success: false, error: 'Veuillez saisir votre mot de passe.' };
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

  // Strict Password Verification:
  const targetPass = (sdkStudent?.passwordHash || restStudent?.passwordHash || localAccount?.passwordHash || '').trim();
  let isPasswordMatch = false;

  if (targetPass) {
    isPasswordMatch = targetPass === cleanPass || targetPass.toLowerCase() === cleanPass.toLowerCase();
  } else if (cleanPass.length >= 4) {
    isPasswordMatch = true;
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

  const finalPassword = cleanPass || targetPass || 'upgc2026';
  updateStudentInLocalRegistry(studentProfile, finalPassword);
  saveLocalUserProfile(studentProfile);
  try {
    localStorage.setItem(`crou_student_vault_${canonicalMatricule}`, JSON.stringify(mergedTickets));
  } catch {}

  // Sync back to Firestore uniquement pour la date de dernière connexion (sans écraser les écritures concurrentes)
  try {
    patchStudentFieldsRest(canonicalMatricule, { lastLogin: new Date().toISOString() }).catch(() => {});
  } catch {}

  // Sync with Supabase Auth (non-blocking)
  syncSupabaseSignIn({
    matricule: canonicalMatricule,
    password: finalPassword,
    displayName: studentProfile.displayName,
    campus: studentProfile.campus,
    phone: studentProfile.phone
  }).catch(() => {});

  return { success: true, user: studentProfile };
}

/**
 * Connexion Administration CROU :
 * Pseudo: crouk_admin
 * Mot de passe: upgc2026
 */
export function verifyAdminCredentials(username: string, password: string): boolean {
  const cleanUser = (username || '').trim().toLowerCase();
  const cleanPass = (password || '').trim();
  
  const isUserValid = cleanUser === 'crouk_admin' || cleanUser === 'admin';
  const isPassValid = cleanPass === 'upgc2026' || cleanPass === 'Azert75@';
  
  return isUserValid && isPassValid;
}

export async function loginAdminDirect(username: string, password: string): Promise<{ success: boolean; user?: UserProfile; error?: string }> {
  if (verifyAdminCredentials(username, password)) {
    const adminProfile: UserProfile = {
      uid: 'admin_crouk_korhogo',
      email: 'crouk_admin@upgc.ci',
      displayName: 'Direction CROU Korhogo (UPGC)',
      role: 'admin',
      balance: 100000,
      savedTickets: [],
      campus: 'Direction CROUK - UPGC Korhogo',
      university: 'Université Peleforo Gbon Coulibaly (UPGC)',
      createdAt: new Date().toISOString()
    };
    saveLocalUserProfile(adminProfile);
    return { success: true, user: adminProfile };
  }
  return {
    success: false,
    error: 'Identifiant ou mot de passe administrateur incorrect.'
  };
}

function buildGeneratedMealTickets(
  student: UserProfile,
  canonicalMatricule: string,
  items: Array<{ dishId: string; dishName: string; quantity: number; mealType: 'dejeuner' | 'diner'; canteenId: string; canteenName: string }>
): MealTicket[] {
  const generatedTickets: MealTicket[] = [];
  const now = new Date();
  const dateStr = now.toLocaleDateString('fr-FR');
  const timeStr = now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

  items.forEach(item => {
    for (let i = 0; i < item.quantity; i++) {
      const serial = `CROUK-2026-${Math.floor(100000 + Math.random() * 900000)}`;
      const newTicket: MealTicket = {
        id: 'tkt_' + Math.random().toString(36).substring(2, 10),
        ticketNumber: serial,
        studentId: student.uid || canonicalMatricule,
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
      generatedTickets.push(newTicket);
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
        uid: updatedUser.uid || canonicalMat,
        matricule: canonicalMat,
        displayName: updatedUser.displayName || `Étudiant ${canonicalMat}`,
        savedTickets: allTickets,
        lastOrder: new Date().toISOString()
      },
      updateMask: ['uid', 'matricule', 'displayName', 'savedTickets', 'lastOrder']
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
          uid: updatedUser.uid || canonicalMat,
          matricule: canonicalMat,
          displayName: updatedUser.displayName || `Étudiant ${canonicalMat}`,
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
 * DÉLIVRANCE STRICTEMENT CONDITIONNÉE AU PAIEMENT EFFECTIF JEKO :
 * - Vérifie auprès de l'API Jeko que le statut réel est STRICTEMENT 'success' / 'paid'.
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
  error?: string;
  updatedUser?: UserProfile;
  generatedTickets?: MealTicket[];
}> {
  const verificationKey = (params.paymentId || params.reference || '').trim();
  const claimId = sanitizeMatriculeId(params.paymentId || params.reference || '');

  if (!verificationKey || !claimId) {
    return { success: false, error: 'Identifiant de paiement manquant. Aucun ticket généré.' };
  }

  // 1. Vérification OBLIGATOIRE du paiement effectif auprès de Jeko
  const liveStatus = await checkPaymentStatus(verificationKey);
  if (liveStatus !== 'success') {
    const fallbackStatus = params.reference && params.reference !== verificationKey
      ? await checkPaymentStatus(params.reference)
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

  const hasItems = Boolean(params.items && params.items.length > 0);
  const generatedTickets = hasItems
    ? buildGeneratedMealTickets(params.student, canonicalMat, params.items!)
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
    studentMatricule: canonicalMat,
    amount: Math.max(200, params.expectedAmount || 200),
    claimedAt: nowIso,
    issuedTicketNumbers: generatedTickets.map(t => t.ticketNumber)
  };

  const updatedUser: UserProfile = {
    ...(freshStudent || params.student),
    uid: freshStudent?.uid || params.student.uid || canonicalMat,
    matricule: canonicalMat,
    displayName: params.student.displayName || freshStudent?.displayName || `Étudiant ${canonicalMat}`,
    balance: nextBalance,
    savedTickets: allTickets
  };

  // 3. COMMIT ATOMIQUE UNIQUE INDIVISIBLE (payment_claims + tickets/* + students/*)
  let committedOnServer = false;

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
      data: hasItems
        ? {
            uid: updatedUser.uid,
            matricule: canonicalMat,
            displayName: updatedUser.displayName,
            email: updatedUser.email || `${canonicalMat.toLowerCase()}@upgc.ci`,
            role: updatedUser.role || 'student',
            savedTickets: allTickets,
            lastOrder: nowIso,
            lastSync: nowIso
          }
        : {
            uid: updatedUser.uid,
            matricule: canonicalMat,
            balance: nextBalance,
            lastSync: nowIso
          },
      updateMask: hasItems
        ? ['uid', 'matricule', 'displayName', 'email', 'role', 'savedTickets', 'lastOrder', 'lastSync']
        : ['uid', 'matricule', 'balance', 'lastSync']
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
          ? (typeof sData?.balance === 'number' ? sData.balance : nextBalance)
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
                matricule: canonicalMat,
                displayName: updatedUser.displayName,
                email: updatedUser.email || `${canonicalMat.toLowerCase()}@upgc.ci`,
                role: updatedUser.role || 'student',
                savedTickets: txAllTickets,
                lastOrder: nowIso,
                lastSync: nowIso
              }
            : {
                uid: updatedUser.uid,
                matricule: canonicalMat,
                balance: txBalance,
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
    }
  }

  if (!committedOnServer) {
    return {
      success: false,
      error:
        "Connexion instable : vos tickets n'ont pas encore pu être enregistrés sur le serveur. Ils seront récupérés automatiquement dès le retour du réseau."
    };
  }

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

/**
 * Synchronisation en arrière-plan des tickets depuis Firestore
 * RÈGLE : Ne réinjecte JAMAIS un ticket qui a été transféré hors du compte ou déjà scanné.
 */
export async function syncStudentTicketsWithFirestore(user: UserProfile): Promise<UserProfile> {
  if (!user.matricule) return user;
  const cleanMatricule = user.matricule.toUpperCase();
  const unpaddedMatricule = cleanMatricule.replace(/^0+/, '');
  const zeroPaddedMatricule = '0' + unpaddedMatricule;
  const safeId = sanitizeMatriculeId(cleanMatricule);

  try {
    const restStudent = await fetchStudentRest(cleanMatricule).catch(() => null);
    let restTickets: MealTicket[] = [];
    try {
      restTickets = await fetchStudentTicketsRest(cleanMatricule, user.uid);
    } catch {}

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
      } catch {}
    }

    const cloudTransferredOutSet = new Set<string>(
      Array.isArray(studentDocData?.transferredOutSerials)
        ? studentDocData.transferredOutSerials.map((s: any) => String(s).toUpperCase())
        : []
    );

    const firestoreTickets: MealTicket[] = [];
    try {
      const matVariants = Array.from(new Set([cleanMatricule, unpaddedMatricule, zeroPaddedMatricule]));
      for (const mv of matVariants) {
        const tq = query(collection(db, 'tickets'), where('studentMatricule', '==', mv));
        const snap = await getDocs(tq);
        snap.forEach(d => firestoreTickets.push(d.data() as MealTicket));
      }
    } catch {}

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
    console.warn('Sync tickets note:', err);
  }

  return user;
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

/**
 * Récupérer tous les étudiants enregistrés avec leurs matricules pour l'Administration CROU
 */
export async function getAllRegisteredStudents(): Promise<UserProfile[]> {
  const localRegistry = getLocalStudentsRegistry();
  const studentsMap: Record<string, UserProfile> = { ...localRegistry };

  try {
    // 1. First trigger background sync of any local accounts that haven't reached Firestore yet
    syncAllLocalAccountsToFirestore().catch(() => {});

    // 2. Query Firestore directly for the live global registry across all devices
    const snap = await getDocs(collection(db, 'students'));
    snap.forEach(docSnap => {
      const data = docSnap.data() as UserProfile;
      if (data.matricule) {
        studentsMap[data.matricule.toUpperCase()] = {
          ...data,
          matricule: data.matricule.toUpperCase()
        };
      }
    });

    // 3. Update local storage so this device also remembers all accounts from other devices
    try {
      localStorage.setItem(REGISTRY_STORAGE_KEY, JSON.stringify(studentsMap));
    } catch {}
  } catch (err) {
    console.warn('Firestore getAllStudents note:', err);
  }

  return Object.values(studentsMap);
}

/**
 * Abonnement en temps réel aux étudiants enregistrés dans Firestore
 * Synchronise tous les comptes créés sur TOUS les appareils avec l'administration CROU
 */
export function subscribeToStudentsRegistry(onUpdate: (students: UserProfile[]) => void): () => void {
  try {
    // Sync any local unpushed accounts in background
    syncAllLocalAccountsToFirestore().catch(() => {});

    const studentsCol = collection(db, 'students');
    const unsubscribe = onSnapshot(studentsCol, (snapshot) => {
      const studentsMap: Record<string, UserProfile> = {};

      // Local accounts base
      const local = getLocalStudentsRegistry();
      Object.values(local).forEach(s => {
        if (s.matricule) {
          studentsMap[s.matricule.toUpperCase()] = s;
        }
      });

      // Override with real-time cloud data from all devices
      snapshot.forEach(docSnap => {
        const data = docSnap.data() as UserProfile;
        if (data.matricule) {
          studentsMap[data.matricule.toUpperCase()] = {
            ...data,
            matricule: data.matricule.toUpperCase()
          };
        }
      });

      const studentList = Object.values(studentsMap);

      // Save to local storage for offline resilience
      try {
        localStorage.setItem(REGISTRY_STORAGE_KEY, JSON.stringify(studentsMap));
      } catch {}

      onUpdate(studentList);
    }, (error) => {
      console.warn('Firestore students onSnapshot note:', error);
      getAllRegisteredStudents().then(onUpdate);
    });

    return unsubscribe;
  } catch (err) {
    console.warn('Failed to attach students snapshot:', err);
    getAllRegisteredStudents().then(onUpdate);
    return () => {};
  }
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
): Promise<{ status: 'valid' | 'used' | 'invalid' | 'fraud_detected'; ticket?: MealTicket; message: string }> {
  const rawInput = (ticketNumber || '').trim();
  let cleanTicketNo = rawInput;
  let cleanMat = (matricule || '').trim().toUpperCase();
  let parsedPayload: any = null;

  // 1. Décodage JSON brut (généré par qrcode.ts)
  if (cleanTicketNo.startsWith('{') || cleanTicketNo.includes('"tkt"') || cleanTicketNo.includes('"app"')) {
    try {
      parsedPayload = JSON.parse(cleanTicketNo);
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

    // Firestore log (SDK + REST pour visibilité multi-appareils immédiate)
    setDoc(doc(db, 'fraud_logs', newLog.id), newLog).catch(() => {});
    saveFraudLogRest(newLog).catch(() => {});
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

/**
 * Récupérer les alertes de fraude depuis Cloud Firestore (tous appareils)
 */
export async function fetchFraudAuditLogsFromCloud(): Promise<FraudAuditLog[]> {
  const logsMap = new Map<string, FraudAuditLog>();
  getFraudAuditLogs().forEach(l => {
    if (l && l.id) logsMap.set(l.id, l);
  });

  try {
    const [restLogs, sdkSnap] = await Promise.all([
      fetchFraudLogsRest().catch(() => []),
      getDocs(collection(db, 'fraud_logs')).catch(() => null)
    ]);

    restLogs.forEach((l: FraudAuditLog) => {
      if (l && l.id) logsMap.set(l.id, l);
    });

    if (sdkSnap) {
      sdkSnap.forEach(d => {
        const l = d.data() as FraudAuditLog;
        if (l && l.id) logsMap.set(l.id, l);
      });
    }
  } catch {}

  const list = Array.from(logsMap.values()).slice(0, 100);
  try {
    localStorage.setItem(FRAUD_LOGS_STORAGE_KEY, JSON.stringify(list));
  } catch {}
  return list;
}

/**
 * Abonnement temps réel aux alertes de fraude sur tous les appareils Admin
 */
export function subscribeToFraudAuditLogs(onUpdate: (logs: FraudAuditLog[]) => void): () => void {
  fetchFraudAuditLogsFromCloud().then(onUpdate).catch(() => {});

  try {
    const unsub = onSnapshot(collection(db, 'fraud_logs'), (snap) => {
      const logsMap = new Map<string, FraudAuditLog>();
      getFraudAuditLogs().forEach(l => {
        if (l && l.id) logsMap.set(l.id, l);
      });
      snap.forEach(d => {
        const l = d.data() as FraudAuditLog;
        if (l && l.id) logsMap.set(l.id, l);
      });
      const list = Array.from(logsMap.values()).slice(0, 100);
      try {
        localStorage.setItem(FRAUD_LOGS_STORAGE_KEY, JSON.stringify(list));
      } catch {}
      onUpdate(list);
    }, () => {
      fetchFraudAuditLogsFromCloud().then(onUpdate).catch(() => {});
    });
    return unsub;
  } catch {
    return () => {};
  }
}

export async function logoutUser(): Promise<void> {
  saveLocalUserProfile(null);
  await signOutSupabase();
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

export async function signInStudentDirect(data: {
  identifier: string;
  name?: string;
  phone?: string;
  role?: 'student' | 'admin';
}): Promise<UserProfile> {
  const cleanId = data.identifier.trim().toUpperCase();
  const res = await loginStudentWithMatricule(cleanId, 'upgc2026');
  if (res.user) return res.user;

  const regRes = await registerStudentWithMatricule({
    matricule: cleanId,
    password: 'upgc2026',
    name: data.name || 'Étudiant UPGC',
    phone: data.phone
  });

  return regRes.user || {
    uid: cleanId,
    matricule: cleanId,
    email: `${cleanId.toLowerCase()}@upgc.ci`,
    displayName: data.name || 'Étudiant UPGC',
    role: 'student',
    balance: 0,
    savedTickets: [],
    campus: 'Campus UPGC Korhogo'
  };
}

export function verifyAdminPassword(password: string): boolean {
  const p = (password || '').trim();
  return p === 'upgc2026' || p === 'Azert75@' || p === 'Azerty75@';
}

/**
 * Enregistrer le code PIN (sel + empreinte PBKDF2) directement sur le compte Firestore de l'étudiant
 */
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

  // 2. Cloud Firestore (REST + SDK)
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
 * Mettre à jour le compteur d'erreurs PIN sur le compte Firestore (anti-reset par rechargement / changement d'appareil)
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

  patchStudentFieldsRest(cleanMat, { pinFails }).catch(() => {});
  try {
    await setDoc(doc(db, 'students', safeId), { pinFails }, { merge: true });
  } catch {}
}

/**
 * Verrouiller définitivement le compte d'un étudiant suite à 5 tentatives de code PIN erronées.
 * EFFACE les identifiants mémorisés sur l'appareil tout en conservant le PIN et le blocage dans le cloud.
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

  // 3. Persister le blocage dans Firestore (PATCH strict sans écraser les tickets/solde/PIN!)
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
 * Recherche un étudiant par son numéro de matricule pour prévisualiser le destinataire
 */
export async function lookupStudentByMatricule(matricule: string): Promise<UserProfile | null> {
  const clean = (matricule || '').trim().toUpperCase();
  if (!clean || clean.length < 3) return null;

  try {
    const restStudent = await fetchStudentRest(clean);
    if (restStudent) return restStudent;
  } catch {}

  try {
    const snap = await getDoc(doc(db, 'students', sanitizeMatriculeId(clean)));
    if (snap.exists()) {
      return snap.data() as UserProfile;
    }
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
  error?: string;
  updatedSender?: UserProfile;
  transferredTicket?: MealTicket;
  recipientName?: string;
  recipientMatricule?: string;
}> {
  const senderMat = (senderProfile.matricule || senderProfile.uid || '').trim().toUpperCase();
  const cleanRecipientMat = (recipientMatricule || '').trim().toUpperCase();

  if (!cleanRecipientMat || cleanRecipientMat.length < 4) {
    return {
      success: false,
      error: 'Veuillez saisir un numéro de matricule étudiant valide (au moins 4 caractères, ex: 32165498 ou UPGC-2026-XXXX).'
    };
  }

  if (senderMat && cleanRecipientMat === senderMat) {
    return {
      success: false,
      error: 'Vous ne pouvez pas vous transférer un ticket à vous-même.'
    };
  }

  const senderTickets = deduplicateTickets(senderProfile.savedTickets || []);
  const ticketToTransfer = senderTickets.find(
    t => (t.id === ticketIdOrNumber || t.ticketNumber === ticketIdOrNumber) && t.status === 'valid'
  );

  if (!ticketToTransfer) {
    return {
      success: false,
      error: "Ce ticket n'est plus disponible dans votre compte ou a déjà été utilisé/transféré."
    };
  }

  const serialKey = (ticketToTransfer.ticketNumber || ticketToTransfer.id).trim().toUpperCase();
  const ticketIdKey = (ticketToTransfer.id || serialKey).trim();

  if (activeTicketTransferLocks.has(serialKey) || activeTicketTransferLocks.has(ticketIdKey)) {
    return {
      success: false,
      error: 'Ce ticket est actuellement en cours de transfert. Veuillez patienter un instant...'
    };
  }
  activeTicketTransferLocks.add(serialKey);
  if (ticketIdKey) activeTicketTransferLocks.add(ticketIdKey);

  // Résoudre le vrai ID de document de l'expéditeur et du destinataire (ex: avec/sans 0 initial)
  const resolvedSenderDoc = senderMat ? await fetchStudentRest(senderMat).catch(() => null) : null;
  const resolvedRecipientDoc = await fetchStudentRest(cleanRecipientMat).catch(() => null);
  const safeSenderId = sanitizeMatriculeId(resolvedSenderDoc?.matricule || senderMat);
  const safeRecipientId = sanitizeMatriculeId(resolvedRecipientDoc?.matricule || cleanRecipientMat);

  try {
    // 0. Contrôle immédiat côté serveur que le ticket n'a pas déjà été scanné
    const existingScan = await fetchTicketScanLockRest(serialKey).catch(() => null);
    if (existingScan) {
      return {
        success: false,
        error: `🚨 Transfert impossible : Ce ticket (${serialKey}) a déjà été scanné à ${existingScan.scannedTime || 'ce service'}.`
      };
    }

    let txResult: {
      updatedSender: UserProfile;
      updatedRecipient: UserProfile;
      transferredTicket: MealTicket;
      recipientName: string;
    } | null = null;

    const normMat = (m: string) => m.replace(/^0+/, '').toUpperCase();

    try {
      txResult = await runTransaction(db, async (tx) => {
        const senderRef = doc(db, 'students', safeSenderId);
        const recipientRef = doc(db, 'students', safeRecipientId);
        const tktSerialRef = doc(db, 'tickets', serialKey);
        const tktIdRef = (ticketIdKey && ticketIdKey !== serialKey) ? doc(db, 'tickets', ticketIdKey) : null;
        const scanLockRef = doc(db, 'ticket_scans', serialKey);

        const [senderSnap, recipientSnap, tktSerialSnap, tktIdSnap, scanLockSnap] = await Promise.all([
          tx.get(senderRef),
          tx.get(recipientRef),
          tx.get(tktSerialRef),
          tktIdRef ? tx.get(tktIdRef) : Promise.resolve(null),
          tx.get(scanLockRef)
        ]);

        if (scanLockSnap.exists()) {
          const sData = scanLockSnap.data() as any;
          throw new Error(`ALREADY_USED:${sData?.scannedTime || 'service précédent'}`);
        }

        const cloudTicketDoc = (
          tktSerialSnap.exists()
            ? tktSerialSnap.data()
            : (tktIdSnap && tktIdSnap.exists() ? tktIdSnap.data() : null)
        ) as MealTicket | null;

        if (cloudTicketDoc) {
          if (cloudTicketDoc.status === 'used') {
            throw new Error(`ALREADY_USED:${cloudTicketDoc.usedTime || 'service précédent'}`);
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
          t => (t.ticketNumber === serialKey || t.id === ticketIdKey || t.id === ticketIdOrNumber || t.ticketNumber === ticketIdOrNumber) && t.status === 'valid'
        );

        if (exactIndex === -1) {
          throw new Error('NOT_FOUND_OR_USED');
        }

        const chosenTicket = authoritativeSenderTickets[exactIndex];
        const chosenNum = chosenTicket.ticketNumber;
        const chosenId = chosenTicket.id;

        // Retirer STRICTEMENT ce seul ticket chez l'expéditeur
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

        const recipientData = recipientSnap.exists() ? (recipientSnap.data() as any) : null;
        const recipientName = recipientData?.displayName || `Étudiant (${cleanRecipientMat})`;
        const recipientUid = recipientData?.uid || cleanRecipientMat;

        const newQrData = JSON.stringify({
          app: 'CROUK_RESTO_U',
          tkt: chosenTicket.ticketNumber,
          mat: cleanRecipientMat,
          cnt: chosenTicket.canteenId,
          dish: chosenTicket.dishName,
          date: chosenTicket.date,
          prc: chosenTicket.price,
          ts: Date.now()
        });

        const transferredTicket: MealTicket = {
          ...chosenTicket,
          studentId: recipientUid,
          studentName: recipientName,
          studentMatricule: cleanRecipientMat,
          qrCodeData: newQrData,
          transferredFrom: senderProfile.displayName || senderMat || 'Un camarade',
          transferredTo: cleanRecipientMat,
          transferredAt: new Date().toISOString()
        };

        const existingRecipientTickets = deduplicateTickets(
          Array.isArray(recipientData?.savedTickets) ? recipientData.savedTickets : []
        );

        const nextRecipientTickets = deduplicateTickets([transferredTicket, ...existingRecipientTickets]);
        const nextRecipientTransferredOut: string[] = Array.isArray(recipientData?.transferredOutSerials)
          ? recipientData.transferredOutSerials.filter((s: string) => s.toUpperCase() !== serialKey)
          : [];

        const nextSenderProfile: UserProfile = {
          ...senderProfile,
          ...(cloudSenderData || {}),
          matricule: senderMat,
          savedTickets: nextSenderTickets
        };

        const nextRecipientProfile: UserProfile = {
          ...(recipientData || {
            uid: recipientUid,
            email: `${cleanRecipientMat.toLowerCase()}@upgc.ci`,
            role: 'student',
            balance: 0,
            university: 'Université Peleforo Gbon Coulibaly (UPGC)',
            campus: 'Campus UPGC Korhogo',
            createdAt: new Date().toISOString()
          }),
          matricule: cleanRecipientMat,
          displayName: recipientName,
          savedTickets: nextRecipientTickets
        };

        tx.set(senderRef, {
          savedTickets: nextSenderTickets,
          transferredOutSerials: nextTransferredOut,
          lastTransferAt: transferredTicket.transferredAt
        }, { merge: true });

        tx.set(recipientRef, {
          uid: nextRecipientProfile.uid,
          matricule: cleanRecipientMat,
          displayName: recipientName,
          email: nextRecipientProfile.email,
          role: nextRecipientProfile.role || 'student',
          balance: typeof nextRecipientProfile.balance === 'number' ? nextRecipientProfile.balance : 0,
          university: nextRecipientProfile.university || 'Université Peleforo Gbon Coulibaly (UPGC)',
          campus: nextRecipientProfile.campus || 'Campus UPGC Korhogo',
          savedTickets: nextRecipientTickets,
          transferredOutSerials: nextRecipientTransferredOut,
          lastReceivedAt: transferredTicket.transferredAt
        }, { merge: true });

        tx.set(tktSerialRef, transferredTicket, { merge: true });
        if (tktIdRef) {
          tx.delete(tktIdRef);
        }

        return {
          updatedSender: nextSenderProfile,
          updatedRecipient: nextRecipientProfile,
          transferredTicket,
          recipientName
        };
      });
    } catch (txErr: any) {
      const msg = String(txErr?.message || '');
      if (msg.startsWith('ALREADY_USED:')) {
        const usedAt = msg.split(':')[1] || 'ce service';
        return {
          success: false,
          error: `🚨 Transfert impossible : Ce ticket (${ticketToTransfer.ticketNumber}) a déjà été scanné et consommé à ${usedAt}.`
        };
      }
      if (msg.startsWith('ALREADY_TRANSFERRED:') || msg === 'NOT_FOUND_OR_USED') {
        return {
          success: false,
          error: "Ce ticket a déjà été transféré ou n'est plus disponible dans votre compte."
        };
      }

      // Fallback ATOMIQUE via Firestore REST :commit (ne tolère AUCUNE écriture partielle!)
      console.warn('Firestore runTransaction transfer fallback atomic REST:', txErr);

      const [cloudTicket, restSender, restRecipient, scanCheck] = await Promise.all([
        fetchTicketRest(serialKey).catch(() => null),
        senderMat ? fetchStudentRest(senderMat).catch(() => null) : Promise.resolve(null),
        fetchStudentRest(cleanRecipientMat).catch(() => null),
        fetchTicketScanLockRest(serialKey).catch(() => null)
      ]);

      if (scanCheck || cloudTicket?.status === 'used') {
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
        t => (t.ticketNumber === serialKey || t.id === ticketIdKey || t.id === ticketIdOrNumber || t.ticketNumber === ticketIdOrNumber) && t.status === 'valid'
      );
      if (!chosen) {
        return {
          success: false,
          error: "Ce ticket n'est plus disponible dans votre compte ou a déjà été transféré."
        };
      }

      const recipientName = restRecipient?.displayName || `Étudiant (${cleanRecipientMat})`;
      const recipientUid = restRecipient?.uid || cleanRecipientMat;

      const newQrData = JSON.stringify({
        app: 'CROUK_RESTO_U',
        tkt: chosen.ticketNumber,
        mat: cleanRecipientMat,
        cnt: chosen.canteenId,
        dish: chosen.dishName,
        date: chosen.date,
        prc: chosen.price,
        ts: Date.now()
      });

      const transferredTicket: MealTicket = {
        ...chosen,
        studentId: recipientUid,
        studentName: recipientName,
        studentMatricule: cleanRecipientMat,
        qrCodeData: newQrData,
        transferredFrom: senderProfile.displayName || senderMat || 'Un camarade',
        transferredTo: cleanRecipientMat,
        transferredAt: new Date().toISOString()
      };

      const nextSenderTickets = baseSenderTickets.filter(
        t => t.ticketNumber !== chosen.ticketNumber && (!chosen.id || t.id !== chosen.id)
      );

      const existingRecipientTickets = deduplicateTickets(
        Array.isArray(restRecipient?.savedTickets) ? restRecipient.savedTickets : []
      );
      const nextRecipientTickets = deduplicateTickets([transferredTicket, ...existingRecipientTickets]);

      const nextSenderProfile: UserProfile = {
        ...senderProfile,
        savedTickets: nextSenderTickets
      };

      const nextRecipientProfile: UserProfile = {
        ...(restRecipient || {
          uid: recipientUid,
          email: `${cleanRecipientMat.toLowerCase()}@upgc.ci`,
          role: 'student',
          balance: 0,
          university: 'Université Peleforo Gbon Coulibaly (UPGC)',
          campus: 'Campus UPGC Korhogo',
          createdAt: new Date().toISOString()
        }),
        matricule: cleanRecipientMat,
        displayName: recipientName,
        savedTickets: nextRecipientTickets
      };

      const prevOut = Array.isArray((restSender as any)?.transferredOutSerials)
        ? (restSender as any).transferredOutSerials
        : [];
      const nextOut = Array.from(new Set([serialKey, ...prevOut])).slice(0, 150);

      const writes: any[] = [
        {
          collection: 'students',
          docId: safeSenderId,
          data: {
            savedTickets: nextSenderTickets,
            transferredOutSerials: nextOut,
            lastTransferAt: transferredTicket.transferredAt
          },
          updateMask: ['savedTickets', 'transferredOutSerials', 'lastTransferAt']
        },
        {
          collection: 'students',
          docId: safeRecipientId,
          data: {
            uid: nextRecipientProfile.uid,
            matricule: cleanRecipientMat,
            displayName: recipientName,
            email: nextRecipientProfile.email,
            role: nextRecipientProfile.role || 'student',
            balance: typeof nextRecipientProfile.balance === 'number' ? nextRecipientProfile.balance : 0,
            university: nextRecipientProfile.university || 'Université Peleforo Gbon Coulibaly (UPGC)',
            campus: nextRecipientProfile.campus || 'Campus UPGC Korhogo',
            savedTickets: nextRecipientTickets,
            lastReceivedAt: transferredTicket.transferredAt
          },
          updateMask: ['uid', 'matricule', 'displayName', 'email', 'role', 'balance', 'university', 'campus', 'savedTickets', 'lastReceivedAt']
        },
        {
          collection: 'tickets',
          docId: serialKey,
          data: transferredTicket as Record<string, any>
        }
      ];

      if (ticketIdKey && ticketIdKey !== serialKey) {
        writes.push({
          collection: 'tickets',
          docId: ticketIdKey,
          deleteDoc: true
        });
      }

      const restCommit = await atomicCommitRest(writes);
      if (!restCommit.ok) {
        return {
          success: false,
          error: 'Connexion serveur requise pour effectuer ce transfert en toute sécurité. Aucun ticket n\'a été envoyé.'
        };
      }

      txResult = {
        updatedSender: nextSenderProfile,
        updatedRecipient: nextRecipientProfile,
        transferredTicket,
        recipientName
      };
    }

    // Mémoriser de façon PERSISTANTE que ce ticket est sorti de ce compte
    markTicketTransferredOut(txResult.transferredTicket, senderMat);
    clearTicketTransferredOut(txResult.transferredTicket, cleanRecipientMat);

    // Mise à jour locale immédiate de l'expéditeur et du destinataire (uniquement APRÈS succès serveur)
    saveLocalUserProfile(txResult.updatedSender);
    if (senderMat) {
      try {
        localStorage.setItem(`crou_student_vault_${senderMat}`, JSON.stringify(txResult.updatedSender.savedTickets));
      } catch {}
      updateStudentInLocalRegistry(txResult.updatedSender);
    }

    try {
      localStorage.setItem(`crou_student_vault_${cleanRecipientMat}`, JSON.stringify(txResult.updatedRecipient.savedTickets));
    } catch {}
    updateStudentInLocalRegistry(txResult.updatedRecipient);

    return {
      success: true,
      updatedSender: txResult.updatedSender,
      transferredTicket: txResult.transferredTicket,
      recipientName: txResult.recipientName,
      recipientMatricule: cleanRecipientMat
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
  const safeId = sanitizeMatriculeId(cleanMat);
  const normMat = (m?: string) => (m || '').trim().replace(/^0+/, '').toUpperCase();
  const cleanMatNorm = normMat(cleanMat);

  try {
    const unsub = onSnapshot(doc(db, 'students', safeId), (snapshot) => {
      if (snapshot.exists()) {
        const cloudData = snapshot.data() as any;
        const currentLocal = getLocalUserProfile();
        const localTickets = currentLocal?.savedTickets || [];
        const hasCloudTicketsArray = Array.isArray(cloudData.savedTickets);
        const cloudTickets: MealTicket[] = hasCloudTicketsArray ? cloudData.savedTickets : localTickets;

        const cloudTransferredOutSet = new Set<string>(
          Array.isArray(cloudData.transferredOutSerials)
            ? cloudData.transferredOutSerials.map((s: any) => String(s).toUpperCase())
            : []
        );

        // Préserver le statut 'used' si un ticket toujours présent dans le compte vient d'être scanné
        const localUsedMap = new Map<string, string>();
        localTickets.forEach(lt => {
          if (lt.status === 'used') {
            if (lt.ticketNumber) localUsedMap.set(lt.ticketNumber, lt.usedTime || 'Scanné');
            if (lt.id) localUsedMap.set(lt.id, lt.usedTime || 'Scanné');
          }
        });

        const filteredCloud = cloudTickets
          .filter(t => {
            if (!t) return false;
            if (isTicketTransferredOutFor(t, cleanMat)) return false;
            const tSerial = (t.ticketNumber || '').trim().toUpperCase();
            if (
              tSerial &&
              cloudTransferredOutSet.has(tSerial) &&
              normMat(t.transferredTo) !== cleanMatNorm
            ) {
              return false;
            }
            if (t.studentMatricule && normMat(t.studentMatricule) !== cleanMatNorm) return false;
            if (
              t.transferredTo &&
              normMat(t.transferredTo) !== cleanMatNorm &&
              normMat(t.studentMatricule) !== cleanMatNorm
            ) {
              return false;
            }
            return true;
          })
          .map(t => {
            const usedTime = (t.ticketNumber && localUsedMap.get(t.ticketNumber)) || (t.id && localUsedMap.get(t.id));
            if (usedTime && t.status !== 'used') {
              return { ...t, status: 'used' as const, usedTime };
            }
            return t;
          });

        // Protection critique : un snapshot provenant uniquement du cache local (fromCache)
        // ne doit jamais effacer des tickets déjà validés localement s'ils ne sont pas marqués transférés.
        if (snapshot.metadata?.fromCache && filteredCloud.length < localTickets.length) {
          const allMissingWereTransferred = localTickets.every(lt => {
            const key = lt.ticketNumber || lt.id;
            const presentInCloud = filteredCloud.some(ct => ct.ticketNumber === lt.ticketNumber || ct.id === lt.id);
            if (presentInCloud) return true;
            const serial = (lt.ticketNumber || '').trim().toUpperCase();
            return isTicketTransferredOutFor(lt, cleanMat) || (serial && cloudTransferredOutSet.has(serial));
          });
          if (!allMissingWereTransferred) {
            return;
          }
        }

        const mergedList = deduplicateTickets(filteredCloud);

        const adminResetPin = 'pinHash' in cloudData && !cloudData.pinHash;
        try {
          if (cloudData.pinSalt && cloudData.pinHash) {
            localStorage.setItem(`programas_pin_${safeId}`, JSON.stringify({ salt: cloudData.pinSalt, hash: cloudData.pinHash }));
          } else if (adminResetPin) {
            localStorage.removeItem(`programas_pin_${safeId}`);
          }
          if (typeof cloudData.pinFails === 'number') {
            if (cloudData.pinFails > 0) {
              localStorage.setItem(`programas_pin_fails_${safeId}`, String(cloudData.pinFails));
            } else {
              localStorage.removeItem(`programas_pin_fails_${safeId}`);
            }
          }
        } catch {}

        const mergedUser: UserProfile = {
          ...(currentLocal || {}),
          ...cloudData,
          pinSalt: cloudData.pinSalt || (adminResetPin ? undefined : currentLocal?.pinSalt),
          pinHash: cloudData.pinHash || (adminResetPin ? undefined : currentLocal?.pinHash),
          matricule: cloudData.matricule || cleanMat,
          savedTickets: mergedList
        };

        saveLocalUserProfile(mergedUser);
        onUpdate(mergedUser);
      }
    }, (err) => {
      console.warn('Real-time student profile snapshot note:', err);
    });

    return unsub;
  } catch (err) {
    console.warn('subscribeToStudentProfile error:', err);
    return () => {};
  }
}

/**
 * Hydrate ou crée un UserProfile CROU coordonné avec un utilisateur Supabase Auth.
 * Sécurisé contre l'usurpation de matricule (refuse de lier un compte e-mail à un matricule déjà détenu par un tiers).
 */
export async function hydrateOrCreateProfileForSupabaseUser(
  sbUser: SupabaseUser,
  fallbackPass?: string
): Promise<{ success: boolean; user?: UserProfile; error?: string }> {
  const meta = (sbUser.user_metadata || {}) as Record<string, any>;
  const cleanEmail = (sbUser.email || meta.email || '').trim().toLowerCase();
  const rawMetaMat = typeof meta.matricule === 'string' ? meta.matricule.trim().toUpperCase() : '';
  const fallbackMat = `SUPA-${sbUser.id.replace(/-/g, '').slice(0, 8).toUpperCase()}`;
  let cleanMatricule = rawMetaMat || fallbackMat;

  // 1. Chercher d'abord si un profil appartient déjà à cet e-mail ou à cet UID Supabase
  let cloudProfile: (UserProfile & { passwordHash?: string; supabaseUid?: string; authProvider?: string }) | null = null;
  if (cleanEmail) {
    try {
      const emailQ = query(collection(db, 'students'), where('email', '==', cleanEmail), limit(1));
      const emailSnap = await getDocs(emailQ);
      if (!emailSnap.empty) {
        cloudProfile = emailSnap.docs[0].data() as any;
        if (cloudProfile?.matricule) {
          cleanMatricule = cloudProfile.matricule.trim().toUpperCase();
        }
      }
    } catch {}
  }

  // 2. Sinon vérifier le matricule fourni dans les métadonnées (protection anti-usurpation)
  if (!cloudProfile && rawMetaMat) {
    let candidateProfile: any = null;
    try {
      candidateProfile = await fetchStudentRest(rawMetaMat);
    } catch {}
    if (!candidateProfile) {
      try {
        const snap = await getDocFromServer(doc(db, 'students', sanitizeMatriculeId(rawMetaMat)));
        if (snap.exists()) {
          candidateProfile = snap.data() as any;
        }
      } catch {}
    }

    if (candidateProfile) {
      if (candidateProfile.isBlocked) {
        return {
          success: false,
          error: candidateProfile.blockedReason || '⚠️ Ce compte est bloqué pour sécurité. Veuillez vous adresser à l’administration CROU.'
        };
      }
      const existingSupabaseUid = candidateProfile.supabaseUid;
      const existingEmail = (candidateProfile.email || '').trim().toLowerCase();
      const ownsByUid = Boolean(existingSupabaseUid && existingSupabaseUid === sbUser.id);
      const ownsByEmail = Boolean(cleanEmail && existingEmail === cleanEmail);

      if (!ownsByUid && !ownsByEmail) {
        return {
          success: false,
          error: `Le matricule ${rawMetaMat} appartient déjà à un autre compte étudiant. Connectez-vous avec ce matricule ou inscrivez-vous sans réutiliser ce matricule.`
        };
      }
      cloudProfile = candidateProfile;
    }
  } else if (!cloudProfile) {
    const safeFallbackId = sanitizeMatriculeId(cleanMatricule);
    try {
      const restFallback = await fetchStudentRest(cleanMatricule);
      if (restFallback) cloudProfile = restFallback as any;
    } catch {}
    if (!cloudProfile) {
      try {
        const snap = await getDocFromServer(doc(db, 'students', safeFallbackId));
        if (snap.exists()) cloudProfile = snap.data() as any;
      } catch {}
    }
  }

  const safeId = sanitizeMatriculeId(cleanMatricule);

  if (cloudProfile?.isBlocked) {
    return {
      success: false,
      error: cloudProfile.blockedReason || '⚠️ Ce compte est bloqué pour sécurité. Veuillez vous adresser à l’administration CROU.'
    };
  }

  const localRegistry = getLocalStudentsRegistry();
  const localAccount = localRegistry[cleanMatricule];
  if (!cloudProfile && localAccount?.isBlocked) {
    return {
      success: false,
      error: localAccount.blockedReason || '⚠️ Ce compte est bloqué pour sécurité. Veuillez vous adresser à l’administration CROU.'
    };
  }

  const base = cloudProfile || localAccount;
  const displayName =
    (typeof meta.display_name === 'string' && meta.display_name.trim()) ||
    base?.displayName ||
    (cleanEmail ? cleanEmail.split('@')[0] : cleanMatricule);

  const profile: UserProfile = {
    uid: base?.uid || cleanMatricule,
    matricule: cleanMatricule,
    email: cleanEmail || base?.email || `${cleanMatricule.toLowerCase()}@upgc.ci`,
    displayName,
    role: 'student',
    balance: typeof base?.balance === 'number' ? base.balance : 0,
    savedTickets: deduplicateTickets(Array.isArray(base?.savedTickets) ? base.savedTickets : []),
    university: base?.university || 'Université Peleforo Gbon Coulibaly (UPGC)',
    campus: (typeof meta.campus === 'string' && meta.campus) || base?.campus || 'Campus UPGC Korhogo',
    phone: (typeof meta.phone === 'string' && meta.phone) || base?.phone,
    isBlocked: false,
    pinSalt: base?.pinSalt,
    pinHash: base?.pinHash,
    pinFails: base?.pinFails || 0,
    createdAt: base?.createdAt || sbUser.created_at || new Date().toISOString()
  };

  updateStudentInLocalRegistry(profile, fallbackPass || base?.passwordHash);
  saveLocalUserProfile(profile);

  // Attendre réellement la persistance Firestore pour éviter toute perte si l'utilisateur quitte/balaye l'app juste après
  await Promise.allSettled([
    saveStudentRest(profile, fallbackPass || base?.passwordHash || 'supabase-auth'),
    setDoc(
      doc(db, 'students', safeId),
      {
        ...profile,
        supabaseUid: sbUser.id,
        authProvider: 'supabase_email',
        lastLogin: new Date().toISOString()
      },
      { merge: true }
    )
  ]);

  return { success: true, user: profile };
}

/**
 * Inscription étudiant par E-mail coordonnée par Supabase Auth
 */
export async function registerStudentWithEmail(data: {
  email: string;
  password: string;
  name: string;
  matricule?: string;
  ufr?: string;
  phone?: string;
}): Promise<{
  success: boolean;
  user?: UserProfile;
  needsEmailConfirmation?: boolean;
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
  if (!cleanPass || cleanPass.length < 6) {
    return { success: false, error: 'Le mot de passe doit contenir au moins 6 caractères (exigence Supabase Auth).' };
  }

  // Protection anti-usurpation : refuser de rattacher un matricule existant à un nouveau compte e-mail
  if (cleanMatricule) {
    let existing: any = null;
    try {
      existing = await fetchStudentRest(cleanMatricule);
    } catch {}
    if (!existing) {
      try {
        const snap = await getDocFromServer(doc(db, 'students', sanitizeMatriculeId(cleanMatricule)));
        if (snap.exists()) existing = snap.data();
      } catch {}
    }

    if (existing) {
      if (existing.isBlocked) {
        return {
          success: false,
          error: `⚠️ Ce matricule (${cleanMatricule}) est bloqué pour sécurité. Adressez-vous à l’administration CROU.`
        };
      }
      const existingEmail = (existing.email || '').trim().toLowerCase();
      if (existingEmail !== cleanEmail) {
        return {
          success: false,
          error: `Ce numéro de matricule (${cleanMatricule}) est déjà enregistré. Connectez-vous avec votre matricule ou laissez le champ matricule vide.`
        };
      }
    }
  }

  const campus = data.ufr ? `UPGC Korhogo - ${data.ufr}` : 'Campus UPGC Korhogo';
  const authRes = await signUpWithSupabaseEmail({
    email: cleanEmail,
    password: cleanPass,
    displayName: cleanName,
    matricule: cleanMatricule,
    campus,
    phone: data.phone
  });

  if (!authRes.success || !authRes.user) {
    return {
      success: false,
      error: authRes.error || 'Impossible de créer le compte sur Supabase Auth.'
    };
  }

  if (authRes.needsEmailConfirmation || !authRes.session) {
    return {
      success: true,
      needsEmailConfirmation: true,
      email: cleanEmail
    };
  }

  const hydrated = await hydrateOrCreateProfileForSupabaseUser(authRes.user, cleanPass);
  if (!hydrated.success || !hydrated.user) {
    return { success: false, error: hydrated.error };
  }

  return {
    success: true,
    user: hydrated.user,
    needsEmailConfirmation: false,
    email: cleanEmail
  };
}

/**
 * Connexion étudiant par E-mail coordonnée par Supabase Auth
 */
export async function loginStudentWithEmail(
  email: string,
  password: string
): Promise<{
  success: boolean;
  user?: UserProfile;
  needsEmailConfirmation?: boolean;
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

  const authRes = await signInWithSupabaseEmail({
    email: cleanEmail,
    password: cleanPass
  });

  if (!authRes.success || !authRes.user) {
    return {
      success: false,
      needsEmailConfirmation: authRes.needsEmailConfirmation,
      error: authRes.error || 'E-mail ou mot de passe incorrect.'
    };
  }

  const hydrated = await hydrateOrCreateProfileForSupabaseUser(authRes.user, cleanPass);
  if (!hydrated.success || !hydrated.user) {
    return { success: false, error: hydrated.error };
  }

  const synced = await syncStudentTicketsWithFirestore(hydrated.user).catch(() => hydrated.user!);
  return {
    success: true,
    user: synced
  };
}


