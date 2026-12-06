import { 
  signInWithPopup, 
  GoogleAuthProvider, 
  onAuthStateChanged, 
  User, 
  signOut 
} from 'firebase/auth';
import { auth, googleProvider } from './firebase';
import { UserProfile } from '../types';
import { DailyLedgerStats } from './dailyLedger';

// In-memory access token cache (CRITICAL: Never store in localStorage per security guidelines)
let cachedAccessToken: string | null = null;
let cachedUser: any | null = null;
let isSigningIn = false;

const OAUTH_CLIENT_ID = '648760950612-e5qsgef4mbl9pan8ae3b6a4gk7s64rot.apps.googleusercontent.com';
const DRIVE_SCOPES = 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/spreadsheets';
const CROU_SHEET_META_KEY = 'crou_accounting_sheet_meta';
const CROU_SHEET_TITLE = 'Programas CROU UPGC — Comptabilité Officielle';

export interface CrouSpreadsheetMeta {
  spreadsheetId: string;
  spreadsheetUrl: string;
  title: string;
  lastSyncedAt?: string;
}

export interface SheetSyncResult extends CrouSpreadsheetMeta {
  mode: 'created' | 'updated';
  rowsWritten: number;
  ticketsAppended?: number;
}

export function getSavedCrouSpreadsheetMeta(): CrouSpreadsheetMeta | null {
  try {
    const raw = localStorage.getItem(CROU_SHEET_META_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.spreadsheetId === 'string' && parsed.spreadsheetId) {
      return parsed as CrouSpreadsheetMeta;
    }
  } catch {}
  return null;
}

function saveCrouSpreadsheetMeta(meta: CrouSpreadsheetMeta): void {
  try {
    localStorage.setItem(CROU_SHEET_META_KEY, JSON.stringify(meta));
  } catch {}
}

export function clearSavedCrouSpreadsheetMeta(): void {
  try {
    localStorage.removeItem(CROU_SHEET_META_KEY);
  } catch {}
}

// Initialize auth state listener
export function initDriveAuth(
  onAuthChange?: (user: any | null, token: string | null) => void
): () => void {
  // Listen to Firebase Auth or cached GIS token
  const unsubscribe = onAuthStateChanged(auth, async (user) => {
    if (user) {
      cachedUser = user;
      if (onAuthChange) onAuthChange(user, cachedAccessToken);
    } else if (!cachedAccessToken) {
      cachedUser = null;
      if (onAuthChange) onAuthChange(null, null);
    }
  });

  return unsubscribe;
}

/**
 * Sign in with Google Identity Services (GIS) to obtain Google Drive OAuth access token
 * Prevents Firebase Auth "The requested action is invalid" popup error
 */
