/**
 * Landscape PDF of the dealer commission sheet.
 */
import { htmlToPdfBuffer } from "./htmlToPdf.service.js";
import { formatCommissionRange } from "./whatsappCommissionParser.service.js";

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtDay(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
  }).formatToParts(date);
  const day = parts.find((part) => part.type === "day")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const year = parts.find((part) => part.type === "year")?.value;
  return `${day}-${month}-${year}`;
}

function fmtNum(value) {
  return String(Math.round((Number(value) || 0) * 100) / 100);
}

function paymentLine(payment) {
  return `<div>${esc([fmtNum(payment.amount), payment.mode, fmtDay(payment.date)].filter(Boolean).join(" "))}</div>`;
}

function rowHtml(row) {
  return `<tr>
    <td>${esc(fmtDay(row.date))}</td>
    <td>${esc(row.orderId)}</td>
    <td>${esc(row.status || "—")}</td>
    <td>${esc(row.dcNumber || "—")}</td>
    <td>${esc(row.farmerName)}</td>
    <td>${esc(row.village)}</td>
    <td>${esc(row.variety)}</td>
    <td>${fmtNum(row.quantity)}</td>
    <td>${fmtNum(row.rate)}</td>
    <td>${fmtNum(row.invoiceAmount)}</td>
    <td>${fmtNum(row.paidAmount)}</td>
    <td class="pay">${(row.payments || []).map(paymentLine).join("") || "—"}</td>
    <td class="${row.balanceAmount > 0 ? "due" : ""}">${fmtNum(row.balanceAmount)}</td>
    <td>${fmtNum(row.expectedCommission)}</td>
    <td>${fmtNum(row.actualCommission)}</td>
    <td>${fmtNum(row.incentive)}</td>
  </tr>`;
}

export function buildCommissionSheetPdfHtml(sheet) {
  const rows = sheet?.rows || [];
  const totals = sheet?.totals || {};
  const dealerName = sheet?.dealerName || "Dealer";
  const startDate = sheet?.period?.startDate;
  const endDate = sheet?.period?.endDate;
  const range = startDate && endDate ? formatCommissionRange(startDate, endDate) : "";

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Commission sheet - ${esc(dealerName)}</title>
  <style>
    * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    body { font-family: Calibri, Carlito, "Noto Sans Devanagari", Arial, sans-serif; color: #000; background: #fff; margin: 16px; font-size: 11px; }
    table { border-collapse: collapse; }
    td, th { border: 1px solid #000; padding: 2px 4px; text-align: center; vertical-align: middle; }
    .sheet { width: 100%; border: 2px solid #000; }
    .sheet .title { background: #4a452a; color: #fff; font-size: 20px; font-weight: 700; padding: 4px; }
    .sheet .range { background: #4a452a; color: #fff; font-size: 13px; font-weight: 700; padding: 3px; }
    .sheet .a { background: #31849b; color: #fff; }
    .sheet .b { background: #6d5b8a; color: #fff; }
    .pay { white-space: nowrap; line-height: 1.45; }
    .due { color: #c00000; font-weight: 700; }
    tr, .summary { break-inside: avoid; }
    .summary { display: flex; gap: 24px; margin: 24px 24px 0; }
    .summary table { flex: 1; border: 2px solid #000; }
    .summary td { padding: 7px; width: 50%; border: 2px solid #000; }
    @page { size: A4 landscape; margin: 8mm; }
    @media print { body { margin: 0; } }
  </style>
</head>
<body>
  <table class="sheet">
    <thead>
      <tr><th class="title" colspan="16">${esc(dealerName)}</th></tr>
      ${range ? `<tr><th class="range" colspan="16">${esc(range)}</th></tr>` : ""}
      <tr>
        <th class="a">DATE</th>
        <th class="a">ORDER</th>
        <th class="a">STATUS</th>
        <th class="a">DC</th>
        <th class="a">FARMER'S NAME</th>
        <th class="a">Village</th>
        <th class="a">VARIETY</th>
        <th class="b">QTY</th>
        <th class="b">RATE</th>
        <th class="b">INVOICE AMOUNT</th>
        <th class="b">PAID AMOUNT</th>
        <th class="b">PAYMENT DETAILS</th>
        <th class="b">BALANCE AMOUNT</th>
        <th class="b">COMMISSION EXPECTED</th>
        <th class="b">COMMISSION ACTUAL</th>
        <th class="b">Incentive</th>
      </tr>
    </thead>
    <tbody>${
      rows.map(rowHtml).join("") ||
      '<tr><td colspan="16" style="padding:16px">No dispatched orders in this period.</td></tr>'
    }</tbody>
  </table>
  <div class="summary">
    <table>
      <tr><td>Expected</td><td>${fmtNum(totals.expectedCommission)}</td></tr>
      <tr><td>Actual</td><td>${fmtNum(totals.actualCommission)}</td></tr>
      <tr><td>Total Incentive</td><td>${fmtNum(totals.totalIncentive)}</td></tr>
      <tr><td>Bal. Not Paid.</td><td>${fmtNum(totals.heldIncentive)}</td></tr>
      <tr><td>Rem. Payable Amount</td><td><b>${fmtNum(totals.payableIncentive)}</b></td></tr>
      <tr><td>Total balance</td><td>${fmtNum(totals.balanceAmount)}</td></tr>
    </table>
    <table>
      <tr><td>Name</td><td>${esc(dealerName)}</td></tr>
      <tr><td>Orders dispatched</td><td>${fmtNum(totals.orders)}</td></tr>
    </table>
  </div>
</body>
</html>`;
}

export async function renderCommissionSheetPdf(sheet) {
  const html = buildCommissionSheetPdfHtml(sheet);
  return htmlToPdfBuffer(html);
}

export function commissionPdfFileName(dealerName, startDate, endDate) {
  const safe = String(dealerName || "Dealer")
    .replace(/[^\w]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  const range = formatCommissionRange(startDate, endDate).replace(/\s+/g, "");
  return `Commission-${safe || "Dealer"}-${range || "sheet"}.pdf`;
}
