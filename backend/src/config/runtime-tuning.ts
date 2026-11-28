function integerSetting(
  name: string,
  defaultValue: number,
  minimum: number,
  maximum: number,
): number {
  const raw = process.env[name];
  if (raw === undefined) return defaultValue;

  const value = Number(raw);
  return Number.isInteger(value) && value >= minimum && value <= maximum
    ? value
    : defaultValue;
}

function isCombined(): boolean {
  return process.env.TASKFORGE_COMBINED === 'true';
}

export const runtimeTuning = {
  get databaseConnectionLimit() {
    return integerSetting(
      'DATABASE_CONNECTION_LIMIT',
      isCombined() ? 1 : 0,
      1,
      10,
    );
  },
  get databasePoolTimeoutSeconds() {
    return integerSetting(
      'DATABASE_POOL_TIMEOUT_SECONDS',
      isCombined() ? 10 : 0,
      1,
      60,
    );
  },
  get workerConcurrency() {
    return integerSetting('WORKER_CONCURRENCY', 1, 1, 4);
  },
  get workerDrainDelaySeconds() {
    return integerSetting(
      'WORKER_DRAIN_DELAY_SECONDS',
      isCombined() ? 180 : 5,
      1,
      180,
    );
  },
  get workerStalledIntervalMs() {
    return isCombined() ? 60_000 : 30_000;
  },
  get outboxPollIntervalMs() {
    return integerSetting(
      'OUTBOX_POLL_INTERVAL_MS',
      isCombined() ? 15_000 : 1_000,
      1_000,
      60_000,
    );
  },
  get reminderScanIntervalMs() {
    return integerSetting(
      'REMINDER_SCAN_INTERVAL_MS',
      5 * 60_000,
      60_000,
      60 * 60_000,
    );
  },
};

export function withDatabasePoolLimits(databaseUrl: string): string {
  const connectionLimit = runtimeTuning.databaseConnectionLimit;
  const poolTimeout = runtimeTuning.databasePoolTimeoutSeconds;

  if (!connectionLimit && !poolTimeout) return databaseUrl;

  try {
    const url = new URL(databaseUrl);

    if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
      return databaseUrl;
    }

    if (connectionLimit && !url.searchParams.has('connection_limit')) {
      url.searchParams.set('connection_limit', String(connectionLimit));
    }

    if (poolTimeout && !url.searchParams.has('pool_timeout')) {
      url.searchParams.set('pool_timeout', String(poolTimeout));
    }

    return url.toString();
  } catch {
    return databaseUrl;
  }
}
