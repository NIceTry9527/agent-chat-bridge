// Runs in a disposable test directory, without using any installed agent.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { withFixture } from '../tests/helpers/fixture.mjs';

await withFixture(async ({ cfg, load, run }) => {
  const { writeExternal } = await load('external-write');
  const { identity } = await load('sources');
  const created = Date.now() - 60000;
  const demo = {
    title: 'Book club',
    created,
    turns: [
      {
        text: 'Name a shelf for short stories.',
        answer: ['Quick reads'],
        time: created,
        last: created,
      },
    ],
  };
  const id = randomUUID();
  const { file } = await writeExternal('pi', demo, { home: cfg.userHome, cwd: cfg.cwd, id });
  fs.utimesSync(file, new Date(created), new Date(created));
  const [entry] = run('catalog', 'pi', 'gemini').items;
  assert.equal(entry.key, identity('pi', id));
  const copy = run('select', 'pi', entry.key, 'gemini');
  assert.equal(copy.verified, 1);
  const back = run('select', 'gemini', identity('gemini', copy.results[0].id), 'pi');
  assert.equal(back.verified, 1);
  console.log('Pi -> Gemini CLI -> Pi. Both copies verified in a temporary workspace.');
});
