import crypto from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import { IClock } from './clock.js';
import { PrivacyCryptoService } from './privacy-crypto.service.js';
import { OrderRepository } from '../db/repositories/order.repository.js';
import { TicketRepository } from '../db/repositories/ticket.repository.js';
import { EventRepository } from '../db/repositories/event.repository.js';
import { MerchantRepository } from '../db/repositories/merchant.repository.js';
import { VaultRepository } from '../db/repositories/vault.repository.js';
import { AuditRepository } from '../db/repositories/audit.repository.js';
import {
  generateQrPngBuffer,
  generateTicketCardPngBuffer,
} from '../utils/ticket-card-png.js';
import {
  ResendTicketEmailResponseDto,
  TicketEmailDispatchMode,
} from '../types/openapi.js';

export const EMAIL_SIMULATED_MODE: TicketEmailDispatchMode =
  '[SIMULADO - DESPACHO DE CORREO]';
export const EMAIL_LIVE_MODE: TicketEmailDispatchMode = 'SMTP_LIVE';
export const TICKET_QR_CID = 'veloztix-ticket-qr';

export interface SmtpConfig {
  host?: string;
  port?: number;
  user?: string;
  pass?: string;
  from?: string;
}

export interface DigitalPassSummary {
  order_id: string;
  event_id: string;
  event_name: string;
  event_date: string;
  venue: string;
  quantity: number;
  buyer_name: string;
  dni_masked: string;
  primary_ticket_id: string;
  ticket_codes: string[];
  ticket_qr_jwt: string;
}

export interface SmtpMessagePayload {
  from: string;
  to: string;
  subject: string;
  textBody: string;
  htmlBody: string;
  inlineQrPng: Buffer;
  ticketCardPng: Buffer;
  ticketCardFilename: string;
  rawMime: string;
  summary: DigitalPassSummary;
}

export interface ISmtpTransport {
  sendMail(message: SmtpMessagePayload, smtp: SmtpConfig): Promise<void>;
}

export type TicketEmailDispatchResult =
  | { success: true; response: ResendTicketEmailResponseDto }
  | {
      success: false;
      status: 404 | 409;
      errorCode: string;
      message: string;
    };

const EVENT_VENUE_MAP: Record<string, string> = {
  'evt-cyberfest-26': 'Centro Cultural Campus Montalbán, Caracas',
  'evt-sunset-vinyl': 'Terraza Nivel 8, Los Palos Grandes, Caracas',
  'evt-standup-chacao': 'Sala Experimental Chacao, Caracas',
  'evt-neon-rave': 'Galpón Creativo Las Mercedes, Caracas',
  evt_ucab_fest_2026: 'Campus UCAB Montalbán, Caracas',
};

const SMTP_TIMEOUT_MS = 5000;

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function encodeRfc2047Subject(subject: string): string {
  const clean = sanitizeHeaderValue(subject);
  if (/^[\x20-\x7E]*$/.test(clean)) {
    return clean;
  }
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function wrapBase64(buf: Buffer): string {
  const b64 = buf.toString('base64');
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 76) {
    lines.push(b64.slice(i, i + 76));
  }
  return lines.join('\r\n');
}

function dotStuffSmtpBody(body: string): string {
  return body
    .replace(/\r?\n/g, '\r\n')
    .split('\r\n')
    .map((line) => (line.startsWith('.') ? `.${line}` : line))
    .join('\r\n');
}

