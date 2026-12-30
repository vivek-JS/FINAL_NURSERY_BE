/**
 * Invoice photo/PDF → structured bill fields.
 * Never writes to the database. Staff still confirm the PO.
 */
import { GoogleGenAI, Type } from "@google/genai";
import { getRamAgriLlmFallbackModel, getRamAgriLlmModel } from "../shared/config.js";
import { devanagariToAsciiDigits } from "../../../utility/devanagariNumerals.js";

const INVOICE_PROMPT = `You are reading a supplier tax invoice or delivery bill for an Indian fertilizer and seed store.
The bill may be printed or handwritten. Text may be English, Hindi, Marathi, or mixed. Digits may be Western or Devanagari.

Extract:
invoiceNumber: vendor bill or invoice number as printed. Empty string if not visible.
invoiceDate: bill date as YYYY-MM-DD. Empty string if not visible.
deliveryDate: delivery or goods date as YYYY-MM-DD if shown, otherwise the invoice date, otherwise empty.
supplierName: seller, mill, or shop name. Empty string if not visible.
lines: every product row you can see. For each row:
- name: item name as written, keep the script you see
- quantity: number of units, Western digits only
- unit: unit if written, such as kg, g, ltr, ml, bag, pkt, box, nos. Empty string if not written
- rate: price for one unit, Western digits only, no currency symbol. 0 if not visible
- amount: line total if written, Western digits only. 0 if not visible
- expiry: expiry or best-before as YYYY-MM-DD if printed on that row or the bill. Empty string if not visible
- batchNo: batch / lot number if printed. Empty string if not visible

Rules:
Return only JSON matching the schema.
Do not invent rows that are not on the bill.
Skip totals, tax, freight, discount, and round-off rows.
If handwriting is messy, still return the best reading of each row that has a name.
Convert Devanagari digits to 0-9 in numbers, dates, and the invoice number.`;

const INVOICE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    invoiceNumber: { type: Type.STRING },
    invoiceDate: { type: Type.STRING },
    deliveryDate: { type: Type.STRING },
    supplierName: { type: Type.STRING },
    lines: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING },
          quantity: { type: Type.NUMBER },
          unit: { type: Type.STRING },
          rate: { type: Type.NUMBER },
          amount: { type: Type.NUMBER },
          expiry: { type: Type.STRING },
          batchNo: { type: Type.STRING },
        },
      },
    },
  },
};

let geminiClient = null;

function geminiKey() {
  return String(process.env.GEMINI_API_KEY || "").trim();
}

function anthropicKey() {
  return String(process.env.ANTHROPIC_API_KEY || "").trim();
}

function getGemini() {
  const key = geminiKey();
  if (!key) return null;
  if (!geminiClient) geminiClient = new GoogleGenAI({ apiKey: key });
  return geminiClient;
}

function safeMime(mimeType) {
  const mime = String(mimeType || "").toLowerCase();
  if (mime === "image/jpg") return "image/jpeg";
  if (mime.startsWith("image/") || mime === "application/pdf") return mime;
  return "image/jpeg";
}

function parseJsonText(text) {
  const raw = String(text || "");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Could not read this bill. Try a clearer photo.");
  return JSON.parse(raw.slice(start, end + 1));
}

function cleanNumber(value) {
  const n = Number(devanagariToAsciiDigits(value));
  return Number.isFinite(n) ? n : 0;
}

export function normalizeInvoiceExtract(raw = {}) {
  const lines = Array.isArray(raw.lines) ? raw.lines : [];
  return {
    invoiceNumber: String(devanagariToAsciiDigits(raw.invoiceNumber || raw.invoiceNo || "") || "").trim(),
    invoiceDate: String(raw.invoiceDate || "").trim(),
    deliveryDate: String(raw.deliveryDate || raw.invoiceDate || "").trim(),
    supplierName: String(raw.supplierName || raw.party || "").trim(),
    lines: lines
      .map((row) => {
        const name = String(row?.name || "").trim();
        if (!name) return null;
        const quantity = cleanNumber(row.quantity ?? row.qty);
        let rate = cleanNumber(row.rate);
        const amount = cleanNumber(row.amount);
        if (!rate && amount && quantity) rate = Math.round((amount / quantity) * 100) / 100;
        return {
          name,
          quantity: quantity || 0,
          unit: String(row.unit || row.pack || "").trim(),
          rate,
          amount,
          expiry: String(row.expiry || row.expiryDate || "").trim(),
          batchNo: String(row.batchNo || row.batch || row.lotNo || "").trim(),
        };
      })
      .filter(Boolean),
  };
}

async function extractWithGemini(buffer, mimeType) {
  const ai = getGemini();
  if (!ai) return null;
  const response = await ai.models.generateContent({
    model: "gemini-2.5-flash",
    contents: [
      {
        inlineData: {
          mimeType: safeMime(mimeType),
          data: buffer.toString("base64"),
        },
      },
      INVOICE_PROMPT,
    ],
    config: {
      responseMimeType: "application/json",
      responseJsonSchema: INVOICE_SCHEMA,
      thinkingConfig: { thinkingBudget: 0 },
    },
  });
  const text = response?.text;
  if (!text || typeof text !== "string") throw new Error("Could not read this bill. Try a clearer photo.");
  return normalizeInvoiceExtract(parseJsonText(text));
}

async function extractWithAnthropic(buffer, mimeType) {
  const apiKey = anthropicKey();
  if (!apiKey) return null;
  const mime = safeMime(mimeType);
  const media =
    mime === "application/pdf"
      ? { type: "document", source: { type: "base64", media_type: mime, data: buffer.toString("base64") } }
      : { type: "image", source: { type: "base64", media_type: mime, data: buffer.toString("base64") } };

  for (const model of [getRamAgriLlmModel(), getRamAgriLlmFallbackModel()]) {
    try {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model,
          max_tokens: 2048,
          messages: [
            {
              role: "user",
              content: [media, { type: "text", text: `${INVOICE_PROMPT}\nReturn only JSON.` }],
            },
          ],
        }),
      });
      if (!res.ok) continue;
      const body = await res.json();
      const text = body?.content?.find((c) => c.type === "text")?.text || "";
      return normalizeInvoiceExtract(parseJsonText(text));
    } catch {
      /* try fallback model */
    }
  }
  return null;
}

/**
 * @param {Buffer} buffer
 * @param {string} mimeType
 */
export async function extractPurchaseInvoice(buffer, mimeType) {
  if (!buffer || !buffer.length) throw new Error("Invoice file is empty");
  if (!geminiKey() && !anthropicKey()) {
    throw new Error("Invoice OCR is not configured");
  }
  let lastError = null;
  try {
    const gemini = await extractWithGemini(buffer, mimeType);
    if (gemini) return gemini;
  } catch (err) {
    lastError = err;
  }
  try {
    const claude = await extractWithAnthropic(buffer, mimeType);
    if (claude) return claude;
  } catch (err) {
    lastError = err;
  }
  throw lastError || new Error("Could not read this bill. Try a clearer photo.");
}
