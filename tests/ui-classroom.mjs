import { chromium, devices, expect as baseExpect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fillTeacherProfile } from './_teacher-profile.mjs';

// A class of two groups, through the screens: the teacher makes it and follows both groups on one
// page, a student joins with the class code and picks a group, and the other eleven students join
// through the API (twelve browsers are more than one machine runs well). In the open floor the
// student takes the microphone, a line is written down under their name, their points go up, and
// they take it back with "내 말이 아니에요" (points go back down).
// Needs the web server, the API (MODERATION_MODE=rules) and the emulators, as ui-multiplayer.mjs.
const expect = baseExpect.configure({ timeout: 30000 });
const origin = process.env.BRIDGE_UI_URL || 'http://localhost:5173';
const apiBase = process.env.BRIDGE_API_URL || 'http://localhost:8000';
const authBase = process.env.BRIDGE_AUTH_EMULATOR || 'http://127.0.0.1:9099';
await mkdir('artifacts', { recursive: true });

// A silent microphone: the student's device opens it, but there is nothing to send.
const wav = path.resolve('artifacts/silent-microphone.wav');
const samples = 48000 * 3;
const header = Buffer.alloc(44);
header.write('RIFF', 0);
header.writeUInt32LE(36 + samples * 2, 4);
header.write('WAVEfmt ', 8);
header.writeUInt32LE(16, 16);
header.writeUInt16LE(1, 20);
header.writeUInt16LE(1, 22);
header.writeUInt32LE(48000, 24);
header.writeUInt32LE(96000, 28);
header.writeUInt16LE(2, 32);
header.writeUInt16LE(16, 34);
header.write('data', 36);
header.writeUInt32LE(samples * 2, 40);
await writeFile(wav, Buffer.concat([header, Buffer.alloc(samples * 2)]));

