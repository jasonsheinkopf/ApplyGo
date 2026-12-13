#!/usr/bin/env python3
"""Regression checks for the Markdown that GitHub actually renders."""
import pathlib
import tempfile
import unittest
from unittest.mock import patch

import extract_mermaid


class MermaidFenceTests(unittest.TestCase):
    def test_real_backtick_and_tilde_fences(self):
        text = "```mermaid\nflowchart LR\n A-->B\n```\n~~~mermaid\nflowchart TB\n C-->D\n~~~\n"
        self.assertEqual(extract_mermaid.extract_blocks(text, "test.md"), [
            "flowchart LR\n A-->B\n", "flowchart TB\n C-->D\n"])

    def test_escaped_fence_fails_with_location(self):
        text = "# Heading\n\n" + r"\`\`\`mermaid" + "\nflowchart LR\n A-->B\n"
        with self.assertRaisesRegex(ValueError, r"README.md:3: escaped Mermaid fence"):
            extract_mermaid.extract_blocks(text, "README.md")

    def test_longer_outer_fence_keeps_examples_literal(self):
        text = "````markdown\n```mermaid\nA-->B\n```\n" + r"\`\`\`mermaid" + "\n````\n"
        self.assertEqual(extract_mermaid.extract_blocks(text, "test.md"), [])

    def test_other_code_blocks_are_not_diagrams(self):
        text = "```text\n```mermaid\nA-->B\n```\n"
        self.assertEqual(extract_mermaid.extract_blocks(text, "test.md"), [])

    def test_shorter_closing_fence_does_not_end_block(self):
        with self.assertRaisesRegex(ValueError, "unclosed Mermaid fence"):
            extract_mermaid.extract_blocks("````mermaid\nA-->B\n```\n", "test.md")

    def test_indented_fences_and_crlf(self):
        text = "   ```mermaid\r\nflowchart LR\r\nA-->B\r\n   ```   \r\n"
        self.assertEqual(extract_mermaid.extract_blocks(text, "test.md"), ["flowchart LR\nA-->B\n"])

    def test_cli_rejects_escaped_fences(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            (root / "README.md").write_text(r"\`\`\`mermaid" + "\nA-->B\n", encoding="utf-8")
            with patch.object(extract_mermaid, "ROOT", root), patch.object(extract_mermaid, "OUT", root / "out"):
                self.assertEqual(extract_mermaid.main([]), 1)

    def test_complete_scan_skips_dependency_markdown(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            (root / "README.md").write_text("```mermaid\nflowchart LR\nA-->B\n```\n", encoding="utf-8")
            (root / "node_modules").mkdir()
            (root / "node_modules" / "README.md").write_text(r"\`\`\`mermaid", encoding="utf-8")
            with patch.object(extract_mermaid, "ROOT", root), patch.object(extract_mermaid, "OUT", root / "out"):
                self.assertEqual(extract_mermaid.main([]), 0)
                self.assertEqual(len(list((root / "out").glob("*.mmd"))), 1)


if __name__ == "__main__":
    unittest.main()
