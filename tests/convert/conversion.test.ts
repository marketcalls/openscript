import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  answerSource,
  continueConversion,
  convertWithModel,
  isError,
  libraryEntries,
  libraryNames,
  startConversion,
} from '../../src/core/index.js';
import type { Conversion, ModelRequest } from '../../src/core/index.js';
import { systemText } from '../../src/core/convert/index.js';
import { compiledDiagnostics } from '../../src/core/importer/index.js';

/**
 * Conversion with a model, held to what the page promises: the model is asked
 * only for what the importer kept as a comment, and no answer is accepted that
 * the compiler refuses or that leaves an importer comment in place.
 *
 * The model here is a script of answers, because what is under test is the
 * judging and not any model's skill. A test that called a real model would be
 * a test of that model on that day.
 */

const v6 = (...lines: readonly string[]): string => ['//@version=6', ...lines, ''].join('\n');

/** A source script the importer translates except for one built-in it has no row for. */
const PARTIAL = v6(
  'indicator("Rank", overlay = false)',
  'len = input.int(50, "Length", minval = 2)',
  'rank = ta.percentrank(close, len)',
  'plot(rank, "Rank")',
);

/** What a model that did the job would answer for PARTIAL, around a fence and a note. */
const FINISHED = [
  'Here is the file.',
  '',
  '```openscript',
  'version 1',
  '',
  'study("Rank", overlay = false)',
  'len = input(50, "Length", min = 2)',
  'rank = percentRank(close, len)',
  'plot(rank, "Rank")',
  '```',
  '',
  'percentRank follows OpenScript\'s warmup.',
].join('\n');

/** A model that answers from a list, and records every request it was sent. */
function scripted(answers: readonly string[]): { model: (request: ModelRequest) => Promise<string>; sent: ModelRequest[] } {
  const sent: ModelRequest[] = [];
  return {
    sent,
    model: (request) => {
      sent.push(request);
      const answer = answers[sent.length - 1];
      if (answer === undefined) throw new Error(`the model was asked ${sent.length} times, more than the test scripted`);
      return Promise.resolve(answer);
    },
  };
}

const codes = (conversion: Conversion): readonly string[] => conversion.diagnostics.map((one) => one.code);

// A conversion that asked a model for a script the importer had finished would
// spend a model call to put the importer's faithful output at risk.
test('a script the importer translates whole is never sent to the model', async () => {
  const text = v6('indicator("Avg")', 'plot(ta.sma(close, 20), "Avg")');
  const { model, sent } = scripted([]);
  const done = await convertWithModel(text, model);
  assert.equal(done.status, 'translated');
  assert.equal(sent.length, 0);
  assert.equal(done.request, undefined);
  assert.deepEqual(done.findings.filter(isError), []);
  assert.match(done.source, /^plot\(sma\(close, 20\), "Avg"\)$/m);
});

// The importer's refusal is about what the script is. A model handed it would
// guess at a version whose rules nothing here models.
test('a script the importer refuses whole is refused, with its finding, and never sent', async () => {
  const { model, sent } = scripted([]);
  const done = await convertWithModel('indicator("No version")\nplot(close)\n', model);
  assert.equal(done.status, 'refused');
  assert.equal(done.source, '');
  assert.deepEqual(done.findings.map((one) => one.code), ['OS9001']);
  assert.equal(sent.length, 0);
});

test('the first request carries the original, the importer\'s draft and its findings by code', () => {
  const started = startConversion(PARTIAL, { name: 'rank.txt' });
  assert.equal(started.status, 'ask');
  const content = started.request?.messages[0]?.content ?? '';
  assert.equal(started.request?.messages.length, 1);
  assert.ok(content.includes('rank = ta.percentrank(close, len)'), 'the original is not in the request');
  assert.ok(content.includes(started.source.trimEnd()), 'the draft is not in the request');
  assert.ok(content.includes('OS9003'), 'the finding that kept the statement out is not in the request');
  // The draft's comment lines are counted, so a host can show what is still to do.
  assert.deepEqual(
    started.unconverted.map((line) => started.source.split('\n')[line - 1]?.slice(0, 26)),
    ['// not translated (OS9003)', '// not translated (OS9005)'],
  );
});

