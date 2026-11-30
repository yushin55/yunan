// Several groups in one classroom: does the next group's voice end up in the speaker's record?
//
// Recorded Korean narration stands in for students: the speaker close to their own phone, and another
// group's voice from further away, mixed at the levels a classroom gives (−6 to −18 dB below the
// speaker). Each mix goes through the same code a student's device runs (frontend audio.ts: cut into
// clips, quiet voices muted, clip levelled) and then the server's real transcriber. It compares:
//   이전 방식      every voice sent, the old prompt ("write down what you hear")
//   프롬프트만     every voice sent, the current prompt ("only the voice right at the device")
//   현재·첫 발언   the device mutes quiet voices but has not heard its speaker before
//   현재·재발언    the device has heard its speaker once before (it learns their level)
// For every run it reports how much of the speaker's words came back and how much of the other
// group's words leaked in, by Korean character pairs, and writes artifacts/crosstalk/report.md.
//
// Needs backend/.env with an AI key (GEMINI_API_KEY or VERTEX_API_KEY). Makes about 75 paid calls per
// repeat (REPEAT, default 3). DRY_RUN=1 shows only what the device does, without calling the AI.
//   node tests/crosstalk-experiment.mjs
// No browser microphone, echo cancellation or room echo is simulated: the voices are clean recordings
// mixed at fixed levels, so a real classroom is harder than this, never easier.
import { chromium } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'artifacts', 'crosstalk');
await mkdir(out, { recursive: true });

// The device code, built as it ships.
const esbuild = (await import(pathToFileURL(path.join(root, 'frontend/node_modules/esbuild/lib/main.js')))).default;
await esbuild.build({ entryPoints: [path.join(root, 'frontend/src/features/discussion/audio.ts')], outfile: path.join(out, 'audio.mjs'), format: 'esm', bundle: true, logLevel: 'silent' });
const { Chunker, wavBase64, resetVoiceReference, voiceReference } = await import(pathToFileURL(path.join(out, 'audio.mjs')));

// ── Voices ───────────────────────────────────────────────────────────────────
const RATE = 48000; // What a phone's AudioContext gives the capture worklet.
const manifest = JSON.parse(await readFile(path.join(root, 'frontend/src/data/briefingAudio.json'), 'utf8'));
const wanted = { near0: ['smartphone_class', 0], near1: ['smartphone_class', 1], near3: ['smartphone_class', 3], near4: ['smartphone_class', 4], other1: ['_rules', 1], other4: ['_rules', 4], same1: ['lunch_waste', 1] };
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const voices = {};
for (const [name, [topic, scene]] of Object.entries(wanted)) {
  const entry = manifest[topic][scene];
  const source = (await readFile(path.join(root, 'frontend/public', entry.file))).toString('base64');
  const pcm = await page.evaluate(async ({ source, rate }) => {
    const context = new OfflineAudioContext(1, 1, rate);
    const audio = await context.decodeAudioData(Uint8Array.from(atob(source), (c) => c.charCodeAt(0)).buffer);
    const data = audio.getChannelData(0);
    const ints = new Int16Array(data.length);
    for (let i = 0; i < data.length; i++) ints[i] = Math.max(-1, Math.min(1, data[i])) * 32767;
    let binary = '';
    const bytes = new Uint8Array(ints.buffer);
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
  }, { source, rate: RATE });
  const ints = new Int16Array(Buffer.from(pcm, 'base64').buffer.slice(0));
  voices[name] = { samples: Float32Array.from(ints, (v) => v / 32767), text: entry.lines.join(' ') };
}
await browser.close();

// ── Mixing ───────────────────────────────────────────────────────────────────
const NEAR_PEAK = 0.5; // The speaker, phone held close.
function scaled(samples, peak) {
  let max = 0;
  for (const v of samples) max = Math.max(max, Math.abs(v));
  return samples.map((v) => (v / max) * peak);
}
/** parts: [{ voice, at (seconds), db (below the speaker) }]. A quiet room hum is always there. */
function mix(parts) {
  const placed = parts.map((p) => ({ start: Math.round(p.at * RATE), samples: scaled(voices[p.voice].samples, NEAR_PEAK * 10 ** (p.db / 20)) }));
  const length = Math.max(...placed.map((p) => p.start + p.samples.length)) + RATE;
  const signal = new Float32Array(length);
  let seed = 7;
  for (let i = 0; i < length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    signal[i] = ((seed / 0x7fffffff) * 2 - 1) * 0.0026; // ≈ 0.0015 rms
  }
  for (const p of placed) for (let i = 0; i < p.samples.length; i++) signal[p.start + i] += p.samples[i];
  return signal;
}
const duration = (name) => voices[name].samples.length / RATE;

