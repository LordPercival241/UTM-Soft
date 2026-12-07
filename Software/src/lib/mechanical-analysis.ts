import type { Sample } from "@/lib/test-domain";

export type CurvePoint = {
  strain: number;
  stressMpa: number;
};

export type ElasticLimitMethod = "offset_0.2%" | "yield_peak" | "proportional_limit";

export type ElasticLimitResult = CurvePoint & {
  method: ElasticLimitMethod;
};

export type MechanicalAnalysisResult = {
  isReady: boolean;
  youngModulusMpa: number | null;
  rSquared: number | null;
  toeStrainOffset: number;
  fitRange: { startIndex: number; endIndex: number } | null;
  youngLineSegment: [CurvePoint, CurvePoint] | null;
  offsetLineSegment: [CurvePoint, CurvePoint] | null;
  elasticLimit: ElasticLimitResult | null;
  plasticLimit: CurvePoint | null;
  plasticEndStrain: number;
  fractureStrain: number | null;
  maxStrain: number;
  maxStressMpa: number;
};

type RegressionResult = {
  slope: number;
  intercept: number;
  rSquared: number;
};

/**
 * Calcula regresion lineal por minimos cuadrados: stress = slope * strain + intercept
 */
function linearRegression(points: Sample[]): RegressionResult | null {
  const n = points.length;
  if (n < 3) return null;

  let sumX = 0;
  let sumY = 0;
  let sumXX = 0;
  let sumXY = 0;

  for (const p of points) {
    sumX += p.strain;
    sumY += p.stressMpa;
    sumXX += p.strain * p.strain;
    sumXY += p.strain * p.stressMpa;
  }

  const meanX = sumX / n;
  const meanY = sumY / n;
  const sxx = sumXX - n * meanX * meanX;

  if (sxx <= 1e-12) return null;

  const sxy = sumXY - n * meanX * meanY;
  const slope = sxy / sxx;
  if (!Number.isFinite(slope) || slope <= 0) return null;

  const intercept = meanY - slope * meanX;

  let ssTot = 0;
  let ssRes = 0;
  for (const p of points) {
    const pred = slope * p.strain + intercept;
    const diffTot = p.stressMpa - meanY;
    const diffRes = p.stressMpa - pred;
    ssTot += diffTot * diffTot;
    ssRes += diffRes * diffRes;
  }

  const rSquared = ssTot > 1e-12 ? Math.max(0, 1 - ssRes / ssTot) : 0;
  return { slope, intercept, rSquared };
}

/**
 * Analiza una curva esfuerzo-deformacion de polimeros (ASTM D638 / ISO 527)
 * para obtener Modulo de Young (E), Limite Elastico (sigma_y),
 * Resistencia Maxima / Limite Plastico (sigma_u) y fin de zona plastica.
 */
