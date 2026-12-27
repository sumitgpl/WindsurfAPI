// In NO_TOOL mode the language server keeps only 15,000 bytes of each step and
// drops the middle. Long text must therefore leave as several user-input steps
// that together hold every byte, in order; short text must be sent as before.

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http2 from 'node:http2';

process.env.GRPC_PROTOCOL = 'connect';
process.env.WINDSURFAPI_USER_JWT = '0';
process.env.CASCADE_POLL_INTERVAL_MS = '10';
process.env.CASCADE_IDLE_GRACE_MS = '1';

const { getAllFields, getField, parseFields, writeMessageField, writeStringField, writeVarintField } = await import('../src/proto.js');
const { CASCADE_STEP_TEXT_BYTES, cascadeStepTextBytes, splitTextByBytes } = await import('../src/cascade-text-split.js');
const { buildSendCascadeMessageRequest } = await import('../src/windsurf.js');
const { WindsurfClient } = await import('../src/client.js');
const { endOfStreamEnvelope, unwrapRequest, wrapEnvelope } = await import('../src/connect.js');
const { terminateRpcWithStatus } = await import('./helpers/fake-grpc-trailers.mjs');

const SERVER_CAP = 15_000;
const str = (fields, n) => getField(fields, n, 2)?.value.toString('utf8');

/** The user texts of a Send request: field 2, then every user-input step. */
function sentTexts(proto) {
  const top = parseFields(proto);
  const texts = [str(parseFields(getField(top, 2, 2).value), 1)];
  for (const f of getAllFields(top, 9)) {
    const step = parseFields(f.value);
    if (Number(getField(step, 1, 0)?.value) !== 14) continue;
    assert.equal(Number(getField(step, 4, 0).value), 3, 'the step is marked done');
    const input = parseFields(getField(step, 19, 2).value);
    const text = str(input, 2);
    assert.equal(str(parseFields(getField(input, 3, 2).value), 1), text);
    texts.push(text);
  }
  return texts;
}
const build = (text, opts = {}) => buildSendCascadeMessageRequest('key', 'cascade', text, 0, 'model', 'session', opts);
const lines = n => Array.from({ length: n }, (_, i) => `line ${i}: the garden path is quiet today.\n`).join('');

afterEach(() => { delete process.env.CASCADE_STEP_TEXT_BYTES; });

describe('splitTextByBytes', () => {
  it('keeps every byte and never exceeds the limit', () => {
    for (const text of [lines(3000), 'x'.repeat(50_001), 'word '.repeat(9000), 'é漢😀'.repeat(6000), `a${'😀'.repeat(9000)}`]) {
      for (const max of [1000, 1001, 1002, 1003, 14_000]) {
        const pieces = splitTextByBytes(text, max);
        assert.equal(pieces.join(''), text);
        assert.ok(pieces.every(p => p && Buffer.byteLength(p) <= max));
      }
    }
  });

  it('cuts after a line when it can, else after a word', () => {
    assert.ok(splitTextByBytes(lines(1000), 5000).slice(0, -1).every(p => p.endsWith('\n')));
    assert.ok(splitTextByBytes('word '.repeat(5000), 5000).slice(0, -1).every(p => p.endsWith(' ')));
  });

  it('does not split text that fits exactly', () => {
    assert.equal(splitTextByBytes('x'.repeat(5000), 5000).length, 1);
    assert.equal(splitTextByBytes('x'.repeat(5001), 5000).length, 2);
    assert.deepEqual(splitTextByBytes('', 5000), ['']);
  });
});

describe('CASCADE_STEP_TEXT_BYTES', () => {
  it('stays under the server cap whatever it is set to', () => {
    for (const [raw, want] of [['', CASCADE_STEP_TEXT_BYTES], ['abc', CASCADE_STEP_TEXT_BYTES], ['-1', CASCADE_STEP_TEXT_BYTES], ['999999', CASCADE_STEP_TEXT_BYTES], ['5', 1000], ['8000', 8000], ['0', 0]]) {
      process.env.CASCADE_STEP_TEXT_BYTES = raw;
      assert.equal(cascadeStepTextBytes(), want, `value "${raw}"`);
    }
  });
});

