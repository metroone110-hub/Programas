import React, { useState, useEffect, useRef } from 'react';
import {
  QrCode,
  Send,
  Lock,
  Headphones,
  Smartphone,
  ShieldCheck,
  LogOut,
  LogIn,
  ChevronRight,
  GraduationCap,
  Edit3,
  Check,
  Phone,
  Sun,
  Moon,
  Camera,
  Trash2,
  Loader2,
  Receipt
} from 'lucide-react';
import { Canteen, UserProfile } from '../types';
import { lockAppNow } from './PinLock';
import { CroukOfficialGalleryAndAbout } from './CroukOfficialGalleryAndAbout';
import { triggerHaptic } from '../utils/haptics';
import { PushNotificationsCard } from './PushNotificationsCard';
import { updateStudentCoordinatesOnServer } from '../services/studentAuth';
import { compressProfileAvatar } from '../utils/imageCompressor';
import { UserAvatar } from './UserAvatar';
import { ThemeMode } from '../utils/theme';
import { AnimatePresence, motion } from 'framer-motion';
import { AnimatedNumber, Reveal, TabPill, easeIOS, spring } from '../motion/kit';
import { AnimatedTitle } from './AnimatedTitle';
import { StudentNfcBadgeCard } from './StudentNfcBadgeCard';

interface Props {
  user: UserProfile | null;
  isCloudSynced?: boolean;
  canteens: Canteen[];
  selectedCanteen: Canteen;
  onSelectCanteen: (c: Canteen) => void;
  onOpenAuth: () => void;
  onSyncWithGoogle?: () => void;
  onOpenMyTickets: () => void;
  onOpenReceipts?: () => void;
  onOpenTransfer: () => void;
  onOpenSupport: () => void;
  onOpenApkModal: () => void;
  onOpenAdmin: () => void;
  onLogout: () => void;
  onUpdateUser?: (user: UserProfile) => void;
  onToast?: (msg: string) => void;
  theme?: ThemeMode;
  onChangeTheme?: (mode: ThemeMode) => void;
}

