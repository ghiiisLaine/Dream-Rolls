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

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

/**
 * Saves an exported file (.json, .xlsx, .csv):
 * - Inside native Tauri (.exe / .apk), writes directly to Downloads/Documents via Rust `save_export_file`
 *   and returns the saved path (fixes Android WebView blocking `blob:` downloads).
 * - In standard browsers, triggers a normal `<a download>` and returns `null`.
 */
export async function saveExportFile(filename: string, blob: Blob): Promise<string | null> {
  if (isTauriRuntime()) {
    const internals = (window as unknown as { __TAURI_INTERNALS__: TauriInternals })
      .__TAURI_INTERNALS__;
    const buffer = await blob.arrayBuffer();
    const contentBase64 = uint8ArrayToBase64(new Uint8Array(buffer));
    return internals.invoke<string>('save_export_file', {
      filename,
      contentBase64,
    });
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  return null;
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
