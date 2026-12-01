// Microphone samples → short WAV clips cut at pauses, so words are not split between clips.
const TARGET_RATE = 16000;
const MIN_SECONDS = 7;
const MAX_SECONDS = 15;
const PAUSE_MS = 350;
const MIN_VOICED_MS = 400;
const QUIETEST = 0.006;

// ── Other groups' voices ─────────────────────────────────────────────────────
// Several groups talk in one classroom. The speaker holds their own device close, so their voice is
// much louder on it than a voice from the next table (about -10 to -20 dB in a classroom). The
// transcriber picks the loudest voice well when two overlap, but when the speaker is quiet (a breath,
// or holding the button without talking yet) the next table's voice is the only one in the clip and
// gets written down as the speaker's words. So each device learns its own speaker's level from what
// they said before, and sound well below it is muted; a clip with too little of the speaker's own
// voice left is not sent at all. See README "여러 모둠이 한 교실에서".
/** A stretch of talk quieter than this share of the loudest one in the same clip is someone else's (−7 dB). */
const NEAR_RATIO = 0.45;
/** …or quieter than this share of the level this device learned for its speaker (−10.5 dB). */
const KNOWN_RATIO = 0.3;
/** Words are judged as a whole, never syllable by syllable: voice with gaps shorter than this is one stretch. */
const BURST_GAP_MS = 120;
/** A stretch keeps this much around it, so the start and the tail of a word are not cut. */
const EDGE_MS = 60;
const REF_HISTORY = 6;
const REF_KEY = "bridge.voiceLevel";
/** Gain for the clip that is sent: up to this peak, never more than MAX_GAIN (automatic gain is off). */
const TARGET_PEAK = 0.7;
const MAX_GAIN = 6;

function loadRefs(): number[] {
  try {
    const value = JSON.parse(sessionStorage.getItem(REF_KEY) || "[]");
    return Array.isArray(value) ? value.filter((v) => typeof v === "number" && v > 0).slice(-REF_HISTORY) : [];
  } catch {
    return [];
  }
}

const refs: number[] = typeof sessionStorage === "undefined" ? [] : loadRefs();

