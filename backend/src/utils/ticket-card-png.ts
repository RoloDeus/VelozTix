import zlib from 'node:zlib';
import QRCode from 'qrcode';

export interface TicketCardPngParams {
  orderId: string;
  eventName: string;
  eventDate: string;
  venue: string;
  quantity: number;
  buyerName: string;
  dniMasked: string;
  primaryTicketId: string;
  ticketQrJwt: string;
}

interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

function hexToRgba(hex: string, alpha = 255): RgbaColor {
  const clean = hex.replace('#', '');
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
    a: alpha,
  };
}

function lerp(a: number, b: number, t: number): number {
  return Math.round(a + (b - a) * t);
}

function sanitizeCardText(raw: string, maxLength = 160): string {
  return String(raw ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/^\s*[=+\-@]+/, '')
    .trim()
    .slice(0, maxLength);
}

function wrapTextLines(text: string, maxCharsPerLine: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [''];
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if (!current) {
      if (word.length <= maxCharsPerLine) {
        current = word;
      } else {
        for (let i = 0; i < word.length; i += maxCharsPerLine) {
          lines.push(word.slice(i, i + maxCharsPerLine));
        }
      }
    } else if (current.length + 1 + word.length <= maxCharsPerLine) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      if (word.length <= maxCharsPerLine) {
        current = word;
      } else {
        current = '';
        for (let i = 0; i < word.length; i += maxCharsPerLine) {
          const chunk = word.slice(i, i + maxCharsPerLine);
          if (chunk.length === maxCharsPerLine) {
            lines.push(chunk);
          } else {
            current = chunk;
          }
        }
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

// Fuente bitmap 5x7 legible para renderizado PNG sin dependencias nativas
const FONT_5X7: Record<string, string[]> = {
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ',': ['00000', '00000', '00000', '00000', '00000', '01100', '01000'],
  ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '_': ['00000', '00000', '00000', '00000', '00000', '00000', '11111'],
  '/': ['00001', '00010', '00100', '00100', '01000', '10000', '00000'],
  '#': ['01010', '11111', '01010', '01010', '11111', '01010', '00000'],
  '·': ['00000', '00000', '01100', '01100', '00000', '00000', '00000'],
  '*': ['00100', '10101', '01110', '10101', '00100', '00000', '00000'],
  '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
  ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
  '&': ['01100', '10010', '10100', '01000', '10101', '10010', '01101'],
  '!': ['00100', '00100', '00100', '00100', '00100', '00000', '00100'],
  '¡': ['00100', '00000', '00100', '00100', '00100', '00100', '00100'],
  '@': ['01110', '10001', '10111', '10101', '10111', '10000', '01110'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  a: ['00000', '00000', '01110', '00001', '01111', '10001', '01111'],
  b: ['10000', '10000', '11110', '10001', '10001', '10001', '11110'],
  c: ['00000', '00000', '01110', '10000', '10000', '10001', '01110'],
  d: ['00001', '00001', '01111', '10001', '10001', '10001', '01111'],
  e: ['00000', '00000', '01110', '10001', '11111', '10000', '01110'],
  f: ['00110', '01001', '01000', '11100', '01000', '01000', '01000'],
  g: ['00000', '00000', '01111', '10001', '01111', '00001', '01110'],
  h: ['10000', '10000', '11110', '10001', '10001', '10001', '10001'],
  i: ['00100', '00000', '01100', '00100', '00100', '00100', '01110'],
  j: ['00010', '00000', '00110', '00010', '00010', '10010', '01100'],
  k: ['10000', '10000', '10010', '10100', '11000', '10100', '10010'],
  l: ['01100', '00100', '00100', '00100', '00100', '00100', '01110'],
  m: ['00000', '00000', '11010', '10101', '10101', '10001', '10001'],
  n: ['00000', '00000', '11110', '10001', '10001', '10001', '10001'],
  o: ['00000', '00000', '01110', '10001', '10001', '10001', '01110'],
  p: ['00000', '00000', '11110', '10001', '11110', '10000', '10000'],
  q: ['00000', '00000', '01111', '10001', '01111', '00001', '00001'],
  r: ['00000', '00000', '10110', '11001', '10000', '10000', '10000'],
  s: ['00000', '00000', '01111', '10000', '01110', '00001', '11110'],
  t: ['01000', '01000', '11100', '01000', '01000', '01001', '00110'],
  u: ['00000', '00000', '10001', '10001', '10001', '10011', '01101'],
  v: ['00000', '00000', '10001', '10001', '10001', '01010', '00100'],
  w: ['00000', '00000', '10001', '10001', '10101', '10101', '01010'],
  x: ['00000', '00000', '10001', '01010', '00100', '01010', '10001'],
  y: ['00000', '00000', '10001', '10001', '01111', '00001', '01110'],
  z: ['00000', '00000', '11111', '00010', '00100', '01000', '11111'],
  Á: ['00010', '01110', '10001', '11111', '10001', '10001', '10001'],
  É: ['00010', '11111', '10000', '11110', '10000', '10000', '11111'],
  Í: ['00010', '01110', '00100', '00100', '00100', '00100', '01110'],
  Ó: ['00010', '01110', '10001', '10001', '10001', '10001', '01110'],
  Ú: ['00010', '10001', '10001', '10001', '10001', '10001', '01110'],
  Ñ: ['01101', '10010', '10001', '11001', '10101', '10011', '10001'],
  Ü: ['01010', '00000', '10001', '10001', '10001', '10001', '01110'],
  á: ['00010', '00100', '01110', '00001', '01111', '10001', '01111'],
  é: ['00010', '00100', '01110', '10001', '11111', '10000', '01110'],
  í: ['00010', '00100', '00000', '01100', '00100', '00100', '01110'],
  ó: ['00010', '00100', '01110', '10001', '10001', '10001', '01110'],
  ú: ['00010', '00100', '10001', '10001', '10001', '10011', '01101'],
  ñ: ['01101', '10010', '00000', '11110', '10001', '10001', '10001'],
  ü: ['01010', '00000', '10001', '10001', '10001', '10011', '01101'],
};

class PixelCanvas {
  readonly data: Buffer;

  constructor(readonly width: number, readonly height: number, bg: RgbaColor) {
    this.data = Buffer.alloc(width * height * 4);
    for (let i = 0; i < this.data.length; i += 4) {
      this.data[i] = bg.r;
      this.data[i + 1] = bg.g;
      this.data[i + 2] = bg.b;
      this.data[i + 3] = bg.a;
    }
  }

  setPixel(x: number, y: number, color: RgbaColor): void {
    const px = Math.round(x);
    const py = Math.round(y);
    if (px < 0 || px >= this.width || py < 0 || py >= this.height) return;
    const idx = (py * this.width + px) * 4;
    if (color.a === 255) {
      this.data[idx] = color.r;
      this.data[idx + 1] = color.g;
      this.data[idx + 2] = color.b;
      this.data[idx + 3] = 255;
      return;
    }
    const alpha = color.a / 255;
    const inv = 1 - alpha;
    this.data[idx] = Math.round(color.r * alpha + this.data[idx] * inv);
    this.data[idx + 1] = Math.round(color.g * alpha + this.data[idx + 1] * inv);
    this.data[idx + 2] = Math.round(color.b * alpha + this.data[idx + 2] * inv);
    this.data[idx + 3] = 255;
  }

  fillRect(x: number, y: number, w: number, h: number, color: RgbaColor): void {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.ceil(x + w));
    const y1 = Math.min(this.height, Math.ceil(y + h));
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        this.setPixel(px, py, color);
      }
    }
  }

  fillCircle(cx: number, cy: number, r: number, color: RgbaColor): void {
    const r2 = r * r;
    const x0 = Math.max(0, Math.floor(cx - r));
    const x1 = Math.min(this.width - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const y1 = Math.min(this.height - 1, Math.ceil(cy + r));
    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        const dx = px - cx;
        const dy = py - cy;
        if (dx * dx + dy * dy <= r2) {
          this.setPixel(px, py, color);
        }
      }
    }
  }

  fillRoundedRect(
    x: number,
    y: number,
    w: number,
    h: number,
    radius: number,
    colorFn: (px: number, py: number) => RgbaColor
  ): void {
    const r = Math.min(radius, w / 2, h / 2);
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width - 1, Math.ceil(x + w - 1));
    const y1 = Math.min(this.height - 1, Math.ceil(y + h - 1));

    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        let inside = true;
        if (px < x + r && py < y + r) {
          const dx = x + r - px;
          const dy = y + r - py;
          inside = dx * dx + dy * dy <= r * r;
        } else if (px > x + w - 1 - r && py < y + r) {
          const dx = px - (x + w - 1 - r);
          const dy = y + r - py;
          inside = dx * dx + dy * dy <= r * r;
        } else if (px < x + r && py > y + h - 1 - r) {
          const dx = x + r - px;
          const dy = py - (y + h - 1 - r);
          inside = dx * dx + dy * dy <= r * r;
        } else if (px > x + w - 1 - r && py > y + h - 1 - r) {
          const dx = px - (x + w - 1 - r);
          const dy = py - (y + h - 1 - r);
          inside = dx * dx + dy * dy <= r * r;
        }
        if (inside) {
          this.setPixel(px, py, colorFn(px, py));
        }
      }
    }
  }

  strokeRoundedRect(
    x: number,
    y: number,
    w: number,
    h: number,
    radius: number,
    thickness: number,
    color: RgbaColor
  ): void {
    const r = Math.min(radius, w / 2, h / 2);
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width - 1, Math.ceil(x + w - 1));
    const y1 = Math.min(this.height - 1, Math.ceil(y + h - 1));

    const innerX = x + thickness;
    const innerY = y + thickness;
    const innerW = w - thickness * 2;
    const innerH = h - thickness * 2;
    const innerR = Math.max(0, r - thickness);

    const isInside = (
      px: number,
      py: number,
      bx: number,
      by: number,
      bw: number,
      bh: number,
      br: number
    ): boolean => {
      if (px < bx || px > bx + bw - 1 || py < by || py > by + bh - 1) return false;
      if (px < bx + br && py < by + br) {
        const dx = bx + br - px;
        const dy = by + br - py;
        return dx * dx + dy * dy <= br * br;
      }
      if (px > bx + bw - 1 - br && py < by + br) {
        const dx = px - (bx + bw - 1 - br);
        const dy = by + br - py;
        return dx * dx + dy * dy <= br * br;
      }
      if (px < bx + br && py > by + bh - 1 - br) {
        const dx = bx + br - px;
        const dy = py - (by + bh - 1 - br);
        return dx * dx + dy * dy <= br * br;
      }
      if (px > bx + bw - 1 - br && py > by + bh - 1 - br) {
        const dx = px - (bx + bw - 1 - br);
        const dy = py - (by + bh - 1 - br);
        return dx * dx + dy * dy <= br * br;
      }
      return true;
    };

    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        if (
          isInside(px, py, x, y, w, h, r) &&
          !isInside(px, py, innerX, innerY, innerW, innerH, innerR)
        ) {
          this.setPixel(px, py, color);
        }
      }
    }
  }

  drawText(
    text: string,
    x: number,
    y: number,
    scale: number,
    color: RgbaColor,
    align: 'left' | 'center' | 'right' = 'left'
  ): void {
    const chars = Array.from(text);
    const charWidth = 6 * scale;
    const totalWidth = Math.max(0, chars.length * charWidth - scale);
    let cursorX = x;
    if (align === 'center') {
      cursorX = Math.round(x - totalWidth / 2);
    } else if (align === 'right') {
      cursorX = Math.round(x - totalWidth);
    }

    for (const ch of chars) {
      const glyph = FONT_5X7[ch] ?? FONT_5X7[ch.toUpperCase()] ?? FONT_5X7[' '];
      for (let row = 0; row < 7; row++) {
        const bits = glyph[row];
        for (let col = 0; col < 5; col++) {
          if (bits[col] === '1') {
            this.fillRect(
              cursorX + col * scale,
              y + row * scale,
              scale,
              scale,
              color
            );
          }
        }
      }
      cursorX += charWidth;
    }
  }

  toPngBuffer(): Buffer {
    const stride = 1 + this.width * 4;
    const raw = Buffer.alloc(stride * this.height);
    for (let y = 0; y < this.height; y++) {
      const rowOffset = y * stride;
      raw[rowOffset] = 0; // filter type None
      this.data.copy(
        raw,
        rowOffset + 1,
        y * this.width * 4,
        (y + 1) * this.width * 4
      );
    }

    const compressed = zlib.deflateSync(raw, { level: 6 });

    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(this.width, 0);
    ihdr.writeUInt32BE(this.height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    return Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      makePngChunk('IHDR', ihdr),
      makePngChunk('IDAT', compressed),
      makePngChunk('IEND', Buffer.alloc(0)),
    ]);
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

