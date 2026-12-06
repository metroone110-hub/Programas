export type DeepLinkTab = 'home' | 'menu' | 'radar' | 'tickets' | 'profile';

export interface ParsedDeepLink {
  tab?: DeepLinkTab;
  dishIdOrSlug?: string;
  ticketNumber?: string;
  transferTo?: string;
  openTransfer?: boolean;
  openReceipts?: boolean;
  openNotifications?: boolean;
  hasOneShotParam: boolean;
}

const VALID_TABS = new Set<DeepLinkTab>(['home', 'menu', 'radar', 'tickets', 'profile']);

function sanitizeSlugOrId(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 80);
  return cleaned || undefined;
}

function sanitizeTicketParam(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 40);
  return cleaned.length >= 4 ? cleaned : undefined;
}

function sanitizeMatriculeParam(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 32);
  return cleaned.length >= 3 ? cleaned : undefined;
}

export function parseDeepLinkFromLocation(search: string, hash: string): ParsedDeepLink {
  const params = new URLSearchParams(search || '');
  const cleanHash = (hash || '').replace(/^#/, '').trim().toLowerCase();

  const rawAction = (params.get('action') || '').trim().toLowerCase();
  const dishParam = sanitizeSlugOrId(params.get('dish'));
  const ticketParam = sanitizeTicketParam(params.get('ticket'));
  const transferToParam = sanitizeMatriculeParam(params.get('transfer') || params.get('to'));
  const openNotifs = params.get('open_notifs') === '1';

  let tab: DeepLinkTab | undefined;
  let openTransfer = false;
  let openReceipts = false;

  if (VALID_TABS.has(rawAction as DeepLinkTab)) {
    tab = rawAction as DeepLinkTab;
  } else if (rawAction === 'transfer' || Boolean(params.get('transfer'))) {
    tab = 'tickets';
    openTransfer = true;
  } else if (rawAction === 'receipts') {
    tab = 'profile';
    openReceipts = true;
  }

  if (!tab && dishParam) {
    tab = 'menu';
  }
  if (!tab && ticketParam) {
    tab = 'tickets';
  }
  if (!tab && VALID_TABS.has(cleanHash as DeepLinkTab)) {
    tab = cleanHash as DeepLinkTab;
  }

  const hasOneShotParam = Boolean(
    rawAction || dishParam || ticketParam || transferToParam || openNotifs
  );

  return {
    tab,
    dishIdOrSlug: dishParam,
    ticketNumber: ticketParam,
    transferTo: transferToParam,
    openTransfer,
    openReceipts,
    openNotifications: openNotifs,
    hasOneShotParam,
  };
}

export function clearOneShotDeepLinkParams(): void {
  if (typeof window === 'undefined') return;
  try {
    const sp = new URLSearchParams(window.location.search);
    const keys = ['action', 'dish', 'ticket', 'transfer', 'to', 'open_notifs'];
    let changed = false;
    for (const k of keys) {
      if (sp.has(k)) {
        sp.delete(k);
        changed = true;
      }
    }
    if (!changed) return;
    const nextSearch = sp.toString();
    const nextUrl =
      window.location.pathname +
      (nextSearch ? `?${nextSearch}` : '') +
      window.location.hash;
    window.history.replaceState({}, document.title, nextUrl);
  } catch {
    // Ignore history API restrictions
  }
}

export function buildDishDeepLink(dishId: string): string {
  const origin =
    typeof window !== 'undefined' && window.location.origin
      ? window.location.origin
      : 'https://programas-upgc.metroone110.workers.dev';
  return `${origin}/?dish=${encodeURIComponent(dishId)}`;
}

export function buildTicketDeepLink(ticketNumber: string): string {
  const origin =
    typeof window !== 'undefined' && window.location.origin
      ? window.location.origin
      : 'https://programas-upgc.metroone110.workers.dev';
  return `${origin}/?ticket=${encodeURIComponent(ticketNumber)}`;
}

export function buildTransferDeepLink(recipientMatricule?: string): string {
  const origin =
    typeof window !== 'undefined' && window.location.origin
      ? window.location.origin
      : 'https://programas-upgc.metroone110.workers.dev';
  if (recipientMatricule) {
    return `${origin}/?action=transfer&to=${encodeURIComponent(recipientMatricule)}`;
  }
  return `${origin}/?action=tickets`;
}
