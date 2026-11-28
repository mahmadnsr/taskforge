import { describe, expect, it, vi } from 'vitest';
import { StartupTimeoutError, withStartupTimeout } from './startup-timeout.js';

describe('withStartupTimeout', () => {
  it('returns an operation result before the deadline', async () => {
    await expect(
      withStartupTimeout('test operation', Promise.resolve('ready'), 100),
    ).resolves.toBe('ready');
  });

  it('rejects a startup operation that never settles', async () => {
    vi.useFakeTimers();

    try {
      const result = withStartupTimeout(
        'test dependency',
        new Promise<never>(() => undefined),
        5_000,
      );
      const assertion = expect(result).rejects.toEqual(
        new StartupTimeoutError('test dependency', 5_000),
      );

      await vi.advanceTimersByTimeAsync(5_000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('observes a late rejection after the timeout', async () => {
    let rejectOperation: ((error: Error) => void) | undefined;
    const operation = new Promise<never>((_resolve, reject) => {
      rejectOperation = reject;
    });
    const unhandledRejection = vi.fn();
    process.on('unhandledRejection', unhandledRejection);

    try {
      await expect(
        withStartupTimeout('late rejection', operation, 1),
      ).rejects.toThrow('late rejection did not complete within 1ms');

      rejectOperation?.(new Error('connection failed after deadline'));
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(unhandledRejection).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandledRejection);
    }
  });
});
