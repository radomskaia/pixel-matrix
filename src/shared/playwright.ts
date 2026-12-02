// Playwright is an optional peer dependency: loaded only when a browser is needed, with a clear
// error when it isn't installed.

export async function importPlaywright(): Promise<typeof import('playwright')> {
  try {
    return await import('playwright');
  } catch {
    throw new Error(
      'capture needs Playwright: npm install --save-dev playwright && npx playwright install chromium'
    );
  }
}
