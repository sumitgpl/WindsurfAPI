// The proxy adds its own "valid JSON only" system message when a turn asks for
// JSON. That message is never part of the history the client sends back, yet it
// used to be hashed into the Cascade reuse key: the JSON turn missed, its result
// was stored under a key no later request could produce, and the next plain turn
// missed too. Every miss replays the whole history as ONE message, which the
// language server cuts at 15,000 bytes.
//
// The contract pinned here:
//   * a JSON turn in the middle of a conversation resumes the cascade, and so
//     does the plain turn after it (stream and non-stream);
//   * the hint still reaches the model on a resumed turn, scoped to one reply;
//   * a system message written by the CALLER still separates conversations.

import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http2 from 'node:http2';
import { endOfStreamEnvelope, unwrapRequest, wrapEnvelope } from '../src/connect.js';
import { getAllFields, parseFields, writeMessageField, writeStringField, writeVarintField } from '../src/proto.js';
import { isConnectContentType, terminateRpcWithStatus } from './helpers/fake-grpc-trailers.mjs';

const CALLER = 'session:json-hint-reuse';
const PORT = 47998;
const MODEL = 'gemini-2.5-flash';
// Naming exact keys also makes the proxy strip the fence, so the client's copy
// of the answer differs from the raw model text.
const JSON_ASK = 'answer only compact JSON with exact keys count and total and no other keys.';
const HINT = /Respond with valid JSON only/;

let handleChatCompletions;
let applyJsonResponseHint;
let auth;
let pool;
let cacheClear;
let WindsurfClient;
const created = [];
const savedEnv = new Map();
const ENV = {
  CASCADE_POLL_INTERVAL_MS: '10',
  CASCADE_IDLE_GRACE_MS: '1',
  CASCADE_MAX_WAIT_MS: '500',
  CASCADE_COLD_STALL_BASE_MS: '500',
  CASCADE_WARM_STALL_MS: '500',
  GRPC_PROTOCOL: 'connect',
};

before(async () => {
  for (const [key, value] of Object.entries(ENV)) {
    savedEnv.set(key, process.env[key]);
    process.env[key] = value;
  }
  ({ handleChatCompletions, applyJsonResponseHint } = await import('../src/handlers/chat.js'));
  ({ WindsurfClient } = await import('../src/client.js'));
  auth = await import('../src/auth.js');
  pool = await import('../src/conversation-pool.js');
  ({ cacheClear } = await import('../src/cache.js'));
});

// The response cache would answer a repeated opening turn without any cascade.
beforeEach(() => {
  pool.poolClear();
  cacheClear();
});

afterEach(() => {
  while (created.length) {
    try { auth.removeAccount(created.pop()); } catch {}
  }
  pool.poolClear();
});

