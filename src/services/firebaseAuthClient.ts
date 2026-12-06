import {
  User,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  updatePassword,
  updateProfile,
  signOut,
  onAuthStateChanged
} from 'firebase/auth';
import { auth, googleLoginProvider } from './firebase';

export interface FirebaseAuthResult {
  success: boolean;
  user?: User | null;
  redirectStarted?: boolean;
  shouldOfferEmailOtp?: boolean;
  autoOpenEmailOtp?: boolean;
  needsEmailConfirmation?: boolean;
  isDomainError?: boolean;
  isOperationNotAllowed?: boolean;
  isProjectSuspended?: boolean;
  error?: string;
}

const GOOGLE_REDIRECT_META_KEY = 'programas_google_redirect_meta';

function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return Boolean((window.navigator as any)?.standalone) || Boolean(window.matchMedia?.('(display-mode: standalone)')?.matches);
  } catch {
    return false;
  }
}

function saveGoogleRedirectMeta(requireAdmin: boolean): void {
  try {
    localStorage.setItem(
      GOOGLE_REDIRECT_META_KEY,
      JSON.stringify({ requireAdmin: Boolean(requireAdmin), ts: Date.now() })
    );
  } catch {}
}

function consumeGoogleRedirectMeta(): { requireAdmin: boolean } | null {
  try {
    const raw = localStorage.getItem(GOOGLE_REDIRECT_META_KEY);
    localStorage.removeItem(GOOGLE_REDIRECT_META_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.ts || Date.now() - Number(parsed.ts) > 10 * 60_000) return null;
    return { requireAdmin: Boolean(parsed.requireAdmin) };
  } catch {
    return null;
  }
}

const PENDING_META_PREFIX = 'crou_fb_pending_meta_';

export interface PendingRegistrationMeta {
  displayName?: string;
  matricule?: string;
  campus?: string;
  phone?: string;
}

export function savePendingFirebaseMeta(uid: string, meta: PendingRegistrationMeta): void {
  if (!uid) return;
  try {
    localStorage.setItem(`${PENDING_META_PREFIX}${uid}`, JSON.stringify(meta));
  } catch {}
}

export function peekPendingFirebaseMeta(uid: string): PendingRegistrationMeta | null {
  if (!uid) return null;
  try {
    const key = `${PENDING_META_PREFIX}${uid}`;
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as PendingRegistrationMeta;
  } catch {
    return null;
  }
}

export function clearPendingFirebaseMeta(uid: string): void {
  if (!uid) return;
  try {
    localStorage.removeItem(`${PENDING_META_PREFIX}${uid}`);
  } catch {}
}

export function consumePendingFirebaseMeta(uid: string): PendingRegistrationMeta | null {
  const data = peekPendingFirebaseMeta(uid);
  if (data) clearPendingFirebaseMeta(uid);
  return data;
}

export function isFirebaseProjectSuspendedError(err: any): boolean {
  const code = String(err?.code || '').toLowerCase();
  const raw = String(err?.message || '').toLowerCase();
  return (
    code === 'auth/permission-denied' ||
    raw.includes('has-been-suspended') ||
    raw.includes('has been suspended') ||
    (raw.includes('consumer') && raw.includes('suspended'))
  );
}

