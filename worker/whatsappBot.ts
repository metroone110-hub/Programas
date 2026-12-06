// Bot WhatsApp Officiel 100% Gratuit (Meta WhatsApp Cloud API — conversations de service)
// Hébergé sur Cloudflare Workers + connecté en direct à ProgramasVault (SQLite), QueueRadar & Gemini

import { vaultListCollection, vaultFindStudentByPhone } from './crouStore.ts';

const APP_URL = 'https://programas-upgc.metroone110.workers.dev';
const GRAPH_API_VERSION = 'v21.0';

function normalizePhoneTail(raw: string, length = 8): string {
  return String(raw || '').replace(/\D/g, '').slice(-length);
}

async function sendWhatsAppText(
  env: any,
  toPhone: string,
  text: string
): Promise<{ ok: boolean; error?: string }> {
  const accessToken = String(env?.WHATSAPP_ACCESS_TOKEN || '').trim();
  const phoneNumberId = String(env?.WHATSAPP_PHONE_NUMBER_ID || '').trim();

  if (!accessToken || !phoneNumberId) {
    return {
      ok: false,
      error: 'WHATSAPP_ACCESS_TOKEN ou WHATSAPP_PHONE_NUMBER_ID non configuré sur Cloudflare.',
    };
  }

  try {
    const res = await fetch(
      `https://graph.facebook.com/${GRAPH_API_VERSION}/${encodeURIComponent(phoneNumberId)}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: toPhone,
          type: 'text',
          text: {
            preview_url: true,
            body: text.slice(0, 4000),
          },
        }),
      }
    );

    if (res.ok) return { ok: true };
    const errText = await res.text().catch(() => '');
    console.warn('WhatsApp Cloud API error:', res.status, errText.slice(0, 220));
    return { ok: false, error: `HTTP ${res.status}` };
  } catch (err: any) {
    console.warn('WhatsApp send exception:', err?.message);
    return { ok: false, error: err?.message || 'Erreur réseau WhatsApp' };
  }
}

async function getLiveDishesSummary(env: any): Promise<{
  dejeuner: Array<Record<string, any>>;
  diner: Array<Record<string, any>>;
}> {
  try {
    const rows = await vaultListCollection(env, '', 'crou_dishes', 50);
    const available = rows
      .map((r) => r.data || {})
      .filter((d) => d.isAvailable !== false && d.name);
    const dejeuner = available.filter((d) => d.mealType !== 'diner' && d.mealType !== 'soir');
    const diner = available.filter((d) => d.mealType === 'diner' || d.mealType === 'soir');
    return { dejeuner, diner };
  } catch {
    return { dejeuner: [], diner: [] };
  }
}

async function getLiveRadarSummary(env: any): Promise<{
  activeCount: number;
  crowdLevel: string;
  estimatedWaitMinutes: number;
} | null> {
  try {
    if (!env?.QUEUE_RADAR) return null;
    const stub = env.QUEUE_RADAR.get(env.QUEUE_RADAR.idFromName('resto-upgc-1'));
    const res = await stub.fetch('https://queue-radar.internal/summary');
    if (!res.ok) return null;
    const data: any = await res.json();
    return {
      activeCount: Number(data?.activeCount || 0),
      crowdLevel: String(data?.crowdLevel || 'faible'),
      estimatedWaitMinutes: Number(data?.estimatedWaitMinutes || 0),
    };
  } catch {
    return null;
  }
}

async function buildMenuReply(env: any): Promise<string> {
  try {
    const { dejeuner, diner } = await getLiveDishesSummary(env);
    if (dejeuner.length === 0 && diner.length === 0) {
      return (
        `🍽️ *Menu du Resto U · CROU Korhogo*\n\n` +
        `Aucun plat publié pour le moment aujourd'hui.\n` +
        `Consulte l'application en direct : ${APP_URL}`
      );
    }

    let msg = `🍽️ *Menu du jour · Resto U CROU Korhogo*\n\n`;
    if (dejeuner.length > 0) {
      msg += `☀️ *Déjeuner (11h30 – 14h30) :*\n`;
      for (const d of dejeuner.slice(0, 6)) {
        msg += `• ${d.name} — ${Number(d.price || 200)} FCFA\n`;
      }
      msg += `\n`;
    }
    if (diner.length > 0) {
      msg += `🌙 *Dîner (18h30 – 21h00) :*\n`;
      for (const d of diner.slice(0, 6)) {
        msg += `• ${d.name} — ${Number(d.price || 200)} FCFA\n`;
      }
      msg += `\n`;
    }
    msg += `🎟️ Prends ton ticket à 200 F ici :\n${APP_URL}`;
    return msg;
  } catch {
    return `🍽️ Consulte le menu du jour en direct sur Programas :\n${APP_URL}`;
  }
}

