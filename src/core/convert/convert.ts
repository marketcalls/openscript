/**
 * Converting a script with a model's help: the importer first, the model for
 * what it left, and the compiler as the judge of every answer.
 *
 * The importer translates what it can translate faithfully and keeps the rest
 * as comments with a finding each. A model can often write those statements,
 * and can as often write something that does not compile or that calls a
 * function the language does not have. So the model is never trusted: each
 * answer is compiled, and an answer that does not compile, or that leaves an
 * importer comment in place, goes back to the model with the compiler's own
 * diagnostics until it does or the rounds run out.
 *
 * Nothing here calls a model. This module builds the request and reads the
 * answer; the host sends the one and passes back the other. That keeps the core
 * free of any network, package or credential, and it is why the conversation is
 * a value: a host whose requests are short can hold it between two of them, or
 * hand each round to a worker, and resume where it left off.
 */
import { isError } from '../diagnostics/index.js';
import type { Diagnostic } from '../diagnostics/index.js';
import { compiledDiagnostics, importScript } from '../importer/index.js';
import { renderDiagnostics } from '../render/index.js';
import { sourceFile } from '../source/index.js';
import { systemText } from './reference.js';

/** One turn of a conversation, in the shape every chat interface takes. */
export interface ModelMessage {
  readonly role: 'user' | 'assistant';
  readonly content: string;
}

/** What to send to the model: a system text and the conversation so far. */
export interface ModelRequest {
  readonly system: string;
  readonly messages: readonly ModelMessage[];
}

/** A host's model: a request in, the model's text out. */
export type Model = (request: ModelRequest) => Promise<string>;

export interface ConversionOptions {
  /** What the imported text is called, for the first line of a rendered finding. */
  readonly name?: string;
  /** How many answers a model may give in all, the first included. Two or more is useful; the default is 3. */
  readonly rounds?: number;
  /**
   * Documentation of the source dialect as it stands now, for what a model may
   * not know: a built-in, an argument or a form added since it was trained.
   * Given to the model as reference in the system text. A conversion's
   * `unmapped` names the built-ins worth looking up for it.
   */
  readonly sourceReference?: string;
}

/**
 * Where a conversion stands.
 *
 * - `translated`: the importer translated every statement, so no model was asked.
 * - `refused`: the importer refused the script whole, and its finding says why.
 * - `ask`: the model has to be asked; `request` is what to send.
 * - `accepted`: the last answer compiles and leaves no importer comment.
 * - `exhausted`: the rounds ran out; `source` is the last answer, and
 *   `diagnostics` say what is still wrong with it.
 */
export type ConversionStatus = 'translated' | 'refused' | 'ask' | 'accepted' | 'exhausted';

/** A conversion, as plain data, so that a host may keep it between two requests. */
export interface Conversion {
  readonly status: ConversionStatus;
  /** The OpenScript text: the importer's draft, then the latest answer. Empty when refused. */
  readonly source: string;
  /** The importer's findings, positioned in the original text. */
  readonly findings: readonly Diagnostic[];
  /** The compiler's diagnostics on `source`, errors and warnings, positioned in `source`. */
  readonly diagnostics: readonly Diagnostic[];
  /** Lines of `source` kept as comments: the importer's, or the model's own `// not converted:`. */
  readonly unconverted: readonly number[];
  /**
   * The source's built-ins the importer has no row for, as the source writes
   * them, in the order the script first uses them. These are what a model has
   * to know to finish the draft, so they are what a host looks up for
   * `sourceReference`; a name here that is new to the source dialect is the
   * likeliest one for a model to get wrong.
   */
  readonly unmapped: readonly string[];
  /** How many answers the model has given. */
  readonly answers: number;
  /** How many it may give in all. */
  readonly rounds: number;
  /** What to send next. Present exactly when `status` is `ask`. */
  readonly request?: ModelRequest;
}

const DEFAULT_ROUNDS = 3;

/** A line the importer kept as a comment. Its own marker, so it is read and not guessed at. */
const IMPORTER_MARK = /^\s*\/\/ not translated \(OS9\d{3}\):/;
/** A line the model kept as a comment, as the instructions ask it to write one. */
const MODEL_MARK = /^\s*\/\/ not converted:/;

/** The one-based numbers of the lines that carry either marker. */
function unconvertedLines(text: string, mark: (line: string) => boolean): readonly number[] {
  const found: number[] = [];
  text.split('\n').forEach((line, index) => {
    if (mark(line)) found.push(index + 1);
  });
  return found;
}

const eitherMark = (line: string): boolean => IMPORTER_MARK.test(line) || MODEL_MARK.test(line);

/**
 * The OpenScript text in a model's answer.
 *
 * The longest fenced block, because an answer that shows a fragment before the
 * whole file holds both; the whole answer where there is no fence, because a
 * model asked for a file sometimes answers with only the file. Always ending in
 * one newline, as the compiler's canonical layout does.
 */
export function answerSource(answer: string): string {
  const fence = /```[^\n]*\n([\s\S]*?)```/g;
  let best: string | undefined;
  for (let found = fence.exec(answer); found !== null; found = fence.exec(answer)) {
    const body = found[1] ?? '';
    if (best === undefined || body.length > best.length) best = body;
  }
  const text = (best ?? answer).replace(/\r\n/g, '\n').replace(/^\n+/, '').replace(/\s+$/, '');
  return `${text}\n`;
}