export async function generateQrPngBuffer(qrToken: string): Promise<Buffer> {
  return QRCode.toBuffer(qrToken, {
    type: 'png',
    width: 280,
    margin: 2,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#09090b',
      light: '#ffffff',
    },
  });
}

export async function generateTicketCardPngBuffer(
  params: TicketCardPngParams
): Promise<Buffer> {
  const width = 900;
  const height = 1360;
  const bgDark = hexToRgba('#09090b');
  const cardBg = hexToRgba('#18181b');
  const cardBorder = hexToRgba('#27272a');
  const white = hexToRgba('#ffffff');
  const zinc200 = hexToRgba('#e4e4e7');
  const zinc300 = hexToRgba('#d4d4d8');
  const zinc400 = hexToRgba('#a1a1aa');
  const emerald300 = hexToRgba('#6ee7b7');
  const emerald400 = hexToRgba('#34d399');
  const violetHex = hexToRgba('#6d28d9');
  const indigoHex = hexToRgba('#4f46e5');
  const emeraldHex = hexToRgba('#059669');
  const innerBoxBg = hexToRgba('#0f0f12');
  const notchBorder = hexToRgba('#3f3f46');

  const canvas = new PixelCanvas(width, height, bgDark);

  const cardX = 50;
  const cardY = 50;
  const cardW = 800;
  const cardH = 1260;

  // Tarjeta principal
  canvas.fillRoundedRect(cardX, cardY, cardW, cardH, 34, () => cardBg);
  canvas.strokeRoundedRect(cardX, cardY, cardW, cardH, 34, 2, cardBorder);

  // Cabecera degradada violeta -> índigo -> esmeralda (sin redondeo inferior)
  const headerH = 260;
  canvas.fillRoundedRect(cardX, cardY, cardW, headerH + 34, 34, (px, py) => {
    const t = Math.min(
      1,
      Math.max(0, ((px - cardX) / cardW) * 0.75 + ((py - cardY) / headerH) * 0.25)
    );
    if (t < 0.6) {
      const k = t / 0.6;
      return {
        r: lerp(violetHex.r, indigoHex.r, k),
        g: lerp(violetHex.g, indigoHex.g, k),
        b: lerp(violetHex.b, indigoHex.b, k),
        a: 255,
      };
    }
    const k = (t - 0.6) / 0.4;
    return {
      r: lerp(indigoHex.r, emeraldHex.r, k),
      g: lerp(indigoHex.g, emeraldHex.g, k),
      b: lerp(indigoHex.b, emeraldHex.b, k),
      a: 255,
    };
  });
  // Cortar esquinas inferiores de la cabecera para que sea recta abajo
  canvas.fillRect(cardX + 2, cardY + headerH, cardW - 4, 36, cardBg);

  const safeOrderId = sanitizeCardText(params.orderId, 48).replace(
    /[^A-Za-z0-9_-]/g,
    ''
  );
  const safeEventName = sanitizeCardText(params.eventName, 120);
  const safeDate = sanitizeCardText(params.eventDate, 40);
  const safeVenue = sanitizeCardText(params.venue, 140);
  const safeBuyer = sanitizeCardText(params.buyerName, 80) || 'Asistente';
  const safeDni = sanitizeCardText(params.dniMasked, 32);
  const safeTicketId = sanitizeCardText(params.primaryTicketId, 48);

  // Marca y número de orden
  canvas.drawText('VelozTix · Entrada Oficial', cardX + 44, cardY + 38, 3, white);
  canvas.drawText(`#${safeOrderId}`, cardX + cardW - 44, cardY + 38, 3, white, 'right');

  // Título completo del evento en varias líneas sin truncar
  const titleLines = wrapTextLines(safeEventName, 29).slice(0, 3);
  titleLines.forEach((line, idx) => {
    canvas.drawText(line, cardX + 44, cardY + 104 + idx * 44, 4, white);
  });

  // Sección de detalles: Fecha, Pases y Lugar sin truncar
  const detailsY = cardY + headerH + 34;
  canvas.drawText('FECHA', cardX + 44, detailsY, 2, zinc400);
  canvas.drawText('PASES', cardX + 430, detailsY, 2, zinc400);

  canvas.drawText(safeDate, cardX + 44, detailsY + 26, 3, white);
  canvas.drawText(
    `${params.quantity} ${params.quantity === 1 ? 'Entrada General' : 'Entradas Generales'}`,
    cardX + 430,
    detailsY + 26,
    3,
    emerald400
  );

  const venueY = detailsY + 80;
  canvas.drawText('LUGAR', cardX + 44, venueY, 2, zinc400);
  const venueLines = wrapTextLines(safeVenue, 39);
  venueLines.forEach((line, idx) => {
    canvas.drawText(line, cardX + 44, venueY + 26 + idx * 30, 3, zinc200);
  });

  // Caja del titular y documento enmascarado
  const holderBoxY = venueY + 26 + Math.max(1, venueLines.length) * 30 + 26;
  const holderBoxH = 122;
  canvas.fillRoundedRect(cardX + 44, holderBoxY, cardW - 88, holderBoxH, 20, () => innerBoxBg);
  canvas.strokeRoundedRect(cardX + 44, holderBoxY, cardW - 88, holderBoxH, 20, 2, cardBorder);

  canvas.drawText('TITULAR', cardX + 68, holderBoxY + 22, 2, zinc400);
  canvas.drawText('BOLETO', cardX + cardW - 68, holderBoxY + 22, 2, zinc400, 'right');

  canvas.drawText(safeBuyer, cardX + 68, holderBoxY + 50, 3, white);
  canvas.drawText(`Doc: ${safeDni}`, cardX + 68, holderBoxY + 84, 3, emerald300);
  canvas.drawText(safeTicketId, cardX + cardW - 68, holderBoxY + 54, 3, zinc300, 'right');

  // Línea troquelada divisoria
  const notchY = holderBoxY + holderBoxH + 46;
  canvas.fillCircle(cardX, notchY, 22, bgDark);
  canvas.fillCircle(cardX + cardW, notchY, 22, bgDark);
  for (let dx = cardX + 38; dx < cardX + cardW - 38; dx += 24) {
    canvas.fillRect(dx, notchY - 2, 12, 4, notchBorder);
  }

  // Caja blanca centrada con código QR (JWT libre de PII)
  const qr = QRCode.create(params.ticketQrJwt, { errorCorrectionLevel: 'M' });
  const moduleCount = qr.modules.size;
  const qrBoxSize = 360;
  const qrBoxX = Math.round((width - qrBoxSize) / 2);
  const qrBoxY = notchY + 42;

  canvas.fillRoundedRect(qrBoxX, qrBoxY, qrBoxSize, qrBoxSize, 26, () => white);
  canvas.strokeRoundedRect(qrBoxX - 4, qrBoxY - 4, qrBoxSize + 8, qrBoxSize + 8, 28, 4, hexToRgba('#10b981', 90));

  const qrPad = 28;
  const drawableSize = qrBoxSize - qrPad * 2;
  const cellSize = Math.floor(drawableSize / moduleCount);
  const actualQrSize = cellSize * moduleCount;
  const qrOffsetX = qrBoxX + Math.floor((qrBoxSize - actualQrSize) / 2);
  const qrOffsetY = qrBoxY + Math.floor((qrBoxSize - actualQrSize) / 2);

  for (let row = 0; row < moduleCount; row++) {
    for (let col = 0; col < moduleCount; col++) {
      if (qr.modules.get(row, col)) {
        canvas.fillRect(
          qrOffsetX + col * cellSize,
          qrOffsetY + row * cellSize,
          cellSize,
          cellSize,
          bgDark
        );
      }
    }
  }

  // Pie de tarjeta
  const footerY = qrBoxY + qrBoxSize + 36;
  canvas.drawText('QR DE ACCESO EN PUERTA', width / 2, footerY, 3, emerald400, 'center');
  canvas.drawText(
    'Tus datos personales estan protegidos · VelozTix',
    width / 2,
    footerY + 38,
    2,
    zinc400,
    'center'
  );

  return canvas.toPngBuffer();
}
