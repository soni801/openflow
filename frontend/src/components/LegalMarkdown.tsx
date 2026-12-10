import { Fragment, type ReactNode } from 'react';

export function extractMarkdownTitle(markdown: string): {
  title: string | null;
  body: string;
} {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const firstNonEmpty = lines.findIndex((line) => line.trim() !== '');
  if (firstNonEmpty === -1) {
    return { title: null, body: '' };
  }
  const match = lines[firstNonEmpty].match(/^#\s+(.+?)\s*#*$/);
  if (!match) {
    return { title: null, body: lines.join('\n') };
  }
  const remaining = [
    ...lines.slice(0, firstNonEmpty),
    ...lines.slice(firstNonEmpty + 1),
  ].join('\n');
  return { title: match[1].trim(), body: remaining };
}

function isSafeHref(url: string): boolean {
  const trimmed = url.trim().toLowerCase();
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('mailto:') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('#')
  );
}

function isExternalHref(url: string): boolean {
  const trimmed = url.trim().toLowerCase();
  return trimmed.startsWith('https://') || trimmed.startsWith('http://');
}

function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRe = /(`[^`]+`|\[[^\]]+\]\([^)]+\)|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let lastIndex = 0;
  let key = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={key++}
          className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[13px] text-emerald-300"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('[')) {
      const linkMatch = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (linkMatch && isSafeHref(linkMatch[2])) {
        const href = linkMatch[2].trim();
        const external = isExternalHref(href);
        nodes.push(
          <a
            key={key++}
            href={href}
            {...(external
              ? { target: '_blank', rel: 'noopener noreferrer' }
              : {})}
            className="text-emerald-300 underline decoration-emerald-500/50 underline-offset-2 hover:text-emerald-200"
          >
            {linkMatch[1]}
          </a>,
        );
      } else {
        nodes.push(linkMatch ? linkMatch[1] : token);
      }
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={key++} className="font-semibold text-slate-100">
          {renderInline(token.slice(2, -2))}
        </strong>,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={key++} className="italic text-slate-200">
          {renderInline(token.slice(1, -1))}
        </em>,
      );
    } else {
      nodes.push(token);
    }
    lastIndex = tokenRe.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

type Block =
  | { type: 'heading'; level: 2 | 3 | 4; text: string; id?: string }
  | { type: 'hr' }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'paragraph'; text: string };

function parseTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  const cells = parseTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function isBlockStarter(line: string, nextLine?: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^#{1,4}\s+/.test(trimmed)) return true;
  if (/^(-{3,}|\*{3,})$/.test(trimmed)) return true;
  if (/^[-*]\s+/.test(trimmed)) return true;
  if (/^\d+\.\s+/.test(trimmed)) return true;
  if (/^>\s?/.test(trimmed)) return true;
  if (trimmed.includes('|') && nextLine && isTableSeparator(nextLine)) {
    return true;
  }
  return false;
}

function parseMarkdown(markdown: string): {
  blocks: Block[];
  toc: { id: string; title: string }[];
} {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  const toc: { id: string }[] & { id: string; title: string }[] = [];
  let sectionIndex = 0;
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+?)\s*#*$/);
    if (headingMatch) {
      const levelNum = Math.min(Math.max(headingMatch[1].length, 2), 4) as
        | 2
        | 3
        | 4;
      const text = headingMatch[2].trim();
      let id: string | undefined;
      if (levelNum === 2) {
        sectionIndex += 1;
        id = `sec-${sectionIndex}`;
        toc.push({ id, title: text });
      }
      blocks.push({ type: 'heading', level: levelNum, text, id });
      i++;
      continue;
    }

    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const headers = parseTableRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length) {
        const rowTrimmed = lines[i].trim();
        if (!rowTrimmed || !rowTrimmed.includes('|')) break;
        rows.push(parseTableRow(rowTrimmed));
        i++;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ''));
        i++;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i++;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    const paraLines: string[] = [trimmed];
    i++;
    while (
      i < lines.length &&
      !isBlockStarter(lines[i], lines[i + 1])
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join(' ') });
  }

  return { blocks, toc };
}

export function LegalMarkdown({ markdown }: { markdown: string }) {
  const { blocks, toc } = parseMarkdown(markdown);

  return (
    <>
      {toc.length >= 3 && (
        <nav
          aria-label="Contents"
          className="no-print animate-stagger-in border-b border-slate-800/80 py-6"
          style={{ animationDelay: '70ms' }}
        >
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Contents
          </h2>
          <ol className="mt-3 grid gap-x-8 gap-y-1.5 text-xs sm:grid-cols-2">
            {toc.map((entry, idx) => (
              <li key={entry.id}>
                <a
                  href={`#${entry.id}`}
                  className="inline-flex items-baseline gap-2 text-slate-300 transition hover:text-emerald-300 hover:underline"
                >
                  <span className="w-5 shrink-0 font-mono text-emerald-400/80">
                    {idx + 1}.
                  </span>
                  <span>{entry.title}</span>
                </a>
              </li>
            ))}
          </ol>
        </nav>
      )}

      <article
        className="animate-stagger-in space-y-5 pt-7 text-[15px] leading-7 text-slate-300"
        style={{ animationDelay: '100ms' }}
      >
        {blocks.map((block, idx) => {
          switch (block.type) {
            case 'heading':
              if (block.level === 2) {
                return (
                  <h2
                    key={idx}
                    id={block.id}
                    className="scroll-mt-16 border-t border-slate-800/80 pt-6 text-lg font-semibold text-slate-50 first:border-t-0 first:pt-0"
                  >
                    {renderInline(block.text)}
                  </h2>
                );
              }
              if (block.level === 3) {
                return (
                  <h3
                    key={idx}
                    className="pt-2 text-base font-semibold text-slate-100"
                  >
                    {renderInline(block.text)}
                  </h3>
                );
              }
              return (
                <h4
                  key={idx}
                  className="pt-1 text-sm font-semibold uppercase tracking-wide text-slate-300"
                >
                  {renderInline(block.text)}
                </h4>
              );
            case 'hr':
              return <hr key={idx} className="border-slate-800/80" />;
            case 'paragraph':
              return <p key={idx}>{renderInline(block.text)}</p>;
            case 'blockquote':
              return (
                <blockquote
                  key={idx}
                  className="border-l-2 border-emerald-500/50 pl-4 text-sm text-slate-300"
                >
                  {block.lines.map((line, lineIdx) => (
                    <Fragment key={lineIdx}>
                      {lineIdx > 0 && <br />}
                      {renderInline(line)}
                    </Fragment>
                  ))}
                </blockquote>
              );
            case 'ul':
              return (
                <ul key={idx} className="list-disc space-y-1.5 pl-6">
                  {block.items.map((item, itemIdx) => (
                    <li key={itemIdx}>{renderInline(item)}</li>
                  ))}
                </ul>
              );
            case 'ol':
              return (
                <ol key={idx} className="list-decimal space-y-1.5 pl-6">
                  {block.items.map((item, itemIdx) => (
                    <li key={itemIdx}>{renderInline(item)}</li>
                  ))}
                </ol>
              );
            case 'table':
              return (
                <div
                  key={idx}
                  className="overflow-x-auto rounded-lg border border-slate-800"
                >
                  <table className="w-full border-collapse text-left text-xs sm:text-sm">
                    <thead className="bg-slate-900/80 text-slate-200">
                      <tr>
                        {block.headers.map((header, hIdx) => (
                          <th
                            key={hIdx}
                            className="border-b border-slate-800 px-3.5 py-2.5 font-semibold"
                          >
                            {renderInline(header)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80 text-slate-300">
                      {block.rows.map((row, rIdx) => (
                        <tr key={rIdx}>
                          {block.headers.map((_, cIdx) => (
                            <td key={cIdx} className="px-3.5 py-2.5 align-top">
                              {renderInline(row[cIdx] ?? '')}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
          }
        })}
      </article>
    </>
  );
}
