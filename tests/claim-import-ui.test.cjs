const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

for (const extension of [".ts", ".tsx"]) {
  require.extensions[extension] = (module, filename) => {
    const source = fs.readFileSync(filename, "utf8");
    module._compile(ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
    } }).outputText, filename);
  };
}
const { default: ClaimImport, prepareManualClaims } = require("../app/components/claim-import.tsx");

test("admin claim import presents channels and study inputs without removing bulk import", () => {
  const html = renderToStaticMarkup(React.createElement(ClaimImport, {
    getHeaders: async () => ({}), onClose() {},
  }));
  assert.match(html, /Claim text/);
  assert.match(html, /Approved channels/);
  assert.match(html, /type="checkbox"[^>]*\/> Web/);
  assert.match(html, /Study 1: link or citation/);
  assert.match(html, /accept="\.pdf,\.docx,/);
  assert.match(html, /Add study/);
  assert.match(html, /Add claim/);
  assert.match(html, /Paste claims, one per line/);
  assert.match(html, /Upload CSV/);
});

test("manual claims preserve channels and studies and reject conflicting entries", () => {
  const defaults = { productLine: "Fruits", variety: "All", path: "Path C" };
  const row = { id: "one", copy: "A claim", channels: ["Web"], studies: [
    { id: "s1", citation: "Study citation", file: null },
    { id: "s2", citation: "", file: { name: "study.docx", size: 12 } },
    { id: "s3", citation: "", file: null },
  ] };
  const result = prepareManualClaims([row], defaults, []);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.claims[0].approved_channels, ["Web"]);
  assert.equal(result.claims[0].studies.length, 2);
  assert.equal(result.claims[0].studies[1].file.name, "study.docx");
  assert.match(prepareManualClaims([row, row], defaults, []).errors[0], /duplicate claims/i);
  assert.match(prepareManualClaims([row], defaults, [result.claims[0]]).errors[0], /duplicate claims/i);
  assert.match(prepareManualClaims([{ ...row, copy: "" }], defaults, []).errors[0], /enter one claim/i);
  assert.match(prepareManualClaims([{ ...row, studies: [{ id: "bad", citation: "", file: { name: "x.doc", size: 3 } }] }], defaults, []).errors[0], /PDF or DOCX/);
  assert.match(prepareManualClaims([{ ...row, studies: [{ id: "large", citation: "", file: { name: "large.pdf", size: 3 * 1024 * 1024 } }] }], defaults, []).errors[0], /2 MiB/);
  assert.match(prepareManualClaims([{ ...row, studies: [{ id: "long", citation: "x".repeat(2001), file: null }] }], defaults, []).errors[0], /2,000/);
});
