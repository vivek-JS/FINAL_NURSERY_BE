import mongoose from 'mongoose';

const merchantSchema = new mongoose.Schema(
  {
    code: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    category: {
      type: String,
      enum: ['supplier', 'buyer', 'both'],
      default: 'both',
    },
    contactPerson: {
      type: String,
      trim: true,
    },
    phone: {
      type: String,
      required: true,
    },
    email: {
      type: String,
      trim: true,
    },
    address: {
      street: String,
      city: String,
      state: String,
      pincode: String,
      country: { type: String, default: 'India' },
    },
    gstin: {
      type: String,
      trim: true,
    },
    pan: {
      type: String,
      trim: true,
    },
    paymentTerms: {
      type: String,
      enum: ['immediate', 'net15', 'net30', 'net45', 'net60', 'custom'],
      default: 'net30',
    },
    creditLimit: {
      type: Number,
      default: 0,
    },
    outstandingAmount: {
      type: Number,
      default: 0,
    },
    totalOrderValue: {
      type: Number,
      default: 0,
    },
    totalPaidAmount: {
      type: Number,
      default: 0,
    },
    rating: {
      type: Number,
      min: 1,
      max: 5,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    notes: {
      type: String,
    },
    linkedProducts: [
      {
        cropId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'RamAgriInputsProduct',
          required: true,
        },
        varietyId: {
          type: mongoose.Schema.Types.ObjectId,
          required: true,
          comment: "Reference to variety within the crop (subdocument ID)",
        },
        cropName: {
          type: String,
          trim: true,
        },
        varietyName: {
          type: String,
          trim: true,
        },
      },
    ],
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    /** Ram Agri Input party (modules/ram-agri-input) */
    isRamAgriInputParty: { type: Boolean, default: false, index: true },
    partyRoles: {
      type: [{ type: String, enum: ['BUYER', 'SUPPLIER'] }],
      default: undefined,
    },
    partyType: {
      type: String,
      enum: ['MERCHANT', 'FARMER', 'COMPANY'],
      default: 'MERCHANT',
    },
    firm: { type: String, trim: true },
    village: { type: String, trim: true, index: true },
    taluka: { type: String, trim: true },
    district: { type: String, trim: true },
    partyMobiles: [
      {
        number: { type: String, trim: true },
        verified: { type: Boolean, default: false },
      },
    ],
    partyAliases: { type: [String], default: undefined },
    licences: [
      {
        kind: { type: String, enum: ['SEED', 'FERTILIZER'] },
        no: { type: String, trim: true },
        validTill: { type: Date },
      },
    ],
    raiCredit: {
      requested: { type: mongoose.Schema.Types.Decimal128 },
      approved: { type: mongoose.Schema.Types.Decimal128 },
      days: { type: Number, min: 0 },
    },
    raiBank: {
      enc: { type: String, default: '' },
      last4: { type: String, default: '' },
      hash: { type: String, default: '' },
      ifsc: { type: String, trim: true, default: '' },
      verified: { type: Boolean, default: false },
    },
    partyStatus: {
      type: String,
      enum: ['PENDING', 'ACTIVE', 'BLOCKED', 'REJECTED'],
      default: 'PENDING',
      index: true,
    },
    partyRejectReason: { type: String, trim: true, default: '' },
  },
  {
    timestamps: true,
  }
);

// Indexes
merchantSchema.index({ code: 1 });
merchantSchema.index({ name: 1 });
merchantSchema.index({ isActive: 1 });
merchantSchema.index({ phone: 1 });
merchantSchema.index({ 'partyMobiles.number': 1 });
merchantSchema.index({ village: 1, name: 1 });
merchantSchema.index({ partyAliases: 1 });

// Static method to generate merchant code
merchantSchema.statics.generateCode = async function () {
  const count = await this.countDocuments();
  return `MER${String(count + 1).padStart(6, '0')}`;
};

const Merchant = mongoose.model('Merchant', merchantSchema);

export default Merchant;