export function buildRawMimeMessage(
  message: Omit<SmtpMessagePayload, 'rawMime'>
): string {
  const safeFrom = sanitizeHeaderValue(message.from);
  const safeTo = sanitizeHeaderValue(message.to);
  const safeSubject = encodeRfc2047Subject(message.subject);
  const safeAttachmentName = sanitizeHeaderValue(message.ticketCardFilename).replace(
    /["\\]/g,
    ''
  );

  const mixedBoundary = `vt_mixed_${crypto.randomBytes(8).toString('hex')}`;
  const relatedBoundary = `vt_rel_${crypto.randomBytes(8).toString('hex')}`;
  const altBoundary = `vt_alt_${crypto.randomBytes(8).toString('hex')}`;

  return [
    `From: VelozTix Entradas <${safeFrom}>`,
    `To: <${safeTo}>`,
    `Subject: ${safeSubject}`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`,
    '',
    `--${mixedBoundary}`,
    `Content-Type: multipart/related; boundary="${relatedBoundary}"`,
    '',
    `--${relatedBoundary}`,
    `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
    '',
    `--${altBoundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    message.textBody.replace(/\r?\n/g, '\r\n'),
    '',
    `--${altBoundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    message.htmlBody.replace(/\r?\n/g, '\r\n'),
    '',
    `--${altBoundary}--`,
    '',
    `--${relatedBoundary}`,
    'Content-Type: image/png; name="veloztix-ticket-qr.png"',
    'Content-Transfer-Encoding: base64',
    `Content-ID: <${TICKET_QR_CID}>`,
    'Content-Disposition: inline; filename="veloztix-ticket-qr.png"',
    '',
    wrapBase64(message.inlineQrPng),
    '',
    `--${relatedBoundary}--`,
    '',
    `--${mixedBoundary}`,
    `Content-Type: image/png; name="${safeAttachmentName}"`,
    'Content-Transfer-Encoding: base64',
    `Content-Disposition: attachment; filename="${safeAttachmentName}"`,
    '',
    wrapBase64(message.ticketCardPng),
    '',
    `--${mixedBoundary}--`,
  ].join('\r\n');
}

interface SmtpResponse {
  code: number;
  lines: string[];
}

class SmtpClientSession {
  private buffer = '';
  private socket: net.Socket | tls.TLSSocket;

  constructor(socket: net.Socket | tls.TLSSocket) {
    this.socket = socket;
    this.socket.setEncoding('utf8');
    this.socket.setTimeout(SMTP_TIMEOUT_MS);
  }

  replaceSocket(nextSocket: tls.TLSSocket): void {
    this.buffer = '';
    this.socket = nextSocket;
    this.socket.setEncoding('utf8');
    this.socket.setTimeout(SMTP_TIMEOUT_MS);
  }

  readResponse(): Promise<SmtpResponse> {
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        this.socket.off('data', onData);
        this.socket.off('error', onError);
        this.socket.off('timeout', onTimeout);
        this.socket.off('close', onClose);
      };

      const tryParse = (): SmtpResponse | null => {
        const lines = this.buffer.split(/\r?\n/);
        for (let i = 0; i < lines.length - 1; i++) {
          const line = lines[i];
          const match = /^(\d{3})([ -])/.exec(line);
          if (match && match[2] === ' ') {
            const consumed = lines.slice(0, i + 1);
            this.buffer = lines.slice(i + 1).join('\r\n');
            return {
              code: Number(match[1]),
              lines: consumed,
            };
          }
        }
        return null;
      };

      const onData = (chunk: string) => {
        this.buffer += chunk;
        const parsed = tryParse();
        if (parsed) {
          cleanup();
          resolve(parsed);
        }
      };

      const onError = (err: Error) => {
        cleanup();
        reject(err);
      };

      const onTimeout = () => {
        cleanup();
        reject(new Error('SMTP socket timeout'));
      };

      const onClose = () => {
        cleanup();
        reject(new Error('SMTP connection closed unexpectedly'));
      };

      const existing = tryParse();
      if (existing) {
        resolve(existing);
        return;
      }

      this.socket.on('data', onData);
      this.socket.on('error', onError);
      this.socket.on('timeout', onTimeout);
      this.socket.on('close', onClose);
    });
  }

  async sendCommand(command: string, expectedCodes: number[]): Promise<SmtpResponse> {
    this.socket.write(`${command}\r\n`);
    const res = await this.readResponse();
    if (!expectedCodes.includes(res.code)) {
      throw new Error(`SMTP unexpected status ${res.code}`);
    }
    return res;
  }

  async sendDataPayload(rawData: string): Promise<SmtpResponse> {
    this.socket.write(`${rawData}\r\n.\r\n`);
    const res = await this.readResponse();
    if (res.code !== 250) {
      throw new Error(`SMTP DATA rejected with status ${res.code}`);
    }
    return res;
  }

  destroy(): void {
    if (!this.socket.destroyed) {
      this.socket.destroy();
    }
  }
}

