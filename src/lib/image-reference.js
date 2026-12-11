export const DOCKER_HUB_HOST = 'docker.io';

function isRegistryHost(component) {
  return (
    component.includes('.') ||
    component.includes(':') ||
    component === 'localhost'
  );
}

export function parseImageReference(reference) {
  const [name] = String(reference).trim().split('@');
  const lastSlash = name.lastIndexOf('/');
  const tagIndex = name.indexOf(':', lastSlash + 1);
  const path = tagIndex === -1 ? name : name.slice(0, tagIndex);
  const [first, ...rest] = path.split('/');
  const hasHost = rest.length > 0 && isRegistryHost(first);
  return {
    host: hasHost ? first.toLowerCase() : DOCKER_HUB_HOST,
    repository: hasHost ? rest.join('/') : path,
    tag: tagIndex === -1 ? null : name.slice(tagIndex + 1),
  };
}

export function toImageRepository(reference) {
  if (typeof reference !== 'string') {
    return '';
  }
  return parseImageReference(reference.toLowerCase()).repository;
}
