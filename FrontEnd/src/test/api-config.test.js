import { describe, expect, it } from 'vitest'
import { getApiBaseURL } from '../services/api'

describe('production API configuration', () => {
  it('uses the intended same-origin backend fallback outside local development', () => {
    expect(getApiBaseURL({ hostname: 'ai-powered-study-tracker.vercel.app' }))
      .toBe('https://ai-powered-study-tracker.vercel.app/api/v1')
  })

  it('honors an explicitly configured backend API URL', () => {
    expect(getApiBaseURL({
      configuredURL: 'https://backend-study-tracker.vercel.app/api/v1',
      hostname: 'ai-powered-study-tracker.vercel.app',
    })).toBe('https://backend-study-tracker.vercel.app/api/v1')
  })
})
