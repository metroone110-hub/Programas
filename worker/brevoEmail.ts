// Envoi d'e-mails transactionnels via API Brevo v3 (Cloudflare Workers)

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DEFAULT_PROGRAMAS_URL = 'https://programas-upgc.metroone110.workers.dev';

function escHtml(v: string): string {
  return String(v || '').replace(/[<>&"']/g, (c) => {
    switch (c) {
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '&': return '&amp;';
      case '"': return '&quot;';
      case "'": return '&#39;';
      default: return c;
    }
  });
}

function resolveAppUrl(env: any): string {
  const raw = String(env?.PUBLIC_APP_URL || env?.APP_URL || DEFAULT_PROGRAMAS_URL).trim();
  if (!raw || !/^https?:\/\//i.test(raw)) return DEFAULT_PROGRAMAS_URL;
  return raw.replace(/\/+$/, '');
}

export function generate6DigitOtp(): string {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  const code = 100000 + (arr[0] % 900000);
  return String(code);
}

export function maskEmailAddress(email: string): string {
  const clean = String(email || '').trim().toLowerCase();
  const atIdx = clean.indexOf('@');
  if (atIdx <= 1) return '***@***';
  const local = clean.slice(0, atIdx);
  const domain = clean.slice(atIdx + 1);
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}${'*'.repeat(Math.max(3, local.length - visible.length))}@${domain}`;
}

function renderSummaryRows(rows: Array<{ label: string; value: string; mono?: boolean }>): string {
  const rowsHtml = rows
    .map((row, idx) => {
      const borderBottom = idx < rows.length - 1 ? 'border-bottom:1px solid #e2e8f0;' : 'border-bottom:1px solid #e2e8f0;';
      const valueStyle = row.mono
        ? 'font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:700;color:#0f172a;'
        : 'font-weight:700;color:#0f172a;';
      return `
      <tr>
        <td style="padding:13px 0;${borderBottom}font-size:15px;color:#475569;">${escHtml(row.label)}</td>
        <td align="right" style="padding:13px 0;${borderBottom}font-size:15px;${valueStyle}">${escHtml(row.value)}</td>
      </tr>`;
    })
    .join('');

  return `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;border-top:1.5px solid #0f172a;margin:0 0 24px;">
      ${rowsHtml}
    </table>`;
}

function renderPrimaryButton(label: string, href: string): string {
  const safeHref = escHtml(href);
  return `
    <div style="margin:0 0 18px;">
      <a href="${safeHref}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background:#0f172a;color:#ffffff;font-size:15px;font-weight:700;line-height:1.2;text-decoration:none;padding:14px 24px;border-radius:10px;">
        ${escHtml(label)}
      </a>
    </div>`;
}

function wrapEmailLayout(params: {
  appUrl: string;
  headline: string;
  bodyHtml: string;
  accentColor?: string;
  brandSubtitle?: string;
}): string {
  const accentColor = params.accentColor || '#ea580c';
  const brandSubtitle = params.brandSubtitle || 'CROU de Korhogo';
  const safeUrl = escHtml(params.appUrl);
  const logoUrl = `${safeUrl}/pwa-192x192.png`;

  return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1.0" />
</head>
<body style="margin:0;padding:0;background:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;-webkit-font-smoothing:antialiased;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f5f7;padding:20px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:540px;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
          <!-- Barre supérieure orange -->
          <tr>
            <td style="background:${accentColor};height:4px;font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <!-- En-tête logo Programas + CROU de Korhogo -->
          <tr>
            <td style="padding:18px 26px;background:#ffffff;border-bottom:1px solid #e2e8f0;">
              <table role="presentation" cellspacing="0" cellpadding="0">
                <tr>
                  <td valign="middle" style="padding-right:12px;">
                    <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;display:block;">
                      <img src="${logoUrl}" alt="Programas" width="40" height="40" style="display:block;width:40px;height:40px;border-radius:10px;border:0;" />
                    </a>
                  </td>
                  <td valign="middle">
                    <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;color:#0f172a;font-size:17px;font-weight:800;letter-spacing:-0.02em;display:block;line-height:1.2;">
                      Programas
                    </a>
                    <div style="font-size:13px;font-weight:500;color:#64748b;line-height:1.3;margin-top:2px;">
                      ${escHtml(brandSubtitle)}
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <!-- Corps principal -->
          <tr>
            <td style="padding:28px 26px 26px;background:#ffffff;">
              <h1 style="margin:0 0 20px;font-size:24px;font-weight:800;line-height:1.25;letter-spacing:-0.02em;color:#0f172a;">
                ${escHtml(params.headline)}
              </h1>
              ${params.bodyHtml}
            </td>
          </tr>
          <!-- Pied de page institutionnel -->
          <tr>
            <td style="padding:18px 26px;background:#f4f5f7;border-top:1px solid #e2e8f0;font-size:12.5px;line-height:1.55;color:#64748b;">
              <div>Message automatique, merci de ne pas y répondre.</div>
              <div>CROU de Korhogo, Université Peleforo Gon Coulibaly, Côte d&apos;Ivoire</div>
              <div style="margin-top:6px;">
                <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="color:#0f172a;font-weight:600;text-decoration:underline;">
                  Accéder à Programas (${safeUrl})
                </a>
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`.trim();
}