export async function signInWithGoogleForDrive(): Promise<{ user: any; accessToken: string }> {
  if (cachedAccessToken && cachedUser) {
    return { user: cachedUser, accessToken: cachedAccessToken };
  }

  isSigningIn = true;

  return new Promise((resolve, reject) => {
    // 1. Check if Google Identity Services (GIS) is available on window
    const google = (window as any).google;
    if (google && google.accounts && google.accounts.oauth2) {
      try {
        const tokenClient = google.accounts.oauth2.initTokenClient({
          client_id: OAUTH_CLIENT_ID,
          scope: DRIVE_SCOPES,
          callback: async (tokenResponse: any) => {
            isSigningIn = false;
            if (tokenResponse.error) {
              console.error('GIS token error:', tokenResponse);
              reject(new Error(`Autorisation Google Drive refusée : ${tokenResponse.error_description || tokenResponse.error}`));
              return;
            }

            if (tokenResponse.access_token) {
              cachedAccessToken = tokenResponse.access_token;
              
              // Fetch user profile info with the token
              let userProfile: any = {
                displayName: 'Administrateur CROU',
                email: 'metroone110@gmail.com'
              };

              try {
                const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
                  headers: { Authorization: `Bearer ${tokenResponse.access_token}` }
                });
                if (userRes.ok) {
                  const userInfo = await userRes.json();
                  userProfile = {
                    displayName: userInfo.name || 'Administrateur CROU',
                    email: userInfo.email || 'metroone110@gmail.com',
                    photoURL: userInfo.picture
                  };
                }
              } catch {}

              cachedUser = userProfile;
              resolve({ user: userProfile, accessToken: tokenResponse.access_token });
            } else {
              reject(new Error('Aucun jeton d\'accès reçu de Google Drive.'));
            }
          }
        });

        tokenClient.requestAccessToken({ prompt: 'consent' });
        return;
      } catch (gisErr) {
        console.warn('GIS init error, falling back:', gisErr);
      }
    }

    // 2. Fallback: Firebase popup with friendly error message
    signInWithPopup(auth, googleProvider)
      .then((result) => {
        isSigningIn = false;
        const credential = GoogleAuthProvider.credentialFromResult(result);
        if (!credential?.accessToken) {
          throw new Error('Jeton d\'accès introuvable.');
        }
        cachedAccessToken = credential.accessToken;
        cachedUser = result.user;
        resolve({ user: result.user, accessToken: cachedAccessToken });
      })
      .catch((err) => {
        isSigningIn = false;
        console.warn('Firebase popup note:', err);
        // Prompt admin with immediate direct download fallback
        reject(new Error(
          'La fenêtre de connexion Google a été bloquée ou a échoué. Utilisez le bouton "Télécharger en CSV" pour sauvegarder directement sur votre appareil.'
        ));
      });
  });
}

export function getCachedDriveUser(): any | null {
  return cachedUser || auth.currentUser;
}

export function getCachedDriveToken(): string | null {
  return cachedAccessToken;
}

export async function signOutDrive(): Promise<void> {
  try {
    await signOut(auth);
  } catch {}
  cachedAccessToken = null;
  cachedUser = null;
}

/**
 * Utility to trigger immediate direct file download in the browser (100% resilient)
 */
export function downloadFileLocally(fileName: string, mimeType: string, content: string): void {
  const blob = new Blob([content], { type: `${mimeType};charset=utf-8;` });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', fileName);
  link.style.visibility = 'hidden';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export interface DriveUploadResult {
  id: string;
  name: string;
  webViewLink?: string;
  size?: string;
  createdTime?: string;
}

/**
 * Upload a file directly to Google Drive using the Drive v3 multipart upload endpoint
 */
export async function uploadFileToDrive(params: {
  fileName: string;
  mimeType: string;
  content: string;
  description?: string;
}): Promise<DriveUploadResult> {
  let token = cachedAccessToken;
  
  if (!token) {
    const authRes = await signInWithGoogleForDrive();
    token = authRes.accessToken;
  }

  const metadata = {
    name: params.fileName,
    mimeType: params.mimeType,
    description: params.description || 'Exporté depuis CROU Restaurant Universitaire UPGC'
  };

  const boundary = '-------314159265358979323846';
  const delimiter = `\r\n--${boundary}\r\n`;
  const closeDelimiter = `\r\n--${boundary}--`;

  const multipartRequestBody =
    delimiter +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(metadata) +
    delimiter +
    `Content-Type: ${params.mimeType}; charset=UTF-8\r\n\r\n` +
    params.content +
    closeDelimiter;

  const response = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink,size,createdTime',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`
      },
      body: multipartRequestBody
    }
  );

  if (!response.ok) {
    const errData = await response.json().catch(() => ({}));
    throw new Error(
      errData.error?.message || `Erreur Google Drive HTTP ${response.status}: ${response.statusText}`
    );
  }

  const data = await response.json();
  return {
    id: data.id,
    name: data.name,
    webViewLink: data.webViewLink || `https://drive.google.com/file/d/${data.id}/view`,
    size: data.size,
    createdTime: data.createdTime
  };
}

