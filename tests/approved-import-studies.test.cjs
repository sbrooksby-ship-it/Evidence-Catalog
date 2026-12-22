const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const { zipSync, strToU8 } = require('fflate');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
require.extensions['.tsx'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText, filename);
const { extractDocx, studyUrl } = require('../approved-study-import.ts');
const { handleClaimImport } = require('../review-pipeline.ts');
const { gatherEvidenceContext } = require('../worker.ts');

const docx = (xml) => zipSync({ '[Content_Types].xml': strToU8('<Types/>'), 'word/document.xml': strToU8(xml) });
const xml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>This clinical study includes forty participants and reports measured outcomes.</w:t></w:r></w:p></w:body></w:document>';
const env = { SUPABASE_URL: 'https://db.example.test', SUPABASE_SERVICE_ROLE_KEY: 'test', GEMINI_API_KEY: 'test', FIRECRAWL_API_KEY: 'test' };
const token = `h.${Buffer.from(JSON.stringify({ amr: [{ method: 'oauth' }] })).toString('base64url')}.s`;
const claim = { sku: 'Fruits', path: 'C', copy: 'Fruit study', approved_channels: ['Web'] };
const embedding = async () => Array(768).fill(1);
const request = (body) => new Request('https://portal.test/api/claim-import', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('DOCX rejects corrupt ZIPs, forged sizes, excessive expansion and XML entities', () => {
  const valid = docx(xml);
  assert.match(extractDocx(valid), /forty participants/);
  assert.throws(() => extractDocx(valid.subarray(0, valid.length - 4)), /malformed/);
  const corrupt = valid.slice();
  const signature = Buffer.from(corrupt).indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  new DataView(corrupt.buffer).setUint32(signature + 24, 0x7fffffff, true);
  assert.throws(() => extractDocx(corrupt), /malformed/);
  const bomb = docx(xml.replace('forty participants', 'A'.repeat(1_000_000)));
  const directory = Buffer.from(bomb).lastIndexOf('word/document.xml') - 46;
  const view = new DataView(bomb.buffer);
  const local = view.getUint32(directory + 42, true);
  view.setUint32(directory + 24, 100, true);
  view.setUint32(local + 22, 100, true);
  assert.throws(() => extractDocx(bomb), /malformed/);
  assert.throws(() => extractDocx(docx(xml.replace('<w:body>', '<!DOCTYPE x [<!ENTITY x "boom">]><w:body>'))), /malformed/);
  assert.throws(() => extractDocx(docx(xml.replace('forty participants', '&external;'))), /malformed/);
  assert.throws(() => extractDocx(docx(xml.replace('</w:r>', '</w:bad>'))), /malformed/);
  assert.match(extractDocx(docx(xml.replaceAll('w:', 'x:').replace('xmlns:w=', 'xmlns:x='))), /forty participants/);
});

test('URLs forbid literal IPs, credentials and local names before any service call', () => {
  for (const url of ['http://127.0.0.1/x', 'http://0x7f000001/x', 'http://[::1]/', 'https://a.local/x', 'https://user:pass@nih.gov/x', 'https://nih.gov:444/x']) assert.throws(() => studyUrl(url), /public hostname/);
  assert.equal(studyUrl('Smith et al. Journal 2020'), null);
  assert.equal(studyUrl('https://www.nih.gov/study'), 'https://www.nih.gov/study');
});

test('import confirms evidence, preserves studies, and rejects duplicate metadata atomically', async () => {
  const original = global.fetch; let saves = 0, saved;
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes('/auth/v1/user')) return Response.json({ email: 'admin@example.test', email_confirmed_at: 'yes', app_metadata: { providers: ['google'] } });
    if (target.includes('/review_team_memberships?')) return Response.json([{ team: 'Admin' }]);
    if (target.includes('/rpc/import_legacy_approved_claims')) { saves++; saved = JSON.parse(init.body); return Response.json({ imported: 1, duplicates: 0 }); }
    if (target.includes('api.firecrawl.dev')) return Response.json({ success: true, data: { markdown: 'Readable study results and methods. '.repeat(8), metadata: { statusCode: 200 } } });
    throw new Error(target);
  };
  try {
    const studies = [{ citation: 'Smith et al. 2020' }, { citation: 'https://nih.gov/study' }, { citation: '', fileName: 'study.docx', fileMimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', fileBase64: Buffer.from(docx(xml)).toString('base64') }];
    let res = await handleClaimImport(request({ claims: [{ ...claim, studies }] }), env, { embedding });
    assert.equal(res.status, 400); assert.match((await res.json()).error, /evidence_confirmed/); assert.equal(saves, 0);
    res = await handleClaimImport(request({ evidence_confirmed: true, claims: [{ ...claim, studies }] }), env, { embedding });
    assert.equal(res.status, 200); const result = await res.json();
    assert.deepEqual(result.study_counts, { documents: 1, urls: 1, citations: 1 });
    assert.match(result.warnings[0], /Citation-only/);
    assert.deepEqual(saved.p_items[0].studies.map((entry) => entry.kind), ['citation', 'url', 'document']);
    assert.equal(saved.p_items[0].studies[0].text, null);
    assert.match(saved.p_items[0].studies[1].text, /Readable study/);
    assert.match(saved.p_items[0].studies[2].text, /forty participants/);
    assert.ok(saved.p_items[0].studies[2].file_base64);
    res = await handleClaimImport(request({ evidence_confirmed: true, claims: [{ ...claim, studies }, { ...claim }] }), env, { embedding });
    assert.equal(res.status, 409); assert.equal(saves, 1);
    res = await handleClaimImport(request({ evidence_confirmed: true, claims: [{ ...claim, studies: [{ citation: 'http://127.0.0.1/' }] }] }), env, { embedding });
    assert.equal(res.status, 400); assert.equal(saves, 1);
  } finally { global.fetch = original; }
});

test('unreadable URL or PDF never writes claims', async () => {
  const original = global.fetch; let saves = 0;
  global.fetch = async (url) => {
    const target = String(url);
    if (target.includes('/auth/v1/user')) return Response.json({ email: 'admin@example.test', email_confirmed_at: 'yes', app_metadata: { providers: ['google'] } });
    if (target.includes('/review_team_memberships?')) return Response.json([{ team: 'Admin' }]);
    if (target.includes('/rpc/import_legacy_approved_claims')) { saves++; return Response.json({ imported: 1, duplicates: 0 }); }
    if (target.includes('api.firecrawl.dev')) return Response.json({ success: true, data: { markdown: 'access denied', metadata: { statusCode: 403 } } });
    if (target.includes('generativelanguage')) return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'UNREADABLE' }] } }] });
    throw new Error(target);
  };
  try {
    for (const study of [{ citation: 'https://nih.gov/study' }, { citation: '', fileName: 'study.pdf', fileMimeType: 'application/pdf', fileBase64: Buffer.from('%PDF-' + '0'.repeat(100) + '%%EOF').toString('base64') }]) {
      const res = await handleClaimImport(request({ evidence_confirmed: true, claims: [{ ...claim, studies: [study] }] }), env, { embedding });
      assert.equal(res.status, 400); assert.match((await res.json()).error, /Nothing was imported/);
    }
    assert.equal(saves, 0);
  } finally { global.fetch = original; }
});

