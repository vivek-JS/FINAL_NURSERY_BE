import crypto from "crypto";
import { reply, BUTTONS_CONFIRM } from "./replies.js";
import {
  detectCommand,
  parseOnboardBlock,
  parseSellBlock,
  parsePurchaseBlock,
  parseReceiveBlock,
  applyPurchaseFollowup,
  parseLineQtyEdit,
  isUnsupportedMediaType,
  isVoiceType,
  strictFormatHelp,
} from "./rule-parser.js";
import { buildSenderKey, loadSession, saveSession, clearSession } from "./session.js";
import { contentHash, findInboundByExternalId, findRecentDuplicateContent, storeInbound } from "./inbound.js";
import { parseMessageWithLlm } from "../llm/parser.js";
import { onboardingMissingFields, savePartyFromDraft } from "../party/party.service.js";
import { buildSellPreview, confirmSellOrder, formatSellSummary } from "../sell/sell.service.js";
import {
  buildPurchasePreview,
  confirmPurchaseOrder,
  findPurchaseOrderByRef,
  findReceivablePurchaseOrders,
  formatPurchaseSummary,
  formatReceiveChoices,
  formatReceiveSummary,
  getPurchaseOrderById,
  normalizePurchaseDraft,
  purchaseErrorReply,
  purchaseMissingFields,
  receivePurchaseOrderGoods,
} from "../purchase/purchase.service.js";
import { findItemsByName, totalAvailableQty } from "../item/item.service.js";
import { mapRoleToken } from "../party/party.validators.js";

function mergePurchaseDraft(base, extra) {
  const a = normalizePurchaseDraft(base || {});
  const b = normalizePurchaseDraft(extra || {});
  return {
    type: "purchase",
    supplierId: b.supplierId || a.supplierId,
    party: b.party || a.party,
    invoiceNo: b.invoiceNo || a.invoiceNo,
    deliveryDate: b.deliveryDate || a.deliveryDate,
    expectedDate: b.deliveryDate || a.deliveryDate,
    lines: b.lines.length
      ? b.lines.map((l, i) => ({ ...l, batchNo: l.batchNo || a.lines[i]?.batchNo || "" }))
      : a.lines,
    _choices: extra?._choices || base?._choices,
  };
}

function fillMissingPurchaseField(draft, text, awaiting) {
  const next = normalizePurchaseDraft(draft);
  const value = String(text || "").trim();
  if (!value) return next;
  if (awaiting === "merchant name" || (!next.party && !next.supplierId)) next.party = value;
  else if (awaiting === "invoice number" || !next.invoiceNo) next.invoiceNo = value;
  else if (awaiting === "delivery date" || !next.deliveryDate) next.deliveryDate = value;
  else if (/rate$/.test(awaiting || "") && next.lines.length) {
    next.lines[next.lines.length - 1].rate = value.replace(/[₹,\s]/g, "");
  } else if (/expiry$/.test(awaiting || "") && next.lines.length) {
    next.lines[next.lines.length - 1].expiry = value;
  } else if (/qty$/.test(awaiting || "") && next.lines.length) {
    next.lines[next.lines.length - 1].qty = value;
  }
  return next;
}

/**
 * @param {{ channel: string, senderId: string, externalId?: string, type?: string, content: string, transcript?: string, user?: object, sessionVersion?: number }} in
 */
