import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const COPIES = ['scripts/lib/groq-models.mjs', 'api/_groq.js', 'server/_shared/groq.ts'];
// Retired by Groq; requests to these return 404.
const RETIRED = /llama-3\.1-8b-instant|llama-3\.[13]-70b-versatile/;

describe('Groq models', () => {
  it('no code path uses a retired model', () => {
    const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'api', 'server', 'scripts'], { cwd: root, encoding: 'utf8' })
      .split('\n').filter((f) => /\.(js|ts|mjs|cjs)$/.test(f));
    assert.ok(files.length > 100, 'file listing looks wrong');
    assert.deepEqual(files.filter((f) => RETIRED.test(readFileSync(resolve(root, f), 'utf8'))), []);
  });

  it('the three runtime copies agree', async () => {
    const mods = await Promise.all(COPIES.map((f) => import(resolve(root, f))));
    for (const m of mods.slice(1)) {
      assert.equal(m.GROQ_MODEL, mods[0].GROQ_MODEL);
      assert.equal(m.GROQ_FAST_MODEL, mods[0].GROQ_FAST_MODEL);
      assert.deepEqual(m.modelParams('openai/gpt-oss-20b', 50), mods[0].modelParams('openai/gpt-oss-20b', 50));
      assert.deepEqual(m.modelParams('other', 50), mods[0].modelParams('other', 50));
    }
  });

  it('gives gpt-oss room to reason and leaves other models alone', async () => {
    const { modelParams } = await import(resolve(root, COPIES[0]));
    const p = modelParams('openai/gpt-oss-20b', 50);
    assert.ok(p.max_tokens >= 500);
    assert.equal(p.reasoning_effort, 'low');
    assert.deepEqual(modelParams('qwen/x', 50), { model: 'qwen/x', max_tokens: 50 });
  });
});
