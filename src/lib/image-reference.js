function isRegistryHost(component) {
  return (
    component.includes('.') ||
    component.includes(':') ||
    component === 'localhost'
  );
}

export function toImageRepository(reference) {
  if (typeof reference !== 'string') {
    return '';
  }
  let repository = reference.trim().toLowerCase().split('@')[0];
  const lastSlash = repository.lastIndexOf('/');
  const tagIndex = repository.indexOf(':', lastSlash + 1);
  if (tagIndex !== -1) {
    repository = repository.slice(0, tagIndex);
  }
  const [first, ...rest] = repository.split('/');
  return rest.length > 0 && isRegistryHost(first) ? rest.join('/') : repository;
}
