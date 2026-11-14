import type { User as SupabaseUser } from '@supabase/supabase-js';
import { supabase, isSupabaseConfigured } from '../supabase';
import { MealTicket, UserProfile } from '../types';
import {
  deduplicateTickets,
  getLocalUserProfile,
  saveLocalUserProfile,
  loginStudentWithMatricule,
  loginStudentWithEmail,
  syncStudentTicketsWithFirestore
} from './studentAuth';

const REGISTRY_STORAGE_KEY = 'crou_all_registered_students';
const FAVORITES_STORAGE_KEY = 'programas_favorite_dishes';

function getLocalStudentsRegistryMap(): Record<string, any> {
  try {
    const raw = localStorage.getItem(REGISTRY_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveStudentInLocalRegistryMap(profile: UserProfile) {
  const cleanMat = (profile.matricule || '').trim().toUpperCase();
  if (!cleanMat) return;
  try {
    const reg = getLocalStudentsRegistryMap();
    const existing = reg[cleanMat] || {};
    reg[cleanMat] = {
      ...existing,
      ...profile,
      matricule: cleanMat,
      savedTickets: deduplicateTickets(profile.savedTickets || existing.savedTickets || [])
    };
    localStorage.setItem(REGISTRY_STORAGE_KEY, JSON.stringify(reg));
  } catch {
    // Ignore storage quota issues
  }
}

function generateDefaultMatricule(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  const num = String((hash % 899999) + 100000);
  return `UPGC-${num}`;
}

export function getLocalFavorites(): string[] {
  try {
    const raw = localStorage.getItem(FAVORITES_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function setLocalFavorites(ids: string[]) {
  try {
    const unique = Array.from(new Set(ids.filter(Boolean)));
    localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(unique));
    window.dispatchEvent(new CustomEvent('programas:favorites-updated', { detail: unique }));
  } catch {
    // Ignore
  }
}

function mapSupabaseAuthError(err: any): string {
  const msg = String(err?.message || '').toLowerCase();
  if (msg.includes('invalid login credentials')) {
    return 'E-mail/matricule ou mot de passe incorrect.';
  }
  if (msg.includes('email not confirmed')) {
    return 'Adresse e-mail non confirmée. Vérifiez votre boîte mail (ou les spams) puis cliquez sur le lien de confirmation.';
  }
  if (msg.includes('user already registered') || msg.includes('already been registered')) {
    return 'Un compte existe déjà avec cette adresse e-mail. Utilisez l’onglet Connexion.';
  }
  if (msg.includes('password should be at least')) {
    return 'Le mot de passe doit contenir au moins 6 caractères.';
  }
  if (msg.includes('rate limit') || msg.includes('too many requests')) {
    return 'Trop de tentatives. Patientez quelques instants avant de réessayer.';
  }
  return err?.message || "Erreur d'authentification Supabase.";
}

export async function signUpStudentWithSupabase(data: {
  email: string;
  password: string;
  name: string;
  matricule?: string;
  phone?: string;
  ufr?: string;
}): Promise<{
  success: boolean;
  user?: UserProfile;
  needsEmailConfirmation?: boolean;
  email?: string;
  error?: string;
}> {
  const cleanEmail = data.email.trim().toLowerCase();
  const cleanName = data.name.trim();
  const cleanMatricule = (data.matricule || '').trim().toUpperCase();
  const cleanPhone = (data.phone || '').trim();
  const cleanUfr = (data.ufr || 'UFR Sciences Sociales').trim();

  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return { success: false, error: 'Veuillez saisir une adresse e-mail valide.' };
  }
  if (!cleanName || cleanName.length < 2) {
    return { success: false, error: 'Veuillez renseigner votre nom et prénom(s).' };
  }
  if (!data.password || data.password.length < 6) {
    return { success: false, error: 'Le mot de passe doit contenir au moins 6 caractères.' };
  }
  if (!isSupabaseConfigured()) {
    return { success: false, error: 'Supabase Auth non configuré sur cet environnement.' };
  }

  const finalMatricule = cleanMatricule || generateDefaultMatricule(cleanEmail);

  try {
    const redirectTo =
      typeof window !== 'undefined' ? `${window.location.origin}/` : undefined;

    const { data: authData, error } = await supabase.auth.signUp({
      email: cleanEmail,
      password: data.password,
      options: {
        emailRedirectTo: redirectTo,
        data: {
          display_name: cleanName,
          full_name: cleanName,
          matricule: finalMatricule,
          phone: cleanPhone || null,
          ufr: cleanUfr
        }
      }
    });

    if (error) {
      return { success: false, error: mapSupabaseAuthError(error) };
    }

    const sbUser = authData.user;
    if (!sbUser) {
      return { success: false, error: 'Impossible de créer le compte pour le moment.' };
    }

    // Si confirmation e-mail requise (pas encore de session active)
    if (!authData.session) {
      return {
        success: true,
        needsEmailConfirmation: true,
        email: cleanEmail
      };
    }

    const profile = await hydrateUserProfileFromSupabaseSession(sbUser, {
      matricule: finalMatricule,
      displayName: cleanName,
      phone: cleanPhone,
      ufr: cleanUfr
    });

    return {
      success: true,
      user: profile || undefined,
      needsEmailConfirmation: false,
      email: cleanEmail
    };
  } catch (err: any) {
    return { success: false, error: mapSupabaseAuthError(err) };
  }
}

export async function signInWithSupabaseIdentifier(
  identifier: string,
  password: string
): Promise<{
  success: boolean;
  user?: UserProfile;
  needsEmailConfirmation?: boolean;
  email?: string;
  error?: string;
}> {
  const raw = identifier.trim();
  if (!raw || !password) {
    return { success: false, error: 'Veuillez saisir votre identifiant et mot de passe.' };
  }

  const isEmailInput = raw.includes('@');
  let targetEmail = isEmailInput ? raw.toLowerCase() : '';

  // Résolution Matricule -> E-mail (via Supabase RPC puis registre local)
  if (!isEmailInput) {
    const cleanMat = raw.toUpperCase();
    if (isSupabaseConfigured()) {
      try {
        const { data: rpcEmail } = await supabase.rpc('resolve_email_by_matricule', {
          p_matricule: cleanMat
        });
        if (typeof rpcEmail === 'string' && rpcEmail.includes('@')) {
          targetEmail = rpcEmail.trim().toLowerCase();
        }
      } catch {
        // Ignorer si RPC non déployé
      }
    }
    if (!targetEmail) {
      const reg = getLocalStudentsRegistryMap();
      const found = reg[cleanMat];
      if (found?.email && String(found.email).includes('@') && !String(found.email).endsWith('@upgc.ci')) {
        targetEmail = String(found.email).trim().toLowerCase();
      }
    }
  }

  // Tentative 1 : Supabase Auth
  if (isSupabaseConfigured() && targetEmail) {
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: targetEmail,
        password
      });

      if (!error && data.user) {
        const hydrated = await hydrateUserProfileFromSupabaseSession(data.user);
        if (hydrated) {
          if (hydrated.isBlocked && hydrated.role === 'student') {
            await supabase.auth.signOut().catch(() => {});
            return {
              success: false,
              error:
                hydrated.blockedReason ||
                "Compte bloqué suite à 5 erreurs PIN. Adressez-vous à l'administration CROU."
            };
          }
          return { success: true, user: hydrated };
        }
      } else if (error) {
        const msg = String(error.message || '').toLowerCase();
        if (msg.includes('email not confirmed')) {
          return {
            success: false,
            needsEmailConfirmation: true,
            email: targetEmail,
            error: mapSupabaseAuthError(error)
          };
        }
        // Si ce n'est pas un compte inexistant côté Supabase, tenter fallback legacy seulement si nécessaire
        if (!msg.includes('invalid login credentials')) {
          return { success: false, error: mapSupabaseAuthError(error) };
        }
      }
    } catch (err: any) {
      console.warn('Supabase signIn notice:', err);
    }
  }

  // Tentative 2 (Rétrocompatibilité comptes existants Firebase / Matricule)
  if (isEmailInput) {
    const legacyEmailRes = await loginStudentWithEmail(targetEmail, password);
    if (legacyEmailRes.success && legacyEmailRes.user) {
      syncProfileToSupabase(legacyEmailRes.user).catch(() => {});
      return { success: true, user: legacyEmailRes.user };
    }
    return {
      success: false,
      needsEmailConfirmation: legacyEmailRes.needsEmailConfirmation,
      email: targetEmail,
      error: legacyEmailRes.error || 'E-mail ou mot de passe incorrect.'
    };
  }

  const legacyMatRes = await loginStudentWithMatricule(raw.toUpperCase(), password);
  if (legacyMatRes.success && legacyMatRes.user) {
    syncProfileToSupabase(legacyMatRes.user).catch(() => {});
    return { success: true, user: legacyMatRes.user };
  }

  return {
    success: false,
    error: legacyMatRes.error || 'Matricule ou mot de passe incorrect.'
  };
}

export async function resendSupabaseConfirmation(
  email: string
): Promise<{ success: boolean; error?: string }> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail) return { success: false, error: 'Adresse e-mail manquante.' };
  try {
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email: cleanEmail,
      options: {
        emailRedirectTo: typeof window !== 'undefined' ? `${window.location.origin}/` : undefined
      }
    });
    if (error) return { success: false, error: mapSupabaseAuthError(error) };
    return { success: true };
  } catch (err: any) {
    return { success: false, error: mapSupabaseAuthError(err) };
  }
}

