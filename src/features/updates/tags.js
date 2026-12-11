import {TagCheckResult} from './state-schema.js';

const MAJOR_SEMANTIC_MAX = 99;
const MAJOR_CALENDAR_MIN = 2000;
const TAG_NUMBER_PATTERN = /\d+/g;
const TAG_NUMBER_MARK = '#';
const tagCollator = new Intl.Collator('en', {numeric: true});

export function hasTagVersion(tag) {
  return typeof tag === 'string' && /\d/.test(tag);
}

function toTagForm(tag) {
  return tag.replace(TAG_NUMBER_PATTERN, TAG_NUMBER_MARK);
}

function readTagMajor(tag) {
  return Number(tag.match(TAG_NUMBER_PATTERN)[0]);
}

export function checkTagVersion(tag, registryTags) {
  if (!hasTagVersion(tag)) {
    return {result: TagCheckResult.INCOMPARABLE, tag: ''};
  }
  const tagForm = toTagForm(tag);
  const isCalendarSkipped = readTagMajor(tag) <= MAJOR_SEMANTIC_MAX;
  const siblingTags = registryTags.filter(
    other =>
      other !== tag &&
      toTagForm(other) === tagForm &&
      !(isCalendarSkipped && readTagMajor(other) >= MAJOR_CALENDAR_MIN),
  );
  if (siblingTags.length === 0) {
    return {result: TagCheckResult.INCOMPARABLE, tag: ''};
  }
  const newestTag = siblingTags.reduce((newest, other) =>
    tagCollator.compare(other, newest) > 0 ? other : newest,
  );
  return tagCollator.compare(newestTag, tag) > 0
    ? {result: TagCheckResult.NEWER, tag: newestTag}
    : {result: TagCheckResult.CURRENT, tag: ''};
}
