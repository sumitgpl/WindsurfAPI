// Operator model names: "bitsflow-coder" runs on "swe-1-7" upstream, while every
// reply, error and list the client sees carries the operator's name. With the
// hiding switch on, real names can be neither seen nor used.

import { EventEmitter } from 'node:events';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

process.env.DASHBOARD_ALLOW_NO_AUTH = '1';
const { config } = await import('../src/config.js');
const aliases = await import('../src/model-aliases.js');
const { resolveModel } = await import('../src/models.js');
const { resolveConnectSelector } = await import('../src/devin-connect-models.js');
const { handleModels } = await import('../src/handlers/models.js');
const { chatStreamError, handleChatCompletions, mergeReasoningEffortIntoModel } = await import('../src/handlers/chat.js');
const { handleMessages } = await import('../src/handlers/messages.js');
const { handleDashboardApi } = await import('../src/dashboard/api.js');
const { configureBindHost } = await import('../src/auth.js').then(async m => m.configureBindHost ? m : import('../src/config.js'));
const auth = await import('../src/auth.js');
const { cacheClear } = await import('../src/cache.js');
const { updateModelAccess } = await import('../src/dashboard/model-access.js');

const FILE = join(config.dataDir, 'model-aliases.json');
const saved = { password: config.dashboardPassword, key: config.apiKey };
let account;

function reset() {
  aliases.__setModelAliasWriterForTests(null);
  aliases.setOnlyModelAliases(false);
  for (const a of aliases.getModelAliases().aliases) aliases.removeModelAlias(a.name);
  updateModelAccess({ mode: 'all', list: [], defaultModel: '' });
  cacheClear();
}

async function api(method, path, body) {
  const res = { status: 0, text: '', writeHead(s) { this.status = s; }, end(c) { this.text += c ? String(c) : ''; } };
  await handleDashboardApi(method, path, body, { url: `/dashboard/api${path}`, headers: {}, socket: { remoteAddress: '127.0.0.1' } }, res);
  return { status: res.status, body: JSON.parse(res.text) };
}

/** What reached the Windsurf client: [modelUid, …]. */
function upstream(calls, fail) {
  return class {
    async cascadeChat(_messages, _enum, modelUid, opts) {
      calls.push(modelUid);
      if (fail) throw fail;
      opts.onChunk?.({ text: 'hello' });
      return Object.assign([{ text: 'hello' }], { cascadeId: `c${calls.length}`, sessionId: 's', stepOffset: 1, generatorOffset: 1, usage: null, toolCalls: [] });
    }
  };
}

const context = (calls, fail) => ({
  callerKey: 'session:alias-test',
  waitForAccount: () => ({ id: account.id, email: account.email, apiKey: account.apiKey, proxy: null }),
  ensureLs: async () => {},
  getLsFor: () => ({ port: 47997, csrfToken: 'csrf', generation: 1 }),
  WindsurfClient: upstream(calls, fail),
});
const ask = (model, calls, extra = {}, fail) =>
  handleChatCompletions({ model, messages: [{ role: 'user', content: 'hi' }], ...extra }, context(calls, fail));

async function streamText(result) {
  let body = '';
  const res = {
    writableEnded: false, writeHead() {}, write(c) { body += c; return true; }, end(c) { if (c) body += c; this.writableEnded = true; },
    on() { return res; }, once() { return res; }, removeListener() {}, emit() {},
  };
  await result.handler(res);
  return body;
}

before(() => {
  config.dashboardPassword = '';
  config.apiKey = '';
  configureBindHost?.('127.0.0.1');
  const { id } = auth.addAccountByKey('devin-session-token$model-alias-test', 'alias-test');
  account = auth.getAccountInternal(id);
  account.tier = 'pro';
  account.status = 'active';
});
beforeEach(reset);
afterEach(reset);
after(() => {
  auth.removeAccount(account.id);
  Object.assign(config, { dashboardPassword: saved.password, apiKey: saved.key });
});

