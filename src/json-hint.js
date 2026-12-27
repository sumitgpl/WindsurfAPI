/**
 * Marker for the JSON-only system message the proxy adds by itself
 * (applyJsonResponseHint in handlers/chat.js).
 *
 * The caller never sees that message and does not send it back, so it must not
 * be part of the Cascade reuse key: hashing it made the hinted turn AND the
 * turn after it miss, and every miss replays the whole history as one message.
 *
 * The property is an enumerable symbol on purpose: `{ ...msg }` clones made
 * between the hint and its consumers keep it, JSON.stringify never emits it,
 * and a caller cannot forge it over the wire.
 */
const JSON_RESPONSE_HINT = Symbol('jsonResponseHint');

export function markJsonResponseHint(message) {
  return { ...message, [JSON_RESPONSE_HINT]: true };
}

export function isJsonResponseHint(message) {
  return message?.[JSON_RESPONSE_HINT] === true;
}
