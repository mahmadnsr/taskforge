import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { startCombinedSupervisor } from './process-supervisor.js';

class FakeChild extends EventEmitter {
  readonly kill = vi.fn();
}

describe('combined process supervisor', () => {
  it('terminates the sibling and exits nonzero when one child fails', () => {
    const api = new FakeChild();
    const worker = new FakeChild();
    const exit = vi.fn();
    const children = [api, worker];

    startCombinedSupervisor({
      spawnChild: () => children.shift() as unknown as ChildProcess,
      exit,
      installSignalHandlers: false,
    });

    worker.emit('exit', 2, null);
    expect(api.kill).toHaveBeenCalledWith('SIGTERM');
    api.emit('exit', 0, 'SIGTERM');
    expect(exit).toHaveBeenCalledWith(2);
  });

  it('force kills children when graceful shutdown exceeds its bound', async () => {
    vi.useFakeTimers();
    const api = new FakeChild();
    const worker = new FakeChild();
    const exit = vi.fn();
    const children = [api, worker];

    try {
      const supervisor = startCombinedSupervisor({
        spawnChild: () => children.shift() as unknown as ChildProcess,
        exit,
        shutdownTimeoutMs: 100,
        installSignalHandlers: false,
      });

      supervisor.shutdown('SIGTERM');
      expect(api.kill).toHaveBeenCalledWith('SIGTERM');
      expect(worker.kill).toHaveBeenCalledWith('SIGTERM');

      await vi.advanceTimersByTimeAsync(100);
      expect(api.kill).toHaveBeenCalledWith('SIGKILL');
      expect(worker.kill).toHaveBeenCalledWith('SIGKILL');
      expect(exit).toHaveBeenCalledWith(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('supervisor startup failure handling', () => {
  it('exits exactly once when spawning fails immediately', () => {
    const exit = vi.fn();

    startCombinedSupervisor({
      spawnChild: () => {
        throw new Error('Spawn failed');
      },
      exit,
      installSignalHandlers: false,
    });

    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('shuts down the API when worker spawning fails', () => {
    const api = new FakeChild();
    const exit = vi.fn();

    startCombinedSupervisor({
      spawnChild: (role) => {
        if (role === 'worker') {
          throw new Error('Worker spawn failed');
        }
        return api as unknown as ChildProcess;
      },
      exit,
      installSignalHandlers: false,
    });

    expect(api.kill).toHaveBeenCalledWith('SIGTERM');

    api.emit('exit', 0, null);

    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('handles a child spawn error without waiting for a missing exit event', () => {
    const api = new FakeChild();
    const worker = new FakeChild();
    const exit = vi.fn();

    startCombinedSupervisor({
      spawnChild: (role) =>
        (role === 'api' ? api : worker) as unknown as ChildProcess,
      exit,
      installSignalHandlers: false,
    });

    worker.emit('error', new Error('Spawn failed'));

    expect(api.kill).toHaveBeenCalledWith('SIGTERM');

    api.emit('exit', 0, null);

    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });
});

describe('supervisor graceful shutdown exit handling', () => {
  it('accepts expected SIGTERM and successful child shutdown', () => {
    const api = new FakeChild();
    const worker = new FakeChild();
    const exit = vi.fn();
    const children = [api, worker];

    const supervisor = startCombinedSupervisor({
      spawnChild: () => children.shift() as unknown as ChildProcess,
      exit,
      installSignalHandlers: false,
    });

    supervisor.shutdown('SIGTERM');

    api.emit('exit', null, 'SIGTERM');
    worker.emit('exit', 0, null);

    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('preserves unexpected child failure during shutdown', () => {
    const api = new FakeChild();
    const worker = new FakeChild();
    const exit = vi.fn();
    const children = [api, worker];

    const supervisor = startCombinedSupervisor({
      spawnChild: () => children.shift() as unknown as ChildProcess,
      exit,
      installSignalHandlers: false,
    });

    supervisor.shutdown('SIGTERM');

    worker.emit('exit', 2, null);
    api.emit('exit', null, 'SIGTERM');

    expect(exit).toHaveBeenCalledExactlyOnceWith(2);
  });
});
