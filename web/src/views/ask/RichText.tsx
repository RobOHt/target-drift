/**
 * Narrative text with **bold** markers around key numbers, rendered as React text nodes and <strong>
 * (never innerHTML). An unmatched marker is shown as it is.
 */
import { Fragment } from 'react';

export function splitBold(text: string): { text: string; bold: boolean }[] {
  const parts = text.split('**');
  // An even number of parts means one marker has no partner: glue the last two parts back together.
  if (parts.length % 2 === 0) {
    const tail = parts.pop() ?? '';
    parts[parts.length - 1] = `${parts[parts.length - 1] ?? ''}**${tail}`;
  }
  return parts.map((t, i) => ({ text: t, bold: i % 2 === 1 })).filter((p) => p.text !== '');
}

export function stripBold(text: string): string {
  return splitBold(text)
    .map((p) => p.text)
    .join('');
}

export function RichText({ text }: { text: string }) {
  return (
    <>
      {splitBold(text).map((p, i) => (p.bold ? <strong key={i}>{p.text}</strong> : <Fragment key={i}>{p.text}</Fragment>))}
    </>
  );
}
