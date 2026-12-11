import {escapeRegExp} from 'es-toolkit';
import {TagCheckResult} from './state-schema.js';

const MAJOR_SEMANTIC_MAX = 99;
const MAJOR_CALENDAR_MIN = 2000;
const TAG_NUMBER_PATTERN = /\d+/;
const TAG_EXTRA_PARTS_PATTERN = '((?:\\.\\d+)*)';
const tagCollator = new Intl.Collator('en', {numeric: true});

export function hasTagVersion(tag) {
  return typeof tag === 'string' && TAG_NUMBER_PATTERN.test(tag);
}

function toTagPattern(tag) {
  const texts = tag.split(TAG_NUMBER_PATTERN);
  const numbers = texts
    .slice(0, -1)
    .map(text => `${escapeRegExp(text)}(\\d+)`)
    .join('');
  return {
    pattern: new RegExp(
      `^${numbers}${TAG_EXTRA_PARTS_PATTERN}${escapeRegExp(texts.at(-1))}$`,
    ),
    numberCount: texts.length - 1,
  };
}

function readTagVersion(tag, {pattern, numberCount}) {
  const match = pattern.exec(tag);
  if (!match) {
    return null;
  }
  return {
    tag,
    version: match.slice(1, numberCount + 1).join('.'),
    major: Number(match[1]),
    hasExtraParts: match[numberCount + 1] !== '',
  };
}

function isNewerTagVersion(other, best) {
  const order = tagCollator.compare(other.version, best.version);
  if (order !== 0) {
    return order > 0;
  }
  if (other.hasExtraParts !== best.hasExtraParts) {
    return !other.hasExtraParts;
  }
  return tagCollator.compare(other.tag, best.tag) > 0;
}

export function checkTagVersion(tag, registryTags) {
  if (!hasTagVersion(tag)) {
    return {result: TagCheckResult.INCOMPARABLE, tag: ''};
  }
  const tagPattern = toTagPattern(tag);
  const current = readTagVersion(tag, tagPattern);
  const isCalendarSkipped = current.major <= MAJOR_SEMANTIC_MAX;
  const siblingVersions = registryTags
    .filter(other => other !== tag)
    .map(other => readTagVersion(other, tagPattern))
    .filter(
      sibling =>
        sibling !== null &&
        !(isCalendarSkipped && sibling.major >= MAJOR_CALENDAR_MIN),
    );
  if (siblingVersions.length === 0) {
    return {result: TagCheckResult.INCOMPARABLE, tag: ''};
  }
  const newest = siblingVersions.reduce((best, other) =>
    isNewerTagVersion(other, best) ? other : best,
  );
  return tagCollator.compare(newest.version, current.version) > 0
    ? {result: TagCheckResult.NEWER, tag: newest.tag}
    : {result: TagCheckResult.CURRENT, tag: ''};
}
