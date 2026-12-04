import test from "node:test";
import assert from "node:assert/strict";
import { buildOpsHomeBrief, mergeOpsHomeAlerts, parseOpsHomeInsights } from "../utility/opsHomeAskBrief.js";

const rule = {
  tone: "rose",
  kind: "cancelled",
  plantId: "p",
  subtypeId: "s",
  plants: 1000,
  orders: 1,
  reason: "farmer refused",
  text: "Cancelled: Papaya Taiwan 1 orders, 1,000 plants. Reason: farmer refused.",
  list: [],
};

test("merge keeps facts, dropped lines, and drops invented kinds", () => {
  const rewritten = mergeOpsHomeAlerts(
    [rule],
    [{ kind: "cancelled", plantId: "p", subtypeId: "s", text: "Papaya Taiwan cancel, 1 orders, 1000 plants. Reason: farmer refused." }]
  );
  assert.equal(rewritten.alertSource, "ai");
  assert.match(rewritten.alerts[0].text, /cancel/);

  const badReason = mergeOpsHomeAlerts(
    [rule],
    [{ kind: "cancelled", plantId: "p", subtypeId: "s", text: "Papaya Taiwan 1 orders, 1000 plants. Reason: changed mind." }]
  );
  assert.equal(badReason.alertSource, "rules");
  assert.match(badReason.alerts[0].text, /farmer refused/);

  const dropped = mergeOpsHomeAlerts([rule], [{ kind: "made_up", text: "Banana 9 plants." }]);
  assert.equal(dropped.alerts.length, 1);
  assert.equal(dropped.alerts[0].text, rule.text);
  assert.equal(dropped.alertSource, "rules");
});

test("brief includes booking advance count and the cancel reason", () => {
  const text = buildOpsHomeBrief({
    today: "2026-12-04",
    startDate: "2026-12-04",
    endDate: "2026-12-04",
    dispatch: { dispatched: { orders: 2, plants: 100 }, out: { orders: 1, plants: 40 } },
    bookings: { orders: 5, advanceOrders: 2, plants: 900, varieties: [{ plantName: "Papaya", subtypeName: "Taiwan", orders: 5, advanceOrders: 2, plants: 900 }] },
    sowing: {},
    attendance: [{ workers: 3 }, { workers: 0 }, { workers: 1 }],
    cancelled: { orders: 1, plants: 1000, varieties: [{ plantName: "Papaya", subtypeName: "Taiwan", orders: 1, plants: 1000, reasonNote: "farmer refused" }] },
    alerts: [rule],
  });
  assert.match(text, /advance orders 2/);
  assert.match(text, /farmer refused/);
  const parsed = parseOpsHomeInsights('{"lines":[{"kind":"cancelled","plantId":"p","subtypeId":"s","text":"Keep 1000. Reason: farmer refused."}]}');
  assert.equal(parsed[0].plantId, "p");
});
