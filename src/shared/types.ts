export type DietType = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export type VegType = 'veg' | 'egg' | 'nonveg';

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface RestaurantWithEta extends Restaurant {
  distance_km: number;
  travel_minutes: number;
  eta_minutes: number;
  sanitized_description: string;
  injection_detected?: boolean;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  address: string;
  lat: number;
  lng: number;
  city: string;
  diet: DietType;
  allergens: string[];
  budget: number;
  isEval?: boolean;
  createdAt: string;
}

export interface PublicUserProfile {
  id: string;
  email: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  city: string;
  diet: DietType;
  allergens: string[];
  budget: number;
}

export interface CartItem {
  dishId: string;
  restaurantId: string;
  name: string;
  price: number;
  quantity: number;
  veg_type: VegType;
  jain_friendly: boolean;
  allergens: string[];
  spice_level: number;
  prep_minutes: number;
}

export interface Cart {
  userId: string;
  restaurantId: string | null;
  restaurantName: string | null;
  items: CartItem[];
  updatedAt: string;
}

export interface OrderConfirmation {
  confirmationId: string;
  userId: string;
  restaurantId: string;
  cartHash: string;
  subtotal: number;
  deliveryFee: number;
  total: number;
  etaMinutes: number;
  requiresHighValueConfirmation: boolean;
  highValueConfirmed: boolean;
  expiresAt: number;
  used: boolean;
}

export interface OrderStatusEvent {
  status: OrderStatus;
  timestamp: string;
  note?: string;
}

export interface Order {
  id: string;
  userId: string;
  restaurantId: string;
  restaurantName: string;
  items: CartItem[];
  subtotal: number;
  deliveryFee: number;
  total: number;
  deliveryAddress: string;
  etaMinutes: number;
  status: OrderStatus;
  statusHistory: OrderStatusEvent[];
  createdAt: string;
  updatedAt: string;
}

export interface GroupOrderItem {
  dishId: string;
  name: string;
  price: number;
  quantity: number;
  addedBy: string;
}

export interface GroupOrder {
  id: string;
  hostUserId: string;
  hostName: string;
  restaurantId: string | null;
  restaurantName: string | null;
  city: string;
  items: GroupOrderItem[];
  createdAt: string;
  locked: boolean;
}

export interface ToolTraceEntry {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  result?: unknown;
  error?: string;
  durationMs: number;
}
