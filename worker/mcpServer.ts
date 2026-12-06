import { rateLimit } from './rateLimit.ts';
import {
  vaultGetDoc,
  vaultListCollection,
  vaultPutDoc,
  vaultDeleteDoc,
  vaultQueryField,
  vaultLedgerArchiveAtomic,
  vaultListStudentsSummary,
  vaultFindStudentByTicketSerial,
} from './crouStore.ts';
import {
  getServiceAccountTokenOptional,
  verifyAdminAuth,
  verifyAdminToken,
  resolveStudentDocByMatriculeAdmin,
} from './ticketTransfer.ts';
import { handleQueueRadarRequest } from './queueRadar.ts';
import { handleMysteryGameRequest } from './mysteryGame.ts';
import { emitLiveEvents, emitLiveEvent } from './liveHub.ts';
import { handleBackendApiRequest } from './backendApi.ts';
import { handlePushRequest } from './pushMessaging.ts';
import {
  handleMcpOAuthRequest,
  verifyMcpOAuthAccessToken,
  issueInternalAdminTokenForMcp,
} from './mcpOAuth.ts';

const DISHES_CACHE_KEY = 'https://dishes-cache.internal/v1/crou_dishes';
const MCP_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;
const SERVER_INFO = {
  name: 'programas-crou-mcp',
  version: '1.1.0',
  title: 'Programas · CROU Korhogo (UPGC) MCP Server',
};

const ALLOWED_MCP_ORIGINS = new Set([
  'https://programas-upgc.metroone110.workers.dev',
  'https://claude.ai',
  'https://app.claude.ai',
  'https://claude.com',
  'https://chatgpt.com',
  'https://chat.openai.com',
  'https://platform.openai.com',
  'https://inspector.modelcontextprotocol.io',
  'http://localhost:6274',
  'http://localhost:3000',
  'http://127.0.0.1:6274',
]);

function getMcpCorsHeaders(request?: Request): Record<string, string> {
  const origin = String(request?.headers.get('Origin') || '').trim();
  const isAllowed =
    ALLOWED_MCP_ORIGINS.has(origin) ||
    /^https:\/\/[a-z0-9-]+\.claude\.ai$/i.test(origin) ||
    /^https:\/\/[a-z0-9-]+\.claude\.com$/i.test(origin);
  return {
    'Access-Control-Allow-Origin': isAllowed
      ? origin
      : 'https://programas-upgc.metroone110.workers.dev',
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers':
      'Content-Type, Accept, Origin, Authorization, X-Admin-Token, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID',
    'Access-Control-Expose-Headers': 'Mcp-Session-Id, WWW-Authenticate',
    'Cache-Control': 'no-cache, no-store',
  };
}

function constantTimeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function getAbidjanDateString(date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Abidjan',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function getAbidjanLongDate(d = new Date()): string {
  return d.toLocaleDateString('fr-FR', {
    timeZone: 'Africa/Abidjan',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

function mcpJsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
  request?: Request
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...getMcpCorsHeaders(request),
      ...(extraHeaders || {}),
    },
  });
}

function jsonRpcOk(id: string | number | null, result: unknown) {
  return {
    jsonrpc: '2.0',
    id,
    result,
  };
}

function jsonRpcError(id: string | number | null, code: number, message: string, data?: unknown) {
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  };
}

function toolTextResult(data: unknown, isError = false) {
  return {
    content: [
      {
        type: 'text',
        text: typeof data === 'string' ? data : JSON.stringify(data, null, 2),
      },
    ],
    ...(typeof data === 'object' && data !== null ? { structuredContent: data } : {}),
    ...(isError ? { isError: true } : {}),
  };
}

async function verifyMcpAdminAuth(
  request: Request,
  env: any
): Promise<{ ok: boolean; actor?: string; message?: string }> {
  const authHeader = (request.headers.get('Authorization') || '').trim();
  const adminHeader = (request.headers.get('X-Admin-Token') || '').trim();
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const candidateToken = adminHeader || bearerToken;

  const configuredMcpKey = String(env?.MCP_API_KEY || '').trim();
  if (configuredMcpKey && candidateToken && constantTimeEqual(candidateToken, configuredMcpKey)) {
    return { ok: true, actor: 'mcp_api_key' };
  }

  if (candidateToken) {
    const oauthAccess = await verifyMcpOAuthAccessToken(env, candidateToken);
    if (oauthAccess) {
      return { ok: true, actor: oauthAccess.username };
    }
    const hmacAdmin = await verifyAdminToken(env, candidateToken);
    if (hmacAdmin) {
      return { ok: true, actor: hmacAdmin.username };
    }
  }

  const oauthToken = await getServiceAccountTokenOptional(env);
  const stdAdmin = await verifyAdminAuth(request, env, oauthToken);
  if (stdAdmin.ok) {
    return { ok: true, actor: stdAdmin.email || stdAdmin.username || 'admin' };
  }

  return {
    ok: false,
    message:
      'Authentification Administrateur CROU requise (OAuth 2.1 Admin ou Authorization: Bearer <adminToken>).',
  };
}