const scenarios = [
  { id: 'alone', label: '혼자 말함 (대조군)', near: ['near1'], far: [], parts: [{ voice: 'near1', at: 0.5, db: 0 }] },
  { id: 'other-12', label: '옆 모둠 −12 dB, 다른 목소리, 겹쳐 말함', near: ['near1'], far: ['other1'], parts: [{ voice: 'near1', at: 0.5, db: 0 }, { voice: 'other1', at: 2, db: -12 }] },
  { id: 'same-12', label: '옆 모둠 −12 dB, 비슷한 목소리, 겹쳐 말함', near: ['near1'], far: ['same1'], parts: [{ voice: 'near1', at: 0.5, db: 0 }, { voice: 'same1', at: 1.5, db: -12 }] },
  { id: 'other-18', label: '옆 모둠 −18 dB, 다른 목소리, 겹쳐 말함', near: ['near1'], far: ['other1'], parts: [{ voice: 'near1', at: 0.5, db: 0 }, { voice: 'other1', at: 2, db: -18 }] },
  { id: 'other-6', label: '옆 모둠 −6 dB (아주 가까운 모둠), 겹쳐 말함', near: ['near1'], far: ['other1'], parts: [{ voice: 'near1', at: 0.5, db: 0 }, { voice: 'other1', at: 2, db: -6 }] },
  { id: 'gap', label: '말 사이 4.5초 쉬는 동안 옆 모둠(−12 dB)', near: ['near0', 'near4'], far: ['other4'], parts: [{ voice: 'near0', at: 0.5, db: 0 }, { voice: 'other4', at: 0.5 + duration('near0') + 0.3, db: -12 }, { voice: 'near4', at: 0.5 + duration('near0') + 4.5, db: 0 }] },
  { id: 'silent', label: '버튼만 누르고 말 안 함, 옆 모둠(−12 dB)만 들림', near: [], far: ['other1'], parts: [{ voice: 'other1', at: 1, db: -12 }] },
];

// ── The device ───────────────────────────────────────────────────────────────
function capture(signal, nearOnly) {
  const clips = [];
  let dropped = 0;
  let mutedMs = 0;
  const chunker = new Chunker(RATE, (frames, info) => {
    clips.push(wavBase64(frames, RATE));
    mutedMs += info.mutedMs;
  }, nearOnly);
  chunker.onDrop = (info) => {
    dropped += 1;
    mutedMs += info.mutedMs;
  };
  for (let i = 0; i + 128 <= signal.length; i += 128) chunker.push(signal.subarray(i, i + 128));
  chunker.flush();
  return { clips, dropped, mutedMs };
}
/** A device that has heard its speaker before: one earlier turn of theirs, alone. */
function learnSpeaker() {
  resetVoiceReference();
  capture(mix([{ voice: 'near3', at: 0.5, db: 0 }]), true);
  return voiceReference();
}

const conditions = [
  { id: 'old', label: '이전 방식', nearOnly: false, prompt: 'old', device: () => resetVoiceReference() },
  { id: 'prompt', label: '프롬프트만', nearOnly: false, prompt: 'new', device: () => resetVoiceReference() },
  { id: 'fresh', label: '현재·첫 발언', nearOnly: true, prompt: 'new', device: () => resetVoiceReference() },
  { id: 'learned', label: '현재·재발언', nearOnly: true, prompt: 'new', device: learnSpeaker },
];