export async function handleChatMessage(input) {
  const channel = input.channel || "whatsapp";
  const senderKey = buildSenderKey(channel, input.senderId);
  const text = String(input.transcript || input.content || "").trim();
  const type = input.type || "text";
  const invoiceTurn = String(type).toLowerCase() === "invoice";

  if (!invoiceTurn && isUnsupportedMediaType(type)) {
    return out(reply("media_na"), { status: "C11" });
  }

  if (isVoiceType(type) && !text) {
    const r = reply("voice_fail");
    return out(r, { status: "V02" });
  }

  if (input.externalId) {
    const prev = await findInboundByExternalId(channel, input.externalId);
    if (prev?.replyText) return out(prev.replyText, { status: "C09", draft: prev.replyPayload?.draft });
  }

  let session = await loadSession(senderKey);
  const hash = contentHash(input.senderId, invoiceTurn ? `invoice:${input.externalId || text}` : text);
  const dup = await findRecentDuplicateContent(input.senderId, hash);
  if (dup && !session && !detectCommand(text.split(/\r?\n/)[0])) {
    return out(reply("duplicate", dup.replyPayload?.docNo || "—"), { status: "C10" });
  }

  if (input.sessionVersion != null && session && session.version !== input.sessionVersion) {
    return out(reply("changed"), { status: "C14" });
  }

  const firstLine = (text.split(/\r?\n/)[0] || "").replace(/[.!?।]+$/u, "");
  const cmd = detectCommand(firstLine);

  if (cmd?.cmd === "CANCEL") {
    await clearSession(senderKey);
    const r = reply("cancelled");
    await persistReply(input, r, hash, {});
    return out(r, { status: "cancelled" });
  }

  if (cmd?.cmd === "HELP") {
    const r = `${reply("fallback")}\n${strictFormatHelp()}`;
    await persistReply(input, r, hash, {});
    return out(r, { status: "help" });
  }

  if (cmd?.cmd === "QUERY_BALANCE") {
    const r = reply("balance_na");
    await persistReply(input, r, hash, {});
    return out(r, { status: "balance_na" });
  }

  if (cmd?.cmd === "QUERY_STOCK") {
    const items = await findItemsByName(cmd.rest || text);
    if (!items.length) {
      const r = reply("pick_item", cmd.rest, "");
      await persistReply(input, r, hash, {});
      return out(r);
    }
    const qty = await totalAvailableQty(items[0]._id);
    const r = `${items[0].name}: ${qty} शिल्लक`;
    await persistReply(input, r, hash, {});
    return out(r);
  }

  if (cmd?.cmd === "CONFIRM" || firstLine === "होय") {
    return finalizeDraft(input, session, senderKey, hash);
  }

  if (!cmd && isVoiceType(type) && session?.awaiting === "confirm") {
    const voiceLlm = await parseMessageWithLlm({ message: text, draft: session.draft });
    if (voiceLlm.ok && voiceLlm.value.intent === "CONFIRM") {
      return finalizeDraft(input, session, senderKey, hash);
    }
  }

  let draft = session?.draft || {};
  let intent = session?.intent || "";
  let invoiceNote = "";

  if (invoiceTurn) {
    if (input.invoiceError) {
      const r = String(input.invoiceError);
      await persistReply(input, r, hash, {});
      return out(r, { status: "OCR_FAIL" });
    }
    if (!input.invoiceExtract) {
      const r = "Invoice वाचता आले नाही. स्पष्ट फोटो किंवा PDF पाठवा.";
      await persistReply(input, r, hash, {});
      return out(r, { status: "OCR_FAIL" });
    }
    draft = mergePurchaseDraft(session?.intent === "PURCHASE" ? session.draft : {}, input.invoiceExtract);
    intent = "PURCHASE";
    invoiceNote = String(input.invoiceSummary || "").trim();
  }

  const onboard = invoiceTurn ? null : parseOnboardBlock(text);
  const sellB = invoiceTurn ? null : parseSellBlock(text);
  const poB = invoiceTurn ? null : parsePurchaseBlock(text);
  const recB = invoiceTurn ? null : parseReceiveBlock(text);

  if (invoiceTurn) {
    /* draft already filled from OCR close-match; staff still confirms */
  } else if (onboard) {
    draft = onboard;
    intent = "ONBOARD";
  } else if (sellB) {
    draft = sellB;
    intent = "SELL";
  } else if (poB) {
    draft = mergePurchaseDraft(session?.intent === "PURCHASE" ? session.draft : {}, poB);
    intent = "PURCHASE";
  } else if (recB) {
    draft = recB;
    intent = "RECEIVE";
  } else if (cmd?.cmd === "ONBOARD") {
    intent = "ONBOARD";
    draft = { type: "onboard", fields: {} };
    await saveSession(senderKey, { sender: input.senderId, channel, intent, draft, awaiting: "role" });
    const r = reply("ask_role");
    await persistReply(input, r, hash, { draft, intent });
    return out(r, { draft, buttons: BUTTONS_CONFIRM });
  } else if (cmd?.cmd === "PURCHASE_STRICT") {
    intent = "PURCHASE";
    draft = mergePurchaseDraft(session?.draft, { type: "purchase" });
  } else if (cmd?.cmd === "RECEIVE") {
    intent = "RECEIVE";
    draft = recB || { type: "receive", poNo: "", invoiceNo: "", q: "" };
  } else if (session?.intent === "RECEIVE") {
    intent = "RECEIVE";
    draft = {
      type: "receive",
      poNo: session.draft?.poNo || "",
      invoiceNo: session.draft?.invoiceNo || "",
      q: session.draft?.q || "",
      _choices: session.draft?._choices,
      _orderId: session.draft?._orderId,
    };
    if (session.awaiting !== "receive_pick") {
      const follow = parseReceiveBlock(`RECEIVE\n${text}`) || {};
      if (follow.poNo) draft.poNo = follow.poNo;
      if (follow.invoiceNo) draft.invoiceNo = follow.invoiceNo;
      if (follow.q) draft.q = follow.q;
      const t = String(text || "").trim();
      if (/^PO[-A-Z0-9]+/i.test(t)) draft.poNo = t;
      else if (/^invoice\b/i.test(t)) draft.invoiceNo = t.replace(/^invoice\s*[:.]?\s*/i, "");
      else if (t && !draft.poNo && !draft.invoiceNo) draft.q = t;
      const llm = await parseMessageWithLlm({ message: text, draft });
      if (llm.ok && (llm.value.intent === "RECEIVE" || llm.value.poNo || llm.value.invoiceNo)) {
        if (llm.value.poNo) draft.poNo = llm.value.poNo;
        if (llm.value.invoiceNo) draft.invoiceNo = llm.value.invoiceNo;
      }
    }
  } else if (session?.intent === "PURCHASE") {
    intent = "PURCHASE";
    draft = applyPurchaseFollowup(session.draft || {}, text);
    if (session.awaiting === "party_pick" && session.draft?._choices?.length) {
      const n = Number(text);
      const pick = Number.isInteger(n) ? session.draft._choices[n - 1] : null;
      if (pick) {
        draft.party = pick.name;
        draft.supplierId = String(pick._id);
      }
    } else {
      const before = JSON.stringify(normalizePurchaseDraft(session.draft || {}));
      const afterFollow = JSON.stringify(normalizePurchaseDraft(draft));
      const miss = purchaseMissingFields(draft);
      if (before === afterFollow && (miss.length === 1 || session.awaiting)) {
        draft = fillMissingPurchaseField(draft, text, session.awaiting || miss[0]);
      }
    }
    const llm = await parseMessageWithLlm({ message: text, draft });
    if (llm.ok && llm.value.intent === "PURCHASE") {
      draft = mergePurchaseDraft(draft, {
        party: llm.value.party,
        invoiceNo: llm.value.invoiceNo,
        deliveryDate: llm.value.deliveryDate || llm.value.date,
        lines: llm.value.lines,
      });
    }
  } else if (!cmd) {
    const llm = await parseMessageWithLlm({ message: text, draft });
    if (llm.ok) {
      intent = llm.value.intent;
      if (llm.value.intent === "SELL") {
        draft = {
          type: "sell",
          party: llm.value.party,
          lines: llm.value.lines,
          payMode: llm.value.payMode,
          deliveryDate: llm.value.date,
        };
      } else if (llm.value.intent === "PURCHASE") {
        draft = mergePurchaseDraft(draft, {
          type: "purchase",
          party: llm.value.party,
          invoiceNo: llm.value.invoiceNo,
          deliveryDate: llm.value.deliveryDate || llm.value.date,
          lines: llm.value.lines,
        });
      } else if (llm.value.intent === "ONBOARD") {
        draft = { type: "onboard", fields: { name: llm.value.party } };
      } else if (llm.value.intent === "RECEIVE") {
        draft = {
          type: "receive",
          poNo: llm.value.poNo || "",
          invoiceNo: llm.value.invoiceNo || "",
          q: "",
        };
      } else if (llm.value.intent === "CONFIRM" && session?.awaiting === "confirm") {
        return finalizeDraft(input, session, senderKey, hash);
      }
    } else if (!session) {
      const r = `${reply("fallback")}\n${strictFormatHelp()}`;
      await persistReply(input, r, hash, {});
      return out(r, { status: "C12" });
    }
  }

  if (session?.awaiting === "role" && mapRoleToken(text)) {
    draft.fields = draft.fields || {};
    draft.fields.role = text;
    intent = "ONBOARD";
  }

  const edit = parseLineQtyEdit(text);
  if (edit && draft?.lines?.length) {
    const idx = draft.lines.findIndex((l) =>
      String(l.name || "").toLowerCase().includes(edit.itemHint.toLowerCase())
    );
    if (idx >= 0) draft.lines[idx].qty = edit.qty;
  }

  if (intent === "ONBOARD" || draft?.type === "onboard") {
    const miss = onboardingMissingFields(draft);
    if (miss.length) {
      await saveSession(senderKey, { sender: input.senderId, channel, intent: "ONBOARD", draft, awaiting: miss[0] });
      const r = reply("ask_field", miss[0]);
      await persistReply(input, r, hash, { draft });
      return out(r, { draft });
    }
    const summary = `नोंदणी सारांश:\n${JSON.stringify(draft.fields, null, 0).replace(/[{}",]/g, " ")}\n${reply("summary", "", "", "")}`;
    await saveSession(senderKey, { sender: input.senderId, channel, intent: "ONBOARD", draft, awaiting: "confirm", versionBump: true });
    const r = `${summary}\nहोय — जतन करा`;
    await persistReply(input, r, hash, { draft });
    return out(r, { draft, buttons: BUTTONS_CONFIRM });
  }

  if (intent === "SELL" || draft?.type === "sell") {
    const preview = await buildSellPreview(draft);
    if (preview.status === "S02") {
      const list = preview.choices.map((p, i) => `${i + 1}. ${p.name} ${p.village || ""}`).join("\n");
      const r = reply("pick_party", list);
      await saveSession(senderKey, { sender: input.senderId, channel, intent: "SELL", draft, awaiting: "party_pick" });
      await persistReply(input, r, hash, { draft });
      return out(r, { draft });
    }
    if (preview.status !== "ok") {
      const r = preview.status === "S07" ? reply("ask_qty", preview.item?.name) : reply("ask_field", preview.status);
      await persistReply(input, r, hash, { draft });
      return out(r, { draft });
    }
    const fmt = formatSellSummary(preview);
    const r = reply("summary", fmt.partyLabel, fmt.lines, fmt.total);
    await saveSession(senderKey, {
      sender: input.senderId,
      channel,
      intent: "SELL",
      draft: { ...draft, _preview: preview },
      awaiting: "confirm",
      versionBump: true,
    });
    await persistReply(input, r, hash, { draft, preview });
    return out(r, { draft, buttons: BUTTONS_CONFIRM });
  }

  if (intent === "PURCHASE" || draft?.type === "purchase") {
    draft = normalizePurchaseDraft(draft);
    const preview = await buildPurchasePreview(draft);
    if (preview.status !== "ok") {
      const r = [invoiceNote, purchaseErrorReply(preview)].filter(Boolean).join("\n\n");
      const awaiting =
        preview.status === "P00"
          ? preview.missing?.[0]
          : preview.status === "P01" && preview.choices
            ? "party_pick"
            : preview.field || preview.status;
      const nextDraft = {
        ...draft,
        _choices: preview.choices || undefined,
      };
      await saveSession(senderKey, {
        sender: input.senderId,
        channel,
        intent: "PURCHASE",
        draft: nextDraft,
        awaiting,
      });
      await persistReply(input, r, hash, { draft: nextDraft });
      return out(r, { draft: nextDraft });
    }
    const fmt = formatPurchaseSummary(preview);
    const r = `${[invoiceNote, reply("summary", fmt.partyLabel, fmt.lines, fmt.total)].filter(Boolean).join("\n\n")}\nहोय — जतन करा`;
    await saveSession(senderKey, {
      sender: input.senderId,
      channel,
      intent: "PURCHASE",
      draft: { ...preview.draft, _preview: preview },
      awaiting: "confirm",
      versionBump: true,
    });
    await persistReply(input, r, hash, { draft: preview.draft });
    return out(r, { draft: preview.draft, buttons: BUTTONS_CONFIRM });
  }

  if (intent === "RECEIVE" || draft?.type === "receive") {
    if (session?.awaiting === "receive_pick" && session.draft?._choices?.length) {
      const n = Number(String(text || "").trim());
      const pick = Number.isInteger(n) ? session.draft._choices[n - 1] : null;
      if (pick?._id) {
        const order = await getPurchaseOrderById(pick._id);
        draft = { type: "receive", poNo: order.no, invoiceNo: order.invoiceNo, _orderId: String(order._id) };
        const r = `${formatReceiveSummary(order)}\nहोय — goods received`;
        await saveSession(senderKey, {
          sender: input.senderId,
          channel,
          intent: "RECEIVE",
          draft,
          awaiting: "confirm",
          versionBump: true,
        });
        await persistReply(input, r, hash, { draft });
        return out(r, { draft, buttons: BUTTONS_CONFIRM });
      }
    }
    const rows = await findReceivablePurchaseOrders({
      poNo: draft.poNo,
      invoiceNo: draft.invoiceNo,
      q: draft.q,
    });
    if (rows.length === 1) {
      const order = rows[0];
      draft = {
        type: "receive",
        poNo: order.no,
        invoiceNo: order.invoiceNo,
        _orderId: String(order._id),
      };
      const r = `${formatReceiveSummary(order)}\nहोय — goods received`;
      await saveSession(senderKey, {
        sender: input.senderId,
        channel,
        intent: "RECEIVE",
        draft,
        awaiting: "confirm",
        versionBump: true,
      });
      await persistReply(input, r, hash, { draft });
      return out(r, { draft, buttons: BUTTONS_CONFIRM });
    }
    if (rows.length > 1) {
      const choices = rows.map((o) => ({ _id: String(o._id), no: o.no }));
      const nextDraft = { ...draft, type: "receive", _choices: choices };
      const r = `कोणता purchase order?\n${formatReceiveChoices(rows)}`;
      await saveSession(senderKey, {
        sender: input.senderId,
        channel,
        intent: "RECEIVE",
        draft: nextDraft,
        awaiting: "receive_pick",
      });
      await persistReply(input, r, hash, { draft: nextDraft });
      return out(r, { draft: nextDraft });
    }
    const any = await findPurchaseOrderByRef({ poNo: draft.poNo, invoiceNo: draft.invoiceNo, q: draft.q });
    let r = "कोणता PO? PO नंबर किंवा invoice पाठवा. आवाजही चालेल.";
    if (any?.stockPosted || any?.status === "RECEIVED") r = `${any.no} आधीच goods received आहे.`;
    else if (any?.status === "PENDING_APPROVAL") r = `${any.no} मंजुरी बाकी आहे. आधी approve करा.`;
    else if (any) r = `${any.no} आता goods received करता येत नाही (${any.status}).`;
    const nextDraft = { type: "receive", poNo: draft.poNo || "", invoiceNo: draft.invoiceNo || "", q: draft.q || "" };
    await saveSession(senderKey, { sender: input.senderId, channel, intent: "RECEIVE", draft: nextDraft, awaiting: "po" });
    await persistReply(input, r, hash, { draft: nextDraft });
    return out(r, { draft: nextDraft });
  }

  const fallback = reply("fallback");
  await persistReply(input, fallback, hash, {});
  return out(fallback);
}

