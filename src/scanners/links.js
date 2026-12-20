import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { isInside, toPosix } from '../util.js';

const SKIP_TARGET = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#?$)/i;

export function markdownFiles(repoDir) {
  const files = [];
  const rootReadme = join(repoDir, 'README.md');
  if (existsSync(rootReadme)) files.push('README.md');
  const docsDir = join(repoDir, 'docs');
  if (!existsSync(docsDir)) return files;
  const walk = (dir, depth) => {
    if (depth > 3) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs, depth + 1);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        files.push(toPosix(relative(repoDir, abs)));
      }
    }
  };
  walk(docsDir, 0);
  return files;
}

export function slugHeading(text) {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s+/g, '-');
}

function headingTextOf(line) {
  let level = 0;
  while (level < line.length && line[level] === '#') level += 1;
  if (level < 1 || level > 6) return null;
  if (line[level] !== ' ' && line[level] !== '\t') return null;
  let text = line.slice(level).trim();
  while (text.endsWith('#')) text = text.slice(0, -1);
  return text.trim();
}

function htmlAnchorsOf(line) {
  const anchors = [];
  let index = line.indexOf('<a ');
  while (index !== -1) {
    const close = line.indexOf('>', index);
    const tag = close === -1 ? line.slice(index) : line.slice(index, close);
    for (const name of ['id="', 'name="']) {
      const at = tag.indexOf(name);
      if (at !== -1) {
        const end = tag.indexOf('"', at + name.length);
        if (end !== -1) anchors.push(tag.slice(at + name.length, end).toLowerCase());
      }
    }
    index = close === -1 ? -1 : line.indexOf('<a ', close);
  }
  return anchors;
}

export function anchorsOf(markdownText) {
  const anchors = new Set();
  let inFence = false;
  for (const line of markdownText.split('\n')) {
    if (line.trimStart().startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const heading = headingTextOf(line);
    if (heading !== null) anchors.add(slugHeading(heading));
    for (const anchor of htmlAnchorsOf(line)) anchors.add(anchor);
  }
  return anchors;
}

function editDistance(a, b) {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const table = Array.from({ length: rows }, () => new Array(cols).fill(0));
  for (let i = 0; i < rows; i += 1) table[i][0] = i;
  for (let j = 0; j < cols; j += 1) table[0][j] = j;
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      table[i][j] = Math.min(table[i - 1][j] + 1, table[i][j - 1] + 1, table[i - 1][j - 1] + cost);
    }
  }
  return table[a.length][b.length];
}