async function sendBrevoEmail(
  env: any,
  params: {
    toEmail: string;
    toName?: string;
    subject: string;
    htmlContent: string;
    textContent: string;
  }
): Promise<{ ok: boolean; error?: string }> {
  const apiKey = String(env?.BREVO_API_KEY || '').trim();
  const toEmail = String(params.toEmail || '').trim().toLowerCase();
  if (!apiKey || !EMAIL_RE.test(toEmail)) {
    return { ok: false, error: 'Configuration Brevo ou destinataire invalide.' };
  }

  const senderEmail = String(env?.BREVO_SENDER_EMAIL || 'metroone110@gmail.com').trim();
  const senderName = String(env?.BREVO_SENDER_NAME || 'Programas · CROU Korhogo').trim();

  try {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        sender: { name: senderName, email: senderEmail },
        to: [{ email: toEmail, name: params.toName || 'Étudiant UPGC' }],
        subject: params.subject,
        htmlContent: params.htmlContent,
        textContent: params.textContent,
      }),
    });

    if (res.ok) return { ok: true };
    const errBody = await res.text().catch(() => '');
    return {
      ok: false,
      error: `Erreur Brevo (${res.status})${errBody ? `: ${errBody.slice(0, 140)}` : ''}`,
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Erreur réseau Brevo.' };
  }
}

export async function sendRecoveryOtpEmail(
  env: any,
  params: { toEmail: string; toName: string; otpCode: string }
): Promise<{ ok: boolean; error?: string }> {
  const appUrl = resolveAppUrl(env);
  const bodyHtml = `
    <p style="margin:0 0 14px;font-size:15px;color:#1e293b;">Bonjour <strong>${escHtml(params.toName)}</strong>,</p>
    <p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:#334155;">
      Voici votre code de vérification à 6 chiffres pour réinitialiser le mot de passe de votre compte Programas :
    </p>
    <div style="background:#f8fafc;border:1.5px solid #0f172a;border-radius:12px;padding:18px;text-align:center;margin:0 0 22px;">
      <span style="font-size:34px;font-weight:900;letter-spacing:8px;color:#ea580c;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">
        ${escHtml(params.otpCode)}
      </span>
    </div>
    ${renderPrimaryButton('Ouvrir Programas', appUrl)}
    <p style="margin:0 0 8px;font-size:13.5px;color:#64748b;">
      Ce code est valable <strong>10 minutes</strong>. Ne le partagez avec personne.
    </p>
    <p style="margin:0;font-size:13px;color:#64748b;">
      Si vous n&apos;êtes pas à l&apos;origine de cette demande, ignorez simplement cet e-mail.
    </p>`;

  return sendBrevoEmail(env, {
    toEmail: params.toEmail,
    toName: params.toName,
    subject: `${params.otpCode} — Votre code de sécurité Programas CROU`,
    htmlContent: wrapEmailLayout({
      appUrl,
      headline: 'Code de sécurité à usage unique',
      bodyHtml,
    }),
    textContent: `Bonjour ${params.toName},\n\nVotre code de vérification Programas (CROU Korhogo) est : ${params.otpCode}\n\nValable 10 minutes. Ne le partagez avec personne.\nAccès Programas : ${appUrl}`,
  });
}

