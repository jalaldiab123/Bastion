'use client';

import { useState, type FormEvent } from 'react';

import type { PolicyEvaluationResult } from '@bastion/policy-engine';
import { StatusBadge } from '@bastion/ui';

type Option = Readonly<{ id: string; label: string }>;

export function PolicySimulator({
  agents,
  environments,
}: Readonly<{ agents: readonly Option[]; environments: readonly Option[] }>) {
  const [result, setResult] = useState<PolicyEvaluationResult | null>(null);
  const [error, setError] = useState(false);
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setPending(true);
    setError(false);
    setResult(null);
    try {
      const body = new URLSearchParams();
      new FormData(event.currentTarget).forEach((value, key) => {
        if (typeof value === 'string') body.append(key, value);
      });
      const response = await fetch('/api/control-plane/policies/simulate', {
        body,
        cache: 'no-store',
        headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        method: 'POST',
      });
      if (!response.ok) throw new Error('simulation_rejected');
      setResult((await response.json()) as PolicyEvaluationResult);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <section className="panel">
        <form onSubmit={submit}>
          <label htmlFor="simulationEnvironment">Environment</label>
          <select id="simulationEnvironment" name="environmentId" required>
            <option value="">Select an environment</option>
            {environments.map((environment) => (
              <option key={environment.id} value={environment.id}>
                {environment.label}
              </option>
            ))}
          </select>
          <label htmlFor="simulationAgent">Agent</label>
          <select id="simulationAgent" name="agentId" required>
            <option value="">Select an active agent</option>
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.label}
              </option>
            ))}
          </select>
          <label htmlFor="simulationTool">Tool</label>
          <input
            id="simulationTool"
            name="tool"
            defaultValue="invoice_payment"
            maxLength={64}
            required
          />
          <label htmlFor="simulationAction">Action</label>
          <input
            id="simulationAction"
            name="action"
            defaultValue="create"
            maxLength={64}
            required
          />
          <label htmlFor="simulationResource">Resource type (optional)</label>
          <input id="simulationResource" name="resourceType" maxLength={64} />
          <label htmlFor="simulationAttributes">Attributes JSON</label>
          <textarea
            id="simulationAttributes"
            className="policy-document"
            name="attributes"
            defaultValue={'{\n  "amount": 500,\n  "currency": "USD"\n}'}
            maxLength={65_536}
            spellCheck={false}
            required
          />
          <button type="submit" disabled={pending}>
            {pending ? 'Simulating…' : 'Simulate'}
          </button>
        </form>
      </section>
      {error ? <p role="alert">The simulation request was rejected.</p> : null}
      {result === null ? null : (
        <section aria-live="polite" className="panel">
          <div className="panel-header">
            <h2>Simulation result</h2>
            <StatusBadge status={result.effect} />
          </div>
          <p>
            Reason: {result.reasonCode} · Default deny: {result.defaulted ? 'Yes' : 'No'} · Engine:{' '}
            {result.engineVersion}
          </p>
          <h3>Matched rules</h3>
          {result.matchedRules.length === 0 ? <p>No rule matched.</p> : null}
          <ul>
            {result.matchedRules.map((rule) => (
              <li key={`${rule.policyId}:${rule.policyVersion}:${rule.ruleKey}`}>
                {rule.policyKey} v{rule.policyVersion} / {rule.ruleKey}: {rule.effect} (
                {rule.reasonCode})
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
