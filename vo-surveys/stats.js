(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.VoStats = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const PRESETS = {
    "95-10": { id: "95-10", confidence: 0.95, error: 0.10, z: 1.959964, label: "95% / ±10%" },
    "95-5": { id: "95-5", confidence: 0.95, error: 0.05, z: 1.959964, label: "95% / ±5%" },
    "90-10": { id: "90-10", confidence: 0.90, error: 0.10, z: 1.644854, label: "90% / ±10%" },
  };

  const LANCZOS = [
    0.99999999999980993,
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.984369654078e-6,
    1.5056327351493116e-7,
  ];

  function logGamma(z) {
    if (z < 0.5) {
      return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
    }
    z -= 1;
    let x = LANCZOS[0];
    for (let i = 1; i < LANCZOS.length; i += 1) x += LANCZOS[i] / (z + i);
    const t = z + 7.5;
    return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
  }

  function betacf(a, b, x) {
    const maxIter = 200;
    const eps = 3e-14;
    const fpmin = 1e-30;
    const qab = a + b;
    const qap = a + 1;
    const qam = a - 1;
    let c = 1;
    let d = 1 - (qab * x) / qap;
    if (Math.abs(d) < fpmin) d = fpmin;
    d = 1 / d;
    let h = d;
    for (let m = 1; m <= maxIter; m += 1) {
      const m2 = 2 * m;
      let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
      d = 1 + aa * d;
      if (Math.abs(d) < fpmin) d = fpmin;
      c = 1 + aa / c;
      if (Math.abs(c) < fpmin) c = fpmin;
      d = 1 / d;
      h *= d * c;
      aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
      d = 1 + aa * d;
      if (Math.abs(d) < fpmin) d = fpmin;
      c = 1 + aa / c;
      if (Math.abs(c) < fpmin) c = fpmin;
      d = 1 / d;
      const del = d * c;
      h *= del;
      if (Math.abs(del - 1) < eps) break;
    }
    return h;
  }

  function betainc(x, a, b) {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    const lnBeta = logGamma(a) + logGamma(b) - logGamma(a + b);
    const front = Math.exp(Math.log(x) * a + Math.log(1 - x) * b - lnBeta);
    if (x < (a + 1) / (a + b + 2)) return (front * betacf(a, b, x)) / a;
    return 1 - (front * betacf(b, a, 1 - x)) / b;
  }

  function studentTCdf(t, df) {
    if (df <= 0) return NaN;
    if (df === 1) return 0.5 + Math.atan(t) / Math.PI;
    const x = df / (df + t * t);
    const ib = betainc(x, df / 2, 0.5);
    return t >= 0 ? 1 - 0.5 * ib : 0.5 * ib;
  }

  function studentTInv(p, df) {
    if (!(p > 0 && p < 1) || df <= 0) return NaN;
    if (df === 1) return Math.tan(Math.PI * (p - 0.5));
    if (p === 0.5) return 0;
    const sign = p < 0.5 ? -1 : 1;
    const target = p < 0.5 ? 1 - p : p;
    let lo = 0;
    let hi = 1;
    while (studentTCdf(hi, df) < target && hi < 1e6) hi *= 2;
    for (let i = 0; i < 80; i += 1) {
      const mid = 0.5 * (lo + hi);
      if (studentTCdf(mid, df) < target) lo = mid;
      else hi = mid;
    }
    return sign * 0.5 * (lo + hi);
  }

  function twoTailT(confidence, df) {
    return studentTInv(1 - (1 - confidence) / 2, df);
  }

  function cochranN0(z, e) {
    return (z * z * 0.25) / (e * e);
  }

  function cochranFpc(N, z, e) {
    const n0 = cochranN0(z, e);
    return n0 / (1 + (n0 - 1) / N);
  }

  function moeAt(n, N, confidence) {
    if (N == null || N <= 0) return null;
    if (n <= 0) return null;
    if (n >= N) return 0;
    if (n === 1) return null;
    const t = twoTailT(confidence, n - 1);
    return t * Math.sqrt((0.25 / n) * ((N - n) / (N - 1)));
  }

  function minSampleSize(N, preset) {
    if (N == null || N <= 0) return null;
    if (N === 1) return 1;
    if (N === 2) return 2;
    const start = Math.max(2, Math.ceil(cochranFpc(N, preset.z, preset.error)));
    for (let n = Math.min(start, N); n <= N; n += 1) {
      if (n === N) return N;
      const moe = moeAt(n, N, preset.confidence);
      if (moe != null && moe <= preset.error) return n;
    }
    return N;
  }

  function shortage(n, nMin) {
    if (nMin == null) return null;
    return Math.max(0, nMin - n);
  }

  function evaluate(n, N, preset) {
    const nMin = minSampleSize(N, preset);
    const moe = moeAt(n, N, preset.confidence);
    let verdict = "none";
    if (N == null) verdict = "no-headcount";
    else if (n <= 0) verdict = "no-responses";
    else if (n >= N) verdict = "census";
    else if (nMin != null && n >= nMin) verdict = "representative";
    else verdict = "not-representative";
    return {
      n,
      N,
      nMin,
      moe,
      df: n >= 2 ? n - 1 : n === 1 ? 0 : null,
      shortage: shortage(n, nMin),
      verdict,
      representative: verdict === "representative" || verdict === "census",
    };
  }

  function formatMoe(moe) {
    if (moe == null) return null;
    const pct = moe * 100;
    if (pct > 100) return ">100%";
    if (pct > 50) return ">50%";
    const digits = pct >= 10 ? 0 : 1;
    return `±${pct.toLocaleString("ru-RU", { maximumFractionDigits: digits, minimumFractionDigits: 0 })}%`;
  }

  return {
    PRESETS,
    studentTCdf,
    studentTInv,
    twoTailT,
    cochranN0,
    cochranFpc,
    moeAt,
    minSampleSize,
    evaluate,
    formatMoe,
  };
});