export function translateFirebaseAuthError(err: any): string {
  const code = String(err?.code || '').toLowerCase();
  const raw = String(err?.message || '').toLowerCase();

  if (isFirebaseProjectSuspendedError(err)) {
    return "La connexion Google / Firebase est momentanément en maintenance. Utilisez la connexion directe E-mail ou Matricule ci-dessous pour accéder à vos tickets.";
  }

  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
    return 'E-mail ou mot de passe incorrect.';
  }
  if (code === 'auth/email-already-in-use') {
    return 'Un compte Firebase existe déjà avec cette adresse e-mail. Connectez-vous dans l’onglet Connexion.';
  }
  if (code === 'auth/weak-password') {
    return 'Le mot de passe doit contenir au moins 6 caractères.';
  }
  if (code === 'auth/invalid-email') {
    return 'Veuillez saisir une adresse e-mail valide.';
  }
  if (code === 'auth/too-many-requests') {
    return 'Trop de tentatives en peu de temps. Veuillez patienter quelques minutes avant de réessayer.';
  }
  if (code === 'auth/operation-not-allowed') {
    return "Le fournisseur E-mail/Mot de passe n'est pas encore activé dans votre console Firebase (Authentication > Sign-in method). Utilisez « Continuer avec Google » ou activez E-mail/Mot de passe dans Firebase.";
  }
  if (code === 'auth/unauthorized-domain') {
    const host = typeof window !== 'undefined' ? window.location.hostname : '';
    return `Domaine (${host}) non autorisé dans Firebase Auth. Ajoutez-le dans Console Firebase > Authentication > Paramètres > Domaines autorisés.`;
  }
  if (code === 'auth/popup-blocked') {
    return 'La fenêtre de connexion Google a été bloquée par votre navigateur. Utilisez la connexion rapide par code Gmail ci-dessous ou autorisez les pop-ups.';
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Connexion Google interrompue. Réessayez ou utilisez la connexion par code Gmail ci-dessous.';
  }
  if (code === 'auth/operation-not-supported-in-environment' || code === 'auth/web-storage-unsupported') {
    return 'Ce navigateur ou mode PWA bloque les pop-ups Google. Utilisez la connexion rapide par code Gmail ci-dessous.';
  }
  if (code === 'auth/account-exists-with-different-credential') {
    return 'Un compte existe déjà avec cette adresse e-mail. Connectez-vous par e-mail ou code Gmail.';
  }
  if (code === 'auth/user-disabled') {
    return "Ce compte Google/Firebase a été désactivé. Contactez l'administration CROU.";
  }
  if (code === 'auth/internal-error') {
    return 'Erreur temporaire de la fenêtre Google. Utilisez la connexion rapide par code Gmail ci-dessous.';
  }
  if (code === 'auth/requires-recent-login') {
    return 'Pour des raisons de sécurité, veuillez vous reconnecter avant de modifier ce paramètre.';
  }
  if (code === 'auth/network-request-failed' || raw.includes('network')) {
    return 'Erreur réseau : vérifiez votre connexion Internet et réessayez.';
  }

  return err?.message || "Erreur d'authentification Firebase.";
}

export async function signInWithGoogleFirebase(options?: { requireAdmin?: boolean }): Promise<FirebaseAuthResult> {
  const requireAdmin = Boolean(options?.requireAdmin);
  const crossOriginAuth =
    typeof window !== 'undefined' &&
    Boolean(auth?.app?.options?.authDomain) &&
    auth.app.options.authDomain !== window.location.hostname;

  const startRedirect = async (): Promise<FirebaseAuthResult> => {
    try {
      saveGoogleRedirectMeta(requireAdmin);
      await signInWithRedirect(auth, googleLoginProvider);
      return { success: false, redirectStarted: true };
    } catch (redirectErr: any) {
      consumeGoogleRedirectMeta();
      const code = String(redirectErr?.code || '');
      return {
        success: false,
        shouldOfferEmailOtp: true,
        autoOpenEmailOtp: isIosDevice(),
        isDomainError: code === 'auth/unauthorized-domain',
        isProjectSuspended: isFirebaseProjectSuspendedError(redirectErr),
        error: translateFirebaseAuthError(redirectErr)
      };
    }
  };

  try {
    const cred = await signInWithPopup(auth, googleLoginProvider);
    return {
      success: true,
      user: cred.user,
      needsEmailConfirmation: !cred.user.emailVerified
    };
  } catch (err: any) {
    const code = String(err?.code || '').toLowerCase();
    const isPopupOrStorageIssue =
      code === 'auth/popup-blocked' ||
      code === 'auth/operation-not-supported-in-environment' ||
      code === 'auth/web-storage-unsupported' ||
      code === 'auth/internal-error';

    // Sur iPhone / Safari / PWA iOS, signInWithRedirect cross-domain (firebaseapp.com)
    // est bloqué silencieusement par Apple ITP au retour (getRedirectResult() retourne null).
    // On évite donc la redirection iOS et on propose directement le code Gmail OTP sans mot de passe.
    if (isIosDevice() && crossOriginAuth) {
      return {
        success: false,
        shouldOfferEmailOtp: true,
        autoOpenEmailOtp: true,
        isDomainError: code === 'auth/unauthorized-domain',
        isProjectSuspended: isFirebaseProjectSuspendedError(err),
        error:
          code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request'
            ? "La fenêtre Google s'est fermée sur iPhone. Saisissez votre adresse Gmail ci-dessous pour recevoir votre code à 6 chiffres instantané."
            : "iPhone / Safari bloque la session Google entre domaines. Saisissez votre adresse Gmail ci-dessous pour recevoir un code à 6 chiffres (sans mot de passe)."
      };
    }

    if (isPopupOrStorageIssue) {
      return startRedirect();
    }
    return {
      success: false,
      shouldOfferEmailOtp: true,
      autoOpenEmailOtp: false,
      isDomainError: code === 'auth/unauthorized-domain',
      isProjectSuspended: isFirebaseProjectSuspendedError(err),
      error: translateFirebaseAuthError(err)
    };
  }
}

