; Everything between {% and %} is JavaScript (handlers, pre-request and common scripts).
((script_body) @injection.content
  (#set! injection.language "javascript"))
