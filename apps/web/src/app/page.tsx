export default function HomePage() {
  return (
    <main>
      <p className="eyebrow">Development foundation</p>
      <h1>Bastion</h1>
      <p className="summary">
        This unfinished control-plane shell validates the Phase 1 monorepo and local infrastructure.
      </p>
      <section aria-labelledby="scope-heading">
        <h2 id="scope-heading">Current scope</h2>
        <ul>
          <li>Process liveness and PostgreSQL readiness endpoints</li>
          <li>Strict TypeScript, structured logging, and validated configuration</li>
          <li>No authentication, organizations, policies, approvals, or agent actions</li>
        </ul>
      </section>
      <p className="warning" role="status">
        Development build only. Bastion is not production-ready.
      </p>
    </main>
  );
}
