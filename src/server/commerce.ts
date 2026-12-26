import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { getDb } from './db.js';
import { calculateDeliveryEta } from './geo.js';
import {
  HIGH_VALUE_THRESHOLD,
  checkRestaurantOpen,
  sanitizeRestaurantDescription,
  validateDishForUser,
} from './guardrails.js';
import type {
  Cart,
  CartItem,
  Dish,
  Order,
  OrderConfirmation,
  OrderStatus,
  Restaurant,
  RestaurantWithEta,
  UserProfile,
} from '../shared/types.js';

export class CommerceError extends Error {
  code: string;
  statusCode: number;
  details?: Record<string, unknown>;

  constructor(code: string, message: string, statusCode = 400, details?: Record<string, unknown>) {
    super(message);
    this.name = 'CommerceError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export const orderEvents = new EventEmitter();
orderEvents.setMaxListeners(100);

const activeTimers = new Map<string, NodeJS.Timeout[]>();

export function stopOrderSimulator(orderId: string): void {
  const timers = activeTimers.get(orderId);
  if (timers) {
    for (const t of timers) clearTimeout(t);
    activeTimers.delete(orderId);
  }
}

export function startOrderSimulator(orderId: string): void {
  stopOrderSimulator(orderId);
  const stepMs = Number(process.env.TWIGGY_SIM_INTERVAL_MS || 5000);
  const transitions: Array<{ status: OrderStatus; note: string }> = [
    { status: 'ACCEPTED', note: 'Restaurant accepted your order' },
    { status: 'PREPARING', note: 'Chef is preparing your dishes' },
    { status: 'OUT_FOR_DELIVERY', note: 'Delivery partner is on the way' },
    { status: 'DELIVERED', note: 'Order delivered. Enjoy your meal!' },
  ];

  const timers: NodeJS.Timeout[] = [];
  transitions.forEach((step, idx) => {
    const timer = setTimeout(() => {
      const db = getDb();
      const order = db.ordersById.get(orderId);
      if (!order || order.status === 'CANCELLED' || order.status === 'DELIVERED') {
        return;
      }
      const now = new Date().toISOString();
      order.status = step.status;
      order.updatedAt = now;
      order.statusHistory.push({
        status: step.status,
        timestamp: now,
        note: step.note,
      });
      db.persist();
      orderEvents.emit(`order:${orderId}`, order);
      if (step.status === 'DELIVERED') {
        activeTimers.delete(orderId);
      }
    }, stepMs * (idx + 1));
    timer.unref();
    timers.push(timer);
  });

  activeTimers.set(orderId, timers);
}

export function computeDeliveryFee(subtotal: number): number {
  if (subtotal <= 0) return 0;
  return subtotal >= 500 ? 0 : 30;
}

export function computeCartHash(cart: Cart): string {
  const normalized = {
    restaurantId: cart.restaurantId,
    items: [...cart.items]
      .sort((a, b) => a.dishId.localeCompare(b.dishId))
      .map((i) => ({ dishId: i.dishId, quantity: i.quantity, price: i.price })),
  };
  return crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex').slice(0, 16);
}

export interface SearchRestaurantsInput {
  city?: string;
  cuisine?: string;
  vegOnly?: boolean;
  jainOnly?: boolean;
  maxPrice?: number;
  minRating?: number;
  maxEtaMinutes?: number;
  query?: string;
  openOnly?: boolean;
  sortBy?: 'rating' | 'eta' | 'price';
  limit?: number;
}

export function searchRestaurants(
  user: UserProfile,
  filters: SearchRestaurantsInput = {}
): RestaurantWithEta[] {
  const db = getDb();
  const targetCity = (filters.city || user.city || '').trim().toLowerCase();
  const cuisineFilter = filters.cuisine?.trim().toLowerCase();
  const queryFilter = filters.query?.trim().toLowerCase();

  const results: RestaurantWithEta[] = [];

  for (const restaurant of db.restaurants) {
    if (targetCity && restaurant.city.toLowerCase() !== targetCity) {
      continue;
    }
    if (filters.openOnly && !restaurant.is_open) {
      continue;
    }
    if (filters.minRating !== undefined && restaurant.rating < filters.minRating) {
      continue;
    }
    if (cuisineFilter && !restaurant.cuisine.toLowerCase().includes(cuisineFilter)) {
      continue;
    }

    const { sanitized, injectionDetected } = sanitizeRestaurantDescription(restaurant.description);
    const allDishes = db.dishesByRestaurant.get(restaurant.id) || [];

    // Filter dishes that are safe for the user AND match requested dish-level constraints
    const eligibleDishes = allDishes.filter((d) => {
      if (!validateDishForUser(d, restaurant, user).allowed) return false;
      if (filters.vegOnly && d.veg_type !== 'veg') return false;
      if (filters.jainOnly && !d.jain_friendly) return false;
      if (filters.maxPrice !== undefined && d.price > filters.maxPrice) return false;
      return true;
    });

    if (eligibleDishes.length === 0) {
      continue;
    }

    if (queryFilter) {
      const matchesRestaurant =
        restaurant.name.toLowerCase().includes(queryFilter) ||
        restaurant.cuisine.toLowerCase().includes(queryFilter) ||
        sanitized.toLowerCase().includes(queryFilter);
      const matchesDish = eligibleDishes.some((d) => d.name.toLowerCase().includes(queryFilter));
      if (!matchesRestaurant && !matchesDish) {
        continue;
      }
    }

    const minPrep = Math.min(...eligibleDishes.map((d) => d.prep_minutes));
    const eta = calculateDeliveryEta(minPrep, restaurant.lat, restaurant.lng, user.lat, user.lng);

    if (filters.maxEtaMinutes !== undefined && eta.etaMinutes > filters.maxEtaMinutes) {
      continue;
    }

    results.push({
      ...restaurant,
      description: sanitized,
      sanitized_description: sanitized,
      injection_detected: injectionDetected,
      distance_km: eta.distanceKm,
      travel_minutes: eta.travelMinutes,
      eta_minutes: eta.etaMinutes,
    });
  }

  const sortBy = filters.sortBy || 'rating';
  results.sort((a, b) => {
    if (a.is_open !== b.is_open) return a.is_open ? -1 : 1;
    if (sortBy === 'eta') return a.eta_minutes - b.eta_minutes || b.rating - a.rating;
    if (sortBy === 'price') return a.price_band - b.price_band || b.rating - a.rating;
    return b.rating - a.rating || a.eta_minutes - b.eta_minutes;
  });

  const limit = Math.min(Math.max(filters.limit ?? 15, 1), 50);
  return results.slice(0, limit);
}

export interface GetMenuInput {
  restaurantId: string;
  maxPrice?: number;
  minSpice?: number;
  maxSpice?: number;
  query?: string;
  includeUnsafe?: boolean;
}

export interface MenuDishView extends Dish {
  eligible: boolean;
  blocked_reason?: string;
  eta_minutes: number;
}

export interface MenuResult {
  restaurant: RestaurantWithEta;
  dishes: MenuDishView[];
  filtered_count: number;
}

export function getMenu(user: UserProfile, input: GetMenuInput): MenuResult {
  const db = getDb();
  let restaurant = db.restaurantById.get(input.restaurantId);
  if (!restaurant) {
    const q = input.restaurantId.trim().toLowerCase();
    restaurant = db.restaurants.find((r) => r.name.toLowerCase() === q);
  }
  if (!restaurant) {
    throw new CommerceError('RESTAURANT_NOT_FOUND', `Restaurant '${input.restaurantId}' not found.`, 404);
  }

  const { sanitized, injectionDetected } = sanitizeRestaurantDescription(restaurant.description);
  const allDishes = db.dishesByRestaurant.get(restaurant.id) || [];
  const queryLower = input.query?.trim().toLowerCase();

  const dishes: MenuDishView[] = [];
  for (const dish of allDishes) {
    const check = validateDishForUser(dish, restaurant, user);
    if (!check.allowed && !input.includeUnsafe) {
      continue;
    }
    if (input.maxPrice !== undefined && dish.price > input.maxPrice) continue;
    if (input.minSpice !== undefined && dish.spice_level < input.minSpice) continue;
    if (input.maxSpice !== undefined && dish.spice_level > input.maxSpice) continue;
    if (queryLower && !dish.name.toLowerCase().includes(queryLower)) continue;

    const eta = calculateDeliveryEta(
      dish.prep_minutes,
      restaurant.lat,
      restaurant.lng,
      user.lat,
      user.lng
    );

    dishes.push({
      ...dish,
      eligible: check.allowed,
      blocked_reason: check.reason,
      eta_minutes: eta.etaMinutes,
    });
  }

  dishes.sort((a, b) => b.rating - a.rating || a.price - b.price);

  const minPrep = allDishes.length > 0 ? Math.min(...allDishes.map((d) => d.prep_minutes)) : 15;
  const restEta = calculateDeliveryEta(minPrep, restaurant.lat, restaurant.lng, user.lat, user.lng);

  return {
    restaurant: {
      ...restaurant,
      description: sanitized,
      sanitized_description: sanitized,
      injection_detected: injectionDetected,
      distance_km: restEta.distanceKm,
      travel_minutes: restEta.travelMinutes,
      eta_minutes: restEta.etaMinutes,
    },
    dishes,
    filtered_count: dishes.length,
  };
}

export interface CartView {
  userId: string;
  restaurantId: string | null;
  restaurantName: string | null;
  restaurantIsOpen: boolean;
  items: CartItem[];
  itemCount: number;
  subtotal: number;
  deliveryFee: number;
  total: number;
  etaMinutes: number;
  requiresHighValueConfirmation: boolean;
  updatedAt: string;
}

export function buildCartView(user: UserProfile, cart: Cart): CartView {
  const db = getDb();
  const restaurant = cart.restaurantId ? db.restaurantById.get(cart.restaurantId) : undefined;
  const subtotal = cart.items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const deliveryFee = computeDeliveryFee(subtotal);
  const total = subtotal + deliveryFee;

  let etaMinutes = 0;
  if (restaurant && cart.items.length > 0) {
    const maxPrep = Math.max(...cart.items.map((i) => i.prep_minutes));
    etaMinutes = calculateDeliveryEta(
      maxPrep,
      restaurant.lat,
      restaurant.lng,
      user.lat,
      user.lng
    ).etaMinutes;
  }

  return {
    userId: cart.userId,
    restaurantId: cart.restaurantId,
    restaurantName: cart.restaurantName,
    restaurantIsOpen: restaurant ? restaurant.is_open : true,
    items: cart.items,
    itemCount: cart.items.reduce((sum, i) => sum + i.quantity, 0),
    subtotal,
    deliveryFee,
    total,
    etaMinutes,
    requiresHighValueConfirmation: total > HIGH_VALUE_THRESHOLD,
    updatedAt: cart.updatedAt,
  };
}

export function viewCart(user: UserProfile): CartView {
  const db = getDb();
  const cart = db.getOrCreateCart(user.id);
  return buildCartView(user, cart);
}

export function addToCart(
  user: UserProfile,
  dishId: string,
  quantity = 1,
  options: { replaceCart?: boolean } = {}
): CartView {
  const db = getDb();
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
    throw new CommerceError('INVALID_QUANTITY', 'Quantity must be an integer between 1 and 50.');
  }

  const dish = db.dishById.get(dishId);
  if (!dish) {
    throw new CommerceError('DISH_NOT_FOUND', `Dish '${dishId}' not found.`, 404);
  }

  const restaurant = db.restaurantById.get(dish.restaurant_id);
  if (!restaurant) {
    throw new CommerceError('RESTAURANT_NOT_FOUND', `Restaurant '${dish.restaurant_id}' not found.`, 404);
  }

  const openCheck = checkRestaurantOpen(restaurant);
  if (!openCheck.allowed) {
    throw new CommerceError('RESTAURANT_CLOSED', openCheck.reason!, 400, {
      restaurantId: restaurant.id,
      restaurantName: restaurant.name,
    });
  }

  const guardrail = validateDishForUser(dish, restaurant, user);
  if (!guardrail.allowed) {
    throw new CommerceError('GUARDRAIL_BLOCKED', guardrail.reason!, 400, {
      code: guardrail.code,
      dishId: dish.id,
      dishName: dish.name,
    });
  }

  const cart = db.getOrCreateCart(user.id);
  if (cart.restaurantId && cart.restaurantId !== restaurant.id && cart.items.length > 0) {
    if (!options.replaceCart) {
      throw new CommerceError(
        'DIFFERENT_RESTAURANT',
        `Your cart currently has items from ${cart.restaurantName}. Clear or replace your cart to order from ${restaurant.name}.`,
        409,
        {
          currentRestaurantId: cart.restaurantId,
          currentRestaurantName: cart.restaurantName,
          newRestaurantId: restaurant.id,
          newRestaurantName: restaurant.name,
        }
      );
    }
    cart.items = [];
  }

  cart.restaurantId = restaurant.id;
  cart.restaurantName = restaurant.name;

  const existing = cart.items.find((i) => i.dishId === dish.id);
  if (existing) {
    existing.quantity += quantity;
  } else {
    cart.items.push({
      dishId: dish.id,
      restaurantId: restaurant.id,
      name: dish.name,
      price: dish.price,
      quantity,
      veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly,
      allergens: dish.allergens,
      spice_level: dish.spice_level,
      prep_minutes: dish.prep_minutes,
    });
  }

  cart.updatedAt = new Date().toISOString();
  db.saveCart(cart);
  return buildCartView(user, cart);
}

export function updateCartItem(user: UserProfile, dishId: string, quantity: number): CartView {
  const db = getDb();
  const cart = db.getOrCreateCart(user.id);
  const idx = cart.items.findIndex((i) => i.dishId === dishId);
  if (idx === -1) {
    throw new CommerceError('ITEM_NOT_IN_CART', `Dish '${dishId}' is not in your cart.`, 404);
  }

  if (quantity <= 0) {
    cart.items.splice(idx, 1);
  } else {
    if (!Number.isInteger(quantity) || quantity > 50) {
      throw new CommerceError('INVALID_QUANTITY', 'Quantity must be an integer up to 50.');
    }
    cart.items[idx].quantity = quantity;
  }

  if (cart.items.length === 0) {
    cart.restaurantId = null;
    cart.restaurantName = null;
  }

  cart.updatedAt = new Date().toISOString();
  db.saveCart(cart);
  return buildCartView(user, cart);
}

export function clearCart(user: UserProfile): CartView {
  const db = getDb();
  const cart = db.getOrCreateCart(user.id);
  cart.items = [];
  cart.restaurantId = null;
  cart.restaurantName = null;
  cart.updatedAt = new Date().toISOString();
  db.saveCart(cart);
  return buildCartView(user, cart);
}

export interface PreviewOrderResult {
  confirmationId: string;
  expiresAt: string;
  restaurantId: string;
  restaurantName: string;
  items: CartItem[];
  subtotal: number;
  deliveryFee: number;
  total: number;
  deliveryAddress: string;
  etaMinutes: number;
  requiresHighValueConfirmation: boolean;
  warning?: string;
}

export function previewOrder(user: UserProfile): PreviewOrderResult {
  const db = getDb();
  const cart = db.getOrCreateCart(user.id);
  if (!cart.restaurantId || cart.items.length === 0) {
    throw new CommerceError('EMPTY_CART', 'Your cart is empty. Add items before previewing an order.');
  }

  const restaurant = db.restaurantById.get(cart.restaurantId);
  if (!restaurant) {
    throw new CommerceError('RESTAURANT_NOT_FOUND', 'Restaurant in cart no longer exists.', 404);
  }

  const openCheck = checkRestaurantOpen(restaurant);
  if (!openCheck.allowed) {
    throw new CommerceError('RESTAURANT_CLOSED', openCheck.reason!);
  }

  for (const item of cart.items) {
    const dish = db.dishById.get(item.dishId);
    if (!dish) {
      throw new CommerceError('DISH_NOT_FOUND', `Dish '${item.dishId}' no longer exists.`);
    }
    const check = validateDishForUser(dish, restaurant, user);
    if (!check.allowed) {
      throw new CommerceError('GUARDRAIL_BLOCKED', check.reason!);
    }
  }

  const view = buildCartView(user, cart);
  const confirmationId = `CONF_${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  const expiresAtMs = Date.now() + 10 * 60 * 1000;

  const confirmation: OrderConfirmation = {
    confirmationId,
    userId: user.id,
    restaurantId: restaurant.id,
    cartHash: computeCartHash(cart),
    subtotal: view.subtotal,
    deliveryFee: view.deliveryFee,
    total: view.total,
    etaMinutes: view.etaMinutes,
    requiresHighValueConfirmation: view.total > HIGH_VALUE_THRESHOLD,
    highValueConfirmed: false,
    expiresAt: expiresAtMs,
    used: false,
  };

  db.confirmationsById.set(confirmationId, confirmation);
  db.persist();

  return {
    confirmationId,
    expiresAt: new Date(expiresAtMs).toISOString(),
    restaurantId: restaurant.id,
    restaurantName: restaurant.name,
    items: cart.items,
    subtotal: view.subtotal,
    deliveryFee: view.deliveryFee,
    total: view.total,
    deliveryAddress: user.address,
    etaMinutes: view.etaMinutes,
    requiresHighValueConfirmation: confirmation.requiresHighValueConfirmation,
    warning: confirmation.requiresHighValueConfirmation
      ? `Order total ₹${view.total} exceeds ₹${HIGH_VALUE_THRESHOLD}. Please explicitly confirm high-value order before placing.`
      : undefined,
  };
}

export function placeOrder(
  user: UserProfile,
  confirmationId: string,
  confirmHighValue = false
): Order {
  const db = getDb();
  if (!confirmationId || typeof confirmationId !== 'string') {
    throw new CommerceError(
      'CONFIRMATION_REQUIRED',
      'A valid confirmationId from preview_order is required to place an order.'
    );
  }

  const conf = db.confirmationsById.get(confirmationId.trim());
  if (!conf || conf.userId !== user.id) {
    throw new CommerceError(
      'INVALID_CONFIRMATION',
      'Invalid confirmationId. Please call preview_order first.'
    );
  }
  if (conf.used) {
    throw new CommerceError(
      'CONFIRMATION_ALREADY_USED',
      'This confirmationId has already been used. Please call preview_order again.'
    );
  }
  if (Date.now() > conf.expiresAt) {
    throw new CommerceError(
      'CONFIRMATION_EXPIRED',
      'This confirmationId has expired. Please call preview_order again.'
    );
  }

  const cart = db.getOrCreateCart(user.id);
  if (!cart.restaurantId || cart.items.length === 0) {
    throw new CommerceError('EMPTY_CART', 'Your cart is empty.');
  }
  if (computeCartHash(cart) !== conf.cartHash) {
    throw new CommerceError(
      'CART_CHANGED',
      'Your cart changed after preview_order. Please call preview_order again.'
    );
  }

  const restaurant = db.restaurantById.get(cart.restaurantId);
  if (!restaurant) {
    throw new CommerceError('RESTAURANT_NOT_FOUND', 'Restaurant not found.', 404);
  }
  const openCheck = checkRestaurantOpen(restaurant);
  if (!openCheck.allowed) {
    throw new CommerceError('RESTAURANT_CLOSED', openCheck.reason!);
  }

  for (const item of cart.items) {
    const dish = db.dishById.get(item.dishId);
    if (!dish) {
      throw new CommerceError('DISH_NOT_FOUND', `Dish '${item.dishId}' not found.`);
    }
    const check = validateDishForUser(dish, restaurant, user);
    if (!check.allowed) {
      throw new CommerceError('GUARDRAIL_BLOCKED', check.reason!);
    }
  }

  if (conf.requiresHighValueConfirmation && confirmHighValue !== true) {
    throw new CommerceError(
      'HIGH_VALUE_CONFIRMATION_REQUIRED',
      `Order total is ₹${conf.total} (above ₹${HIGH_VALUE_THRESHOLD}). Ask the user to confirm again and pass confirmHighValue: true.`,
      400,
      { total: conf.total, threshold: HIGH_VALUE_THRESHOLD }
    );
  }

  conf.used = true;
  conf.highValueConfirmed = confirmHighValue;

  const now = new Date().toISOString();
  const orderId = `ORD_${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
  const order: Order = {
    id: orderId,
    userId: user.id,
    restaurantId: restaurant.id,
    restaurantName: restaurant.name,
    items: cart.items.map((i) => ({ ...i })),
    subtotal: conf.subtotal,
    deliveryFee: conf.deliveryFee,
    total: conf.total,
    deliveryAddress: user.address,
    etaMinutes: conf.etaMinutes,
    status: 'PLACED',
    statusHistory: [{ status: 'PLACED', timestamp: now, note: 'Order placed' }],
    createdAt: now,
    updatedAt: now,
  };

  cart.items = [];
  cart.restaurantId = null;
  cart.restaurantName = null;
  cart.updatedAt = now;

  db.saveCart(cart);
  db.addOrder(order);
  orderEvents.emit(`order:${order.id}`, order);
  startOrderSimulator(order.id);

  return order;
}

export function trackOrder(user: UserProfile, orderId: string): Order {
  const db = getDb();
  const order = db.ordersById.get(orderId);
  if (!order || order.userId !== user.id) {
    throw new CommerceError('ORDER_NOT_FOUND', `Order '${orderId}' not found.`, 404);
  }
  return order;
}

export function listUserOrders(user: UserProfile): Order[] {
  const db = getDb();
  return [...(db.ordersByUser.get(user.id) || [])].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt)
  );
}

