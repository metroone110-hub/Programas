// Envoi d'e-mails transactionnels via API Brevo v3 (Cloudflare Workers)

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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

function wrapEmailLayout(headerSubtitle: string, bodyHtml: string, accentColor = '#ea580c'): string {
  return `<!DOCTYPE html>
<html lang="fr">
<body style="margin:0;padding:0;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:28px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" style="max-width:500px;background:#ffffff;border-radius:20px;border:1px solid #e2e8f0;overflow:hidden;box-shadow:0 8px 24px rgba(15,23,42,0.06);">
          <tr>
            <td style="background:${accentColor};padding:22px 24px;color:#ffffff;">
              <div style="font-size:18px;font-weight:800;letter-spacing:-0.02em;">Programas · CROU Korhogo</div>
              <div style="font-size:12px;opacity:0.92;margin-top:4px;">${escHtml(headerSubtitle)}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:26px 24px;">
              ${bodyHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:14px 24px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:11px;color:#94a3b8;text-align:center;">
              Programas · Université Peleforo Gbon Coulibaly (UPGC Korhogo)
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
  const bodyHtml = `
    <p style="margin:0 0 12px;font-size:15px;">Bonjour <strong>${escHtml(params.toName)}</strong>,</p>
    <p style="margin:0 0 18px;font-size:14px;line-height:1.5;color:#475569;">
      Voici votre code de vérification à 6 chiffres pour réinitialiser le mot de passe de votre compte <strong>Programas</strong> :
    </p>
    <div style="background:#fff7ed;border:2px dashed #ea580c;border-radius:16px;padding:18px;text-align:center;margin:0 0 18px;">
      <span style="font-size:34px;font-weight:900;letter-spacing:8px;color:#ea580c;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">
        ${escHtml(params.otpCode)}
      </span>
    </div>
    <p style="margin:0 0 10px;font-size:13px;color:#64748b;">
      ⏱️ Ce code est valable <strong>10 minutes</strong>. Ne le partagez avec personne.
    </p>
    <p style="margin:0;font-size:12px;color:#94a3b8;">
      Si vous n'êtes pas à l'origine de cette demande, ignorez simplement cet e-mail.
    </p>`;

  return sendBrevoEmail(env, {
    toEmail: params.toEmail,
    toName: params.toName,
    subject: `${params.otpCode} — Votre code de sécurité Programas CROU`,
    htmlContent: wrapEmailLayout('Code de sécurité à usage unique (OTP)', bodyHtml),
    textContent: `Bonjour ${params.toName},\n\nVotre code de vérification Programas (CROU Korhogo) est : ${params.otpCode}\n\nValable 10 minutes. Ne le partagez avec personne.`,
  });
}

export async function sendEmailLoginOtpEmail(
  env: any,
  params: { toEmail: string; toName: string; otpCode: string }
): Promise<{ ok: boolean; error?: string }> {
  const bodyHtml = `
    <p style="margin:0 0 12px;font-size:15px;">Bonjour <strong>${escHtml(params.toName)}</strong>,</p>
    <p style="margin:0 0 18px;font-size:14px;line-height:1.5;color:#475569;">
      Voici votre code de connexion directe à 6 chiffres pour accéder à votre espace <strong>Programas</strong> :
    </p>
    <div style="background:#fff7ed;border:2px dashed #ea580c;border-radius:16px;padding:18px;text-align:center;margin:0 0 18px;">
      <span style="font-size:34px;font-weight:900;letter-spacing:8px;color:#ea580c;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">
        ${escHtml(params.otpCode)}
      </span>
    </div>
    <p style="margin:0 0 10px;font-size:13px;color:#64748b;">
      ⏱️ Ce code est valable <strong>10 minutes</strong>. Ne le partagez avec personne.
    </p>
    <p style="margin:0;font-size:12px;color:#94a3b8;">
      Si vous n'êtes pas à l'origine de cette demande, ignorez simplement cet e-mail.
    </p>`;

  return sendBrevoEmail(env, {
    toEmail: params.toEmail,
    toName: params.toName,
    subject: `${params.otpCode} — Code de connexion Programas CROU`,
    htmlContent: wrapEmailLayout('Connexion rapide par e-mail (OTP)', bodyHtml),
    textContent: `Bonjour ${params.toName},\n\nVotre code de connexion Programas (CROU Korhogo) est : ${params.otpCode}\n\nValable 10 minutes. Ne le partagez avec personne.`,
  });
}

// #1 — Reçu officiel par e-mail après achat de tickets DexPay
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
  const dateStr = new Date().toLocaleString('fr-FR', { timeZone: 'Africa/Abidjan' });
  const serialPreview = (params.ticketNumbers || []).slice(0, 6).join(', ');
  const extraCount = Math.max(0, (params.ticketNumbers || []).length - 6);

  const bodyHtml = `
    <p style="margin:0 0 12px;font-size:15px;">Bonjour <strong>${escHtml(params.toName)}</strong>,</p>
    <p style="margin:0 0 18px;font-size:14px;line-height:1.5;color:#475569;">
      Votre paiement via <strong>DexPay</strong> a été confirmé avec succès ! Vos tickets repas sont immédiatement disponibles dans votre espace <strong>Programas</strong>.
    </p>
    <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:16px;padding:16px;margin:0 0 18px;font-size:13.5px;line-height:1.7;">
      <div><strong>Tickets crédités :</strong> ${params.ticketCount} ticket(s) repas</div>
      <div><strong>Montant réglé :</strong> ${params.amountFcfa} FCFA</div>
      <div><strong>Matricule :</strong> <span style="font-family:monospace;">${escHtml(params.matricule)}</span></div>
      <div><strong>Référence DexPay :</strong> <span style="font-family:monospace;">${escHtml(params.reference)}</span></div>
      <div><strong>Date :</strong> ${escHtml(dateStr)}</div>
      ${serialPreview ? `<div><strong>N° de tickets :</strong> <span style="font-family:monospace;font-size:12px;">${escHtml(serialPreview)}${extraCount > 0 ? ` (+${extraCount})` : ''}</span></div>` : ''}
    </div>
    <p style="margin:0;font-size:12.5px;color:#64748b;">
      Conservez cet e-mail comme justificatif officiel en cas de contrôle au guichet du CROU Korhogo.
    </p>`;

  return sendBrevoEmail(env, {
    toEmail: params.toEmail,
    toName: params.toName,
    subject: `Reçu officiel — ${params.ticketCount} ticket(s) repas CROU (${params.amountFcfa} FCFA)`,
    htmlContent: wrapEmailLayout('Reçu officiel de paiement', bodyHtml, '#16a34a'),
    textContent: `Bonjour ${params.toName},\n\nPaiement confirmé sur Programas (DexPay) !\n- Tickets : ${params.ticketCount}\n- Montant : ${params.amountFcfa} FCFA\n- Matricule : ${params.matricule}\n- Référence : ${params.reference}\n- Date : ${dateStr}\n\nBon appétit au Resto U !`,
  });
}

export const sendJekoReceiptEmail = sendPaymentReceiptEmail;

// #3a — Alerte sécurité : Mot de passe modifié
export async function sendPasswordChangedAlertEmail(
  env: any,
  params: { toEmail: string; toName: string; matricule: string; source: 'otp' | 'admin' }
): Promise<{ ok: boolean; error?: string }> {
  const dateStr = new Date().toLocaleString('fr-FR', { timeZone: 'Africa/Abidjan' });
  const detail =
    params.source === 'admin'
      ? "Votre mot de passe vient d'être réinitialisé par l'administration du CROU Korhogo."
      : "Le mot de passe de votre compte Programas vient d'être modifié avec succès.";

  const bodyHtml = `
    <p style="margin:0 0 12px;font-size:15px;">Bonjour <strong>${escHtml(params.toName)}</strong>,</p>
    <p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#475569;">${escHtml(detail)}</p>
    <div style="background:#fff7ed;border:1px solid #fed7aa;border-radius:14px;padding:14px;margin:0 0 16px;font-size:13px;">
      <div><strong>Matricule :</strong> <span style="font-family:monospace;">${escHtml(params.matricule)}</span></div>
      <div><strong>Date :</strong> ${escHtml(dateStr)}</div>
    </div>
    <p style="margin:0;font-size:12.5px;color:#64748b;">
      Si vous n'êtes pas à l'origine de ce changement, contactez immédiatement l'administration du CROU Korhogo.
    </p>`;

  return sendBrevoEmail(env, {
    toEmail: params.toEmail,
    toName: params.toName,
    subject: 'Alerte sécurité — Mot de passe Programas modifié',
    htmlContent: wrapEmailLayout('Alerte de sécurité', bodyHtml, '#ea580c'),
    textContent: `Bonjour ${params.toName},\n\n${detail}\nMatricule : ${params.matricule}\nDate : ${dateStr}`,
  });
}

// #3b — Alerte sécurité : Compte bloqué (5 essais PIN)
export async function sendAccountBlockedAlertEmail(
  env: any,
  params: { toEmail: string; toName: string; matricule: string; reason: string }
): Promise<{ ok: boolean; error?: string }> {
  const dateStr = new Date().toLocaleString('fr-FR', { timeZone: 'Africa/Abidjan' });
  const bodyHtml = `
    <p style="margin:0 0 12px;font-size:15px;">Bonjour <strong>${escHtml(params.toName)}</strong>,</p>
    <p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#475569;">
      Par mesure de sécurité, votre compte <strong>Programas</strong> a été temporairement verrouillé.
    </p>
    <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:14px;padding:14px;margin:0 0 16px;font-size:13px;color:#991b1b;">
      <div><strong>Motif :</strong> ${escHtml(params.reason)}</div>
      <div><strong>Matricule :</strong> <span style="font-family:monospace;">${escHtml(params.matricule)}</span></div>
      <div><strong>Date :</strong> ${escHtml(dateStr)}</div>
    </div>
    <p style="margin:0;font-size:13px;color:#475569;">
      Pour débloquer votre compte et sécuriser vos tickets, présentez votre carte d'étudiant à l'administration du CROU Korhogo.
    </p>`;

  return sendBrevoEmail(env, {
    toEmail: params.toEmail,
    toName: params.toName,
    subject: 'Alerte sécurité — Compte Programas temporairement verrouillé',
    htmlContent: wrapEmailLayout('Protection de compte', bodyHtml, '#dc2626'),
    textContent: `Bonjour ${params.toName},\n\nVotre compte Programas (${params.matricule}) a été verrouillé.\nMotif : ${params.reason}\nDate : ${dateStr}\n\nPrésentez votre carte d'étudiant à l'administration CROU Korhogo.`,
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
  const bodyHtml = `
    <p style="margin:0 0 12px;font-size:15px;">Bonjour <strong>${escHtml(params.toName)}</strong>,</p>
    <p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#475569;">
      Bonne nouvelle ! <strong>${escHtml(params.senderName)}</strong> (<span style="font-family:monospace;">${escHtml(params.senderMatricule)}</span>) vient de vous offrir un <strong>ticket repas CROU</strong> sur Programas !
    </p>
    <div style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:14px;padding:14px;margin:0 0 16px;font-size:13.5px;color:#065f46;">
      <div><strong>N° du ticket :</strong> <span style="font-family:monospace;">${escHtml(params.ticketNumber)}</span></div>
      <div><strong>Valeur :</strong> 1 repas (200 FCFA) · Prêt pour le tourniquet</div>
    </div>
    <p style="margin:0;font-size:13px;color:#475569;">
      Ouvrez votre application <strong>Programas</strong> (onglet Tickets) pour afficher votre QR code au Resto U.
    </p>`;

  return sendBrevoEmail(env, {
    toEmail: params.toEmail,
    toName: params.toName,
    subject: `🎁 ${params.senderName} vous a offert un ticket repas CROU !`,
    htmlContent: wrapEmailLayout('Ticket repas reçu', bodyHtml, '#059669'),
    textContent: `Bonjour ${params.toName},\n\n${params.senderName} (${params.senderMatricule}) vous a offert un ticket repas CROU (${params.ticketNumber}) sur Programas.\nOuvrez l'application pour l'utiliser au Resto U !`,
  });
}

// #4 — Rapport journalier automatique pour la Direction CROU (Admin)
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
  const adminEmail = String(
    env?.ADMIN_REPORT_EMAIL || env?.BREVO_SENDER_EMAIL || 'metroone110@gmail.com'
  ).trim();

  const bodyHtml = `
    <p style="margin:0 0 12px;font-size:15px;">Bonjour <strong>Direction CROU Korhogo</strong>,</p>
    <p style="margin:0 0 18px;font-size:14px;line-height:1.5;color:#475569;">
      Voici le bilan automatique de la journée du <strong>${escHtml(params.dateStr)}</strong> sur <strong>Programas</strong> :
    </p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;margin:0 0 18px;font-size:14px;">
      <tr>
        <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;color:#475569;">🎟️ Tickets vendus aujourd'hui</td>
        <td align="right" style="padding:10px 12px;border-bottom:1px solid #e2e8f0;font-weight:800;color:#0f172a;">${params.ticketsSoldToday}</td>
      </tr>
      <tr>
        <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;color:#475569;">💰 Recette du jour (valeur repas)</td>
        <td align="right" style="padding:10px 12px;border-bottom:1px solid #e2e8f0;font-weight:800;color:#16a34a;">${params.revenueTodayFcfa.toLocaleString('fr-FR')} FCFA</td>
      </tr>
      <tr>
        <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;color:#475569;">✅ Tickets scannés au tourniquet</td>
        <td align="right" style="padding:10px 12px;border-bottom:1px solid #e2e8f0;font-weight:800;color:#0f172a;">${params.ticketsScannedToday}</td>
      </tr>
      <tr>
        <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;color:#475569;">🚨 Alertes fraude détectées</td>
        <td align="right" style="padding:10px 12px;border-bottom:1px solid #e2e8f0;font-weight:800;color:${params.fraudAlertsToday > 0 ? '#dc2626' : '#0f172a'};">${params.fraudAlertsToday}</td>
      </tr>
      <tr>
        <td style="padding:10px 12px;color:#475569;">🎓 Total étudiants enregistrés</td>
        <td align="right" style="padding:10px 12px;font-weight:800;color:#0f172a;">${params.totalStudents}</td>
      </tr>
    </table>
    <p style="margin:0;font-size:12px;color:#94a3b8;">
      Rapport généré automatiquement par Cloudflare Workers à la clôture du service.
    </p>`;

  return sendBrevoEmail(env, {
    toEmail: adminEmail,
    toName: 'Direction CROU Korhogo',
    subject: `📊 Bilan CROU du ${params.dateStr} — ${params.ticketsSoldToday} tickets vendus (${params.revenueTodayFcfa} FCFA)`,
    htmlContent: wrapEmailLayout(`Rapport journalier · ${params.dateStr}`, bodyHtml, '#0f172a'),
    textContent: `Bilan CROU Korhogo (${params.dateStr})\n- Tickets vendus : ${params.ticketsSoldToday}\n- Recette : ${params.revenueTodayFcfa} FCFA\n- Tickets scannés : ${params.ticketsScannedToday}\n- Alertes fraude : ${params.fraudAlertsToday}\n- Étudiants enregistrés : ${params.totalStudents}`,
  });
}

export async function sendRegistrationConfirmationEmail(
  env: any,
  params: { toEmail: string; toName: string; matricule: string; campus?: string }
): Promise<{ ok: boolean; error?: string }> {
  const campusStr = params.campus || 'Campus UPGC Korhogo';
  const bodyHtml = `
    <p style="margin:0 0 12px;font-size:15px;">Bonjour <strong>${escHtml(params.toName)}</strong>,</p>
    <p style="margin:0 0 18px;font-size:14px;line-height:1.5;color:#475569;">
      Votre compte étudiant <strong>Programas · CROU Korhogo</strong> a bien été créé et activé.
    </p>
    <div style="background:#fff7ed;border:1px solid #fed7aa;border-radius:16px;padding:16px;margin:0 0 18px;font-size:13.5px;line-height:1.7;">
      <div><strong>Titulaire :</strong> ${escHtml(params.toName)}</div>
      <div><strong>Matricule :</strong> <span style="font-family:monospace;">${escHtml(params.matricule)}</span></div>
      <div><strong>Campus :</strong> ${escHtml(campusStr)}</div>
    </div>
    <p style="margin:0;font-size:12.5px;color:#64748b;">
      Vous pouvez désormais acheter vos tickets repas (200 FCFA) et scanner votre QR code directement au Resto U.
    </p>`;

  return sendBrevoEmail(env, {
    toEmail: params.toEmail,
    toName: params.toName,
    subject: 'Bienvenue sur Programas · Confirmation de votre compte CROU Korhogo',
    htmlContent: wrapEmailLayout('Confirmation de création de compte', bodyHtml),
    textContent: `Bonjour ${params.toName},\n\nVotre compte Programas (CROU Korhogo) est activé !\nMatricule : ${params.matricule}\nCampus : ${campusStr}\n\nVous pouvez désormais utiliser vos tickets repas sur Programas.`,
  });
}
