import { describe, expect, it } from 'vitest'
import { getApiBaseURL } from '../services/api'
import { getGeminiBaseURL } from '../services/geminiApi'

describe('API base URL configuration', () => {
  it('uses same-origin /api/v1 for REST requests when VITE_API_URL is missing outside localhost', () => {
    expect(getApiBaseURL({ configuredURL: undefined, hostname: 'staging-study-tracker.vercel.app' }))
      .toBe('/api/v1')
    expect(getApiBaseURL({ configuredURL: '', hostname: 'staging-study-tracker.vercel.app' }))
      .toBe('/api/v1')
    expect(getApiBaseURL({ configuredURL: '   ', hostname: 'preview-123.vercel.app' }))
      .toBe('/api/v1')
  })

  it('uses same-origin /api for Gemini requests when VITE_API_URL is missing outside localhost', () => {
    expect(getGeminiBaseURL({ configuredURL: undefined, hostname: 'staging-study-tracker.vercel.app' }))
      .toBe('/api')
    expect(getGeminiBaseURL({ configuredURL: '', hostname: 'staging-study-tracker.vercel.app' }))
      .toBe('/api')
    expect(getGeminiBaseURL({ configuredURL: '   ', hostname: 'preview-123.vercel.app' }))
      .toBe('/api')
  })

  it('never falls back to the production domain when VITE_API_URL is missing', () => {
    const restUrl = getApiBaseURL({ configuredURL: undefined, hostname: 'any-non-prod.example.com' })
    const geminiUrl = getGeminiBaseURL({ configuredURL: undefined, hostname: 'any-non-prod.example.com' })

    expect(restUrl).not.toContain('ai-powered-study-tracker.vercel.app')
    expect(geminiUrl).not.toContain('ai-powered-study-tracker.vercel.app')
    expect(restUrl).toBe('/api/v1')
    expect(geminiUrl).toBe('/api')
  })

  it('keeps localhost and 127.0.0.1 development defaults when VITE_API_URL is missing', () => {
    expect(getApiBaseURL({ configuredURL: undefined, hostname: 'localhost' }))
      .toBe('http://localhost:5000/api/v1')
    expect(getApiBaseURL({ configuredURL: '', hostname: '127.0.0.1' }))
      .toBe('http://localhost:5000/api/v1')
    expect(getGeminiBaseURL({ configuredURL: undefined, hostname: 'localhost' }))
      .toBe('http://localhost:5000/api')
    expect(getGeminiBaseURL({ configuredURL: '', hostname: '127.0.0.1' }))
      .toBe('http://localhost:5000/api')
  })

  it('respects explicit VITE_API_URL and strips trailing slashes without duplicating segments', () => {
    expect(getApiBaseURL({
      configuredURL: 'https://staging-study-tracker.vercel.app/api/v1',
      hostname: 'staging-study-tracker.vercel.app',
    })).toBe('https://staging-study-tracker.vercel.app/api/v1')

    expect(getApiBaseURL({
      configuredURL: 'https://staging-study-tracker.vercel.app/api/v1/',
      hostname: 'staging-study-tracker.vercel.app',
    })).toBe('https://staging-study-tracker.vercel.app/api/v1')

    expect(getGeminiBaseURL({
      configuredURL: 'https://staging-study-tracker.vercel.app/api/v1',
      hostname: 'staging-study-tracker.vercel.app',
    })).toBe('https://staging-study-tracker.vercel.app/api')

    expect(getGeminiBaseURL({
      configuredURL: 'https://staging-study-tracker.vercel.app/api/v1/',
      hostname: 'staging-study-tracker.vercel.app',
    })).toBe('https://staging-study-tracker.vercel.app/api')

    expect(getGeminiBaseURL({
      configuredURL: 'https://v1.staging.example.com/api/v1',
      hostname: 'v1.staging.example.com',
    })).toBe('https://v1.staging.example.com/api')

    expect(getGeminiBaseURL({
      configuredURL: 'https://staging-study-tracker.vercel.app/api',
      hostname: 'staging-study-tracker.vercel.app',
    })).toBe('https://staging-study-tracker.vercel.app/api')
  })

  it('produces clean REST and Gemini endpoint paths without duplicate /api or /v1 segments', () => {
    const restBase = getApiBaseURL({ configuredURL: undefined, hostname: 'staging-study-tracker.vercel.app' })
    const geminiBase = getGeminiBaseURL({ configuredURL: undefined, hostname: 'staging-study-tracker.vercel.app' })

    expect(`${restBase}/auth/refresh`).toBe('/api/v1/auth/refresh')
    expect(`${restBase}/sessions`).toBe('/api/v1/sessions')
    expect(`${geminiBase}/ai/analyze`).toBe('/api/ai/analyze')
    expect(`${geminiBase}/ai/chat`).toBe('/api/ai/chat')
  })
})
