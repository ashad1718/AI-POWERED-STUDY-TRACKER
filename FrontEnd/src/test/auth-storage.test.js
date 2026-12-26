import { describe, expect, it } from 'vitest'
import { getUserScopedStorageKey } from '../utils/authStorage'

describe('account-scoped frontend storage', () => {
  it('uses different keys for different authenticated users', () => {
    expect(getUserScopedStorageKey({ id: 'user-1' })).toBe('ai_coach_messages:user-1')
    expect(getUserScopedStorageKey({ id: 'user-2' })).toBe('ai_coach_messages:user-2')
  })

  it('does not create a shared key without an authenticated identity', () => {
    expect(getUserScopedStorageKey(null)).toBeNull()
  })
})
