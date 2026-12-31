import { createHash } from 'crypto';

// O9: synthetic system_fingerprint. We are a translating proxy and the private Windsurf/Devin
// protocol returns no backend configuration fingerprint (there is no real source of entropy), so
// there is no true value to forward. This sends a **stable synthetic value** derived only from
// the model name echoed to the client: the same model gives the same fp on every request (clients
// use system_fingerprint to compare runs), and different models give different ones.
// This is honest: it advertises the proxy configuration, not a forged backend seed, and never
// mixes in a timestamp or random entropy.
// The shape matches OpenAI: `fp_` + 10 lower-case hex digits (e.g. fp_44709d6fcb).
// Not calibrated from PAID captures: there is no true value to discover, so the code is final.
const FP_SALT = 'windsurfapi-proxy-v1';

export function systemFingerprint(model) {
  const h = createHash('sha256')
    .update(FP_SALT)
    .update('\0')
    .update(String(model || 'unknown'))
    .digest('hex');
  return `fp_${h.slice(0, 10)}`;
}
