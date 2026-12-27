// Long user text → several trajectory steps.
//
// In NO_TOOL planner mode the language server caps every trajectory step at
// 15,000 bytes when it renders the conversation for the model: it keeps the
// start and the end and silently drops the middle. The cap comes from the
// server's own config override, so no request field can raise it. It applies to
// each step separately, though, so text sent as several user-input steps
// (SendUserCascadeMessageRequest field 9) arrives whole, still in one model call.

import { writeMessageField, writeStringField, writeVarintField } from './proto.js';

/** Room below the server's 15,000 bytes for anything it wraps around a step. */
export const CASCADE_STEP_TEXT_BYTES = 14_000;
const MIN_STEP_TEXT_BYTES = 1_000;

const STEP_TYPE_USER_INPUT = 14;
const STEP_STATUS_DONE = 3;
const STEP_FIELD_USER_INPUT = 19;

/** `CASCADE_STEP_TEXT_BYTES`: 0 turns splitting off; other values are clamped to 1,000–14,000. */
export function cascadeStepTextBytes() {
  const raw = process.env.CASCADE_STEP_TEXT_BYTES;
  if (raw === undefined || raw.trim() === '') return CASCADE_STEP_TEXT_BYTES;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) return CASCADE_STEP_TEXT_BYTES;
  if (n === 0) return 0;
  return Math.min(CASCADE_STEP_TEXT_BYTES, Math.max(MIN_STEP_TEXT_BYTES, n));
}

/**
 * Split text into pieces of at most `maxBytes` UTF-8 bytes. Joining the pieces
 * gives the input back exactly. Cuts after a newline when one falls in the last
 * half of a piece, else after a space, else between two characters.
 */
export function splitTextByBytes(text, maxBytes) {
  if (!(maxBytes > 0) || Buffer.byteLength(text, 'utf8') <= maxBytes) return [text];
  const buf = Buffer.from(text, 'utf8');
  const pieces = [];
  let start = 0;
  while (buf.length - start > maxBytes) {
    const limit = start + maxBytes;
    const window = buf.subarray(start + (maxBytes >> 1), limit);
    let at = window.lastIndexOf(0x0a);
    if (at === -1) at = window.lastIndexOf(0x20);
    let end = at === -1 ? limit : start + (maxBytes >> 1) + at + 1;
    // 10xxxxxx continues a character: step back to where that character starts.
    while (at === -1 && (buf[end] & 0xc0) === 0x80) end--;
    pieces.push(buf.toString('utf8', start, end));
    start = end;
  }
  pieces.push(buf.toString('utf8', start));
  return pieces;
}

/** CortexTrajectoryStep { type=1, status=4, user_input=19 { user_response=2, items=3 } } */
export function buildUserInputStep(text) {
  return Buffer.concat([
    writeVarintField(1, STEP_TYPE_USER_INPUT),
    writeVarintField(4, STEP_STATUS_DONE),
    writeMessageField(STEP_FIELD_USER_INPUT, Buffer.concat([
      writeStringField(2, text),
      writeMessageField(3, writeStringField(1, text)),
    ])),
  ]);
}