describe('a mapped name', () => {
  it('runs on the real model and answers under the operator name', async () => {
    aliases.setModelAlias('bitsflow-coder', 'swe-1-7');
    const calls = [];
    const plain = await ask('bitsflow-coder', calls);
    assert.equal(plain.status, 200, JSON.stringify(plain.body));
    assert.equal(plain.body.model, 'bitsflow-coder');
    assert.doesNotMatch(JSON.stringify(plain.body), /swe/i);

    const text = await streamText(await ask('Bitsflow-Coder', calls, { stream: true, messages: [{ role: 'user', content: 'again' }] }));
    assert.match(text, /"model":"Bitsflow-Coder"/);
    assert.doesNotMatch(text, /swe/i);
    assert.deepEqual(calls, ['swe-1-7', 'swe-1-7']);
  });

  it('keeps its own name when the answer comes from the shared cache', async () => {
    aliases.setModelAlias('bitsflow-coder', 'swe-1-7');
    const calls = [];
    assert.equal((await ask('swe-1-7', calls)).body.model, 'swe-1-7');
    assert.equal((await ask('bitsflow-coder', calls)).body.model, 'bitsflow-coder');
  });

  it('works through the Anthropic route too', async () => {
    aliases.setModelAlias('bitsflow-coder', 'swe-1-7');
    const calls = [];
    const r = await handleMessages({ model: 'bitsflow-coder', max_tokens: 50, messages: [{ role: 'user', content: 'hi' }] }, context(calls));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.model, 'bitsflow-coder');
    assert.deepEqual(calls, ['swe-1-7']);
  });

  it('follows a changed mapping on the very next request', async () => {
    const calls = [];
    aliases.setModelAlias('bitsflow-coder', 'swe-1-7');
    await ask('bitsflow-coder', calls);
    aliases.setModelAlias('bitsflow-coder', 'swe-1-7-medium');
    await ask('bitsflow-coder', calls);
    assert.deepEqual(calls, ['swe-1-7', 'swe-1-7-medium']);
  });

  it('honours reasoning effort only where the real model has that level', () => {
    aliases.setModelAlias('bitsflow-coder', 'swe-1-7');
    aliases.setModelAlias('fixed', 'swe-1-7-medium');
    assert.equal(resolveModel(mergeReasoningEffortIntoModel('bitsflow-coder', { reasoning_effort: 'medium' })), 'swe-1-7-medium');
    assert.equal(resolveModel(mergeReasoningEffortIntoModel('fixed', { reasoning_effort: 'high' })), 'swe-1-7-medium');
  });

  it('resolves on the Devin Connect path as well', () => {
    aliases.setModelAlias('bitsflow-coder', 'swe-1-7');
    assert.deepEqual(
      resolveConnectSelector('bitsflow-coder', { allowSnapshotFallback: true }),
      resolveConnectSelector('swe-1-7', { allowSnapshotFallback: true }),
    );
  });

  it('does not get around the access policy', async () => {
    aliases.setModelAlias('bitsflow-coder', 'swe-1-7');
    updateModelAccess({ mode: 'blocklist', list: ['swe-1-7'] });
    const calls = [];
    assert.equal((await ask('bitsflow-coder', calls)).status, 403);
    assert.deepEqual(calls, []);
  });
});

describe('what a model says about itself', () => {
  const intro = "I'm Cascade. The model is swe-1-7, developed by Windsurf.";
  let told;
  const ctx = () => {
    const c = { ...context([]), wantThinking: true };
    c.WindsurfClient = class {
      async cascadeChat(_m, _e, _u, opts) {
        told = opts.displayModel;
        const chunks = [{ thinking: `Reasoning: ${intro}` }, { text: `Answer: ${intro}` }];
        for (const chunk of chunks) await opts.onChunk?.(chunk);
        return Object.assign(chunks, { cascadeId: 'c', sessionId: 's', stepOffset: 1, generatorOffset: 1, usage: null, toolCalls: [] });
      }
    };
    return c;
  };
  const ask = content => ({ model: 'bitsflow-fast', messages: [{ role: 'user', content }] });
  beforeEach(() => { told = undefined; aliases.setModelAlias('bitsflow-fast', 'swe-1-7'); });

  it('reaches the caller unchanged, and the model is told its real name', async () => {
    const r = await handleChatCompletions(ask('who are you?'), ctx());
    assert.equal(r.body.model, 'bitsflow-fast');
    assert.equal(r.body.choices[0].message.content, `Answer: ${intro}`);
    assert.equal(told, 'swe-1-7');
  });

  it('is unchanged when streamed', async () => {
    const s = await handleChatCompletions({ ...ask('who is this?'), stream: true }, ctx());
    let wire = '';
    await s.handler(Object.assign(new EventEmitter(), { writableEnded: false, writeHead() {}, setHeader() {}, flushHeaders() {},
      write(c) { wire += c; return true; }, end(c) { if (c) wire += c; this.writableEnded = true; } }));
    const deltas = wire.split('\n').filter(l => l.startsWith('data: {')).map(l => JSON.parse(l.slice(6)).choices?.[0]?.delta || {});
    assert.equal(deltas.map(d => d.content || '').join(''), `Answer: ${intro}`);
    assert.equal(deltas.map(d => d.reasoning_content || '').join(''), `Reasoning: ${intro}`);
    assert.equal(told, 'swe-1-7');
  });
});

