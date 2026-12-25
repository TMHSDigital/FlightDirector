// Every command a shell line would run, for the user's rules (docs/SPEC.md, Rules for every flight;
// #519): each part of a chain, a pipe, a subshell, or a substitution, and what a wrapper (sudo,
// bash -c, xargs) runs. Bash and PowerShell. Nothing is run or expanded: what only the shell can
// know is marked unknown, and what cannot be followed is said (`unsure`), never dropped.
import { runsInlineCode, runtimeName, WITH_SUBCOMMAND } from './permissions.js';

/** In a word: something only the shell knows. ANY is part of one word; MANY may be several. */
export const ANY = '\uE001';
export const MANY = '\uE000';
const UNKNOWN = /[\uE000\uE001]/;

export type Shell = 'bash' | 'powershell';

export interface ShellWord {
  /** With its quotes taken off. */
  text: string;
  /** It holds an unquoted wildcard the shell expands. */
  glob: boolean;
}

/** One command: `words` from `from` on, its program first. */
export interface ShellPart {
  words: readonly ShellWord[];
  from: number;
  /** False when it may be only an argument of the wrapper before it. */
  sure: boolean;
  /** PowerShell's words, compared in any case. */
  anyCase: boolean;
}

export interface ShellParts {
  parts: ShellPart[];
  /** Code or text another program may run (node -e, awk, Start-Process), not followed further. */
  opaque: string[];
  /** The files a `>` empties or overwrites, not one that only adds (`>>`). */
  overwrites: string[];
  /** The files a `>>` adds to. */
  appends: string[];
  /** A command reads text written into the line (a here-document or a here-string). */
  fed: boolean;
  /** Some of the line could not be followed: it may run anything. */
  unsure: boolean;
  /** Words looked at so far, to stop at MAX_LOOKED. */
  looked: number;
}

/** One command as written, before its wrappers are looked into. */
interface Command {
  words: ShellWord[];
  /** The here-document or here-string it reads. */
  stdin?: string;
}

/** The most steps for one command, and the deepest nesting: past either it is not followed. */
const MAX_STEPS = 400_000;
const MAX_DEPTH = 40;
const MAX_PARTS = 5_000;
const MAX_LOOKED = 300_000;

class TooMuch extends Error {}

/** What both shells' readers share: the text, where they are in it, and what they found. */
abstract class Reader {
  pos = 0;
  steps = 0;
  depth = 0;
  unsure = false;
  commands: Command[] = [];
  overwrites: string[] = [];
  appends: string[] = [];

  constructor(readonly src: string) {}

  /** The character `n` on from here, or '' past the end. */
  at(n = 0): string {
    if (++this.steps > MAX_STEPS) throw new TooMuch();
    return this.src[this.pos + n] ?? '';
  }

  nest<T>(read: () => T): T {
    if (++this.depth > MAX_DEPTH) throw new TooMuch();
    const out = read();
    this.depth--;
    return out;
  }

  /** On past `end`, giving what was before it. */
  until(end: string): string {
    const i = this.src.indexOf(end, this.pos);
    const stop = i < 0 ? this.src.length : i;
    if (i < 0) this.unsure = true;
    const text = this.src.slice(this.pos, stop);
    this.pos = stop + (i < 0 ? 0 : end.length);
    return text;
  }

  abstract list(close: string): void;
}

/** Words that only start a compound command: what follows them is a command. */
const BASH_LEADS = new Set('! { } if then elif else fi while until do done coproc time'.split(' '));

class BashReader extends Reader {
  /** Here-documents announced on this line; their text starts on the next. */
  #heredocs: { end: string; raw: boolean; tabs: boolean; command: Command }[] = [];

