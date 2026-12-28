/**
 * Operator-defined model names ("bitsflow-coder" → "swe-2").
 *
 * A request keeps the operator's name from end to end, so replies, headers and
 * logs show it; the model resolvers (models.js, devin-connect-models.js) call
 * expandModelAlias() where a real model has to be found.
 *
 * With `only` on, clients can see and use these names and nothing else.
 * Persisted to model-aliases.json. Validation against the catalog lives in the
 * dashboard route: this module must stay importable from models.js.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config, log } from './config.js';
import { cacheClear } from './cache.js';
import { writeJsonAtomic } from './fs-atomic.js';

const ALIAS_FILE = join(config.dataDir, 'model-aliases.json');
const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const MAX_ALIASES = 200;

/** A client's reasoning effort is appended to the model name, as for real models. */
export const EFFORT_SUFFIXES = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
const EFFORT = new RegExp(`^(.+)-(${EFFORT_SUFFIXES.join('|')})$`);

/** @type {Map<string, {name: string, target: string}>} keyed by lower-case name */
let _aliases = new Map();
let _only = false;
let _writer = writeJsonAtomic;

export const isValidAliasName = name => typeof name === 'string' && NAME.test(name);

function parseSnapshot(raw) {
  const aliases = new Map();
  for (const row of Array.isArray(raw?.aliases) ? raw.aliases : []) {
    const target = typeof row?.target === 'string' ? row.target.trim() : '';
    if (isValidAliasName(row?.name) && target) aliases.set(row.name.toLowerCase(), { name: row.name, target });
  }
  return { aliases, only: raw?.only === true };
}

try {
  if (existsSync(ALIAS_FILE)) {
    ({ aliases: _aliases, only: _only } = parseSnapshot(JSON.parse(readFileSync(ALIAS_FILE, 'utf-8'))));
  }
} catch (e) {
  log.error('Failed to load model-aliases.json:', e.message);
}

export function __setModelAliasWriterForTests(writer) { _writer = writer || writeJsonAtomic; }

function find(name) {
  if (!_aliases.size || typeof name !== 'string') return null;
  const key = name.trim().toLowerCase();
  const exact = _aliases.get(key);
  if (exact) return { ...exact, effort: '' };
  const m = EFFORT.exec(key);
  const base = m && _aliases.get(m[1]);
  return base ? { ...base, effort: `-${m[2]}` } : null;
}

/** The real model behind an operator name; any other value comes back unchanged. */
export function expandModelAlias(name) {
  const hit = find(name);
  return hit ? hit.target + hit.effort : name;
}

export const isModelAlias = name => find(name) !== null;

/** True when clients may only see and use operator names. */
export const onlyModelAliases = () => _only;

export function getModelAliases() {
  return { aliases: [..._aliases.values()].map(a => ({ ...a })), only: _only };
}

function commit(aliases, only) {
  try {
    _writer(ALIAS_FILE, { aliases: [...aliases.values()], only });
  } catch (e) {
    log.error('Failed to save model-aliases.json:', e.message);
    // After the rename the new file is what a restart would load, so follow it.
    if (!e?.renamePublished) return { ok: false, error: 'ERR_ALIAS_SAVE_FAILED' };
  }
  _aliases = aliases;
  _only = only;
  // Cached replies may carry the old name or come from the old model.
  cacheClear();
  return { ok: true };
}

/** Add a name, or point an existing one at another model. */
export function setModelAlias(name, target) {
  if (!isValidAliasName(name)) return { ok: false, error: 'ERR_ALIAS_NAME_INVALID' };
  const key = name.toLowerCase();
  if (!_aliases.has(key) && _aliases.size >= MAX_ALIASES) return { ok: false, error: 'ERR_ALIAS_LIMIT' };
  return commit(new Map(_aliases).set(key, { name, target }), _only);
}

/** @param {boolean} [endOnly] also turn the hiding switch off if this is the last name */
export function removeModelAlias(name, endOnly = false) {
  const next = new Map(_aliases);
  if (!next.delete(String(name ?? '').toLowerCase())) return { ok: false, error: 'ERR_ALIAS_NOT_FOUND' };
  // Dropping the last name would either lock every client out or silently show
  // the real names again. Both must be the operator's explicit choice.
  const last = _only && next.size === 0;
  if (last && !endOnly) return { ok: false, error: 'ERR_ALIAS_ONLY_NEEDS_NAME' };
  return commit(next, _only && !last);
}

export function setOnlyModelAliases(only) {
  if (only === true && _aliases.size === 0) return { ok: false, error: 'ERR_ALIAS_ONLY_NEEDS_NAME' };
  return commit(new Map(_aliases), only === true);
}

const MODEL_FAMILY = /\b(?:claude|gpt|gemini|glm|swe|kimi|grok|deepseek|qwen|minimax|nemotron)[-.\w]*\d|\bo[134](?:-\w+)?\b/i;

function namesRealModel(text) {
  if (MODEL_FAMILY.test(text)) return true;
  const lower = text.toLowerCase();
  return [..._aliases.values()].some(a => lower.includes(a.target.toLowerCase()));
}

/**
 * Error text for the client. While real names are hidden, a message that
 * mentions one (the model behind the name, or a suggested replacement) is
 * replaced; the error's type, code and retry hints stay as they were.
 */
export function publicErrorMessage(message) {
  if (!_only || typeof message !== 'string' || !namesRealModel(message)) return message;
  return 'The requested model is currently unavailable. Try again later, or call GET /v1/models for the available models.';
}

/** The same rule for a whole non-stream result, including fields that name models. */
export function hideRealModelNames(result) {
  if (!_only || !result?.body || typeof result.body !== 'object') return result;
  const { error, usage } = result.body;
  if (error && typeof error === 'object') {
    error.message = publicErrorMessage(error.message);
    delete error.fallback_model;
    delete error.remediation;
    delete error.available_in_pool;
  }
  if (usage?.cascade_breakdown) delete usage.cascade_breakdown.served_model;
  return result;
}

/** 404 for a client that asks for a name it may not use, else null. */
export function rejectHiddenModel(name) {
  if (!_only || isModelAlias(name)) return null;
  const shown = typeof name === 'string' ? name.slice(0, 100) : '';
  return {
    status: 404,
    body: {
      error: {
        message: shown
          ? `The model \`${shown}\` does not exist. Call GET /v1/models for the available models.`
          : 'model is required. Call GET /v1/models for the available models.',
        type: 'invalid_request_error',
        param: 'model',
        code: 'model_not_found',
      },
    },
  };
}
