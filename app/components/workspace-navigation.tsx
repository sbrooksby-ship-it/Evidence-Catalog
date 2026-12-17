"use client";

export type WorkspaceTab = "workshop" | "dossier" | "guide";

export function WorkspaceNavigation({ active, onChange }: {
  active: WorkspaceTab;
  onChange: (tab: WorkspaceTab) => void;
}) {
  const tabs: { id: WorkspaceTab; label: string }[] = [
    { id: "workshop", label: "Workshop" },
    { id: "dossier", label: "Review and Submit" },
    { id: "guide", label: "Claim Education" },
  ];
  return <nav className="fd-workspace-tabs" aria-label="Workspace sections">
    {tabs.map((tab) =>
      <button key={tab.id} type="button" className={active === tab.id ? "is-active" : ""}
        aria-current={active === tab.id ? "page" : undefined} onClick={() => onChange(tab.id)}>{tab.label}</button>
    )}
  </nav>;
}

export function ClaimsGuide() {
  return <article className="fd-guide" aria-labelledby="claims-guide-heading">
    <header className="fd-guide-intro">
      <span className="fd-guide-kicker">Internal reference</span>
      <h2 id="claims-guide-heading">Claim Education</h2>
      <p>A starting point for developing claims. Automated research, screening and routing assist the process but never approve a claim; this guide is not legal advice.</p>
      <div className="fd-guide-path-key" aria-label="Path routing quick reference">
        <span><b>Path A</b> → Academic Studies</span>
        <span><b>Path C</b> → Compliance</span>
        <small>Path A starts with Academic Studies; Path C starts with Compliance.</small>
      </div>
    </header>

    <section className="fd-guide-section" aria-labelledby="guide-paths-heading">
      <h3 id="guide-paths-heading">Path A vs. Path C</h3>
      <div className="fd-guide-grid fd-guide-path-grid">
        <div className="fd-guide-card fd-guide-path-card">
          <div className="fd-guide-path-copy">
            <span className="fd-guide-tag">Path A</span>
            <h4>Targeted / substantiated claims</h4>
            <p>Structure/function or other physiological benefit claims need study, ingredient, form and dose verification by Academic Studies. Nutrient claims without a verified label also require review.</p>
            <strong>Academic Studies → Compliance → IA</strong>
          </div>
          <div className="fd-guide-product-thumb fd-guide-product-thumb-duo" aria-label="Fruits and Veggies and Fiber and Spice product examples">
            <img src="/images/fruits-veggies.png" alt="Fruits and Veggies supplement bottle" />
            <img src="/images/fiber-spice.png" alt="Fiber and Spice supplement bottle" />
          </div>
        </div>
        <div className="fd-guide-card fd-guide-path-card">
          <div className="fd-guide-path-copy">
            <span className="fd-guide-tag">Path C</span>
            <h4>Routine / lifestyle &amp; label-verified claims</h4>
            <p>Identity, taste, texture, convenience and process claims, plus qualifying nutrient content claims backed by the specific variety’s Nutrition Facts, can bypass Academic Studies. Compliance verifies the label and wording.</p>
            <strong>Compliance → IA</strong>
          </div>
          <div className="fd-guide-product-thumb fd-guide-product-thumb-food" aria-label="Guiltless Snacks product examples">
            <img src="/images/guiltless-snacks.png" alt="Guiltless Snacks packages" />
          </div>
        </div>
      </div>
    </section>

    <section className="fd-guide-section" aria-labelledby="guide-process-heading">
      <h3 id="guide-process-heading">How a claim moves through review</h3>
      <p className="fd-guide-section-copy">Develop and select copy, submit a private draft, then route the claim by path. Reviewers may approve, reject or request revisions.</p>
      <div className="fd-guide-flow">
        <div className="fd-guide-flow-row" aria-label="Path A review flow">
          <span className="is-path">Path A</span><b>→</b><span className="is-academic">Academic Studies</span><b>→</b><span className="is-compliance">Compliance</span><b>→</b><span className="is-lock">IA Lock</span>
        </div>
        <div className="fd-guide-flow-row" aria-label="Path C review flow">
          <span className="is-path">Path C</span><b>→</b><span className="is-compliance">Compliance</span><b>→</b><span className="is-lock">IA Lock</span>
        </div>
      </div>
      <details className="fd-guide-details">
        <summary>Full process details</summary>
        <ol>
          <li><strong>Develop and select copy.</strong> Add options from the Marketing Summary or Ivy, or paste additional variations, then submit the Send Submission Form.</li>
          <li><strong>Drafts are created by claim.</strong> Ordinary Path A and Path C submissions remain private drafts for Admin routing. Identical wording may link to an existing private or approved claim instead.</li>
          <li><strong>Lock the final wording.</strong> IA is the final approval and lock step. A wording change creates a new review or revision cycle; it does not silently replace the approved claim.</li>
        </ol>
        <p>Existing approved wording requested for a new or unknown channel is a Path C channel-approval-only item: it goes directly to Compliance, skips Academic Studies, and cannot change the approved wording.</p>
      </details>
    </section>

    <section className="fd-guide-section" aria-labelledby="guide-duplicates-heading">
      <h3 id="guide-duplicates-heading">Duplicate claims and privacy</h3>
      <p>Drafts and review packages are private to their submitter and admins; assigned reviewers can access their review stage.</p>
      <p>Submitting identical wording for the same product links you to the existing claim and its progress, not the original package or notes. Similar wording requires your acknowledgment before a separate private claim is created.</p>
      <p>Approved copy may appear as an optional Ivy shortcut. Direct linking requires approval for every selected channel. Unknown or unapproved channels go directly to Compliance on Path C for channel approval only, skipping Academic Studies. Only admins can import legacy copy.</p>
    </section>

    <section className="fd-guide-section" aria-labelledby="guide-evidence-heading">
      <h3 id="guide-evidence-heading">Evidence and market references</h3>
      <div className="fd-guide-grid">
        <div className="fd-guide-card">
          <h4>Path A studies</h4>
          <p>The dossier stores and displays only the top three highest-scoring matched clinical studies. Academic Studies must still verify human relevance, ingredient identity, formulation, route, dose, outcomes and limits. A score or matched study is not approval.</p>
        </div>
        <div className="fd-guide-card">
          <h4>Path C evidence</h4>
          <p>General nutritional and well-being research is capped at the top three authoritative sources. It provides context for routine/lifestyle or label-based copy and does not establish a product-specific physiological benefit.</p>
        </div>
        <div className="fd-guide-card">
          <h4>Market references</h4>
          <p>Every Path C option includes up to three non-academic brand or product examples, or a no-match message. They show similar wording only: they are not studies and do not substantiate the claim. Market references are not shown on Path A cards.</p>
        </div>
        <div className="fd-guide-card">
          <h4>Authoritative-source rule</h4>
          <p>Authoritative evidence is limited to verified academic, peer-reviewed, government or institutional domains. Flashcards, study guides, test-prep pages, student-answer sites and retail, blog or affiliate sources are excluded. Unrecognized domains receive no default authoritative score.</p>
        </div>
      </div>
    </section>

    <section className="fd-guide-section" aria-labelledby="guide-types-heading">
      <h3 id="guide-types-heading">Types of claims &amp; FDA rules</h3>
      <div className="fd-guide-grid">
        <div className="fd-guide-card">
          <h4>Structure/function</h4>
          <p>Describes how a product affects normal body structure or function, such as “supports digestive health.” It must be truthful and substantiated, and it routes through Path A.</p>
        </div>
        <div className="fd-guide-card">
          <h4>Nutrient content</h4>
          <p>For eligible nutrients, 10% to less than 20% Daily Value per serving may qualify for “good source”; 20% or more may qualify for “high in” or “excellent source.” Check the specific variety’s label and all applicable conditions.</p>
          <p>0 g added sugars on the panel is a starting point, not approval of “no added sugar”: ingredient, processing and disclosure requirements under <a href="https://www.ecfr.gov/current/title-21/section-101.60#p-101.60(c)(2)" target="_blank" rel="noreferrer">21 CFR 101.60(c)(2)</a> still apply.</p>
        </div>
        <div className="fd-guide-card">
          <h4>Whole-food / process identity</h4>
          <p>Names what a food is or describes verified taste, texture, convenience or processing, without implying a physiological benefit. Confirm the wording and product facts with Compliance.</p>
        </div>
        <div className="fd-guide-card">
          <h4>Disease claims</h4>
          <p>Claims to diagnose, treat, cure, mitigate or prevent disease may cause a product to be regulated as an unapproved drug. Ivy flags risky language and screens some wording, but automated checks are not exhaustive; Compliance must review every claim.</p>
        </div>
      </div>
    </section>

    <section className="fd-guide-section" aria-labelledby="guide-products-heading">
      <h3 id="guide-products-heading">Supplements vs. conventional foods</h3>
      <div className="fd-guide-grid fd-guide-product-grid">
        <div className="fd-guide-card fd-guide-product-card">
          <div className="fd-guide-product-copy">
            <h4>Dietary supplements</h4>
            <p>Fruits &amp; Veggies, Fiber &amp; Spice and Whole Health System are supplements. Supplement structure/function claims require the DSHEA disclaimer. Check proprietary blends, ingredient identity, study form and dose; a blend total alone does not establish an individual ingredient dose.</p>
            <span className="fd-guide-product-badge is-supplement">Requires DSHEA disclaimer</span>
          </div>
          <div className="fd-guide-product-strip">
            <img src="/images/fruits-veggies.png" alt="Fruits and Veggies supplement bottles" />
            <img src="/images/fiber-spice.png" alt="Fiber and Spice supplement bottle" />
            <img src="/images/whole-health-system.png" alt="Whole Health System supplements" />
          </div>
        </div>
        <div className="fd-guide-card fd-guide-product-card">
          <div className="fd-guide-product-copy">
            <h4>Guiltless Snacks</h4>
            <p>These are conventional foods, not supplements. Use the specific variety’s Nutrition Facts and applicable FDA food-labeling rules under <a href="https://www.ecfr.gov/current/title-21/chapter-I/subchapter-B/part-101" target="_blank" rel="noreferrer">21 CFR Part 101</a>; do not use the supplement DSHEA disclaimer.</p>
            <span className="fd-guide-product-badge is-food">21 CFR Part 101 · Conventional Food</span>
          </div>
          <div className="fd-guide-product-strip is-food">
            <img src="/images/guiltless-snacks.png" alt="Guiltless Snacks packages" />
          </div>
        </div>
      </div>
    </section>
  </article>;
}