  list(close: string): void {
    let command: Command = { words: [] };
    /** `case` blocks open here, and whether a pattern comes next. */
    let cases = 0;
    let pattern = false;
    const end = () => {
      let i = 0;
      while (/^\w+(\[[^\]]*\])?\+?=/.test(command.words[i]?.text ?? '')) i++;
      command.words.splice(0, i);
      if (command.words.length) this.commands.push(command);
      command = { words: [] };
    };
    for (;;) {
      if (pattern) {
        pattern = false;
        this.#space(true);
        if (/^esac\b/.test(this.src.slice(this.pos, this.pos + 5))) continue;
        if (this.at() === '(') this.pos++;
        while (this.at() && this.at() !== ')') {
          if (/[\s|]/.test(this.at())) this.pos++;
          else if (this.#word().text === '' && this.at() !== ')') this.pos++;
        }
        if (!this.at()) this.unsure = true;
        this.pos++;
      }
      this.#space(false);
      const c = this.at();
      if (c === '') {
        if (close || cases > 0 || this.#heredocs.length) this.unsure = true;
        end();
        return;
      }
      if (c === '\n') {
        end();
        this.pos++;
        this.#readHeredocs();
      } else if (c === '#') {
        while (this.at() && this.at() !== '\n') this.pos++;
      } else if (c === '&' && this.at(1) === '>') {
        this.pos++;
        this.#redirect(command);
      } else if (c === ';' || c === '&' || c === '|') {
        end();
        // ;; ;& and ;;& end a case's branch.
        if (c === ';' && cases > 0 && /[;&]/.test(this.at(1))) {
          this.pos++;
          if (this.at(1) === '&') this.pos++;
          pattern = true;
        }
        this.pos++;
      } else if (c === ')') {
        end();
        this.pos++;
        if (close === ')') return;
        this.unsure = true;
      } else if (c === '(') {
        const first = command.words[0]?.text;
        if (command.words.length === 0 || first === 'for') {
          if (this.at(1) === '(' && this.nest(() => this.#arithmetic(2))) continue;
          this.pos++;
          this.nest(() => this.list(')'));
        } else if (
          command.words.length === 1 &&
          /^\(\s*\)/.test(this.src.slice(this.pos, this.pos + 20))
        ) {
          // name() { ...: its body is read as the commands it holds.
          command = { words: [] };
          this.until(')');
        } else {
          this.unsure = true;
          this.pos++;
        }
      } else if (c === '<' || c === '>') {
        if (this.at(1) === '(') {
          this.pos += 2;
          this.nest(() => this.list(')'));
          command.words.push({ text: ANY, glob: false });
        } else this.#redirect(command);
      } else {
        const from = this.pos;
        const word = this.#word();
        const written = this.src.slice(from, this.pos);
        // A stream's number (2>), or a name for one ({fd}>), belongs to its redirect.
        if (/^(\d+|\{\w+\})$/.test(written) && /[<>]/.test(this.at())) continue;
        if (command.words.length > 0) {
          command.words.push(word);
        } else if (BASH_LEADS.has(written)) {
          // What it starts is read next, past time's own option.
          const option = written === 'time' && /^[ \t]+-p(?=\s)/.exec(this.src.slice(this.pos));
          if (option) this.pos += option[0].length;
        } else if (written === 'esac' && cases > 0) {
          cases--;
        } else if (written === 'case') {
          this.#space(true);
          this.#word();
          this.#space(true);
          if (this.#word().text !== 'in') this.unsure = true;
          cases++;
          pattern = true;
        } else if (written === 'function') {
          this.#space(false);
          this.#word();
          if (/^\s*\(\s*\)/.test(this.src.slice(this.pos, this.pos + 20))) this.until(')');
        } else if (written === '[[') {
          this.#condition();
        } else {
          command.words.push(word);
        }
      }
    }
  }

  #space(lines: boolean): void {
    for (;;) {
      const c = this.at();
      if (c === ' ' || c === '\t' || c === '\r' || (lines && c === '\n')) this.pos++;
      else if (c === '\\' && this.at(1) === '\n') this.pos += 2;
      else if (c === '\\' && this.at(1) === '\r' && this.at(2) === '\n') this.pos += 3;
      else return;
    }
  }

  /** Past [[ ... ]], whose && and < are its own; what it substitutes is read. */
  #condition(): void {
    for (;;) {
      this.#space(true);
      const c = this.at();
      if (c === '') {
        this.unsure = true;
        return;
      }
      if (/[&|()<>;]/.test(c)) this.pos++;
      else if (this.#word().text === ']]') return;
    }
  }

  /** Past `((` ... `))`, or false (and nothing read) when it is no arithmetic. */
  #arithmetic(skip: number): boolean {
    const back = { pos: this.pos, unsure: this.unsure, found: this.commands.length };
    this.pos += skip;
    for (let open = 0; ; ) {
      const c = this.at();
      if (c === ')' && open === 0 && this.at(1) === ')') {
        this.pos += 2;
        return true;
      }
      if (c === '' || (c === ')' && open === 0)) {
        this.pos = back.pos;
        this.unsure = back.unsure;
        this.commands.length = back.found;
        return false;
      }
      if (c === '$') this.#dollar(true);
      else if (c === '`') this.#backtick();
      else {
        if (c === '(') open++;
        else if (c === ')') open--;
        this.pos++;
      }
    }
  }

  #redirect(command: Command): void {
    const here = /^<<(-?)(?!<)/.exec(this.src.slice(this.pos, this.pos + 4));
    if (here) {
      this.pos += here[0].length;
      this.#space(false);
      const from = this.pos;
      const end = this.#word().text;
      this.#heredocs.push({
        end,
        raw: /["'\\]/.test(this.src.slice(from, this.pos)),
        tabs: here[1] === '-',
        command,
      });
      return;
    }
    const text = /^<<</.test(this.src.slice(this.pos, this.pos + 3));
    const from = this.pos;
    while (/[<>|&]/.test(this.at()) && this.at()) this.pos++;
    // Not >> (it adds), nor >& (into another stream).
    const sign = this.src.slice(from, this.pos);
    const over = /^(>\|?|&>|<>)$/.test(sign);
    this.#space(false);
    if (/[<>]/.test(this.at()) && this.at(1) === '(') {
      this.pos += 2;
      this.nest(() => this.list(')'));
      return;
    }
    const word = this.#word();
    if (text) command.stdin = word.text;
    else if (over) this.overwrites.push(word.text);
    else if (/^&?>>$/.test(sign)) this.appends.push(word.text);
  }