function median(values: number[]) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function percentile(values: number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

/** This device's speaker's usual level (0 until they have said something). */
export function voiceReference() {
  return median(refs);
}

function learn(level: number) {
  refs.push(level);
  refs.splice(0, Math.max(0, refs.length - REF_HISTORY));
  try {
    sessionStorage.setItem(REF_KEY, JSON.stringify(refs));
  } catch {
    /* Private windows: it is learned again next time. */
  }
}

/** For the experiment script: start as a device that has heard nobody yet. */
export function resetVoiceReference() {
  refs.length = 0;
}

export interface ClipInfo {
  /** Milliseconds of the speaker's own voice that were kept. */
  nearMs: number;
  /** Milliseconds of voice that were too quiet to be the speaker and were muted. */
  mutedMs: number;
  /** The whole clip was someone else's (or the speaker was much quieter than usual): nothing is sent. */
  dropped?: boolean;
}

/** Runs of voiced frames, joined across short gaps: roughly a word or a few. */
function bursts(voiced: boolean[], frameMs: number) {
  const out: { start: number; end: number }[] = [];
  const gap = Math.ceil(BURST_GAP_MS / frameMs);
  let current: { start: number; end: number } | null = null;
  voiced.forEach((on, i) => {
    if (!on) return;
    if (current && i - current.end <= gap) current.end = i + 1;
    else {
      current = { start: i, end: i + 1 };
      out.push(current);
    }
  });
  return out;
}

/** Cuts the stream at pauses and drops clips with no voice (the transcriber invents words for silence). */
export class Chunker {
  private frames: Float32Array[] = [];
  private levels: number[] = [];
  private voicedFlags: boolean[] = [];
  private samples = 0;
  private voicedMs = 0;
  private silentMs = 0;
  private floor = 0.02;
  private rate: number;
  private onClip: (frames: Float32Array[], info: ClipInfo) => void;
  private nearOnly: boolean;
  /** Heard someone, but not this device's speaker: the screen can ask them to hold the device closer. */
  onDrop?: (info: ClipInfo) => void;

  /** `nearOnly` off: keep every voice (one group alone in the room, nothing else to mute). */
  constructor(rate: number, onClip: (frames: Float32Array[], info: ClipInfo) => void, nearOnly = true) {
    this.rate = rate;
    this.onClip = onClip;
    this.nearOnly = nearOnly;
  }

  /** Returns the input level, 0 to 1. */
  push(frame: Float32Array) {
    let sum = 0;
    for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
    const rms = Math.sqrt(sum / frame.length);
    // Follow the room's background noise: fall quickly, rise slowly.
    this.floor = rms < this.floor ? rms : this.floor * 1.002;
    const voiced = rms > Math.max(QUIETEST, this.floor * 2.5);
    const ms = (frame.length / this.rate) * 1000;
    this.voicedMs += voiced ? ms : 0;
    this.silentMs = voiced ? 0 : this.silentMs + ms;
    this.frames.push(frame);
    this.levels.push(rms);
    this.voicedFlags.push(voiced);
    this.samples += frame.length;
    const seconds = this.samples / this.rate;
    if (seconds >= MAX_SECONDS || (seconds >= MIN_SECONDS && this.silentMs >= PAUSE_MS)) this.flush();
    return Math.min(1, rms * 6);
  }

  flush() {
    if (this.voicedMs >= MIN_VOICED_MS) {
      const clip = this.nearOnly ? this.keepSpeaker() : { frames: this.frames, info: { nearMs: Math.round(this.voicedMs), mutedMs: 0 } };
      if (clip.info.dropped) this.onDrop?.(clip.info);
      else this.onClip(normalize(clip.frames), clip.info);
    }
    this.frames = [];
    this.levels = [];
    this.voicedFlags = [];
    this.samples = 0;
    this.voicedMs = 0;
    this.silentMs = 0;
  }

  /** Mutes the stretches of talk too quiet to be this device's speaker. `dropped` when too little of
   * the speaker is left to be worth sending. */
  private keepSpeaker(): { frames: Float32Array[]; info: ClipInfo } {
    const frameMs = ((this.frames[0]?.length ?? 128) / this.rate) * 1000;
    const runs = bursts(this.voicedFlags, frameMs).map((run) => ({ ...run, level: percentile(this.levels.slice(run.start, run.end).filter((_, i) => this.voicedFlags[run.start + i]), 0.9) }));
    // The loudest stretches in this clip (not a single cough), and what this device knows of its speaker.
    const here = percentile(runs.map((r) => r.level), 0.75);
    const threshold = Math.max(here * NEAR_RATIO, voiceReference() * KNOWN_RATIO);
    // Only the stretches judged to be someone else are muted. Everything else (quiet consonants, the
    // room's own hum) stays as it was: cutting it to digital silence makes the speaker's words harder
    // to recognise (seen in the crosstalk experiment: "학생회 대표" came back as "학생의 퇴출").
    const mute = new Uint8Array(this.frames.length);
    const near = new Uint8Array(this.frames.length);
    const edge = Math.ceil(EDGE_MS / frameMs);
    let nearMs = 0;
    let mutedMs = 0;
    const kept: number[] = [];
    for (const run of runs) {
      const voicedMs = this.voicedFlags.slice(run.start, run.end).filter(Boolean).length * frameMs;
      if (run.level >= threshold) {
        nearMs += voicedMs;
        kept.push(run.level);
        near.fill(1, Math.max(0, run.start - edge), Math.min(near.length, run.end + edge));
      } else {
        mutedMs += voicedMs;
        mute.fill(1, run.start, run.end);
      }
    }
    const info = { nearMs: Math.round(nearMs), mutedMs: Math.round(mutedMs) };
    if (nearMs < MIN_VOICED_MS) return { frames: [], info: { ...info, dropped: true } };
    // Only what was kept as the speaker teaches the device their level.
    learn(percentile(kept, 0.75));
    return { frames: this.frames.map((frame, i) => (mute[i] && !near[i] ? new Float32Array(frame.length) : frame)), info };
  }
}

/** Automatic gain is off (it would turn the next table up whenever the speaker pauses), so the clip
 * that is sent is brought up to a level the transcriber hears well. */
function normalize(frames: Float32Array[]) {
  let peak = 0;
  for (const frame of frames) for (let i = 0; i < frame.length; i++) peak = Math.max(peak, Math.abs(frame[i]));
  const gain = peak > 0 ? Math.min(MAX_GAIN, TARGET_PEAK / peak) : 1;
  if (gain <= 1) return frames;
  return frames.map((frame) => frame.map((v) => v * gain));
}

function downsample(frames: Float32Array[], from: number) {
  const total = frames.reduce((sum, f) => sum + f.length, 0);
  const ratio = from / TARGET_RATE;
  const out = new Int16Array(Math.floor(total / ratio));
  let frame = 0;
  let index = 0;
  for (let i = 0; i < out.length; i++) {
    // Average the samples this output sample covers.
    const end = Math.floor((i + 1) * ratio);
    const start = Math.floor(i * ratio);
    let sum = 0;
    for (let n = start; n < end; n++) {
      while (index >= frames[frame].length) {
        frame += 1;
        index = 0;
      }
      sum += frames[frame][index++];
    }
    const value = Math.max(-1, Math.min(1, sum / Math.max(1, end - start)));
    out[i] = value < 0 ? value * 0x8000 : value * 0x7fff;
  }
  return out;
}

/** Mono 16-bit 16 kHz WAV as Base64: small enough for one request and readable by the transcriber. */
export function wavBase64(frames: Float32Array[], rate: number) {
  const pcm = downsample(frames, rate);
  const bytes = new Uint8Array(44 + pcm.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (at: number, value: string) => [...value].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + pcm.length * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, TARGET_RATE, true);
  view.setUint32(28, TARGET_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, pcm.length * 2, true);
  pcm.forEach((sample, i) => view.setInt16(44 + i * 2, sample, true));
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
