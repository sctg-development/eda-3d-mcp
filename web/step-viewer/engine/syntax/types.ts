export enum TokenType {
  HASH_ID,       // #123
  KEYWORD,       // CARTESIAN_POINT etc.
  STRING,        // 'some text'
  INTEGER,       // 42
  REAL,          // 3.14, -1.2E-5
  ENUM,          // .TRUE.
  LPAREN,        // (
  RPAREN,        // )
  COMMA,         // ,
  SEMICOLON,     // ;
  EQUALS,        // =
  STAR,          // * (used for omitted/derived values)
  DOLLAR,        // $ (unset value)
  ISO_START,     // ISO-10303-21;
  ISO_END,       // END-ISO-10303-21;
  HEADER,        // HEADER;
  ENDSEC,        // ENDSEC;
  DATA,          // DATA;
  END_DATA,      // ENDDATA; (not present in our files but part of spec)
}

export interface Token {
  type: TokenType;
  value: string;
  line: number;
}

// Parsed entity value types
export type StepRef = { kind: 'ref'; id: number };
export type StepInt = { kind: 'integer'; value: number };
export type StepReal = { kind: 'real'; value: number };
export type StepString = { kind: 'string'; value: string };
export type StepEnum = { kind: 'enum'; value: string };
export type StepList = { kind: 'list'; items: StepValue[] };
export type StepTyped = { kind: 'typed'; typeName: string; args: StepValue[] };
export type StepOmitted = { kind: 'omitted' };  // * or $

export type StepValue =
  | StepRef
  | StepInt
  | StepReal
  | StepString
  | StepEnum
  | StepList
  | StepTyped
  | StepOmitted;

export interface StepEntity {
  id: number;
  typeNames: string[];       // multiple for complex entities
  args: StepValue[][];       // parallel arrays: args[i] for typeNames[i]
}

export interface StepFile {
  description: string;
  fileName: string;
  schema: string;
  entities: Map<number, StepEntity>;
  /** Entities that could not be parsed and were skipped. */
  parseErrors: number;
}
