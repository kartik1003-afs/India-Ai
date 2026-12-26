import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import {
  Cart,
  Dish,
  GroupOrder,
  Order,
  OrderConfirmation,
  Restaurant,
  UserProfile,
} from '../shared/types.js';
import { getCityCenter } from './geo.js';

interface PersistedState {
  users: UserProfile[];
  carts: Cart[];
  orders: Order[];
  confirmations: OrderConfirmation[];
  groupOrders: GroupOrder[];
}

export class TwiggyDatabase {
  public restaurants: Restaurant[] = [];
  public restaurantById = new Map<string, Restaurant>();
  public dishes: Dish[] = [];
  public dishById = new Map<string, Dish>();
  public dishesByRestaurant = new Map<string, Dish[]>();

  public usersById = new Map<string, UserProfile>();
  public usersByEmail = new Map<string, UserProfile>();
  public cartsByUser = new Map<string, Cart>();
  public ordersById = new Map<string, Order>();
  public ordersByUser = new Map<string, Order[]>();
  public confirmationsById = new Map<string, OrderConfirmation>();
  public groupOrdersById = new Map<string, GroupOrder>();

  private dbPath: string;
  private dataDir: string;

  constructor(options?: { dbPath?: string; dataDir?: string }) {
    this.dataDir = options?.dataDir ?? path.resolve(process.cwd(), 'data', 'twiggy_genie_v1');
    this.dbPath =
      options?.dbPath ??
      (process.env.VERCEL
        ? path.join('/tmp', 'twiggy.json')
        : path.resolve(process.cwd(), 'data', 'twiggy.json'));
    this.loadDataset();
    this.loadState();
  }

  private loadDataset(): void {
    const restPath = path.join(this.dataDir, 'restaurants.json');
    const dishPath = path.join(this.dataDir, 'dishes.json');

    const rawRestaurants = fs.readFileSync(restPath, 'utf-8');
    const rawDishes = fs.readFileSync(dishPath, 'utf-8');

    this.restaurants = JSON.parse(rawRestaurants) as Restaurant[];
    this.dishes = JSON.parse(rawDishes) as Dish[];

    this.restaurantById.clear();
    for (const r of this.restaurants) {
      this.restaurantById.set(r.id, r);
    }

    this.dishById.clear();
    this.dishesByRestaurant.clear();
    for (const d of this.dishes) {
      this.dishById.set(d.id, d);
      const list = this.dishesByRestaurant.get(d.restaurant_id) ?? [];
      list.push(d);
      this.dishesByRestaurant.set(d.restaurant_id, list);
    }
  }

  private loadState(): void {
    if (fs.existsSync(this.dbPath)) {
      try {
        const raw = fs.readFileSync(this.dbPath, 'utf-8');
        const state = JSON.parse(raw) as PersistedState;
        this.usersById.clear();
        this.usersByEmail.clear();
        for (const u of state.users ?? []) {
          this.usersById.set(u.id, u);
          this.usersByEmail.set(u.email.toLowerCase(), u);
        }
        this.cartsByUser.clear();
        for (const c of state.carts ?? []) {
          this.cartsByUser.set(c.userId, c);
        }
        this.ordersById.clear();
        this.ordersByUser.clear();
        for (const o of state.orders ?? []) {
          this.ordersById.set(o.id, o);
          const list = this.ordersByUser.get(o.userId) ?? [];
          list.push(o);
          this.ordersByUser.set(o.userId, list);
        }
        this.confirmationsById.clear();
        for (const conf of state.confirmations ?? []) {
          this.confirmationsById.set(conf.confirmationId, conf);
        }
        this.groupOrdersById.clear();
        for (const go of state.groupOrders ?? []) {
          this.groupOrdersById.set(go.id, go);
        }
      } catch {
        this.seedDemoUsers();
      }
    } else {
      this.seedDemoUsers();
    }
  }

  public seedDemoUsers(): void {
    if (this.usersByEmail.has('demo@twiggy.in')) return;
    const blr = getCityCenter('Bengaluru');
    const demoUser: UserProfile = {
      id: 'U_DEMO_1',
      email: 'demo@twiggy.in',
      name: 'Aarav Sharma',
      passwordHash: bcrypt.hashSync('twiggy123', 8),
      address: blr.defaultAddress,
      lat: blr.lat,
      lng: blr.lng,
      city: 'Bengaluru',
      diet: 'veg',
      allergens: ['peanut'],
      budget: 500,
      createdAt: new Date().toISOString(),
    };
    this.usersById.set(demoUser.id, demoUser);
    this.usersByEmail.set(demoUser.email, demoUser);

    // Seed one past delivered order for preference memory (G2)
    const pastOrder: Order = {
      id: 'ORD_DEMO_001',
      userId: demoUser.id,
      restaurantId: 'R001',
      restaurantName: 'Chaat Hub 1',
      items: [
        {
          dishId: 'D0001',
          restaurantId: 'R001',
          name: 'Mysore Masala Dosa',
          price: 343,
          quantity: 1,
          veg_type: 'veg',
          jain_friendly: false,
          allergens: [],
          spice_level: 4,
          prep_minutes: 10,
        },
      ],
      subtotal: 343,
      deliveryFee: 25,
      total: 368,
      deliveryAddress: demoUser.address,
      etaMinutes: 25,
      status: 'DELIVERED',
      statusHistory: [
        { status: 'PLACED', timestamp: new Date(Date.now() - 86400000).toISOString() },
        { status: 'DELIVERED', timestamp: new Date(Date.now() - 84600000).toISOString() },
      ],
      createdAt: new Date(Date.now() - 86400000).toISOString(),
      updatedAt: new Date(Date.now() - 84600000).toISOString(),
    };
    this.ordersById.set(pastOrder.id, pastOrder);
    this.ordersByUser.set(demoUser.id, [pastOrder]);
    this.persist();
  }

  public persist(): void {
    const dir = path.dirname(this.dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const state: PersistedState = {
      users: Array.from(this.usersById.values()),
      carts: Array.from(this.cartsByUser.values()),
      orders: Array.from(this.ordersById.values()),
      confirmations: Array.from(this.confirmationsById.values()),
      groupOrders: Array.from(this.groupOrdersById.values()),
    };
    const tmpPath = `${this.dbPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(tmpPath, this.dbPath);
  }

  public getOrCreateCart(userId: string): Cart {
    let cart = this.cartsByUser.get(userId);
    if (!cart) {
      cart = {
        userId,
        restaurantId: null,
        restaurantName: null,
        items: [],
        updatedAt: new Date().toISOString(),
      };
      this.cartsByUser.set(userId, cart);
    }
    return cart;
  }

  public saveCart(cart: Cart): void {
    cart.updatedAt = new Date().toISOString();
    this.cartsByUser.set(cart.userId, cart);
    this.persist();
  }

  public addOrder(order: Order): void {
    this.ordersById.set(order.id, order);
    const list = this.ordersByUser.get(order.userId) ?? [];
    list.unshift(order);
    this.ordersByUser.set(order.userId, list);
    this.persist();
  }
}

let singletonDb: TwiggyDatabase | null = null;

export function getDb(): TwiggyDatabase {
  if (!singletonDb) {
    singletonDb = new TwiggyDatabase({
      dbPath: process.env.TWIGGY_DB_PATH,
      dataDir: process.env.TWIGGY_DATA_DIR,
    });
  }
  return singletonDb;
}

export function resetDbForTests(options?: { dbPath?: string; dataDir?: string }): TwiggyDatabase {
  singletonDb = new TwiggyDatabase(options);
  return singletonDb;
}