export async function sendSupabasePasswordReset(
  email: string
): Promise<{ success: boolean; error?: string }> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return { success: false, error: 'Saisissez une adresse e-mail valide.' };
  }
  try {
    const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
      redirectTo: typeof window !== 'undefined' ? `${window.location.origin}/` : undefined
    });
    if (error) return { success: false, error: mapSupabaseAuthError(error) };
    return { success: true };
  } catch (err: any) {
    return { success: false, error: mapSupabaseAuthError(err) };
  }
}

export async function hydrateUserProfileFromSupabaseSession(
  sbUser: SupabaseUser,
  overrides?: {
    matricule?: string;
    displayName?: string;
    phone?: string;
    ufr?: string;
  }
): Promise<UserProfile | null> {
  if (!sbUser) return null;

  const meta = (sbUser.user_metadata || {}) as Record<string, any>;
  const existingLocal = getLocalUserProfile();

  let row: any = null;
  try {
    const { data } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', sbUser.id)
      .maybeSingle();
    row = data;
  } catch {
    // Table non encore créée dans SQL Editor : fallback gracieux
  }

  const resolvedMatricule = (
    overrides?.matricule ||
    row?.matricule ||
    meta.matricule ||
    (existingLocal?.supabaseUserId === sbUser.id ? existingLocal.matricule : undefined) ||
    generateDefaultMatricule(sbUser.email || sbUser.id)
  )
    .toString()
    .trim()
    .toUpperCase();

  const resolvedName = (
    overrides?.displayName ||
    row?.display_name ||
    meta.display_name ||
    meta.full_name ||
    (sbUser.email ? sbUser.email.split('@')[0] : 'Étudiant UPGC')
  ).toString();

  const resolvedUfr = overrides?.ufr || row?.ufr || meta.ufr || undefined;

  // Charger les tickets Supabase (si table tickets existe)
  let supabaseTickets: MealTicket[] = [];
  try {
    const { data: ticketRows } = await supabase
      .from('tickets')
      .select('*')
      .or(`owner_id.eq.${sbUser.id},student_matricule.eq.${resolvedMatricule}`)
      .order('created_at', { ascending: false });

    if (Array.isArray(ticketRows)) {
      supabaseTickets = ticketRows.map((t: any) => ({
        id: t.id || t.ticket_number,
        ticketNumber: t.ticket_number,
        studentId: t.student_id || sbUser.id,
        studentName: t.student_name || resolvedName,
        studentMatricule: t.student_matricule || resolvedMatricule,
        canteenId: t.canteen_id || 'resto-upgc-1',
        canteenName: t.canteen_name || 'Resto U 1 - Campus Principal (UPGC)',
        dishName: t.dish_name || 'Plat Resto U',
        mealType: t.meal_type === 'diner' ? 'diner' : 'dejeuner',
        date: t.ticket_date || new Date().toLocaleDateString('fr-FR'),
        price: Number(t.price || 200),
        status: t.status === 'used' ? 'used' : t.status === 'cancelled' ? 'cancelled' : 'valid',
        qrCodeData: t.qr_code_data || t.ticket_number,
        purchaseTime: t.purchase_time || '',
        usedTime: t.used_time || undefined,
        transferredFrom: t.transferred_from || undefined,
        transferredTo: t.transferred_to || undefined,
        transferredAt: t.transferred_at || undefined
      }));
    }
  } catch {
    // Table tickets non encore créée
  }

  // Charger les favoris
  const favs = await getUserFavorites(sbUser.id).catch(() => getLocalFavorites());

  const localMatchesUser =
    existingLocal &&
    (existingLocal.supabaseUserId === sbUser.id ||
      existingLocal.matricule?.toUpperCase() === resolvedMatricule ||
      existingLocal.email?.toLowerCase() === (sbUser.email || '').toLowerCase());

  const mergedTickets = deduplicateTickets([
    ...supabaseTickets,
    ...(localMatchesUser ? existingLocal?.savedTickets || [] : [])
  ]);

  const profile: UserProfile = {
    uid: sbUser.id,
    supabaseUserId: sbUser.id,
    email: sbUser.email || row?.email || `${resolvedMatricule.toLowerCase()}@upgc.ci`,
    emailVerified: Boolean(sbUser.email_confirmed_at),
    displayName: resolvedName,
    matricule: resolvedMatricule,
    phone: overrides?.phone || row?.phone || meta.phone || (localMatchesUser ? existingLocal?.phone : undefined),
    ufr: resolvedUfr,
    university: row?.university || 'Université Peleforo Gbon Coulibaly (UPGC)',
    campus:
      row?.campus ||
      (resolvedUfr ? `UPGC Korhogo - ${resolvedUfr}` : 'Campus UPGC Korhogo'),
    preferredCanteenId: row?.preferred_canteen_id || existingLocal?.preferredCanteenId || 'resto-upgc-1',
    favoriteDishIds: favs,
    role: row?.role === 'admin' ? 'admin' : row?.role === 'staff' ? 'staff' : 'student',
    balance:
      typeof row?.balance === 'number'
        ? Math.max(row.balance, localMatchesUser ? existingLocal?.balance || 0 : 0)
        : localMatchesUser
        ? existingLocal?.balance || 0
        : 0,
    savedTickets: mergedTickets,
    createdAt: row?.created_at || sbUser.created_at,
    isBlocked: Boolean(row?.is_blocked),
    blockedReason: row?.blocked_reason || undefined,
    blockedAt: row?.blocked_at || undefined,
    pinSalt: row?.pin_salt || (localMatchesUser ? existingLocal?.pinSalt : undefined),
    pinHash: row?.pin_hash || (localMatchesUser ? existingLocal?.pinHash : undefined),
    pinFails:
      typeof row?.pin_fails === 'number'
        ? row.pin_fails
        : localMatchesUser
        ? existingLocal?.pinFails || 0
        : 0
  };

  saveLocalUserProfile(profile);
  saveStudentInLocalRegistryMap(profile);

  // S'assurer que la ligne profil existe côté Supabase si besoin
  syncProfileToSupabase(profile).catch(() => {});

  // Réconcilier aussi avec Firestore si existant
  try {
    const fsSynced = await syncStudentTicketsWithFirestore(profile);
    if (fsSynced) {
      saveLocalUserProfile(fsSynced);
      return fsSynced;
    }
  } catch {
    // Ignore
  }

  return profile;
}

