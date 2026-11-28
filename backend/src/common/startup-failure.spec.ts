import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { describe, expect, it, vi } from 'vitest';
import {
  startupFailureDiagnostic,
  terminateAfterStartupFailure,
} from './startup-failure.js';

describe('startup failure handling', () => {
  it('uses allowlisted diagnostics without exposing arbitrary error messages', () => {
    expect(
      startupFailureDiagnostic({
        name: 'Error',
        code: 'NOT_ALLOWLISTED',
        message: 'rediss://default:secret@private.example:6379',
      }),
    ).toEqual({ failure_category: 'startup_failure' });

    expect(startupFailureDiagnostic({ code: 'ECONNREFUSED' })).toEqual({
      failure_category: 'dependency_unavailable',
      error_code: 'ECONNREFUSED',
    });

    expect(
      startupFailureDiagnostic({
        name: 'PrismaClientInitializationError',
        errorCode: 'P1001',
        message: 'arbitrary provider detail',
      }),
    ).toEqual({
      failure_category: 'dependency_unavailable',
      error_code: 'P1001',
    });
  });

  it('attempts bounded cleanup before requesting process termination', async () => {
    vi.useFakeTimers();
    const logger = { fatal: vi.fn(), warn: vi.fn(), log: vi.fn() };
    const exit = vi.fn();

    try {
      const termination = terminateAfterStartupFailure({
        app: { close: () => new Promise(() => undefined) },
        error: new Error('must not be logged'),
        logger,
        exit,
        cleanupTimeoutMs: 250,
      });

      await vi.advanceTimersByTimeAsync(250);
      await termination;

      expect(logger.fatal).toHaveBeenCalledWith({
        event: 'api.startup.failed',
        message: 'Application failed to start',
        failure_category: 'startup_failure',
      });
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'api.startup.cleanup.timed_out',
          timeout_ms: 250,
        }),
      );
      expect(exit).toHaveBeenCalledWith(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it(
    'terminates an actual process despite active handles and hanging cleanup',
    async () => {
      const script = `
        import { terminateAfterStartupFailure } from './src/common/startup-failure.ts';
        setInterval(() => {}, 1000);
        const logger = {
          fatal() { process.stdout.write('fatal-handler-ran\\n'); },
          warn() { process.stdout.write('cleanup-timed-out\\n'); },
          log() {},
        };
        await terminateAfterStartupFailure({
          app: { close: () => new Promise(() => {}) },
          error: new Error('forced failure'),
          logger,
          cleanupTimeoutMs: 100,
        });
      `;
      const startedAt = performance.now();
      const child = spawn(
        process.execPath,
        ['--experimental-strip-types', '--input-type=module', '--eval', script],
        { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let output = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        output += chunk;
      });

      const [code, signal] = (await once(child, 'exit')) as [
        number | null,
        NodeJS.Signals | null,
      ];

      expect(signal).toBeNull();
      expect(code).toBe(1);
      expect(output).toContain('fatal-handler-ran');
      expect(output).toContain('cleanup-timed-out');
      expect(performance.now() - startedAt).toBeLessThan(2_000);
    },
    5_000,
  );
});
