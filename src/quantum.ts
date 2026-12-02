import type {
  Env,
  QuantumFlipBatch,
  QuantumFlipSingle,
  QuantumSource,
  QuantumUniformResult,
} from "./types";

export class QuantumPoolRefillingError extends Error {
  constructor(message = "IBM Quantum pool is currently refilling.") {
    super(message);
    this.name = "QuantumPoolRefillingError";
  }
}

export class QuantumApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "QuantumApiError";
    this.status = status;
  }
}

interface BitDraw {
  bits: (0 | 1)[];
  source: QuantumSource;
}

async function fetchQuantumBits(n: number, env: Env): Promise<BitDraw> {
  const count = Math.max(1, Math.min(100, Math.floor(n)));
  const baseUrl = env.QUFLIP_API_URL.replace(/\/+$/, "");
  const url = `${baseUrl}/flip?n=${count}`;

  const response = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${env.QUFLIP_API_KEY}`,
      Accept: "application/json",
    },
  });

  if (response.status === 503) {
    throw new QuantumPoolRefillingError();
  }

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new QuantumApiError(
      response.status,
      `quflip API error (${response.status}): ${body.slice(0, 200)}`,
    );
  }

  if (count === 1) {
    const data = (await response.json()) as QuantumFlipSingle;
    return {
      bits: [data.bit],
      source: data.source,
    };
  }

  const data = (await response.json()) as QuantumFlipBatch;
  if (!Array.isArray(data.results) || data.results.length < count) {
    throw new QuantumApiError(502, "quflip API returned fewer bits than requested");
  }

  return {
    bits: data.results.map((item) => item.bit),
    source: data.results[0].source,
  };
}

/**
 * Draw a uniform integer in [0, maxExclusive - 1] using rejection sampling
 * on quantum bits from quflip.codebam.ca.
 */
export async function quantumUniform(
  maxExclusive: number,
  env: Env,
  maxAttempts = 8,
): Promise<QuantumUniformResult> {
  if (!Number.isInteger(maxExclusive) || maxExclusive < 1) {
    throw new Error(`Invalid maxExclusive: ${maxExclusive}`);
  }

  if (maxExclusive === 1) {
    return { value: 0, bitsUsed: 0, attempts: 0, source: null };
  }

  const bitsNeeded = Math.ceil(Math.log2(maxExclusive));
  let totalBits = 0;
  let lastSource: QuantumSource | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const draw = await fetchQuantumBits(bitsNeeded, env);
    totalBits += draw.bits.length;
    lastSource = draw.source;

    let r = 0;
    for (const bit of draw.bits) {
      r = (r << 1) | (bit & 1);
    }

    if (r < maxExclusive) {
      return {
        value: r,
        bitsUsed: totalBits,
        attempts: attempt,
        source: lastSource,
      };
    }
  }

  // Extremely unlikely (probability < 2^-maxAttempts = 1/256), fall back to CSPRNG
  // while still reporting the last quantum source.
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return {
    value: buf[0] % maxExclusive,
    bitsUsed: totalBits,
    attempts: maxAttempts,
    source: lastSource,
  };
}
