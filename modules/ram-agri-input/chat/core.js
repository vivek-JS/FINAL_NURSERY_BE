import crypto from "crypto";
import { reply, BUTTONS_CONFIRM } from "./replies.js";
import {
  detectCommand,
  parseOnboardBlock,
  parseSellBlock,
  parsePurchaseBlock,
  parseLineQtyEdit,
  isUnsupportedMediaType,
  strictFormatHelp,
} from "./rule-parser.js";
import { buildSenderKey, loadSession, saveSession, clearSession } from "./session.js";
import { contentHash, findInboundByExternalId, findRecentDuplicateContent, storeInbound } from "./inbound.js";
import { parseMessageWithLlm } from "../llm/parser.js";
import { onboardingMissingFields, savePartyFromDraft } from "../party/party.service.js";
import { buildSellPreview, confirmSellOrder, formatSellSummary } from "../sell/sell.service.js";
import { buildPurchasePreview, confirmPurchaseOrder, formatPurchaseSummary } from "../purchase/purchase.service.js";
import { findItemsByName, totalAvailableQty } from "../item/item.service.js";
import { mapRoleToken } from "../party/party.validators.js";

/**
 * @param {{ channel: string, senderId: string, externalId?: string, type?: string, content: string, transcript?: string, user?: object, sessionVersion?: number }} in
 */
export async function handleChatMessage(in) {
  const channel = in.channel || "whatsapp";
  const senderKey = buildSenderKey(channel, in.senderId);
  const text = String(in.transcript || in.content || "").trim();
  const type = in.type || "text";

  if (isUnsupportedMediaType(type)) {
    return out(reply("media_na"), { status: "C11" });
  }

  if (in.externalId) {
    const prev = await findInboundByExternalId(channel, in.externalId);
    if (prev?.replyText) return out(prev.replyText, { status: "C09", draft: prev.replyPayload?.draft });
  }

  const hash = contentHash(in.senderId, text);
  const dup = await findRecentDuplicateContent(in.senderId, hash);
  if (dup && !detectCommand(text.split(/\r?\n/)[0])) {
    return out(reply("duplicate", dup.replyPayload?.docNo || "—"), { status: "C10" });
  }

  let session = await loadSession(senderKey);
  if (in.sessionVersion != null && session && session.version !== in.sessionVersion) {
    return out(reply("changed"), { status: "C14" });
  }

  const firstLine = text.split(/\r?\n/)[0] || "";
  const cmd = detectCommand(firstLine);

  if (cmd?.cmd === "CANCEL") {
    await clearSession(senderKey);
    const r = reply("cancelled");
    await persistReply(in, r, hash, {});
    return out(r, { status: "cancelled" });
  }

  if (cmd?.cmd === "HELP") {
    const r = `${reply("fallback")}\n${strictFormatHelp()}`;
    await persistReply(in, r, hash, {});
    return out(r, { status: "help" });
  }

  if (cmd?.cmd === "QUERY_BALANCE") {
    const r = reply("balance_na");
    await persistReply(in, r, hash, {});
    return out(r, { status: "balance_na" });
  }

  if (cmd?.cmd === "QUERY_STOCK") {
    const items = await findItemsByName(cmd.rest || text);
    if (!items.length) {
      const r = reply("pick_item", cmd.rest, "");
      await persistReply(in, r, hash, {});
      return out(r);
    }
    const qty = await totalAvailableQty(items[0]._id);
    const r = `${items[0].name}: ${qty} शिल्लक`;
    await persistReply(in, r, hash, {});
    return out(r);
  }

  if (cmd?.cmd === "CONFIRM" || firstLine === "होय") {
    return finalizeDraft(in, session, senderKey, hash);
  }

  let draft = session?.draft || {};
  let intent = session?.intent || "";

  const onboard = parseOnboardBlock(text);
  const sellB = parseSellBlock(text);
  const poB = parsePurchaseBlock(text);

  if (onboard) {
    draft = onboard;
    intent = "ONBOARD";
  } else if (sellB) {
    draft = sellB;
    intent = "SELL";
  } else if (poB) {
    draft = poB;
    intent = "PURCHASE";
  } else if (cmd?.cmd === "ONBOARD") {
    intent = "ONBOARD";
    draft = { type: "onboard", fields: {} };
    await saveSession(senderKey, { sender: in.senderId, channel, intent, draft, awaiting: "role" });
    const r = reply("ask_role");
    await persistReply(in, r, hash, { draft, intent });
    return out(r, { draft, buttons: BUTTONS_CONFIRM });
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
        draft = { type: "purchase", party: llm.value.party, lines: llm.value.lines, expectedDate: llm.value.date };
      } else if (llm.value.intent === "ONBOARD") {
        draft = { type: "onboard", fields: { name: llm.value.party } };
      }
    } else if (!session) {
      const r = `${reply("fallback")}\n${strictFormatHelp()}`;
      await persistReply(in, r, hash, {});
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
      await saveSession(senderKey, { sender: in.senderId, channel, intent: "ONBOARD", draft, awaiting: miss[0] });
      const r = reply("ask_field", miss[0]);
      await persistReply(in, r, hash, { draft });
      return out(r, { draft });
    }
    const summary = `नोंदणी सारांश:\n${JSON.stringify(draft.fields, null, 0).replace(/[{}",]/g, " ")}\n${reply("summary", "", "", "")}`;
    await saveSession(senderKey, { sender: in.senderId, channel, intent: "ONBOARD", draft, awaiting: "confirm", versionBump: true });
    const r = `${summary}\nहोय — जतन करा`;
    await persistReply(in, r, hash, { draft });
    return out(r, { draft, buttons: BUTTONS_CONFIRM });
  }

  if (intent === "SELL" || draft?.type === "sell") {
    const preview = await buildSellPreview(draft);
    if (preview.status === "S02") {
      const list = preview.choices.map((p, i) => `${i + 1}. ${p.name} ${p.village || ""}`).join("\n");
      const r = reply("pick_party", list);
      await saveSession(senderKey, { sender: in.senderId, channel, intent: "SELL", draft, awaiting: "party_pick" });
      await persistReply(in, r, hash, { draft });
      return out(r, { draft });
    }
    if (preview.status !== "ok") {
      const r = preview.status === "S07" ? reply("ask_qty", preview.item?.name) : reply("ask_field", preview.status);
      await persistReply(in, r, hash, { draft });
      return out(r, { draft });
    }
    const fmt = formatSellSummary(preview);
    const r = reply("summary", fmt.partyLabel, fmt.lines, fmt.total);
    await saveSession(senderKey, {
      sender: in.senderId,
      channel,
      intent: "SELL",
      draft: { ...draft, _preview: preview },
      awaiting: "confirm",
      versionBump: true,
    });
    await persistReply(in, r, hash, { draft, preview });
    return out(r, { draft, buttons: BUTTONS_CONFIRM });
  }

  if (intent === "PURCHASE" || draft?.type === "purchase") {
    const preview = await buildPurchasePreview(draft);
    if (preview.status !== "ok") {
      const r = reply("ask_field", preview.status);
      await persistReply(in, r, hash, { draft });
      return out(r, { draft });
    }
    const fmt = formatPurchaseSummary(preview);
    const r = reply("summary", fmt.partyLabel, fmt.lines, fmt.total);
    await saveSession(senderKey, {
      sender: in.senderId,
      channel,
      intent: "PURCHASE",
      draft: { ...draft, _preview: preview },
      awaiting: "confirm",
      versionBump: true,
    });
    await persistReply(in, r, hash, { draft });
    return out(r, { draft, buttons: BUTTONS_CONFIRM });
  }

  const fallback = reply("fallback");
  await persistReply(in, fallback, hash, {});
  return out(fallback);
}