export const ProfileView: React.FC<Props> = React.memo(({
  user,
  isCloudSynced,
  canteens,
  selectedCanteen,
  onSelectCanteen,
  onOpenAuth,
  onSyncWithGoogle,
  onOpenMyTickets,
  onOpenReceipts,
  onOpenTransfer,
  onOpenSupport,
  onOpenApkModal,
  onOpenAdmin,
  onLogout,
  onUpdateUser,
  onToast,
  theme = 'light',
  onChangeTheme,
}) => {
  const [isEditingCoords, setIsEditingCoords] = useState(false);
  const [coordName, setCoordName] = useState(user?.displayName || '');
  const [coordMatricule, setCoordMatricule] = useState(user?.matricule || '');
  const [coordPhone, setCoordPhone] = useState(user?.phone || '');
  const [coordCampus, setCoordCampus] = useState(user?.campus || 'Campus UPGC Korhogo');
  const [isSavingCoords, setIsSavingCoords] = useState(false);
  const [coordError, setCoordError] = useState<string | null>(null);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setCoordName(user?.displayName || '');
    setCoordMatricule(user?.matricule || '');
    setCoordPhone(user?.phone || '');
    setCoordCampus(user?.campus || 'Campus UPGC Korhogo');
  }, [user?.displayName, user?.matricule, user?.phone, user?.campus]);

  const handlePhotoSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !user || isUploadingPhoto) return;

    setIsUploadingPhoto(true);
    try {
      const compressed = await compressProfileAvatar(file);
      const res = await updateStudentCoordinatesOnServer({
        displayName: user.displayName,
        matricule: user.matricule,
        phone: user.phone,
        campus: user.campus,
        photoURL: compressed,
        currentProfile: user,
      });
      if (res.success && res.user) {
        triggerHaptic('success');
        onUpdateUser?.(res.user);
        onToast?.('Photo de profil mise à jour !');
      } else {
        triggerHaptic('error');
        onToast?.(res.error || "Impossible d'enregistrer la photo.");
      }
    } catch (err: any) {
      triggerHaptic('error');
      onToast?.(err?.message || 'Erreur lors du traitement de la photo.');
    } finally {
      setIsUploadingPhoto(false);
    }
  };

  const handleRemovePhoto = async () => {
    if (!user || isUploadingPhoto || !user.photoURL) return;
    setIsUploadingPhoto(true);
    try {
      const res = await updateStudentCoordinatesOnServer({
        displayName: user.displayName,
        matricule: user.matricule,
        phone: user.phone,
        campus: user.campus,
        photoURL: '',
        currentProfile: user,
      });
      if (res.success && res.user) {
        triggerHaptic('light');
        onUpdateUser?.(res.user);
        onToast?.('Photo de profil supprimée.');
      } else {
        triggerHaptic('error');
        onToast?.(res.error || 'Impossible de supprimer la photo.');
      }
    } catch (err: any) {
      onToast?.(err?.message || 'Erreur réseau.');
    } finally {
      setIsUploadingPhoto(false);
    }
  };

  const handleSaveCoords = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || isSavingCoords) return;
    setCoordError(null);
    setIsSavingCoords(true);
    try {
      const res = await updateStudentCoordinatesOnServer({
        displayName: coordName.trim(),
        matricule: coordMatricule.trim().toUpperCase(),
        phone: coordPhone.trim(),
        campus: coordCampus.trim(),
        currentProfile: user
      });
      if (res.success && res.user) {
        triggerHaptic('success');
        onUpdateUser?.(res.user);
        setIsEditingCoords(false);
        onToast?.('Coordonnées UPGC mises à jour sur le serveur.');
      } else {
        triggerHaptic('error');
        setCoordError(res.error || 'Impossible de mettre à jour vos coordonnées.');
      }
    } catch (err: any) {
      setCoordError(err?.message || 'Erreur réseau.');
    } finally {
      setIsSavingCoords(false);
    }
  };
  const validCount = user?.savedTickets?.filter(t => t.status === 'valid').length || 0;
  const needsCloudSync = Boolean(user && user.role === 'student' && !isCloudSynced && !(user as any).firebaseUid);
  const needsCoordinates = Boolean(
    user && user.role === 'student' && (!user.matricule || user.matricule.toUpperCase().startsWith('FB-') || !user.phone)
  );

  return (
    <section className="space-y-6 select-none">
      <div className="px-0.5">
        <AnimatedTitle text="Profil" className="ios-large-title" />
        <p className="text-[15px] text-[var(--ios-fg-secondary)] mt-1">
          Compte étudiant CROU Korhogo & paramètres
        </p>
      </div>

      {/* Student Identity Card or Sign In Card */}
      {user ? (
        <Reveal index={0} className="space-y-3">
          <input
            ref={photoInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/*"
            onChange={handlePhotoSelected}
            className="hidden"
          />
          <div className="ios-card p-5 sm:p-6 space-y-4">
            <div className="flex items-center gap-4">
              <div className="relative flex-shrink-0">
                <UserAvatar
                  src={user.photoURL}
                  name={user.displayName}
                  size="xl"
                  className="shadow-md"
                  onClick={() => {
                    if (!isUploadingPhoto) {
                      triggerHaptic('light');
                      photoInputRef.current?.click();
                    }
                  }}
                  title="Changer ma photo de profil"
                />
                <button
                  type="button"
                  disabled={isUploadingPhoto}
                  onClick={() => {
                    triggerHaptic('light');
                    photoInputRef.current?.click();
                  }}
                  aria-label="Modifier la photo de profil"
                  className="ios-btn-spring absolute -bottom-1 -right-1 w-8 h-8 rounded-full bg-[#ea580c] text-white border-2 border-[var(--ios-surface)] flex items-center justify-center shadow-md disabled:opacity-70"
                >
                  {isUploadingPhoto ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Camera className="w-4 h-4" />
                  )}
                </button>
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="text-[20px] font-extrabold truncate">{user.displayName}</h2>
                <p className="text-[14px] text-[var(--ios-fg-secondary)] flex items-center gap-1.5 mt-0.5">
                  <GraduationCap className="w-4 h-4 text-[#ea580c] flex-shrink-0" />
                  <span className="font-mono font-bold tabular-nums">{user.matricule}</span>
                  {(user.campus || user.university) && (
                    <>
                      <span>·</span>
                      <span className="truncate">{user.campus || user.university}</span>
                    </>
                  )}
                </p>
                {user.email && !user.email.endsWith('@upgc.ci') && (
                  <p className="text-[13px] text-[var(--ios-fg-secondary)] truncate mt-0.5">
                    {user.email}
                  </p>
                )}
                {user.phone && (
                  <p className="text-[13px] font-mono text-[var(--ios-fg-secondary)] flex items-center gap-1 mt-0.5">
                    <Phone className="w-3.5 h-3.5 text-[#ea580c]" />
                    <span>{user.phone}</span>
                  </p>
                )}
                <p className="text-[13px] font-bold text-[#ea580c] mt-1">
                  <AnimatedNumber value={validCount} /> ticket{validCount > 1 ? 's' : ''} actif{validCount > 1 ? 's' : ''}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--ios-border)]">
              <button
                type="button"
                disabled={isUploadingPhoto}
                onClick={() => {
                  triggerHaptic('light');
                  photoInputRef.current?.click();
                }}
                className="ios-btn-spring min-h-[40px] px-3.5 rounded-[12px] bg-[var(--ios-bg)] border border-[var(--ios-border)] text-[13px] font-bold flex items-center gap-1.5 disabled:opacity-60"
              >
                {isUploadingPhoto ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#ea580c]" />
                ) : (
                  <Camera className="w-3.5 h-3.5 text-[#ea580c]" />
                )}
                <span>
                  {isUploadingPhoto
                    ? 'Enregistrement...'
                    : user.photoURL
                    ? 'Changer la photo'
                    : 'Ajouter une photo de profil'}
                </span>
              </button>

              {user.photoURL && (
                <button
                  type="button"
                  disabled={isUploadingPhoto}
                  onClick={handleRemovePhoto}
                  className="ios-btn-spring min-h-[40px] px-3 rounded-[12px] bg-red-500/10 border border-red-500/20 text-red-600 dark:text-red-400 text-[13px] font-bold flex items-center gap-1.5 disabled:opacity-60"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Retirer</span>
                </button>
              )}
            </div>
          </div>

          {needsCoordinates && !isEditingCoords && (
            <div className="ios-card p-4 border-[#ea580c]/35 bg-[#ea580c]/10 space-y-2.5">
              <p className="text-[13px] font-semibold text-[var(--ios-fg)] leading-snug">
                Complétez votre <strong>Matricule UPGC</strong> et votre <strong>Numéro de téléphone</strong> pour recevoir/offrir des tickets facilement et afficher vos vraies coordonnées chez l'Administration.
              </p>
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  setIsEditingCoords(true);
                }}
                className="ios-btn-spring w-full min-h-[44px] bg-[#ea580c] text-white font-bold text-[14px] rounded-[14px] flex items-center justify-center gap-2 shadow-sm"
              >
                <Edit3 className="w-4 h-4" />
                <span>Compléter mes coordonnées UPGC</span>
              </button>
            </div>
          )}

          {user.role === 'student' && (
            <div className="ios-card p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-[15px] font-extrabold">Mes coordonnées UPGC</h3>
                  <p className="text-[12px] text-[var(--ios-fg-secondary)]">
                    Synchronisées en ligne pour les transferts et le scanner CROU
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    setCoordError(null);
                    setIsEditingCoords(!isEditingCoords);
                  }}
                  className="px-3 py-1.5 rounded-[12px] bg-[var(--ios-bg)] border border-[var(--ios-border)] text-[12px] font-bold flex items-center gap-1.5"
                >
                  <Edit3 className="w-3.5 h-3.5 text-[#ea580c]" />
                  <span>{isEditingCoords ? 'Fermer' : 'Modifier'}</span>
                </button>
              </div>

              <AnimatePresence initial={false}>
              {isEditingCoords && (
                <motion.form
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: 0.28, ease: easeIOS }}
                  onSubmit={handleSaveCoords}
                  className="space-y-3 pt-1 overflow-hidden"
                >
                  {coordError && (
                    <div className="p-2.5 rounded-[12px] bg-red-500/10 border border-red-500/30 text-[12px] text-red-600 dark:text-red-400">
                      {coordError}
                    </div>
                  )}
                  <div>
                    <label className="block text-[12px] font-semibold mb-1">Nom & Prénom(s)</label>
                    <input
                      type="text"
                      value={coordName}
                      onChange={(e) => setCoordName(e.target.value)}
                      className="w-full min-h-[44px] px-3.5 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[14px] text-[14px]"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] font-semibold mb-1">Matricule UPGC</label>
                    <input
                      type="text"
                      value={coordMatricule}
                      onChange={(e) => setCoordMatricule(e.target.value.toUpperCase())}
                      placeholder="Ex : C10525200814"
                      className="w-full min-h-[44px] px-3.5 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[14px] text-[14px] font-mono uppercase"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] font-semibold mb-1">Téléphone (Mobile Money / Contact)</label>
                    <input
                      type="tel"
                      value={coordPhone}
                      onChange={(e) => setCoordPhone(e.target.value)}
                      placeholder="Ex : 0700000000"
                      className="w-full min-h-[44px] px-3.5 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[14px] text-[14px]"
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] font-semibold mb-1">UFR / Campus</label>
                    <input
                      type="text"
                      value={coordCampus}
                      onChange={(e) => setCoordCampus(e.target.value)}
                      placeholder="Ex : UPGC Korhogo - UFR Sciences Sociales"
                      className="w-full min-h-[44px] px-3.5 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[14px] text-[14px]"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={isSavingCoords}
                    className="ios-btn-spring w-full min-h-[46px] bg-[#ea580c] text-white font-bold text-[14px] rounded-[14px] flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    <Check className="w-4 h-4" />
                    <span>{isSavingCoords ? 'Enregistrement en ligne...' : 'Enregistrer sur le serveur'}</span>
                  </button>
                </motion.form>
              )}
              </AnimatePresence>
            </div>
          )}

          <StudentNfcBadgeCard
            user={user}
            onUpdateUser={onUpdateUser}
            onToast={onToast}
          />

          {needsCloudSync && (
            <div className="ios-card p-4 border-amber-500/40 bg-amber-500/10 space-y-3">
              <p className="text-[13px] font-semibold text-amber-800 dark:text-amber-200 leading-snug">
                Ce compte n&apos;est pas encore lié à Google. Synchronisez-le avec Google en 1 clic pour retrouver vos tickets sur tous vos appareils.
              </p>
              {onSyncWithGoogle && (
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    onSyncWithGoogle();
                  }}
                  className="ios-btn-spring w-full min-h-[46px] bg-[#ea580c] text-white font-bold text-[14px] rounded-[16px] flex items-center justify-center gap-2 shadow-sm"
                >
                  <LogIn className="w-4 h-4" />
                  <span>Synchroniser mon compte avec Google</span>
                </button>
              )}
            </div>
          )}
        </Reveal>
      ) : (
        <div className="ios-card p-6 space-y-4">
          <div>
            <h2 className="text-[20px] font-extrabold">Compte non connecté</h2>
            <p className="text-[15px] text-[var(--ios-fg-secondary)] mt-1 leading-snug">
              Connectez-vous avec Google, votre e-mail ou votre matricule UPGC pour retrouver vos tickets et passer au tourniquet.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              onOpenAuth();
            }}
            className="ios-btn-spring w-full min-h-[56px] bg-[#ea580c] text-white font-bold text-[17px] rounded-[20px] flex items-center justify-center gap-2 shadow-sm"
          >
            <LogIn className="w-5 h-5" />
            <span>Se connecter / S'inscrire</span>
          </button>
        </div>
      )}

      {/* Push Notifications Card */}
      <PushNotificationsCard user={user} onToast={onToast} />

      {/* Restaurant Selector */}
      <div className="ios-card p-4 sm:p-5 space-y-2">
        <label className="block text-[13px] font-bold uppercase tracking-wider text-[var(--ios-fg-secondary)]">
          Restaurant universitaire par défaut
        </label>
        <select
          value={selectedCanteen.id}
          onChange={(e) => {
            const found = canteens.find(c => c.id === e.target.value);
            if (found) onSelectCanteen(found);
          }}
          className="w-full min-h-[50px] px-4 bg-[var(--ios-bg)] border border-[var(--ios-border)] rounded-[16px] text-[16px] font-semibold text-[var(--ios-fg)] focus:outline-none focus:ring-2 focus:ring-[#ea580c]"
        >
          {canteens.map(c => (
            <option key={c.id} value={c.id} className="text-[#1d1d1f] bg-white">
              {c.name}
            </option>
          ))}
        </select>
      </div>

      {/* Grouped iOS Action Rows */}
      <Reveal index={2} className="ios-card overflow-hidden divide-y divide-[var(--ios-border)]">
        {onChangeTheme && (
          <div className="w-full min-h-[64px] px-5 py-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-9 h-9 rounded-[11px] bg-[#ea580c]/12 text-[#ea580c] flex items-center justify-center flex-shrink-0">
                {theme === 'dark' ? <Moon className="w-5 h-5" /> : <Sun className="w-5 h-5" />}
              </div>
              <div className="min-w-0">
                <span className="block text-[16px] font-semibold text-[var(--ios-fg)] truncate">
                  Apparence
                </span>
                <span className="block text-[12px] text-[var(--ios-fg-secondary)] truncate">
                  {theme === 'dark' ? 'Mode Noir activé' : 'Mode Blanc activé'}
                </span>
              </div>
            </div>

            <div
              role="group"
              aria-label="Choisir la couleur de l'application"
              className="flex items-center p-1 rounded-[12px] bg-[var(--ios-bg)] border border-[var(--ios-border)] flex-shrink-0"
            >
              <motion.button
                type="button"
                data-no-press="true"
                whileTap={{ scale: 0.95 }}
                transition={spring.snappy}
                onClick={() => {
                  triggerHaptic('light');
                  onChangeTheme('light');
                }}
                aria-pressed={theme === 'light'}
                className={`relative min-h-[36px] px-3 rounded-[9px] text-[13px] font-bold flex items-center gap-1.5 transition-colors ${
                  theme === 'light'
                    ? 'text-[#1d1d1f]'
                    : 'text-[var(--ios-fg-secondary)] hover:text-[var(--ios-fg)]'
                }`}
              >
                {theme === 'light' && (
                  <TabPill layoutId="profile-theme-pill" className="bg-white rounded-[9px] shadow-xs" />
                )}
                <Sun className="w-3.5 h-3.5 text-amber-500 relative z-10" />
                <span className="relative z-10">Blanc</span>
              </motion.button>
              <motion.button
                type="button"
                data-no-press="true"
                whileTap={{ scale: 0.95 }}
                transition={spring.snappy}
                onClick={() => {
                  triggerHaptic('light');
                  onChangeTheme('dark');
                }}
                aria-pressed={theme === 'dark'}
                className={`relative min-h-[36px] px-3 rounded-[9px] text-[13px] font-bold flex items-center gap-1.5 transition-colors ${
                  theme === 'dark'
                    ? 'text-white'
                    : 'text-[var(--ios-fg-secondary)] hover:text-[var(--ios-fg)]'
                }`}
              >
                {theme === 'dark' && (
                  <TabPill layoutId="profile-theme-pill" className="bg-[#1c1c1e] rounded-[9px] shadow-xs border border-white/10" />
                )}
                <Moon className="w-3.5 h-3.5 text-[#ea580c] relative z-10" />
                <span className="relative z-10">Noir</span>
              </motion.button>
            </div>
          </div>
        )}
        {user && (
          <>
            <ProfileRow
              icon={QrCode}
              label="Mes tickets & QR codes"
              detail={`${validCount} valide${validCount > 1 ? 's' : ''}`}
              onClick={onOpenMyTickets}
            />
            {onOpenReceipts && (
              <ProfileRow
                icon={Receipt}
                label="Reçus & Dépenses du mois"
                onClick={onOpenReceipts}
              />
            )}
            <ProfileRow
              icon={Send}
              label="Offrir un ticket à un étudiant"
              onClick={onOpenTransfer}
            />
            <ProfileRow
              icon={Lock}
              label="Verrouiller l'app (Code PIN)"
              onClick={lockAppNow}
            />
          </>
        )}
        <ProfileRow
          icon={Headphones}
          label="Assistance CROU Korhogo"
          onClick={onOpenSupport}
        />
        <ProfileRow
          icon={Smartphone}
          label="Application Android (APK / PWA)"
          onClick={onOpenApkModal}
        />
        <ProfileRow
          icon={ShieldCheck}
          label={user?.role === 'admin' ? 'Ouvrir le tableau Admin' : 'Administration CROU'}
          onClick={onOpenAdmin}
        />
        {user && (
          <ProfileRow
            icon={LogOut}
            label="Se déconnecter"
            destructive
            onClick={onLogout}
          />
        )}
      </Reveal>

      {/* Campus & History Info */}
      <CroukOfficialGalleryAndAbout />
    </section>
  );
});
ProfileView.displayName = 'ProfileView';

