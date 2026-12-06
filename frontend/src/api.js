export class ApiError extends Error { constructor(status, body) { super(body?.error?.message || `HTTP ${status}`); this.status = status; this.code = body?.error?.code; this.details = body?.error?.details; } }
async function call(method, path, body) {
  let res;
  try { res = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); }
  catch { throw new ApiError(0, { error: { code: 'OFFLINE', message: 'Backend unreachable' } }); }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, json);
  return json;
}
export const api = {
  junctions: () => call('GET', '/api/junctions'),
  junction: (id) => call('GET', `/api/junctions/${id}`),
  create: (b) => call('POST', '/api/junctions', b),
  command: (id, b) => call('POST', `/api/junctions/${id}/commands`, b),
  history: (id, f) => call('GET', `/api/junctions/${id}/history?${new URLSearchParams(Object.entries(f).filter(([, v]) => v))}`),
  event: (b) => call('POST', '/api/telemetry/events', b),
  ack: (b) => call('POST', '/api/controller/ack', b),
};
