import {
  CITY_CENTER_FALLBACK_COORDS,
  type SupportedCity,
} from "../config/constants.js";

export type EtaSourceValue =
  | "COORDINATES"
  | "CITY_CENTER_FALLBACK"
  | "CROSS_CITY_FALLBACK";

export interface EtaBreakdown {
  etaMinutes: number;
  prepMinutes: number;
  batchBufferMinutes: number;
  travelMinutes: number;
  distanceKm: number | null;
  etaSource: EtaSourceValue;
  isEstimated: boolean;
  crossCityDelivery: boolean;
  etaLabel: string;
  deliveryLat: number | null;
  deliveryLng: number | null;
}

const EARTH_RADIUS_KM = 6371;
const MINUTES_PER_KM = 4.5; // ~13.3 km/h urban metro courier average
const PICKUP_HANDOFF_MINUTES = 5;
const MIN_TRAVEL_MINUTES = 8;
const CROSS_CITY_FALLBACK_TRAVEL_MINUTES = 45;
const CROSS_CITY_DISTANCE_WARNING_KM = 100;

export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

export function getCityFallbackCoords(
  city: string,
): { lat: number; lng: number } | null {
  const entry = Object.entries(CITY_CENTER_FALLBACK_COORDS).find(
    ([name]) => name.toLowerCase() === city.trim().toLowerCase(),
  );
  return entry ? entry[1] : null;
}

export function computeEta(params: {
  restaurant: { lat: number; lng: number; city: string };
  userCity: string;
  deliveryLat?: number | null;
  deliveryLng?: number | null;
  items?: Array<{ prepMinutes: number; quantity: number }>;
}): EtaBreakdown {
  const items = params.items ?? [];
  const totalItemCount = items.reduce((sum, i) => sum + i.quantity, 0);
  const prepMinutes =
    items.length > 0 ? Math.max(...items.map((i) => i.prepMinutes)) : 0;
  const batchBufferMinutes =
    totalItemCount > 3 ? Math.min(10, totalItemCount - 3) : 0;

  const hasExplicitCoords =
    typeof params.deliveryLat === "number" &&
    Number.isFinite(params.deliveryLat) &&
    typeof params.deliveryLng === "number" &&
    Number.isFinite(params.deliveryLng);

  if (hasExplicitCoords) {
    const rawDist = haversineKm(
      params.restaurant.lat,
      params.restaurant.lng,
      params.deliveryLat!,
      params.deliveryLng!,
    );
    const distanceKm = Math.round(rawDist * 100) / 100;
    const crossCityDelivery = rawDist > CROSS_CITY_DISTANCE_WARNING_KM;
    const travelMinutes = crossCityDelivery
      ? CROSS_CITY_FALLBACK_TRAVEL_MINUTES
      : Math.max(
          MIN_TRAVEL_MINUTES,
          Math.ceil(rawDist * MINUTES_PER_KM + PICKUP_HANDOFF_MINUTES),
        );

    return {
      etaMinutes: prepMinutes + batchBufferMinutes + travelMinutes,
      prepMinutes,
      batchBufferMinutes,
      travelMinutes,
      distanceKm,
      etaSource: "COORDINATES",
      isEstimated: true, // Real-world travel time is always an estimate
      crossCityDelivery,
      etaLabel: crossCityDelivery
        ? `Estimated using delivery coordinates (cross-city distance ${distanceKm} km; capped travel fallback applied)`
        : `Estimated from delivery coordinates (${distanceKm} km)`,
      deliveryLat: params.deliveryLat!,
      deliveryLng: params.deliveryLng!,
    };
  }

  const sameCity =
    params.restaurant.city.trim().toLowerCase() ===
    params.userCity.trim().toLowerCase();
  const fallback = sameCity
    ? getCityFallbackCoords(params.restaurant.city)
    : null;

  if (sameCity && fallback) {
    const rawDist = haversineKm(
      params.restaurant.lat,
      params.restaurant.lng,
      fallback.lat,
      fallback.lng,
    );
    const distanceKm = Math.round(rawDist * 100) / 100;
    const travelMinutes = Math.max(
      MIN_TRAVEL_MINUTES,
      Math.ceil(rawDist * MINUTES_PER_KM + PICKUP_HANDOFF_MINUTES),
    );
    return {
      etaMinutes: prepMinutes + batchBufferMinutes + travelMinutes,
      prepMinutes,
      batchBufferMinutes,
      travelMinutes,
      distanceKm,
      etaSource: "CITY_CENTER_FALLBACK",
      isEstimated: true,
      crossCityDelivery: false,
      etaLabel: `Approximate estimate using ${params.restaurant.city as SupportedCity} city-center fallback coordinates (~${distanceKm} km; exact address not provided)`,
      deliveryLat: fallback.lat,
      deliveryLng: fallback.lng,
    };
  }

  return {
    etaMinutes:
      prepMinutes + batchBufferMinutes + CROSS_CITY_FALLBACK_TRAVEL_MINUTES,
    prepMinutes,
    batchBufferMinutes,
    travelMinutes: CROSS_CITY_FALLBACK_TRAVEL_MINUTES,
    distanceKm: null,
    etaSource: "CROSS_CITY_FALLBACK",
    isEstimated: true,
    crossCityDelivery: true,
    etaLabel: `Approximate fallback estimate: restaurant is in ${params.restaurant.city}, user profile city is ${params.userCity} (no matching delivery coordinates provided)`,
    deliveryLat: null,
    deliveryLng: null,
  };
}