test('database conflicts are explicit without logging private evidence', async () => {
  const original = global.fetch; const originalError = console.error; const logs = [];
  console.error = (...args) => logs.push(args);
  global.fetch = async (url) => {
    const target = String(url);
    if (target.includes('/auth/v1/user')) return Response.json({ email: 'admin@example.test', email_confirmed_at: 'yes', app_metadata: { providers: ['google'] } });
    if (target.includes('/review_team_memberships?')) return Response.json([{ team: 'Admin' }]);
    if (target.includes('/rpc/import_legacy_approved_claims')) return Response.json({ message: 'IMPORT_METADATA_CONFLICT', detail: 'private study text' }, { status: 400 });
    throw new Error(target);
  };
  try {
    const res = await handleClaimImport(request({ evidence_confirmed: true, claims: [{ ...claim, studies: [{ citation: 'Study' }] }] }), env, { embedding });
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, /already exists.*nothing was imported/i);
    assert.doesNotMatch(JSON.stringify(logs), /private study text/);
  } finally { global.fetch = original; console.error = originalError; }
});

test('zero vectors do not produce an unsearchable successful import', async () => {
  const original = global.fetch;
  global.fetch = async (url) => {
    const target = String(url);
    if (target.includes('/auth/v1/user')) return Response.json({ email: 'admin@example.test', email_confirmed_at: 'yes', app_metadata: { providers: ['google'] } });
    if (target.includes('/review_team_memberships?')) return Response.json([{ team: 'Admin' }]);
    throw new Error(`Unexpected write: ${target}`);
  };
  try {
    const res = await handleClaimImport(request({ claims: [claim] }), env, { embedding: async () => Array(768).fill(0) });
    assert.equal(res.status, 502);
  } finally { global.fetch = original; }
});

