export type WeatherConditionKind =
  | 'clear'
  | 'partly_cloudy'
  | 'cloudy'
  | 'fog'
  | 'rain'
  | 'storm';

export interface LiveWeatherData {
  temperatureC: number;
  apparentTempC: number;
  humidityPercent: number;
  cloudCoverPercent: number;
  windSpeedKmh: number;
  precipitationMm: number;
  weatherCode: number;
  isDay: boolean;
  condition: WeatherConditionKind;
  labelFr: string;
  city: string;
  fetchedAt: number;
  isFallback?: boolean;
}

const WEATHER_CACHE_PREFIX = 'programas_live_weather_v1_';
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes (respecte le réseau 3G tout en restant frais)

/**
 * Traduit le code météo officiel WMO (Open-Meteo) en état visuel & libellé français.
 */
export function interpretWmoCode(
  code: number,
  cloudCover: number
): { condition: WeatherConditionKind; labelFr: string } {
  if (code >= 95) {
    return { condition: 'storm', labelFr: 'Orage' };
  }
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) {
    if (code === 65 || code === 67 || code === 82) {
      return { condition: 'rain', labelFr: 'Forte pluie' };
    }
    if (code >= 51 && code <= 57) {
      return { condition: 'rain', labelFr: 'Bruine / Pluie fine' };
    }
    return { condition: 'rain', labelFr: 'Averses' };
  }
  if (code === 45 || code === 48) {
    return { condition: 'fog', labelFr: 'Brume / Brouillard' };
  }
  if (code === 3) {
    return { condition: 'cloudy', labelFr: 'Ciel couvert' };
  }
  if (code === 2) {
    return { condition: 'partly_cloudy', labelFr: 'Ciel nuageux' };
  }
  if (code === 1) {
    return { condition: 'partly_cloudy', labelFr: 'Peu nuageux' };
  }
  if (code === 0) {
    if (cloudCover >= 55) {
      return { condition: 'partly_cloudy', labelFr: 'Éclaircies' };
    }
    return { condition: 'clear', labelFr: 'Ciel dégagé' };
  }
  return cloudCover >= 65
    ? { condition: 'cloudy', labelFr: 'Nuageux' }
    : cloudCover >= 25
    ? { condition: 'partly_cloudy', labelFr: 'Peu nuageux' }
    : { condition: 'clear', labelFr: 'Ciel dégagé' };
}

function getCacheKey(lat: number, lng: number): string {
  return `${WEATHER_CACHE_PREFIX}${lat.toFixed(2)}_${lng.toFixed(2)}`;
}

export function getCachedWeather(lat: number, lng: number): LiveWeatherData | null {
  try {
    const raw = localStorage.getItem(getCacheKey(lat, lng));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LiveWeatherData;
    if (typeof parsed?.temperatureC !== 'number' || !parsed?.fetchedAt) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function buildFallbackWeather(city: string): LiveWeatherData {
  const hour = new Date().getHours();
  const isDay = hour >= 6 && hour < 19;
  return {
    temperatureC: isDay ? 29 : 23,
    apparentTempC: isDay ? 30 : 24,
    humidityPercent: isDay ? 52 : 70,
    cloudCoverPercent: 32,
    windSpeedKmh: 9,
    precipitationMm: 0,
    weatherCode: 1,
    isDay,
    condition: 'partly_cloudy',
    labelFr: isDay ? 'Peu nuageux' : 'Nuit calme',
    city,
    fetchedAt: Date.now(),
    isFallback: true
  };
}

/**
 * Récupère la météo en direct depuis l'API Open-Meteo (sans clé API, sans quota bloquant).
 */
export async function fetchLiveWeather(params: {
  lat: number;
  lng: number;
  city: string;
  forceRefresh?: boolean;
}): Promise<LiveWeatherData> {
  const { lat, lng, city, forceRefresh = false } = params;
  const cached = getCachedWeather(lat, lng);

  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS && !cached.isFallback) {
    return { ...cached, city };
  }

  try {
    const url =
      `https://api.open-meteo.com/v1/forecast` +
      `?latitude=${encodeURIComponent(lat.toFixed(4))}` +
      `&longitude=${encodeURIComponent(lng.toFixed(4))}` +
      `&current=temperature_2m,apparent_temperature,relative_humidity_2m,is_day,precipitation,rain,weather_code,cloud_cover,wind_speed_10m` +
      `&timezone=Africa%2FAbidjan`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 7000);

    const res = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    if (!res.ok) {
      throw new Error(`Open-Meteo HTTP ${res.status}`);
    }

    const json = await res.json();
    const cur = json?.current;
    if (!cur || typeof cur.temperature_2m !== 'number') {
      throw new Error('Invalid Open-Meteo payload');
    }

    const cloudCover = Math.max(0, Math.min(100, Number(cur.cloud_cover ?? 25)));
    const weatherCode = Number(cur.weather_code ?? 0);
    const { condition, labelFr } = interpretWmoCode(weatherCode, cloudCover);
    const isDay = Number(cur.is_day ?? 1) === 1;

    const data: LiveWeatherData = {
      temperatureC: Number(cur.temperature_2m),
      apparentTempC: Number(cur.apparent_temperature ?? cur.temperature_2m),
      humidityPercent: Math.round(Number(cur.relative_humidity_2m ?? 60)),
      cloudCoverPercent: Math.round(cloudCover),
      windSpeedKmh: Math.round(Number(cur.wind_speed_10m ?? 8)),
      precipitationMm: Number(cur.precipitation ?? cur.rain ?? 0),
      weatherCode,
      isDay,
      condition,
      labelFr: !isDay && condition === 'clear' ? 'Nuit étoilée' : labelFr,
      city,
      fetchedAt: Date.now(),
      isFallback: false
    };

    try {
      localStorage.setItem(getCacheKey(lat, lng), JSON.stringify(data));
    } catch {}

    return data;
  } catch {
    if (cached) {
      return { ...cached, city, isFallback: true };
    }
    return buildFallbackWeather(city);
  }
}
