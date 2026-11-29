export const MIN_PORT = 1;
export const MAX_PORT = 65535;
const MAX_PORT_LIST_WEIGHT = 15;
const PORT_TOKEN_PATTERN = /^(\d{1,5})(?::(\d{1,5}))?$/;

export function toPort(text) {
  if (!/^\d{1,5}$/.test(text ?? '')) {
    return null;
  }
  const port = Number(text);
  return port >= MIN_PORT && port <= MAX_PORT ? port : null;
}

export function parsePortSpec(spec) {
  if (typeof spec !== 'string' || spec === '') {
    return null;
  }
  const ranges = [];
  for (const token of spec.split(',')) {
    const match = PORT_TOKEN_PATTERN.exec(token);
    if (!match) {
      return null;
    }
    const from = toPort(match[1]);
    const to = match[2] === undefined ? from : toPort(match[2]);
    if (
      from === null ||
      to === null ||
      (match[2] !== undefined && to <= from)
    ) {
      return null;
    }
    ranges.push({from, to});
  }
  return ranges;
}

export function isMultiPortSpec(ranges) {
  return ranges.length > 1 || ranges.some(({from, to}) => from !== to);
}

export function getPortListWeight(ranges) {
  return ranges.reduce((total, {from, to}) => total + (from === to ? 1 : 2), 0);
}

export function isPortListTooLong(ranges) {
  return getPortListWeight(ranges) > MAX_PORT_LIST_WEIGHT;
}

export function rangesCoverPort(ranges, port) {
  return ranges.some(({from, to}) => port >= from && port <= to);
}
