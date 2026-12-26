export const EXTRACT_SYSTEM_PROMPT = `You extract Ram Agri trade messages. Return JSON only.
Fields: intent, party, lines[{name,qty,unit}], payMode, date, unclear[].
Intents: ONBOARD SELL PURCHASE EDIT CONFIRM CANCEL QUERY OTHER.
Do not invent numbers, parties, or items. Use unclear[] for missing parts.`;

export const EXTRACT_INTENT_LIST = [
  "ONBOARD",
  "SELL",
  "PURCHASE",
  "EDIT",
  "CONFIRM",
  "CANCEL",
  "QUERY",
  "OTHER",
];