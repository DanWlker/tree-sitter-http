/**
 * @file HTTP grammar for tree-sitter
 * @author DanWlker <danielhee2@gmail.com>
 * @license MIT
 *
 * Line-oriented and modal like ijhttp's lexer: what a line means depends on where it is.
 *
 * - Before the request line: comments, `# @directive`s, `@var = value`, `import`, `run`,
 *   `= {% %}` (common script) and `< {% %}` (pre-request script).
 * - After the request line, every line up to the first blank line is a header.
 *   Comments are skipped. A header needs a colon (spec §3.2.2): a line without one is an error.
 * - After the blank line it's the body, until a `> ` handler, `>> ` / `>>! ` redirect,
 *   `<> ` diff, or `###`. In the body, `#` and `//` lines are text.
 *
 * The body is kept as text with variables and `< file` inputs. In a `WEBSOCKET` request it also
 * has `===` message separators; elsewhere a `===` line is text, as the spec says (§3.2.3).
 * Whether it is multipart or form-urlencoded comes from `Content-Type`, so that's decided
 * by the code that reads the tree, not here.
 */

/// <reference types="tree-sitter-cli/dsl" />
// @ts-check

const PREC = {
  REQUEST_LINE: 2, // method and HTTP version beat a URL chunk
  LINE_START: 3, // `@`, `<`, `>`, `>>`, `<>`, `=`, `===`, import, run beat text
  BRACE: 4, // `{{` and `{%` beat a lone `{`
  COMMENT: 5,
  DIRECTIVE: 6, // `# @name` beats a plain comment
  SEPARATOR: 10, // `###` beats everything, even in a body
};

// shortcut: every line must end in a newline, including the last. Readers append one if the
// file lacks it. An external scanner could end the last line at EOF if editors ever need it.
const NL = token(choice("\n", "\r\n", "\r"));
// The spec's whitespace: space, tab and form feed (§2.3).
const WS = /[ \t\f]+/;

/** `name = value`, shared by `@name = value` lines and `run` overrides. */
const assignment = (/** @type {RuleOrLiteral} */ name, /** @type {RuleOrLiteral} */ value) => [
  field("name", name),
  optional(WS),
  "=",
  optional(field("value", value)),
];

/** A request: its request line, headers, body and response lines. */
const requestOf = (
  /** @type {GrammarSymbols<string>} */ $,
  /** @type {RuleOrLiteral} */ requestLine,
  /** @type {RuleOrLiteral} */ body,
) =>
  seq(
    requestLine,
    repeat(choice(alias($._request_comment, $.comment), field("header", $.header))),
    optional(
      seq(
        repeat1($._blank_line),
        optional(field("body", body)),
        // Comments only after a handler or redirect: in the body they're text.
        optional(
          choice(
            seq(
              $._response_item,
              repeat(choice($._response_item, alias($._request_comment, $.comment), $._blank_line)),
              optional(field("handler", alias($._unclosed_handler, $.response_handler))),
            ),
            field("handler", alias($._unclosed_handler, $.response_handler)),
          ),
        ),
      ),
    ),
  );

/** A body: its lines, with blank lines inside or after it. */
const bodyOf = (/** @type {RuleOrLiteral} */ line) =>
  prec.right(seq(line, repeat(choice(line, prec(1, NL)))));

// One character of a script, or a run of `%` not followed by `}`, within a line.
const SCRIPT_CHAR = String.raw`[^%\r\n]|%+[^%}\r\n]`;

