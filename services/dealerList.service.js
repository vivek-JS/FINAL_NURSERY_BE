import User from "../models/user.model.js";
import DealerWallet from "../models/dealerWallet.js";
import PlantCms from "../models/plantCms.model.js";
import Order from "../models/order.model.js";

const SKIPPED_ORDER_STATUSES = ["REJECTED", "CANCELLED", "TEMPORARY_CANCELLED"];
const DELIVERED_ORDER_STATUSES = new Set(["COMPLETED", "PARTIALLY_COMPLETED"]);

const idKey = (value) => (value == null ? "" : String(value));

/** Plant and subtype names by id, from the plant catalogue. */
export function buildNameMaps(plants) {
  const plantNames = new Map();
  const subtypeNames = new Map();
  for (const plant of plants || []) {
    plantNames.set(idKey(plant._id), plant.name || "");
    for (const st of plant.subtypes || []) {
      if (!st?._id) continue;
      subtypeNames.set(idKey(st._id), st.name || "");
    }
  }
  return { plantNames, subtypeNames };
}

/** One row per variety. Entries for the same variety in different slots are added together. */
export function groupWalletByVariety(entries, { plantNames, subtypeNames }) {
  const byVariety = new Map();
  for (const entry of entries || []) {
    const plantId = idKey(entry.plantType);
    const subtypeId = idKey(entry.subType);
    const key = `${plantId}_${subtypeId}`;
    if (!byVariety.has(key)) {
      byVariety.set(key, {
        plantId,
        subtypeId,
        plantName: plantNames.get(plantId) || "Unknown plant",
        variety: subtypeNames.get(subtypeId) || "Unknown variety",
        quantity: 0,
        booked: 0,
        remaining: 0,
      });
    }
    const row = byVariety.get(key);
    const quantity = Number(entry.quantity) || 0;
    const booked = Number(entry.bookedQuantity) || 0;
    row.quantity += quantity;
    row.booked += booked;
    row.remaining += quantity - booked;
  }
  return Array.from(byVariety.values()).sort((a, b) => a.variety.localeCompare(b.variety));
}

/** Count each dealer's orders once, even when the dealer is both dealer and salesperson. */
export function countDealerOrders(orders, dealerIds) {
  const wanted = new Set((dealerIds || []).map(idKey));
  const counts = new Map();
  const bump = (dealerId, delivered) => {
    if (!wanted.has(dealerId)) return;
    if (!counts.has(dealerId)) counts.set(dealerId, { totalOrders: 0, deliveredOrders: 0 });
    const row = counts.get(dealerId);
    row.totalOrders += 1;
    if (delivered) row.deliveredOrders += 1;
  };

  for (const order of orders || []) {
    if (SKIPPED_ORDER_STATUSES.includes(order.orderStatus)) continue;
    const delivered = DELIVERED_ORDER_STATUSES.has(order.orderStatus);
    const dealerId = idKey(order.dealer);
    const salesId = idKey(order.salesPerson);
    bump(dealerId, delivered);
    if (salesId && salesId !== dealerId) bump(salesId, delivered);
  }
  return counts;
}

function laterDate(...values) {
  let latest = null;
  for (const value of values) {
    if (!value) continue;
    const time = new Date(value).getTime();
    if (!Number.isFinite(time)) continue;
    if (latest == null || time > latest) latest = time;
  }
  return latest == null ? null : new Date(latest).toISOString();
}

export function buildDealerListRow(dealer, wallet, nameMaps, orderCounts = null) {
  const varieties = groupWalletByVariety(wallet?.entries, nameMaps);
  const sum = (key) => varieties.reduce((s, v) => s + v[key], 0);
  const orders = orderCounts || { totalOrders: 0, deliveredOrders: 0 };
  return {
    _id: dealer._id,
    name: dealer.name || "",
    phoneNumber: dealer.phoneNumber ?? "",
    location: {
      village: dealer.defaultVillage || "",
      taluka: dealer.defaultTaluka || "",
      district: dealer.defaultDistrict || "",
      state: dealer.defaultState || "",
    },
    availableAmount: Number(wallet?.availableAmount) || 0,
    totalQuantity: sum("quantity"),
    totalBooked: sum("booked"),
    totalRemaining: sum("remaining"),
    totalOrders: orders.totalOrders || 0,
    deliveredOrders: orders.deliveredOrders || 0,
    // A wallet credit updates the wallet, not always the dealer record.
    updatedAt: laterDate(dealer.updatedAt, wallet?.updatedAt),
    varieties,
  };
}

/** Simple dealer list for /u/dealers: one row per dealer, quantity split by variety. */
export async function fetchDealerList() {
  const dealers = await User.find({ jobTitle: "DEALER", isDisabled: false })
    .select("_id name phoneNumber defaultState defaultDistrict defaultTaluka defaultVillage updatedAt")
    .lean();
  if (!dealers.length) return [];

  const dealerIds = dealers.map((d) => d._id);
  const [wallets, plants, orders] = await Promise.all([
    DealerWallet.find({ dealer: { $in: dealerIds } })
      .select("dealer availableAmount entries updatedAt")
      .lean(),
    // subtypes._id is required. Selecting only subtypes.name drops the id, and every variety becomes unknown.
    PlantCms.find({}).select("name subtypes._id subtypes.name").lean(),
    Order.find({
      orderStatus: { $nin: SKIPPED_ORDER_STATUSES },
      $or: [{ dealer: { $in: dealerIds } }, { salesPerson: { $in: dealerIds } }],
    })
      .select("dealer salesPerson orderStatus")
      .lean(),
  ]);
  const walletByDealer = new Map(wallets.map((w) => [idKey(w.dealer), w]));
  const nameMaps = buildNameMaps(plants);
  const orderCounts = countDealerOrders(orders, dealerIds);

  return dealers
    .map((dealer) =>
      buildDealerListRow(
        dealer,
        walletByDealer.get(idKey(dealer._id)),
        nameMaps,
        orderCounts.get(idKey(dealer._id))
      )
    )
    .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
}