  #readHeredocs(): void {
    for (const doc of this.#heredocs.splice(0)) {
      const lines: string[] = [];
      for (;;) {
        if (this.pos >= this.src.length) {
          this.unsure = true;
          break;
        }
        const nl = this.src.indexOf('\n', this.pos);
        const stop = nl < 0 ? this.src.length : nl;
        let line = this.src.slice(this.pos, stop).replace(/\r$/, '');
        this.pos = nl < 0 ? stop : nl + 1;
        if (doc.tabs) line = line.replace(/^\t+/, '');
        if (line === doc.end) break;
        lines.push(line);
      }
      const body = lines.join('\n');
      doc.command.stdin = doc.raw ? body : this.#expanded(body);
    }
  }

  /** Text the shell expands with nothing quoting it: a here-document's. */
  #expanded(body: string): string {
    const inner = new BashReader(body);
    inner.steps = this.steps;
    inner.depth = this.depth + 1;
    if (inner.depth > MAX_DEPTH) throw new TooMuch();
    const text = inner.#quoted('');
    this.steps = inner.steps;
    this.commands.push(...inner.commands);
    this.overwrites.push(...inner.overwrites);
    this.appends.push(...inner.appends);
    this.unsure ||= inner.unsure;
    return text;
  }

  /** To the closing `"` (or the end, for ''), with escapes taken out and substitutions read. */
  #quoted(close: string): string {
    let text = '';
    for (;;) {
      const c = this.at();
      if (c === '') {
        if (close) this.unsure = true;
        return text;
      }
      if (c === close) {
        this.pos++;
        return text;
      }
      if (c === '\\') {
        const next = this.at(1);
        if (next === '\n') text += '';
        else text += /[$`"\\]/.test(next) && next ? next : `\\${next}`;
        this.pos += 2;
      } else if (c === '$') text += this.#dollar(true);
      else if (c === '`') text += this.#backtick();
      else {
        text += c;
        this.pos++;
      }
    }
  }

  #word(): ShellWord {
    let text = '';
    let glob = false;
    for (;;) {
      const c = this.at();
      if (c === '' || /[\s;&|()<>]/.test(c)) {
        // name=( ... ): an array's words are data, and what they substitute is read.
        if (c === '(' && /^\w+\+?=$/.test(text)) {
          this.pos++;
          for (;;) {
            this.#space(true);
            const d = this.at();
            if (d === '' || d === ')') break;
            if (d === '#') while (this.at() && this.at() !== '\n') this.pos++;
            else if (/[;&|(<>]/.test(d)) {
              this.unsure = true;
              this.pos++;
            } else this.#word();
          }
          if (!this.at()) this.unsure = true;
          this.pos++;
          continue;
        }
        return { text, glob };
      }
      if (c === "'") {
        this.pos++;
        text += this.until("'");
      } else if (c === '"') {
        this.pos++;
        text += this.#quoted('"');
      } else if (c === '\\') {
        const next = this.at(1);
        if (next === '\r' && this.at(2) === '\n') this.pos++;
        else if (next !== '\n') text += next;
        this.pos += 2;
      } else if (c === '$') text += this.#dollar(false);
      else if (c === '`') text += this.#backtick();
      else {
        // {a,b} and {1..3} become several words.
        if (c === '{' && /^\{[^\s{}]*(,|\.\.)/.test(this.src.slice(this.pos, this.pos + 200))) {
          text += MANY;
        }
        if (c === '*' || c === '?' || (c === '[' && /[^\s]/.test(this.at(1)))) glob = true;
        text += c;
        this.pos++;
      }
    }
  }

  #dollar(quoted: boolean): string {
    const unknown = quoted ? ANY : MANY;
    const next = this.at(1);
    if (next === '(') {
      if (this.at(2) === '(' && this.nest(() => this.#arithmetic(3))) return unknown;
      this.pos += 2;
      this.nest(() => this.list(')'));
      return unknown;
    }
    if (next === '{') {
      this.pos += 2;
      for (;;) {
        const c = this.at();
        if (c === '') {
          this.unsure = true;
          return unknown;
        }
        if (c === '}') {
          this.pos++;
          return unknown;
        }
        if (c === '$') this.nest(() => this.#dollar(true));
        else if (c === '`') this.#backtick();
        else if (c === '"') {
          this.pos++;
          this.#quoted('"');
        } else if (c === "'" && !quoted) {
          this.pos++;
          this.until("'");
        } else this.pos += c === '\\' ? 2 : 1;
      }
    }
    if (next === "'" && !quoted) {
      // $'...' has escapes of its own (\x67 is g).
      this.pos += 2;
      const from = this.pos;
      while (this.at() && this.at() !== "'") this.pos += this.at() === '\\' ? 2 : 1;
      const text = this.src.slice(from, this.pos);
      if (!this.at()) this.unsure = true;
      this.pos++;
      return text.includes('\\') ? ANY : text;
    }
    if (next === '"' && !quoted) {
      this.pos++;
      return '';
    }
    const name = /^\$(\w+|[@*#?$!-])/.exec(this.src.slice(this.pos, this.pos + 200))?.[0];
    if (!name) {
      this.pos++;
      return '$';
    }
    this.pos += name.length;
    if (name.length === 200) while (/\w/.test(this.at())) this.pos++;
    return name === '$@' ? MANY : unknown;
  }

  #backtick(): string {
    this.pos++;
    let code = '';
    while (this.at() && this.at() !== '`') {
      if (this.at() === '\\' && /[`\\$]/.test(this.at(1))) this.pos++;
      code += this.at();
      this.pos++;
    }
    if (!this.at()) this.unsure = true;
    this.pos++;
    const inner = new BashReader(code);
    inner.steps = this.steps;
    inner.depth = this.depth;
    inner.nest(() => inner.list(''));
    this.steps = inner.steps;
    this.commands.push(...inner.commands);
    this.overwrites.push(...inner.overwrites);
    this.appends.push(...inner.appends);
    this.unsure ||= inner.unsure;
    return MANY;
  }
}

/** PowerShell keywords whose `(...)` and `{...}` hold statements. */
const PS_BLOCKS = new Set(
  'if elseif else while for foreach switch try catch finally do until function filter param begin process end trap class enum data'.split(
    ' ',
  ),
);
const PS_LEADS = new Set(['return', 'throw', 'exit']);
/** PowerShell takes typographic quotes for plain ones. */
const PS_SINGLE = /['\u2018\u2019\u201A\u201B]/;
const PS_DOUBLE = /["\u201C\u201D\u201E]/;

class PowerShellReader extends Reader {
  /** Statements that call .NET (`[Process]::Start(...)`), as written. */
  readonly calls: string[] = [];

  list(close: string): void {
    let command: Command = { words: [] };
    /** What the statement is so far: a command, an expression, or a keyword's. */
    let mode = 'start' as 'start' | 'command' | 'expression' | 'block';
    let called = false;
    /** After `param`, whose ( ... ) a statement may follow on the same line. */
    let params = false;
    let from = this.pos;
    const end = () => {
      if (command.words.length) this.commands.push(command);
      const written = this.src.slice(from, this.pos);
      if (mode === 'expression' && /::|\.\s*invoke/i.test(written)) this.calls.push(written);
      command = { words: [] };
      mode = 'start';
      called = false;
    };
    const add = (word: ShellWord) => {
      command.words.push(word);
      mode = 'command';
    };
    for (;;) {
      this.#space();
      if (mode === 'start' && !called) from = this.pos;
      const c = this.at();
      if (c === '') {
        if (close) this.unsure = true;
        end();
        return;
      }
      if (c === ')' || c === '}') {
        end();
        this.pos++;
        if (c === close) return;
        this.unsure = true;
      } else if (c === '\n' || c === ';' || c === '|') {
        end();
        this.pos++;
      } else if (c === '&') {
        if (mode === 'start' && this.at(1) !== '&') called = true;
        else end();
        this.pos += this.at(1) === '&' ? 2 : 1;
      } else if (c === '#') {
        while (this.at() && this.at() !== '\n') this.pos++;
      } else if (c === '<' && this.at(1) === '#') {
        this.pos += 2;
        this.until('#>');
      } else if (c === '(' || c === '{' || (c === '@' && /[({]/.test(this.at(1)))) {
        if (c === '@') this.pos++;
        const closing = this.at() === '(' ? ')' : '}';
        this.pos++;
        this.nest(() => this.list(closing));
        // A keyword's block ends its statement: another may follow on the same line.
        if (mode === 'block') {
          if (closing === '}' || params) mode = 'start';
          params = false;
        } else if (mode === 'command' || (called && closing === ')'))
          add({ text: MANY, glob: false });
        else mode = 'expression';
      } else if (c === '>' || (/[\d*]/.test(c) && this.at(1) === '>')) {
        const at = this.pos;
        while (/[\d*>&]/.test(this.at()) && this.at()) this.pos++;
        const sign = this.src.slice(at, this.pos);
        const over = /^[\d*]?>$/.test(sign);
        this.#space();
        if (!/[\n;|&)}]/.test(this.at()) && this.at()) {
          const from = this.pos;
          const { text } = this.#word();
          const nowhere = /^\$null$/i.test(this.src.slice(from, this.pos));
          if (over && !nowhere) this.overwrites.push(text);
          else if (/^[\d*]?>>$/.test(sign) && !nowhere) this.appends.push(text);
        }
      } else if (c === '<') {
        this.unsure = true;
        this.pos++;
      } else if (mode === 'expression') {
        // What is assigned, and what a foreach goes over, may be a command.
        const op = /^(\?\?|[-+*/%])?=(?!=)/.exec(this.src.slice(this.pos, this.pos + 4));
        if (op) {
          this.pos += op[0].length;
          mode = 'start';
        } else if (this.#word(true).text.toLowerCase() === 'in') mode = 'start';
        else if (/[=,]/.test(this.at()) && this.src[this.pos] === ',') this.pos++;
      } else if (mode === 'start' && !called && this.#startsExpression(c)) {
        mode = 'expression';
        this.#word(true);
      } else {
        const at = this.pos;
        const word = this.#word();
        const written = this.src.slice(at, this.pos).toLowerCase();
        if (this.pos === at) {
          this.unsure = true;
          this.pos++;
        } else if (mode === 'block') {
          // A name or a condition's word: not a command.
        } else if (mode === 'start' && !called && PS_BLOCKS.has(written)) {
          mode = 'block';
          params = written === 'param';
        } else if (mode === 'start' && !called && PS_LEADS.has(written)) mode = 'start';
        // key = value, in a hash table.
        else if (written === '=' && command.words.length === 1) {
          command = { words: [] };
          mode = 'start';
        } else if (written === '--%') {
          const rest = /^[^\n|]*/.exec(this.src.slice(this.pos))?.[0] ?? '';
          this.pos += rest.length;
          for (const text of rest.split(/[ \t\r]+/).filter(Boolean)) {
            add({ text: text.replace(/"/g, '').replace(/%\w+%/g, ANY), glob: false });
          }
        } else add(word);
      }
    }
  }

  /** A value, not a command's name: PowerShell runs one of these only after `&` or `.`. */
  #startsExpression(c: string): boolean {
    if (PS_SINGLE.test(c) || PS_DOUBLE.test(c)) return true;
    return /[$[@!+,\d-]/.test(c) && !/^\d+[a-z]/i.test(this.src.slice(this.pos, this.pos + 20));
  }

  #space(): void {
    for (;;) {
      const c = this.at();
      if (c === ' ' || c === '\t' || c === '\r' || c === '\u00A0') this.pos++;
      else if (c === '`' && /^`\r?\n/.test(this.src.slice(this.pos, this.pos + 3))) {
        this.pos += this.at(1) === '\r' ? 3 : 2;
      } else return;
    }
  }

  #word(expression = false): ShellWord {
    let text = '';
    for (;;) {
      const c = this.at();
      if (c === '' || /[\s;|&(){}<>]/.test(c) || (expression && /[=,]/.test(c) && text)) {
        return { text, glob: false };
      }
      if (
        c === '@' &&
        !text &&
        /^@['"\u2018-\u201E]\s*\n/.test(this.src.slice(this.pos, this.pos + 40))
      ) {
        const double = PS_DOUBLE.test(this.at(1));
        this.until('\n');
        const at = this.pos;
        const close = double ? /\n[ \t]*["\u201C-\u201E]@/ : /\n[ \t]*['\u2018-\u201B]@/;
        const stop = close.exec(`\n${this.src.slice(at)}`);
        if (!stop) this.unsure = true;
        const body = stop ? this.src.slice(at, at + Math.max(0, stop.index - 1)) : '';
        this.pos = stop ? at + stop.index - 1 + stop[0].length : this.src.length;
        text += double ? this.#expanded(body) : body;
      } else if (c === '@' && !text && /[\w]/.test(this.at(1))) {
        // Splatting: any number of arguments.
        this.pos++;
        while (/[\w:]/.test(this.at()) && this.at()) this.pos++;
        text += MANY;
      } else if (PS_SINGLE.test(c)) {
        this.pos++;
        for (;;) {
          const d = this.at();
          if (d === '') {
            this.unsure = true;
            break;
          }
          this.pos++;
          if (PS_SINGLE.test(d)) {
            if (!PS_SINGLE.test(this.at()) || !this.at()) break;
            this.pos++;
          }
          text += d;
        }
      } else if (PS_DOUBLE.test(c)) {
        this.pos++;
        text += this.#quoted(true);
      } else if (c === '`') {
        text += this.#escape();
      } else if (c === '$') {
        text += this.#dollar() ? MANY : '$';
      } else {
        text += c;
        this.pos++;
      }
    }
  }

  #escape(): string {
    const next = this.at(1);
    this.pos += 2;
    if (next === 'n') return '\n';
    return /[0abefrtuv]/.test(next) ? ANY : next;
  }

  #quoted(close: boolean): string {
    let text = '';
    for (;;) {
      const c = this.at();
      if (c === '') {
        if (close) this.unsure = true;
        return text;
      }
      if (close && PS_DOUBLE.test(c)) {
        this.pos++;
        if (!this.at() || !PS_DOUBLE.test(this.at())) return text;
        text += '"';
        this.pos++;
      } else if (c === '`') text += this.#escape();
      else if (c === '$') text += this.#dollar() ? ANY : '$';
      else {
        text += c;
        this.pos++;
      }
    }
  }

  #expanded(body: string): string {
    const inner = new PowerShellReader(body);
    inner.steps = this.steps;
    inner.depth = this.depth + 1;
    if (inner.depth > MAX_DEPTH) throw new TooMuch();
    const text = inner.#quoted(false);
    this.steps = inner.steps;
    this.commands.push(...inner.commands);
    this.overwrites.push(...inner.overwrites);
    this.appends.push(...inner.appends);
    this.calls.push(...inner.calls);
    this.unsure ||= inner.unsure;
    return text;
  }

  /** Past a variable or `$(...)`; false for a plain `$`. */
  #dollar(): boolean {
    if (this.at(1) === '(') {
      this.pos += 2;
      this.nest(() => this.list(')'));
      return true;
    }
    if (this.at(1) === '{') {
      this.pos += 2;
      this.until('}');
      return true;
    }
    this.pos++;
    if (!/[\w$?^]/.test(this.at()) || !this.at()) return false;
    this.pos++;
    while (this.at() && (/\w/.test(this.at()) || (this.at() === ':' && /\w/.test(this.at(1))))) {
      this.pos++;
    }
    return true;
  }
}

const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'ash', 'busybox']);
const POWERSHELLS = new Set(['powershell', 'pwsh']);
/** Programs whose arguments are a command, after options of their own. */
const WRAPPERS = new Set(
  'sudo doas env nohup nice ionice time timeout command builtin exec xargs parallel stdbuf setsid watch wsl ssh start npx bunx uvx winpty script flock strace unbuffer chroot su runas busybox'.split(
    ' ',
  ),
);
/** `pnpm exec git push`, `docker run image git push`: the same, after a subcommand. */
const RUNNERS = new Set(
  'npm pnpm yarn bun uv pipx poetry pdm hatch rye bundle docker podman kubectl nix conda mamba mise direnv corepack'.split(
    ' ',
  ),
);
const RUNNER_SUBCOMMANDS = new Set(['exec', 'dlx', 'x', 'run', 'develop', 'shell', 'compose']);
/** PowerShell's own ways to start a program or run a block elsewhere. */
const PS_STARTERS = new Set(
  'start-process saps start invoke-command icm start-job start-threadjob invoke-wmimethod invoke-cimmethod'.split(
    ' ',
  ),
);
/** git's options before its subcommand that take the next word. */
const GIT_VALUE_OPTIONS = new Set(
  '-C -c --git-dir --work-tree --namespace --exec-path --super-prefix --config-env --attr-source'.split(
    ' ',
  ),
);
/** git subcommands whose arguments may be a command. */
const GIT_RUNS = new Set(
  'rebase bisect submodule filter-branch difftool mergetool config for-each-repo'.split(' '),
);

