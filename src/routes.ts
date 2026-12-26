import {Router} from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import {rateLimit} from 'express-rate-limit';
import type {Server} from 'socket.io';
import {z} from 'zod';
import {Order, Product, Restaurant, STATUSES, User} from './models.js';
import {ApiError, SECRET, auth, oid} from './http.js';

const text = z.string().trim().min(2).max(100);
const money = z.number().int().min(0).max(100000);
const credentials = z.object({email: z.email(), password: z.string().min(8).max(72)});
const registerBody = credentials.extend({
  name: text,
  role: z.enum(['customer', 'restaurant_owner']).default('customer'), // never admin
});
const restaurantBody = z.object({name: text, cuisine: text, deliveryFee: money});
const productBody = z.object({name: text, price: money.min(1), available: z.boolean().optional()});
const orderBody = z.object({
  restaurantId: oid,
  address: z.string().trim().min(10).max(300),
  items: z.array(z.object({productId: oid, qty: z.number().int().min(1).max(20)})).min(1).max(30),
});

// Which status may follow which
const NEXT: Record<string, string[]> = {
  pending: ['accepted', 'rejected'],
  accepted: ['preparing'],
  preparing: ['out_for_delivery'],
  out_for_delivery: ['delivered'],
};

async function ownRestaurant(id: unknown, ownerId: unknown) {
  const found = await Restaurant.findOne({_id: id, owner: ownerId});
  if (!found) throw new ApiError(404, 'Restaurant not found');
  return found;
}

export function routes(io: Server) {
  const r = Router();
  const limiter = rateLimit({windowMs: 15 * 60 * 1000, limit: 20});
  const session = (user: {id: string; name: string; role: string}) => ({
    token: jwt.sign({sub: user.id}, SECRET, {expiresIn: '1d'}),
    user: {id: user.id, name: user.name, role: user.role},
  });
  const ok = (data: unknown) => ({success: true, data});

  r.post('/auth/register', limiter, async (req, res) => {
    const {password, ...body} = registerBody.parse(req.body);
    const user = await User.create({...body, passwordHash: await bcrypt.hash(password, 12)});
    res.status(201).json(ok(session(user)));
  });

  r.post('/auth/login', limiter, async (req, res) => {
    const {email, password} = credentials.parse(req.body);
    const user = await User.findOne({email: email.toLowerCase()}).select('+passwordHash');
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      throw new ApiError(401, 'Wrong email or password');
    }
    res.json(ok(session(user)));
  });

  r.get('/restaurants', async (_req, res) => {
    res.json(ok(await Restaurant.find({approved: true}).select('-owner')));
  });

  r.get('/restaurants/:id', async (req, res) => {
    const restaurant = await Restaurant.findOne({_id: oid.parse(req.params.id), approved: true}).select('-owner');
    if (!restaurant) throw new ApiError(404, 'Restaurant not found');
    const menu = await Product.find({restaurant: restaurant._id, available: true});
    res.json(ok({restaurant, menu}));
  });

  r.post('/restaurants', auth('restaurant_owner'), async (req, res) => {
    const body = restaurantBody.parse(req.body);
    res.status(201).json(ok(await Restaurant.create({...body, owner: res.locals.user._id})));
  });

  r.patch('/admin/restaurants/:id/approve', auth('admin'), async (req, res) => {
    const found = await Restaurant.findByIdAndUpdate(
      oid.parse(req.params.id), {approved: true}, {returnDocument: 'after'});
    if (!found) throw new ApiError(404, 'Restaurant not found');
    res.json(ok(found));
  });

  r.post('/restaurants/:id/products', auth('restaurant_owner'), async (req, res) => {
    const restaurant = await ownRestaurant(oid.parse(req.params.id), res.locals.user._id);
    const body = productBody.parse(req.body);
    res.status(201).json(ok(await Product.create({...body, restaurant: restaurant._id})));
  });

  r.patch('/products/:id', auth('restaurant_owner'), async (req, res) => {
    const product = await Product.findById(oid.parse(req.params.id));
    if (!product) throw new ApiError(404, 'Product not found');
    await ownRestaurant(product.restaurant, res.locals.user._id);
    product.set(productBody.partial().parse(req.body));
    res.json(ok(await product.save()));
  });

  r.delete('/products/:id', auth('restaurant_owner'), async (req, res) => {
    const product = await Product.findById(oid.parse(req.params.id));
    if (!product) throw new ApiError(404, 'Product not found');
    await ownRestaurant(product.restaurant, res.locals.user._id);
    await product.deleteOne();
    res.json(ok(null));
  });

  r.post('/orders', auth('customer'), async (req, res) => {
    const {restaurantId, address, items} = orderBody.parse(req.body);
    const restaurant = await Restaurant.findOne({_id: restaurantId, approved: true});
    if (!restaurant) throw new ApiError(404, 'Restaurant not found');
    const products = await Product.find({
      _id: {$in: items.map(i => i.productId)}, restaurant: restaurant._id, available: true,
    });
    // Also rejects duplicate lines
    if (products.length !== items.length) throw new ApiError(400, 'Some items are unavailable');

    const lines = items.map(i => {
      const p = products.find(x => x.id === i.productId.toLowerCase())!;
      return {product: p._id, name: p.name, price: p.price, qty: i.qty};
    });
    const subtotal = lines.reduce((sum, l) => sum + l.price * l.qty, 0);
    const order = await Order.create({
      customer: res.locals.user._id, restaurant: restaurant._id, items: lines, address,
      subtotal, deliveryFee: restaurant.deliveryFee, total: subtotal + restaurant.deliveryFee,
    });
    io.to(`user:${restaurant.owner}`).emit('order:new', order);
    res.status(201).json(ok(order));
  });

  r.get('/orders', auth('customer'), async (_req, res) => {
    res.json(ok(await Order.find({customer: res.locals.user._id}).sort('-createdAt').limit(50)));
  });

  r.get('/restaurants/:id/orders', auth('restaurant_owner'), async (req, res) => {
    const restaurant = await ownRestaurant(oid.parse(req.params.id), res.locals.user._id);
    res.json(ok(await Order.find({restaurant: restaurant._id}).sort('-createdAt').limit(50)));
  });

  r.patch('/orders/:id/status', auth('restaurant_owner'), async (req, res) => {
    const {status} = z.object({status: z.enum(STATUSES)}).parse(req.body);
    const order = await Order.findById(oid.parse(req.params.id));
    if (!order) throw new ApiError(404, 'Order not found');
    await ownRestaurant(order.restaurant, res.locals.user._id);
    if (!NEXT[order.status]?.includes(status)) throw new ApiError(409, 'Invalid status change');
    // Match the old status too, so two simultaneous updates can't both win
    const updated = await Order.findOneAndUpdate(
      {_id: order._id, status: order.status}, {status}, {returnDocument: 'after'});
    if (!updated) throw new ApiError(409, 'Order was already updated');
    io.to(`user:${updated.customer}`).emit('order:status', {id: updated.id, status});
    res.json(ok(updated));
  });

  return r;
}
