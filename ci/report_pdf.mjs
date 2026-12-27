// Shared helper: renders a small built-up HTML body into a one-page-style
// PDF report, using the SAME Playwright/chromium every CI script already
// depends on -- so no new PDF library gets added just for this. Every
// workflow's summary job (tbc-check, backtest's aggregate, custom routing
// search's aggregate) calls this once at the end to produce one downloadable
// file, in addition to the existing $GITHUB_STEP_SUMMARY markdown (which
// stays, since it's free to read right on the run page -- the PDF is for
// keeping/sharing/attaching, not a replacement).
import { chromium } from 'playwright';

const CSS = `
  body { font-family: -apple-system, "Helvetica Neue", Helvetica, Arial, sans-serif;
         color: #222; margin: 36px 40px; font-size: 12px; }
  h1 { color: #1b2a4a; font-size: 20px; margin: 0 0 2px; }
  .subtitle { color: #5a5f6b; font-size: 10.5px; margin-bottom: 16px; }
  h2 { color: #1b2a4a; font-size: 13.5px; margin: 20px 0 8px; border-bottom: 1px solid #d8d3c4; padding-bottom: 3px; }
  table { border-collapse: collapse; width: 100%; margin: 6px 0 14px; font-size: 10.5px; }
  th, td { border: 1px solid #d8d3c4; padding: 5px 8px; text-align: left; }
  th { background: #1b2a4a; color: #fff; }
  tr:nth-child(even) td { background: #f3f1ea; }
  .warn { background: #fff3cd; border: 1px solid #e0b64a; padding: 8px 12px; border-radius: 4px; margin-bottom: 12px; font-size: 11px; }
  .fail { color: #a23; font-weight: bold; }
  .ok { color: #2a7; font-weight: bold; }
  code, .mono { font-family: ui-monospace, "SF Mono", Menlo, monospace; background: #f3f1ea; padding: 1px 4px; border-radius: 3px; font-size: 10px; }
  .foot { color: #8a8f99; font-size: 9px; margin-top: 18px; border-top: 1px solid #d8d3c4; padding-top: 6px; }
  ul { margin: 4px 0; padding-left: 20px; }
`;

export async function renderReportPdf({ title, subtitle, bodyHtml, footer, outPath }) {
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${CSS}</style></head><body>
    <h1>${title}</h1>
    ${subtitle ? `<div class="subtitle">${subtitle}</div>` : ''}
    ${bodyHtml}
    ${footer ? `<div class="foot">${footer}</div>` : ''}
  </body></html>`;

  // Same fix as ci/multi_year_backtest.mjs -- a real CI failure traced to
  // "Target crashed" there (Chromium's renderer exhausting Linux CI's
  // default /dev/shm). This script's renders are small/short-lived so it's
  // a much lower-risk spot, but there's no reason to leave it unprotected.
  const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    await page.pdf({
      path: outPath,
      format: 'Letter',
      printBackground: true,
      margin: { top: '0.5in', bottom: '0.5in', left: '0.5in', right: '0.5in' },
    });
  } finally {
    await browser.close();
  }
}

export function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