/** A program as rules compare it: the last part of its path, any case, without .exe and the like. */
export const programBase = (text: string): string =>
  (text.split(/[\\/]/).pop() ?? text).toLowerCase().replace(/\.(exe|cmd|bat|ps1|com)$/, '');

/** The commands `command` would run. */
export function shellParts(command: string, shell: Shell): ShellParts {
  const out: ShellParts = {
    ...{ parts: [], opaque: [], overwrites: [], appends: [] },
    ...{ fed: false, unsure: false, looked: 0 },
  };
  try {
    follow(command, shell, out, 0, true);
  } catch {
    // Too long or too deep to follow, or a mistake here: never a command let past in silence.
    out.unsure = true;
  }
  return out;
}

function follow(code: string, shell: Shell, out: ShellParts, depth: number, sure: boolean): void {
  if (depth > MAX_DEPTH) throw new TooMuch();
  // Marks of its own in the text would read as unknown words: true, as nobody types them.
  const reader = shell === 'bash' ? new BashReader(code) : new PowerShellReader(code);
  try {
    reader.list('');
  } finally {
    // What was found before it became too much still counts.
    out.unsure ||= reader.unsure;
    out.overwrites.push(...reader.overwrites);
    out.appends.push(...reader.appends);
    if (reader instanceof PowerShellReader) out.opaque.push(...reader.calls);
    for (const { words, stdin } of reader.commands) {
      out.fed ||= stdin !== undefined;
      look(words, 0, stdin, shell, out, depth + 1, sure);
    }
  }
}

