import React, { useState, useEffect } from 'react';
import {
  ShieldCheck,
  Lock,
  User,
  ArrowRight,
  KeyRound,
  UserPlus,
  GraduationCap,
  AlertCircle,
  Eye,
  EyeOff,
  CheckCircle2,
  X,
  Mail,
  RefreshCw
} from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  loginStudentWithMatricule,
  registerStudentWithEmail,
  loginStudentWithEmail,
  loginWithGoogleFirebase,
  hydrateOrCreateProfileForFirebaseUser,
  syncStudentTicketsWithFirestore,
  loginAdminDirect,
  lookupStudentForRecovery,
  verifyAndResetStudentPassword,
  RecoveryAccountInfo
} from '../services/studentAuth';
import {
  resendFirebaseVerificationEmail,
  checkEmailVerificationAndGetUser,
  sendFirebasePasswordReset
} from '../services/firebaseAuthClient';
import { UserProfile } from '../types';
import { triggerHaptic } from '../utils/haptics';

interface Props {
  isOpen: boolean;
  onSuccess: (user: UserProfile) => void;
  onGuestAccess?: () => void;
}

const GoogleBadgeIcon: React.FC = () => (
  <svg viewBox="0 0 24 24" className="w-5 h-5 flex-shrink-0" aria-hidden="true">
    <path
      fill="#4285F4"
      d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
    />
    <path
      fill="#34A853"
      d="M12 24c3.3 0 6.08-1.09 8.105-2.96l-3.88-3.05c-1.08.72-2.47 1.16-4.225 1.16-3.25 0-6.01-2.19-6.995-5.14H1.01v3.14C3.05 21.2 7.21 24 12 24Z"
    />
    <path
      fill="#FBBC05"
      d="M5.005 14.01c-.25-.72-.39-1.49-.39-2.29s.14-1.57.39-2.29V6.29H1.01C.37 7.56 0 9.01 0 11.72s.37 4.16 1.01 5.43l3.995-3.14Z"
    />
    <path
      fill="#EA4335"
      d="M12 4.75c1.8 0 3.41.62 4.68 1.83l3.51-3.51C18.075 1.19 15.3 0 12 0 7.21 0 3.05 2.8 1.01 6.86l3.995 3.14c.985-2.95 3.745-5.25 6.995-5.25Z"
    />
  </svg>
);

