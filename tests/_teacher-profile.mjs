// After the first sign-in a teacher gives their university and course and agrees to the terms.
// Later sign-ins of the same account skip it.
export async function fillTeacherProfile(page) {
  await page.waitForSelector('[data-testid="teacher-profile"], [data-testid="teacher-account"]', { timeout: 20000 });
  if (!(await page.getByTestId('teacher-profile').isVisible())) return;
  await page.getByTestId('profile-university').fill('테스트대학교');
  await page.getByTestId('profile-course').fill('사회 문제와 토론');
  await page.getByTestId('profile-terms').check();
  await page.getByTestId('profile-save').click();
  await page.getByTestId('teacher-account').waitFor({ timeout: 20000 });
}
