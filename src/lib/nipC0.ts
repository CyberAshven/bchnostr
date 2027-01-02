// NIP-C0 Code Snippets (kind 1337).

export const CODE_SNIPPET_KIND = 1337;

export const CODE_EXTENSIONS: Record<string, string> = {
  javascript: 'js',
  typescript: 'ts',
  python: 'py',
  rust: 'rs',
  go: 'go',
  java: 'java',
  c: 'c',
  cpp: 'cpp',
  csharp: 'cs',
  ruby: 'rb',
  php: 'php',
  shell: 'sh',
  bash: 'sh',
  html: 'html',
  css: 'css',
  json: 'json',
  yaml: 'yaml',
  sql: 'sql',
  kotlin: 'kt',
  swift: 'swift',
  tsx: 'tsx',
  jsx: 'jsx',
};

export interface CodeSnippetInput {
  code: string;
  language?: string;
  name?: string;
  extension?: string;
  description?: string;
  runtime?: string;
  licenses?: string[];
  dependencies?: string[];
  repositories?: string[];
  createdAt?: number;
}

export interface CodeSnippetTemplate {
  kind: typeof CODE_SNIPPET_KIND;
  content: string;
  tags: string[][];
  created_at: number;
}

export interface ParsedCodeSnippet {
  code: string;
  language?: string;
  name?: string;
  extension?: string;
  description?: string;
  runtime?: string;
  licenses: string[];
  dependencies: string[];
  repositories: string[];
}

function validRepo(value: string): boolean {
  return /^https?:\/\/\S+$/i.test(value) || /^30617:[0-9a-f]{64}:[^\s]+$/i.test(value);
}

export function buildCodeSnippetTemplate(input: CodeSnippetInput): CodeSnippetTemplate {
  if (!input.code.trim()) throw new Error('Code snippet is empty');
  const tags: string[][] = [];
  const language = input.language?.trim().toLowerCase();
  if (language) {
    if (!/^[a-z0-9_+#.-]+$/.test(language)) throw new Error('Invalid language tag');
    tags.push(['l', language]);
  }
  if (input.name?.trim()) {
    const name = input.name.trim().replace(/[\r\n]+/g, ' ').slice(0, 200);
    tags.push(['name', name]);
  }
  const extension = input.extension?.trim().replace(/^\./, '').toLowerCase();
  if (extension) {
    if (!/^[a-z0-9]+$/.test(extension)) throw new Error('Invalid file extension');
    tags.push(['extension', extension]);
  }
  if (input.description?.trim()) tags.push(['description', input.description.trim()]);
  if (input.runtime?.trim()) tags.push(['runtime', input.runtime.trim()]);
  for (const license of (input.licenses || []).map((l) => l.trim()).filter(Boolean)) {
    tags.push(['license', license]);
  }
  for (const dep of (input.dependencies || []).map((d) => d.trim()).filter(Boolean)) {
    tags.push(['dep', dep]);
  }
  for (const repo of (input.repositories || []).map((r) => r.trim()).filter(Boolean)) {
    if (!validRepo(repo)) throw new Error('Invalid repository reference');
    tags.push(['repo', repo]);
  }
  return {
    kind: CODE_SNIPPET_KIND,
    content: input.code,
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parseCodeSnippet(event: {
  kind?: number;
  content?: string;
  tags?: string[][];
}): ParsedCodeSnippet | null {
  if (event.kind !== CODE_SNIPPET_KIND || typeof event.content !== 'string' || !Array.isArray(event.tags)) return null;
  const value = (name: string) => event.tags!.find((t) => t[0] === name)?.[1];
  const all = (name: string) => event.tags!.filter((t) => t[0] === name && t[1]).map((t) => t[1]);
  return {
    code: event.content,
    ...(value('l') ? { language: value('l') } : {}),
    ...(value('name') ? { name: value('name') } : {}),
    ...(value('extension') ? { extension: value('extension') } : {}),
    ...(value('description') ? { description: value('description') } : {}),
    ...(value('runtime') ? { runtime: value('runtime') } : {}),
    licenses: all('license'),
    dependencies: all('dep'),
    repositories: all('repo'),
  };
}

export function defaultSnippetExtension(language: string): string {
  return CODE_EXTENSIONS[language.trim().toLowerCase()] || '';
}
