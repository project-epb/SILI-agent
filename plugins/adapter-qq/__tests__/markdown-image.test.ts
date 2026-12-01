import { createRequire } from 'node:module';
import { h } from 'koishi';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QQMessageEncoder, type QQBot } from '../src';

// Use Koishi's CommonJS entry because its ESM loader fails in Vitest.
vi.mock('koishi', () => createRequire(import.meta.url)('koishi'));

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZp0AAAAASUVORK5CYII=';
const gif = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

function mockQQ()
{
  const sendGroup = vi.fn(async (_id: string, _data: unknown) => ({ id: 'sent' }));
  const sendPrivate = vi.fn(async (_id: string, _data: unknown) => ({ id: 'sent' }));
  const emit = vi.fn();
  const app = { serial: vi.fn(), emit };
  let nextUpload = 0;
  const post = vi.fn(async (path: string, data: Record<string, unknown>) =>
    path.endsWith('/prepare')
      ? { upload_id: `upload-${++nextUpload}`, presigned_url: 'https://cos.example/put' }
      : { url: `qqbot-media://image/v1/${data.upload_id}` }
  );
  const get = vi.fn();
  const remove = vi.fn();
  const bot = {
    config: { autoStreamText: [], retryWhen: [] },
    internal: { sendMessage: sendGroup, sendPrivateMessage: sendPrivate },
    getAccessToken: vi.fn(),
    http: { post, get, delete: remove, isError: (error: unknown) => error instanceof Error },
    session: (event: { channel?: { id: string; }; guild?: { id: string; }; } = {}) => ({
      app,
      event,
      channelId: event.channel?.id,
      transform: async (elements: h[]) => elements,
    }),
  } as unknown as QQBot;
  const put = vi.fn(async (_url: string, _init: RequestInit) =>
    new Response(null, { headers: { etag: '"cos-md5"' } })
  );
  vi.stubGlobal('fetch', put);
  return { bot, sendGroup, sendPrivate, emit, post, get, remove, put };
}

afterEach(() => vi.unstubAllGlobals());

describe('QQ Markdown images', () =>
{
  it('sends generated images and text in order within one group message', async () =>
  {
    const qq = mockQQ();
    const encoder = new QQMessageEncoder(qq.bot, 'group', undefined);
    await encoder.send(h('markdown', [
      h.text('再给你一张，这回是新的\n\n'),
      h('img', { src: png }),
      h.text('\n第二张\n'),
      h('image', { src: gif, alt: 'GIF' }),
      h('img', { src: png }),
    ]));

    expect(qq.sendGroup.mock.calls).toEqual([['group', expect.objectContaining({
      msg_type: 2,
      markdown: {
        content: '再给你一张，这回是新的\n\n![图片 #1px #1px](qqbot-media://image/v1/upload-1)\n第二张\n'
          + '![GIF #1px #1px](qqbot-media://image/v1/upload-2)![图片 #1px #1px](qqbot-media://image/v1/upload-1)',
      },
    })]]);
    expect(qq.put.mock.calls.map(([, init]) => init.headers)).toEqual([
      { 'Content-Type': 'image/png' },
      { 'Content-Type': 'image/gif' },
    ]);
    expect(qq.post).toHaveBeenCalledWith('/v2/media-images/complete', {
      upload_id: 'upload-1',
      md5: 'cos-md5',
    });
    expect(qq.emit).toHaveBeenCalledWith(expect.anything(), 'send', expect.objectContaining({
      event: expect.objectContaining({ _data: { id: 'sent' } }),
    }));
  });

  it('reclaims the oldest material and sends an image-only private message', async () =>
  {
    const qq = mockQQ();
    qq.post.mockRejectedValueOnce(Object.assign(new Error('quota full'), {
      response: { data: { code: 40035007 } },
    }));
    qq.get.mockResolvedValueOnce({
      images: [{ image_id: 'newer', created_at: '20' }],
      next_cursor: 'next',
    }).mockResolvedValueOnce({
      images: [{ image_id: 'oldest', created_at: '2' }],
    });
    const encoder = new QQMessageEncoder(qq.bot, 'private:user', undefined);
    await encoder.send(h('markdown', [h('img', { src: png })]));

    expect(qq.remove).toHaveBeenCalledExactlyOnceWith('/v2/media-images/oldest/delete');
    expect(qq.sendPrivate.mock.calls).toEqual([['user', expect.objectContaining({
      msg_type: 2,
      markdown: { content: '![图片 #1px #1px](qqbot-media://image/v1/upload-1)' },
    })]]);
  });
});
