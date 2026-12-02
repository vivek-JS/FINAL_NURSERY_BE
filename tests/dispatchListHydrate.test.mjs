import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { assembleDispatchList } from "../services/dispatchListHydrate.service.js";

const orderId = new mongoose.Types.ObjectId();
const farmerId = new mongoose.Types.ObjectId();
const salesId = new mongoose.Types.ObjectId();
const plantId = new mongoose.Types.ObjectId();
const subtypeId = new mongoose.Types.ObjectId();
const slotId = new mongoose.Types.ObjectId();
const trayId = new mongoose.Types.ObjectId();
const dispatchId = new mongoose.Types.ObjectId();

test("assembleDispatchList shapes one vehicle from batched lookups", () => {
  const rows = assembleDispatchList(
    [
      {
        _id: dispatchId,
        name: "Instant pickup",
        transportId: "INSTANT-1",
        driverName: "Driver",
        vehicleName: "Farmer pickup",
        isInstantPickup: true,
        transportStatus: "DELIVERED",
        createdAt: new Date("2026-11-23T08:56:24.138Z"),
        updatedAt: new Date("2026-11-23T09:00:00.000Z"),
        orderIds: [orderId],
        plantsDetails: [
          {
            name: "Watermelon -> Prachand",
            quantity: 10,
            totalPlants: 10,
            pickupDetails: [],
            crates: [{ cavity: trayId, cavityName: "126 Cavity", crateCount: 10, plantCount: 10 }],
          },
        ],
        orderDispatchDetails: [{ orderId, dispatchQuantity: 10 }],
      },
    ],
    {
      ordersById: new Map([
        [
          String(orderId),
          {
            _id: orderId,
            orderId: 4917,
            farmer: farmerId,
            salesPerson: salesId,
            plantName: plantId,
            plantSubtype: subtypeId,
            bookingSlot: slotId,
            numberOfPlants: 10,
            rate: 2,
            payment: [{ paidAmount: 20 }],
            orderStatus: "COMPLETED",
            dealerOrder: false,
            quotaSource: "none",
            returnedPlants: 0,
            damagedPlants: 0,
            officialNonBillableDeliveryChallanNumber: "",
            plantLineItems: [],
            dispatchHistory: [],
          },
        ],
      ]),
      farmersById: new Map([
        [
          String(farmerId),
          {
            _id: farmerId,
            name: "Farmer",
            mobileNumber: 9999999999,
            village: "Village",
            talukaName: "Jalgaon",
            districtName: "Jalgaon",
            stateName: "Maharashtra",
          },
        ],
      ]),
      usersById: new Map([
        [String(salesId), { _id: salesId, name: "Sales", phoneNumber: 8600000000 }],
      ]),
      plantsById: new Map([
        [
          String(plantId),
          {
            _id: plantId,
            name: "Watermelon",
            subtypes: [{ _id: subtypeId, name: "Prachand" }],
          },
        ],
      ]),
      slotsById: new Map([
        [
          String(slotId),
          {
            _id: slotId,
            startDay: "23-11-2026",
            endDay: "23-11-2026",
            month: "November",
            subtypeId,
          },
        ],
      ]),
      traysById: new Map([
        [String(trayId), { _id: trayId, name: "126 Cavity", numberPerCrate: 1, cavity: 126 }],
      ]),
    }
  );

  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.transportId, "INSTANT-1");
  assert.equal(row.createdAt, "2026-11-23T08:56:24.138Z");
  assert.equal(row.plantsDetails[0].crates[0].cavityName, "126 Cavity");
  assert.equal(row.plantsDetails[0].crates[0].numberPerCrate, 1);
  assert.equal(row.plantsDetails[0].crates[0].cavitySize, 126);
  assert.equal(row.orderIds.length, 1);
  const order = row.orderIds[0];
  assert.equal(order.order, 4917);
  assert.equal(order.farmerName, "Farmer");
  assert.equal(order.plantType.name, "Watermelon");
  assert.equal(order.plantSubtype.name, "Prachand");
  assert.equal(order.details.bookingSlot.startDay, "23-11-2026");
  assert.equal(order.details.dealer && Object.keys(order.details.dealer).length, 0);
  assert.equal(order.total, "₹ 20");
  assert.equal(order["Paid Amt"], "₹ 20");
  assert.equal(order["remaining Amt"], "₹ 0");
  assert.match(order.Delivery, /^23-11-2026 - 23-11-2026 November, /);
});

test("assembleDispatchList drops orders that no longer exist", () => {
  const rows = assembleDispatchList(
    [{ _id: dispatchId, orderIds: [orderId], plantsDetails: [], createdAt: new Date(), updatedAt: new Date() }],
    {
      ordersById: new Map(),
      farmersById: new Map(),
      usersById: new Map(),
      plantsById: new Map(),
      slotsById: new Map(),
      traysById: new Map(),
    }
  );
  assert.deepEqual(rows[0].orderIds, []);
});