after(() => {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function grpcFrame(payload) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const frame = Buffer.alloc(5 + buf.length);
  frame[0] = 0;
  frame.writeUInt32BE(buf.length, 1);
  buf.copy(frame, 5);
  return frame;
}

function stripGrpcFrame(buf) {
  if (buf.length >= 5 && buf[0] === 0) {
    const msgLen = buf.readUInt32BE(1);
    if (buf.length >= 5 + msgLen) return buf.subarray(5, 5 + msgLen);
  }
  return buf;
}

function extractGrpcFrames(buf) {
  const frames = [];
  let offset = 0;
  while (offset + 5 <= buf.length) {
    const compressed = buf[offset];
    const msgLen = buf.readUInt32BE(offset + 1);
    if (compressed !== 0 || offset + 5 + msgLen > buf.length) break;
    frames.push(buf.subarray(offset + 5, offset + 5 + msgLen));
    offset += 5 + msgLen;
  }
  return frames;
}

function responseBody(payload, headers) {
  const contentType = String(headers['content-type'] || '');
  if (isConnectContentType(contentType)) {
    return Buffer.concat([wrapEnvelope(payload, { compress: false }), endOfStreamEnvelope()]);
  }
  return grpcFrame(payload);
}

function requestPayload(body, headers) {
  const contentType = String(headers['content-type'] || '');
  if (isConnectContentType(contentType)) return unwrapRequest(body, headers);
  const frames = extractGrpcFrames(body);
  return frames.length ? Buffer.concat(frames) : stripGrpcFrame(body);
}

function startCascadeResponse(cascadeId) {
  return writeStringField(1, cascadeId);
}

function trajectoryStatusResponse(status) {
  return writeVarintField(2, status);
}

function trajectoryStepsResponse(text) {
  if (!text) return Buffer.alloc(0);
  const planner = writeStringField(1, text);
  const step = Buffer.concat([
    writeVarintField(1, 15),
    writeVarintField(4, 3),
    writeMessageField(20, planner),
  ]);
  return writeMessageField(1, step);
}

async function withFakeLanguageServer(handler, fn) {
  const server = http2.createServer();
  const sessions = new Set();
  server.on('session', (session) => {
    sessions.add(session);
    session.on('close', () => sessions.delete(session));
  });
  server.on('stream', (stream, headers) => { terminateRpcWithStatus(stream); handler(stream, headers); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    return await fn(port);
  } finally {
    for (const session of sessions) {
      try { session.close(); } catch {}
      try { session.destroy(); } catch {}
    }
    await new Promise(resolve => server.close(resolve));
  }
}

function fakeRes() {
  const listeners = new Map();
  const state = { body: '', writableEnded: false, statusCode: 0 };
  const res = {
    get writableEnded() { return state.writableEnded; },
    get body() { return state.body; },
    writeHead(status) { state.statusCode = status; res.statusCode = status; },
    write(chunk) { state.body += String(chunk); return true; },
    end(chunk) { if (chunk) res.write(chunk); state.writableEnded = true; },
    on(event, cb) { if (!listeners.has(event)) listeners.set(event, []); listeners.get(event).push(cb); return res; },
    once(event, cb) {
      const wrap = (...args) => { res.removeListener(event, wrap); cb(...args); };
      res.on(event, wrap);
    },
    removeListener(event, cb) {
      const list = listeners.get(event) || [];
      const i = list.indexOf(cb);
      if (i >= 0) list.splice(i, 1);
    },
    emit(event, ...args) {
      for (const cb of [...(listeners.get(event) || [])]) cb(...args);
    },
    // A real client hang-up fires 'close' WITHOUT marking writableEnded.
    disconnect() { res.emit('close'); },
  };
  return res;
}

/** Client double: records which cascade each turn resumed (null = fresh). */
function scriptedClient(replies, resumed) {
  return class FakeClient {
    async cascadeChat(_messages, _modelEnum, _modelUid, opts) {
      resumed.push(opts.reuseEntry?.cascadeId ?? null);
      const text = replies[resumed.length - 1];
      opts.onChunk?.({ text });
      return Object.assign([{ text }], {
        cascadeId: opts.reuseEntry?.cascadeId ?? `cascade-${resumed.length}`,
        sessionId: 'session', stepOffset: resumed.length, generatorOffset: resumed.length,
        usage: null, toolCalls: [],
      });
    }
  };
}

function streamedText(body) {
  return body.split('\n')
    .filter(line => line.startsWith('data: {'))
    .map(line => JSON.parse(line.slice(6)).choices?.[0]?.delta?.content || '')
    .join('');
}

/** Play a conversation the way a client does: send back exactly what it received. */
async function converse(turns, { stream = false } = {}) {
  const account = auth.addAccountByKey(`devin-session-token$json-hint-${Math.random().toString(36).slice(2)}`, 'json-hint');
  created.push(account.id);
  const acct = auth.getAccountInternal(account.id);
  acct.tier = 'pro';
  acct.status = 'active';

  const resumed = [];
  const Client = scriptedClient(turns.map(t => t.reply), resumed);
  const messages = [{ role: 'system', content: 'Caller rules.' }];
  const received = [];
  for (const turn of turns) {
    messages.push({ role: 'user', content: turn.ask });
    const result = await handleChatCompletions({
      model: MODEL, messages: [...messages], stream,
      ...(turn.response_format ? { response_format: turn.response_format } : {}),
    }, {
      callerKey: CALLER,
      waitForAccount: () => ({ id: acct.id, email: acct.email, apiKey: acct.apiKey, proxy: null }),
      ensureLs: async () => {},
      getLsFor: () => ({ port: PORT, csrfToken: 'csrf', generation: 1 }),
      WindsurfClient: Client,
    });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    let text;
    if (stream) {
      const res = fakeRes();
      await result.handler(res);
      text = streamedText(res.body);
    } else {
      text = result.body.choices[0].message.content;
    }
    received.push(text);
    messages.push({ role: 'assistant', content: text });
  }
  return { resumed, received };
}

const MIDDLE_JSON_TURN = [
  { ask: 'part one', reply: 'OK' },
  { ask: JSON_ASK, reply: '```json\n{"count": 1, "total": 2}\n```' },
  { ask: 'part three', reply: 'OK' },
  { ask: 'part four', reply: 'OK' },
];

describe('the JSON hint does not break cascade reuse', () => {
  for (const stream of [false, true]) {
    it(`${stream ? 'stream' : 'non-stream'}: a JSON turn and the turn after it resume the same cascade`, async () => {
      const { resumed, received } = await converse(MIDDLE_JSON_TURN, { stream });
      assert.deepEqual(JSON.parse(received[1]), { count: 1, total: 2 }, 'the client still gets clean JSON');
      assert.deepEqual(resumed, [null, 'cascade-1', 'cascade-1', 'cascade-1']);
    });
  }

  it('response_format on one turn only keeps the cascade too', async () => {
    const { resumed } = await converse([
      { ask: 'part one', reply: 'OK' },
      { ask: 'count them', reply: '{"count":1}', response_format: { type: 'json_object' } },
      { ask: 'part three', reply: 'OK' },
    ]);
    assert.deepEqual(resumed, [null, 'cascade-1', 'cascade-1']);
  });

  it('a caller system message with the same words still separates conversations', () => {
    const turns = [
      { role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' },
    ];
    const hinted = applyJsonResponseHint(turns);
    const plainKey = pool.fingerprintBefore(turns, MODEL, CALLER);
    assert.equal(pool.fingerprintBefore(hinted, MODEL, CALLER), plainKey);
    assert.equal(pool.fingerprintBefore(hinted.map(m => ({ ...m })), MODEL, CALLER), plainKey,
      'message clones keep the marker');
    // Over the wire the marker cannot exist, so the same text is the caller's own.
    assert.notEqual(pool.fingerprintBefore(JSON.parse(JSON.stringify(hinted)), MODEL, CALLER), plainKey);
  });
});

/** Text of field 2 (TextOrScopeItem.text) of every SendUserCascadeMessage. */
async function sentTexts(messages, reuseEntry) {
  const sent = [];
  await withFakeLanguageServer((stream, headers) => {
    const body = [];
    stream.on('data', chunk => body.push(chunk));
    stream.on('end', () => {
      const payload = requestPayload(Buffer.concat(body), headers);
      const method = String(headers[':path'] || '').split('/').pop();
      let reply = Buffer.alloc(0);
      if (method === 'StartCascade') reply = startCascadeResponse('fresh');
      if (method === 'GetCascadeTrajectorySteps') reply = trajectoryStepsResponse('answer');
      if (method === 'GetCascadeTrajectory') reply = trajectoryStatusResponse(1);
      if (method === 'SendUserCascadeMessage') {
        sent.push(getAllFields(parseFields(payload), 2)
          .flatMap(item => getAllFields(parseFields(item.value), 1))
          .map(field => field.value.toString('utf8')).join(''));
      }
      stream.respond({ ':status': 200, 'content-type': headers['content-type'] || 'application/grpc' });
      stream.end(responseBody(reply, headers));
    });
  }, async (port) => {
    const client = new WindsurfClient('test-api-key', port, 'csrf-token');
    await client.cascadeChat(messages, 0, 'claude-sonnet-4-6', {
      reuseEntry: reuseEntry ? { ...reuseEntry, lsPort: port, apiKey: 'test-api-key' } : null,
    });
  });
  return sent;
}

describe('the JSON hint still reaches the model', () => {
  const history = [
    { role: 'system', content: 'Caller rules.' },
    { role: 'user', content: 'part one' },
    { role: 'assistant', content: 'OK' },
    { role: 'user', content: 'count them' },
  ];
  const live = { cascadeId: 'live', sessionId: 'live-session', stepOffset: 0, generatorOffset: 0 };
  const schema = { type: 'object', properties: { count: { type: 'integer' } } };
  const hinted = () => applyJsonResponseHint(history, { type: 'json_schema', json_schema: { schema } });

  it('a resumed turn carries the hint and schema with the new message only', async () => {
    const [text, ...rest] = await sentTexts(hinted(), live);
    assert.equal(rest.length, 0);
    assert.match(text, HINT);
    assert.ok(text.includes(JSON.stringify(schema)), 'the schema must reach the model');
    assert.match(text, /apply to this reply only/, 'later turns must not inherit JSON-only mode (#104)');
    assert.ok(text.endsWith('count them'));
    assert.doesNotMatch(text, /Caller rules|part one/, 'a resume must not replay history');
  });

  it('a resumed turn without a hint sends just the new message', async () => {
    assert.deepEqual(await sentTexts(history, live), ['count them']);
  });

  it('a fresh turn carries the hint once', async () => {
    const [text] = await sentTexts(hinted(), null);
    assert.equal(text.split('Respond with valid JSON only').length - 1, 1);
    assert.match(text, /Caller rules/);
  });
});
