'use client';

import { useState, type FormEvent } from 'react';

export function ContactForm() {
  const [submitted, setSubmitted] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setSubmitted(true);
  }

  if (submitted) {
    return (
      <div className="contact-success" role="status">
        <span aria-hidden="true">✓</span>
        <div>
          <h2>Demo request captured locally</h2>
          <p>
            This development form does not transmit or store your information. Sales integration is
            intentionally not configured yet.
          </p>
          <button
            className="button button--secondary"
            onClick={() => setSubmitted(false)}
            type="button"
          >
            Return to form
          </button>
        </div>
      </div>
    );
  }

  return (
    <form className="contact-form" onSubmit={submit}>
      <div className="form-grid">
        <div className="field">
          <label htmlFor="contactName">Name</label>
          <input autoComplete="name" id="contactName" name="name" required />
        </div>
        <div className="field">
          <label htmlFor="contactEmail">Work email</label>
          <input autoComplete="email" id="contactEmail" name="email" required type="email" />
        </div>
      </div>
      <div className="field">
        <label htmlFor="contactCompany">Company</label>
        <input autoComplete="organization" id="contactCompany" name="company" required />
      </div>
      <div className="field">
        <label htmlFor="contactUseCase">What are your agents expected to do?</label>
        <textarea
          aria-describedby="contactUseCaseHelp"
          id="contactUseCase"
          maxLength={800}
          name="useCase"
          required
        />
        <p className="field-help" id="contactUseCaseHelp">
          Do not include credentials, customer data, or other sensitive information.
        </p>
      </div>
      <button className="button button--primary" type="submit">
        Preview demo request
      </button>
      <p className="form-disclosure">
        Local demonstration only. This form is not connected to email, CRM, or a database.
      </p>
    </form>
  );
}
