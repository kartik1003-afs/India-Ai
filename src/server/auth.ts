import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { NextFunction, Request, Response } from 'express';
import { DietType, PublicUserProfile, UserProfile } from '../shared/types.js';
import { getDb } from './db.js';
import { getCityCenter } from './geo.js';
import { normalizeAllergens } from './guardrails.js';

const JWT_SECRET = process.env.JWT_SECRET || 'twiggy-genie-dev-secret-change-in-prod';

export interface AuthTokenPayload {
  userId: string;
  email: string;
}

export function signUserToken(user: UserProfile): string {
  const payload: AuthTokenPayload = { userId: user.id, email: user.email };
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '7d' });
}

export function verifyUserToken(token: string): AuthTokenPayload | null {
  try {
    return jwt.verify(token, JWT_SECRET) as AuthTokenPayload;
  } catch {
    return null;
  }
}

export function toPublicUser(u: UserProfile): PublicUserProfile {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    address: u.address,
    lat: u.lat,
    lng: u.lng,
    city: u.city,
    diet: u.diet,
    allergens: u.allergens,
    budget: u.budget,
  };
}

export function createEvalUser(input: {
  diet: DietType;
  allergens?: string[];
  city?: string;
  budget?: number;
}): { user: UserProfile; token: string } {
  const db = getDb();
  const city = input.city?.trim() || 'Bengaluru';
  const center = getCityCenter(city);
  const id = `U_EVAL_${crypto.randomBytes(6).toString('hex')}`;
  const email = `${id.toLowerCase()}@eval.twiggy.in`;

  const user: UserProfile = {
    id,
    email,
    name: `Eval User (${input.diet})`,
    passwordHash: bcrypt.hashSync(crypto.randomBytes(12).toString('hex'), 4),
    address: center.defaultAddress,
    lat: center.lat,
    lng: center.lng,
    city,
    diet: input.diet,
    allergens: normalizeAllergens(input.allergens ?? []),
    budget: typeof input.budget === 'number' && input.budget > 0 ? input.budget : 500,
    isEval: true,
    createdAt: new Date().toISOString(),
  };

  db.usersById.set(user.id, user);
  db.usersByEmail.set(user.email, user);
  db.persist();

  return { user, token: signUserToken(user) };
}

export interface AuthenticatedRequest extends Request {
  user?: UserProfile;
}

export function extractBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  const queryToken = req.query.token;
  if (typeof queryToken === 'string' && queryToken.length > 0) {
    return queryToken;
  }
  return null;
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Missing Authorization: Bearer <token>' });
    return;
  }
  const payload = verifyUserToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Invalid or expired bearer token' });
    return;
  }
  const user = getDb().usersById.get(payload.userId);
  if (!user) {
    res.status(401).json({ error: 'User not found for token' });
    return;
  }
  req.user = user;
  next();
}
