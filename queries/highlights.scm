; Capture names follow nvim-treesitter's conventions.

(comment) @comment

(separator) @punctuation.special
(separator_name) @string.special

(directive
  name: (directive_name) @attribute)
(directive_value) @string

(method) @function.method
(url) @string.special.url
(http_version) @constant

(header
  name: (header_name) @property)
(header
  value: (value) @string)

(file_variable
  name: (variable_name) @variable.member)
(file_variable
  value: (value) @string)
"@" @punctuation.special

[
  "import"
  "run"
] @keyword.import

(run_target) @string.special
(run_override
  name: (variable_name) @variable.parameter)
(run_override
  value: (value) @string)
[
  "("
  ")"
] @punctuation.bracket
"," @punctuation.delimiter

[
  "<"
  ">"
  ">>"
  ">>!"
  "<>"
  "="
  "==="
] @operator

(path) @string.special.path
(wait_for_server) @keyword

[
  "{{"
  "}}"
  "{%"
  "%}"
] @punctuation.special
(variable_expression) @variable