async function buildRadarReply(env: any): Promise<string> {
  const snap = await getLiveRadarSummary(env);
  if (!snap) {
    return `📡 *Radar File d'Attente · Resto U 1*\n\nConsulte l'affluence en temps réel sur l'onglet Radar de Programas :\n${APP_URL}`;
  }
  const badge =
    snap.crowdLevel === 'eleve'
      ? '🔴 Affluence élevée'
      : snap.crowdLevel === 'moyen'
      ? '🟠 Affluence modérée'
      : '🟢 Fluide';
  return (
    `📡 *Radar File d'Attente · Resto U 1 (CROU-K)*\n\n` +
    `Statut : *${badge}*\n` +
    `Étudiants détectés (rayon 65 m) : *${snap.activeCount}*\n` +
    `Attente estimée : *~${snap.estimatedWaitMinutes} min*\n\n` +
    `🌐 Voir le radar en direct :\n${APP_URL}`
  );
}

async function buildTicketsReply(
  env: any,
  fromPhone: string,
  explicitMatricule?: string
): Promise<string> {
  try {
    const tail10 = normalizePhoneTail(fromPhone, 10);
    const tail8 = normalizePhoneTail(fromPhone, 8);
    const lookup = await vaultFindStudentByPhone(
      env,
      tail10,
      tail8,
      explicitMatricule ? explicitMatricule.trim().toUpperCase() : undefined
    );

    if (explicitMatricule && lookup.found && lookup.phoneMismatch) {
      return (
        `🔒 *Vérification de sécurité Programas*\n\n` +
        `Ce matricule n'est pas associé à ce numéro WhatsApp.\n` +
        `Pour protéger tes tickets, consulte ton compte depuis ton numéro enregistré ou sur l'app :\n${APP_URL}`
      );
    }

    const matched: Record<string, any> | null = lookup.doc?.data || null;

    if (!matched) {
      return (
        `🎟️ *Mes Tickets Programas*\n\n` +
        `Je n'ai pas trouvé de compte lié à ce numéro WhatsApp.\n` +
        `👉 Envoie *TICKETS* suivi de ton matricule (exemple : *TICKETS 55555555*)\n` +
        `Ou connecte-toi sur l'app : ${APP_URL}`
      );
    }

    const tickets = Array.isArray(matched.savedTickets) ? matched.savedTickets : [];
    const activeCount = tickets.filter((t: any) => !t?.used && t?.status !== 'used').length;
    const name = String(matched.displayName || 'Étudiant UPGC');
    const mat = String(matched.matricule || '').toUpperCase();

    return (
      `🎟️ *Solde Tickets · ${name}*\n` +
      `Matricule : *${mat}*\n\n` +
      `✅ Tickets actifs : *${activeCount} ticket(s)* (${activeCount * 200} FCFA)\n\n` +
      (activeCount > 0
        ? `Ouvre Programas pour afficher ton QR code au tourniquet :\n${APP_URL}`
        : `Tu n'as plus de ticket actif. Recharge vite à 200 F ici :\n${APP_URL}`)
    );
  } catch {
    return `🎟️ Consulte tes tickets directement sur Programas :\n${APP_URL}`;
  }
}

function buildWelcomeMenu(): string {
  return (
    `👋 *Bienvenue sur Programas · CROU Korhogo (UPGC)* 🍛\n\n` +
    `Réponds avec un chiffre, un mot-clé, ou pose-moi directement ta question :\n\n` +
    `1️⃣ *MENU* — Voir les plats du jour au Resto U\n` +
    `2️⃣ *TICKETS* — Vérifier ton nombre de tickets actifs\n` +
    `3️⃣ *ACHETER* — Acheter des tickets repas (200 FCFA)\n` +
    `4️⃣ *AIDE* — Assistance & récupération de compte\n` +
    `5️⃣ *RADAR* — Affluence et temps d'attente en direct\n\n` +
    `🌐 Application officielle :\n${APP_URL}`
  );
}

