(() => {
  const BUSY_ATTRIBUTE = 'data-busy';
  const POLL_TRIGGER = /\bevery\b/;
  const SAFE_METHOD = /^(GET|HEAD)$/i;
  const KEEPALIVE_BODY_LIMIT = 16 * 1024;
  const HTMX_REQUEST_SELECTOR =
    '[hx-get], [hx-post], [hx-put], [hx-patch], [hx-delete]';
  const root = document.documentElement;
  const requests = new Set();
  let isNavigating = false;

  function render() {
    root.toggleAttribute(BUSY_ATTRIBUTE, isNavigating || requests.size > 0);
  }

  function isPoll(ctx) {
    const trigger = ctx.sourceElement?.getAttribute?.('hx-trigger') ?? '';
    return POLL_TRIGGER.test(trigger);
  }

  function isSamePageLink(link) {
    return (
      link.pathname === location.pathname &&
      link.search === location.search &&
      link.hash !== ''
    );
  }

  function isAppNavigation(event, link) {
    return (
      !event.defaultPrevented &&
      event.button === 0 &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey &&
      link.target === '' &&
      !link.hasAttribute('download') &&
      link.origin === location.origin &&
      !link.matches(HTMX_REQUEST_SELECTOR) &&
      !isSamePageLink(link)
    );
  }

  function toEncodedSize(body) {
    let size = 0;
    for (const [key, value] of body ?? []) {
      size +=
        encodeURIComponent(key).length +
        2 +
        (typeof value === 'string'
          ? encodeURIComponent(value).length
          : value.size);
    }
    return size;
  }

  document.addEventListener('htmx:config:request', event => {
    const request = event.detail?.ctx?.request;
    if (
      request &&
      !SAFE_METHOD.test(request.method ?? '') &&
      toEncodedSize(request.body) <= KEEPALIVE_BODY_LIMIT
    ) {
      request.keepalive = true;
    }
  });

  document.addEventListener('htmx:before:request', event => {
    const ctx = event.detail?.ctx;
    if (ctx && !isPoll(ctx)) {
      requests.add(ctx);
      render();
    }
  });

  document.addEventListener('htmx:finally:request', event => {
    requests.delete(event.detail?.ctx);
    render();
  });

  document.addEventListener('click', event => {
    const link = event.target.closest?.('a[href]');
    if (link && isAppNavigation(event, link)) {
      isNavigating = true;
      render();
    }
  });

  document.addEventListener('submit', event => {
    const form = event.target;
    if (
      !event.defaultPrevented &&
      form.target === '' &&
      !form.matches(HTMX_REQUEST_SELECTOR)
    ) {
      isNavigating = true;
      render();
    }
  });

  window.addEventListener('pageshow', () => {
    isNavigating = false;
    render();
  });
})();
