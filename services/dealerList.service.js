import User from "../models/user.model.js";
import DealerWallet from "../models/dealerWallet.js";
import PlantCms from "../models/plantCms.model.js";

const idKey = (value) => (value == null ? "" : String(value));

/** Plant and subtype names by id, from the plant catalogue. */
export function buildNameMaps(plants) {
  const plantNames = new Map();
  const subtypeNames = new Map();
  for (const plant of plants || []) {
    plantNames.set(idKey(plant._id), plant.name || "");
    for (const st of plant.subtypes || []) {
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
  return Array.from(byVariety.values()).sort(
    (a, b) => a.plantName.localeCompare(b.plantName) || a.variety.localeCompare(b.variety)
  );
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

export function buildDealerListRow(dealer, wallet, nameMaps) {
  const varieties = groupWalletByVariety(wallet?.entries, nameMaps);
  const sum = (key) => varieties.reduce((s, v) => s + v[key], 0);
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

  const [wallets, plants] = await Promise.all([
    DealerWallet.find({ dealer: { $in: dealers.map((d) => d._id) } })
      .select("dealer availableAmount entries updatedAt")
      .lean(),
    PlantCms.find({}).select("name subtypes.name").lean(),
  ]);
  const walletByDealer = new Map(wallets.map((w) => [idKey(w.dealer), w]));
  const nameMaps = buildNameMaps(plants);

  return dealers
    .map((dealer) => buildDealerListRow(dealer, walletByDealer.get(idKey(dealer._id)), nameMaps))
    .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
}
