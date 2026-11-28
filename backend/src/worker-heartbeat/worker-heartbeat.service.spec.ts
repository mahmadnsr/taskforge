import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { WorkerHeartbeatService } from './worker-heartbeat.service.js';

const redisMock = vi.hoisted(() => ({
  status: 'ready' as string,
  connect: vi.fn(),
  disconnect: vi.fn(),
  set: vi.fn(),
  eval: vi.fn(),
  on: vi.fn(),
}));

vi.mock('ioredis', () => ({
  Redis: class {
    get status() {
      return redisMock.status;
    }
    connect = redisMock.connect;
    disconnect = redisMock.disconnect;
    set = redisMock.set;
    eval = redisMock.eval;
    on = redisMock.on;
  },
}));

describe('WorkerHeartbeatService', () => {
  let service: WorkerHeartbeatService;

  beforeEach(() => {
    vi.clearAllMocks();
    redisMock.status = 'ready';
    redisMock.connect.mockResolvedValue(undefined);
    redisMock.disconnect.mockReturnValue(undefined);
    redisMock.set.mockResolvedValue('OK');
    redisMock.eval.mockResolvedValue(1);

    const config = {
      get: vi.fn((_key: string, defaultValue?: string) => defaultValue),
    } as unknown as ConfigService;

    service = new WorkerHeartbeatService(config);
  });

  it('publishes a heartbeat with a 150-second TTL', async () => {
    await service.onModuleInit();

    expect(redisMock.set).toHaveBeenCalledWith(
      'taskforge:worker:heartbeat:v1',
      expect.any(String),
      'EX',
      150,
    );

    await service.onModuleDestroy();
  });

  it('does not publish when Redis is unavailable', async () => {
    redisMock.status = 'end';

    await service.onModuleInit();

    expect(redisMock.set).not.toHaveBeenCalled();

    await service.onModuleDestroy();
  });

  it('uses atomic owner-checked cleanup during shutdown', async () => {
    await service.onModuleInit();

    const instanceId = redisMock.set.mock.calls[0]?.[1];

    await service.onModuleDestroy();

    expect(redisMock.eval).toHaveBeenCalledWith(
      expect.stringContaining("redis.call('get', KEYS[1]) == ARGV[1]"),
      1,
      'taskforge:worker:heartbeat:v1',
      instanceId,
    );
    expect(redisMock.disconnect).toHaveBeenCalledOnce();
  });

  it('handles a heartbeat owned by another worker', async () => {
    redisMock.eval.mockResolvedValueOnce(0);

    await service.onModuleInit();
    await expect(service.onModuleDestroy()).resolves.toBeUndefined();

    expect(redisMock.eval).toHaveBeenCalledOnce();
    expect(redisMock.disconnect).toHaveBeenCalledOnce();
  });

  it('bounds Redis startup when the connection hangs', async () => {
    vi.useFakeTimers();
    redisMock.status = 'connecting';
    redisMock.connect.mockReturnValueOnce(new Promise(() => undefined));

    try {
      const initialization = service.onModuleInit();
      await vi.advanceTimersByTimeAsync(5000);
      await expect(initialization).resolves.toBeUndefined();
      expect(redisMock.set).not.toHaveBeenCalled();
    } finally {
      await service.onModuleDestroy();
      vi.useRealTimers();
    }
  });

  it('does not overlap heartbeat publications', async () => {
    vi.useFakeTimers();

    try {
      await service.onModuleInit();

      let resolveWrite: (() => void) | undefined;

      redisMock.set.mockImplementationOnce(
        () => new Promise<void>((resolve) => {
          resolveWrite = resolve;
        }),
      );

      await vi.advanceTimersByTimeAsync(60000);
      await vi.advanceTimersByTimeAsync(60000);

      expect(redisMock.set).toHaveBeenCalledTimes(2);

      resolveWrite?.();
      await Promise.resolve();

      await vi.advanceTimersByTimeAsync(60000);
      expect(redisMock.set).toHaveBeenCalledTimes(3);
    } finally {
      await service.onModuleDestroy();
      vi.useRealTimers();
    }
  });

  it('bounds shutdown when Redis cleanup hangs', async () => {
    vi.useFakeTimers();

    try {
      await service.onModuleInit();

      redisMock.eval.mockReturnValueOnce(
        new Promise(() => undefined),
      );

      const shutdown = service.onModuleDestroy();

      await vi.advanceTimersByTimeAsync(2000);
      await expect(shutdown).resolves.toBeUndefined();
      expect(redisMock.disconnect).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops publishing after shutdown', async () => {
    vi.useFakeTimers();

    try {
      await service.onModuleInit();
      await service.onModuleDestroy();

      await vi.advanceTimersByTimeAsync(120000);
      expect(redisMock.set).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('disconnects when cleanup fails', async () => {
    await service.onModuleInit();

    redisMock.eval.mockRejectedValueOnce(
      new Error('Redis unavailable'),
    );

    await expect(service.onModuleDestroy()).resolves.toBeUndefined();
    expect(redisMock.disconnect).toHaveBeenCalledOnce();
  });
});