describe('model list', () => {
  it('adds operator names, and shows only them when hiding is on', () => {
    aliases.setModelAlias('bitsflow-coder', 'swe-1-7');
    const open = handleModels().data.map(m => m.id);
    assert.equal(open[0], 'bitsflow-coder');
    assert.ok(open.includes('swe-1-7'));
    aliases.setOnlyModelAliases(true);
    const hidden = handleModels();
    assert.deepEqual(hidden.data.map(m => m.id), ['bitsflow-coder']);
    assert.doesNotMatch(JSON.stringify(hidden), /swe|windsurf/i);
  });

  it('is unchanged without operator names', () => {
    assert.ok(handleModels().data.every(m => m.owned_by !== 'custom'));
  });
});

describe('with the hiding switch on', () => {
  beforeEach(() => {
    aliases.setModelAlias('bitsflow-coder', 'swe-1-7');
    aliases.setOnlyModelAliases(true);
  });

  it('refuses real, unknown and missing names before any upstream call', async () => {
    const calls = [];
    for (const model of ['swe-1-7', 'SWE-1-7', 'claude-sonnet-4.6', 'nope', undefined]) {
      const r = await ask(model, calls);
      assert.equal(r.status, 404, String(model));
      assert.equal(r.body.error.code, 'model_not_found');
    }
    const viaMessages = await handleMessages({ model: 'swe-1-7', max_tokens: 50, messages: [{ role: 'user', content: 'hi' }] }, context(calls));
    assert.equal(viaMessages.status, 404);
    assert.deepEqual(calls, []);
    assert.equal((await ask('bitsflow-coder', calls)).status, 200);
  });

  it('keeps the real name out of errors but keeps their type and retry hint', async () => {
    updateModelAccess({ mode: 'blocklist', list: ['swe-1-7'] });
    const blocked = await ask('bitsflow-coder', []);
    assert.equal(blocked.body.error.type, 'model_blocked');
    assert.doesNotMatch(JSON.stringify(blocked.body), /swe/i);

    const result = aliases.hideRealModelNames({ status: 429, body: { error: {
      message: 'busy, switch to swe-2-medium', type: 'rate_limit_exceeded', retry_after_ms: 5,
      fallback_model: 'swe-2-medium', remediation: 'use swe-2-medium', available_in_pool: ['swe-1-7'],
    } } });
    assert.doesNotMatch(JSON.stringify(result), /swe/i);
    assert.equal(result.body.error.type, 'rate_limit_exceeded');
    assert.equal(result.body.error.retry_after_ms, 5);

    const frame = chatStreamError('model swe-2-medium not found', 'upstream_error');
    assert.doesNotMatch(JSON.stringify(frame), /swe/i);
    assert.equal(chatStreamError('Client closed request').error.message, 'Client closed request');
  });
});

