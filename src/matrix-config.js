// The opt-in Community Matrix API. Empty means switched off: the Matrix view shows a calm empty
// state and nothing is ever requested. To switch it on, set the Worker origin here (no trailing
// slash) and add the same origin to connect-src in index.html and _headers (a test checks both).
export const MATRIX_API = 'https://llm-wrapped-matrix.afloresep01.workers.dev';
