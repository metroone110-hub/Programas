import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Lock,
  Mic,
  RefreshCw,
  ShieldCheck,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import {
  createPassvoiceRecorder,
  enrollAdminPassvoice,
  getAdminPassvoiceConfig,
  isMicrophoneSupported,
  PassvoiceChallenge,
  PassvoiceConfigState,
  PassvoiceRecorderHandle,
  requestAdminPassvoiceTestChallenge,
  updateAdminPassvoiceSettings,
  verifyAdminPassvoiceTest,
} from '../services/passvoiceAuth';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onStatusChange?: (status: { enabled: boolean; enrolled: boolean }) => void;
  onNotify?: (message: string) => void;
}

const ENROLL_STEPS = [
  {
    label: 'Échantillon 1 · Ton naturel',
    hint: '« Direction CROU Korhogo, je confirme mon accès administrateur sur Programas. »',
  },
  {
    label: 'Échantillon 2 · Ton posé',
    hint: '« Sécurité vocale activée pour l’espace administration du campus UPGC. »',
  },
  {
    label: 'Échantillon 3 · Rythme dynamique',
    hint: '« Validation biométrique PassVoice enregistrée pour le restaurant universitaire. »',
  },
];

export const AdminPassvoiceModal: React.FC<Props> = ({
  isOpen,
  onClose,
  onStatusChange,
  onNotify,
}) => {
  const [loading, setLoading] = useState(false);
  const [serverConfigured, setServerConfigured] = useState(false);
  const [baseUrl, setBaseUrl] = useState('https://passvoice.ai.studio');
  const [config, setConfig] = useState<PassvoiceConfigState>({
    enabled: false,
    externalUserId: 'crouk_admin',
    enrolled: false,
  });
  const [externalIdInput, setExternalIdInput] = useState('crouk_admin');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // Enrollment 3 samples
  const [samples, setSamples] = useState<Array<Blob | null>>([null, null, null]);
  const [recordingStep, setRecordingStep] = useState<number | 'test' | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [isEnrolling, setIsEnrolling] = useState(false);
  const [isUpdatingSettings, setIsUpdatingSettings] = useState(false);

  // Live voice verification test
  const [testChallenge, setTestChallenge] = useState<PassvoiceChallenge | null>(null);
  const [isLoadingTest, setIsLoadingTest] = useState(false);
  const [isVerifyingTest, setIsVerifyingTest] = useState(false);

  const recorderRef = useRef<PassvoiceRecorderHandle | null>(null);

  const stopAnyRecording = async () => {
    if (recorderRef.current) {
      await recorderRef.current.cancel();
      recorderRef.current = null;
    }
    setRecordingStep(null);
    setMicLevel(0);
  };

  const loadConfig = async (overrideExternalId?: string) => {
    setLoading(true);
    const res = await getAdminPassvoiceConfig(overrideExternalId);
    setLoading(false);
    setServerConfigured(Boolean(res.serverConfigured));
    if (res.baseUrl) setBaseUrl(res.baseUrl);
    if (res.config) {
      setConfig(res.config);
      if (!overrideExternalId) {
        setExternalIdInput(res.config.externalUserId || 'crouk_admin');
      }
      onStatusChange?.({
        enabled: Boolean(res.config.enabled),
        enrolled: Boolean(res.config.enrolled),
      });
    }
    if (res.remoteError) {
      setFeedback({ type: 'error', text: res.remoteError });
    } else if (res.error && !res.success) {
      setFeedback({ type: 'error', text: res.error });
    }
  };

  useEffect(() => {
    if (isOpen) {
      setFeedback(null);
      void loadConfig();
    } else {
      void stopAnyRecording();
      setTestChallenge(null);
    }
  }, [isOpen]);

  useEffect(() => {
    return () => {
      if (recorderRef.current) {
        void recorderRef.current.cancel();
        recorderRef.current = null;
      }
    };
  }, []);

  if (!isOpen) return null;

  const micSupported = isMicrophoneSupported();
  const allSamplesReady = samples.every(Boolean);

  const handleToggleSampleRecord = async (idx: number) => {
    if (recordingStep === idx) {
      const rec = recorderRef.current;
      recorderRef.current = null;
      setRecordingStep(null);
      setMicLevel(0);
      if (rec) {
        const { wavBlob } = await rec.stop();
        setSamples((prev) => prev.map((b, i) => (i === idx ? wavBlob : b)));
      }
      return;
    }

    await stopAnyRecording();
    setFeedback(null);
    try {
      const rec = await createPassvoiceRecorder((lvl) => setMicLevel(lvl));
      recorderRef.current = rec;
      setRecordingStep(idx);
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Erreur microphone.' });
    }
  };

  const handleEnrollSubmit = async () => {
    if (!allSamplesReady) return;
    setFeedback(null);
    setIsEnrolling(true);
    const cleanId = (externalIdInput || 'crouk_admin').trim() || 'crouk_admin';
    const res = await enrollAdminPassvoice({
      externalUserId: cleanId,
      displayName: 'Direction CROU Korhogo (Admin)',
      wavBlobs: samples.filter((b): b is Blob => Boolean(b)),
      autoEnable: true,
    });
    setIsEnrolling(false);
    if (res.success && res.config) {
      setConfig(res.config);
      setSamples([null, null, null]);
      onStatusChange?.({
        enabled: Boolean(res.config.enabled),
        enrolled: Boolean(res.config.enrolled),
      });
      const msg = res.message || 'Empreinte vocale enregistrée et 2FA activée !';
      setFeedback({ type: 'success', text: msg });
      onNotify?.(msg);
    } else {
      setFeedback({ type: 'error', text: res.error || 'Échec de l’enrôlement PassVoice.' });
    }
  };

  const handleSyncExternalId = async () => {
    setFeedback(null);
    setIsUpdatingSettings(true);
    const cleanId = (externalIdInput || 'crouk_admin').trim() || 'crouk_admin';
    const res = await updateAdminPassvoiceSettings({
      externalUserId: cleanId,
      syncStatus: true,
    });
    setIsUpdatingSettings(false);
    if (res.success && res.config) {
      setConfig(res.config);
      onStatusChange?.({
        enabled: Boolean(res.config.enabled),
        enrolled: Boolean(res.config.enrolled),
      });
      setFeedback({
        type: 'success',
        text: res.config.enrolled
          ? `Profil vocal PassVoice trouvé pour « ${res.config.externalUserId} ».`
          : `Identifiant mis à jour (« ${res.config.externalUserId} »). Aucune empreinte vocale détectée pour cet identifiant pour le moment.`,
      });
    } else {
      setFeedback({ type: 'error', text: res.error || 'Erreur synchronisation PassVoice.' });
    }
  };

  const handleToggle2fa = async (nextEnabled: boolean) => {
    setFeedback(null);
    setIsUpdatingSettings(true);
    const cleanId = (externalIdInput || config.externalUserId || 'crouk_admin').trim();
    const res = await updateAdminPassvoiceSettings({
      enabled: nextEnabled,
      externalUserId: cleanId,
    });
    setIsUpdatingSettings(false);
    if (res.success && res.config) {
      setConfig(res.config);
      onStatusChange?.({
        enabled: Boolean(res.config.enabled),
        enrolled: Boolean(res.config.enrolled),
      });
      const msg =
        res.message ||
        (nextEnabled ? 'Double authentification PassVoice activée.' : 'PassVoice 2FA désactivée.');
      setFeedback({ type: 'success', text: msg });
      onNotify?.(msg);
    } else {
      setFeedback({ type: 'error', text: res.error || 'Impossible de modifier la 2FA.' });
    }
  };

  const handleStartTest = async () => {
    setFeedback(null);
    setIsLoadingTest(true);
    const cleanId = (externalIdInput || config.externalUserId || 'crouk_admin').trim();
    const res = await requestAdminPassvoiceTestChallenge(cleanId);
    setIsLoadingTest(false);
    if (res.success && res.challenge) {
      setTestChallenge(res.challenge);
    } else {
      setFeedback({ type: 'error', text: res.error || 'Impossible de créer le défi test.' });
    }
  };

  const handleToggleTestRecord = async () => {
    if (!testChallenge) return;
    if (recordingStep === 'test') {
      const rec = recorderRef.current;
      recorderRef.current = null;
      setRecordingStep(null);
      setMicLevel(0);
      if (!rec) return;
      setIsVerifyingTest(true);
      const { wavBlob, onsetLatencyMs } = await rec.stop();
      const res = await verifyAdminPassvoiceTest({
        externalUserId: testChallenge.externalUserId,
        challengeId: testChallenge.challengeId,
        wavBlob,
        reactionLatencyMs: onsetLatencyMs,
      });
      setIsVerifyingTest(false);
      setTestChallenge(null);
      if (res.success && res.verified) {
        setFeedback({
          type: 'success',
          text:
            typeof res.score === 'number'
              ? `Test réussi ! Voix authentifiée avec ${Math.round(res.score)}% de confiance.`
              : 'Test réussi ! Voix authentifiée par PassVoice.',
        });
        await loadConfig();
      } else {
        setFeedback({
          type: 'error',
          text: res.reason || res.error || 'Voix non reconnue lors du test.',
        });
      }
      return;
    }

    await stopAnyRecording();
    setFeedback(null);
    try {
      const rec = await createPassvoiceRecorder((lvl) => setMicLevel(lvl));
      recorderRef.current = rec;
      setRecordingStep('test');
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Erreur microphone.' });
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={() => {
        void stopAnyRecording();
        onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white w-full max-w-xl rounded-3xl border border-slate-200 shadow-2xl overflow-hidden animate-scaleUp"
      >
        <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-emerald-500 to-teal-500 flex items-center justify-center shadow-md">
              <Mic className="w-5 h-5 text-white" />
            </div>
            <div>
              <h3 className="font-black text-base">Double Authentification Vocale · PassVoice</h3>
              <p className="text-[11px] text-slate-400">
                Biométrie multi-tons · Reconnaissance d’accent · Anti-deepfake
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              void stopAnyRecording();
              onClose();
            }}
            className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5 max-h-[82vh] overflow-y-auto text-slate-900">
          {/* Status Summary */}
          <div className="grid grid-cols-2 gap-2.5 text-[11px]">
            <div
              className={`p-3 rounded-2xl border flex items-center gap-2 font-bold ${
                serverConfigured
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              <ShieldCheck
                className={`w-4 h-4 flex-shrink-0 ${
                  serverConfigured ? 'text-emerald-600' : 'text-amber-600'
                }`}
              />
              <span>
                {serverConfigured ? 'Clé serveur PassVoice prête' : 'Clé serveur PASSVOICE_API_KEY requise'}
              </span>
            </div>
            <div
              className={`p-3 rounded-2xl border flex items-center gap-2 font-bold ${
                config.enabled && config.enrolled
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-slate-50 border-slate-200 text-slate-700'
              }`}
            >
              <Lock
                className={`w-4 h-4 flex-shrink-0 ${
                  config.enabled && config.enrolled ? 'text-emerald-600' : 'text-slate-500'
                }`}
              />
              <span>
                {config.enabled && config.enrolled
                  ? '2FA Vocale ACTIVE'
                  : config.enrolled
                  ? 'Voix enregistrée (2FA en pause)'
                  : '2FA Vocale non activée'}
              </span>
            </div>
          </div>

          {!serverConfigured && (
            <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-950 space-y-1.5">
              <p className="font-extrabold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0" />
                <span>Action requise sur Cloudflare Workers :</span>
              </p>
              <p className="text-amber-900 leading-relaxed">
                Ajoutez votre clé secrète PassVoice dans les variables chiffrées du Worker Cloudflare
                sous le nom <code className="px-1.5 py-0.5 rounded bg-amber-100 font-mono">PASSVOICE_API_KEY</code>{' '}
                (et optionnellement <code className="px-1.5 py-0.5 rounded bg-amber-100 font-mono">PASSVOICE_API_URL</code> ={' '}
                <code className="font-mono">{baseUrl}</code>), puis actualisez.
              </p>
            </div>
          )}

          {feedback && (
            <div
              className={`p-3 rounded-2xl border text-xs font-bold flex items-start gap-2 ${
                feedback.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border-red-200 text-red-800'
              }`}
            >
              {feedback.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-red-600 flex-shrink-0 mt-0.5" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          {/* External User ID */}
          <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-extrabold text-slate-800 uppercase tracking-wider">
                Identifiant vocal PassVoice (externalUserId)
              </label>
              <button
                type="button"
                onClick={() => void loadConfig(externalIdInput)}
                className="text-xs font-bold text-orange-600 hover:text-orange-700 flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>Actualiser</span>
              </button>
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={externalIdInput}
                onChange={(e) => setExternalIdInput(e.target.value)}
                placeholder="crouk_admin ou owner"
                className="w-full min-w-0 sm:flex-1 px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-sm font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-orange-500"
              />
              <button
                type="button"
                disabled={isUpdatingSettings || !serverConfigured}
                onClick={() => void handleSyncExternalId()}
                className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold disabled:opacity-50 cursor-pointer flex-shrink-0"
              >
                Vérifier profil
              </button>
            </div>
            <p className="text-[11px] text-slate-500">
              Si vous avez déjà enregistré votre voix dans PassVoice (ex: <code className="font-mono">owner</code>), saisissez le même identifiant et cliquez sur « Vérifier profil ».
            </p>
          </div>

          {/* 3-sample enrollment */}
          <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-extrabold text-slate-800 uppercase tracking-wider">
                Enregistrer / Mettre à jour l’empreinte vocale (3 phrases)
              </span>
              <span className="text-[11px] font-bold text-slate-500">
                {samples.filter(Boolean).length}/3 prêtes
              </span>
            </div>

            {!micSupported ? (
              <p className="text-xs text-red-600 font-semibold">
                Capture microphone non supportée sur ce navigateur.
              </p>
            ) : (
              <div className="space-y-2.5">
                {ENROLL_STEPS.map((step, idx) => {
                  const isRec = recordingStep === idx;
                  const done = Boolean(samples[idx]);
                  return (
                    <div
                      key={step.label}
                      className={`p-3 rounded-xl border bg-white space-y-2 ${
                        done ? 'border-emerald-300' : 'border-slate-200'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-extrabold text-slate-800 flex items-center gap-1.5">
                          {done ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                          ) : (
                            <Volume2 className="w-4 h-4 text-orange-500" />
                          )}
                          <span>{step.label}</span>
                        </span>
                        <button
                          type="button"
                          disabled={!serverConfigured || isEnrolling}
                          onClick={() => void handleToggleSampleRecord(idx)}
                          className={`px-3 py-1.5 rounded-xl text-[11px] font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                            isRec
                              ? 'bg-red-600 text-white'
                              : done
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : 'bg-slate-900 text-white'
                          }`}
                        >
                          {isRec ? (
                            <>
                              <Square className="w-3 h-3 fill-current" />
                              <span>Terminer</span>
                            </>
                          ) : (
                            <>
                              <Mic className="w-3.5 h-3.5" />
                              <span>{done ? 'Réenregistrer' : 'Enregistrer'}</span>
                            </>
                          )}
                        </button>
                      </div>
                      <p className="text-[11px] text-slate-600 italic">{step.hint}</p>
                      {isRec && (
                        <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className="h-full bg-gradient-to-r from-orange-500 to-amber-500 transition-all duration-75"
                            style={{ width: `${Math.max(8, Math.round(micLevel * 100))}%` }}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}

                <button
                  type="button"
                  disabled={!allSamplesReady || isEnrolling || !serverConfigured}
                  onClick={() => void handleEnrollSubmit()}
                  className="w-full py-3 bg-gradient-to-r from-[#ea580c] to-amber-500 hover:from-orange-600 hover:to-amber-600 text-white font-black text-xs uppercase tracking-wider rounded-xl shadow-md transition-all disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Mic className="w-4 h-4" />
                  <span>
                    {isEnrolling
                      ? 'Envoi vers PassVoice...'
                      : 'Enregistrer mon empreinte vocale et activer la 2FA'}
                  </span>
                </button>
              </div>
            )}
          </div>

          {/* Test live verification */}
          <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-extrabold text-slate-800 uppercase tracking-wider">
                Test de vérification vocale en direct
              </span>
              {config.lastVerifiedAt && (
                <span className="text-[11px] text-slate-500">
                  Dernier succès : {new Date(config.lastVerifiedAt).toLocaleDateString('fr-FR')}
                </span>
              )}
            </div>

            {!testChallenge ? (
              <button
                type="button"
                disabled={!serverConfigured || isLoadingTest || !micSupported}
                onClick={() => void handleStartTest()}
                className="w-full py-2.5 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-xs font-bold text-slate-800 flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
              >
                <Volume2 className="w-4 h-4 text-orange-600" />
                <span>{isLoadingTest ? 'Préparation du défi...' : 'Tester ma voix maintenant'}</span>
              </button>
            ) : (
              <div className="p-3 rounded-xl bg-white border border-slate-200 space-y-2.5">
                <p className="text-[11px] font-bold text-slate-500 uppercase">
                  Phrase aléatoire à prononcer :
                </p>
                <p className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 font-mono text-xs font-bold text-slate-900 text-center">
                  {testChallenge.phrase}
                </p>
                {recordingStep === 'test' && (
                  <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-emerald-500 to-teal-500 transition-all duration-75"
                      style={{ width: `${Math.max(8, Math.round(micLevel * 100))}%` }}
                    />
                  </div>
                )}
                <button
                  type="button"
                  disabled={isVerifyingTest}
                  onClick={() => void handleToggleTestRecord()}
                  className={`w-full py-2.5 rounded-xl text-xs font-bold text-white flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 ${
                    recordingStep === 'test' ? 'bg-red-600' : 'bg-emerald-600 hover:bg-emerald-700'
                  }`}
                >
                  {recordingStep === 'test' ? (
                    <>
                      <Square className="w-3.5 h-3.5 fill-current" />
                      <span>Terminer et vérifier</span>
                    </>
                  ) : (
                    <>
                      <Mic className="w-4 h-4" />
                      <span>{isVerifyingTest ? 'Analyse PassVoice...' : 'Parler maintenant'}</span>
                    </>
                  )}
                </button>
              </div>
            )}
          </div>

          {/* Toggle 2FA enforcement */}
          <div className="flex items-center justify-between gap-3 p-4 rounded-2xl border border-slate-200 bg-white">
            <div className="min-w-0">
              <p className="text-xs font-extrabold text-slate-900">
                Exiger PassVoice 2FA à chaque connexion admin
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Ajoute une vérification vocale anti-deepfake après mot de passe, Google ou Passkey.
              </p>
            </div>
            <button
              type="button"
              disabled={isUpdatingSettings || !serverConfigured}
              onClick={() => void handleToggle2fa(!config.enabled)}
              className={`px-4 py-2 rounded-xl text-xs font-black flex-shrink-0 cursor-pointer disabled:opacity-50 ${
                config.enabled
                  ? 'bg-red-50 text-red-700 border border-red-200 hover:bg-red-100'
                  : 'bg-emerald-600 text-white hover:bg-emerald-700'
              }`}
            >
              {config.enabled ? 'Désactiver' : 'Activer 2FA'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
