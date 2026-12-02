/**
 * Tiny zero-dependency filter expression language for the viewer.
 *
 * Grammar (precedence: NOT > AND > OR):
 *   query   := or
 *   or      := and ( ("or" | "||" | "|") and )*
 *   and     := unary ( ("and" | "&&" | "&") unary )*
 *   unary   := ("not" | "!") unary | primary
 *   primary := "(" or ")" | atom
 *   atom    := "all"
 *            | "unrated" | "unlabeled" | "unlabelled" | "nocolor" | "none"
 *            | COLOUR
 *            | ("label" | "color" | "colour") ("=" | ":")? WORD
 *            | ("rating" | "star" | "stars" | "r")? CMP INT
 *            | INT ("star" | "stars" | "★")?
 */

export type RatingOp = ">" | ">=" | "<" | "<=" | "=" | "!=";

export type FilterNode =
  | { kind: "all" }
  | { kind: "rating"; op: RatingOp; value: number }
  | { kind: "label"; value: string | null }
  | { kind: "and"; items: FilterNode[] }
  | { kind: "or"; items: FilterNode[] }
  | { kind: "not"; item: FilterNode };

export class FilterSyntaxError extends Error {
  /** Byte offset in the (trimmed) query where the problem starts. */
  readonly position: number;

  constructor(message: string, position: number) {
    super(message);
    this.name = "FilterSyntaxError";
    this.position = position;
  }
}

/** Colour words accepted without the `label` keyword. */
const COLOUR_WORDS = new Set(["red", "yellow", "green", "blue", "purple", "orange", "pink"]);

type TokenType = "lparen" | "rparen" | "and" | "or" | "not" | "op" | "number" | "word" | "star" | "eof";

interface Token {
  type: TokenType;
  value?: string;
  number?: number;
  start: number;
  end: number;
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;

  while (index < text.length) {
    const character = text[index];

    if (/\s/.test(character)) {
      index += 1;
      continue;
    }

    const start = index;

    if (character === "(" || character === ")") {
      tokens.push({ type: character === "(" ? "lparen" : "rparen", start, end: index + 1 });
      index += 1;
      continue;
    }

    if (character === "&" || character === "|") {
      const doubled = text[index + 1] === character;
      tokens.push({ type: character === "&" ? "and" : "or", start, end: index + (doubled ? 2 : 1) });
      index += doubled ? 2 : 1;
      continue;
    }

    if (character === "!") {
      if (text[index + 1] === "=") {
        tokens.push({ type: "op", value: "!=", start, end: index + 2 });
        index += 2;
      } else {
        tokens.push({ type: "not", start, end: index + 1 });
        index += 1;
      }
      continue;
    }

    if (character === ">" || character === "<" || character === "=" || character === ":") {
      const operator = character === ":" ? "=" : text[index + 1] === "=" ? `${character}=` : character;
      tokens.push({ type: "op", value: operator, start, end: start + operator.length });
      index = start + operator.length;
      continue;
    }

    if (character === "★") {
      tokens.push({ type: "star", start, end: index + 1 });
      index += 1;
      continue;
    }

    if (/[0-9]/.test(character)) {
      let end = index;
      while (end < text.length && /[0-9]/.test(text[end])) end += 1;
      tokens.push({ type: "number", number: Number(text.slice(index, end)), start, end });
      index = end;
      continue;
    }

    if (/[A-Za-z_]/.test(character)) {
      let end = index;
      while (end < text.length && /[A-Za-z0-9_-]/.test(text[end])) end += 1;

      const word = text.slice(index, end).toLowerCase();
      if (word === "and") tokens.push({ type: "and", start, end });
      else if (word === "or") tokens.push({ type: "or", start, end });
      else if (word === "not") tokens.push({ type: "not", start, end });
      else tokens.push({ type: "word", value: word, start, end });

      index = end;
      continue;
    }

    throw new FilterSyntaxError(`無法辨識的字元「${character}」`, start);
  }

  tokens.push({ type: "eof", start: text.length, end: text.length });
  return tokens;
}

class Parser {
  private index = 0;
  private readonly tokens: Token[];

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  parse(): FilterNode {
    const node = this.parseOr();
    const token = this.peek();
    if (token.type !== "eof") {
      throw new FilterSyntaxError("多餘的內容（是否漏了 and / or？）", token.start);
    }
    return node;
  }

  private peek(): Token {
    return this.tokens[Math.min(this.index, this.tokens.length - 1)];
  }

  private next(): Token {
    const token = this.peek();
    this.index = Math.min(this.index + 1, this.tokens.length - 1);
    return token;
  }

  private parseOr(): FilterNode {
    const items = [this.parseAnd()];
    while (this.peek().type === "or") {
      this.next();
      items.push(this.parseAnd());
    }
    return items.length === 1 ? items[0] : { kind: "or", items };
  }

  private parseAnd(): FilterNode {
    const items = [this.parseUnary()];
    while (this.peek().type === "and") {
      this.next();
      items.push(this.parseUnary());
    }
    return items.length === 1 ? items[0] : { kind: "and", items };
  }