/**
 * Export the registered students list to Google Drive as CSV
 */
export async function exportStudentRegistryToDrive(
  students: UserProfile[]
): Promise<DriveUploadResult> {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const fileName = `CROU_UPGC_Registre_Etudiants_${timestamp}.csv`;

  const headers = ['Matricule', 'Nom Complet', 'Email', 'UFR / Campus', 'Solde (FCFA)', 'Nb Tickets', 'Date Inscription'];
  const rows = students.map(s => [
    `"${s.matricule || s.uid}"`,
    `"${(s.displayName || '').replace(/"/g, '""')}"`,
    `"${s.email || ''}"`,
    `"${(s.campus || 'UPGC Korhogo').replace(/"/g, '""')}"`,
    s.balance || 0,
    (s.savedTickets || []).length,
    `"${s.createdAt || ''}"`
  ]);

  const csvContent = '\uFEFF' + [headers.join(';'), ...rows.map(r => r.join(';'))].join('\r\n');

  return uploadFileToDrive({
    fileName,
    mimeType: 'text/csv',
    content: csvContent,
    description: `Registre des étudiants inscrits au restaurant CROU UPGC (Total: ${students.length} étudiants)`
  });
}

export function generateStudentRegistryCsvData(students: UserProfile[]): { fileName: string; content: string } {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const fileName = `CROU_UPGC_Registre_Etudiants_${timestamp}.csv`;
  const headers = ['Matricule', 'Nom Complet', 'Email', 'UFR / Campus', 'Solde (FCFA)', 'Nb Tickets', 'Date Inscription'];
  const rows = students.map(s => [
    `"${s.matricule || s.uid}"`,
    `"${(s.displayName || '').replace(/"/g, '""')}"`,
    `"${s.email || ''}"`,
    `"${(s.campus || 'UPGC Korhogo').replace(/"/g, '""')}"`,
    s.balance || 0,
    (s.savedTickets || []).length,
    `"${s.createdAt || ''}"`
  ]);
  const content = '\uFEFF' + [headers.join(';'), ...rows.map(r => r.join(';'))].join('\r\n');
  return { fileName, content };
}

export function generateLedgerCsvData(ledger: DailyLedgerStats): { fileName: string; content: string } {
  const cleanDate = ledger.date.replace(/[\/\s]/g, '-');
  const fileName = `CROU_UPGC_Bilan_Comptable_${cleanDate}.csv`;
  const lines: string[] = [
    `\uFEFFBILAN JOURNALIER RESTAURANT CROU - UPGC KORHOGO`,
    `Date du Bilan;${ledger.formattedDate} (${ledger.date})`,
    `Recettes Totales Encaissées;${ledger.revenueCollected} FCFA`,
    `Plats / Repas Validés au Tourniquet;${ledger.mealsValidated}`,
    `Tickets en Circulation;${ledger.ticketsInCirculation}`,
    `Total Tickets Émis;${ledger.totalTicketsSold}`,
    ``,
    `DÉTAIL DES TICKETS VALIDÉS ET CONSOMMÉS AU TOURNIQUET:`,
    ['N° Ticket', 'Matricule Étudiant', 'Nom Étudiant', 'Plat Consommé', 'Heure Passage', 'Prix (FCFA)'].join(';')
  ];

  if (ledger.servedTickets && ledger.servedTickets.length > 0) {
    ledger.servedTickets.forEach(t => {
      lines.push([
        `"${t.ticketNumber}"`,
        `"${t.studentMatricule || ''}"`,
        `"${(t.studentName || '').replace(/"/g, '""')}"`,
        `"${(t.dishName || '').replace(/"/g, '""')}"`,
        `"${t.validationTime || ''}"`,
        t.price || 200
      ].join(';'));
    });
  } else {
    lines.push('Aucun ticket validé pour cette session.');
  }

  const content = lines.join('\r\n');
  return { fileName, content };
}

