import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import nodemailer, { type Transporter } from 'nodemailer';

const BREVO_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';
const BREVO_TIMEOUT_MS = 10_000;
const BREVO_ERROR_BODY_LIMIT_BYTES = 4_096;

export type EmailDeliveryOutcome = 'not_attempted' | 'rejected' | 'uncertain';

/** Provider response bodies and transport causes are intentionally omitted. */
export class EmailDeliveryError extends Error {
  constructor(
    message: string,
    readonly outcome: EmailDeliveryOutcome,
    readonly retryable: boolean,
    readonly statusCode?: number,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'EmailDeliveryError';
  }
}

export function isEmailDeliveryError(
  error: unknown,
): error is EmailDeliveryError {
  return error instanceof EmailDeliveryError;
}

function deterministicUuid(value: string): string {
  const hex = createHash('sha256').update(value).digest('hex').slice(0, 32);

  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20),
  ].join('-');
}

function parseBoundedDelaySeconds(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);

  return Number.isInteger(seconds) && seconds >= 0 && seconds <= 86_400
    ? seconds
    : undefined;
}

async function readBrevoErrorCode(
  response: Response,
): Promise<string | undefined> {
  const reader = response.body?.getReader();
  if (!reader) return undefined;

  const chunks: Uint8Array[] = [];
  let bytesRead = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytesRead += value.byteLength;

      if (bytesRead > BREVO_ERROR_BODY_LIMIT_BYTES) {
        await reader.cancel();
        return undefined;
      }

      chunks.push(value);
    }

    const body = JSON.parse(
      new TextDecoder().decode(
        chunks.length === 1
          ? chunks[0]
          : Uint8Array.from(chunks.flatMap((chunk) => [...chunk])),
      ),
    ) as unknown;

    if (
      typeof body === 'object' &&
      body !== null &&
      'code' in body &&
      typeof body.code === 'string'
    ) {
      return body.code;
    }
  } catch {
    // An invalid or unreadable provider body is never exposed to callers.
  }

  return undefined;
}

@Injectable()
export class EmailService {
  private transporter?: Transporter;

  constructor(private readonly config: ConfigService) {}

  async send(input: {
    to: string;
    subject: string;
    text: string;
    html?: string;
    idempotencyKey?: string;
  }): Promise<void> {
    const provider =
      this.config.get<string>('EMAIL_PROVIDER')?.trim().toLowerCase() ?? 'smtp';

    if (provider === 'brevo') {
      await this.sendWithBrevo(input);
      return;
    }

    await this.sendWithSmtp(input);
  }

  private async sendWithBrevo(input: {
    to: string;
    subject: string;
    text: string;
    html?: string;
    idempotencyKey?: string;
  }): Promise<void> {
    const apiKey = this.config.get<string>('BREVO_API_KEY');
    const senderEmail = this.config.get<string>('BREVO_SENDER_EMAIL');
    const senderName =
      this.config.get<string>('BREVO_SENDER_NAME')?.trim() || 'TaskForge';

    if (!apiKey || !senderEmail) {
      throw new EmailDeliveryError(
        'Brevo email provider is not configured',
        'not_attempted',
        false,
      );
    }

    const body = {
      sender: { email: senderEmail, name: senderName },
      to: [{ email: input.to }],
      subject: input.subject,
      textContent: input.text,
      ...(input.html ? { htmlContent: input.html } : {}),
      ...(input.idempotencyKey
        ? {
            headers: {
              idempotencyKey: deterministicUuid(input.idempotencyKey),
            },
          }
        : {}),
    };

    let response: Response;

    try {
      response = await fetch(BREVO_ENDPOINT, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'api-key': apiKey,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(BREVO_TIMEOUT_MS),
      });
    } catch {
      // The request may have reached Brevo even though no response arrived.
      throw new EmailDeliveryError(
        'Brevo delivery result is uncertain',
        'uncertain',
        false,
      );
    }

    if (response.ok) return;

    const statusCode = response.status;
    if (
      statusCode === 400 &&
      input.idempotencyKey &&
      (await readBrevoErrorCode(response)) === 'duplicate_parameter'
    ) {
      // Brevo documents this response as proof that the original request was
      // already processed within the idempotency TTL. Treat it as acceptance.
      return;
    }

    const isAmbiguous = statusCode === 408 || statusCode >= 500;
    const rateLimitHeaderValues =
      statusCode === 429
        ? [
            response.headers.get('retry-after'),
            response.headers.get('x-sib-ratelimit-reset'),
          ].filter((value): value is string => value !== null)
        : [];
    const retryAfterValues =
      statusCode === 429
        ? rateLimitHeaderValues
            .map(parseBoundedDelaySeconds)
            .filter((value): value is number => value !== undefined)
        : [];
    const hasInvalidRateLimitDelay =
      rateLimitHeaderValues.length > 0 && retryAfterValues.length === 0;
    const retryable = statusCode === 429 && !hasInvalidRateLimitDelay;
    const retryAfterSeconds =
      statusCode !== 429 || hasInvalidRateLimitDelay
        ? undefined
        : retryAfterValues.length > 0
          ? Math.max(...retryAfterValues)
          : 60;
    const message = isAmbiguous
      ? 'Brevo delivery result is uncertain'
      : statusCode === 401 || statusCode === 403
        ? 'Brevo rejected the configured credentials or sender'
        : statusCode === 429
          ? 'Brevo rate limit or quota was exceeded'
          : statusCode >= 500
            ? 'Brevo temporarily rejected the email request'
            : 'Brevo rejected the email request';

    // Do not parse or retain the untrusted provider response body.
    throw new EmailDeliveryError(
      message,
      isAmbiguous ? 'uncertain' : 'rejected',
      retryable,
      statusCode,
      retryAfterSeconds,
    );
  }

  private async sendWithSmtp(input: {
    to: string;
    subject: string;
    text: string;
    html?: string;
  }): Promise<void> {
    const host = this.config.get<string>('SMTP_HOST');
    const portValue = this.config.get<string>('SMTP_PORT');
    const user = this.config.get<string>('SMTP_USER');
    const pass = this.config.get<string>('SMTP_PASS');
    const from = this.config.get<string>('SMTP_FROM');

    if (!host || !portValue || !user || !pass || !from) {
      throw new EmailDeliveryError(
        'SMTP email provider is not configured',
        'not_attempted',
        false,
      );
    }

    const port = Number(portValue);

    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new EmailDeliveryError(
        'SMTP_PORT must be an integer between 1 and 65535',
        'not_attempted',
        false,
      );
    }

    this.transporter ??= nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: { user, pass },
    });

    try {
      await this.transporter.sendMail({
        from,
        to: input.to,
        subject: input.subject,
        text: input.text,
        ...(input.html ? { html: input.html } : {}),
      });
    } catch {
      throw new EmailDeliveryError(
        'SMTP delivery result is uncertain',
        'uncertain',
        false,
      );
    }
  }
}
