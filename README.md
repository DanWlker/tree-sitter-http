# tree-sitter-http

A [tree-sitter](https://tree-sitter.github.io/) grammar for the IntelliJ HTTP Client `.http` format, written for [httpog](https://github.com/DanWlker/httpog). It follows JetBrains' [HTTP Request in Editor spec](https://github.com/JetBrains/http-request-in-editor-spec/blob/master/spec.md) and, where the spec is silent or unclear, what the `ijhttp` CLI actually does. Each place where it deliberately differs from either is listed below.

Includes highlight queries (`queries/highlights.scm`, nvim-treesitter capture names) and a JavaScript injection for `{% %}` scripts (`queries/injections.scm`).

## Development

- `tree-sitter generate`, then `tree-sitter test`.
- `test/corpus/bodies.txt` uses `|||`-suffixed test delimiters, because its cases contain `===` lines. `tree-sitter test --update` strips the suffixes, so edit that file by hand.
- The tree-sitter CLI caches each compiled grammar by name (`~/.cache/tree-sitter/lib/http.so`). When comparing against another copy of this grammar, build each with `tree-sitter build -o X.so` and parse with `--lib-path X.so --lang-name http`.
- **Trap when adding GLR paths:** if one parse path can't take a `###` separator at some point, the lexer reads `### name` there as a `#` comment, and that path can win, silently merging two sections. It happened in both prototypes of a "request or no directives" section rule (2026-12-23). The corpus test "Variables and comments, then ###, then a request: two sections" guards against it; check new conflicts with files that have `###` after `@var` lines and comments.
- Go binding: needs `CGO_ENABLED=1`. Go doesn't notice when `src/parser.c` changes (it is pulled in by `#include`), so use `go build -a` / `go test -a` after `tree-sitter generate`.

## How it parses

Line by line, and what a line means depends on where it is, like ijhttp's lexer. There is no external scanner and no `extras`.

- **Before the request line:** blank lines, comments, `# @directive`s, `@var = value`, `import`, `run`, `= {% %}` (common script), `< {% %}` (pre-request script; the space after `<` is required, as ijhttp reads `<{%` as a URL. `<./pre.js` with no space is likewise a URL, as in ijhttp: kept, decided 2026-12-24). Any number of each parse; httpog runs several pre-request scripts in file order (decided 2026-12-23), where ijhttp runs nothing when a request has two.
- **Request line:** optional method, URL, optional HTTP version, then any other text as `unexpected_text` (decision 5).
- **Headers:** every line up to the first blank line.
- **Body:** after the blank line, up to a response line or `###`.
- **Response lines:** `> ` handler, `>> ` / `>>! ` output file, with comments and blank lines between them.

## Decisions

"ijhttp" below means behaviour seen by running the ijhttp CLI (2026.3) against a local server.

### File

1. **Every line ends in a newline, including the last.** Readers append one if the file lacks it. Without it, the last line can be an error (a body whose last line has no newline). An external scanner could remove this rule if editors ever need it.
2. **`import` lines, then `=` (common script) lines, then everything else** (decided 2026-12-23), as in ijhttp; comments and blank lines may sit anywhere among them. Anything else is a parse error: an `import` after a `=`, `@var`, `run` or request line, or either one after a `###`. ijhttp silently runs nothing, or, for a `=` after a request, drops it and everything after. In the tree, `import` and `=` lines are children of `document`, not of a section; comments right before the first request (after the last `import` / `=`) belong to its section, so a `# @name` there names it. This needs GLR at the top of the file: a file with thousands of comment lines before its first request parses several times slower (6 ms → 44 ms for 6,000 lines). A URL or body line that merely starts with `import` is unaffected. A common script is only `={% %}`: `= file.js` is a parse error (decided 2026-12-23). The docs show only `={% import … %}`, and ijhttp's parser has a file form, but its lexer never reads a path after `=`, so such a file runs 0 requests. Several `=` scripts parse; httpog runs each in order.

### Request line

3. **Method: any word of uppercase letters.** The spec lists nine methods. ijhttp accepts any uppercase word (`PURGE`, `A`); `get`, `Get`, `M-SEARCH` and `FOO2` are not methods there, and become part of the URL. This grammar does the same.
4. **The `method` node includes the whitespace after it.** Tree-sitter's lexer prefers higher precedence over a longer match and has no lookahead, so this is how `GETTER.com/x` stays a URL. Readers trim it. A missing method means GET (spec §3.2.1); the reader applies that.
5. **No spaces in the URL** (spec §3.2.1). In `GET http://h/a b`, the `b` is an `unexpected_text` node, which the reader reports as an error. ijhttp would send `a%20b`. It's a node, not a parse error, because tree-sitter couldn't recover from an error inside the URL: it read the next `### name` as more junk, and the section after it vanished up to the next blank line (decided 2026-12-30). Any other line read as a request line gets the same node, such as a misplaced `import other.http` (URL `import`) or `<{% a %}` with no space (URL `<{%`), so the reader's message mustn't assume the first word was meant as a URL.
6. **Multi-line URLs:** indented lines continue the URL. Spaces at the end of a URL line are allowed (spec §4.2); ijhttp accepts them too.
7. **HTTP version: any `HTTP/<digit>…` with an optional `(mode)`.** The reader accepts `HTTP/1.1`, `HTTP/2` and `HTTP/2 (Prior Knowledge)` and reports the rest. ijhttp leaves `HTTP/3` and `HTTP/1.0` inside the URL (sending `/x%20HTTP/3`) and ignores other unknown versions.

### Headers

8. **A header needs a colon** (spec §3.2.2). A line without one is a parse error. ijhttp sends it as a header with an empty value; curl silently drops it.
9. **Comments between headers are allowed** and skipped, as in ijhttp.
10. **`> {% %}` straight after the request line is an error,** because it sits where a header must be. A handler needs a blank line before it. ijhttp fails the request here too.

### Comments and directives

11. **`# @name value`, `# @name = value` and `# @name` are directives.** Any other line starting with `# @` or `// @` is a comment: `# @todo: fix this`, `# @`, `// @see(http://x)`, `# @name: x`. ijhttp differs on the last kind: it reads `# @name: x` as a directive with the value `: x`, and ignores directive names it doesn't know. A directive goes directly above its request, in the same section, as every docs example shows (decided 2026-12-23). Above an `import` or `=` line it's a parse error; in a section with no request (for example above a `###`) it parses, and the reader warns that it applies to nothing. Each section is read on its own, as if it were a separate file. After the request line it's a comment (decision 12). ijhttp instead carries top-of-file directives to the first request, even across `###`, overriding its `### name`; neither the docs nor the spec describe that.
12. **Where comments are allowed.** A `#` or `//` line is a comment:
    - before a request (at the top of the file or after `###`), among `@var`, `import`, `run` and script lines;
    - between the request line and the first header, and between headers. Here a directive-shaped line (`# @no-redirect`) is a comment too (decided 2026-12-23): directives go above the request, and ijhttp ignores one here (checked: the redirect was still followed). Directives go only above the request line, and httpog doesn't warn about one here (decided 2026-12-24);
    - after a `>` handler or a `>>` / `>>!` line, and between those lines. Here too a directive-shaped line is a comment (decided 2026-12-23).

    In short, within a section a `# @…` line before the request line is a directive and one after it is a comment. A section with directives but no request parses; the reader warns that they apply to nothing.

    It is **not** a comment, and is read as part of something else, in these places:
    - in the body, including its first line, and between the body and the first handler: body text (decision 13);
    - at the end of a line (decided 2026-12-23: comments are whole lines only, as in spec §2.4): `Accept: a # x` has the value `a # x`, and `X: value // c` sends `value // c`; the same holds for `@var` values and other values. After a URL it's `unexpected_text`, because a URL has no spaces (decision 5). ijhttp differs for headers only: whitespace then `#` or `//` ends the value there, even inside quotes;
    - between a URL line and its indented continuation: a parse error;
    - after `###` on the same line: `### name # x` makes all of `name # x` the request's name;
    - inside `{% %}`: that's JavaScript, so `//` there is a JavaScript comment.
13. **No comments in bodies.** In a body, `#` and `//` lines are body text and are sent, including at the very start of the body. The spec contradicts itself (§2.4 allows body comments, but its body grammar has no way to tell a comment from data, and no escape). ijhttp drops comment lines before the first body line, and multipart comment lines before each part's content. Sending everything as written means a body can start with `//` or `#` without needing `< file`.

### Body

14. **The body starts after the blank line and ends at a line starting with `> `, `>> `, `>>! `, or at `###`.** Each marker needs its space, so `>y`, `>>y` and `>>!z` are text, as in ijhttp. A body line that happens to start with `> ` ends the body; put such content in a file and use `< file`.
15. **After a handler or redirect, only more response lines, comments and blank lines may follow.** Text after them is a parse error. ijhttp silently drops it. Any number of handlers and output lines parse, in any order; httpog runs every handler and writes every output file (the spec allows one handler, and ijhttp silently uses only the first handler and the first `>>`). There is no `<>` difference-file line (decided 2026-12-23): the spec has one (§3.2.5), but the docs don't, and ijhttp's CLI ignores it, so `<> path` is body text, or an error after a handler.
16. **`@x`, `<x` (no space), `=x` and `import …` lines in a body are text.** For `=x`, ijhttp cuts the body there; this grammar keeps the line.
17. **`< path` in a body is an input file.** Where it goes and how its bytes join the text is the reader's job. Its path takes no `{{variables}}`: `< {{dir}}/f.json` is a parse error, as in ijhttp (decided 2026-12-23; see the variables table).
18. **`{{…}}` in any text is a variable,** including `{{}}` and `{{ }}`. What to send for an empty or undefined variable is the reader's choice. ijhttp sends both as written.
19. **The body's kind is not decided here.** Multipart, form-urlencoded and others all parse as the same text-with-variables body. The reader decides from `Content-Type` (which can be a variable), including multipart boundaries and form newline handling.

### WebSocket messages

20. **`===` message separators exist only in `WEBSOCKET` request bodies.** A line that is only `===` separates messages. `=== <action>` is a separator with an action, such as `=== wait-for-server`, which waits for a server message. Any action parses; the reader reports unknown ones (ijhttp only knows `wait-for-server`, and for anything else sends `=== ` and silently drops the rest of the body). `===text` with no space is text. In other bodies, including `GRAPHQL ws://…`, a `===` line is text, as the spec says (§3.2.3 has no `===`). ijhttp treats `===` as a separator in every body: in a POST it joins `===` to the line before (`Title\n===` becomes `Title===`), and in a GraphQL body it silently drops everything after the first `===`. Text after `===` is always the action, so `=== // c` and `=== wait-for-server // c` have unknown actions the reader reports (decided 2026-12-23). The JetBrains docs' WebSocket example uses such comments; in ijhttp it then sends only the first message, silently.
**Why WebSocket messages are parsed here, but multipart and form bodies aren't.** The rule is: the grammar parses what belongs to the `.http` format itself and can be decided from the text in front of it; standard HTTP content is passed through as text for the reader.

- `===` and `=== wait-for-server` are `.http` syntax. No HTTP or WebSocket standard has them; they are instructions to the client. And whether they apply is decided by a literal word the parser has already read: the `WEBSOCKET` method at the start of the request line. So the grammar can split the messages, and editors can highlight separators and their actions.
- Multipart and form-urlencoded bodies are standard content (RFC 7578 and RFC 2046 for multipart, the URL form encoding for forms), which any HTTP client either builds or sends as bytes. Whether a body is one of them, and where a multipart part starts, depends on the *value* of the `Content-Type` header: a header that can come in any position, in any letter case, as a `{{variable}}` only known at run time, and whose `boundary=` parameter can be quoted. A tree-sitter grammar can't make the body's rule depend on a header's value, so the reader handles these once `Content-Type` is resolved.
- The cost: `.http` features inside multipart bodies that depend on the boundary, like ijhttp's dropping of comment lines in part headers, can't be highlighted. `< file` lines are still parsed everywhere in a body, because they don't depend on the boundary.

21. **The `===` token includes its newline.** With no lookahead, that's the only way to say "this line is just `===`" without also matching `===text`.

### Scripts

22. **A script ends at the first `%}`,** as in ijhttp. A script ending in `%` (`7 %%}`) is a parse error; in ijhttp it's a JavaScript syntax error.
23. **A script line starting with `###` ends the script there, leaving an `unclosed_script`.** Spec §3.2.4 says an in-place script "can't contain '%}' or request separator ('###')"; a separator is a line starting with `###` (§2.5), so only such a line is barred. `###` elsewhere in a line, or after indentation, is script text. ijhttp does the same: `"a###b"` and an indented `###` inside a JavaScript string run fine, but at the start of a line it splits the script there and tries to run the rest as a request. The JetBrains docs say nothing about `###` or `%}` in scripts. An unclosed `> {%`, `< {%` or `= {%` (no `%}` before the next `###` or the end of the file) is not a parse error but an `unclosed_script` node (decided 2026-12-23), allowed only where nothing can follow it: last in a request for `>`, last in a section for `<`, and before the first `###` for `=`. The reader reports it. This keeps the next request parsed while a script is being typed: as a parse error, tree-sitter's repair swallowed the requests after it.

### `run`

24. **Override names and values stop at `,` and `)`.** `run #x (@a=x)y, @b=2)` and `run #x (@a=1,2, @b=3)` are parse errors. ijhttp silently drops `b` in the first and every override in the second. Commas inside `{{…}}` are fine. A trailing comma is a parse error (decided 2026-12-23): ijhttp silently applies no override when there is one. `{{variables}}` in a `run` target or an `import` path are parse errors too: ijhttp doesn't substitute them and looks for a file literally named `{{f}}`. A single `{` is text.

### Reference tables

These sum up decisions above. "ijhttp" is what the 2026.3 CLI did when run; "Docs" are the JetBrains HTTP Client help pages; "Spec" is the [HTTP Request in Editor spec](https://github.com/JetBrains/http-request-in-editor-spec/blob/ad743118c2f4edfbffea13863921cf6296198852/spec.md).

**Where `{{variables}}` are parsed** (decided 2026-12-23: follow ijhttp, plus `run` override values). Spec §3.2.6: they "can be used inside request target, header fields and message body". Docs: URLs, bodies, `@var` values, and "You can also use variables in paths" for `>` and `>>`.

| Place | Spec | Docs | ijhttp | This grammar |
|---|---|---|---|---|
| URL | yes | yes | substituted | variable |
| Header value | yes ("header fields") | – | substituted | variable |
| Header name | "header fields"? | – | sent as written; Java then rejects the `{` | text |
| Body text | yes | yes | substituted | variable |
| `@var` value | (no `@var` in the spec) | yes | substituted | variable |
| `>>` / `>>!` path | – | yes | substituted | variable |
| `run` override value | – | – | not substituted: `(@a={{u}})` sets `a` to `{{u}}` | variable; httpog substitutes it |
| `< path` in a body | "message body"? | – | fails: "Failed to construct a request" | parse error |
| `> file.js` path | – | yes (`{{$projectRoot}}/handler.js`) | the script fails to run, even with `{{$projectRoot}}` | parse error |
| `< file.js` path | – | – | the script fails to run | parse error |
| `import` path, `run` target | – | – | file named `{{f}}` not found | parse error |
| `### name`, `# @name` value | – | – | the request is named `{{n}}` | text |

**Where `#` and `//` comments are** (decided 2026-12-23: whole lines only, never in bodies). Spec §2.4: "before or after a request, inside the header section, or within the request body", whole lines only.

| Place | Spec | Docs | ijhttp | This grammar |
|---|---|---|---|---|
| Before a request (top of file, after `###`) | yes | yes ("After the `###` separator, you can enter any comments") | comment | comment |
| Between the request line and headers, between headers | yes | – | comment | comment |
| After a handler or `>>` line, between them | yes ("after a request") | – | comment | comment |
| A body's first lines, a multipart part's first lines | yes | shown in examples | dropped | body text, sent |
| Other body lines | yes | – | sent | body text, sent |
| End of a header line (`X: v // c`) | no | shown (`Content-Type: application/json // …`) | whitespace then `#` or `//` ends the value, even in quotes | part of the value |
| End of a URL line | no | – | kept in the request line | `unexpected_text`, an error (no spaces in URLs) |
| End of an `@var` line | no | – | part of the value | part of the value |
| After `===` (`=== // c`) | – | shown (`===  // message separator`) | only the first message is sent | the action; the reader reports it |
| After `###` on the same line | "A separator may contain comments" (§2.5) | – | the request's name: `### other // y` is named `other // y` | the request's name |
| Between a URL line and its continuation | – | – | ends the request line; the indented line is then read as a header and the request fails | parse error |
| An indented `// c` continuing a URL | – | – | URL text, spaces dropped: `/cont2` + `// c` + `/more` is sent as `/cont2//c/more` | `unexpected_text`, an error (space in the URL) |
| Inside `{% %}` | – | – | JavaScript | JavaScript (`script_body`) |
| `# @…` not shaped like a directive (`# @todo: x`) | – | – | unknown directive (`# @name: x` names it `: x`) | comment |

### Highlighting

25. **Injections: scripts are JavaScript; bodies are JSON or XML when the request has a literal `Content-Type` naming it** (decided 2026-12-23). The header name is matched in any letter case, and the value only needs to contain `json` or `xml` (`application/problem+json`, `text/xml`). A `Content-Type: {{variable}}` isn't known to the parser, so that body stays plain, and so does any other type. `{{variables}}`, `< file` lines and `===` separators are left out of the injected text, so `{"a": {{v}}}` shows a JSON error where the variable was. A variable whose own name contains `json` or `xml` (`{{jsonType}}`) still triggers the injection. A WebSocket body's messages are injected together, which JSON accepts as several values.
