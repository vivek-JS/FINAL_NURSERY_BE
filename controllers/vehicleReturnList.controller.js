import catchAsync from "../utility/catchAsync.js";
import generateResponse from "../utility/responseFormat.js";
import { listVehicleReturns } from "../services/vehicleReturnList.service.js";

export const getVehicleReturns = catchAsync(async (req, res) => {
  const { search, limit, skip, from, to } = req.query || {};
  const data = await listVehicleReturns({ search, limit, skip, from, to });
  return res.status(200).json(generateResponse("success", "Vehicle returns", data));
});
