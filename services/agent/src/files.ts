import { constants } from 'node:fs';
import { open, realpath, rename, stat, mkdir, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import * as z from 'zod/v4';
import { type AgentConfig, MAX_INLINE_BYTES, MAX_INPUT_BYTES } from './config.ts';

export const fileNameSchema = z.string().trim().min(1).max(200).refine(value => !/[\\/\x00-\x1f]/.test(value) && !['.', '..'].includes(value), 'Use a filename without directories or control characters.');
export const importSchema = z.object({
  localPath: z.string().min(1).max(4096).optional().describe('File inside an OIT_INPUT_ROOTS directory; relative paths resolve against the agent working directory (up to 150 MB).'),
  fileName: fileNameSchema.optional().describe('Required for base64/text imports, including an extension such as .pdf, .epub or .md.'),
  base64: z.string().min(1).max(Math.ceil(MAX_INLINE_BYTES / 3) * 4 + 4096).optional().describe('Base64-encoded file bytes, at most 25 MB decoded.'),
  text: z.string().min(1).max(MAX_INLINE_BYTES).optional().describe('UTF-8 document text, at most 25 MB encoded.'),
  kind: z.enum(['document', 'book']).optional().describe('Optional kind hint; use book to ensure chapters are extracted for textbooks and long books.'),
}).strict().superRefine((input, context) => {
  const count = [input.localPath, input.base64, input.text].filter(value => value !== undefined).length;
  if (count !== 1 || (input.localPath !== undefined ? input.fileName !== undefined : input.fileName === undefined)) {
    context.addIssue({ code: 'custom', message: 'Provide exactly localPath OR fileName+base64 OR fileName+text.' });
  }
});
export type ImportInput = z.infer<typeof importSchema>;

function inside(path: string, root: string): boolean {
  const fromRoot = relative(root, path);
  return fromRoot === '' || (!isAbsolute(fromRoot) && fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`));
}

export async function readInput(config: AgentConfig, input: ImportInput, signal: AbortSignal): Promise<{ fileName: string; bytes: Buffer; localPath?: string }> {
  input = importSchema.parse(input);
  signal.throwIfAborted();
  if (input.localPath !== undefined) {
    const path = await realpath(resolve(config.cwd, input.localPath));
    const roots = await Promise.all(config.inputRoots.map(async root => {
      try { return await realpath(root); } catch { return undefined; }
    }));
    if (!roots.some(root => root && inside(path, root))) throw new Error('File is outside OIT_INPUT_ROOTS. Add its directory to the agent configuration, or use an explicit text/base64 attachment.');
    const before = await stat(path);
    if (!before.isFile()) throw new Error('Import a regular file, not a directory or device.');
    if (before.size > MAX_INPUT_BYTES) throw new Error('Document exceeds the 150 MB input limit.');
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = await handle.stat();
      const currentPath = await realpath(path);
      const current = await stat(currentPath);
      if (!roots.some(root => root && inside(currentPath, root)) || current.dev !== opened.dev || current.ino !== opened.ino || !opened.isFile()) throw new Error('Input file changed during validation; try importing it again.');
      if (opened.size > MAX_INPUT_BYTES) throw new Error('Document exceeds the 150 MB input limit.');
      const chunks: Buffer[] = [];
      let total = 0;
      while (true) {
        signal.throwIfAborted();
        const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, MAX_INPUT_BYTES - total + 1));
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
        if (!bytesRead) break;
        total += bytesRead;
        if (total > MAX_INPUT_BYTES) throw new Error('Document exceeds the 150 MB input limit.');
        chunks.push(chunk.subarray(0, bytesRead));
      }
      return { fileName: fileNameSchema.parse(basename(path)), bytes: Buffer.concat(chunks, total), localPath: currentPath };
    } finally { await handle.close(); }
  }
  if (input.text !== undefined) {
    if (Buffer.byteLength(input.text, 'utf8') > MAX_INLINE_BYTES) throw new Error('Document exceeds the 25 MB UTF-8 input limit.');
    return { fileName: input.fileName!, bytes: Buffer.from(input.text, 'utf8') };
  }
  const encoded = input.base64!.replace(/\s/g, '');
  if (!encoded || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) throw new Error('Attachment is not valid padded base64.');
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
  if (encoded.length / 4 * 3 - padding > MAX_INLINE_BYTES) throw new Error('Document exceeds the 25 MB input limit.');
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.toString('base64') !== encoded) throw new Error('Attachment has invalid base64 padding or trailing bits.');
  return { fileName: input.fileName!, bytes };
}

/** Creates `fileName` in `directory` without ever replacing an existing file. */
async function writeNew(directory: string, fileName: string, content: Buffer, mode: number, signal: AbortSignal): Promise<string> {
  const path = join(directory, fileName);
  const handle = await open(path, 'wx', mode);
  try { signal.throwIfAborted(); await handle.writeFile(content, { signal }); }
  catch (error) { await handle.close(); await unlink(path).catch(() => {}); throw error; }
  finally { await handle.close(); }
  return path;
}

export async function saveExport(config: AgentConfig, inputName: string, extension: 'epub' | 'html' | 'md', content: Buffer, signal: AbortSignal): Promise<{ path: string; fileName: string }> {
  signal.throwIfAborted();
  await mkdir(config.outputDirectory, { recursive: true });
  const directory = await realpath(config.outputDirectory);
  const stem = basename(inputName).replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^\.+/, '').slice(0, 100) || 'document';
  const fileName = `${stem}-${randomUUID()}.${extension}`;
  return { path: await writeNew(directory, fileName, content, 0o600, signal), fileName };
}

/**
 * Saves `<stem>.<extension>` in the folder of a file imported by localPath, the folder still having
 * to be inside OIT_INPUT_ROOTS. An existing file is never replaced: `<stem>-2`, `-3`… are tried instead.
 */
export async function saveBesideSource(config: AgentConfig, sourcePath: string, stem: string, extension: 'epub' | 'html' | 'md', content: Buffer, signal: AbortSignal): Promise<{ path: string; fileName: string }> {
  signal.throwIfAborted();
  const directory = await realpath(dirname(sourcePath));
  const roots = await Promise.all(config.inputRoots.map(async root => { try { return await realpath(root); } catch { return undefined; } }));
  if (!roots.some(root => root && inside(directory, root))) throw new Error('The source folder is no longer inside OIT_INPUT_ROOTS.');
  const safeStem = stem.replace(/[\\/\x00-\x1f]+/g, '-').replace(/^\.+/, '').trim().slice(0, 150) || 'document';
  for (let attempt = 1; attempt <= 100; attempt++) {
    const fileName = `${safeStem}${attempt === 1 ? '' : `-${attempt}`}.${extension}`;
    try { return { path: await writeNew(directory, fileName, content, 0o644, signal), fileName }; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  throw new Error(`Too many earlier exports named ${safeStem} in that folder.`);
}

/** A formula image as a file, for agent clients that do not pass images through MCP. */
export async function saveFormulaImage(config: AgentConfig, documentId: string, blockId: string, extension: 'png' | 'jpg', content: Buffer, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  if (!/^[0-9a-f-]{36}$/.test(documentId) || !/^[A-Za-z0-9_-]{1,100}$/.test(blockId)) throw new Error('Invalid document or formula ID.');
  await mkdir(join(config.outputDirectory, 'formulas', documentId), { recursive: true });
  const directory = await realpath(join(config.outputDirectory, 'formulas', documentId));
  const path = join(directory, `${blockId}.${extension}`);
  // Replace atomically so a reader never sees half an image.
  const temporary = join(directory, `.${blockId}-${randomUUID()}.${extension}`);
  const handle = await open(temporary, 'wx', 0o600);
  try { await handle.writeFile(content, { signal }); }
  finally { await handle.close(); }
  await rename(temporary, path).catch(async error => { await unlink(temporary).catch(() => {}); throw error; });
  return path;
}
