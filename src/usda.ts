import { usdaApiKey, usdaApiUrl } from "./config.js";
import { ApiError } from "./errors.js";

export interface FoodMacros {
  protein: number | null;
  fat: number | null;
  carbohydrates: number | null;
}

export interface FoodSummary {
  description: string;
  brandName: string | null;
  servingSize: number | null;
  servingSizeUnit: string | null;
  calories: number | null;
  macros: FoodMacros;
}

export interface FoodLookupResult {
  query: string;
  limit: number;
  totalHits: number;
  found: boolean;
  foods: FoodSummary[];
}

interface UsdaNutrient {
  nutrientName?: string;
  nutrientNumber?: string;
  unitName?: string;
  value?: number;
}

interface UsdaFood {
  fdcId: number;
  description: string;
  dataType?: string;
  brandOwner?: string;
  brandName?: string;
  foodCategory?: string;
  ingredients?: string;
  servingSize?: number;
  servingSizeUnit?: string;
  foodNutrients?: UsdaNutrient[];
}

interface UsdaSearchResponse {
  totalHits?: number;
  foods?: UsdaFood[];
}

function byNumber(nutrients: UsdaNutrient[], nutrientNumber: string): UsdaNutrient | undefined {
  return nutrients.find(
    (nutrient) => nutrient.nutrientNumber === nutrientNumber && nutrient.value !== undefined,
  );
}

function grams(nutrient: UsdaNutrient | undefined): number | null {
  if (nutrient?.value === undefined || !nutrient.unitName) {
    return null;
  }

  const unit = nutrient.unitName.toUpperCase();
  if (unit === "G") {
    return nutrient.value;
  }

  if (unit === "MG") {
    return nutrient.value / 1000;
  }

  return null;
}

function calories(nutrients: UsdaNutrient[]): number | null {
  const kcal = byNumber(nutrients, "208");
  if (kcal?.value !== undefined) {
    return kcal.value;
  }

  const namedKcal = nutrients.find(
    (nutrient) =>
      nutrient.nutrientName === "Energy" &&
      nutrient.unitName?.toUpperCase() === "KCAL" &&
      nutrient.value !== undefined,
  );
  if (namedKcal?.value !== undefined) {
    return namedKcal.value;
  }

  const kilojoules = byNumber(nutrients, "268");
  if (kilojoules?.value !== undefined) {
    return Math.round((kilojoules.value / 4.184) * 10) / 10;
  }

  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUsdaFood(value: unknown): value is UsdaFood {
  if (!isRecord(value)) {
    return false;
  }

  if (typeof value.fdcId !== "number" || typeof value.description !== "string") {
    return false;
  }

  if (value.foodNutrients !== undefined && !Array.isArray(value.foodNutrients)) {
    return false;
  }

  return true;
}

function parseSearchResponse(payload: unknown): UsdaSearchResponse {
  if (!isRecord(payload)) {
    throw new ApiError(
      502,
      "PARSE_ERROR",
      "USDA FoodData Central returned JSON that was not a food search result.",
    );
  }

  if (payload.totalHits !== undefined && typeof payload.totalHits !== "number") {
    throw new ApiError(
      502,
      "PARSE_ERROR",
      'USDA FoodData Central returned a food search result with an invalid "totalHits" value.',
    );
  }

  if (payload.foods !== undefined && !Array.isArray(payload.foods)) {
    throw new ApiError(
      502,
      "PARSE_ERROR",
      'USDA FoodData Central returned a food search result with an invalid "foods" list.',
    );
  }

  const foods = payload.foods ?? [];
  if (!foods.every(isUsdaFood)) {
    throw new ApiError(
      502,
      "PARSE_ERROR",
      "USDA FoodData Central returned a food record that was missing an id or description.",
    );
  }

  return {
    totalHits: payload.totalHits as number | undefined,
    foods: foods as UsdaFood[],
  };
}

function causeCode(error: unknown): string | undefined {
  if (!(error instanceof Error) || error.cause === undefined || error.cause === null) {
    return undefined;
  }

  if (typeof error.cause === "object" && "code" in error.cause && typeof error.cause.code === "string") {
    return error.cause.code;
  }

  return undefined;
}

function toNetworkError(error: unknown): ApiError {
  const timedOut =
    (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) ||
    causeCode(error) === "UND_ERR_CONNECT_TIMEOUT" ||
    causeCode(error) === "ETIMEDOUT";

  if (timedOut) {
    return new ApiError(
      504,
      "UPSTREAM_TIMEOUT",
      "The request to USDA FoodData Central timed out. Try again in a moment.",
    );
  }

  return new ApiError(
    503,
    "NETWORK_ERROR",
    "Could not connect to USDA FoodData Central. Check your network connection and try again.",
  );
}

function toUpstreamError(status: number): ApiError {
  if (status === 429) {
    return new ApiError(
      429,
      "UPSTREAM_RATE_LIMIT",
      "USDA FoodData Central rate limit exceeded. Wait and try again.",
    );
  }

  if (status === 401 || status === 403) {
    return new ApiError(
      502,
      "UPSTREAM_UNAVAILABLE",
      "USDA FoodData Central rejected the API key. Set a valid USDA_API_KEY and try again.",
    );
  }

  if (status >= 500) {
    return new ApiError(
      502,
      "UPSTREAM_UNAVAILABLE",
      "USDA FoodData Central is unavailable. Try again later.",
    );
  }

  return new ApiError(
    502,
    "UPSTREAM_UNAVAILABLE",
    "USDA FoodData Central rejected the food search. Try a different food name.",
  );
}

function extractFood(food: UsdaFood): FoodSummary {
  const nutrients = food.foodNutrients ?? [];

  return {
    description: food.description,
    brandName: food.brandName ?? food.brandOwner ?? null,
    servingSize: food.servingSize ?? null,
    servingSizeUnit: food.servingSizeUnit ?? null,
    calories: calories(nutrients),
    macros: {
      protein: grams(byNumber(nutrients, "203")),
      fat: grams(byNumber(nutrients, "204")),
      carbohydrates: grams(byNumber(nutrients, "205")),
    },
  };
}

export async function getFoods(query: string, limit: number): Promise<FoodLookupResult> {
  const apiKey = usdaApiKey();
  const url = new URL(usdaApiUrl());
  url.searchParams.set("api_key", apiKey);
  url.searchParams.set("query", query);
  url.searchParams.set("pageSize", String(limit));

  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  } catch (error) {
    throw toNetworkError(error);
  }

  if (!response.ok) {
    throw toUpstreamError(response.status);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError(
      502,
      "PARSE_ERROR",
      "USDA FoodData Central returned invalid JSON. Try again later.",
    );
  }

  const body = parseSearchResponse(payload);
  const foods = (body.foods ?? []).map(extractFood);

  return {
    query,
    limit,
    totalHits: body.totalHits ?? foods.length,
    found: foods.length > 0,
    foods,
  };
}
