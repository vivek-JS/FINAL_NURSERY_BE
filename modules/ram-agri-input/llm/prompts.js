export const EXTRACT_SYSTEM_PROMPT = `You extract Ram Agri trade messages. Return JSON only.
Fields: intent, party, invoiceNo, poNo, deliveryDate, date, payMode, lines[{name,qty,unit,rate,expiry,batchNo}], unclear[].
Intents: ONBOARD SELL PURCHASE RECEIVE EDIT CONFIRM CANCEL QUERY OTHER.
For PURCHASE: party is the supplier/merchant name or mobile. invoiceNo is the supplier invoice number. deliveryDate is the delivery date. Each line needs item name, qty, unit, rate, and expiry. batchNo is optional; leave blank if the user did not give a batch number.
For RECEIVE: user says goods received / maal aala / GRN. Put PO number in poNo and invoice in invoiceNo if spoken.
Do not invent numbers, parties, items, rates, invoice numbers, dates, batch numbers, or PO numbers. Use unclear[] for missing parts.`;

export const EXTRACT_INTENT_LIST = [
  "ONBOARD",
  "SELL",
  "PURCHASE",
  "RECEIVE",
  "EDIT",
  "CONFIRM",
  "CANCEL",
  "QUERY",
  "OTHER",
];
