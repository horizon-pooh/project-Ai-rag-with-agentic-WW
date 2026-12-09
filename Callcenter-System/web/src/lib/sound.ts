// Alert sounds made with the Web Audio API (no audio files).
// Browsers keep an AudioContext suspended until the first click/key press on the page,
// so main.tsx calls unlockAudio() on every pointerdown/keydown.

let ctx: AudioContext | null = null
const stateListeners = new Set<() => void>()

function context(): AudioContext | null {
  if (ctx) return ctx
  if (typeof window.AudioContext !== 'function') return null
  ctx = new AudioContext()
  ctx.onstatechange = () => stateListeners.forEach((fn) => fn())
  return ctx
}

export function unlockAudio(): void {
  const c = context()
  if (c && c.state === 'suspended') void c.resume()
}

export function audioReady(): boolean {
  const c = context()
  return c !== null && c.state === 'running'
}

export function onAudioStateChange(fn: () => void): () => void {
  stateListeners.add(fn)
  return () => {
    stateListeners.delete(fn)
  }
}

function tone(c: AudioContext, freq: number, start: number, dur: number, type: OscillatorType, peak: number): void {
  const osc = c.createOscillator()
  const gain = c.createGain()
  osc.type = type
  osc.frequency.value = freq
  gain.gain.setValueAtTime(0.0001, start)
  gain.gain.exponentialRampToValueAtTime(peak, start + 0.02)
  gain.gain.exponentialRampToValueAtTime(0.0001, start + dur)
  osc.connect(gain).connect(c.destination)
  osc.start(start)
  osc.stop(start + dur + 0.05)
}

/** New ticket: two soft rising notes. */
export function playChime(): void {
  const c = context()
  if (!c || c.state !== 'running') return
  const t = c.currentTime
  tone(c, 660, t, 0.25, 'sine', 0.25)
  tone(c, 880, t + 0.2, 0.35, 'sine', 0.25)
}

/** Overdue ticket nobody has claimed: three sharp beeps. */
export function playAlarm(): void {
  const c = context()
  if (!c || c.state !== 'running') return
  const t = c.currentTime
  for (let i = 0; i < 3; i++) tone(c, 988, t + i * 0.3, 0.18, 'square', 0.15)
}
