import { chromium, devices, expect as baseExpect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { fillTeacherProfile } from './_teacher-profile.mjs';

// Many browsers on one machine can be slow; a late answer is not a failure.
const expect = baseExpect.configure({ timeout: 30000 });

// Requires the frontend, the FastAPI server and the Auth/Firestore emulators.
// One teacher (desktop) and six students (mobile), each in an isolated browser context.
// Every move is made through the UI. Run the API with MODERATION_MODE=rules and no GEMINI_API_KEY.
// Students take the one microphone from their own phones, but these browsers have no microphone to
// open: what is said is typed by the teacher. The real audio path has its own test (ui-voice.mjs).
const origin = process.env.BRIDGE_UI_URL || 'http://localhost:5173';
const browser = await chromium.launch({ headless: true });
const pageErrors = [];
const startedAt = Date.now();
await mkdir('artifacts', { recursive: true });

function step(label) {
  console.log(`[${Math.round((Date.now() - startedAt) / 1000)}s] ${label}`);
}

async function open(name, options) {
  const context = await browser.newContext(options);
  // A blocked or slow font server must not hold up the page's load event.
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
  const page = await context.newPage();
  // On entering a room the microphone's permission is offered first; these tests keep the in-game ask.
  await page.addLocatorHandler(page.getByTestId('mic-prep'), () => page.getByTestId('mic-prep-later').click());
  page.on('pageerror', (error) => pageErrors.push(`${name}: ${error.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !/Failed to load resource|permission-denied|Could not reach Cloud Firestore|ERR_FAILED/.test(msg.text())) pageErrors.push(`${name}: ${msg.text()}`);
  });
  return { name, context, page };
}

const shot = (who, file) => who.page.screenshot({ path: `artifacts/${file}.png`, fullPage: true });
// Students see the phase in the top status bar; the teacher keeps the larger phase header.
const phaseTitle = (who) => who.page.locator('.phase-header h2, [data-testid=phase-pill]').first();

// The teacher runs the videos for everyone: waiting, the briefing, the rules; role picking opens when the rules end.
// Students cannot move on by themselves.
async function teacherRunsIntro(teacher, students) {
  for (const student of students) {
    await expect(student.page.getByTestId('team-member')).toHaveCount(students.length);
    await student.page.getByTestId('ready').click();
  }
  await expect(teacher.page.getByText('모두 준비됐어요')).toBeVisible();
  await teacher.page.getByTestId('start-game').click(); // Opens the videos' section and starts the briefing on every screen.
  await expect(teacher.page.getByTestId('start-game')).toBeDisabled(); // From here it starts once everyone has picked.
  for (const student of students) {
    await expect(student.page.getByTestId('briefing-headline')).toBeVisible({ timeout: 10000 });
    await expect(student.page.getByTestId('video-skip')).toHaveCount(0);
  }
  // The teacher keeps the controls; skipping ends the video on every screen.
  await teacher.page.getByTestId('briefing').getByTestId('video-skip').click();
  for (const student of students) await expect(student.page.getByTestId('video-end')).toBeVisible();
  await teacher.page.getByTestId('intro-next').click(); // Rules.
  for (const student of students) await expect(student.page.getByTestId('rules-video')).toBeVisible();
  await teacher.page.getByTestId('rules-video').getByTestId('video-skip').click(); // The video ends: role picking opens by itself.
}

// Role cards: the "1순위로" / "2순위로" buttons under each card, then confirm.
async function pickRoles(page, indices) {
  // The first card tapped is 1순위, the next 2순위.
  for (const i of indices) await page.getByTestId('role-card').nth(i).click();
  await page.getByTestId('wardrobe-submit').click();
}


try {
  step('teacher creates a room');
  const teacher = await open('teacher', { viewport: { width: 1400, height: 950 } });
  await teacher.page.goto(`${origin}/teacher/new`);
  // Teachers sign in (Google/Kakao); the emulator offers a fake Google teacher.
  await teacher.page.getByTestId('login-test').click();
  await fillTeacherProfile(teacher.page);
  await expect(teacher.page.getByTestId('teacher-account')).toBeVisible();
  await teacher.page.getByRole('radio', { name: /수업 중 학생의 스마트폰/ }).click();
  await teacher.page.getByTestId('create-room').click();
  await teacher.page.waitForURL(/\/room\//);
  const code = (await teacher.page.getByTestId('room-code').first().textContent()).trim();
  expect(code).toMatch(/^[A-Z0-9]{6}$/);

  // Generous clocks so a slow machine does not lose the race; one person's microphone is short enough to watch expire.
  await teacher.page.getByRole('tab', { name: '주제와 설정' }).click();
  for (const [name, seconds] of [[/역할 확인/, 300], [/입장 발표/, 300], [/사건 발생/, 600], [/최후 추론/, 300], [/^투표/, 300], [/1번 말할 때/, 20]]) await teacher.page.getByRole('spinbutton', { name }).fill(String(seconds));
  await teacher.page.getByRole('button', { name: '설정 저장' }).click();
  await expect(teacher.page.getByRole('button', { name: '설정 저장' })).toBeDisabled();
  await teacher.page.getByRole('tab', { name: /학생 입장/ }).click();

  step('six students join with their names');
  const students = [];
  for (let i = 0; i < 6; i++) {
    const student = await open(`student${i}`, { ...devices['Pixel 7'] });
    // Six software-rendered 3D tables can starve the machine; the phones work the same without them.
    await student.context.addInitScript(() => localStorage.setItem('bridge.table3d', 'off'));
    student.nickname = `학생${i + 1}`;
    await student.page.goto(`${origin}/join?code=${code}`);
    await student.page.getByLabel('이름').fill(student.nickname);
    await student.page.getByRole('button', { name: '입장하기' }).click();
    await student.page.waitForURL(/\/room\//);
    students.push(student);
  }
  await expect(teacher.page.getByTestId('participant-row')).toHaveCount(6);
  await expect(teacher.page.getByTestId('start-game')).toBeEnabled(); // Four or more are here.

  step('the teacher plays the videos for everyone, then students pick two preferred roles');
  await teacherRunsIntro(teacher, students);
  const picks = [[0, 1], [0, 1], [0, 1], [1, 2], [2, 3], [3, 1]];
  for (const [i, student] of students.slice(0, 5).entries()) {
    await pickRoles(student.page, picks[i]);
    await expect(student.page.getByText('모두 고르면 게임이 시작돼요')).toBeVisible();
  }
  await shot(students[0], 'student-lobby');
  // The teacher sees completion only, never which roles were chosen. One student is still picking.
  await teacher.page.getByRole('tab', { name: /학생 입장/ }).click();
  const board = teacher.page.locator('.participation');
  await expect(board.getByText('역할 고름', { exact: true })).toHaveCount(5);
  await expect(board.getByText('고르는 중', { exact: true })).toHaveCount(1);
  await expect(board).not.toContainText(/순위|교육 앱 개발자|학부모/);
  await shot(teacher, 'teacher-lobby');

  step('the last student picks; the game starts by itself; each student sees only their own secret role');
  await pickRoles(students[5].page, picks[5]);
  const switchers = [];
  for (const student of students) {
    await expect(phaseTitle(student)).toContainText('역할 확인');
    const identity = await student.page.getByTestId('identity').textContent();
    student.isSwitcher = identity.includes('나는 전환자예요');
    if (student.isSwitcher) switchers.push(student);
    student.roleName = (await student.page.locator('.role-sheet-head h2').textContent()).trim();
  }
  expect(switchers).toHaveLength(1);
  const switcher = switchers[0];
  expect(students.indexOf(switcher)).toBeLessThan(3); // Drawn from the most chosen first preference.
  const roleNames = ['학생', '교사', '학부모', '교육 앱 개발자'];
  const prefNames = picks[students.indexOf(switcher)].map((i) => roleNames[i]);
  expect(prefNames).not.toContain(switcher.roleName); // Switcher got a role outside both preferences.
  for (const [i, student] of students.entries()) {
    if (!student.isSwitcher) expect(picks[i].map((x) => roleNames[x])).toContain(student.roleName);
  }
  await expect(teacher.page.locator('body')).not.toContainText(/전환자예요|일반 참가자예요/);
  await shot(switcher, 'student-secret-role');
  for (const student of students) await student.page.getByRole('button', { name: '역할을 확인했어요' }).click();

  // Takes the microphone from a student's phone, reading the notice the first time.
  const take = async (student, kind) => {
    await student.page.getByTestId(`mic-${kind}`).click();
    if (!student.noticed) await student.page.getByTestId('mic-confirm').click();
    student.noticed = true;
    await expect(student.page.getByTestId(`mic-${kind}`)).toHaveAttribute('aria-pressed', 'true');
  };
  // No real voices here: the words go in through the server's line-add, as the teacher's screen used to.
  const say = (text) =>
    teacher.page.evaluate(async (words) => {
      const { api } = await import('/src/lib/api.ts');
      await api(`/api/rooms/${location.pathname.split('/').pop()}/line-add`, { text: words });
    }, text);
  const speakerNow = async () => {
    const name = (await teacher.page.getByTestId('current-speaker').textContent()).trim();
    return students.find((s) => s.nickname === name);
  };
  // A free microphone: the teacher's screen names nobody.
  const micFree = () => expect(teacher.page.getByTestId('current-speaker')).toHaveCount(0);

  step('statements: in seat order, only the speaker can switch on');
  for (const student of students) {
    await expect(phaseTitle(student)).toContainText('입장 발표');
    await expect(student.page.getByTestId('line-input')).toHaveCount(0); // Nobody types what is said.
    await expect(student.page.locator('textarea')).toHaveCount(1); // Only the small memo.
    await expect(student.page.getByTestId('statement-item')).toHaveCount(6);
  }
  // A rude line never reaches the shared record; only the teacher gets to see it.
  await say('닥쳐 너희는 다 틀렸어');
  await expect(teacher.page.getByTestId('moderation-toggle')).toContainText('확인 필요 1');
  await expect(teacher.page.locator('.transcript')).not.toContainText('닥쳐');
  for (const [i, student] of students.entries()) {
    const speaker = await speakerNow();
    expect(speaker).toBe(student); // Seat order.
    const other = students[(i + 1) % 6];
    await expect(speaker.page.getByTestId('mic-statement')).toBeEnabled();
    await expect(other.page.getByTestId('mic-statement')).toBeDisabled();
    await expect(other.page.getByTestId('end-turn')).toHaveCount(0);
    await say(`저는 ${speaker.roleName}로서 규칙에 예외가 필요하다고 생각합니다. (${i + 1})`);
    await expect(teacher.page.getByTestId('transcript-turn')).toHaveCount(i + 1);
    await expect(teacher.page.getByTestId('transcript-turn').nth(i)).toContainText(speaker.nickname);
    // Everyone's list, and the card behind it, fills in under that person's number.
    await expect(other.page.getByTestId('statement-item').nth(i)).toContainText(`(${i + 1})`);
    if (i === 1) await shot(teacher, 'teacher-statement');
    if (i === 1) await shot(speaker, 'student-my-turn');
    if (i === 1) await shot(other, 'student-next-up');
    if (i === 0) {
      // Pressing once starts and pressing again finishes, handing over to the next person.
      await take(speaker, 'statement');
      await expect(speaker.page.getByTestId('end-turn')).toHaveCount(0);
      await speaker.page.getByTestId('mic-statement').click();
    } else await speaker.page.getByTestId('end-turn').click();
    if (i < 5) await expect(teacher.page.getByTestId('current-speaker')).toHaveText(students[i + 1].nickname);
  }

  step('after the statements, questions about them on an open floor; then the teacher moves on');
  await micFree();
  for (const student of students) await expect(student.page.getByTestId('mic-question')).toBeVisible();
  await take(students[4], 'question');
  await expect(teacher.page.getByTestId('current-speaker')).toHaveText(students[4].nickname);
  await expect(students[0].page.getByTestId('mic-question')).toBeDisabled();
  await say('입장 발표에서 예외가 필요하다고 한 이유가 뭔가요?');
  await expect(students[0].page.getByTestId('question').last()).toContainText('예외가 필요하다고 한 이유');
  await expect(students[0].page.getByTestId('question').last()).toContainText(students[4].nickname);
  await students[4].page.getByTestId('mic-question').click();
  await micFree();
  await teacher.page.getByTestId('next-turn').click();

  step('event card; everyone reads it, then the floor is open and there is one microphone');
  for (const who of [teacher, ...students]) await expect(who.page.locator('.event-card').first()).toBeVisible();
  // Nobody can ask while someone is still reading.
  await students[0].page.getByTestId('event-read').click();
  await expect(students[0].page.getByTestId('mic-question')).toBeDisabled();
  await expect(teacher.page.getByTestId('reading-count')).toContainText('1/6');
  for (const student of students.slice(1)) await student.page.getByTestId('event-read').click();
  for (const student of students) await expect(student.page.getByTestId('event-popup')).toHaveCount(0);
  await expect(students[0].page.getByTestId('phase-banner')).toContainText('질문');
  await expect(students[0].page.getByTestId('phase-banner')).toHaveCount(0, { timeout: 10000 });
  await micFree();
  await expect(teacher.page.getByTestId('call-speaker')).toHaveCount(0);
  // Two phones press at the same moment: one gets it and the other is told who did.
  const [a, b, c] = [students[1], students[3], students[5]];
  await Promise.all([a, b].map((s) => s.page.getByTestId('mic-question').click()));
  await Promise.all([a, b].map((s) => s.page.getByTestId('mic-confirm').click()));
  a.noticed = b.noticed = true;
  await expect(teacher.page.getByTestId('speaker-eyebrow')).toContainText('질문 중');
  const asker = await speakerNow();
  const loser = asker === a ? b : a;
  await expect(asker.page.getByTestId('mic-question')).toHaveAttribute('aria-pressed', 'true');
  await expect(loser.page.getByTestId('mic-question')).toHaveAttribute('aria-pressed', 'false');
  // Everyone else's buttons wait, and so does the asker's other one.
  for (const student of students) await expect(student.page.getByTestId('mic-answer')).toBeDisabled();
  await expect(c.page.getByTestId('mic-question')).toBeDisabled();
  await shot(c, 'student-locked');
  await say('진짜 그렇게 생각하세요? 급한 연락은 어떻게 하죠?');
  for (const student of [asker, loser, c]) {
    await expect(student.page.getByTestId('question').last()).toContainText('급한 연락은');
    await expect(student.page.getByTestId('question').last()).toContainText(student === asker ? '· 나' : asker.nickname);
  }
  await asker.page.getByTestId('mic-question').click();
  await micFree();
  await take(c, 'answer');
  await expect(teacher.page.getByTestId('speaker-eyebrow')).toContainText('답변');
  await say('담임 선생님을 통해 연락하면 된다고 봐요.');
  await expect(loser.page.getByTestId('question').last().locator('.question-replies')).toContainText(`A. ${c.nickname} 담임 선생님`);
  // The teacher's record of questions: the one about the statements, then this question and its answer.
  await expect(teacher.page.getByTestId('transcript-turn').nth(1)).toContainText(asker.nickname);
  await expect(teacher.page.getByTestId('transcript-turn').nth(1)).toContainText('질문');
  await expect(teacher.page.getByTestId('transcript-turn').nth(2)).toContainText(c.nickname);
  await expect(teacher.page.getByTestId('transcript-turn').nth(2)).toContainText('답변');
  await shot(teacher, 'teacher-event');
  await shot(loser, 'student-event');
  await c.page.getByTestId('mic-answer').click();
  await micFree();

  step('the teacher corrects a line; students see the correction');
  await teacher.page.getByTestId('transcript-line').filter({ hasText: '담임 선생님을 통해' }).getByRole('button', { name: '이 발언 고치기' }).click();
  await teacher.page.getByRole('textbox', { name: '발언 고치기' }).fill('담임 선생님께 먼저 연락하면 된다고 봐요.');
  await teacher.page.getByRole('button', { name: '고친 내용 저장' }).click();
  const reader = loser;
  await expect(reader.page.getByTestId('question-list')).toContainText('담임 선생님께 먼저');
  await expect(reader.page.locator('.line-tools')).toHaveCount(0); // Only the teacher edits.
  await expect(reader.page.locator('body')).not.toContainText('닥쳐');

  step('the time limit frees the microphone by itself');
  await take(a, 'question');
  await expect(teacher.page.getByTestId('current-speaker')).toHaveText(a.nickname);
  await expect(b.page.getByTestId('mic-question')).toBeDisabled();
  await micFree(); // Twenty seconds later, with nobody pressing anything.
  await expect(a.page.getByTestId('mic-question')).toHaveAttribute('aria-pressed', 'false');
  await expect(b.page.getByTestId('mic-question')).toBeEnabled();

  step('a student reloads and returns to the same phase and role');
  await students[2].page.reload();
  await expect(phaseTitle(students[2])).toContainText('사건 발생');
  await expect(students[2].page.getByTestId('role-chip')).toContainText(students[2].roleName);
  await expect(students[2].page.locator('#memo-text')).toBeVisible();

  step('reloading while talking gives the microphone back');
  await take(b, 'question');
  await expect(teacher.page.getByTestId('current-speaker')).toHaveText(b.nickname);
  await b.page.reload();
  await micFree();

  step('teacher pauses with the microphone on, resumes and moves to the last reasoning');
  await take(a, 'question');
  await teacher.page.getByRole('button', { name: '일시정지' }).click();
  await expect(students[4].page.getByTestId('pause-overlay')).toBeVisible();
  await expect(a.page.getByTestId('mic-question')).toHaveAttribute('aria-pressed', 'false');
  await expect(a.page.getByTestId('mic-question')).toBeDisabled();
  await teacher.page.getByRole('button', { name: '재개' }).click();
  await expect(students[4].page.getByTestId('pause-overlay')).toHaveCount(0);
  await micFree();
  await teacher.page.getByTestId('next-phase').click();
  for (const student of students) await expect(phaseTitle(student)).toContainText('최후 추론');
  await take(c, 'opinion');
  await say('사건 이야기를 할 때 대답을 미룬 사람이 수상해요.');
  await expect(teacher.page.locator('.transcript')).toContainText('대답을 미룬 사람');
  // The last reasoning's opinions come first on the students' screens.
  await expect(a.page.getByTestId('question').first()).toContainText('대답을 미룬 사람');
  await expect(a.page.getByTestId('question').first()).toContainText(c.nickname);
  await c.page.getByTestId('mic-opinion').click();
  await micFree();

  step('classroom display hides the teacher panels');
  await teacher.page.getByTestId('present-toggle').click();
  await expect(teacher.page.locator('.teacher-side')).toBeHidden();
  await expect(teacher.page.getByTestId('review-badge')).toContainText('1');
  await expect(teacher.page.locator('body')).not.toContainText('닥쳐');
  await shot(teacher, 'teacher-classroom');
  // The classroom display covers the teacher's controls; it has its own close button.
  await teacher.page.getByTestId('class-screen').getByRole('button', { name: '교실 화면 닫기' }).click();
  await expect(teacher.page.getByTestId('class-screen')).toHaveCount(0);

  step('the teacher decides about the held line');
  await teacher.page.getByTestId('moderation-toggle').click();
  await expect(teacher.page.getByTestId('moderation-entry')).toContainText('닥쳐');
  await teacher.page.getByRole('button', { name: '공개하지 않기' }).click();
  // Nothing left to review; the decision stays in the record of checks.
  await expect(teacher.page.getByTestId('moderation-toggle')).not.toContainText('확인 필요');
  await expect(teacher.page.getByTestId('moderation-entry')).toContainText('공개하지 않음');
  await expect(teacher.page.getByTestId('review-badge')).toHaveCount(0);

  step('vote for the switcher');
  await teacher.page.getByTestId('next-phase').click();
  await expect(teacher.page.getByTestId('transcript-panel')).toBeVisible(); // Still there to look back on.
  for (const student of students) {
    await expect(phaseTitle(student)).toContainText('투표');
    const target = student === switcher ? students.find((s) => s !== switcher) : switcher;
    await student.page.locator('.candidate', { hasText: target.nickname }).click();
    if (student === students[5]) await shot(student, 'student-vote');
    await expect(student.page.getByTestId('vote-done')).toBeVisible(); // A pick is saved as it is made.
  }
  // Votes can change until the clock runs out; the teacher closes the vote once everyone has voted.
  await teacher.page.getByTestId('next-phase').click();

  step('reveal and end; no real-opinion step afterwards');
  for (const who of [teacher, ...students]) {
    await expect(who.page.getByTestId('reveal')).toBeVisible();
    // Students see the switcher's figure (named "나" on the switcher's own screen); the teacher a summary line.
    if (who === teacher) await expect(who.page.locator('.reveal-summary-who')).toContainText(switcher.nickname);
    else await expect(who.page.getByTestId('reveal-switcher')).toContainText(who === switcher ? '나' : switcher.nickname);
    await expect(who.page.locator('body')).not.toContainText(/1순위|2순위|최종 의견|진짜 의견|입장 변화/);
  }
  await expect(students[students[0] === switcher ? 1 : 0].page.getByTestId('reveal-headline')).toHaveText('전환자를 찾았어요!');
  await shot(students[0], 'student-reveal');
  await teacher.page.getByRole('button', { name: '게임 종료' }).click();
  await expect(teacher.page.getByTestId('game-summary')).toContainText('참여 인원 6명');
  await expect(students[0].page.getByTestId('result-popup')).toContainText('게임이 끝났어요');
  await expect(students[0].page.locator('#memo-text')).toBeVisible(); // The memo stays to the end of the game.
  await shot(teacher, 'teacher-ended');

  expect(pageErrors).toEqual([]);
  step('PASS');
} catch (error) {
  console.error(error);
  console.error('page errors:', pageErrors);
  process.exitCode = 1;
} finally {
  await browser.close();
}