export const BlackGatewayPortal: React.FC<Props> = ({
  isOpen,
  onSuccess,
  onGuestAccess
}) => {
  const [activeTab, setActiveTab] = useState<'login' | 'register' | 'admin'>('login');
  const [authMethod, setAuthMethod] = useState<'email' | 'matricule'>('email');

  const [loginMatricule, setLoginMatricule] = useState(() => {
    try {
      return localStorage.getItem('crou_remembered_matricule') || '';
    } catch {
      return '';
    }
  });
  const [loginEmail, setLoginEmail] = useState(() => {
    try {
      return localStorage.getItem('crou_remembered_email') || '';
    } catch {
      return '';
    }
  });
  const [loginPassword, setLoginPassword] = useState(() => {
    try {
      return localStorage.getItem('crou_remembered_password') || '';
    } catch {
      return '';
    }
  });
  const [rememberMe, setRememberMe] = useState(true);

  useEffect(() => {
    const clearCreds = () => {
      setLoginMatricule('');
      setLoginEmail('');
      setLoginPassword('');
    };
    window.addEventListener('crou:clear-remembered-creds', clearCreds);
    return () => window.removeEventListener('crou:clear-remembered-creds', clearCreds);
  }, []);

  useEffect(() => {
    if (isOpen) {
      try {
        setLoginMatricule(localStorage.getItem('crou_remembered_matricule') || '');
        setLoginEmail(localStorage.getItem('crou_remembered_email') || '');
        setLoginPassword(localStorage.getItem('crou_remembered_password') || '');
      } catch {}
    }
  }, [isOpen]);

  const [regMatricule, setRegMatricule] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regName, setRegName] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regUfr, setRegUfr] = useState('UFR Sciences Sociales');
  const [regPhone, setRegPhone] = useState('');

  const [adminUser, setAdminUser] = useState('');
  const [adminPass, setAdminPass] = useState('');

  const [showPass, setShowPass] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [isCheckingVerif, setIsCheckingVerif] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);
  const [pendingConfirmationEmail, setPendingConfirmationEmail] = useState<string | null>(null);
  const [vaultSetupMode, setVaultSetupMode] = useState<boolean>(false);
  const [vaultSetupIdentifier, setVaultSetupIdentifier] = useState<string>('');
  const [vaultSetupAccount, setVaultSetupAccount] = useState<RecoveryAccountInfo | null>(null);
  const [vaultSetupPhone, setVaultSetupPhone] = useState<string>('');
  const [vaultSetupName, setVaultSetupName] = useState<string>('');
  const [vaultSetupPassword, setVaultSetupPassword] = useState<string>('');
  const [isLookingUpVault, setIsLookingUpVault] = useState<boolean>(false);
  const [isResettingVault, setIsResettingVault] = useState<boolean>(false);
  const [firebaseSuspendedHint, setFirebaseSuspendedHint] = useState<boolean>(false);

  const openVaultRecoveryModal = async (prefillId?: string, preloadedHint?: RecoveryAccountInfo, prefillPass?: string) => {
    const cleanId = (prefillId || (authMethod === 'email' ? loginEmail : loginMatricule) || '').trim();
    setVaultSetupMode(true);
    setVaultSetupIdentifier(cleanId);
    setVaultSetupAccount(preloadedHint || null);
    setVaultSetupPhone('');
    setVaultSetupName('');
    setVaultSetupPassword(prefillPass || loginPassword || '');
    setErrorMsg(null);
    if (!preloadedHint && cleanId.length >= 3) {
      setIsLookingUpVault(true);
      try {
        const res = await lookupStudentForRecovery(cleanId);
        if (res.success && res.account) {
          setVaultSetupAccount(res.account);
        }
      } finally {
        setIsLookingUpVault(false);
      }
    }
  };

  const handleVaultRecoveryLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessNotice(null);
    const cleanId = vaultSetupIdentifier.trim();
    if (cleanId.length < 3) {
      setErrorMsg('Veuillez saisir votre adresse e-mail ou votre numéro de matricule.');
      return;
    }
    setIsLookingUpVault(true);
    try {
      const res = await lookupStudentForRecovery(cleanId);
      if (res.success && res.account) {
        triggerHaptic('success');
        setVaultSetupAccount(res.account);
      } else {
        triggerHaptic('error');
        setErrorMsg(res.message || 'Aucun compte trouvé avec cet identifiant.');
      }
    } finally {
      setIsLookingUpVault(false);
    }
  };

  const handleVaultRecoverySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessNotice(null);
    if (vaultSetupPassword.trim().length < 6) {
      setErrorMsg('Choisissez un mot de passe d’au moins 6 caractères.');
      return;
    }
    if (!vaultSetupPhone.trim() && !vaultSetupName.trim()) {
      setErrorMsg('Confirmez votre nom complet ou votre numéro de téléphone enregistré.');
      return;
    }
    setIsResettingVault(true);
    try {
      const res = await verifyAndResetStudentPassword({
        matricule: vaultSetupIdentifier.trim(),
        phoneInput: vaultSetupPhone.trim() || undefined,
        nameInput: vaultSetupName.trim() || undefined,
        newPass: vaultSetupPassword.trim()
      });
      if (res.success && res.user) {
        if (rememberMe) {
          try {
            if (res.user.email) localStorage.setItem('crou_remembered_email', res.user.email.toLowerCase());
            if (res.user.matricule) localStorage.setItem('crou_remembered_matricule', res.user.matricule.toUpperCase());
          } catch {}
        }
        triggerHaptic('success');
        setVaultSetupMode(false);
        onSuccess(res.user);
      } else {
        triggerHaptic('error');
        setErrorMsg(res.message || 'Vérification échouée. Vérifiez votre nom complet ou numéro de téléphone.');
      }
    } finally {
      setIsResettingVault(false);
    }
  };

  const handleGoogleLogin = async (requireAdmin: boolean = false) => {
    setErrorMsg(null);
    setSuccessNotice(null);
    setPendingConfirmationEmail(null);
    setIsGoogleLoading(true);
    try {
      const res = await loginWithGoogleFirebase({ requireAdmin });
      if (res.success && res.user) {
        triggerHaptic('success');
        onSuccess(res.user);
      } else {
        triggerHaptic('error');
        if (res.isProjectSuspended) {
          setFirebaseSuspendedHint(true);
        }
        setErrorMsg(res.error || 'Échec de la connexion avec Google.');
      }
    } catch (err: any) {
      triggerHaptic('error');
      setErrorMsg(err?.message || 'Erreur lors de la connexion Google.');
    } finally {
      setIsGoogleLoading(false);
    }
  };

  const handleStudentLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessNotice(null);
    setPendingConfirmationEmail(null);
    setIsLoading(true);

    try {
      if (authMethod === 'email') {
        const res = await loginStudentWithEmail(loginEmail, loginPassword);
        if (res.success && res.user) {
          if (rememberMe) {
            try {
              localStorage.setItem('crou_remembered_email', loginEmail.trim().toLowerCase());
            } catch {}
          } else {
            try {
              localStorage.removeItem('crou_remembered_email');
            } catch {}
          }
          triggerHaptic('success');
          onSuccess(res.user);
        } else {
          triggerHaptic('error');
          if (res.needsEmailConfirmation) {
            setPendingConfirmationEmail(loginEmail.trim().toLowerCase());
          }
          if (res.isProjectSuspended) {
            setFirebaseSuspendedHint(true);
          }
          if (res.needsVaultPasswordSetup) {
            await openVaultRecoveryModal(loginEmail.trim().toLowerCase(), res.accountHint, loginPassword);
            setSuccessNotice('Compte retrouvé ! Confirmez votre nom ou téléphone ci-dessous pour activer votre accès direct et charger vos tickets.');
            return;
          }
          setErrorMsg(res.error || 'E-mail ou mot de passe incorrect.');
        }
        return;
      }

      const res = await loginStudentWithMatricule(loginMatricule, loginPassword);
      if (res.success && res.user) {
        if (rememberMe) {
          try {
            localStorage.setItem('crou_remembered_matricule', loginMatricule.trim().toUpperCase());
            localStorage.setItem('crou_remembered_password', loginPassword);
          } catch {}
        } else {
          try {
            localStorage.removeItem('crou_remembered_matricule');
            localStorage.removeItem('crou_remembered_password');
          } catch {}
        }
        triggerHaptic('success');
        onSuccess(res.user);
      } else {
        triggerHaptic('error');
        if (res.needsVaultPasswordSetup) {
          await openVaultRecoveryModal(loginMatricule.trim().toUpperCase(), undefined, loginPassword);
          setSuccessNotice('Compte retrouvé ! Confirmez votre nom ou téléphone ci-dessous pour activer votre accès direct.');
          return;
        }
        setErrorMsg(res.error || 'Matricule ou mot de passe incorrect.');
      }
    } catch (err: any) {
      triggerHaptic('error');
      setErrorMsg(err.message || 'Erreur lors de la connexion.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleStudentRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessNotice(null);
    setPendingConfirmationEmail(null);
    setIsLoading(true);

    try {
      const res = await registerStudentWithEmail({
        email: regEmail,
        password: regPassword,
        name: regName,
        matricule: regMatricule,
        ufr: regUfr,
        phone: regPhone.trim() || undefined
      });
      if (res.success) {
        try {
          localStorage.setItem('crou_remembered_email', regEmail.trim().toLowerCase());
          setLoginEmail(regEmail.trim().toLowerCase());
        } catch {}
        triggerHaptic('success');

        if (res.needsEmailConfirmation || !res.user) {
          const targetEmail = res.email || regEmail.trim().toLowerCase();
          setPendingConfirmationEmail(targetEmail);
          setSuccessNotice(
            `Un e-mail de vérification Firebase vient d'être envoyé à ${targetEmail}. Cliquez sur le lien reçu puis appuyez sur « J'ai vérifié · Me connecter ».`
          );
        } else {
          setSuccessNotice('Compte créé avec Firebase Auth ! Votre pass repas est activé.');
          setTimeout(() => {
            onSuccess(res.user!);
          }, 700);
        }
      } else {
        triggerHaptic('error');
        setErrorMsg(res.error || "Erreur lors de l'inscription par e-mail.");
      }
      return;
    } catch (err: any) {
      triggerHaptic('error');
      setErrorMsg(err.message || 'Erreur réseau.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleResendConfirmation = async () => {
    if (!pendingConfirmationEmail || isResending) return;
    setIsResending(true);
    setErrorMsg(null);
    try {
      const res = await resendFirebaseVerificationEmail();
      if (res.alreadyVerified) {
        await handleVerifyNowAndLogin();
      } else if (res.success) {
        triggerHaptic('success');
        setSuccessNotice(`E-mail de vérification renvoyé à ${pendingConfirmationEmail}.`);
      } else {
        triggerHaptic('error');
        setErrorMsg(res.error || "Impossible de renvoyer l'e-mail.");
      }
    } catch (err: any) {
      setErrorMsg(err.message || "Erreur lors du renvoi de l'e-mail.");
    } finally {
      setIsResending(false);
    }
  };

  const handleVerifyNowAndLogin = async () => {
    if (isCheckingVerif) return;
    setIsCheckingVerif(true);
    setErrorMsg(null);
    try {
      const check = await checkEmailVerificationAndGetUser();
      if (check.success && check.user) {
        const hydrated = await hydrateOrCreateProfileForFirebaseUser(check.user, {
          authProvider: 'firebase_email'
        });
        if (hydrated.success && hydrated.user) {
          const synced = await syncStudentTicketsWithFirestore(hydrated.user).catch(() => hydrated.user!);
          triggerHaptic('success');
          onSuccess(synced);
          return;
        }
        setErrorMsg(hydrated.error || 'Impossible de charger votre profil.');
      } else {
        triggerHaptic('error');
        setErrorMsg(check.error || 'E-mail non encore vérifié.');
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erreur lors de la vérification.');
    } finally {
      setIsCheckingVerif(false);
    }
  };

  const handleForgotPassword = async () => {
    const targetEmail = loginEmail.trim().toLowerCase();
    setErrorMsg(null);
    setSuccessNotice(null);
    if (!targetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
      await openVaultRecoveryModal();
      return;
    }
    setIsLoading(true);
    try {
      const lookup = await lookupStudentForRecovery(targetEmail);
      if (lookup.success && lookup.account) {
        await openVaultRecoveryModal(targetEmail, lookup.account);
        return;
      }
      const res = await sendFirebasePasswordReset(targetEmail);
      if (res.success) {
        triggerHaptic('success');
        setSuccessNotice(`Un lien de réinitialisation de mot de passe a été envoyé à ${targetEmail}.`);
      } else {
        await openVaultRecoveryModal(targetEmail);
      }
    } catch {
      await openVaultRecoveryModal(targetEmail);
    } finally {
      setIsLoading(false);
    }
  };

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessNotice(null);
    setIsLoading(true);

    try {
      const res = await loginAdminDirect(adminUser, adminPass);
      if (res.success && res.user) {
        triggerHaptic('success');
        onSuccess(res.user);
      } else {
        triggerHaptic('error');
        setErrorMsg(res.error || 'Identifiants administrateur invalides.');
      }
    } catch (err: any) {
      triggerHaptic('error');
      setErrorMsg(err.message || 'Erreur lors de la connexion.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="fixed inset-0 z-50 bg-[var(--ios-bg)] text-[var(--ios-fg)] flex flex-col justify-between overflow-y-auto select-none"
          style={{ paddingTop: 'max(env(safe-area-inset-top), 16px)', paddingBottom: 'max(env(safe-area-inset-bottom), 20px)' }}
        >
          {/* Top Bar */}
          <header className="w-full max-w-lg mx-auto px-5 py-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-11 h-11 rounded-[14px] overflow-hidden shadow-sm border border-[var(--ios-border)] flex-shrink-0">
                <img src="/icon.svg" alt="Programas" className="w-full h-full object-cover" />
              </div>
              <div className="min-w-0">
                <span className="block text-[17px] font-extrabold tracking-tight truncate">
                  Programas · CROU Korhogo
                </span>
                <span className="block text-[13px] text-[var(--ios-fg-secondary)] truncate">
                  Tarif étudiant · 200 FCFA / repas
                </span>
              </div>
            </div>

            {onGuestAccess && (
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  onGuestAccess();
                }}
                aria-label="Fermer et explorer le menu"
                className="ios-btn-spring w-10 h-10 rounded-full bg-[var(--ios-surface)] border border-[var(--ios-border)] text-[var(--ios-fg)] flex items-center justify-center flex-shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            )}
          </header>

          {/* Main Auth Card */}
          <main className="w-full max-w-lg mx-auto px-5 py-4 flex-1 flex flex-col justify-center">
            <motion.div
              initial={{ y: 20, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              transition={{ duration: 0.3 }}
              className="ios-card p-6 sm:p-7 shadow-xl space-y-5"
            >
              <div>
                <h1 className="text-[28px] sm:text-[32px] font-extrabold tracking-tight leading-tight">
                  {activeTab === 'login' && 'Connexion'}
                  {activeTab === 'register' && 'Inscription'}
                  {activeTab === 'admin' && 'Administration'}
                </h1>
                <p className="text-[15px] text-[var(--ios-fg-secondary)] mt-1">
                  {activeTab === 'login' && 'Accédez à votre pass repas sécurisé CROU Korhogo'}
                  {activeTab === 'register' && 'Créez votre compte étudiant CROU'}
                  {activeTab === 'admin' && 'Espace direction et contrôleurs'}
                </p>
              </div>

              {/* iOS Segmented Control */}
              <div className="grid grid-cols-3 gap-1 p-1 bg-[var(--ios-bg)] rounded-[16px] border border-[var(--ios-border)]">
                {[
                  { id: 'login', label: 'Connexion', icon: User },
                  { id: 'register', label: 'Inscription', icon: UserPlus },
                  { id: 'admin', label: 'Admin', icon: ShieldCheck }
                ].map((tab) => {
                  const Icon = tab.icon;
                  const active = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => {
                        triggerHaptic('light');
                        setActiveTab(tab.id as any);
                        setErrorMsg(null);
                        setSuccessNotice(null);
                        setPendingConfirmationEmail(null);
                        setVaultSetupMode(false);
                      }}
                      className={`ios-btn-spring min-h-[42px] px-2 rounded-[12px] text-[13px] font-bold flex items-center justify-center gap-1.5 ${
                        active
                          ? 'bg-[var(--ios-surface)] text-[#ea580c] shadow-sm'
                          : 'text-[var(--ios-fg-secondary)]'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 flex-shrink-0" />
                      <span>{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* 1-Tap Firebase Auth Google Button for Students */}
              {(activeTab === 'login' || activeTab === 'register') && (
                <div className="space-y-3">
                  <button
                    type="button"
                    disabled={isGoogleLoading || isLoading}
                    onClick={() => {
                      triggerHaptic('light');
                      handleGoogleLogin(false);
                    }}
                    className="ios-btn-spring w-full min-h-[58px] px-4 rounded-[20px] bg-white dark:bg-[#1c1c1e] text-[#1d1d1f] dark:text-white border-2 border-[#ea580c]/40 shadow-sm font-bold text-[16px] flex items-center justify-center gap-3 disabled:opacity-50"
                  >
                    <GoogleBadgeIcon />
                    <span>
                      {isGoogleLoading ? 'Connexion Google en cours...' : 'Continuer avec Google (Recommandé · 100% En Ligne)'}
                    </span>
                  </button>

                  <div className="flex items-center gap-3 text-[12px] text-[var(--ios-fg-secondary)]">
                    <span className="h-px flex-1 bg-[var(--ios-border)]" />
                    <span>ou par identifiants</span>
                    <span className="h-px flex-1 bg-[var(--ios-border)]" />
                  </div>

                  {/* Auth Method Sub-Switch (E-mail Firebase vs Matricule UPGC) */}
                  {activeTab === 'login' ? (
                    <div className="grid grid-cols-2 gap-1.5 p-1 bg-[var(--ios-bg)] rounded-[14px] border border-[var(--ios-border)]">
                      <button
                        type="button"
                        onClick={() => {
                          triggerHaptic('light');
                          setAuthMethod('email');
                          setVaultSetupMode(false);
                          setErrorMsg(null);
                        }}
                        className={`ios-btn-spring min-h-[38px] px-3 rounded-[10px] text-[13px] font-semibold flex items-center justify-center gap-1.5 ${
                          authMethod === 'email'
                            ? 'bg-[#ea580c] text-white shadow-sm'
                            : 'text-[var(--ios-fg-secondary)]'
                        }`}
                      >
                        <Mail className="w-3.5 h-3.5 flex-shrink-0" />
                        <span>Par E-mail</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          triggerHaptic('light');
                          setAuthMethod('matricule');
                          setVaultSetupMode(false);
                          setErrorMsg(null);
                        }}
                        className={`ios-btn-spring min-h-[38px] px-3 rounded-[10px] text-[13px] font-semibold flex items-center justify-center gap-1.5 ${
                          authMethod === 'matricule'
                            ? 'bg-[#ea580c] text-white shadow-sm'
                            : 'text-[var(--ios-fg-secondary)]'
                        }`}
                      >
                        <GraduationCap className="w-3.5 h-3.5 flex-shrink-0" />
                        <span>Par Matricule</span>
                      </button>
                    </div>
                  ) : (
                    <div className="text-[12px] text-[var(--ios-fg-secondary)] text-center">
                      Inscription sécurisée CROU Korhogo (accès par E-mail et Matricule)
                    </div>
                  )}
                </div>
              )}

              {errorMsg && (
                <div className="p-3.5 bg-red-500/10 border border-red-500/30 rounded-[16px] space-y-2 text-[14px] text-red-600 dark:text-red-400">
                  <div className="flex items-start gap-2.5">
                    <AlertCircle className="w-5 h-5 flex-shrink-0 mt-0.5" />
                    <span>{errorMsg}</span>
                  </div>
                  {firebaseSuspendedHint && !vaultSetupMode && activeTab === 'login' && (
                    <div className="pt-1">
                      <button
                        type="button"
                        onClick={() => openVaultRecoveryModal()}
                        className="px-3.5 py-2 rounded-[12px] bg-[#ea580c] text-white text-[13px] font-bold inline-flex items-center gap-1.5 shadow-sm"
                      >
                        <KeyRound className="w-4 h-4" />
                        <span>Activer mon accès direct / Récupérer mes tickets</span>
                      </button>
                    </div>
                  )}
                  {pendingConfirmationEmail && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={handleVerifyNowAndLogin}
                        disabled={isCheckingVerif}
                        className="px-3 py-1.5 rounded-[10px] bg-[#ea580c] text-white text-[12px] font-bold flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{isCheckingVerif ? 'Vérification...' : "J'ai cliqué · Me connecter"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleResendConfirmation}
                        disabled={isResending}
                        className="inline-flex items-center gap-1.5 text-[13px] font-bold underline underline-offset-2 disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isResending ? 'animate-spin' : ''}`} />
                        <span>{isResending ? 'Envoi...' : "Renvoyer l'e-mail"}</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {successNotice && (
                <div className="p-3.5 bg-emerald-500/10 border border-emerald-500/30 rounded-[16px] space-y-2.5 text-[14px] text-emerald-700 dark:text-emerald-400">
                  <div className="flex items-start gap-2.5">
                    <CheckCircle2 className="w-5 h-5 flex-shrink-0 mt-0.5" />
                    <span>{successNotice}</span>
                  </div>
                  {pendingConfirmationEmail && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={handleVerifyNowAndLogin}
                        disabled={isCheckingVerif}
                        className="px-3 py-1.5 rounded-[10px] bg-emerald-600 text-white text-[12px] font-bold flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{isCheckingVerif ? 'Vérification...' : "J'ai vérifié · Me connecter"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleResendConfirmation}
                        disabled={isResending}
                        className="px-3 py-1.5 rounded-[10px] border border-emerald-600/30 text-[12px] font-bold flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isResending ? 'animate-spin' : ''}`} />
                        <span>{isResending ? 'Envoi...' : "Renvoyer l'e-mail"}</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* MODE ACTIVATION / RÉCUPÉRATION DIRECTE PROGRAMAS */}
              {activeTab === 'login' && vaultSetupMode && (
                <div className="p-4 rounded-[20px] bg-[var(--ios-bg)] border border-[#ea580c]/40 space-y-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h2 className="text-[16px] font-extrabold text-[var(--ios-fg)]">
                        Activer votre accès direct Programas
                      </h2>
                      <p className="text-[12.5px] text-[var(--ios-fg-secondary)] mt-0.5">
                        Pour les comptes Google ou en cas d’oubli de mot de passe — retrouvez vos tickets immédiatement.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setVaultSetupMode(false);
                        setErrorMsg(null);
                      }}
                      className="text-[12px] font-bold text-[var(--ios-fg-secondary)] hover:text-[var(--ios-fg)] px-2 py-1"
                    >
                      Retour
                    </button>
                  </div>

                  {!vaultSetupAccount ? (
                    <form onSubmit={handleVaultRecoveryLookup} className="space-y-3">
                      <div>
                        <label className="block text-[13px] font-semibold mb-1">
                          E-mail ou Matricule du compte
                        </label>
                        <input
                          type="text"
                          value={vaultSetupIdentifier}
                          onChange={(e) => setVaultSetupIdentifier(e.target.value)}
                          placeholder="Ex : etudiant@gmail.com ou 55555555"
                          className="w-full min-h-[48px] px-3.5 bg-[var(--ios-surface)] border border-[var(--ios-border)] rounded-[14px] text-[15px] focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                          required
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={isLookingUpVault}
                        className="ios-btn-spring w-full min-h-[48px] bg-[#ea580c] text-white font-bold text-[15px] rounded-[14px] disabled:opacity-50"
                      >
                        {isLookingUpVault ? 'Recherche...' : 'Retrouver mon compte'}
                      </button>
                    </form>
                  ) : (
                    <form onSubmit={handleVaultRecoverySubmit} className="space-y-3">
                      <div className="p-3 rounded-[14px] bg-[var(--ios-surface)] border border-[var(--ios-border)] text-[13px] space-y-1">
                        <div className="font-bold text-[var(--ios-fg)]">
                          Titulaire : {vaultSetupAccount.maskedName}
                        </div>
                        <div className="text-[var(--ios-fg-secondary)]">
                          Matricule : <span className="font-mono">{vaultSetupAccount.matricule}</span> · {vaultSetupAccount.campus}
                        </div>
                        {vaultSetupAccount.hasPhone && vaultSetupAccount.maskedPhone && (
                          <div className="text-[var(--ios-fg-secondary)]">
                            Téléphone enregistré : <span className="font-mono">{vaultSetupAccount.maskedPhone}</span>
                          </div>
                        )}
                      </div>

                      {vaultSetupAccount.hasPhone ? (
                        <div>
                          <label className="block text-[13px] font-semibold mb-1">
                            Confirmez votre téléphone (ou nom complet)
                          </label>
                          <input
                            type="text"
                            value={vaultSetupPhone}
                            onChange={(e) => setVaultSetupPhone(e.target.value)}
                            placeholder="Numéro Wave / téléphone enregistré"
                            className="w-full min-h-[48px] px-3.5 bg-[var(--ios-surface)] border border-[var(--ios-border)] rounded-[14px] text-[15px] focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                          />
                        </div>
                      ) : null}

                      <div>
                        <label className="block text-[13px] font-semibold mb-1">
                          {vaultSetupAccount.hasPhone ? 'Ou confirmez votre nom complet' : 'Confirmez votre nom complet *'}
                        </label>
                        <input
                          type="text"
                          value={vaultSetupName}
                          onChange={(e) => setVaultSetupName(e.target.value)}
                          placeholder="Nom et prénom(s) du compte"
                          className="w-full min-h-[48px] px-3.5 bg-[var(--ios-surface)] border border-[var(--ios-border)] rounded-[14px] text-[15px] focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                        />
                      </div>

                      <div>
                        <label className="block text-[13px] font-semibold mb-1">
                          Définir votre mot de passe Programas (6+ caractères) *
                        </label>
                        <input
                          type={showPass ? 'text' : 'password'}
                          minLength={6}
                          value={vaultSetupPassword}
                          onChange={(e) => setVaultSetupPassword(e.target.value)}
                          placeholder="Au moins 6 caractères"
                          className="w-full min-h-[48px] px-3.5 bg-[var(--ios-surface)] border border-[var(--ios-border)] rounded-[14px] text-[15px] focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                          required
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={isResettingVault}
                        className="ios-btn-spring w-full min-h-[50px] bg-[#ea580c] text-white font-bold text-[15px] rounded-[14px] disabled:opacity-50"
                      >
                        {isResettingVault ? 'Activation...' : 'Activer et me connecter'}
                      </button>
                    </form>
                  )}
                </div>
              )}

              {/* TAB 1: CONNEXION ÉTUDIANT */}
              {activeTab === 'login' && !vaultSetupMode && (
                <form onSubmit={handleStudentLogin} className="space-y-4">
                  {authMethod === 'email' ? (
                    <div>
                      <label className="block text-[14px] font-semibold text-[var(--ios-fg)] mb-1.5">
                        Adresse e-mail
                      </label>
                      <div className="relative">
                        <Mail className="w-5 h-5 text-[#ea580c] absolute left-4 top-4" />
                        <input
                          type="email"
                          name="email"
                          autoComplete="email"
                          value={loginEmail}
                          onChange={(e) => setLoginEmail(e.target.value)}
                          placeholder="etudiant@exemple.com"
                          className="w-full min-h-[54px] pl-11 pr-4 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[18px] text-[16px] text-[var(--ios-fg)] focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                          required
                        />
                      </div>
                    </div>
                  ) : (
                    <div>
                      <label className="block text-[14px] font-semibold text-[var(--ios-fg)] mb-1.5">
                        Numéro de matricule
                      </label>
                      <div className="relative">
                        <GraduationCap className="w-5 h-5 text-[#ea580c] absolute left-4 top-4" />
                        <input
                          type="text"
                          name="username"
                          autoComplete="username"
                          value={loginMatricule}
                          onChange={(e) => setLoginMatricule(e.target.value.toUpperCase())}
                          placeholder="Ex : 01601834"
                          className="w-full min-h-[54px] pl-11 pr-4 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[18px] text-[16px] font-mono uppercase tracking-wider text-[var(--ios-fg)] focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                          required
                        />
                      </div>
                    </div>
                  )}

                  <div>
                    <label className="block text-[14px] font-semibold text-[var(--ios-fg)] mb-1.5">
                      Mot de passe
                    </label>
                    <div className="relative">
                      <Lock className="w-5 h-5 text-[#ea580c] absolute left-4 top-4" />
                      <input
                        type={showPass ? 'text' : 'password'}
                        name="password"
                        autoComplete="current-password"
                        value={loginPassword}
                        onChange={(e) => setLoginPassword(e.target.value)}
                        placeholder="Votre mot de passe"
                        className="w-full min-h-[54px] pl-11 pr-12 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[18px] text-[16px] text-[var(--ios-fg)] focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                        required
                      />
                      <button
                        type="button"
                        onClick={() => setShowPass(!showPass)}
                        aria-label={showPass ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
                        className="absolute right-3 top-2.5 w-10 h-10 flex items-center justify-center text-[var(--ios-fg-secondary)]"
                      >
                        {showPass ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                      </button>
                    </div>

                    <div className="flex items-center justify-between pt-3 gap-2">
                      <label className="flex items-center gap-2 text-[14px] text-[var(--ios-fg)] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={rememberMe}
                          onChange={(e) => setRememberMe(e.target.checked)}
                          className="w-5 h-5 rounded accent-[#ea580c] cursor-pointer"
                        />
                        <span>Se souvenir</span>
                      </label>
                      {authMethod === 'email' ? (
                        <button
                          type="button"
                          onClick={handleForgotPassword}
                          className="text-[13px] font-semibold text-[#ea580c] hover:underline text-right"
                        >
                          Mot de passe oublié ?
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => openVaultRecoveryModal()}
                          className="text-[13px] font-semibold text-[#ea580c] hover:underline text-right"
                        >
                          Activer / Mot de passe oublié ?
                        </button>
                      )}
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={isLoading || isGoogleLoading}
                    data-loading={isLoading ? 'true' : undefined}
                    className="ios-btn-spring w-full min-h-[56px] bg-[#ea580c] hover:bg-[#d94d07] text-white font-bold text-[17px] rounded-[20px] shadow-md flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    <span>{isLoading ? 'Connexion...' : 'Se connecter'}</span>
                    <ArrowRight className="w-5 h-5" />
                  </button>
                </form>
              )}

              {/* TAB 2: INSCRIPTION ÉTUDIANT (100% FIREBASE) */}
              {activeTab === 'register' && (
                <form onSubmit={handleStudentRegister} className="space-y-3.5">
                  <div>
                    <label className="block text-[14px] font-semibold mb-1.5">
                      Adresse e-mail *
                    </label>
                    <div className="relative">
                      <Mail className="w-5 h-5 text-[#ea580c] absolute left-4 top-4" />
                      <input
                        type="email"
                        autoComplete="email"
                        value={regEmail}
                        onChange={(e) => setRegEmail(e.target.value)}
                        placeholder="etudiant@exemple.com"
                        className="w-full min-h-[54px] pl-11 pr-4 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[18px] text-[16px] focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                        required
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[14px] font-semibold mb-1.5">
                      Nom et prénom(s) *
                    </label>
                    <input
                      type="text"
                      value={regName}
                      onChange={(e) => setRegName(e.target.value)}
                      placeholder="Ex : Koffi Kouamé Emmanuel"
                      className="w-full min-h-[54px] px-4 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[18px] text-[16px] focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-[14px] font-semibold mb-1.5">
                      Numéro de matricule *
                    </label>
                    <input
                      type="text"
                      value={regMatricule}
                      onChange={(e) => setRegMatricule(e.target.value.toUpperCase())}
                      placeholder="Ex : C10525200814 ou UPGC-2026-1102"
                      className="w-full min-h-[54px] px-4 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[18px] text-[15px] font-mono uppercase tracking-wider focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                      required
                    />
                  </div>

                  <div>
                    <label className="block text-[14px] font-semibold mb-1.5">
                      Téléphone (Wave / Mobile Money) *
                    </label>
                    <input
                      type="tel"
                      value={regPhone}
                      onChange={(e) => setRegPhone(e.target.value)}
                      placeholder="Ex : 0700000000"
                      className="w-full min-h-[54px] px-4 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[18px] text-[16px] focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                      required
                    />
                  </div>

                  <div>
                    <label className="block text-[14px] font-semibold mb-1.5">
                      UFR / Faculté
                    </label>
                    <select
                      value={regUfr}
                      onChange={(e) => setRegUfr(e.target.value)}
                      className="w-full min-h-[54px] px-4 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[18px] text-[16px] focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                    >
                      <option value="UFR Sciences Sociales">UFR Sciences Sociales</option>
                      <option value="UFR Sciences Biologiques">UFR Sciences Biologiques</option>
                      <option value="UFR Lettres et Arts">UFR Lettres et Arts</option>
                      <option value="Institut Agro-Pastorale">Institut Agro-Pastorale</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[14px] font-semibold mb-1.5">
                      Créer un mot de passe *
                    </label>
                    <div className="relative">
                      <input
                        type={showPass ? 'text' : 'password'}
                        autoComplete="new-password"
                        minLength={6}
                        value={regPassword}
                        onChange={(e) => setRegPassword(e.target.value)}
                        placeholder="Au moins 6 caractères"
                        className="w-full min-h-[54px] pl-4 pr-12 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[18px] text-[16px] focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                        required
                      />
                      <button
                        type="button"
                        onClick={() => setShowPass(!showPass)}
                        aria-label={showPass ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
                        className="absolute right-3 top-2.5 w-10 h-10 flex items-center justify-center text-[var(--ios-fg-secondary)]"
                      >
                        {showPass ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={isLoading || isGoogleLoading}
                    data-loading={isLoading ? 'true' : undefined}
                    className="ios-btn-spring w-full min-h-[56px] bg-[#ea580c] hover:bg-[#d94d07] text-white font-bold text-[17px] rounded-[20px] shadow-md flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    <span>
                      {isLoading ? 'Création...' : 'Créer mon compte étudiant'}
                    </span>
                    <ArrowRight className="w-5 h-5" />
                  </button>
                </form>
              )}

              {/* TAB 3: ADMIN */}
              {activeTab === 'admin' && (
                <div className="space-y-4">
                  <button
                    type="button"
                    disabled={isGoogleLoading || isLoading}
                    onClick={() => {
                      triggerHaptic('light');
                      handleGoogleLogin(true);
                    }}
                    className="ios-btn-spring w-full min-h-[56px] px-4 rounded-[20px] bg-white dark:bg-[#1c1c1e] text-[#1d1d1f] dark:text-white border border-[var(--ios-border)] shadow-sm font-bold text-[16px] flex items-center justify-center gap-3 disabled:opacity-50"
                  >
                    <GoogleBadgeIcon />
                    <span>
                      {isGoogleLoading ? 'Connexion...' : 'Connexion Admin Google'}
                    </span>
                  </button>

                  <div className="flex items-center gap-3 text-[12px] text-[var(--ios-fg-secondary)]">
                    <span className="h-px flex-1 bg-[var(--ios-border)]" />
                    <span>ou accès guichet local</span>
                    <span className="h-px flex-1 bg-[var(--ios-border)]" />
                  </div>

                  <form onSubmit={handleAdminLogin} className="space-y-4">
                    <div>
                      <label className="block text-[14px] font-semibold mb-1.5">
                        Identifiant administrateur
                      </label>
                      <div className="relative">
                        <User className="w-5 h-5 text-[#ea580c] absolute left-4 top-4" />
                        <input
                          type="text"
                          value={adminUser}
                          onChange={(e) => setAdminUser(e.target.value)}
                          placeholder="Identifiant"
                          className="w-full min-h-[54px] pl-11 pr-4 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[18px] text-[16px] font-mono focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                          required
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[14px] font-semibold mb-1.5">
                        Mot de passe administrateur
                      </label>
                      <div className="relative">
                        <KeyRound className="w-5 h-5 text-[#ea580c] absolute left-4 top-4" />
                        <input
                          type={showPass ? 'text' : 'password'}
                          value={adminPass}
                          onChange={(e) => setAdminPass(e.target.value)}
                          placeholder="••••••••"
                          className="w-full min-h-[54px] pl-11 pr-12 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[18px] text-[16px] font-mono focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                          required
                        />
                        <button
                          type="button"
                          onClick={() => setShowPass(!showPass)}
                          aria-label={showPass ? 'Masquer' : 'Afficher'}
                          className="absolute right-3 top-2.5 w-10 h-10 flex items-center justify-center text-[var(--ios-fg-secondary)]"
                        >
                          {showPass ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                        </button>
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={isLoading || isGoogleLoading}
                      data-loading={isLoading ? 'true' : undefined}
                      className="ios-btn-spring w-full min-h-[56px] bg-[#1d1d1f] dark:bg-white text-white dark:text-[#1d1d1f] font-bold text-[17px] rounded-[20px] shadow-md flex items-center justify-center gap-2 disabled:opacity-50"
                    >
                      <span>{isLoading ? 'Connexion...' : 'Connexion administration'}</span>
                      <ShieldCheck className="w-5 h-5" />
                    </button>
                  </form>
                </div>
              )}

              {onGuestAccess && (
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    onGuestAccess();
                  }}
                  className="ios-btn-spring w-full min-h-[48px] px-4 rounded-[16px] bg-[var(--ios-bg)] border border-[var(--ios-border)] text-[14px] font-semibold text-[var(--ios-fg)]"
                >
                  Consulter le menu sans connexion
                </button>
              )}
            </motion.div>
          </main>

          <footer className="text-center px-5 py-3 text-[12px] text-[var(--ios-fg-secondary)] space-y-1">
            <div>UPGC Korhogo · Centre Régional des Œuvres Universitaires</div>
            <div className="flex items-center justify-center gap-3">
              <a href="/privacy" className="underline hover:text-[#ea580c]">
                Règles de confidentialité
              </a>
              <span>·</span>
              <a href="/terms" className="underline hover:text-[#ea580c]">
                Conditions d'utilisation
              </a>
            </div>
          </footer>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