export async function consumeGoogleRedirectResult(): Promise<{
  user?: User | null;
  requireAdmin?: boolean;
  redirectLostSession?: boolean;
  error?: string;
  isDomainError?: boolean;
  isProjectSuspended?: boolean;
}> {
  const meta = consumeGoogleRedirectMeta();
  try {
    try {
      await (auth as any).authStateReady?.();
    } catch {}
    const res = await getRedirectResult(auth);
    if (res?.user) {
      return {
        user: res.user,
        requireAdmin: Boolean(meta?.requireAdmin)
      };
    }
    if (meta && auth.currentUser) {
      return {
        user: auth.currentUser,
        requireAdmin: Boolean(meta.requireAdmin)
      };
    }
    if (meta) {
      return {
        user: null,
        redirectLostSession: true,
        requireAdmin: Boolean(meta.requireAdmin),
        error:
          "Votre navigateur a bloqué le retour de connexion Google. Connectez-vous instantanément avec votre code Gmail (OTP) ci-dessous."
      };
    }
    return { user: null };
  } catch (err: any) {
    const code = String(err?.code || '');
    return {
      user: null,
      redirectLostSession: Boolean(meta),
      requireAdmin: Boolean(meta?.requireAdmin),
      isDomainError: code === 'auth/unauthorized-domain',
      isProjectSuspended: isFirebaseProjectSuspendedError(err),
      error: translateFirebaseAuthError(err)
    };
  }
}

export async function signUpWithFirebaseEmail(params: {
  email: string;
  password: string;
  displayName: string;
  matricule?: string;
  campus?: string;
  phone?: string;
}): Promise<FirebaseAuthResult> {
  const cleanEmail = params.email.trim().toLowerCase();
  const cleanName = params.displayName.trim();
  const cleanMatricule = params.matricule ? params.matricule.trim().toUpperCase() : undefined;

  try {
    const cred = await createUserWithEmailAndPassword(auth, cleanEmail, params.password);
    if (cleanName) {
      await updateProfile(cred.user, { displayName: cleanName }).catch(() => {});
    }
    savePendingFirebaseMeta(cred.user.uid, {
      displayName: cleanName,
      matricule: cleanMatricule,
      campus: params.campus || 'Campus UPGC Korhogo',
      phone: params.phone
    });

    if (!cred.user.emailVerified) {
      await sendEmailVerification(cred.user).catch((vErr) => {
        console.warn('sendEmailVerification note:', vErr);
      });
    }

    return {
      success: true,
      user: cred.user,
      needsEmailConfirmation: !cred.user.emailVerified
    };
  } catch (err: any) {
    return {
      success: false,
      isOperationNotAllowed: err?.code === 'auth/operation-not-allowed',
      isProjectSuspended: isFirebaseProjectSuspendedError(err),
      error: translateFirebaseAuthError(err)
    };
  }
}

