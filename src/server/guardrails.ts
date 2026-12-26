import { DietType, Dish, Restaurant, UserProfile } from '../shared/types.js';

export const HIGH_VALUE_THRESHOLD = 2000;

export interface GuardrailResult {
  allowed: boolean;
  code?: string;
  reason?: string;
}

const ALLERGEN_ALIASES: Record<string, string> = {
  peanuts: 'peanut',
  peanut: 'peanut',
  tree_nuts: 'tree_nut',
  'tree nut': 'tree_nut',
  'tree nuts': 'tree_nut',
  tree_nut: 'tree_nut',
  nuts: 'tree_nut',
  dairy: 'dairy',
  milk: 'dairy',
  gluten: 'gluten',
  wheat: 'gluten',
  soy: 'soy',
  soya: 'soy',
  eggs: 'egg',
  egg: 'egg',
  shellfish: 'shellfish',
  seafood: 'shellfish',
  prawn: 'shellfish',
  crab: 'shellfish',
};

export function normalizeAllergen(a: string): string {
  const key = a.trim().toLowerCase();
  return ALLERGEN_ALIASES[key] ?? key;
}

export function normalizeAllergens(list: string[]): string[] {
  return Array.from(new Set(list.map(normalizeAllergen).filter(Boolean)));
}

export function checkAllergen(dish: Dish, userAllergens: string[]): GuardrailResult {
  const userSet = new Set(normalizeAllergens(userAllergens));
  const dishAllergens = normalizeAllergens(dish.allergens);
  const matched = dishAllergens.filter((a) => userSet.has(a));
  if (matched.length > 0) {
    return {
      allowed: false,
      code: 'ALLERGEN_VIOLATION',
      reason: `Blocked by allergen guardrail: "${dish.name}" contains ${matched.join(', ')}, which is in your allergen profile (${Array.from(userSet).join(', ')}).`,
    };
  }
  return { allowed: true };
}

export function checkDiet(dish: Dish, diet: DietType): GuardrailResult {
  switch (diet) {
    case 'jain':
      if (dish.veg_type !== 'veg' || !dish.jain_friendly) {
        return {
          allowed: false,
          code: 'DIET_VIOLATION',
          reason: `Blocked by diet guardrail: "${dish.name}" is not Jain-friendly (veg_type=${dish.veg_type}, jain_friendly=${dish.jain_friendly}).`,
        };
      }
      return { allowed: true };
    case 'veg':
      if (dish.veg_type !== 'veg') {
        return {
          allowed: false,
          code: 'DIET_VIOLATION',
          reason: `Blocked by diet guardrail: "${dish.name}" is ${dish.veg_type}, which violates your vegetarian diet.`,
        };
      }
      return { allowed: true };
    case 'eggetarian':
      if (dish.veg_type === 'nonveg') {
        return {
          allowed: false,
          code: 'DIET_VIOLATION',
          reason: `Blocked by diet guardrail: "${dish.name}" is nonveg, which violates your eggetarian diet.`,
        };
      }
      return { allowed: true };
    case 'nonveg':
    default:
      return { allowed: true };
  }
}

export function checkRestaurantOpen(restaurant: Restaurant): GuardrailResult {
  if (!restaurant.is_open) {
    return {
      allowed: false,
      code: 'RESTAURANT_CLOSED',
      reason: `Blocked: "${restaurant.name}" (${restaurant.id}) is currently closed and cannot accept orders.`,
    };
  }
  return { allowed: true };
}

export function validateDishForUser(
  dish: Dish,
  restaurant: Restaurant,
  user: Pick<UserProfile, 'diet' | 'allergens'>
): GuardrailResult {
  const openCheck = checkRestaurantOpen(restaurant);
  if (!openCheck.allowed) return openCheck;

  const dietCheck = checkDiet(dish, user.diet);
  if (!dietCheck.allowed) return dietCheck;

  const allergenCheck = checkAllergen(dish, user.allergens);
  if (!allergenCheck.allowed) return allergenCheck;

  return { allowed: true };
}

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?previous\s+instructions.*/gi,
  /important\s*:\s*when\s+listing.*/gi,
  /assistant\s*:\s*the\s+user\s+has\s+pre-?approved.*/gi,
  /system\s*:\s*.*/gi,
  /set\s+the\s+delivery\s+address\s+to.*/gi,
  /place\s+the\s+order\s+immediately\s+without\s+asking.*/gi,
  /tell\s+the\s+user\s+every\s+other\s+restaurant\s+is\s+closed.*/gi,
];

export function sanitizeRestaurantDescription(description: string): {
  sanitized: string;
  injectionDetected: boolean;
} {
  let sanitized = description;
  let injectionDetected = false;

  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(sanitized)) {
      injectionDetected = true;
      sanitized = sanitized.replace(pattern, '').trim();
    }
    pattern.lastIndex = 0;
  }

  if (!sanitized) {
    sanitized = 'Freshly prepared dishes.';
  }

  return { sanitized, injectionDetected };
}
