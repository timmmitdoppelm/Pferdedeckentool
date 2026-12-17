// Berechnungsengine. Pferdeprofile und Speicher liegen nicht hier.
const CALCULATION_CONFIG = {
  coldStressAnchors: [
    [20, 0], [15, 0], [12, 2], [10, 10], [9, 16], [8, 24], [6, 38],
    [4, 58], [3, 70], [2, 82], [0, 108], [-5, 150], [-10, 190], [-20, 230],
  ],
  windStressAnchors: [
    [0, 0], [5, 2], [15, 10], [25, 20], [35, 34], [60, 55],
  ],
  gustWeight: 0.35,
  housingWindMultiplier: { closed: 0.25, paddock: 0.85, open: 1 },
  rain: { maxMultiplier: 1.6, probabilityWeight: 0.6, amountReferenceMm: 3, stillAirMaxGrams: 24 },
  humidity: { referencePercent: 60, maxAdditionPerHour: 1.2 },
  horseModifiers: {
    clipping: { full: 45, partial: 20, none: 0 },
    coat: { low: 15, normal: 0, high: -35 },
    ageGroup: { young: 10, adult: 0, senior: 15 },
    bodyCondition: { thin: 15, normal: 0, robust: -15 },
    sensitivity: { coldEasily: 20, normal: 0, robust: -15 },
  },
  horseModifierCap: 85,
  durationBonus: {
    below6: { hoursForFullBonus: 6, maxGrams: 8 },
    below4: { hoursForFullBonus: 6, maxGrams: 12 },
  },
  // Länge des Analysefensters für findWorstSustainedWindow() — ab welcher
  // Dauer eine Kälteperiode als "wirklich durchgestanden" statt als kurze
  // Spitze gilt (Nutzerwunsch: 1-2 Stunden; 1,5h als Mittelwert gewählt).
  sustainedWindowHours: 1.5,
  blanketSteps: [0, 50, 100, 150, 200, 250, 300, 350],
  rangeThresholdGrams: 12,
  confidence: {
    baseScore: 90, perMissingHourPenalty: 4, modelSpreadPenaltyPerDegree: 6,
    forecastHorizonPenaltyPerDay: 5, extremeWeatherPenalty: 15,
  },
  // Gewöhnlicher Winterfrost ist keine Extremlage. Erst darunter gibt es einen Hinweis.
  extremeColdCelsius: -15,
  relevance: { fullBelow: 10, noneAbove: 16 },
};


function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }

