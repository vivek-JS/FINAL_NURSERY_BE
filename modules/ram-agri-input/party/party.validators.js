const MOBILE = /^\d{10}$/;
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/i;
const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/i;

export function normalizeMobile(raw) {
  const d = String(raw || "").replace(/\D/g, "");
  return d.length >= 10 ? d.slice(-10) : "";
}

export function validateMobile(m) {
  return MOBILE.test(m) ? null : "mobile";
}

export function validateIfsc(v) {
  const s = String(v || "").trim();
  if (!s) return "ifsc";
  return IFSC.test(s) ? null : "ifsc";
}

export function validateGstin(v) {
  const s = String(v || "").trim();
  if (!s) return null;
  return GSTIN.test(s) ? null : "gstin";
}

/** O07 credit words */
export function parseCreditAmount(raw) {
  const t = String(raw || "").toLowerCase().replace(/,/g, "").trim();
  if (!t) return null;
  if (/^\d+(\.\d+)?$/.test(t)) return t;
  const lakh = t.match(/(\d+(?:\.\d+)?)\s*लाख/);
  if (lakh) return String(Number(lakh[1]) * 100000);
  const hazar = t.match(/(\d+(?:\.\d+)?)\s*हजार| thousand/);
  if (hazar) return String(Number(hazar[1]) * 1000);
  return null;
}

export function mapRoleToken(raw) {
  const k = String(raw || "").trim().toLowerCase();
  if (["buyer", "खरेदीदार", "customer"].includes(k)) return ["BUYER"];
  if (["supplier", "पुरवठादार", "vendor"].includes(k)) return ["SUPPLIER"];
  if (["both", "दोन्ही", "both"].includes(k)) return ["BUYER", "SUPPLIER"];
  return null;
}