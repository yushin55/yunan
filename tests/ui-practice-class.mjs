import { chromium, devices, expect as baseExpect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

// Practice with several groups, offline: the board of every group, one group started on its own, the
// class controls, a group's own teacher screen and back, the player's group as a student (its start
// starts the others), points from computer players, a reload, a phone-sized board, and starting over.
// Needs only the web server.
const expect = baseExpect.configure({ timeout: 30000 });
const origin = process.env.BRIDGE_UI_URL || 'http://localhost:5173';
const browser = await chromium.launch({ headless: true });
await mkdir('artifacts', { recursive: true });
const errors = [];

async function open(options) {
  const context = await browser.newContext(options);
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
  await context.addInitScript(() => localStorage.setItem('bridge.table3d', 'off'));
  const page = await context.newPage();
  // On entering a room the microphone's permission is offered first; these tests keep the in-game ask.
  await page.addLocatorHandler(page.getByTestId('mic-prep'), () => page.getByTestId('mic-prep-later').click());
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  // Practice must not reach the API or Firebase.
  page.on('request', (r) => {
    if (/:(8000|8080|9099)\/|identitytoolkit|firestore\.googleapis/.test(r.url())) errors.push(`network: ${r.url()}`);
  });
  return page;
}

// As in ui-practice.mjs: the briefing and the rules unlock role picking.
async function brief(page) {
  await page.getByTestId('briefing-play').click();
  for (let i = 0; i < 12 && !(await page.getByTestId('video-end').count()); i++) await page.getByTestId('briefing-next').click({ force: true });
  await page.getByTestId('video-next').click();
  await page.getByTestId('rules-play').click();
  await page.getByTestId('video-skip').click({ force: true });
  await page.getByTestId('video-next').click();
}

try {
  console.log('a practice class of three groups opens on the board of every group');
  const page = await open({ viewport: { width: 1400, height: 950 } });
  await page.goto(`${origin}/practice`);
  await page.getByRole('radio', { name: /학교 내 CCTV/ }).click();
  await page.getByTestId('practice-group-count').getByText('3모둠').click();
  await page.getByTestId('practice-teacher-setup').click();
  const cards = page.getByTestId('group-card');
  await expect(page.getByTestId('class-board')).toBeVisible();
  await expect(cards).toHaveCount(3);
  for (const i of [0, 1, 2]) await expect(cards.nth(i)).toHaveAttribute('data-phase', 'lobby');
  await expect(cards.nth(0).getByTestId('group-mine')).toBeVisible();
  await expect(cards.nth(0).getByTestId('group-count')).toContainText('6/8명 · 역할 고름 5');
  await expect(cards.nth(1).getByTestId('group-count')).toContainText('6/8명 · 역할 고름 6');
  await expect(page.getByTestId('class-intro-waiting')).toHaveCount(0); // No videos to send in practice.

  console.log('one group starts on its own; the class has no start, pause or resume');
  await cards.nth(1).getByTestId('group-start').click();
  await expect(cards.nth(1)).not.toHaveAttribute('data-phase', 'lobby');
  await expect(cards.nth(2)).toHaveAttribute('data-phase', 'lobby');
  for (const id of ['class-pause', 'class-resume', 'class-start']) await expect(page.getByTestId(id)).toHaveCount(0);
  // The player's group cannot start before the player has picked roles.
  await expect(cards.nth(0).getByTestId('group-start')).toBeDisabled();
  await cards.nth(2).getByTestId('group-start').click();
  await expect(cards.nth(2)).not.toHaveAttribute('data-phase', 'lobby');

  // Statements come first and earn no points (only questions and answers do), so look at how often they spoke.
  console.log('computer players speak; the board ranks everyone');
  const spoke = async () => (await page.getByTestId('class-points').locator('tbody tr td:nth-child(4)').allTextContents()).reduce((sum, text) => sum + Number.parseInt(text, 10), 0);
  await expect.poll(spoke, { timeout: 45000 }).toBeGreaterThan(0);
  await expect(page.getByTestId('class-points').locator('tbody tr')).toHaveCount(18);
  await page.screenshot({ path: 'artifacts/practice-class-board.png', fullPage: true });

  console.log("a group's own teacher screen says which group it is and leads back");
  await cards.nth(1).getByTestId('group-open').click();
  await expect(page.locator('.teacher-room')).toBeVisible();
  await expect(page.getByTestId('group-name')).toHaveText('2모둠');
  await page.screenshot({ path: 'artifacts/practice-class-group-teacher.png' });
  await page.getByTestId('back-to-class').click();
  await expect(cards).toHaveCount(3);

  console.log("the player's group as a student: picking roles starts it");
  await page.getByTestId('practice-class-student').click();
  await expect(page.getByTestId('my-group')).toHaveText('1모둠');
  await brief(page);
  for (const i of [0, 1]) await page.getByTestId('role-card').nth(i).click();
  await page.getByTestId('wardrobe-submit').click();
  await expect(page.getByTestId('phase-pill')).toContainText('역할 확인');
  await expect(page.getByTestId('my-points')).toHaveText('점수 0');
  await page.getByTestId('practice-view-toggle').click();
  await expect(page.getByTestId('group-name')).toHaveText('1모둠');
  await page.getByTestId('back-to-class').click();
  await expect(cards.nth(0)).not.toHaveAttribute('data-phase', 'lobby');

  console.log('the class survives a reload; on a phone the board fits the screen');
  await page.reload();
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(0)).not.toHaveAttribute('data-phase', 'lobby');
  const phone = await open({ ...devices['Pixel 7'] });
  await phone.goto(`${origin}/practice`);
  await phone.getByRole('radio', { name: /학교 내 CCTV/ }).click();
  await phone.getByTestId('practice-group-count').getByText('2모둠').click();
  await phone.getByTestId('practice-teacher-setup').click();
  await expect(phone.getByTestId('group-card')).toHaveCount(2);
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await phone.screenshot({ path: 'artifacts/practice-class-phone.png', fullPage: true });

  console.log('the teacher ends every group at any moment');
  await phone.getByTestId('group-card').nth(1).getByTestId('group-start').click();
  await expect(phone.getByTestId('group-card').nth(1)).not.toHaveAttribute('data-phase', 'lobby');
  await phone.getByTestId('class-end').click();
  for (const i of [0, 1]) await expect(phone.getByTestId('group-card').nth(i)).toHaveAttribute('data-phase', 'ended');
  await phone.getByTestId('practice-class-student').click();
  await expect(phone.getByTestId('ended-early')).toBeVisible();
  await expect(phone.getByTestId('reveal-switcher')).toHaveCount(0);
  await phone.screenshot({ path: 'artifacts/practice-class-ended-early.png', fullPage: true });
  await cards.nth(1).getByTestId('group-end').click();
  await expect(cards.nth(1)).toHaveAttribute('data-phase', 'ended');
  await expect(cards.nth(2)).not.toHaveAttribute('data-phase', 'ended');

  console.log('starting over goes back to the topic cards; one-group practice still works');
  await page.getByTestId('practice-class-restart').click();
  await expect(page.getByTestId('practice-start-setup')).toBeVisible();
  await page.getByRole('radio', { name: /학교 내 CCTV/ }).click();
  await page.getByTestId('practice-teacher-setup').click();
  await expect(page.locator('.teacher-room')).toBeVisible();
  await expect(page.getByTestId('class-board')).toHaveCount(0);
  await expect(page.getByTestId('back-to-class')).toHaveCount(0);

  if (errors.length) throw new Error(`errors:\n${errors.join('\n')}`);
  console.log('PASS practice class');
} finally {
  await browser.close();
}
