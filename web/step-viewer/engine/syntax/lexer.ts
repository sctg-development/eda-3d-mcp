/**
 * STEP (ISO 10303-21) lexer.
 *
 * Works on character codes and `slice` instead of building strings one
 * character at a time: the browser Web Worker runs this on files of up to a few
 * tens of megabytes, where the per-character version was the bottleneck.
 */
import { Token, TokenType } from './types';

const CH_TAB = 9;
const CH_LF = 10;
const CH_CR = 13;
const CH_SPACE = 32;
const CH_QUOTE = 39;
const CH_STAR = 42;
const CH_PLUS = 43;
const CH_COMMA = 44;
const CH_MINUS = 45;
const CH_DOT = 46;
const CH_SLASH = 47;
const CH_0 = 48;
const CH_9 = 57;
const CH_SEMICOLON = 59;
const CH_EQUALS = 61;
const CH_HASH = 35;
const CH_DOLLAR = 36;
const CH_LPAREN = 40;
const CH_RPAREN = 41;
const CH_E_UPPER = 69;
const CH_E_LOWER = 101;

function isDigit(c: number): boolean {
  return c >= CH_0 && c <= CH_9;
}

/** True for [A-Za-z0-9_]. */
function isWordChar(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || isDigit(c) || c === 95;
}

/** True for [A-Za-z_]. */
function isWordStart(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
}

/**
 * Splits STEP text into tokens. Block comments are skipped; unknown characters
 * are ignored rather than fatal, because real-world exporters add odd bytes in
 * header strings.
 *
 * @param input Whole file content.
 * @returns Tokens in file order. An empty or non-STEP input yields few or no tokens.
 */
export function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  const len = input.length;
  let pos = 0;
  let line = 1;

  while (pos < len) {
    const c = input.charCodeAt(pos);

    if (c === CH_LF) { line++; pos++; continue; }
    if (c === CH_SPACE || c === CH_TAB || c === CH_CR) { pos++; continue; }

    if (c === CH_SLASH && input.charCodeAt(pos + 1) === CH_STAR) {
      pos += 2;
      while (pos < len && !(input.charCodeAt(pos) === CH_STAR && input.charCodeAt(pos + 1) === CH_SLASH)) {
        if (input.charCodeAt(pos) === CH_LF) line++;
        pos++;
      }
      pos += 2;
      continue;
    }

    const startLine = line;

    if (c === CH_HASH) {
      const start = ++pos;
      while (pos < len && isDigit(input.charCodeAt(pos))) pos++;
      tokens.push({ type: TokenType.HASH_ID, value: input.slice(start, pos), line: startLine });
    } else if (c === CH_QUOTE) {
      pos++;
      let value = '';
      let chunkStart = pos;
      while (pos < len) {
        const ch = input.charCodeAt(pos);
        if (ch === CH_QUOTE) {
          if (input.charCodeAt(pos + 1) === CH_QUOTE) {
            // '' is an escaped quote inside a string.
            value += input.slice(chunkStart, pos + 1);
            pos += 2;
            chunkStart = pos;
            continue;
          }
          break;
        }
        if (ch === CH_LF) line++;
        pos++;
      }
      value += input.slice(chunkStart, pos);
      pos++;
      tokens.push({ type: TokenType.STRING, value, line: startLine });
    } else if (c === CH_DOT) {
      const start = ++pos;
      while (pos < len && input.charCodeAt(pos) !== CH_DOT) pos++;
      tokens.push({ type: TokenType.ENUM, value: input.slice(start, pos), line: startLine });
      pos++;
    } else if (c === CH_LPAREN) {
      pos++;
      tokens.push({ type: TokenType.LPAREN, value: '(', line: startLine });
    } else if (c === CH_RPAREN) {
      pos++;
      tokens.push({ type: TokenType.RPAREN, value: ')', line: startLine });
    } else if (c === CH_COMMA) {
      pos++;
      tokens.push({ type: TokenType.COMMA, value: ',', line: startLine });
    } else if (c === CH_SEMICOLON) {
      pos++;
      tokens.push({ type: TokenType.SEMICOLON, value: ';', line: startLine });
    } else if (c === CH_EQUALS) {
      pos++;
      tokens.push({ type: TokenType.EQUALS, value: '=', line: startLine });
    } else if (c === CH_STAR) {
      pos++;
      tokens.push({ type: TokenType.STAR, value: '*', line: startLine });
    } else if (c === CH_DOLLAR) {
      pos++;
      tokens.push({ type: TokenType.DOLLAR, value: '$', line: startLine });
    } else if (c === CH_MINUS || c === CH_PLUS || isDigit(c)) {
      const start = pos;
      let isReal = false;
      if (c === CH_MINUS || c === CH_PLUS) pos++;
      while (pos < len && isDigit(input.charCodeAt(pos))) pos++;
      if (input.charCodeAt(pos) === CH_DOT) {
        isReal = true;
        pos++;
        while (pos < len && isDigit(input.charCodeAt(pos))) pos++;
      }
      const e = input.charCodeAt(pos);
      if (e === CH_E_UPPER || e === CH_E_LOWER) {
        isReal = true;
        pos++;
        const sign = input.charCodeAt(pos);
        if (sign === CH_PLUS || sign === CH_MINUS) pos++;
        while (pos < len && isDigit(input.charCodeAt(pos))) pos++;
      }
      tokens.push({ type: isReal ? TokenType.REAL : TokenType.INTEGER, value: input.slice(start, pos), line: startLine });
    } else if (isWordStart(c)) {
      const start = pos;
      while (pos < len && isWordChar(input.charCodeAt(pos))) pos++;
      const word = input.slice(start, pos);
      if ((word === 'ISO' || word === 'END') && input.charCodeAt(pos) === CH_MINUS) {
        // "ISO-10303-21" and "END-ISO-10303-21" contain dashes, which a keyword cannot.
        const restStart = pos;
        while (pos < len && input.charCodeAt(pos) !== CH_SEMICOLON) pos++;
        tokens.push({
          type: word === 'ISO' ? TokenType.ISO_START : TokenType.ISO_END,
          value: word + input.slice(restStart, pos),
          line: startLine,
        });
      } else if (word === 'HEADER') {
        tokens.push({ type: TokenType.HEADER, value: word, line: startLine });
      } else if (word === 'ENDSEC') {
        tokens.push({ type: TokenType.ENDSEC, value: word, line: startLine });
      } else if (word === 'DATA') {
        tokens.push({ type: TokenType.DATA, value: word, line: startLine });
      } else {
        tokens.push({ type: TokenType.KEYWORD, value: word, line: startLine });
      }
    } else {
      pos++;
    }
  }

  return tokens;
}
