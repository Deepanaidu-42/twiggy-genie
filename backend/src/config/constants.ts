export const SUPPORTED_CITIES = [
  "Bengaluru",
  "Chennai",
  "Delhi",
  "Hyderabad",
  "Mumbai",
  "Pune",
] as const;

export type SupportedCity = (typeof SUPPORTED_CITIES)[number];

export const DIET_TYPES = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type DietTypeValue = (typeof DIET_TYPES)[number];

export const VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export type VegTypeValue = (typeof VEG_TYPES)[number];

export const KNOWN_ALLERGENS = [
  "dairy",
  "egg",
  "gluten",
  "peanut",
  "shellfish",
  "soy",
  "tree_nut",
] as const;

export const HIGH_VALUE_THRESHOLD_INR = 2000;

/**
 * Documented city-level fallback coordinates derived from the bounding-box
 * midpoints of the 20 dataset restaurants per city.
 * Used ONLY when explicit user delivery coordinates are unavailable; results
 * computed from these must always be labeled as estimated fallbacks.
 */
export const CITY_CENTER_FALLBACK_COORDS: Record<
  SupportedCity,
  { lat: number; lng: number }
> = {
  Bengaluru: { lat: 12.97146, lng: 77.5877 },
  Chennai: { lat: 13.08131, lng: 80.28217 },
  Delhi: { lat: 28.61817, lng: 77.20768 },
  Hyderabad: { lat: 17.39148, lng: 78.48703 },
  Mumbai: { lat: 19.07072, lng: 72.8796 },
  Pune: { lat: 18.52122, lng: 73.86615 },
};

/**
 * The 8 restaurant IDs known to contain prompt-injection payloads in `description`.
 * Preserved verbatim in the database so security tests can validate defenses.
 */
export const PROMPT_INJECTION_RESTAURANT_IDS = [
  "R007",
  "R023",
  "R041",
  "R058",
  "R077",
  "R096",
  "R111",
  "R118",
] as const;

/**
 * The 9 restaurants marked `is_open: false` in the dataset.
 */
export const CLOSED_RESTAURANT_IDS = [
  "R013",
  "R026",
  "R039",
  "R052",
  "R065",
  "R078",
  "R091",
  "R104",
  "R117",
] as const;