// A path where ijhttp doesn't substitute {{variables}} (import, `< file` in a body, `< file.js`,
// `> file.js`): `{{` is an error, a single `{` is text. Only `>>` / `>>!` paths take variables.
const PLAIN_PATH = /([^\r\n{]|\{[^\r\n{])+\{?/;

/** A keyword or marker at the start of a line, including the whitespace after it. */
const lineStart = (/** @type {RegExp} */ re, /** @type {string} */ name) =>
  alias(token(prec(PREC.LINE_START, re)), name);

export default grammar({
  name: "http",

  extras: (_) => [],

  conflicts: ($) => [
    // After a URL line, its newline may end the request line or lead to an indented continuation
    // line. Only the line after the newline tells, and LR looks one token ahead, so GLR tries both.
    [$.url],
    // A comment or blank line before the first request may sit between `import` / `=` lines or
    // start the first section; only a later line tells, so GLR tries both (see `document`).
    [$.document],
    [$.document, $._item],
    [$._item],
  ],

  rules: {
    // ijhttp's order: `import` lines, then `=` scripts, then the first section. Anything else is
    // a parse error, here and after a `###`. Comments may sit anywhere among them; when a
    // comment could go either way, it goes to the section (prec.dynamic), so the comments
    // right before the first request belong to it.
    document: ($) =>
      seq(
        repeat(choice($._blank_line, prec.dynamic(-1, $.comment), $.import)),
        repeat(choice($._blank_line, prec.dynamic(-1, $.comment), $.common_script)),
        choice(
          seq(optional(alias($._first_section, $.section)), repeat($.section)),
          // An unclosed `= {%` runs to the next `###`.
          seq(alias($._unclosed_common, $.common_script), repeat($.section)),
        ),
      ),

    // Only the first section may start without `###`.
    _first_section: ($) =>
      choice(seq(repeat1($._item), optional($._section_end)), $._section_end),

    section: ($) =>
      seq($.separator, repeat($._item), optional($._section_end)),

    // A request, or a `< {%` still being typed: unclosed, it runs to the next `###`, so nothing
    // can follow it in its section.
    _section_end: ($) =>
      choice($.request, alias($._unclosed_pre_request, $.pre_request_script)),

    separator: ($) =>
      seq(
        token(prec(PREC.SEPARATOR, /###+[ \t\f]*/)),
        optional(field("name", $.separator_name)),
        NL,
      ),
    separator_name: (_) => /[^\r\n]+/,

    _item: ($) =>
      choice(
        $._blank_line,
        $.comment,
        $.directive,
        $.file_variable,
        $.run,
        $.pre_request_script,
      ),

    // One token with its newline: as `optional(WS) NL`, the whitespace token won over an indented
    // first body line (`\t{`), losing the indent or failing to parse.
    _blank_line: (_) => token(/[ \t\f]*(\r?\n|\r)/),

    // A `# @…` line that isn't shaped like a directive (`# @todo: x`, `# @`) is a comment, not an
    // error. It shares the directive's `# @` token; the next token decides. ijhttp differs: it
    // reads `# @name: x` as a directive whose value is `: x`.
    comment: ($) =>
      seq(
        choice(
          token(prec(PREC.COMMENT, /(#|\/\/)[^\r\n]*/)),
          seq($._directive_start, optional($._not_a_directive)),
        ),
        NL,
      ),
    // Longer than a bare name whenever it matches, so it wins only when the name is followed
    // by something a directive can't have, like `:` or `(`.
    _not_a_directive: (_) =>
      /[A-Za-z0-9_.-]+[^A-Za-z0-9_.\-\s=][^\r\n]*|[^A-Za-z0-9_.\-\r\n][^\r\n]*/,
    _directive_start: (_) => token(prec(PREC.DIRECTIVE, /(#|\/\/)[ \t\f]*@/)),

    // After the request line every `#` / `//` line is a comment, `# @name x` included:
    // directives go above the request (docs), and ijhttp ignores them among headers.
    _request_comment: ($) =>
      seq(
        choice(
          token(prec(PREC.COMMENT, /(#|\/\/)[^\r\n]*/)),
          seq($._directive_start, optional(/[^\r\n]+/)),
        ),
        NL,
      ),

    // # @name value, # @name = value, # @no-redirect, # @timeout 2 m
    directive: ($) =>
      seq(
        $._directive_start,
        field("name", $.directive_name),
        optional(
          seq(
            token(prec(1, /[ \t\f]*=[ \t\f]*|[ \t\f]+/)),
            optional(field("value", $.directive_value)),
          ),
        ),
        NL,
      ),
    directive_name: (_) => /[A-Za-z0-9_.-]+/,
    directive_value: (_) => /[^\r\n]+/,

    // @name = value
    file_variable: ($) =>
      seq(lineStart(/@/, "@"), ...assignment($.variable_name, $.value), NL),
    variable_name: (_) => /[^\s=]+/,

    // No {{variables}} in import paths or run targets: ijhttp looks for a file literally named
    // `{{f}}`.
    import: ($) =>
      seq(
        lineStart(/import[ \t\f]+/, "import"),
        field("path", alias(PLAIN_PATH, $.path)),
        NL,
      ),

    // run ./file.http | run #Request name (@a=1, @b={{x}},)
    run: ($) =>
      seq(
        lineStart(/run[ \t\f]+/, "run"),
        field("target", $.run_target),
        optional(
          seq(
            // The spaces live inside the punctuation tokens: fewer parse states. Aliased so
            // the tree (and highlight queries) still see "(", "," and ")".
            alias(/\([ \t\f]*/, "("),
            optional(
              seq(
                $.run_override,
                repeat(seq(alias(/[ \t\f]*,[ \t\f]*/, ","), $.run_override)),
              ),
            ),
            alias(/\)[ \t\f]*/, ")"),
          ),
        ),
        NL,
      ),
    run_target: (_) => /([^\r\n({]|\{[^\r\n({])+\{?/,
    // Name and value also stop at `,` and `)`. ijhttp ends the list at the first `)` and
    // drops the rest, and ignores every override when a value holds a bare comma.
    run_override: ($) =>
      seq(
        "@",
        ...assignment(
          alias(/[^\s=,)]+/, $.variable_name),
          alias(repeat1(choice(token(/[^\r\n,){]+/), "{", $.variable)), $.value),
        ),
      ),

    // = {% shared code %}. No file form: ijhttp's parser has `= file.js`, but its lexer never
    // reads a path after `=`, and the docs only show `={% import … %}`.
    common_script: ($) =>
      seq(lineStart(/=[ \t\f]*/, "="), $.script, optional(WS), NL),

    // < {% code %}  or  < file.js, before the request line. The space is required: ijhttp
    // reads `<{%` as the request's URL.
    pre_request_script: ($) =>
      seq(lineStart(/<[ \t\f]+/, "<"), $._script_or_path, NL),

    _script_or_path: ($) =>
      choice(seq($.script, optional(WS)), field("path", alias(PLAIN_PATH, $.path))),

    script: ($) =>
      seq(
        token(prec(PREC.BRACE, "{%")),
        optional(field("body", $.script_body)),
        "%}",
      ),
    // Up to the first `%}`, as in ijhttp. A script ending in `%` (`7 %%}`) is an error here,
    // and a JS syntax error in ijhttp. Read a line at a time so a line starting with `###` ends
    // it: the spec (§3.2.4) bars `###` in a script, and an unclosed `{%` then stops at the next
    // `###` (see unclosed_script) instead of running on to the next request's `%}`.
    script_body: ($) =>
      choice(
        seq($._script_text, repeat(seq($._script_newline, optional($._script_line)))),
        repeat1(seq($._script_newline, optional($._script_line))),
      ),
    // Text up to the end of the line or `%}`.
    _script_text: (_) => new RegExp(`(${SCRIPT_CHAR})+`),
    // Any `%`s at the end of a line go with its newline, so `%}` is never split.
    _script_newline: (_) => /%*(\r?\n|\r)/,
    // Like _script_text, but can't start with `###`: no script token matches it, so it's an error.
    _script_line: (_) =>
      new RegExp(
        `(##?[^#%\\r\\n]|##?%+[^%}\\r\\n]|[^#%\\r\\n]|%+[^%}\\r\\n])(${SCRIPT_CHAR})*|##?`,
      ),

    // `WEBSOCKET` requests get their own body, the only one with `===` message separators.
    request: ($) =>
      prec.right(
        choice(
          requestOf($, $._request_line, $.body),
          requestOf($, $._websocket_request_line, alias($._websocket_body, $.body)),
        ),
      ),

    // Its own hidden rule so its optional parts aren't repeated in every later state of
    // `request` (336 → 246 states). The fields still land on `request`.
    _request_line: ($) =>
      seq(optional(field("method", $.method)), $._request_target),
    _websocket_request_line: ($) =>
      seq(
        // Beats the general method token, which matches the same text.
        field("method", alias(token(prec(PREC.REQUEST_LINE + 1, /WEBSOCKET[ \t\f]+/)), $.method)),
        $._request_target,
      ),
    _request_target: ($) =>
      seq(
        field("url", $.url),
        optional(seq(WS, field("version", $.http_version))),
        optional(seq(WS, $.unexpected_text)),
        optional(WS),
        NL,
      ),

    _response_item: ($) =>
      choice(
        field("handler", $.response_handler),
        field("output", $.output_file),
      ),

    // Any word of uppercase letters, as in ijhttp (`PURGE` works; `get`, `M-SEARCH` and
    // `FOO2` are URLs). The spec's `method required-whitespace` is one token, so
    // `GETTER.com/x` (no method, which the spec says means GET) stays a URL. The node's text
    // ends in that whitespace.
    method: (_) => token(prec(PREC.REQUEST_LINE, /[A-Z]+[ \t\f]+/)),

    // Any `HTTP/<version>` with an optional `(mode)`, like `HTTP/2 (Prior Knowledge)`.
    // Which versions are supported is up to the client: httpog checks them when it runs the
    // request.
    http_version: (_) =>
      token(prec(PREC.REQUEST_LINE, /HTTP\/[0-9][^\s]*( \([^)\r\n]*\))?/)),

    // Anything after the URL that isn't a version, such as the `b` in `GET http://h/a b`. The
    // reader reports it. As a node rather than a parse error, it keeps error recovery from
    // swallowing the next `###` (decision 5).
    unexpected_text: (_) => /[^\s][^\r\n]*/,

    // The URL has no spaces (spec §3.2.1): in `GET http://h/a b`, `b` is unexpected_text.
    // ijhttp would send `a%20b`. Indented lines continue it.
    url: ($) => seq($._url_line, repeat(seq(optional(WS), NL, WS, $._url_line))),
    _url_line: ($) => repeat1(choice(token(/[^\s{]+/), "{", $.variable)),

    header: ($) =>
      seq(
        field("name", $.header_name),
        optional(WS),
        ":",
        optional(field("value", $.value)),
        NL,
      ),
    header_name: (_) => /[^\s:]([^:\r\n]*[^\s:])?/,

    // Body text keeps every character, variables included. It starts at the first non-blank
    // line, and blank lines inside or after it belong to it. Trailing blank lines are the
    // reader's to trim.
    body: ($) => bodyOf($._body_line),
    _body_line: ($) =>
      choice(seq(repeat1($._text_part), NL), field("input", $.input_file)),
    _websocket_body: ($) =>
      bodyOf(choice($._body_line, $.message_separator)),

    // < ./file.json, inside a body
    input_file: ($) =>
      seq(lineStart(/<[ \t\f]+/, "<"), field("path", alias(PLAIN_PATH, $.path)), NL),

    // WebSocket messages: a line that is only `===`, or `=== <action>` such as
    // `=== wait-for-server`. The reader checks the action: ijhttp only knows `wait-for-server`,
    // and for anything else sends `=== ` and silently drops the rest of the body. `===text`
    // with no space is body text, as in ijhttp. ijhttp also treats `===` lines as separators in
    // other requests' bodies, joining them to the line before; we don't.
    message_separator: ($) =>
      choice(
        // The newline is in the token: with no lookahead, it's how "only `===` on the line" is
        // said; a separate NL would let `===` win over the body text `===text`.
        lineStart(/===[ \t\f]*(\r?\n|\r)/, "==="),
        seq(
          lineStart(/===[ \t\f]+/, "==="),
          field("action", $.message_action),
          NL,
        ),
      ),

    message_action: (_) => /[^\r\n]+/,

    // `> {%`, `< {%` or `= {%` with no `%}` before the next `###` or the end of the file. Only
    // allowed where nothing can follow it, so the next request still parses while a script is
    // being typed; the reader reports it.
    _unclosed_handler: ($) => seq(lineStart(/>[ \t\f]+/, ">"), $.unclosed_script),
    _unclosed_pre_request: ($) => seq(lineStart(/<[ \t\f]+/, "<"), $.unclosed_script),
    _unclosed_common: ($) => seq(lineStart(/=[ \t\f]*/, "="), $.unclosed_script),
    unclosed_script: ($) =>
      seq(token(prec(PREC.BRACE, "{%")), optional(field("body", $.script_body))),

    response_handler: ($) =>
      seq(lineStart(/>[ \t\f]+/, ">"), $._script_or_path, NL),

    output_file: ($) =>
      seq(
        choice(lineStart(/>>![ \t\f]+/, ">>!"), lineStart(/>>[ \t\f]+/, ">>")),
        field("path", $.path),
        NL,
      ),

    value: ($) => repeat1($._text_part),
    path: ($) => repeat1($._text_part),
    _text_part: ($) => choice(token(/[^\r\n{]+/), "{", $.variable),

    // {{name}}, {{$uuid}}, {{$random.integer(1, 10)}}, {{client.['host.url']}}
    // The expression is one token; the reader parses it.
    variable: ($) =>
      seq(
        token(prec(PREC.BRACE, "{{")),
        optional(field("name", $.variable_expression)),
        "}}",
      ),
    variable_expression: (_) => /([^}\r\n]|\}[^}\r\n])+/,
  },
});