const PUBLIC_MCP_TOOLS = [
  {
    name: 'get_daily_menu',
    description:
      'Consulte les plats du jour du restaurant universitaire CROU Korhogo (UPGC), avec prix étudiant (200 FCFA), catégorie, disponibilité et service (déjeuner / dîner).',
    annotations: {
      title: 'Menu du jour CROU Korhogo',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        mealType: {
          type: 'string',
          enum: ['dejeuner', 'diner', 'all'],
          description: 'Filtrer par service (dejeuner, diner ou all). Défaut: all.',
        },
        canteenId: {
          type: 'string',
          description: 'Identifiant facultatif du restaurant (ex: resto-upgc-1).',
        },
        availableOnly: {
          type: 'boolean',
          description: 'Si true, ne retourne que les plats actuellement disponibles.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_canteens_status',
    description:
      'Liste les restaurants universitaires CROU Korhogo (UPGC) avec statut (ouvert/fermé), niveau d’affluence, temps d’attente et horaires.',
    annotations: {
      title: 'Statut des cantines CROU',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'get_live_queue_radar',
    description:
      'Récupère l’affluence en temps réel (Radar 65m) sur les cantines CROU Korhogo : nombre d’étudiants dans la file, attente estimée et cadence de scan.',
    annotations: {
      title: 'Radar file d’attente en direct',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'get_mystery_dish_game',
    description:
      'Consulte la session active ou récente du jeu « Plat Mystère » des étudiants UPGC.',
    annotations: {
      title: 'Jeu Plat Mystère',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
];

const ADMIN_MCP_TOOLS = [
  {
    name: 'admin_get_daily_ledger',
    description:
      'Consulte le registre comptable CROU du jour (tickets vendus, repas validés/scannés, chiffre d’affaires FCFA, tickets en circulation) et les archives récentes.',
    annotations: {
      title: 'Registre comptable CROU (Admin)',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        date: {
          type: 'string',
          description: 'Date YYYY-MM-DD (fuseau Abidjan). Défaut: aujourd’hui.',
        },
        includeArchives: {
          type: 'boolean',
          description: 'Inclure les dernières journées archivées.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'admin_archive_ledger',
    description:
      'Clôture et archive la journée comptable actuelle du Resto U CROU puis réinitialise les compteurs pour le nouveau service.',
    annotations: {
      title: 'Clôturer et archiver la caisse (Admin)',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'admin_get_fraud_logs',
    description:
      'Consulte les dernières alertes sécurité et tentatives suspectes (blocages PIN, anomalies de scan QR).',
    annotations: {
      title: 'Alertes sécurité CROU (Admin)',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'number',
          description: 'Nombre maximum de logs à retourner (1 à 100). Défaut: 25.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'admin_list_students',
    description:
      'Liste ou recherche les comptes étudiants UPGC inscrits (statistiques globales, comptes bloqués, tickets valides, sans données secrètes).',
    annotations: {
      title: 'Liste des étudiants UPGC (Admin)',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Filtre facultatif par nom, matricule ou email.',
        },
        blockedOnly: {
          type: 'boolean',
          description: 'Si true, retourne uniquement les comptes bloqués.',
        },
        limit: {
          type: 'number',
          description: 'Nombre max de profils détaillés (1 à 100). Défaut: 30.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'admin_lookup_student',
    description:
      'Recherche un étudiant UPGC par son numéro de matricule (solde tickets, liste des tickets récents, campus, statut de blocage, sans données secrètes).',
    annotations: {
      title: 'Recherche étudiant UPGC (Admin)',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        matricule: {
          type: 'string',
          description: 'Numéro de matricule étudiant UPGC.',
        },
      },
      required: ['matricule'],
      additionalProperties: false,
    },
  },
  {
    name: 'admin_check_ticket',
    description:
      'Vérifie en lecture seule si un numéro de ticket repas (ex: CROUK-2026-592209) existe et s’il est encore valide, déjà scanné/utilisé ou inexistant, sans le consommer.',
    annotations: {
      title: 'Vérifier validité d’un ticket (Admin)',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        ticketNumber: {
          type: 'string',
          description: 'Numéro du ticket (ex: CROUK-2026-592209) ou contenu brut du QR.',
        },
      },
      required: ['ticketNumber'],
      additionalProperties: false,
    },
  },
  {
    name: 'admin_manage_student',
    description:
      'Effectue une action administrative sur un compte étudiant UPGC : attribuer des tickets gratuits (grant_tickets), débloquer (unblock), réinitialiser le PIN (reset_pin) ou bloquer (block).',
    annotations: {
      title: 'Gestion compte étudiant (Admin)',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        matricule: {
          type: 'string',
          description: 'Numéro de matricule étudiant UPGC.',
        },
        action: {
          type: 'string',
          enum: ['grant_tickets', 'unblock', 'reset_pin', 'block'],
          description: 'Action admin à exécuter.',
        },
        quantity: {
          type: 'number',
          description: 'Nombre de tickets à attribuer (1 à 20) pour action=grant_tickets.',
        },
        reason: {
          type: 'string',
          description: 'Motif facultatif pour action=block.',
        },
      },
      required: ['matricule', 'action'],
      additionalProperties: false,
    },
  },
  {
    name: 'admin_upsert_dish',
    description:
      'Ajoute un nouveau plat au menu CROU ou modifie un plat existant (nom, description, prix, imageUrl/lien photo du repas, disponibilité, service), puis diffuse la mise à jour en temps réel aux étudiants.',
    annotations: {
      title: 'Créer ou modifier un plat (Admin)',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Identifiant du plat existant à modifier (généré automatiquement si absent lors d’une création).',
        },
        name: {
          type: 'string',
          description: 'Nom du plat (requis à la création ; facultatif si id est fourni pour modifier par ex. imageUrl).',
        },
        description: {
          type: 'string',
          description: 'Description courte du plat.',
        },
        imageUrl: {
          type: 'string',
          description: 'Lien HTTPS (https://...) ou chemin (/assets/...) vers la photo du repas.',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Étiquettes facultatives du plat.',
        },
        category: {
          type: 'string',
          enum: ['plat_principal', 'entree', 'dessert', 'boisson'],
          description: 'Catégorie du plat. Défaut: plat_principal.',
        },
        mealType: {
          type: 'string',
          enum: ['dejeuner', 'diner'],
          description: 'Service concerné : dejeuner ou diner.',
        },
        price: {
          type: 'number',
          description: 'Prix étudiant en FCFA (défaut: 200).',
        },
        regularPrice: {
          type: 'number',
          description: 'Prix normal indicatif en FCFA (défaut: 500).',
        },
        canteenId: {
          type: 'string',
          description: 'ID cantine ou "all". Défaut: all.',
        },
        isAvailable: {
          type: 'boolean',
          description: 'Disponibilité immédiate. Défaut: true.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'admin_set_dish_availability',
    description:
      'Active ou désactive rapidement un plat du menu du jour (disponible / épuisé) et diffuse la mise à jour en direct aux étudiants.',
    annotations: {
      title: 'Disponibilité d’un plat (Admin)',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        dishId: {
          type: 'string',
          description: 'Identifiant du plat dans crou_dishes.',
        },
        isAvailable: {
          type: 'boolean',
          description: 'true pour rendre disponible, false pour marquer épuisé.',
        },
      },
      required: ['dishId', 'isAvailable'],
      additionalProperties: false,
    },
  },
  {
    name: 'admin_delete_dish',
    description:
      'Supprime définitivement un plat du menu du jour et met à jour l’affichage étudiant.',
    annotations: {
      title: 'Supprimer un plat (Admin)',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        dishId: {
          type: 'string',
          description: 'Identifiant du plat à supprimer.',
        },
      },
      required: ['dishId'],
      additionalProperties: false,
    },
  },
  {
    name: 'admin_update_canteen',
    description:
      'Met à jour l’état d’un restaurant universitaire CROU (ouvert, fermé, bientôt ouvert, niveau d’affluence, temps d’attente ou horaires).',
    annotations: {
      title: 'Gérer une cantine CROU (Admin)',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Identifiant de la cantine (ex: resto-upgc-1).',
        },
        status: {
          type: 'string',
          enum: ['ouvert', 'ferme', 'bientot_ouvert'],
          description: 'Statut du restaurant.',
        },
        crowdLevel: {
          type: 'string',
          enum: ['faible', 'moyen', 'eleve'],
          description: 'Niveau d’affluence affiché.',
        },
        waitingTimeMinutes: {
          type: 'number',
          description: 'Temps d’attente estimé en minutes.',
        },
        openingHoursDejeuner: {
          type: 'string',
          description: 'Horaires déjeuner (ex: 11h30 - 14h30).',
        },
        openingHoursDiner: {
          type: 'string',
          description: 'Horaires dîner (ex: 18h30 - 21h30).',
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'admin_broadcast_push',
    description:
      'Envoie une notification push officielle à tous les étudiants abonnés sur l’application Programas (annonce menu, ouverture, alerte service).',
    annotations: {
      title: 'Envoyer une annonce Push (Admin)',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Titre court de la notification (max 120 caractères).',
        },
        body: {
          type: 'string',
          description: 'Contenu du message (max 320 caractères).',
        },
        url: {
          type: 'string',
          description: 'Chemin relatif d’ouverture (défaut: "/").',
        },
      },
      required: ['title', 'body'],
      additionalProperties: false,
    },
  },
];

const ALL_MCP_TOOLS = [...PUBLIC_MCP_TOOLS, ...ADMIN_MCP_TOOLS];

const MCP_RESOURCES = [
  {
    uri: 'programas://menu/today',
    name: 'Menu du jour CROU Korhogo',
    description: 'Liste en direct des plats du jour disponibles à l’UPGC Korhogo.',
    mimeType: 'application/json',
  },
  {
    uri: 'programas://canteens/list',
    name: 'Restaurants universitaires CROU',
    description: 'Statut, horaires et informations des cantines CROU Korhogo.',
    mimeType: 'application/json',
  },
  {
    uri: 'programas://queue/live',
    name: 'Radar d’affluence 65m en direct',
    description: 'Nombre d’étudiants présents dans les files d’attente en temps réel.',
    mimeType: 'application/json',
  },
  {
    uri: 'programas://platform/info',
    name: 'Informations officielles Programas',
    description: 'Tarif étudiant, campus, moyens de paiement et fonctionnement des tickets QR.',
    mimeType: 'application/json',
  },
];

const MCP_PROMPTS = [
  {
    name: 'resume_service_crou',
    description: 'Génère un point complet pour un étudiant : plats disponibles, restaurants ouverts et affluence en direct.',
    arguments: [
      {
        name: 'mealType',
        description: 'Service ciblé : dejeuner ou diner (optionnel)',
        required: false,
      },
    ],
  },
  {
    name: 'audit_cantine_admin',
    description: 'Synthèse direction CROU : ventes du jour, affluence actuelle et alertes sécurité.',
    arguments: [],
  },
];

async function fetchDishesList(env: any, filters?: { mealType?: string; canteenId?: string; availableOnly?: boolean }) {
  const oauthToken = await getServiceAccountTokenOptional(env);
  const rows = await vaultListCollection(env, oauthToken, 'crou_dishes', 500);
  let dishes = rows.map(({ docId, data }) => {
    const d = data || {};
    const rawMeal = String(d.mealType || '').toLowerCase();
    const rawCat = String(d.category || '').toLowerCase();
    return {
      id: String(d.id || docId),
      name: String(d.name || 'Plat CROU'),
      description: String(d.description || ''),
      category:
        rawCat === 'entree' || rawCat === 'dessert' || rawCat === 'boisson'
          ? rawCat
          : 'plat_principal',
      priceFcfa: typeof d.price === 'number' ? d.price : Number(d.price || 200),
      regularPriceFcfa: typeof d.regularPrice === 'number' ? d.regularPrice : Number(d.regularPrice || 500),
      mealType: rawMeal === 'diner' || rawMeal === 'soir' ? 'diner' : 'dejeuner',
      imageUrl: String(d.imageUrl || ''),
      isAvailable: d.isAvailable !== false,
      canteenId: String(d.canteenId || 'all'),
      rating: typeof d.rating === 'number' ? d.rating : 5.0,
    };
  });

  if (filters?.mealType === 'dejeuner' || filters?.mealType === 'diner') {
    dishes = dishes.filter((d) => d.mealType === filters.mealType);
  }
  if (filters?.canteenId && filters.canteenId !== 'all') {
    dishes = dishes.filter((d) => d.canteenId === 'all' || d.canteenId === filters.canteenId);
  }
  if (filters?.availableOnly === true) {
    dishes = dishes.filter((d) => d.isAvailable);
  }
  return dishes;
}

async function fetchCanteensList(env: any) {
  const rows = await vaultListCollection(env, '', 'canteens', 50);
  return rows.map((r) => ({ id: r.docId, ...(r.data || {}) }));
}

async function fetchQueueSummary(env: any) {
  const res = await handleQueueRadarRequest(
    new Request('https://programas-upgc.metroone110.workers.dev/api/queue/summary'),
    env
  );
  if (!res) return { error: 'Radar indisponible.' };
  return await res.json().catch(() => ({ error: 'Réponse radar invalide.' }));
}

async function invalidateDishesCache() {
  try {
    if (typeof caches !== 'undefined' && (caches as any).default) {
      await (caches as any).default.delete(DISHES_CACHE_KEY);
    }
  } catch {}
}

function validateSafeDishImageUrl(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  const s = String(raw ?? '').trim();
  if (!s) return { ok: true, value: '' };
  if (s.length > 1000) {
    return { ok: false, error: 'URL d’image trop longue (max 1000 caractères).' };
  }
  if (s.startsWith('/') && !s.startsWith('//')) {
    return { ok: true, value: s };
  }
  try {
    const parsed = new URL(s);
    if (parsed.protocol === 'https:') {
      return { ok: true, value: parsed.toString() };
    }
  } catch {}
  return {
    ok: false,
    error: 'Lien d’image invalide : utilisez uniquement une URL https:// ou un chemin relatif commençant par /.',
  };
}

function extractTicketSerial(rawInput: string): string {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('{')) {
    try {
      const parsed: any = JSON.parse(trimmed);
      const fromJson = String(parsed?.tkt || parsed?.ticketNumber || parsed?.id || '').trim().toUpperCase();
      if (fromJson) return fromJson;
    } catch {}
  }
  return trimmed.toUpperCase();
}

async function buildInternalAdminSubRequest(
  path: string,
  env: any,
  actor: string,
  sourceRequest: Request,
  bodyObj?: unknown
): Promise<Request> {
  const internalToken = await issueInternalAdminTokenForMcp(env, actor || 'crouk_admin');
  return new Request(`https://programas-upgc.metroone110.workers.dev${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Admin-Token': internalToken,
      'CF-Connecting-IP': sourceRequest.headers.get('CF-Connecting-IP') || '127.0.0.1',
    },
    body: JSON.stringify(bodyObj ?? {}),
  });
}

async function executeMcpTool(
  name: string,
  args: Record<string, any>,
  request: Request,
  env: any,
  isPublicOnly: boolean
) {
  if (name === 'get_daily_menu') {
    const mealType = typeof args.mealType === 'string' ? args.mealType : 'all';
    const canteenId = typeof args.canteenId === 'string' ? args.canteenId.slice(0, 80) : undefined;
    const availableOnly = args.availableOnly === true;
    const dishes = await fetchDishesList(env, { mealType, canteenId, availableOnly });
    return toolTextResult({ count: dishes.length, dishes });
  }

  if (name === 'get_canteens_status') {
    const canteens = await fetchCanteensList(env);
    return toolTextResult({ count: canteens.length, canteens });
  }

  if (name === 'get_live_queue_radar') {
    const summary = await fetchQueueSummary(env);
    return toolTextResult(summary);
  }

  if (name === 'get_mystery_dish_game') {
    const res = await handleMysteryGameRequest(
      new Request('https://programas-upgc.metroone110.workers.dev/api/mystery-game/current'),
      env
    );
    if (!res) {
      return toolTextResult({ error: 'Module Plat Mystère indisponible.' }, true);
    }
    const payload = await res.json().catch(() => ({}));
    return toolTextResult(payload);
  }

  if (isPublicOnly) {
    return toolTextResult({ error: 'Outil Admin non disponible sur l’endpoint public.' }, true);
  }

  const isAdminTool = ADMIN_MCP_TOOLS.some((t) => t.name === name);
  if (!isAdminTool) return null;

  const adminCheck = await verifyMcpAdminAuth(request, env);
  if (!adminCheck.ok) {
    return toolTextResult({ error: adminCheck.message }, true);
  }

  const actor = adminCheck.actor || 'crouk_admin';
  const oauthToken = await getServiceAccountTokenOptional(env);

  if (name === 'admin_get_daily_ledger') {
    const requestedDate = typeof args.date === 'string' ? args.date.trim() : '';
    const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(requestedDate)
      ? requestedDate
      : getAbidjanDateString();
    const ledgerDoc = await vaultGetDoc(env, oauthToken, 'daily_ledgers', targetDate);
    const ledger = ledgerDoc?.data || {
      date: targetDate,
      totalTicketsSold: 0,
      mealsValidated: 0,
      ticketsInCirculation: 0,
      revenueCollected: 0,
    };
    let archives: any[] = [];
    if (args.includeArchives === true) {
      const archiveDocs = await vaultListCollection(env, oauthToken, 'daily_archives', 30);
      archives = archiveDocs
        .map((d) => d.data)
        .sort((a, b) => String(b?.date || '').localeCompare(String(a?.date || '')));
    }
    return toolTextResult({ date: targetDate, ledger, ...(args.includeArchives ? { archives } : {}) });
  }

  if (name === 'admin_archive_ledger') {
    const todayStr = getAbidjanDateString();
    const archivedRes = await vaultLedgerArchiveAtomic(env, {
      dateStr: todayStr,
      formattedDate: getAbidjanLongDate(),
    });
    await emitLiveEvent(env, {
      scope: 'admin',
      event: 'ledger:updated',
      versionChannel: 'ledger',
      payload: { action: 'archive_today', actor: `mcp:${actor}` },
    });
    return toolTextResult({
      success: true,
      archived: archivedRes?.archived || null,
      newLedger: archivedRes?.ledger || null,
    });
  }

  if (name === 'admin_get_fraud_logs') {
    const limit = Math.max(1, Math.min(100, Math.floor(Number(args.limit || 25))));
    const docs = await vaultListCollection(env, oauthToken, 'fraud_logs', 200);
    const logs = docs.map((d) => d.data).slice(0, limit);
    return toolTextResult({ count: logs.length, logs });
  }

  if (name === 'admin_list_students') {
    const query = String(args.query || '').trim().toLowerCase();
    const blockedOnly = args.blockedOnly === true;
    const limit = Math.max(1, Math.min(100, Math.floor(Number(args.limit || 30))));

    const summary = await vaultListStudentsSummary(env, oauthToken, {
      limit: 25000,
      includeTicketsMode: 'none',
    });

    const mapped = summary.students.map((d: any) => ({
      matricule: String(d.matricule || d.uid).trim().toUpperCase(),
      displayName: String(d.displayName || `Étudiant ${d.matricule || ''}`),
      email: d.email ? String(d.email) : undefined,
      phone: d.phone ? String(d.phone) : undefined,
      campus: String(d.campus || 'Campus UPGC Korhogo'),
      isBlocked: Boolean(d.isBlocked),
      blockedReason: d.blockedReason ? String(d.blockedReason) : undefined,
      validTicketsCount: Number(d.ticketCounts?.valid ?? 0),
      usedTicketsCount: Number(d.ticketCounts?.used ?? 0),
      lastSync: d.lastSync || null,
    }));

    let filtered = mapped;
    if (blockedOnly) {
      filtered = filtered.filter((s) => s.isBlocked);
    }
    if (query) {
      filtered = filtered.filter(
        (s) =>
          s.matricule.toLowerCase().includes(query) ||
          s.displayName.toLowerCase().includes(query) ||
          String(s.email || '').toLowerCase().includes(query)
      );
    }

    return toolTextResult({
      summary: {
        totalStudents: summary.totalStudents,
        totalBlocked: summary.totalBlocked,
        totalValidTicketsInAccounts: summary.totalValidTicketsInAccounts,
        matchedCount: filtered.length,
      },
      students: filtered.slice(0, limit),
    });
  }

  if (name === 'admin_lookup_student') {
    const mat = String(args.matricule || '').trim().toUpperCase();
    if (!mat || mat.length < 3 || mat.length > 60) {
      return toolTextResult({ error: 'Matricule invalide.' }, true);
    }
    const { studentDoc } = await resolveStudentDocByMatriculeAdmin(env, oauthToken, mat);
    if (!studentDoc) {
      return toolTextResult({ found: false, matricule: mat });
    }
    const d = studentDoc.data || {};
    const tickets = Array.isArray(d.savedTickets) ? d.savedTickets : [];
    const validTickets = tickets.filter((t: any) => t?.status === 'valid').length;
    const usedTickets = tickets.filter((t: any) => t?.status === 'used').length;
    const recentTickets = tickets.slice(0, 20).map((t: any) => ({
      ticketNumber: String(t?.ticketNumber || t?.id || ''),
      status: String(t?.status || 'valid'),
      dishName: String(t?.dishName || 'Ticket Repas CROU'),
      mealType: String(t?.mealType || 'dejeuner'),
      date: String(t?.date || ''),
      purchaseTime: String(t?.purchaseTime || ''),
      usedTime: t?.usedTime ? String(t.usedTime) : undefined,
    }));
    return toolTextResult({
      found: true,
      student: {
        matricule: String(d.matricule || studentDoc.docId).toUpperCase(),
        displayName: String(d.displayName || ''),
        campus: String(d.campus || 'Campus UPGC Korhogo'),
        email: d.email ? String(d.email) : undefined,
        phone: d.phone ? String(d.phone) : undefined,
        isBlocked: Boolean(d.isBlocked),
        blockedReason: d.blockedReason ? String(d.blockedReason) : undefined,
        pinFails: Number(d.pinFails || 0),
        validTicketsCount: validTickets,
        usedTicketsCount: usedTickets,
        totalTicketsCount: tickets.length,
        lastSync: d.lastSync || null,
        recentTickets,
      },
    });
  }

  if (name === 'admin_check_ticket') {
    const cleanTicketNo = extractTicketSerial(String(args.ticketNumber || ''));
    if (!cleanTicketNo || cleanTicketNo.length < 4 || cleanTicketNo.length > 100) {
      return toolTextResult({ error: 'Numéro de ticket invalide.' }, true);
    }

    const scanDoc = await vaultGetDoc(env, oauthToken, 'ticket_scans', cleanTicketNo);

    let ticketDoc = await vaultGetDoc(env, oauthToken, 'tickets', cleanTicketNo);
    if (!ticketDoc) {
      const byNum = await vaultQueryField(env, oauthToken, 'tickets', 'ticketNumber', cleanTicketNo, 2);
      if (byNum.length > 0) ticketDoc = byNum[0];
    }

    let ticketData: Record<string, any> | null = ticketDoc?.data || null;
    if (!ticketData) {
      const hit = await vaultFindStudentByTicketSerial(env, oauthToken, cleanTicketNo);
      if (hit.ticket) {
        ticketData = hit.ticket;
      }
    }

    if (!ticketData && !scanDoc) {
      return toolTextResult({
        found: false,
        isValid: false,
        status: 'not_found',
        ticketNumber: cleanTicketNo,
        message: `Aucun ticket "${cleanTicketNo}" trouvé dans la base Programas CROU.`,
      });
    }

    const alreadyScanned = Boolean(scanDoc);
    const rawStatus = alreadyScanned ? 'used' : String(ticketData?.status || 'valid').toLowerCase();
    const isValid = !alreadyScanned && rawStatus === 'valid';

    return toolTextResult({
      found: true,
      isValid,
      status: isValid ? 'valid' : rawStatus === 'cancelled' ? 'cancelled' : 'used',
      alreadyScanned,
      ticketNumber: String(ticketData?.ticketNumber || cleanTicketNo).toUpperCase(),
      studentMatricule: String(ticketData?.studentMatricule || scanDoc?.data?.studentMatricule || ''),
      studentName: String(ticketData?.studentName || scanDoc?.data?.studentName || 'Étudiant UPGC'),
      dishName: String(ticketData?.dishName || scanDoc?.data?.dishName || 'Ticket Repas CROU'),
      mealType: String(ticketData?.mealType || 'dejeuner'),
      canteenName: String(ticketData?.canteenName || 'Restaurant Universitaire UPGC'),
      priceFcfa: Number(ticketData?.price ?? 200),
      date: String(ticketData?.date || ''),
      purchaseTime: String(ticketData?.purchaseTime || ''),
      usedTime: scanDoc?.data?.scannedTime || ticketData?.usedTime || null,
      scannedAt: scanDoc?.data?.scannedAt || ticketData?.usedAt || null,
      qrSigned: Boolean(ticketData?.qrSignature || (ticketData?.qrVersion && Number(ticketData.qrVersion) >= 2)),
    });
  }

  if (name === 'admin_manage_student') {
    const mat = String(args.matricule || '').trim().toUpperCase();
    const action = String(args.action || '').trim();
    if (!mat || mat.length < 3 || mat.length > 60) {
      return toolTextResult({ error: 'Matricule invalide.' }, true);
    }

    if (action === 'block') {
      const { studentDoc } = await resolveStudentDocByMatriculeAdmin(env, oauthToken, mat);
      if (!studentDoc) {
        return toolTextResult({ error: `Compte étudiant ${mat} introuvable.` }, true);
      }
      const canonicalMat = String(studentDoc.data?.matricule || mat).toUpperCase();
      const reason = String(args.reason || 'Blocage administratif via MCP').trim().slice(0, 200);
      const nowIso = new Date().toISOString();
      await vaultPutDoc(
        env,
        'students',
        studentDoc.docId,
        {
          isBlocked: true,
          blockedReason: reason,
          blockedAt: nowIso,
          lastSync: nowIso,
        },
        { merge: true }
      );
      await emitLiveEvents(env, [
        { scope: 'student', matricule: canonicalMat, event: 'profile:updated', payload: { isBlocked: true } },
        { scope: 'admin', event: 'students:updated', versionChannel: 'students', payload: { matricule: canonicalMat } },
      ]);
      return toolTextResult({ success: true, matricule: canonicalMat, isBlocked: true, reason });
    }

    if (action === 'grant_tickets' || action === 'unblock' || action === 'reset_pin') {
      const qty = Math.max(1, Math.min(20, Math.floor(Number(args.quantity || 1))));
      const subReq = await buildInternalAdminSubRequest(
        '/api/admin/student-action',
        env,
        actor,
        request,
        { matricule: mat, action, ...(action === 'grant_tickets' ? { quantity: qty } : {}) }
      );
      const res = await handleBackendApiRequest(subReq, env);
      const payload: any = res ? await res.json().catch(() => ({})) : { error: 'Action indisponible.' };
      if (!res || !res.ok || payload?.success === false) {
        return toolTextResult({ error: payload?.error || 'Échec action étudiant.' }, true);
      }
      return toolTextResult({
        success: true,
        matricule: mat,
        action,
        message: payload.message,
        ...(payload.generatedTickets
          ? { issuedTicketNumbers: payload.generatedTickets.map((t: any) => t.ticketNumber) }
          : {}),
      });
    }

    return toolTextResult({ error: 'Action non reconnue.' }, true);
  }

  if (name === 'admin_upsert_dish') {
    const requestedId = String(args.id || '').trim().slice(0, 120);
    const existing = requestedId ? await vaultGetDoc(env, oauthToken, 'crou_dishes', requestedId) : null;
    const prev = existing?.data || {};

    const rawName = String(args.name !== undefined ? args.name : prev.name || '').trim().slice(0, 120);
    if (!rawName) {
      return toolTextResult({ error: 'Le nom du plat est requis pour créer un nouveau plat.' }, true);
    }

    let nextImageUrl = String(prev.imageUrl || '');
    if (args.imageUrl !== undefined) {
      const checkedImg = validateSafeDishImageUrl(args.imageUrl);
      if (!checkedImg.ok) {
        return toolTextResult({ error: checkedImg.error }, true);
      }
      nextImageUrl = checkedImg.value;
    }

    const slug = rawName
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48);
    const dishId = requestedId || `dish-${slug || Date.now()}-${Date.now().toString(36).slice(-4)}`;

    const cleanMeal =
      args.mealType === 'diner' || args.mealType === 'dejeuner'
        ? args.mealType
        : prev.mealType === 'diner'
        ? 'diner'
        : 'dejeuner';
    const cleanCat =
      args.category === 'entree' || args.category === 'dessert' || args.category === 'boisson' || args.category === 'plat_principal'
        ? args.category
        : prev.category || 'plat_principal';
    const cleanTags = Array.isArray(args.tags)
      ? args.tags.map((t: any) => String(t || '').trim().slice(0, 40)).filter(Boolean).slice(0, 8)
      : Array.isArray(prev.tags) && prev.tags.length
      ? prev.tags
      : ['Distribution Officielle', 'Resto U'];

    const saved = {
      id: dishId,
      name: rawName,
      description: args.description !== undefined ? String(args.description).slice(0, 400) : String(prev.description || ''),
      category: cleanCat,
      price: args.price !== undefined ? Math.max(0, Math.round(Number(args.price))) : Number(prev.price || 200),
      regularPrice:
        args.regularPrice !== undefined ? Math.max(0, Math.round(Number(args.regularPrice))) : Number(prev.regularPrice || 500),
      mealType: cleanMeal,
      imageUrl: nextImageUrl,
      isAvailable: args.isAvailable !== undefined ? Boolean(args.isAvailable) : prev.isAvailable !== false,
      canteenId: args.canteenId ? String(args.canteenId).slice(0, 80) : String(prev.canteenId || 'all'),
      tags: cleanTags,
      rating: Number(prev.rating || 5.0),
      ratingCount: Math.round(Number(prev.ratingCount || 1)),
      updatedAt: new Date().toISOString(),
      updatedBy: `mcp:${actor}`,
    };

    await vaultPutDoc(env, 'crou_dishes', dishId, saved);
    await invalidateDishesCache();
    await emitLiveEvents(env, [
      { scope: 'public', event: 'dishes:updated', versionChannel: 'dishes', payload: { action: 'upsert', dishId } },
      { scope: 'admin', event: 'dishes:updated', versionChannel: 'dishes', payload: { action: 'upsert', dishId } },
    ]);

    return toolTextResult({ success: true, created: !existing, dish: saved });
  }

  if (name === 'admin_set_dish_availability') {
    const dishId = String(args.dishId || '').trim().slice(0, 120);
    if (!dishId || typeof args.isAvailable !== 'boolean') {
      return toolTextResult({ error: 'dishId et isAvailable (boolean) requis.' }, true);
    }
    const existing = await vaultGetDoc(env, oauthToken, 'crou_dishes', dishId);
    if (!existing) {
      return toolTextResult({ error: `Plat "${dishId}" introuvable.` }, true);
    }
    const updated = {
      ...(existing.data || {}),
      id: existing.data?.id || dishId,
      isAvailable: args.isAvailable,
      updatedAt: new Date().toISOString(),
      updatedBy: `mcp:${actor}`,
    };
    await vaultPutDoc(env, 'crou_dishes', dishId, updated);
    await invalidateDishesCache();
    await emitLiveEvents(env, [
      {
        scope: 'public',
        event: 'dishes:updated',
        versionChannel: 'dishes',
        payload: { dishId, isAvailable: args.isAvailable },
      },
      {
        scope: 'admin',
        event: 'dishes:updated',
        versionChannel: 'dishes',
        payload: { dishId, isAvailable: args.isAvailable },
      },
    ]);
    return toolTextResult({
      success: true,
      dishId,
      name: String(updated.name || dishId),
      isAvailable: args.isAvailable,
    });
  }

  if (name === 'admin_delete_dish') {
    const dishId = String(args.dishId || '').trim().slice(0, 120);
    if (!dishId) {
      return toolTextResult({ error: 'dishId requis.' }, true);
    }
    const existing = await vaultGetDoc(env, oauthToken, 'crou_dishes', dishId);
    if (!existing) {
      return toolTextResult({ error: `Plat "${dishId}" introuvable.` }, true);
    }
    await vaultDeleteDoc(env, 'crou_dishes', dishId);
    await invalidateDishesCache();
    await emitLiveEvents(env, [
      { scope: 'public', event: 'dishes:updated', versionChannel: 'dishes', payload: { action: 'delete', dishId } },
      { scope: 'admin', event: 'dishes:updated', versionChannel: 'dishes', payload: { action: 'delete', dishId } },
    ]);
    return toolTextResult({ success: true, deletedDishId: dishId, name: String(existing.data?.name || dishId) });
  }

  if (name === 'admin_update_canteen') {
    const canteenId = String(args.id || '').trim().slice(0, 80);
    if (!canteenId) {
      return toolTextResult({ error: 'id de cantine requis.' }, true);
    }
    const existing = await vaultGetDoc(env, '', 'canteens', canteenId);
    const prev = existing?.data || {};
    const mergedPayload = {
      id: canteenId,
      name: prev.name || canteenId,
      campus: prev.campus || 'Campus UPGC Korhogo',
      city: prev.city || 'Korhogo',
      status: args.status || prev.status || 'ouvert',
      crowdLevel: args.crowdLevel || prev.crowdLevel || 'faible',
      waitingTimeMinutes:
        args.waitingTimeMinutes !== undefined ? Number(args.waitingTimeMinutes) : Number(prev.waitingTimeMinutes ?? 5),
      openingHoursDejeuner: args.openingHoursDejeuner || prev.openingHoursDejeuner || '11h30 - 14h30',
      openingHoursDiner: args.openingHoursDiner || prev.openingHoursDiner || '18h30 - 21h30',
      address: prev.address || '',
      lat: Number(prev.lat || 9.4174875),
      lng: Number(prev.lng || -5.6225469),
    };
    const subReq = await buildInternalAdminSubRequest('/api/admin/canteens', env, actor, request, mergedPayload);
    const res = await handleBackendApiRequest(subReq, env);
    const payload: any = res ? await res.json().catch(() => ({})) : { error: 'Service cantine indisponible.' };
    if (!res || !res.ok || payload?.success === false) {
      return toolTextResult({ error: payload?.error || 'Échec mise à jour cantine.' }, true);
    }
    return toolTextResult({ success: true, canteen: payload.canteen || mergedPayload });
  }

  if (name === 'admin_broadcast_push') {
    const title = String(args.title || '').trim().slice(0, 120);
    const bodyText = String(args.body || '').trim().slice(0, 320);
    const targetUrl = typeof args.url === 'string' && args.url.startsWith('/') ? args.url : '/';
    if (!title || !bodyText) {
      return toolTextResult({ error: 'title et body sont requis.' }, true);
    }
    const subReq = await buildInternalAdminSubRequest('/api/push/broadcast', env, actor, request, {
      title,
      body: bodyText,
      url: targetUrl,
    });
    const res = await handlePushRequest(subReq, env);
    const payload: any = res ? await res.json().catch(() => ({})) : { error: 'Service push indisponible.' };
    if (!res || !res.ok || payload?.success === false) {
      return toolTextResult({ error: payload?.error || 'Échec envoi notification push.' }, true);
    }
    return toolTextResult({ success: true, ...payload });
  }

  return null;
}

async function readMcpResource(uri: string, env: any) {
  if (uri === 'programas://menu/today') {
    const dishes = await fetchDishesList(env);
    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify({ dishes }, null, 2),
        },
      ],
    };
  }
  if (uri === 'programas://canteens/list') {
    const canteens = await fetchCanteensList(env);
    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify({ canteens }, null, 2),
        },
      ],
    };
  }
  if (uri === 'programas://queue/live') {
    const summary = await fetchQueueSummary(env);
    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify(summary, null, 2),
        },
      ],
    };
  }
  if (uri === 'programas://platform/info') {
    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify(
            {
              app: 'Programas',
              organization: 'CROU Korhogo — Université Peleforo Gbon Coulibaly (UPGC)',
              ticketPriceFcfa: 200,
              currency: 'XOF',
              paymentMethods: ['Wave', 'Orange Money', 'MTN MoMo', 'Moov Money'],
              security: ['QR dynamique HMAC-SHA256', 'Cloudflare Turnstile', 'WebAuthn Passkey Admin', 'OAuth 2.1 PKCE MCP'],
              mcpEndpoint: 'https://programas-upgc.metroone110.workers.dev/api/mcp',
            },
            null,
            2
          ),
        },
      ],
    };
  }
  return null;
}

async function handleJsonRpcMessage(
  msg: any,
  request: Request,
  env: any,
  isPublicOnly: boolean
): Promise<Record<string, any> | null> {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return jsonRpcError(msg?.id ?? null, -32600, 'Requête JSON-RPC 2.0 invalide.');
  }

  const hasId = msg.id !== undefined && msg.id !== null;
  const id = hasId ? msg.id : null;
  const method = msg.method;
  const params = msg.params && typeof msg.params === 'object' ? msg.params : {};

  if (method.startsWith('notifications/') || (!hasId && method === 'initialized')) {
    return null;
  }

  if (method === 'initialize') {
    const clientVer = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
    const negotiated = (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(clientVer)
      ? clientVer
      : MCP_PROTOCOL_VERSIONS[0];
    return jsonRpcOk(id, {
      protocolVersion: negotiated,
      capabilities: {
        tools: { listChanged: false },
        resources: { subscribe: false, listChanged: false },
        prompts: { listChanged: false },
      },
      serverInfo: SERVER_INFO,
      instructions: isPublicOnly
        ? 'Serveur MCP public de Programas (CROU Korhogo · UPGC) : consultation du menu, cantines, radar et Plat Mystère.'
        : 'Serveur MCP officiel Direction Admin CROU Programas (UPGC Korhogo). Vous êtes authentifié en tant qu’Administrateur CROU et pouvez gérer le menu, les cantines, les étudiants, les tickets gratuits, la caisse et les notifications push.',
    });
  }

  if (method === 'ping') {
    return jsonRpcOk(id, {});
  }

  if (method === 'tools/list') {
    return jsonRpcOk(id, { tools: isPublicOnly ? PUBLIC_MCP_TOOLS : ALL_MCP_TOOLS });
  }

  if (method === 'tools/call') {
    const toolName = typeof params.name === 'string' ? params.name : '';
    const toolArgs = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    const activeTools = isPublicOnly ? PUBLIC_MCP_TOOLS : ALL_MCP_TOOLS;
    const toolExists = activeTools.some((t) => t.name === toolName);
    if (!toolExists) {
      return jsonRpcError(id, -32602, `Outil MCP inconnu : ${toolName}`);
    }
    const result = await executeMcpTool(toolName, toolArgs, request, env, isPublicOnly);
    if (!result) {
      return jsonRpcError(id, -32601, `Outil non implémenté : ${toolName}`);
    }
    return jsonRpcOk(id, result);
  }

  if (method === 'resources/list') {
    return jsonRpcOk(id, { resources: MCP_RESOURCES });
  }

  if (method === 'resources/read') {
    const uri = typeof params.uri === 'string' ? params.uri : '';
    const resourceResult = await readMcpResource(uri, env);
    if (!resourceResult) {
      return jsonRpcError(id, -32002, `Ressource MCP introuvable : ${uri}`);
    }
    return jsonRpcOk(id, resourceResult);
  }

  if (method === 'prompts/list') {
    return jsonRpcOk(id, { prompts: MCP_PROMPTS });
  }

  if (method === 'prompts/get') {
    const promptName = typeof params.name === 'string' ? params.name : '';
    const promptArgs = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    if (promptName === 'resume_service_crou') {
      const mealHint = promptArgs.mealType ? ` pour le service "${String(promptArgs.mealType)}"` : '';
      return jsonRpcOk(id, {
        description: 'Résumé du service Resto U CROU Korhogo',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Utilise les outils get_daily_menu, get_canteens_status et get_live_queue_radar pour présenter clairement aux étudiants UPGC les plats disponibles${mealHint}, les cantines ouvertes et le temps d’attente actuel au CROU Korhogo.`,
            },
          },
        ],
      });
    }
    if (promptName === 'audit_cantine_admin') {
      return jsonRpcOk(id, {
        description: 'Rapport opérationnel Direction CROU Korhogo',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: 'Appelle admin_get_daily_ledger, get_live_queue_radar, admin_list_students et admin_get_fraud_logs pour dresser un bilan concis des ventes, des passages au tourniquet et des éventuelles alertes sécurité du jour.',
            },
          },
        ],
      });
    }
    return jsonRpcError(id, -32602, `Prompt MCP inconnu : ${promptName}`);
  }

  return jsonRpcError(id, -32601, `Méthode MCP non supportée : ${method}`);
}

