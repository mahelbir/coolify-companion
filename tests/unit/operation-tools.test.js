import {describe, expect, it, vi} from 'vitest';
import {z} from 'zod';
import {defineOperation, refuse, succeed} from '../../src/lib/operations.js';
import {createToolHandler} from '../../src/lib/operation-tools.js';

function createHandler(run, input = z.strictObject({})) {
  const log = {debug: vi.fn(), warn: vi.fn(), error: vi.fn()};
  const handler = createToolHandler(
    [defineOperation({name: 'page_act', description: 'Act.', input, run})],
    {name: 'test', version: '1.0.0', instructions: '', log},
  );
  async function call(args) {
    const response = await handler.fetch(
      new Request('http://localhost/mcp', {
        method: 'POST',
        headers: {
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
          'mcp-protocol-version': '2025-06-18',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {name: 'page_act', arguments: args},
        }),
      }),
    );
    const [, message] = /^data: (.*)$/m.exec(await response.text());
    return JSON.parse(message).result;
  }
  return {call, log};
}

describe('a tool made from an operation', () => {
  it('hands the input over as it came, so the operation reads it once', async () => {
    const {call} = createHandler(
      async ({tags}) => succeed('', {tags}),
      z.strictObject({tags: z.string().transform(tags => tags.split(','))}),
    );
    const {content} = await call({tags: 'a,b'});
    expect(JSON.parse(content[0].text).details).toEqual({tags: ['a', 'b']});
  });

  it('marks an outcome that is not a success as an error', async () => {
    const {call} = createHandler(async () => refuse('Busy.', {left: 1}));
    expect(await call({})).toMatchObject({
      isError: true,
      content: [
        {text: '{"status":"refused","message":"Busy.","details":{"left":1}}'},
      ],
    });
  });

  it('logs an unexpected failure and tells the tool nothing about it', async () => {
    const {call, log} = createHandler(async () => {
      throw new Error('secret path');
    });
    const {isError, content} = await call({});
    expect(isError).toBe(true);
    expect(content[0].text).toBe(
      'Something went wrong. The server log has the details.',
    );
    expect(log.error).toHaveBeenCalledOnce();
  });

  it('passes on an error that is meant for the caller', async () => {
    const {call, log} = createHandler(async () => {
      throw Object.assign(new Error('No such resource.'), {statusCode: 404});
    });
    expect((await call({})).content[0].text).toBe('No such resource.');
    expect(log.error).not.toHaveBeenCalled();
  });
});
