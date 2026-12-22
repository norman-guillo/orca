// Polls stills of one agent-driven page; frames are cached so a card flipped back shows its last view at once.
import { useEffect, useRef, useState } from 'react'
import {
  BROWSER_AGENT_PREVIEW_MAX_WIDTH,
  type BrowserAgentPreviewCaptureArgs,
  type BrowserAgentPreviewFrame
} from '#shared/browser/automation/browser-agent-preview-contract'

const BUSY_INTERVAL_MS = 700
const IDLE_INTERVAL_MS = 1_800
const HIDDEN_RETRY_MS = 2_500
const MAX_CACHED_FRAMES = 16

const lastFrameByPage = new Map<string, BrowserAgentPreviewFrame>()

function rememberFrame(pageId: string, frame: BrowserAgentPreviewFrame): void {
  lastFrameByPage.delete(pageId)
  lastFrameByPage.set(pageId, frame)
  if (lastFrameByPage.size > MAX_CACHED_FRAMES) {
    const oldest = lastFrameByPage.keys().next().value
    if (oldest !== undefined) {
      lastFrameByPage.delete(oldest)
    }
  }
}

export function forgetBrowserAgentPreviewFrame(pageId: string): void {
  lastFrameByPage.delete(pageId)
}

async function captureStillSafely(
  capture: (args: BrowserAgentPreviewCaptureArgs) => Promise<BrowserAgentPreviewFrame | null>,
  browserPageId: string,
  maxWidth: number
): Promise<BrowserAgentPreviewFrame | null> {
  try {
    return await capture({ browserPageId, maxWidth })
  } catch {
    // A failed still keeps the last one; the next tick tries again.
    return null
  }
}

/** Captures while `live`; a chained timeout, never an interval, so a slow capture never piles up. */
export function useBrowserAgentPreviewFrame(
  pageId: string,
  live: boolean,
  busy: boolean,
  cssWidth: number
): BrowserAgentPreviewFrame | null {
  const [frame, setFrame] = useState<BrowserAgentPreviewFrame | null>(
    () => lastFrameByPage.get(pageId) ?? null
  )
  const busyRef = useRef(busy)
  const wakeRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    const wasBusy = busyRef.current
    busyRef.current = busy
    if (!wasBusy && busy) {
      wakeRef.current?.()
    }
  }, [busy])

  // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- cleanup sets `cancelled`, removes visibility listener, and clears the one pending tick.
  useEffect(() => {
    setFrame(lastFrameByPage.get(pageId) ?? null)
    const capture = live ? window.api?.browser.captureAgentPreview : undefined
    let cancelled = false
    let inFlight = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const maxWidth = Math.min(
      BROWSER_AGENT_PREVIEW_MAX_WIDTH,
      Math.round(cssWidth * (window.devicePixelRatio || 1))
    )

    const clearPending = (): void => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
    }

    const tick = async (): Promise<void> => {
      clearPending()
      if (cancelled || inFlight || !capture) {
        return
      }
      let delay = HIDDEN_RETRY_MS
      if (document.visibilityState !== 'hidden') {
        inFlight = true
        const next = await captureStillSafely(capture, pageId, maxWidth)
        inFlight = false
        if (!cancelled && next) {
          rememberFrame(pageId, next)
          setFrame(next)
        }
        delay = busyRef.current ? BUSY_INTERVAL_MS : IDLE_INTERVAL_MS
      }
      if (!cancelled) {
        timer = setTimeout(() => void tick(), delay)
      }
    }

    const wake = (): void => {
      if (!cancelled && !inFlight && capture && document.visibilityState !== 'hidden') {
        void tick()
      }
    }
    const onVisibilityChange = (): void => {
      if (document.visibilityState !== 'hidden') {
        wake()
      }
    }

    wakeRef.current = wake
    if (capture) {
      document.addEventListener('visibilitychange', onVisibilityChange)
      void tick()
    }

    return () => {
      cancelled = true
      if (wakeRef.current === wake) {
        wakeRef.current = null
      }
      document.removeEventListener('visibilitychange', onVisibilityChange)
      clearPending()
    }
  }, [pageId, live, cssWidth])

  return frame
}