// The listing is the compiler's library read at the moment, so a planned name,
// which the compiler refuses with OS2020, must not be offered as one to call.
test('the system text lists the library the compiler accepts, and no planned name', () => {
  const system = systemText();
  const lines = new Set(system.split('\n'));
  const planned: string[] = [];
  let offered = 0;
  for (const name of libraryNames()) {
    for (const entry of libraryEntries(name)) {
      const opening = entry.callable ? `- ${name}(` : `- ${name}: `;
      const present = [...lines].some((line) => line.startsWith(opening));
      if (entry.planned) planned.push(name);
      else {
        assert.ok(present, `${name} is in the library and not in the system text`);
        offered++;
      }
    }
  }
  assert.ok(offered > 100, `only ${offered} library entries were offered`);
  for (const name of planned) {
    const accepted = libraryEntries(name).some((entry) => !entry.planned);
    if (!accepted) assert.ok(![...lines].some((line) => line.startsWith(`- ${name}(`) || line.startsWith(`- ${name}: `)), `${name} is planned and offered`);
  }
});

// The brief is generated from the specification. If the generator stopped
// reading section 17, a model would be converting without the one list that
// says where the two languages part.
test('the system text carries language.md sections 2 and 17 as the specification prints them', () => {
  const spec = readFileSync(new URL('../../../spec/language.md', import.meta.url), 'utf8');
  const start = spec.indexOf('\n## 17. ');
  const end = spec.indexOf('\n## 18. ');
  assert.ok(start > 0 && end > start, 'language.md has no section 17 to compare with');
  const items = spec.slice(start, end).split('\n').filter((line) => /^\d+\. /.test(line));
  assert.ok(items.length > 10);
  const system = systemText();
  for (const item of items) assert.ok(system.includes(item), `section 17 item missing from the brief: ${item}`);
  assert.ok(system.includes('study("Range breakout", overlay = true, precision = 2)'), 'section 2\'s program is missing');
});

test('an answer that compiles and leaves no importer comment is accepted on the first round', async () => {
  const { model, sent } = scripted([FINISHED]);
  const done = await convertWithModel(PARTIAL, model);
  assert.equal(done.status, 'accepted');
  assert.equal(sent.length, 1);
  assert.equal(done.answers, 1);
  assert.deepEqual(done.diagnostics.filter(isError), []);
  assert.deepEqual(done.unconverted, []);
  assert.match(done.source, /^rank = percentRank\(close, len\)$/m);
  assert.ok(!done.source.includes('Here is the file'), 'the note outside the fence was taken as source');
  // The importer's findings stay with the result, because they are still the
  // record of what was translated with a stated difference.
  assert.ok(done.findings.some((one) => one.code === 'OS9003'));
});

// The wrong implementation this catches: accepting any answer the model gives.
test('an answer the compiler refuses goes back with the compiler\'s code, and the repaired answer is accepted', async () => {
  const wrong = FINISHED.replace('percentRank(close, len)', 'percentRanked(close, len)');
  const raised = compiledDiagnostics(answerSource(wrong)).filter(isError).map((one) => one.code);
  assert.ok(raised.length > 0, 'the scripted wrong answer compiles, so it tests nothing');
  const { model, sent } = scripted([wrong, FINISHED]);
  const done = await convertWithModel(PARTIAL, model);
  assert.equal(done.status, 'accepted');
  assert.equal(done.answers, 2);
  const second = sent[1];
  assert.equal(second?.messages.length, 3);
  assert.equal(second?.messages[1]?.role, 'assistant');
  assert.equal(second?.messages[1]?.content, wrong);
  for (const code of raised) assert.ok(second?.messages[2]?.content.includes(code), `the repair request does not carry ${code}`);
  assert.equal(second?.system, sent[0]?.system);
});

// An answer that returns the draft unchanged compiles, because the draft does.
// Accepting it would report success with the work not done.
test('an answer that keeps an importer comment is not accepted, and the request quotes its lines', () => {
  const started = startConversion(PARTIAL);
  const next = continueConversion(started, `\`\`\`\n${started.source}\`\`\``);
  assert.equal(next.status, 'ask');
  assert.deepEqual(next.diagnostics.filter(isError), []);
  const repair = next.request?.messages[2]?.content ?? '';
  for (const line of started.unconverted) {
    const kept = started.source.split('\n')[line - 1] ?? '';
    assert.ok(kept !== '' && repair.includes(kept), `line ${line} is not quoted`);
  }
  assert.ok(repair.includes('// not translated'));
});

test('a statement the model keeps as its own comment, with a reason, is accepted and counted', () => {
  const kept = FINISHED.replace('rank = percentRank(close, len)\nplot(rank, "Rank")', '// not converted: no rank with the same ties\n// not converted: rank = ta.percentrank(close, len)\nplot(close, "Rank")');
  const done = continueConversion(startConversion(PARTIAL), kept);
  assert.equal(done.status, 'accepted');
  assert.deepEqual(done.unconverted, [5, 6]);
});