export async function sendEmailLoginOtpEmail(
  env: any,
  params: { toEmail: string; toName: string; otpCode: string }
): Promise<{ ok: boolean; error?: string }> {
  const appUrl = resolveAppUrl(env);
  const bodyHtml = `
    <p style="margin:0 0 14px;font-size:15px;color:#1e293b;">Bonjour <strong>${escHtml(params.toName)}</strong>,</p>
    <p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:#334155;">
      Voici votre code de connexion directe à 6 chiffres pour accéder à votre espace Programas :
    </p>
    <div style="background:#f8fafc;border:1.5px solid #0f172a;border-radius:12px;padding:18px;text-align:center;margin:0 0 22px;">
      <span style="font-size:34px;font-weight:900;letter-spacing:8px;color:#ea580c;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">
        ${escHtml(params.otpCode)}
      </span>
    </div>
    ${renderPrimaryButton('Ouvrir Programas', appUrl)}
    <p style="margin:0 0 8px;font-size:13.5px;color:#64748b;">
      Ce code est valable <strong>10 minutes</strong>. Ne le partagez avec personne.
    </p>
    <p style="margin:0;font-size:13px;color:#64748b;">
      Si vous n&apos;êtes pas à l&apos;origine de cette demande, ignorez simplement cet e-mail.
    </p>`;

  return sendBrevoEmail(env, {
    toEmail: params.toEmail,
    toName: params.toName,
    subject: `${params.otpCode} — Code de connexion Programas CROU`,
    htmlContent: wrapEmailLayout({
      appUrl,
      headline: 'Code de connexion Programas',
      bodyHtml,
    }),
    textContent: `Bonjour ${params.toName},\n\nVotre code de connexion Programas (CROU Korhogo) est : ${params.otpCode}\n\nValable 10 minutes. Ne le partagez avec personne.\nAccès Programas : ${appUrl}`,
  });
}

// #1 — Reçu officiel par e-mail après achat de tickets DexPay / Jeko
export async function sendPaymentReceiptEmail(
  env: any,
  params: {
    toEmail: string;
    toName: string;
    matricule: string;
    ticketCount: number;
    amountFcfa: number;
    reference: string;
    ticketNumbers?: string[];
  }
): Promise<{ ok: boolean; error?: string }> {
  const appUrl = resolveAppUrl(env);
  const dateStr = new Date().toLocaleString('fr-FR', { timeZone: 'Africa/Abidjan' });
  const serialPreview = (params.ticketNumbers || []).slice(0, 6).join(', ');
  const extraCount = Math.max(0, (params.ticketNumbers || []).length - 6);

  const summaryRows: Array<{ label: string; value: string; mono?: boolean }> = [
    { label: 'Tickets crédités', value: `${params.ticketCount} ticket(s) repas` },
    { label: 'Montant réglé', value: `${params.amountFcfa.toLocaleString('fr-FR')} FCFA` },
    { label: 'Matricule', value: params.matricule, mono: true },
    { label: 'Référence paiement', value: params.reference, mono: true },
    { label: 'Date', value: dateStr },
  ];
  if (serialPreview) {
    summaryRows.push({
      label: 'N° de tickets',
      value: `${serialPreview}${extraCount > 0 ? ` (+${extraCount})` : ''}`,
      mono: true,
    });
  }

  const bodyHtml = `
    <p style="margin:0 0 14px;font-size:15px;color:#1e293b;">Bonjour <strong>${escHtml(params.toName)}</strong>,</p>
    <p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:#334155;">
      Votre paiement a été confirmé avec succès. Vos tickets repas sont immédiatement disponibles dans votre espace Programas.
    </p>
    ${renderSummaryRows(summaryRows)}
    ${renderPrimaryButton('Afficher mes tickets sur Programas', appUrl)}
    <p style="margin:0;font-size:13.5px;line-height:1.5;color:#64748b;">
      Conservez cet e-mail comme justificatif officiel en cas de contrôle au guichet du CROU Korhogo.
    </p>`;

  return sendBrevoEmail(env, {
    toEmail: params.toEmail,
    toName: params.toName,
    subject: `Reçu officiel — ${params.ticketCount} ticket(s) repas CROU (${params.amountFcfa} FCFA)`,
    htmlContent: wrapEmailLayout({
      appUrl,
      headline: 'Reçu officiel de paiement',
      bodyHtml,
    }),
    textContent: `Bonjour ${params.toName},\n\nPaiement confirmé sur Programas !\n- Tickets : ${params.ticketCount}\n- Montant : ${params.amountFcfa} FCFA\n- Matricule : ${params.matricule}\n- Référence : ${params.reference}\n- Date : ${dateStr}\n\nOuvrir Programas : ${appUrl}`,
  });
}

