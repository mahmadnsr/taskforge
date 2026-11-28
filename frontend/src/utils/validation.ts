const EMAIL_MAX_LENGTH = 254
function containsUnsupportedControlCharacters(value: string, allowMultiline = false): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0)!
    const isControl = codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f)
    if (isControl) {
      if (allowMultiline && (codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0d)) continue
      return true
    }
    const isUnsafeFormatControl =
      codePoint === 0x061c ||
      codePoint === 0x200b ||
      codePoint === 0x200e ||
      codePoint === 0x200f ||
      (codePoint >= 0x202a && codePoint <= 0x202e) ||
      (codePoint >= 0x2066 && codePoint <= 0x2069) ||
      codePoint === 0xfeff
    if (isUnsafeFormatControl) return true
  }
  return false
}

export type ValidationResult = {
  valid: boolean
  message: string
}

function result(message = ''): ValidationResult {
  return {
    valid: message.length === 0,
    message,
  }
}


export function validateFullName(value: string): ValidationResult {
  const name = value.trim()
  const length = [...name].length
  if (!name) return result('Full name is required.')
  if (length > 60) return result('Full name must be 60 characters or fewer.')
  if (!/^[\p{L}\p{M}]+(?:[ ]+[\p{L}\p{M}]+)*$/u.test(name))
    return result('Use letters and ordinary spaces only.')
  return result()
}

export function validateEmail(value: string): ValidationResult {
  const email = value.trim()

  if (!email) {
    return result('Email address is required.')
  }

  if (email.length > EMAIL_MAX_LENGTH) {
    return result('Email address must be 254 characters or fewer.')
  }

  if (containsUnsupportedControlCharacters(email)) {
    return result('Email address contains unsupported control characters.')
  }

  // Basic format check; the backend IsEmail validator remains authoritative.
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return result('Enter a valid email address, for example name@company.com.')
  }

  return result()
}


export function validateOrganizationName(value: string): ValidationResult {
  const name = value.trim()
  const length = [...name].length
  if (!name) return result('Organization name is required.')
  if (length > 100)
    return result('Organization name must be 100 characters or fewer.')
  if (containsUnsupportedControlCharacters(name))
    return result('Organization name contains unsupported control characters.')
  return result()
}


export function validatePassword(value: string): ValidationResult {
  if ([...value].length < 8) return result('Password must be at least 8 characters.')
  if (new TextEncoder().encode(value).length > 72)
    return result('Password must be 72 UTF-8 bytes or fewer.')
  if (containsUnsupportedControlCharacters(value))
    return result('Password contains unsupported control characters.')
  return result()
}

export function validateLoginPassword(value: string): ValidationResult {
  if (!value) return result('Password is required.')
  if ([...value].length > 72)
    return result('Password must be 72 characters or fewer.')
  return result()
}

export function validateInvitationToken(
  value: string,
): ValidationResult {
  const token = value.trim()

  if (!token) {
    return result('Invitation token is required.')
  }

  if (token.length > 128) {
    return result('Invitation token must be 128 characters or fewer.')
  }

  if (containsUnsupportedControlCharacters(token)) {
    return result('Invitation token contains unsupported control characters.')
  }

  return result()
}

export function validateRequiredText(
  value: string,
  label: string,
  maxLength: number,
  allowMultiline = false,
): ValidationResult {
  const text = value.trim()

  if (!text) {
    return result(`${label} is required.`)
  }

  if ([...text].length > maxLength) {
    return result(`${label} must be ${maxLength} characters or fewer.`)
  }

  if (containsUnsupportedControlCharacters(text, allowMultiline)) {
    return result(`${label} contains unsupported control characters.`)
  }

  return result()
}

export function validateOptionalText(
  value: string,
  label: string,
  maxLength: number,
): ValidationResult {
  if (value && [...value.trim()].length > maxLength) {
    return result(`${label} must be ${maxLength} characters or fewer.`)
  }

  if (containsUnsupportedControlCharacters(value, true)) {
    return result(`${label} contains unsupported control characters.`)
  }

  return result()
}
