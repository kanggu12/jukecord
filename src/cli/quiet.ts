/**
 * Node's notices about its experimental features, left out of what the jukecord command prints, as `npm start` and the
 * release's launchers leave them out of jukecord's own console with --disable-warning=ExperimentalWarning. Run from a
 * checkout the way the guide and the login page type it (node src/cli/main.ts link), every command began with Node's
 * two lines about SQLite, which the command's data-folder check opens, before its own answer.
 *
 * The command imports this file right after the check of Node's version, before any module that loads node:sqlite:
 * Node says such a notice through process.emitWarning when the feature is first loaded, so the notice is dropped there.
 * Every other warning is said as Node says it.
 */

// Node's own way of saying a warning, kept for every warning that is not about an experimental feature.
const emit = process.emitWarning.bind(process) as (warning: string | Error, ...rest: unknown[]) => void;

// The kind a warning is said with: an Error's name, else the type given after the text (a word, or options with type).
function kindOf(warning: string | Error, rest: readonly unknown[]): string | undefined {
  // An Error carries its kind as its name (Node ignores a type given beside one).
  if (warning instanceof Error) return warning.name;
  const [type] = rest;
  // process.emitWarning(text, 'ExperimentalWarning', ...), as Node says its notices of experimental features.
  if (typeof type === 'string') return type;
  // process.emitWarning(text, { type: ... }), the other way to give it.
  return typeof type === 'object' && type !== null ? (type as { type?: string }).type : undefined;
}

// Every warning goes through here: a notice of an experimental feature is left out, any other is said as before.
process.emitWarning = ((warning: string | Error, ...rest: unknown[]): void => {
  // The notices that --disable-warning=ExperimentalWarning leaves out, and only those.
  if (kindOf(warning, rest) === 'ExperimentalWarning') return;
  // Anything else (a deprecation, too many listeners) is worth seeing, in Node's own words.
  emit(warning, ...rest);
}) as typeof process.emitWarning;
