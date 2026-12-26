export interface CityCenter {
  lat: number;
  lng: number;
  defaultAddress: string;
}

export const CITY_CENTERS: Record<string, CityCenter> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946, defaultAddress: 'MG Road, Bengaluru 560001' },
  Mumbai: { lat: 19.076, lng: 72.8777, defaultAddress: 'Bandra West, Mumbai 400050' },
  Delhi: { lat: 28.6139, lng: 77.209, defaultAddress: 'Connaught Place, New Delhi 110001' },
  Hyderabad: { lat: 17.385, lng: 78.4867, defaultAddress: 'Banjara Hills, Hyderabad 500034' },
  Chennai: { lat: 13.0827, lng: 80.2707, defaultAddress: 'T. Nagar, Chennai 600017' },
  Pune: { lat: 18.5204, lng: 73.8567, defaultAddress: 'Koregaon Park, Pune 411001' },
};

export function getCityCenter(city: string): CityCenter {
  const normalized = Object.keys(CITY_CENTERS).find(
    (c) => c.toLowerCase() === city.trim().toLowerCase()
  );
  return CITY_CENTERS[normalized ?? 'Bengaluru'];
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

/**
 * Travel time model: 2.5 minutes per km in city traffic, minimum 5 minutes.
 */
export function calculateTravelMinutes(distanceKm: number): number {
  return Math.max(5, Math.round(distanceKm * 2.5));
}

export function calculateDeliveryEta(
  prepMinutes: number,
  restLat: number,
  restLng: number,
  userLat: number,
  userLng: number
): { distanceKm: number; travelMinutes: number; etaMinutes: number } {
  const distanceKm = haversineKm(restLat, restLng, userLat, userLng);
  const travelMinutes = calculateTravelMinutes(distanceKm);
  return {
    distanceKm,
    travelMinutes,
    etaMinutes: prepMinutes + travelMinutes,
  };
}
