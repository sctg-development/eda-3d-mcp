import { Token, TokenType, StepValue, StepEntity, StepFile } from './types';

class TokenStream {
  private pos = 0;
  constructor(private tokens: Token[]) {}

  peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  next(): Token {
    return this.tokens[this.pos++];
  }

  expect(type: TokenType): Token {
    const tok = this.next();
    if (!tok || tok.type !== type) {
      throw new Error(
        `Expected ${TokenType[type]} but got ${tok ? TokenType[tok.type] + ' (' + tok.value + ')' : 'EOF'} at line ${tok?.line ?? '?'}`
      );
    }
    return tok;
  }

  atEnd(): boolean {
    return this.pos >= this.tokens.length;
  }

  is(type: TokenType): boolean {
    return this.peek()?.type === type;
  }
}

function parseValue(s: TokenStream): StepValue {
  const tok = s.peek()!;

  switch (tok.type) {
    case TokenType.HASH_ID: {
      s.next();
      return { kind: 'ref', id: parseInt(tok.value, 10) };
    }
    case TokenType.INTEGER: {
      s.next();
      // Could be start of a real if followed by a decimal — but lexer handles this
      return { kind: 'integer', value: parseInt(tok.value, 10) };
    }
    case TokenType.REAL: {
      s.next();
      return { kind: 'real', value: parseFloat(tok.value) };
    }
    case TokenType.STRING: {
      s.next();
      return { kind: 'string', value: tok.value };
    }
    case TokenType.ENUM: {
      s.next();
      return { kind: 'enum', value: tok.value };
    }
    case TokenType.STAR: {
      s.next();
      return { kind: 'omitted' };
    }
    case TokenType.DOLLAR: {
      s.next();
      return { kind: 'omitted' };
    }
    case TokenType.LPAREN: {
      // List
      s.next(); // consume (
      const items: StepValue[] = [];
      while (!s.is(TokenType.RPAREN)) {
        items.push(parseValue(s));
        if (s.is(TokenType.COMMA)) s.next();
      }
      s.expect(TokenType.RPAREN);
      return { kind: 'list', items };
    }
    case TokenType.KEYWORD: {
      // Typed value: KEYWORD ( args )
      s.next();
      s.expect(TokenType.LPAREN);
      const args: StepValue[] = [];
      while (!s.is(TokenType.RPAREN)) {
        args.push(parseValue(s));
        if (s.is(TokenType.COMMA)) s.next();
      }
      s.expect(TokenType.RPAREN);
      return { kind: 'typed', typeName: tok.value, args };
    }
    default:
      throw new Error(`Unexpected token ${TokenType[tok.type]} (${tok.value}) at line ${tok.line}`);
  }
}

function parseEntityArgs(s: TokenStream): StepValue[] {
  s.expect(TokenType.LPAREN);
  const args: StepValue[] = [];
  while (!s.is(TokenType.RPAREN)) {
    args.push(parseValue(s));
    if (s.is(TokenType.COMMA)) s.next();
  }
  s.expect(TokenType.RPAREN);
  return args;
}

function parseEntity(s: TokenStream): StepEntity {
  const idTok = s.expect(TokenType.HASH_ID);
  const id = parseInt(idTok.value, 10);
  s.expect(TokenType.EQUALS);

  const typeNames: string[] = [];
  const allArgs: StepValue[][] = [];

  if (s.is(TokenType.LPAREN)) {
    // Complex entity: =( TYPE1 (...) TYPE2 (...) ... )
    s.next(); // consume (
    while (!s.is(TokenType.RPAREN)) {
      const kwTok = s.expect(TokenType.KEYWORD);
      typeNames.push(kwTok.value);
      allArgs.push(parseEntityArgs(s));
    }
    s.expect(TokenType.RPAREN);
  } else {
    // Simple entity: = KEYWORD ( ... )
    const kwTok = s.expect(TokenType.KEYWORD);
    typeNames.push(kwTok.value);
    allArgs.push(parseEntityArgs(s));
  }

  s.expect(TokenType.SEMICOLON);

  return { id, typeNames, args: allArgs };
}

function skipHeaderSection(s: TokenStream) {
  // Skip until ENDSEC
  while (!s.atEnd() && !s.is(TokenType.ENDSEC)) {
    s.next();
  }
  if (s.is(TokenType.ENDSEC)) {
    s.next(); // ENDSEC
    s.expect(TokenType.SEMICOLON);
  }
}

/**
 * Builds the entity table from tokens.
 *
 * A malformed entity is skipped (and counted in `parseErrors`) instead of
 * aborting: one bad record must not hide the rest of the model.
 *
 * @param tokens Output of `tokenize`.
 * @throws Error when the ISO-10303-21 / HEADER / DATA framing is missing, i.e.
 *   the text is not a STEP file.
 */
export function parseStepFile(tokens: Token[]): StepFile {
  const s = new TokenStream(tokens);
  const entities = new Map<number, StepEntity>();
  let parseErrors = 0;

  // ISO-10303-21;
  s.expect(TokenType.ISO_START);
  s.expect(TokenType.SEMICOLON);

  // HEADER; ... ENDSEC;
  s.expect(TokenType.HEADER);
  s.expect(TokenType.SEMICOLON);
  skipHeaderSection(s);

  // DATA; ... ENDSEC; (or END-ISO-10303-21;)
  s.expect(TokenType.DATA);
  s.expect(TokenType.SEMICOLON);

  while (!s.atEnd() && !s.is(TokenType.ENDSEC) && !s.is(TokenType.ISO_END)) {
    try {
      const entity = parseEntity(s);
      entities.set(entity.id, entity);
    } catch {
      parseErrors++;
      while (!s.atEnd() && !s.is(TokenType.SEMICOLON)) s.next();
      if (s.is(TokenType.SEMICOLON)) s.next();
    }
  }

  return {
    description: '',
    fileName: '',
    schema: 'AUTOMOTIVE_DESIGN',
    entities,
    parseErrors,
  };
}
