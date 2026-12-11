/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import { sanitizeSolution } from "../src/lib/solutions";

/**
 * The sanitiser that stands between a written solution and the page.
 *
 * These solutions are not typed into the admin form by the person who owns
 * the site; they arrive from a file. Rendering them as HTML is only safe if
 * everything that can carry script or reach the network has been removed
 * first, so these tests are the guarantee rather than a formality.
 */

test("keeps the tags a worked solution actually needs", () => {
  const html = "<p>Total = <b>440 km</b></p><p>Average = 440 &divide; 6.93</p>";
  assert.equal(sanitizeSolution(html), html);
});

test("keeps lists, line breaks and superscripts", () => {
  const html = "<ul><li>x&sup2; &minus; 18x + 45 = 0</li></ul><p>a<br>b</p>";
  assert.equal(sanitizeSolution(html), html);
});

test("drops a script tag and everything inside it", () => {
  // Removing the tags alone would leave the code as visible text, which is
  // not an exploit but is certainly not a solution either.
  const out = sanitizeSolution("<p>ok</p><script>alert(1)</script>");
  assert.equal(out, "<p>ok</p>");
  assert.ok(!out.includes("alert"));
});

test("drops iframes, objects and inline svg whole", () => {
  for (const bad of [
    "<iframe src='https://example.invalid'></iframe>",
    "<object data='x'></object>",
    "<svg onload='alert(1)'></svg>",
  ]) {
    assert.equal(sanitizeSolution(`<p>a</p>${bad}`), "<p>a</p>", bad);
  }
});

test("strips every attribute, event handlers included", () => {
  assert.equal(
    sanitizeSolution(`<p onclick="steal()" class="x" style="color:red">hi</p>`),
    "<p>hi</p>",
  );
});

test("unwraps a tag that is not allowed but keeps its text", () => {
  // A solution wrapped in a <div> should still read as a solution.
  assert.equal(sanitizeSolution("<div><p>working</p></div>"), "<p>working</p>");
});

test("removes an image rather than letting it reach the network", () => {
  // Solutions written here are text. An <img> would be either a tracking
  // pixel or a broken icon, and the existing scanned-working images belong
  // to solutions that were imported, not generated.
  assert.equal(sanitizeSolution(`<p>a</p><img src="https://x.invalid/p.png">`), "<p>a</p>");
});

test("survives a self-closing or malformed tag", () => {
  assert.equal(sanitizeSolution("<p>a<br/>b</p>"), "<p>a<br>b</p>");
  assert.equal(sanitizeSolution("<p>unclosed"), "<p>unclosed");
});

test("returns empty for empty input rather than throwing", () => {
  assert.equal(sanitizeSolution(""), "");
  assert.equal(sanitizeSolution("   "), "");
});

test("leaves the mathematical entities a solution is written with", () => {
  const html = "<p>&radic;3/4 &times; a&sup2; &rArr; 6 : 1 &check;</p>";
  assert.equal(sanitizeSolution(html), html);
});