export class LightweightSmtpTransport implements ISmtpTransport {
  async sendMail(message: SmtpMessagePayload, smtp: SmtpConfig): Promise<void> {
    const host = smtp.host?.trim();
    if (!host) {
      throw new Error('SMTP host is required');
    }
    const port = smtp.port || 587;
    const useImplicitTls = port === 465;

    const rawSocket = await new Promise<net.Socket | tls.TLSSocket>((resolve, reject) => {
      const sock = useImplicitTls
        ? tls.connect({ host, port, servername: host, timeout: SMTP_TIMEOUT_MS })
        : net.createConnection({ host, port, timeout: SMTP_TIMEOUT_MS });

      const onConnect = () => {
        sock.off('error', onErr);
        sock.off('timeout', onTime);
        resolve(sock);
      };
      const onErr = (err: Error) => {
        sock.destroy();
        reject(err);
      };
      const onTime = () => {
        sock.destroy();
        reject(new Error('SMTP connect timeout'));
      };

      sock.once(useImplicitTls ? 'secureConnect' : 'connect', onConnect);
      sock.once('error', onErr);
      sock.once('timeout', onTime);
    });

    const session = new SmtpClientSession(rawSocket);

    try {
      const greeting = await session.readResponse();
      if (greeting.code !== 220) {
        throw new Error(`SMTP greeting error ${greeting.code}`);
      }

      let ehloRes = await session.sendCommand('EHLO veloztix.local', [250]);

      const supportsStartTls = ehloRes.lines.some((line) =>
        line.toUpperCase().includes('STARTTLS')
      );
      if (!useImplicitTls && supportsStartTls) {
        await session.sendCommand('STARTTLS', [220]);
        const upgraded = await new Promise<tls.TLSSocket>((resolve, reject) => {
          const tlsSock = tls.connect({
            socket: rawSocket,
            servername: host,
            timeout: SMTP_TIMEOUT_MS,
          });
          tlsSock.once('secureConnect', () => resolve(tlsSock));
          tlsSock.once('error', reject);
        });
        session.replaceSocket(upgraded);
        ehloRes = await session.sendCommand('EHLO veloztix.local', [250]);
      }

      if (smtp.user && smtp.pass) {
        await session.sendCommand('AUTH LOGIN', [334]);
        await session.sendCommand(Buffer.from(smtp.user, 'utf8').toString('base64'), [334]);
        await session.sendCommand(Buffer.from(smtp.pass, 'utf8').toString('base64'), [235]);
      }

      const safeFrom = sanitizeHeaderValue(message.from);
      const safeTo = sanitizeHeaderValue(message.to);

      await session.sendCommand(`MAIL FROM:<${safeFrom}>`, [250]);
      await session.sendCommand(`RCPT TO:<${safeTo}>`, [250, 251]);
      await session.sendCommand('DATA', [354]);

      const rawMime = message.rawMime || buildRawMimeMessage(message);
      await session.sendDataPayload(dotStuffSmtpBody(rawMime));
      await session.sendCommand('QUIT', [221]).catch(() => undefined);
    } finally {
      session.destroy();
    }
  }
}

export class TicketEmailService {
  private smtpTransport: ISmtpTransport;

  constructor(
    private clock: IClock,
    private cryptoService: PrivacyCryptoService,
    private orderRepo: OrderRepository,
    private ticketRepo: TicketRepository,
    private eventRepo: EventRepository,
    private merchantRepo: MerchantRepository,
    private vaultRepo: VaultRepository,
    private auditRepo: AuditRepository,
    private smtpConfig: SmtpConfig = {},
    smtpTransport?: ISmtpTransport
  ) {
    this.smtpTransport = smtpTransport ?? new LightweightSmtpTransport();
  }

  private resolveVenue(eventId: string, merchantId: string): string {
    if (EVENT_VENUE_MAP[eventId]) {
      return EVENT_VENUE_MAP[eventId];
    }
    const merchant = this.merchantRepo.findById(merchantId);
    return merchant ? `${merchant.name} · Caracas, Venezuela` : 'Caracas, Venezuela';
  }

  private isSmtpConfigured(): boolean {
    return Boolean(this.smtpConfig.host && this.smtpConfig.host.trim().length > 0);
  }

