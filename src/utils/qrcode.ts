import QRCode from 'qrcode';

export interface TicketQRPayload {
  ticketNumber: string;
  studentId: string;
  studentMatricule: string;
  canteenId: string;
  dishName: string;
  date: string;
  price: number;
  timestamp: number;
}

/**
 * Generate a base64 Data URL for a ticket QR Code
 */
export async function generateTicketQRCodeDataURL(payload: TicketQRPayload | string): Promise<string> {
  const content =
    typeof payload === 'string'
      ? payload
      : String(payload.ticketNumber || '');

  try {
    return await QRCode.toDataURL(content, {
      errorCorrectionLevel: 'M',
      margin: 3,
      width: 320,
      color: {
        dark: '#000000',
        light: '#ffffff',
      },
    });
  } catch (err) {
    console.error('QR code generation error:', err);
    return `https://api.qrserver.com/v1/create-qr-code/?size=320x320&data=${encodeURIComponent(content)}`;
  }
}

/**
 * Generate SVG string of the QR Code for crisp vector rendering
 */
export async function generateTicketQRCodeSVG(payload: TicketQRPayload | string): Promise<string> {
  const content =
    typeof payload === 'string'
      ? payload
      : String(payload.ticketNumber || '');
  try {
    return await QRCode.toString(content, {
      type: 'svg',
      errorCorrectionLevel: 'M',
      margin: 2,
      color: {
        dark: '#000000',
        light: '#ffffff',
      },
    });
  } catch (err) {
    console.error('Failed to generate SVG QR code:', err);
    return '';
  }
}

/**
 * Verify / Parse QR code string (supports compact P3|..., v2/v3 JSON, ?tkt=, and serial)
 */
export function parseTicketQRData(qrString: string): Partial<TicketQRPayload> | null {
  const raw = String(qrString || '').trim();
  if (!raw) return null;

  if (raw.startsWith('P3|')) {
    const parts = raw.split('|');
    if (parts.length >= 3) {
      return {
        ticketNumber: parts[1]?.trim() || undefined,
        studentMatricule: parts[2]?.trim() || undefined,
        canteenId: parts[3]?.trim() || 'resto-upgc-1',
      };
    }
  }

  try {
    const data = JSON.parse(raw);
    if (data.app === 'CROUK_RESTO_U' || data.ticketNumber || data.tkt) {
      return {
        ticketNumber: data.tkt || data.ticketNumber,
        studentMatricule: data.mat || data.studentMatricule,
        canteenId: data.cnt || data.canteenId,
        dishName: data.dish || data.dishName,
        price: data.prc || data.price,
        date: data.date,
      };
    }
    return null;
  } catch {
    if (raw.includes('tkt=')) {
      const match = raw.match(/tkt=([A-Z0-9-]+)/i);
      if (match) {
        return { ticketNumber: match[1].toUpperCase() };
      }
    }
    const serial = raw.match(/CROUK?-\d{4}-\d{5,8}/i);
    if (serial) {
      return { ticketNumber: serial[0].toUpperCase() };
    }
    return null;
  }
}

export interface TicketQRCodeVector {
  viewBoxSize: number;
  pathD: string;
  content: string;
}

/**
 * Build crisp vector SVG geometry synchronously from QRCode bitmatrix.
 * Immune to Canvas2D GPU texture / putImageData corruption on older Android tablet browsers.
 */
export function buildTicketQRCodeVector(
  payload: TicketQRPayload | string,
  margin: number = 2
): TicketQRCodeVector | null {
  const content = (
    typeof payload === 'string'
      ? payload
      : String(payload?.ticketNumber || '')
  ).trim();
  if (!content) return null;

  try {
    const qr = QRCode.create(content, { errorCorrectionLevel: 'M' });
    const size = qr.modules.size;
    const data = qr.modules.data;
    const viewBoxSize = size + margin * 2;
    let pathD = '';

    for (let row = 0; row < size; row++) {
      let col = 0;
      while (col < size) {
        if (data[row * size + col]) {
          let runLen = 1;
          while (col + runLen < size && data[row * size + col + runLen]) {
            runLen++;
          }
          pathD += `M${col + margin} ${row + margin}h${runLen}v1h-${runLen}z`;
          col += runLen;
        } else {
          col++;
        }
      }
    }

    return { viewBoxSize, pathD, content };
  } catch (err) {
    console.error('QR vector generation error:', err);
    return null;
  }
}

/**
 * Render a crisp high-contrast QR code onto a protected <canvas> element
 */
export async function renderTicketQRCodeToCanvas(
  canvas: HTMLCanvasElement,
  payload: TicketQRPayload | string,
  width: number = 208
): Promise<boolean> {
  const vector = buildTicketQRCodeVector(payload, 2);
  if (!vector) return false;

  try {
    const qr = QRCode.create(vector.content, { errorCorrectionLevel: 'M' });
    const size = qr.modules.size;
    const margin = 2;
    const totalModules = size + margin * 2;
    const targetPx = Math.max(width * 2, 416);
    const cellPx = Math.max(2, Math.floor(targetPx / totalModules));
    const renderPx = cellPx * totalModules;

    if (canvas.width !== renderPx || canvas.height !== renderPx) {
      canvas.width = renderPx;
      canvas.height = renderPx;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return false;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, renderPx, renderPx);
    ctx.fillStyle = '#000000';

    for (let row = 0; row < size; row++) {
      for (let col = 0; col < size; col++) {
        if (qr.modules.data[row * size + col]) {
          ctx.fillRect((col + margin) * cellPx, (row + margin) * cellPx, cellPx, cellPx);
        }
      }
    }

    canvas.style.width = `${width}px`;
    canvas.style.height = `${width}px`;
    canvas.style.maxWidth = '100%';
    return true;
  } catch (err) {
    console.error('QR canvas rendering error:', err);
    return false;
  }
}
