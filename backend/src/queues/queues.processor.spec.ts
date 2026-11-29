import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { Job } from 'bullmq';
import { TaskReminderStatus, TaskStatus } from '@prisma/client';
import { EmailDeliveryError, EmailService } from '../email/email.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { QueuesProcessor } from './queues.processor.js';

const createReminder = (overrides: Record<string, unknown> = {}) => {
  const dueDate = new Date('2026-10-27T12:00:00.000Z');

  return {
    id: 'reminder-1',
    organizationId: 'org-1',
    recipientId: 'user-1',
    dueDate,
    status: TaskReminderStatus.PROCESSING,
    emailProcessingAt: null as Date | null,
    emailSentAt: null as Date | null,
    task: {
      organizationId: 'org-1',
      dueDate,
      assigneeId: 'user-1',
      status: TaskStatus.TODO,
      deletedAt: null,
    },
    recipient: {
      email: 'user@example.com',
    },
    ...overrides,
  };
};

describe('QueuesProcessor', () => {
  let emailService: { send: ReturnType<typeof vi.fn> };
  let processor: QueuesProcessor;

  let prisma: {
    taskReminder: {
      findUnique: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
  };

  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-27T11:00:00.000Z'));

    emailService = {
      send: vi.fn().mockResolvedValue(undefined),
    };

    prisma = {
      taskReminder: {
        findUnique: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    processor = new QueuesProcessor(
      emailService as unknown as EmailService,
      prisma as unknown as PrismaService,
    );
  });

  /**
   * Configure a reminder's two reads and atomic claim.
   *
   * The first read represents the initial status check.
   * The processor then atomically claims the reminder.
   * The second read returns the reminder with the captured claim timestamp.
   */
  const mockReminderFlow = (overrides: Record<string, unknown> = {}): void => {
    let claimAt: Date | undefined;

    prisma.taskReminder.findUnique
      .mockResolvedValueOnce({
        id: 'reminder-1',
        status: TaskReminderStatus.PENDING,
        emailSentAt: null,
      })
      .mockImplementationOnce(async () =>
        createReminder({
          ...overrides,
          status: TaskReminderStatus.PROCESSING,
          emailProcessingAt: claimAt,
        }),
      );

    prisma.taskReminder.updateMany.mockImplementation(
      async (args: {
        data?: {
          status?: TaskReminderStatus;
          emailProcessingAt?: Date;
        };
      }) => {
        if (args.data?.status === TaskReminderStatus.PROCESSING) {
          claimAt = args.data.emailProcessingAt;
        }

        return { count: 1 };
      },
    );
  };

  it('processes test jobs', async () => {
    const log = vi
      .spyOn(processor['logger'], 'log')
      .mockImplementation(() => {});

    await processor.process({
      id: 'test-1',
      name: 'test-job',
      data: { message: 'hello' },
    } as Job);

    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'queue.test_job.processed',
        job_name: 'test-job',
      }),
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain('hello');
    expect(emailService.send).not.toHaveBeenCalled();

    log.mockRestore();
  });

  it('processes task events', async () => {
    const log = vi
      .spyOn(processor['logger'], 'log')
      .mockImplementation(() => {});

    await processor.process({
      id: 'event-1',
      name: 'task-event',
      data: {
        eventId: 'event-1',
        organizationId: 'org-1',
        taskId: 'task-1',
        actorId: 'user-1',
        eventType: 'TASK_CREATED',
        occurredAt: '2026-10-22T00:00:00.000Z',
      },
    } as Job);

    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'queue.task_event.processed',
        job_name: 'task-event',
        event_type: 'TASK_CREATED',
      }),
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain('org-1');
    expect(JSON.stringify(log.mock.calls)).not.toContain('task-1');
    expect(emailService.send).not.toHaveBeenCalled();

    log.mockRestore();
  });

  it('logs bounded job lifecycle metadata without job payloads', () => {
    const log = vi
      .spyOn(processor['logger'], 'log')
      .mockImplementation(() => {});
    const error = vi
      .spyOn(processor['logger'], 'error')
      .mockImplementation(() => {});
    const job = {
      name: 'task-event',
      attemptsMade: 1,
      opts: { attempts: 5 },
      processedOn: 100,
      finishedOn: 125,
      data: { token: 'must-not-appear', organizationId: 'org-secret' },
    } as unknown as Job;

    processor.onJobActive(job);
    processor.onJobCompleted(job);
    processor.onJobFailed(job, new Error('Redis unavailable'));

    const records = JSON.stringify([log.mock.calls, error.mock.calls]);
    expect(records).toContain('queue.job.started');
    expect(records).toContain('queue.job.completed');
    expect(records).toContain('queue.job.failed');
    expect(records).not.toContain('must-not-appear');
    expect(records).not.toContain('org-secret');
  });

  it('sends normal email jobs through EmailService', async () => {
    const log = vi
      .spyOn(processor['logger'], 'log')
      .mockImplementation(() => {});

    await processor.process({
      id: 'email-1',
      name: 'send-email',
      data: {
        to: 'user@example.com',
        subject: 'Welcome',
        text: 'Welcome to TaskForge',
        idempotencyKey: 'welcome-user-1',
      },
    } as Job);

    expect(emailService.send).toHaveBeenCalledWith({
      to: 'user@example.com',
      subject: 'Welcome',
      text: 'Welcome to TaskForge',
      idempotencyKey: 'welcome-user-1',
    });

    expect(log).toHaveBeenCalledWith('Email sent successfully. job=email-1');

    expect(prisma.taskReminder.updateMany).not.toHaveBeenCalled();

    log.mockRestore();
  });

  it('propagates normal email failures so BullMQ can retry', async () => {
    emailService.send.mockRejectedValueOnce(
      new Error('SMTP connection failed'),
    );

    await expect(
      processor.process({
        id: 'email-2',
        name: 'send-email',
        data: {
          to: 'user@example.com',
          subject: 'Welcome',
          text: 'Welcome',
          idempotencyKey: 'welcome-user-2',
        },
      } as Job),
    ).rejects.toThrow('SMTP connection failed');
  });

  it('does not blindly retry an uncertain normal email result', async () => {
    emailService.send.mockRejectedValueOnce(
      new EmailDeliveryError(
        'Brevo delivery result is uncertain',
        'uncertain',
        false,
      ),
    );
    const errorLog = vi
      .spyOn(processor['logger'], 'error')
      .mockImplementation(() => {});

    await expect(
      processor.process({
        id: 'email-uncertain',
        name: 'send-email',
        data: {
          to: 'user@example.com',
          subject: 'Welcome',
          text: 'Welcome',
          idempotencyKey: 'welcome-user-uncertain',
        },
      } as Job),
    ).resolves.toBeUndefined();

    expect(errorLog).toHaveBeenCalledWith(
      'Email delivery outcome uncertain. Automatic retry suppressed. job=email-uncertain',
    );
  });

  it('sends a reminder after successfully claiming it', async () => {
    const log = vi
      .spyOn(processor['logger'], 'log')
      .mockImplementation(() => {});

    mockReminderFlow();

    await processor.process({
      id: 'email-reminder-1',
      name: 'send-email',
      data: {
        to: 'user@example.com',
        subject: 'Task reminder',
        text: 'Your task is due soon',
        idempotencyKey: 'deadline-reminder-1',
        reminderId: 'reminder-1',
      },
    } as Job);

    expect(emailService.send).toHaveBeenCalledWith({
      to: 'user@example.com',
      subject: 'Task reminder',
      text: 'Your task is due soon',
      idempotencyKey: 'deadline-reminder-1',
    });

    expect(prisma.taskReminder.updateMany).toHaveBeenCalledTimes(2);

    expect(prisma.taskReminder.updateMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'reminder-1',
          emailSentAt: null,
          status: {
            in: [TaskReminderStatus.PENDING, TaskReminderStatus.QUEUED],
          },
        }),
        data: expect.objectContaining({
          status: TaskReminderStatus.PROCESSING,
          emailProcessingAt: expect.any(Date),
        }),
      }),
    );

    expect(prisma.taskReminder.updateMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'reminder-1',
          status: TaskReminderStatus.PROCESSING,
          emailSentAt: null,
        }),
        data: expect.objectContaining({
          status: TaskReminderStatus.SENT,
          emailProcessingAt: null,
          emailSentAt: expect.any(Date),
          sentAt: expect.any(Date),
          lastError: null,
        }),
      }),
    );

    expect(log).toHaveBeenCalledWith(
      'Email sent successfully. job=email-reminder-1',
    );

    log.mockRestore();
  });

  it('does not send an email if the claimed reminder disappears', async () => {
    let claimAt: Date | undefined;

    prisma.taskReminder.findUnique
      .mockResolvedValueOnce({
        id: 'reminder-1',
        status: TaskReminderStatus.PENDING,
        emailSentAt: null,
      })
      .mockResolvedValueOnce(null);

    prisma.taskReminder.updateMany.mockImplementation(
      async (args: {
        data?: {
          status?: TaskReminderStatus;
          emailProcessingAt?: Date;
        };
      }) => {
        if (args.data?.status === TaskReminderStatus.PROCESSING) {
          claimAt = args.data.emailProcessingAt;
        }

        return { count: 1 };
      },
    );

    const warning = vi
      .spyOn(processor['logger'], 'warn')
      .mockImplementation(() => {});

    await expect(
      processor.process({
        id: 'email-reminder-missing',
        name: 'send-email',
        data: {
          to: 'user@example.com',
          subject: 'Task reminder',
          text: 'Your task is due soon',
          idempotencyKey: 'deadline-reminder-1',
          reminderId: 'reminder-1',
        },
      } as Job),
    ).resolves.toBeUndefined();

    expect(claimAt).toBeInstanceOf(Date);
    expect(emailService.send).not.toHaveBeenCalled();
    expect(prisma.taskReminder.updateMany).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledWith(
      'Claimed reminder disappeared before delivery: reminder-1',
    );

    warning.mockRestore();
  });

  it('does not send an email again when the reminder is already sent', async () => {
    prisma.taskReminder.findUnique.mockResolvedValueOnce({
      id: 'reminder-1',
      status: TaskReminderStatus.SENT,
      emailSentAt: new Date('2026-10-26T12:00:00.000Z'),
    });

    await processor.process({
      id: 'email-reminder-sent',
      name: 'send-email',
      data: {
        to: 'user@example.com',
        subject: 'Task reminder',
        text: 'Your task is due soon',
        idempotencyKey: 'deadline-reminder-1',
        reminderId: 'reminder-1',
      },
    } as Job);

    expect(emailService.send).not.toHaveBeenCalled();
    expect(prisma.taskReminder.updateMany).not.toHaveBeenCalled();
    expect(prisma.taskReminder.findUnique).toHaveBeenCalledTimes(1);
  });

  it('does not send an email when another worker has claimed the reminder', async () => {
    prisma.taskReminder.findUnique.mockResolvedValueOnce({
      id: 'reminder-1',
      status: TaskReminderStatus.PENDING,
      emailSentAt: null,
    });

    prisma.taskReminder.updateMany.mockResolvedValueOnce({ count: 0 });

    await processor.process({
      id: 'email-reminder-concurrent',
      name: 'send-email',
      data: {
        to: 'user@example.com',
        subject: 'Task reminder',
        text: 'Your task is due soon',
        idempotencyKey: 'deadline-reminder-1',
        reminderId: 'reminder-1',
      },
    } as Job);

    expect(emailService.send).not.toHaveBeenCalled();
    expect(prisma.taskReminder.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.taskReminder.findUnique).toHaveBeenCalledTimes(1);
  });

  it('skips a reminder for a soft-deleted task', async () => {
    mockReminderFlow({
      task: {
        organizationId: 'org-1',
        dueDate: new Date('2026-10-27T12:00:00.000Z'),
        assigneeId: 'user-1',
        status: TaskStatus.TODO,
        deletedAt: new Date('2026-10-27T11:00:00.000Z'),
      },
    });

    await processor.process({
      id: 'email-reminder-deleted',
      name: 'send-email',
      data: {
        to: 'user@example.com',
        subject: 'Task reminder',
        text: 'Your task is due soon',
        idempotencyKey: 'deadline-reminder-1',
        reminderId: 'reminder-1',
      },
    } as Job);

    expect(emailService.send).not.toHaveBeenCalled();
    expect(prisma.taskReminder.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: TaskReminderStatus.SKIPPED }),
      }),
    );
  });

  it('sends only one reminder email when two processing attempts overlap', async () => {
    let claimAt: Date | undefined;
    let claimAttempts = 0;
    let initialReads = 0;

    prisma.taskReminder.findUnique.mockImplementation(async () => {
      initialReads += 1;

      if (initialReads <= 2) {
        return {
          id: 'reminder-1',
          status: TaskReminderStatus.PENDING,
          emailSentAt: null,
        };
      }

      return createReminder({
        status: TaskReminderStatus.PROCESSING,
        emailProcessingAt: claimAt,
      });
    });

    prisma.taskReminder.updateMany.mockImplementation(
      async (args: {
        data?: {
          status?: TaskReminderStatus;
          emailProcessingAt?: Date;
        };
      }) => {
        if (args.data?.status === TaskReminderStatus.PROCESSING) {
          claimAttempts += 1;

          if (claimAttempts === 1) {
            claimAt = args.data.emailProcessingAt;
            return { count: 1 };
          }

          return { count: 0 };
        }

        return { count: 1 };
      },
    );

    const job = {
      id: 'email-reminder-overlap',
      name: 'send-email',
      data: {
        to: 'user@example.com',
        subject: 'Task reminder',
        text: 'Your task is due soon',
        idempotencyKey: 'deadline-reminder-1',
        reminderId: 'reminder-1',
      },
    } as Job;

    await Promise.all([processor.process(job), processor.process(job)]);

    expect(claimAttempts).toBe(2);
    expect(emailService.send).toHaveBeenCalledTimes(1);
    expect(emailService.send).toHaveBeenCalledWith({
      to: 'user@example.com',
      subject: 'Task reminder',
      text: 'Your task is due soon',
      idempotencyKey: 'deadline-reminder-1',
    });
  });

  it('skips a reminder when its task is already completed', async () => {
    mockReminderFlow({
      task: {
        organizationId: 'org-1',
        dueDate: new Date('2026-10-27T12:00:00.000Z'),
        assigneeId: 'user-1',
        status: TaskStatus.DONE,
      },
    });

    await processor.process({
      id: 'email-reminder-stale',
      name: 'send-email',
      data: {
        to: 'user@example.com',
        subject: 'Task reminder',
        text: 'Your task is due soon',
        idempotencyKey: 'deadline-reminder-1',
        reminderId: 'reminder-1',
      },
    } as Job);

    expect(emailService.send).not.toHaveBeenCalled();

    expect(prisma.taskReminder.updateMany).toHaveBeenCalledTimes(2);

    expect(prisma.taskReminder.updateMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'reminder-1',
          status: TaskReminderStatus.PROCESSING,
          emailProcessingAt: expect.any(Date),
          emailSentAt: null,
        }),
        data: {
          status: TaskReminderStatus.SKIPPED,
          emailProcessingAt: null,
          lastError:
            'Task changed or reminder became stale before email delivery',
        },
      }),
    );
  });

  it('suppresses automatic retry when reminder email delivery is uncertain', async () => {
    mockReminderFlow();

    emailService.send.mockRejectedValueOnce(
      new Error('SMTP connection failed'),
    );

    await expect(
      processor.process({
        id: 'email-reminder-smtp-error',
        name: 'send-email',
        data: {
          to: 'user@example.com',
          subject: 'Task reminder',
          text: 'Your task is due soon',
          idempotencyKey: 'deadline-reminder-1',
          reminderId: 'reminder-1',
        },
      } as Job),
    ).resolves.toBeUndefined();

    expect(emailService.send).toHaveBeenCalledTimes(1);
    expect(prisma.taskReminder.updateMany).toHaveBeenCalledTimes(2);

    expect(prisma.taskReminder.updateMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'reminder-1',
          status: TaskReminderStatus.PROCESSING,
          emailProcessingAt: expect.any(Date),
          emailSentAt: null,
        }),
        data: {
          lastError: 'Delivery outcome uncertain: SMTP connection failed',
        },
      }),
    );
  });

  it('releases the reminder claim for an explicit retryable Brevo rejection', async () => {
    mockReminderFlow();
    emailService.send.mockRejectedValueOnce(
      new EmailDeliveryError(
        'Brevo rate limit or quota was exceeded',
        'rejected',
        true,
        429,
        30,
      ),
    );

    const job = {
        id: 'email-reminder-rate-limit',
        name: 'send-email',
        opts: {
          attempts: 5,
          backoff: { type: 'exponential', delay: 2_000 },
        },
        data: {
          to: 'user@example.com',
          subject: 'Task reminder',
          text: 'Your task is due soon',
          idempotencyKey: 'deadline-reminder-1',
          reminderId: 'reminder-1',
        },
      } as unknown as Job;

    await expect(processor.process(job)).rejects.toMatchObject({
      statusCode: 429,
      retryable: true,
    });

    expect(job.opts).toMatchObject({
      attempts: 5,
      backoff: { type: 'fixed', delay: 30_000 },
    });

    expect(prisma.taskReminder.updateMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({
          status: TaskReminderStatus.QUEUED,
          emailProcessingAt: null,
          lastError: 'Brevo rate limit or quota was exceeded',
        }),
      }),
    );
  });

  it('suppresses retries for an ambiguous Brevo 5xx response', async () => {
    mockReminderFlow();
    emailService.send.mockRejectedValueOnce(
      new EmailDeliveryError(
        'Brevo delivery result is uncertain',
        'uncertain',
        false,
        503,
      ),
    );

    await expect(
      processor.process({
        id: 'email-reminder-brevo-503',
        name: 'send-email',
        opts: { attempts: 5 },
        data: {
          to: 'user@example.com',
          subject: 'Task reminder',
          text: 'Your task is due soon',
          idempotencyKey: 'deadline-reminder-1',
          reminderId: 'reminder-1',
        },
      } as Job),
    ).resolves.toBeUndefined();

    expect(prisma.taskReminder.updateMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: {
          lastError:
            'Delivery outcome uncertain: Brevo delivery result is uncertain',
        },
      }),
    );
  });

  it('does not retry a definite non-retryable Brevo rejection', async () => {
    mockReminderFlow();
    emailService.send.mockRejectedValueOnce(
      new EmailDeliveryError(
        'Brevo rejected the configured credentials or sender',
        'rejected',
        false,
        401,
      ),
    );

    await expect(
      processor.process({
        id: 'email-reminder-invalid-credentials',
        name: 'send-email',
        data: {
          to: 'user@example.com',
          subject: 'Task reminder',
          text: 'Your task is due soon',
          idempotencyKey: 'deadline-reminder-1',
          reminderId: 'reminder-1',
        },
      } as Job),
    ).rejects.toThrow('Brevo rejected the configured credentials or sender');

    expect(prisma.taskReminder.updateMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: {
          lastError:
            'Delivery rejected: Brevo rejected the configured credentials or sender',
        },
      }),
    );
  });

  it('does not propagate a database update failure after the email is sent', async () => {
    mockReminderFlow();

    prisma.taskReminder.updateMany.mockImplementation(
      async (args: {
        data?: {
          status?: TaskReminderStatus;
          emailProcessingAt?: Date;
        };
      }) => {
        if (args.data?.status === TaskReminderStatus.PROCESSING) {
          return { count: 1 };
        }

        if (args.data?.status === TaskReminderStatus.SENT) {
          throw new Error('Database unavailable');
        }

        return { count: 1 };
      },
    );

    // Keep the claim timestamp used by the second read consistent with
    // the timestamp supplied to the atomic claim.
    let claimAt: Date | undefined;

    prisma.taskReminder.updateMany.mockImplementation(
      async (args: {
        data?: {
          status?: TaskReminderStatus;
          emailProcessingAt?: Date;
        };
      }) => {
        if (args.data?.status === TaskReminderStatus.PROCESSING) {
          claimAt = args.data.emailProcessingAt;
          return { count: 1 };
        }

        if (args.data?.status === TaskReminderStatus.SENT) {
          throw new Error('Database unavailable');
        }

        return { count: 1 };
      },
    );

    prisma.taskReminder.findUnique.mockReset();

    prisma.taskReminder.findUnique
      .mockResolvedValueOnce({
        id: 'reminder-1',
        status: TaskReminderStatus.PENDING,
        emailSentAt: null,
      })
      .mockImplementationOnce(async () =>
        createReminder({
          status: TaskReminderStatus.PROCESSING,
          emailProcessingAt: claimAt,
        }),
      );

    const errorLog = vi
      .spyOn(processor['logger'], 'error')
      .mockImplementation(() => {});

    await expect(
      processor.process({
        id: 'email-reminder-db-error',
        name: 'send-email',
        data: {
          to: 'user@example.com',
          subject: 'Task reminder',
          text: 'Your task is due soon',
          idempotencyKey: 'deadline-reminder-1',
          reminderId: 'reminder-1',
        },
      } as Job),
    ).resolves.toBeUndefined();

    expect(emailService.send).toHaveBeenCalledTimes(1);
    expect(prisma.taskReminder.updateMany).toHaveBeenCalledTimes(2);

    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining(
        'Automatic retry suppressed to reduce duplicate-email risk',
      ),
      expect.any(String),
    );

    errorLog.mockRestore();
  });

  it('suppresses automatic retry when the SENT update matches no reminder', async () => {
    let claimAt: Date | undefined;

    prisma.taskReminder.findUnique
      .mockResolvedValueOnce({
        id: 'reminder-1',
        status: TaskReminderStatus.PENDING,
        emailSentAt: null,
      } as never)
      .mockImplementationOnce(async () =>
        createReminder({
          status: TaskReminderStatus.PROCESSING,
          emailProcessingAt: claimAt,
        }),
      );

    // The claim succeeds, but the final SENT update matches no rows.
    prisma.taskReminder.updateMany.mockImplementation(
      async (args: {
        data?: {
          status?: TaskReminderStatus;
          emailProcessingAt?: Date;
        };
      }) => {
        if (args.data?.status === TaskReminderStatus.PROCESSING) {
          claimAt = args.data.emailProcessingAt;
          return { count: 1 };
        }

        if (args.data?.status === TaskReminderStatus.SENT) {
          return { count: 0 };
        }

        return { count: 1 };
      },
    );

    const errorLog = vi
      .spyOn(processor['logger'], 'error')
      .mockImplementation(() => {});

    await expect(
      processor.process({
        id: 'email-reminder-zero-update',
        name: 'send-email',
        data: {
          to: 'user@example.com',
          subject: 'Task reminder',
          text: 'Your task is due soon',
          idempotencyKey: 'deadline-reminder-1',
          reminderId: 'reminder-1',
        },
      } as Job),
    ).resolves.toBeUndefined();

    expect(emailService.send).toHaveBeenCalledTimes(1);

    expect(prisma.taskReminder.updateMany).toHaveBeenCalledTimes(2);

    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining(
        'Email was accepted, but reminder success was not recorded.',
      ),
    );

    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining('Automatic retry suppressed'),
    );

    errorLog.mockRestore();
  });

  it.each(['2026-10-27T10:59:59.999Z', '2026-10-27T11:00:00.000Z'])(
    'skips a reminder whose deadline is %s',
    async (deadline) => {
      const dueDate = new Date(deadline);

      mockReminderFlow({
        dueDate,
        task: {
          ...createReminder().task,
          dueDate,
        },
      });

      await processor.process({
        id: 'expired-reminder',
        name: 'send-email',
        data: {
          to: 'user@example.com',
          subject: 'Task reminder',
          text: 'Your task is due soon',
          idempotencyKey: 'deadline-reminder-1',
          reminderId: 'reminder-1',
        },
      } as Job);

      expect(emailService.send).not.toHaveBeenCalled();

      expect(prisma.taskReminder.updateMany).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          where: expect.objectContaining({
            id: 'reminder-1',
            status: TaskReminderStatus.PROCESSING,
            emailSentAt: null,
          }),
          data: expect.objectContaining({
            status: TaskReminderStatus.SKIPPED,
            emailProcessingAt: null,
          }),
        }),
      );
    },
  );

  it('rejects unknown job types', async () => {
    await expect(
      processor.process({
        id: 'unknown-1',
        name: 'unknown-job',
        data: {},
      } as Job),
    ).rejects.toThrow('Unknown job type: unknown-job');
  });
});