function closestAnchor(anchor, anchors) {
  const scored = [...anchors]
    .map((candidate) => ({ candidate, distance: editDistance(anchor, candidate) }))
    .filter((entry) => entry.distance > 0)
    .sort((a, b) => a.distance - b.distance || a.candidate.localeCompare(b.candidate));
  if (scored.length === 0) return null;
  const best = scored[0];
  if (best.distance > 2) return null;
  const ties = scored.filter((entry) => entry.distance === best.distance);
  if (ties.length > 1) return null;
  return best.candidate;
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Find inline Markdown links and images in one line without a backtracking regex. */
export function findLinks(line) {
  const links = [];
  let index = 0;
  while (index < line.length) {
    const open = line.indexOf('[', index);
    if (open === -1) break;
    const closeBracket = line.indexOf(']', open + 1);
    if (closeBracket === -1) break;
    if (line[closeBracket + 1] !== '(') {
      index = open + 1;
      continue;
    }
    const targetStart = closeBracket + 2;
    let end = targetStart;
    while (end < line.length && line[end] !== ' ' && line[end] !== '\t' && line[end] !== ')') end += 1;
    if (end === targetStart) {
      index = end;
      continue;
    }
    const isImage = open > 0 && line[open - 1] === '!';
    links.push({
      index: isImage ? open - 1 : open,
      isImage,
      text: line.slice(open + 1, closeBracket),
      target: line.slice(targetStart, end),
      targetStart
    });
    index = end;
  }
  return links;
}

function brokenTargetFinding({ relativeFile, lineIndex, link, targetRelative, isImage }) {
  const pathPart = link.target.split('#')[0];
  return {
    id: `broken-link:${relativeFile}:${link.target}`,
    kind: isImage ? 'missing-image' : 'broken-link',
    severity: 'medium',
    file: relativeFile,
    line: lineIndex + 1,
    column: link.index + 1,
    title: isImage ? `Missing image \`${pathPart}\`` : `Broken link to \`${pathPart}\``,
    evidence: `${relativeFile}:${lineIndex + 1}: [${link.text}](${link.target}) points at ${targetRelative}, which does not exist`,
    suggestion: isImage ? 'Restore the image or remove the embed.' : 'Create the page, fix the path, or remove the link.',
    suggestedAction: 'needs_human',
    fix: null
  };
}

function anchorFinding({ relativeFile, lineIndex, link, anchorPart, anchorColumn, targetRelative }) {
  const anchors = anchorsOf(readFileSync(targetRelative.abs, 'utf8'));
  if (anchors.has(anchorPart.toLowerCase())) return null;
  const closest = closestAnchor(anchorPart.toLowerCase(), anchors);
  const base = {
    id: `broken-anchor:${relativeFile}:${link.target}`,
    kind: 'broken-anchor',
    severity: 'medium',
    file: relativeFile,
    line: lineIndex + 1,
    column: anchorColumn,
    title: `Anchor \`#${anchorPart}\` does not exist in ${targetRelative.display}`,
    evidence: `${relativeFile}:${lineIndex + 1}: [${link.text}](${link.target}) — ${targetRelative.display} has no heading with that anchor`,
    suggestion: closest ? `The closest heading anchor is \`#${closest}\`.` : `Available anchors: ${[...anchors].slice(0, 8).join(', ') || '(none)'}`
  };
  if (!closest) return { ...base, suggestedAction: 'needs_human', fix: null };
  return {
    ...base,
    suggestedAction: 'apply',
    fix: { type: 'replace-text', file: relativeFile, line: lineIndex + 1, column: anchorColumn, from: `#${anchorPart}`, to: `#${closest}` }
  };
}

function scanLink(repoDir, relativeFile, lineIndex, link, findings) {
  const isImage = Boolean(link.isImage);
  if (SKIP_TARGET.test(link.target) && !link.target.startsWith('#')) return;
  if (link.target.includes('{') || link.target.includes('<')) return;
  const hashIndex = link.target.indexOf('#');
  const pathPart = hashIndex === -1 ? link.target : link.target.slice(0, hashIndex);
  const anchorPart = hashIndex === -1 ? '' : link.target.slice(hashIndex + 1);
  const targetAbs = pathPart === '' ? join(repoDir, relativeFile) : resolve(repoDir, dirname(relativeFile), safeDecode(pathPart));
  if (!isInside(repoDir, targetAbs)) return;
  const targetRelative = { abs: targetAbs, display: toPosix(relative(repoDir, targetAbs)) };
  if (!existsSync(targetAbs) || statSync(targetAbs).isDirectory()) {
    findings.push(brokenTargetFinding({ relativeFile, lineIndex, link, targetRelative: targetRelative.display, isImage }));
    return;
  }
  if (anchorPart === '' || !targetAbs.toLowerCase().endsWith('.md')) return;
  const anchorColumn = link.targetStart + hashIndex + 1;
  const finding = anchorFinding({ relativeFile, lineIndex, link, anchorPart, anchorColumn, targetRelative });
  if (finding) findings.push(finding);
}

/** Relative Markdown links, images and heading anchors that no longer resolve. */
export function scanLinks(repoDir) {
  const findings = [];
  for (const relativeFile of markdownFiles(repoDir)) {
    const lines = readFileSync(join(repoDir, relativeFile), 'utf8').split('\n');
    let inFence = false;
    lines.forEach((line, lineIndex) => {
      if (line.trimStart().startsWith('```')) {
        inFence = !inFence;
        return;
      }
      if (inFence) return;
      for (const link of findLinks(line)) {
        scanLink(repoDir, relativeFile, lineIndex, link, findings);
      }
    });
  }
  return findings;
}