export async function syncProfileToSupabase(profile: UserProfile): Promise<void> {
  if (!isSupabaseConfigured() || !profile) return;
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    const authUser = sessionData?.session?.user;
    if (!authUser) return;

    await supabase.from('profiles').upsert(
      {
        id: authUser.id,
        matricule: profile.matricule ? profile.matricule.trim().toUpperCase() : null,
        display_name: profile.displayName || 'Étudiant UPGC',
        email: (profile.email || authUser.email || '').toLowerCase(),
        phone: profile.phone || null,
        ufr: profile.ufr || null,
        campus: profile.campus || 'Campus UPGC Korhogo',
        university: profile.university || 'Université Peleforo Gbon Coulibaly (UPGC)',
        preferred_canteen_id: profile.preferredCanteenId || 'resto-upgc-1',
        role: profile.role || 'student',
        balance: Number(profile.balance || 0),
        pin_salt: profile.pinSalt || null,
        pin_hash: profile.pinHash || null,
        pin_fails: Number(profile.pinFails || 0),
        is_blocked: Boolean(profile.isBlocked),
        blocked_reason: profile.blockedReason || null,
        blocked_at: profile.blockedAt || null,
        updated_at: new Date().toISOString()
      },
      { onConflict: 'id' }
    );
  } catch (err) {
    console.warn('Supabase syncProfile notice:', err);
  }
}