const browser = await chromium.launch({ headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`] });
const pageErrors = [];

async function open(name, options) {
  const context = await browser.newContext(options);
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
  await context.addInitScript(() => localStorage.setItem('bridge.table3d', 'off'));
  const page = await context.newPage();
  // On entering a room the microphone's permission is offered first; these tests keep the in-game ask.
  await page.addLocatorHandler(page.getByTestId('mic-prep'), () => page.getByTestId('mic-prep-later').click());
  page.on('pageerror', (error) => pageErrors.push(`${name}: ${error.message}`));
  return { name, context, page };
}

async function auth(route, body) {
  const response = await fetch(`${authBase}/identitytoolkit.googleapis.com/v1/${route}?key=fake-key`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ returnSecureToken: true, ...body }) });
  return (await response.json()).idToken;
}
// The same fake Google account the teacher's browser signs in with.
const teacherToken = () => auth('accounts:signInWithIdp', { postBody: `id_token=${JSON.stringify({ sub: 'local-teacher', email: 'local-teacher@example.com', email_verified: true })}&providerId=google.com`, requestUri: 'http://localhost' });

async function post(token, route, body = {}) {
  const response = await fetch(apiBase + route, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`${route}: ${response.status} ${await response.text()}`);
  return response.json();
}
const shot = (who, file) => who.page.screenshot({ path: `artifacts/${file}.png`, fullPage: true });

try {
  console.log('teacher makes a class of two groups');
  const teacher = await open('teacher', { viewport: { width: 1400, height: 950 } });
  await teacher.page.goto(`${origin}/teacher/new`);
  await teacher.page.getByTestId('login-test').click();
  await fillTeacherProfile(teacher.page);
  await teacher.page.getByRole('radio', { name: /수업 중 학생의 스마트폰/ }).click();
  await teacher.page.getByTestId('group-count').getByText('2모둠').click();
  await teacher.page.getByTestId('create-room').click();
  await teacher.page.waitForURL(/\/class\//);
  const code = (await teacher.page.getByTestId('room-code').first().textContent()).trim();
  await expect(teacher.page.getByTestId('group-card')).toHaveCount(2);

  console.log('a student joins with the class code and picks 1모둠');
  const student = await open('student', { ...devices['Pixel 7'] });
  await student.page.goto(`${origin}/join?code=${code}`);
  await student.page.getByLabel('이름').fill('브라우저학생');
  await student.page.getByRole('button', { name: '입장하기' }).click();
  await expect(student.page.getByTestId('group-picker')).toBeVisible();
  await shot(student, 'class-group-picker');
  await student.page.getByTestId('group-0').click();
  await student.page.waitForURL(/\/room\//);
  const roomId = student.page.url().split('/room/')[1];
  await expect(student.page.getByTestId('my-group')).toHaveText('1모둠');

  console.log('eleven more students join through the API');
  const others = [];
  for (let i = 0; i < 11; i++) {
    const token = await auth('accounts:signUp', {});
    const body = await post(token, '/api/classes/join', { nickname: `학생${i + 1}`, code, group: i < 5 ? 0 : 1 });
    others.push({ token, roomId: body.room.roomId, roles: body.room.topic.roles.map((r) => r.id) });
  }
  const cards = teacher.page.getByTestId('group-card');
  await expect(cards.nth(0).getByTestId('group-count')).toContainText('6/8명');
  await expect(cards.nth(1).getByTestId('group-count')).toContainText('6/8명');

  console.log('every group is ready, the teacher plays both videos, then role picking opens by itself; every group starts');
  await cards.nth(0).getByTestId('group-open').click();
  await expect(teacher.page.getByTestId('group-name')).toHaveText('1모둠');
  await expect(teacher.page.getByRole('tab')).toHaveCount(0); // The topic and the videos are the whole class's.
  await shot(teacher, 'class-group-lobby');
  await teacher.page.getByTestId('back-to-class').click();
  await expect(teacher.page.getByTestId('class-intro-briefing')).toBeDisabled();
  await expect(student.page.getByTestId('team-member')).toHaveCount(6);
  await student.page.getByTestId('ready').click();
  for (const o of others.slice(0, 5)) await post(o.token, `/api/rooms/${o.roomId}/ready`, {});
  await expect(cards.nth(0).getByTestId('group-ready')).toHaveText('준비 완료');
  await expect(teacher.page.getByTestId('class-ready')).toContainText('2모둠 (0/6)');
  await shot(teacher, 'class-not-ready');
  await shot(student, 'class-student-ready');
  for (const o of others.slice(5)) await post(o.token, `/api/rooms/${o.roomId}/ready`, {});
  await expect(teacher.page.getByTestId('class-ready')).toContainText('모든 모둠이 준비됐어요');
  await shot(teacher, 'class-ready');
  await teacher.page.getByTestId('class-intro-briefing').click();
  await expect(student.page.getByTestId('briefing')).toBeVisible();
  // The teacher sees the video and keeps its controls: a skip ends it on every student's screen.
  await expect(teacher.page.getByTestId('class-video').getByTestId('briefing')).toBeVisible();
  await shot(teacher, 'class-video');
  // Only here: a group's own screen does not show it again.
  await cards.nth(0).getByTestId('group-open').click();
  await expect(teacher.page.getByTestId('group-name')).toHaveText('1모둠');
  await expect(teacher.page.getByTestId('briefing')).toHaveCount(0);
  await teacher.page.getByTestId('back-to-class').click();
  await teacher.page.getByTestId('class-video').getByTestId('video-skip').click();
  await expect(student.page.getByTestId('video-end')).toBeVisible();
  for (const o of [others[0], others[8]]) {
    const { room } = await post(o.token, `/api/rooms/${o.roomId}/sync`, {});
    expect(Date.now() - room.intro.startedAt).toBeGreaterThan(60000); // Both groups are at the end.
  }
  await teacher.page.getByTestId('class-intro-rules').click();
  await expect(student.page.getByTestId('rules-video')).toBeVisible();
  // From here on nothing is the teacher's: when the rules video ends, picking roles opens by itself.
  await expect(teacher.page.locator('.class-board-controls button')).toHaveCount(1);
  await teacher.page.getByTestId('class-video').getByTestId('rules-video').getByTestId('video-skip').click();
  await expect(student.page.getByTestId('role-card')).toHaveCount(4);
  await expect(teacher.page.getByTestId('class-video')).toHaveCount(0);
  for (const [i, o] of others.entries()) await post(o.token, `/api/rooms/${o.roomId}/preferences`, { first: o.roles[i % 4], second: o.roles[(i + 1) % 4] });
  for (const i of [0, 1]) await student.page.getByTestId('role-card').nth(i).click();
  await student.page.getByTestId('wardrobe-submit').click();
  // Both groups count down and start by themselves once everyone has picked.
  await expect(cards.nth(0)).not.toHaveAttribute('data-phase', 'lobby');
  await expect(cards.nth(1)).not.toHaveAttribute('data-phase', 'lobby');
  await shot(teacher, 'class-board');

  console.log('1모둠 goes to the open floor; the student takes the microphone');
  const host = await teacherToken();
  for (let n = 0; n < 20; n++) {
    const view = await post(host, `/api/rooms/${roomId}/sync`, {});
    if (view.room.phase === 'event') break;
    await post(host, `/api/rooms/${roomId}/next`, { phaseVersion: view.room.phaseVersion });
  }
  await post(host, `/api/rooms/${roomId}/open-questions`, {});
  await student.page.getByTestId('mic-question').click();
  await student.page.getByTestId('mic-confirm').click();
  await expect(student.page.getByTestId('mic-controls')).toHaveAttribute('data-live', 'true');
  await expect(cards.nth(0)).toContainText('브라우저학생');

  console.log('a line lands under their name: points go up; they take it back: points go down');
  await post(host, `/api/rooms/${roomId}/line-add`, { text: '옆 모둠이 한 말이 섞였어요' });
  await expect(student.page.getByTestId('my-points')).toHaveText('점수 1');
  await expect(student.page.getByTestId('mic-recent')).toContainText('옆 모둠이 한 말이 섞였어요');
  await shot(student, 'class-student-recent');
  await expect(teacher.page.getByTestId('class-points')).toContainText('브라우저학생');
  await student.page.getByTestId('line-withdraw').click();
  await expect(student.page.getByTestId('my-points')).toHaveText('점수 0');
  await expect(student.page.getByTestId('mic-recent')).toHaveCount(0);

  console.log("the group's own teacher screen says which group it is and leads back to the class");
  await cards.nth(0).getByTestId('group-open').click();
  await teacher.page.waitForURL(/\/room\//);
  await expect(teacher.page.getByTestId('group-name')).toHaveText('1모둠');
  await shot(teacher, 'class-group-teacher');
  await teacher.page.getByTestId('back-to-class').click();
  await teacher.page.waitForURL(/\/class\//);
  await expect(teacher.page.getByTestId('group-card')).toHaveCount(2);

  console.log('ending from the class screen keeps every group that spoke, with its name, unopened');
  await post(host, `/api/rooms/${roomId}/line-add`, { text: '왜 그렇게 생각하세요?', targetUid: (await post(host, `/api/rooms/${roomId}/sync`, {})).participants[0].uid, kind: 'question' });
  await expect(teacher.page.getByTestId('class-question').first()).toHaveText('1');
  teacher.page.on('dialog', (d) => d.accept());
  await teacher.page.getByTestId('class-end').click();
  for (const i of [0, 1]) await expect(cards.nth(i)).toHaveAttribute('data-phase', 'ended');
  await teacher.page.getByTestId('class-student').first().click();
  await expect(teacher.page.locator('.class-student-lines')).toContainText('왜 그렇게 생각하세요?');
  await shot(teacher, 'class-ended');
  await teacher.page.goto(`${origin}/teacher/history`);
  await expect(teacher.page.getByTestId('history-card').first().getByTestId('history-group')).toHaveText('1모둠');
  await shot(teacher, 'class-history');

  if (pageErrors.length) throw new Error(`page errors:\n${pageErrors.join('\n')}`);
  console.log('ok');
} finally {
  await browser.close();
}
