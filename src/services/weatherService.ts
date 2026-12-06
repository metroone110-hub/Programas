export type WeatherConditionKind =
  | 'clear'
  | 'partly_cloudy'
  | 'cloudy'
  | 'fog'
  | 'rain'
  | 'storm';

export interface HourlyForecastPoint {
  timeIso: string;
  hourLabel: string;
  temperatureC: number;
  precipitationProb: number;
  precipitationMm: number;
  weatherCode: number;
  cloudCoverPercent: number;
  windSpeedKmh: number;
  isDay: boolean;
  condition: WeatherConditionKind;
  labelFr: string;
}

export interface DailyForecastPoint {
  dateIso: string;
  dayLabel: string;
  tempMinC: number;
  tempMaxC: number;
  precipitationProbMax: number;
  weatherCode: number;
  condition: WeatherConditionKind;
  labelFr: string;
}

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
  hourly: HourlyForecastPoint[];
  daily: DailyForecastPoint[];
  isFallback?: boolean;
}

const WEATHER_CACHE_PREFIX = 'programas_live_weather_v2_';
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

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
    if (
      typeof parsed?.temperatureC !== 'number' ||
      !parsed?.fetchedAt ||
      !Array.isArray(parsed?.hourly)
    ) {
      return null;
    }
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
    hourly: [],
    daily: [],
    isFallback: true
  };
}

function formatDayLabel(dateIso: string, idx: number): string {
  if (idx === 0) return "Aujourd'hui";
  if (idx === 1) return 'Demain';
  try {
    const dt = new Date(`${dateIso}T12:00:00Z`);
    const weekday = new Intl.DateTimeFormat('fr-FR', {
      weekday: 'long',
      timeZone: 'Africa/Abidjan'
    }).format(dt);
    return weekday.charAt(0).toUpperCase() + weekday.slice(1);
  } catch {
    return dateIso;
  }
}

/**
 * Récupère la météo en direct + les prévisions horaires et sur 3 jours depuis Open-Meteo.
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
      `&hourly=temperature_2m,precipitation_probability,precipitation,weather_code,cloud_cover,wind_speed_10m,is_day` +
      `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
      `&forecast_days=3` +
      `&timezone=Africa%2FAbidjan`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 7500);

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

    // Prévisions horaires à partir de l'heure actuelle (sur 18 heures)
    const curHourPrefix = typeof cur.time === 'string' ? cur.time.slice(0, 13) : '';
    const hourlyTimes: string[] = Array.isArray(json?.hourly?.time) ? json.hourly.time : [];
    let startIdx = hourlyTimes.findIndex((t) => t.slice(0, 13) >= curHourPrefix);
    if (startIdx < 0) startIdx = 0;

    const hourly: HourlyForecastPoint[] = [];
    for (let i = startIdx; i < Math.min(hourlyTimes.length, startIdx + 18); i++) {
      const tIso = hourlyTimes[i];
      const hCloud = Math.max(0, Math.min(100, Number(json.hourly.cloud_cover?.[i] ?? 20)));
      const hCode = Number(json.hourly.weather_code?.[i] ?? 0);
      const hIsDay = Number(json.hourly.is_day?.[i] ?? 1) === 1;
      const hInterp = interpretWmoCode(hCode, hCloud);
      const hh = tIso.slice(11, 13);

      hourly.push({
        timeIso: tIso,
        hourLabel: i === startIdx ? 'Maint.' : `${hh}h`,
        temperatureC: Number(json.hourly.temperature_2m?.[i] ?? cur.temperature_2m),
        precipitationProb: Math.max(
          0,
          Math.min(100, Math.round(Number(json.hourly.precipitation_probability?.[i] ?? 0)))
        ),
        precipitationMm: Number(json.hourly.precipitation?.[i] ?? 0),
        weatherCode: hCode,
        cloudCoverPercent: Math.round(hCloud),
        windSpeedKmh: Math.round(Number(json.hourly.wind_speed_10m?.[i] ?? cur.wind_speed_10m ?? 8)),
        isDay: hIsDay,
        condition: hInterp.condition,
        labelFr: !hIsDay && hInterp.condition === 'clear' ? 'Nuit étoilée' : hInterp.labelFr
      });
    }

    // Prévisions sur 3 jours
    const dailyDates: string[] = Array.isArray(json?.daily?.time) ? json.daily.time : [];
    const daily: DailyForecastPoint[] = dailyDates.slice(0, 3).map((dIso, idx) => {
      const dCode = Number(json.daily.weather_code?.[idx] ?? 0);
      const dInterp = interpretWmoCode(dCode, dCode >= 3 ? 75 : 20);
      return {
        dateIso: dIso,
        dayLabel: formatDayLabel(dIso, idx),
        tempMinC: Math.round(Number(json.daily.temperature_2m_min?.[idx] ?? cur.temperature_2m)),
        tempMaxC: Math.round(Number(json.daily.temperature_2m_max?.[idx] ?? cur.temperature_2m)),
        precipitationProbMax: Math.max(
          0,
          Math.min(100, Math.round(Number(json.daily.precipitation_probability_max?.[idx] ?? 0)))
        ),
        weatherCode: dCode,
        condition: dInterp.condition,
        labelFr: dInterp.labelFr
      };
    });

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
      hourly,
      daily,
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