export async function signInWithFirebaseEmail(params: {
  email: string;
  password: string;
}): Promise<FirebaseAuthResult> {
  const cleanEmail = params.email.trim().toLowerCase();
  try {
    const cred = await signInWithEmailAndPassword(auth, cleanEmail, params.password);
    await cred.user.reload().catch(() => {});

    if (!cred.user.emailVerified) {
      return {
        success: false,
        user: cred.user,
        needsEmailConfirmation: true,
        error: "Votre adresse e-mail n'est pas encore vérifiée. Cliquez sur le lien reçu par e-mail (pensez aux spams) ou renvoyez l'e-mail ci-dessous."
      };
    }

    return {
      success: true,
      user: cred.user,
      needsEmailConfirmation: false
    };
  } catch (err: any) {
    return {
      success: false,
      isOperationNotAllowed: err?.code === 'auth/operation-not-allowed',
      isProjectSuspended: isFirebaseProjectSuspendedError(err),
      error: translateFirebaseAuthError(err)
    };
  }
}

export async function checkEmailVerificationAndGetUser(): Promise<FirebaseAuthResult> {
  const current = auth.currentUser;
  if (!current) {
    return { success: false, error: 'Saisissez votre e-mail et mot de passe puis cliquez sur « Se connecter ».' };
  }
  try {
    await current.reload();
    await current.getIdToken(true);
    if (!current.emailVerified) {
      return {
        success: false,
        user: current,
        needsEmailConfirmation: true,
        error: "Votre e-mail n'est pas encore marqué comme vérifié. Cliquez sur le lien dans votre boîte mail puis réessayez."
      };
    }
    return { success: true, user: current, needsEmailConfirmation: false };
  } catch (err: any) {
    return { success: false, error: translateFirebaseAuthError(err) };
  }
}

export async function resendFirebaseVerificationEmail(): Promise<{ success: boolean; alreadyVerified?: boolean; error?: string }> {
  const current = auth.currentUser;
  if (!current) {
    return {
      success: false,
      error: "Connectez-vous d'abord avec votre e-mail et mot de passe pour renvoyer l'e-mail de vérification."
    };
  }
  try {
    await current.reload();
    if (current.emailVerified) {
      return { success: true, alreadyVerified: true };
    }
    await sendEmailVerification(current);
    return { success: true, alreadyVerified: false };
  } catch (err: any) {
    return { success: false, error: translateFirebaseAuthError(err) };
  }
}

export async function sendFirebasePasswordReset(email: string): Promise<{ success: boolean; error?: string }> {
  const cleanEmail = (email || '').trim().toLowerCase();
  if (!cleanEmail) {
    return { success: false, error: 'Veuillez saisir votre adresse e-mail.' };
  }
  try {
    await sendPasswordResetEmail(auth, cleanEmail);
    return { success: true };
  } catch (err: any) {
    return { success: false, error: translateFirebaseAuthError(err) };
  }
}

export async function updateFirebaseUserPassword(newPassword: string): Promise<{ success: boolean; error?: string }> {
  const current = auth.currentUser;
  if (!current) {
    return { success: false, error: 'Session expirée. Veuillez vous reconnecter.' };
  }
  try {
    await updatePassword(current, newPassword);
    return { success: true };
  } catch (err: any) {
    return { success: false, error: translateFirebaseAuthError(err) };
  }
}

export async function getFirebaseIdToken(forceRefresh: boolean = false): Promise<string | null> {
  try {
    await (auth as any).authStateReady?.();
  } catch {}
  const current = auth.currentUser;
  if (!current) return null;
  try {
    return await current.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

export async function signOutFirebase(): Promise<void> {
  try {
    await signOut(auth);
  } catch (err) {
    console.warn('Firebase signOut note:', err);
  }
}

export function subscribeToFirebaseAuthState(callback: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, callback);
}
