import {orderBy} from 'es-toolkit';

const PortKind = Object.freeze({PORT: 0, APP: 1, ANY: 2});

function toPortKind({ports, app}) {
  if (ports) {
    return PortKind.PORT;
  }
  return app ? PortKind.APP : PortKind.ANY;
}

export function sortRulesByPort(rules) {
  return orderBy(
    rules,
    [
      rule => toPortKind(rule.destination),
      rule => rule.destination.portRanges?.[0].from ?? 0,
      rule => rule.destination.ports ?? rule.destination.app ?? '',
      rule => rule.number,
    ],
    ['asc', 'asc', 'asc', 'asc'],
  );
}