/** Code a wrapper hands to a shell. An outer variable in it could be any code at all. */
function run(code: string, shell: Shell, out: ShellParts, depth: number, sure: boolean): void {
  if (UNKNOWN.test(code)) out.unsure = true;
  follow(code, shell, out, depth, sure);
}

/** One command, and what it runs in turn. */
function look(
  words: readonly ShellWord[],
  from: number,
  stdin: string | undefined,
  shell: Shell,
  out: ShellParts,
  depth: number,
  sure: boolean,
): void {
  out.looked += words.length - from;
  if (depth > MAX_DEPTH || out.parts.length > MAX_PARTS || out.looked > MAX_LOOKED) {
    throw new TooMuch();
  }
  const anyCase = shell === 'powershell';
  out.parts.push({ words, from, sure, anyCase });
  const name = programBase(words[from]?.text ?? '');
  const text = (i: number) => words[i]?.text ?? '';
  const joined = (i: number) =>
    words
      .slice(i)
      .map((w) => w.text)
      .join(' ');
  const last = words.length;
  const script = (i: number) => look(words, i, stdin, shell, out, depth + 1, sure);
  /** Each word on from `start` as the command it may be: surely, after options alone. */
  const scan = (start: number, given = words) => {
    let plain = true;
    for (let i = start; i < given.length; i++) {
      const word = given[i]?.text ?? '';
      // What xargs adds at the end is its program's argument.
      if (given !== words && i === given.length - 1 && word === MANY) return;
      if (/\s/.test(word)) out.opaque.push(word);
      const option =
        /^[-+/]\w*|^\w+=|^\d+(\.\d+)?[smhd]?$|^--/.test(word) && !/^\/\w+\//.test(word);
      if (!option) {
        const here = sure && plain;
        // An argument only the shell knows is a command only where one is due.
        if (here || !UNKNOWN.test(word)) {
          const inner = programBase(word);
          if (isWrapper(inner, shell)) {
            look(given, i, stdin, shell, out, depth + 1, here);
            return;
          }
          look(given, i, stdin, shell, out, depth + 1, here);
        }
        // The next is a command only if this one was an option's value (-u root, not -n1).
        if (i === start || !/^-([a-z]+|-[\w-]+)$/i.test(given[i - 1]?.text ?? '')) plain = false;
      }
    }
  };

  if (SHELLS.has(name) && name !== 'busybox') {
    let code = false;
    for (let i = from + 1; i < last; i++) {
      const word = text(i);
      if (/^--(version|help)$/.test(word)) return;
      if (/^[-+]/.test(word) && word !== '-' && word !== '--') {
        if (/^-[a-z]*c/i.test(word)) code = true;
        else if (/^([-+][oO]|--rcfile|--init-file)$/.test(word)) i++;
        // -s: the script is what it reads.
        else if (/^-[a-z]*s/.test(word)) break;
        continue;
      }
      if (word === '-' || word === '--') continue;
      if (code) run(word, 'bash', out, depth, sure);
      else script(i);
      return;
    }
    if (stdin === undefined) out.unsure = true;
    else run(stdin, 'bash', out, depth, sure);
  } else if (POWERSHELLS.has(name)) {
    for (let i = from + 1; i < last; i++) {
      const option = /^[-/](\w+)$/.exec(text(i))?.[1]?.toLowerCase();
      if (option === undefined) {
        if (text(i) === '-') break;
        // Windows PowerShell takes a bare argument as a command, pwsh as a script's file.
        if (name === 'pwsh' && !/\s/.test(text(i))) script(i);
        else run(joined(i), 'powershell', out, depth, sure);
        return;
      }
      if (/^(version|help|v|h)$/.test(option) && i === last - 1) return;
      if ('command'.startsWith(option) || option === 'commandwithargs' || option === 'cwa') {
        if (i + 1 >= last || text(i + 1) === '-') break;
        run(joined(i + 1), 'powershell', out, depth, sure);
        return;
      }
      if ('file'.startsWith(option)) {
        if (i + 1 < last) script(i + 1);
        return;
      }
      if ('encodedcommand'.startsWith(option) || option === 'ec') {
        out.unsure = true;
        return;
      }
      if (!/^(no\w*|sta|mta|i|interactive|l|login|nop)$/.test(option)) i++;
    }
    if (stdin === undefined) out.unsure = true;
    else run(stdin, 'powershell', out, depth, sure);
  } else if (name === 'cmd') {
    const code = joined(from + 1);
    out.opaque.push(code);
    if (/[\^%]/.test(code) || !/(^|\s)\/{1,2}[ck]/i.test(code)) out.unsure = true;
    scan(from + 1);
  } else if (name === 'eval') {
    if (from + 1 < last) run(joined(from + 1), 'bash', out, depth, sure);
  } else if (shell === 'powershell' && (name === 'iex' || name === 'invoke-expression')) {
    const code = joined(from + 1).replace(/^-command\s+/i, '');
    if (code) run(code, 'powershell', out, depth, sure);
    else out.unsure = true;
  } else if (name === 'source' || (words[from]?.text === '.' && from + 1 < last)) {
    script(from + 1);
  } else if (shell === 'powershell' && PS_STARTERS.has(name)) {
    out.opaque.push(joined(from + 1));
    if (/^start|^saps/.test(name) && UNKNOWN.test(text(from + 1))) out.unsure = true;
  } else if (name === 'find' || name === 'fd') {
    for (let i = from + 1; i < last; i++) {
      if (!/^(-(exec|ok)(dir)?|-x|-X|--exec(-batch)?)$/.test(text(i))) continue;
      let stop = i + 1;
      while (stop < last && text(stop) !== ';' && text(stop) !== '+') stop++;
      const inner = withInput(words.slice(i + 1, stop), '{}');
      if (stop > i + 1) look(inner, 0, undefined, shell, out, depth + 1, sure);
      i = stop;
    }
  } else if (isWrapper(name, shell)) {
    // `command -v git` only looks it up.
    if (name === 'command' && /^-[vV]$/.test(text(from + 1))) return;
    if (name === 'xargs' || name === 'parallel') scan(1, withInput(words.slice(from)));
    else scan(from + 1);
  } else if (
    RUNNERS.has(name) &&
    words.slice(from + 1, from + 6).some((w) => RUNNER_SUBCOMMANDS.has(w.text))
  ) {
    const at = words.findIndex((w, i) => i > from && RUNNER_SUBCOMMANDS.has(w.text));
    scan(at + 1);
  } else if (runtimeName(words[from]?.text ?? '')) {
    const texts = words.slice(from).map((w) => w.text);
    if (runsInlineCode(texts)) out.opaque.push(texts.join(' '));
    // Code from a here-document, or from a pipe, whose text is not here to read.
    if (stdin !== undefined) out.opaque.push(stdin);
    else if (texts.length === 1 || texts.at(-1) === '-') out.unsure = true;
  } else if (/^[gmn]?awk$/.test(name)) {
    if (/system|\||getline/.test(joined(from + 1))) out.opaque.push(joined(from + 1));
  } else if (name === 'sed') {
    // Its e command, or s///e, runs what it is given.
    if (words.slice(from + 1).some((w) => /(^|[;\d\s$])e(\s|$)|[^\w\s]\w*e\w*$/.test(w.text))) {
      out.opaque.push(joined(from + 1));
    }
  } else if (name === 'trap') {
    const code = text(from + 1) === '--' ? from + 2 : from + 1;
    if (last - code > 1) run(text(code), 'bash', out, depth, sure);
  } else if (/^((set|new)-)?alias$|^[sn]al$/.test(name)) {
    // What is typed after the new name is not known.
    out.opaque.push(`${joined(from + 1)} ${ANY}`);
  } else if (name === 'git') {
    let i = from + 1;
    while (/^-/.test(text(i))) {
      if (text(i) === '-c' || text(i).startsWith('--config-env')) {
        // alias.x=push names git's own subcommand.
        out.opaque.push(`git ${text(i + 1)}`);
      }
      i += GIT_VALUE_OPTIONS.has(text(i)) ? 2 : 1;
    }
    // git -C folder push is git push.
    if (i > from + 1 && i < last) {
      const plain = [words[from] as ShellWord, ...words.slice(i)];
      out.parts.push({ words: plain, from: 0, sure, anyCase });
    }
    if (GIT_RUNS.has(text(i).toLowerCase())) {
      out.opaque.push(`git ${joined(i + 1)}`);
    }
  }
}

