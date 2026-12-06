import QRCode from 'qrcode';

export interface WalletPassRenderData {
  ticketNumber: string;
  dishName: string;
  canteenName: string;
  mealType: string;
  date: string;
  studentName: string;
  studentMatricule: string;
  priceFcfa: number;
  qrCodeData: string;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export async function generateWalletPassPngBlob(pass: WalletPassRenderData): Promise<Blob> {
  const W = 900;
  const H = 1480;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Impossible de générer le Pass Portefeuille.');
  }

  // Deep studio matte backdrop
  const bgGrad = ctx.createRadialGradient(W * 0.5, 220, 60, W * 0.5, 550, 950);
  bgGrad.addColorStop(0, '#1c1917');
  bgGrad.addColorStop(1, '#09090b');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, W, H);

  // Outer Satin Physical Meal Pass Card
  const px = 56;
  const py = 64;
  const pw = W - px * 2;
  const ph = H - py * 2;

  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.72)';
  ctx.shadowBlur = 46;
  ctx.shadowOffsetY = 20;
  drawRoundedRect(ctx, px, py, pw, ph, 42);
  ctx.fillStyle = '#141417';
  ctx.fill();
  ctx.restore();

  ctx.save();
  drawRoundedRect(ctx, px, py, pw, ph, 42);
  ctx.clip();

  // Satin Charcoal Gradient + Warm Top-Left Ambient Highlight
  const cardGrad = ctx.createLinearGradient(px, py, px + pw, py + ph);
  cardGrad.addColorStop(0, '#222227');
  cardGrad.addColorStop(0.5, '#151518');
  cardGrad.addColorStop(1, '#0c0c0e');
  ctx.fillStyle = cardGrad;
  ctx.fillRect(px, py, pw, ph);

  const warmGlow = ctx.createRadialGradient(px + 90, py + 40, 20, px + 90, py + 40, 420);
  warmGlow.addColorStop(0, 'rgba(234, 88, 12, 0.24)');
  warmGlow.addColorStop(1, 'rgba(234, 88, 12, 0)');
  ctx.fillStyle = warmGlow;
  ctx.fillRect(px, py, pw, ph);

  // Subtle satin diagonal weave
  ctx.strokeStyle = 'rgba(255,255,255,0.025)';
  ctx.lineWidth = 1;
  for (let i = -ph; i < pw + ph; i += 8) {
    ctx.beginPath();
    ctx.moveTo(px + i, py);
    ctx.lineTo(px + i - 260, py + ph);
    ctx.stroke();
  }

  // Rim border highlight
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.lineWidth = 2;
  drawRoundedRect(ctx, px + 1, py + 1, pw - 2, ph - 2, 41);
  ctx.stroke();

  // Top Header Row: Brand Emblem + CROU Korhogo + Price
  ctx.fillStyle = '#ea580c';
  ctx.beginPath();
  ctx.arc(px + 72, py + 76, 30, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = '900 28px -apple-system, BlinkMacSystemFont, "Plus Jakarta Sans", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('P', px + 72, py + 86);
  ctx.textAlign = 'left';

  ctx.fillStyle = '#ffffff';
  ctx.font = '800 26px -apple-system, BlinkMacSystemFont, "Plus Jakarta Sans", sans-serif';
  ctx.fillText('CROU KORHOGO', px + 120, py + 70);
  ctx.fillStyle = 'rgba(255,255,255,0.6)';
  ctx.font = '600 20px -apple-system, BlinkMacSystemFont, "Plus Jakarta Sans", sans-serif';
  ctx.fillText((pass.canteenName || 'Restaurant Universitaire UPGC').slice(0, 32), px + 120, py + 98);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#fb923c';
  ctx.font = '900 32px -apple-system, BlinkMacSystemFont, "Plus Jakarta Sans", sans-serif';
  ctx.fillText(`${pass.priceFcfa || 200} FCFA`, px + pw - 48, py + 74);
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.font = '600 18px -apple-system, BlinkMacSystemFont, "Plus Jakarta Sans", sans-serif';
  ctx.fillText('Tarif étudiant', px + pw - 48, py + 100);
  ctx.textAlign = 'left';

  // Header separator
  ctx.strokeStyle = 'rgba(255,255,255,0.10)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(px + 44, py + 142);
  ctx.lineTo(px + pw - 44, py + 142);
  ctx.stroke();

  // Pass Repas Dish Title
  ctx.fillStyle = 'rgba(255,255,255,0.5)';
  ctx.font = '700 18px -apple-system, BlinkMacSystemFont, "Plus Jakarta Sans", sans-serif';
  ctx.fillText('PASS REPAS', px + 48, py + 202);

  ctx.fillStyle = '#ffffff';
  ctx.font = '800 38px -apple-system, BlinkMacSystemFont, "Plus Jakarta Sans", sans-serif';
  ctx.fillText((pass.dishName || 'Ticket Repas UPGC').slice(0, 34), px + 48, py + 252);

  // Two-column Clean Metadata (Titulaire / Matricule / Service / Date)
  const metaY1 = py + 328;
  ctx.fillStyle = 'rgba(255,255,255,0.48)';
  ctx.font = '700 17px -apple-system, BlinkMacSystemFont, "Plus Jakarta Sans", sans-serif';
  ctx.fillText('TITULAIRE', px + 48, metaY1);
  ctx.textAlign = 'right';
  ctx.fillText('MATRICULE', px + pw - 48, metaY1);
  ctx.textAlign = 'left';

  ctx.fillStyle = '#f4f4f5';
  ctx.font = '700 28px -apple-system, BlinkMacSystemFont, "Plus Jakarta Sans", sans-serif';
  ctx.fillText((pass.studentName || 'Étudiant UPGC').slice(0, 22), px + 48, metaY1 + 38);
  ctx.textAlign = 'right';
  ctx.font = '700 28px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText((pass.studentMatricule || 'UPGC').slice(0, 18), px + pw - 48, metaY1 + 38);
  ctx.textAlign = 'left';

  const metaY2 = metaY1 + 106;
  ctx.fillStyle = 'rgba(255,255,255,0.48)';
  ctx.font = '700 17px -apple-system, BlinkMacSystemFont, "Plus Jakarta Sans", sans-serif';
  ctx.fillText('SERVICE', px + 48, metaY2);
  ctx.textAlign = 'right';
  ctx.fillText('DATE', px + pw - 48, metaY2);
  ctx.textAlign = 'left';

  const slotText =
    pass.mealType === 'diner'
      ? 'Dîner · 18h30–21h00'
      : 'Déjeuner · 11h30–14h30';
  ctx.fillStyle = '#e4e4e7';
  ctx.font = '600 26px -apple-system, BlinkMacSystemFont, "Plus Jakarta Sans", sans-serif';
  ctx.fillText(slotText, px + 48, metaY2 + 38);
  ctx.textAlign = 'right';
  ctx.font = '600 26px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(pass.date || '', px + pw - 48, metaY2 + 38);
  ctx.textAlign = 'left';

  // Crisp White Recessed Optical QR Panel
  const qrBoxW = pw - 96;
  const qrBoxH = 610;
  const qrBoxX = px + 48;
  const qrBoxY = py + 540;

  drawRoundedRect(ctx, qrBoxX, qrBoxY, qrBoxW, qrBoxH, 30);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  const qrCanvas = document.createElement('canvas');
  await QRCode.toCanvas(qrCanvas, pass.qrCodeData || pass.ticketNumber, {
    width: 440,
    margin: 1,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#111111',
      light: '#ffffff',
    },
  });
  ctx.drawImage(qrCanvas, (W - 440) / 2, qrBoxY + 34, 440, 440);

  ctx.textAlign = 'center';
  ctx.fillStyle = '#71717a';
  ctx.font = '700 16px -apple-system, BlinkMacSystemFont, "Plus Jakarta Sans", sans-serif';
  ctx.fillText('N° DE TICKET', W / 2, qrBoxY + 516);

  ctx.fillStyle = '#18181b';
  ctx.font = '800 30px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(pass.ticketNumber, W / 2, qrBoxY + 558);

  // Clean Footer
  ctx.fillStyle = '#a1a1aa';
  ctx.font = '500 22px -apple-system, BlinkMacSystemFont, "Plus Jakarta Sans", sans-serif';
  ctx.fillText('Présentez ce pass au lecteur du tourniquet CROU Korhogo', W / 2, py + ph - 82);
  ctx.fillStyle = '#71717a';
  ctx.font = '600 20px -apple-system, BlinkMacSystemFont, "Plus Jakarta Sans", sans-serif';
  ctx.fillText('Programas UPGC · Billetterie officielle', W / 2, py + ph - 44);
  ctx.textAlign = 'left';

  ctx.restore();

  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Échec export PNG Pass Portefeuille.'));
      },
      'image/png',
      1.0
    );
  });
}
