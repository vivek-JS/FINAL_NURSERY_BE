/**
 * Render HTML string to PDF buffer via headless Chrome (Puppeteer).
 * Set PUPPETEER_EXECUTABLE_PATH for custom Chrome, or SKIP_PUPPETEER_PDF=1 to use PDFKit fallback.
 */
import { pdfFontCss } from "../../shared/dispatch-documents/pdfFonts.js";

let browserPromise = null;

async function getBrowser() {
  if (process.env.SKIP_PUPPETEER_PDF === "1") return null;
  if (!browserPromise) {
    browserPromise = (async () => {
      const puppeteer = await import("puppeteer");
      const executablePath = process.env.PUPPETEER_EXECUTABLE_PATH || undefined;
      const browser = await puppeteer.default.launch({
        headless: true,
        args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
        ...(executablePath ? { executablePath } : {}),
      });
      browser.on("disconnected", () => {
        browserPromise = null;
      });
      return browser;
    })().catch((err) => {
      browserPromise = null;
      throw err;
    });
  }
  return browserPromise;
}

/**
 * @param {string} html — full HTML document
 * @param {{ format?: string, width?: string, height?: string, margin?: object, fitContentHeight?: boolean }} [opts]
 *   fitContentHeight: with `width`, sizes the page height to the rendered content (thermal rolls).
 * @returns {Promise<Buffer>}
 */
function withEmbeddedFonts(html) {
  const style = `<style>${pdfFontCss()}</style>`;
  if (typeof html === "string" && html.includes("</head>")) {
    return html.replace("</head>", `${style}</head>`);
  }
  return `${style}${html || ""}`;
}

async function renderHtml(browser, html, opts) {
  const page = await browser.newPage();
  try {
    // Inline HTML (no remote assets) — networkidle0 waits ~500ms+ for idle and often stalls.
    await page.setContent(withEmbeddedFonts(html), { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.evaluate(() => document.fonts.ready);
    const pdfOpts = {
      printBackground: true,
      preferCSSPageSize: true,
      margin: opts.margin ?? { top: "0", right: "0", bottom: "0", left: "0" },
    };
    if (opts.width && opts.fitContentHeight) {
      const px = await page.evaluate(() => Math.ceil(document.documentElement.scrollHeight));
      pdfOpts.preferCSSPageSize = false;
      pdfOpts.width = opts.width;
      pdfOpts.height = `${Math.ceil((px * 25.4) / 96) + 4}mm`;
    } else if (opts.width && opts.height) {
      pdfOpts.width = opts.width;
      pdfOpts.height = opts.height;
    } else {
      pdfOpts.format = opts.format || "A4";
    }
    const buf = await page.pdf(pdfOpts);
    return Buffer.from(buf);
  } finally {
    await page.close();
  }
}

export async function htmlToPdfBuffer(html, opts = {}) {
  const browser = await getBrowser();
  if (!browser) {
    throw new Error("Puppeteer unavailable (SKIP_PUPPETEER_PDF=1)");
  }
  try {
    return await renderHtml(browser, html, opts);
  } catch (error) {
    const message = String(error?.message || "");
    if (!/Target closed|Session closed|Browser closed|Protocol error/i.test(message)) throw error;
    browserPromise = null;
    const fresh = await getBrowser();
    if (!fresh) throw error;
    return renderHtml(fresh, html, opts);
  }
}

export async function closePdfBrowser() {
  if (browserPromise) {
    try {
      const b = await browserPromise;
      await b.close();
    } catch {
      /* ignore */
    }
    browserPromise = null;
  }
}