test('normal and lightweight searches feed private linked evidence to AI without links', async () => {
  const original = global.fetch;
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes('batchEmbedContents')) return Response.json({ embeddings: JSON.parse(init.body).requests.map((r) => ({ values: Array(r.outputDimensionality).fill(0.1) })) });
    if (target.includes('/rpc/match_approved_import_studies')) return Response.json([{ id: '11111111-1111-4111-8111-111111111111', citation: 'Study https://private.example/download.pdf', kind: 'document', study_text: `Tested 40 participants. https://private.example/download.pdf ${'x'.repeat(9000)} Last study result`, claim_copy: 'Fruit study', similarity: 0.9 }, { id: '22222222-2222-4222-8222-222222222222', citation: 'A citation', kind: 'citation', study_text: null, claim_copy: 'Fruit study', similarity: 0.8 }]);
    if (target.includes('/rpc/') || target.includes('/rest/v1/claims?')) return Response.json([]);
    throw new Error(target);
  };
  try {
    for (const options of [{ allowWebResearch: false, searchExternal: false, maxStudies: 3 }, { allowWebResearch: true, searchExternal: false }]) {
      const result = await gatherEvidenceContext({ proposed_claim: 'Fruit study' }, env, options);
      assert.match(result.context, /Tested 40 participants/); assert.match(result.context, /Citation metadata only/);
      assert.match(result.context, /Last study result/);
      assert.doesNotMatch(result.context, /private\.example/);
      assert.match(result.context, /ADM-11111111/); assert.equal(result.graphStudies[0].sourceUrl, null);
      assert.match(result.graphStudies[0].content, /Last study result/);
      assert.equal(result.graphStudies.length, 1);
    }
  } finally { global.fetch = original; }
});

test('AI extraction receives the end of a long private study', async () => {
  const { extractClaimStudyFacts } = require('../prototype-service.ts');
  const original = global.fetch;
  let prompt = '';
  global.fetch = async (_url, init) => {
    prompt = JSON.parse(init.body).contents[0].parts[0].text;
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({
      claim_outcomes: [], claim_population: null,
      studies: [{ index: 0, design: null, study_kind: 'unknown', sample_size: null, year: null,
        population: null, dose: null, form: null, route: null, material_kind: 'unknown', ingredients: [], outcomes: [] }],
    }) }] } }] });
  };
  try {
    const source = { title: 'Private study', sourceUrl: null, evidenceId: 'ADM-11111111-1111-4111-8111-111111111111', content: `${'x'.repeat(9000)} Last study result` };
    await extractClaimStudyFacts(env, 'Fruit study', [source], []);
    assert.match(prompt, /Last study result/);
  } finally { global.fetch = original; }
});

test('private excerpts are not copied into saved graph sources', async () => {
  const { generateClaimEvidenceGraph } = require('../prototype-service.ts');
  const original = global.fetch; const writes = [];
  global.fetch = async (url, init = {}) => {
    if (String(url).includes('/prototype_claim_graphs')) { writes.push(JSON.parse(init.body)); return new Response(null, { status: 204 }); }
    if (String(url).includes('/rpc/prototype_create_graph')) return new Response(null, { status: 204 });
    throw new Error(String(url));
  };
  try {
    const source = { title: 'Private study', sourceUrl: null, evidenceId: 'ADM-11111111-1111-4111-8111-111111111111', content: 'Private source text' };
    const plan = { product: 'Fruits', productUrl: 'https://balanceofnature.com/', imageUrls: [], panels: [], ingredients: [], outcomes: [] };
    const graph = await generateClaimEvidenceGraph(env, { searchStudies: async () => [] }, '11111111-1111-4111-8111-111111111111', 'Fruit study', [source], null, plan, { outcomes: [], population: null, studies: [] });
    assert.ok(graph); assert.equal(writes[0].study_sources[0].content, '');
    assert.ok(!JSON.stringify(writes).includes('Private source text'));
  } finally { global.fetch = original; }
});
