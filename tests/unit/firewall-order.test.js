import {describe, expect, it} from 'vitest';
import {sortRulesByPort} from '../../src/features/firewall/rule-order.js';
import {parseRuleLine} from '../../src/features/firewall/ufw-status.js';

function sortedNumbers(lines) {
  return sortRulesByPort(lines.map(parseRuleLine)).map(rule => rule.number);
}

describe('sortRulesByPort', () => {
  it('puts the rules of one port next to each other in UFW order', () => {
    expect(
      sortedNumbers([
        '[ 1] 5432/tcp                   ALLOW FWD   10.0.0.0/24',
        '[ 2] 22/tcp                     ALLOW IN    Anywhere',
        '[ 3] 80,443/tcp                 ALLOW IN    Anywhere',
        '[ 4] 5432/tcp                   DENY FWD    Anywhere',
        '[ 5] 22/tcp (v6)                ALLOW IN    Anywhere (v6)',
        '[ 6] 5432/udp                   ALLOW FWD   10.0.0.9',
        '[ 7] 5000:5010/tcp              ALLOW FWD   Anywhere',
      ]),
    ).toEqual([2, 5, 3, 7, 1, 4, 6]);
  });

  it('lists app and portless rules after the ports', () => {
    expect(
      sortedNumbers([
        '[ 1] Anywhere                   ALLOW IN    10.0.0.5',
        '[ 2] OpenSSH                    ALLOW IN    Anywhere',
        '[ 3] 443/tcp                    ALLOW IN    Anywhere',
      ]),
    ).toEqual([3, 2, 1]);
  });
});