/**
 * Export the daily ledger and accounting records to Google Drive as CSV
 */
export async function exportLedgerToDrive(
  ledger: DailyLedgerStats
): Promise<DriveUploadResult> {
  const cleanDate = ledger.date.replace(/[\/\s]/g, '-');
  const fileName = `CROU_UPGC_Bilan_Comptable_${cleanDate}.csv`;

  const lines: string[] = [
    `\uFEFFBILAN JOURNALIER RESTAURANT CROU - UPGC KORHOGO`,
    `Date du Bilan;${ledger.formattedDate} (${ledger.date})`,
    `Recettes Totales Encaissées;${ledger.revenueCollected} FCFA`,
    `Plats / Repas Validés au Tourniquet;${ledger.mealsValidated}`,
    `Tickets en Circulation;${ledger.ticketsInCirculation}`,
    `Total Tickets Émis;${ledger.totalTicketsSold}`,
    ``,
    `DÉTAIL DES TICKETS VALIDÉS ET CONSOMMÉS AU TOURNIQUET:`,
    ['N° Ticket', 'Matricule Étudiant', 'Nom Étudiant', 'Plat Consommé', 'Heure Passage', 'Prix (FCFA)'].join(';')
  ];

  if (ledger.servedTickets && ledger.servedTickets.length > 0) {
    ledger.servedTickets.forEach(t => {
      lines.push([
        `"${t.ticketNumber}"`,
        `"${t.studentMatricule || ''}"`,
        `"${(t.studentName || '').replace(/"/g, '""')}"`,
        `"${(t.dishName || '').replace(/"/g, '""')}"`,
        `"${t.validationTime || ''}"`,
        t.price || 200
      ].join(';'));
    });
  } else {
    lines.push('Aucun ticket validé pour cette session.');
  }

  const csvContent = lines.join('\r\n');

  return uploadFileToDrive({
    fileName,
    mimeType: 'text/csv',
    content: csvContent,
    description: `Bilan comptable journalier CROU UPGC du ${ledger.formattedDate} - Recettes: ${ledger.revenueCollected} FCFA`
  });
}

/**
 * List files previously created by CROU app in Google Drive
 */
export async function listAppFilesFromDrive(): Promise<Array<{ id: string; name: string; webViewLink?: string; createdTime?: string }>> {
  const token = cachedAccessToken;
  if (!token) return [];

  try {
    const q = encodeURIComponent("name contains 'CROU_UPGC' and trashed = false");
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,webViewLink,createdTime)&orderBy=createdTime desc&pageSize=10`,
      {
        headers: { Authorization: `Bearer ${token}` }
      }
    );

    if (!res.ok) return [];
    const data = await res.json();
    return data.files || [];
  } catch (err) {
    console.warn('Error listing Drive files:', err);
    return [];
  }
}

function sanitizeSheetCell(val: unknown): string | number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const s = String(val ?? '').trim();
  if (/^[=+\-@\t\r]/.test(s)) {
    return `'${s}`;
  }
  return s;
}

function quoteSheetTab(tabName: string): string {
  return `'${tabName.replace(/'/g, "''")}'`;
}

async function getValidWorkspaceToken(forceReconsent = false): Promise<string> {
  if (!forceReconsent && cachedAccessToken) {
    return cachedAccessToken;
  }
  if (forceReconsent) {
    cachedAccessToken = null;
  }
  const res = await signInWithGoogleForDrive();
  return res.accessToken;
}

