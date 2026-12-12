/**
 * Exports the move-in log as a PDF (FR-MOVE-04): photos are embedded (so the PDF stands on its own
 * after the 1-hour photo links expire), the page is printed to a PDF on the phone and handed to the
 * share sheet. On the web build the page opens in a new window with the browser's print dialog.
 */
import { Platform } from 'react-native';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import type { Locale } from '@flatrimony/i18n';
import type { MoveInLog, Stay } from '@flatrimony/shared';
import { moveInLogHtml } from './moveInHtml';

async function asDataUri(url: string): Promise<string | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

export async function exportMoveInPdf(
  log: MoveInLog,
  stay: Stay,
  t: (key: string, values?: Record<string, string | number>) => string,
  locale: Locale,
): Promise<boolean> {
  try {
    const photos: Record<string, string | null> = {};
    for (const item of log.items) photos[item.id] = item.url ? await asDataUri(item.url) : null;
    const html = moveInLogHtml(log, stay, {
      t,
      locale,
      photos,
      generatedAt: new Date().toISOString(),
    });
    if (Platform.OS === 'web') {
      // expo-print on the web prints the current page: open the log's own page and print that.
      const w = window.open('', '_blank');
      if (!w) return false;
      w.document.write(html);
      w.document.close();
      w.focus();
      w.print();
      return true;
    }
    const { uri } = await Print.printToFileAsync({ html });
    if (await Sharing.isAvailableAsync())
      await Sharing.shareAsync(uri, { mimeType: 'application/pdf', UTI: 'com.adobe.pdf' });
    return true;
  } catch {
    return false;
  }
}