export const sendJekoReceiptEmail = sendPaymentReceiptEmail;

// #3a — Alerte sécurité : Mot de passe modifié
export async function sendPasswordChangedAlertEmail(
  env: any,
  params: { toEmail: string; toName: string; matricule: string; source: 'otp' | 'admin' }
): Promise<{ ok: boolean; error?: string }> {
  const appUrl = resolveAppUrl(env);
  const dateStr = new Date().toLocaleString('fr-FR', { timeZone: 'Africa/Abidjan' });
  const detail =
    params.source === 'admin'
      ? "Votre mot de passe vient d'être réinitialisé par l'administration du CROU Korhogo."
      : "Le mot de passe de votre compte Programas vient d'être modifié avec succès.";

  const bodyHtml = `
    <p style="margin:0 0 14px;font-size:15px;color:#1e293b;">Bonjour <strong>${escHtml(params.toName)}</strong>,</p>
    <p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:#334155;">${escHtml(detail)}</p>
    ${renderSummaryRows([
      { label: 'Matricule', value: params.matricule, mono: true },
      { label: 'Date', value: dateStr },
    ])}
    ${renderPrimaryButton('Ouvrir Programas', appUrl)}
    <p style="margin:0;font-size:13.5px;line-height:1.5;color:#64748b;">
      Si vous n&apos;êtes pas à l&apos;origine de ce changement, contactez immédiatement l&apos;administration du CROU Korhogo.
    </p>`;

  return sendBrevoEmail(env, {
    toEmail: params.toEmail,
    toName: params.toName,
    subject: 'Alerte sécurité — Mot de passe Programas modifié',
    htmlContent: wrapEmailLayout({
      appUrl,
      headline: 'Modification de votre mot de passe',
      bodyHtml,
    }),
    textContent: `Bonjour ${params.toName},\n\n${detail}\nMatricule : ${params.matricule}\nDate : ${dateStr}\nOuvrir Programas : ${appUrl}`,
  });
}