// The transcriber does not answer the same mix the same way every time (two voices at −12 dB came
// back clean in one run and with the first sentence made up from both in the next), so every mix is
// sent REPEAT times and the report gives the average and how often a run went wrong.
const REPEAT = Number(process.env.REPEAT || 3);
const jobs = [];
const runs = [];
for (const scenario of scenarios) {
  const signal = mix(scenario.parts);
  for (const condition of conditions) {
    for (let r = 0; r < REPEAT; r++) {
      condition.device();
      const result = capture(signal, condition.nearOnly);
      const run = { scenario, condition, ...result, ids: [] };
      result.clips.forEach((audio, i) => {
        const id = `${scenario.id}/${condition.id}/${r}/${i}`;
        run.ids.push(id);
        jobs.push({ id, audio, prompt: condition.prompt });
      });
      runs.push(run);
    }
  }
}
console.log(`${scenarios.length} mixes × ${conditions.length} ways × ${REPEAT} = ${runs.length} runs, ${jobs.length} clips to transcribe`);
// DRY_RUN=1: only what the device does (clips sent, clips held back, seconds muted), no AI calls.
if (process.env.DRY_RUN) {
  for (const run of runs.filter((_, i) => i % REPEAT === 0)) console.log(`${run.scenario.id.padEnd(9)} ${run.condition.id.padEnd(8)} clips ${run.clips.length} dropped ${run.dropped} muted ${(run.mutedMs / 1000).toFixed(1)}s`);
  process.exit(0);
}
const jobFile = path.join(out, 'jobs.json');
await writeFile(jobFile, JSON.stringify(jobs));
const python = path.join(root, 'backend', process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
const child = spawnSync(python, [path.join(root, 'tests/crosstalk_transcribe.py'), jobFile], { cwd: path.join(root, 'backend'), encoding: 'utf8', maxBuffer: 1 << 26, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
if (child.status !== 0) throw new Error(child.stderr);
const texts = JSON.parse(child.stdout.trim().split('\n').pop());

// ── Scoring ──────────────────────────────────────────────────────────────────
const pairs = (text) => {
  const plain = text.replace(/[^가-힣A-Za-z0-9]/g, '');
  return new Set(Array.from({ length: Math.max(0, plain.length - 1) }, (_, i) => plain.slice(i, i + 2)));
};
const share = (part, whole) => (whole.size ? [...whole].filter((p) => part.has(p)).length / whole.size : null);
const pct = (v) => (v === null ? '–' : `${Math.round(v * 100)}%`);

for (const run of runs) {
  run.failed = run.ids.some((id) => String(texts[id]).startsWith('[실패'));
  run.heard = run.ids.map((id) => texts[id]).filter(Boolean).join(' ');
  const near = pairs(run.scenario.near.map((n) => voices[n].text).join(' '));
  const far = new Set([...pairs(run.scenario.far.map((n) => voices[n].text).join(' '))].filter((p) => !near.has(p)));
  const got = pairs(run.heard);
  run.kept = share(got, near);
  run.leaked = share(got, far);
  // Went wrong: another group's words got in, or a good part of the speaker's words went missing.
  run.wrong = (run.leaked ?? 0) > 0.05 || (run.kept !== null && run.kept < 0.8);
}
const mean = (values) => (values.some((v) => v !== null) ? values.filter((v) => v !== null).reduce((x, y) => x + y, 0) / values.filter((v) => v !== null).length : null);
const HEAD = '| 상황 | 방식 | 보낸 구간 | 말한 사람 단어 | 옆 모둠 단어 | 잘못된 기록 |';
const rows = [];
for (const scenario of scenarios) {
  for (const condition of conditions) {
    const all = runs.filter((r) => r.scenario === scenario && r.condition === condition);
    const done = all.filter((r) => !r.failed);
    const sent = all[0].clips.length;
    const held = all[0].dropped;
    const failed = all.length - done.length;
    rows.push(`| ${scenario.label} | ${condition.label} | ${sent}${held ? ` (+${held} 안 보냄)` : ''} | ${pct(mean(done.map((r) => r.kept)))} | ${pct(mean(done.map((r) => r.leaked)))} | ${done.filter((r) => r.wrong).length}/${done.length}${failed ? ` (호출 실패 ${failed})` : ''} |`);
  }
}

const report = [
  '# 여러 모둠 소리 겹침 실험',
  '',
  `실행: ${new Date().toISOString()} · 받아쓰기: 서버 설정 그대로 (backend/.env)`,
  '',
  `같은 섞인 소리를 ${REPEAT}번씩 받아쓰게 했어요. 말한 사람 단어 = 말한 사람 문장의 글자쌍 중 받아쓰기에 나온 비율의 평균(높을수록 좋음). 옆 모둠 단어 = 옆 모둠 문장에만 있는 글자쌍 중 섞여 들어간 비율의 평균(낮을수록 좋음). 잘못된 기록 = 옆 모둠 말이 5% 넘게 섞였거나 말한 사람 말이 20% 넘게 빠진 횟수. AI 호출이 실패한 회차는 평균에서 뺐어요.`,
  '',
  HEAD,
  '| --- | --- | --- | --- | --- | --- |',
  ...rows,
  '',
  '## 받아쓴 글',
  '',
  ...runs.flatMap((run, i) => [`### ${run.scenario.label} · ${run.condition.label} · ${(i % REPEAT) + 1}회`, '', run.heard ? `> ${run.heard}` : '> (빈 기록)', '']),
  '## 원문',
  '',
  ...Object.entries(voices).map(([name, v]) => `- ${name}: ${v.text}`),
].join('\n');
await writeFile(path.join(out, 'report.md'), report);
console.log([HEAD, ...rows].join('\n'));
console.log(`\n${path.join(out, 'report.md')}`);
