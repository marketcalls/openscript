/**
 * Conversion with a model: a script in the source dialect in, OpenScript out,
 * with the importer translating what it can, a model asked for the rest, and
 * the compiler judging every answer (`docs/writing/converting-with-a-model.md`).
 *
 * Nothing behind this door calls a model. The host does, with whatever model it
 * has, and passes the answer back: `startConversion` and `continueConversion`
 * for a host that holds the conversation between requests, `convertWithModel`
 * for one that can await the whole loop.
 *
 * `systemText` is behind this door for the tests and for a tool that wants to
 * show a reader what the model is told; the package surface is the three
 * functions, `answerSource` and the types.
 */
export { answerSource, continueConversion, convertWithModel, startConversion } from './convert.js';
export type { Conversion, ConversionOptions, ConversionStatus, Model, ModelMessage, ModelRequest } from './convert.js';
export { libraryListing, systemText } from './reference.js';