interface RowProps {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  detail?: string;
  destructive?: boolean;
  onClick: () => void;
}

const ProfileRow: React.FC<RowProps> = React.memo(({ icon: Icon, label, detail, destructive, onClick }) => (
  <motion.button
    type="button"
    data-no-press="true"
    whileTap={{ scale: 0.985 }}
    transition={spring.snappy}
    onClick={() => {
      triggerHaptic('light');
      onClick();
    }}
    className="w-full min-h-[58px] px-5 flex items-center justify-between gap-3 text-left hover:bg-black/[0.03] dark:hover:bg-white/[0.04] transition-colors touch-manipulation"
  >
    <div className="flex items-center gap-3.5 min-w-0">
      <div
        className={`w-9 h-9 rounded-[11px] flex items-center justify-center flex-shrink-0 ${
          destructive
            ? 'bg-red-500/12 text-red-600 dark:text-red-400'
            : 'bg-[#ea580c]/12 text-[#ea580c]'
        }`}
      >
        <Icon className="w-5 h-5" />
      </div>
      <span
        className={`text-[16px] font-semibold truncate ${
          destructive ? 'text-red-600 dark:text-red-400' : 'text-[var(--ios-fg)]'
        }`}
      >
        {label}
      </span>
    </div>

    <div className="flex items-center gap-2 flex-shrink-0">
      {detail && (
        <span className="text-[14px] font-semibold text-[var(--ios-fg-secondary)] tabular-nums">
          {detail}
        </span>
      )}
      <ChevronRight className="w-4 h-4 text-[var(--ios-fg-tertiary)]" />
    </div>
  </motion.button>
));
ProfileRow.displayName = 'ProfileRow';
