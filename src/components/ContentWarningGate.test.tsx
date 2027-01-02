import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import ContentWarningGate from './ContentWarningGate';

describe('ContentWarningGate (NIP-36)', () => {
  it('renders children normally without a content-warning tag', () => {
    render(
      <ContentWarningGate tags={[['t', 'bch']]}>
        <p>Visible post</p>
      </ContentWarningGate>,
    );
    expect(screen.getByText('Visible post')).toBeInTheDocument();
  });

  it('hides sensitive content until Show content is clicked', () => {
    render(
      <ContentWarningGate tags={[['content-warning', 'Spoilers'], ['l', 'spoiler', 'content-warning']]}>
        <p>Hidden post body</p>
      </ContentWarningGate>,
    );
    expect(screen.queryByText('Hidden post body')).not.toBeInTheDocument();
    expect(screen.getByText('Spoilers')).toBeInTheDocument();
    expect(screen.getByText('spoiler')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /show content/i }));
    expect(screen.getByText('Hidden post body')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^hide$/i }));
    expect(screen.queryByText('Hidden post body')).not.toBeInTheDocument();
  });

  it('uses a default reason when the tag carries no text', () => {
    render(
      <ContentWarningGate tags={[['content-warning']]}>
        <p>Hidden</p>
      </ContentWarningGate>,
    );
    expect(screen.getByText('Sensitive content')).toBeInTheDocument();
  });
});
