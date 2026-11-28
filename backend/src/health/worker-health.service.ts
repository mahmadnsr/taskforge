import { Injectable } from '@nestjs/common';
import { CacheService } from '../cache/cache.service.js';
import { WORKER_HEARTBEAT_KEY } from '../worker-heartbeat/worker-heartbeat.constants.js';

export type WorkerHealthResult =
  | { status: 'active' }
  | { status: 'unknown' }
  | { status: 'unavailable' };

@Injectable()
export class WorkerHealthService {
  constructor(private readonly cache: CacheService) {}

  async checkWorker(): Promise<WorkerHealthResult> {
    try {
      const heartbeat = await this.cache.getString(WORKER_HEARTBEAT_KEY);
      if (heartbeat === undefined) return { status: 'unavailable' };
      return heartbeat ? { status: 'active' } : { status: 'unknown' };
    } catch {
      return { status: 'unavailable' };
    }
  }
}