async function finalizeDraft(in, session, senderKey, hash) {
  if (!session?.draft || session.awaiting !== "confirm") {
    const r = reply("expired");
    await persistReply(in, r, hash, {});
    return out(r, { status: "C13" });
  }
  const idem = idemKey(in, session);
  const draft = session.draft;

  if (session.intent === "ONBOARD" || draft.type === "onboard") {
    const saved = await savePartyFromDraft(draft, { user: in.user, idempotencyKey: idem });
    await clearSession(senderKey);
    const st = saved.party.partyStatus || saved.partyStatus;
    const r = reply("party_created", saved.party.code, st);
    await persistReply(in, r, hash, { docNo: saved.party.code });
    return out(r, { docNo: saved.party.code });
  }

  if (session.intent === "SELL" || draft.type === "sell") {
    const result = await confirmSellOrder({
      draft,
      user: in.user,
      idempotencyKey: idem,
      source: in.channel,
    });
    if (result.status && result.status !== "ok" && !result.order) {
      const r = reply("short_stock", result.itemName, result.available);
      await persistReply(in, r, hash, {});
      return out(r);
    }
    await clearSession(senderKey);
    const o = result.order;
    const r =
      o.status === "PENDING_APPROVAL" ? reply("approval", o.approvalReason) : reply("created", o.no);
    await persistReply(in, r, hash, { docNo: o.no });
    return out(r, { docNo: o.no });
  }

  if (session.intent === "PURCHASE" || draft.type === "purchase") {
    const result = await confirmPurchaseOrder({
      draft,
      user: in.user,
      idempotencyKey: idem,
      source: in.channel,
    });
    await clearSession(senderKey);
    const o = result.order;
    const r =
      o.status === "PENDING_APPROVAL" ? reply("approval", o.approvalReason) : reply("created", o.no);
    await persistReply(in, r, hash, { docNo: o.no });
    return out(r, { docNo: o.no });
  }

  const r = reply("expired");
  await persistReply(in, r, hash, {});
  return out(r);
}

function idemKey(in, session) {
  return crypto
    .createHash("sha256")
    .update(`${in.channel}|${in.senderId}|${session.intent}|${session.version}|confirm`)
    .digest("hex");
}

function out(replyText, extra = {}) {
  return { reply: replyText, buttons: extra.buttons || [], draft: extra.draft, status: extra.status, ...extra };
}

async function persistReply(in, replyText, hash, payload) {
  if (!in.externalId) return;
  await storeInbound({
    channel: in.channel || "whatsapp",
    externalId: in.externalId,
    sender: in.senderId,
    type: in.type || "text",
    text: in.content,
    transcript: in.transcript,
    contentHash: hash,
    replyText,
    replyPayload: payload,
  });
}