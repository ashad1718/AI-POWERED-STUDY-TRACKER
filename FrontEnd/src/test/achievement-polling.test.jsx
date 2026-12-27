import React from 'react'
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getMe: vi.fn(),
  refreshAccessToken: vi.fn(),
  getAchievements: vi.fn(),
}))

vi.mock('../services/api', () => ({
  authAPI: {
    getMe: mocks.getMe,
    login: vi.fn(),
    register: vi.fn(),
    logout: vi.fn(),
  },
  achievementAPI: {
    getAll: mocks.getAchievements,
  },
  refreshAccessToken: mocks.refreshAccessToken,
}))

vi.mock('gsap', () => ({
  default: {
    registerPlugin: vi.fn(),
    ticker: { add: vi.fn(), remove: vi.fn(), lagSmoothing: vi.fn() },
  },
}))

vi.mock('gsap/ScrollTrigger', () => ({
  ScrollTrigger: { update: vi.fn() },
}))

vi.mock('lenis', () => ({
  default: class Lenis {
    on() {}
    raf() {}
    destroy() {}
  },
}))

vi.mock('../components/BlobBackground', () => ({ default: () => null }))
vi.mock('../components/Navbar', () => ({ default: () => null }))
vi.mock('../components/Footer', () => ({ default: () => null }))
vi.mock('../pages/LandingPage.jsx', () => ({ default: () => <div>Landing</div> }))
vi.mock('../pages/Dashboard.jsx', () => ({ default: () => <div>Dashboard</div> }))

import App, { ACHIEVEMENT_POLL_INTERVAL_MS } from '../App'

describe('achievement polling', () => {
  beforeEach(() => {
    vi.stubGlobal('React', React)
    vi.useFakeTimers()
    localStorage.clear()
    mocks.getMe.mockReset()
    mocks.refreshAccessToken.mockReset()
    mocks.getAchievements.mockReset()
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    })
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('uses a 60-second polling interval and does not poll when logged out', async () => {
    expect(ACHIEVEMENT_POLL_INTERVAL_MS).toBe(60000)
    mocks.refreshAccessToken.mockResolvedValue(null)

    render(<App />)
    await act(async () => {
      await Promise.resolve()
    })

    expect(mocks.getAchievements).not.toHaveBeenCalled()
    await act(async () => {
      vi.advanceTimersByTime(120000)
      await Promise.resolve()
    })
    expect(mocks.getAchievements).not.toHaveBeenCalled()
  })

  it('polls every 60 seconds while logged in, renders unlocked toasts, and aborts on unmount', async () => {
    localStorage.setItem('accessToken', 'fixture-access-token')
    mocks.getMe.mockResolvedValue({ data: { data: { id: 'user-1', name: 'Student' } } })

    const signals = []
    mocks.getAchievements
      .mockImplementationOnce(({ signal }) => {
        signals.push(signal)
        return Promise.resolve({
          data: {
            success: true,
            data: {
              newlyUnlocked: [
                { name: 'First Step', desc: 'Logged first session', level: 'bronze' },
                { name: 'Streak Starter', desc: 'Studied 3 days', level: 'silver' },
              ],
            },
          },
        })
      })
      .mockImplementation(({ signal }) => {
        signals.push(signal)
        return new Promise(() => {})
      })

    const { unmount } = render(<App />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mocks.getAchievements).toHaveBeenCalledTimes(1)
    expect(screen.getByText('First Step: Logged first session')).toBeTruthy()
    expect(screen.getByText('Streak Starter: Studied 3 days')).toBeTruthy()

    // No extra poll at the old 12s interval
    await act(async () => {
      vi.advanceTimersByTime(12000)
      await Promise.resolve()
    })
    expect(mocks.getAchievements).toHaveBeenCalledTimes(1)

    // Next poll fires at 60s
    await act(async () => {
      vi.advanceTimersByTime(48000)
      await Promise.resolve()
    })
    expect(mocks.getAchievements).toHaveBeenCalledTimes(2)
    expect(signals[1].aborted).toBe(false)

    // Unmount aborts the in-flight polling request and stops future polls
    unmount()
    expect(signals[1].aborted).toBe(true)
  })

  it('skips polling while the tab is hidden and polls when visible again', async () => {
    let visibility = 'hidden'
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    })

    localStorage.setItem('accessToken', 'fixture-access-token')
    mocks.getMe.mockResolvedValue({ data: { data: { id: 'user-1', name: 'Student' } } })
    mocks.getAchievements.mockResolvedValue({ data: { success: true, data: { newlyUnlocked: [] } } })

    render(<App />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mocks.getAchievements).not.toHaveBeenCalled()

    await act(async () => {
      vi.advanceTimersByTime(60000)
      await Promise.resolve()
    })
    expect(mocks.getAchievements).not.toHaveBeenCalled()

    visibility = 'visible'
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
    })
    expect(mocks.getAchievements).toHaveBeenCalledTimes(1)
  })
})