async function workspaceFetch(url: string, init: RequestInit = {}, retryOnScopeOrAuth = true): Promise<Response> {
  const token = await getValidWorkspaceToken(false);
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init.headers || {}),
      Authorization: `Bearer ${token}`,
    },
  });

  if (retryOnScopeOrAuth && (res.status === 401 || res.status === 403)) {
    const bodyText = await res.clone().text().catch(() => '');
    const isAuthOrScopeError =
      res.status === 401 ||
      /ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficient.*scope|Invalid Credentials/i.test(bodyText);
    if (isAuthOrScopeError) {
      const freshToken = await getValidWorkspaceToken(true);
      return fetch(url, {
        ...init,
        headers: {
          ...(init.headers || {}),
          Authorization: `Bearer ${freshToken}`,
        },
      });
    }
  }
  return res;
}

const SHEET_TAB_DAILY = 'Bilan Journalier';
const SHEET_TAB_PASSAGES = 'Passages Tourniquet';
const SHEET_TAB_STUDENTS = 'Registre Étudiants';

const TAB_HEADERS: Record<string, string[]> = {
  [SHEET_TAB_DAILY]: [
    'Date',
    'Journée',
    'Tickets Émis',
    'Repas Validés',
    'Tickets En Circulation',
    'Recettes (FCFA)',
    'Dernière Synchronisation',
  ],
  [SHEET_TAB_PASSAGES]: [
    'Date',
    'N° Ticket',
    'Matricule Étudiant',
    'Nom Étudiant',
    'Plat Consommé',
    'Heure Passage',
    'Montant (FCFA)',
  ],
  [SHEET_TAB_STUDENTS]: [
    'Matricule',
    'Nom Complet',
    'E-mail',
    'Téléphone',
    'UFR / Campus',
    'Solde (FCFA)',
    'Tickets Valides',
    'Date Inscription',
  ],
};

