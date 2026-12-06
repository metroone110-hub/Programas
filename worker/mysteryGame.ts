import {
  jsonResponse,
  verifyAdminAuth,
  verifySyncToken,
  getServiceAccountTokenOptional,
  lookupFirebaseUser,
  normMat,
} from './ticketTransfer.ts';
import {
  vaultGetDoc,
  vaultListCollection,
  vaultQueryField,
  vaultPutDoc,
  vaultCommit,
  vaultGetMysteryVoteCounts,
  ConflictError,
  type VaultCommitOp,
} from './crouStore.ts';
import { emitLiveEvents } from './liveHub.ts';

const SEASONS_COL = 'mystery_seasons';
const VAULTS_COL = 'mystery_season_vaults';
const VOTES_COL = 'mystery_season_votes';

function shuffleDishesCryptographic(dishes: [string, string, string]): [string, string, string] {
  const arr = [...dishes] as [string, string, string];
  const randBuf = new Uint32Array(arr.length);
  crypto.getRandomValues(randBuf);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randBuf[i] % (i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function buildSafeSeasonId(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  const rand = buf[0].toString(36).slice(0, 6);
  return `season_${y}${m}${d}_${rand}`;
}

function sanitizePublicSeason(raw: Record<string, any>): Record<string, any> {
  const status = raw?.status === 'revealed' || raw?.status === 'archived' ? raw.status : 'active';
  const isRevealed = status === 'revealed';
  return {
    id: String(raw?.id || ''),
    seasonLabel: String(raw?.seasonLabel || ''),
    mealType: raw?.mealType === 'diner' ? 'diner' : 'dejeuner',
    status,
    cardCount: 3,
    revealedCards: isRevealed && Array.isArray(raw?.revealedCards) ? raw.revealedCards : [],
    winningDishName: isRevealed ? String(raw?.winningDishName || '') : '',
    totalVotes: isRevealed ? Number(raw?.totalVotes || 0) : 0,
    createdAt: String(raw?.createdAt || ''),
    ...(isRevealed && raw?.revealedAt ? { revealedAt: String(raw.revealedAt) } : {}),
  };
}

async function resolveVerifiedVoter(
  request: Request,
  env: any
): Promise<{ voterKey: string; voterUid: string; studentMatricule?: string } | null> {
  const syncHeader = (request.headers.get('X-Sync-Token') || '').trim();
  if (syncHeader) {
    const verified = await verifySyncToken(env, syncHeader);
    if (verified && verified.matricule) {
      const mat = normMat(verified.matricule);
      return {
        voterKey: `mat_${mat}`,
        voterUid: `mat_${mat}`,
        studentMatricule: mat,
      };
    }
  }

  const authHeader = (request.headers.get('Authorization') || '').trim();
  if (authHeader.startsWith('Bearer ')) {
    const idToken = authHeader.slice(7).trim();
    const fbUser = await lookupFirebaseUser(idToken);
    if (fbUser && fbUser.uid) {
      const matches = await vaultQueryField(env, '', 'students', 'firebaseUid', fbUser.uid, 1).catch(() => []);
      const mat = normMat(String(matches[0]?.data?.matricule || ''));
      if (mat) {
        return {
          voterKey: `mat_${mat}`,
          voterUid: fbUser.uid,
          studentMatricule: mat,
        };
      }
      return {
        voterKey: `fb_${fbUser.uid}`,
        voterUid: fbUser.uid,
      };
    }
  }

  const adminTok = (request.headers.get('X-Admin-Token') || '').trim();
  if (adminTok) {
    const adminCheck = await verifyAdminAuth(request, env, '');
    if (adminCheck.ok) {
      const tag = String(adminCheck.username || adminCheck.uid || 'admin').replace(/[^a-zA-Z0-9_-]/g, '_');
      return {
        voterKey: `adm_${tag}`,
        voterUid: `adm_${tag}`,
      };
    }
  }

  return null;
}

async function computeAdminStats(env: any, seasonId: string) {
  if (!seasonId) return null;
  const vaultDoc = await vaultGetDoc(env, '', VAULTS_COL, seasonId);
  const shuffled = vaultDoc?.data?.shuffledDishes;
  if (!Array.isArray(shuffled) || shuffled.length !== 3) {
    return null;
  }

  const counts = await vaultGetMysteryVoteCounts(env, seasonId);

  const totalVotes = counts[0] + counts[1] + counts[2];
  const slots = [0, 1, 2].map((slotIndex) => {
    const count = counts[slotIndex];
    const percent = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
    return {
      slotIndex,
      dishName: String(shuffled[slotIndex] || `Plat ${slotIndex + 1}`),
      votes: count,
      percent,
    };
  });

  const sorted = [...slots].sort((a, b) => b.votes - a.votes);
  return {
    seasonId,
    totalVotes,
    slots,
    leadingDishName: totalVotes > 0 ? sorted[0].dishName : null,
  };
}

export async function handleMysteryGameRequest(request: Request, env: any): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === '/api/mystery-game/current' && request.method === 'GET') {
    const rows = await vaultListCollection(env, '', SEASONS_COL, 50);
    const seasons = rows
      .map((r) => ({ ...(r.data || {}), id: r.docId }))
      .sort((a: any, b: any) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

    const activeOrRevealed =
      seasons.find((s: any) => s.status === 'active') ||
      seasons.find((s: any) => s.status === 'revealed') ||
      null;

    let myVote: Record<string, any> | null = null;
    if (activeOrRevealed) {
      const voter = await resolveVerifiedVoter(request, env);
      if (voter) {
        const voteDoc = await vaultGetDoc(env, '', VOTES_COL, `${activeOrRevealed.id}__${voter.voterKey}`);
        if (voteDoc?.data) {
          myVote = {
            seasonId: String(voteDoc.data.seasonId || activeOrRevealed.id),
            voterUid: String(voteDoc.data.voterUid || voter.voterUid),
            slotIndex: Number(voteDoc.data.slotIndex),
            createdAt: String(voteDoc.data.createdAt || ''),
            ...(voteDoc.data.studentMatricule ? { studentMatricule: String(voteDoc.data.studentMatricule) } : {}),
          };
        }
      }
    }

    return jsonResponse({
      success: true,
      season: activeOrRevealed ? sanitizePublicSeason(activeOrRevealed) : null,
      myVote,
    });
  }

  if (path === '/api/mystery-game/vote' && request.method === 'POST') {
    const voter = await resolveVerifiedVoter(request, env);
    if (!voter) {
      return jsonResponse(
        { success: false, error: 'Connectez-vous avec votre compte étudiant pour voter.' },
        401
      );
    }

    const body: any = await request.json().catch(() => null);
    const seasonId = String(body?.seasonId || '').trim();
    const slotIndex = Math.trunc(Number(body?.slotIndex));

    if (!seasonId || !Number.isFinite(slotIndex) || slotIndex < 0 || slotIndex > 2) {
      return jsonResponse({ success: false, error: 'Choix de carte invalide.' }, 400);
    }

    const seasonDoc = await vaultGetDoc(env, '', SEASONS_COL, seasonId);
    if (!seasonDoc?.data || seasonDoc.data.status !== 'active') {
      return jsonResponse(
        { success: false, error: 'Cette session saisonnière est fermée aux votes.' },
        409
      );
    }

    const voteId = `${seasonId}__${voter.voterKey}`;
    const votePayload = {
      seasonId,
      voterUid: voter.voterUid,
      slotIndex,
      createdAt: new Date().toISOString(),
      ...(voter.studentMatricule ? { studentMatricule: voter.studentMatricule } : {}),
    };

    try {
      await vaultPutDoc(env, VOTES_COL, voteId, votePayload, { ifNotExists: true });
    } catch (err: any) {
      if (err instanceof ConflictError || err?.alreadyExists || err?.status === 409) {
        return jsonResponse(
          { success: false, error: 'Vous avez déjà choisi votre carte pour cette saison.' },
          409
        );
      }
      throw err;
    }

    await emitLiveEvents(env, [
      {
        scope: 'admin',
        event: 'mystery:updated',
        payload: { seasonId, action: 'vote' },
      },
    ]);

    return jsonResponse({ success: true, vote: votePayload });
  }

  // Admin routes
  const oauthToken = await getServiceAccountTokenOptional(env);
  const adminCheck = await verifyAdminAuth(request, env, oauthToken);
  if (!adminCheck.ok) {
    return jsonResponse({ success: false, error: adminCheck.message }, adminCheck.status || 401);
  }

  if (path === '/api/admin/mystery-game' && request.method === 'GET') {
    const rows = await vaultListCollection(env, '', SEASONS_COL, 50);
    const seasons = rows
      .map((r) => ({ ...(r.data || {}), id: r.docId }))
      .sort((a: any, b: any) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

    const requestedSeasonId = String(url.searchParams.get('seasonId') || '').trim();
    const activeSeason = seasons.find((s: any) => s.status === 'active');
    const targetSeasonId = requestedSeasonId || activeSeason?.id || '';
    const activeStats = targetSeasonId ? await computeAdminStats(env, targetSeasonId) : null;

    return jsonResponse({
      success: true,
      seasons,
      activeStats,
    });
  }

  if (path === '/api/admin/mystery-game/launch' && request.method === 'POST') {
    const body: any = await request.json().catch(() => null);
    const seasonLabel = String(body?.seasonLabel || '').trim().slice(0, 120);
    const mealType = body?.mealType === 'diner' ? 'diner' : 'dejeuner';
    const rawDishes = Array.isArray(body?.dishes) ? body.dishes : [];
    const cleanDishes = rawDishes
      .slice(0, 3)
      .map((d: any) => String(d || '').trim().slice(0, 180)) as [string, string, string];

    if (seasonLabel.length < 2) {
      return jsonResponse({ success: false, error: 'Indiquez un nom de saison (min 2 caractères).' }, 400);
    }
    if (cleanDishes.length !== 3 || cleanDishes.some((d) => d.length < 2)) {
      return jsonResponse({ success: false, error: 'Saisissez les 3 noms de plats cachés avant de lancer.' }, 400);
    }
    if (new Set(cleanDishes.map((d) => d.toLowerCase())).size < 3) {
      return jsonResponse({ success: false, error: 'Les 3 plats cachés doivent être distincts.' }, 400);
    }

    const seasonId = buildSafeSeasonId();
    const createdAt = new Date().toISOString();
    const shuffledDishes = shuffleDishesCryptographic(cleanDishes);

    const existing = await vaultListCollection(env, '', SEASONS_COL, 50);
    const ops: VaultCommitOp[] = [];
    for (const row of existing) {
      const st = row?.data?.status;
      if (st === 'active' || st === 'revealed') {
        ops.push({
          type: 'put',
          col: SEASONS_COL,
          docId: row.docId,
          data: { ...(row.data || {}), status: 'archived' },
          merge: true,
        });
      }
    }

    const seasonDoc = {
      id: seasonId,
      seasonLabel,
      mealType,
      status: 'active',
      cardCount: 3,
      revealedCards: [],
      winningDishName: '',
      totalVotes: 0,
      createdAt,
    };

    const vaultDoc = {
      seasonId,
      shuffledDishes,
      originalInputs: cleanDishes,
      mealType,
      createdAt,
    };

    ops.push({ type: 'put', col: SEASONS_COL, docId: seasonId, data: seasonDoc });
    ops.push({ type: 'put', col: VAULTS_COL, docId: seasonId, data: vaultDoc });

    await vaultCommit(env, ops);
    await emitLiveEvents(env, [
      { scope: 'public', event: 'mystery:updated', payload: { seasonId, action: 'launch' } },
      { scope: 'admin', event: 'mystery:updated', payload: { seasonId, action: 'launch' } },
    ]);

    return jsonResponse({ success: true, season: seasonDoc });
  }

  if (path === '/api/admin/mystery-game/reveal' && request.method === 'POST') {
    const body: any = await request.json().catch(() => null);
    const seasonId = String(body?.seasonId || '').trim();
    if (!seasonId) {
      return jsonResponse({ success: false, error: 'Identifiant de saison manquant.' }, 400);
    }

    const existingSeason = await vaultGetDoc(env, '', SEASONS_COL, seasonId);
    if (!existingSeason?.data) {
      return jsonResponse({ success: false, error: 'Session saisonnière introuvable.' }, 404);
    }

    const stats = await computeAdminStats(env, seasonId);
    if (!stats || !Array.isArray(stats.slots) || stats.slots.length !== 3) {
      return jsonResponse({ success: false, error: 'Coffre secret introuvable pour cette session.' }, 404);
    }

    const sorted = [...stats.slots].sort((a, b) => b.votes - a.votes);
    const winningDishName = sorted[0]?.dishName || stats.slots[0].dishName;
    const updatedSeason = {
      ...existingSeason.data,
      id: seasonId,
      status: 'revealed',
      revealedCards: stats.slots,
      winningDishName,
      totalVotes: stats.totalVotes,
      revealedAt: new Date().toISOString(),
    };

    await vaultPutDoc(env, SEASONS_COL, seasonId, updatedSeason, { merge: true });
    await emitLiveEvents(env, [
      { scope: 'public', event: 'mystery:updated', payload: { seasonId, action: 'reveal' } },
      { scope: 'admin', event: 'mystery:updated', payload: { seasonId, action: 'reveal' } },
    ]);

    return jsonResponse({ success: true, season: updatedSeason });
  }

  if (path === '/api/admin/mystery-game/archive' && request.method === 'POST') {
    const body: any = await request.json().catch(() => null);
    const seasonId = String(body?.seasonId || '').trim();
    if (!seasonId) {
      return jsonResponse({ success: false, error: 'Identifiant de saison manquant.' }, 400);
    }

    const existingSeason = await vaultGetDoc(env, '', SEASONS_COL, seasonId);
    if (!existingSeason?.data) {
      return jsonResponse({ success: false, error: 'Session saisonnière introuvable.' }, 404);
    }

    await vaultPutDoc(
      env,
      SEASONS_COL,
      seasonId,
      { ...existingSeason.data, id: seasonId, status: 'archived' },
      { merge: true }
    );
    await emitLiveEvents(env, [
      { scope: 'public', event: 'mystery:updated', payload: { seasonId, action: 'archive' } },
      { scope: 'admin', event: 'mystery:updated', payload: { seasonId, action: 'archive' } },
    ]);

    return jsonResponse({ success: true });
  }

  return jsonResponse({ success: false, error: 'Route jeu saisonnier non reconnue.' }, 404);
}
