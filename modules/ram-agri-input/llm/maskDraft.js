/** Strip sensitive fields before sending draft JSON to the LLM. */
export function maskDraftForLlm(draft) {
  const copy = JSON.parse(JSON.stringify(draft || {}));
  if (copy.fields) {
    if (copy.fields.mobile) copy.fields.mobile = "***";
    if (copy.fields["account no"]) copy.fields["account no"] = "***";
  }
  return copy;
}