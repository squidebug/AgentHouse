// One argument as a shell takes it to the letter: between single quotes neither bash nor PowerShell
// expands anything. Said once, for the relay's command line, which Claude runs, and for a command the
// user is given to copy.

/** For bash, and sh: a single quote ends the string there, so it is written outside of one. */
export const quotedForBash = (value: string): string => `'${value.replace(/'/g, "'\\''")}'`;

/** For PowerShell, which ends such a string at the four typographic single quotes as it does at ': each is doubled. */
export const quotedForPowerShell = (value: string): string => `'${value.replace(/['\u{2018}-\u{201B}]/gu, '$&$&')}'`;

/**
 * The program PowerShell is to run, as it stands after the call operator. A path is looked up as a
 * pattern there as well, and one that is no valid pattern (`]x[`) does not run: [ ] and a backtick
 * each get a backtick before them.
 */
export const calledByPowerShell = (file: string): string => quotedForPowerShell(file).replace(/[[\]`]/g, '`$&');