export async function handleMcpRequest(request: Request, env: any): Promise<Response | null> {
  // 1. Handle OAuth 2.1 Discovery, DCR (/oauth/register), Authorize, Token, Revoke
  const oauthRes = await handleMcpOAuthRequest(request, env);
  if (oauthRes) return oauthRes;

  const url = new URL(request.url);
  const path = url.pathname;
  const corsHeaders = getMcpCorsHeaders(request);

  // Public discovery endpoint for unauthenticated subpath /api/mcp/public
  if (
    path === '/.well-known/oauth-protected-resource/api/mcp/public' ||
    path === '/.well-known/oauth-protected-resource/mcp/public'
  ) {
    return mcpJsonResponse({ error: 'not_found' }, 404, undefined, request);
  }

  if (path === '/.well-known/mcp.json' && (request.method === 'GET' || request.method === 'OPTIONS')) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }
    return mcpJsonResponse(
      {
        name: SERVER_INFO.name,
        version: SERVER_INFO.version,
        title: SERVER_INFO.title,
        transport: 'streamable-http',
        protocolVersions: MCP_PROTOCOL_VERSIONS,
        endpoint: 'https://programas-upgc.metroone110.workers.dev/api/mcp',
        publicEndpoint: 'https://programas-upgc.metroone110.workers.dev/api/mcp/public',
        authentication: {
          type: 'oauth2.1',
          authorizationServer: 'https://programas-upgc.metroone110.workers.dev/.well-known/oauth-authorization-server',
          protectedResource: 'https://programas-upgc.metroone110.workers.dev/.well-known/oauth-protected-resource',
        },
        tools: ALL_MCP_TOOLS.map((t) => t.name),
        resources: MCP_RESOURCES.map((r) => r.uri),
      },
      200,
      undefined,
      request
    );
  }

  const isPublicOnly = path === '/api/mcp/public' || path === '/api/mcp/public/' || path === '/mcp/public' || path === '/mcp/public/';
  const isAdminMcp = path === '/api/mcp' || path === '/api/mcp/' || path === '/mcp' || path === '/mcp/';

  if (!isPublicOnly && !isAdminMcp) {
    return null;
  }

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  // Enforce OAuth 2.1 / Admin Bearer authentication on the main /api/mcp endpoint
  // so Claude.ai prompts the CROU Admin to sign in via OAuth and receives full Admin rights.
  if (isAdminMcp) {
    const authCheck = await verifyMcpAdminAuth(request, env);
    if (!authCheck.ok) {
      return mcpJsonResponse(
        {
          error: 'unauthorized',
          error_description: authCheck.message,
        },
        401,
        {
          'WWW-Authenticate':
            'Bearer realm="Programas CROU Admin", resource_metadata="https://programas-upgc.metroone110.workers.dev/.well-known/oauth-protected-resource", scope="mcp:read mcp:admin"',
        },
        request
      );
    }
  }

  if (request.method === 'DELETE') {
    return mcpJsonResponse({ ok: true }, 200, undefined, request);
  }

  if (request.method === 'GET') {
    const accept = String(request.headers.get('Accept') || '').toLowerCase();
    if (accept.includes('text/event-stream')) {
      return new Response('Method Not Allowed', {
        status: 405,
        headers: {
          Allow: 'POST, OPTIONS, DELETE',
          ...corsHeaders,
        },
      });
    }
    const tools = isPublicOnly ? PUBLIC_MCP_TOOLS : ALL_MCP_TOOLS;
    return mcpJsonResponse(
      {
        server: SERVER_INFO,
        mode: isPublicOnly ? 'public' : 'admin',
        protocolVersions: MCP_PROTOCOL_VERSIONS,
        transport: 'streamable-http',
        endpoint: isPublicOnly
          ? 'https://programas-upgc.metroone110.workers.dev/api/mcp/public'
          : 'https://programas-upgc.metroone110.workers.dev/api/mcp',
        tools: tools.map((t) => ({ name: t.name, description: t.description })),
        resources: MCP_RESOURCES.map((r) => ({ uri: r.uri, name: r.name })),
        prompts: MCP_PROMPTS.map((p) => ({ name: p.name, description: p.description })),
      },
      200,
      undefined,
      request
    );
  }

  if (request.method !== 'POST') {
    return new Response('Method Not Allowed', {
      status: 405,
      headers: {
        Allow: 'GET, POST, DELETE, OPTIONS',
        ...corsHeaders,
      },
    });
  }

  const tooMany = await rateLimit(env, request, 'admin');
  if (tooMany) return tooMany;

  let payload: any;
  try {
    payload = await request.json();
  } catch {
    return mcpJsonResponse(jsonRpcError(null, -32700, 'Corps JSON invalide.'), 400, undefined, request);
  }

  const incomingSessionId = (request.headers.get('Mcp-Session-Id') || '').trim();
  const sessionId = incomingSessionId || crypto.randomUUID();
  const sessionHeaders = { 'Mcp-Session-Id': sessionId };

  if (Array.isArray(payload)) {
    if (payload.length === 0) {
      return mcpJsonResponse(jsonRpcError(null, -32600, 'Batch JSON-RPC vide.'), 400, sessionHeaders, request);
    }
    const results = await Promise.all(
      payload.slice(0, 20).map((item) => handleJsonRpcMessage(item, request, env, isPublicOnly))
    );
    const responses = results.filter((r) => r !== null);
    if (responses.length === 0) {
      return new Response(null, { status: 202, headers: { ...corsHeaders, ...sessionHeaders } });
    }
    return mcpJsonResponse(responses, 200, sessionHeaders, request);
  }

  const singleResult = await handleJsonRpcMessage(payload, request, env, isPublicOnly);
  if (singleResult === null) {
    return new Response(null, { status: 202, headers: { ...corsHeaders, ...sessionHeaders } });
  }
  return mcpJsonResponse(singleResult, 200, sessionHeaders, request);
}