async function ensureCrouAccountingSpreadsheet(): Promise<{
  spreadsheetId: string;
  spreadsheetUrl: string;
  title: string;
  created: boolean;
}> {
  const saved = getSavedCrouSpreadsheetMeta();
  let candidateId = saved?.spreadsheetId || '';

  // 1. Verify existing saved spreadsheet ID or find an existing official workbook on Drive
  if (!candidateId) {
    try {
      const q = encodeURIComponent(
        `name = '${CROU_SHEET_TITLE}' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false`
      );
      const searchRes = await workspaceFetch(
        `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,webViewLink)&pageSize=3`
      );
      if (searchRes.ok) {
        const searchData = await searchRes.json();
        if (searchData?.files?.[0]?.id) {
          candidateId = searchData.files[0].id;
        }
      }
    } catch {}
  }

  if (candidateId) {
    const getRes = await workspaceFetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(candidateId)}?fields=spreadsheetId,spreadsheetUrl,properties.title,sheets(properties(sheetId,title))`
    );
    if (getRes.ok) {
      const info = await getRes.json();
      const existingTitles = new Set<string>(
        (info.sheets || []).map((s: any) => String(s?.properties?.title || ''))
      );
      const missingTabs = [SHEET_TAB_DAILY, SHEET_TAB_PASSAGES, SHEET_TAB_STUDENTS].filter(
        (t) => !existingTitles.has(t)
      );

      if (missingTabs.length > 0) {
        await workspaceFetch(
          `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(info.spreadsheetId)}:batchUpdate`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              requests: missingTabs.map((title) => ({
                addSheet: {
                  properties: {
                    title,
                    gridProperties: { frozenRowCount: 1 },
                  },
                },
              })),
            }),
          }
        );

        await workspaceFetch(
          `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(info.spreadsheetId)}/values:batchUpdate`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              valueInputOption: 'USER_ENTERED',
              data: missingTabs.map((title) => ({
                range: `${quoteSheetTab(title)}!A1`,
                values: [TAB_HEADERS[title]],
              })),
            }),
          }
        );
      }

      const meta: CrouSpreadsheetMeta = {
        spreadsheetId: info.spreadsheetId,
        spreadsheetUrl: info.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${info.spreadsheetId}/edit`,
        title: info.properties?.title || CROU_SHEET_TITLE,
        lastSyncedAt: new Date().toISOString(),
      };
      saveCrouSpreadsheetMeta(meta);
      return { ...meta, created: false };
    }
  }

  // 2. Create brand-new official CROU Google Sheet with 3 structured tabs + frozen styled header
  const createRes = await workspaceFetch('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      properties: {
        title: CROU_SHEET_TITLE,
        locale: 'fr_FR',
      },
      sheets: [
        {
          properties: {
            sheetId: 0,
            title: SHEET_TAB_DAILY,
            gridProperties: { frozenRowCount: 1 },
          },
        },
        {
          properties: {
            sheetId: 1,
            title: SHEET_TAB_PASSAGES,
            gridProperties: { frozenRowCount: 1 },
          },
        },
        {
          properties: {
            sheetId: 2,
            title: SHEET_TAB_STUDENTS,
            gridProperties: { frozenRowCount: 1 },
          },
        },
      ],
    }),
  });

  if (!createRes.ok) {
    const errData = await createRes.json().catch(() => ({}));
    throw new Error(
      errData?.error?.message || `Impossible de créer le classeur Google Sheets (HTTP ${createRes.status}).`
    );
  }

  const created = await createRes.json();
  const spreadsheetId = created.spreadsheetId;
  const spreadsheetUrl =
    created.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;

  // Populate headers across all 3 tabs
  await workspaceFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        valueInputOption: 'USER_ENTERED',
        data: [
          { range: `${quoteSheetTab(SHEET_TAB_DAILY)}!A1:G1`, values: [TAB_HEADERS[SHEET_TAB_DAILY]] },
          { range: `${quoteSheetTab(SHEET_TAB_PASSAGES)}!A1:G1`, values: [TAB_HEADERS[SHEET_TAB_PASSAGES]] },
          { range: `${quoteSheetTab(SHEET_TAB_STUDENTS)}!A1:H1`, values: [TAB_HEADERS[SHEET_TAB_STUDENTS]] },
        ],
      }),
    }
  );

  // Format header rows cleanly (orange-amber CROU header bar, white bold text)
  await workspaceFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requests: [0, 1, 2].map((sheetId) => ({
          repeatCell: {
            range: { sheetId, startRowIndex: 0, endRowIndex: 1 },
            cell: {
              userEnteredFormat: {
                backgroundColor: { red: 0.917, green: 0.345, blue: 0.047 },
                textFormat: {
                  foregroundColor: { red: 1, green: 1, blue: 1 },
                  bold: true,
                  fontSize: 10,
                },
                horizontalAlignment: 'LEFT',
              },
            },
            fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment)',
          },
        })),
      }),
    }
  ).catch(() => {});

  const meta: CrouSpreadsheetMeta = {
    spreadsheetId,
    spreadsheetUrl,
    title: created.properties?.title || CROU_SHEET_TITLE,
    lastSyncedAt: new Date().toISOString(),
  };
  saveCrouSpreadsheetMeta(meta);
  return { ...meta, created: true };
}

/**
 * Sync today's CROU daily financial ledger & served tickets directly to Google Sheets (upsert without duplicates)
 */
