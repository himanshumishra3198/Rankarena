// Tiny Web Audio helper — synthesizes beeps, no audio files needed.
let ctx: AudioContext | null = null

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null
  if (!ctx) {
    const AC = window.AudioContext || (window as any).webkitAudioContext
    if (!AC) return null
    ctx = new AC()
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {})
  return ctx
}

// Call on a user gesture so browsers allow audio later.
export function unlockAudio() { getCtx() }

function tone(freq: number, duration: number, type: OscillatorType = 'sine', gain = 0.18) {
  const c = getCtx()
  if (!c) return
  const osc = c.createOscillator()
  const g = c.createGain()
  osc.type = type
  osc.frequency.value = freq
  osc.connect(g); g.connect(c.destination)
  const t = c.currentTime
  g.gain.setValueAtTime(gain, t)
  g.gain.exponentialRampToValueAtTime(0.0001, t + duration)
  osc.start(t); osc.stop(t + duration)
}

// Two-note alert when time drops to the 1-minute mark.
export function playLowTimeAlert() {
  tone(880, 0.16, 'sine', 0.2)
  setTimeout(() => tone(1175, 0.22, 'sine', 0.2), 190)
}

// Soft tick for the final seconds.
export function playTick() {
  tone(760, 0.07, 'square', 0.12)
}

// Final buzzer when time is up.
export function playTimeUp() {
  tone(440, 0.3, 'sawtooth', 0.2)
  setTimeout(() => tone(330, 0.4, 'sawtooth', 0.2), 280)
}

/* ── Drill feedback ────────────────────────────────────────────────────────
   Short, quiet and optional. A drill is sat in public as often as not, so
   sound is off until somebody turns it on rather than on until they turn it
   off — and the preference is remembered. */

const MUTE_KEY = 'drill-sound'

/** Off by default: nobody should be surprised by a noise from a study app. */
export function drillSoundOn(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === 'on'
  } catch {
    return false
  }
}

export function setDrillSound(on: boolean) {
  try {
    localStorage.setItem(MUTE_KEY, on ? 'on' : 'off')
  } catch {
    // A blocked localStorage costs the preference, nothing else.
  }
}

/** A rising two-note chime. */
export function playCorrect() {
  if (!drillSoundOn()) return
  tone(660, 0.1, 'sine', 0.12)
  setTimeout(() => tone(988, 0.16, 'sine', 0.12), 90)
}

/** A soft low note — a nudge, not a buzzer. Getting it wrong is the point of
    practising, and the sound should not say otherwise. */
export function playIncorrect() {
  if (!drillSoundOn()) return
  tone(300, 0.18, 'sine', 0.12)
}

/** Three notes, for finishing the session. */
export function playDrillComplete() {
  if (!drillSoundOn()) return
  tone(660, 0.12, 'sine', 0.13)
  setTimeout(() => tone(880, 0.12, 'sine', 0.13), 110)
  setTimeout(() => tone(1175, 0.26, 'sine', 0.13), 230)
}
