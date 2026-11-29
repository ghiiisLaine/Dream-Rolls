interface TauriApiResponse {
  status: number;
  contentType: string;
  bodyJson?: unknown;
  bodyBase64?: string;
}

interface TauriInternals {
  invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Unified transport for Dream Rolls API calls:
 * - Inside the native Tauri v2 Rust app (.exe / .apk), routes directly to the
 *   embedded Rust SQLite backend via `api_request` with zero network required.
 * - In the browser / Vercel PWA, delegates transparently to standard `fetch()`.
 */
export async function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  if (!isTauriRuntime() || !input.startsWith('/api/')) {
    return fetch(input, init);
  }

  const internals = (window as unknown as { __TAURI_INTERNALS__: TauriInternals })
    .__TAURI_INTERNALS__;
  const method = (init?.method ?? 'GET').toUpperCase();

  let parsedBody: unknown = undefined;
  if (typeof init?.body === 'string' && init.body.length > 0) {
    try {
      parsedBody = JSON.parse(init.body);
    } catch {
      parsedBody = init.body;
    }
  }

  const resp = await internals.invoke<TauriApiResponse>('api_request', {
    method,
    path: input,
    body: parsedBody,
  });

  if (resp.bodyBase64) {
    const bytes = base64ToUint8Array(resp.bodyBase64);
    const arrayBuffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength
    ) as ArrayBuffer;
    return new Response(arrayBuffer, {
      status: resp.status,
      headers: { 'Content-Type': resp.contentType },
    });
  }

  return new Response(JSON.stringify(resp.bodyJson ?? {}), {
    status: resp.status,
    headers: { 'Content-Type': resp.contentType || 'application/json' },
  });
}
