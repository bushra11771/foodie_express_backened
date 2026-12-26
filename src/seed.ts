import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import {Product, Restaurant, User} from './models.js';

const password = process.env.SEED_PASSWORD ?? '';
if (password.length < 8) throw new Error('Set SEED_PASSWORD (8+ characters)');
await mongoose.connect(process.env.MONGO_URI!);
if (await User.exists({email: 'admin@foodie.test'})) {
  console.log('Already seeded');
} else {
  const passwordHash = await bcrypt.hash(password, 12);
  await User.create({name: 'Admin', email: 'admin@foodie.test', passwordHash, role: 'admin'});
  const owner = await User.create({name: 'Owner', email: 'owner@foodie.test', passwordHash, role: 'restaurant_owner'});
  const shop = await Restaurant.create({owner: owner._id, name: 'Karahi House', cuisine: 'Desi', deliveryFee: 120, approved: true});
  await Product.insertMany([
    {restaurant: shop._id, name: 'Chicken karahi (half)', price: 950},
    {restaurant: shop._id, name: 'Garlic naan', price: 90},
  ]);
  console.log('Seeded');
}
await mongoose.disconnect();
