import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { withStartupTimeout } from '../common/startup-timeout.js';

const DATABASE_STARTUP_TIMEOUT_MS = 10_000;

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  async onModuleInit() {
    await withStartupTimeout(
      'PostgreSQL connection',
      this.$connect(),
      DATABASE_STARTUP_TIMEOUT_MS,
    );
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