export async function syncLedgerToGoogleSheet(ledger: DailyLedgerStats): Promise<SheetSyncResult> {
  const sheet = await ensureCrouAccountingSpreadsheet();
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheet.spreadsheetId)}`;
  const syncTime = new Date().toLocaleString('fr-FR');

  // Ensure headers exist on Bilan Journalier and scan existing dates in column A
  const dailyRange = encodeURIComponent(`${quoteSheetTab(SHEET_TAB_DAILY)}!A1:A`);
  const existingDailyRes = await workspaceFetch(`${base}/values/${dailyRange}`);
  const existingDailyJson = existingDailyRes.ok ? await existingDailyRes.json() : { values: [] };
  const dailyColA: any[][] = existingDailyJson.values || [];

  if (dailyColA.length === 0) {
    await workspaceFetch(
      `${base}/values/${encodeURIComponent(`${quoteSheetTab(SHEET_TAB_DAILY)}!A1:G1`)}?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ values: [TAB_HEADERS[SHEET_TAB_DAILY]] }),
      }
    );
  }

  let matchedRowNumber: number | null = null;
  for (let i = 1; i < dailyColA.length; i++) {
    if (String(dailyColA[i]?.[0] || '').trim() === ledger.date) {
      matchedRowNumber = i + 1;
      break;
    }
  }

  const dailyRow = [
    sanitizeSheetCell(ledger.date),
    sanitizeSheetCell(ledger.formattedDate || ledger.date),
    sanitizeSheetCell(ledger.totalTicketsSold || 0),
    sanitizeSheetCell(ledger.mealsValidated || 0),
    sanitizeSheetCell(ledger.ticketsInCirculation || 0),
    sanitizeSheetCell(ledger.revenueCollected || 0),
    sanitizeSheetCell(syncTime),
  ];

  if (matchedRowNumber) {
    const updateRes = await workspaceFetch(
      `${base}/values/${encodeURIComponent(`${quoteSheetTab(SHEET_TAB_DAILY)}!A${matchedRowNumber}:G${matchedRowNumber}`)}?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ values: [dailyRow] }),
      }
    );
    if (!updateRes.ok) {
      const errData = await updateRes.json().catch(() => ({}));
      throw new Error(errData?.error?.message || 'Échec de la mise à jour du Bilan Journalier dans Google Sheets.');
    }
  } else {
    const appendRes = await workspaceFetch(
      `${base}/values/${encodeURIComponent(`${quoteSheetTab(SHEET_TAB_DAILY)}!A:G`)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ values: [dailyRow] }),
      }
    );
    if (!appendRes.ok) {
      const errData = await appendRes.json().catch(() => ({}));
      throw new Error(errData?.error?.message || 'Échec de l’ajout du Bilan Journalier dans Google Sheets.');
    }
  }

  // Deduplicate and append new served tickets into "Passages Tourniquet"
  const passagesRange = encodeURIComponent(`${quoteSheetTab(SHEET_TAB_PASSAGES)}!A1:B`);
  const existingPassagesRes = await workspaceFetch(`${base}/values/${passagesRange}`);
  const existingPassagesJson = existingPassagesRes.ok ? await existingPassagesRes.json() : { values: [] };
  const passagesRows: any[][] = existingPassagesJson.values || [];

  if (passagesRows.length === 0) {
    await workspaceFetch(
      `${base}/values/${encodeURIComponent(`${quoteSheetTab(SHEET_TAB_PASSAGES)}!A1:G1`)}?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ values: [TAB_HEADERS[SHEET_TAB_PASSAGES]] }),
      }
    );
  }

  const existingTicketKeys = new Set<string>();
  for (let i = 1; i < passagesRows.length; i++) {
    const rowDate = String(passagesRows[i]?.[0] || '').trim();
    const rowTkt = String(passagesRows[i]?.[1] || '').trim().toUpperCase();
    if (rowTkt) {
      existingTicketKeys.add(`${rowDate}|${rowTkt}`);
    }
  }

  const newPassages = (ledger.servedTickets || [])
    .filter((t) => {
      const key = `${ledger.date}|${String(t.ticketNumber || '').trim().toUpperCase()}`;
      return Boolean(t.ticketNumber) && !existingTicketKeys.has(key);
    })
    .map((t) => [
      sanitizeSheetCell(ledger.date),
      sanitizeSheetCell(t.ticketNumber),
      sanitizeSheetCell(t.studentMatricule || ''),
      sanitizeSheetCell(t.studentName || ''),
      sanitizeSheetCell(t.dishName || 'Ticket Repas CROU'),
      sanitizeSheetCell(t.validationTime || ''),
      sanitizeSheetCell(t.price || 200),
    ]);

  const CHUNK_SIZE = 2000;
  for (let i = 0; i < newPassages.length; i += CHUNK_SIZE) {
    const chunk = newPassages.slice(i, i + CHUNK_SIZE);
    const appPassRes = await workspaceFetch(
      `${base}/values/${encodeURIComponent(`${quoteSheetTab(SHEET_TAB_PASSAGES)}!A:G`)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ values: chunk }),
      }
    );
    if (!appPassRes.ok) {
      const errData = await appPassRes.json().catch(() => ({}));
      throw new Error(errData?.error?.message || 'Erreur lors de la synchronisation des passages tourniquet.');
    }
  }

  const updatedMeta: CrouSpreadsheetMeta = {
    spreadsheetId: sheet.spreadsheetId,
    spreadsheetUrl: sheet.spreadsheetUrl,
    title: sheet.title,
    lastSyncedAt: new Date().toISOString(),
  };
  saveCrouSpreadsheetMeta(updatedMeta);

  return {
    ...updatedMeta,
    mode: sheet.created ? 'created' : 'updated',
    rowsWritten: 1 + newPassages.length,
    ticketsAppended: newPassages.length,
  };
}

