import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { zipSync, strToU8 } from 'fflate';

export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

/** Builds an N-page PDF, with a bookmark for each chapter, so books read chapter by chapter can be tested end-to-end. */
export function longOutlinedPdf(totalPages: number, chapterStarts: Array<{ title: string; page: number }>, firstPage = ['Page 1 content.']): Buffer {
  const numbered: string[] = [];
  const push = (value: string) => { numbered.push(value); return numbered.length; };
  push(''); push(''); push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pageObjs: number[] = [];
  for (let p = 1; p <= totalPages; p++) {
    const lines = p === 1 ? firstPage : [`Page ${p} content.`];
    const stream = `BT /F1 12 Tf 72 720 Td ${lines.map(line => `(${line}) Tj 0 -16 Td`).join(' ')} ET`;
    const c = push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    pageObjs.push(push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${c} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`));
  }
  const outlinesRoot = push('');
  const outlineObjs: number[] = [];
  for (let i = 0; i < chapterStarts.length; i++) outlineObjs.push(push(''));
  for (let i = 0; i < chapterStarts.length; i++) {
    const item = chapterStarts[i]!;
    const prev = i > 0 ? `/Prev ${outlineObjs[i - 1]} 0 R ` : '';
    const next = i + 1 < chapterStarts.length ? `/Next ${outlineObjs[i + 1]} 0 R ` : '';
    numbered[outlineObjs[i]! - 1] = `<< /Title (${item.title}) /Parent ${outlinesRoot} 0 R ${prev}${next}/Dest [${pageObjs[item.page - 1]} 0 R /XYZ 0 792 0] >>`;
  }
  const info = push('<< /Title (Long RL Textbook) /Author (R. Sutton) >>');
  numbered[outlinesRoot - 1] = chapterStarts.length ? `<< /Type /Outlines /First ${outlineObjs[0]} 0 R /Last ${outlineObjs.at(-1)} 0 R /Count ${outlineObjs.length} >>` : '<< /Type /Outlines /Count 0 >>';
  numbered[1] = `<< /Type /Pages /Kids [${pageObjs.map(id => `${id} 0 R`).join(' ')}] /Count ${totalPages} >>`;
  numbered[0] = `<< /Type /Catalog /Pages 2 0 R /Outlines ${outlinesRoot} 0 R >>`;
  let body = '%PDF-1.7\n';
  const offsets = numbered.map((obj, idx) => { const off = body.length; body += `${idx + 1} 0 obj\n${obj}\nendobj\n`; return off; });
  const xref = body.length;
  body += `xref\n0 ${numbered.length + 1}\n0000000000 65535 f \n${offsets.map(off => `${String(off).padStart(10, '0')} 00000 n \n`).join('')}`;
  return Buffer.from(`${body}trailer\n<< /Size ${numbered.length + 1} /Root 1 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

export interface FakeRead { name: string; range: string; start: number; end: number; cancelled: boolean }

/**
 * A stand-in for MinerU's task API. `page` gives a page's blocks as MinerU would, and `read`
 * decides how long a part takes: its result is ready when the promise settles, or failed when it rejects.
 */
export async function bookMineru(totalPages: number, page: (number: number) => unknown[], read: (part: FakeRead) => Promise<void> = async () => {}) {
  const tasks = new Map<string, FakeRead & { status: string }>();
  const parts: FakeRead[] = [];
  const server = createServer((request, response) => {
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const send = (body: unknown) => { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(body)); };
      const url = request.url!;
      if (request.method === 'POST' && url === '/v1/tasks') {
        const asked = JSON.parse(Buffer.concat(chunks).toString());
        const range = String(asked.page_range || `1-${totalPages}`);
        const [start, end = start] = range.split('-').map(Number) as [number, number?];
        const id = `job_${tasks.size}`;
        const task = { name: String(asked.files?.[0]?.file_name), range, start, end, cancelled: false, status: 'pending' };
        tasks.set(id, task); parts.push(task);
        void read(task).then(() => { task.status = 'completed'; }, () => { task.status = 'failed'; });
        return send({ task_id: id, status: 'pending', files: [{ status: 'pending' }] });
      }
      const [, id, action] = /^\/v1\/tasks\/(job_\d+)(\/cancel)?$/.exec(url) ?? [];
      const task = id ? tasks.get(id) : undefined;
      if (task && action) { task.cancelled = true; return send({}); }
      if (task) return send({ task_id: id, status: task.status, files: [task.status === 'failed' ? { status: 'failed', error: { message: 'out of memory' } } : { status: task.status, result_url: `${origin}/v1/results/${id}` }] });
      const result = tasks.get(/^\/v1\/results\/(job_\d+)$/.exec(url)?.[1] ?? '');
      if (result) {
        const pages = [];
        for (let number = result.start; number <= result.end; number++) pages.push({ page_idx: number - 1, blocks: page(number) });
        response.setHeader('Content-Type', 'application/zip');
        return response.end(Buffer.from(zipSync({ 'structured_content.json': strToU8(JSON.stringify({ metadata: { document: { page_count: totalPages } }, pages })), 'images/eq.png': new Uint8Array(PNG) })));
      }
      response.statusCode = 404; response.end();
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { parts, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }) };
}