test('the rounds run out: the last answer is returned with the diagnostics that refuse it', async () => {
  const garbage = '```\nversion 1\nstudy("Rank"\n```';
  const { model, sent } = scripted([garbage, garbage]);
  const done = await convertWithModel(PARTIAL, model, { rounds: 2 });
  assert.equal(done.status, 'exhausted');
  assert.equal(sent.length, 2);
  assert.equal(done.answers, 2);
  assert.equal(done.request, undefined);
  assert.equal(done.source, answerSource(garbage));
  assert.ok(done.diagnostics.some(isError), `exhausted with no error to show: ${codes(done).join(', ')}`);
});

// A host that keeps the conversation between requests passes back whatever it
// holds; a settled conversion is not reopened by a stray answer.
test('a settled conversion ignores a further answer', () => {
  const done = continueConversion(startConversion(PARTIAL), FINISHED);
  assert.equal(done.status, 'accepted');
  assert.equal(continueConversion(done, '```\nnot a program\n```'), done);
});

test('a conversion survives being written as JSON and read back between two requests', () => {
  const started = JSON.parse(JSON.stringify(startConversion(PARTIAL))) as Conversion;
  assert.equal(continueConversion(started, FINISHED).status, 'accepted');
});

test('the source of an answer is its longest fenced block, or the whole answer when it has none', () => {
  assert.equal(answerSource('a fragment:\n```\nx = 1\n```\nthe file:\n```openscript\nversion 1\n\nx = 1\n```\n'), 'version 1\n\nx = 1\n');
  assert.equal(answerSource('\nversion 1\r\nx = 1\r\n\r\n'), 'version 1\nx = 1\n');
});

// A statement form added to the grammar has to reach the model on the next
// build, or a model would be converting into the language of an older release.
test('the system text carries language.md section 19, the grammar, and names the release it describes', () => {
  const spec = readFileSync(new URL('../../../spec/language.md', import.meta.url), 'utf8');
  const start = spec.indexOf('\n## 19. ');
  assert.ok(start > 0, 'language.md has no section 19 to compare with');
  const next = spec.indexOf('\n## ', start + 1);
  const end = next < 0 ? spec.length : next;
  const productions = spec.slice(start, end).split('\n').filter((line) => /^[a-zA-Z]+\s+= /.test(line));
  assert.ok(productions.length > 10, `only ${productions.length} productions read from section 19`);
  const system = systemText();
  for (const line of productions) assert.ok(system.includes(line), `grammar production missing from the brief: ${line}`);
  const { version } = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string };
  assert.ok(system.includes(`OpenScript package ${version}.`), 'the system text does not name the release it describes');
});

// The source dialect changes outside this repository. A host's reference text
// is the only way a model learns about a built-in added after it was trained.
test('a host\'s source reference is in the system text of every round, and absent when none is given', async () => {
  const reference = 'ta.newthing(source, length): placeholder documentation for a built-in added recently.';
  assert.ok(!systemText().includes('supplied by the host'), 'a reference section is printed with no reference');
  const started = startConversion(PARTIAL, { sourceReference: reference });
  assert.ok(started.request?.system.includes(reference), 'the reference is not in the first request');
  const wrong = FINISHED.replace('percentRank(close, len)', 'percentRanked(close, len)');
  const { model, sent } = scripted([wrong, FINISHED]);
  await convertWithModel(PARTIAL, model, { sourceReference: reference });
  assert.equal(sent.length, 2);
  for (const request of sent) assert.ok(request.system.includes(reference), 'a repair round lost the reference');
});

// What a host looks up for the reference: the built-ins the importer has no row
// for. The wrong implementation this catches is reading the names out of the
// message text, which is allowed to change, or listing one per finding.
test('unmapped names each built-in the importer has no row for, once, in the order the script uses them', () => {
  const text = v6(
    'indicator("Two")',
    'a = ta.percentrank(close, 10)',
    'b = ta.cog(close, 10)',
    'c = ta.percentrank(open, 10)',
    'plot(a + b + c, "Sum")',
  );
  const started = startConversion(text);
  assert.deepEqual(started.unmapped, ['ta.percentrank', 'ta.cog']);
  const content = started.request?.messages[0]?.content ?? '';
  assert.ok(content.includes('`ta.percentrank`, `ta.cog`'), 'the first message does not list the unmapped built-ins');
  assert.deepEqual(startConversion(v6('indicator("Avg")', 'plot(ta.sma(close, 20), "Avg")')).unmapped, []);
});