export async function syncTicketsToSupabase(
  profile: UserProfile,
  tickets: MealTicket[]
): Promise<void> {
  if (!isSupabaseConfigured() || !tickets || tickets.length === 0) return;
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    const authUser = sessionData?.session?.user;
    if (!authUser) return;

    const rows = tickets
      .filter((t) => t && t.ticketNumber)
      .map((t) => ({
        ticket_number: t.ticketNumber,
        id: t.id || t.ticketNumber,
        owner_id: authUser.id,
        student_id: t.studentId || authUser.id,
        student_name: t.studentName || profile.displayName,
        student_matricule: (t.studentMatricule || profile.matricule || '').toUpperCase(),
        canteen_id: t.canteenId || 'resto-upgc-1',
        canteen_name: t.canteenName || 'Resto U 1 - Campus Principal (UPGC)',
        dish_name: t.dishName || 'Plat Resto U',
        meal_type: t.mealType === 'diner' ? 'diner' : 'dejeuner',
        ticket_date: t.date || new Date().toLocaleDateString('fr-FR'),
        price: Number(t.price || 200),
        status: t.status || 'valid',
        qr_code_data: t.qrCodeData || t.ticketNumber,
        purchase_time: t.purchaseTime || '',
        used_time: t.usedTime || null,
        transferred_from: t.transferredFrom || null,
        transferred_to: t.transferredTo || null,
        transferred_at: t.transferredAt || null,
        updated_at: new Date().toISOString()
      }));

    if (rows.length > 0) {
      await supabase.from('tickets').upsert(rows, { onConflict: 'ticket_number' });
    }
  } catch (err) {
    console.warn('Supabase syncTickets notice:', err);
  }
}

