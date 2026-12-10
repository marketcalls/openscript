# Converting a script with a model

By the end of this page you will be able to convert a whole script written in
the source dialect into OpenScript with the help of a language model, know
exactly what the model was asked to do and what it was told, and know what an
accepted conversion proves and what it does not.

The source dialect is the one [importing-a-script.md](./importing-a-script.md)
reads: the chart scripting language whose scripts open with a version
annotation comment, `//@version=5` or `//@version=6`. Read that page first.
Everything here starts from what the importer hands back.

---

## 1. Why a model, and why not only a model

The importer translates a statement only when it can keep its meaning, and
keeps every other statement as a comment with a finding that says why. On a
real script that is usually most of the file translated and a few statements
left for a person: a built-in it has no row for, a tuple, an `if` used as a
value.

A model can often write those statements. It can as often write a call the
language does not have, an argument in the wrong place, or a plausible line
that means something else. So the conversion is built the other way round from
asking a model to translate a script:

1. **The importer runs first.** Everything it translates stays as it wrote it.
   A script it translates whole is never sent to a model at all, and neither is
   a script it refuses whole, since that refusal is about what the script is.
2. **The model is asked only for what is left**, with the original, the draft
   and every finding in front of it.
3. **The compiler judges every answer.** An answer it refuses, or one that
   still holds a line the importer kept as a comment, goes back to the model
   with the compiler's own diagnostics, each with its code, message and fix,
   until it is accepted or the rounds run out.

## 2. Running it

The package calls no model. It has no network, no dependency and no
credential, and it stays that way: you pass a function that sends a request to
whatever model your platform uses and returns the text that came back.

```ts
import { convertWithModel, renderDiagnostics, sourceFile } from "openalgo-script";

const result = await convertWithModel(
  text,
  async ({ system, messages }) => {
    // Send `system` and `messages` to your model and return its reply text.
    return await yourModel.reply(system, messages);
  },
  { name: "breakout.txt", rounds: 3 },
);

if (result.status === "accepted" || result.status === "translated") {
  save(result.source);
}
console.log(renderDiagnostics(sourceFile("breakout.txt", text), result.findings));
console.log(renderDiagnostics(sourceFile("answer.oscript", result.source), result.diagnostics));
```

A request is a system text and a list of messages, each with a role of `user`
or `assistant` and a content string: the shape every chat interface takes. The
model is asked for the whole file in one fenced block, and the longest fenced
block of its reply is read as the answer. `rounds` is how many answers it may
give in all, the first included, and is 3 when left out.

### What comes back

| Status | Meaning | `source` |
|---|---|---|
| `translated` | The importer translated every statement, so no model was asked | The importer's output |
| `refused` | The importer refused the script whole; `findings` says why | Empty |
| `accepted` | The last answer compiles and keeps no importer comment | The answer |
| `exhausted` | The rounds ran out; `diagnostics` says what is still wrong | The last answer |

Beside the status: `findings` are the importer's, positioned in the original
text; `diagnostics` are the compiler's on `source`, warnings included,
positioned in `source`; `unconverted` lists the lines of `source` still kept as
comments; `unmapped` names the source's built-ins the importer has no row for,
which section 6 is about; and `answers` counts the replies the model gave.

## 3. One round at a time

A model can take longer to answer than a host is willing to hold a request
open, and a conversion of several rounds takes several times as long. So the
loop is also offered as two steps, and the conversation between them is plain
data that survives being written as JSON:

```ts
import { continueConversion, startConversion } from "openalgo-script";

let conversion = startConversion(text, { name: "breakout.txt" });
// While conversion.status is "ask": send conversion.request, then
conversion = continueConversion(conversion, reply);
```

A host can store the conversation between two requests, or hand each round to
a background job and report progress over whatever channel it already has open.
`continueConversion` on a conversion that is no longer asking returns it
unchanged, so a reply that arrives late cannot reopen it.

## 4. What the model is told

The system text has these parts, and none of them is a second copy of anything:

- **The task and its rules.** Keep every line the importer translated, since
  its spellings are deliberate. Replace each `// not translated (OS9...):`
  comment with OpenScript that means what the original meant. Where a
  difference cannot be avoided, write a comment starting `// differs:` above
  the translation saying what differs. Where nothing keeps the meaning, keep
  the original lines as comments starting `// not converted:` with the reason,
  rather than inventing a call. And a built-in, argument or form of the source
  dialect it does not know is kept the same way, never guessed from its name.
- **The release it describes**, by package version, with the statement that
  where the text and the model's memory of OpenScript disagree, the text wins.
