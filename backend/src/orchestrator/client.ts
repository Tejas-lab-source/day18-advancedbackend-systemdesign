/** The service clearly said no (4xx). Trying again will not help. */
export class PermanentError extends Error {}

/** Timeout, network problem or 5xx. We do NOT know if the work was done. */
export class UnknownOutcomeError extends Error {}

export type CallOptions = {
  timeoutMs: number;
  idempotencyKey: string;
  fault?: string | undefined; // simulated fault for the demo
};

export async function post(url: string, body: object, options: CallOptions): Promise<void> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'idempotency-key': options.idempotencyKey,
  };
  if (options.fault) headers['x-demo-fault'] = options.fault;

  const response = await request(url, { method: 'POST', headers, body: JSON.stringify(body) }, options.timeoutMs);
  if (!response.ok) throw new PermanentError(await errorText(response));
}

/** Asks a service what it has saved. Returns undefined when it has nothing. */
export async function getStatus(url: string, timeoutMs: number): Promise<string | undefined> {
  const response = await request(url, {}, timeoutMs);
  if (response.status === 404) return undefined;
  if (!response.ok) throw new PermanentError(await errorText(response));
  return ((await response.json()) as { status: string }).status;
}

async function request(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    throw new UnknownOutcomeError(timedOut ? `no reply in ${timeoutMs} ms` : 'service not reachable');
  }
  // 429 (too many requests) is also worth trying again later.
  if (response.status >= 500 || response.status === 429) {
    throw new UnknownOutcomeError(await errorText(response));
  }
  return response;
}

async function errorText(response: Response): Promise<string> {
  const body = (await response.json().catch(() => ({}))) as { error?: string };
  return `${response.status} ${body.error ?? 'error'}`;
}
