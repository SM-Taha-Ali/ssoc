let csrfToken = '';

export function setCsrfToken(token: string) {
  csrfToken = token;
}

export function getCsrfToken(): string {
  return csrfToken;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public traceId?: string,
    public currentVersion?: number
  ) {
    super(message);
  }
}

export async function apiFetch<T>(path: string, opts?: RequestInit & { json?: unknown }): Promise<T> {
  const headers: Record<string, string> = {
    ...(opts?.headers as Record<string, string> | undefined)
  };
  if (opts?.json !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const method = (opts?.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && csrfToken) {
    headers['x-csrf-token'] = csrfToken;
  }
  let res: Response;
  try {
    res = await fetch(path, {
      ...opts,
      method,
      credentials: 'include',
      headers,
      signal: opts?.signal ?? (typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(15000) : undefined),
      body: opts?.json !== undefined ? JSON.stringify(opts.json) : opts?.body
    });
  } catch (err) {
    const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw new ApiError(
      0,
      isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
      isTimeout
        ? 'Request timed out after 15s. Check your connection or DNS and retry.'
        : 'Could not reach SSOC server. Check your internet/DNS connection and retry.'
    );
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  if (!res.ok) {
    const err = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    throw new ApiError(
      res.status,
      String(err.code ?? 'ERROR'),
      String(err.message ?? `Request failed (${res.status})`),
      err.traceId ? String(err.traceId) : undefined,
      typeof err.currentVersion === 'number' ? err.currentVersion : undefined
    );
  }
  return data as T;
}

export function formatMoney(m?: { minor: number; currency: string } | null): string {
  if (!m) return '—';
  const val = m.minor / 100;
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: m.currency, maximumFractionDigits: 0 }).format(val);
  } catch {
    return `${m.currency} ${val.toFixed(2)}`;
  }
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('') || '?';
}

export function stageColor(stage: string): 'green' | 'purple' | 'amber' | 'red' | '' {
  if (['won', 'handed_over', 'engaged'].includes(stage)) return 'green';
  if (['negotiation', 'proposal_sent', 'discovery_meeting', 'qualified'].includes(stage)) return 'purple';
  if (['payment_pending', 'hold', 'outreach_prepared'].includes(stage)) return 'amber';
  if (['suppressed', 'lost', 'disqualified'].includes(stage)) return 'red';
  return '';
}

export function stageLabel(stage: string): string {
  return stage.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function uuid(): string {
  return crypto.randomUUID();
}

/**
 * Formats legacy or verbose backend event summaries cleanly for human display
 * without exposing raw minor-unit integers, internal IDs, or raw ISO timestamps.
 */
export function humanizeSummary(summary: string): string {
  if (!summary) return '';
  return summary
    // Replace "Terms trm_xxx (pilot, draft) total=USD 35000" -> "Terms (pilot, draft) total $350"
    .replace(/\b([a-z]{3})_[a-f0-9]{16,}\s*/gi, '')
    .replace(/total=([A-Z]{3})\s+(\d+)/g, (_m, cur: string, minor: string) => {
      return `total ${formatMoney({ minor: Number(minor), currency: cur })}`;
    })
    // Replace raw ISO timestamps with readable date/time
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, (iso) => {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return iso;
      return new Intl.DateTimeFormat('en-US', {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit'
      }).format(d);
    })
    .replace(/\s*\(gate=host,\s*does not send\)/gi, ' · ready for review')
    .replace(/\s*\(gate=manual,\s*does not send\)/gi, ' · manual send review')
    .replace(/\s*\(gate=blocked,\s*does not send\)/gi, ' · policy blocked')
    .replace(/\s*->\s*/g, ' → ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
