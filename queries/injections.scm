; Everything between {% and %} is JavaScript (handlers, pre-request and common scripts).
((script_body) @injection.content
  (#set! injection.language "javascript"))

; A body is JSON or XML when the request has a literal Content-Type naming it
; (application/json, application/problem+json, text/xml, application/soap+xml, ...).
; A Content-Type given as a {{variable}} isn't known here, so that body stays plain.
; Named children ({{variables}}, < file lines, === separators) are left out of the
; injected text. Regexes stay within what Rust, Vim and Lua patterns all read alike.
((request
   header: (header
     name: (header_name) @_name
     value: (value) @_value)
   body: (body) @injection.content)
 (#match? @_name "^[Cc][Oo][Nn][Tt][Ee][Nn][Tt]-[Tt][Yy][Pp][Ee]$")
 (#match? @_value "[Jj][Ss][Oo][Nn]")
 (#set! injection.language "json"))

((request
   header: (header
     name: (header_name) @_name
     value: (value) @_value)
   body: (body) @injection.content)
 (#match? @_name "^[Cc][Oo][Nn][Tt][Ee][Nn][Tt]-[Tt][Yy][Pp][Ee]$")
 (#match? @_value "[Xx][Mm][Ll]")
 (#set! injection.language "xml"))
