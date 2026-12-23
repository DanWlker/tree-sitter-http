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
 *   Comments are skipped. A line with no colon is a header with no value, as in ijhttp.
 * - After the blank line it's the body, until a `> ` handler, `>> ` / `>>! ` redirect,
 *   `<> ` diff, or `###`. In the body, `#` and `//` lines are text.
 *
 * The body is kept as text with variables, `< file` inputs and `===` message separators.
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

/** A keyword or marker at the start of a line, including the whitespace after it. */
const lineStart = (/** @type {RegExp} */ re, /** @type {string} */ name) =>
  alias(token(prec(PREC.LINE_START, re)), name);

export default grammar({
  name: "http",

  extras: (_) => [],

  conflicts: ($) => [
    // After a URL line and its newline, an indented line continues the URL; a blank line doesn't.
    [$.url],
    // WS inside the URL, before the HTTP version, or trailing.
    [$._url_line],
  ],

  rules: {
    document: ($) =>
      seq(optional(alias($._first_section, $.section)), repeat($.section)),

    // Only the first section may start without `###`.
    // `import` and `=` (common script) parse anywhere before a request. ijhttp only honours
    // them at the top of the file and silently runs nothing otherwise, so the reader reports
    // a misplaced one; that gives a clearer error than a parse failure here.
    _first_section: ($) =>
      choice(seq(repeat1($._item), optional($.request)), $.request),

    section: ($) =>
      seq($.separator, repeat($._item), optional($.request)),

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
        $.import,
        $.run,
        $.common_script,
        $.pre_request_script,
      ),

    _blank_line: (_) => seq(optional(WS), NL),

    comment: (_) =>
      seq(token(prec(PREC.COMMENT, /(#|\/\/)[^\r\n]*/)), NL),

    // # @name value, # @name = value, # @no-redirect, # @timeout 2 m
    directive: ($) =>
      seq(
        token(prec(PREC.DIRECTIVE, /(#|\/\/)[ \t\f]*@/)),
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
      seq(
        lineStart(/@/, "@"),
        field("name", $.variable_name),
        optional(WS),
        "=",
        optional(field("value", $.value)),
        NL,
      ),
    variable_name: (_) => /[^\s=]+/,

    import: ($) =>
      seq(lineStart(/import[ \t\f]+/, "import"), field("path", $.path), NL),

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
                repeat(seq($._run_comma, $.run_override)),
                optional($._run_comma), // trailing comma
              ),
            ),
            alias(/\)[ \t\f]*/, ")"),
          ),
        ),
        NL,
      ),
    // One token for every comma: a separate trailing-comma token clashes with it.
    _run_comma: (_) => alias(/[ \t\f]*,[ \t\f]*/, ","),
    run_target: ($) =>
      repeat1(choice(token(/[^\r\n({]+/), "{", $.variable)),
    run_override: ($) =>
      seq(
        "@",
        field("name", alias(/[^\s=,)]+/, $.variable_name)),
        optional(WS),
        "=",
        optional(
          field(
            "value",
            alias(
              repeat1(choice(token(/[^\r\n,){]+/), "{", $.variable)),
              $.value,
            ),
          ),
        ),
      ),

    // = {% shared code %}  or  = file.js
    common_script: ($) =>
      seq(lineStart(/=[ \t\f]*/, "="), $._script_or_path, NL),

    // < {% code %}  or  < file.js, before the request line
    pre_request_script: ($) =>
      seq(lineStart(/<[ \t\f]*/, "<"), $._script_or_path, NL),

    _script_or_path: ($) =>
      choice(seq($.script, optional(WS)), field("path", $.path)),

    script: ($) =>
      seq(
        token(prec(PREC.BRACE, "{%")),
        optional(field("body", $.script_body)),
        "%}",
      ),
    // Up to the first `%}`, as in ijhttp. A script ending in `%` (`7 %%}`) is an error here,
    // and a JS syntax error in ijhttp.
    script_body: (_) => /([^%]|%+[^%}])+/,

    request: ($) =>
      prec.right(
        seq(
          $._request_line,
          repeat(choice($.comment, $.directive, field("header", $.header))),
          optional(
            seq(
              repeat1($._blank_line),
              optional(field("body", $.body)),
              // Comments only after a handler or redirect: in the body they're text.
              optional(
                seq(
                  $._response_item,
                  repeat(choice($._response_item, $.comment, $._blank_line)),
                ),
              ),
            ),
          ),
        ),
      ),

    // Its own hidden rule so its optional parts aren't repeated in every later state of
    // `request` (336 → 246 states). The fields still land on `request`.
    _request_line: ($) =>
      seq(
        optional(field("method", $.method)),
        field("url", $.url),
        // Dynamic precedence: when the URL could also swallow `HTTP/1.1`, the version wins.
        optional(seq(WS, field("version", prec.dynamic(1, $.http_version)))),
        optional(WS),
        NL,
      ),

    _response_item: ($) =>
      choice(
        field("handler", $.response_handler),
        field("output", $.output_file),
        field("diff", $.difference_file),
      ),

    // The spec's `method required-whitespace`, as one token, so `GETTER.com/x` (no method,
    // which the spec says means GET) stays a URL. The node's text ends in that whitespace.
    method: (_) =>
      token(
        prec(
          PREC.REQUEST_LINE,
          /(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS|TRACE|CONNECT|GRAPHQL|WEBSOCKET|GRPC)[ \t\f]+/,
        ),
      ),

    http_version: (_) =>
      // The spec's `HTTP/` digits `.` digits (§3.2.1), plus ijhttp's `HTTP/2` and
      // `HTTP/2 (Prior Knowledge)`.
      token(prec(PREC.REQUEST_LINE, /HTTP\/[0-9]+(\.[0-9]+)?( \(Prior Knowledge\))?/)),

    // The URL. Spaces are allowed, as in ijhttp. Indented lines continue it.
    url: ($) => seq($._url_line, repeat(seq(NL, WS, $._url_line))),
    _url_line: ($) =>
      seq($._url_part, repeat(seq(optional(WS), $._url_part))),
    _url_part: ($) => choice(token(/[^\s{]+/), "{", $.variable),

    header: ($) =>
      seq(
        field("name", $.header_name),
        optional(WS),
        optional(seq(":", optional(field("value", $.value)))),
        NL,
      ),
    header_name: (_) => /[^\s:]([^:\r\n]*[^\s:])?/,

    // Body text keeps every character, variables included. It starts at the first non-blank
    // line, and blank lines inside or after it belong to it. Trailing blank lines are the
    // reader's to trim.
    body: ($) =>
      prec.right(seq($._body_line, repeat(choice($._body_line, prec(1, NL))))),
    _body_line: ($) =>
      choice(
        seq(repeat1($._text_part), NL),
        field("input", $.input_file),
        $.message_separator,
      ),

    // < ./file.json, inside a body
    input_file: ($) =>
      seq(lineStart(/<[ \t\f]+/, "<"), field("path", $.path), NL),

    // WebSocket messages: a line that is only `===` or `=== wait-for-server`. Anything else
    // after `=== ` is a parse error: ijhttp sends `=== ` and silently drops the rest of the
    // body. `===text` with no space is body text, as in ijhttp.
    message_separator: ($) =>
      choice(
        lineStart(/===[ \t\f]*(\r?\n|\r)/, "==="),
        seq(
          lineStart(/===[ \t\f]+/, "==="),
          field("wait", alias("wait-for-server", $.wait_for_server)),
          optional(WS),
          NL,
        ),
      ),

    response_handler: ($) =>
      seq(lineStart(/>[ \t\f]+/, ">"), $._script_or_path, NL),

    output_file: ($) =>
      seq(
        choice(lineStart(/>>![ \t\f]+/, ">>!"), lineStart(/>>[ \t\f]+/, ">>")),
        field("path", $.path),
        NL,
      ),

    difference_file: ($) =>
      seq(lineStart(/<>[ \t\f]+/, "<>"), field("path", $.path), NL),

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
