// Minimal bridge for the desktop reader window: native Skia PDF export via Electron printToPDF.
import { contextBridge, ipcRenderer } from 'electron';

export interface PdfExportResult {
  saved: boolean;
  cancelled?: boolean;
  path?: string;
}

contextBridge.exposeInMainWorld('oitReader', {
  exportPdf: (filename: string) => ipcRenderer.invoke('oit:export-pdf', filename) as Promise<PdfExportResult>,
});