function buildHelpReply(): string {
  return (
    `🛡️ *Assistance Programas · CROU Korhogo*\n\n` +
    `• *Mot de passe oublié ?* Clique sur « Mot de passe oublié ? » dans l'app pour recevoir un code OTP à 6 chiffres par e-mail.\n` +
    `• *Compte bloqué (PIN) ?* Présente ta carte d'étudiant à l'administration du CROU Korhogo.\n` +
    `• *Problème de paiement DexPay ?* Conserve ton reçu e-mail et ta référence Wave / Mobile Money.\n\n` +
    `🌐 Accéder à l'application : ${APP_URL}`
  );
}

async function buildSmartGeminiReply(env: any, userMessage: string): Promise<string | null> {
  const apiKey = String(env?.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;

  try {
    const [{ dejeuner, diner }, radar] = await Promise.all([
      getLiveDishesSummary(env),
      getLiveRadarSummary(env),
    ]);

    const menuContext =
      dejeuner.length + diner.length > 0
        ? `Plats disponibles aujourd'hui : ${[...dejeuner, ...diner]
            .slice(0, 8)
            .map((d) => `${d.name} (${d.mealType || 'repas'})`)
            .join(', ')}`
        : 'Aucun plat publié pour le moment.';

    const radarContext = radar
      ? `Radar file 65m au Resto U 1 : ${radar.activeCount} personne(s), niveau ${radar.crowdLevel}, attente ~${radar.estimatedWaitMinutes} min.`
      : 'Radar en direct accessible sur l’application.';

    const systemPrompt = `Tu es l'assistant officiel WhatsApp de Programas (Service Restauration du CROU de Korhogo · UPGC Côte d'Ivoire).
Règles strictes :
- Réponds en français chaleureux, clair et concis (3 à 5 lignes max, adapté à WhatsApp).
- Ticket repas officiel subventionné : 200 FCFA net reversés au CROU. Frais passerelle DexPay ajustés automatiquement : 1 ticket = 207 F, 2 = 413 F, 5 = 1 031 F, 10 = 2 062 F, 20 = 4 123 F.
- Paiements via DexPay : Wave, Orange Money, MTN MoMo, Moov Money, Djamo et Carte bancaire.
- Horaires : Déjeuner 11h30–14h30, Dîner 18h30–21h00. Adresse : Resto U 1 CROU-K (C98G+XXW, Korhogo).
- Lien officiel de l'application : ${APP_URL}
- ${menuContext}
- ${radarContext}
- Termine par un rappel rapide utile si pertinent (ex: « Tape *MENU*, *TICKETS* ou *RADAR* »).`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4800);
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent?key=${apiKey}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-goog-api-key': apiKey,
            'User-Agent': 'aistudio-build',
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: userMessage.slice(0, 600) }] }],
            generationConfig: { maxOutputTokens: 220 },
          }),
          signal: controller.signal,
        }
      );
      if (!res.ok) return null;
      const data: any = await res.json().catch(() => null);
      const txt = String(data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
      return txt || null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

async function isDuplicateMessageId(msgId: string): Promise<boolean> {
  if (!msgId) return false;
  try {
    const cache = caches.default;
    const key = new Request(`https://wa-dedup.internal/msg/${encodeURIComponent(msgId)}`);
    const existing = await cache.match(key);
    if (existing) return true;
    await cache.put(
      key,
      new Response('1', {
        headers: { 'Cache-Control': 'max-age=300' },
      })
    );
    return false;
  } catch {
    return false;
  }
}

export async function handleWhatsAppWebhookRequest(
  request: Request,
  env: any
): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== '/api/webhook/whatsapp') return null;

  // 1. Vérification du Webhook Meta (GET)
  if (request.method === 'GET') {
    const mode = url.searchParams.get('hub.mode');
    const token = url.searchParams.get('hub.verify_token');
    const challenge = url.searchParams.get('hub.challenge');
    const expectedToken = String(env?.WHATSAPP_VERIFY_TOKEN || '').trim();

    if (mode === 'subscribe' && token && token === expectedToken && challenge) {
      return new Response(challenge, {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
      });
    }
    return new Response(
      JSON.stringify({
        status: 'active',
        service: 'Programas WhatsApp Bot',
        configured: Boolean(
          String(env?.WHATSAPP_ACCESS_TOKEN || '').trim() &&
            String(env?.WHATSAPP_PHONE_NUMBER_ID || '').trim()
        ),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }

  // 2. Réception d'un message étudiant (POST)
  if (request.method === 'POST') {
    try {
      const rawBody = await request.text();
      const appSecret = String(env?.WHATSAPP_APP_SECRET || '').trim();
      if (appSecret) {
        const sigHeader = String(request.headers.get('X-Hub-Signature-256') || '').trim().toLowerCase();
        const hexSig = sigHeader.startsWith('sha256=') ? sigHeader.slice(7) : '';
        let validMetaSig = false;
        if (/^[a-f0-9]{64}$/.test(hexSig)) {
          const key = await crypto.subtle.importKey(
            'raw',
            new TextEncoder().encode(appSecret),
            { name: 'HMAC', hash: 'SHA-256' },
            false,
            ['sign']
          );
          const mac = new Uint8Array(
            await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody))
          );
          const expected = Array.from(mac)
            .map((b) => b.toString(16).padStart(2, '0'))
            .join('');
          let diff = 0;
          for (let i = 0; i < expected.length; i++) {
            diff |= expected.charCodeAt(i) ^ hexSig.charCodeAt(i);
          }
          validMetaSig = diff === 0;
        }
        if (!validMetaSig) {
          return new Response('Invalid Meta Signature', { status: 401 });
        }
      }
      const payload: any = JSON.parse(rawBody || 'null');
      const entries = Array.isArray(payload?.entry) ? payload.entry : [];

      for (const entry of entries) {
        const changes = Array.isArray(entry?.changes) ? entry.changes : [];
        for (const change of changes) {
          const messages = Array.isArray(change?.value?.messages) ? change.value.messages : [];
          for (const msg of messages) {
            const msgId = String(msg?.id || '').trim();
            if (await isDuplicateMessageId(msgId)) continue;

            const from = String(msg?.from || '').trim();
            let bodyText = '';
            if (msg?.type === 'text') {
              bodyText = String(msg?.text?.body || '').trim();
            } else if (msg?.type === 'interactive') {
              bodyText = String(
                msg?.interactive?.button_reply?.id ||
                  msg?.interactive?.button_reply?.title ||
                  msg?.interactive?.list_reply?.id ||
                  msg?.interactive?.list_reply?.title ||
                  ''
              ).trim();
            }
            if (!from || !bodyText) continue;

            const upper = bodyText.toUpperCase();
            let replyText = '';

            if (upper === '1' || upper.startsWith('MENU') || /\b(PLAT|PLATS|MANGE|MANGER|REPAS DU JOUR)\b/.test(upper)) {
              replyText = await buildMenuReply(env);
            } else if (upper === '2' || upper.startsWith('TICKET') || upper.startsWith('SOLDE')) {
              const parts = bodyText.split(/\s+/);
              const explicitMat = parts.length >= 2 ? parts[1] : undefined;
              replyText = await buildTicketsReply(env, from, explicitMat);
            } else if (upper === '3' || upper.startsWith('ACHET') || upper.startsWith('RECHARG') || upper === 'LIEN') {
              replyText =
                `💳 *Acheter des tickets repas (200 FCFA)*\n\n` +
                `Paye facilement par Wave ou Mobile Money sur Programas :\n${APP_URL}\n\n` +
                `Tes tickets QR apparaissent instantanément ! ⚡`;
            } else if (upper === '4' || upper === 'AIDE' || upper === 'HELP') {
              replyText = buildHelpReply();
            } else if (upper === '5' || upper.startsWith('RADAR') || /\b(MONDE|FILE|ATTENTE|AFFLUENCE)\b/.test(upper)) {
              replyText = await buildRadarReply(env);
            } else if (/^(MENU PRINCIPAL|OPTIONS|BONJOUR|SALUT|HI|HELLO)$/i.test(bodyText)) {
              replyText = buildWelcomeMenu();
            } else {
              const aiReply = await buildSmartGeminiReply(env, bodyText);
              replyText = aiReply || buildWelcomeMenu();
            }

            await sendWhatsAppText(env, from, replyText);
          }
        }
      }

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    } catch (err: any) {
      console.error('WhatsApp webhook error:', err);
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }

  return new Response('Method Not Allowed', { status: 405 });
}