// #3b — Alerte sécurité : Compte bloqué (5 essais PIN)
export async function sendAccountBlockedAlertEmail(
  env: any,
  params: { toEmail: string; toName: string; matricule: string; reason: string }
): Promise<{ ok: boolean; error?: string }> {
  const appUrl = resolveAppUrl(env);
  const dateStr = new Date().toLocaleString('fr-FR', { timeZone: 'Africa/Abidjan' });
  const bodyHtml = `
    <p style="margin:0 0 14px;font-size:15px;color:#1e293b;">Bonjour <strong>${escHtml(params.toName)}</strong>,</p>
    <p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:#334155;">
      Par mesure de sécurité, votre compte Programas a été temporairement verrouillé.
    </p>
    ${renderSummaryRows([
      { label: 'Motif', value: params.reason },
      { label: 'Matricule', value: params.matricule, mono: true },
      { label: 'Date', value: dateStr },
    ])}
    ${renderPrimaryButton('Accéder à Programas', appUrl)}
    <p style="margin:0;font-size:13.5px;line-height:1.5;color:#64748b;">
      Pour débloquer votre compte et sécuriser vos tickets, présentez votre carte d&apos;étudiant à l&apos;administration du CROU Korhogo.
    </p>`;

  return sendBrevoEmail(env, {
    toEmail: params.toEmail,
    toName: params.toName,
    subject: 'Alerte sécurité — Compte Programas temporairement verrouillé',
    htmlContent: wrapEmailLayout({
      appUrl,
      headline: 'Compte temporairement verrouillé',
      bodyHtml,
    }),
    textContent: `Bonjour ${params.toName},\n\nVotre compte Programas (${params.matricule}) a été verrouillé.\nMotif : ${params.reason}\nDate : ${dateStr}\n\nPrésentez votre carte d'étudiant à l'administration CROU Korhogo.\nProgramas : ${appUrl}`,
  });
}

// #3c — Notification de ticket offert (« Offrir un ticket »)
export async function sendTicketGiftReceivedEmail(
  env: any,
  params: {
    toEmail: string;
    toName: string;
    senderName: string;
    senderMatricule: string;
    ticketNumber: string;
  }
): Promise<{ ok: boolean; error?: string }> {
  const appUrl = resolveAppUrl(env);
  const bodyHtml = `
    <p style="margin:0 0 14px;font-size:15px;color:#1e293b;">Bonjour <strong>${escHtml(params.toName)}</strong>,</p>
    <p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:#334155;">
      <strong>${escHtml(params.senderName)}</strong> (<span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${escHtml(params.senderMatricule)}</span>) vient de vous offrir un ticket repas CROU sur Programas.
    </p>
    ${renderSummaryRows([
      { label: 'N° du ticket', value: params.ticketNumber, mono: true },
      { label: 'Valeur', value: '1 repas (200 FCFA)' },
      { label: 'Statut', value: 'Prêt pour le tourniquet' },
    ])}
    ${renderPrimaryButton('Ouvrir mon ticket sur Programas', appUrl)}
    <p style="margin:0;font-size:13.5px;line-height:1.5;color:#64748b;">
      Ouvrez votre application Programas (onglet Tickets) pour afficher votre QR code au Resto U.
    </p>`;

  return sendBrevoEmail(env, {
    toEmail: params.toEmail,
    toName: params.toName,
    subject: `${params.senderName} vous a offert un ticket repas CROU sur Programas`,
    htmlContent: wrapEmailLayout({
      appUrl,
      headline: 'Ticket repas reçu',
      bodyHtml,
    }),
    textContent: `Bonjour ${params.toName},\n\n${params.senderName} (${params.senderMatricule}) vous a offert un ticket repas CROU (${params.ticketNumber}) sur Programas.\nOuvrez Programas pour l'utiliser au Resto U : ${appUrl}`,
  });
}