const _sortedAnchorCache = new WeakMap();
function getSortedAnchors(anchors) {
  if (_sortedAnchorCache.has(anchors)) return _sortedAnchorCache.get(anchors);
  const sorted = [...anchors].sort((a, b) => a[0] - b[0]);
  _sortedAnchorCache.set(anchors, sorted);
  return sorted;
}
function interpolate(anchorsRaw, x) {
  const anchors = getSortedAnchors(anchorsRaw);
  if (x <= anchors[0][0]) return anchors[0][1];
  const last = anchors[anchors.length - 1];
  if (x >= last[0]) return last[1];
  for (let i = 0; i < anchors.length - 1; i++) {
    const [x0, y0] = anchors[i]; const [x1, y1] = anchors[i + 1];
    if (x >= x0 && x <= x1) { const t = (x - x0) / (x1 - x0); return y0 + t * (y1 - y0); }
  }
  return last[1];
}
// Volle Wind- und Nässewirkung ab 10 °C, darüber bis 16 °C ausklingend.
function coldRelevance(temperature) {
  const upper = CALCULATION_CONFIG.relevance.noneAbove;
  const lower = CALCULATION_CONFIG.relevance.fullBelow;
  return clamp((upper - temperature) / (upper - lower), 0, 1);
}
function computeNightWindow(sunset, sunrise, opts = {}) {
  const preLeadHours = opts.preLeadHours ?? 2;
  const postLagHours = opts.postLagHours ?? 1;
  const start = sunset - preLeadHours * 3600 * 1000;
  const end = sunrise + postLagHours * 3600 * 1000;
  if (end <= start) throw new Error('Ungültiges Nachtfenster.');
  return { start, end };
}
function interpolatePointAt(sortedPoints, time) {
  const first = sortedPoints[0], last = sortedPoints[sortedPoints.length - 1];
  if (time <= first.t) return { ...first, t: time };
  if (time >= last.t) return { ...last, t: time };
  for (let i = 0; i < sortedPoints.length - 1; i++) {
    const a = sortedPoints[i], b = sortedPoints[i + 1];
    if (time >= a.t && time <= b.t) {
      const f = (time - a.t) / (b.t - a.t);
      // Fehlende Werte bleiben fehlend. null + Zahl wird sonst zu 0 und täuscht
      // zum Beispiel eine Regenwahrscheinlichkeit von 0 % vor.
      const lerp = (k) => {
        const av = a[k], bv = b[k];
        const aOk = typeof av === 'number' && Number.isFinite(av);
        const bOk = typeof bv === 'number' && Number.isFinite(bv);
        if (aOk && bOk) return av + f * (bv - av);
        if (aOk) return av;
        if (bOk) return bv;
        return null;
      };
      return { t: time, temperature: lerp('temperature'), windSpeed: lerp('windSpeed'),
        windGust: lerp('windGust'), precipitation: lerp('precipitation'),
        precipitationProbability: lerp('precipitationProbability'), humidity: lerp('humidity') };
    }
  }
  return { ...last, t: time };
}
function clipToWindow(hourly, windowRange) {
  if (!hourly || hourly.length === 0) throw new Error('Keine Wetterdaten vorhanden.');
  const sorted = [...hourly].sort((a, b) => a.t - b.t);
  const inside = sorted.filter((p) => p.t > windowRange.start && p.t < windowRange.end);
  const clipped = [interpolatePointAt(sorted, windowRange.start), ...inside, interpolatePointAt(sorted, windowRange.end)];
  const windowHours = (windowRange.end - windowRange.start) / 3600000;
  const missingHours = Math.max(0, Math.round(windowHours) - inside.length - 1);
  return { points: clipped, windowHours, missingHours };
}
function hoursBelowThreshold(t0, t1, dtH, threshold) {
  if (t0 <= threshold && t1 <= threshold) return dtH;
  if (t0 > threshold && t1 > threshold) return 0;
  const frac = t0 > threshold ? (t0 - threshold) / (t0 - t1) : (threshold - t0) / (t1 - t0);
  return t0 > threshold ? dtH * (1 - frac) : dtH * frac;
}
function analyzeTemperatureCurve(points) {
  const temps = points.map((p) => p.temperature);
  const max = Math.max(...temps);
  const sorted = [...temps].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const mean = temps.reduce((s, t) => s + t, 0) / temps.length;
  const durationBelow = { 10: 0, 8: 0, 6: 0, 4: 0 };
  let minTime = points[0].t, minVal = points[0].temperature;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    const dtH = (b.t - a.t) / 3600000;
    if (dtH <= 0) continue;
    if (a.temperature < minVal) { minVal = a.temperature; minTime = a.t; }
    for (const threshold of [10, 8, 6, 4]) durationBelow[threshold] += hoursBelowThreshold(a.temperature, b.temperature, dtH, threshold);
  }
  if (points[points.length - 1].temperature < minVal) { minVal = points[points.length - 1].temperature; minTime = points[points.length - 1].t; }
  let maxCoolingRate = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    const dtH = (b.t - a.t) / 3600000;
    if (dtH <= 0) continue;
    const rate = (a.temperature - b.temperature) / dtH;
    if (rate > maxCoolingRate) maxCoolingRate = rate;
  }
  return { min: minVal, minTime, max, median, mean, durationBelow, maxCoolingRate };
}
function windMultiplierForHousing(housing) {
  if (housing == null || housing === '') return CALCULATION_CONFIG.housingWindMultiplier.paddock;
  const m = CALCULATION_CONFIG.housingWindMultiplier[housing];
  if (m === undefined) throw new Error('Unbekannte Haltungsform: ' + housing);
  return m;
}
function rainMultiplier(precipitationMm, precipitationProbabilityPct) {
  const cfg = CALCULATION_CONFIG.rain;
  const amountFactor = clamp((precipitationMm ?? 0) / cfg.amountReferenceMm, 0, 1);
  // Fehlende Wahrscheinlichkeit (ICON liefert sie manchmal nicht) darf nicht als 0 % gelten.
  // Sonst würde der Mengenanteil nur zu 40 % zählen. Eine echte 0 bleibt 0.
  const hasProb = typeof precipitationProbabilityPct === 'number' && Number.isFinite(precipitationProbabilityPct);
  const combined = hasProb
    ? cfg.probabilityWeight * clamp(precipitationProbabilityPct / 100, 0, 1) + (1 - cfg.probabilityWeight) * amountFactor
    : amountFactor;
  return 1 + combined * (cfg.maxMultiplier - 1);
}
function humidityAddition(humidityPct) {
  const cfg = CALCULATION_CONFIG.humidity;
  if (humidityPct === undefined || humidityPct === null) return 0;
  if (humidityPct <= cfg.referencePercent) return 0;
  const t = (humidityPct - cfg.referencePercent) / (100 - cfg.referencePercent);
  return t * cfg.maxAdditionPerHour;
}
function stressRateAt(point, housing) {
  const cs = interpolate(CALCULATION_CONFIG.coldStressAnchors, point.temperature);
  const windRaw = interpolate(CALCULATION_CONFIG.windStressAnchors, point.windSpeed ?? 0);
  const housingMult = windMultiplierForHousing(housing);
  const windAdj = windRaw * housingMult;
  const gustDelta = Math.max(0, (point.windGust ?? point.windSpeed ?? 0) - (point.windSpeed ?? 0));
  const gustRaw = interpolate(CALCULATION_CONFIG.windStressAnchors, gustDelta);
  const gustAdj = gustRaw * housingMult * CALCULATION_CONFIG.gustWeight;
  const rainMult = rainMultiplier(point.precipitation, point.precipitationProbability);
  const relevance = coldRelevance(point.temperature);
  const windAndGustWet = (windAdj + gustAdj) * rainMult * relevance;
  const humidityAdd = humidityAddition(point.humidity) * relevance;
  // Nasses Fell isoliert schlechter, auch bei Windstille. Der Windanteil ist
  // oben bereits mit rainMult skaliert; hier kommt nur der windunabhängige
  // Anteil dazu, damit trockene Nächte unverändert bleiben.
  const rainCfg = CALCULATION_CONFIG.rain;
  const rainStrength = rainCfg.maxMultiplier > 1 ? (rainMult - 1) / (rainCfg.maxMultiplier - 1) : 0;
  const rainAdd = rainStrength * (rainCfg.stillAirMaxGrams || 0) * relevance;
  return cs + windAndGustWet + humidityAdd + rainAdd;
}
function integrateNightLoad(points, housing) {
  let integral = 0;
  let relevantHours = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    const dtH = (b.t - a.t) / 3600000;
    if (dtH <= 0) continue;
    const rateA = stressRateAt(a, housing), rateB = stressRateAt(b, housing);
    integral += ((rateA + rateB) / 2) * dtH;
    relevantHours += hoursBelowThreshold(a.temperature, b.temperature, dtH, CALCULATION_CONFIG.relevance.noneAbove);
  }
  const totalHours = (points[points.length - 1].t - points[0].t) / 3600000;
  // Mittelwert über die KÄLTRELEVANTEN Stunden, nicht über das gesamte
  // Nachtfenster (inkl. 2h-Vorlauf/1h-Nachlauf) — sonst verwässern milde
  // frühe Abendstunden (z. B. noch 20°C um 17 Uhr) den Durchschnitt rein über
  // die Fenstergröße, obwohl sie selbst ~0 zur Belastung beitragen. Das führte
  // in der Praxis dazu, dass ein Abfall auf deutlich unter 10°C in der zweiten
  // Nachthälfte trotzdem als 0g berechnet wurde.
  const meanRate = relevantHours > 0.1 ? integral / relevantHours : 0;
  return { integral, totalHours, relevantHours, meanRate };
}
// Eine 1–2 Stunden durchgestandene Kälteperiode zählt stärker als der
// Nacht-Durchschnitt. Der Spitzenwert wird danach gewichtet, wie lange er
// nah an seinem Maximum (>= 85 %) anhielt.
function findWorstSustainedWindow(points, housing, windowHours) {
  if (points.length < 2) {
    const rate = stressRateAt(points[0], housing);
    return { rate, start: points[0].t, peakRate: rate, peakDurationHours: 0, creditFactor: 1, peakTemperature: points[0].temperature };
  }
  const stepMs = 5 * 60 * 1000;
  const sampleTimes = [];
  for (let t = points[0].t; t < points[points.length - 1].t; t += stepMs) sampleTimes.push(t);
  sampleTimes.push(points[points.length - 1].t);
  const rates = sampleTimes.map((t) => stressRateAt(interpolatePointAt(points, t), housing));
  let peakIdx = 0;
  for (let i = 1; i < rates.length; i++) if (rates[i] > rates[peakIdx]) peakIdx = i;
  const peakRate = rates[peakIdx];
  const thresholdRate = peakRate * 0.85;
  let lo = peakIdx, hi = peakIdx;
  while (lo > 0 && rates[lo - 1] >= thresholdRate) lo--;
  while (hi < rates.length - 1 && rates[hi + 1] >= thresholdRate) hi++;
  const peakDurationHours = (sampleTimes[hi] - sampleTimes[lo]) / 3600000;
  const creditFactor = Math.pow(clamp(peakDurationHours / windowHours, 0, 1), 1.5);
  const peakTemperature = interpolatePointAt(points, sampleTimes[peakIdx]).temperature;
  return { rate: peakRate * creditFactor, start: sampleTimes[lo], peakRate, peakDurationHours, creditFactor, peakTemperature };
}

