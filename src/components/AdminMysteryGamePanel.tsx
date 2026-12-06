import React, { useState, useEffect } from 'react';
import {
  Shuffle,
  Eye,
  Archive,
  Award,
  CheckCircle2,
  AlertTriangle,
  UtensilsCrossed,
  Lock
} from 'lucide-react';
import {
  Dish,
  MealType,
  MysterySeason,
  MysterySeasonAdminStats
} from '../types';
import {
  subscribeToAllMysterySeasonsAdmin,
  subscribeToAdminMysteryStats,
  createSeasonalMysteryGame,
  revealMysterySeason,
  archiveMysterySeason
} from '../services/mysteryGameService';

interface Props {
  existingDishes: Dish[];
  onPublishWinningDish?: (dishName: string, mealType: MealType) => Promise<void> | void;
  onSuccessNotice: (msg: string) => void;
}

const CARD_NUMBERS = ['01', '02', '03'] as const;

export const AdminMysteryGamePanel: React.FC<Props> = ({
  existingDishes,
  onPublishWinningDish,
  onSuccessNotice
}) => {
  const [seasons, setSeasons] = useState<MysterySeason[]>([]);
  const [seasonLabel, setSeasonLabel] = useState<string>('Saison Spéciale CROU');
  const [mealType, setMealType] = useState<MealType>('dejeuner');
  const [dish1, setDish1] = useState<string>('');
  const [dish2, setDish2] = useState<string>('');
  const [dish3, setDish3] = useState<string>('');
  const [isCreating, setIsCreating] = useState<boolean>(false);
  const [isActing, setIsActing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [adminStats, setAdminStats] = useState<MysterySeasonAdminStats | null>(null);
  const [confirmReveal, setConfirmReveal] = useState<boolean>(false);

  useEffect(() => {
    const unsub = subscribeToAllMysterySeasonsAdmin(
      (list) => {
        setSeasons(list);
        setErrorMsg(null);
      },
      (err) => setErrorMsg(err)
    );
    return () => unsub();
  }, []);

  const currentSeason =
    seasons.find((s) => s.status === 'active') ||
    seasons.find((s) => s.status === 'revealed') ||
    null;

  const archivedSeasons = seasons.filter((s) => s.status === 'archived');

  useEffect(() => {
    if (!currentSeason?.id || currentSeason.status !== 'active') {
      setAdminStats(null);
      return;
    }

    const unsub = subscribeToAdminMysteryStats(
      currentSeason.id,
      (stats) => {
        setAdminStats(stats);
        if (stats) setErrorMsg(null);
      },
      (err) => setErrorMsg(err)
    );
    return () => unsub();
  }, [currentSeason?.id, currentSeason?.status]);

  const handleLaunchSeason = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setIsCreating(true);
    const res = await createSeasonalMysteryGame({
      seasonLabel,
      dishes: [dish1, dish2, dish3],
      mealType
    });
    setIsCreating(false);

    if (!res.success) {
      setErrorMsg(res.error || 'Impossible de lancer le jeu saisonnier.');
      return;
    }

    setDish1('');
    setDish2('');
    setDish3('');
    onSuccessNotice('Jeu saisonnier mélangé et ouvert aux étudiants.');
  };

  const handleRevealSeason = async () => {
    if (!currentSeason || !adminStats) return;
    setErrorMsg(null);
    setIsActing(true);
    const res = await revealMysterySeason({
      season: currentSeason,
      stats: adminStats
    });
    setIsActing(false);
    setConfirmReveal(false);

    if (!res.success) {
      setErrorMsg(res.error || 'Échec lors de la révélation.');
      return;
    }

    onSuccessNotice('Les 3 plats cachés sont maintenant révélés sur l’accueil étudiant.');
  };

  const handleArchiveSeason = async () => {
    if (!currentSeason) return;
    setErrorMsg(null);
    setIsActing(true);
    const res = await archiveMysterySeason(currentSeason.id);
    setIsActing(false);
    setConfirmReveal(false);

    if (!res.success) {
      setErrorMsg(res.error || 'Impossible d’archiver cette session.');
      return;
    }

    onSuccessNotice('Saison clôturée et retirée de l’accueil jusqu’à la prochaine saison.');
  };

  const fillFromExistingDishes = () => {
    const names = Array.from(
      new Set(existingDishes.map((d) => d.name.trim()).filter(Boolean))
    );
    if (names.length >= 3) {
      setDish1(names[0]);
      setDish2(names[1]);
      setDish3(names[2]);
    } else {
      setErrorMsg('Ajoutez au moins 3 plats différents ou saisissez-les manuellement.');
    }
  };

  return (
    <div className="space-y-6">
      {errorMsg && (
        <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-xs font-semibold text-red-800 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-red-600 flex-shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* ÉTAT 1 : AUCUNE SAISON ACTIVE OU RÉVÉLÉE -> FORMULAIRE DE LANCEMENT */}
      {!currentSeason && (
        <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-xs space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
            <div>
              <h2 className="text-base font-black text-slate-900 font-cabinet">
                Jeu Saisonnier des 3 Cartes Mystères
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Les 3 plats cachés sont mélangés au hasard. Les étudiants choisissent à l’aveugle pendant que vous suivez les résultats.
              </p>
            </div>

            {existingDishes.length >= 3 && (
              <button
                type="button"
                onClick={fillFromExistingDishes}
                className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold flex-shrink-0 cursor-pointer"
              >
                Pré-remplir avec le menu
              </button>
            )}
          </div>

          <form onSubmit={handleLaunchSeason} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Nom de la campagne saisonnière
                </label>
                <input
                  type="text"
                  required
                  maxLength={120}
                  value={seasonLabel}
                  onChange={(e) => setSeasonLabel(e.target.value)}
                  placeholder="Ex : Rentrée Universitaire 2026"
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#d94e0c]"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Service concerné
                </label>
                <select
                  value={mealType}
                  onChange={(e) => setMealType(e.target.value as MealType)}
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#d94e0c]"
                >
                  <option value="dejeuner">Midi (11h30 – 14h30)</option>
                  <option value="diner">Soir (18h30 – 21h00)</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 pt-1">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Plat caché 1
                </label>
                <input
                  type="text"
                  required
                  maxLength={180}
                  value={dish1}
                  onChange={(e) => setDish1(e.target.value)}
                  placeholder="Ex : Riz gras au poulet"
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#d94e0c]"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Plat caché 2
                </label>
                <input
                  type="text"
                  required
                  maxLength={180}
                  value={dish2}
                  onChange={(e) => setDish2(e.target.value)}
                  placeholder="Ex : Attiéké poisson braisé"
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#d94e0c]"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Plat caché 3
                </label>
                <input
                  type="text"
                  required
                  maxLength={180}
                  value={dish3}
                  onChange={(e) => setDish3(e.target.value)}
                  placeholder="Ex : Placali sauce graine"
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#d94e0c]"
                />
              </div>
            </div>

            <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs text-slate-500 flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-slate-400" />
                <span>Les noms restent invisibles côté étudiant jusqu’à votre révélation.</span>
              </span>

              <button
                type="submit"
                disabled={isCreating}
                className="px-5 py-3 rounded-2xl bg-[#d94e0c] hover:bg-[#b84009] text-white font-bold text-xs sm:text-sm inline-flex items-center gap-2 shadow-sm cursor-pointer disabled:opacity-50"
              >
                <Shuffle className="w-4 h-4" />
                <span>{isCreating ? 'Mélange en cours...' : 'Mélanger et ouvrir la saison'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ÉTAT 2 : SAISON ACTIVE -> POURCENTAGES EN DIRECT CÔTÉ ADMIN */}
      {currentSeason && currentSeason.status === 'active' && (
        <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-xs space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
            <div>
              <p className="text-xs font-semibold text-[#d94e0c]">
                Session saisonnière ouverte · {currentSeason.mealType === 'dejeuner' ? 'Midi' : 'Soir'}
              </p>
              <h2 className="text-lg font-black text-slate-900 font-cabinet mt-0.5">
                {currentSeason.seasonLabel}
              </h2>
            </div>

            <div className="text-left sm:text-right">
              <span className="text-xs text-slate-500 block">Participations enregistrées</span>
              <span className="text-2xl font-black text-slate-900 tabular-nums">
                {adminStats ? adminStats.totalVotes : 0}
              </span>
            </div>
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between text-xs font-bold text-slate-600">
              <span>Répartition secrète par plat caché (visible uniquement par l’administration)</span>
              {adminStats?.leadingDishName && (
                <span className="text-[#15803d]">En tête : {adminStats.leadingDishName}</span>
              )}
            </div>

            {!adminStats ? (
              <div className="p-6 text-center text-xs text-slate-500 bg-slate-50 rounded-2xl border border-slate-100">
                Chargement du coffre secret et des votes...
              </div>
            ) : (
              <div className="space-y-3">
                {adminStats.slots.map((slot) => {
                  const isLeader =
                    adminStats.totalVotes > 0 && slot.dishName === adminStats.leadingDishName;
                  return (
                    <div
                      key={slot.slotIndex}
                      className="p-4 rounded-2xl bg-slate-50 border border-slate-200/80 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-xs font-bold text-slate-500 flex-shrink-0">
                            Carte {CARD_NUMBERS[slot.slotIndex]}
                          </span>
                          <span className="text-slate-300">·</span>
                          <span className="text-sm font-extrabold text-slate-900 truncate">
                            {slot.dishName}
                          </span>
                        </div>
                        <div className="text-right flex-shrink-0 tabular-nums">
                          <span className="text-base font-black text-slate-900">
                            {slot.percent}%
                          </span>
                          <span className="text-xs text-slate-500 ml-1.5">
                            ({slot.votes} vote{slot.votes > 1 ? 's' : ''})
                          </span>
                        </div>
                      </div>

                      <div className="h-2.5 w-full rounded-full bg-slate-200 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            isLeader ? 'bg-[#15803d]' : 'bg-[#d94e0c]'
                          }`}
                          style={{ width: `${slot.percent}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="pt-2 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100">
            <button
              type="button"
              disabled={isActing}
              onClick={handleArchiveSeason}
              className="px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Archive className="w-3.5 h-3.5" />
              <span>Annuler et clôturer</span>
            </button>

            {confirmReveal ? (
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-slate-700">Confirmer la révélation ?</span>
                <button
                  type="button"
                  disabled={isActing}
                  onClick={() => setConfirmReveal(false)}
                  className="px-3 py-2 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
                >
                  Non
                </button>
                <button
                  type="button"
                  disabled={isActing || !adminStats}
                  onClick={handleRevealSeason}
                  className="px-4 py-2.5 rounded-xl bg-[#15803d] hover:bg-[#166534] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{isActing ? 'Révélation...' : 'Oui, révéler les 3 cartes'}</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={isActing || !adminStats}
                onClick={() => setConfirmReveal(true)}
                className="px-5 py-3 rounded-2xl bg-slate-900 hover:bg-slate-800 text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <Eye className="w-4 h-4 text-[#f97316]" />
                <span>Révéler les 3 cartes aux étudiants</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* ÉTAT 3 : SAISON RÉVÉLÉE -> DÉCISION DU MENU DU JOUR & CLÔTURE */}
      {currentSeason && currentSeason.status === 'revealed' && (
        <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-xs space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
            <div>
              <p className="text-xs font-semibold text-[#15803d]">
                Révélée aux étudiants · {currentSeason.seasonLabel}
              </p>
              <h2 className="text-lg font-black text-slate-900 font-cabinet mt-0.5 flex items-center gap-2">
                <Award className="w-5 h-5 text-[#d94e0c]" />
                <span>Plat gagnant : {currentSeason.winningDishName || 'Non défini'}</span>
              </h2>
            </div>

            <span className="text-xs font-bold text-slate-600 tabular-nums">
              {currentSeason.totalVotes || 0} vote(s) au total
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {currentSeason.revealedCards.map((card) => {
              const isWinner = card.dishName === currentSeason.winningDishName;
              return (
                <div
                  key={card.slotIndex}
                  className={`p-4 rounded-2xl border ${
                    isWinner
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-slate-50 text-slate-900 border-slate-200'
                  }`}
                >
                  <span className={`text-xs font-bold ${isWinner ? 'text-[#f97316]' : 'text-slate-500'}`}>
                    Carte {CARD_NUMBERS[card.slotIndex]}
                  </span>
                  <p className="text-sm font-extrabold mt-1">{card.dishName}</p>
                  <p className={`text-xs mt-2 tabular-nums ${isWinner ? 'text-slate-300' : 'text-slate-500'}`}>
                    {card.percent}% · {card.votes} vote(s)
                  </p>
                </div>
              );
            })}
          </div>

          <div className="pt-2 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100">
            {onPublishWinningDish && currentSeason.winningDishName && (
              <button
                type="button"
                onClick={() =>
                  void onPublishWinningDish(
                    currentSeason.winningDishName!,
                    currentSeason.mealType
                  )
                }
                className="px-4 py-2.5 rounded-xl bg-[#d94e0c] hover:bg-[#b84009] text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer"
              >
                <UtensilsCrossed className="w-4 h-4" />
                <span>Publier ce plat au Menu du jour</span>
              </button>
            )}

            <button
              type="button"
              disabled={isActing}
              onClick={handleArchiveSeason}
              className="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <Archive className="w-4 h-4 text-amber-400" />
              <span>{isActing ? 'Archivage...' : 'Archiver jusqu’à la prochaine saison'}</span>
            </button>
          </div>
        </div>
      )}

      {/* HISTORIQUE DES SAISONS PASSÉES */}
      {archivedSeasons.length > 0 && (
        <div className="bg-white p-5 rounded-3xl border border-slate-200 shadow-xs space-y-3">
          <h3 className="text-sm font-extrabold text-slate-900">
            Saisons passées ({archivedSeasons.length})
          </h3>
          <div className="divide-y divide-slate-100">
            {archivedSeasons.slice(0, 6).map((s) => (
              <div
                key={s.id}
                className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div>
                  <span className="font-bold text-slate-900">{s.seasonLabel}</span>
                  <span className="text-slate-400 mx-1.5">·</span>
                  <span className="text-slate-600">
                    {s.winningDishName ? `Gagnant : ${s.winningDishName}` : 'Clôturée sans révélation'}
                  </span>
                </div>
                <span className="text-slate-500 tabular-nums">
                  {s.totalVotes || 0} vote(s) · {new Date(s.createdAt).toLocaleDateString('fr-FR')}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
