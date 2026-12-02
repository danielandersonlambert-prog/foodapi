import { ApiError } from "./errors.js";

const USDA_SEARCH_URL = "https://api.nal.usda.gov/fdc/v1/foods/search";
const DEMO_KEY = "DEMO_KEY";

export function usdaApiUrl(): string {
  const override = process.env.USDA_API_URL?.trim();
  return override || USDA_SEARCH_URL;
}

export function usdaApiKey(): string {
  const key = process.env.USDA_API_KEY?.trim();
  if (key) {
    return key;
  }

  if (process.env.NODE_ENV === "production") {
    throw new ApiError(
      500,
      "MISSING_API_KEY",
      "USDA_API_KEY is not set. Add it in the Vercel project environment variables.",
    );
  }

  return DEMO_KEY;
}
