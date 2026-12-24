import {describe, expect, it} from 'vitest';
import {readResourceListQuery} from '../../src/lib/resource-list-query.js';
import {createResourceListInput} from '../../src/lib/resource-list.js';

const listInput = createResourceListInput([{key: 'all'}, {key: 'enabled'}]);

function readQuery(query, cookies = {}) {
  const savedCookies = {};
  const reply = {
    setCookie(name, cookieValue) {
      savedCookies[name] = cookieValue;
    },
  };
  return {
    listQuery: readResourceListQuery({query, cookies}, reply, listInput),
    savedCookies,
  };
}

describe('readResourceListQuery', () => {
  it('turns the address into what the list takes', () => {
    const {listQuery} = readQuery({
      q: 'shop',
      filter: 'enabled',
      page: '3',
      size: '25',
    });
    expect(listQuery).toEqual({
      q: 'shop',
      filter: 'enabled',
      page: 3,
      size: 25,
    });
  });

  it('remembers a page size that was picked and uses it later', () => {
    expect(readQuery({size: '25'}).savedCookies).toEqual({pageSize: '25'});
    const later = readQuery({}, {pageSize: '25'});
    expect(later.listQuery).toEqual({size: 25});
    expect(later.savedCookies).toEqual({});
  });

  it('drops what the list would refuse', () => {
    const {listQuery, savedCookies} = readQuery(
      {q: ['a', 'b'], filter: 'nope', page: '-3', size: '7'},
      {pageSize: 'junk'},
    );
    expect(listQuery).toEqual({});
    expect(savedCookies).toEqual({});
  });
});
