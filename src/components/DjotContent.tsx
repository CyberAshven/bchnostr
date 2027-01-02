import React, { createElement, useMemo, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { parseDjot, type DjotBlock, type DjotInline } from '../lib/djot';

interface DjotContentProps {
  content: string;
  className?: string;
}

function renderInline(nodes: DjotInline[], keyPrefix = 'i'): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (node.type) {
      case 'text':
        return <React.Fragment key={key}>{node.value}</React.Fragment>;
      case 'break':
        return <br key={key} />;
      case 'strong':
        return <strong key={key} className="font-semibold">{renderInline(node.children, key)}</strong>;
      case 'emphasis':
        return <em key={key}>{renderInline(node.children, key)}</em>;
      case 'code':
        return (
          <code key={key} className="px-1 py-0.5 rounded bg-muted font-mono text-[0.85em] break-words">
            {node.value}
          </code>
        );
      case 'link': {
        const children = renderInline(node.children, key);
        if (node.href.startsWith('/') && node.kind !== 'external') {
          return (
            <Link key={key} to={node.href} className="text-primary hover:underline break-words">
              {children}
            </Link>
          );
        }
        return (
          <a
            key={key}
            href={node.href}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="text-primary hover:underline break-words"
          >
            {children}
          </a>
        );
      }
      case 'wikilink': {
        const target = `/wiki/${encodeURIComponent(node.dTag)}`;
        const children = node.children.length > 0 ? renderInline(node.children, key) : node.dTag;
        return (
          <Link
            key={key}
            to={target}
            className="text-primary hover:underline decoration-dotted break-words"
            title={`Wiki: ${node.dTag}`}
          >
            {children}
          </Link>
        );
      }
      default:
        return null;
    }
  });
}

function renderBlock(block: DjotBlock, index: number): ReactNode {
  const key = `b-${index}`;
  switch (block.type) {
    case 'heading': {
      const level = Math.min(6, Math.max(1, block.level));
      const sizes: Record<number, string> = {
        1: 'text-2xl font-bold mt-5 mb-2',
        2: 'text-xl font-bold mt-4 mb-2',
        3: 'text-lg font-semibold mt-3 mb-1.5',
        4: 'text-base font-semibold mt-3 mb-1',
        5: 'text-sm font-semibold mt-2 mb-1',
        6: 'text-xs font-semibold uppercase tracking-wide mt-2 mb-1',
      };
      return createElement(
        `h${level}`,
        { key, className: `${sizes[level]} break-words` },
        renderInline(block.children, key),
      );
    }
    case 'paragraph':
      return (
        <p key={key} className="my-2 leading-relaxed break-words">
          {renderInline(block.children, key)}
        </p>
      );
    case 'code':
      return (
        <pre key={key} className="my-3 p-3 rounded-xl bg-muted overflow-x-auto text-xs leading-relaxed">
          <code className={block.language ? `language-${block.language}` : undefined}>{block.value}</code>
        </pre>
      );
    case 'blockquote':
      return (
        <blockquote key={key} className="my-3 pl-3 border-l-2 border-primary/40 text-muted-foreground">
          {block.children.map((child, i) => renderBlock(child, i))}
        </blockquote>
      );
    case 'list':
      return block.ordered ? (
        <ol key={key} start={block.start} className="my-2 pl-5 list-decimal space-y-1">
          {block.items.map((item, i) => (
            <li key={`${key}-${i}`} className="break-words">{renderInline(item, `${key}-${i}`)}</li>
          ))}
        </ol>
      ) : (
        <ul key={key} className="my-2 pl-5 list-disc space-y-1">
          {block.items.map((item, i) => (
            <li key={`${key}-${i}`} className="break-words">{renderInline(item, `${key}-${i}`)}</li>
          ))}
        </ul>
      );
    default:
      return null;
  }
}

/**
 * Safely render NIP-54 Djot content as React nodes. No HTML is ever injected.
 */
export default function DjotContent({ content, className }: DjotContentProps) {
  const doc = useMemo(() => parseDjot(content), [content]);
  if (doc.blocks.length === 0) return null;
  return (
    <div className={`text-sm ${className || ''}`}>
      {doc.blocks.map((block, i) => renderBlock(block, i))}
    </div>
  );
}