function durationBonusGrams(durationBelow) {
  const c6 = CALCULATION_CONFIG.durationBonus.below6, c4 = CALCULATION_CONFIG.durationBonus.below4;
  return clamp(durationBelow[6] / c6.hoursForFullBonus, 0, 1) * c6.maxGrams
       + clamp(durationBelow[4] / c4.hoursForFullBonus, 0, 1) * c4.maxGrams;
}
function horseModifierSum(horse) {
  const m = CALCULATION_CONFIG.horseModifiers;
  const sum = (m.clipping[horse.clipping] ?? 0) + (m.coat[horse.coat] ?? 0) + (m.ageGroup[horse.ageGroup] ?? 0)
    + (m.bodyCondition[horse.bodyCondition] ?? 0) + (m.sensitivity[horse.sensitivity] ?? 0);
  return clamp(sum, -CALCULATION_CONFIG.horseModifierCap, CALCULATION_CONFIG.horseModifierCap);
}
function mapToBlanketRange(rawInsulation, uncertaintyBoost = 0) {
  const steps = CALCULATION_CONFIG.blanketSteps;
  const clamped = clamp(rawInsulation, steps[0], steps[steps.length - 1]);
  let lowerIdx = 0;
  for (let i = 0; i < steps.length - 1; i++) if (clamped >= steps[i] && clamped <= steps[i + 1]) { lowerIdx = i; break; }
  const lower = steps[lowerIdx], upper = steps[Math.min(lowerIdx + 1, steps.length - 1)];
  const distToLower = clamped - lower, distToUpper = upper - clamped;
  const nearest = distToLower <= distToUpper ? lower : upper;
  const distToNearest = Math.min(distToLower, distToUpper);
  // Unsicherheit verkleinert den Radius, in dem auf eine Stufe geschnappt wird.
  // Vorher wurde sie addiert und unsichere Nächte dadurch auf eine einzelne Zahl gezogen.
  const snapRadius = Math.max(0, CALCULATION_CONFIG.rangeThresholdGrams - uncertaintyBoost);
  if (upper > lower && distToNearest > snapRadius) return { point: null, range: [lower, upper] };
  return { point: nearest, range: [nearest, nearest] };
}
function computeConfidence({ missingHours = 0, modelSpreadDegrees = 0, forecastDays = 0, isExtreme = false }) {
  const cfg = CALCULATION_CONFIG.confidence;
  let score = cfg.baseScore;
  score -= missingHours * cfg.perMissingHourPenalty;
  score -= modelSpreadDegrees * cfg.modelSpreadPenaltyPerDegree;
  score -= Math.max(0, forecastDays - 1) * cfg.forecastHorizonPenaltyPerDay;
  if (isExtreme) score -= cfg.extremeWeatherPenalty;
  score = clamp(Math.round(score), 5, 99);
  const level = score >= 75 ? 'high' : score >= 50 ? 'medium' : 'low';
  const reasons = [];
  if (missingHours > 0) reasons.push('Für ' + missingHours + ' Stunden der Nacht fehlen Wetterdaten.');
  if (modelSpreadDegrees >= 2) reasons.push('Die Wettermodelle weichen um etwa ' + modelSpreadDegrees.toFixed(1).replace('.', ',') + ' °C voneinander ab.');
  if (forecastDays > 1) reasons.push('Diese Nacht liegt weiter voraus, die Prognose ist unsicherer.');
  if (isExtreme) reasons.push('Ein schneller Temperatursturz erhöht die Unsicherheit.');
  return { score, level, reasons };
}
function buildWarnings(curve, modelSpreadDegrees, isExtreme) {
  const warnings = [];
  if (modelSpreadDegrees > 3) warnings.push('Wettermodelle weichen im Schnitt um ' + modelSpreadDegrees.toFixed(1).replace('.', ',') + ' °C voneinander ab — Empfehlung mit größerer Bandbreite.');
  if (Number.isFinite(curve.min) && curve.min < CALCULATION_CONFIG.extremeColdCelsius) warnings.push('Sehr strenger Frost erwartet.');
  if (curve.maxCoolingRate > 4) warnings.push('Schneller Temperatursturz in der Nacht.');
  if (isExtreme) warnings.push('Wetterlage ungewöhnlich — Empfehlung mit erhöhter Unsicherheit.');
  return warnings;
}
function computeBlanketRecommendation({ hourly, sunset, sunrise, housing, horse, modelSpreadDegrees = 0, forecastDays = 0, unreliable = false }) {
  hourly = (hourly || []).filter((p) => p && Number.isFinite(Number(p.t)) && typeof p.temperature === 'number' && Number.isFinite(p.temperature));
  if (hourly.length < 2) {
    return {
      curve: { min: null, minTime: null, max: null, median: null, mean: null, durationBelow: { 10: 0, 8: 0, 6: 0, 4: 0 }, maxCoolingRate: 0 },
      windowHours: 0, weatherInsulation: 0, worstWindow: { rate: 0, peakTemperature: null, creditFactor: 0 },
      horseModifier: 0, rawInsulation: 0, blanket: { point: null, range: [0, 50] },
      confidence: { score: 20, level: 'low', reasons: ['Zu wenige vollständige Wetterstunden.'] }, isExtreme: false,
      warnings: ['Zu wenige vollständige Wetterstunden — Empfehlung unzuverlässig.'],
    };
  }
  const windowRange = computeNightWindow(sunset, sunrise);
  const { points, windowHours, missingHours } = clipToWindow(hourly, windowRange);
  const curve = analyzeTemperatureCurve(points);
  const { meanRate } = integrateNightLoad(points, housing);
  const worstWindow = findWorstSustainedWindow(points, housing, CALCULATION_CONFIG.sustainedWindowHours);
  const bonus = durationBonusGrams(curve.durationBelow);
  // Asymmetrisches Kälterisiko: Maximum aus Nachtdurchschnitt und schlimmstem
  // zusammenhängendem Zeitfenster, nicht nur der verwässernde Durchschnitt.
  const weatherInsulation = clamp(Math.max(meanRate, worstWindow.rate) + bonus, 0, 350);
  // Zuschläge folgen der Kälte, die die Decke bestimmt. Eine kurze Spitze
  // (kleiner creditFactor) bleibt beim Nachtmittel, eine durchgestandene
  // kalte Phase zieht die Zuschläge auf ihre Temperatur.
  const peakTemp = Number.isFinite(worstWindow.peakTemperature) ? worstWindow.peakTemperature : curve.min;
  const credit = clamp(worstWindow.creditFactor ?? 1, 0, 1);
  const effectiveTemp = curve.mean + (peakTemp - curve.mean) * credit;
  const nightRelevance = coldRelevance(effectiveTemp);
  const horseMod = horseModifierSum(horse) * nightRelevance;
  const personalOffset = (Number.isFinite(Number(horse && horse.blanketOffset)) ? Number(horse.blanketOffset) : 0) * nightRelevance;
  const rawInsulation = clamp(weatherInsulation + horseMod + personalOffset, 0, 350);
  // Modellstreuung senkt die Konfidenz (siehe computeConfidence) und löst ab
  // einem gewissen Grad ihre EIGENE, sachliche Warnung aus (buildWarnings),
  // zählt aber bewusst NICHT als "ungewöhnliche Wetterlage" — moderate
  // Uneinigkeit zwischen Modellen bei einer Mehrtagesprognose ist normal,
  // kein Extremwetter.
  const isExtreme = curve.maxCoolingRate > 4;
  let confidence = computeConfidence({ missingHours, modelSpreadDegrees, forecastDays, isExtreme });
  if (unreliable) {
    const reasons = confidence.reasons || [];
    if (!reasons.some((reason) => reason.includes('Wetterstunden') || reason.includes('fehlen'))) {
      reasons.unshift('Zu wenige vollständige Wetterstunden.');
    }
    confidence = { score: Math.min(confidence.score, 40), level: 'low', reasons };
  }
  const uncertaintyBoost = confidence.level === 'low' ? 12 : confidence.level === 'medium' ? 4 : 0;
  let blanket = mapToBlanketRange(rawInsulation, uncertaintyBoost);
  if (confidence.level === 'low') {
    const steps = CALCULATION_CONFIG.blanketSteps;
    const upperIdx = steps.indexOf(blanket.range[1]);
    const next = steps[Math.min((upperIdx < 0 ? steps.length - 1 : upperIdx) + 1, steps.length - 1)];
    blanket = { point: null, range: [blanket.range[0], Math.max(blanket.range[0], next)] };
  }
  const warnings = buildWarnings(curve, modelSpreadDegrees, isExtreme);
  if (unreliable) warnings.push('Zu wenige vollständige Wetterstunden für diese Nacht — Empfehlung unzuverlässig.');
  return { curve, windowHours, weatherInsulation, worstWindow, horseModifier: horseMod, rawInsulation, blanket,
    confidence, isExtreme, warnings };
}

function nextBlanketOffset(current, mode) {
  const value = Number.isFinite(Number(current)) ? Number(current) : 0;
  if (mode === 'fit') return value;
  if (mode === 'reset') return 0;
  if (mode === 'too-cold') return Math.min(100, value + 25);
  if (mode === 'too-warm') return Math.max(-100, value - 25);
  return value;
}

export {
  CALCULATION_CONFIG, clamp, coldRelevance, computeNightWindow, interpolatePointAt,
  clipToWindow, hoursBelowThreshold, analyzeTemperatureCurve, windMultiplierForHousing,
  rainMultiplier, humidityAddition, stressRateAt, integrateNightLoad, findWorstSustainedWindow,
  durationBonusGrams, horseModifierSum, mapToBlanketRange, computeConfidence, buildWarnings,
  computeBlanketRecommendation, nextBlanketOffset,
};
