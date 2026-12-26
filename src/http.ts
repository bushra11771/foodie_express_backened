import type {ErrorRequestHandler, RequestHandler} from 'express';
import jwt from 'jsonwebtoken';
import {z, ZodError} from 'zod';
import {ROLES, User} from './models.js';

export const SECRET = process.env.JWT_SECRET ?? '';
if (SECRET.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export const oid = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');

type Role = (typeof ROLES)[number];

export const auth = (...roles: Role[]): RequestHandler => async (req, res, next) => {
  let id: string;
  try {
    const token = req.headers.authorization?.replace('Bearer ', '') ?? '';
    id = (jwt.verify(token, SECRET, {algorithms: ['HS256']}) as {sub: string}).sub;
  } catch {
    throw new ApiError(401, 'Please log in');
  }
  const user = await User.findById(id);
  if (!user) throw new ApiError(401, 'Please log in');
  if (roles.length && !roles.includes(user.role)) throw new ApiError(403, 'Not allowed');
  res.locals.user = user;
  next();
};

export const onError: ErrorRequestHandler = (err, _req, res, _next) => {
  const status = err instanceof ZodError ? 400 : err.code === 11000 ? 409 : err.status ?? 500;
  const message =
    err instanceof ZodError ? err.issues.map(i => `${i.path.join('.')}: ${i.message}`).join(', ')
    : status === 409 ? 'Already exists'
    : status === 500 ? 'Something went wrong'
    : err.message;
  if (status === 500) console.error(err);
  res.status(status).json({success: false, message});
};
