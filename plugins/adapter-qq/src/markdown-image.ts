import { createHash } from 'node:crypto';
import { imageSize } from 'image-size';
import { h } from 'koishi';
import type { QQBot } from './bot';
import { extractMarkdownText } from './markdown';

const MATERIAL_PATH = '/v2/media-images';
const MATERIAL_MAX_BYTES = 10 * 1024 * 1024;
const MATERIAL_QUOTA_FULL = '40035007';
const IMAGE_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
};

// Keep quota recovery serialized across concurrent sends by the same bot.
const pendingUploads = new WeakMap<QQBot, Promise<void>>();

async function uploadMaterial(bot: QQBot, bytes: Buffer<ArrayBuffer>, contentType: string, filename: string)
{
  const { upload_id, presigned_url } = await bot.http.post<{ upload_id: string; presigned_url: string; }>(
    `${MATERIAL_PATH}/prepare`, {
      file_name: filename,
      file_size: bytes.byteLength,
      content_type: contentType,
      md5: createHash('md5').update(bytes).digest('hex'),
      sha1: createHash('sha1').update(bytes).digest('hex'),
    },
  );
  if (!upload_id || !presigned_url) throw new Error('QQ image upload was not prepared');

  // COS requires the exact declared Content-Type. Use an unauthenticated PUT.
  const put = await fetch(presigned_url, {
    method: 'PUT',
    body: bytes,
    headers: { 'Content-Type': contentType },
    signal: AbortSignal.timeout(60_000),
  });
  if (!put.ok) throw new Error(`QQ image upload failed (COS HTTP ${put.status})`);
  const md5 = put.headers.get('etag')?.replace(/"/g, '');
  if (!md5) throw new Error('QQ image upload returned no COS ETag');

  const { url } = await bot.http.post<{ url: string; }>(`${MATERIAL_PATH}/complete`, { upload_id, md5 });
  if (!/^qqbot-media:\/\/image\/v1\/[^\s()[\]<>]+$/.test(url))
  {
    throw new Error('QQ image upload returned an invalid material reference');
  }
  return url;
}

async function deleteOldestMaterial(bot: QQBot)
{
  interface MaterialPage
  {
    images?: { image_id: string; created_at: string | number; }[];
    next_cursor?: string;
  }

  let oldest: { id: string; createdAt: number; } | undefined;
  let cursor: string | undefined;
  do
  {
    const page: MaterialPage = await bot.http.get(MATERIAL_PATH, {
      params: cursor ? { cursor } : undefined,
    });
    for (const image of page.images ?? [])
    {
      const createdAt = Number(image.created_at);
      if (!oldest || createdAt < oldest.createdAt)
      {
        oldest = { id: image.image_id, createdAt };
      }
    }
    cursor = page.next_cursor;
  } while (cursor);

  if (!oldest) throw new Error('QQ image material library is full but returned no images');
  // QQ copies the image at send time, so reclaiming it preserves sent messages.
  await bot.http.delete(`${MATERIAL_PATH}/${encodeURIComponent(oldest.id)}/delete`);
}

async function uploadMarkdownImage(bot: QQBot, src: string)
{
  const encoded = /^data:image\/[\w.+-]+;base64,([A-Za-z0-9+/=]+)$/i.exec(src)?.[1];
  if (!encoded || encoded.length > Math.ceil(MATERIAL_MAX_BYTES / 3) * 4)
  {
    throw new Error('QQ Markdown image has an invalid or oversized data URI');
  }
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length > MATERIAL_MAX_BYTES) throw new Error('QQ Markdown image exceeds 10 MiB');
  const image = imageSize(bytes);
  const contentType = IMAGE_TYPES[image.type];
  if (!contentType) throw new Error(`Unsupported QQ Markdown image format: ${image.type}`);
  const rotated = (image.orientation ?? 1) >= 5;
  const width = rotated ? image.height : image.width;
  const height = rotated ? image.width : image.height;

  const upload = (pendingUploads.get(bot) ?? Promise.resolve()).then(async () =>
  {
    await bot.getAccessToken();
    try
    {
      return await uploadMaterial(bot, bytes, contentType, `image.${image.type}`);
    } catch (error)
    {
      if (!bot.http.isError(error)) throw error;
      const data = error.response?.data;
      if (String(data?.code ?? data?.err_code) !== MATERIAL_QUOTA_FULL) throw error;
      await deleteOldestMaterial(bot);
      return uploadMaterial(bot, bytes, contentType, `image.${image.type}`);
    }
  });
  pendingUploads.set(bot, upload.then(() => {}, () => {}));
  return { url: await upload, width, height };
}

export async function renderMarkdownImages(bot: QQBot, children: h[])
{
  const images = new Map<string, ReturnType<typeof uploadMarkdownImage>>();
  const rendered = await h.transformAsync(children, async (element) =>
  {
    if (element.type !== 'img' && element.type !== 'image') return true;
    const src = element.attrs.src || element.attrs.url;
    if (typeof src !== 'string' || !/^data:image\//i.test(src)) return true;
    if (!images.has(src)) images.set(src, uploadMarkdownImage(bot, src));
    const { url, width, height } = await images.get(src);
    const alt = String(element.attrs.alt ?? '').replace(/[#[\]\\\r\n]/g, '').trim() || '图片';
    // QQ renders only the alt text when dimensions are omitted.
    return h.text(`![${alt} #${width}px #${height}px](${url})`);
  });
  return extractMarkdownText(rendered);
}
