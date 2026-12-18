// The name waves (WAVES=shadow, Nov 26 - Dec 18) were retired by the owner on Dec 18: nothing forms or records waves any
// more, and the tables waves, wave_coins, wave_cands, wave_hours and wave_tests are left in place (no drops, no writes).
// The launch ring and the name counts the waves were built on stay, always on: lib/launch-ring.mjs. What is left here is
// the Poisson tail lib/story-events.mjs reads.
const LN_TABLE = [0];
function lnFact(k) {
  if (k < 256) { for (let i = LN_TABLE.length; i <= k; i++) LN_TABLE[i] = LN_TABLE[i - 1] + Math.log(i); return LN_TABLE[k]; }
  return k * Math.log(k) - k + 0.5 * Math.log(2 * Math.PI * k) + 1 / (12 * k) - 1 / (360 * k ** 3);
}

/** P(X >= n) for X ~ Poisson(lambda): 60 terms from k = n, summed in log space. */
export function poissonTail(n, lambda, terms = 60) {
  if (n <= 0) return 1;
  if (!(lambda > 0)) return 0;
  const ll = Math.log(lambda), xs = [];
  let max = -Infinity;
  for (let k = n; k < n + terms; k++) { const x = -lambda + k * ll - lnFact(k); xs.push(x); if (x > max) max = x; }
  let s = 0;
  for (const x of xs) s += Math.exp(x - max);
  return Math.min(1, Math.exp(max) * s);
}