describe('buildSendCascadeMessageRequest with long text', () => {
  it('sends all of it as steps the server will not cut', () => {
    const text = lines(3000);
    const texts = sentTexts(build(text, { toolPreamble: 'tools' }));
    assert.ok(texts.length > 5);
    assert.ok(texts.every(t => Buffer.byteLength(t) < SERVER_CAP));
    assert.equal(texts.join(''), text);
  });

  it('adds no step for text that fits', () => {
    assert.equal(getAllFields(parseFields(build('x'.repeat(CASCADE_STEP_TEXT_BYTES))), 9).length, 0);
  });

  it('leaves DEFAULT-mode requests alone', () => {
    const text = lines(1000);
    const image = [{ base64_data: 'AA==', mime_type: 'image/png' }];
    assert.deepEqual(sentTexts(build(text, { nativeMode: true, nativeAllowlist: ['view_file'] })), [text]);
    assert.deepEqual(sentTexts(build(text, { images: image })), [text]);
    assert.equal(sentTexts(build(text, { images: image, toolPreamble: 'tools' })).join(''), text);
  });

  it('puts the rest of the text before other steps', () => {
    const other = writeVarintField(1, 8);
    const steps = getAllFields(parseFields(build(lines(1000), { additionalSteps: [other] })), 9);
    assert.ok(steps.length > 1);
    assert.deepEqual(steps.at(-1).value, other);
  });

  it('can be switched off', () => {
    process.env.CASCADE_STEP_TEXT_BYTES = '0';
    const text = lines(1000);
    assert.deepEqual(sentTexts(build(text)), [text]);
  });
});

describe('WindsurfClient.cascadeChat', () => {
  // The fake server keeps a trajectory like the real one, so the extra steps
  // also count in the offsets that a later turn resumes from.
  it('delivers a long prompt whole, and the next turn reads only its own answer', async () => {
    const sends = [];
    const trajectory = [];
    const server = http2.createServer();
    const sessions = new Set();
    server.on('session', s => { sessions.add(s); s.on('close', () => sessions.delete(s)); });
    server.on('stream', (stream, headers) => {
      terminateRpcWithStatus(stream);
      const chunks = [];
      stream.on('data', c => chunks.push(c));
      stream.on('end', () => {
        const path = String(headers[':path']);
        const body = unwrapRequest(Buffer.concat(chunks), headers);
        let reply = Buffer.alloc(0);
        if (path.endsWith('/StartCascade')) reply = writeStringField(1, 'cascade-long');
        else if (path.endsWith('/SendUserCascadeMessage')) {
          const texts = sentTexts(body);
          sends.push(texts);
          for (const _ of texts) trajectory.push(Buffer.concat([writeVarintField(1, 14), writeVarintField(4, 3)]));
          trajectory.push(Buffer.concat([
            writeVarintField(1, 15), writeVarintField(4, 3),
            writeMessageField(20, writeStringField(1, `answer ${sends.length}`)),
          ]));
        } else if (path.endsWith('/GetCascadeTrajectorySteps')) {
          const from = Number(getField(parseFields(body), 2, 0)?.value ?? 0);
          reply = Buffer.concat(trajectory.slice(from).map(s => writeMessageField(1, s)));
        } else if (path.endsWith('/GetCascadeTrajectory')) reply = writeVarintField(2, 1);
        stream.respond({ ':status': 200, 'content-type': headers['content-type'] });
        stream.end(Buffer.concat([wrapEnvelope(reply, { compress: false }), endOfStreamEnvelope()]));
      });
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try {
      const port = server.address().port;
      const client = new WindsurfClient('test-key', port, 'csrf');
      client.warmupCascade = async () => {};
      const prompt = lines(2000);
      const first = await client.cascadeChat([{ role: 'user', content: prompt }], 0, 'gemini-2.5-flash', {});
      assert.equal(first.map(c => c.text || '').join(''), 'answer 1');
      assert.ok(sends[0].length > 5);
      assert.ok(sends[0].every(t => Buffer.byteLength(t) < SERVER_CAP));
      assert.ok(sends[0].join('').includes(prompt.trim()));

      const second = await client.cascadeChat([
        { role: 'user', content: prompt }, { role: 'assistant', content: 'answer 1' }, { role: 'user', content: 'next' },
      ], 0, 'gemini-2.5-flash', {
        reuseEntry: { cascadeId: first.cascadeId, sessionId: first.sessionId, stepOffset: first.stepOffset, generatorOffset: first.generatorOffset ?? 0 },
      });
      assert.equal(second.map(c => c.text || '').join(''), 'answer 2');
      assert.equal(sends[1].length, 1);
    } finally {
      for (const s of sessions) s.destroy();
      await new Promise(r => server.close(r));
    }
  });
});
