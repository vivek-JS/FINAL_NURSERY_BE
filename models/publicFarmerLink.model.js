import { Schema, model } from "mongoose";

const locationRuleSchema = new Schema(
  {
    stateCode: { type: String, required: true },
    stateName: { type: String, required: true },
    districts: [
      {
        districtCode: { type: String, required: true },
        districtName: { type: String, required: true }
      }
    ],
    talukas: [
      {
        talukaId: { type: String, required: false },
        talukaCode: { type: String, required: true },
        talukaName: { type: String, required: true },
        districtId: { type: String, required: false },
        districtCode: { type: String, required: false },
        districtName: { type: String, required: false }
      }
    ],
    villages: [
      {
        villageId: { type: String, required: false },
        villageCode: { type: String, required: false },
        villageName: { type: String, required: true },
        talukaId: { type: String, required: false },
        talukaCode: { type: String, required: false },
        districtCode: { type: String, required: false }
      }
    ]
  },
  { _id: false }
);

const publicFarmerLinkSchema = new Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true
    },
    slug: {
      type: String,
      required: true,
      unique: true,
      index: true,
      lowercase: true,
      trim: true
    },
    description: {
      type: String,
      default: ""
    },
    isActive: {
      type: Boolean,
      default: true
    },
    locationRules: {
      type: [locationRuleSchema],
      default: []
    },
    maxSubmissions: {
      type: Number
    },
    meta: {
      type: Schema.Types.Mixed
    },
    assignedUserIds: [
      {
        type: Schema.Types.ObjectId,
        ref: "User"
      }
    ],
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: "User"
    },
    clickCount: {
      type: Number,
      default: 0
    },
    clickCountToday: {
      type: Number,
      default: 0
    },
    clickCountDate: {
      type: String,
      default: ""
    }
  },
  {
    timestamps: true
  }
);

const PublicFarmerLink = model("PublicFarmerLink", publicFarmerLinkSchema);

export default PublicFarmerLink;






