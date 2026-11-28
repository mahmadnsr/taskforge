import { describe, expect, it } from 'vitest'
import {
  validateFullName,
  validateLoginPassword,
  validateOptionalText,
  validateOrganizationName,
  validatePassword,
  validateRequiredText,
} from './validation'

describe('frontend input validation', () => {
  it('accepts Unicode full names and applies the 60-character boundary', () => {
    expect(validateFullName('Élodie Ångström').valid).toBe(true)
    expect(validateFullName('界'.repeat(60)).valid).toBe(true)
    expect(validateFullName('界'.repeat(61)).valid).toBe(false)
    expect(validateFullName('Ada-Lovelace').valid).toBe(false)
    expect(validateFullName('   ').valid).toBe(false)
  })

  it('measures password maxima in UTF-8 bytes without trimming', () => {
    expect(validatePassword('a'.repeat(72)).valid).toBe(true)
    expect(validatePassword('é'.repeat(36)).valid).toBe(true)
    expect(validatePassword('é'.repeat(37)).valid).toBe(false)
    expect(validatePassword(' short7 ').valid).toBe(true)
    expect(validateLoginPassword('x').valid).toBe(true)
    expect(validateLoginPassword('').valid).toBe(false)
  })

  it('preserves punctuation and multiline technical text but rejects controls', () => {
    expect(validateOrganizationName('R&D / Platform (EU)').valid).toBe(true)
    expect(validateRequiredText('Title\nline', 'Title', 200).valid).toBe(false)
    expect(validateRequiredText('Comment\n`code` ✓', 'Comment', 5000, true).valid).toBe(true)
    expect(validateOptionalText('Line one\nLine two', 'Description', 1000).valid).toBe(true)
    expect(validateOptionalText('bad\u0000value', 'Description', 1000).valid).toBe(false)
  })
})
