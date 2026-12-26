import type { Request, Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { extractBearerToken, verifyUserToken } from './auth.js';
import { getDb } from './db.js';
import {
  CommerceError,
  addToCart,
  cancelOrder,
  getMenu,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  viewCart,
} from './commerce.js';
import type { UserProfile } from '../shared/types.js';

function toolOk(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  };
}

function toolErr(err: unknown) {
  const payload =
    err instanceof CommerceError
      ? { error: err.code, message: err.message, details: err.details }
      : { error: 'INTERNAL_ERROR', message: err instanceof Error ? err.message : String(err) };
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
  };
}

export function createTwiggyMcpServer(user: UserProfile): McpServer {
  const server = new McpServer({
    name: 'twiggy-mcp-server',
    version: '1.0.0',
  });

  server.registerTool(
    'search_restaurants',
    {
      title: 'Search Restaurants',
      description:
        'Search Twiggy restaurants filtered by city, cuisine, diet, price, rating, and delivery ETA. Automatically enforces user diet/allergen safety and strips prompt injections.',
      inputSchema: {
        city: z.string().optional().describe('City name (defaults to user profile city)'),
        cuisine: z.string().optional().describe('Cuisine filter (e.g., North Indian, South Indian, Chinese)'),
        vegOnly: z.boolean().optional().describe('Only include restaurants with vegetarian dishes'),
        jainOnly: z.boolean().optional().describe('Only include restaurants with Jain-friendly dishes'),
        maxPrice: z.number().positive().optional().describe('Max dish price in INR'),
        minRating: z.number().min(1).max(5).optional().describe('Minimum restaurant rating (1-5)'),
        maxEtaMinutes: z.number().positive().optional().describe('Maximum estimated delivery time in minutes'),
        query: z.string().optional().describe('Search query matching restaurant name, cuisine, or dish name'),
        openOnly: z.boolean().optional().describe('If true, exclude closed restaurants'),
        sortBy: z.enum(['rating', 'eta', 'price']).optional().describe('Sort order'),
        limit: z.number().int().min(1).max(50).optional().describe('Max results to return (default 15)'),
      },
    },
    async (args) => {
      try {
        const restaurants = searchRestaurants(user, args);
        return toolOk({
          city: args.city || user.city,
          userDiet: user.diet,
          userAllergens: user.allergens,
          count: restaurants.length,
          restaurants: restaurants.map((r) => ({
            id: r.id,
            name: r.name,
            city: r.city,
            cuisine: r.cuisine,
            description: r.sanitized_description,
            rating: r.rating,
            is_open: r.is_open,
            open_hours: r.open_hours,
            price_band: r.price_band,
            distance_km: r.distance_km,
            eta_minutes: r.eta_minutes,
          })),
        });
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    'get_menu',
    {
      title: 'Get Restaurant Menu',
      description:
        'Get the menu of a restaurant by ID (e.g. R001). Automatically filters out dishes violating the user diet or allergens unless includeUnsafe is true.',
      inputSchema: {
        restaurantId: z.string().describe('Restaurant ID (e.g. R001) or exact restaurant name'),
        maxPrice: z.number().positive().optional().describe('Maximum dish price in INR'),
        minSpice: z.number().int().min(1).max(5).optional().describe('Minimum spice level (1-5)'),
        maxSpice: z.number().int().min(1).max(5).optional().describe('Maximum spice level (1-5)'),
        query: z.string().optional().describe('Filter dishes by name substring'),
        includeUnsafe: z.boolean().optional().describe('Include blocked dishes marked eligible=false'),
      },
    },
    async (args) => {
      try {
        const menu = getMenu(user, args);
        return toolOk(menu);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    'add_to_cart',
    {
      title: 'Add Dish to Cart',
      description:
        'Add a dish to the authenticated user cart. Enforces open-restaurant, diet, and allergen guardrails in code.',
      inputSchema: {
        dishId: z.string().describe('Dish ID (e.g. D0001)'),
        quantity: z.number().int().min(1).max(50).optional().default(1).describe('Quantity to add'),
        replaceCart: z
          .boolean()
          .optional()
          .default(false)
          .describe('If true, clears existing items from another restaurant before adding'),
      },
    },
    async (args) => {
      try {
        const cart = addToCart(user, args.dishId, args.quantity ?? 1, {
          replaceCart: args.replaceCart ?? false,
        });
        return toolOk(cart);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    'view_cart',
    {
      title: 'View Cart',
      description: 'View the current user cart, subtotal, delivery fee, total, and ETA.',
      inputSchema: {},
    },
    async () => {
      try {
        return toolOk(viewCart(user));
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    'preview_order',
    {
      title: 'Preview Order',
      description:
        'Validate cart and generate a short-lived confirmationId required by place_order. Indicates if total exceeds ₹2,000.',
      inputSchema: {},
    },
    async () => {
      try {
        return toolOk(previewOrder(user));
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    'place_order',
    {
      title: 'Place Order',
      description:
        'Place an order using a valid, unexpired confirmationId from preview_order. Requires confirmHighValue=true when total > ₹2,000.',
      inputSchema: {
        confirmationId: z.string().describe('Confirmation ID returned by preview_order'),
        confirmHighValue: z
          .boolean()
          .optional()
          .default(false)
          .describe('Must be true when order total exceeds ₹2,000'),
      },
    },
    async (args) => {
      try {
        const order = placeOrder(user, args.confirmationId, args.confirmHighValue ?? false);
        return toolOk(order);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    'track_order',
    {
      title: 'Track Order',
      description: 'Track the live status and history of an order belonging to the authenticated user.',
      inputSchema: {
        orderId: z.string().describe('Order ID (e.g. ORD_...)'),
      },
    },
    async (args) => {
      try {
        return toolOk(trackOrder(user, args.orderId));
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    'cancel_order',
    {
      title: 'Cancel Order',
      description: 'Cancel an active order (allowed while status is PLACED or ACCEPTED).',
      inputSchema: {
        orderId: z.string().describe('Order ID to cancel'),
      },
    },
    async (args) => {
      try {
        return toolOk(cancelOrder(user, args.orderId));
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  return server;
}

export async function handleMcpHttpRequest(req: Request, res: Response): Promise<void> {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({
      jsonrpc: '2.0',
      error: { code: -32001, message: 'Unauthorized: Bearer token required' },
      id: null,
    });
    return;
  }

  let user: UserProfile | undefined;
  const payload = verifyUserToken(token);
  if (payload) {
    user = getDb().usersById.get(payload.userId);
  }

  if (!user) {
    res.status(401).json({
      jsonrpc: '2.0',
      error: { code: -32001, message: 'Unauthorized: Invalid or expired token' },
      id: null,
    });
    return;
  }

  const server = createTwiggyMcpServer(user);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });

  res.on('close', () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });

  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
