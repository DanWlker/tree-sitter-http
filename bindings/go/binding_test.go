package tree_sitter_http_test

import (
	"testing"

	tree_sitter_http "github.com/DanWlker/tree-sitter-http/bindings/go"
	tree_sitter "github.com/tree-sitter/go-tree-sitter"
)

func TestCanLoadGrammar(t *testing.T) {
	language := tree_sitter.NewLanguage(tree_sitter_http.Language())
	if language == nil {
		t.Errorf("Error loading Http grammar")
	}
}