export async function recordTransactionToSupabase(params: {
  id: string;
  studentMatricule?: string;
  type: 'recharge' | 'ticket_purchase' | 'refund';
  amount: number;
  paymentMethod: string;
  reference: string;
  status?: 'success' | 'pending' | 'failed';
  metadata?: Record<string, any>;
}): Promise<void> {
  if (!isSupabaseConfigured()) return;
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    const authUser = sessionData?.session?.user;
    if (!authUser) return;

    await supabase.from('transactions').upsert(
      {
        id: params.id,
        user_id: authUser.id,
        student_matricule: params.studentMatricule?.toUpperCase() || null,
        type: params.type,
        amount: Number(params.amount || 0),
        payment_method: params.paymentMethod || 'Wave',
        reference: params.reference,
        status: params.status || 'success',
        metadata: params.metadata || {}
      },
      { onConflict: 'id' }
    );
  } catch (err) {
    console.warn('Supabase recordTransaction notice:', err);
  }
}

export async function recordTransferToSupabase(params: {
  ticketNumber: string;
  fromMatricule: string;
  toMatricule: string;
}): Promise<void> {
  if (!isSupabaseConfigured()) return;
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    const authUser = sessionData?.session?.user;
    if (!authUser) return;

    await supabase.from('ticket_transfers').insert({
      ticket_number: params.ticketNumber,
      from_user_id: authUser.id,
      from_matricule: params.fromMatricule.toUpperCase(),
      to_matricule: params.toMatricule.toUpperCase()
    });
  } catch (err) {
    console.warn('Supabase recordTransfer notice:', err);
  }
}