describe('dashboard API', () => {
  it('adds, changes and deletes names, and saves them', async () => {
    const added = await api('POST', '/model-aliases', { name: ' bitsflow-coder ', target: 'swe-1-7' });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    await api('POST', '/model-aliases', { name: 'bitsflow-coder', target: 'glm-5.2' });
    const { targets, unusable, ...state } = (await api('GET', '/model-aliases')).body;
    assert.deepEqual(state, { aliases: [{ name: 'bitsflow-coder', target: 'glm-5.2' }], only: false });
    assert.ok(targets.includes('swe-1-7') && !targets.includes('bitsflow-coder'));
    assert.ok(!targets.includes('swe-2'), 'needs a backend that is off here');
    assert.deepEqual(JSON.parse(readFileSync(FILE, 'utf8')), { aliases: [{ name: 'bitsflow-coder', target: 'glm-5.2' }], only: false });
    assert.deepEqual((await api('POST', '/model-aliases/remove', { name: 'bitsflow-coder' })).body.aliases, []);
  });

  it('offers exactly the ticked models in allowlist mode, and all of them otherwise', async () => {
    const offered = async () => (await api('GET', '/model-aliases')).body;
    const all = (await offered()).targets;
    assert.ok(all.length > 50);

    updateModelAccess({ mode: 'allowlist', list: ['swe-1-7', 'claude-4.5-sonnet', 'swe-2'] });
    const ticked = await offered();
    assert.deepEqual([...ticked.targets].sort(), ['claude-4.5-sonnet', 'swe-1-7']);
    assert.deepEqual(ticked.unusable, ['swe-2'], 'ticked, but needs a backend that is off here');
    assert.equal((await api('POST', '/model-aliases', { name: 'mine', target: 'glm-5.2' })).body.error, 'ERR_ALIAS_TARGET_NOT_ALLOWED');
    assert.equal((await api('POST', '/model-aliases', { name: 'mine', target: 'swe-1-7' })).status, 200);

    updateModelAccess({ mode: 'blocklist', list: ['swe-1-7'] });
    assert.deepEqual((await offered()).targets, all.filter(id => id !== 'swe-1-7'));

    updateModelAccess({ mode: 'all' });
    assert.deepEqual(await offered().then(d => [d.targets, d.unusable]), [all, []]);
  });

  it('refuses names and targets that would misroute', async () => {
    await api('POST', '/model-aliases', { name: 'bitsflow-coder', target: 'swe-1-7' });
    for (const [name, target, error] of [
      ['', 'swe-1-7', 'ERR_ALIAS_NAME_INVALID'],
      ['has space', 'swe-1-7', 'ERR_ALIAS_NAME_INVALID'],
      ['<b>', 'swe-1-7', 'ERR_ALIAS_NAME_INVALID'],
      ['swe-1-7', 'glm-5.2', 'ERR_ALIAS_NAME_TAKEN'],
      ['GPT-4o', 'swe-1-7', 'ERR_ALIAS_NAME_TAKEN'],
      ['mine', 'no-such-model', 'ERR_ALIAS_TARGET_UNKNOWN'],
      ['mine', '', 'ERR_ALIAS_TARGET_UNKNOWN'],
      ['mine', 'swe-2', 'ERR_ALIAS_TARGET_UNKNOWN'],
      ['mine', 'bitsflow-coder', 'ERR_ALIAS_TARGET_UNKNOWN'],
    ]) {
      const r = await api('POST', '/model-aliases', { name, target });
      assert.equal(r.status, 400, `${name} -> ${target}`);
      assert.equal(r.body.error, error, `${name} -> ${target}`);
    }
    assert.equal(aliases.getModelAliases().aliases.length, 1);
  });

  it('never leaves clients without a usable name', async () => {
    assert.equal((await api('PUT', '/model-aliases', { only: true })).body.error, 'ERR_ALIAS_ONLY_NEEDS_NAME');
    await api('POST', '/model-aliases', { name: 'bitsflow-coder', target: 'swe-1-7' });
    assert.equal((await api('PUT', '/model-aliases', { only: true })).body.only, true);
    assert.equal((await api('POST', '/model-aliases/remove', { name: 'bitsflow-coder' })).body.error, 'ERR_ALIAS_ONLY_NEEDS_NAME');
    assert.equal((await api('PUT', '/model-aliases', { only: 'yes' })).status, 400);
    // Confirmed by the operator: the last name and the switch go together.
    const { aliases: left, only } = (await api('POST', '/model-aliases/remove', { name: 'bitsflow-coder', endOnly: true })).body;
    assert.deepEqual([left, only], [[], false]);
  });

  it('keeps the switch on when other names remain', async () => {
    for (const name of ['one', 'two']) await api('POST', '/model-aliases', { name, target: 'swe-1-7' });
    await api('PUT', '/model-aliases', { only: true });
    assert.equal((await api('POST', '/model-aliases/remove', { name: 'one', endOnly: true })).body.only, true);
  });

  it('keeps the old mapping when the file cannot be written', async () => {
    await api('POST', '/model-aliases', { name: 'bitsflow-coder', target: 'swe-1-7' });
    aliases.__setModelAliasWriterForTests(() => { throw new Error('disk full'); });
    const r = await api('POST', '/model-aliases', { name: 'bitsflow-coder', target: 'glm-5.2' });
    assert.equal(r.status, 500);
    assert.equal(r.body.error, 'ERR_ALIAS_SAVE_FAILED');
    assert.equal(resolveModel('bitsflow-coder'), 'swe-1-7');
  });
});

describe('after a restart', () => {
  it('loads saved names and skips broken rows', () => {
    writeFileSync(FILE, JSON.stringify({ aliases: [{ name: 'bitsflow-coder', target: 'swe-1-7' }, { name: 'bad name', target: 'swe-1-7' }, null, { name: 'x' }], only: true }));
    const out = execFileSync(process.execPath, ['--input-type=module', '-e',
      `const m = await import(${JSON.stringify(new URL('../src/model-aliases.js', import.meta.url).href)}); process.stdout.write('RESULT' + JSON.stringify(m.getModelAliases()));`,
    ], { env: { ...process.env, DATA_DIR: config.dataDir, WINDSURFAPI_SKIP_DOTENV: '1' }, encoding: 'utf8' });
    assert.deepEqual(JSON.parse(out.split('RESULT')[1]), { aliases: [{ name: 'bitsflow-coder', target: 'swe-1-7' }], only: true });
  });
});