  private async buildEmailPayload(
    toEmail: string,
    summary: DigitalPassSummary
  ): Promise<SmtpMessagePayload> {
    const fromEmail = sanitizeHeaderValue(
      this.smtpConfig.from || this.smtpConfig.user || 'no-reply@veloztix.local'
    );
    const subject = sanitizeHeaderValue(
      `Tu entrada digital VelozTix · ${summary.event_name} (#${summary.order_id})`
    );
    const safeOrderId = sanitizeHeaderValue(summary.order_id).replace(
      /[^A-Za-z0-9_-]/g,
      ''
    );
    const ticketCardFilename = `Entrada-VelozTix-${safeOrderId || 'ticket'}.png`;
    const codesListText = summary.ticket_codes.join(', ');
    const passesLabel = `${summary.quantity} ${
      summary.quantity === 1 ? 'Pase' : 'Pases'
    }`;

    const [inlineQrPng, ticketCardPng] = await Promise.all([
      generateQrPngBuffer(summary.ticket_qr_jwt),
      generateTicketCardPngBuffer({
        orderId: summary.order_id,
        eventName: summary.event_name,
        eventDate: summary.event_date,
        venue: summary.venue,
        quantity: summary.quantity,
        buyerName: summary.buyer_name,
        dniMasked: summary.dni_masked,
        primaryTicketId: summary.primary_ticket_id,
        ticketQrJwt: summary.ticket_qr_jwt,
      }),
    ]);

    const textBody = [
      `Hola, ${summary.buyer_name}`,
      '',
      'Tu pago fue liquidado exitosamente. Adjuntamos tu entrada digital oficial de VelozTix en formato PNG lista para presentar en puerta.',
      '',
      `Evento: ${summary.event_name}`,
      `Fecha: ${summary.event_date}`,
      `Lugar: ${summary.venue}`,
      `Cantidad de pases: ${passesLabel}`,
      `Orden: #${summary.order_id}`,
      `Boleto(s): ${codesListText}`,
      `Documento protegido: Doc: ${summary.dni_masked}`,
      '',
      `Archivo adjunto: ${ticketCardFilename}`,
      'Tus datos personales están protegidos · VelozTix',
    ].join('\n');

    const htmlBody = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Entrada Oficial VelozTix</title>
</head>
<body style="margin:0;padding:24px 12px;background-color:#09090b;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#f4f4f5;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:580px;margin:0 auto;">
    <tr>
      <td style="padding:0 0 20px 0;text-align:center;">
        <p style="margin:0 0 6px 0;font-size:22px;font-weight:800;color:#ffffff;">
          Hola, ${escapeHtml(summary.buyer_name)}
        </p>
        <p style="margin:0;font-size:14px;line-height:1.5;color:#a1a1aa;">
          ¡Listo! Tu pago fue confirmado y aquí tienes tu entrada oficial de VelozTix.
          También incluimos tu tarjeta descargable en PNG adjunta a este correo.
        </p>
      </td>
    </tr>
    <tr>
      <td>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#18181b;border:1px solid #27272a;border-radius:20px;overflow:hidden;">
          <tr>
            <td style="background:linear-gradient(135deg,#6d28d9 0%,#4f46e5 55%,#059669 100%);background-color:#4f46e5;padding:22px 24px;color:#ffffff;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td style="font-size:12px;font-weight:700;letter-spacing:0.4px;color:#ecfdf5;">
                    VelozTix · Entrada Oficial · ${escapeHtml(passesLabel)}
                  </td>
                  <td align="right" style="font-family:monospace;font-size:12px;font-weight:700;color:#ffffff;">
                    #${escapeHtml(summary.order_id)}
                  </td>
                </tr>
              </table>
              <h1 style="margin:12px 0 0 0;font-size:20px;line-height:1.3;font-weight:800;color:#ffffff;">
                ${escapeHtml(summary.event_name)}
              </h1>
            </td>
          </tr>
          <tr>
            <td style="padding:22px 24px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td width="50%" valign="top" style="padding:0 12px 16px 0;">
                    <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#a1a1aa;">Fecha</div>
                    <div style="margin-top:4px;font-size:14px;font-weight:700;color:#ffffff;">${escapeHtml(summary.event_date)}</div>
                  </td>
                  <td width="50%" valign="top" style="padding:0 0 16px 12px;">
                    <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#a1a1aa;">Pases</div>
                    <div style="margin-top:4px;font-size:14px;font-weight:700;color:#34d399;">${escapeHtml(passesLabel)} · Ingreso General</div>
                  </td>
                </tr>
                <tr>
                  <td colspan="2" valign="top" style="padding:0 0 18px 0;">
                    <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#a1a1aa;">Lugar</div>
                    <div style="margin-top:4px;font-size:14px;font-weight:700;line-height:1.4;color:#ffffff;">${escapeHtml(summary.venue)}</div>
                  </td>
                </tr>
              </table>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#09090b;border:1px solid #27272a;border-radius:14px;">
                <tr>
                  <td valign="middle" style="padding:14px 16px;">
                    <div style="font-size:11px;color:#a1a1aa;">Titular</div>
                    <div style="margin-top:2px;font-size:15px;font-weight:700;color:#ffffff;">${escapeHtml(summary.buyer_name)}</div>
                    <div style="margin-top:4px;font-family:monospace;font-size:12px;font-weight:700;color:#34d399;">Doc: ${escapeHtml(summary.dni_masked)}</div>
                  </td>
                  <td align="right" valign="middle" style="padding:14px 16px;">
                    <div style="font-size:11px;color:#a1a1aa;">Código(s) de boleto</div>
                    <div style="margin-top:4px;font-family:monospace;font-size:12px;font-weight:700;color:#e4e4e7;">${escapeHtml(codesListText)}</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:0 24px;">
              <div style="border-top:2px dashed #3f3f46;height:1px;line-height:1px;font-size:1px;">&nbsp;</div>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:22px 24px 26px 24px;background-color:#0f0f12;">
              <div style="display:inline-block;background-color:#ffffff;padding:14px;border-radius:18px;border:3px solid #10b981;">
                <img src="cid:${TICKET_QR_CID}" width="210" height="210" alt="Código QR de acceso VelozTix" style="display:block;border:0;outline:none;" />
              </div>
              <p style="margin:14px 0 4px 0;font-size:12px;font-weight:800;letter-spacing:0.8px;text-transform:uppercase;color:#34d399;">
                QR de Acceso en Puerta
              </p>
              <p style="margin:0;font-size:12px;line-height:1.5;color:#a1a1aa;">
                Muestra este código desde tu teléfono o guarda la imagen adjunta <strong>${escapeHtml(ticketCardFilename)}</strong>.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
    <tr>
      <td style="padding:16px 0 0 0;text-align:center;font-size:11px;color:#71717a;">
        Tus datos personales están protegidos (Zero-PII en QR) · VelozTix
      </td>
    </tr>
  </table>
</body>
</html>`;

    const basePayload = {
      from: fromEmail,
      to: sanitizeHeaderValue(toEmail),
      subject,
      textBody,
      htmlBody,
      inlineQrPng,
      ticketCardPng,
      ticketCardFilename,
      summary,
    };

    return {
      ...basePayload,
      rawMime: buildRawMimeMessage(basePayload),
    };
  }

  async dispatchForOrder(
    orderId: string,
    options: { trigger?: 'AUTOMATIC_ON_SETTLEMENT' | 'MANUAL_RESEND' } = {}
  ): Promise<TicketEmailDispatchResult> {
    const trigger = options.trigger ?? 'MANUAL_RESEND';
    const order = this.orderRepo.findById(orderId);
    if (!order) {
      return {
        success: false,
        status: 404,
        errorCode: 'ORDER_NOT_FOUND',
        message: 'Orden no encontrada en el registro transaccional.',
      };
    }

    if (order.status !== 'SETTLED' && order.status !== 'RECONCILED') {
      return {
        success: false,
        status: 409,
        errorCode: 'ORDER_NOT_ELIGIBLE',
        message:
          'La orden debe estar en estado SETTLED o RECONCILED para despachar la entrada por correo.',
      };
    }

    const tickets = this.ticketRepo.findByOrderId(order.order_id);
    const validTickets = tickets.filter((t) => t.status !== 'REVOKED');
    if (validTickets.length === 0) {
      return {
        success: false,
        status: 409,
        errorCode: 'TICKET_REVOKED',
        message:
          'No es posible enviar la entrada porque el boleto fue revocado o no ha sido emitido.',
      };
    }

    const primaryTicket =
      validTickets.find((t) => t.status === 'ACTIVE') || validTickets[0];

    const vaultRecord = this.vaultRepo.findByCustomerHash(order.customer_hash);
    if (!vaultRecord) {
      return {
        success: false,
        status: 404,
        errorCode: 'VAULT_RECORD_NOT_FOUND',
        message: 'No se encontró registro de bóveda para el comprador de la orden.',
      };
    }

    // Descifrado efímero únicamente en memoria (nunca persistir en BD ni registrar en logs)
    const ephemeralPlainEmail = this.cryptoService.decryptGcm(
      vaultRecord.encrypted_email
    );
    const ephemeralBuyerName = vaultRecord.encrypted_full_name
      ? this.cryptoService.decryptGcm(vaultRecord.encrypted_full_name).trim() ||
        'Asistente'
      : 'Asistente';
    const maskedEmail = this.cryptoService.maskEmail(ephemeralPlainEmail);

    const event = this.eventRepo.findById(order.event_id);
    const summary: DigitalPassSummary = {
      order_id: order.order_id,
      event_id: order.event_id,
      event_name: event?.event_name || order.event_id,
      event_date: event?.event_date || 'Por confirmar',
      venue: this.resolveVenue(order.event_id, order.merchant_id),
      quantity: order.quantity,
      buyer_name: ephemeralBuyerName,
      dni_masked: vaultRecord.dni_masked,
      primary_ticket_id: primaryTicket.ticket_id,
      ticket_codes: validTickets.map((t) => t.ticket_id),
      ticket_qr_jwt: primaryTicket.ticket_qr,
    };

    const dispatchMode: TicketEmailDispatchMode = this.isSmtpConfigured()
      ? EMAIL_LIVE_MODE
      : EMAIL_SIMULATED_MODE;

    const safeOrderId = sanitizeHeaderValue(order.order_id).replace(
      /[^A-Za-z0-9_-]/g,
      ''
    );
    const attachmentFilename = `Entrada-VelozTix-${safeOrderId || 'ticket'}.png`;

    if (dispatchMode === EMAIL_LIVE_MODE) {
      const payload = await this.buildEmailPayload(ephemeralPlainEmail, summary);
      await this.smtpTransport.sendMail(payload, this.smtpConfig);
    } else {
      console.log(
        `${EMAIL_SIMULATED_MODE} Despacho simulado de boleto ${primaryTicket.ticket_id} (orden ${order.order_id}, destino ${maskedEmail}, pases=${summary.quantity})`
      );
    }

    const dispatchedAtUtc = this.clock.toISOString();
    const auditTraceId = `aud_eml_${crypto.randomBytes(4).toString('hex')}`;

    // Traza inmutable en AUDIT_LEDGER vinculada únicamente a customer_hash y order_id (0% PII)
    this.auditRepo.insert({
      audit_trace_id: auditTraceId,
      order_id: order.order_id,
      session_id: order.session_id,
      customer_hash: order.customer_hash,
      event_type: 'TICKET_EMAIL_DISPATCHED',
      mti_code: '0200',
      de11_stan: order.de11_stan,
      de37_rrn: order.de37_rrn,
      de39_response_code: '00',
      metadata_snapshot: JSON.stringify({
        dispatch_mode: dispatchMode,
        trigger,
        ticket_id: primaryTicket.ticket_id,
        tickets_count: validTickets.length,
        attachment_filename: attachmentFilename,
        compliance: 'SUDEBAN_641.10_001-21',
        pii_exposed: false,
      }),
      created_at_utc: dispatchedAtUtc,
    });

    return {
      success: true,
      response: {
        status: 'dispatched',
        order_id: order.order_id,
        ticket_id: primaryTicket.ticket_id,
        masked_email: maskedEmail,
        dispatched_at_utc: dispatchedAtUtc,
        dispatch_mode: dispatchMode,
        audit_trace_id: auditTraceId,
      },
    };
  }
}