export async function recordFraudAuditToSupabase(log: {
  id: string;
  studentMatricule?: string;
  type?: string;
  message?: string;
  [key: string]: any;
}): Promise<void> {
  if (!isSupabaseConfigured()) return;
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    const authUser = sessionData?.session?.user;
    if (!authUser) return;

    await supabase.from('fraud_audit_logs').upsert(
      {
        id: log.id,
        user_id: authUser.id,
        student_matricule: log.studentMatricule || null,
        event_type: log.type || 'security_alert',
        details: log.message || '',
        metadata: log
      },
      { onConflict: 'id' }
    );
  } catch {
    // Non-bloquant
  }
}

export async function getUserFavorites(explicitUserId?: string): Promise<string[]> {
  const localFavs = getLocalFavorites();
  if (!isSupabaseConfigured()) return localFavs;
  try {
    let uid = explicitUserId;
    if (!uid) {
      const { data: sessionData } = await supabase.auth.getSession();
      uid = sessionData?.session?.user?.id;
    }
    if (!uid) return localFavs;

    const { data, error } = await supabase
      .from('favorites')
      .select('dish_id')
      .eq('user_id', uid);

    if (error || !Array.isArray(data)) return localFavs;
    const merged = Array.from(new Set([...localFavs, ...data.map((r: any) => String(r.dish_id))]));
    setLocalFavorites(merged);
    return merged;
  } catch {
    return localFavs;
  }
}

export async function toggleDishFavorite(dishId: string): Promise<boolean> {
  const current = getLocalFavorites();
  const exists = current.includes(dishId);
  const next = exists ? current.filter((id) => id !== dishId) : [...current, dishId];
  setLocalFavorites(next);

  if (isSupabaseConfigured()) {
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const uid = sessionData?.session?.user?.id;
      if (uid) {
        if (exists) {
          await supabase.from('favorites').delete().match({ user_id: uid, dish_id: dishId });
        } else {
          await supabase
            .from('favorites')
            .upsert({ user_id: uid, dish_id: dishId }, { onConflict: 'user_id,dish_id' });
        }
      }
    } catch {
      // Non-bloquant
    }
  }
  return !exists;
}

export async function syncDailyLedgerToSupabase(stats: {
  date: string;
  formattedDate?: string;
  totalTicketsSold: number;
  mealsValidated: number;
  ticketsInCirculation: number;
  revenueCollected: number;
  servedTickets: any[];
  closedAt?: string;
}): Promise<void> {
  if (!isSupabaseConfigured()) return;
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    if (!sessionData?.session?.user) return;

    await supabase.from('daily_ledgers').upsert(
      {
        date: stats.date,
        formatted_date: stats.formattedDate || stats.date,
        total_tickets_sold: Number(stats.totalTicketsSold || 0),
        meals_validated: Number(stats.mealsValidated || 0),
        tickets_in_circulation: Number(stats.ticketsInCirculation || 0),
        revenue_collected: Number(stats.revenueCollected || 0),
        served_tickets: stats.servedTickets || [],
        closed_at: stats.closedAt || null,
        updated_at: new Date().toISOString()
      },
      { onConflict: 'date' }
    );
  } catch {
    // Non-bloquant pour les comptes étudiants (protégé par RLS admin)
  }
}
