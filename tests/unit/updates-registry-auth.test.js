import {describe, expect, it} from 'vitest';
import {
  findRegistryAuth,
  getRegistryHost,
} from '../../src/features/updates/registry-auth.js';

function encode(text) {
  return Buffer.from(text).toString('base64');
}

describe('getRegistryHost', () => {
  it('reads the registry from a reference', () => {
    expect(getRegistryHost('ghcr.io/org/app:1')).toBe('ghcr.io');
    expect(getRegistryHost('localhost:5000/app')).toBe('localhost:5000');
    expect(getRegistryHost('localhost/app')).toBe('localhost');
  });

  it('defaults to Docker Hub', () => {
    expect(getRegistryHost('nginx:latest')).toBe('docker.io');
    expect(getRegistryHost('library/nginx')).toBe('docker.io');
  });
});

describe('findRegistryAuth', () => {
  const dockerConfig = {
    auths: {
      'https://index.docker.io/v1/': {auth: encode('hub:secret')},
      'ghcr.io': {auth: encode('octo:token:with:colons')},
      'broken.io': {auth: encode('nocolon')},
    },
  };

  it('finds credentials for a registry', () => {
    expect(findRegistryAuth(dockerConfig, 'ghcr.io/org/app')).toEqual({
      username: 'octo',
      password: 'token:with:colons',
      serveraddress: 'ghcr.io',
    });
  });

  it('matches Docker Hub aliases', () => {
    expect(findRegistryAuth(dockerConfig, 'nginx')).toMatchObject({
      username: 'hub',
      serveraddress: 'https://index.docker.io/v1/',
    });
  });

  it('returns null when nothing usable matches', () => {
    expect(findRegistryAuth(dockerConfig, 'quay.io/app')).toBeNull();
    expect(findRegistryAuth(dockerConfig, 'broken.io/app')).toBeNull();
    expect(findRegistryAuth(null, 'nginx')).toBeNull();
  });
});
