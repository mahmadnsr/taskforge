import { Test, TestingModule } from '@nestjs/testing';
import { vi } from 'vitest';
import { PrismaService } from './prisma.service.js';

describe('PrismaService', () => {
  let service: PrismaService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [PrismaService],
    }).compile();

    service = module.get<PrismaService>(PrismaService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('fails startup within a bounded time when PostgreSQL does not connect', async () => {
    vi.useFakeTimers();
    vi.spyOn(service, '$connect').mockReturnValueOnce(
      new Promise(() => undefined),
    );

    try {
      const initialization = service.onModuleInit();
      const assertion = expect(initialization).rejects.toThrow(
        'PostgreSQL connection did not complete within 10000ms',
      );

      await vi.advanceTimersByTimeAsync(10_000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});