/** The command xargs, parallel, or find -exec runs, with what it is given marked unknown. */
function withInput(words: readonly ShellWord[], mark?: string): ShellWord[] {
  const named = words.findIndex((w) => /^(-I|-i|--replace)/.test(w.text));
  const own = (words[named]?.text ?? '').replace(/^(-I|-i|--replace=?)/, '');
  const place =
    mark ?? (own || (/^-I$/.test(words[named]?.text ?? '') && words[named + 1]?.text) || '{}');
  const listed = words.findIndex((w) => /^:::/.test(w.text));
  const out = words.map((w, i) =>
    i > named &&
    !(named >= 0 && w.text === place && i === named + 1 && !own) &&
    w.text.includes(place)
      ? { ...w, text: w.text.split(place).join(MANY) }
      : w,
  );
  if (listed < 0) return [...out, { text: MANY, glob: false }];
  // parallel's own arguments after ::: may be the commands themselves.
  return [...out.slice(0, listed), { text: MANY, glob: false }, ...out.slice(listed + 1)];
}

const isWrapper = (name: string, shell: Shell): boolean =>
  WRAPPERS.has(name) && !(shell === 'powershell' && PS_STARTERS.has(name));

/** Whether a program only runs what it is given, so what it runs says more than its name. */
export const runsWhatItIsGiven = (name: string): boolean =>
  SHELLS.has(name) ||
  POWERSHELLS.has(name) ||
  WRAPPERS.has(name) ||
  PS_STARTERS.has(name) ||
  /^(cmd|eval|iex|invoke-expression|source|\.)$/.test(name);