function block(language: string, text: string): string {
  return `\`\`\`${language}\n${text.replace(/\s+$/, '')}\n\`\`\``;
}

/** The names OS9003 reports, once each, in reading order. */
function unmappedOf(findings: readonly Diagnostic[]): readonly string[] {
  const names: string[] = [];
  for (const one of findings) {
    const name = one.code === 'OS9003' ? one.values.name : undefined;
    if (typeof name === 'string' && !names.includes(name)) names.push(name);
  }
  return names;
}

function firstMessage(name: string, text: string, draft: string, findings: readonly Diagnostic[]): string {
  const unmapped = unmappedOf(findings);
  return [
    '## The original script',
    block('text', text),
    '## The importer\'s draft',
    block('', draft),
    '## The importer\'s findings',
    'Positioned in the original script. Errors are statements kept as comments in the draft; warnings are translations whose meaning differs in the way stated.',
    block('text', renderDiagnostics(sourceFile(name, text), findings)),
    ...(unmapped.length === 0
      ? []
      : [
          '## Built-ins the importer has no row for',
          `${unmapped.map((one) => `\`${one}\``).join(', ')}. Before you translate a statement holding one, be sure what it computes, from the host's reference if there is one; rule 5 says what to do if you are not.`,
        ]),
  ].join('\n\n');
}

function repairMessage(candidate: string, diagnostics: readonly Diagnostic[], kept: readonly number[]): string {
  const lines = candidate.split('\n');
  const parts: string[] = ['Your answer is not finished yet.'];
  if (diagnostics.some(isError)) {
    parts.push(
      'The compiler refuses it. Its diagnostics, positioned in your answer, are below; warnings are included because some of them are a change of meaning.',
      block('text', renderDiagnostics(sourceFile('answer.oscript', candidate), diagnostics)),
    );
  }
  if (kept.length > 0) {
    parts.push(
      'These lines of your answer still carry the importer\'s `// not translated` marker. Translate each, or keep it as a `// not converted:` comment with the reason.',
      block('text', kept.map((line) => lines[line - 1] ?? '').join('\n')),
    );
  }
  parts.push('Answer with the whole corrected file in one fenced code block.');
  return parts.join('\n\n');
}

function settled(status: ConversionStatus, source: string, findings: readonly Diagnostic[], answers: number, rounds: number): Conversion {
  return {
    status,
    source,
    findings,
    diagnostics: source === '' ? [] : compiledDiagnostics(source, 'answer.oscript'),
    unconverted: unconvertedLines(source, eitherMark),
    unmapped: unmappedOf(findings),
    answers,
    rounds,
  };
}

/**
 * Starts a conversion: the importer runs, and either it is the whole answer or
 * the model is asked to finish its draft.
 *
 * The model is asked only where the importer kept a statement as a comment.
 * A script it refused whole, a version it does not read or a library, is not
 * handed to a model either: the refusal is about what the script is, and a
 * model would only guess at a version whose rules the importer does not model.
 */
export function startConversion(text: string, options: ConversionOptions = {}): Conversion {
  const name = options.name ?? 'imported';
  const rounds = Math.max(1, Math.floor(options.rounds ?? DEFAULT_ROUNDS));
  const draft = importScript(text, { name });
  if (draft.source === '') return settled('refused', '', draft.findings, 0, rounds);
  if (!draft.findings.some(isError)) return settled('translated', draft.source, draft.findings, 0, rounds);
  return {
    ...settled('ask', draft.source, draft.findings, 0, rounds),
    request: { system: systemText(options.sourceReference), messages: [{ role: 'user', content: firstMessage(name, text, draft.source, draft.findings) }] },
  };
}

/**
 * Takes the model's answer to the conversion's request and judges it.
 *
 * Accepted when it compiles with no error and no line still carries the
 * importer's marker. Otherwise asked again with the reasons, while rounds
 * remain, and exhausted when they do not. Warnings do not hold an answer back,
 * because some are the language describing a translation that is right; they
 * are in `diagnostics` for the reader, beside the importer's findings.
 */
export function continueConversion(conversion: Conversion, answer: string): Conversion {
  if (conversion.status !== 'ask' || conversion.request === undefined) return conversion;
  const candidate = answerSource(answer);
  const answers = conversion.answers + 1;
  const diagnostics = compiledDiagnostics(candidate, 'answer.oscript');
  const kept = unconvertedLines(candidate, (line) => IMPORTER_MARK.test(line));
  if (!diagnostics.some(isError) && kept.length === 0) {
    return settled('accepted', candidate, conversion.findings, answers, conversion.rounds);
  }
  if (answers >= conversion.rounds) {
    return settled('exhausted', candidate, conversion.findings, answers, conversion.rounds);
  }
  const messages: readonly ModelMessage[] = [
    ...conversion.request.messages,
    { role: 'assistant', content: answer },
    { role: 'user', content: repairMessage(candidate, diagnostics, kept) },
  ];
  return {
    ...settled('ask', candidate, conversion.findings, answers, conversion.rounds),
    request: { system: conversion.request.system, messages },
  };
}

/** The whole loop, for a host that can wait for it: ask, judge, ask again, until settled. */
export async function convertWithModel(text: string, model: Model, options: ConversionOptions = {}): Promise<Conversion> {
  let conversion = startConversion(text, options);
  while (conversion.status === 'ask' && conversion.request !== undefined) {
    conversion = continueConversion(conversion, await model(conversion.request));
  }
  return conversion;
}