/**
 * Sync the full UPGC student registry directly into the "Registre Étudiants" Google Sheet tab
 */
export async function syncStudentsToGoogleSheet(students: UserProfile[]): Promise<SheetSyncResult> {
  const sheet = await ensureCrouAccountingSpreadsheet();
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheet.spreadsheetId)}`;

  // Clear old student registry values before clean full refresh
  await workspaceFetch(
    `${base}/values/${encodeURIComponent(`${quoteSheetTab(SHEET_TAB_STUDENTS)}!A1:H`)}:clear`,
    { method: 'POST' }
  );

  const allRows: Array<Array<string | number>> = [
    TAB_HEADERS[SHEET_TAB_STUDENTS],
    ...students.map((s) => {
      const validCount =
        typeof s.ticketCounts?.valid === 'number'
          ? s.ticketCounts.valid
          : (s.savedTickets || []).filter((t) => t.status === 'valid').length;
      return [
        sanitizeSheetCell(s.matricule || s.uid),
        sanitizeSheetCell(s.displayName || ''),
        sanitizeSheetCell(s.email || ''),
        sanitizeSheetCell(s.phone || ''),
        sanitizeSheetCell(s.campus || 'UPGC Korhogo'),
        sanitizeSheetCell(s.balance || 0),
        sanitizeSheetCell(validCount),
        sanitizeSheetCell(s.createdAt || ''),
      ];
    }),
  ];

  // Chunk large registries (5,000 - 25,000+ students) cleanly
  const CHUNK_SIZE = 2500;
  for (let start = 0; start < allRows.length; start += CHUNK_SIZE) {
    const chunk = allRows.slice(start, start + CHUNK_SIZE);
    const startRow = start + 1;
    const endRow = start + chunk.length;
    const range = `${quoteSheetTab(SHEET_TAB_STUDENTS)}!A${startRow}:H${endRow}`;
    const putRes = await workspaceFetch(
      `${base}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ values: chunk }),
      }
    );
    if (!putRes.ok) {
      const errData = await putRes.json().catch(() => ({}));
      throw new Error(errData?.error?.message || 'Erreur lors de la synchronisation du Registre Étudiants.');
    }
  }

  const updatedMeta: CrouSpreadsheetMeta = {
    spreadsheetId: sheet.spreadsheetId,
    spreadsheetUrl: sheet.spreadsheetUrl,
    title: sheet.title,
    lastSyncedAt: new Date().toISOString(),
  };
  saveCrouSpreadsheetMeta(updatedMeta);

  return {
    ...updatedMeta,
    mode: sheet.created ? 'created' : 'updated',
    rowsWritten: students.length,
  };
}
