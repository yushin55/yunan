import { TERMS, TERMS_EFFECTIVE } from "../features/legal/terms";

/** The terms of use: what the service is, and what happens to recordings (they may go to GPT and similar AI). */
export default function TermsPage() {
  return (
    <main className="terms-page" data-testid="terms">
      <header>
        <span className="eyebrow">WHOSE SIDE?</span>
        <h1>이용약관</h1>
        <p className="muted small">시행일: {TERMS_EFFECTIVE}</p>
      </header>
      {TERMS.map((section) => (
        <section key={section.title}>
          <h2>{section.title}</h2>
          {section.body?.map((text) => (
            <p key={text}>{text}</p>
          ))}
          {section.items && (
            <ol>
              {section.items.map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ol>
          )}
        </section>
      ))}
    </main>
  );
}
