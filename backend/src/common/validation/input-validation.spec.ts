import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { LoginInput } from '../../auth/dto/login.input.js';
import { RegisterInput } from '../../auth/dto/register.input.js';
import { RegisterWithInvitationInput } from '../../auth/dto/register-with-invitation.input.js';
import { CreateProjectInput } from '../../projects/dto/create-project.input.js';
import { CreateTaskInput } from '../../tasks/dto/create-task.input.js';
import { TaskQueryInput } from '../../tasks/dto/task-query.input.js';
import { NotificationsPaginationInput } from '../../notifications/dto/notifications-pagination.input.js';

const UUID = '11111111-1111-4111-8111-111111111111';

async function invalidProperties<T extends object>(value: T): Promise<string[]> {
  return (await validate(value)).map((error) => error.property);
}

describe('input validation boundaries', () => {
  it.each([RegisterInput, RegisterWithInvitationInput])(
    '%s accepts Unicode names and rejects blank, punctuation, and oversized names',
    async (Input) => {
      const base = {
        name: 'Élodie Ångström',
        email: 'elodie@example.com',
        password: 'safePass8',
        organizationName: 'Research & Development',
        invitationToken: 'a'.repeat(64),
      };
      expect(await invalidProperties(plainToInstance(Input, base))).not.toContain('name');
      for (const name of ['   ', 'Ada-Lovelace', 'a'.repeat(61)]) {
        expect(await invalidProperties(plainToInstance(Input, { ...base, name }))).toContain('name');
      }
    },
  );

  it('enforces registration password characters and the bcrypt-safe UTF-8 byte boundary', async () => {
    const base = {
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      organizationName: 'TaskForge',
    };
    expect(await invalidProperties(plainToInstance(RegisterInput, { ...base, password: 'a'.repeat(72) }))).not.toContain('password');
    expect(await invalidProperties(plainToInstance(RegisterInput, { ...base, password: 'é'.repeat(36) }))).not.toContain('password');
    for (const password of ['short7', 'é'.repeat(37), 'validpass\n']) {
      expect(await invalidProperties(plainToInstance(RegisterInput, { ...base, password }))).toContain('password');
    }
  });

  it('preserves existing login compatibility while enforcing the 72-character limit', async () => {
    const valid = plainToInstance(LoginInput, { email: 'user@example.com', password: 'x' });
    expect(await invalidProperties(valid)).not.toContain('password');
    for (const password of ['é'.repeat(37), 'é'.repeat(72), 'a'.repeat(72)]) {
      expect(await invalidProperties(plainToInstance(LoginInput, {
        email: 'user@example.com',
        password,
      }))).not.toContain('password');
    }

    for (const password of ['', 'a'.repeat(73), 'é'.repeat(73)]) {
      expect(await invalidProperties(plainToInstance(LoginInput, { email: 'user@example.com', password }))).toContain('password');
    }
  });

  it('rejects whitespace-only names and controls while preserving multiline descriptions', async () => {
    const project = plainToInstance(CreateProjectInput, {
      organizationId: UUID,
      name: '   ',
      description: 'First line\nSecond line: `code`; café.',
    });
    expect(await invalidProperties(project)).toContain('name');
    expect(await invalidProperties(project)).not.toContain('description');

    project.name = 'Valid\u0000Name';
    project.description = 'bad\u0000description';
    expect(await invalidProperties(project)).toEqual(expect.arrayContaining(['name', 'description']));
  });

  it('validates nullable fields, dates, search, limits, and the offset ceiling', async () => {
    const task = plainToInstance(CreateTaskInput, {
      organizationId: UUID,
      projectId: UUID,
      title: 'Unicode task ✓',
      description: null,
      dueDate: 'not-a-date',
    });
    expect(await invalidProperties(task)).toContain('dueDate');
    task.dueDate = new Date('2026-12-01T00:00:00.000Z');
    expect(await invalidProperties(task)).not.toContain('description');

    const query = plainToInstance(TaskQueryInput, {
      search: 'x'.repeat(101),
      limit: 101,
      offset: 1_000_001,
    });
    expect(await invalidProperties(query)).toEqual(expect.arrayContaining(['search', 'limit', 'offset']));

    const cursorPage = plainToInstance(NotificationsPaginationInput, {
      organizationId: UUID,
      first: 0,
      after: 'a'.repeat(513),
    });
    expect(await invalidProperties(cursorPage)).toEqual(expect.arrayContaining(['first', 'after']));
  });
});
