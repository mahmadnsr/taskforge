import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { createRedisConfig } from '../config/redis.config.js';
import { withStartupTimeout } from '../common/startup-timeout.js';
import { startupFailureDiagnostic } from '../common/startup-failure.js';
import {
  WORKER_HEARTBEAT_KEY,
  WORKER_HEARTBEAT_INTERVAL_MS,
  WORKER_HEARTBEAT_TTL_SECONDS,
} from './worker-heartbeat.constants.js';

@Injectable()
export class WorkerHeartbeatService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(WorkerHeartbeatService.name);
  private readonly redis: Redis;
  private readonly instanceId = randomUUID();
  private timer: ReturnType<typeof setInterval> | undefined;
  private pending: Promise<void> | undefined;
  private stopped = false;

  constructor(config: ConfigService) {
    this.redis = new Redis({
      ...createRedisConfig(config),
      lazyConnect: true,
      connectTimeout: 1000,
      commandTimeout: 1000,
      maxRetriesPerRequest: 0,
      enableOfflineQueue: false,
      autoResendUnfulfilledCommands: false,
      retryStrategy: (times: number) => Math.min(times * 500, 2000),
    });

    this.redis.on('error', (error: Error) => {
      this.logger.warn({
        event: 'redis.worker_heartbeat.connection_error',
        ...startupFailureDiagnostic(error),
      });
    });
  }

  async onModuleInit(): Promise<void> {
    try {
      await withStartupTimeout(
        'Worker heartbeat Redis connection',
        this.redis.connect(),
        5000,
      );
    } catch (error) {
      this.logger.warn({
        event: 'redis.worker_heartbeat.startup_unavailable',
        ...startupFailureDiagnostic(error),
      });
    }

    if (this.stopped) return;

    await this.publishHeartbeat();

    if (this.stopped) return;

    this.timer = setInterval(() => {
      void this.publishHeartbeat();
    }, WORKER_HEARTBEAT_INTERVAL_MS);

    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;

    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }

    try {
      if (this.pending) {
        await withStartupTimeout(
          'Worker heartbeat drain',
          this.pending,
          2000,
        );
      }

      if (this.redis.status === 'ready') {
        await withStartupTimeout(
          'Worker heartbeat cleanup',
          this.redis.eval(
            "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
            1,
            WORKER_HEARTBEAT_KEY,
            this.instanceId,
          ),
          2000,
        );
      }
    } catch (error) {
      this.logger.warn({
        event: 'redis.worker_heartbeat.cleanup_failed',
        ...startupFailureDiagnostic(error),
      });
    } finally {
      this.redis.disconnect();
    }
  }

  private async publishHeartbeat(): Promise<void> {
    if (
      this.stopped ||
      this.pending ||
      this.redis.status !== 'ready'
    ) {
      return;
    }

    const publication = this.writeHeartbeat();
    this.pending = publication;

    try {
      await publication;
    } finally {
      this.pending = undefined;
    }
  }

  private async writeHeartbeat(): Promise<void> {
    try {
      await this.redis.set(
        WORKER_HEARTBEAT_KEY,
        this.instanceId,
        'EX',
        WORKER_HEARTBEAT_TTL_SECONDS,
      );
    } catch (error) {
      this.logger.warn({
        event: 'redis.worker_heartbeat.publish_failed',
        ...startupFailureDiagnostic(error),
      });
    }
  }
}
