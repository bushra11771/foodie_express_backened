import {Schema, model} from 'mongoose';

export const ROLES = ['customer', 'restaurant_owner', 'admin'] as const;
export const STATUSES = ['pending', 'accepted', 'preparing', 'out_for_delivery', 'delivered', 'rejected'] as const;
const opts = {timestamps: true};
const ref = (name: string) => ({type: Schema.Types.ObjectId, ref: name, required: true, index: true});

export const User = model('User', new Schema({
  name: {type: String, required: true},
  email: {type: String, required: true, unique: true, lowercase: true},
  passwordHash: {type: String, required: true, select: false},
  role: {type: String, enum: ROLES, default: 'customer'},
}, opts));

export const Restaurant = model('Restaurant', new Schema({
  owner: ref('User'),
  name: {type: String, required: true},
  cuisine: {type: String, required: true},
  deliveryFee: {type: Number, required: true, min: 0},
  approved: {type: Boolean, default: false},
}, opts));

export const Product = model('Product', new Schema({
  restaurant: ref('Restaurant'),
  name: {type: String, required: true},
  price: {type: Number, required: true, min: 1}, // whole rupees
  available: {type: Boolean, default: true},
}, opts));

export const Order = model('Order', new Schema({
  customer: ref('User'),
  restaurant: ref('Restaurant'),
  // name and price are copied so later menu edits don't change old orders
  items: [{_id: false, product: Schema.Types.ObjectId, name: String, price: Number, qty: Number}],
  address: {type: String, required: true},
  subtotal: Number,
  deliveryFee: Number,
  total: Number,
  status: {type: String, enum: STATUSES, default: 'pending'},
}, opts));
