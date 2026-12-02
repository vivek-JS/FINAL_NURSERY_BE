from pathlib import Path

root = Path("/var/www/FINAL_NURSERY_BE")
bak = Path("/root/nursery-bak-load-share/day-counts")
bak.mkdir(parents=True, exist_ok=True)


def patch(rel, pairs):
    path = root / rel
    text = path.read_text()
    (bak / path.name).write_text(text)
    for old, new in pairs:
        count = text.count(old)
        if count != 1:
            raise SystemExit(f"{rel}: found {count}")
        text = text.replace(old, new, 1)
    path.write_text(text)
    print("patched", rel)


patch(
    "services/secondaryVehicleDispatchesList.service.js",
    [
        (
            'async function openShedDispatches(baseFilter) {\n'
            "  const candidates = await Dispatch.find(baseFilter)\n"
            '    .select("_id orderIds completeInvoicePdfUrl transportStatus createdAt")',
            'export async function openShedDispatches(baseFilter) {\n'
            "  const candidates = await Dispatch.find(baseFilter)\n"
            '    .select("_id orderIds completeInvoicePdfUrl transportStatus createdAt isInstantPickup")',
        ),
        (
            "function buildListFilter({ search, statusFilter, date, from, to, assignedToUserId }) {",
            "export function buildListFilter({ search, statusFilter, date, from, to, assignedToUserId }) {",
        ),
    ],
)

old_fn = """const getSecondaryVehicleDispatches = catchAsync(async (req, res) => {
  const payload = await listSecondaryVehicleDispatches({
    page: req.query.page,
    limit: req.query.limit,
    search: req.query.search,
    status: req.query.status,
    date: req.query.date,
    from: req.query.from,
    to: req.query.to,
    assignedToUserId: isDispatchEmployee(req.user) ? req.user._id : "",
  });"""

new_fn = """const getSecondaryVehicleDispatches = catchAsync(async (req, res) => {
  const assignedToUserId = isDispatchEmployee(req.user) ? req.user._id : "";
  if (String(req.query.days || "") === "1") {
    const days = await listDispatchDayCounts({
      search: req.query.search,
      status: req.query.status,
      from: req.query.from,
      to: req.query.to,
      assignedToUserId,
    });
    return res
      .status(200)
      .json(generateResponse("Success", "Dispatch days", days, undefined));
  }
  const payload = await listSecondaryVehicleDispatches({
    page: req.query.page,
    limit: req.query.limit,
    search: req.query.search,
    status: req.query.status,
    date: req.query.date,
    from: req.query.from,
    to: req.query.to,
    assignedToUserId,
  });"""

patch(
    "controllers/plantOutward.controller.js",
    [
        (
            'import { listSecondaryVehicleDispatches } from "../services/secondaryVehicleDispatchesList.service.js";',
            'import { listSecondaryVehicleDispatches } from "../services/secondaryVehicleDispatchesList.service.js";\n'
            'import { listDispatchDayCounts } from "../services/dispatchDayCounts.service.js";',
        ),
        (old_fn, new_fn),
    ],
)
print("ALL_PATCHED")
