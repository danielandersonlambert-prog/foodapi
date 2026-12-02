import cors from "cors";
import express, { type ErrorRequestHandler, type Request } from "express";
import rateLimit from "express-rate-limit";
import { ApiError, errorBody } from "./errors.js";
import { getFoods } from "./usda.js";

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;
const MAX_FOOD_LENGTH = 100;
const FOOD_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}\s&'.,()/%-]*$/u;

const foodSearchLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res
      .status(429)
      .json(
        errorBody(
          "RATE_LIMITED",
          "Too many food searches. Wait a minute and try again.",
        ),
      );
  },
});

function readQueryParam(value: Request["query"][string]): string | undefined {
  if (typeof value === "string") {
    return value;
  }

  if (Array.isArray(value) && typeof value[0] === "string") {
    return value[0];
  }

  return undefined;
}

function validateFoodParameter(value: Request["query"][string]): string {
  if (Array.isArray(value)) {
    throw new ApiError(
      400,
      "INVALID_FOOD_TYPE",
      'Query parameter "type" must be one food name, not a list. Example: /foods?type=apple',
    );
  }

  if (value !== undefined && typeof value !== "string") {
    throw new ApiError(
      400,
      "INVALID_FOOD_TYPE",
      'Query parameter "type" must be a food name. Example: /foods?type=apple',
    );
  }

  const food = value?.trim() ?? "";
  if (!food) {
    throw new ApiError(
      400,
      "INVALID_FOOD_TYPE",
      'Query parameter "type" is required. Example: /foods?type=apple',
    );
  }

  if (food.length < 2) {
    throw new ApiError(
      400,
      "INVALID_FOOD_TYPE",
      'Query parameter "type" must be at least 2 characters. Example: /foods?type=oat',
    );
  }

  if (food.length > MAX_FOOD_LENGTH) {
    throw new ApiError(
      400,
      "INVALID_FOOD_TYPE",
      `Query parameter "type" must be ${MAX_FOOD_LENGTH} characters or fewer.`,
    );
  }

  if (!FOOD_PATTERN.test(food)) {
    throw new ApiError(
      400,
      "INVALID_FOOD_TYPE",
      "Query parameter \"type\" may only contain letters, numbers, spaces, and & ' . , ( ) / % -. Example: /foods?type=cheddar%20cheese",
    );
  }

  return food;
}

function parseLimit(value: Request["query"][string]): number | null {
  const raw = readQueryParam(value);
  if (raw === undefined || raw.trim() === "") {
    return DEFAULT_LIMIT;
  }

  if (!/^\d+$/.test(raw)) {
    return null;
  }

  const limit = Number(raw);
  if (limit < 1 || limit > MAX_LIMIT) {
    return null;
  }

  return limit;
}

export function createApp() {
  const app = express();

  app.use(cors());
  app.use(express.json());

  app.get("/", (_req, res) => {
    res.json({
      message:
        "Welcome to the Food API. Search USDA FoodData Central for a food's description, brand, serving size, calories, and macros.",
      endpoints: [
        {
          method: "GET",
          path: "/",
          description: "Welcome message, available endpoints, and the USDA data disclaimer.",
        },
        {
          method: "GET",
          path: "/health",
          description: "Returns the API status and uptime in seconds.",
        },
        {
          method: "GET",
          path: "/foods",
          description: "Searches USDA FoodData Central for foods matching a name.",
          parameters: [
            {
              name: "type",
              required: true,
              description:
                "Food name. One value, 2 to 100 characters. Letters, numbers, spaces, and & ' . , ( ) / % - are allowed.",
            },
            {
              name: "limit",
              required: false,
              description: "How many results to return. A whole number from 1 to 50. Defaults to 10.",
            },
          ],
          example: "/foods?type=apple&limit=5",
        },
      ],
      disclaimer:
        "Food data comes from USDA FoodData Central. The data are in the public domain under CC0 1.0. Please list FoodData Central as the source. Suggested citation: U.S. Department of Agriculture, Agricultural Research Service. FoodData Central, 2019. fdc.nal.usda.gov.",
    });
  });

  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      uptime: Math.round(process.uptime()),
    });
  });

  app.get("/foods", foodSearchLimiter, async (req, res) => {
    const food = validateFoodParameter(req.query.type);
    const limit = parseLimit(req.query.limit);
    if (limit === null) {
      throw new ApiError(
        400,
        "INVALID_LIMIT",
        `Query parameter "limit" must be a whole number from 1 to ${MAX_LIMIT}. Example: /foods?type=apple&limit=5`,
      );
    }

    const result = await getFoods(food, limit);
    if (!result.found) {
      throw new ApiError(
        404,
        "FOOD_NOT_FOUND",
        `No foods found for "${food}". Check the spelling or try a broader name.`,
      );
    }

    res.json(result);
  });

  app.use((_req, res) => {
    res.status(404).json(errorBody("NOT_FOUND", "That route does not exist. Use /, /foods, or /health."));
  });

  const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }

    if (err instanceof ApiError) {
      res.status(err.status).json(errorBody(err.code, err.message));
      return;
    }

    if (err instanceof SyntaxError && "status" in err && err.status === 400) {
      res.status(400).json(errorBody("PARSE_ERROR", "The request body is not valid JSON."));
      return;
    }

    console.error(err);
    res.status(500).json(errorBody("INTERNAL_ERROR", "Something went wrong while searching for foods."));
  };

  app.use(errorHandler);

  return app;
}

const app = createApp();

export default app;
