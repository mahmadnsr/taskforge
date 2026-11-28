import {
  registerDecorator,
  type ValidationArguments,
  type ValidationOptions,
} from 'class-validator';
import { ParseUUIDPipe } from '@nestjs/common';

export const CURSOR_MAX_LENGTH = 512;
// Offset pagination requires the database to scan skipped rows. Ten thousand
// preserves the frontend's sequential 10-item paging while bounding worst-case
// work to a commonly used maximum result window.
export const PAGINATION_OFFSET_MAX = 10_000;
export const UUID_ARGUMENT_PIPE = new ParseUUIDPipe();

export function containsUnsupportedControlCharacters(
  value: string,
  allowMultiline = false,
): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0)!;
    const isControl = codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f);
    if (isControl) {
      if (allowMultiline && (codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0d)) continue;
      return true;
    }
    const isUnsafeFormatControl =
      codePoint === 0x061c ||
      codePoint === 0x200b ||
      codePoint === 0x200e ||
      codePoint === 0x200f ||
      (codePoint >= 0x202a && codePoint <= 0x202e) ||
      (codePoint >= 0x2066 && codePoint <= 0x2069) ||
      codePoint === 0xfeff;
    if (isUnsafeFormatControl) return true;
  }
  return false;
}

export function unicodeCodePointLength(value: string): number {
  let length = 0;
  for (const _character of value) {
    length++;
  }
  return length;
}

export function IsNotBlank(options?: ValidationOptions): PropertyDecorator {
  return (target, propertyKey) => {
    registerDecorator({
      name: 'isNotBlank',
      target: target.constructor,
      propertyName: String(propertyKey),
      options,
      validator: {
        validate(value: unknown) {
          return typeof value === 'string' && /\S/u.test(value);
        },
        defaultMessage(args: ValidationArguments) {
          return `${args.property} must not be blank`;
        },
      },
    });
  };
}

export function HasNoControlCharacters(
  allowMultiline = false,
  options?: ValidationOptions,
): PropertyDecorator {
  return (target, propertyKey) => {
    registerDecorator({
      name: 'hasNoControlCharacters',
      target: target.constructor,
      propertyName: String(propertyKey),
      constraints: [allowMultiline],
      options,
      validator: {
        validate(value: unknown) {
          if (typeof value !== 'string') return false;
          return !containsUnsupportedControlCharacters(value, allowMultiline);
        },
        defaultMessage(args: ValidationArguments) {
          return `${args.property} contains unsupported control characters`;
        },
      },
    });
  };
}

export function IsUtf8ByteLength(
  min: number,
  max: number,
  options?: ValidationOptions,
): PropertyDecorator {
  return (target, propertyKey) => {
    registerDecorator({
      name: 'isUtf8ByteLength',
      target: target.constructor,
      propertyName: String(propertyKey),
      constraints: [min, max],
      options,
      validator: {
        validate(value: unknown) {
          if (typeof value !== 'string') return false;
          const bytes = Buffer.byteLength(value, 'utf8');
          return bytes >= min && bytes <= max;
        },
        defaultMessage(args: ValidationArguments) {
          const [minimum, maximum] = args.constraints as [number, number];
          return `${args.property} must be between ${minimum} and ${maximum} UTF-8 bytes`;
        },
      },
    });
  };
}