- **A complete program, the grammar and the list of differences**, generated
  on every build from sections 2, 19 and 17 of
  [../../spec/language.md](../../spec/language.md), so the model is taught the
  specification as it stands.
- **The importer's table**, the same rows section 3 of
  [importing-a-script.md](./importing-a-script.md) prints.
- **Every name the library holds in this release**, read from the compiler
  when the request is built: one line per overload with its parameters, their
  defaults, its result, whether it is for a strategy or the top level only, and
  the specification's one line on what it is for. A planned name is left out,
  since calling one is OS2020.
- **Your reference for the source dialect**, when you pass one, in a section of
  its own marked as reference and as newer than the model's memory. Section 6
  says why you would.

The first message holds the original script, the importer's draft, and the
importer's findings rendered the way a reader sees them. **The original script
goes to whichever model you choose**, so that choice is a decision about who may
read your users' scripts, and it is yours to make.

## 5. What an accepted conversion proves

**It compiles, and no statement the importer refused was left unattended.**
That is all a compiler can say. It does not say the conversion means what the
original meant, because nothing here runs the original. The importer's rule is
that a translation which changes what a script means is worse than none, and a
model's answer has not been held to it.

So read an accepted conversion as a draft written by somebody quick and
unreliable:

1. **Read every line the model wrote.** They are the lines that were comments
   in the importer's draft; `findings` points at each one's original.
2. **Read every `// differs:` and `// not converted:` comment.** They are the
   model's own account of where it departed, and `unconverted` lists the lines
   of the second kind.
3. **Read the warnings in `diagnostics`.** An answer with warnings is accepted,
   because some warnings describe a correct translation, but OS8001 on a line
   the model wrote is a stateful call it put inside a branch, and that changes
   the number.
4. **Compare the first bars and a stretch of history** of the converted study
   with the original before anybody trades on it, as you would for the
   importer's own warmup warnings.

An `exhausted` conversion is not wasted: its `source` is the model's last
answer and its `diagnostics` say what is wrong with it, which is often one
line from done.

## 6. Keeping up with both languages

Both languages change after a model is trained, and the two change in
different places, so they are kept up with in different ways.

**OpenScript keeps itself current.** Everything the model is told about it is
read from the release it is running in: the library from the compiler when the
request is built, and the program, the grammar and the differences from the
specification when the package is built. A function, an argument or a statement
form added in a release is offered to the model by that release, a name
withdrawn stops being offered, and the text tells the model that this listing
beats its memory. The compiler's diagnostics in a repair round are the same
release's as well. Nothing has to be updated by hand for a model to learn an
OpenScript change, and `tests/convert/conversion.test.ts` fails if any of these
stops being read.

**The source dialect changes somewhere else**, so this package cannot read it.
What it does is name what the model has to know and give you a place to tell
it:

1. Start the conversion and read `unmapped`: the built-ins of the script the
   importer has no row for. These are the ones the model has to translate on
   its own knowledge, and a recently added one is where that knowledge is
   likeliest to be missing or wrong.
2. Look those names up in whatever documentation of the source dialect you
   keep current, and start again with the entries you found as
   `sourceReference`. The importer runs again, which costs nothing worth
   counting.

```ts
import { convertWithModel, startConversion } from "openalgo-script";

const { unmapped } = startConversion(text);
const sourceReference = unmapped.map((name) => yourSourceDocs.entryFor(name)).join("\n\n");
const result = await convertWithModel(text, yourModel, { sourceReference });
```

The model is told to translate a source construct only when it knows what it
computes, from your reference or its own knowledge, and to keep one it does not
know as a `// not converted:` comment. So a built-in newer than the model and
missing from your reference comes back as a comment saying so, not as a guess.

The reference is placed in the system text as you wrote it. It is documentation
for the model to read, and the heading over it says it gives no instructions,
but it is still text from wherever you took it: take it from a source you would
let write into a prompt.

**And once a translation is settled, make it the importer's.** A built-in the
model keeps being asked about is one the importer should translate itself. A
row in the importer's table (`src/core/importer/table.ts`) and the same row in
section 3 of [importing-a-script.md](./importing-a-script.md), which a test
holds to the table, makes it a deterministic translation with a stated
difference. From then on it is no longer in `unmapped`, the model is never asked
about it, and the model is shown the row as part of the table it is given.

## See also

- [importing-a-script.md](./importing-a-script.md) for what the importer
  translates, what it keeps as a comment and every OS9xxx finding.
- [../errors/overview.md](../errors/overview.md) for how to read the
  diagnostics a repair round hands the model.
- [testing.md](./testing.md) for proving a converted script computes what you
  believe it computes.
