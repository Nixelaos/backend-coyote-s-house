#!/usr/bin/env node
/**
 * Actualiza google-reviews.json desde Google Places API v1.
 * Equivalente en Node 22 nativo de update-google-reviews.py para ejecutarse
 * mediante Dokploy Schedule dentro del contenedor del backend.
 */

import fs from 'node:fs/promises';
import path from 'node:path';

const PLACE_ID = process.env.GOOGLE_PLACE_ID || 'ChIJVQmQWyLRYpYRc-0os-pLURU';
const GOOGLE_URL = `https://places.googleapis.com/v1/places/${PLACE_ID}?languageCode=es`;
const FIELD_MASK = 'displayName,rating,userRatingCount,reviews,googleMapsUri';
const OUTPUT_FILE = path.resolve(
  process.env.REVIEWS_OUTPUT_FILE || '/reviews/google-reviews.json'
);
const FALLBACK_MAPS_URI = 'https://maps.app.goo.gl/e7bNXcAvnVxL1CTN9';

function isNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function translateRelativeTime(value) {
  if (!value) return 'Recientemente';

  const rules = [
    [/\ban? hour ago\b/i, 'hace 1 hora'],
    [/\b(\d+)\s*hours? ago\b/i, 'hace $1 horas'],
    [/\byesterday\b/i, 'ayer'],
    [/\ba day ago\b/i, 'hace 1 día'],
    [/\b(\d+)\s*days? ago\b/i, 'hace $1 días'],
    [/\ba week ago\b/i, 'hace 1 semana'],
    [/\b(\d+)\s*weeks? ago\b/i, 'hace $1 semanas'],
    [/\ba month ago\b/i, 'hace 1 mes'],
    [/\b(\d+)\s*months? ago\b/i, 'hace $1 meses'],
    [/\ba year ago\b/i, 'hace 1 año'],
    [/\b(\d+)\s*years? ago\b/i, 'hace $1 años']
  ];

  for (const [pattern, replacement] of rules) {
    if (pattern.test(value)) {
      return value.replace(pattern, replacement);
    }
  }

  return value;
}

function extractReviewText(review) {
  const original = review?.originalText || {};
  const translated = review?.text || {};

  if (original.text && (!original.languageCode || original.languageCode === 'es')) {
    return original.text;
  }

  return translated.text || original.text || '';
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchGoogle(apiKey) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetch(GOOGLE_URL, {
        headers: {
          'X-Goog-Api-Key': apiKey,
          'X-Goog-FieldMask': FIELD_MASK,
          'X-Goog-Language-Code': 'es',
          'Accept-Language': 'es-CL,es;q=0.9'
        },
        signal: AbortSignal.timeout(10_000)
      });

      if (!response.ok) {
        if (response.status >= 500 && attempt === 0) {
          await sleep(1500);
          continue;
        }
        throw new Error(`Google respondió HTTP ${response.status}`);
      }

      return await response.json();
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('Google respondió HTTP')) {
        throw error;
      }
      if (attempt === 0) {
        await sleep(1500);
        continue;
      }
      throw new Error('No fue posible conectar con Google');
    }
  }

  throw new Error('No fue posible consultar Google');
}

function normalize(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('La respuesta de Google no es válida');
  }

  const rating = isNumber(raw.rating) ? Math.round(raw.rating * 10) / 10 : 5.0;
  const count = isNumber(raw.userRatingCount) ? Math.trunc(raw.userRatingCount) : 0;
  const mapsUri = raw.googleMapsUri || FALLBACK_MAPS_URI;
  const normalizedReviews = [];

  for (const review of raw.reviews || []) {
    const reviewRating = isNumber(review?.rating) ? Number(review.rating) : 5.0;
    if (reviewRating < 3) continue;

    const author = review?.authorAttribution || {};
    normalizedReviews.push({
      author: author.displayName || "Cliente de Coyote's House",
      authorPhoto: author.photoUri || '',
      authorUri: author.uri || '',
      rating: reviewRating,
      text: extractReviewText(review),
      relativePublishTime: translateRelativeTime(review?.relativePublishTimeDescription || ''),
      publishTime: review?.publishTime || '',
      googleMapsUri: review?.googleMapsUri || mapsUri
    });

    if (normalizedReviews.length === 5) break;
  }

  const displayName = raw.displayName || {};

  return {
    businessName: displayName.text || "Coyote's House",
    rating,
    userRatingCount: count,
    googleMapsUri: mapsUri,
    updatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    reviews: normalizedReviews
  };
}

async function atomicWrite(data) {
  const dir = path.dirname(OUTPUT_FILE);
  const tmpPath = path.join(dir, `.google-reviews-${process.pid}-${Date.now()}.tmp`);
  const payload = `${JSON.stringify(data, null, 2)}\n`;

  let handle;
  try {
    handle = await fs.open(tmpPath, 'wx', 0o644);
    await handle.writeFile(payload, 'utf8');
    await handle.chmod(0o644);
    await handle.sync();
    await handle.close();
    handle = null;

    await fs.rename(tmpPath, OUTPUT_FILE);
  } catch (error) {
    if (handle) {
      await handle.close().catch(() => {});
    }
    await fs.unlink(tmpPath).catch(() => {});
    throw error;
  }
}

async function main() {
  const apiKey = (process.env.GOOGLE_PLACES_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('GOOGLE_PLACES_API_KEY no está configurada');
  }

  const data = normalize(await fetchGoogle(apiKey));
  await atomicWrite(data);

  console.log(
    `Reseñas actualizadas: ${data.reviews.length}; ` +
      `calificación: ${data.rating}; ` +
      `total: ${data.userRatingCount}`
  );
}

main().catch((error) => {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
