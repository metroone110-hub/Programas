import { PaymentReceipt } from '../types';

function buildBarcodeBars(seedText: string): number[] {
  const s = String(seedText || 'PROGRAMAS-UPGC-CROU');
  const bars: number[] = [2, 1, 2, 1, 1, 3];
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    bars.push((code % 3) + 1);
    bars.push(((code >> 2) % 2) + 1);
    bars.push(((code >> 4) % 3) + 1);
    if (bars.length >= 52) break;
  }
  bars.push(2, 1, 3, 1, 2);
  return bars;
}

function drawSawtoothPaperPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  toothW = 14,
  toothH = 8
) {
  const count = Math.floor(w / toothW);
  const step = w / count;

  ctx.beginPath();
  ctx.moveTo(x, y + toothH);
  // Top serrated edge
  for (let i = 0; i < count; i++) {
    const px = x + i * step;
    ctx.lineTo(px + step / 2, y);
    ctx.lineTo(px + step, y + toothH);
  }
  // Right edge
  ctx.lineTo(x + w, y + h - toothH);
  // Bottom serrated edge (right to left)
  for (let i = count; i > 0; i--) {
    const px = x + i * step;
    ctx.lineTo(px - step / 2, y + h);
    ctx.lineTo(px - step, y + h - toothH);
  }
  ctx.closePath();
}

