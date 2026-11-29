import { ConfigService } from '@nestjs/config';
import nodemailer from 'nodemailer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EmailDeliveryError, EmailService } from './email.service.js';

vi.mock('nodemailer', () => ({
  default: {
    createTransport: vi.fn(),
  },
}));

describe('EmailService', () => {
  let config: { get: ReturnType<typeof vi.fn> };
  let service: EmailService;
  let sendMail: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();

    const values: Record<string, string> = {
      SMTP_HOST: 'smtp.example.com',
      SMTP_PORT: '587',
      SMTP_USER: 'test-user',
      SMTP_PASS: 'test-password',
      SMTP_FROM: 'TaskForge <noreply@example.com>',
    };

    config = {
      get: vi.fn((key: string) => values[key]),
    };

    sendMail = vi.fn().mockResolvedValue({ messageId: 'message-1' });

    vi.mocked(nodemailer.createTransport).mockReturnValue({
      sendMail,
    } as never);

    service = new EmailService(config as unknown as ConfigService);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function useBrevoConfig() {
    const values: Record<string, string> = {
      EMAIL_PROVIDER: 'brevo',
      BREVO_API_KEY: 'test-brevo-api-key',
      BREVO_SENDER_EMAIL: 'noreply@example.com',
      BREVO_SENDER_NAME: 'TaskForge',
    };
    config.get.mockImplementation((key: string) => values[key]);
  }

  it('sends an email using configured SMTP credentials', async () => {
    await service.send({
      to: 'user@example.com',
      subject: 'Welcome',
      text: 'Welcome to TaskForge',
    });

    expect(nodemailer.createTransport).toHaveBeenCalledWith({
      host: 'smtp.example.com',
      port: 587,
      secure: false,
      auth: {
        user: 'test-user',
        pass: 'test-password',
      },
    });

    expect(sendMail).toHaveBeenCalledWith({
      from: 'TaskForge <noreply@example.com>',
      to: 'user@example.com',
      subject: 'Welcome',
      text: 'Welcome to TaskForge',
    });
  });

  it('uses Mailpit SMTP on the internal staging hostname', async () => {
    const values: Record<string, string> = {
      SMTP_HOST: 'mailpit',
      SMTP_PORT: '1025',
      SMTP_USER: 'stage_mailer',
      SMTP_PASS: 'local-test-password',
      SMTP_FROM: 'TaskForge Staging <noreply@example.test>',
    };
    config.get.mockImplementation((key: string) => values[key]);

    await service.send({
      to: 'employee@example.test',
      subject: 'Invitation',
      text: 'Join TaskForge',
    });

    expect(nodemailer.createTransport).toHaveBeenCalledWith({
      host: 'mailpit',
      port: 1025,
      secure: false,
      auth: { user: 'stage_mailer', pass: 'local-test-password' },
    });
    expect(sendMail).toHaveBeenCalledOnce();
  });

  it('reuses the SMTP transporter for subsequent emails', async () => {
    await service.send({
      to: 'first@example.com',
      subject: 'First',
      text: 'First email',
    });

    await service.send({
      to: 'second@example.com',
      subject: 'Second',
      text: 'Second email',
    });

    expect(nodemailer.createTransport).toHaveBeenCalledTimes(1);
    expect(sendMail).toHaveBeenCalledTimes(2);
  });

  it('rejects sending when SMTP configuration is missing', async () => {
    config.get.mockImplementation((key: string) =>
      key === 'SMTP_HOST' ? undefined : 'configured-value',
    );

    await expect(
      service.send({
        to: 'user@example.com',
        subject: 'Hello',
        text: 'Hello',
      }),
    ).rejects.toThrow('SMTP email provider is not configured');

    expect(nodemailer.createTransport).not.toHaveBeenCalled();
  });

  it('rejects an invalid SMTP port', async () => {
    config.get.mockImplementation((key: string) =>
      key === 'SMTP_PORT'
        ? 'invalid'
        : {
            SMTP_HOST: 'smtp.example.com',
            SMTP_USER: 'test-user',
            SMTP_PASS: 'test-password',
            SMTP_FROM: 'noreply@example.com',
          }[key],
    );

    await expect(
      service.send({
        to: 'user@example.com',
        subject: 'Hello',
        text: 'Hello',
      }),
    ).rejects.toThrow('SMTP_PORT must be an integer');

    expect(nodemailer.createTransport).not.toHaveBeenCalled();
  });

  it('classifies SMTP delivery failures as uncertain', async () => {
    sendMail.mockRejectedValueOnce(new Error('SMTP connection failed'));

    const error = await service
      .send({
        to: 'user@example.com',
        subject: 'Hello',
        text: 'Hello',
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(EmailDeliveryError);
    expect(error).toMatchObject({
      message: 'SMTP delivery result is uncertain',
      outcome: 'uncertain',
      retryable: false,
    });
  });

  it('sends through the Brevo HTTPS API with a stable idempotency key', async () => {
    useBrevoConfig();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ messageId: 'brevo-message-1' }), {
        status: 201,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const input = {
      to: 'user@example.com',
      subject: 'Welcome',
      text: 'Welcome to TaskForge',
      html: '<p>Welcome to TaskForge</p>',
      idempotencyKey: 'invitation-i1',
    };
    await service.send(input);
    await service.send(input);

    expect(nodemailer.createTransport).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, request] = fetchMock.mock.calls[0];
    const firstBody = JSON.parse(request.body);
    const secondBody = JSON.parse(fetchMock.mock.calls[1][1].body);

    expect(url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(request).toMatchObject({
      method: 'POST',
      redirect: 'error',
      headers: {
        accept: 'application/json',
        'api-key': 'test-brevo-api-key',
        'content-type': 'application/json',
      },
      signal: expect.any(AbortSignal),
    });
    expect(firstBody).toMatchObject({
      sender: { email: 'noreply@example.com', name: 'TaskForge' },
      to: [{ email: 'user@example.com' }],
      subject: 'Welcome',
      textContent: 'Welcome to TaskForge',
      htmlContent: '<p>Welcome to TaskForge</p>',
      headers: {
        idempotencyKey: expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
        ),
      },
    });
    expect(secondBody.headers.idempotencyKey).toBe(
      firstBody.headers.idempotencyKey,
    );
  });

  it('rejects missing Brevo configuration before making a request', async () => {
    config.get.mockImplementation((key: string) =>
      key === 'EMAIL_PROVIDER' ? 'brevo' : undefined,
    );
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      service.send({ to: 'user@example.com', subject: 'Hello', text: 'Hello' }),
    ).rejects.toMatchObject({
      outcome: 'not_attempted',
      retryable: false,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [400, false, 'Brevo rejected the email request'],
    [401, false, 'Brevo rejected the configured credentials or sender'],
    [500, false, 'Brevo delivery result is uncertain'],
  ] as const)(
    'classifies Brevo HTTP %s without exposing the response body',
    async (status, retryable, message) => {
      useBrevoConfig();
      const providerSecret = 'provider-body-secret';
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(
            new Response(JSON.stringify({ message: providerSecret }), {
              status,
            }),
          ),
      );

      const error = await service
        .send({
          to: 'user@example.com',
          subject: 'Hello',
          text: 'Hello',
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(EmailDeliveryError);
      expect(error).toMatchObject({
        message,
        outcome: status === 500 ? 'uncertain' : 'rejected',
        retryable,
        statusCode: status,
      });
      expect(JSON.stringify(error)).not.toContain(providerSecret);
      expect(JSON.stringify(error)).not.toContain('test-brevo-api-key');
    },
  );

  it('classifies HTTP 429 and retains only a bounded retry delay', async () => {
    useBrevoConfig();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('quota detail', {
          status: 429,
          headers: {
            'retry-after': '30',
            'x-sib-ratelimit-reset': '45',
          },
        }),
      ),
    );

    await expect(
      service.send({ to: 'user@example.com', subject: 'Hello', text: 'Hello' }),
    ).rejects.toMatchObject({
      outcome: 'rejected',
      retryable: true,
      statusCode: 429,
      retryAfterSeconds: 45,
    });
  });

  it('does not retry a 429 with an unsafe provider delay', async () => {
    useBrevoConfig();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('quota detail', {
          status: 429,
          headers: { 'x-sib-ratelimit-reset': '999999' },
        }),
      ),
    );

    await expect(
      service.send({ to: 'user@example.com', subject: 'Hello', text: 'Hello' }),
    ).rejects.toMatchObject({
      outcome: 'rejected',
      retryable: false,
      statusCode: 429,
      retryAfterSeconds: undefined,
    });
  });

  it('treats Brevo duplicate idempotency responses as accepted', async () => {
    useBrevoConfig();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            code: 'duplicate_parameter',
            message: 'idempotencyKey was already used',
          }),
          { status: 400 },
        ),
      ),
    );

    await expect(
      service.send({
        to: 'user@example.com',
        subject: 'Hello',
        text: 'Hello',
        idempotencyKey: 'invitation-i1',
      }),
    ).resolves.toBeUndefined();
  });

  it('does not follow redirects that could expose the Brevo API key', async () => {
    useBrevoConfig();
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('redirect blocked'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      service.send({
        to: 'user@example.com',
        subject: 'Hello',
        text: 'Hello',
        idempotencyKey: 'invitation-i1',
      }),
    ).rejects.toMatchObject({ outcome: 'uncertain' });

    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'error' });
  });

  it('classifies a timeout or network failure as uncertain', async () => {
    useBrevoConfig();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new DOMException('timed out', 'TimeoutError')),
    );

    await expect(
      service.send({ to: 'user@example.com', subject: 'Hello', text: 'Hello' }),
    ).rejects.toMatchObject({
      message: 'Brevo delivery result is uncertain',
      outcome: 'uncertain',
      retryable: false,
    });
  });
});
