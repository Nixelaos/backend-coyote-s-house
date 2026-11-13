/**
 * Utilidades de rate limiting:
 *  - getClientIp: prioriza CF-Connecting-IP cuando hay Cloudflare delante.
 *  - createTokenBucket: algoritmo token bucket O(1) en memoria para permitir
 *    ráfagas acotadas (burst) sin el salto brusco de una ventana fija.
 */

const DEFAULT_MAX_ENTRIES = 10_000;
const DEFAULT_TTL_MS = 5 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 60 * 1000;

/**
 * Obtiene la IP del visitante para efectos de rate limit.
 * Detrás de Cloudflare + Caddy, CF-Connecting-IP la fija Cloudflare en el borde.
 */
export function getClientIp(request) {
  const cfIp = request.headers?.['cf-connecting-ip'];
  if (typeof cfIp === 'string') {
    const trimmed = cfIp.trim();
    if (trimmed) return trimmed;
  }
  return request.ip;
}

/**
 * Crea un limitador Token Bucket en memoria.
 * Cada clave parte con `burst` fichas y se recarga a razón de `ratePerMinute / 60_000`
 * fichas por milisegundo, hasta un máximo de `burst`.
 */
export function createTokenBucket({
  ratePerMinute,
  burst,
  maxEntries = DEFAULT_MAX_ENTRIES,
  ttlMs = DEFAULT_TTL_MS,
  nowFn = Date.now
}) {
  const ratePerMs = ratePerMinute / 60_000;
  const buckets = new Map();

  const cleanupTimer = setInterval(() => {
    const cutoff = nowFn() - ttlMs;
    for (const [key, entry] of buckets) {
      if (entry.lastRefillMs < cutoff) {
        buckets.delete(key);
      }
    }
  }, CLEANUP_INTERVAL_MS);

  // No impide que el proceso termine al apagar Node o al finalizar tests.
  if (typeof cleanupTimer.unref === 'function') {
    cleanupTimer.unref();
  }

  function consume(key) {
    const now = nowFn();
    const existing = buckets.get(key);

    let tokens;
    if (!existing) {
      tokens = burst;
    } else {
      const elapsed = Math.max(0, now - existing.lastRefillMs);
      tokens = Math.min(burst, existing.tokens + elapsed * ratePerMs);
      // Renovar orden de inserción para expulsar primero las claves menos recientes.
      buckets.delete(key);
    }

    if (tokens >= 1) {
      const remainingTokens = tokens - 1;
      buckets.set(key, { tokens: remainingTokens, lastRefillMs: now });

      if (buckets.size > maxEntries) {
        const oldestKey = buckets.keys().next().value;
        buckets.delete(oldestKey);
      }

      return {
        allowed: true,
        remaining: Math.floor(remainingTokens),
        retryAfterSeconds: 0
      };
    }

    buckets.set(key, { tokens, lastRefillMs: now });

    if (buckets.size > maxEntries) {
      const oldestKey = buckets.keys().next().value;
      buckets.delete(oldestKey);
    }

    const missing = 1 - tokens;
    const retryAfterSeconds = Math.max(1, Math.ceil(missing / (ratePerMs * 1000)));

    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds
    };
  }

  function close() {
    clearInterval(cleanupTimer);
    buckets.clear();
  }

  return { consume, close };
}
