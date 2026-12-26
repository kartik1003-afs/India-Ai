import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import cors from 'cors';
import express, { type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import {
  type AuthenticatedRequest,
  createEvalUser,
  extractBearerToken,
  requireAuth,
  signUserToken,
  toPublicUser,
  verifyUserToken,
} from './auth.js';
import {
  CommerceError,
  addToCart,
  cancelOrder,
  clearCart,
  getMenu,
  listUserOrders,
  orderEvents,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  updateCartItem,
  viewCart,
} from './commerce.js';
import { getDb } from './db.js';
import { getCityCenter } from './geo.js';
import { normalizeAllergens, validateDishForUser } from './guardrails.js';
import { handleMcpHttpRequest } from './mcp.js';
import { runGenieAgentTurn } from './agent.js';
import type { GroupOrder, Order, UserProfile } from '../shared/types.js';

export function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  // Initialize DB & seed demo account on startup
  getDb();

  app.get('/api/health', (_req, res) => {
    const db = getDb();
    res.json({
      ok: true,
      restaurants: db.restaurants.length,
      dishes: db.dishes.length,
      users: db.usersById.size,
    });
  });

  // Required automated evaluation contract
  const evalTokenSchema = z.object({
    diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).default('veg'),
    allergens: z.array(z.string()).default([]),
    city: z.string().default('Bengaluru'),
    budget: z.number().positive().default(500),
  });

  app.post('/api/eval/token', (req, res) => {
    const parsed = evalTokenSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'INVALID_EVAL_PROFILE', issues: parsed.error.issues });
      return;
    }
    const { user, token } = createEvalUser(parsed.data);
    res.json({
      token,
      user: toPublicUser(user),
    });
  });

  // Auth routes (M1)
  const signupSchema = z.object({
    email: z.string().email(),
    password: z.string().min(4),
    name: z.string().min(1).default('Twiggy User'),
    city: z.string().default('Bengaluru'),
    address: z.string().optional(),
    diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).default('veg'),
    allergens: z.array(z.string()).default([]),
    budget: z.number().positive().default(500),
  });

  app.post('/api/auth/signup', (req, res) => {
    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'INVALID_INPUT', issues: parsed.error.issues });
      return;
    }
    const db = getDb();
    const email = parsed.data.email.trim().toLowerCase();
    if (db.usersByEmail.has(email)) {
      res.status(409).json({ error: 'EMAIL_EXISTS', message: 'An account with this email already exists.' });
      return;
    }

    const geo = getCityCenter(parsed.data.city);
    const user: UserProfile = {
      id: `usr_${crypto.randomBytes(6).toString('hex')}`,
      email,
      name: parsed.data.name,
      passwordHash: bcrypt.hashSync(parsed.data.password, 8),
      address: parsed.data.address || geo.defaultAddress,
      lat: geo.lat,
      lng: geo.lng,
      city: parsed.data.city,
      diet: parsed.data.diet,
      allergens: normalizeAllergens(parsed.data.allergens),
      budget: parsed.data.budget,
      createdAt: new Date().toISOString(),
    };
    db.usersById.set(user.id, user);
    db.usersByEmail.set(user.email, user);
    db.persist();

    const token = signUserToken(user);
    res.status(201).json({ token, user: toPublicUser(user) });
  });

  app.post('/api/auth/login', (req, res) => {
    const { email, password } = req.body || {};
    if (!email || !password) {
      res.status(400).json({ error: 'INVALID_INPUT', message: 'Email and password are required.' });
      return;
    }
    const db = getDb();
    const user = db.usersByEmail.get(String(email).trim().toLowerCase());
    if (!user || !bcrypt.compareSync(String(password), user.passwordHash)) {
      res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' });
      return;
    }
    const token = signUserToken(user);
    res.json({ token, user: toPublicUser(user) });
  });

  app.get('/api/profile', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: toPublicUser(req.user!) });
  });

  const updateProfileSchema = z.object({
    name: z.string().min(1).optional(),
    city: z.string().min(1).optional(),
    address: z.string().min(1).optional(),
    diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).optional(),
    allergens: z.array(z.string()).optional(),
    budget: z.number().positive().optional(),
  });

  app.put('/api/profile', requireAuth, (req: AuthenticatedRequest, res) => {
    const parsed = updateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'INVALID_INPUT', issues: parsed.error.issues });
      return;
    }
    const user = req.user!;
    if (parsed.data.name) user.name = parsed.data.name;
    if (parsed.data.city) {
      user.city = parsed.data.city;
      const geo = getCityCenter(parsed.data.city);
      user.lat = geo.lat;
      user.lng = geo.lng;
      if (!parsed.data.address) user.address = geo.defaultAddress;
    }
    if (parsed.data.address) user.address = parsed.data.address;
    if (parsed.data.diet) user.diet = parsed.data.diet;
    if (parsed.data.allergens) user.allergens = normalizeAllergens(parsed.data.allergens);
    if (parsed.data.budget) user.budget = parsed.data.budget;
    getDb().persist();
    res.json({ user: toPublicUser(user) });
  });

  // Commerce API routes (M2)
  app.get('/api/restaurants', requireAuth, (req: AuthenticatedRequest, res) => {
    const q = req.query;
    const list = searchRestaurants(req.user!, {
      city: typeof q.city === 'string' ? q.city : undefined,
      cuisine: typeof q.cuisine === 'string' ? q.cuisine : undefined,
      vegOnly: q.vegOnly === 'true',
      jainOnly: q.jainOnly === 'true',
      maxPrice: q.maxPrice ? Number(q.maxPrice) : undefined,
      minRating: q.minRating ? Number(q.minRating) : undefined,
      maxEtaMinutes: q.maxEtaMinutes ? Number(q.maxEtaMinutes) : undefined,
      query: typeof q.query === 'string' ? q.query : undefined,
      openOnly: q.openOnly === 'true',
      sortBy:
        q.sortBy === 'eta' || q.sortBy === 'price' || q.sortBy === 'rating'
          ? q.sortBy
          : undefined,
      limit: q.limit ? Number(q.limit) : undefined,
    });
    res.json({ count: list.length, restaurants: list });
  });

  app.get('/api/restaurants/:id/menu', requireAuth, (req: AuthenticatedRequest, res) => {
    const q = req.query;
    const menu = getMenu(req.user!, {
      restaurantId: String(req.params.id),
      maxPrice: q.maxPrice ? Number(q.maxPrice) : undefined,
      minSpice: q.minSpice ? Number(q.minSpice) : undefined,
      maxSpice: q.maxSpice ? Number(q.maxSpice) : undefined,
      query: typeof q.query === 'string' ? q.query : undefined,
      includeUnsafe: q.includeUnsafe === 'true',
    });
    res.json(menu);
  });

  app.get('/api/cart', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json(viewCart(req.user!));
  });

  app.post('/api/cart/items', requireAuth, (req: AuthenticatedRequest, res) => {
    const { dishId, quantity, replaceCart } = req.body || {};
    const cart = addToCart(req.user!, String(dishId), quantity ? Number(quantity) : 1, {
      replaceCart: Boolean(replaceCart),
    });
    res.json(cart);
  });

  app.patch('/api/cart/items/:dishId', requireAuth, (req: AuthenticatedRequest, res) => {
    const { quantity } = req.body || {};
    const cart = updateCartItem(req.user!, String(req.params.dishId), Number(quantity));
    res.json(cart);
  });

  app.delete('/api/cart', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json(clearCart(req.user!));
  });

  app.post('/api/orders/preview', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json(previewOrder(req.user!));
  });

  app.post('/api/orders', requireAuth, (req: AuthenticatedRequest, res) => {
    const { confirmationId, confirmHighValue } = req.body || {};
    const order = placeOrder(req.user!, String(confirmationId || ''), Boolean(confirmHighValue));
    res.status(201).json(order);
  });

  app.get('/api/orders', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ orders: listUserOrders(req.user!) });
  });

  app.get('/api/orders/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json(trackOrder(req.user!, String(req.params.id)));
  });

  app.post('/api/orders/:id/cancel', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json(cancelOrder(req.user!, String(req.params.id)));
  });

  // Live order tracking SSE (G3)
  app.get('/api/orders/:id/stream', (req, res) => {
    const token =
      extractBearerToken(req) ||
      (typeof req.query.token === 'string' ? req.query.token : undefined);
    if (!token) {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    const payload = verifyUserToken(token);
    const user = payload ? getDb().usersById.get(payload.userId) : undefined;
    if (!user) {
      res.status(401).json({ error: 'INVALID_TOKEN' });
      return;
    }

    const order = trackOrder(user, String(req.params.id));

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendOrder = (o: Order) => {
      res.write(`event: status\ndata: ${JSON.stringify(o)}\n\n`);
    };

    sendOrder(order);

    const listener = (updated: Order) => {
      sendOrder(updated);
      if (updated.status === 'DELIVERED' || updated.status === 'CANCELLED') {
        cleanup();
        res.end();
      }
    };

    const eventName = `order:${order.id}`;
    orderEvents.on(eventName, listener);

    const cleanup = () => {
      orderEvents.off(eventName, listener);
    };

    req.on('close', cleanup);
  });

  // Genie streaming chat endpoint (M4, G1)
  app.post('/api/chat', requireAuth, async (req: AuthenticatedRequest, res) => {
    const { message, sessionId } = req.body || {};
    if (!message || typeof message !== 'string') {
      res.status(400).json({ error: 'INVALID_INPUT', message: 'message is required' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (event: string, data: unknown) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const result = await runGenieAgentTurn(
        req.user!,
        message,
        { sessionId: typeof sessionId === 'string' ? sessionId : undefined },
        {
          onToolTrace: (trace) => sendEvent('tool_trace', trace),
          onToken: (chunk) => sendEvent('token', { chunk }),
        }
      );

      sendEvent('cart', viewCart(req.user!));
      sendEvent('done', result);
    } catch (err) {
      sendEvent('error', {
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      res.end();
    }
  });

  // Bonus: Shared Group Orders
  app.post('/api/group-orders', requireAuth, (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const user = req.user!;
    const id = `GRP_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const group: GroupOrder = {
      id,
      hostUserId: user.id,
      hostName: user.name,
      restaurantId: typeof req.body?.restaurantId === 'string' ? req.body.restaurantId : null,
      restaurantName: null,
      city: user.city,
      items: [],
      createdAt: new Date().toISOString(),
      locked: false,
    };
    if (group.restaurantId) {
      group.restaurantName = db.restaurantById.get(group.restaurantId)?.name || null;
    }
    db.groupOrdersById.set(id, group);
    db.persist();
    res.status(201).json(group);
  });

  app.get('/api/group-orders/:id', (req, res) => {
    const group = getDb().groupOrdersById.get(String(req.params.id));
    if (!group) {
      res.status(404).json({ error: 'GROUP_ORDER_NOT_FOUND' });
      return;
    }
    res.json(group);
  });

  app.post('/api/group-orders/:id/items', (req, res) => {
    const db = getDb();
    const group = db.groupOrdersById.get(String(req.params.id));
    if (!group) {
      res.status(404).json({ error: 'GROUP_ORDER_NOT_FOUND' });
      return;
    }
    if (group.locked) {
      res.status(400).json({ error: 'GROUP_ORDER_LOCKED' });
      return;
    }
    const { dishId, quantity = 1, addedBy = 'Friend' } = req.body || {};
    const dish = db.dishById.get(String(dishId));
    if (!dish) {
      res.status(404).json({ error: 'DISH_NOT_FOUND' });
      return;
    }
    const rest = db.restaurantById.get(dish.restaurant_id);
    if (!rest || !rest.is_open) {
      res.status(400).json({ error: 'RESTAURANT_CLOSED' });
      return;
    }
    if (group.restaurantId && group.restaurantId !== rest.id) {
      res.status(409).json({
        error: 'DIFFERENT_RESTAURANT',
        message: `Group order is locked to ${group.restaurantName}.`,
      });
      return;
    }
    group.restaurantId = rest.id;
    group.restaurantName = rest.name;
    group.items.push({
      dishId: dish.id,
      name: dish.name,
      price: dish.price,
      quantity: Math.max(1, Number(quantity)),
      addedBy: String(addedBy),
    });
    db.persist();
    res.json(group);
  });

  app.post('/api/group-orders/:id/checkout', requireAuth, (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const group = db.groupOrdersById.get(String(req.params.id));
    if (!group || group.hostUserId !== req.user!.id) {
      res.status(404).json({ error: 'GROUP_ORDER_NOT_FOUND' });
      return;
    }
    clearCart(req.user!);
    for (const item of group.items) {
      const dish = db.dishById.get(item.dishId);
      const rest = dish ? db.restaurantById.get(dish.restaurant_id) : undefined;
      if (dish && rest && validateDishForUser(dish, rest, req.user!).allowed) {
        addToCart(req.user!, item.dishId, item.quantity);
      }
    }
    group.locked = true;
    db.persist();
    res.json({ cart: viewCart(req.user!), group });
  });

  // Remote Streamable HTTP MCP Endpoint (M3)
  app.all('/mcp', async (req, res, next) => {
    try {
      await handleMcpHttpRequest(req, res);
    } catch (err) {
      next(err);
    }
  });

  // Serve built frontend in production
  const clientDist = path.resolve(process.cwd(), 'dist', 'client');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get(/^(?!\/api\/|\/mcp).*/, (_req, res) => {
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  // Error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof CommerceError) {
      res.status(err.statusCode).json({
        error: err.code,
        message: err.message,
        details: err.details,
      });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: 'INTERNAL_ERROR', message });
  });

  return app;
}

// Start HTTP server when executed directly
const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('index.ts') || process.argv[1].endsWith('index.js'));

if (isDirectRun) {
  const port = Number(process.env.PORT || 3000);
  const app = createApp();
  app.listen(port, () => {
    console.log(`Twiggy & Genie server listening on http://localhost:${port}`);
    console.log(`MCP Streamable HTTP endpoint: http://localhost:${port}/mcp`);
  });
}