// #4 — Rapport journalier automatique pour la Direction CROU (Admin, 21h00)
export async function sendDailyAdminReportEmail(
  env: any,
  params: {
    dateStr: string;
    ticketsSoldToday: number;
    revenueTodayFcfa: number;
    ticketsScannedToday: number;
    fraudAlertsToday: number;
    totalStudents: number;
  }
): Promise<{ ok: boolean; error?: string }> {
  const appUrl = resolveAppUrl(env);
  const adminEmail = String(
    env?.ADMIN_REPORT_EMAIL || env?.BREVO_SENDER_EMAIL || 'metroone110@gmail.com'
  ).trim();

  const bodyHtml = `
    <p style="margin:0 0 14px;font-size:15px;color:#1e293b;">Bonjour Direction CROU Korhogo,</p>
    <p style="margin:0 0 22px;font-size:15px;line-height:1.5;color:#334155;">
      Veuillez trouver ci-dessous l&apos;activité enregistrée ce jour au Resto U.
    </p>
    ${renderSummaryRows([
      { label: 'Recette (valeur repas)', value: `${params.revenueTodayFcfa.toLocaleString('fr-FR')} FCFA` },
      { label: 'Tickets vendus', value: String(params.ticketsSoldToday) },
      { label: 'Tickets scannés', value: String(params.ticketsScannedToday) },
      { label: 'Alertes de fraude', value: String(params.fraudAlertsToday) },
      { label: 'Étudiants inscrits', value: String(params.totalStudents) },
    ])}
    ${renderPrimaryButton('Consulter le tableau de bord', appUrl)}
    ${
      params.fraudAlertsToday > 0
        ? `<p style="margin:0;font-size:13.5px;line-height:1.5;color:#64748b;">Des alertes de fraude sont à vérifier dans l&apos;application.</p>`
        : `<p style="margin:0;font-size:13.5px;line-height:1.5;color:#64748b;">Aucune alerte de fraude signalée aujourd&apos;hui.</p>`
    }`;

  return sendBrevoEmail(env, {
    toEmail: adminEmail,
    toName: 'Direction CROU Korhogo',
    subject: `Rapport journalier du ${params.dateStr} — ${params.ticketsSoldToday} tickets vendus (${params.revenueTodayFcfa} FCFA)`,
    htmlContent: wrapEmailLayout({
      appUrl,
      headline: `Rapport journalier du ${params.dateStr}`,
      bodyHtml,
      accentColor: '#ea580c',
      brandSubtitle: 'CROU de Korhogo',
    }),
    textContent: `Rapport journalier du ${params.dateStr} — CROU de Korhogo\n\nBonjour Direction CROU Korhogo,\nVeuillez trouver ci-dessous l'activité enregistrée ce jour au Resto U :\n- Recette (valeur repas) : ${params.revenueTodayFcfa} FCFA\n- Tickets vendus : ${params.ticketsSoldToday}\n- Tickets scannés : ${params.ticketsScannedToday}\n- Alertes de fraude : ${params.fraudAlertsToday}\n- Étudiants inscrits : ${params.totalStudents}\n\nConsulter le tableau de bord : ${appUrl}`,
  });
}

export async function sendRegistrationConfirmationEmail(
  env: any,
  params: { toEmail: string; toName: string; matricule: string; campus?: string }
): Promise<{ ok: boolean; error?: string }> {
  const appUrl = resolveAppUrl(env);
  const campusStr = params.campus || 'Campus UPGC Korhogo';
  const bodyHtml = `
    <p style="margin:0 0 14px;font-size:15px;color:#1e293b;">Bonjour <strong>${escHtml(params.toName)}</strong>,</p>
    <p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:#334155;">
      Votre compte étudiant Programas · CROU Korhogo a bien été créé et activé.
    </p>
    ${renderSummaryRows([
      { label: 'Titulaire', value: params.toName },
      { label: 'Matricule', value: params.matricule, mono: true },
      { label: 'Campus', value: campusStr },
    ])}
    ${renderPrimaryButton('Accéder à Programas', appUrl)}
    <p style="margin:0;font-size:13.5px;line-height:1.5;color:#64748b;">
      Vous pouvez désormais acheter vos tickets repas (200 FCFA) et scanner votre QR code directement au Resto U.
    </p>`;

  return sendBrevoEmail(env, {
    toEmail: params.toEmail,
    toName: params.toName,
    subject: 'Bienvenue sur Programas · Confirmation de votre compte CROU Korhogo',
    htmlContent: wrapEmailLayout({
      appUrl,
      headline: 'Bienvenue sur Programas',
      bodyHtml,
    }),
    textContent: `Bonjour ${params.toName},\n\nVotre compte Programas (CROU Korhogo) est activé !\nMatricule : ${params.matricule}\nCampus : ${campusStr}\n\nAccéder à Programas : ${appUrl}`,
  });
}