export async function renderReceiptToPng(receipt: PaymentReceipt): Promise<{
  blob: Blob;
  file: File;
  filename: string;
}> {
  const scale = 2;
  const width = 440;
  const serialLines = Math.min(6, receipt.ticketNumbers.length);
  const itemLines = Math.max(1, receipt.items.length);
  const height = 650 + itemLines * 30 + serialLines * 22;

  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D indisponible');
  }
  ctx.scale(scale, scale);

  // Dark studio desk backdrop so white serrated paper edges pop realistically
  ctx.fillStyle = '#141416';
  ctx.fillRect(0, 0, width, height);

  const paperX = 28;
  const paperY = 24;
  const paperW = width - 56;
  const paperH = height - 48;

  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.55)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 10;
  drawSawtoothPaperPath(ctx, paperX, paperY, paperW, paperH, 14, 7);
  ctx.fillStyle = '#fbfaf4';
  ctx.fill();
  ctx.restore();

  const leftX = paperX + 24;
  const rightX = paperX + paperW - 24;
  let y = paperY + 42;

  // Printed Thermal Header
  ctx.fillStyle = '#18181b';
  ctx.textAlign = 'center';
  ctx.font = '800 14px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('PROGRAMAS · CROU KORHOGO', width / 2, y);
  y += 18;

  ctx.fillStyle = '#57534e';
  ctx.font = '600 11.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText((receipt.canteenName || 'Restaurant Universitaire UPGC').slice(0, 38), width / 2, y);
  y += 16;

  ctx.fillStyle = '#78716c';
  ctx.font = '500 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(`${receipt.displayDate} · ${receipt.displayTime} · ${receipt.paymentMethod}`, width / 2, y);
  ctx.textAlign = 'left';
  y += 20;

  const drawDashedDivider = () => {
    ctx.strokeStyle = '#c7c0ad';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(leftX, y);
    ctx.lineTo(rightX, y);
    ctx.stroke();
    ctx.setLineDash([]);
    y += 22;
  };

  drawDashedDivider();

  // Amount & Rubber Stamp
  ctx.fillStyle = '#78716c';
  ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('MONTANT ENCAISSÉ', leftX, y);

  // Rotated emerald ink stamp on right
  ctx.save();
  ctx.translate(rightX - 44, y + 14);
  ctx.rotate(-0.06);
  ctx.strokeStyle = '#047857';
  ctx.lineWidth = 2;
  ctx.strokeRect(-42, -16, 84, 34);
  ctx.fillStyle = '#065f46';
  ctx.textAlign = 'center';
  ctx.font = '900 11px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('PAYÉ', 0, -1);
  ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('CONFORME', 0, 11);
  ctx.restore();

  y += 26;
  ctx.fillStyle = '#18181b';
  ctx.font = '900 25px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(`${receipt.amountFcfa.toLocaleString('fr-FR')} F CFA`, leftX, y);
  y += 24;

  drawDashedDivider();

  const drawRow = (label: string, val: string, bold = false) => {
    ctx.fillStyle = '#78716c';
    ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'left';
    ctx.fillText(label, leftX, y);

    ctx.fillStyle = '#18181b';
    ctx.font = `${bold ? '800' : '600'} 11.5px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.textAlign = 'right';
    ctx.fillText(val, rightX, y);
    ctx.textAlign = 'left';
    y += 24;
  };

  drawRow('ÉTUDIANT', receipt.studentName.slice(0, 24), true);
  drawRow('MATRICULE', receipt.studentMatricule, true);
  drawRow('RÉF. DEXPAY', receipt.reference.slice(0, 22));
  y += 4;
  drawDashedDivider();

  ctx.fillStyle = '#78716c';
  ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('DÉTAIL PRESTATION', leftX, y);
  y += 20;

  for (const item of receipt.items) {
    ctx.fillStyle = '#18181b';
    ctx.font = '600 12px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(`${item.quantity} × ${item.dishName.slice(0, 26)}`, leftX, y);
    ctx.textAlign = 'right';
    ctx.font = '700 12px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(`${(item.quantity * item.unitPriceFcfa).toLocaleString('fr-FR')} F`, rightX, y);
    ctx.textAlign = 'left';
    y += 24;
  }

  drawRow('Frais passerelle', `+${receipt.feesAmountFcfa.toLocaleString('fr-FR')} F`);

  ctx.strokeStyle = 'rgba(24,24,27,0.22)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(leftX, y - 10);
  ctx.lineTo(rightX, y - 10);
  ctx.stroke();

  y += 8;
  ctx.fillStyle = '#18181b';
  ctx.font = '900 14px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('TOTAL RÉGLÉ', leftX, y);
  ctx.fillStyle = '#c2410c';
  ctx.textAlign = 'right';
  ctx.fillText(`${receipt.amountFcfa.toLocaleString('fr-FR')} F CFA`, rightX, y);
  ctx.textAlign = 'left';
  y += 24;

  if (receipt.ticketNumbers.length > 0) {
    drawDashedDivider();
    ctx.fillStyle = '#78716c';
    ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(`SOUCHES ÉMISES (${receipt.ticketNumbers.length})`, leftX, y);
    y += 18;
    const shown = receipt.ticketNumbers.slice(0, 5);
    for (const num of shown) {
      ctx.fillStyle = '#18181b';
      ctx.font = '700 11.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(`* ${num}`, leftX, y);
      y += 18;
    }
    if (receipt.ticketNumbers.length > 5) {
      ctx.fillStyle = '#78716c';
      ctx.font = '600 10.5px system-ui, -apple-system, sans-serif';
      ctx.fillText(`+ ${receipt.ticketNumbers.length - 5} autre(s) souche(s)`, leftX, y);
      y += 18;
    }
  }

  y += 6;
  drawDashedDivider();

  // Deterministic Thermal Barcode at Bottom
  const bars = buildBarcodeBars(receipt.reference || receipt.id);
  const totalBarUnits = bars.reduce((acc, b) => acc + b, 0);
  const scaleBar = 1.9;
  let bx = (width - totalBarUnits * scaleBar) / 2;
  for (let i = 0; i < bars.length; i++) {
    const bw = bars[i] * scaleBar;
    if (i % 2 === 0) {
      ctx.fillStyle = '#18181b';
      ctx.fillRect(bx, y - 6, bw, 34);
    }
    bx += bw;
  }

  ctx.textAlign = 'center';
  ctx.fillStyle = '#57534e';
  ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(receipt.reference.slice(0, 34), width / 2, y + 42);

  ctx.fillStyle = '#78716c';
  ctx.font = '500 10px system-ui, -apple-system, sans-serif';
  ctx.fillText('Document comptable électronique · Programas UPGC', width / 2, paperY + paperH - 22);
  ctx.textAlign = 'left';

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error('Échec génération image reçu'));
    }, 'image/png');
  });

  const safeRef = (receipt.reference || receipt.id || 'crou').replace(/[^A-Za-z0-9_-]/g, '');
  const filename = `Recu_Programas_${safeRef.slice(-12)}.png`;
  const file = new File([blob], filename, { type: 'image/png' });
  return { blob, file, filename };
}

export async function downloadReceiptPng(receipt: PaymentReceipt): Promise<void> {
  const { blob, filename } = await renderReceiptToPng(receipt);
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
}
