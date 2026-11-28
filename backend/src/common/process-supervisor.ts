import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

type ChildRole = 'api' | 'worker';
type SpawnChild = (role: ChildRole, entrypoint: string) => ChildProcess;

const SHUTDOWN_TIMEOUT_MS = 10_000;

function writeLog(
  severity: 'info' | 'error' | 'warn',
  event: string,
  fields: Record<string, unknown> = {},
): void {
  const line = `${JSON.stringify({
    timestamp: new Date().toISOString(),
    severity,
    process: 'supervisor',
    component: 'TaskForgeSupervisor',
    event,
    ...fields,
  })}\n`;
  (severity === 'info' ? process.stdout : process.stderr).write(line);
}

export function startCombinedSupervisor(options: {
  spawnChild?: SpawnChild;
  exit?: (code: number) => void;
  shutdownTimeoutMs?: number;
  installSignalHandlers?: boolean;
} = {}): { shutdown(signal?: string): void } {
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const shutdownTimeoutMs =
    options.shutdownTimeoutMs ?? SHUTDOWN_TIMEOUT_MS;
  const children = new Map<ChildRole, ChildProcess>();
  const exited = new Set<ChildRole>();
  let stopping = false;
  let finished = false;
  let finalExitCode = 0;
  let shutdownTimer: ReturnType<typeof setTimeout> | undefined;

  const spawnChild: SpawnChild =
    options.spawnChild ??
    ((_role, entrypoint) =>
      spawn(process.execPath, [entrypoint], {
        env: {
          ...process.env,
          TASKFORGE_COMBINED: 'true',
          DATABASE_CONNECTION_LIMIT:
            process.env.DATABASE_CONNECTION_LIMIT ?? '1',
        },
        stdio: 'inherit',
      }));

  const finishIfStopped = () => {
    if (finished || !stopping || exited.size !== children.size) return;
    finished = true;
    if (shutdownTimer) clearTimeout(shutdownTimer);
    writeLog('info', 'supervisor.shutdown.completed', {
      exit_code: finalExitCode,
    });
    exit(finalExitCode);
  };

  const shutdown = (signal = 'internal', exitCode = 0) => {
    if (finished) return;
    if (stopping) {
      if (exitCode !== 0 && finalExitCode === 0) finalExitCode = exitCode;
      return;
    }
    stopping = true;
    finalExitCode = exitCode;
    writeLog('info', 'supervisor.shutdown.started', { signal, exit_code: exitCode });

    for (const [role, child] of children) {
      if (!exited.has(role)) child.kill('SIGTERM');
    }

    shutdownTimer = setTimeout(() => {
      if (finished) return;
      finished = true;
      for (const [role, child] of children) {
        if (!exited.has(role)) child.kill('SIGKILL');
      }
      writeLog('warn', 'supervisor.shutdown.timed_out', {
        timeout_ms: shutdownTimeoutMs,
      });
      exit(finalExitCode === 0 ? 1 : finalExitCode);
    }, shutdownTimeoutMs);

    finishIfStopped();
  };

  const entries: Array<[ChildRole, string]> = [
    ['api', fileURLToPath(new URL('../main.js', import.meta.url))],
    ['worker', fileURLToPath(new URL('../worker.js', import.meta.url))],
  ];

  try {
    for (const [role, entrypoint] of entries) {
      const child = spawnChild(role, entrypoint);
      children.set(role, child);
      child.on('error', () => {
        if (child.pid === undefined) exited.add(role);
        writeLog('error', 'supervisor.child.error', { child: role });
        shutdown(`${role}:error`, 1);
        finishIfStopped();
      });
      child.once('exit', (code, signal) => {
        exited.add(role);
        const expectedExit =
          stopping &&
          (code === 0 ||
            (code === null && signal === 'SIGTERM'));

        if (stopping && !expectedExit && finalExitCode === 0) {
          finalExitCode = code && code > 0 ? code : 1;
        }

        writeLog(expectedExit ? 'info' : 'error', 'supervisor.child.exited', {
          child: role,
          exit_code: code,
          signal,
        });
        if (!stopping) shutdown(`${role}:exit`, code && code > 0 ? code : 1);
        finishIfStopped();
      });
    }
  } catch {
    shutdown('spawn:error', 1);
  }

  if (!stopping && options.installSignalHandlers !== false) {
    process.once('SIGINT', () => shutdown('SIGINT', 0));
    process.once('SIGTERM', () => shutdown('SIGTERM', 0));
  }

  if (!stopping) {
    writeLog('info', 'supervisor.started', { children: [...children.keys()] });
  }

  return { shutdown: (signal?: string) => shutdown(signal, 0) };
}