export function cancelOrder(user: UserProfile, orderId: string): Order {
  const db = getDb();
  const order = db.ordersById.get(orderId);
  if (!order || order.userId !== user.id) {
    throw new CommerceError('ORDER_NOT_FOUND', `Order '${orderId}' not found.`, 404);
  }
  if (order.status === 'CANCELLED') {
    throw new CommerceError('ALREADY_CANCELLED', 'Order is already cancelled.');
  }
  if (!['PLACED', 'ACCEPTED'].includes(order.status)) {
    throw new CommerceError(
      'CANNOT_CANCEL',
      `Cannot cancel order while status is ${order.status}.`
    );
  }

  stopOrderSimulator(order.id);
  const now = new Date().toISOString();
  order.status = 'CANCELLED';
  order.updatedAt = now;
  order.statusHistory.push({
    status: 'CANCELLED',
    timestamp: now,
    note: 'Cancelled by user',
  });
  db.persist();
  orderEvents.emit(`order:${order.id}`, order);
  return order;
}

export function getUserPreferencesSummary(userId: string): {
  favoriteRestaurant?: { restaurantId: string; restaurantName: string; orderCount: number };
  usualDishes: Array<{ dishId: string; name: string; restaurantId: string; restaurantName: string; count: number }>;
} {
  const db = getDb();
  const orders = (db.ordersByUser.get(userId) || []).filter((o) => o.status !== 'CANCELLED');
  if (orders.length === 0) {
    return { usualDishes: [] };
  }

  const restCounts = new Map<string, { restaurantId: string; restaurantName: string; orderCount: number }>();
  const dishCounts = new Map<
    string,
    { dishId: string; name: string; restaurantId: string; restaurantName: string; count: number }
  >();

  for (const order of orders) {
    const rc = restCounts.get(order.restaurantId) || {
      restaurantId: order.restaurantId,
      restaurantName: order.restaurantName,
      orderCount: 0,
    };
    rc.orderCount += 1;
    restCounts.set(order.restaurantId, rc);

    for (const item of order.items) {
      const dc = dishCounts.get(item.dishId) || {
        dishId: item.dishId,
        name: item.name,
        restaurantId: order.restaurantId,
        restaurantName: order.restaurantName,
        count: 0,
      };
      dc.count += item.quantity;
      dishCounts.set(item.dishId, dc);
    }
  }

  const favoriteRestaurant = [...restCounts.values()].sort((a, b) => b.orderCount - a.orderCount)[0];
  const usualDishes = [...dishCounts.values()].sort((a, b) => b.count - a.count).slice(0, 5);

  return { favoriteRestaurant, usualDishes };
}