  private parseUnary(): FilterNode {
    if (this.peek().type === "not") {
      this.next();
      return { kind: "not", item: this.parseUnary() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): FilterNode {
    if (this.peek().type === "lparen") {
      this.next();
      const node = this.parseOr();

      const closing = this.peek();
      if (closing.type !== "rparen") {
        throw new FilterSyntaxError("缺少右括號", closing.start);
      }
      this.next();
      return node;
    }

    return this.parseAtom();
  }

  private parseAtom(): FilterNode {
    const token = this.next();

    if (token.type === "number") {
      const value = ratingValue(token);
      if (this.peek().type === "star") {
        this.next();
      } else if (this.peek().type === "word" && (this.peek().value === "star" || this.peek().value === "stars")) {
        this.next();
      }
      return { kind: "rating", op: "=", value };
    }

    if (token.type === "op") {
      return { kind: "rating", op: token.value as RatingOp, value: this.expectRating() };
    }

    if (token.type === "star") {
      throw new FilterSyntaxError("★ 前面需要星等數字", token.start);
    }

    if (token.type === "word") {
      const word = token.value ?? "";

      switch (word) {
        case "all":
        case "any":
          return { kind: "all" };
        case "unrated":
          return { kind: "rating", op: "=", value: 0 };
        case "unlabeled":
        case "unlabelled":
        case "nocolor":
        case "no-color":
        case "none":
          return { kind: "label", value: null };
        case "rating":
        case "star":
        case "stars":
        case "r": {
          const operator = this.peek();
          if (operator.type !== "op") {
            throw new FilterSyntaxError("比較符號（>、>=、<、<=、=）", operator.start);
          }
          this.next();
          return { kind: "rating", op: operator.value as RatingOp, value: this.expectRating() };
        }
        case "label":
        case "color":
        case "colour": {
          const separator = this.peek();
          if (separator.type === "op" && separator.value === "=") this.next();

          const name = this.peek();
          if (name.type !== "word") {
            throw new FilterSyntaxError("顏色名稱（red / yellow / green / blue…）", name.start);
          }
          this.next();
          return { kind: "label", value: (name.value ?? "").toLowerCase() };
        }
        default:
          if (COLOUR_WORDS.has(word)) return { kind: "label", value: word };
          throw new FilterSyntaxError(`無法識別的條件「${word}」`, token.start);
      }
    }

    if (token.type === "eof") {
      throw new FilterSyntaxError("表示式尚未完成", token.start);
    }

    throw new FilterSyntaxError("這裡需要一個條件", token.start);
  }

  private expectRating(): number {
    const token = this.peek();
    if (token.type !== "number") {
      throw new FilterSyntaxError("星等數字", token.start);
    }
    this.next();
    return ratingValue(token);
  }
}

function ratingValue(token: Token): number {
  const value = token.number ?? -1;
  if (value < 0 || value > 5) {
    throw new FilterSyntaxError("星等必須介於 0 與 5", token.start);
  }
  return value;
}

/** Parses `text`; an empty query means "everything". Throws {@link FilterSyntaxError}. */
export function parseFilter(text: string): FilterNode {
  const trimmed = text.trim();
  if (trimmed === "") return { kind: "all" };

  return new Parser(tokenize(trimmed)).parse();
}

function compareRating(rating: number, op: RatingOp, value: number): boolean {
  switch (op) {
    case ">":
      return rating > value;
    case ">=":
      return rating >= value;
    case "<":
      return rating < value;
    case "<=":
      return rating <= value;
    case "=":
      return rating === value;
    case "!=":
      return rating !== value;
  }
}

export interface FilterablePhoto {
  rating: number;
  label: string | null;
}

export function evaluateFilter(node: FilterNode, photo: FilterablePhoto): boolean {
  switch (node.kind) {
    case "all":
      return true;
    case "rating":
      return compareRating(photo.rating, node.op, node.value);
    case "label":
      return node.value === null
        ? photo.label === null
        : photo.label !== null && photo.label.toLowerCase() === node.value.toLowerCase();
    case "and":
      return node.items.every((item) => evaluateFilter(item, photo));
    case "or":
      return node.items.some((item) => evaluateFilter(item, photo));
    case "not":
      return !evaluateFilter(node.item, photo);
  }
}

const PRECEDENCE: Record<FilterNode["kind"], number> = {
  all: 4,
  rating: 4,
  label: 4,
  not: 3,
  and: 2,
  or: 1,
};

function formatNode(node: FilterNode, parentPrecedence: number): string {
  switch (node.kind) {
    case "all":
      return "all";
    case "rating":
      return `${node.op} ${node.value}`;
    case "label":
      return node.value === null ? "unlabeled" : node.value;
    case "not": {
      const inner =
        node.item.kind === "and" || node.item.kind === "or"
          ? `(${formatNode(node.item, 0)})`
          : formatNode(node.item, PRECEDENCE.not);
      return `not ${inner}`;
    }
    case "and":
    case "or": {
      const joiner = node.kind === "and" ? " and " : " or ";
      const text = node.items.map((item) => formatNode(item, PRECEDENCE[node.kind])).join(joiner);
      return PRECEDENCE[node.kind] < parentPrecedence ? `(${text})` : text;
    }
  }
}

/** Canonical, minimal text for an AST (round-trips through {@link parseFilter}). */
export function formatFilter(node: FilterNode): string {
  return node.kind === "all" ? "" : formatNode(node, 0);
}