async function finalizeDraft(input, session, senderKey, hash) {
  if (!session?.draft || session.awaiting !== "confirm") {
    const r = reply("expired");
    await persistReply(input, r, hash, {});
    return out(r, { status: "C13" });
  }
  const idem = idemKey(input, session);
  const draft = session.draft;

  if (session.intent === "ONBOARD" || draft.type === "onboard") {
    const saved = await savePartyFromDraft(draft, { user: input.user, idempotencyKey: idem });
    await clearSession(senderKey);
    if (!saved?.party) {
      const r = saved?.warn === "O03" ? "समान नाव आहे. Counter वर तपासा." : "पार्टी जतन झाली नाही.";
      await persistReply(input, r, hash, {});
      return out(r);
    }
    const st = saved.party.partyStatus || saved.partyStatus;
    const r = reply("party_created", saved.party.code, st);
    await persistReply(input, r, hash, { docNo: saved.party.code });
    return out(r, { docNo: saved.party.code });
  }

  if (session.intent === "SELL" || draft.type === "sell") {
    const result = await confirmSellOrder({
      draft,
      user: input.user,
      idempotencyKey: idem,
      source: input.channel,
    });
    if (result.status && result.status !== "ok" && !result.order) {
      const r = reply("short_stock", result.itemName, result.available);
      await persistReply(input, r, hash, {});
      return out(r);
    }
    await clearSession(senderKey);
    const o = result.order;
    const r =
      o.status === "PENDING_APPROVAL" ? reply("approval", o.approvalReason) : reply("created", o.no);
    await persistReply(input, r, hash, { docNo: o.no });
    return out(r, { docNo: o.no });
  }

  if (session.intent === "PURCHASE" || draft.type === "purchase") {
    const result = await confirmPurchaseOrder({
      draft,
      user: input.user,
      idempotencyKey: idem,
      source: input.channel,
    });
    if (!result.order) {
      const r = purchaseErrorReply(result);
      await persistReply(input, r, hash, { draft });
      return out(r, { draft });
    }
    await clearSession(senderKey);
    const o = result.order;
    const r =
      o.status === "PENDING_APPROVAL"
        ? `${o.no} मंजुरीसाठी. Invoice ${o.invoiceNo}`
        : `${o.no} तयार. Invoice ${o.invoiceNo}. स्टॉक आणि खाते goods received नंतर.\nमाल आल्यावर RECEIVE किंवा माल आला + ${o.no} पाठवा. आवाजही चालेल.`;
    await persistReply(input, r, hash, { docNo: o.no });
    return out(r, { docNo: o.no });
  }

  if (session.intent === "RECEIVE" || draft.type === "receive") {
    if (!draft._orderId) {
      const r = "PO निवडलेला नाही. RECEIVE पुन्हा पाठवा.";
      await persistReply(input, r, hash, {});
      return out(r);
    }
    try {
      const result = await receivePurchaseOrderGoods({
        orderId: draft._orderId,
        user: input.user,
        idempotencyKey: idem,
      });
      await clearSession(senderKey);
      const o = result.order;
      const r = result.reused
        ? `${o.no} आधीच goods received.`
        : `${o.no} goods received. स्टॉक batch नुसार जमा. खाते posted.`;
      await persistReply(input, r, hash, { docNo: o.no });
      return out(r, { docNo: o.no });
    } catch (e) {
      const r = e?.message || "Goods received झाले नाही.";
      await persistReply(input, r, hash, { draft });
      return out(r, { draft });
    }
  }

  const r = reply("expired");
  await persistReply(input, r, hash, {});
  return out(r);
}

function idemKey(input, session) {
  return crypto
    .createHash("sha256")
    .update(`${input.channel}|${input.senderId}|${session.intent}|${session.version}|confirm`)
    .digest("hex");
}

function out(replyText, extra = {}) {
  return { reply: replyText, buttons: extra.buttons || [], draft: extra.draft, status: extra.status, ...extra };
}

async function persistReply(input, replyText, hash, payload) {
  if (!input.externalId) return;
  await storeInbound({
    channel: input.channel || "whatsapp",
    externalId: input.externalId,
    sender: input.senderId,
    type: input.type || "text",
    text: input.content,
    transcript: input.transcript,
    contentHash: hash,
    replyText,
    replyPayload: payload,
  });
}
