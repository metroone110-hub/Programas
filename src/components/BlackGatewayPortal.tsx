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
  RefreshCw,
  Fingerprint,
  Camera,
  Loader2,
  CreditCard
} from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  loginStudentWithMatricule,
  registerStudentWithEmail,
  loginStudentWithEmail,
  loginWithGoogleFirebase,
  sendStudentEmailOtp,
  verifyStudentEmailOtp,
  hydrateOrCreateProfileForFirebaseUser,
  syncStudentTicketsWithFirestore,
  loginAdminDirect,
  logoutUser,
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
import { isPasskeySupported, loginAdminWithPasskey } from '../services/passkeyAuth';
import {
  clearPendingPassvoice2fa,
  consumePendingPassvoice2fa,
  PendingPassvoice2faState,
} from '../services/passvoiceAuth';
import { PassvoiceAdmin2faStep } from './PassvoiceAdmin2faStep';
import { CloudflareTurnstileWidget } from './CloudflareTurnstileWidget';
import { scanStudentCardWithGemini, matchOfficialUpgcUfr } from '../utils/studentCardOcr';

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
  const [pendingPassvoice2fa, setPendingPassvoice2fa] = useState<PendingPassvoice2faState | null>(null);
  const [authMethod, setAuthMethod] = useState<'email' | 'matricule'>('email');

  const [loginMatricule, setLoginMatricule] = useState('');
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  useEffect(() => {
    const clearCreds = () => {
      setLoginMatricule('');
      setLoginEmail('');
      setLoginPassword('');
      setAdminUser('');
      setAdminPass('');
      try {
        localStorage.removeItem('crou_remembered_matricule');
        localStorage.removeItem('crou_remembered_email');
        localStorage.removeItem('crou_remembered_password');
      } catch {}
    };
    window.addEventListener('crou:clear-remembered-creds', clearCreds);
    return () => window.removeEventListener('crou:clear-remembered-creds', clearCreds);
  }, []);

  useEffect(() => {
    const checkPendingOtpNotice = () => {
      try {
        const notice = sessionStorage.getItem('programas_open_otp_notice');
        if (notice) {
          sessionStorage.removeItem('programas_open_otp_notice');
          setActiveTab('login');
          setAuthMethod('email');
          setVaultSetupMode(false);
          setOfferEmailOtpFallback(false);
          setEmailOtpMode(true);
          setEmailOtpStep('request');
          setErrorMsg(notice);
          return true;
        }
      } catch {}
      return false;
    };

    if (isOpen) {
      setLoginMatricule('');
      setLoginEmail('');
      setLoginPassword('');
      setAdminUser('');
      setAdminPass('');
      setOfferEmailOtpFallback(false);
      setEmailOtpStep('request');
      setEmailOtpCode('');
      setEmailOtpProofToken('');
      setTurnstileToken(null);
      setTurnstileResetSignal((s) => s + 1);
      if (!checkPendingOtpNotice()) {
        setEmailOtpMode(false);
      }
      const pendingPv = consumePendingPassvoice2fa();
      if (pendingPv) {
        setActiveTab('admin');
        setPendingPassvoice2fa(pendingPv);
      }
      try {
        localStorage.removeItem('crou_remembered_matricule');
        localStorage.removeItem('crou_remembered_email');
        localStorage.removeItem('crou_remembered_password');
      } catch {}
    }

    const onOpenOtpEvent = (ev: Event) => {
      const msg = (ev as CustomEvent<{ message?: string }>).detail?.message;
      try {
        sessionStorage.removeItem('programas_open_otp_notice');
      } catch {}
      setActiveTab('login');
      setAuthMethod('email');
      setVaultSetupMode(false);
      setOfferEmailOtpFallback(false);
      setEmailOtpMode(true);
      setEmailOtpStep('request');
      if (msg) setErrorMsg(msg);
      setTurnstileToken(null);
      setTurnstileResetSignal((s) => s + 1);
    };
    const onPassvoice2faEvent = () => {
      const pendingPv = consumePendingPassvoice2fa();
      if (pendingPv) {
        setActiveTab('admin');
        setErrorMsg(null);
        setSuccessNotice(null);
        setPendingPassvoice2fa(pendingPv);
      }
    };
    window.addEventListener('programas:open-email-otp', onOpenOtpEvent);
    window.addEventListener('programas:passvoice-2fa-required', onPassvoice2faEvent);
    return () => {
      window.removeEventListener('programas:open-email-otp', onOpenOtpEvent);
      window.removeEventListener('programas:passvoice-2fa-required', onPassvoice2faEvent);
    };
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
  const [isPasskeyLoading, setIsPasskeyLoading] = useState(false);
  const passkeySupported = isPasskeySupported();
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
  const [vaultSetupOtp, setVaultSetupOtp] = useState<string>('');
  const [isLookingUpVault, setIsLookingUpVault] = useState<boolean>(false);
  const [isResettingVault, setIsResettingVault] = useState<boolean>(false);
  const [firebaseSuspendedHint, setFirebaseSuspendedHint] = useState<boolean>(false);
  const [offerEmailOtpFallback, setOfferEmailOtpFallback] = useState<boolean>(false);
  const [emailOtpMode, setEmailOtpMode] = useState<boolean>(false);
  const [emailOtpStep, setEmailOtpStep] = useState<'request' | 'verify' | 'profile'>('request');
  const [emailOtpAddress, setEmailOtpAddress] = useState<string>('');
  const [emailOtpMasked, setEmailOtpMasked] = useState<string>('');
  const [emailOtpCode, setEmailOtpCode] = useState<string>('');
  const [emailOtpProofToken, setEmailOtpProofToken] = useState<string>('');
  const [emailOtpName, setEmailOtpName] = useState<string>('');
  const [emailOtpMatricule, setEmailOtpMatricule] = useState<string>('');
  const [emailOtpPhone, setEmailOtpPhone] = useState<string>('');
  const [emailOtpUfr, setEmailOtpUfr] = useState<string>('UFR Sciences Sociales');
  const [isSendingEmailOtp, setIsSendingEmailOtp] = useState<boolean>(false);
  const [isVerifyingEmailOtp, setIsVerifyingEmailOtp] = useState<boolean>(false);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetSignal, setTurnstileResetSignal] = useState<number>(0);
  const [isScanningCard, setIsScanningCard] = useState<boolean>(false);
  const [cardOcrResult, setCardOcrResult] = useState<{
    ok: boolean;
    message: string;
    academicYear?: string;
  } | null>(null);
  const cardInputRef = React.useRef<HTMLInputElement | null>(null);
  const cardTargetRef = React.useRef<'register' | 'otp'>('register');

  const triggerCardScan = (target: 'register' | 'otp') => {
    cardTargetRef.current = target;
    setCardOcrResult(null);
    cardInputRef.current?.click();
  };

  const handleStudentCardSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || isScanningCard) return;

    setIsScanningCard(true);
    setErrorMsg(null);
    setCardOcrResult(null);
    try {
      const res = await scanStudentCardWithGemini(file);
      if (res.error && !res.detected) {
        triggerHaptic('error');
        setCardOcrResult({ ok: false, message: res.error });
        return;
      }

      if (!res.isStudentCard || (!res.matricule && !res.fullName)) {
        triggerHaptic('error');
        setCardOcrResult({
          ok: false,
          message:
            res.reason ||
            "Carte d'étudiant UPGC non reconnue sur cette photo. Prenez une photo bien éclairée et nette.",
        });
        return;
      }

      const matchedUfr = matchOfficialUpgcUfr(res.ufrOrCampus);
      if (cardTargetRef.current === 'otp') {
        if (res.fullName) setEmailOtpName(res.fullName);
        if (res.matricule) setEmailOtpMatricule(res.matricule);
        if (matchedUfr) setEmailOtpUfr(matchedUfr);
      } else {
        if (res.fullName) setRegName(res.fullName);
        if (res.matricule) setRegMatricule(res.matricule);
        if (matchedUfr) setRegUfr(matchedUfr);
      }

      triggerHaptic('success');
      setCardOcrResult({
        ok: true,
        message: res.isUpgcCard
          ? `Carte UPGC vérifiée${res.matricule ? ` (${res.matricule})` : ''} — champs pré-remplis.`
          : `Carte étudiant lue${res.matricule ? ` (${res.matricule})` : ''} — vérifiez vos champs.`,
        academicYear: res.academicYear || undefined,
      });
    } finally {
      setIsScanningCard(false);
    }
  };

  const resetTurnstile = () => {
    setTurnstileToken(null);
    setTurnstileResetSignal((s) => s + 1);
  };

  const resolveTurnstileToken = () =>
    turnstileToken ||
    (typeof window !== 'undefined' ? window.turnstile?.getResponse?.() || null : null);

  const handleTurnstileTokenChange = (tok: string | null) => {
    setTurnstileToken(tok);
    if (tok && errorMsg && /turnstile|vérification de sécurité/i.test(errorMsg)) {
      setErrorMsg(null);
    }
  };

  const openVaultRecoveryModal = (prefillId?: string, preloadedHint?: RecoveryAccountInfo, prefillPass?: string) => {
    const cleanId = (prefillId || (authMethod === 'email' ? loginEmail : loginMatricule) || '').trim();
    setVaultSetupMode(true);
    setVaultSetupIdentifier(cleanId);
    setVaultSetupAccount(preloadedHint || null);
    setVaultSetupPhone('');
    setVaultSetupName('');
    setVaultSetupPassword(prefillPass || loginPassword || '');
    setVaultSetupOtp('');
    setErrorMsg(null);
    resetTurnstile();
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
    const resolvedTok = resolveTurnstileToken();
    if (!resolvedTok) {
      triggerHaptic('error');
      setErrorMsg('Veuillez valider la vérification de sécurité Turnstile avant de continuer.');
      return;
    }
    setIsLookingUpVault(true);
    try {
      const res = await lookupStudentForRecovery(cleanId, resolvedTok);
      if (res.success && res.account) {
        triggerHaptic('success');
        setVaultSetupAccount(res.account);
        resetTurnstile();
      } else {
        triggerHaptic('error');
        setErrorMsg(res.message || 'Aucun compte trouvé avec cet identifiant.');
        resetTurnstile();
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
    const needsOtp = Boolean(vaultSetupAccount?.requiresEmailOtp);
    if (needsOtp) {
      if (vaultSetupOtp.replace(/\D/g, '').length !== 6) {
        setErrorMsg('Saisissez le code OTP à 6 chiffres reçu par e-mail.');
        return;
      }
    } else if (!vaultSetupPhone.trim() && !vaultSetupName.trim()) {
      setErrorMsg('Confirmez votre nom complet ou votre numéro de téléphone enregistré.');
      return;
    }
    const resolvedTok = resolveTurnstileToken();
    if (!resolvedTok) {
      triggerHaptic('error');
      setErrorMsg('Veuillez valider la vérification de sécurité Turnstile avant de continuer.');
      return;
    }
    setIsResettingVault(true);
    try {
      const res = await verifyAndResetStudentPassword({
        matricule: vaultSetupIdentifier.trim(),
        phoneInput: vaultSetupPhone.trim() || undefined,
        nameInput: vaultSetupName.trim() || undefined,
        otpCode: needsOtp ? vaultSetupOtp.replace(/\D/g, '') : undefined,
        newPass: vaultSetupPassword.trim(),
        turnstileToken: resolvedTok
      });
      if (res.success && res.user) {
        triggerHaptic('success');
        setVaultSetupMode(false);
        resetTurnstile();
        onSuccess(res.user);
      } else {
        triggerHaptic('error');
        setErrorMsg(res.message || 'Vérification échouée. Vérifiez votre nom complet ou numéro de téléphone.');
        resetTurnstile();
      }
    } finally {
      setIsResettingVault(false);
    }
  };

  const openEmailOtpLogin = (prefillEmail?: string) => {
    const clean = (prefillEmail || loginEmail || '').trim().toLowerCase();
    setActiveTab('login');
    setAuthMethod('email');
    setVaultSetupMode(false);
    setOfferEmailOtpFallback(false);
    setEmailOtpMode(true);
    setEmailOtpStep('request');
    setEmailOtpAddress(clean);
    setEmailOtpMasked('');
    setEmailOtpCode('');
    setEmailOtpProofToken('');
    setEmailOtpName('');
    setEmailOtpMatricule('');
    setEmailOtpPhone('');
    setErrorMsg(null);
    setSuccessNotice(null);
    resetTurnstile();
  };

  const handleSendEmailOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setErrorMsg(null);
    setSuccessNotice(null);
    const cleanEmail = emailOtpAddress.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMsg('Veuillez saisir une adresse Gmail ou e-mail valide.');
      return;
    }

    const resolvedTok = resolveTurnstileToken();
    if (!resolvedTok && emailOtpStep === 'request') {
      triggerHaptic('error');
      setErrorMsg('Veuillez valider la vérification de sécurité Turnstile avant de recevoir le code.');
      return;
    }

    setIsSendingEmailOtp(true);
    try {
      const res = await sendStudentEmailOtp(cleanEmail, resolvedTok || undefined);
      if (res.success) {
        triggerHaptic('success');
        setEmailOtpAddress(cleanEmail);
        setEmailOtpMasked(res.maskedEmail || cleanEmail);
        setEmailOtpStep('verify');
        setEmailOtpCode('');
        setSuccessNotice(
          res.message || `Un code de connexion à 6 chiffres vient d'être envoyé à ${res.maskedEmail || cleanEmail} (pensez aux spams).`
        );
        resetTurnstile();
      } else {
        triggerHaptic('error');
        setErrorMsg(res.error || "Impossible d'envoyer le code par e-mail.");
        resetTurnstile();
      }
    } finally {
      setIsSendingEmailOtp(false);
    }
  };

  const handleVerifyEmailOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessNotice(null);
    const cleanCode = emailOtpCode.replace(/\D/g, '').trim();
    if (cleanCode.length !== 6) {
      setErrorMsg('Saisissez le code à 6 chiffres reçu dans votre boîte mail.');
      return;
    }
    setIsVerifyingEmailOtp(true);
    try {
      const res = await verifyStudentEmailOtp({
        email: emailOtpAddress,
        otpCode: cleanCode
      });
      if (res.success && res.needsProfileCompletion && res.otpProofToken) {
        triggerHaptic('success');
        setEmailOtpProofToken(res.otpProofToken);
        setEmailOtpStep('profile');
        setSuccessNotice('Adresse e-mail vérifiée ! Renseignez votre matricule pour activer votre pass CROU.');
        return;
      }
      if (res.success && res.user) {
        triggerHaptic('success');
        setEmailOtpMode(false);
        onSuccess(res.user);
        return;
      }
      triggerHaptic('error');
      setErrorMsg(res.error || 'Code incorrect ou expiré.');
    } finally {
      setIsVerifyingEmailOtp(false);
    }
  };

  const handleCompleteEmailOtpProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessNotice(null);
    if (emailOtpName.trim().length < 2) {
      setErrorMsg('Veuillez renseigner votre nom complet.');
      return;
    }
    if (emailOtpMatricule.trim().length < 4) {
      setErrorMsg('Veuillez saisir votre numéro de matricule (4 caractères min).');
      return;
    }
    setIsVerifyingEmailOtp(true);
    try {
      const res = await verifyStudentEmailOtp({
        email: emailOtpAddress,
        otpProofToken: emailOtpProofToken,
        name: emailOtpName.trim(),
        matricule: emailOtpMatricule.trim().toUpperCase(),
        phone: emailOtpPhone.trim() || undefined,
        campus: `UPGC Korhogo - ${emailOtpUfr}`
      });
      if (res.success && res.user) {
        triggerHaptic('success');
        setEmailOtpMode(false);
        onSuccess(res.user);
        return;
      }
      triggerHaptic('error');
      setErrorMsg(res.error || 'Impossible de finaliser le compte étudiant.');
    } finally {
      setIsVerifyingEmailOtp(false);
    }
  };

  const handleGoogleLogin = async (requireAdmin: boolean = false) => {
    setErrorMsg(null);
    setSuccessNotice(null);
    setPendingConfirmationEmail(null);
    setOfferEmailOtpFallback(false);
    setIsGoogleLoading(true);
    let redirecting = false;
    try {
      const res = await loginWithGoogleFirebase({ requireAdmin });
      if (res.redirectStarted) {
        redirecting = true;
        setSuccessNotice('Redirection sécurisée vers Google en cours...');
        window.setTimeout(() => {
          setIsGoogleLoading(false);
        }, 6000);
        return;
      }
      if (res.requiresPassvoice2fa && res.pending2faToken) {
        triggerHaptic('light');
        setActiveTab('admin');
        setPendingPassvoice2fa({
          pending2faToken: res.pending2faToken,
          externalUserId: res.externalUserId || 'crouk_admin',
          authMethod: 'google',
          userPreview: res.userPreview,
        });
      } else if (res.success && res.user) {
        triggerHaptic('success');
        onSuccess(res.user);
      } else {
        triggerHaptic('error');
        if (res.isProjectSuspended) {
          setFirebaseSuspendedHint(true);
        }
        if (res.autoOpenEmailOtp && !requireAdmin) {
          openEmailOtpLogin();
          setErrorMsg(
            res.error ||
              "iPhone / Safari a bloqué la session Google entre domaines. Saisissez votre Gmail ci-dessous pour recevoir un code à 6 chiffres instantané."
          );
          return;
        }
        if (res.shouldOfferEmailOtp) {
          setOfferEmailOtpFallback(true);
        }
        setErrorMsg(res.error || 'Échec de la connexion avec Google.');
      }
    } catch (err: any) {
      triggerHaptic('error');
      setOfferEmailOtpFallback(true);
      setErrorMsg(err?.message || 'Erreur lors de la connexion Google.');
    } finally {
      if (!redirecting) {
        setIsGoogleLoading(false);
      }
    }
  };

  const handleStudentLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessNotice(null);
    setPendingConfirmationEmail(null);

    const resolvedTok = resolveTurnstileToken();
    if (!resolvedTok) {
      triggerHaptic('error');
      setErrorMsg('Veuillez valider la vérification de sécurité Turnstile avant de vous connecter.');
      return;
    }

    setIsLoading(true);

    try {
      if (authMethod === 'email') {
        const res = await loginStudentWithEmail(loginEmail, loginPassword, resolvedTok);
        if (res.success && res.user) {
          triggerHaptic('success');
          resetTurnstile();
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
            openVaultRecoveryModal(loginEmail.trim().toLowerCase(), undefined, loginPassword);
            setSuccessNotice('Compte retrouvé ! Validez la sécurité ci-dessous et cliquez sur « Retrouver mon compte » pour activer votre accès direct.');
            return;
          }
          setErrorMsg(res.error || 'E-mail ou mot de passe incorrect.');
          resetTurnstile();
        }
        return;
      }

      const res = await loginStudentWithMatricule(loginMatricule, loginPassword, resolvedTok);
      if (res.success && res.user) {
        triggerHaptic('success');
        resetTurnstile();
        onSuccess(res.user);
      } else {
        triggerHaptic('error');
        if (res.needsVaultPasswordSetup) {
          openVaultRecoveryModal(loginMatricule.trim().toUpperCase(), undefined, loginPassword);
          setSuccessNotice('Compte retrouvé ! Validez la sécurité ci-dessous et cliquez sur « Retrouver mon compte » pour activer votre accès direct.');
          return;
        }
        setErrorMsg(res.error || 'Matricule ou mot de passe incorrect.');
        resetTurnstile();
      }
    } catch (err: any) {
      triggerHaptic('error');
      setErrorMsg(err.message || 'Erreur lors de la connexion.');
      resetTurnstile();
    } finally {
      setIsLoading(false);
    }
  };

  const handleStudentRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessNotice(null);
    setPendingConfirmationEmail(null);

    const resolvedTok = resolveTurnstileToken();
    if (!resolvedTok) {
      triggerHaptic('error');
      setErrorMsg('Veuillez valider la vérification de sécurité Turnstile avant de créer votre compte.');
      return;
    }

    setIsLoading(true);

    try {
      const res = await registerStudentWithEmail({
        email: regEmail,
        password: regPassword,
        name: regName,
        matricule: regMatricule,
        ufr: regUfr,
        phone: regPhone.trim() || undefined,
        turnstileToken: resolvedTok
      });
      if (res.success) {
        triggerHaptic('success');
        resetTurnstile();

        if (res.needsEmailConfirmation || !res.user) {
          const targetEmail = res.email || regEmail.trim().toLowerCase();
          setPendingConfirmationEmail(targetEmail);
          setSuccessNotice(
            `Un e-mail de confirmation vient d'être envoyé à ${targetEmail}. Cliquez sur le lien reçu puis appuyez sur « J'ai vérifié · Me connecter ».`
          );
        } else {
          setSuccessNotice('Compte créé avec succès ! Votre pass repas est activé.');
          setTimeout(() => {
            onSuccess(res.user!);
          }, 700);
        }
      } else {
        triggerHaptic('error');
        setErrorMsg(res.error || "Erreur lors de l'inscription par e-mail.");
        resetTurnstile();
      }
      return;
    } catch (err: any) {
      triggerHaptic('error');
      setErrorMsg(err.message || 'Erreur réseau.');
      resetTurnstile();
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

  const handleForgotPassword = () => {
    const targetEmail = loginEmail.trim().toLowerCase();
    setErrorMsg(null);
    setSuccessNotice(null);
    openVaultRecoveryModal(
      targetEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail) ? targetEmail : undefined
    );
  };

  const handleAdminPasskeyLogin = async () => {
    setErrorMsg(null);
    setSuccessNotice(null);
    setIsPasskeyLoading(true);
    try {
      const res = await loginAdminWithPasskey();
      if (res.requiresPassvoice2fa && res.pending2faToken) {
        triggerHaptic('light');
        setPendingPassvoice2fa({
          pending2faToken: res.pending2faToken,
          externalUserId: res.externalUserId || 'crouk_admin',
          authMethod: 'passkey',
          deviceLabel: res.deviceLabel,
          userPreview: res.userPreview,
        });
      } else if (res.success && res.user) {
        triggerHaptic('success');
        onSuccess(res.user);
      } else {
        triggerHaptic('error');
        setErrorMsg(res.error || 'Authentification biométrique échouée.');
      }
    } catch (err: any) {
      triggerHaptic('error');
      setErrorMsg(err?.message || 'Erreur Face ID / Empreinte.');
    } finally {
      setIsPasskeyLoading(false);
    }
  };

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessNotice(null);

    const resolvedTok = resolveTurnstileToken();
    if (!resolvedTok) {
      triggerHaptic('error');
      setErrorMsg('Veuillez valider la vérification de sécurité Turnstile avant de vous connecter.');
      return;
    }

    setIsLoading(true);

    try {
      const res = await loginAdminDirect(adminUser, adminPass, resolvedTok);
      if (res.requiresPassvoice2fa && res.pending2faToken) {
        triggerHaptic('light');
        resetTurnstile();
        setPendingPassvoice2fa({
          pending2faToken: res.pending2faToken,
          externalUserId: res.externalUserId || 'crouk_admin',
          authMethod: 'password',
          userPreview: res.userPreview,
        });
      } else if (res.success && res.user) {
        triggerHaptic('success');
        resetTurnstile();
        onSuccess(res.user);
      } else {
        triggerHaptic('error');
        setErrorMsg(res.error || 'Identifiants administrateur invalides.');
        resetTurnstile();
      }
    } catch (err: any) {
      triggerHaptic('error');
      setErrorMsg(err.message || 'Erreur lors de la connexion.');
      resetTurnstile();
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
                        if (tab.id !== 'admin') {
                          setPendingPassvoice2fa(null);
                          clearPendingPassvoice2fa();
                        }
                        setErrorMsg(null);
                        setSuccessNotice(null);
                        setPendingConfirmationEmail(null);
                        setVaultSetupMode(false);
                        setEmailOtpMode(false);
                        setOfferEmailOtpFallback(false);
                        resetTurnstile();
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
                      {isGoogleLoading ? 'Connexion Google en cours...' : 'Continuer avec Google'}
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
                          setEmailOtpMode(false);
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
                          setEmailOtpMode(false);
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
                  {offerEmailOtpFallback && !emailOtpMode && (
                    <div className="pt-1">
                      <button
                        type="button"
                        onClick={() => openEmailOtpLogin()}
                        className="px-3.5 py-2 rounded-[12px] bg-[#ea580c] text-white text-[13px] font-bold inline-flex items-center gap-1.5 shadow-sm"
                      >
                        <Mail className="w-4 h-4" />
                        <span>Me connecter par code Gmail (OTP)</span>
                      </button>
                    </div>
                  )}
                  {firebaseSuspendedHint && !vaultSetupMode && activeTab === 'login' && (
                    <div className="pt-1">
                      <button
                        type="button"
                        onClick={() => openVaultRecoveryModal()}
                        className="px-3.5 py-2 rounded-[12px] bg-[#ea580c] text-white text-[13px] font-bold inline-flex items-center gap-1.5 shadow-sm"
                      >
                        <KeyRound className="w-4 h-4" />
                        <span>Récupérer mon compte / mes tickets</span>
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
                        Récupérez votre compte ou définissez un nouveau mot de passe — retrouvez vos tickets immédiatement.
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

                      <CloudflareTurnstileWidget
                        key="turnstile-recovery-lookup"
                        action="login"
                        verifiedHint="Vous pouvez maintenant continuer"
                        onTokenChange={handleTurnstileTokenChange}
                        resetSignal={turnstileResetSignal}
                      />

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

                      {vaultSetupAccount.requiresEmailOtp ? (
                        <div className="space-y-2.5">
                          <div className="p-3 rounded-[14px] bg-emerald-500/10 border border-emerald-500/30 text-[12.5px] text-emerald-700 dark:text-emerald-300 font-medium leading-snug">
                            Un code de sécurité à 6 chiffres vient d’être envoyé à{' '}
                            <strong className="font-mono">{vaultSetupAccount.maskedEmail || 'votre e-mail'}</strong>{' '}
                            (valable 10 min · vérifiez aussi vos spams).
                          </div>
                          <div>
                            <div className="flex items-center justify-between mb-1">
                              <label className="block text-[13px] font-semibold">
                                Code OTP reçu par e-mail *
                              </label>
                              <button
                                type="button"
                                disabled={isLookingUpVault}
                                onClick={handleVaultRecoveryLookup}
                                className="text-[12px] font-bold text-[#ea580c] hover:underline disabled:opacity-50"
                              >
                                {isLookingUpVault ? 'Envoi...' : 'Renvoyer le code'}
                              </button>
                            </div>
                            <input
                              type="text"
                              inputMode="numeric"
                              autoComplete="one-time-code"
                              maxLength={6}
                              value={vaultSetupOtp}
                              onChange={(e) => setVaultSetupOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                              placeholder="000000"
                              className="w-full min-h-[52px] px-4 bg-[var(--ios-surface)] border border-[var(--ios-border)] rounded-[14px] text-[22px] font-mono font-extrabold tracking-[0.4em] text-center focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                              required
                            />
                          </div>
                        </div>
                      ) : (
                        <>
                          {vaultSetupAccount.hasPhone ? (
                            <div>
                              <label className="block text-[13px] font-semibold mb-1">
                                Confirmez votre numéro de téléphone *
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
                              Confirmez votre nom complet *
                            </label>
                            <input
                              type="text"
                              value={vaultSetupName}
                              onChange={(e) => setVaultSetupName(e.target.value)}
                              placeholder="Nom et prénom(s) du compte"
                              className="w-full min-h-[48px] px-3.5 bg-[var(--ios-surface)] border border-[var(--ios-border)] rounded-[14px] text-[15px] focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                            />
                          </div>
                        </>
                      )}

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

                      <CloudflareTurnstileWidget
                        key="turnstile-recovery-reset"
                        action="login"
                        verifiedHint="Vous pouvez maintenant continuer"
                        onTokenChange={handleTurnstileTokenChange}
                        resetSignal={turnstileResetSignal}
                      />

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

              {/* CONNEXION RAPIDE PAR CODE GMAIL (SANS MOT DE PASSE) */}
              {activeTab === 'login' && !vaultSetupMode && authMethod === 'email' && emailOtpMode && (
                <div className="p-4 rounded-[20px] bg-[var(--ios-bg)] border border-[#ea580c]/40 space-y-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h2 className="text-[16px] font-extrabold text-[var(--ios-fg)]">
                        Connexion par code Gmail
                      </h2>
                      <p className="text-[12.5px] text-[var(--ios-fg-secondary)] mt-0.5">
                        Recevez un code à 6 chiffres dans votre boîte Gmail sans mot de passe ni pop-up.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setEmailOtpMode(false);
                        setErrorMsg(null);
                        setSuccessNotice(null);
                      }}
                      className="text-[12px] font-bold text-[var(--ios-fg-secondary)] hover:text-[var(--ios-fg)] px-2 py-1"
                    >
                      Mot de passe
                    </button>
                  </div>

                  {emailOtpStep === 'request' && (
                    <form onSubmit={handleSendEmailOtp} className="space-y-3">
                      <div>
                        <label className="block text-[13px] font-semibold mb-1">
                          Adresse Gmail ou e-mail *
                        </label>
                        <div className="relative">
                          <Mail className="w-4 h-4 text-[#ea580c] absolute left-3.5 top-3.5" />
                          <input
                            type="email"
                            value={emailOtpAddress}
                            onChange={(e) => setEmailOtpAddress(e.target.value)}
                            placeholder="votre.nom@gmail.com"
                            className="w-full min-h-[48px] pl-10 pr-3.5 bg-[var(--ios-surface)] border border-[var(--ios-border)] rounded-[14px] text-[15px] focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                            required
                          />
                        </div>
                      </div>

                      <CloudflareTurnstileWidget
                        key="turnstile-email-otp"
                        action="login"
                        verifiedHint="Vous pouvez recevoir le code"
                        onTokenChange={handleTurnstileTokenChange}
                        resetSignal={turnstileResetSignal}
                      />

                      <button
                        type="submit"
                        disabled={isSendingEmailOtp}
                        className="ios-btn-spring w-full min-h-[50px] bg-[#ea580c] text-white font-bold text-[15px] rounded-[14px] flex items-center justify-center gap-2 disabled:opacity-50"
                      >
                        <span>{isSendingEmailOtp ? 'Envoi du code...' : 'Recevoir mon code à 6 chiffres'}</span>
                        <ArrowRight className="w-4 h-4" />
                      </button>
                    </form>
                  )}

                  {emailOtpStep === 'verify' && (
                    <form onSubmit={handleVerifyEmailOtp} className="space-y-3">
                      <div className="p-3 rounded-[14px] bg-emerald-500/10 border border-emerald-500/30 text-[12.5px] text-emerald-700 dark:text-emerald-300 font-medium leading-snug">
                        Code envoyé à <strong className="font-mono">{emailOtpMasked || emailOtpAddress}</strong> (valable 10 min · vérifiez aussi vos spams).
                      </div>
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="block text-[13px] font-semibold">
                            Code à 6 chiffres *
                          </label>
                          <button
                            type="button"
                            onClick={() => {
                              setEmailOtpStep('request');
                              setErrorMsg(null);
                              setSuccessNotice(null);
                              resetTurnstile();
                            }}
                            className="text-[12px] font-bold text-[#ea580c] hover:underline"
                          >
                            Renvoyer / changer d'e-mail
                          </button>
                        </div>
                        <input
                          type="text"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          maxLength={6}
                          value={emailOtpCode}
                          onChange={(e) => setEmailOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                          placeholder="000000"
                          className="w-full min-h-[52px] px-4 bg-[var(--ios-surface)] border border-[var(--ios-border)] rounded-[14px] text-[22px] font-mono font-extrabold tracking-[0.4em] text-center focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                          required
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={isVerifyingEmailOtp}
                        className="ios-btn-spring w-full min-h-[50px] bg-[#ea580c] text-white font-bold text-[15px] rounded-[14px] flex items-center justify-center gap-2 disabled:opacity-50"
                      >
                        <span>{isVerifyingEmailOtp ? 'Vérification...' : 'Valider et me connecter'}</span>
                        <ArrowRight className="w-4 h-4" />
                      </button>
                    </form>
                  )}

                  {emailOtpStep === 'profile' && (
                    <form onSubmit={handleCompleteEmailOtpProfile} className="space-y-3">
                      <div className="p-3 rounded-[14px] bg-emerald-500/10 border border-emerald-500/30 text-[12.5px] text-emerald-700 dark:text-emerald-300 font-medium">
                        Gmail vérifié (<strong className="font-mono">{emailOtpAddress}</strong>). Complétez votre profil CROU pour finaliser :
                      </div>

                      <div className="p-3 rounded-[14px] bg-[var(--ios-bg)] border border-[var(--ios-border)] space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="text-[12.5px] font-bold block">
                              Carte d&apos;étudiant UPGC
                            </span>
                            <span className="text-[11px] text-[var(--ios-fg-secondary)] block">
                              Remplissage automatique &amp; vérification par photo
                            </span>
                          </div>
                          <button
                            type="button"
                            disabled={isScanningCard}
                            onClick={() => triggerCardScan('otp')}
                            className="ios-btn-spring px-3 py-2 rounded-[11px] bg-[#ea580c] text-white text-[12px] font-bold flex items-center gap-1.5 flex-shrink-0 disabled:opacity-50"
                          >
                            {isScanningCard ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Camera className="w-3.5 h-3.5" />
                            )}
                            <span>{isScanningCard ? 'Analyse...' : 'Scanner'}</span>
                          </button>
                        </div>
                        {cardOcrResult && (
                          <div
                            className={`text-[11.5px] font-semibold px-2.5 py-1.5 rounded-[10px] border ${
                              cardOcrResult.ok
                                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                                : 'bg-red-500/10 border-red-500/30 text-red-600 dark:text-red-400'
                            }`}
                          >
                            {cardOcrResult.message}
                          </div>
                        )}
                      </div>
                      <div>
                        <label className="block text-[13px] font-semibold mb-1">
                          Nom et prénom(s) *
                        </label>
                        <input
                          type="text"
                          value={emailOtpName}
                          onChange={(e) => setEmailOtpName(e.target.value)}
                          placeholder="Ex : Koffi Kouamé Emmanuel"
                          className="w-full min-h-[48px] px-3.5 bg-[var(--ios-surface)] border border-[var(--ios-border)] rounded-[14px] text-[15px] focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                          required
                        />
                      </div>
                      <div>
                        <label className="block text-[13px] font-semibold mb-1">
                          Numéro de matricule *
                        </label>
                        <input
                          type="text"
                          value={emailOtpMatricule}
                          onChange={(e) => setEmailOtpMatricule(e.target.value.toUpperCase())}
                          placeholder="Ex : C10525200814"
                          className="w-full min-h-[48px] px-3.5 bg-[var(--ios-surface)] border border-[var(--ios-border)] rounded-[14px] text-[15px] font-mono uppercase focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                          required
                        />
                      </div>
                      <div>
                        <label className="block text-[13px] font-semibold mb-1">
                          Téléphone (Wave / Mobile Money)
                        </label>
                        <input
                          type="tel"
                          value={emailOtpPhone}
                          onChange={(e) => setEmailOtpPhone(e.target.value)}
                          placeholder="Ex : 0700000000"
                          className="w-full min-h-[48px] px-3.5 bg-[var(--ios-surface)] border border-[var(--ios-border)] rounded-[14px] text-[15px] focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                        />
                      </div>
                      <div>
                        <label className="block text-[13px] font-semibold mb-1">
                          UFR / Faculté
                        </label>
                        <select
                          value={emailOtpUfr}
                          onChange={(e) => setEmailOtpUfr(e.target.value)}
                          className="w-full min-h-[48px] px-3.5 bg-[var(--ios-surface)] border border-[var(--ios-border)] rounded-[14px] text-[15px] focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
                        >
                          <option value="UFR Sciences Sociales">UFR Sciences Sociales</option>
                          <option value="UFR Sciences Biologiques">UFR Sciences Biologiques</option>
                          <option value="UFR Lettres et Arts">UFR Lettres et Arts</option>
                          <option value="Institut Agro-Pastorale">Institut Agro-Pastorale</option>
                        </select>
                      </div>
                      <button
                        type="submit"
                        disabled={isVerifyingEmailOtp}
                        className="ios-btn-spring w-full min-h-[50px] bg-[#ea580c] text-white font-bold text-[15px] rounded-[14px] flex items-center justify-center gap-2 disabled:opacity-50"
                      >
                        <span>{isVerifyingEmailOtp ? 'Activation...' : 'Finaliser et me connecter'}</span>
                        <ArrowRight className="w-4 h-4" />
                      </button>
                    </form>
                  )}
                </div>
              )}

              {/* TAB 1: CONNEXION ÉTUDIANT */}
              {activeTab === 'login' && !vaultSetupMode && !(authMethod === 'email' && emailOtpMode) && (
                <form onSubmit={handleStudentLogin} autoComplete="off" className="space-y-4">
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
                          autoComplete="off"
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
                          autoComplete="off"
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
                        autoComplete="new-password"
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

                    <div className="flex items-center justify-between pt-3 gap-2 flex-wrap">
                      {authMethod === 'email' ? (
                        <button
                          type="button"
                          onClick={() => openEmailOtpLogin(loginEmail)}
                          className="text-[13px] font-bold text-[#ea580c] hover:underline text-left inline-flex items-center gap-1"
                        >
                          <Mail className="w-3.5 h-3.5" />
                          <span>Connexion rapide par code Gmail (OTP)</span>
                        </button>
                      ) : <span />}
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

                  <CloudflareTurnstileWidget
                    key="turnstile-login"
                    action="login"
                    verifiedHint="Vous pouvez maintenant vous connecter"
                    onTokenChange={handleTurnstileTokenChange}
                    resetSignal={turnstileResetSignal}
                  />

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

              {/* Hidden file input for UPGC student card OCR */}
              <input
                ref={cardInputRef}
                type="file"
                accept="image/*"
                onChange={handleStudentCardSelected}
                className="hidden"
              />

              {/* TAB 2: INSCRIPTION ÉTUDIANT (100% FIREBASE) */}
              {activeTab === 'register' && (
                <form onSubmit={handleStudentRegister} className="space-y-3.5">
                  <div className="p-3.5 rounded-[18px] bg-[var(--ios-bg)] border border-[var(--ios-border)] space-y-2">
                    <div className="flex items-center justify-between gap-2.5">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-9 h-9 rounded-[11px] bg-[#ea580c]/12 text-[#ea580c] flex items-center justify-center flex-shrink-0">
                          <CreditCard className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <span className="block text-[13px] font-bold leading-tight">
                            Carte d&apos;étudiant UPGC (OCR)
                          </span>
                          <span className="block text-[11px] text-[var(--ios-fg-secondary)] truncate">
                            Pré-remplir nom, matricule &amp; UFR par photo
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={isScanningCard}
                        onClick={() => triggerCardScan('register')}
                        className="ios-btn-spring px-3.5 min-h-[38px] rounded-[12px] bg-[#ea580c] hover:bg-[#d94d07] text-white text-[12.5px] font-bold flex items-center gap-1.5 flex-shrink-0 disabled:opacity-50"
                      >
                        {isScanningCard ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Camera className="w-3.5 h-3.5" />
                        )}
                        <span>{isScanningCard ? 'Lecture...' : 'Scanner carte'}</span>
                      </button>
                    </div>
                    {cardOcrResult && (
                      <div
                        className={`text-[12px] font-semibold px-3 py-2 rounded-[12px] border flex items-center justify-between gap-2 ${
                          cardOcrResult.ok
                            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                            : 'bg-red-500/10 border-red-500/30 text-red-600 dark:text-red-400'
                        }`}
                      >
                        <span>{cardOcrResult.message}</span>
                        {cardOcrResult.academicYear && (
                          <span className="font-mono text-[11px] opacity-85 flex-shrink-0">
                            {cardOcrResult.academicYear}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  <div>
                    <label className="block text-[14px] font-semibold mb-1.5">
                      Adresse e-mail *
                    </label>
                    <div className="relative">
                      <Mail className="w-5 h-5 text-[#ea580c] absolute left-4 top-4" />
                      <input
                        type="email"
                        autoComplete="off"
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

                  <CloudflareTurnstileWidget
                    key="turnstile-register"
                    action="register"
                    verifiedHint="Vous pouvez maintenant créer votre compte"
                    onTokenChange={handleTurnstileTokenChange}
                    resetSignal={turnstileResetSignal}
                  />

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
              {activeTab === 'admin' && pendingPassvoice2fa && (
                <PassvoiceAdmin2faStep
                  pendingState={pendingPassvoice2fa}
                  onSuccess={(adminUser) => {
                    clearPendingPassvoice2fa();
                    setPendingPassvoice2fa(null);
                    onSuccess(adminUser);
                  }}
                  onCancel={() => {
                    const wasGoogle = pendingPassvoice2fa.authMethod === 'google';
                    clearPendingPassvoice2fa();
                    setPendingPassvoice2fa(null);
                    if (wasGoogle) {
                      void logoutUser();
                    }
                  }}
                />
              )}

              {activeTab === 'admin' && !pendingPassvoice2fa && (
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

                  {passkeySupported && (
                    <button
                      type="button"
                      disabled={isPasskeyLoading || isGoogleLoading || isLoading}
                      onClick={() => {
                        triggerHaptic('light');
                        void handleAdminPasskeyLogin();
                      }}
                      className="ios-btn-spring w-full min-h-[56px] px-4 rounded-[20px] bg-gradient-to-r from-[#ea580c] to-amber-500 text-white shadow-md font-bold text-[16px] flex items-center justify-center gap-2.5 disabled:opacity-50"
                    >
                      <Fingerprint className="w-5 h-5" />
                      <span>
                        {isPasskeyLoading ? 'Vérification biométrique...' : 'Face ID / Empreinte (Passkey)'}
                      </span>
                    </button>
                  )}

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

                    <CloudflareTurnstileWidget
                      key="turnstile-admin"
                      action="login"
                      verifiedHint="Vous pouvez maintenant vous connecter"
                      onTokenChange={handleTurnstileTokenChange}
                      resetSignal={turnstileResetSignal}
                    />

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
