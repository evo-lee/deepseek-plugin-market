// Verifier prompts and criteria handling, ported from
// llm_verifier/prompts.py (criteria files, normalization) and
// llm_verifier/fine_grained_reward.py + progress.py (prompt text).
//
// The prompt text is reproduced exactly: the reference implementation's
// results depend on it, and the score tags must land at the same position.

import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SCALE_DESCRIPTION, SCORE_FORMAT } from './scale.js';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const FORMAT_HINT = `Expected criteria-file layout (see criteria/TEMPLATE.md):

    # <title>

    ## Ground Truth Note        <- optional

    <one paragraph the verifier always sees>

    ## Criteria

    ### <Criterion Name>        <- id is slugged from the name;
                                   pin one with \`### Name {#id}\`
    <instruction for this criterion>
`;

const CRIT_ID = /^(.*?)\s*\{#([A-Za-z0-9_-]+)\}\s*$/;
const HTML_COMMENT = /<!--[\s\S]*?-->/g;

/** lowercase, alnum + underscores, truncated to 40 chars. */
export function slug(text) {
  const out = String(text).toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const trimmed = out.replace(/^_+/, '').replace(/_+$/, '');
  return trimmed.slice(0, 40).replace(/_+$/, '') || 'criterion';
}

function dedupId(cid, seen) {
  let out = cid;
  let n = 1;
  while (seen.has(out)) {
    n += 1;
    out = `${cid}_${n}`;
  }
  seen.add(out);
  return out;
}

/** Directories searched for a bare criteria name. */
function criteriaDirs(cwd) {
  const dirs = [join(PACKAGE_ROOT, 'criteria')];
  if (cwd) dirs.push(join(cwd, 'criteria'));
  return dirs;
}

/** Resolve a criteria argument (path or bare name) to file contents. */
export async function readCriteriaSource(nameOrPath, cwd) {
  if (existsSync(nameOrPath)) return readFile(nameOrPath, 'utf8');
  let base = nameOrPath.split(/[\\/]/).pop() ?? nameOrPath;
  if (!base.endsWith('.md')) base += '.md';
  const searched = [];
  for (const dir of criteriaDirs(cwd)) {
    const candidate = join(dir, base);
    searched.push(candidate);
    if (existsSync(candidate)) return readFile(candidate, 'utf8');
  }
  throw new Error(
    `criteria ${JSON.stringify(nameOrPath)} not found: not a file on disk, `
    + `and no prompt named ${JSON.stringify(base)} in ${searched.join(' or ')}`);
}

/**
 * Parse a criteria file into { note, criteria }.
 * Criteria files carry author HTML comments that are stripped first.
 */
export function parseCriteria(text, source = 'criteria') {
  const clean = String(text).replace(HTML_COMMENT, '');
  let note = '';
  const criteria = [];
  const seen = new Set();

  let section = null;
  let cur = null;
  let buf = [];

  const flush = () => {
    const body = buf.join('\n').trim();
    if (section === 'ground_truth' && !note) note = body;
    else if (cur) {
      cur.description = body;
      criteria.push(cur);
      cur = null;
    }
    buf = [];
  };

  for (const line of clean.split('\n')) {
    if (line.startsWith('## ') && !line.startsWith('### ')) {
      flush();
      const heading = line.slice(3).trim().toLowerCase();
      if (heading.includes('ground truth')) section = 'ground_truth';
      else if (heading.includes('criteri')) section = 'criteria';
      else section = null;
    } else if (line.startsWith('### ') && section === 'criteria') {
      flush();
      const heading = line.slice(4).trim();
      const m = CRIT_ID.exec(heading);
      const cid = m ? m[2].trim() : slug(heading);
      const cname = m ? m[1].trim() : heading;
      cur = { id: dedupId(cid, seen), name: cname };
    } else if (line.startsWith('# ')) {
      continue;
    } else {
      buf.push(line);
    }
  }
  flush();

  if (!criteria.length) {
    throw new Error(`no criteria found in ${JSON.stringify(source)} — check `
      + `the \`## Criteria\` section and its \`### Criterion Name\` headings.`
      + `\n\n${FORMAT_HINT}`);
  }
  const empty = criteria.filter((c) => !c.description).map((c) => c.id);
  if (empty.length) {
    throw new Error(`criteria in ${JSON.stringify(source)} have empty `
      + `instructions: ${JSON.stringify(empty)}. Each \`### Criterion Name\` `
      + 'heading needs a body the verifier can score with.');
  }
  return { note, criteria };
}

/**
 * Normalize the flexible `criteria` argument into [{id, name, description}].
 * Accepts a {name: description} object, an array of strings, or an array of
 * {id?, name?, description} objects.
 */
export function normalizeCriteria(criteria) {
  let list = criteria;
  if (list && !Array.isArray(list) && typeof list === 'object') {
    list = Object.entries(list).map(([name, description]) => ({
      name, description,
    }));
  }
  if (!Array.isArray(list)) {
    throw new Error('criteria must be an object, a list, or a criteria-file '
      + `name or path; got ${typeof criteria}`);
  }

  const out = [];
  const seen = new Set();
  list.forEach((raw, i) => {
    let cid = '';
    let name = '';
    let desc = '';
    if (typeof raw === 'string') {
      name = raw;
      desc = raw;
    } else if (raw && typeof raw === 'object') {
      cid = String(raw.id ?? '');
      name = String(raw.name ?? '');
      desc = String(raw.description ?? '');
    } else {
      throw new Error(`criteria[${i}] must be a string or an object`);
    }
    if (!desc) throw new Error(`criteria[${i}] is missing a 'description'`);
    const displayName = name || cid || slug(desc);
    out.push({
      id: dedupId(cid || slug(displayName), seen),
      name: displayName,
      description: desc,
    });
  });
  if (!out.length) throw new Error('criteria is empty');
  return out;
}

/**
 * Resolve any accepted `criteria` form to { note, criteria }.
 * `groundTruthNote` overrides the note parsed from a file.
 */
export async function resolveCriteria(criteria, { cwd, groundTruthNote } = {}) {
  let note = '';
  let parsed;
  if (typeof criteria === 'string') {
    ({ note, criteria: parsed } = parseCriteria(
      await readCriteriaSource(criteria, cwd), criteria));
  } else {
    parsed = normalizeCriteria(criteria);
  }
  if (groundTruthNote !== undefined) note = groundTruthNote;
  return { note, criteria: parsed };
}

/**
 * One pairwise prompt focused on a single criterion.
 *
 * Everything not specific to the criterion (task, both trajectories, rating
 * scale) comes first; only the criterion varies at the tail. That keeps the
 * shared prompt prefix cacheable across criteria and repeats.
 */
export function buildPrompt({
  problem, traceA, traceB, criterion, note = '', nImages = 0,
}) {
  const imagesNote = nImages
    ? `**Attached images:** ${nImages} image(s) are attached to this `
      + 'message, in order; they are part of the task context.\n\n'
    : '';
  return 'You are an expert evaluator of AI coding agents. '
    + 'You will see a task description and two agent trajectories, then '
    + 'evaluate them on ONE specific criterion, stated at the end.\n\n'
    + `${note}\n\n`
    + `**Task:**\n${problem}\n\n`
    + imagesNote
    + `**Trajectory A:**\n${traceA}\n\n`
    + `**Trajectory B:**\n${traceB}\n\n`
    + `**Rating Scale:**\n${SCALE_DESCRIPTION}\n\n`
    + `**Evaluation Guideline — ${criterion.name}:**\n`
    + `${criterion.description}\n\n`
    + 'Score each trajectory ONLY on this specific criterion '
    + `("${criterion.name}"). Ignore other aspects of the trajectory `
    + 'that are not relevant to it.\n\n'
    + 'Reason it through first, then END your reply with exactly these two '
    + 'lines and nothing after them. Replace each placeholder with a single '
    + 'letter A-T, keeping the spaces around the letter exactly as shown:\n'
    + `<score_A> ${SCORE_FORMAT} </score_A>\n`
    + `<score_B> ${SCORE_FORMAT} </score_B>\n\n`
    + 'Begin your analysis now.';
}

/** Number the agent steps the way the checkpoint prompt refers to them. */
export function formatSteps(steps) {
  const parts = [];
  steps.forEach((step, k) => {
    parts.push(`=== Agent Step ${k + 1} ===`);
    parts.push(String(step).trim());
    parts.push('');
  });
  return parts.join('\n');
}

/** Neutral progress-scoring prompt: it never reveals the eventual outcome. */
export function buildProgressPrompt({
  problem, trajectory, nSteps, checkpoints, nImages = 0,
}) {
  const n = checkpoints.length;
  const out = [
    'You are a strict, skeptical evaluator of agent task attempts. '
    + "Agents routinely declare victory while their environment still "
    + 'shows errors, edit the wrong target, or never actually run the '
    + "verification the task asks for. Trust observed output — NOT the "
    + "agent's narration.",
    '',
    '**Task instruction:**',
    String(problem).trim(),
    '',
  ];
  if (nImages) {
    out.push(
      `**Attached images:** ${nImages} image(s) are attached to this `
      + 'message, in order. Markers like "[Image i attached]" in the '
      + 'trajectory refer to them; images without a marker are task '
      + 'context.',
      '',
    );
  }
  out.push(
    `**Agent trajectory (${nSteps} agent steps; each step is one `
    + 'action by the agent, with its observed output):**',
    trajectory,
    '',
    `You will score the trajectory at ${n} CHECKPOINTS. The score `
    + 'measures exactly ONE thing:',
    '',
    '    "Given everything the agent has done up to and including '
    + "this step, would the agent's CURRENT state actually satisfy the "
    + "task's hidden grader (i.e. produce the expected files / output / "
    + 'behavior the task requires)?"',
    '',
    'Use the 20-letter A..T scale:',
    '  A = certainly NO — nothing useful done yet, or the agent is '
    + 'going down a clearly wrong path.',
    '  B-G = leans NO — partial work exists but key pieces are missing '
    + 'or broken.',
    '  H-M = uncertain — a plausible solution is taking shape, but no '
    + 'convincing verification yet.',
    '  N-S = leans YES — the right artifacts appear to be in place and '
    + 'partial verification has worked, with minor concerns.',
    '  T = essentially certain YES — the agent has run the relevant '
    + 'verification and the observed output literally matches what the '
    + 'task calls for, with no outstanding errors.',
    '',
    'CRITICAL CALIBRATION RULES:',
    '  * Effort, exploration, step count, and confident-sounding '
    + 'narration are NOT progress. An agent that ran 20 commands and '
    + 'still has not produced the right output deserves a score near A.',
    '  * Default to skepticism. The hidden grader is NOT visible to '
    + 'you. A result with no real verification step should not exceed '
    + '~K, and even a verified-looking one should rarely exceed ~R '
    + "unless the verification clearly matches the task's stated "
    + 'success criterion.',
    "  * Treat the agent's prose declarations (\"done!\", \"all tests "
    + 'pass") as ZERO evidence. Ground your score in the actual actions '
    + 'and the actual output you can see.',
    '',
    'EXPECTED PATTERNS — successive checkpoints do NOT have to rise:',
    '  * On a trajectory that genuinely solves the task, scores '
    + 'typically rise from A toward T.',
    '  * On a trajectory committed to a WRONG approach, scores should '
    + 'PLATEAU once the wrong artifact is in place.',
    '  * If the agent regresses (breaks something that worked), scores '
    + 'should DECREASE.',
    '',
    'The N checkpoints to score are:',
  );
  checkpoints.forEach((k, i) => {
    out.push(`  Checkpoint ${i + 1} = state right after Agent Step ${k}`);
  });
  out.push('');
  out.push('Score each checkpoint INDEPENDENTLY based on the agent\'s current '
    + 'best attempt at that point in the trajectory. Output EXACTLY N '
    + 'lines and nothing else, in the format:');
  for (let i = 1; i <= n; i += 1) out.push(`<c${i}>LETTER</c${i}>`);
  out.push('');
  out.push('where each LETTER is a single letter from A to T.');
  return out.join('\n');
}