export function analyzeMechanicalCurve(samples: Sample[]): MechanicalAnalysisResult {
  const empty: MechanicalAnalysisResult = {
    isReady: false,
    youngModulusMpa: null,
    rSquared: null,
    toeStrainOffset: 0,
    fitRange: null,
    youngLineSegment: null,
    offsetLineSegment: null,
    elasticLimit: null,
    plasticLimit: null,
    plasticEndStrain: 0,
    fractureStrain: null,
    maxStrain: 0,
    maxStressMpa: 0,
  };

  if (samples.length < 6) return empty;

  let maxStressMpa = -Infinity;
  let maxStressIdx = 0;
  let maxStrain = 0;

  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    if (s.stressMpa > maxStressMpa) {
      maxStressMpa = s.stressMpa;
      maxStressIdx = i;
    }
    if (s.strain > maxStrain) {
      maxStrain = s.strain;
    }
  }

  if (maxStressMpa <= 0.05 || maxStrain <= 0.0005) {
    return { ...empty, maxStrain, plasticEndStrain: maxStrain, maxStressMpa: Math.max(0, maxStressMpa) };
  }

  // Detectar deformacion de rotura tras el pico (caida por debajo del 15% de sigma_max)
  // para no extender la zona plastica a la cola de ruido post-fractura.
  let fractureStrain: number | null = null;
  const fractureThreshold = maxStressMpa * 0.15;
  for (let i = maxStressIdx + 1; i < samples.length; i += 1) {
    if (samples[i].stressMpa <= fractureThreshold) {
      fractureStrain = samples[i].strain;
      break;
    }
  }
  const plasticEndStrain = fractureStrain ?? maxStrain;

  // Tramo ascendente hasta el esfuerzo maximo (para buscar zona lineal elastica)
  const ascendingEndIdx = Math.max(4, maxStressIdx);
  const ascending = samples.slice(0, ascendingEndIdx + 1);

  // Ignorar zona inicial de asentamiento/precarga (< 5% de sigma_max)
  const preloadThreshold = maxStressMpa * 0.05;
  let startCandidate = ascending.findIndex((s) => s.stressMpa >= preloadThreshold);
  if (startCandidate < 0 || startCandidate > ascending.length - 4) {
    startCandidate = 0;
  }

  // Ventana representativa proporcional al tramo ascendente (ASTM D638)
  const availableAsc = ascending.length - startCandidate;
  const windowSize = Math.max(5, Math.min(28, Math.floor(availableAsc * 0.25)));

  let bestReg: RegressionResult | null = null;
  let bestStart = startCandidate;
  let bestEnd = Math.min(ascending.length - 1, startCandidate + windowSize - 1);
  let bestScore = -Infinity;

  // Busqueda de ventana deslizante en el 70% inicial del tramo ascendente
  const searchLimit = Math.max(
    startCandidate + windowSize,
    Math.floor(ascending.length * 0.70)
  );

  for (let i = startCandidate; i <= Math.min(ascending.length - windowSize, searchLimit - windowSize); i += 1) {
    const slice = ascending.slice(i, i + windowSize);
    const reg = linearRegression(slice);
    if (!reg) continue;

    // Priorizar alta linealidad (R^2 >= 0.98) y evitar sesgo por picos de ruido locales
    const r2Weight = reg.rSquared >= 0.98 ? 1.0 : Math.pow(reg.rSquared, 4);
    const score = reg.slope * r2Weight;

    if (score > bestScore) {
      bestScore = score;
      bestReg = reg;
      bestStart = i;
      bestEnd = i + windowSize - 1;
    }
  }

  // Respaldo si las ventanas no convergieron
  if (!bestReg && ascending.length >= 4) {
    const fallbackStart = startCandidate;
    const fallbackEnd = Math.max(fallbackStart + 3, Math.floor(ascending.length * 0.5));
    const reg = linearRegression(ascending.slice(fallbackStart, fallbackEnd + 1));
    if (reg) {
      bestReg = reg;
      bestStart = fallbackStart;
      bestEnd = fallbackEnd;
    }
  }

  if (!bestReg) {
    return {
      ...empty,
      maxStrain,
      plasticEndStrain,
      fractureStrain,
      maxStressMpa,
      plasticLimit: {
        strain: samples[maxStressIdx].strain,
        stressMpa: samples[maxStressIdx].stressMpa,
      },
    };
  }

  const E = bestReg.slope;
  const intercept = bestReg.intercept;
  // Compensacion de origen (toe compensation): interseccion de la recta de Young con sigma = 0
  const toeStrainOffset = -intercept / E;

  // Segmento visual de la recta de Young dentro del primer cuadrante (strain >= 0, stress >= 0)
  const youngStartStrain = Math.max(0, toeStrainOffset);
  const youngStartStress = Math.max(0, E * youngStartStrain + intercept);
  const youngTargetStress = Math.min(maxStressMpa * 1.05, E * maxStrain + intercept);
  const youngEndStrain = (youngTargetStress - intercept) / E;

  const youngLineSegment: [CurvePoint, CurvePoint] = [
    { strain: youngStartStrain, stressMpa: youngStartStress },
    { strain: youngEndStrain, stressMpa: youngTargetStress },
  ];

  // Recta Offset 0.2% (epsilon_offset = 0.002) exactamente paralela a sigma = E * epsilon + intercept:
  // sigma_off(eps) = E * (eps - toeStrainOffset - 0.002) = E * (eps - 0.002) + intercept
  const offsetZeroStrain = toeStrainOffset + 0.002;
  const offsetStartStrain = Math.max(0, offsetZeroStrain);
  const offsetStartStress = Math.max(0, E * (offsetStartStrain - offsetZeroStrain));
  const offsetMaxStress = maxStressMpa * 1.02;
  const offsetEndStrain = offsetZeroStrain + offsetMaxStress / E;

  const offsetLineSegment: [CurvePoint, CurvePoint] = [
    { strain: offsetStartStrain, stressMpa: offsetStartStress },
    { strain: offsetEndStrain, stressMpa: offsetMaxStress },
  ];

  // 1. Detectar Limite Elastico por interseccion con Offset 0.2%
  let elasticLimit: ElasticLimitResult | null = null;
  const evalOffsetStress = (eps: number) => E * (eps - offsetZeroStrain);

  for (let i = Math.max(1, bestStart); i < samples.length; i += 1) {
    const prev = samples[i - 1];
    const curr = samples[i];
    if (curr.strain <= offsetZeroStrain) continue;

    const diffPrev = prev.stressMpa - evalOffsetStress(prev.strain);
    const diffCurr = curr.stressMpa - evalOffsetStress(curr.strain);

    if (diffPrev >= 0 && diffCurr <= 0 && curr.strain > prev.strain) {
      const denom = diffPrev - diffCurr;
      const t = Math.abs(denom) > 1e-12 ? diffPrev / denom : 0.5;
      const interStrain = prev.strain + t * (curr.strain - prev.strain);
      const interStress = prev.stressMpa + t * (curr.stressMpa - prev.stressMpa);

      if (interStress > preloadThreshold) {
        elasticLimit = {
          strain: interStrain,
          stressMpa: interStress,
          method: "offset_0.2%",
        };
        break;
      }
    }
  }

  // 2. Respaldo para polimeros fragiles que rompen antes de cruzar el offset 0.2%:
  //    buscar limite de proporcionalidad (desviacion > 5% respecto a la recta de Young)
  if (!elasticLimit) {
    for (let i = bestEnd; i <= maxStressIdx; i += 1) {
      const p = samples[i];
      const expectedLinear = E * p.strain + intercept;
      if (expectedLinear > preloadThreshold && p.stressMpa < expectedLinear * 0.95) {
        elasticLimit = {
          strain: p.strain,
          stressMpa: p.stressMpa,
          method: "proportional_limit",
        };
        break;
      }
    }
  }

  // 3. Si es puramente lineal hasta el pico
  if (!elasticLimit && maxStressIdx > bestEnd) {
    elasticLimit = {
      strain: samples[maxStressIdx].strain,
      stressMpa: samples[maxStressIdx].stressMpa,
      method: "proportional_limit",
    };
  }

  // Limite Plastico / Resistencia Maxima a la Traccion (UTS)
  const plasticLimit: CurvePoint = {
    strain: samples[maxStressIdx].strain,
    stressMpa: samples[maxStressIdx].stressMpa,
  };

  return {
    isReady: true,
    youngModulusMpa: E,
    rSquared: bestReg.rSquared,
    toeStrainOffset,
    fitRange: { startIndex: bestStart, endIndex: bestEnd },
    youngLineSegment,
    offsetLineSegment,
    elasticLimit,
    plasticLimit,
    plasticEndStrain,
    fractureStrain,
    maxStrain,
    maxStressMpa,
  };
}
