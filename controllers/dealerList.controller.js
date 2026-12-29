import catchAsync from "../utility/catchAsync.js";
import { fetchDealerList } from "../services/dealerList.service.js";

export const getDealerList = catchAsync(async (req, res) => {
  const dealers = await fetchDealerList();
  return res.status(200).json({
    success: true,
    message: "Dealer list fetched",
    count: dealers.length,
    data: dealers,
  });
});
