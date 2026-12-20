/**
 * Shell helpers for the generated download scripts.
 */

/**
 * Quotes a string for POSIX shells using single quotes.
 *
 * Single quotes disable every expansion; an embedded single quote is written as
 * `'\''`. Model paths are already validated, but quoting stays mandatory because
 * the script is meant to be executed by a human or an agent.
 */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Tells whether `directory` is a safe relative folder name for a download
 * script: no absolute path, no `..`, no leading dash (which curl would read as
 * an option), and a conservative character set.
 */
export function isSafeRelativeDirectory(directory: string): boolean {
  return /^[A-Za-z0-9_][A-Za-z0-9_./-]{0,99}$/.test(directory) && !directory.includes("..");
}