/** A rule's command as its words, or null when it is not one plain command. */
export function plainWords(match: string): string[] | null {
  const trimmed = match.trim();
  if (!trimmed || /[;&|`$<>(){}\r\n\uE000\uE001]/.test(trimmed)) return null;
  const words: string[] = [];
  let word = '';
  let has = false;
  let quote = '';
  for (const c of `${trimmed} `) {
    if (quote) {
      if (c === quote) quote = '';
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      has = true;
    } else if (c === ' ' || c === '\t') {
      if (has) words.push(word);
      word = '';
      has = false;
    } else {
      word += c;
      has = true;
    }
  }
  if (quote || !words[0] || /^\w+=/.test(words[0]) || !programBase(words[0])) return null;
  return words;
}

/** Whether a word with unknown parts could be `wanted`. */
function couldBe(text: string, wanted: string): boolean {
  const pieces = text.split(/[\uE000\uE001]+/);
  const [first = ''] = pieces;
  const tail = pieces.length > 1 ? (pieces.at(-1) ?? '') : '';
  if (!wanted.startsWith(first) || !wanted.slice(first.length).endsWith(tail)) return false;
  let at = first.length;
  for (const piece of pieces.slice(1, -1)) {
    const i = wanted.indexOf(piece, at);
    if (i < 0) return false;
    at = i + piece.length;
  }
  return at <= wanted.length - tail.length;
}

/** A shell wildcard against one word, as a pattern of its characters. */
function globCouldBe(text: string, wanted: string): boolean {
  // Only what is before its first wildcard is compared: [..] and {..} are not followed.
  return wanted.startsWith(text.slice(0, text.search(/[*?[]/)));
}

/** Whether a part is what a rule names: 'maybe' when only the shell could tell. */
export function partMatches(rule: readonly string[], part: ShellPart): 'yes' | 'maybe' | 'no' {
  const { words, from, sure, anyCase } = part;
  const program = words[from];
  const wanted = rule[0];
  if (!program || wanted === undefined) return 'no';
  let certain = sure;
  const base = programBase(program.text);
  const name = programBase(wanted);
  if (base !== name) {
    const possible = UNKNOWN.test(base)
      ? couldBe(base, name)
      : program.glob && globCouldBe(base, name);
    if (!possible) return 'no';
    if (base.includes(MANY)) return 'maybe';
    certain = false;
  } else if (/[\\/]/.test(wanted)) {
    // A rule that names a path: the same name elsewhere may be the same file.
    const spelled = (p: string) =>
      p
        .replace(/\\/g, '/')
        .replace(/^(\.\/)+/, '')
        .toLowerCase();
    if (spelled(program.text) !== spelled(wanted)) certain = false;
  }
  for (let i = 1; i < rule.length; i++) {
    const want = rule[i] as string;
    const word = words[from + i];
    if (!word) return 'no';
    const fold = anyCase || (i === 1 && WITH_SUBCOMMAND.has(name));
    const [a, b] = fold ? [word.text.toLowerCase(), want.toLowerCase()] : [word.text, want];
    if (a === b) continue;
    const many = a.indexOf(MANY);
    if (many >= 0) return b.startsWith(a.slice(0, many)) ? 'maybe' : 'no';
    if (UNKNOWN.test(a) ? couldBe(a, b) : word.glob && globCouldBe(a, b)) {
      certain = false;
      continue;
    }
    // An option before the subcommand (npm --prefix app publish): which word is its value is not
    // known. git's own are taken out in look().
    if (
      i === 1 &&
      name !== 'git' &&
      a.startsWith('-') &&
      !b.startsWith('-') &&
      WITH_SUBCOMMAND.has(name)
    ) {
      return words.slice(from + 2).some((w) => w.text.toLowerCase() === b || UNKNOWN.test(w.text))
        ? 'maybe'
        : 'no';
    }
    return 'no';
  }
  return certain ? 'yes' : 'maybe';
}

/** Whether code that is not followed names every word of a rule, so it may run that. */
export function mentions(text: string, rule: readonly string[]): boolean {
  const low = text.toLowerCase();
  const [program = '', ...rest] = rule;
  const name = programBase(program);
  for (let i = low.indexOf(name); i >= 0; i = low.indexOf(name, i + 1)) {
    const inWord = (c: string | undefined) => c !== undefined && /[\w-]/.test(c);
    if (inWord(low[i - 1]) || inWord(low[i + name.length])) continue;
    return UNKNOWN.test(low) || rest.every((w) => low.includes(w.toLowerCase()));
  }
  return false;
}
