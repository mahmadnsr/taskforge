import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CacheService } from '../cache/cache.service.js';
import { WorkerHealthService } from './worker-health.service.js';
import { WORKER_HEARTBEAT_KEY } from '../worker-heartbeat/worker-heartbeat.constants.js';

describe('WorkerHealthService', () => {
  const getString = vi.fn();
  let service: WorkerHealthService;

  beforeEach(() => {
    getString.mockReset();
    service = new WorkerHealthService(
      { getString } as unknown as CacheService,
    );
  });

  it('reports active when a heartbeat exists', async () => {
    getString.mockResolvedValue('worker-id');
    await expect(service.checkWorker()).resolves.toEqual({
      status: 'active',
    });
    expect(getString).toHaveBeenCalledWith(WORKER_HEARTBEAT_KEY);
  });

  it('reports unknown when no heartbeat exists', async () => {
    getString.mockResolvedValue(null);
    await expect(service.checkWorker()).resolves.toEqual({
      status: 'unknown',
    });
  });

  it('reports unavailable when Redis is not ready', async () => {
    getString.mockResolvedValue(undefined);
    await expect(service.checkWorker()).resolves.toEqual({
      status: 'unavailable',
    });
  });

  it('reports unavailable when a Redis read rejects', async () => {
    getString.mockRejectedValue(new Error('Redis unavailable'));
    await expect(service.checkWorker()).resolves.toEqual({
      status: 'unavailable',
    });
  });
});
