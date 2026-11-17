import {
  User,
  signInWithPopup,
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
  needsEmailConfirmation?: boolean;
  isDomainError?: boolean;
  isOperationNotAllowed?: boolean;
  isProjectSuspended?: boolean;
  error?: string;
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
    return 'La fenêtre de connexion Google a été bloquée par votre navigateur. Autorisez les pop-ups pour ce site puis réessayez.';
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Connexion Google annulée.';
  }
  if (code === 'auth/requires-recent-login') {
    return 'Pour des raisons de sécurité, veuillez vous reconnecter avant de modifier ce paramètre.';
  }
  if (code === 'auth/network-request-failed' || raw.includes('network')) {
    return 'Erreur réseau : vérifiez votre connexion Internet et réessayez.';
  }

  return err?.message || "Erreur d'authentification Firebase.";
}

export async function signInWithGoogleFirebase(): Promise<FirebaseAuthResult> {
  try {
    const cred = await signInWithPopup(auth, googleLoginProvider);
    return {
      success: true,
      user: cred.user,
      needsEmailConfirmation: !cred.user.emailVerified
    };
  } catch (err: any) {
    const code = String(err?.code || '');
    return {
      success: false,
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
