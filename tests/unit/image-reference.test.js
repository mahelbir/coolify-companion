import {describe, expect, it} from 'vitest';
import {
  parseImageReference,
  toImageRepository,
} from '../../src/lib/image-reference.js';

describe('parseImageReference', () => {
  it('splits a reference into its registry, repository and tag', () => {
    expect(parseImageReference('ghcr.io/org/app:v4')).toEqual({
      host: 'ghcr.io',
      repository: 'org/app',
      tag: 'v4',
    });
    expect(parseImageReference('localhost:5000/team/app:1.2')).toEqual({
      host: 'localhost:5000',
      repository: 'team/app',
      tag: '1.2',
    });
  });

  it('defaults to Docker Hub and to no tag', () => {
    expect(parseImageReference('postgres:16-alpine')).toEqual({
      host: 'docker.io',
      repository: 'postgres',
      tag: '16-alpine',
    });
    expect(parseImageReference('library/redis')).toEqual({
      host: 'docker.io',
      repository: 'library/redis',
      tag: null,
    });
  });

  it('ignores a pinned digest', () => {
    expect(parseImageReference('ghcr.io/org/app:2.0@sha256:abc').tag).toBe(
      '2.0',
    );
    expect(parseImageReference('redis@sha256:abc').tag).toBeNull();
  });
});

describe('toImageRepository', () => {
  it('keeps the lower-case repository without registry or tag', () => {
    expect(toImageRepository(' GHCR.io/Org/App:V4 ')).toBe('org/app');
    expect(toImageRepository(null)).toBe('');
  });
});
