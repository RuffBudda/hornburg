import { ApiError } from './api';

export interface UploadEntry {
  file: File | null;
  segments: string[];
  error?: string;
}

export function selectedFiles(files: FileList) {
  return Array.from(files, (file): UploadEntry => ({
    file,
    segments: (file.webkitRelativePath || file.name).split('/'),
  }));
}

export async function droppedFiles(transfer: DataTransfer): Promise<UploadEntry[]> {
  const items = [...transfer.items].filter((item) => item.kind === 'file');
  if (!items.length) return selectedFiles(transfer.files);
  // Access to the drag data ends when the event handler yields.
  const entries = items.map((item) => ({ entry: item.webkitGetAsEntry?.(), file: item.getAsFile() }));
  const lists = await Promise.all(entries.map(({ entry, file }) => {
    if (entry) return readEntry(entry, []);
    return file ? [{ file, segments: [file.name] }] : [];
  }));
  return lists.flat();
}

async function readEntry(entry: FileSystemEntry, parent: string[]): Promise<UploadEntry[]> {
  const segments = [...parent, entry.name];
  try {
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      return [{ file, segments }];
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    const result: UploadEntry[] = [];
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) break;
      for (const child of batch) result.push(...await readEntry(child, segments));
    }
    return result.length ? result : [{ file: null, segments }];
  } catch {
    return [{ file: null, segments, error: 'This item could not be read. Select it again to retry.' }];
  }
}

export async function validatePdf(file: File) {
  if (file.size > 50 * 1024 * 1024) throw new ApiError(413, 'file_too_large');
  if (!(await file.slice(0, 1024).text()).includes('%PDF-')) throw new ApiError(422, 'not_pdf');
}
