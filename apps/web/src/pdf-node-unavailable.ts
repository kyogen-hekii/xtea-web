// PDF.js carries optional Node transports in its browser distribution. A
// browser build must never import fs/http/https/url, even if environment
// detection changes. This is a fail-closed transport, not a host API polyfill.
throw new Error('Node transports are unavailable in the isolated help viewer.');
export {};
